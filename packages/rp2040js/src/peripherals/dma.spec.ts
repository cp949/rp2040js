// DMA 채널 체이닝, 채널 레지스터 범위, 채널 완료 인터럽트(INTR·INTE·INTF·INTS)와 IRQ 라인을 RP2040 버스로 확인한다.
// 경계: sniffer는 dma-sniffer-bus.spec.ts, 전송 시퀀스 수명과 CHAN_ABORT·MULTI_CHAN_TRIGGER·FIFO_LEVELS·리셋은 dma-transfer-sequence.spec.ts,
// 페이싱 타이머·주소 링·DREQ 신용·버스 오류는 dma-pacing·dma-ring·dma-dreq-credit·dma-bus-error.spec.ts에 둔다.
// 'DMA' 묶음 안의 pacing timer 시험은 래퍼째 이 파일에 남긴다. 나머지 페이싱 규칙은 dma-pacing.spec.ts에 있다.
import { describe, expect, it } from 'vitest';
import {
  INTR,
  DMA_BASE,
  EN,
  DATA_SIZE_SHIFT,
  INCR_WRITE,
  INCR_READ,
  CHAIN_TO_SHIFT,
  TREQ_SEL_SHIFT,
  BUSY,
  TREQ_PERMANENT,
} from '../../test-utils/dma-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { bit } from '../utils/bit.js';

const CH2_WRITE_ADDR = 0x50000084;
const CH2_TRANS_COUNT = 0x50000088;
const CH2_AL1_CTRL = 0x50000090;
const CH2_AL3_READ_ADDR_TRIG = 0x500000bc;
const CH6_READ_ADDR = 0x50000180;
const CH6_WRITE_ADDR = 0x50000184;
const CH6_TRANS_COUNT = 0x50000188;
const CH6_CTRL_TRIG = 0x5000018c;
const INTE0 = 0x50000404;
const INTF0 = 0x50000408;
const INTS0 = 0x5000040c;
const INTE1 = 0x50000414;
const INTF1 = 0x50000418;
const INTS1 = 0x5000041c;

// First offset past the 12 per-channel register blocks (12 * 0x40 = 0x300).
const PAST_CHANNELS = DMA_BASE + 0x300;

describe('DMA', () => {
  it('should support DMA channel chaining', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);

    // This test uses DMA to copy 4 chunks of 8-byte data, located in different memory areas, into a single memory area.
    // We use two DMA channels, 2 and 6 (numbers are arbitrary).
    // All the RAM addresses below are arbitrary:
    const CHUNKS_ADDR = [0x20001000, 0x20001100, 0x20002200, 0x20002300];
    const DEST_ADDR = 0x20008000;
    const DMA_CONTROL_BLOCK_ADDR = 0x2000a000;

    // Write the data to be copied, split into four chunks:
    cpu.writeUint32(CHUNKS_ADDR[0], 0x10);
    cpu.writeUint32(CHUNKS_ADDR[0] + 4, 0x20);
    cpu.writeUint32(CHUNKS_ADDR[1], 0x30);
    cpu.writeUint32(CHUNKS_ADDR[1] + 4, 0x40);
    cpu.writeUint32(CHUNKS_ADDR[2], 0x50);
    cpu.writeUint32(CHUNKS_ADDR[2] + 4, 0x60);
    cpu.writeUint32(CHUNKS_ADDR[3], 0x70);
    cpu.writeUint32(CHUNKS_ADDR[3] + 4, 0x80);

    // Write the source addresses into a DMA control block:
    cpu.writeUint32(DMA_CONTROL_BLOCK_ADDR, CHUNKS_ADDR[0]);
    cpu.writeUint32(DMA_CONTROL_BLOCK_ADDR + 4, CHUNKS_ADDR[1]);
    cpu.writeUint32(DMA_CONTROL_BLOCK_ADDR + 8, CHUNKS_ADDR[2]);
    cpu.writeUint32(DMA_CONTROL_BLOCK_ADDR + 12, CHUNKS_ADDR[3]);
    cpu.writeUint32(DMA_CONTROL_BLOCK_ADDR + 16, 0); // This marks the end of the chain

    // Channel 2 is used to copy the 8-byte chunks. Configure it:
    cpu.writeUint32(CH2_WRITE_ADDR, DEST_ADDR);
    cpu.writeUint32(CH2_TRANS_COUNT, 2); // 2 transfers of 4 bytes each = 8 bytes
    cpu.writeUint32(
      CH2_AL1_CTRL,
      EN |
        (6 << CHAIN_TO_SHIFT) |
        INCR_WRITE |
        INCR_READ |
        (TREQ_PERMANENT << TREQ_SEL_SHIFT) |
        (2 << DATA_SIZE_SHIFT),
    );

    // Channel 6 is used to control channel 2:
    cpu.writeUint32(CH6_WRITE_ADDR, CH2_AL3_READ_ADDR_TRIG);
    cpu.writeUint32(CH6_READ_ADDR, DMA_CONTROL_BLOCK_ADDR);
    cpu.writeUint32(CH6_TRANS_COUNT, 1); // we'll copy one word at a time
    cpu.writeUint32(
      CH6_CTRL_TRIG,
      EN | INCR_READ | (TREQ_PERMANENT << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT),
    );

    expect(cpu.readUint32(CH6_CTRL_TRIG) & BUSY).toEqual(BUSY);

    // Now the DMA transfer should be running. Skip some clock cycles, allowing it to finish:
    clock.advance(32);

    // Check that the transfer has indeed completed
    expect(cpu.readUint32(CH2_AL3_READ_ADDR_TRIG)).toEqual(0);
    expect(cpu.readUint32(CH2_AL1_CTRL) & BUSY).toEqual(0);
    expect(cpu.readUint32(CH6_CTRL_TRIG) & BUSY).toEqual(0);
    expect(cpu.readUint32(INTR)).toEqual(bit(2) | bit(6));

    // Assert that the data was copied correctly:
    expect(cpu.readUint16(DEST_ADDR + 0)).toEqual(0x10);
    expect(cpu.readUint16(DEST_ADDR + 4)).toEqual(0x20);
    expect(cpu.readUint16(DEST_ADDR + 8)).toEqual(0x30);
    expect(cpu.readUint16(DEST_ADDR + 12)).toEqual(0x40);
    expect(cpu.readUint16(DEST_ADDR + 16)).toEqual(0x50);
    expect(cpu.readUint16(DEST_ADDR + 20)).toEqual(0x60);
    expect(cpu.readUint16(DEST_ADDR + 24)).toEqual(0x70);
    expect(cpu.readUint16(DEST_ADDR + 28)).toEqual(0x80);
    expect(cpu.readUint16(DEST_ADDR + 32)).toEqual(0x0);
  });

  it('should not dispatch the offset just past the channel registers to a non-existent channel', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);

    // Offset 0x300 is the first address after the 12 channel register blocks.
    // It must not be routed to channel index 12 (0x300 >> 6), which does not exist.
    expect(() => cpu.readUint32(PAST_CHANNELS)).not.toThrow();
    expect(() => cpu.writeUint32(PAST_CHANNELS, 0x1234)).not.toThrow();
  });

  /**
   * pacing timer는 TREQ를 (X/Y) * clk_sys 속도로 낸다(데이터시트 §2.5 TIMER0~3 레지스터).
   * TREQ는 clk_sys 한 주기에 한 번까지만 나온다. clk_sys 125 MHz에서 1주기는 8 ns다.
   * 기대 간격 직전과 직후를 단언해 간격 계산 오류를 잡는다.
   */
  describe('pacing timer', () => {
    const CH0_READ_ADDR = 0x50000000;
    const CH0_WRITE_ADDR = 0x50000004;
    const CH0_TRANS_COUNT = 0x50000008;
    const CH0_CTRL_TRIG = 0x5000000c;
    const TIMER0 = 0x50000420;
    const TIMER3 = 0x5000042c;
    const TREQ_TIMER0 = 0x3b;
    const TREQ_TIMER3 = 0x3e;

    /** 채널 0이 pacing timer로 두 번 전송하게 설정하고 남은 전송 횟수를 읽는 함수를 돌려준다. */
    function startPacedTransfer(timerAddr: number, treq: number, x: number, y: number) {
      const clock = new MockClock();
      const cpu = new RP2040(clock);
      cpu.writeUint32(timerAddr, (x << 16) | y);
      cpu.writeUint32(CH0_READ_ADDR, 0x20001000);
      cpu.writeUint32(CH0_WRITE_ADDR, 0x20002000);
      cpu.writeUint32(CH0_TRANS_COUNT, 2);
      cpu.writeUint32(CH0_CTRL_TRIG, EN | (treq << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT));
      return { clock, remaining: () => cpu.readUint32(CH0_TRANS_COUNT) };
    }

    // before·after: 첫 전송 직전·직후 시각(µs)
    it.each([
      {
        name: 'TIMER0',
        timerAddr: TIMER0,
        treq: TREQ_TIMER0,
        x: 1,
        y: 1000,
        before: 7.99,
        after: 8.01,
      },
      {
        name: 'TIMER3',
        timerAddr: TIMER3,
        treq: TREQ_TIMER3,
        x: 1,
        y: 1000,
        before: 7.99,
        after: 8.01,
      },
      {
        name: 'TIMER0',
        timerAddr: TIMER0,
        treq: TREQ_TIMER0,
        x: 2,
        y: 1000,
        before: 3.99,
        after: 4.01,
      },
      {
        name: 'TIMER0',
        timerAddr: TIMER0,
        treq: TREQ_TIMER0,
        x: 2,
        y: 1,
        before: 0.007,
        after: 0.009,
      },
    ])(
      '$name (X=$x, Y=$y): clk_sys 125 MHz에서 첫 전송이 $before µs와 $after µs 사이에 일어난다',
      ({ timerAddr, treq, x, y, before, after }) => {
        const { clock, remaining } = startPacedTransfer(timerAddr, treq, x, y);
        clock.advance(before);
        expect(remaining()).toEqual(2);
        clock.advance(after - before);
        expect(remaining()).toEqual(1);
      },
    );
  });
});

// 채널 완료 인터럽트가 INTR 하나를 두 그룹(IRQ0, IRQ1)이 나눠 쓴다. INTR·INTS0·INTS1 쓰기는 raw를 지운다.
describe('DMA: 인터럽트 레지스터와 IRQ 라인', () => {
  const ATOMIC_XOR = 0x1000;
  const ATOMIC_SET = 0x2000;
  const ATOMIC_CLEAR = 0x3000;
  const pending = (rp2040: RP2040, irq: number) => !!(rp2040.core.nvic.pending & (1 << irq));

  // 채널 0이 한 워드를 복사해 완료 인터럽트를 낸 상태를 만든다.
  function finishedChannel0() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(DMA_BASE + 0x00, 0x20000000);
    rp2040.writeUint32(DMA_BASE + 0x04, 0x20000100);
    rp2040.writeUint32(DMA_BASE + 0x08, 1);
    rp2040.writeUint32(
      DMA_BASE + 0x0c,
      EN | INCR_READ | INCR_WRITE | (TREQ_PERMANENT << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT),
    );
    // 전송 한 번이 끝나기에 충분한 시간이다.
    clock.advance(32);
    expect(rp2040.readUint32(INTR)).toBe(1);
    return rp2040;
  }

  it('INTE0은 IRQ0만, INTE1은 IRQ1만 pending으로 만들고 INTS는 그룹마다 따로 나온다', () => {
    const rp2040 = finishedChannel0();
    expect([INTS0, INTS1].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0]);
    rp2040.writeUint32(INTE1, 1);
    expect(rp2040.readUint32(INTS1)).toBe(1);
    expect(rp2040.readUint32(INTS0)).toBe(0);
    expect(pending(rp2040, IRQ.DMA_IRQ1)).toBe(true);
    expect(pending(rp2040, IRQ.DMA_IRQ0)).toBe(false);
    rp2040.writeUint32(INTE0, 1);
    expect(pending(rp2040, IRQ.DMA_IRQ0)).toBe(true);
  });

  it('INTF0·INTF1은 자기 그룹의 INTS에만 섞이고 INTR에는 섞이지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(INTF0, 0x4);
    expect(rp2040.readUint32(INTS0)).toBe(0x4);
    expect(rp2040.readUint32(INTS1)).toBe(0);
    expect(rp2040.readUint32(INTR)).toBe(0);
    rp2040.writeUint32(INTF1, 0x8);
    expect(rp2040.readUint32(INTS1)).toBe(0x8);
    expect(pending(rp2040, IRQ.DMA_IRQ1)).toBe(true);
  });

  it('INTE·INTF의 XOR·SET·CLR 별칭은 현재 값에 적용되고 16비트로 잘린다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (const reg of [INTE0, INTF0, INTE1, INTF1]) {
      rp2040.writeUint32(reg, 0xffff000f);
      expect(rp2040.readUint32(reg)).toBe(0x000f);
      rp2040.writeUint32(reg | ATOMIC_CLEAR, 0x3);
      rp2040.writeUint32(reg | ATOMIC_SET, 0x30);
      rp2040.writeUint32(reg | ATOMIC_XOR, 0xc);
      expect(rp2040.readUint32(reg)).toBe(0x30);
    }
  });

  it('INTR·INTS0·INTS1에 쓰면 쓴 값의 1인 비트만 raw에서 지운다', () => {
    for (const reg of [INTR, INTS0, INTS1]) {
      const rp2040 = finishedChannel0();
      rp2040.writeUint32(reg | ATOMIC_XOR, 0x2);
      expect(rp2040.readUint32(INTR)).toBe(1);
      rp2040.writeUint32(reg | ATOMIC_SET, 0x1);
      expect(rp2040.readUint32(INTR)).toBe(0);
      const again = finishedChannel0();
      again.writeUint32(reg | ATOMIC_CLEAR, 0x1);
      expect(again.readUint32(INTR)).toBe(0);
    }
  });

  it('리셋하면 INTE·INTF가 0이 되고 두 IRQ 라인이 내려간다', () => {
    const rp2040 = finishedChannel0();
    const levels = new Map<number, boolean>();
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      levels.set(irq, value);
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(INTE0, 1);
    rp2040.writeUint32(INTF1, 2);
    expect([levels.get(IRQ.DMA_IRQ0), levels.get(IRQ.DMA_IRQ1)]).toEqual([true, true]);
    rp2040.dma.reset();
    expect([levels.get(IRQ.DMA_IRQ0), levels.get(IRQ.DMA_IRQ1)]).toEqual([false, false]);
    expect([INTR, INTE0, INTF1].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0, 0]);
  });
});
