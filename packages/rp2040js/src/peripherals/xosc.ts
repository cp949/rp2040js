import { type ClockSource, ClockSourceNotifier } from '../clock-source.js';
import type { RP2040 } from '../rp2040.js';
import type { DormantOscillator } from './clocks.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

// XOSC register offsets
const XOSC_CTRL = 0x00;
const CTRL_WRITE_BITS = 0x00ffffff;
const XOSC_STATUS = 0x04;
const XOSC_DORMANT = 0x08;
const XOSC_STARTUP = 0x0c;
const XOSC_COUNT = 0x1c;

// CTRL register bits
const CTRL_ENABLE_LSB = 12;
const CTRL_ENABLE_BITS = 0x00fff000;
const CTRL_FREQ_RANGE_BITS = 0x00000fff;

// CTRL FREQ_RANGE 값(데이터시트 표 260). 0xaa0은 1_15MHZ, 0xaa1~0xaa3은 RESERVED_1~3이다.
const CTRL_FREQ_RANGE_MIN = 0xaa0;
const CTRL_FREQ_RANGE_MAX = 0xaa3;

// CTRL ENABLE values
const CTRL_ENABLE_DISABLE = 0xd1e;
const CTRL_ENABLE_ENABLE = 0xfab;

// STATUS register bits
const STATUS_STABLE = 0x80000000; // bit 31
const STATUS_BADWRITE = 0x01000000; // bit 24
const STATUS_ENABLED = 0x00001000; // bit 12

// DORMANT register values
const DORMANT_VALUE = 0x636f6d61; // "coma" in ASCII
const WAKE_VALUE = 0x77616b65; // "wake" in ASCII

// STARTUP register bits
const STARTUP_X4 = 0x00100000; // bit 20
const STARTUP_DELAY_BITS = 0x00003fff;

// 칩 기본 수정 발진자 주파수(Hz). Raspberry Pi Pico와 대부분의 보드가 12 MHz를 쓴다.
export const DEFAULT_XOSC_HZ = 12_000_000;

export class RPXOSC extends BasePeripheral implements Peripheral, DormantOscillator, ClockSource {
  readonly kind = 'xosc';

  private readonly notifier = new ClockSourceNotifier();
  private hz = DEFAULT_XOSC_HZ;

  private ctrl = 0;
  private status = 0;
  // 표 262: 전원을 켜면 WAKE로 초기화된다.
  private dormant = WAKE_VALUE;
  private startup = 0;
  private count = 0;
  private enabled = false;
  private stable = false;
  private isDormant = false;

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    rp2040.clocks.registerOscillator(this);
    rp2040.clocks.registerSource(this.kind, this);
  }

  /** ENABLE이고 STABLE이며 dormant가 아니다. 주파수는 `running`과 무관하게 `frequency`가 낸다. */
  get running() {
    return this.enabled && this.stable && !this.isDormant;
  }

  /** 수정 발진자 주파수(Hz). `RP2040.xoscFreq`가 읽고 쓴다. */
  get frequency() {
    return this.hz;
  }

  set frequency(value: number) {
    if (value !== this.hz) {
      this.hz = value;
      this.notifier.emit();
    }
  }

  onChange(listener: () => void) {
    return this.notifier.add(listener);
  }

  /** `change()`가 상태를 바꾸기 전후의 `running`을 비교해 달라졌으면 알린다. */
  private notifyIfRunningChanged(change: () => void) {
    const before = this.running;
    change();
    if (this.running !== before) {
      this.notifier.emit();
    }
  }

  /** 전원 인가 상태로 돌린다. XOSC는 꺼져 있다. 알리지 않는다. 클록 재계산은 RPClocks.reset()이 한다. */
  reset() {
    this.ctrl = 0;
    this.status = 0;
    this.dormant = WAKE_VALUE;
    this.startup = 0;
    this.count = 0;
    this.enabled = false;
    this.stable = false;
    this.isDormant = false;
  }

  get dormantActive() {
    return this.isDormant;
  }

  /** dormant에서 깨운다. 켜져 있으면 바로 STABLE이 되고 DORMANT는 WAKE로 읽힌다. */
  wake() {
    this.notifyIfRunningChanged(() => this.wakeUp());
  }

  private wakeUp() {
    this.isDormant = false;
    if (this.enabled) {
      this.stable = true;
    }
    this.dormant = WAKE_VALUE;
  }

  readUint32(offset: number): number {
    switch (offset) {
      case XOSC_CTRL:
        return this.ctrl;

      case XOSC_STATUS: {
        let status = this.status;
        if (this.stable) {
          status |= STATUS_STABLE;
        }
        if (this.enabled) {
          status |= STATUS_ENABLED;
        }
        return status >>> 0;
      }

      case XOSC_DORMANT:
        return this.dormant;

      case XOSC_STARTUP:
        return this.startup;

      case XOSC_COUNT:
        return this.count;
    }

    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number): void {
    this.notifyIfRunningChanged(() => this.writeRegister(offset, value));
  }

  private writeRegister(offset: number, value: number): void {
    switch (offset) {
      case XOSC_CTRL: {
        // [31:24]는 예약이라 저장하지 않는다(표 260).
        value &= CTRL_WRITE_BITS;
        const enableValue = (value & CTRL_ENABLE_BITS) >>> CTRL_ENABLE_LSB;
        const freqRange = value & CTRL_FREQ_RANGE_BITS;
        let stored = value;

        // 표 260: FREQ_RANGE는 0xaa0~0xaa3만 유효하다. 0도 열거되지 않은 값이라 잘못된 값이다.
        // 잘못된 값은 이전 값을 유지한다. 가정: 표는 실제 값을 STATUS_FREQ_RANGE로 읽는다고 쓰지만
        // 그 필드는 "항상 0"이라, CTRL 읽기 값에도 이전 값을 적용한다.
        if (freqRange < CTRL_FREQ_RANGE_MIN || freqRange > CTRL_FREQ_RANGE_MAX) {
          this.status |= STATUS_BADWRITE;
          this.warn(`Invalid FREQ_RANGE value written: 0x${freqRange.toString(16)}`);
          stored = (value & ~CTRL_FREQ_RANGE_BITS) | (this.ctrl & CTRL_FREQ_RANGE_BITS);
        }
        this.ctrl = stored;

        if (enableValue === CTRL_ENABLE_DISABLE) {
          this.enabled = false;
          this.stable = false;
        } else {
          // 표 260: 잘못된 ENABLE은 발진기를 켠다. 0도 열거되지 않은 값이라 잘못된 값이다.
          // 가정: 잘못된 ENABLE이 켜는 방식은 0xfab 쓰기와 같다.
          // 가정: 저장 값은 쓴 값 그대로다. 표에 이전 값 유지가 없다.
          if (enableValue !== CTRL_ENABLE_ENABLE) {
            this.status |= STATUS_BADWRITE;
            // ENABLE 0은 Pico SDK xosc_init의 첫 쓰기(ctrl = FREQ_RANGE)라 부팅마다 나온다. 경고하지 않는다.
            const message = `Invalid ENABLE value written: 0x${enableValue.toString(16)}`;
            if (enableValue === 0) {
              this.debug(message);
            } else {
              this.warn(message);
            }
          }
          // 가정: dormant 중에도 enabled를 켠다. 표 261의 ENABLED는 "enabled but not necessarily running
          // and stable"이다. 표 262·§2.16.5는 발진을 멈춘다고만 쓰고 ENABLED 값은 말하지 않는다.
          // dormant 중에는 STABLE만 켜지 않고 WAKE에서 켠다.
          this.enabled = true;
          if (!this.isDormant) {
            // For simplicity, become stable immediately
            // In real hardware, this would take time based on STARTUP register
            this.stable = true;
          }
        }
        break;
      }

      case XOSC_STATUS:
        // Clear BADWRITE bit if written as 1 (write-1-to-clear)
        // WC 비트는 쓴 원래 값(rawWriteValue)으로 지운다(데이터시트 표 261, §A.2.2).
        // 원자적 쓰기의 value는 읽은 STATUS 값과 쓴 값을 합친 결과다.
        // 이 값으로 지우면 BADWRITE가 켜져 있을 때 쓰지 않아도 지워진다.
        this.status &= ~(this.rawWriteValue & STATUS_BADWRITE);
        break;

      case XOSC_DORMANT:
        if (value === DORMANT_VALUE) {
          this.isDormant = true;
          this.stable = false;
          this.dormant = value;
        } else {
          // 표 262: 잘못된 쓰기는 WAKE를 선택한다. 저장 값도 WAKE다(가정).
          // 표 261의 "COMA"를 DORMANT 레지스터의 잘못된 쓰기로 해석해 BADWRITE를 켠다(원문에 명시는 없다).
          if (value !== WAKE_VALUE) {
            this.status |= STATUS_BADWRITE;
            this.warn(`Invalid DORMANT value written: 0x${(value >>> 0).toString(16)}`);
          }
          this.wakeUp();
        }
        // 근원 발진기가 멈추거나 풀리면 칩의 dormant 상태가 바뀐다.
        this.rp2040.clocks.oscillatorDormantChanged();
        break;

      case XOSC_STARTUP:
        this.startup = value & (STARTUP_X4 | STARTUP_DELAY_BITS);
        break;

      case XOSC_COUNT:
        // Writing to COUNT starts the countdown
        this.count = value & 0xff;
        // For simplicity, we don't actually implement the countdown
        // In real hardware, this would decrement at the XOSC frequency
        break;

      default:
        super.writeUint32(offset, value);
    }
  }
}
