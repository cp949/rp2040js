import { type ClockSource, ClockSourceNotifier } from '../clock-source.js';
import type { RP2040 } from '../rp2040.js';
import type { DormantOscillator } from './clocks.js';
import { BasePeripheral, Peripheral } from './peripheral.js';
import { RegisterTable } from './register-table.js';

// ROSC 레지스터 오프셋(데이터시트 표 265)
const ROSC_CTRL = 0x00;
const ROSC_FREQA = 0x04;
const ROSC_FREQB = 0x08;
const ROSC_DORMANT = 0x0c;
const ROSC_DIV = 0x10;
const ROSC_PHASE = 0x14;
const ROSC_STATUS = 0x18;
const ROSC_RANDOMBIT = 0x1c;
const ROSC_COUNT = 0x20;

// CTRL 비트(표 266)
const CTRL_ENABLE_LSB = 12;
const CTRL_ENABLE_BITS = 0x00fff000;
const CTRL_ENABLE_DISABLE = 0xd1e;
const CTRL_ENABLE_ENABLE = 0xfab;
const CTRL_FREQ_RANGE_RESET = 0xaa0;

// STATUS 비트(표 272)
const STATUS_STABLE = 0x80000000; // bit 31
const STATUS_BADWRITE = 0x01000000; // bit 24
const STATUS_ENABLED = 0x00001000; // bit 12

// DORMANT 값(표 269)
const DORMANT_VALUE = 0x636f6d61; // "coma"
const WAKE_VALUE = 0x77616b65; // "wake"

// FREQA·FREQB는 PASSWD[31:16]와 스테이지별 구동 세기 3비트만 저장한다(표 267·268).
const FREQ_STAGE_BITS = 0xffff7777;
// DIV는 [11:0]만 저장한다. 리셋은 div=16이다(표 270 본문).
const DIV_BITS = 0xfff;
const DIV_BASE = 0xaa0;
const DIV_RESET = DIV_BASE + 16;
// 표 270: DIV를 쓰지 않은 기준 주파수는 div=16일 때다.
const DIV_NOMINAL = 16;

// PHASE(표 271): PASSWD[11:4], ENABLE[3], FLIP[2], SHIFT[1:0]. 리셋은 ENABLE만 1이다.
const PHASE_BITS = 0xfff;
const PHASE_RESET = 0x8;
// COUNT(표 274): [7:0]
const COUNT_BITS = 0xff;
// 부동소수 오차로 정수 경계에서 한 칸 더 읽지 않게 하는 허용값(주기 단위).
const COUNT_TOLERANCE = 1e-9;

// RANDOMBIT 의사난수의 고정 시드. 첫 출력이 표 273의 리셋값 1이 되는 값이다.
const RANDOMBIT_SEED = 0x9e3779b9;

/** DIV 레지스터 값의 실효 분주비. 표 270: 0xaa0 + div에서 div=0은 32, 1~31은 그대로, 그 밖은 31이다. */
function effectiveDivisor(div: number) {
  const value = div - DIV_BASE;
  if (value === 0) {
    return 32;
  }
  return value >= 1 && value <= 31 ? value : 31;
}

/**
 * 링 오실레이터(ROSC)의 최소 구현이다.
 *
 * CTRL.ENABLE, STATUS, DORMANT, DIV, RANDOMBIT, COUNT를 처리한다. FREQA·FREQB는 저장만 하고 주파수에 영향을 주지 않는다.
 * PHASE는 저장만 한다(위상 이동 출력이 없다). BADWRITE도 켜지 않는다(위 가정과 같은 이유).
 *
 * COUNT(표 274)는 ROSC 주파수로 0까지 세고 멈춘다. 0이 아닌 값을 쓰면 시작하고 0을 쓰면 멈춘다.
 * ROSC가 켜져 있고 안정적이며 dormant가 아닌 동안만 센다. 주파수나 상태가 바뀌기 전 구간은 이전 주파수로 센다.
 *
 * `frequency`는 기준 주파수 × 16 ÷ 실효 분주비다. 기준 주파수는 div=16일 때의 주파수이고 `RP2040.roscFreq`가 읽고 쓴다.
 * RANDOMBIT은 고정 시드의 의사난수 비트열이다(가정: 실물은 발진기 출력을 읽는다). 칩 리셋이 시드로 되돌린다.
 *
 * 가정: 데이터시트 §B.2.2(RP2040-E10)는 ROSC의 BADWRITE를 신뢰할 수 없다고 한다.
 * 실물 BADWRITE가 항상 켜지는지 알 수 없으므로, 표 266·269가 잘못된 값이라고 쓴 ENABLE과 DORMANT만 BADWRITE를 켠다.
 * FREQ_RANGE·FREQA·FREQB·DIV·PHASE는 BADWRITE를 켜지 않는다.
 * STATUS.DIV_RUNNING(bit 16)은 구현하지 않고 0으로 읽는다. SDK는 이 비트를 읽지 않는다.
 */
// 칩 기본 링 발진기 주파수(Hz). 실물은 전압·온도에 따라 달라진다.
export const DEFAULT_ROSC_HZ = 6_500_000;

export class RPROSC extends BasePeripheral implements Peripheral, DormantOscillator, ClockSource {
  readonly kind = 'rosc';

  private readonly notifier = new ClockSourceNotifier();
  // div=16일 때의 주파수(Hz). DIV 설정과 관계없다.
  private hz = DEFAULT_ROSC_HZ;
  private random = RANDOMBIT_SEED;

  // 칩은 ROSC로 시작하므로 리셋 직후 발진 중이다. 표 272는 ENABLED가 칩 시작 중에 1이 된다고 쓴다.
  // CTRL.ENABLE 리셋값은 undef라 ENABLE(0xfab)로 가정한다.
  private ctrl = (CTRL_ENABLE_ENABLE << CTRL_ENABLE_LSB) | CTRL_FREQ_RANGE_RESET;
  private status = 0;
  // 표 269: 전원을 켜면 WAKE로 초기화된다.
  private dormant = WAKE_VALUE;
  private freqa = 0;
  private freqb = 0;
  private div = DIV_RESET;
  private enabled = true;
  private stable = true;
  private isDormant = false;
  // COUNT의 남은 박자 수. 소수 박자까지 가진다. `countSyncNanos`까지 센 값이다.
  private countRemaining = 0;
  private countSyncNanos = 0;
  private readonly registers = new RegisterTable([
    { offset: ROSC_PHASE, reset: PHASE_RESET, writeMask: PHASE_BITS },
  ]);

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    rp2040.clocks.registerOscillator(this);
    rp2040.clocks.registerSource(this.kind, this);
  }

  /** ENABLE이고 STABLE이며 dormant가 아니다. 주파수는 `running`과 무관하게 `frequency`가 낸다. */
  get running() {
    return this.enabled && this.stable && !this.isDormant;
  }

  /** div=16일 때의 주파수(Hz). `RP2040.roscFreq`가 읽고 쓴다. */
  get baseFrequency() {
    return this.hz;
  }

  set baseFrequency(value: number) {
    if (value !== this.hz) {
      this.syncCount();
      this.hz = value;
      this.notifier.emit();
    }
  }

  /** DIV를 반영한 출력 주파수(Hz). */
  get frequency() {
    return (this.hz * DIV_NOMINAL) / effectiveDivisor(this.div);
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

  /** 전원 인가 상태로 돌린다. ROSC는 켜져 있고 안정적이다. 알리지 않는다. 클록 재계산은 RPClocks.reset()이 한다. */
  reset() {
    this.ctrl = (CTRL_ENABLE_ENABLE << CTRL_ENABLE_LSB) | CTRL_FREQ_RANGE_RESET;
    this.status = 0;
    this.dormant = WAKE_VALUE;
    this.freqa = 0;
    this.freqb = 0;
    this.div = DIV_RESET;
    this.random = RANDOMBIT_SEED;
    this.enabled = true;
    this.stable = true;
    this.isDormant = false;
    this.registers.reset();
    this.countRemaining = 0;
    this.countSyncNanos = this.rp2040.clock.nanos;
  }

  get dormantActive() {
    return this.isDormant;
  }

  /** dormant에서 깨운다. 켜져 있으면 바로 STABLE이 되고 DORMANT는 WAKE로 읽힌다. */
  wake() {
    this.syncCount();
    this.notifyIfRunningChanged(() => this.wakeUp());
  }

  private wakeUp() {
    this.isDormant = false;
    if (this.enabled) {
      this.stable = true;
    }
    this.dormant = WAKE_VALUE;
  }

  /** COUNT를 지금 시각까지 센다. 켜져 있을 때만 줄고, 줄어드는 양은 지금 주파수로 정한다. */
  private syncCount() {
    const now = this.rp2040.clock.nanos;
    if (this.countRemaining > 0 && this.running) {
      const ticks = ((now - this.countSyncNanos) * this.frequency) / 1e9;
      this.countRemaining -= ticks;
    }
    this.countSyncNanos = now;
  }

  /** xorshift32를 한 걸음 진행하고 최하위 비트를 돌려준다. 읽을 때마다 진행한다. */
  private nextRandomBit() {
    let x = this.random;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.random = x >>> 0;
    return this.random & 1;
  }

  // 별칭 쓰기가 읽기로 순서를 진행하지 않게 한다. RANDOMBIT은 RO라 쓰기가 값을 바꾸지 않는다.
  protected peekUint32(offset: number) {
    return offset === ROSC_RANDOMBIT ? 0 : this.readUint32(offset);
  }

  readUint32(offset: number): number {
    const tableValue = this.registers.read(offset);
    if (tableValue !== undefined) {
      return tableValue;
    }
    switch (offset) {
      case ROSC_CTRL:
        return this.ctrl;

      case ROSC_COUNT:
        this.syncCount();
        return Math.max(0, Math.ceil(this.countRemaining - COUNT_TOLERANCE));

      case ROSC_FREQA:
        return this.freqa >>> 0;

      case ROSC_FREQB:
        return this.freqb >>> 0;

      case ROSC_DORMANT:
        return this.dormant;

      case ROSC_DIV:
        return this.div;

      case ROSC_RANDOMBIT:
        return this.nextRandomBit();

      case ROSC_STATUS: {
        let status = this.status;
        if (this.stable) {
          status |= STATUS_STABLE;
        }
        if (this.enabled) {
          status |= STATUS_ENABLED;
        }
        return status >>> 0;
      }
    }

    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number): void {
    // 상태가 바뀌기 전 구간을 이전 주파수·상태로 센다.
    this.syncCount();
    this.notifyIfRunningChanged(() => this.writeRegister(offset, value));
  }

  private writeRegister(offset: number, value: number): void {
    if (this.registers.write(offset, value)) {
      return;
    }
    switch (offset) {
      case ROSC_COUNT:
        this.countRemaining = value & COUNT_BITS;
        break;

      case ROSC_CTRL: {
        // 표 266: FREQ_RANGE는 잘못된 값의 동작을 쓰지 않는다. 검증 없이 쓴 값을 저장한다(가정).
        this.ctrl = value & (CTRL_ENABLE_BITS | 0xfff);
        const enableValue = (value & CTRL_ENABLE_BITS) >>> CTRL_ENABLE_LSB;
        if (enableValue === CTRL_ENABLE_DISABLE) {
          this.enabled = false;
          this.stable = false;
        } else {
          // 표 266: 잘못된 ENABLE은 발진기를 켠다. 0도 열거되지 않은 값이라 잘못된 값이다.
          if (enableValue !== CTRL_ENABLE_ENABLE) {
            this.status |= STATUS_BADWRITE;
            this.warn(`Invalid ENABLE value written: 0x${enableValue.toString(16)}`);
          }
          // 가정: dormant 중에도 ENABLED를 켠다. STABLE은 깨어날 때 켠다(XOSC와 같다).
          this.enabled = true;
          if (!this.isDormant) {
            this.stable = true;
          }
        }
        break;
      }

      case ROSC_FREQA:
        this.freqa = value & FREQ_STAGE_BITS;
        break;

      case ROSC_FREQB:
        this.freqb = value & FREQ_STAGE_BITS;
        break;

      case ROSC_DORMANT:
        if (value === DORMANT_VALUE) {
          this.isDormant = true;
          this.stable = false;
          this.dormant = value;
        } else {
          // 표 269: 잘못된 쓰기는 WAKE를 선택한다. 저장 값도 WAKE다(가정).
          // 표 272의 "COMA"를 DORMANT 레지스터의 잘못된 쓰기로 해석해 BADWRITE를 켠다(XOSC와 같다).
          if (value !== WAKE_VALUE) {
            this.status |= STATUS_BADWRITE;
            this.warn(`Invalid DORMANT value written: 0x${(value >>> 0).toString(16)}`);
          }
          this.wakeUp();
        }
        // 근원 발진기가 멈추거나 풀리면 칩의 dormant 상태가 바뀐다.
        this.rp2040.clocks.oscillatorDormantChanged();
        break;

      case ROSC_DIV:
        {
          const before = this.frequency;
          this.div = value & DIV_BITS;
          if (this.frequency !== before) {
            this.notifier.emit();
          }
        }
        // DIV는 소스 주파수를 바꾼다. 첫 clocks 쓰기 전이어도 clk_ref가 따라가야 한다.
        this.rp2040.clocks.update();
        break;

      case ROSC_RANDOMBIT:
        // RO. 쓰기는 무시한다.
        break;

      case ROSC_STATUS:
        // BADWRITE는 쓴 원래 값(rawWriteValue)의 1인 비트로 지운다(표 272).
        this.status &= ~(this.rawWriteValue & STATUS_BADWRITE);
        break;

      default:
        super.writeUint32(offset, value);
    }
  }
}
