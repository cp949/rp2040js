// UartRxTimeout의 알람 상태를 가상 시계(MockClock)와 콜백 기록으로 확인한다.
// 칩 모델과 UART 레지스터 없이 `periodNanos`·`canRaise`·`setInterrupt`만 가짜로 둔다. Vitest의 Node 환경에서 실행한다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { UartRxTimeout } from './uart-rx-timeout.js';

/**
 * 가짜 콜백과 기록을 만든다. 시간 초과 길이는 기본 100 µs이고 `MockClock.advance(n)`은 n µs다.
 * `interrupts`는 `setInterrupt`가 받은 값을 부른 순서대로 쌓는다.
 */
function setup({ periodNanos = 100_000 } = {}) {
  const clock = new MockClock();
  const state = { periodNanos, canRaise: true, interrupts: [] as boolean[] };
  const timeout = new UartRxTimeout({
    clock,
    periodNanos: () => state.periodNanos,
    canRaise: () => state.canRaise,
    setInterrupt: (raised) => state.interrupts.push(raised),
  });
  return { clock, timeout, state };
}

describe('UartRxTimeout: 알람', () => {
  it('restart() 뒤 시간 초과 길이가 지나면 RTINTR를 켠다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(99);
    expect(state.interrupts).toEqual([]);
    clock.advance(1);
    expect(state.interrupts).toEqual([true]);
  });

  it('울린 뒤에는 새 문자를 받을 때까지 다시 켜지지 않는다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(1000);
    expect(state.interrupts).toEqual([true]);
  });

  it('새 문자를 받으면 시간을 처음부터 다시 센다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(60);
    timeout.restart();
    clock.advance(60);
    expect(state.interrupts).toEqual([]);
    clock.advance(40);
    expect(state.interrupts).toEqual([true]);
  });

  it('켤 수 없는 상태(UART 꺼짐, FIFO 빔)이면 울려도 RTINTR를 켜지 않는다', () => {
    const { clock, timeout, state } = setup();
    state.canRaise = false;
    timeout.restart();
    clock.advance(1000);
    expect(state.interrupts).toEqual([]);
  });

  it('cancel()은 알람을 취소하고 RTINTR를 내린다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    timeout.cancel();
    expect(state.interrupts).toEqual([false]);
    clock.advance(1000);
    expect(state.interrupts).toEqual([false]);
  });

  it('cancel()은 켜진 RTINTR도 내린다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(100);
    timeout.cancel();
    expect(state.interrupts).toEqual([true, false]);
  });

  it('시간 초과 길이가 0이면 세지 않고 RTINTR를 내린다', () => {
    const { clock, timeout, state } = setup({ periodNanos: 0 });
    timeout.restart();
    clock.advance(1000);
    expect(state.interrupts).toEqual([false]);
  });
});

describe('UartRxTimeout: reschedule()', () => {
  it('알람이 걸려 있으면 마지막 수신 시각을 기준으로 남은 시간을 다시 맞춘다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(50);
    state.periodNanos = 200_000;
    timeout.reschedule();
    clock.advance(149);
    expect(state.interrupts).toEqual([]);
    clock.advance(1);
    expect(state.interrupts).toEqual([true]);
  });

  it('새 길이가 이미 지났으면 바로 RTINTR를 켠다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(50);
    state.periodNanos = 40_000;
    timeout.reschedule();
    expect(state.interrupts).toEqual([true]);
  });

  it('새 길이가 지났어도 켤 수 없는 상태이면 켜지 않는다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(50);
    state.periodNanos = 40_000;
    state.canRaise = false;
    timeout.reschedule();
    expect(state.interrupts).toEqual([]);
  });

  it('알람이 걸려 있지 않으면 아무것도 하지 않는다', () => {
    const { clock, timeout, state } = setup();
    timeout.reschedule();
    clock.advance(1000);
    expect(state.interrupts).toEqual([]);
  });

  it('이미 울린 뒤에는 다시 걸지 않는다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    clock.advance(100);
    state.periodNanos = 500_000;
    timeout.reschedule();
    clock.advance(1000);
    expect(state.interrupts).toEqual([true]);
  });

  it('길이가 0으로 바뀌면 알람을 취소하고 RTINTR를 내린다', () => {
    const { clock, timeout, state } = setup();
    timeout.restart();
    state.periodNanos = 0;
    timeout.reschedule();
    clock.advance(1000);
    expect(state.interrupts).toEqual([false]);
  });
});
