// RTC 알람을 확인한다: IRQ_SETUP 레지스터, 알람 일치와 인터럽트(INTR·INTE·INTF·INTS), sleep에서 깨우기, 알람 예약 방어.
// 대부분 RP2040 버스와 공개 API로 확인한다. sleep에서 깨우기 묶음은 `core.waiting`·PC·SP·VTOR을 직접 정한다.
// 레지스터는 데이터시트 §4.8.3(인터럽트), §4.8.5.4(알람 설정), 표 573~585를 따른다.
// 경계: 시각 읽기·쓰기와 클록은 rtc-time.spec.ts에 둔다.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLKDIV_M1,
  SETUP_0,
  SETUP_1,
  CTRL,
  IRQ_SETUP_0,
  IRQ_SETUP_1,
  RTC_0,
  INTR,
  INTE,
  INTF,
  INTS,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  CTRL_ENABLE,
  CTRL_LOAD,
  SDK_CLKDIV_M1,
  MATCH_ACTIVE,
  MATCH_ENA,
  NVIC_ISER,
  setDateTime,
  readDateTime,
  setAlarm,
  START,
  createRP2040,
  rtcPending,
  rtcLineHigh,
} from '../../test-utils/rtc-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { Simulator } from '../simulator.js';
import { opcodeNOP, opcodeWFI } from '../utils/assembler.js';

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
