// CLOCKS 블록의 주파수 카운터 FC0(오프셋 0x80~0x9c)의 레지스터와 측정 규칙을 가진다.
// 측정은 FC0_SRC를 쓰는 즉시 끝난다. 가상 시계로 측정 구간을 흉내 내지 않는다.
// 소스 객체와 클록 주파수는 주입받은 함수로만 읽는다. `RP2040`과 `RPClocks`를 가져오지 않는다.
// 레지스터 표와 측정 값은 docs/design/15-clock-sources.md의 "주파수 카운터 FC0" 절에 있다.
import type { ClockSource } from './clock-source.js';
import type { ClockName, ClockSourceName } from './peripherals/clocks.js';

const FC0_REF_KHZ = 0x80;
const FC0_MIN_KHZ = 0x84;
const FC0_MAX_KHZ = 0x88;
const FC0_DELAY = 0x8c;
const FC0_INTERVAL = 0x90;
const FC0_SRC = 0x94;
const FC0_STATUS = 0x98;
const FC0_RESULT = 0x9c;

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

/** `ClockFrequencyCounter`가 칩 모델 대신 받는 조회 함수 */
export interface ClockFrequencyCounterOptions {
  /** 소스 객체를 이름으로 찾는다. */
  source: (name: ClockSourceName) => ClockSource;

  /** 클록 트리가 확정한 클록 주파수(Hz)를 읽는다. */
  frequency: (name: ClockName) => number;
}

/** CLOCKS의 FC0 레지스터(0x80~0x9c)와 소스·클록 주파수 측정. FC0_SRC를 쓰면 즉시 측정을 끝낸다. */
export class ClockFrequencyCounter {
  private readonly options: ClockFrequencyCounterOptions;
  private refKhz = 0;
  private minKhz = 0;
  private maxKhz = FC0_KHZ_MASK;
  private delay = FC0_DELAY_RESET;
  private interval = FC0_INTERVAL_RESET;
  private src = 0;
  private status = 0;
  private result = 0;

  constructor(options: ClockFrequencyCounterOptions) {
    this.options = options;
  }

  /** `offset`이 FC0 레지스터(4바이트 정렬된 0x80~0x9c)인지 */
  contains(offset: number) {
    return offset >= FC0_REF_KHZ && offset <= FC0_RESULT && (offset & 3) === 0;
  }

  /** 레지스터를 리셋값으로 되돌린다. 칩 리셋이 부른다. */
  reset() {
    this.refKhz = 0;
    this.minKhz = 0;
    this.maxKhz = FC0_KHZ_MASK;
    this.delay = FC0_DELAY_RESET;
    this.interval = FC0_INTERVAL_RESET;
    this.src = 0;
    this.status = 0;
    this.result = 0;
  }

  /** FC0 레지스터를 읽는다. `contains(offset)`이 참일 때만 부른다. */
  read(offset: number) {
    switch (offset) {
      case FC0_REF_KHZ:
        return this.refKhz;
      case FC0_MIN_KHZ:
        return this.minKhz;
      case FC0_MAX_KHZ:
        return this.maxKhz;
      case FC0_DELAY:
        return this.delay;
      case FC0_INTERVAL:
        return this.interval;
      case FC0_SRC:
        return this.src;
      case FC0_STATUS:
        return this.status;
      case FC0_RESULT:
        return this.result;
      default:
        return 0;
    }
  }

  /** FC0 레지스터를 쓴다. `contains(offset)`이 참일 때만 부른다. STATUS·RESULT는 읽기 전용이라 버린다. */
  write(offset: number, value: number) {
    switch (offset) {
      case FC0_REF_KHZ:
        this.refKhz = value & FC0_REF_KHZ_MASK;
        break;
      case FC0_MIN_KHZ:
        this.minKhz = value & FC0_KHZ_MASK;
        break;
      case FC0_MAX_KHZ:
        this.maxKhz = value & FC0_KHZ_MASK;
        break;
      case FC0_DELAY:
        this.delay = value & FC0_DELAY_MASK;
        break;
      case FC0_INTERVAL:
        this.interval = value & FC0_INTERVAL_MASK;
        break;
      case FC0_SRC:
        this.src = value & FC0_SRC_MASK;
        this.measure(this.src);
        break;
    }
  }

  /**
   * FC0_SRC를 쓰면 즉시 측정을 끝낸다.
   * - 소스(PLL·XOSC·ROSC)는 `running`이 true일 때만 `frequency`를 잰다. 멈췄으면 DIED다.
   * - 클록(clk_ref·clk_sys·clk_peri·clk_adc·clk_rtc)은 주파수 조회 값을 잰다. 클록은 마지막 값을 유지하므로 DIED가 아니다.
   * - 지원하지 않는 값(NULL·rosc_clksrc_ph·GPIN·clk_usb·범위 밖)은 DIED다(가정).
   * - RESULT.KHZ는 주파수를 kHz로 내림한 값이고 FRAC은 0이다(가정: 데이터시트에 FRAC 단위가 없다).
   */
  private measure(src: number) {
    let hz: number | null = null;
    const sourceName = FC0_SOURCES[src];
    const clockName = FC0_CLOCKS[src];
    if (sourceName) {
      const source = this.options.source(sourceName);
      hz = source.running ? source.frequency : null;
    } else if (clockName) {
      hz = this.options.frequency(clockName);
    }
    if (hz === null) {
      this.result = 0;
      this.status = FC0_STATUS_DONE | FC0_STATUS_DIED | FC0_STATUS_FAIL;
      return;
    }
    const khz = Math.floor(hz / 1000) & FC0_KHZ_MASK;
    this.result = khz << FC0_RESULT_KHZ_SHIFT;
    let status = FC0_STATUS_DONE;
    if (khz > this.maxKhz) {
      status |= FC0_STATUS_FAST | FC0_STATUS_FAIL;
    } else if (khz < this.minKhz) {
      status |= FC0_STATUS_SLOW | FC0_STATUS_FAIL;
    } else {
      status |= FC0_STATUS_PASS;
    }
    this.status = status;
  }
}
