import { IAlarm } from '../clock/clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';
import { DateFields, dayNumber, fromSeconds, toSeconds } from './rtc-calendar.js';

const RTC_CLKDIV_M1 = 0x00;
const RTC_SETUP0 = 0x04;
const RTC_SETUP1 = 0x08;
const RTC_CTRL = 0x0c;
const IRQ_SETUP_0 = 0x10;
const IRQ_SETUP_1 = 0x14;
const RTC_RTC1 = 0x18;
const RTC_RTC0 = 0x1c;
// RTC_INTE·RTC_INTF·RTC_INTS는 InterruptRegisters가 RTC_INTR 다음의 표준 배치로 맡는다.
const RTC_INTR = 0x20;

const CLKDIV_M1_MASK = 0xffff;

const RTC_ENABLE_BITS = 0x01;
const RTC_ACTIVE_BITS = 0x2;
const RTC_LOAD_BITS = 0x10;
const RTC_FORCE_NOTLEAPYEAR_BITS = 0x100;

// 1초 틱 주기는 (CLKDIV_M1 + 1) / clk_rtc초다(§4.8.4). clk_rtc는 클록 트리(`clocks.frequency('rtc')`)에서 읽는다.
// RTC_ACTIVE는 RTC_ENABLE 쓰기가 clk_rtc 영역에 닿는 시간(clk_rtc 2주기, §4.8.4)만큼 늦게 따른다.
const ACTIVE_DELAY_CLK_RTC_CYCLES = 2;

// IRQ_SETUP_0(표 578). MATCH_ACTIVE(29)는 읽기 전용이라 저장하지 않는다.
const IRQ_SETUP_0_MATCH_ACTIVE = 1 << 29;
const IRQ_SETUP_0_MATCH_ENA = 1 << 28;
const IRQ_SETUP_0_YEAR_ENA = 1 << 26;
const IRQ_SETUP_0_MONTH_ENA = 1 << 25;
const IRQ_SETUP_0_DAY_ENA = 1 << 24;
const IRQ_SETUP_0_MASK = 0x17ffff1f;
// IRQ_SETUP_1(표 579)
const IRQ_SETUP_1_DOTW_ENA = 1 << 31;
const IRQ_SETUP_1_HOUR_ENA = 1 << 30;
const IRQ_SETUP_1_MIN_ENA = 1 << 29;
const IRQ_SETUP_1_SEC_ENA = 1 << 28;
const IRQ_SETUP_1_MASK = 0xf71f3f3f;

// 일치하는 시각을 찾는 탐색 단계 수 상한. 한 단계는 월·일·시·분·초 경계 하나로 옮기는 것이다.
// 일치하는 시각이 있는 알람은 이 안에서 찾는다. 2월 29일과 요일을 함께 맞추는 알람도 약 1,200단계다.
// 일치하는 시각이 없는 알람이 보는 기간은 필드에 따라 다르다. 2월 30일은 약 500년, 25시는 약 2년이다.
const MAX_MATCH_SEARCH_STEPS = 20000;

// SETUP_0(표 573): YEAR[23:12], MONTH[11:8], DAY[4:0]. SETUP_1(표 574): DOTW[26:24], HOUR[20:16], MIN[13:8], SEC[5:0]
const SETUP_0_WRITE_BITS = 0x00ffff1f;
const SETUP_1_WRITE_BITS = 0x071f3f3f;
const SETUP_0_YEAR_SHIFT = 12;
const SETUP_0_YEAR_MASK = 0xfff;
const SETUP_0_MONTH_SHIFT = 8;
const SETUP_0_MONTH_MASK = 0xf;
const SETUP_0_DAY_SHIFT = 0;
const SETUP_0_DAY_MASK = 0x1f;

const SETUP_1_DOTW_SHIFT = 24;
const SETUP_1_DOTW_MASK = 0x7;
const SETUP_1_HOUR_SHIFT = 16;
const SETUP_1_HOUR_MASK = 0x1f;
const SETUP_1_MIN_SHIFT = 8;
const SETUP_1_MIN_MASK = 0x3f;
const SETUP_1_SEC_SHIFT = 0;
const SETUP_1_SEC_MASK = 0x3f;

const RTC_0_YEAR_SHIFT = 12;
const RTC_0_YEAR_MASK = 0xfff;
const RTC_0_MONTH_SHIFT = 8;
const RTC_0_MONTH_MASK = 0xf;
const RTC_0_DAY_SHIFT = 0;
const RTC_0_DAY_MASK = 0x1f;

const RTC_1_DOTW_SHIFT = 24;
const RTC_1_DOTW_MASK = 0x7;
const RTC_1_HOUR_SHIFT = 16;
const RTC_1_HOUR_MASK = 0x1f;
const RTC_1_MIN_SHIFT = 8;
const RTC_1_MIN_MASK = 0x3f;
const RTC_1_SEC_SHIFT = 0;
const RTC_1_SEC_MASK = 0x3f;

/** 알람 일치에 쓰는 필드. enable가 꺼진 필드는 undefined다. */
interface AlarmFields {
  year?: number;
  month?: number;
  day?: number;
  dotw?: number;
  hour?: number;
  min?: number;
  sec?: number;
}

type MatchUnit = 'sec' | 'min' | 'hour' | 'day' | 'month' | 'year';

/** 알람 탐색과 달력 계산에 쓰는 단위 길이(초) */
const SECONDS_PER = { min: 60, hour: 3600, day: 86_400 } as const;

export class RP2040RTC extends BasePeripheral implements Peripheral {
  setup0 = 0;
  setup1 = 0;
  /** 저장하는 비트는 RTC_ENABLE(0)과 FORCE_NOTLEAPYEAR(8)다. RTC_ACTIVE는 읽을 때 만들고 LOAD는 저장하지 않는다. */
  ctrl = 0;
  clkdivM1 = 0;

  /**
   * RTC가 센 시각의 기준점. 틱이 지난 시각은 `baselineSeconds`에 `elapsedTicks`를 더해 구한다.
   * `baselineNanos`는 기준점이 된 가상 시계 시각이고 정수 나노초다.
   * 소수 나노초면 반올림 때문에 알람 시각에 이전 틱으로 계산할 수 있고, 그러면 같은 시각에 알람을 다시 예약해 가상 시계가 멈춘다.
   */
  private baselineFields: DateFields = { year: 0, month: 0, day: 0, hour: 0, min: 0, sec: 0 };
  private baselineSeconds = 0;
  baselineNanos = 0;

  /**
   * 펌웨어가 LOAD한 요일에서 달력으로 계산한 요일을 뺀 값.
   * RTC는 요일을 날짜에서 계산하지 않고 하루마다 올리기만 한다(§4.8.1.1).
   */
  private dotwOffset = 0;

  /** 마지막으로 반영한 clk_rtc(Hz). 클록이 바뀌면 이전 값으로 틱을 합친 뒤에 바꾼다. */
  private clkRtcHz: number;

  /** RTC_ENABLE이 마지막으로 바뀐 가상 시각과 그때의 RTC_ACTIVE. 지연 동안 RTC_ACTIVE는 이전 값이다. */
  private activeChangedAt = -Infinity;
  private activeBefore = false;

  /** RTC_0을 읽을 때 래치한 RTC_1 값. RTC_0을 읽은 적이 없으면 null이다. */
  private latchedRtc1: number | null = null;

  private irqSetup0 = 0;
  private irqSetup1 = 0;
  /** raw는 래치가 아니라 알람 일치 수준이다. updateAlarm이 일치 여부를 assign으로 반영한다. */
  readonly interrupts: InterruptRegisters;
  private readonly alarm: IAlarm;

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    this.interrupts = new InterruptRegisters((irq, level) => this.rp2040.setInterrupt(irq, level), {
      bits: 1,
      intr: RTC_INTR,
      irq: IRQ.RTC,
      clear: [],
    });
    this.alarm = rp2040.clock.createAlarm(() => this.updateAlarm());
    this.clkRtcHz = rp2040.clocks.frequency('rtc');
    rp2040.clocks.onChange('rtc', (hz) => {
      // 이미 센 틱은 이전 clk_rtc로 합친 뒤에 새 값으로 센다
      this.sync();
      this.clkRtcHz = hz;
      this.updateAlarm();
    });
  }

  /**
   * 레지스터와 알람을 리셋값으로 돌리고 예약한 알람을 취소한다.
   * RTC_0·RTC_1의 리셋값은 데이터시트에 undef라 0으로 둔다(가정).
   */
  reset() {
    this.alarm.cancel();
    this.setup0 = 0;
    this.setup1 = 0;
    this.ctrl = 0;
    this.clkdivM1 = 0;
    this.setBaseline({ year: 0, month: 0, day: 0, hour: 0, min: 0, sec: 0 }, 0);
    this.irqSetup0 = 0;
    this.irqSetup1 = 0;
    this.clkRtcHz = this.rp2040.clocks.frequency('rtc');
    this.activeChangedAt = -Infinity;
    this.activeBefore = false;
    this.latchedRtc1 = null;
    this.interrupts.reset();
  }

  /**
   * RTC_ACTIVE 값. RTC_ENABLE이 바뀐 뒤 clk_rtc 2주기가 지나야 새 값을 따른다.
   * 가정: 데이터시트는 쓰기가 2 clk_rtc 주기 늦게 닿는다고만 쓴다. 시각을 세는 시작은 쓴 시각으로 두고 RTC_ACTIVE만 늦춘다.
   */
  private get active() {
    const delay = (ACTIVE_DELAY_CLK_RTC_CYCLES * 1e9) / this.clkRtcHz;
    return this.rp2040.clock.nanos - this.activeChangedAt >= delay
      ? this.enabled
      : this.activeBefore;
  }

  private get enabled() {
    return !!(this.ctrl & RTC_ENABLE_BITS);
  }

  private get forceNotLeap() {
    return !!(this.ctrl & RTC_FORCE_NOTLEAPYEAR_BITS);
  }

  /** 1초 틱의 가상 시계 길이(ns). */
  private get tickNanos() {
    return ((this.clkdivM1 + 1) * 1e9) / this.clkRtcHz;
  }

  /** 기준점 뒤에 지난 틱 수. RTC_ENABLE이 꺼져 있으면 시각이 멈춘다(§4.8.4). */
  private get elapsedTicks() {
    if (!this.enabled) {
      return 0;
    }
    // 부동소수점 오차로 경계 직전 값이 나오지 않게 아주 작은 값을 더한다
    return Math.floor((this.rp2040.clock.nanos - this.baselineNanos) / this.tickNanos + 1e-9);
  }

  private get nowSeconds() {
    return this.baselineSeconds + this.elapsedTicks;
  }

  private get nowFields(): DateFields {
    const ticks = this.elapsedTicks;
    return ticks === 0
      ? this.baselineFields
      : fromSeconds(this.baselineSeconds + ticks, this.forceNotLeap);
  }

  /** 지난 틱을 기준점에 합친다. 분주비나 윤년 규칙처럼 틱을 세는 방식이 바뀌기 전에 부른다. */
  private sync() {
    const ticks = this.elapsedTicks;
    if (ticks === 0) {
      return;
    }
    this.baselineSeconds += ticks;
    this.baselineFields = fromSeconds(this.baselineSeconds, this.forceNotLeap);
    this.baselineNanos = Math.floor(this.baselineNanos + ticks * this.tickNanos);
  }

  /** seconds 시각의 요일. 0이 일요일이다. */
  private dotwAt(seconds: number) {
    return (((dayNumber(seconds) + this.dotwOffset) % 7) + 7) % 7;
  }

  /** FORCE_NOTLEAPYEAR가 바뀌어도 현재 날짜·시각·요일은 그대로 두고 이후 틱만 새 규칙으로 센다. */
  private changeLeapRule(forceNotLeap: boolean) {
    const dotw = this.dotwAt(this.baselineSeconds);
    this.baselineSeconds = toSeconds(this.baselineFields, forceNotLeap);
    this.dotwOffset = (((dotw - dayNumber(this.baselineSeconds)) % 7) + 7) % 7;
  }

  /** 지금 시각을 fields·dotw로 두고 틱을 여기서부터 센다. */
  private setBaseline(fields: DateFields, dotw: number) {
    this.baselineFields = fields;
    this.baselineSeconds = toSeconds(fields, this.forceNotLeap);
    this.dotwOffset = (((dotw - dayNumber(this.baselineSeconds)) % 7) + 7) % 7;
    this.baselineNanos = Math.floor(this.rp2040.clock.nanos);
  }

  /** SETUP_0·SETUP_1 값을 RTC로 옮긴다(CTRL.LOAD). 한 틱의 위상은 이 시각부터 센다(가정). */
  private load() {
    const { setup0, setup1 } = this;
    this.setBaseline(
      {
        year: (setup0 >> SETUP_0_YEAR_SHIFT) & SETUP_0_YEAR_MASK,
        month: (setup0 >> SETUP_0_MONTH_SHIFT) & SETUP_0_MONTH_MASK,
        day: (setup0 >> SETUP_0_DAY_SHIFT) & SETUP_0_DAY_MASK,
        hour: (setup1 >> SETUP_1_HOUR_SHIFT) & SETUP_1_HOUR_MASK,
        min: (setup1 >> SETUP_1_MIN_SHIFT) & SETUP_1_MIN_MASK,
        sec: (setup1 >> SETUP_1_SEC_SHIFT) & SETUP_1_SEC_MASK,
      },
      (setup1 >> SETUP_1_DOTW_SHIFT) & SETUP_1_DOTW_MASK,
    );
  }

  /** 지금의 RTC_1(연·월·일) 값 */
  private get currentRtc1() {
    const date = this.nowFields;
    return (
      (((date.year & RTC_0_YEAR_MASK) << RTC_0_YEAR_SHIFT) |
        ((date.month & RTC_0_MONTH_MASK) << RTC_0_MONTH_SHIFT) |
        ((date.day & RTC_0_DAY_MASK) << RTC_0_DAY_SHIFT)) >>>
      0
    );
  }

  private get matchEnabled() {
    return !!(this.irqSetup0 & IRQ_SETUP_0_MATCH_ENA);
  }

  private get alarmFields(): AlarmFields {
    const { irqSetup0: s0, irqSetup1: s1 } = this;
    return {
      year: s0 & IRQ_SETUP_0_YEAR_ENA ? (s0 >> 12) & 0xfff : undefined,
      month: s0 & IRQ_SETUP_0_MONTH_ENA ? (s0 >> 8) & 0xf : undefined,
      day: s0 & IRQ_SETUP_0_DAY_ENA ? s0 & 0x1f : undefined,
      dotw: s1 & IRQ_SETUP_1_DOTW_ENA ? (s1 >> 24) & 0x7 : undefined,
      hour: s1 & IRQ_SETUP_1_HOUR_ENA ? (s1 >> 16) & 0x1f : undefined,
      min: s1 & IRQ_SETUP_1_MIN_ENA ? (s1 >> 8) & 0x3f : undefined,
      sec: s1 & IRQ_SETUP_1_SEC_ENA ? s1 & 0x3f : undefined,
    };
  }

  private matches(seconds: number, fields: AlarmFields) {
    const date = fromSeconds(seconds, this.forceNotLeap);
    return (
      (fields.year === undefined || fields.year === (date.year & 0xfff)) &&
      (fields.month === undefined || fields.month === date.month) &&
      (fields.day === undefined || fields.day === date.day) &&
      (fields.dotw === undefined || fields.dotw === this.dotwAt(seconds)) &&
      (fields.hour === undefined || fields.hour === date.hour) &&
      (fields.min === undefined || fields.min === date.min) &&
      (fields.sec === undefined || fields.sec === date.sec)
    );
  }

  /** enable된 필드 중 가장 작은 단위. 일치 구간의 길이가 이 단위다. 필드가 없으면 null이다. */
  private finestUnit(fields: AlarmFields): MatchUnit | null {
    if (fields.sec !== undefined) return 'sec';
    if (fields.min !== undefined) return 'min';
    if (fields.hour !== undefined) return 'hour';
    if (fields.day !== undefined || fields.dotw !== undefined) return 'day';
    if (fields.month !== undefined) return 'month';
    if (fields.year !== undefined) return 'year';
    return null;
  }

  /** seconds가 속한 단위의 다음 단위가 시작하는 시각 */
  private nextBoundary(unit: MatchUnit, seconds: number) {
    switch (unit) {
      case 'sec':
        return seconds + 1;
      case 'min':
      case 'hour':
      case 'day': {
        const length = SECONDS_PER[unit];
        return Math.floor(seconds / length) * length + length;
      }
      case 'month': {
        const date = fromSeconds(seconds, this.forceNotLeap);
        return toSeconds(
          { ...date, month: date.month + 1, day: 1, hour: 0, min: 0, sec: 0 },
          this.forceNotLeap,
        );
      }
      case 'year': {
        const date = fromSeconds(seconds, this.forceNotLeap);
        return toSeconds(
          { year: date.year + 1, month: 1, day: 1, hour: 0, min: 0, sec: 0 },
          this.forceNotLeap,
        );
      }
    }
  }

  /** startSeconds 이후 처음 일치하는 시각. 일치하는 시각이 없으면 null이다. */
  private findMatch(startSeconds: number, fields: AlarmFields) {
    let seconds = startSeconds;
    for (let step = 0; step < MAX_MATCH_SEARCH_STEPS; step++) {
      const date = fromSeconds(seconds, this.forceNotLeap);
      if (fields.year !== undefined && fields.year !== (date.year & 0xfff)) {
        if (date.year > fields.year) {
          return null;
        }
        seconds = toSeconds(
          { year: fields.year, month: 1, day: 1, hour: 0, min: 0, sec: 0 },
          this.forceNotLeap,
        );
      } else if (fields.month !== undefined && fields.month !== date.month) {
        seconds = this.nextBoundary('month', seconds);
      } else if (
        (fields.day !== undefined && fields.day !== date.day) ||
        (fields.dotw !== undefined && fields.dotw !== this.dotwAt(seconds))
      ) {
        seconds = this.nextBoundary('day', seconds);
      } else if (fields.hour !== undefined && fields.hour !== date.hour) {
        seconds = this.nextBoundary('hour', seconds);
      } else if (fields.min !== undefined && fields.min !== date.min) {
        seconds = this.nextBoundary('min', seconds);
      } else if (fields.sec !== undefined && fields.sec !== date.sec) {
        seconds += 1;
      } else {
        return seconds;
      }
    }
    return null;
  }

  /**
   * INTR을 현재 시각으로 다시 계산하고 다음 변화 시각에 가상 시계 알람을 예약한다.
   *
   * INTR은 래치가 아니라 수준이다. MATCH_ENA가 켜져 있고 현재 시각이 알람과 일치하는 동안 서 있다(§4.8.3).
   * SDK의 rtc_irq_handler가 알람을 끄는 것으로 인터럽트를 지우는 것도 같은 이유다.
   * 일치 구간은 enable된 필드 중 가장 작은 단위 하나만큼 이어진다. 그 구간이 끝나는 시각과 다음 일치 시각에 다시 계산한다.
   * RTC_ENABLE이 꺼져 있으면 시각이 바뀌지 않으므로 알람을 예약하지 않는다.
   */
  private updateAlarm() {
    this.alarm.cancel();
    const fields = this.alarmFields;
    const nowSeconds = this.nowSeconds;
    const matching = this.matchEnabled && this.matches(nowSeconds, fields);
    this.interrupts.assign(1, matching ? 1 : 0);
    if (!this.matchEnabled || !this.enabled) {
      return;
    }
    const unit = this.finestUnit(fields);
    // 필드가 모두 꺼져 있으면 항상 일치한다. 바뀌는 시각이 없다.
    if (unit === null) {
      return;
    }
    const nextSeconds = matching
      ? this.nextBoundary(unit, nowSeconds)
      : this.findMatch(this.nextBoundary('sec', nowSeconds), fields);
    if (nextSeconds === null) {
      return;
    }
    // 올림해야 알람 시각의 틱 수가 nextSeconds 이상으로 계산된다
    const nextNanos = Math.ceil(
      this.baselineNanos + (nextSeconds - this.baselineSeconds) * this.tickNanos,
    );
    this.alarm.schedule(nextNanos - this.rp2040.clock.nanos);
  }

  readUint32(offset: number) {
    switch (offset) {
      case RTC_CLKDIV_M1:
        return this.clkdivM1;
      case RTC_SETUP0:
        return this.setup0;
      case RTC_SETUP1:
        return this.setup1;
      case RTC_CTRL:
        return this.ctrl | (this.active ? RTC_ACTIVE_BITS : 0);
      case IRQ_SETUP_0:
        // MATCH_ACTIVE는 MATCH_ENA가 clk_rtc 영역에 닿은 뒤에 켜진다(§4.8.4). 지연 없이 바로 따른다고 가정한다.
        return this.irqSetup0 | (this.matchEnabled ? IRQ_SETUP_0_MATCH_ACTIVE : 0);
      case IRQ_SETUP_1:
        return this.irqSetup1;
      case RTC_RTC1:
        // §4.8.5.3: RTC_0을 읽으면 RTC_1이 래치된다. 다음 RTC_0 읽기까지 그 값을 낸다(가정).
        return this.latchedRtc1 ?? this.currentRtc1;
      case RTC_RTC0: {
        const date = this.nowFields;
        this.latchedRtc1 = this.currentRtc1;
        return (
          ((this.dotwAt(this.nowSeconds) & RTC_1_DOTW_MASK) << RTC_1_DOTW_SHIFT) |
          ((date.hour & RTC_1_HOUR_MASK) << RTC_1_HOUR_SHIFT) |
          ((date.min & RTC_1_MIN_MASK) << RTC_1_MIN_SHIFT) |
          ((date.sec & RTC_1_SEC_MASK) << RTC_1_SEC_SHIFT)
        );
      }
      default:
        break;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    switch (offset) {
      case RTC_CLKDIV_M1:
        this.sync();
        this.clkdivM1 = value & CLKDIV_M1_MASK;
        this.updateAlarm();
        break;
      case RTC_SETUP0:
        this.setup0 = value & SETUP_0_WRITE_BITS;
        break;
      case RTC_SETUP1:
        this.setup1 = value & SETUP_1_WRITE_BITS;
        break;
      case IRQ_SETUP_0:
        this.irqSetup0 = value & IRQ_SETUP_0_MASK;
        this.updateAlarm();
        break;
      case IRQ_SETUP_1:
        this.irqSetup1 = (value & IRQ_SETUP_1_MASK) >>> 0;
        this.updateAlarm();
        break;
      case RTC_INTR:
        // 읽기 전용이다.
        break;
      case RTC_CTRL: {
        // 지금까지 센 틱은 바뀌기 전 규칙으로 합친다.
        this.sync();
        const forceNotLeap = !!(value & RTC_FORCE_NOTLEAPYEAR_BITS);
        if (forceNotLeap !== this.forceNotLeap) {
          this.changeLeapRule(forceNotLeap);
        }
        // LOAD는 SC 비트라 저장하지 않는다. SDK는 RTC를 끈 채로 LOAD하고(§4.8.5.2), 켠 채로도 할 수 있다.
        const wasEnabled = this.enabled;
        const wasActive = this.active;
        this.ctrl = value & (RTC_ENABLE_BITS | RTC_FORCE_NOTLEAPYEAR_BITS);
        if (this.enabled !== wasEnabled) {
          this.activeBefore = wasActive;
          this.activeChangedAt = this.rp2040.clock.nanos;
        }
        if (value & RTC_LOAD_BITS) {
          this.load();
        } else if (!wasEnabled && this.enabled) {
          // 켜는 순간부터 틱을 센다(가정: 분주기는 켤 때 처음부터 센다)
          this.baselineNanos = Math.floor(this.rp2040.clock.nanos);
        }
        this.updateAlarm();
        break;
      }
      default:
        super.writeUint32(offset, value);
    }
  }
}
