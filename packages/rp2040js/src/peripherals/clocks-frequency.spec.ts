// RPClocks가 레지스터 상태에서 계산하는 주파수를 확인한다: 리셋 기본값, CLK_REF·CLK_SYS·CLK_PERI·CLK_ADC·CLK_RTC의 소스·분주 조합, 발진기 주파수 변경, *_DIV 읽기.
// 경계: clk_rtc 계산은 이 파일에 둔다. 변경 통지와 SysTick·UART 같은 소비자는 clocks-consumers.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  CLOCKS_BASE,
  CLK_REF_CTRL,
  CLK_REF_DIV,
  CLK_SYS_CTRL,
  CLK_SYS_DIV,
  CLK_PERI_CTRL,
  CLK_ADC_CTRL,
  CLK_ADC_DIV,
  CLK_RTC_CTRL,
  CLK_RTC_DIV,
  CLK_RTC_SELECTED,
  PLL_SYS_BASE,
  MHz,
  CLK_REF_SRC_XOSC,
  CLK_SYS_SRC_AUX,
  CLK_SYS_AUXSRC_XOSC,
  CLK_SYS_AUXSRC_GPIN0,
  CLK_PERI_ENABLE,
  CLK_PERI_KILL,
  CLK_PERI_AUXSRC_CLK_SYS,
  CLK_PERI_AUXSRC_PLL_USB,
  CLK_RTC_ENABLE,
  CLK_RTC_KILL,
  CLK_RTC_AUXSRC_PLL_USB,
  CLK_RTC_AUXSRC_PLL_SYS,
  CLK_RTC_AUXSRC_ROSC,
  CLK_RTC_AUXSRC_XOSC,
  CLK_RTC_AUXSRC_GPIN0,
  CLK_ADC_ENABLE,
  CLK_ADC_KILL,
  CLK_ADC_AUXSRC_PLL_USB,
  CLK_ADC_AUXSRC_PLL_SYS,
  CLK_ADC_AUXSRC_ROSC,
  CLK_ADC_AUXSRC_XOSC,
  CLK_ADC_AUXSRC_GPIN0,
  CLK_ADC_AUXSRC_GPIN1,
  initPll,
  setSysClock,
  sys200,
  usb48,
} from '../../test-utils/clocks-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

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
