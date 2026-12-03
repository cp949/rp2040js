// 전송 시퀀스(트리거부터 완료·중단까지)의 수명 규칙을 버스 경계에서 고정한다.
// 대상: 길이 0, 중단, 전송 알람과 TREQ 변경, CHAN_ABORT·MULTI_CHAN_TRIGGER·FIFO_LEVELS 레지스터, 리셋과 IRQ_QUIET.
// 가상 시계(MockClock)로 진행해 결정적이다. 규칙은 docs/design/16-dma-sequence.md에 있다.
// 경계: 채널 체이닝과 인터럽트 레지스터는 dma.spec.ts, sniffer는 dma-sniffer-bus.spec.ts에 둔다.
// 모듈 경계(가짜 moveOne·nextDelay)에서 보는 같은 규칙은 src/dma-sequence.spec.ts에 있다.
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
import { RP2040 } from '../rp2040.js';
import { bit } from '../utils/bit.js';
import { DREQChannel } from './dma.js';

const MULTI_CHAN_TRIGGER = 0x50000430;
const FIFO_LEVELS = 0x50000440;
const CHAN_ABORT = 0x50000444;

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
