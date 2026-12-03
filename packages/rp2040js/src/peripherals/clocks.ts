import { ClockResus } from '../clock-resus.js';
import type { ClockSource } from '../clock-source.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';
import { DEFAULT_ROSC_HZ } from './rosc.js';

/** `RPClocks.frequency()`·`onChange()`로 다루는 클록 이름 */
export type ClockName = 'ref' | 'sys' | 'peri' | 'adc' | 'rtc';

/** 클록 주파수가 바뀐 뒤 불린다. 인자는 새 주파수와 이전 주파수(Hz)다. */
export type ClockListener = (hz: number, oldHz: number) => void;

// 재계산 뒤 값을 비교하고 알리는 순서
const CLOCK_NAMES: readonly ClockName[] = ['ref', 'sys', 'peri', 'adc', 'rtc'];

const MHz = 1_000_000;

/** 클록 트리가 주파수를 받는 소스 이름 */
export type ClockSourceName = 'xosc' | 'rosc' | 'pllSys' | 'pllUsb';

const CLK_GPOUT0_CTRL = 0x00;
const CLK_GPOUT0_DIV = 0x04;
const CLK_GPOUT0_SELECTED = 0x8;
const CLK_GPOUT1_CTRL = 0x0c;
const CLK_GPOUT1_DIV = 0x10;
const CLK_GPOUT1_SELECTED = 0x14;
const CLK_GPOUT2_CTRL = 0x18;
const CLK_GPOUT2_DIV = 0x01c;
const CLK_GPOUT2_SELECTED = 0x20;
const CLK_GPOUT3_CTRL = 0x24;
const CLK_GPOUT3_DIV = 0x28;
const CLK_GPOUT3_SELECTED = 0x2c;
const CLK_REF_CTRL = 0x30;
const CLK_REF_DIV = 0x34;
const CLK_REF_SELECTED = 0x38;
const CLK_SYS_CTRL = 0x3c;
const CLK_SYS_DIV = 0x40;
const CLK_SYS_SELECTED = 0x44;
const CLK_PERI_CTRL = 0x48;
const CLK_PERI_DIV = 0x4c;
const CLK_PERI_SELECTED = 0x50;
const CLK_USB_CTRL = 0x54;
const CLK_USB_DIV = 0x58;
const CLK_USB_SELECTED = 0x5c;
const CLK_ADC_CTRL = 0x60;
const CLK_ADC_DIV = 0x64;
const CLK_ADC_SELECTED = 0x68;
const CLK_RTC_CTRL = 0x6c;
const CLK_RTC_DIV = 0x70;
const CLK_RTC_SELECTED = 0x74;
const CLK_SYS_RESUS_CTRL = 0x78;
const CLK_SYS_RESUS_STATUS = 0x7c;
const FC0_REF_KHZ = 0x80;
const FC0_MIN_KHZ = 0x84;
const FC0_MAX_KHZ = 0x88;
const FC0_DELAY = 0x8c;
const FC0_INTERVAL = 0x90;
const FC0_SRC = 0x94;
const FC0_STATUS = 0x98;
const FC0_RESULT = 0x9c;
const WAKE_EN0 = 0xa0;
const WAKE_EN1 = 0xa4;
const SLEEP_EN0 = 0xa8;
const SLEEP_EN1 = 0xac;
const ENABLED0 = 0xb0;
const ENABLED1 = 0xb4;
// INTE(0xbc)·INTF(0xc0)·INTS(0xc4)는 InterruptRegisters가 INTR 다음의 표준 배치로 맡는다.
const CLOCKS_INTR = 0xb8;
// INTS는 InterruptRegisters가 읽는다. 쓰기는 RO라 여기서 무시한다.
const CLOCKS_INTS = 0xc4;
// INTR 비트 0은 CLK_SYS_RESUS다.
const INTR_CLK_SYS_RESUS = 1 << 0;

// WAKE_EN·SLEEP_EN은 클록 게이팅 없이 저장만 한다(표 248~251). 정의된 비트가 모두 1인 값이 리셋값이다.
const CLOCK_EN0_MASK = 0xffffffff;
const CLOCK_EN1_MASK = 0x7fff;

// FC0 레지스터 필드 폭(표 240~245)과 리셋값
const FC0_REF_KHZ_MASK = 0xfffff;
const FC0_KHZ_MASK = 0x1ffffff;
const FC0_DELAY_MASK = 0x7;
const FC0_DELAY_RESET = 1;
const FC0_INTERVAL_MASK = 0xf;
const FC0_INTERVAL_RESET = 8;
const FC0_SRC_MASK = 0xff;

// FC0_STATUS 비트(표 246)
const FC0_STATUS_PASS = 1 << 0;
const FC0_STATUS_DONE = 1 << 4;
const FC0_STATUS_FAIL = 1 << 16;
const FC0_STATUS_SLOW = 1 << 20;
const FC0_STATUS_FAST = 1 << 24;
const FC0_STATUS_DIED = 1 << 28;

// FC0_RESULT.KHZ는 [29:5]다(표 247).
const FC0_RESULT_KHZ_SHIFT = 5;

// FC0_SRC에서 소스 객체를 재는 값(표 245). 이름은 `RPClocks.source()`의 이름이다.
const FC0_SOURCES: Readonly<Record<number, ClockSourceName>> = {
  1: 'pllSys',
  2: 'pllUsb',
  3: 'rosc',
  5: 'xosc',
};
// FC0_SRC에서 클록 트리의 주파수를 재는 값
const FC0_CLOCKS: Readonly<Record<number, ClockName>> = {
  8: 'ref',
  9: 'sys',
  10: 'peri',
  12: 'adc',
  13: 'rtc',
};

// CLK_REF_CTRL
const CLK_REF_CTRL_SRC_MASK = 0x3;
const CLK_REF_CTRL_SRC_ROSC = 0x0;
const CLK_REF_CTRL_SRC_AUX = 0x1;
const CLK_REF_CTRL_SRC_XOSC = 0x2;
const CLK_REF_CTRL_AUXSRC_SHIFT = 5;
const CLK_REF_CTRL_AUXSRC_MASK = 0x3;
const CLK_REF_CTRL_AUXSRC_PLL_USB = 0x0;

// CLK_REF_DIV has no fractional part, only INT (bits 9:8)
const CLK_REF_DIV_INT_BITS = 0x300;
// CLK_ADC_DIV도 INT(비트 9:8)만 있다 (데이터시트 표 233)
const CLK_ADC_DIV_INT_BITS = 0x300;

// CLK_SYS_CTRL
const CLK_SYS_CTRL_SRC_MASK = 0x1;
const CLK_SYS_CTRL_SRC_REF = 0x0;
const CLK_SYS_CTRL_AUXSRC_SHIFT = 5;
const CLK_SYS_CTRL_AUXSRC_MASK = 0x7;
const CLK_SYS_CTRL_AUXSRC_PLL_SYS = 0x0;
const CLK_SYS_CTRL_AUXSRC_PLL_USB = 0x1;
const CLK_SYS_CTRL_AUXSRC_ROSC = 0x2;
const CLK_SYS_CTRL_AUXSRC_XOSC = 0x3;

// CLK_PERI_CTRL. clk_peri has no SRC mux and no divider: it is driven straight from AUXSRC,
// which uses its own encoding (not the CLK_SYS one).
const CLK_PERI_CTRL_ENABLE = 1 << 11;
const CLK_PERI_CTRL_KILL = 1 << 10;
const CLK_PERI_CTRL_AUXSRC_SHIFT = 5;
const CLK_PERI_CTRL_AUXSRC_MASK = 0x7;
const CLK_PERI_CTRL_AUXSRC_CLK_SYS = 0x0;
const CLK_PERI_CTRL_AUXSRC_PLL_SYS = 0x1;
const CLK_PERI_CTRL_AUXSRC_PLL_USB = 0x2;
const CLK_PERI_CTRL_AUXSRC_ROSC = 0x3;
const CLK_PERI_CTRL_AUXSRC_XOSC = 0x4;

// 데이터시트 §2.15.7 표 232 CLK_ADC_CTRL: AUXSRC 인코딩이 clk_peri와 다르다. 4·5는 GPIN0·GPIN1이다.
const CLK_ADC_CTRL_ENABLE = 1 << 11;
const CLK_ADC_CTRL_KILL = 1 << 10;
const CLK_ADC_CTRL_AUXSRC_SHIFT = 5;
const CLK_ADC_CTRL_AUXSRC_MASK = 0x7;
const CLK_ADC_CTRL_AUXSRC_PLL_USB = 0x0;
const CLK_ADC_CTRL_AUXSRC_PLL_SYS = 0x1;
const CLK_ADC_CTRL_AUXSRC_ROSC = 0x2;
const CLK_ADC_CTRL_AUXSRC_XOSC = 0x3;

// CLK_RTC_CTRL(표 235). ENABLE·KILL·AUXSRC 위치와 소스 번호는 CLK_ADC_CTRL과 같다.
const CLK_RTC_CTRL_ENABLE = 1 << 11;
const CLK_RTC_CTRL_KILL = 1 << 10;
const CLK_RTC_CTRL_AUXSRC_SHIFT = 5;
const CLK_RTC_CTRL_AUXSRC_MASK = 0x7;
const CLK_RTC_CTRL_AUXSRC_PLL_USB = 0x0;
const CLK_RTC_CTRL_AUXSRC_PLL_SYS = 0x1;
const CLK_RTC_CTRL_AUXSRC_ROSC = 0x2;
const CLK_RTC_CTRL_AUXSRC_XOSC = 0x3;

/** 펌웨어가 클록 레지스터를 쓰기 전 clk_rtc(Hz). pico-sdk `clocks_init()`가 PLL_USB 48 MHz를 1024로 나눠 맞추는 값이다. */
const DEFAULT_CLK_RTC_HZ = 46875;

// CLK_x_DIV: 24.8 fixed point (INT bits 31:8, FRAC bits 7:0)
const CLK_DIV_INT_SHIFT = 8;
const CLK_DIV_FRAC_MASK = 0xff;

/** Decodes a CLK_x_DIV register value. INT = 0 means divide by 2^16. */
function clockDivisor(div: number) {
  const int = div >>> CLK_DIV_INT_SHIFT;
  return int ? int + (div & CLK_DIV_FRAC_MASK) / 256 : 0x10000;
}

/**
 * dormant 상태가 될 수 있는 발진기(XOSC·ROSC). RPClocks가 근원 발진기 판정과 깨우기에 쓴다.
 * 공개 진입점(`index.ts`)에는 내보내지 않는다.
 */
export interface DormantOscillator {
  /** clk_sys 근원 판정에 쓰는 발진기 종류 */
  readonly kind: 'xosc' | 'rosc';

  /** DORMANT에 coma를 써서 발진이 멈춘 상태인지 */
  readonly dormantActive: boolean;

  /** 깨운다. 발진기가 켜져 있으면 STABLE이 되고 DORMANT는 WAKE로 읽힌다. */
  wake(): void;
}

export class RPClocks extends BasePeripheral implements Peripheral {
  gpout0Ctrl = 0;
  gpout0Div = 0x100;
  gpout1Ctrl = 0;
  gpout1Div = 0x100;
  gpout2Ctrl = 0;
  gpout2Div = 0x100;
  gpout3Ctrl = 0;
  gpout3Div = 0x100;
  refCtrl = 0;
  refDiv = 0x100;
  periCtrl = 0;
  periDiv = 0x100;
  usbCtrl = 0;
  usbDiv = 0x100;
  sysCtrl = 0;
  sysDiv = 0x100;
  adcCtrl = 0;
  adcDiv = 0x100;
  rtcCtrl = 0;
  rtcDiv = 0x100;

  // 마지막으로 확정한 주파수(Hz). frequency()가 재계산 없이 돌려준다.
  private readonly hz: Record<ClockName, number>;
  private readonly listeners: Record<ClockName, Set<ClockListener>> = {
    ref: new Set(),
    sys: new Set(),
    peri: new Set(),
    adc: new Set(),
    rtc: new Set(),
  };
  // chip dormant 조정에 참여하는 발진기와 깨우기 요청 판정(IO_BANK0 dormant_wake). 각자 생성자에서 등록한다.
  private readonly dormantOscillators: DormantOscillator[] = [];
  private dormantWakeRequested: () => boolean = () => false;
  // XOSC·ROSC는 생성자에서 registerSource()로 등록한다. PLL은 RP2040의 공개 멤버를 직접 본다.
  private readonly oscillatorSources: Partial<Record<'xosc' | 'rosc', ClockSource>> = {};
  // 주파수 카운터 FC0. 측정은 FC0_SRC 쓰기 즉시 끝난다.
  private fc0RefKhz = 0;
  private fc0MinKhz = 0;
  private fc0MaxKhz = FC0_KHZ_MASK;
  private fc0Delay = FC0_DELAY_RESET;
  private fc0Interval = FC0_INTERVAL_RESET;
  private fc0Src = 0;
  private fc0Status = 0;
  private fc0Result = 0;
  private wakeEn0 = CLOCK_EN0_MASK;
  private wakeEn1 = CLOCK_EN1_MASK;
  private sleepEn0 = CLOCK_EN0_MASK;
  private sleepEn1 = CLOCK_EN1_MASK;
  // update()가 한 번이라도 돌았는지. 그 전에는 발진기 주파수를 바꿔도 다시 계산하지 않는다.
  private updated = false;
  // 클록 복구(RESUS). 상태와 윈도우 규칙은 모듈이 갖고, 멈춤 판정과 clk_sys 반영은 RPClocks가 맡는다.
  private readonly resus: ClockResus;
  /** CLOCKS 인터럽트. INTR 비트 0은 RESUSSED의 수준이라 읽기 전용이고, CLEAR로만 내려간다. */
  readonly interrupts: InterruptRegisters;

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    // 펌웨어가 클록 레지스터를 쓰기 전 값이다.
    // - ref: 생성 시점의 roscFreq. 리셋 레지스터(SRC=ROSC, DIV=1)와 같은 계산이다.
    // - rtc 46875 Hz: 리셋 값이 아니다. pico-sdk `clocks_init()`가 clk_rtc를 PLL_USB 48 MHz ÷ 1024로 맞춘다.
    // - sys·peri 125 MHz, adc 48 MHz: 리셋 값이 아니다. pico-sdk `clocks_init()`가 설정하는 값이다
    //   (clk_sys·clk_peri는 PLL_SYS 125 MHz, clk_adc는 PLL_USB 48 MHz). 레지스터를 쓰지 않고
    //   코드를 바로 실행하는 테스트가 SDK 설정 뒤와 같은 속도로 돌게 한다.
    this.hz = this.initialFrequencies(DEFAULT_ROSC_HZ);
    // PLL 레지스터를 쓰면 바로 다시 계산한다. 첫 update() 전에도 계산한다.
    rp2040.pllSys.onChange(() => this.update());
    rp2040.pllUsb.onChange(() => this.update());
    this.interrupts = new InterruptRegisters((irq, level) => this.rp2040.setInterrupt(irq, level), {
      bits: INTR_CLK_SYS_RESUS,
      intr: CLOCKS_INTR,
      irq: IRQ.CLOCKS,
      clear: [],
    });
    this.resus = new ClockResus({
      clock: rp2040.clock,
      isStopped: () => this.sysSourceStopped,
      // CLK_REF_CTRL 쓰기는 update() 전에 판정하므로 캐시가 아닌 레지스터 값으로 계산한다.
      // 모델링하지 않은 소스(GPIN)라 0이면 마지막 값을 쓴다.
      refFrequency: () => this.refFreq || this.hz.ref,
      onChange: () => this.resusChanged(),
    });
  }

  // 펌웨어가 클록 레지스터를 쓰기 전 주파수. 생성자 주석을 따른다.
  private initialFrequencies(roscHz: number): Record<ClockName, number> {
    return {
      ref: roscHz,
      sys: 125 * MHz,
      peri: 125 * MHz,
      adc: 48 * MHz,
      rtc: DEFAULT_CLK_RTC_HZ,
    };
  }

  /**
   * 클록 레지스터를 리셋값으로, 주파수를 생성 직후 값으로 돌리고 바뀐 클록을 알린다.
   * 발진기·PLL은 이 메서드보다 먼저 리셋한다. 근원 발진기가 dormant가 아니므로 칩 dormant도 푼다.
   */
  reset() {
    this.gpout0Ctrl = 0;
    this.gpout0Div = 0x100;
    this.gpout1Ctrl = 0;
    this.gpout1Div = 0x100;
    this.gpout2Ctrl = 0;
    this.gpout2Div = 0x100;
    this.gpout3Ctrl = 0;
    this.gpout3Div = 0x100;
    this.refCtrl = 0;
    this.refDiv = 0x100;
    this.periCtrl = 0;
    this.periDiv = 0x100;
    this.usbCtrl = 0;
    this.usbDiv = 0x100;
    this.sysCtrl = 0;
    this.sysDiv = 0x100;
    this.adcCtrl = 0;
    this.adcDiv = 0x100;
    this.rtcCtrl = 0;
    this.rtcDiv = 0x100;
    this.fc0RefKhz = 0;
    this.fc0MinKhz = 0;
    this.fc0MaxKhz = FC0_KHZ_MASK;
    this.fc0Delay = FC0_DELAY_RESET;
    this.fc0Interval = FC0_INTERVAL_RESET;
    this.fc0Src = 0;
    this.fc0Status = 0;
    this.fc0Result = 0;
    this.wakeEn0 = CLOCK_EN0_MASK;
    this.wakeEn1 = CLOCK_EN1_MASK;
    this.sleepEn0 = CLOCK_EN0_MASK;
    this.sleepEn1 = CLOCK_EN1_MASK;
    this.updated = false;
    this.resus.reset();
    this.interrupts.reset();
    this.rp2040.core.dormant = false;
    this.applyFrequencies(this.initialFrequencies(this.source('rosc').frequency));
  }

  /** 클록의 현재 주파수(Hz). 마지막 `update()`가 확정한 값을 재계산 없이 돌려준다. */
  frequency(name: ClockName) {
    return this.hz[name];
  }

  /**
   * 클록 주파수가 바뀔 때마다 `listener`를 부른다. 해제 함수를 돌려준다.
   * 같은 클록의 리스너는 등록 순서로 불린다.
   */
  onChange(name: ClockName, listener: ClockListener) {
    const listeners = this.listeners[name];
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /**
   * PLL·CLOCKS 레지스터와 발진기 주파수로 클록 값을 다시 계산하고 바뀐 클록을 알린다.
   * - 모든 값을 확정한 뒤 ref → sys → peri → adc → rtc 순서로 알린다. 리스너 안의 `frequency()`는 새 값이다.
   * - 계산 결과가 0 Hz이면 마지막 값을 유지한다. 모델링하지 않은 소스이거나 멈춘 클록 생성기다.
   * - 리스너가 예외를 던져도 나머지 리스너를 부르고, 알림을 마친 뒤 첫 예외를 다시 던진다.
   */
  update() {
    this.updated = true;
    try {
      this.applyFrequencies({
        ref: this.refFreq,
        sys: this.sysFreq,
        peri: this.periFreq,
        adc: this.adcFreq,
        rtc: this.rtcFreq,
      });
    } finally {
      // 소스나 선택이 바뀌었으면 클록 복구가 멈춤을 다시 판정한다. 알림 리스너가 던져도 판정은 한다.
      this.resus.evaluate();
    }
  }

  /** 클록 복구가 RESUSSED나 강제 전환을 바꾼 뒤 부른다. INTR을 맞추고 clk_sys를 다시 계산해 알린다. */
  private resusChanged() {
    this.interrupts.assign(INTR_CLK_SYS_RESUS, this.resus.resussed ? INTR_CLK_SYS_RESUS : 0);
    this.update();
  }

  /** 주파수를 확정하고 바뀐 클록의 리스너를 부른다. 0 Hz는 마지막 값을 유지한다. */
  private applyFrequencies(next: Record<ClockName, number>) {
    const changed: Array<[ClockName, number, number]> = [];
    for (const name of CLOCK_NAMES) {
      const hz = next[name];
      const oldHz = this.hz[name];
      if (hz && hz !== oldHz) {
        this.hz[name] = hz;
        changed.push([name, hz, oldHz]);
      }
    }
    // 캐시는 이미 확정했다. 예외로 알림을 멈추면 남은 리스너는 이 변경을 다시 받지 못한다.
    // 그래서 모든 알림을 마친 뒤 첫 예외를 다시 던진다. undefined 예외도 던지도록 플래그로 기록한다.
    let failed = false;
    let error: unknown;
    for (const [name, hz, oldHz] of changed) {
      for (const listener of this.listeners[name]) {
        // 앞선 리스너가 레지스터를 써서 update()가 다시 돌았으면, 안쪽 호출이 새 값을 이미 알렸다.
        // 이전 값을 늦게 보내지 않는다.
        if (this.hz[name] !== hz) {
          break;
        }
        try {
          listener(hz, oldHz);
        } catch (e) {
          if (!failed) {
            failed = true;
            error = e;
          }
        }
      }
    }
    if (failed) {
      throw error;
    }
  }

  /**
   * `RP2040.xoscFreq`·`roscFreq` setter가 부르는 내부 훅이다. 직접 다시 계산하려면 `update()`를 쓴다.
   * 첫 `update()` 전이면 기본값을 지키려고 다시 계산하지 않는다.
   */
  oscillatorChanged() {
    if (this.updated) {
      this.update();
    } else {
      // 주파수는 다시 계산하지 않지만 클록 복구는 소스의 동작 상태를 본다.
      this.resus.evaluate();
    }
  }

  /**
   * 내부용. RESETS가 PLL 블록을 리셋한 뒤 부른다. 리셋한 PLL은 알리지 않으므로 클록 복구만 다시 판정한다.
   * 주파수는 다시 계산하지 않는다. 규칙은 docs/design/08-reset-sequence.md에 있다.
   */
  pllReset() {
    this.resus.evaluate();
  }

  /** 내부용. 발진기가 chip dormant 조정에 참여하려고 등록한다. */
  registerOscillator(oscillator: DormantOscillator) {
    this.dormantOscillators.push(oscillator);
  }

  /**
   * 내부용. XOSC·ROSC가 생성자에서 자신을 클록 소스로 등록한다.
   * 소스의 `onChange()`는 `oscillatorChanged()`로 이어진다. 첫 `update()` 전에는 기본값을 지키려고 다시 계산하지 않는다.
   */
  registerSource(name: 'xosc' | 'rosc', source: ClockSource) {
    this.oscillatorSources[name] = source;
    source.onChange(() => this.oscillatorChanged());
  }

  /** 내부용. 이름으로 클록 소스를 찾는다. */
  source(name: ClockSourceName): ClockSource {
    switch (name) {
      case 'pllSys':
        return this.rp2040.pllSys;
      case 'pllUsb':
        return this.rp2040.pllUsb;
      default: {
        const source = this.oscillatorSources[name];
        if (!source) {
          throw new Error(`클록 소스 ${name}이 등록되지 않았다`);
        }
        return source;
      }
    }
  }

  /** 내부용. IO_BANK0이 dormant_wake 요청(INTS가 0이 아님) 판정을 등록한다. */
  registerDormantWakeSource(requested: () => boolean) {
    this.dormantWakeRequested = requested;
  }

  /**
   * clk_sys의 근원 발진기. PLL은 XOSC에서 나오므로 xosc다. GPIN0·GPIN1은 발진기가 아니라 null이다.
   * 근원이 멈추면 칩이 멈춘다(§2.11.3).
   */
  get sysOscillator(): DormantOscillator['kind'] | null {
    if ((this.sysCtrl & CLK_SYS_CTRL_SRC_MASK) === CLK_SYS_CTRL_SRC_REF) {
      switch (this.refCtrl & CLK_REF_CTRL_SRC_MASK) {
        case CLK_REF_CTRL_SRC_ROSC:
          return 'rosc';
        case CLK_REF_CTRL_SRC_XOSC:
          return 'xosc';
        case CLK_REF_CTRL_SRC_AUX: {
          const auxsrc = (this.refCtrl >>> CLK_REF_CTRL_AUXSRC_SHIFT) & CLK_REF_CTRL_AUXSRC_MASK;
          return auxsrc === CLK_REF_CTRL_AUXSRC_PLL_USB ? 'xosc' : null;
        }
        default:
          return null;
      }
    }
    const auxsrc = (this.sysCtrl >>> CLK_SYS_CTRL_AUXSRC_SHIFT) & CLK_SYS_CTRL_AUXSRC_MASK;
    switch (auxsrc) {
      case CLK_SYS_CTRL_AUXSRC_PLL_SYS:
      case CLK_SYS_CTRL_AUXSRC_PLL_USB:
      case CLK_SYS_CTRL_AUXSRC_XOSC:
        return 'xosc';
      case CLK_SYS_CTRL_AUXSRC_ROSC:
        return 'rosc';
      default:
        return null;
    }
  }

  /**
   * 내부용. 발진기의 DORMANT 쓰기 뒤에 부른다.
   * - clk_sys 근원 발진기가 dormant가 되면 칩이 dormant에 들어간다. 이미 깨우기 조건이 충족돼 있으면 바로 깨어난다.
   * - 근원 발진기가 dormant가 아니게 되면(디버거가 wake를 쓴 경우 등) 칩이 깨어난다.
   * - CLK_REF_CTRL·CLK_SYS_CTRL을 써서 근원이 바뀔 때도 부른다.
   */
  oscillatorDormantChanged() {
    const { core } = this.rp2040;
    const source = this.sysOscillator;
    const sourceDormant = this.dormantOscillators.some(
      (oscillator) => oscillator.kind === source && oscillator.dormantActive,
    );
    if (core.dormant) {
      if (!sourceDormant) {
        core.dormant = false;
      }
    } else if (sourceDormant) {
      core.dormant = true;
      this.checkDormantWake();
    }
    // chip dormant 중에는 클록 복구가 멈춤으로 보지 않는다.
    this.resus.evaluate();
  }

  /** 내부용. dormant 중에 dormant_wake 요청이 있으면 dormant인 발진기를 모두 깨우고 칩을 깨운다. */
  checkDormantWake() {
    const { core } = this.rp2040;
    if (!core.dormant || !this.dormantWakeRequested()) {
      return;
    }
    // 가정: dormant인 발진기를 모두 깨운다. §2.11.3은 "발진기 하나를 다시 시작한다"고만 쓴다.
    // 가정: startup 지연 없이 STABLE로 둔다. dormant 중에는 시계가 멈춰 있어 지연을 관찰할 수 없다.
    for (const oscillator of this.dormantOscillators) {
      if (oscillator.dormantActive) {
        oscillator.wake();
      }
    }
    core.dormant = false;
    this.resus.evaluate();
  }

  /** clk_ref frequency, in Hz. GPIN0/GPIN1 are not modelled and yield 0. */
  get refFreq() {
    return this.refSourceFreq / clockDivisor(this.refDiv & CLK_REF_DIV_INT_BITS);
  }

  /** clk_sys frequency, in Hz. GPIN0/GPIN1 are not modelled and yield 0. */
  get sysFreq() {
    return this.sysSourceFreq / clockDivisor(this.sysDiv);
  }

  /**
   * clk_peri frequency, in Hz. Feeds the UART and SPI baud rate generators. Returns 0 while
   * the clock generator is stopped, and for the GPIN0/GPIN1 sources we do not model.
   */
  get periFreq() {
    if (!(this.periCtrl & CLK_PERI_CTRL_ENABLE) || this.periCtrl & CLK_PERI_CTRL_KILL) {
      return 0;
    }
    switch ((this.periCtrl >>> CLK_PERI_CTRL_AUXSRC_SHIFT) & CLK_PERI_CTRL_AUXSRC_MASK) {
      case CLK_PERI_CTRL_AUXSRC_CLK_SYS:
        return this.sysFreq;
      case CLK_PERI_CTRL_AUXSRC_PLL_SYS:
        return this.source('pllSys').frequency;
      case CLK_PERI_CTRL_AUXSRC_PLL_USB:
        return this.source('pllUsb').frequency;
      case CLK_PERI_CTRL_AUXSRC_ROSC:
        return this.source('rosc').frequency;
      case CLK_PERI_CTRL_AUXSRC_XOSC:
        return this.source('xosc').frequency;
      default:
        return 0;
    }
  }

  /**
   * clk_adc 주파수(Hz). 클록 생성기가 멈췄거나 모델링하지 않은 GPIN0·GPIN1 소스면 0이다.
   */
  get adcFreq() {
    if (!(this.adcCtrl & CLK_ADC_CTRL_ENABLE) || this.adcCtrl & CLK_ADC_CTRL_KILL) {
      return 0;
    }
    let sourceFreq;
    switch ((this.adcCtrl >>> CLK_ADC_CTRL_AUXSRC_SHIFT) & CLK_ADC_CTRL_AUXSRC_MASK) {
      case CLK_ADC_CTRL_AUXSRC_PLL_USB:
        sourceFreq = this.source('pllUsb').frequency;
        break;
      case CLK_ADC_CTRL_AUXSRC_PLL_SYS:
        sourceFreq = this.source('pllSys').frequency;
        break;
      case CLK_ADC_CTRL_AUXSRC_ROSC:
        sourceFreq = this.source('rosc').frequency;
        break;
      case CLK_ADC_CTRL_AUXSRC_XOSC:
        sourceFreq = this.source('xosc').frequency;
        break;
      default:
        return 0;
    }
    return sourceFreq / clockDivisor(this.adcDiv & CLK_ADC_DIV_INT_BITS);
  }

  /**
   * clk_rtc 주파수(Hz). 클록 생성기가 멈췄거나 모델링하지 않은 GPIN0·GPIN1 소스면 0이다.
   * CLK_RTC_DIV는 INT[31:8]·FRAC[7:0]이 모두 있다(표 236). INT가 0이면 2^16으로 나눈다.
   */
  get rtcFreq() {
    if (!(this.rtcCtrl & CLK_RTC_CTRL_ENABLE) || this.rtcCtrl & CLK_RTC_CTRL_KILL) {
      return 0;
    }
    let sourceFreq;
    switch ((this.rtcCtrl >>> CLK_RTC_CTRL_AUXSRC_SHIFT) & CLK_RTC_CTRL_AUXSRC_MASK) {
      case CLK_RTC_CTRL_AUXSRC_PLL_USB:
        sourceFreq = this.source('pllUsb').frequency;
        break;
      case CLK_RTC_CTRL_AUXSRC_PLL_SYS:
        sourceFreq = this.source('pllSys').frequency;
        break;
      case CLK_RTC_CTRL_AUXSRC_ROSC:
        sourceFreq = this.source('rosc').frequency;
        break;
      case CLK_RTC_CTRL_AUXSRC_XOSC:
        sourceFreq = this.source('xosc').frequency;
        break;
      default:
        return 0;
    }
    return sourceFreq / clockDivisor(this.rtcDiv);
  }

  /**
   * FC0_SRC를 쓰면 즉시 측정을 끝낸다. 가상 시계로 측정 구간을 흉내 내지 않는다.
   * - 소스(PLL·XOSC·ROSC)는 `running`이 true일 때만 `frequency`를 잰다. 멈췄으면 DIED다.
   * - 클록(clk_ref·clk_sys·clk_peri·clk_adc·clk_rtc)은 `frequency()`를 잰다. 클록은 마지막 값을 유지하므로 DIED가 아니다.
   * - 지원하지 않는 값(NULL·rosc_clksrc_ph·GPIN·clk_usb·범위 밖)은 DIED다(가정).
   * - RESULT.KHZ는 주파수를 kHz로 내림한 값이고 FRAC은 0이다(가정: 데이터시트에 FRAC 단위가 없다).
   */
  private measureFrequency(src: number) {
    let hz: number | null = null;
    const sourceName = FC0_SOURCES[src];
    const clockName = FC0_CLOCKS[src];
    if (sourceName) {
      const source = this.source(sourceName);
      hz = source.running ? source.frequency : null;
    } else if (clockName) {
      hz = this.hz[clockName];
    }
    if (hz === null) {
      this.fc0Result = 0;
      this.fc0Status = FC0_STATUS_DONE | FC0_STATUS_DIED | FC0_STATUS_FAIL;
      return;
    }
    const khz = Math.floor(hz / 1000) & FC0_KHZ_MASK;
    this.fc0Result = khz << FC0_RESULT_KHZ_SHIFT;
    let status = FC0_STATUS_DONE;
    if (khz > this.fc0MaxKhz) {
      status |= FC0_STATUS_FAST | FC0_STATUS_FAIL;
    } else if (khz < this.fc0MinKhz) {
      status |= FC0_STATUS_SLOW | FC0_STATUS_FAIL;
    } else {
      status |= FC0_STATUS_PASS;
    }
    this.fc0Status = status;
  }

  /**
   * 클록 복구가 clk_sys를 clk_ref로 되돌릴 멈춤인지. 모두 만족해야 한다.
   * - chip dormant가 아니다.
   * - clk_sys의 SRC가 AUX이고, AUX가 고른 소스가 모델링한 것(PLL·ROSC·XOSC)이며 멈췄다.
   * - clk_ref의 뿌리 소스가 멈추지 않았다. 멈췄으면 되살릴 수 없다. 모델링하지 않은 뿌리(GPIN)는 살아 있다고 본다.
   * 멈춤은 소스의 `running`으로 판정한다. 주파수는 멈춰도 마지막 값을 유지하기 때문이다.
   */
  private get sysSourceStopped() {
    if (this.rp2040.core.dormant) {
      return false;
    }
    if ((this.sysCtrl & CLK_SYS_CTRL_SRC_MASK) === CLK_SYS_CTRL_SRC_REF) {
      return false;
    }
    const sys = this.sysAuxSource;
    if (!sys || !this.sourceStopped(sys)) {
      return false;
    }
    const ref = this.refRootSource;
    return !ref || !this.sourceStopped(ref);
  }

  /** clk_sys의 AUXSRC가 고른 소스. 모델링하지 않은 GPIN 등은 null이다. */
  private get sysAuxSource(): ClockSourceName | null {
    switch ((this.sysCtrl >>> CLK_SYS_CTRL_AUXSRC_SHIFT) & CLK_SYS_CTRL_AUXSRC_MASK) {
      case CLK_SYS_CTRL_AUXSRC_PLL_SYS:
        return 'pllSys';
      case CLK_SYS_CTRL_AUXSRC_PLL_USB:
        return 'pllUsb';
      case CLK_SYS_CTRL_AUXSRC_ROSC:
        return 'rosc';
      case CLK_SYS_CTRL_AUXSRC_XOSC:
        return 'xosc';
      default:
        return null;
    }
  }

  /** clk_ref의 뿌리 소스. 모델링하지 않은 GPIN 등은 null이다. */
  private get refRootSource(): ClockSourceName | null {
    switch (this.refCtrl & CLK_REF_CTRL_SRC_MASK) {
      case CLK_REF_CTRL_SRC_ROSC:
        return 'rosc';
      case CLK_REF_CTRL_SRC_XOSC:
        return 'xosc';
      case CLK_REF_CTRL_SRC_AUX: {
        const auxsrc = (this.refCtrl >>> CLK_REF_CTRL_AUXSRC_SHIFT) & CLK_REF_CTRL_AUXSRC_MASK;
        return auxsrc === CLK_REF_CTRL_AUXSRC_PLL_USB ? 'pllUsb' : null;
      }
      default:
        return null;
    }
  }

  /**
   * 소스가 멈췄는지. PLL은 자기 `running`이 거짓이거나 기준인 XOSC가 멈췄으면 멈춘 것으로 본다.
   * PLL의 `running` 값 자체는 바꾸지 않고 이 판정에서만 쓴다.
   */
  private sourceStopped(name: ClockSourceName) {
    if (!this.source(name).running) {
      return true;
    }
    return (name === 'pllSys' || name === 'pllUsb') && !this.source('xosc').running;
  }

  private get refSourceFreq() {
    switch (this.refCtrl & CLK_REF_CTRL_SRC_MASK) {
      case CLK_REF_CTRL_SRC_ROSC:
        return this.source('rosc').frequency;
      case CLK_REF_CTRL_SRC_XOSC:
        return this.source('xosc').frequency;
      case CLK_REF_CTRL_SRC_AUX: {
        const auxsrc = (this.refCtrl >>> CLK_REF_CTRL_AUXSRC_SHIFT) & CLK_REF_CTRL_AUXSRC_MASK;
        return auxsrc === CLK_REF_CTRL_AUXSRC_PLL_USB ? this.source('pllUsb').frequency : 0;
      }
      default:
        return 0;
    }
  }

  private get sysSourceFreq() {
    // 클록 복구가 강제 전환한 동안은 CLK_SYS_CTRL을 쓴 값 그대로 두고 clk_ref에서 나온다.
    if (this.resus.forced || (this.sysCtrl & CLK_SYS_CTRL_SRC_MASK) === CLK_SYS_CTRL_SRC_REF) {
      return this.refFreq;
    }
    switch ((this.sysCtrl >>> CLK_SYS_CTRL_AUXSRC_SHIFT) & CLK_SYS_CTRL_AUXSRC_MASK) {
      case CLK_SYS_CTRL_AUXSRC_PLL_SYS:
        return this.source('pllSys').frequency;
      case CLK_SYS_CTRL_AUXSRC_PLL_USB:
        return this.source('pllUsb').frequency;
      case CLK_SYS_CTRL_AUXSRC_ROSC:
        return this.source('rosc').frequency;
      case CLK_SYS_CTRL_AUXSRC_XOSC:
        return this.source('xosc').frequency;
      default:
        return 0;
    }
  }

  readUint32(offset: number) {
    switch (offset) {
      case CLK_GPOUT0_CTRL:
        return this.gpout0Ctrl & 0b100110001110111100000;
      case CLK_GPOUT0_DIV:
        return this.gpout0Div;
      case CLK_GPOUT0_SELECTED:
        return 1;
      case CLK_GPOUT1_CTRL:
        return this.gpout1Ctrl & 0b100110001110111100000;
      case CLK_GPOUT1_DIV:
        return this.gpout1Div;
      case CLK_GPOUT1_SELECTED:
        return 1;
      case CLK_GPOUT2_CTRL:
        return this.gpout2Ctrl & 0b100110001110111100000;
      case CLK_GPOUT2_DIV:
        return this.gpout2Div;
      case CLK_GPOUT2_SELECTED:
        return 1;
      case CLK_GPOUT3_CTRL:
        return this.gpout3Ctrl & 0b100110001110111100000;
      case CLK_GPOUT3_DIV:
        return this.gpout3Div;
      case CLK_GPOUT3_SELECTED:
        return 1;
      case CLK_REF_CTRL:
        return this.refCtrl & 0b000001100011;
      case CLK_REF_DIV:
        return this.refDiv & CLK_REF_DIV_INT_BITS; // b8..9 = int divisor. no frac divisor present
      case CLK_REF_SELECTED:
        return 1 << (this.refCtrl & 0x03);
      case CLK_SYS_CTRL:
        return this.sysCtrl & 0b000011100001;
      case CLK_SYS_DIV:
        return this.sysDiv;
      case CLK_SYS_SELECTED:
        return this.resus.forced ? 1 : 1 << (this.sysCtrl & 0x01);
      case CLK_PERI_CTRL:
        return this.periCtrl & 0b110011100000;
      case CLK_PERI_DIV:
        return this.periDiv;
      case CLK_PERI_SELECTED:
        return 1;
      case CLK_USB_CTRL:
        return this.usbCtrl & 0b100110000110011100000;
      case CLK_USB_DIV:
        return this.usbDiv;
      case CLK_USB_SELECTED:
        return 1;
      case CLK_ADC_CTRL:
        return this.adcCtrl & 0b100110000110011100000;
      case CLK_ADC_DIV:
        return this.adcDiv & CLK_ADC_DIV_INT_BITS;
      case CLK_ADC_SELECTED:
        return 1;
      case CLK_RTC_CTRL:
        return this.rtcCtrl & 0b100110000110011100000;
      case CLK_RTC_DIV:
        return this.rtcDiv >>> 0; // INT 31:8, FRAC 7:0 모두 읽기 가능
      case CLK_RTC_SELECTED:
        return 1;
      case CLK_SYS_RESUS_CTRL:
        return this.resus.read();
      case CLK_SYS_RESUS_STATUS:
        return this.resus.resussed ? 1 : 0;
      case WAKE_EN0:
        return this.wakeEn0;
      case WAKE_EN1:
        return this.wakeEn1;
      case SLEEP_EN0:
        return this.sleepEn0;
      case SLEEP_EN1:
        return this.sleepEn1;
      // 가정: ENABLED는 실제로 켜진 클록이다. 게이팅을 모델링하지 않으므로 WAKE_EN과 같게 읽는다.
      case ENABLED0:
        return this.wakeEn0;
      case ENABLED1:
        return this.wakeEn1;
      case FC0_REF_KHZ:
        return this.fc0RefKhz;
      case FC0_MIN_KHZ:
        return this.fc0MinKhz;
      case FC0_MAX_KHZ:
        return this.fc0MaxKhz;
      case FC0_DELAY:
        return this.fc0Delay;
      case FC0_INTERVAL:
        return this.fc0Interval;
      case FC0_SRC:
        return this.fc0Src;
      case FC0_STATUS:
        return this.fc0Status;
      case FC0_RESULT:
        return this.fc0Result;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number): void {
    switch (offset) {
      case CLK_GPOUT0_CTRL:
        this.gpout0Ctrl = value;
        break;
      case CLK_GPOUT0_DIV:
        this.gpout0Div = value;
        break;
      case CLK_GPOUT1_CTRL:
        this.gpout1Ctrl = value;
        break;
      case CLK_GPOUT1_DIV:
        this.gpout1Div = value;
        break;
      case CLK_GPOUT2_CTRL:
        this.gpout2Ctrl = value;
        break;
      case CLK_GPOUT2_DIV:
        this.gpout2Div = value;
        break;
      case CLK_GPOUT3_CTRL:
        this.gpout3Ctrl = value;
        break;
      case CLK_GPOUT3_DIV:
        this.gpout3Div = value;
        break;
      case CLK_REF_CTRL:
        this.refCtrl = value;
        // 근원 발진기가 바뀌면 dormant 상태도 다시 판단한다.
        this.oscillatorDormantChanged();
        this.update();
        break;
      case CLK_REF_DIV:
        this.refDiv = value;
        this.update();
        break;
      case CLK_SYS_CTRL:
        this.sysCtrl = value;
        // 근원 발진기가 바뀌면 dormant 상태도 다시 판단한다.
        this.oscillatorDormantChanged();
        this.update();
        break;
      case CLK_SYS_DIV:
        this.sysDiv = value;
        this.update();
        break;
      case CLK_PERI_CTRL:
        this.periCtrl = value;
        this.update();
        break;
      case CLK_PERI_DIV:
        this.periDiv = value;
        break;
      case CLK_USB_CTRL:
        this.usbCtrl = value;
        break;
      case CLK_USB_DIV:
        // INT[9:8]만 있다(표 252). 하위 8비트는 예약이다.
        this.usbDiv = value & 0x300;
        break;
      case CLK_ADC_CTRL:
        this.adcCtrl = value;
        this.update();
        break;
      case CLK_ADC_DIV:
        this.adcDiv = value;
        this.update();
        break;
      case CLK_RTC_CTRL:
        this.rtcCtrl = value;
        this.update();
        break;
      case CLK_RTC_DIV:
        this.rtcDiv = value;
        this.update();
        break;
      case CLK_SYS_RESUS_CTRL:
        this.resus.write(value);
        break;
      case CLK_SYS_RESUS_STATUS:
        break; /* RO */
      case WAKE_EN0:
        this.wakeEn0 = (value & CLOCK_EN0_MASK) >>> 0;
        break;
      case WAKE_EN1:
        this.wakeEn1 = value & CLOCK_EN1_MASK;
        break;
      case SLEEP_EN0:
        this.sleepEn0 = (value & CLOCK_EN0_MASK) >>> 0;
        break;
      case SLEEP_EN1:
        this.sleepEn1 = value & CLOCK_EN1_MASK;
        break;
      case ENABLED0:
      case ENABLED1:
      case CLOCKS_INTR:
      case CLOCKS_INTS:
        break; /* RO */
      case FC0_REF_KHZ:
        this.fc0RefKhz = value & FC0_REF_KHZ_MASK;
        break;
      case FC0_MIN_KHZ:
        this.fc0MinKhz = value & FC0_KHZ_MASK;
        break;
      case FC0_MAX_KHZ:
        this.fc0MaxKhz = value & FC0_KHZ_MASK;
        break;
      case FC0_DELAY:
        this.fc0Delay = value & FC0_DELAY_MASK;
        break;
      case FC0_INTERVAL:
        this.fc0Interval = value & FC0_INTERVAL_MASK;
        break;
      case FC0_SRC:
        this.fc0Src = value & FC0_SRC_MASK;
        this.measureFrequency(this.fc0Src);
        break;
      case FC0_STATUS:
      case FC0_RESULT:
        break; /* RO */
      default:
        super.writeUint32(offset, value);
        break;
    }
  }
}
