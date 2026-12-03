import { FUNCTION_PWM } from './gpio-output-sources.js';
import { padDriven, resolvePadLevel } from './gpio-pad.js';
import { WaitType } from './peripherals/pio.js';
import { RP2040 } from './rp2040.js';

export enum GPIOPinState {
  Low,
  High,
  Input,
  InputPullUp,
  InputPullDown,
  InputBusKeeper,
}

export type GPIOPinListener = (state: GPIOPinState, oldState: GPIOPinState) => void;

export function applyOverride(value: boolean, overrideType: number) {
  switch (overrideType) {
    case 0:
      return value;
    case 1:
      return !value;
    case 2:
      return false;
    case 3:
      return true;
  }
  console.error('applyOverride received invalid override type', overrideType);
  return value;
}

const IRQ_EDGE_HIGH = 1 << 3;
const IRQ_EDGE_LOW = 1 << 2;
const IRQ_LEVEL_HIGH = 1 << 1;
const IRQ_LEVEL_LOW = 1 << 0;

export class GPIOPin {
  // 외부 회로가 구동하는 값. null이면 구동하지 않는다(setInputValue(null)).
  private externalValue: boolean | null = null;
  // 직전에 해석한 pad 레벨. 외부 구동·출력·pull이 모두 없을 때(floating)와 bus keeper가 이 값을 유지한다.
  private padLevel = false;
  private lastValue = this.value;

  // 쓰기는 `writeCtrl`, `writePad`, `writeIrqEnable`, `writeIrqForce`, `reset`만 한다. 갱신 순서를 이 클래스가 정하기 때문이다.
  private ctrlRegister = 0x1f;
  // 데이터시트 §2.19.6.3 표 346: GPIO0~29 pad 리셋값은 0x56(IE=1, DRIVE=4 mA, PDE=1, SCHMITT=1)이다.
  // QSPI pad 리셋값은 RPPADS가 데이터시트 표 351~356 값으로 덮어쓴다.
  private padRegister = 0x56;
  // core0(proc0)의 핀별 4비트 INTE·INTF
  private irqEnable = 0;
  private irqForce = 0;
  // 핀은 low로 시작하므로 리셋 직후 LEVEL_LOW가 켜져 있다(§2.19.3: 레벨 인터럽트는 핀 값을 따른다).
  private irqRaw = IRQ_LEVEL_LOW;
  // 에지 검출이 비교하는 직전 입력 레벨. 핀 입력과 입력 enable을 합친 값이다.
  private irqInputLevel = false;

  private readonly listeners = new Set<GPIOPinListener>();

  constructor(
    readonly rp2040: RP2040,
    readonly index: number,
    readonly name = index.toString(),
  ) {}

  /** IO_BANK0 CTRL 레지스터 값 */
  get ctrl() {
    return this.ctrlRegister;
  }

  /** pad 레지스터 값 */
  get padValue() {
    return this.padRegister;
  }

  /** INTR의 이 핀 니블. 비트 0 LEVEL_LOW, 1 LEVEL_HIGH, 2 EDGE_LOW, 3 EDGE_HIGH다. */
  get irqStatus() {
    return this.irqRaw;
  }

  /** core0(proc0)의 INTE 니블 */
  get irqEnableMask() {
    return this.irqEnable;
  }

  /** core0(proc0)의 INTF 니블 */
  get irqForceMask() {
    return this.irqForce;
  }

  /** core0(proc0)의 INTS 니블. `(INTR & INTE) | INTF`다. */
  get irqMaskedStatus() {
    return this.irqMasked(this.irqEnable, this.irqForce);
  }

  get rawInterrupt() {
    return this.irqMaskedStatus !== 0;
  }

  /**
   * INTR에 INTE와 INTF를 적용한 INTS 니블을 돌려준다. `(INTR & enable) | force`다.
   * core1(proc1)과 dormant_wake는 자기 INTE·INTF를 넘긴다. 데이터시트 표 323은 INTS를 masking·forcing 뒤 상태라고만 쓴다.
   */
  irqMasked(enable: number, force: number) {
    return (this.irqRaw & enable) | force;
  }

  /** core0 INTE 니블(4비트)을 쓴다. 값이 바뀌면 IRQ 13 라인을 다시 계산한다. */
  writeIrqEnable(nibble: number) {
    const value = nibble & 0xf;
    if (this.irqEnable !== value) {
      this.irqEnable = value;
      this.rp2040.ioBank0.updateIrqLines();
    }
  }

  /** core0 INTF 니블(4비트)을 쓴다. 값이 바뀌면 IRQ 13 라인을 다시 계산한다. */
  writeIrqForce(nibble: number) {
    const value = nibble & 0xf;
    if (this.irqForce !== value) {
      this.irqForce = value;
      this.rp2040.ioBank0.updateIrqLines();
    }
  }

  get isSlewFast() {
    return !!(this.padRegister & 1);
  }

  get schmittEnabled() {
    return !!(this.padRegister & 2);
  }

  get pulldownEnabled() {
    return !!(this.padRegister & 4);
  }

  get pullupEnabled() {
    return !!(this.padRegister & 8);
  }

  get driveStrength() {
    return (this.padRegister >> 4) & 0x3;
  }

  get inputEnable() {
    return !!(this.padRegister & 0x40);
  }

  get outputDisable() {
    return !!(this.padRegister & 0x80);
  }

  get functionSelect() {
    return this.ctrlRegister & 0x1f;
  }

  get outputOverride() {
    return (this.ctrlRegister >> 8) & 0x3;
  }

  get outputEnableOverride() {
    return (this.ctrlRegister >> 12) & 0x3;
  }

  get inputOverride() {
    return (this.ctrlRegister >> 16) & 0x3;
  }

  get irqOverride() {
    return (this.ctrlRegister >> 28) & 0x3;
  }

  /** 출력 소스의 출력 enable(OEFROMPERI). OEOVER 적용 전 값이다. */
  get rawOutputEnable() {
    const { index, rp2040, functionSelect } = this;
    return !!(rp2040.gpioOutputSources.outputEnable(functionSelect) & (1 << index));
  }

  /** 출력 소스의 출력 값(OUTFROMPERI). OUTOVER 적용 전 값이다. */
  get rawOutputValue() {
    const { index, rp2040, functionSelect } = this;
    return !!(rp2040.gpioOutputSources.outputValue(functionSelect) & (1 << index));
  }

  /** pad 레벨을 정한다. 순서는 `resolvePadLevel`에 있다. */
  private resolvePadLevel() {
    return resolvePadLevel({
      external: this.externalValue,
      outputEnable: this.outputEnable,
      outputDisable: this.outputDisable,
      outputValue: this.outputValue,
      pullUp: this.pullupEnabled,
      pullDown: this.pulldownEnabled,
      previous: this.padLevel,
    });
  }

  get inputValue() {
    return applyOverride(this.padLevel && this.inputEnable, this.inputOverride);
  }

  get irqValue() {
    return applyOverride(this.rawInterrupt, this.irqOverride);
  }

  /** CTRL.IRQOVER를 `raw`에 적용한다. core1 인터럽트 라인 계산에 쓴다. */
  applyIrqOverride(raw: boolean) {
    return applyOverride(raw, this.irqOverride);
  }

  get outputEnable() {
    return applyOverride(this.rawOutputEnable, this.outputEnableOverride);
  }

  get outputValue() {
    return applyOverride(this.rawOutputValue, this.outputOverride);
  }

  /**
   * Returns the STATUS register value for the pin, as outlined in section 2.19.6 of the datasheet
   */
  get status() {
    const irqToProc = this.irqValue ? 1 << 26 : 0;
    const irqFromPad = this.rawInterrupt ? 1 << 24 : 0;
    const inToPeri = this.inputValue ? 1 << 19 : 0;
    // IE는 pad의 입력 버퍼를 끈다(그림 37). INFROMPAD는 IE를 적용한 pad 입력이다.
    // INTOPERI는 여기에 INOVER를 적용한 값이다(표 285).
    const inFromPad = this.padLevel && this.inputEnable ? 1 << 17 : 0;
    const oeToPad = this.outputEnable ? 1 << 13 : 0;
    const oeFromPeri = this.rawOutputEnable ? 1 << 12 : 0;
    const outToPad = this.outputValue ? 1 << 9 : 0;
    const outFromPeri = this.rawOutputValue ? 1 << 8 : 0;
    return (
      irqToProc | irqFromPad | inToPeri | inFromPad | oeToPad | oeFromPeri | outToPad | outFromPeri
    );
  }

  get value() {
    if (padDriven(this.outputEnable, this.outputDisable)) {
      return this.outputValue ? GPIOPinState.High : GPIOPinState.Low;
    } else {
      // PUE와 PDE가 함께 켜지는 것은 유효하다. bus keeper 모드다(§2.19.4.1).
      if (this.pulldownEnabled && this.pullupEnabled) {
        // Pull high when high, pull low when low:
        return GPIOPinState.InputBusKeeper;
      } else if (this.pulldownEnabled) {
        return GPIOPinState.InputPullDown;
      } else if (this.pullupEnabled) {
        return GPIOPinState.InputPullUp;
      }
      return GPIOPinState.Input;
    }
  }

  /**
   * 외부 회로가 핀을 구동하는 값을 정한다. `null`이면 구동을 풀고 pad의 pull, 출력, bus keeper가 값을 정한다.
   */
  setInputValue(value: boolean | null) {
    this.externalValue = value;
    this.refreshInput();
  }

  /**
   * pad 레벨을 다시 해석하고 인터럽트, dormant 깨우기, PWM B 입력, PIO WAIT에 반영한다.
   */
  refreshInput() {
    this.padLevel = this.resolvePadLevel();
    const prevIrqStatus = this.irqRaw;
    const level = this.padLevel && this.inputEnable;
    // §2.19.3: 에지는 입력이 실제로 바뀔 때만 켠다. 같은 값을 다시 입력해도 켜지 않는다.
    // 레벨은 래치하지 않고 현재 입력을 따른다.
    if (level) {
      if (!this.irqInputLevel) {
        this.irqRaw |= IRQ_EDGE_HIGH;
      }
      this.irqRaw |= IRQ_LEVEL_HIGH;
      this.irqRaw &= ~IRQ_LEVEL_LOW;
    } else {
      if (this.irqInputLevel) {
        this.irqRaw |= IRQ_EDGE_LOW;
      }
      this.irqRaw |= IRQ_LEVEL_LOW;
      this.irqRaw &= ~IRQ_LEVEL_HIGH;
    }
    this.irqInputLevel = level;
    if (this.irqRaw !== prevIrqStatus) {
      this.rp2040.ioBank0.pinIrqStatusChanged(this, this.irqRaw ^ prevIrqStatus);
    }
    // dormant 중에는 입력 변화가 칩을 깨울 수 있다(§2.11.3).
    if (this.rp2040.core.dormant) {
      this.rp2040.clocks.checkDormantWake();
    }
    if (this.functionSelect === FUNCTION_PWM) {
      this.rp2040.pwm.gpioOnInput(this.index);
    }
    for (const pio of this.rp2040.pio) {
      for (const machine of pio.machines) {
        if (
          machine.enabled &&
          machine.waiting &&
          machine.waitType === WaitType.Pin &&
          machine.waitIndex === this.index
        ) {
          machine.checkWait();
        }
      }
    }
  }

  checkForUpdates() {
    // 출력이 바뀌면 외부 구동이 없는 핀의 입력도 따라 바뀐다. 해석 값이 같으면 다시 반영하지 않는다.
    if (this.resolvePadLevel() !== this.padLevel) {
      this.refreshInput();
    }
    const { lastValue, value } = this;
    if (value !== lastValue) {
      this.lastValue = value;
      for (const listener of this.listeners) {
        listener(value, lastValue);
      }
    }
  }

  /**
   * pad 레지스터를 쓴다. IE·PUE·PDE·OD가 바뀌면 입력 값이 바뀔 수 있으므로 값이 바뀐 쓰기는 입력을 다시 반영한다.
   */
  writePad(value: number) {
    const oldPadValue = this.padRegister;
    this.padRegister = value;
    this.checkForUpdates();
    if (oldPadValue !== this.padRegister) {
      this.refreshInput();
    }
  }

  /**
   * IO_BANK0 CTRL을 쓴다. FUNCSEL이 바뀌면 출력 소스가 바뀌므로 핀을 다시 평가한다.
   * FUNCSEL·INOVER가 바뀌면 PWM이 보는 B 입력 레벨이 바뀔 수 있다(§2.19.1, 그림 36).
   * 핀 입력이 그대로여도 B 게이트와 에지를 다시 계산한다.
   * IRQOVER가 바뀌면 IRQ 13 라인도 다시 계산한다.
   */
  writeCtrl(value: number) {
    const prevCtrl = this.ctrlRegister;
    const wasPwm = this.functionSelect === FUNCTION_PWM;
    const prevIrqOverride = this.irqOverride;
    this.ctrlRegister = value;
    this.checkForUpdates();
    // IRQOVER는 INTS 적용 뒤의 IRQ 13 값을 바꾼다(표 285 IRQTOPROC). 바뀐 쓰기에서만 라인을 다시 계산한다.
    if (this.irqOverride !== prevIrqOverride) {
      this.rp2040.ioBank0.updateIrqLines();
    }
    if (value !== prevCtrl && (wasPwm || this.functionSelect === FUNCTION_PWM)) {
      this.rp2040.pwm.gpioOnInput(this.index);
    }
  }

  /**
   * `reset`이 pad 값을 덮어쓴 뒤 호출한다. 다른 주변장치에 알리지 않고 pad 레벨과 레벨 인터럽트만 맞춘다.
   */
  private settlePad() {
    this.padLevel = this.resolvePadLevel();
    const level = this.padLevel && this.inputEnable;
    this.irqInputLevel = level;
    this.irqRaw = level ? IRQ_LEVEL_HIGH : IRQ_LEVEL_LOW;
  }

  /**
   * IO_BANK0 CTRL·인터럽트 설정과 pad를 리셋값으로 돌린다.
   * - 외부 구동(setInputValue)은 그대로다.
   * - 에지 인터럽트는 남기지 않고 레벨 인터럽트만 현재 입력으로 맞춘다.
   * - 값이 바뀌면 리스너를 한 번 부른다. 함께 리셋되는 다른 주변장치에는 알리지 않는다.
   */
  reset(padValue: number) {
    this.ctrlRegister = 0x1f;
    this.padRegister = padValue;
    this.irqEnable = 0;
    this.irqForce = 0;
    this.settlePad();
    const { lastValue, value } = this;
    if (value !== lastValue) {
      this.lastValue = value;
      for (const listener of this.listeners) {
        listener(value, lastValue);
      }
    }
  }

  updateIRQValue(value: number) {
    if (value & IRQ_EDGE_LOW && this.irqRaw & IRQ_EDGE_LOW) {
      this.irqRaw &= ~IRQ_EDGE_LOW;
      this.rp2040.ioBank0.updateIrqLines();
    }
    if (value & IRQ_EDGE_HIGH && this.irqRaw & IRQ_EDGE_HIGH) {
      this.irqRaw &= ~IRQ_EDGE_HIGH;
      this.rp2040.ioBank0.updateIrqLines();
    }
  }

  addListener(callback: GPIOPinListener) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
}
