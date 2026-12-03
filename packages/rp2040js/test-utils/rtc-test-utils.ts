// rtc 시험이 함께 쓰는 RTC·CLOCKS·RESETS 레지스터 주소, 비트 마스크, 시각·알람 쓰기 도우미와 칩 모델 생성 도우미.
// 값은 RP2040 데이터시트 RTC 장(표 573~585)과 클록 장의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { MockClock } from '../src/clock/mock-clock.js';
import { IRQ } from '../src/irq.js';
import { RP2040 } from '../src/rp2040.js';

const RTC_BASE = 0x4005c000;
export const CLKDIV_M1 = RTC_BASE + 0x00;
export const SETUP_0 = RTC_BASE + 0x04;
export const SETUP_1 = RTC_BASE + 0x08;
export const CTRL = RTC_BASE + 0x0c;
export const IRQ_SETUP_0 = RTC_BASE + 0x10;
export const IRQ_SETUP_1 = RTC_BASE + 0x14;
export const RTC_1 = RTC_BASE + 0x18;
export const RTC_0 = RTC_BASE + 0x1c;
export const INTR = RTC_BASE + 0x20;
export const INTE = RTC_BASE + 0x24;
export const INTF = RTC_BASE + 0x28;
export const INTS = RTC_BASE + 0x2c;

export const ATOMIC_SET = 0x2000;
export const ATOMIC_CLEAR = 0x3000;

export const CTRL_ENABLE = 1 << 0;
export const CTRL_ACTIVE = 1 << 1;
export const CTRL_LOAD = 1 << 4;
export const CTRL_FORCE_NOTLEAPYEAR = 1 << 8;

const CLOCKS_BASE = 0x40008000;
export const CLK_RTC_CTRL = CLOCKS_BASE + 0x6c;
export const CLK_RTC_DIV = CLOCKS_BASE + 0x70;
export const CLK_RTC_ENABLE = 1 << 11;
export const CLK_RTC_KILL = 1 << 10;
export const CLK_RTC_AUXSRC_XOSC = 0x3 << 5;

export const RESETS_RESET = 0x4000c000;
export const RESET_BIT_RTC = 1 << 15;

// pico-sdk rtc_init()가 쓰는 값이다. clk_rtc 46875 Hz를 1 Hz로 나눈다(§4.8.4).
// SDK의 clocks_init()는 clk_rtc를 PLL_USB 48 MHz / 1024로 맞춘다.
export const SDK_CLKDIV_M1 = 46874;

// IRQ_SETUP_0 (표 578)
export const MATCH_ACTIVE = 1 << 29;
export const MATCH_ENA = 1 << 28;
const YEAR_ENA = 1 << 26;
const MONTH_ENA = 1 << 25;
const DAY_ENA = 1 << 24;
// IRQ_SETUP_1 (표 579)
const DOTW_ENA = 1 << 31;
const HOUR_ENA = 1 << 30;
const MIN_ENA = 1 << 29;
const SEC_ENA = 1 << 28;

export const NVIC_ISER = 0xe000e100;

/** RTC가 다루는 날짜와 시각. 필드 범위는 SETUP_0·SETUP_1 필드를 따른다. */
export interface DateTime {
  /** 연도(0~4095) */
  year: number;
  /** 월(1~12) */
  month: number;
  /** 일(1~31) */
  day: number;
  /** 요일(0~6, 일요일이 0) */
  dotw: number;
  /** 시(0~23) */
  hour: number;
  /** 분(0~59) */
  min: number;
  /** 초(0~59) */
  sec: number;
}

/** SDK의 rtc_set_datetime과 같은 순서로 시각을 쓰고 RTC를 켠다(표 574~576 필드 배치). */
export function setDateTime(rp2040: RP2040, t: DateTime) {
  rp2040.writeUint32(CLKDIV_M1, SDK_CLKDIV_M1);
  rp2040.writeUint32(CTRL, 0);
  rp2040.writeUint32(SETUP_0, (t.year << 12) | (t.month << 8) | t.day);
  rp2040.writeUint32(SETUP_1, (t.dotw << 24) | (t.hour << 16) | (t.min << 8) | t.sec);
  rp2040.writeUint32(CTRL, CTRL_LOAD);
  rp2040.writeUint32(CTRL, CTRL_ENABLE);
}

/** RTC_0을 먼저 읽어 RTC_1을 래치한 뒤 시각을 돌려준다(표 581). */
export function readDateTime(rp2040: RP2040): DateTime {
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

/** SDK의 rtc_set_alarm과 같은 순서로 알람을 쓰고 켠다. -1이거나 빠진 필드는 매칭에 쓰지 않는다. */
export function setAlarm(rp2040: RP2040, t: Partial<Record<keyof DateTime, number>>) {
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

/** 시험의 기본 시작 시각: 2021-01-01(금) 12:00:00 */
export const START: DateTime = { year: 2021, month: 1, day: 1, dotw: 5, hour: 12, min: 0, sec: 0 };

/** 가상 시계(MockClock)로 만든 칩 모델과 시계를 돌려준다. */
export function createRP2040() {
  const clock = new MockClock();
  const rp2040 = new RP2040(clock);
  return { clock, rp2040 };
}

/** NVIC에 RTC IRQ가 pending인지 본다. */
export function rtcPending(rp2040: RP2040) {
  return (rp2040.core.nvic.pending & (1 << IRQ.RTC)) !== 0;
}

/**
 * RTC_IRQ 라인이 high인지 본다. NVIC pending은 래치라 라인이 내려가도 남는다.
 * ICPR은 라인이 high인 IRQ의 pending을 지우지 않으므로, ICPR 뒤에도 pending이면 라인이 high다.
 * 부작용: 라인이 low이면 pending을 지운다.
 */
export function rtcLineHigh(rp2040: RP2040) {
  rp2040.writeUint32(0xe000e280, 1 << IRQ.RTC); // NVIC_ICPR
  return rtcPending(rp2040);
}
