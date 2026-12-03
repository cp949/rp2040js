// RTC 알람을 RP2040 버스로 확인한다. 공개 API만 쓴다.
// 레지스터는 데이터시트 §4.8.3(인터럽트), §4.8.5.4(알람 설정), 표 573~585를 따른다.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { Simulator } from '../simulator.js';
import { opcodeNOP, opcodeWFI } from '../utils/assembler.js';

const RTC_BASE = 0x4005c000;
const CLKDIV_M1 = RTC_BASE + 0x00;
const SETUP_0 = RTC_BASE + 0x04;
const SETUP_1 = RTC_BASE + 0x08;
const CTRL = RTC_BASE + 0x0c;
const IRQ_SETUP_0 = RTC_BASE + 0x10;
const IRQ_SETUP_1 = RTC_BASE + 0x14;
const RTC_1 = RTC_BASE + 0x18;
const RTC_0 = RTC_BASE + 0x1c;
const INTR = RTC_BASE + 0x20;
const INTE = RTC_BASE + 0x24;
const INTF = RTC_BASE + 0x28;
const INTS = RTC_BASE + 0x2c;

const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const CTRL_ENABLE = 1 << 0;
const CTRL_ACTIVE = 1 << 1;
const CTRL_LOAD = 1 << 4;
const CTRL_FORCE_NOTLEAPYEAR = 1 << 8;

const CLOCKS_BASE = 0x40008000;
const CLK_RTC_CTRL = CLOCKS_BASE + 0x6c;
const CLK_RTC_DIV = CLOCKS_BASE + 0x70;
const CLK_RTC_ENABLE = 1 << 11;
const CLK_RTC_KILL = 1 << 10;
const CLK_RTC_AUXSRC_XOSC = 0x3 << 5;

const RESETS_RESET = 0x4000c000;
const RESET_BIT_RTC = 1 << 15;

// pico-sdk rtc_init()가 쓰는 값이다. clk_rtc 46875 Hz를 1 Hz로 나눈다(§4.8.4).
// SDK의 clocks_init()는 clk_rtc를 PLL_USB 48 MHz / 1024로 맞춘다.
const SDK_CLKDIV_M1 = 46874;

// IRQ_SETUP_0 (표 578)
const MATCH_ACTIVE = 1 << 29;
const MATCH_ENA = 1 << 28;
const YEAR_ENA = 1 << 26;
const MONTH_ENA = 1 << 25;
const DAY_ENA = 1 << 24;
// IRQ_SETUP_1 (표 579)
const DOTW_ENA = 1 << 31;
const HOUR_ENA = 1 << 30;
const MIN_ENA = 1 << 29;
const SEC_ENA = 1 << 28;

const NVIC_ISER = 0xe000e100;

interface DateTime {
  year: number;
  month: number;
  day: number;
  dotw: number;
  hour: number;
  min: number;
  sec: number;
}

// SDK의 rtc_set_datetime과 같은 순서로 시각을 쓴다(표 574~576 필드 배치).
function setDateTime(rp2040: RP2040, t: DateTime) {
  rp2040.writeUint32(CLKDIV_M1, SDK_CLKDIV_M1);
  rp2040.writeUint32(CTRL, 0);
  rp2040.writeUint32(SETUP_0, (t.year << 12) | (t.month << 8) | t.day);
  rp2040.writeUint32(SETUP_1, (t.dotw << 24) | (t.hour << 16) | (t.min << 8) | t.sec);
  rp2040.writeUint32(CTRL, CTRL_LOAD);
  rp2040.writeUint32(CTRL, CTRL_ENABLE);
}

function readDateTime(rp2040: RP2040): DateTime {
  // RTC_0을 먼저 읽는다(표 581).
  const rtc0 = rp2040.readUint32(RTC_0);
  const rtc1 = rp2040.readUint32(RTC_1);
  return {
    year: (rtc1 >> 12) & 0xfff,
    month: (rtc1 >> 8) & 0xf,
    day: rtc1 & 0x1f,
    dotw: (rtc0 >> 24) & 0x7,
    hour: (rtc0 >> 16) & 0x1f,
    min: (rtc0 >> 8) & 0x3f,
    sec: rtc0 & 0x3f,
  };
}

// SDK의 rtc_set_alarm과 같은 순서로 알람을 쓰고 켠다. -1인 필드는 매칭에 쓰지 않는다.
function setAlarm(rp2040: RP2040, t: Partial<Record<keyof DateTime, number>>) {
  const field = (value: number | undefined) => (value === undefined || value < 0 ? 0 : value);
  const enabled = (value: number | undefined, bit: number) =>
    value === undefined || value < 0 ? 0 : bit;
  rp2040.writeUint32(
    IRQ_SETUP_0,
    (field(t.year) << 12) |
      (field(t.month) << 8) |
      field(t.day) |
      enabled(t.year, YEAR_ENA) |
      enabled(t.month, MONTH_ENA) |
      enabled(t.day, DAY_ENA),
  );
  rp2040.writeUint32(
    IRQ_SETUP_1,
    (field(t.dotw) << 24) |
      (field(t.hour) << 16) |
      (field(t.min) << 8) |
      field(t.sec) |
      enabled(t.dotw, DOTW_ENA) |
      enabled(t.hour, HOUR_ENA) |
      enabled(t.min, MIN_ENA) |
      enabled(t.sec, SEC_ENA),
  );
  rp2040.writeUint32(INTE, 1);
  rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_SET, MATCH_ENA);
}

const START: DateTime = { year: 2021, month: 1, day: 1, dotw: 5, hour: 12, min: 0, sec: 0 };

function createRP2040() {
  const clock = new MockClock();
  const rp2040 = new RP2040(clock);
  return { clock, rp2040 };
}

function rtcPending(rp2040: RP2040) {
  return (rp2040.core.nvic.pending & (1 << IRQ.RTC)) !== 0;
}

/**
 * RTC_IRQ 라인이 high인지 본다. NVIC pending은 래치라 라인이 내려가도 남는다.
 * ICPR은 라인이 high인 IRQ의 pending을 지우지 않으므로, ICPR 뒤에도 pending이면 라인이 high다.
 * 부작용: 라인이 low이면 pending을 지운다.
 */
function rtcLineHigh(rp2040: RP2040) {
  rp2040.writeUint32(0xe000e280, 1 << IRQ.RTC); // NVIC_ICPR
  return rtcPending(rp2040);
}

describe('RTC: 알람 레지스터', () => {
  it('리셋 직후 IRQ_SETUP_0·IRQ_SETUP_1·INTR·INTE·INTF·INTS는 0이다', () => {
    const { rp2040 } = createRP2040();
    expect(rp2040.readUint32(IRQ_SETUP_0)).toEqual(0);
    expect(rp2040.readUint32(IRQ_SETUP_1)).toEqual(0);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rp2040.readUint32(INTE)).toEqual(0);
    expect(rp2040.readUint32(INTF)).toEqual(0);
    expect(rp2040.readUint32(INTS)).toEqual(0);
  });

  it('IRQ_SETUP_0·IRQ_SETUP_1은 필드를 저장하고 예약 비트는 버린다', () => {
    const { rp2040 } = createRP2040();
    // 표 578: YEAR 23:12, MONTH 11:8, DAY 4:0, ENA 26:24. 예약 비트 27, 7:5는 저장하지 않는다.
    rp2040.writeUint32(IRQ_SETUP_0, 0xffffffff & ~MATCH_ENA & ~MATCH_ACTIVE);
    expect(rp2040.readUint32(IRQ_SETUP_0)).toEqual(0x07ffff1f);
    // 표 579: ENA 31:28, DOTW 26:24, HOUR 20:16, MIN 13:8, SEC 5:0.
    rp2040.writeUint32(IRQ_SETUP_1, 0xffffffff);
    expect(rp2040.readUint32(IRQ_SETUP_1)).toEqual(0xf71f3f3f);
  });

  it('MATCH_ACTIVE는 MATCH_ENA를 따르고 직접 쓸 수 없다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(IRQ_SETUP_0, MATCH_ACTIVE);
    expect(rp2040.readUint32(IRQ_SETUP_0) & MATCH_ACTIVE).toEqual(0);
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_SET, MATCH_ENA);
    expect(rp2040.readUint32(IRQ_SETUP_0) & (MATCH_ENA | MATCH_ACTIVE)).toEqual(
      MATCH_ENA | MATCH_ACTIVE,
    );
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_CLEAR, MATCH_ENA);
    expect(rp2040.readUint32(IRQ_SETUP_0) & (MATCH_ENA | MATCH_ACTIVE)).toEqual(0);
  });

  it('CLKDIV_M1은 16비트를 저장한다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(CLKDIV_M1, 0xffff_b71a);
    expect(rp2040.readUint32(CLKDIV_M1)).toEqual(0xb71a);
  });

  it('INTE·INTF는 비트 0만 저장하고 INTR은 쓸 수 없다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(INTE, 0xffffffff);
    rp2040.writeUint32(INTF, 0xffffffff);
    rp2040.writeUint32(INTR, 0xffffffff);
    expect(rp2040.readUint32(INTE)).toEqual(1);
    expect(rp2040.readUint32(INTF)).toEqual(1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
  });
});

describe('RTC: 시각', () => {
  it('설정한 시각에서 가상 시계를 따라 초·분·시·일·요일이 진행한다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, { ...START, hour: 23, min: 59, sec: 58 });
    clock.advance(3_000_000);
    expect(readDateTime(rp2040)).toEqual({
      year: 2021,
      month: 1,
      day: 2,
      dotw: 6,
      hour: 0,
      min: 0,
      sec: 1,
    });
  });

  it('요일은 LOAD한 값에서 하루마다 오르고 날짜에서 계산하지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    // 2021-01-01은 금요일(5)이지만 펌웨어가 0을 쓴다. RTC는 요일을 계산하지 않는다(§4.8.1.1).
    setDateTime(rp2040, { ...START, dotw: 0 });
    expect(readDateTime(rp2040).dotw).toEqual(0);
    clock.advance(12 * 3600 * 1_000_000);
    expect(readDateTime(rp2040)).toMatchObject({ day: 2, dotw: 1 });
  });

  it('요일은 일요일이 0이다', () => {
    const { rp2040 } = createRP2040();
    // 2021-01-03은 일요일이다.
    setDateTime(rp2040, { ...START, day: 3, dotw: 0 });
    expect(readDateTime(rp2040).dotw).toEqual(0);
  });
});

// 표 574·577, §4.8.2~4.8.5(524~527쪽)
describe('RTC: 동작 조건과 윤년', () => {
  it('리셋 직후 RTC_0·RTC_1은 0이다', () => {
    const { rp2040 } = createRP2040();
    expect(readDateTime(rp2040)).toEqual({
      year: 0,
      month: 0,
      day: 0,
      dotw: 0,
      hour: 0,
      min: 0,
      sec: 0,
    });
  });

  it('RTC_ENABLE이 꺼져 있으면 시각이 흐르지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    rp2040.writeUint32(CLKDIV_M1, SDK_CLKDIV_M1);
    rp2040.writeUint32(SETUP_0, (START.year << 12) | (START.month << 8) | START.day);
    rp2040.writeUint32(SETUP_1, (START.dotw << 24) | (START.hour << 16));
    rp2040.writeUint32(CTRL, CTRL_LOAD);
    clock.advance(5_000_000);
    expect(readDateTime(rp2040)).toEqual(START);
  });

  it('끈 RTC를 다시 켜면 멈춘 시각에서 이어서 센다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    clock.advance(3_000_000);
    rp2040.writeUint32(CTRL, 0);
    clock.advance(10_000_000);
    expect(readDateTime(rp2040)).toMatchObject({ hour: 12, min: 0, sec: 3 });
    rp2040.writeUint32(CTRL, CTRL_ENABLE);
    clock.advance(2_000_000);
    expect(readDateTime(rp2040)).toMatchObject({ hour: 12, min: 0, sec: 5 });
  });

  it('한 틱은 CLKDIV_M1 + 1을 기본 clk_rtc 46875 Hz로 센 시간이다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    // 9375분주면 한 틱이 0.2초다
    rp2040.writeUint32(CLKDIV_M1, 9374);
    clock.advance(199_999);
    expect(readDateTime(rp2040).sec).toBe(0);
    clock.advance(1);
    expect(readDateTime(rp2040).sec).toBe(1);
    clock.advance(200_000);
    expect(readDateTime(rp2040).sec).toBe(2);
  });

  it('CLKDIV_M1이 0이면 틱이 clk_rtc 주기(46875 Hz)로 온다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    rp2040.writeUint32(CLKDIV_M1, 0);
    clock.advance(1_000_000);
    // 1초 동안 46875틱이 와서 12:00:00에서 13시간 1분 15초 뒤인 다음 날 01:01:15가 된다.
    expect(readDateTime(rp2040)).toMatchObject({ day: 2, dotw: 6, hour: 1, min: 1, sec: 15 });
  });

  it('CTRL.LOAD는 쓰는 즉시 SETUP 값을 적재하고 0으로 읽히며 RTC_ENABLE을 바꾸지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    clock.advance(2_000_000);
    rp2040.writeUint32(SETUP_1, (START.dotw << 24) | (7 << 16) | (30 << 8) | 15);
    rp2040.writeUint32(CTRL + ATOMIC_SET, CTRL_LOAD);
    expect(rp2040.readUint32(CTRL) & CTRL_LOAD).toBe(0);
    expect(rp2040.readUint32(CTRL) & (CTRL_ENABLE | CTRL_ACTIVE)).toBe(CTRL_ENABLE | CTRL_ACTIVE);
    expect(readDateTime(rp2040)).toMatchObject({ hour: 7, min: 30, sec: 15 });
    clock.advance(1_000_000);
    expect(readDateTime(rp2040)).toMatchObject({ hour: 7, min: 30, sec: 16 });
  });

  it('RTC_ENABLE이 꺼진 채 LOAD해도 RTC_0·RTC_1에 바로 보인다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(SETUP_0, (2030 << 12) | (6 << 8) | 15);
    rp2040.writeUint32(SETUP_1, (3 << 24) | (4 << 16) | (5 << 8) | 6);
    rp2040.writeUint32(CTRL, CTRL_LOAD);
    expect(readDateTime(rp2040)).toEqual({
      year: 2030,
      month: 6,
      day: 15,
      dotw: 3,
      hour: 4,
      min: 5,
      sec: 6,
    });
  });

  describe('윤년(§4.8.2)', () => {
    const FEB_28_END = { month: 2, day: 28, dotw: 1, hour: 23, min: 59, sec: 59 };

    it.each([2024, 2096, 2100, 2200])(
      '%d년은 4로 나누어떨어져 2월 28일 다음이 29일이다',
      (year) => {
        const { clock, rp2040 } = createRP2040();
        setDateTime(rp2040, { year, ...FEB_28_END });
        clock.advance(1_000_000);
        expect(readDateTime(rp2040)).toMatchObject({ year, month: 2, day: 29, hour: 0, sec: 0 });
      },
    );

    it('12월 31일 23:59:59 다음은 다음 해 1월 1일이고 요일이 하나 오른다', () => {
      const { clock, rp2040 } = createRP2040();
      setDateTime(rp2040, { year: 2023, month: 12, day: 31, dotw: 0, hour: 23, min: 59, sec: 59 });
      clock.advance(1_000_000);
      expect(readDateTime(rp2040)).toEqual({
        year: 2024,
        month: 1,
        day: 1,
        dotw: 1,
        hour: 0,
        min: 0,
        sec: 0,
      });
    });

    it('4로 나누어떨어지지 않는 해는 2월 28일 다음이 3월 1일이다', () => {
      const { clock, rp2040 } = createRP2040();
      setDateTime(rp2040, { year: 2023, ...FEB_28_END });
      clock.advance(1_000_000);
      expect(readDateTime(rp2040)).toMatchObject({ year: 2023, month: 3, day: 1 });
    });

    it('FORCE_NOTLEAPYEAR가 켜져 있으면 4의 배수 해도 2월 28일 다음이 3월 1일이다', () => {
      const { clock, rp2040 } = createRP2040();
      setDateTime(rp2040, { year: 2100, ...FEB_28_END });
      rp2040.writeUint32(CTRL + ATOMIC_SET, CTRL_FORCE_NOTLEAPYEAR);
      expect(rp2040.readUint32(CTRL) & CTRL_FORCE_NOTLEAPYEAR).toBe(CTRL_FORCE_NOTLEAPYEAR);
      clock.advance(1_000_000);
      expect(readDateTime(rp2040)).toMatchObject({ year: 2100, month: 3, day: 1, hour: 0, sec: 0 });
    });

    it('FORCE_NOTLEAPYEAR를 바꿔도 현재 시각은 그대로다', () => {
      const { clock, rp2040 } = createRP2040();
      setDateTime(rp2040, { year: 2100, month: 12, day: 31, dotw: 5, hour: 1, min: 2, sec: 3 });
      clock.advance(2_000_000);
      rp2040.writeUint32(CTRL + ATOMIC_SET, CTRL_FORCE_NOTLEAPYEAR);
      expect(readDateTime(rp2040)).toEqual({
        year: 2100,
        month: 12,
        day: 31,
        dotw: 5,
        hour: 1,
        min: 2,
        sec: 5,
      });
    });

    it('2월 29일 알람은 4의 배수 해의 29일에 일치한다', () => {
      const { clock, rp2040 } = createRP2040();
      setDateTime(rp2040, { year: 2100, ...FEB_28_END });
      setAlarm(rp2040, { month: 2, day: 29, hour: 0, min: 0, sec: 0 });
      expect(rtcLineHigh(rp2040)).toBe(false);
      clock.advance(1_000_000);
      expect(rtcLineHigh(rp2040)).toBe(true);
    });
  });
});

describe('RTC: 알람 일치와 인터럽트', () => {
  it('모든 필드가 일치하는 시각에 INTR이 서고 RTC_IRQ가 선다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    clock.advance(9_999_999);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rtcPending(rp2040)).toBe(false);
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(rp2040.readUint32(INTS)).toEqual(1);
    expect(rtcPending(rp2040)).toBe(true);
  });

  it('일치 구간이 끝나면(1초 뒤) INTR이 내려간다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    clock.advance(10_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    clock.advance(1_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rtcLineHigh(rp2040)).toBe(false);
  });

  it('MATCH_ENA를 끄면 일치 중이어도 INTR과 RTC_IRQ가 내려간다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    clock.advance(10_000_000);
    expect(rtcPending(rp2040)).toBe(true);
    // SDK의 rtc_irq_handler처럼 알람을 끈다.
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_CLEAR, MATCH_ENA);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rtcLineHigh(rp2040)).toBe(false);
    // 일치 구간이 지나도 꺼진 알람은 다시 서지 않는다.
    clock.advance(5_000_000);
    expect(rtcPending(rp2040)).toBe(false);
  });

  it('일치 중인 초 안에서 알람을 다시 켜면 INTR이 다시 선다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    clock.advance(10_000_000);
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_CLEAR, MATCH_ENA);
    clock.advance(500_000);
    // 반복 알람의 rtc_enable_alarm. 같은 초 안이면 계속 일치한다(SDK rtc_irq_handler 주석).
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_SET, MATCH_ENA);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(rtcPending(rp2040)).toBe(true);
  });

  it('INTE가 꺼져 있으면 INTR만 서고 RTC_IRQ는 서지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    rp2040.writeUint32(INTE, 0);
    clock.advance(10_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(rp2040.readUint32(INTS)).toEqual(0);
    expect(rtcPending(rp2040)).toBe(false);
    rp2040.writeUint32(INTE, 1);
    expect(rtcPending(rp2040)).toBe(true);
  });

  it('INTF를 쓰면 알람과 관계없이 INTS와 RTC_IRQ가 선다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(INTF, 1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rp2040.readUint32(INTS)).toEqual(1);
    expect(rtcPending(rp2040)).toBe(true);
    rp2040.writeUint32(INTF, 0);
    expect(rtcLineHigh(rp2040)).toBe(false);
  });

  it('enable가 꺼진 필드는 매칭에 쓰지 않아 초만 맞추면 매분 반복한다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { sec: 5 });
    clock.advance(5_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    clock.advance(1_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    clock.advance(59_000_000 - 1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
  });

  it('요일만 맞추면 그 요일 0시 0분 0초부터 하루 동안 일치한다', () => {
    const { clock, rp2040 } = createRP2040();
    // 2021-01-01(금, 5) 12:00:00에서 토요일(6)까지 12시간이다.
    setDateTime(rp2040, START);
    setAlarm(rp2040, { dotw: 6 });
    clock.advance(12 * 3600 * 1_000_000 - 1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    clock.advance(24 * 3600 * 1_000_000 - 1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
  });

  it('요일 알람은 LOAD한 요일을 기준으로 일치한다', () => {
    const { clock, rp2040 } = createRP2040();
    // 2021-01-01(달력상 금요일)을 요일 0으로 LOAD한다. 다음 날 0시가 요일 1이다.
    setDateTime(rp2040, { ...START, dotw: 0 });
    setAlarm(rp2040, { dotw: 1 });
    clock.advance(12 * 3600 * 1_000_000 - 1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
  });

  it('소수 나노초 시각에 LOAD해도 알람 시각에 INTR이 서고 가상 시계가 멈추지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    // 클록을 바꾼 뒤에는 가상 시계가 소수 나노초가 된다.
    // 이 값에서 10초 뒤 시각을 부동소수점으로 계산하면 9.999…초가 된다.
    clock.tick(30_000_000_000.2);
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    // 같은 시각에 알람을 계속 다시 예약하면 tick이 끝나지 않는다. 그 경우 예외로 끊는다.
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    let calls = 0;
    rp2040.setInterrupt = (irq, value) => {
      if (++calls > 100) {
        throw new Error('RTC 알람이 같은 시각에 계속 다시 예약된다');
      }
      setInterrupt(irq, value);
    };
    clock.advance(10_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(readDateTime(rp2040).sec).toEqual(10);
  });

  it('먼 미래의 날짜 알람은 알람 시각에 정확히 일치한다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    // 2023-03-04(토, 6) 05:06:07
    setAlarm(rp2040, { year: 2023, month: 3, day: 4, dotw: 6, hour: 5, min: 6, sec: 7 });
    // 다음 가상 시계 알람으로만 건너뛴다. 일치 시각 하나를 지나쳐도 알람 시각에 멈춘다.
    let guard = 0;
    while (rp2040.readUint32(INTR) === 0 && guard++ < 100) {
      clock.tick(clock.nanosToNextAlarm);
    }
    expect(guard).toBeLessThan(100);
    expect(readDateTime(rp2040)).toEqual({
      year: 2023,
      month: 3,
      day: 4,
      dotw: 6,
      hour: 5,
      min: 6,
      sec: 7,
    });
  });

  it('일치하는 시각이 없는 알람은 INTR을 세우지 않고 가상 시계를 멈추지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    // 2월 30일은 없다.
    setAlarm(rp2040, { month: 2, day: 30 });
    clock.advance(400 * 24 * 3600 * 1_000_000);
    expect(rp2040.readUint32(INTR)).toEqual(0);
  });

  it('SDK의 알람 설정 순서(필드, INTE, MATCH_ENA, MATCH_ACTIVE 폴링)가 끝난다', () => {
    const { rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    // rtc_enable_alarm이 기다리는 조건
    expect(rp2040.readUint32(IRQ_SETUP_0) & MATCH_ACTIVE).toEqual(MATCH_ACTIVE);
    // rtc_disable_alarm이 기다리는 조건
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_CLEAR, MATCH_ENA);
    expect(rp2040.readUint32(IRQ_SETUP_0) & MATCH_ACTIVE).toEqual(0);
  });
});

describe('RTC: sleep에서 깨우기', () => {
  it('알람 시각까지 가상 시계 알람이 예약되어 WFI 중인 코어를 깨운다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    // 펌웨어가 irq_set_enabled(RTC_IRQ, true)를 한 뒤 __wfi로 멈춘 상태
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ.RTC);
    rp2040.core.waiting = true;
    // 깨어난 뒤 다음 명령에서 예외 프레임을 SP에 쌓는다. 리셋 직후 SP(0xfffffffc)는 미매핑이라 lockup이 된다
    rp2040.core.SP = 0x20001000;
    // Simulator는 WFI 중에 다음 가상 시계 알람까지 건너뛴다.
    expect(clock.nanosToNextAlarm).toEqual(10_000_000_000);
    clock.tick(clock.nanosToNextAlarm);
    expect(rp2040.core.waiting).toBe(false);
  });

  it('MATCH_ENA가 꺼져 있으면 예약된 알람이 없어 WFI가 깨지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    setAlarm(rp2040, { ...START, sec: 10 });
    rp2040.writeUint32(IRQ_SETUP_0 + ATOMIC_CLEAR, MATCH_ENA);
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ.RTC);
    rp2040.core.waiting = true;
    clock.advance(60_000_000);
    expect(rp2040.core.waiting).toBe(true);
  });

  describe('Simulator 실행 루프', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('WFI로 멈춘 코어를 알람 시각에 RTC_IRQ로 깨우고 그 전에는 깨우지 않는다', () => {
      vi.useFakeTimers();
      const sim = new Simulator();
      const { rp2040, clock } = sim;
      rp2040.writeUint16(0x20000000, opcodeWFI());
      for (let i = 1; i < 4; i++) {
        rp2040.writeUint16(0x20000000 + i * 2, opcodeNOP());
      }
      rp2040.core.PC = 0x20000000;
      // 깨어난 뒤 핸들러가 `b .`로 머물게 벡터 테이블을 RAM에 둔다.
      // 벡터가 0이면 부트 ROM 밖을 실행하다 정의되지 않은 명령으로 HardFault가 난다.
      rp2040.core.SP = 0x20001000;
      rp2040.core.VTOR = 0x20000100;
      rp2040.writeUint32(0x20000100 + 4 * (16 + IRQ.RTC), 0x20000200 | 1);
      rp2040.writeUint16(0x20000200, 0xe7fe);
      setDateTime(rp2040, START);
      setAlarm(rp2040, { ...START, sec: 10 });
      rp2040.writeUint32(NVIC_ISER, 1 << IRQ.RTC);

      let waitingBeforeAlarm: boolean | null = null;
      let waitingAfterAlarm: boolean | null = null;
      let ipsrAfterAlarm = 0;
      clock.createAlarm(() => (waitingBeforeAlarm = rp2040.core.waiting)).schedule(9.5e9);
      clock
        .createAlarm(() => {
          waitingAfterAlarm = rp2040.core.waiting;
          ipsrAfterAlarm = rp2040.core.IPSR;
          sim.stop();
        })
        .schedule(10.001e9);
      sim.execute();
      vi.advanceTimersByTime(100);

      expect(waitingBeforeAlarm).toBe(true);
      expect(waitingAfterAlarm).toBe(false);
      // 예외 번호는 16 + 인터럽트 번호다.
      expect(ipsrAfterAlarm).toEqual(16 + IRQ.RTC);
    });
  });
});

// §4.8.4: 1 Hz 틱은 clk_rtc를 (CLKDIV_M1 + 1)로 나눈 것이다. clk_rtc는 클록 트리 값을 따른다.
describe('RTC: clk_rtc', () => {
  it('clk_rtc가 바뀌면 틱 길이가 바뀐다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    // 12 MHz / 512 = 23437.5 Hz라 CLKDIV_M1 46874로는 한 틱이 2초다
    rp2040.writeUint32(CLK_RTC_DIV, 512 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    clock.advance(1_999_999);
    expect(readDateTime(rp2040).sec).toBe(0);
    clock.advance(1);
    expect(readDateTime(rp2040).sec).toBe(1);
  });

  it('clk_rtc 생성기를 KILL해도 RTC는 마지막 clk_rtc로 센다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    // 계산값이 0 Hz인 클록은 마지막 값(46875 Hz)을 유지한다
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_KILL | CLK_RTC_AUXSRC_XOSC);
    clock.advance(1_000_000);
    expect(readDateTime(rp2040).sec).toBe(1);
  });

  it('틱 도중 clk_rtc가 바뀌어도 이미 센 시각은 유지된다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    clock.advance(2_500_000);
    rp2040.writeUint32(CLK_RTC_DIV, 512 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    expect(readDateTime(rp2040).sec).toBe(2);
    // 마지막 틱(2초)에서 새 틱 길이 2초가 지난 4초에 다음 틱이 온다
    clock.advance(1_499_999);
    expect(readDateTime(rp2040).sec).toBe(2);
    clock.advance(1);
    expect(readDateTime(rp2040).sec).toBe(3);
  });
});

// §4.8.5.3: RTC_0을 읽으면 RTC_1이 래치된다.
describe('RTC: RTC_0 읽기가 RTC_1을 래치한다', () => {
  const NEW_YEAR_EVE = { year: 2023, month: 12, day: 31, dotw: 0, hour: 23, min: 59, sec: 58 };

  it('RTC_0을 읽은 뒤 시각이 넘어가도 RTC_1은 읽은 시점의 날짜다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, NEW_YEAR_EVE);
    expect(rp2040.readUint32(RTC_0) & 0x3f).toBe(58);
    clock.advance(2_000_000);
    const rtc1 = rp2040.readUint32(RTC_1);
    expect({ year: rtc1 >> 12, month: (rtc1 >> 8) & 0xf, day: rtc1 & 0x1f }).toEqual({
      year: 2023,
      month: 12,
      day: 31,
    });
  });

  it('RTC_0을 다시 읽으면 RTC_1이 새 값으로 래치된다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, NEW_YEAR_EVE);
    rp2040.readUint32(RTC_0);
    clock.advance(2_000_000);
    expect(readDateTime(rp2040)).toMatchObject({ year: 2024, month: 1, day: 1, sec: 0 });
  });

  it('RTC 블록 리셋은 래치를 지워 RTC_0을 읽기 전의 RTC_1이 현재 날짜를 낸다', () => {
    const { rp2040 } = createRP2040();
    setDateTime(rp2040, NEW_YEAR_EVE);
    rp2040.readUint32(RTC_0);
    // 칩은 블록이 모두 리셋 중으로 시작한다. 풀었다가 다시 걸어야 리셋이 돈다.
    rp2040.writeUint32(RESETS_RESET + ATOMIC_CLEAR, RESET_BIT_RTC);
    rp2040.writeUint32(RESETS_RESET + ATOMIC_SET, RESET_BIT_RTC);
    rp2040.writeUint32(RESETS_RESET + ATOMIC_CLEAR, RESET_BIT_RTC);
    setDateTime(rp2040, { ...START, year: 2030 });
    expect(rp2040.readUint32(RTC_1)).toBe((2030 << 12) | (1 << 8) | 1);
  });

  it('RTC_0을 읽기 전에는 RTC_1이 현재 날짜를 낸다', () => {
    const { rp2040 } = createRP2040();
    setDateTime(rp2040, NEW_YEAR_EVE);
    expect(rp2040.readUint32(RTC_1)).toBe((2023 << 12) | (12 << 8) | 31);
  });
});

// §4.8.4: 쓰기는 clk_rtc 영역에 2 clk_rtc 주기 늦게 닿는다. RTC_ACTIVE는 그만큼 늦게 ENABLE을 따른다(가정).
describe('RTC: RTC_ACTIVE 지연', () => {
  // 46875 Hz의 2주기는 42.67 µs다
  it('RTC_ENABLE을 켠 뒤 2 clk_rtc 주기가 지나야 RTC_ACTIVE가 선다', () => {
    const { clock, rp2040 } = createRP2040();
    rp2040.writeUint32(CTRL, CTRL_ENABLE);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(0);
    clock.advance(42);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(0);
    clock.advance(1);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(CTRL_ACTIVE);
  });

  it('RTC_ENABLE을 끈 뒤 2 clk_rtc 주기가 지나야 RTC_ACTIVE가 내려간다', () => {
    const { clock, rp2040 } = createRP2040();
    rp2040.writeUint32(CTRL, CTRL_ENABLE);
    clock.advance(100);
    rp2040.writeUint32(CTRL, 0);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(CTRL_ACTIVE);
    clock.advance(43);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(0);
  });

  it('clk_rtc가 느리면 지연이 길다', () => {
    const { clock, rp2040 } = createRP2040();
    rp2040.writeUint32(CLK_RTC_DIV, 1 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    // 12 MHz의 2주기는 약 167 ns다
    rp2040.writeUint32(CTRL, CTRL_ENABLE);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(0);
    clock.advance(1);
    expect(rp2040.readUint32(CTRL) & CTRL_ACTIVE).toBe(CTRL_ACTIVE);
  });
});

// updateAlarm의 방어 코드를 지키는 테스트. 지우면 같은 가상 시각에 알람을 계속 다시 예약해 가상 시계가 멈춘다.
describe('RTC: 알람 예약 방어', () => {
  // 가상 시계 알람 예약 횟수를 센다. 같은 가상 시각에 예약이 계속 이어지면 던져서 멈추지 않고 실패하게 한다.
  function createCountingRP2040() {
    const clock = new MockClock();
    const counter = { schedules: 0 };
    let lastNanos = -1;
    let sameTimeSchedules = 0;
    const createAlarm = clock.createAlarm.bind(clock);
    clock.createAlarm = (callback) => {
      const alarm = createAlarm(callback);
      const schedule = alarm.schedule.bind(alarm);
      alarm.schedule = (deltaNanos) => {
        counter.schedules++;
        sameTimeSchedules = clock.nanos === lastNanos ? sameTimeSchedules + 1 : 0;
        lastNanos = clock.nanos;
        if (sameTimeSchedules > 1000) {
          throw new Error('같은 가상 시각에 알람을 계속 다시 예약한다');
        }
        return schedule(deltaNanos);
      };
      return alarm;
    };
    return { clock, counter, rp2040: new RP2040(clock) };
  }

  it('꺼진 RTC는 알람을 예약하지 않는다', () => {
    const { clock, counter, rp2040 } = createCountingRP2040();
    rp2040.writeUint32(CLKDIV_M1, SDK_CLKDIV_M1);
    rp2040.writeUint32(SETUP_0, (2021 << 12) | (1 << 8) | 1);
    rp2040.writeUint32(SETUP_1, 0);
    rp2040.writeUint32(CTRL, CTRL_LOAD);
    const before = counter.schedules;
    setAlarm(rp2040, { sec: 5 });
    clock.advance(120_000_000);
    expect(counter.schedules).toBe(before);
    expect(rp2040.readUint32(INTR)).toBe(0);
  });

  it('CLKDIV_M1=0처럼 틱이 소수 나노초여도 초 알람이 끝나고 시각이 맞다', () => {
    const { clock, rp2040 } = createCountingRP2040();
    rp2040.writeUint32(CLKDIV_M1, 0);
    rp2040.writeUint32(SETUP_0, (2021 << 12) | (1 << 8) | 1);
    rp2040.writeUint32(SETUP_1, 0);
    rp2040.writeUint32(CTRL, CTRL_LOAD);
    rp2040.writeUint32(CTRL, CTRL_ENABLE);
    setAlarm(rp2040, { sec: 1 });
    clock.advance(1_000_000);
    // 46875틱 = 13시간 1분 15초
    expect(rp2040.readUint32(RTC_0)).toBe(0xd010f);
  });

  it('켠 채 CLKDIV_M1을 바꿔도 이미 센 시각은 유지된다', () => {
    const { clock, rp2040 } = createRP2040();
    setDateTime(rp2040, START);
    clock.advance(2_000_000);
    rp2040.writeUint32(CLKDIV_M1, 9374);
    expect(readDateTime(rp2040)).toMatchObject({ hour: 12, min: 0, sec: 2 });
  });
});
