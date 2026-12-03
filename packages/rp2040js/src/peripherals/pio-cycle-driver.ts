import type { IAlarm, IClock } from '../clock/clock.js';

// PIO의 가상 시계와 clk_sys 사이클을 잇는 분주기와 구동기.
// 규칙은 docs/design/04-pio-timing.md의 "사이클 모델"에 있다.
// 칩 모델과 `StateMachine`을 import하지 않고 가상 시계, clk_sys 주파수 조회, 머신 목록만 받는다.

/** CLKDIV 한 비트를 1/256 clk_sys 사이클로 환산한 분주기 단위 */
const DIVIDER_UNIT = 256;

/**
 * 상태 머신 하나의 CLKDIV와 분주기 누산값.
 * 사이클마다 256을 더하고 CLKDIV에 닿으면 빼며 틱을 낸다. 1차 델타-시그마 분주기와 같다(§3.5.5).
 */
export class PioClockDivider {
  private int = 1;
  private frac = 0;
  /** 누산값. 단위는 CLKDIV.FRAC과 같은 1/256 clk_sys 사이클이다. */
  private acc = 0;

  /** CLKDIV를 1/256 사이클 단위로 환산한 값. INT=0은 65536이다(표 390). */
  private get divisor() {
    return (this.int || 65536) * DIVIDER_UNIT + this.frac;
  }

  /** CLKDIV 레지스터 값(INT [31:16], FRAC [15:8]). INT가 32768 이상이어도 부호 없는 32비트로 돌려준다. */
  read() {
    return ((this.int << 16) | (this.frac << 8)) >>> 0;
  }

  /** CLKDIV를 쓴다. 분주기는 멈추지 않고 이어서 돈다. 누산값이 새 분주비를 넘으면 다음 사이클에 한 번 낸다. */
  write(value: number) {
    this.frac = (value >>> 8) & 0xff;
    this.int = value >>> 16;
    this.acc = Math.min(this.acc, this.divisor - 1);
  }

  /** 분주기 위상을 0으로 되돌린다(CTRL.CLKDIV_RESTART). */
  restart() {
    this.acc = 0;
  }

  /** clk_sys를 `cycles` 사이클 진행시키고 그동안 분주기가 낸 클록 인에이블 수를 돌려준다. */
  advance(cycles: number) {
    const total = this.acc + DIVIDER_UNIT * cycles;
    const divisor = this.divisor;
    const ticks = Math.floor(total / divisor);
    this.acc = total - ticks * divisor;
    return ticks;
  }

  /** 지금부터 `ticks`번째 클록 인에이블이 나오는 사이클까지의 clk_sys 사이클 수. 최소 1이다. */
  cyclesUntil(ticks: number) {
    return Math.max(1, Math.ceil((ticks * this.divisor - this.acc) / DIVIDER_UNIT));
  }
}

/** `PioCycleDriver`가 구동하는 상태 머신 한 개가 갖춰야 하는 것 */
export interface PioCycleMachine {
  /** CTRL.SM_ENABLE. 꺼진 머신도 분주기는 돈다. */
  readonly enabled: boolean;

  /** CLKDIV와 분주기 누산값 */
  readonly divider: PioClockDivider;

  /** 다음에 이 머신이 상태를 바꾸는 사이클까지 필요한 clk_sys 사이클 수 */
  cyclesUntilAction(): number;

  /** 분주기가 클록 인에이블을 낸 사이클 하나를 실행한다. */
  step(): void;
}

/** `PioCycleDriver`가 칩 모델 대신 받는 가상 시계, clk_sys 주파수 조회, 상태 머신 목록, 알림 콜백 */
export interface PioCycleDriverOptions {
  /** 알람을 만들고 현재 시각(ns)을 알려 주는 가상 시계 */
  clock: IClock;

  /** 지금의 clk_sys 주파수(Hz) */
  frequency: () => number;

  /** 구동할 상태 머신. 번호 순서대로 한 사이클을 실행한다. */
  machines: readonly PioCycleMachine[];

  /** 상태 머신이 한 사이클 이상 실행된 뒤에 부른다. 바뀐 핀을 GPIO에 알리는 데 쓴다. */
  onStepped: () => void;
}

/**
 * 가상 시계 시각을 clk_sys 사이클로 바꿔 분주기와 상태 머신을 진행하고, 다음 동작 시각에 알람을 건다.
 * 사이클 번호는 `baseNanos`(clk_sys가 바뀐 시각) 기준이다.
 */
export class PioCycleDriver {
  private readonly options: PioCycleDriverOptions;
  /**
   * 다음 상태 머신 동작 시각까지 거는 가상 시계 알람.
   * 알람이 불리면 시각을 역산한 값과 무관하게 겨냥한 사이클까지 진행한다.
   * 역산만 쓰면 큰 시각에서 부동소수점 오차로 0사이클이 나와 같은 시각에 알람이 끝없이 다시 걸린다.
   */
  private readonly alarm: IAlarm;
  /** 사이클 번호 0의 가상 시각(ns). clk_sys가 바뀐 시각이다. */
  private baseNanos: number;
  /** `baseNanos` 이후 분주기와 상태 머신에 반영한 clk_sys 사이클 수 */
  private syncedCycles = 0;
  /** 알람이 겨냥한 사이클 번호(`baseNanos` 기준) */
  private alarmCycle = 0;
  /** `baseNanos` 이후의 사이클 길이를 정하는 clk_sys 주파수(Hz) */
  private sysFreq: number;

  constructor(options: PioCycleDriverOptions) {
    this.options = options;
    this.baseNanos = options.clock.nanos;
    this.sysFreq = options.frequency();
    this.alarm = options.clock.createAlarm(() => {
      this.advanceTo(this.alarmCycle);
      this.schedule();
    });
  }

  /** 알람을 취소하고 사이클 기준을 지금 시각과 지금 주파수로 다시 잡는다. */
  reset() {
    this.alarm.cancel();
    this.baseNanos = this.options.clock.nanos;
    this.syncedCycles = 0;
    this.alarmCycle = 0;
    this.sysFreq = this.options.frequency();
  }

  /** 알람만 취소한다. 사이클 기준은 그대로 둔다. */
  cancel() {
    this.alarm.cancel();
  }

  /**
   * 가상 시계의 현재 시각까지 clk_sys 사이클을 진행한다.
   * 분주기는 SM_ENABLE과 무관하게 돌고, 켜진 상태 머신은 분주기가 낸 틱마다 한 사이클을 실행한다(§3.5.5).
   */
  advance() {
    this.advanceTo(0);
  }

  /** 켜진 상태 머신 중 가장 이른 동작 시각에 알람을 건다. 켜진 머신이 없으면 알람을 걸지 않는다. */
  schedule() {
    this.alarm.cancel();
    if (this.sysFreq <= 0) {
      return;
    }
    let cycles = Infinity;
    for (const machine of this.options.machines) {
      if (machine.enabled) {
        cycles = Math.min(cycles, machine.cyclesUntilAction());
      }
    }
    if (cycles === Infinity) {
      return;
    }
    this.alarmCycle = this.syncedCycles + cycles;
    const target = this.baseNanos + (this.alarmCycle * 1e9) / this.sysFreq;
    this.alarm.schedule(Math.max(0, target - this.options.clock.nanos));
  }

  /**
   * clk_sys 주파수가 `hz`로 바뀌었다. 바뀌기 전 주파수로 지금까지의 사이클을 반영한 뒤 새 주파수로 이어간다.
   * 사이클 중간에 바뀌면 남은 부분은 버린다.
   */
  frequencyChanged(hz: number) {
    this.advance();
    this.sysFreq = hz;
    this.baseNanos = this.options.clock.nanos;
    this.syncedCycles = 0;
    this.schedule();
  }

  /** 시각에서 구한 사이클과 `minCycle` 중 큰 쪽까지 진행한다. 주파수가 0 이하면 기준만 지금으로 옮긴다. */
  private advanceTo(minCycle: number) {
    const { sysFreq } = this;
    const nanos = this.options.clock.nanos;
    if (sysFreq <= 0) {
      this.baseNanos = nanos;
      this.syncedCycles = 0;
      return;
    }
    // 사이클 경계 시각은 baseNanos에서 매번 곱해 구한다. 더해 나가면 오차가 쌓인다.
    // 알람은 사이클 경계 시각에 불려서 나눗셈 결과가 정수에 가깝다. 부동소수점 오차만 흡수한다.
    const elapsed = Math.floor(((nanos - this.baseNanos) * sysFreq) / 1e9 + 1e-6);
    const cycles = Math.max(elapsed, minCycle) - this.syncedCycles;
    if (cycles <= 0) {
      return;
    }
    this.syncedCycles += cycles;
    let executed = false;
    for (const machine of this.options.machines) {
      let ticks = machine.divider.advance(cycles);
      if (machine.enabled) {
        for (; ticks > 0; ticks--) {
          machine.step();
          executed = true;
        }
      }
    }
    if (executed) {
      this.options.onStepped();
    }
  }
}
