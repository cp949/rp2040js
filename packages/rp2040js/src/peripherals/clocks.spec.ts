import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const CLOCKS_BASE = 0x40008000;
const CLK_REF_CTRL = CLOCKS_BASE + 0x30;
const CLK_REF_DIV = CLOCKS_BASE + 0x34;
const CLK_SYS_CTRL = CLOCKS_BASE + 0x3c;
const CLK_SYS_DIV = CLOCKS_BASE + 0x40;
const CLK_PERI_CTRL = CLOCKS_BASE + 0x48;
const CLK_ADC_CTRL = CLOCKS_BASE + 0x60;
const CLK_ADC_DIV = CLOCKS_BASE + 0x64;
const CLK_RTC_CTRL = CLOCKS_BASE + 0x6c;
const CLK_RTC_DIV = CLOCKS_BASE + 0x70;
const CLK_RTC_SELECTED = CLOCKS_BASE + 0x74;

const PLL_SYS_BASE = 0x40028000;
const PLL_USB_BASE = 0x4002c000;
// PLL register offsets
const PLL_CS = 0x00;
const PLL_PWR = 0x04;
const PLL_FBDIV_INT = 0x08;
const PLL_PRIM = 0x0c;

const UART0_BASE = 0x40034000;
const UARTIBRD = UART0_BASE + 0x24;
const UARTFBRD = UART0_BASE + 0x28;
const UARTLCR_H = UART0_BASE + 0x2c;

const MHz = 1_000_000;

/** CLK_REF_CTRL.SRC = xosc_clksrc */
const CLK_REF_SRC_XOSC = 0x2;
/** CLK_SYS_CTRL.SRC = clksrc_clk_sys_aux */
const CLK_SYS_SRC_AUX = 0x1;
/** CLK_SYS_CTRL.AUXSRC = clksrc_pll_sys */
const CLK_SYS_AUXSRC_PLL_SYS = 0x0 << 5;
/** CLK_SYS_CTRL.AUXSRC = xosc_clksrc */
const CLK_SYS_AUXSRC_XOSC = 0x3 << 5;
/** CLK_SYS_CTRL.AUXSRC = clksrc_gpin0 */
const CLK_SYS_AUXSRC_GPIN0 = 0x4 << 5;
/** CLK_PERI_CTRL.ENABLE */
const CLK_PERI_ENABLE = 1 << 11;
/** CLK_PERI_CTRL.KILL */
const CLK_PERI_KILL = 1 << 10;
/** CLK_PERI_CTRL.AUXSRC = clk_sys */
const CLK_PERI_AUXSRC_CLK_SYS = 0x0 << 5;
/** CLK_PERI_CTRL.AUXSRC = clksrc_pll_usb */
const CLK_PERI_AUXSRC_PLL_USB = 0x2 << 5;
/** CLK_PERI_CTRL.AUXSRC = rosc_clksrc_ph */
const CLK_PERI_AUXSRC_ROSC = 0x3 << 5;
/** CLK_ADC_CTRL.ENABLE */
const CLK_RTC_ENABLE = 1 << 11;
const CLK_RTC_KILL = 1 << 10;
/** CLK_RTC_CTRL.AUXSRC (표 235) */
const CLK_RTC_AUXSRC_PLL_USB = 0x0 << 5;
const CLK_RTC_AUXSRC_PLL_SYS = 0x1 << 5;
const CLK_RTC_AUXSRC_ROSC = 0x2 << 5;
const CLK_RTC_AUXSRC_XOSC = 0x3 << 5;
const CLK_RTC_AUXSRC_GPIN0 = 0x4 << 5;
const CLK_ADC_ENABLE = 1 << 11;
/** CLK_ADC_CTRL.KILL */
const CLK_ADC_KILL = 1 << 10;
/** CLK_ADC_CTRL.AUXSRC = clksrc_pll_usb */
const CLK_ADC_AUXSRC_PLL_USB = 0x0 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_pll_sys */
const CLK_ADC_AUXSRC_PLL_SYS = 0x1 << 5;
/** CLK_ADC_CTRL.AUXSRC = rosc_clksrc_ph */
const CLK_ADC_AUXSRC_ROSC = 0x2 << 5;
/** CLK_ADC_CTRL.AUXSRC = xosc_clksrc */
const CLK_ADC_AUXSRC_XOSC = 0x3 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_gpin0 */
const CLK_ADC_AUXSRC_GPIN0 = 0x4 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_gpin1 */
const CLK_ADC_AUXSRC_GPIN1 = 0x5 << 5;

/** Configures a PLL the way pico-sdk's `pll_init()` does. PD·VCOPD를 꺼야 PLL이 주파수를 낸다. */
function initPll(
  rp2040: RP2040,
  base: number,
  { refdiv = 1, fbdiv = 125, postdiv1 = 6, postdiv2 = 2 } = {},
) {
  rp2040.writeUint32(base + PLL_PWR, 0);
  rp2040.writeUint32(base + PLL_CS, refdiv);
  rp2040.writeUint32(base + PLL_FBDIV_INT, fbdiv);
  rp2040.writeUint32(base + PLL_PRIM, (postdiv1 << 16) | (postdiv2 << 12));
}

/**
 * Configures PLL_SYS, then points clk_ref at the crystal and clk_sys at PLL_SYS, as
 * `clocks_init()` / `set_sys_clock_khz()` do.
 */
function setSysClock(rp2040: RP2040, pllConfig = {}) {
  initPll(rp2040, PLL_SYS_BASE, pllConfig);
  rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
  rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS);
}

/** clk_sys를 200 MHz로 둔다. 12 MHz / 1 * 100 / (6 * 1). arduino-pico의 Pico 기본값이다. */
const sys200 = (rp2040: RP2040) => setSysClock(rp2040, { fbdiv: 100, postdiv1: 6, postdiv2: 1 });
/** PLL_USB를 pico-sdk clocks_init()처럼 48 MHz로 둔다. 12 / 1 * 40 / (5 * 2). */
const usb48 = (rp2040: RP2040) =>
  initPll(rp2040, PLL_USB_BASE, { fbdiv: 40, postdiv1: 5, postdiv2: 2 });

describe('RPClocks: 기본값', () => {
  it('펌웨어가 클록 레지스터를 쓰기 전에는 ref 6.5 MHz, sys·peri 125 MHz, adc 48 MHz다', () => {
    const { clocks } = new RP2040(new MockClock());
    expect(clocks.frequency('ref')).toEqual(6.5 * MHz);
    expect(clocks.frequency('sys')).toEqual(125 * MHz);
    expect(clocks.frequency('peri')).toEqual(125 * MHz);
    expect(clocks.frequency('adc')).toEqual(48 * MHz);
  });
});

describe('RPClocks: 레지스터 상태별 주파수', () => {
  it.each([
    { state: 'PLL_SYS 200 MHz', setup: sys200, hz: 200 * MHz },
    {
      state: 'CLK_SYS_DIV 2.5',
      setup: (rp2040: RP2040) => {
        setSysClock(rp2040);
        rp2040.writeUint32(CLK_SYS_DIV, (2 << 8) | 128);
      },
      hz: 50 * MHz,
    },
    {
      state: 'CLK_SYS_DIV INT 0(2^16 분주)',
      setup: (rp2040: RP2040) => {
        setSysClock(rp2040);
        rp2040.writeUint32(CLK_SYS_DIV, 0);
      },
      hz: (125 * MHz) / 0x10000,
    },
    {
      state: 'AUXSRC xosc',
      setup: (rp2040: RP2040) =>
        rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC),
      hz: 12 * MHz,
    },
    {
      state: 'SRC clk_ref(xosc / 2)',
      setup: (rp2040: RP2040) => {
        rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
        rp2040.writeUint32(CLK_REF_DIV, 2 << 8);
        rp2040.writeUint32(CLK_SYS_CTRL, 0);
      },
      hz: 6 * MHz,
    },
    {
      state: '모델링하지 않은 GPIN0(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        sys200(rp2040);
        rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_GPIN0);
      },
      hz: 200 * MHz,
    },
  ])('clk_sys: $state → $hz Hz', ({ setup, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040);
    expect(rp2040.clocks.frequency('sys')).toEqual(hz);
  });

  // clk_peri = clk_sys 200 MHz. 마지막 값 유지 행은 PLL_USB 48 MHz를 골라, 다시 계산했으면 48 MHz가 되게 한다.
  const peri200 = (rp2040: RP2040) => {
    usb48(rp2040);
    sys200(rp2040);
    rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_CLK_SYS);
  };

  it.each([
    { state: 'AUXSRC clk_sys(200 MHz)', setup: peri200, hz: 200 * MHz },
    {
      state: 'AUXSRC PLL_USB',
      setup: (rp2040: RP2040) => {
        usb48(rp2040);
        sys200(rp2040);
        rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_ENABLE | CLK_PERI_AUXSRC_PLL_USB);
      },
      hz: 48 * MHz,
    },
    {
      state: 'clk_sys 200 MHz에서 ENABLE을 끄고 PLL_USB 선택(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        peri200(rp2040);
        rp2040.writeUint32(CLK_PERI_CTRL, CLK_PERI_AUXSRC_PLL_USB);
      },
      hz: 200 * MHz,
    },
    {
      state: 'clk_sys 200 MHz에서 KILL을 켜고 PLL_USB 선택(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        peri200(rp2040);
        rp2040.writeUint32(
          CLK_PERI_CTRL,
          CLK_PERI_ENABLE | CLK_PERI_KILL | CLK_PERI_AUXSRC_PLL_USB,
        );
      },
      hz: 200 * MHz,
    },
  ])('clk_peri: $state → $hz Hz', ({ setup, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040);
    expect(rp2040.clocks.frequency('peri')).toEqual(hz);
  });

  // PLL_USB 48 MHz 행은 기본값 48 MHz와 구분하려고 XOSC 12 MHz를 거친다.
  // 마지막 값 유지 행은 시작 소스(XOSC 또는 ROSC)와 다른 소스를 골라, 다시 계산했으면 값이 달라지게 한다.
  // GPIN 행은 ROSC에서 시작하고 ROSC 주파수를 바꿔 다시 계산한다. GPIN을 ROSC·XOSC로 잘못 계산하면 값이 달라진다.
  const adcXosc = (rp2040: RP2040) =>
    rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_XOSC);

  it.each([
    { state: 'AUXSRC XOSC', setup: adcXosc, hz: 12 * MHz },
    {
      state: 'AUXSRC PLL_USB 48 MHz',
      setup: (rp2040: RP2040) => {
        usb48(rp2040);
        adcXosc(rp2040);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_PLL_USB);
      },
      hz: 48 * MHz,
    },
    {
      state: 'AUXSRC PLL_SYS 200 MHz',
      setup: (rp2040: RP2040) => {
        sys200(rp2040);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_PLL_SYS);
      },
      hz: 200 * MHz,
    },
    {
      state: 'AUXSRC ROSC',
      setup: (rp2040: RP2040) =>
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_ROSC),
      hz: 6.5 * MHz,
    },
    {
      state: 'PLL_USB 48 MHz에서 DIV INT 2',
      setup: (rp2040: RP2040) => {
        usb48(rp2040);
        rp2040.writeUint32(CLK_ADC_DIV, 2 << 8);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_PLL_USB);
      },
      hz: 24 * MHz,
    },
    {
      state: 'PLL_USB 48 MHz에서 DIV에 INT 2와 INT 밖 비트 10·7',
      setup: (rp2040: RP2040) => {
        usb48(rp2040);
        rp2040.writeUint32(CLK_ADC_DIV, (2 << 8) | (1 << 10) | 0x80);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_PLL_USB);
      },
      hz: 24 * MHz,
    },
    {
      state: 'XOSC 12 MHz에서 DIV INT 2를 쓰면 바로 다시 계산',
      setup: (rp2040: RP2040) => {
        adcXosc(rp2040);
        rp2040.writeUint32(CLK_ADC_DIV, 2 << 8);
      },
      hz: 6 * MHz,
    },
    {
      state: 'XOSC 12 MHz에서 ENABLE을 끄고 ROSC 선택(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        adcXosc(rp2040);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_AUXSRC_ROSC);
      },
      hz: 12 * MHz,
    },
    {
      state: 'XOSC 12 MHz에서 KILL을 켜고 ROSC 선택(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        adcXosc(rp2040);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_KILL | CLK_ADC_AUXSRC_ROSC);
      },
      hz: 12 * MHz,
    },
    {
      state: 'ROSC 6.5 MHz에서 모델링하지 않은 GPIN0을 고른 뒤 ROSC 7 MHz(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_ROSC);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_GPIN0);
        rp2040.roscFreq = 7 * MHz;
      },
      hz: 6.5 * MHz,
    },
    {
      state: 'ROSC 6.5 MHz에서 모델링하지 않은 GPIN1을 고른 뒤 ROSC 7 MHz(마지막 값 유지)',
      setup: (rp2040: RP2040) => {
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_ROSC);
        rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_ENABLE | CLK_ADC_AUXSRC_GPIN1);
        rp2040.roscFreq = 7 * MHz;
      },
      hz: 6.5 * MHz,
    },
  ])('clk_adc: $state → $hz Hz', ({ setup, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040);
    expect(rp2040.clocks.frequency('adc')).toEqual(hz);
  });
});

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

describe('RPClocks: 발진기 주파수 변경', () => {
  it('클록 레지스터를 쓰기 전 xoscFreq를 바꾸면 sys는 125 MHz로 남고 알림이 없다가, 첫 재계산에 반영된다', () => {
    const rp2040 = new RP2040(new MockClock());
    let calls = 0;
    rp2040.clocks.onChange('sys', () => calls++);
    rp2040.xoscFreq = 16 * MHz;
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
    expect(calls).toEqual(0);
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('sys')).toEqual(16 * MHz);
  });

  it('클록 레지스터를 쓴 뒤 xoscFreq를 바꾸면 다시 계산하고 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    sys200(rp2040);
    const calls: Array<[number, number]> = [];
    rp2040.clocks.onChange('sys', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.xoscFreq = 6 * MHz;
    expect(rp2040.clocks.frequency('sys')).toEqual(100 * MHz);
    expect(calls).toEqual([[100 * MHz, 200 * MHz]]);
  });

  it('클록 레지스터를 쓴 뒤 roscFreq를 바꾸면 ROSC에서 오는 clk_ref를 다시 계산하고 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_REF_CTRL, 0); // SRC = rosc_clksrc_ph
    const calls: Array<[number, number]> = [];
    rp2040.clocks.onChange('ref', (hz, oldHz) => calls.push([hz, oldHz]));
    rp2040.roscFreq = 6 * MHz;
    expect(rp2040.clocks.frequency('ref')).toEqual(6 * MHz);
    expect(calls).toEqual([[6 * MHz, 6.5 * MHz]]);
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

describe('RPClocks: *_DIV 레지스터 읽기', () => {
  const CLK_RTC_DIV = CLOCKS_BASE + 0x70;

  it('CLK_REF_DIV 리셋 값으로 INT=1(0x100)을 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(CLK_REF_DIV)).toEqual(0x100);
  });

  it('CLK_REF_DIV에 쓴 INT 필드(비트 9:8)를 다시 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_REF_DIV, 0x200);
    expect(rp2040.readUint32(CLK_REF_DIV)).toEqual(0x200);
  });

  it('CLK_ADC_DIV에 쓴 INT 필드(비트 9:8)를 다시 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_ADC_DIV, 0x2ff);
    expect(rp2040.readUint32(CLK_ADC_DIV)).toEqual(0x200);
  });

  it('CLK_RTC_DIV에 쓴 INT(31:8)와 FRAC(7:0)을 다시 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_DIV, 0x12345);
    expect(rp2040.readUint32(CLK_RTC_DIV)).toEqual(0x12345);
  });
});

// clk_rtc: CLK_RTC_CTRL·CLK_RTC_DIV(표 235·236). DIV는 INT[31:8]·FRAC[7:0]이다.
describe('클록 트리: clk_rtc', () => {
  /** 펌웨어가 clk_rtc를 XOSC / 256으로 두는 것과 같다(pico-sdk clocks_init). */
  const sdkRtc = (rp2040: RP2040) => {
    rp2040.writeUint32(CLK_RTC_DIV, 256 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
  };

  it('펌웨어가 클록 레지스터를 쓰기 전에는 46875 Hz다', () => {
    expect(new RP2040(new MockClock()).clocks.frequency('rtc')).toEqual(46875);
  });

  it('XOSC 12 MHz를 256으로 나누면 46875 Hz다', () => {
    const rp2040 = new RP2040(new MockClock());
    sdkRtc(rp2040);
    expect(rp2040.clocks.frequency('rtc')).toEqual(46875);
  });

  it.each([
    { state: 'DIV INT 2·FRAC 128(2.5)', div: (2 << 8) | 128, hz: 4.8 * MHz },
    { state: 'DIV INT 1', div: 1 << 8, hz: 12 * MHz },
    { state: 'DIV INT 0은 2^16으로 나눈다', div: 0, hz: (12 * MHz) / 65536 },
  ])('clk_rtc: $state → $hz Hz', ({ div, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_DIV, div);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('rtc')).toEqual(hz);
  });

  it('CLK_RTC_DIV는 INT와 FRAC 32비트를 모두 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_DIV, 0xabcdef12);
    expect(rp2040.readUint32(CLK_RTC_DIV)).toEqual(0xabcdef12);
  });

  it.each([
    { state: 'AUXSRC XOSC', ctrl: CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC, hz: 12 * MHz },
    { state: 'AUXSRC ROSC', ctrl: CLK_RTC_ENABLE | CLK_RTC_AUXSRC_ROSC, hz: 6.5 * MHz },
  ])('clk_rtc: $state → $hz Hz', ({ ctrl, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_DIV, 1 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, ctrl);
    expect(rp2040.clocks.frequency('rtc')).toEqual(hz);
  });

  it('AUXSRC가 PLL이면 PLL 주파수를 따른다', () => {
    const rp2040 = new RP2040(new MockClock());
    usb48(rp2040);
    rp2040.writeUint32(CLK_RTC_DIV, 1 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_PLL_USB);
    expect(rp2040.clocks.frequency('rtc')).toEqual(48 * MHz);
    initPll(rp2040, PLL_SYS_BASE);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_PLL_SYS);
    expect(rp2040.clocks.frequency('rtc')).toEqual(125 * MHz);
  });

  it('ENABLE가 꺼지거나 KILL이 켜지거나 GPIN이면 마지막 값을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    sdkRtc(rp2040);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('rtc')).toEqual(46875);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_KILL | CLK_RTC_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('rtc')).toEqual(46875);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_GPIN0);
    expect(rp2040.clocks.frequency('rtc')).toEqual(46875);
  });

  it('CTRL을 쓴 뒤 DIV만 바꿔도 clk_rtc를 다시 계산한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('rtc')).toEqual(12 * MHz);
    rp2040.writeUint32(CLK_RTC_DIV, 256 << 8);
    expect(rp2040.clocks.frequency('rtc')).toEqual(46875);
  });

  it('KILL이 켜지면 계산값은 0 Hz이고 캐시는 마지막 값을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_RTC_DIV, 1 << 8);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_AUXSRC_XOSC);
    expect(rp2040.clocks.frequency('rtc')).toEqual(12 * MHz);
    rp2040.writeUint32(CLK_RTC_CTRL, CLK_RTC_ENABLE | CLK_RTC_KILL | CLK_RTC_AUXSRC_ROSC);
    expect(rp2040.clocks.rtcFreq).toEqual(0);
    expect(rp2040.clocks.frequency('rtc')).toEqual(12 * MHz);
  });

  it('CLK_RTC_SELECTED는 1로 읽힌다', () => {
    expect(new RP2040(new MockClock()).readUint32(CLK_RTC_SELECTED)).toEqual(1);
  });
});

describe('RPClocks: 원자적 별칭 쓰기 결과가 비트 31을 켜도 부호 없는 값으로 읽는다', () => {
  it('CLK_SYS_DIV에 XOR 별칭으로 INT의 최상위 비트를 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CLK_SYS_DIV, 0x100);
    rp2040.writeUint32(CLK_SYS_DIV | 0x1000, 0x80000000);
    expect(rp2040.readUint32(CLK_SYS_DIV)).toBe(0x80000100);
  });
});
