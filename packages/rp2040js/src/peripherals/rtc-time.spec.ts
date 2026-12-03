// RTC의 시각 동작을 확인한다: SETUP_0·SETUP_1과 RTC_0·RTC_1 읽기, 동작 조건과 윤년, clk_rtc에서 나오는 1 Hz 틱, RTC_0 읽기의 RTC_1 래치, RTC_ACTIVE 지연.
// 경계: 알람과 인터럽트는 rtc-alarm.spec.ts에 둔다. 공개 API만 쓰고 RP2040 버스로 확인한다.
import { describe, expect, it } from 'vitest';
import {
  CLKDIV_M1,
  SETUP_0,
  SETUP_1,
  CTRL,
  RTC_1,
  RTC_0,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  CTRL_ENABLE,
  CTRL_ACTIVE,
  CTRL_LOAD,
  CTRL_FORCE_NOTLEAPYEAR,
  CLK_RTC_CTRL,
  CLK_RTC_DIV,
  CLK_RTC_ENABLE,
  CLK_RTC_KILL,
  CLK_RTC_AUXSRC_XOSC,
  RESETS_RESET,
  RESET_BIT_RTC,
  SDK_CLKDIV_M1,
  setDateTime,
  readDateTime,
  setAlarm,
  START,
  createRP2040,
  rtcLineHigh,
} from '../../test-utils/rtc-test-utils.js';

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
