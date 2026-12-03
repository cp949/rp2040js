// RPPWM의 인터럽트와 DMA 요청을 확인한다: INTR 쓰기, wrap DREQ, INTE·INTF·INTS와 IRQ 라인, 원자적 별칭 쓰기 결과.
import { describe, expect, it } from 'vitest';
import {
  CH0_CSR,
  CH0_CC,
  CH0_TOP,
  CH1_CSR,
  CH1_TOP,
  PWM_INTR,
  PWM_INTE,
  PWM_INTF,
  PWM_INTS,
  ATOMIC_XOR,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  CSR_EN,
} from '../../test-utils/pwm-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';

describe('RPPWM', () => {
  describe('INTR 쓰기', () => {
    // 채널 0·1이 모두 랩해 INTR 비트 0·1이 켜진 상태를 만든다. TOP 99는 100주기, 125MHz에서 800ns다.
    function setupTwoPendingChannels() {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_TOP, 99);
      rp2040.writeUint32(CH1_TOP, 99);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH1_CSR, CSR_EN);
      clock.tick(800);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b11);
      return rp2040;
    }

    it.each([
      { alias: 'SET', bits: ATOMIC_SET },
      { alias: 'XOR', bits: ATOMIC_XOR },
      { alias: 'CLR', bits: ATOMIC_CLEAR },
    ])('원자적 $alias 쓰기는 값의 1인 비트의 인터럽트만 지운다', ({ bits }) => {
      const rp2040 = setupTwoPendingChannels();
      rp2040.writeUint32(PWM_INTR | bits, 0b01);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b10);
    });

    it('일반 쓰기는 값의 1인 비트의 인터럽트만 지운다', () => {
      const rp2040 = setupTwoPendingChannels();
      rp2040.writeUint32(PWM_INTR, 0b01);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b10);
    });
  });

  describe('wrap DMA 요청(DREQ)', () => {
    const DMA_CH0_READ_ADDR = 0x50000000;
    const DMA_CH0_WRITE_ADDR = 0x50000004;
    const DMA_CH0_TRANS_COUNT = 0x50000008;
    const DMA_CH0_CTRL_TRIG = 0x5000000c;
    const DMA_EN = 1 << 0;
    const DMA_DATA_SIZE_WORD = 2 << 2;
    const DMA_INCR_READ = 1 << 4;
    const DMA_INCR_WRITE = 1 << 5;
    const DMA_TREQ_SHIFT = 15;
    const DREQ_PWM_WRAP0 = 24;
    const SRC = 0x20001000;
    const DST = 0x20002000;

    // 데이터시트 §4.5.2.7: wrap 펄스는 DMA에 한 사이클짜리 요청이고, DMA는 요청 한 번에 한 번 전송한다.
    // TOP 99는 100주기, 125MHz에서 800ns다.
    function setup() {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      for (let i = 0; i < 4; i++) {
        rp2040.writeUint32(SRC + i * 4, i + 1);
      }
      rp2040.writeUint32(CH0_TOP, 99);
      rp2040.writeUint32(DMA_CH0_READ_ADDR, SRC);
      rp2040.writeUint32(DMA_CH0_WRITE_ADDR, DST);
      rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 4);
      rp2040.writeUint32(
        DMA_CH0_CTRL_TRIG,
        DMA_EN |
          DMA_DATA_SIZE_WORD |
          DMA_INCR_READ |
          DMA_INCR_WRITE |
          (DREQ_PWM_WRAP0 << DMA_TREQ_SHIFT),
      );
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      return { clock, rp2040 };
    }
    const copied = (rp2040: RP2040) =>
      [0, 1, 2, 3].map((i) => rp2040.readUint32(DST + i * 4)).filter((v) => v !== 0).length;

    it('wrap마다 한 번만 전송하고 다음 wrap까지 전송하지 않는다', () => {
      const { clock, rp2040 } = setup();
      expect(copied(rp2040)).toBe(0);
      clock.tick(800);
      expect(copied(rp2040)).toBe(1);
      clock.tick(700);
      expect(copied(rp2040)).toBe(1);
      clock.tick(100);
      expect(copied(rp2040)).toBe(2);
    });
  });
});

// INTE·INTF·INTS와 IRQ 라인은 InterruptRegisters가 맡는다. 칩 주소로 같은 계약을 확인한다.
describe('RPPWM: 인터럽트 레지스터와 IRQ 라인', () => {
  const wrapPending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.PWM_WRAP));

  // 채널 0이 한 번 wrap한 상태를 만든다. TOP 9이면 10사이클(125 MHz에서 80 ns)마다 wrap한다.
  function wrapOnce() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(CH0_TOP, 9);
    rp2040.writeUint32(CH0_CSR, CSR_EN);
    clock.tick(85);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    return rp2040;
  }

  it('INTE로 연 채널의 wrap은 INTS에 나오고 IRQ_PWM_WRAP을 pending으로 만든다', () => {
    const rp2040 = wrapOnce();
    expect(rp2040.readUint32(PWM_INTS)).toBe(0);
    expect(wrapPending(rp2040)).toBe(false);
    rp2040.writeUint32(PWM_INTE, 1);
    expect(rp2040.readUint32(PWM_INTE)).toBe(1);
    expect(rp2040.readUint32(PWM_INTS)).toBe(1);
    expect(wrapPending(rp2040)).toBe(true);
  });

  it('INTF는 INTS에 섞이고 INTR에는 섞이지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(PWM_INTF, 0x80);
    expect(rp2040.readUint32(PWM_INTR)).toBe(0);
    expect(rp2040.readUint32(PWM_INTS)).toBe(0x80);
    expect(wrapPending(rp2040)).toBe(true);
  });

  it('INTE·INTF의 XOR·SET·CLR 별칭은 현재 값에 적용된다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (const reg of [PWM_INTE, PWM_INTF]) {
      rp2040.writeUint32(reg, 0x0f);
      rp2040.writeUint32(reg | ATOMIC_CLEAR, 0x03);
      expect(rp2040.readUint32(reg)).toBe(0x0c);
      rp2040.writeUint32(reg | ATOMIC_SET, 0x30);
      expect(rp2040.readUint32(reg)).toBe(0x3c);
      rp2040.writeUint32(reg | ATOMIC_XOR, 0x0c);
      expect(rp2040.readUint32(reg)).toBe(0x30);
    }
  });

  it('INTR에 쓴 1인 비트만 지우고 INTS 쓰기는 값을 바꾸지 않는다', () => {
    const rp2040 = wrapOnce();
    rp2040.writeUint32(PWM_INTS, 1);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    rp2040.writeUint32(PWM_INTR | ATOMIC_XOR, 0x02);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    rp2040.writeUint32(PWM_INTR | ATOMIC_XOR, 0x01);
    expect(rp2040.readUint32(PWM_INTR)).toBe(0);
  });

  it('리셋하면 INTR·INTE·INTF가 0이 되고 IRQ 라인이 내려간다', () => {
    const rp2040 = wrapOnce();
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.PWM_WRAP) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(PWM_INTE, 1);
    rp2040.writeUint32(PWM_INTF, 2);
    expect(level).toBe(true);
    rp2040.pwm.reset();
    expect(level).toBe(false);
    expect([PWM_INTR, PWM_INTE, PWM_INTF].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0, 0]);
  });
});

describe('RPPWM: 원자적 별칭 쓰기 결과가 비트 31을 켜도 부호 없는 값으로 읽는다', () => {
  it.each([
    { alias: 'XOR', bits: ATOMIC_XOR },
    { alias: 'SET', bits: ATOMIC_SET },
  ])('CH0_CC에 $alias 별칭으로 0x80000000을 쓰면 0x80000000으로 읽는다', ({ bits }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CH0_CC | bits, 0x80000000);
    expect(rp2040.readUint32(CH0_CC)).toBe(0x80000000);
  });
});
