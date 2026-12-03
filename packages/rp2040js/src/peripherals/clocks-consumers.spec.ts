// RPClocks의 변경 통지(onChange)와 주파수를 받아 쓰는 소비자를 확인한다: onChange 콜백, 호환 API, SysTick·tick 생성기 같은 소비자, clk_peri를 쓰는 UART 보율.
// 경계: 레지스터 조합이 만드는 주파수 값은 clocks-frequency.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  CLK_REF_CTRL,
  CLK_REF_DIV,
  CLK_SYS_CTRL,
  CLK_SYS_DIV,
  CLK_PERI_CTRL,
  CLK_ADC_CTRL,
  CLK_RTC_CTRL,
  UART0_BASE,
  UARTIBRD,
  UARTFBRD,
  UARTLCR_H,
  MHz,
  CLK_REF_SRC_XOSC,
  CLK_SYS_SRC_AUX,
  CLK_SYS_AUXSRC_PLL_SYS,
  CLK_SYS_AUXSRC_XOSC,
  CLK_PERI_ENABLE,
  CLK_PERI_AUXSRC_CLK_SYS,
  CLK_PERI_AUXSRC_PLL_USB,
  CLK_PERI_AUXSRC_ROSC,
  CLK_RTC_ENABLE,
  CLK_RTC_AUXSRC_XOSC,
  CLK_ADC_ENABLE,
  CLK_ADC_AUXSRC_XOSC,
  sys200,
  usb48,
} from '../../test-utils/clocks-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

describe('RPClocks: onChange', () => {
  // clk_ref = xosc 12 MHz, clk_sys = clk_ref, clk_peri = clk_sys로 맞춘다. CLK_REF_DIV 하나로 셋이 함께 바뀐다.
  function chainSysAndPeriToRef(rp2040: RP2040) {
    rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
    rp2040.writeUint32(CLK_SYS_CTRL, 0);
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_CLK_SYS);
  }

  it('바뀐 클록을 ref → sys → peri 순서로, 같은 클록은 등록 순서로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    const calls: Array<[string, number, number]> = [];
    // 등록은 일부러 알림 순서와 반대로 한다
    clocks.onChange('peri', (hz, oldHz) => calls.push(['peri', hz, oldHz]));
    clocks.onChange('sys', (hz, oldHz) => calls.push(['sys A', hz, oldHz]));
    clocks.onChange('sys', (hz, oldHz) => calls.push(['sys B', hz, oldHz]));
    clocks.onChange('ref', (hz, oldHz) => calls.push(['ref', hz, oldHz]));
    rp2040.writeUint32(CLK_REF_DIV, 2 << 8);
    expect(calls).toEqual([
      ['ref', 6 * MHz, 12 * MHz],
      ['sys A', 6 * MHz, 12 * MHz],
      ['sys B', 6 * MHz, 12 * MHz],
      ['peri', 6 * MHz, 12 * MHz],
    ]);
  });

  it('sys 리스너 안에서 읽은 peri 주파수는 이미 갱신된 값이다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    let periSeen = 0;
    clocks.onChange('sys', () => (periSeen = clocks.frequency('peri')));
    rp2040.writeUint32(CLK_REF_DIV, 2 << 8);
    expect(periSeen).toEqual(6 * MHz);
  });

  it('다시 계산한 값이 그대로면 알리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    sys200(rp2040);
    let calls = 0;
    rp2040.clocks.onChange('sys', () => calls++);
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS);
    expect(calls).toEqual(0);
  });

  it('리스너가 클록을 다시 바꾸면 나머지 리스너는 이전 값을 받지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    sys200(rp2040);
    clocks.onChange('sys', (hz) => {
      if (hz === 100 * MHz) {
        rp2040.writeUint32(CLK_SYS_DIV, 4 << 8); // 50 MHz
      }
    });
    const calls: Array<[number, number]> = [];
    clocks.onChange('sys', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.writeUint32(CLK_SYS_DIV, 2 << 8); // 100 MHz
    expect(calls).toEqual([[50 * MHz, 100 * MHz]]);
    expect(clocks.frequency('sys')).toEqual(50 * MHz);
  });

  it('리스너가 클록을 바꿨다가 되돌리면 남은 리스너는 안쪽 알림 뒤 바깥 알림도 받는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    sys200(rp2040);
    let reverted = false;
    clocks.onChange('sys', (hz) => {
      if (hz === 100 * MHz && !reverted) {
        reverted = true;
        rp2040.writeUint32(CLK_SYS_DIV, 4 << 8); // 50 MHz
        rp2040.writeUint32(CLK_SYS_DIV, 2 << 8); // 다시 100 MHz
      }
    });
    const calls: Array<[number, number]> = [];
    clocks.onChange('sys', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.writeUint32(CLK_SYS_DIV, 2 << 8); // 100 MHz
    // 캐시가 바깥 호출이 확정한 100 MHz로 돌아왔다. 그래서 바깥 알림 (100, 200)도 이어서 보낸다.
    expect(calls).toEqual([
      [50 * MHz, 100 * MHz],
      [100 * MHz, 50 * MHz],
      [100 * MHz, 200 * MHz],
    ]);
  });

  it('sys 리스너가 clk_peri를 바꾸면 peri 리스너는 안쪽 호출의 새 값만 받는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    clocks.onChange('sys', () =>
      rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_ROSC),
    );
    const calls: Array<[number, number]> = [];
    clocks.onChange('peri', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.writeUint32(CLK_REF_DIV, 2 << 8); // ref·sys·peri 12 → 6 MHz
    // oldHz는 바깥 호출이 확정한 6 MHz다. 리스너가 6 MHz 알림을 받지 않았어도 같다.
    expect(calls).toEqual([[6.5 * MHz, 6 * MHz]]);
  });

  it('sys·peri 리스너가 예외를 던져도 나머지 리스너를 부르고, 알림을 마친 뒤 첫 예외를 던진다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    const first = new Error('sys 리스너 실패');
    clocks.onChange('sys', () => {
      throw first;
    });
    const calls: Array<[string, number]> = [];
    clocks.onChange('sys', (hz) => calls.push(['sys', hz]));
    clocks.onChange('peri', () => {
      throw new Error('peri 리스너 실패');
    });
    clocks.onChange('peri', (hz) => calls.push(['peri', hz]));
    expect(() => rp2040.writeUint32(CLK_REF_DIV, 2 << 8)).toThrow(first);
    expect(calls).toEqual([
      ['sys', 6 * MHz],
      ['peri', 6 * MHz],
    ]);
  });

  it('먼저 던진 예외가 undefined면 뒤 리스너가 Error를 던져도 undefined를 다시 던진다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    clocks.onChange('sys', () => {
      throw undefined;
    });
    clocks.onChange('sys', () => {
      throw new Error('두 번째 예외');
    });
    const calls: number[] = [];
    clocks.onChange('peri', (hz) => calls.push(hz));
    let thrown = false;
    let caught: unknown = null;
    try {
      rp2040.writeUint32(CLK_REF_DIV, 2 << 8);
    } catch (e) {
      thrown = true;
      caught = e;
    }
    expect(thrown).toBe(true);
    expect(caught).toBeUndefined();
    expect(calls).toEqual([6 * MHz]);
  });

  it('리스너 안의 레지스터 쓰기에서 안쪽 리스너가 던진 예외는 그 리스너와 바깥 호출로 전파된다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    chainSysAndPeriToRef(rp2040);
    const inner = new Error('peri 리스너 실패');
    const steps: string[] = [];
    clocks.onChange('sys', () => {
      steps.push('쓰기 전');
      rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_ROSC);
      steps.push('쓰기 뒤');
    });
    clocks.onChange('peri', () => {
      throw inner;
    });
    expect(() => rp2040.writeUint32(CLK_REF_DIV, 2 << 8)).toThrow(inner);
    expect(steps).toEqual(['쓰기 전']);
  });

  it('clk_adc가 바뀌면 adc 리스너에 새 값과 이전 값을 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const calls: Array<[number, number]> = [];
    rp2040.clocks.onChange('adc', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_XOSC);
    expect(calls).toEqual([[12 * MHz, 48 * MHz]]);
  });

  it('clk_rtc가 바뀌면 rtc 리스너에 새 값과 이전 값을 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const calls: Array<[number, number]> = [];
    rp2040.clocks.onChange('rtc', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    expect(calls).toEqual([[12 * MHz, 46875]]);
  });

  it('해제 함수를 부른 뒤에는 알리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    let calls = 0;
    const unsubscribe = rp2040.clocks.onChange('sys', () => calls++);
    unsubscribe();
    sys200(rp2040);
    expect(calls).toEqual(0);
  });

  it('같은 리스너를 두 번 등록해도 한 번만 불리고, 먼저 부른 해제 함수만 true를 돌려준다', () => {
    const rp2040 = new RP2040(new MockClock());
    let calls = 0;
    const listener = () => calls++;
    const first = rp2040.clocks.onChange('sys', listener);
    const second = rp2040.clocks.onChange('sys', listener);
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC); // 125 → 12 MHz
    expect(calls).toEqual(1);
    expect(first()).toBe(true);
    expect(second()).toBe(false);
  });

  it('알림 도중 해제한 리스너는 부르지 않고, 새로 등록한 리스너는 부른다', () => {
    const rp2040 = new RP2040(new MockClock());
    const { clocks } = rp2040;
    const calls: string[] = [];
    let removeB = () => false;
    clocks.onChange('sys', () => {
      calls.push('A');
      removeB();
      clocks.onChange('sys', () => calls.push('C'));
    });
    removeB = clocks.onChange('sys', () => calls.push('B'));
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC); // 125 → 12 MHz
    expect(calls).toEqual(['A', 'C']);
  });
});

describe('RPClocks: 호환 API', () => {
  it('clkSys·clkPeri getter가 frequency()와 같은 값을 돌려준다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.clkSys).toEqual(125 * MHz);
    sys200(rp2040);
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_CLK_SYS);
    expect(rp2040.clkSys).toEqual(200 * MHz);
    expect(rp2040.clkPeri).toEqual(200 * MHz);
  });

  it("addClockListener는 onChange('sys')와 같은 알림을 받는다", () => {
    const rp2040 = new RP2040(new MockClock());
    const viaAdd: Array<[number, number]> = [];
    const viaOnChange: Array<[number, number]> = [];
    rp2040.addClockListener((clkSys, oldClkSys) => viaAdd.push([clkSys, oldClkSys]));
    rp2040.clocks.onChange('sys', (hz, oldHz) => viaOnChange.push([hz, oldHz]));
    sys200(rp2040);
    // PLL 쓰기의 첫 재계산이 clk_sys를 리셋 레지스터대로 clk_ref(ROSC)로 만든 뒤 XOSC, PLL_SYS로 간다.
    expect(viaAdd).toEqual([
      [6.5 * MHz, 125 * MHz],
      [12 * MHz, 6.5 * MHz],
      [200 * MHz, 12 * MHz],
    ]);
    expect(viaOnChange).toEqual(viaAdd);
  });
});

describe('RPClocks: 소비자', () => {
  const SYST_CSR = 0xe000e010;
  const SYST_CVR = 0xe000e018;
  const WATCHDOG_TICK = 0x4005802c;
  const PWM_CH0_CSR = 0x40050000;
  const PWM_CH0_CTR = 0x40050008;

  it('clk_sys가 200 MHz가 되면 SysTick이 1 µs에 200씩 줄어든다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    sys200(rp2040);
    rp2040.writeUint32(SYST_CSR, 0b101); // ENABLE, CLKSOURCE=프로세서 클록
    const before = rp2040.readUint32(SYST_CVR);
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toEqual(2000);
  });

  // 데이터시트 §4.6.1.1: SysTick은 microsecond tick(§4.7.2) 또는 시스템 클록을 센다.
  // ARMv6-M SYST_CSR.CLKSOURCE: 0 = 외부 기준 클록(RP2040은 TICK 생성기의 박자, 리셋 직후 1 µs), 1 = 프로세서 클록.
  it('CLKSOURCE=0이면 SysTick이 clk_sys와 관계없이 1 µs에 1씩 줄어든다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    sys200(rp2040);
    rp2040.writeUint32(SYST_CSR, 0b001); // ENABLE, CLKSOURCE=외부 기준 클록
    const before = rp2040.readUint32(SYST_CVR);
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toEqual(10);
  });

  // §4.7.2: SysTick의 기준 tick은 watchdog TICK 생성기가 만든다. CYCLES와 clk_ref에 따라 속도가 바뀐다.
  it('CLKSOURCE=0이면 SysTick이 WATCHDOG TICK.CYCLES로 느려진 박자를 센다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(WATCHDOG_TICK, 0x200 | 13); // clk_ref ROSC 6.5 MHz ÷ 13 = 500 kHz
    rp2040.writeUint32(SYST_CSR, 0b001);
    const before = rp2040.readUint32(SYST_CVR);
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toEqual(5);
  });

  it('CLKSOURCE=0이면 TICK.ENABLE=0일 때 SysTick이 서고 CLKSOURCE=1은 계속 센다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(WATCHDOG_TICK, 0);
    rp2040.writeUint32(SYST_CSR, 0b001);
    const before = rp2040.readUint32(SYST_CVR);
    clock.advance(10);
    expect(rp2040.readUint32(SYST_CVR)).toEqual(before);
    rp2040.writeUint32(SYST_CSR, 0b101);
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toBeGreaterThan(0);
  });

  it('CLKSOURCE=0이면 clk_ref가 ROSC에서 XOSC로 바뀔 때 박자를 따라간다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(WATCHDOG_TICK, 0x200 | 12);
    rp2040.writeUint32(SYST_CSR, 0b001);
    const before = rp2040.readUint32(SYST_CVR);
    rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC); // 12 MHz ÷ 12 = 1 MHz
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toEqual(10);
  });

  it('CLKSOURCE를 바꾸면 그때의 CVR에서 새 클록으로 이어서 센다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    sys200(rp2040);
    rp2040.writeUint32(SYST_CSR, 0b101); // ENABLE, CLKSOURCE=프로세서 클록
    const before = rp2040.readUint32(SYST_CVR);
    clock.advance(10);
    rp2040.writeUint32(SYST_CSR, 0b001); // CLKSOURCE=외부 기준 클록
    clock.advance(10);
    expect(before - rp2040.readUint32(SYST_CVR)).toEqual(2010);
  });

  it('clk_sys가 200 MHz가 되면 PWM 카운터가 1 µs에 200씩 늘어난다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    sys200(rp2040);
    rp2040.writeUint32(PWM_CH0_CSR, 1); // EN, DIV 리셋값 1
    const before = rp2040.readUint32(PWM_CH0_CTR);
    clock.advance(10);
    expect(rp2040.readUint32(PWM_CH0_CTR) - before).toEqual(2000);
  });
});

describe('RPClocks: clk_peri와 UART', () => {
  it('분주기를 설정한 UART에는 clk_peri가 바뀌면 baud를 다시 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    usb48(rp2040);
    // uart_init(uart0, 115200) against a 48 MHz clk_peri: 48e6 / (16 * 115200) = 26.0417
    rp2040.writeUint32(UARTIBRD, 26);
    rp2040.writeUint32(UARTFBRD, 3);
    rp2040.writeUint32(UARTLCR_H, 0); // pico-sdk처럼 더미 LCR_H 쓰기로 분주기를 반영한다
    const seen: number[] = [];
    rp2040.uart[0].onBaudRateChange = (baudRate) => seen.push(baudRate);
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_PLL_USB);
    expect(seen).toEqual([115177]); // 48e6 / (26.046875 * 16), rounded
  });

  it('수신 시간 초과 대기 중에 clk_peri가 바뀌면 남은 시간이 새 주파수를 따른다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    usb48(rp2040);
    rp2040.writeUint32(UARTIBRD, 26);
    rp2040.writeUint32(UARTFBRD, 3);
    rp2040.writeUint32(UARTLCR_H, 0x70);
    rp2040.writeUint32(UART0_BASE + 0x30, 0x301); // UARTEN, TXE, RXE
    const uart = rp2040.uart[0];
    const rtris = () => rp2040.readUint32(UART0_BASE + 0x3c) & (1 << 6);
    uart.feedByte(0x41);
    // 기본 clk_peri(clk_sys)로는 32비트가 약 106 µs다. 바꾼 뒤 48 MHz에서는 약 277.8 µs다.
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_PLL_USB);
    clock.advance(277);
    expect(rtris()).toBe(0);
    clock.advance(1);
    expect(rtris()).toBe(1 << 6);
  });

  it('펌웨어가 분주기를 설정하지 않은 UART에는 알리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    usb48(rp2040);
    let calls = 0;
    rp2040.uart[0].onBaudRateChange = () => calls++;
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_PLL_USB);
    expect(calls).toEqual(0);
  });
});
