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
  SRC,
  DST,
  TREQ_TIMER0,
  ATOMIC_XOR,
  ATOMIC_SET,
} from '../../test-utils/dma-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { bit } from '../utils/bit.js';
import { DREQChannel } from './dma.js';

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
const MULTI_CHAN_TRIGGER = 0x50000430;
const FIFO_LEVELS = 0x50000440;
const CHAN_ABORT = 0x50000444;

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

// DMA sniffer(데이터시트 §2.5.5.2, 표 147·148)의 계산·출력 변환·채널 선택 계약을 고정한다.
// CRC 기대값은 "123456789" 같은 표준 체크 값이다. 전송은 MockClock으로 진행해 결정적이다.
describe('DMA sniffer', () => {
  const SNIFF_CTRL = DMA_BASE + 0x434;
  const SNIFF_DATA = DMA_BASE + 0x438;
  const CH_SNIFF_EN = bit(23);
  const CH_BSWAP = bit(22);
  const SRC = 0x20001000;
  const DST = 0x20002000;
  const TEXT = [...'123456789'].map((c) => c.charCodeAt(0));

  // SNIFF_CTRL 필드 (표 147)
  const S_EN = bit(0);
  const S_DMACH_SHIFT = 1;
  const S_CALC_SHIFT = 5;
  const S_BSWAP = bit(9);
  const S_OUT_REV = bit(10);
  const S_OUT_INV = bit(11);
  const CALC_CRC32 = 0;
  const CALC_CRC32R = 1;
  const CALC_CRC16 = 2;
  const CALC_CRC16R = 3;
  const CALC_EVEN = 14;
  const CALC_SUM = 15;

  function setup() {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    return { clock, cpu };
  }

  function sniffCtrl(calc: number, extra = 0, channel = 0) {
    return S_EN | (channel << S_DMACH_SHIFT) | (calc << S_CALC_SHIFT) | extra;
  }

  /** 채널 `channel`이 SRC의 바이트를 `sizeCode`(0=8, 1=16, 2=32비트) 단위로 DST에 복사한다. */
  function transfer(
    { clock, cpu }: ReturnType<typeof setup>,
    bytes: number[],
    sizeCode: number,
    { channel = 0, ctrlExtra = CH_SNIFF_EN } = {},
  ) {
    bytes.forEach((value, i) => cpu.writeUint8(SRC + i, value));
    const base = DMA_BASE + channel * 0x40;
    cpu.writeUint32(base + 0x00, SRC);
    cpu.writeUint32(base + 0x04, DST);
    cpu.writeUint32(base + 0x08, bytes.length >> sizeCode);
    cpu.writeUint32(
      base + 0x0c,
      EN |
        INCR_READ |
        INCR_WRITE |
        (TREQ_PERMANENT << TREQ_SEL_SHIFT) |
        (sizeCode << DATA_SIZE_SHIFT) |
        ctrlExtra,
    );
    clock.advance(1000);
    expect(cpu.readUint32(base + 0x0c) & BUSY).toBe(0);
  }

  it('SNIFF_CTRL은 예약 비트 31:12를 저장하지 않고 리셋값이 0이다', () => {
    const { cpu } = setup();
    expect(cpu.readUint32(SNIFF_CTRL)).toBe(0);
    cpu.writeUint32(SNIFF_CTRL, 0xffffffff);
    expect(cpu.readUint32(SNIFF_CTRL)).toBe(0xfff);
  });

  // 참조 값: "123456789"의 표준 체크 값(CRC 카탈로그).
  it('CRC32(CALC 0)는 CRC-32/MPEG-2 체크 값 0x0376E6E7을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x0376e6e7);
  });

  it('CRC32R에 OUT_REV·OUT_INV를 켜면 표준 CRC-32 체크 값 0xCBF43926을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32R, S_OUT_REV | S_OUT_INV));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0xcbf43926);
  });

  it('CRC16(CALC 2)는 시드 0xFFFF에서 CRC-16/IBM-3740 체크 값 0x29B1을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC16));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x29b1);
  });

  it('CRC16R에 OUT_REV를 켜면 CRC-16/KERMIT 체크 값 0x2189가 상위 16비트에 나온다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC16R, S_OUT_REV));
    transfer(t, TEXT, 0);
    // OUT_REV는 32비트 전체를 뒤집으므로 16비트 결과는 상위 절반으로 올라간다.
    expect(t.cpu.readUint32(SNIFF_DATA) >>> 16).toBe(0x2189);
  });

  it('SUM(CALC 15)은 전송 데이터를 32비트 누산기에 더한다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xfffffff0);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    transfer(t, TEXT, 0);
    // 0xfffffff0 + 0x1dd는 32비트에서 넘쳐 0x1cd가 된다.
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x1cd);
  });

  it('EVEN(CALC 14)은 1인 비트 수가 홀수이면 1이다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_EVEN));
    transfer(t, TEXT, 0); // "123456789"의 1 비트 합계는 홀수다
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(1);
    t.cpu.writeUint32(SNIFF_DATA, 0);
    transfer(t, [0x03, 0x01, 0x01], 0); // 합계 4
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0);
  });

  // 전송 크기 가정: 8·16·32비트 전송은 전송한 크기 그대로 sniffer에 들어간다.
  // 리틀 엔디언 바이트열을 CRC32R로 처리하면 크기와 상관없이 같은 결과가 나온다.
  it('8·16·32비트 전송이 같은 바이트열에서 같은 CRC32R 결과를 낸다', () => {
    const bytes = [...'12345678'].map((c) => c.charCodeAt(0));
    for (const sizeCode of [0, 1, 2]) {
      const t = setup();
      t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
      t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32R, S_OUT_REV | S_OUT_INV));
      transfer(t, bytes, sizeCode);
      expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x9ae0daaf);
    }
  });

  it('SNIFF_DATA 쓰기는 시드가 되고 OUT_REV·OUT_INV는 읽기에만 적용된다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0x00000001);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_INV));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0xfffffffe);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_REV));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x80000000);
    // 출력 변환을 켜 둔 채 계산해도 누산값은 변환의 영향을 받지 않는다.
    transfer(t, [0x10, 0x20], 0);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x00000031);
  });

  // 원자적 별칭은 레지스터 안에서 바로 적용된다(§2.1.2). 읽기 변환을 거친 값으로 계산하면 안 된다.
  it('OUT_REV·OUT_INV를 켠 채 SNIFF_DATA 원자적 SET·CLR·XOR은 누산값에 적용된다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_REV | S_OUT_INV));
    t.cpu.writeUint32(SNIFF_DATA, 0x0000000f);
    t.cpu.writeUint32(SNIFF_DATA + 0x2000, 0x00000100); // SET
    t.cpu.writeUint32(SNIFF_DATA + 0x3000, 0x00000001); // CLR
    t.cpu.writeUint32(SNIFF_DATA + 0x1000, 0x80000000); // XOR
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x8000010e);
  });

  it('sniffer BSWAP은 입력 바이트 순서를 뒤집고 채널 BSWAP과 함께 켜면 상쇄된다', () => {
    const word = [0x44, 0x33, 0x22, 0x11]; // 리틀 엔디언 0x11223344
    const run = (calcExtra: number, ctrlExtra: number) => {
      const t = setup();
      t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, calcExtra));
      transfer(t, word, 2, { ctrlExtra });
      return t.cpu.readUint32(SNIFF_DATA);
    };
    expect(run(0, CH_SNIFF_EN)).toBe(0x11223344);
    expect(run(S_BSWAP, CH_SNIFF_EN)).toBe(0x44332211);
    expect(run(0, CH_SNIFF_EN | CH_BSWAP)).toBe(0x44332211);
    expect(run(S_BSWAP, CH_SNIFF_EN | CH_BSWAP)).toBe(0x11223344);
  });

  it('sniffer BSWAP은 16비트 전송에서 두 바이트를 바꾸고 8비트 전송에서는 영향이 없다', () => {
    const t16 = setup();
    t16.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_BSWAP));
    transfer(t16, [0x22, 0x11], 1);
    expect(t16.cpu.readUint32(SNIFF_DATA)).toBe(0x2211);
    const t8 = setup();
    t8.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_BSWAP));
    transfer(t8, [0x22], 0);
    expect(t8.cpu.readUint32(SNIFF_DATA)).toBe(0x22);
  });

  it('SNIFF_EN이 꺼진 채널, DMACH가 다른 채널, sniffer가 꺼진 상태는 누산값을 바꾸지 않는다', () => {
    const bytes = [1, 2, 3];
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    transfer(t, bytes, 0, { ctrlExtra: 0 }); // 채널 SNIFF_EN 꺼짐
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, 0, 3));
    transfer(t, bytes, 0); // 관찰 대상은 채널 3인데 채널 0이 전송
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM) & ~S_EN);
    transfer(t, bytes, 0); // sniffer EN 꺼짐
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, 0, 3));
    transfer(t, bytes, 0, { channel: 3 }); // 관찰 대상 채널이 전송
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(106);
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

const CTRL_TRIG_OFFSET = 0x0c;
const AL1_CTRL_OFFSET = 0x10;
const TRANS_COUNT_OFFSET = 0x08;
const TIMER0_ADDR = DMA_BASE + 0x420;
const ATOMIC_CLR = 0x3000;

/** 항상 전송하는 32비트 복사 CTRL 값 */
const CTRL_PERMANENT =
  EN | INCR_READ | INCR_WRITE | (TREQ_PERMANENT << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT);

/** TIMER0 페이싱(8 µs 간격)으로 전송하는 32비트 복사 CTRL 값 */
const CTRL_SLOW =
  EN | INCR_READ | INCR_WRITE | (TREQ_TIMER0 << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT);

/** 채널 `channel`의 레지스터 주소 */
function chReg(channel: number, offset: number) {
  return DMA_BASE + channel * 0x40 + offset;
}

function isBusy(cpu: RP2040, channel: number) {
  return !!(cpu.readUint32(chReg(channel, CTRL_TRIG_OFFSET)) & BUSY);
}

/** TIMER0을 X=1·Y=1000(clk_sys 125 MHz에서 8 µs 간격)으로 맞춘 칩과 시계 */
function setupSlow() {
  const clock = new MockClock();
  const cpu = new RP2040(clock);
  cpu.writeUint32(TIMER0_ADDR, (1 << 16) | 1000);
  return { clock, cpu };
}

/**
 * 채널 `channel`을 서로 겹치지 않는 RAM 영역에서 `count`번 복사하도록 설정한다.
 * `trigger`가 false이면 트리거 없는 별칭(AL1_CTRL)에 CTRL을 쓴다.
 * CHAIN_TO는 `chainTo`(기본은 자기 자신, 곧 체인 없음)로 정한다. 리셋값 0을 두면 채널 0으로 체인한다.
 */
function configureCopy(
  cpu: RP2040,
  channel: number,
  count: number,
  ctrl: number,
  trigger = true,
  chainTo = channel,
) {
  cpu.writeUint32(chReg(channel, 0x00), SRC + channel * 0x100);
  cpu.writeUint32(chReg(channel, 0x04), DST + channel * 0x100);
  cpu.writeUint32(chReg(channel, TRANS_COUNT_OFFSET), count);
  cpu.writeUint32(
    chReg(channel, trigger ? CTRL_TRIG_OFFSET : AL1_CTRL_OFFSET),
    ctrl | (chainTo << CHAIN_TO_SHIFT),
  );
}

describe('DMA: 전송 시퀀스 길이 0', () => {
  it('길이 0으로 트리거하면 같은 호출에서는 BUSY이고 시계가 진행하면 완료 인터럽트와 함께 BUSY가 꺼진다', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    configureCopy(cpu, 0, 0, CTRL_PERMANENT);
    expect(isBusy(cpu, 0)).toBe(true);
    expect(cpu.readUint32(INTR)).toBe(0);
    clock.advance(1);
    expect(isBusy(cpu, 0)).toBe(false);
    expect(cpu.readUint32(INTR)).toBe(1);
  });

  it('길이 0 채널이 끝나면 CHAIN_TO 채널이 시작한다', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    cpu.writeUint32(SRC + 0x100, 0xcafef00d);
    configureCopy(cpu, 0, 0, CTRL_PERMANENT, true, 1);
    configureCopy(cpu, 1, 1, CTRL_PERMANENT, false);
    clock.advance(1);
    expect(cpu.readUint32(DST + 0x100)).toBe(0xcafef00d);
    expect(cpu.readUint32(INTR)).toBe(0b11);
  });

  it('길이 0 시퀀스가 끝난 뒤 CTRL을 다시 써도 가짜 전송을 하지 않고 카운터가 0이다', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    cpu.writeUint32(SRC, 0x12345678);
    configureCopy(cpu, 0, 0, CTRL_PERMANENT);
    clock.advance(1);
    cpu.writeUint32(chReg(0, AL1_CTRL_OFFSET), CTRL_PERMANENT);
    clock.advance(1);
    expect(cpu.readUint32(DST)).toBe(0);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(0);
    expect(isBusy(cpu, 0)).toBe(false);
  });

  it('길이 0 시퀀스가 끝난 뒤 DREQ가 올라도 가짜 전송을 하지 않고 카운터가 0이다', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    cpu.writeUint32(SRC, 0x12345678);
    const dreqCtrl = (DREQChannel.DREQ_PIO0_RX0 << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT);
    configureCopy(cpu, 0, 0, EN | INCR_READ | INCR_WRITE | dreqCtrl);
    clock.advance(1);
    cpu.dreq.set(DREQChannel.DREQ_PIO0_RX0, true);
    clock.advance(1);
    expect(cpu.readUint32(DST)).toBe(0);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(0);
    expect(isBusy(cpu, 0)).toBe(false);
  });
});

describe('DMA: 전송 시퀀스 중단', () => {
  it('CHAN_ABORT는 남은 전송 수를 0으로 지우고 BUSY를 끄며 인터럽트와 체인을 내지 않는다', () => {
    const { clock, cpu } = setupSlow();
    cpu.writeUint32(SRC + 4, 0x11111111); // 둘째 전송이 일어나면 DST + 4에 보인다
    configureCopy(cpu, 0, 4, CTRL_SLOW, true, 1);
    configureCopy(cpu, 1, 1, CTRL_PERMANENT, false);
    clock.advance(9); // 첫 전송(8 µs)만 끝난 시점
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(3);
    cpu.writeUint32(CHAN_ABORT, 1);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(0);
    expect(isBusy(cpu, 0)).toBe(false);
    clock.advance(100);
    expect(cpu.readUint32(DST + 4)).toBe(0); // 둘째 전송은 일어나지 않는다
    expect(isBusy(cpu, 1)).toBe(false);
    expect(cpu.readUint32(INTR)).toBe(0);
  });

  it('중단한 채널을 다시 트리거하면 TRANS_COUNT에 쓴 값부터 새로 시작한다', () => {
    const { clock, cpu } = setupSlow();
    configureCopy(cpu, 0, 4, CTRL_SLOW);
    clock.advance(9);
    cpu.writeUint32(CHAN_ABORT, 1);
    cpu.writeUint32(chReg(0, CTRL_TRIG_OFFSET), CTRL_SLOW);
    expect(isBusy(cpu, 0)).toBe(true);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(4);
  });
});

describe('DMA: 전송 알람과 TREQ 변경', () => {
  it('CTRL을 다시 써서 TREQ를 DREQ로 바꾸면 이미 걸린 페이싱 알람을 취소하고 DREQ를 기다린다', () => {
    const { clock, cpu } = setupSlow();
    configureCopy(cpu, 0, 2, CTRL_SLOW);
    clock.advance(4);
    const dreqCtrl = (DREQChannel.DREQ_PIO0_RX0 << TREQ_SEL_SHIFT) | (2 << DATA_SIZE_SHIFT);
    cpu.writeUint32(chReg(0, AL1_CTRL_OFFSET), EN | INCR_READ | INCR_WRITE | dreqCtrl);
    clock.advance(20);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(2);
    cpu.dreq.set(DREQChannel.DREQ_PIO0_RX0, true);
    clock.advance(1);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(0);
    expect(isBusy(cpu, 0)).toBe(false);
  });
});

describe('DMA: CHAN_ABORT·MULTI_CHAN_TRIGGER·FIFO_LEVELS 레지스터', () => {
  it('CHAN_ABORT, MULTI_CHAN_TRIGGER, FIFO_LEVELS를 읽으면 0이다', () => {
    const cpu = new RP2040(new MockClock());
    expect(cpu.readUint32(CHAN_ABORT)).toBe(0);
    expect(cpu.readUint32(MULTI_CHAN_TRIGGER)).toBe(0);
    expect(cpu.readUint32(FIFO_LEVELS)).toBe(0);
  });

  // 별칭 쓰기는 읽은 값에 합쳐 다시 쓴다. 읽기가 0xffffffff이면 SET 한 번에 12채널이 모두 중단된다.
  it.each([
    { name: 'SET', alias: ATOMIC_SET },
    { name: 'XOR', alias: ATOMIC_XOR },
  ])('CHAN_ABORT $name 별칭에 1을 쓰면 채널 0만 중단한다', ({ alias }) => {
    const { cpu } = setupSlow();
    for (let channel = 0; channel < 12; channel++) {
      configureCopy(cpu, channel, 4, CTRL_SLOW);
    }
    cpu.writeUint32(CHAN_ABORT | alias, 1);
    expect(isBusy(cpu, 0)).toBe(false);
    for (let channel = 1; channel < 12; channel++) {
      expect(isBusy(cpu, channel)).toBe(true);
    }
  });

  it('CHAN_ABORT CLR 별칭에 1을 써도 아무 채널도 중단하지 않는다', () => {
    const { cpu } = setupSlow();
    for (let channel = 0; channel < 12; channel++) {
      configureCopy(cpu, channel, 4, CTRL_SLOW);
    }
    cpu.writeUint32(CHAN_ABORT | ATOMIC_CLR, 1);
    for (let channel = 0; channel < 12; channel++) {
      expect(isBusy(cpu, channel)).toBe(true);
    }
  });

  it.each([
    { name: 'SET', alias: ATOMIC_SET },
    { name: 'XOR', alias: ATOMIC_XOR },
  ])('MULTI_CHAN_TRIGGER $name 별칭에 1을 쓰면 채널 0만 시작한다', ({ alias }) => {
    const { cpu } = setupSlow();
    for (let channel = 0; channel < 12; channel++) {
      configureCopy(cpu, channel, 4, CTRL_SLOW, false);
    }
    cpu.writeUint32(MULTI_CHAN_TRIGGER | alias, 1);
    expect(isBusy(cpu, 0)).toBe(true);
    for (let channel = 1; channel < 12; channel++) {
      expect(isBusy(cpu, channel)).toBe(false);
    }
  });

  it('MULTI_CHAN_TRIGGER CLR 별칭에 1을 써도 아무 채널도 시작하지 않는다', () => {
    const { cpu } = setupSlow();
    for (let channel = 0; channel < 12; channel++) {
      configureCopy(cpu, channel, 4, CTRL_SLOW, false);
    }
    cpu.writeUint32(MULTI_CHAN_TRIGGER | ATOMIC_CLR, 1);
    for (let channel = 0; channel < 12; channel++) {
      expect(isBusy(cpu, channel)).toBe(false);
    }
  });
});

describe('DMA: 리셋과 IRQ_QUIET', () => {
  const IRQ_QUIET = bit(21);
  const AL3_READ_ADDR_TRIG_OFFSET = 0x3c;

  it('DMA 블록을 리셋하면 진행 중인 시퀀스가 BUSY와 남은 전송 수까지 Idle로 돌아가고 전송을 멈춘다', () => {
    const { clock, cpu } = setupSlow();
    cpu.writeUint32(SRC + 4, 0x11111111); // 둘째 전송이 일어나면 DST + 4에 보인다
    configureCopy(cpu, 0, 4, CTRL_SLOW);
    clock.advance(9);
    cpu.dma.reset();
    expect(isBusy(cpu, 0)).toBe(false);
    expect(cpu.readUint32(chReg(0, TRANS_COUNT_OFFSET))).toBe(0);
    clock.advance(100);
    expect(cpu.readUint32(DST + 4)).toBe(0);
    expect(cpu.readUint32(INTR)).toBe(0);
  });

  it('IRQ_QUIET 채널은 시퀀스를 끝내도 인터럽트를 내지 않는다', () => {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    configureCopy(cpu, 0, 1, CTRL_PERMANENT | IRQ_QUIET);
    clock.advance(1);
    expect(isBusy(cpu, 0)).toBe(false);
    expect(cpu.readUint32(INTR)).toBe(0);
  });

  it('IRQ_QUIET 채널은 CTRL_TRIG 이외의 트리거 레지스터에 0을 받을 때 인터럽트를 낸다', () => {
    const cpu = new RP2040(new MockClock());
    configureCopy(cpu, 0, 1, CTRL_PERMANENT | IRQ_QUIET, false);
    cpu.writeUint32(chReg(0, AL3_READ_ADDR_TRIG_OFFSET), 0);
    expect(cpu.readUint32(INTR)).toBe(1);
    expect(isBusy(cpu, 0)).toBe(false);
  });

  // 쓰기가 CTRL을 먼저 0으로 만들어 IRQ_QUIET도 꺼지므로 이 쓰기는 인터럽트를 내지 않는다(데이터시트가 정하지 않은 가정).
  it('CTRL_TRIG에 0을 쓰면 인터럽트를 내지 않고 시작하지도 않는다', () => {
    const cpu = new RP2040(new MockClock());
    configureCopy(cpu, 0, 1, CTRL_PERMANENT | IRQ_QUIET, false);
    cpu.writeUint32(chReg(0, CTRL_TRIG_OFFSET), 0);
    expect(cpu.readUint32(INTR)).toBe(0);
    expect(isBusy(cpu, 0)).toBe(false);
  });
});
