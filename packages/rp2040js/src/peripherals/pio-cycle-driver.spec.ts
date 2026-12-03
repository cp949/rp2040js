// PioClockDivider와 PioCycleDriver를 칩과 상태 머신 없이 확인한다. Vitest의 Node 환경에서 실행한다.
// 가상 시계는 시각과 알람 예약을 손으로 정하는 가짜를 쓴다. 상태 머신은 호출을 세는 가짜다.
// 규칙은 docs/design/04-pio-timing.md의 "사이클 모델", 레지스터와 명령 단위 동작은 pio-instructions.spec.ts, pio-timing.spec.ts가 확인한다.
import { describe, expect, it } from 'vitest';
import type { IClock } from '../clock/clock.js';
import { PioClockDivider, PioCycleDriver } from './pio-cycle-driver.js';
import type { PioCycleMachine } from './pio-cycle-driver.js';

const SYS_HZ = 125_000_000; // 사이클 하나가 8 ns다.
const CYCLE_NS = 8;

describe('PioClockDivider', () => {
  it('CLKDIV 값은 INT와 FRAC만 남겨 읽는다', () => {
    const divider = new PioClockDivider();
    expect(divider.read()).toBe(1 << 16);
    divider.write((3 << 16) | (0x80 << 8) | 0xff);
    expect(divider.read()).toBe((3 << 16) | (0x80 << 8));
  });

  it.each([
    [0x8000, 0x40, 0x80004000],
    [0xffff, 0xff, 0xffffff00],
  ])('INT %i(32768 이상)도 CLKDIV를 부호 없는 32비트로 읽는다', (int, frac, expected) => {
    const divider = new PioClockDivider();
    divider.write((int << 16) | (frac << 8));
    expect(divider.read()).toBe(expected);
  });

  it('분주비 1.5는 3사이클에 틱 2번을 낸다', () => {
    const divider = new PioClockDivider();
    divider.write((1 << 16) | (0x80 << 8));
    expect([divider.advance(1), divider.advance(1), divider.advance(1)]).toEqual([0, 1, 1]);
  });

  it('INT 0은 65536이다', () => {
    const divider = new PioClockDivider();
    divider.write(0);
    expect(divider.advance(65535)).toBe(0);
    expect(divider.advance(1)).toBe(1);
  });

  it('restart()는 누산값을 0으로 되돌린다', () => {
    const divider = new PioClockDivider();
    divider.write(4 << 16);
    divider.advance(3);
    divider.restart();
    expect(divider.advance(3)).toBe(0);
  });

  it('write()는 누산값이 새 분주비를 넘으면 한 번 낼 수 있는 값으로 줄인다', () => {
    const divider = new PioClockDivider();
    divider.write(100 << 16);
    divider.advance(99); // 누산값 99 x 256
    divider.write(2 << 16);
    // 누산값이 분주비(2.0) 바로 아래로 줄어 다음 사이클에 틱을 한 번 낸다.
    expect([divider.advance(1), divider.advance(1), divider.advance(1)]).toEqual([1, 0, 1]);
  });

  it('cyclesUntil()은 다음 틱까지의 사이클 수를 올림하고 최소 1이다', () => {
    const divider = new PioClockDivider();
    divider.write((2 << 16) | (0x80 << 8)); // 2.5
    expect(divider.cyclesUntil(1)).toBe(3);
    expect(divider.cyclesUntil(2)).toBe(5);
    divider.advance(1); // 누산값 1.0
    expect(divider.cyclesUntil(1)).toBe(2);
    divider.write(1 << 16);
    divider.restart();
    expect(divider.cyclesUntil(0)).toBe(1);
  });
});

/** 시각을 직접 정하고 알람 예약을 기록하는 가짜 가상 시계 */
function createFakeClock() {
  const fake = {
    nanos: 0,
    scheduled: null as number | null,
    callback: () => {},
    createAlarm(callback: () => void) {
      fake.callback = callback;
      return {
        schedule: (deltaNanos: number) => {
          fake.scheduled = deltaNanos;
        },
        cancel: () => {
          fake.scheduled = null;
        },
      };
    },
  };
  return fake satisfies IClock & Record<string, unknown>;
}

function createMachine(cyclesUntilAction = 1, enabled = true) {
  const machine = {
    enabled,
    divider: new PioClockDivider(),
    steps: 0,
    cyclesUntilAction: () => cyclesUntilAction,
    step: () => {
      machine.steps++;
    },
    setCycles: (cycles: number) => {
      cyclesUntilAction = cycles;
    },
  } satisfies PioCycleMachine & Record<string, unknown>;
  return machine;
}

function setup(machines: ReturnType<typeof createMachine>[] = [createMachine()], hz = SYS_HZ) {
  const clock = createFakeClock();
  const state = { hz, stepped: 0 };
  const driver = new PioCycleDriver({
    clock,
    frequency: () => state.hz,
    machines,
    onStepped: () => state.stepped++,
  });
  return { clock, driver, machines, state };
}

describe('PioCycleDriver: advance()', () => {
  it('지난 시각만큼 사이클을 진행하고(WFI처럼 크게 건너뛰어도) 켜진 머신은 틱마다 한 사이클을 실행하며 onStepped는 한 번 부른다', () => {
    const { clock, driver, machines, state } = setup();
    clock.nanos = 1000 * CYCLE_NS;
    driver.advance();
    expect(machines[0].steps).toBe(1000);
    expect(state.stepped).toBe(1);
  });

  it('같은 시각에 다시 부르면 아무것도 하지 않는다', () => {
    const { clock, driver, machines, state } = setup();
    clock.nanos = 10 * CYCLE_NS;
    driver.advance();
    driver.advance();
    expect(machines[0].steps).toBe(10);
    expect(state.stepped).toBe(1);
  });

  it('꺼진 머신은 분주기가 틱을 내도 실행하지 않는다', () => {
    // 분주비 1이라 켜져 있었다면 3사이클에 3번 실행한다.
    const off = createMachine(1, false);
    const { clock, driver } = setup([off]);
    clock.nanos = 3 * CYCLE_NS;
    driver.advance();
    expect(off.steps).toBe(0);
    off.enabled = true;
    clock.nanos = 4 * CYCLE_NS;
    driver.advance();
    expect(off.steps).toBe(1);
  });

  it('꺼진 머신도 분주기는 돌고, 켜면 쌓인 누산값을 이어서 쓴다', () => {
    // 분주비 4: 꺼진 2사이클 동안 누산값이 절반 쌓이고, 켠 뒤 2사이클에 첫 틱이 나온다.
    const off = createMachine(1, false);
    off.divider.write(4 << 16);
    const { clock, driver } = setup([off]);
    clock.nanos = 2 * CYCLE_NS;
    driver.advance();
    expect(off.steps).toBe(0);
    off.enabled = true;
    clock.nanos = 4 * CYCLE_NS;
    driver.advance();
    expect(off.steps).toBe(1);
  });

  it('분주비가 큰 머신은 분주기가 낸 틱 수만큼만 실행한다', () => {
    const slow = createMachine();
    slow.divider.write((2 << 16) | (0x80 << 8)); // 2.5
    const { clock, driver } = setup([slow, createMachine()]);
    clock.nanos = 10 * CYCLE_NS;
    driver.advance();
    expect(slow.steps).toBe(4);
  });

  it('틱이 없으면 onStepped를 부르지 않는다', () => {
    const idle = createMachine();
    idle.divider.write(100 << 16);
    const { clock, driver, state } = setup([idle]);
    clock.nanos = 10 * CYCLE_NS;
    driver.advance();
    expect(state.stepped).toBe(0);
  });

  it('clk_sys 주파수가 0 이하이면 진행하지 않고 기준 시각만 옮긴다', () => {
    const { clock, driver, machines } = setup([createMachine()], 0);
    clock.nanos = 100;
    driver.advance();
    expect(machines[0].steps).toBe(0);
    driver.frequencyChanged(SYS_HZ);
    clock.nanos = 100 + 3 * CYCLE_NS;
    driver.advance();
    expect(machines[0].steps).toBe(3);
  });
});

describe('PioCycleDriver: schedule()와 알람', () => {
  it('켜진 머신 중 가장 이른 동작까지의 시간에 알람을 건다', () => {
    const { driver, clock } = setup([createMachine(5), createMachine(3), createMachine(1, false)]);
    driver.schedule();
    expect(clock.scheduled).toBe(3 * CYCLE_NS);
  });

  it('켜진 머신이 없으면 알람을 걸지 않는다', () => {
    const { driver, clock } = setup([createMachine(1, false)]);
    driver.schedule();
    expect(clock.scheduled).toBeNull();
  });

  it('clk_sys 주파수가 0 이하이면 알람을 걸지 않는다', () => {
    const { driver, clock } = setup([createMachine()], 0);
    driver.schedule();
    expect(clock.scheduled).toBeNull();
  });

  it('알람이 불리면 그 시각까지 진행하고 다음 알람을 건다', () => {
    const machine = createMachine(5);
    const { driver, clock } = setup([machine]);
    driver.schedule();
    clock.nanos = 5 * CYCLE_NS;
    clock.callback();
    expect(machine.steps).toBe(5);
    expect(clock.scheduled).toBe(5 * CYCLE_NS);
  });

  it('알람은 시각의 부동소수점 오차와 무관하게 겨냥한 사이클까지 진행한다', () => {
    const machine = createMachine(5);
    const { driver, clock } = setup([machine]);
    driver.schedule();
    // 시각이 사이클 경계에 1 ns 못 미쳐도 알람이 겨냥한 사이클(5)까지 진행한다.
    clock.nanos = 5 * CYCLE_NS - 1;
    clock.callback();
    expect(machine.steps).toBe(5);
  });

  it('시각만 쓰는 advance()는 경계에 못 미친 마지막 사이클을 실행하지 않는다', () => {
    const machine = createMachine();
    const { driver, clock } = setup([machine]);
    clock.nanos = 5 * CYCLE_NS - 1;
    driver.advance();
    expect(machine.steps).toBe(4);
  });

  it('부동소수점 오차 범위의 모자람은 같은 사이클로 본다', () => {
    const machine = createMachine();
    const { driver, clock } = setup([machine], 48_000_000);
    clock.nanos = (3 * 1e9) / 48_000_000 - 1e-9;
    driver.advance();
    expect(machine.steps).toBe(3);
  });

  it('cancel()은 알람을 취소하지만 사이클 기준은 그대로 둔다', () => {
    const machine = createMachine(5);
    const { driver, clock } = setup([machine]);
    clock.nanos = 3 * CYCLE_NS;
    driver.schedule();
    driver.cancel();
    expect(clock.scheduled).toBeNull();
    // 기준 시각이 0이라 7사이클이 모두 실행된다. reset()이었다면 기준이 3사이클로 옮겨져 4가 된다.
    clock.nanos = 7 * CYCLE_NS;
    driver.advance();
    expect(machine.steps).toBe(7);
  });
});

describe('PioCycleDriver: frequencyChanged()와 reset()', () => {
  it('바뀌기 전 주파수로 지금까지의 사이클을 반영하고 새 주파수로 이어간다', () => {
    const machine = createMachine();
    const { driver, clock } = setup([machine]);
    clock.nanos = 5 * CYCLE_NS;
    driver.frequencyChanged(250_000_000); // 사이클 4 ns
    expect(machine.steps).toBe(5);
    clock.nanos += 4 * 3;
    driver.advance();
    expect(machine.steps).toBe(8);
  });

  it('사이클 중간에 바뀌면 남은 부분은 버린다', () => {
    const machine = createMachine();
    const { driver, clock } = setup([machine]);
    clock.nanos = 5 * CYCLE_NS + 7; // 5사이클 하고 7 ns
    driver.frequencyChanged(250_000_000);
    clock.nanos += 3; // 새 주파수로 4 ns가 안 지났다
    driver.advance();
    expect(machine.steps).toBe(5);
    clock.nanos += 1;
    driver.advance();
    expect(machine.steps).toBe(6);
  });

  it('바뀐 뒤 알람은 새 주파수의 사이클 길이로 건다', () => {
    const { driver, clock } = setup([createMachine(2)]);
    clock.nanos = 100;
    driver.frequencyChanged(250_000_000);
    expect(clock.scheduled).toBe(2 * 4);
  });

  it('reset()은 알람을 취소하고 지금 시각과 지금 주파수로 기준을 다시 잡는다', () => {
    const machine = createMachine(5);
    const { driver, clock, state } = setup([machine]);
    driver.schedule();
    clock.nanos = 3 * CYCLE_NS;
    state.hz = 250_000_000;
    driver.reset();
    expect(clock.scheduled).toBeNull();
    expect(machine.steps).toBe(0);
    clock.nanos += 4 * 2;
    driver.advance();
    expect(machine.steps).toBe(2);
  });
});
