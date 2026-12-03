import { IClock } from '../clock/clock.js';
import { FUNCTION_PWM } from '../gpio-output-sources.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { Timer32, Timer32PeriodicAlarm, TimerMode } from '../utils/timer32.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

/** Control and status register */
const CHn_CSR = 0x00;
/**
 * INT and FRAC form a fixed-point fractional number.
 * Counting rate is system clock frequency divided by this number.
 * Fractional division uses simple 1st-order sigma-delta.
 */
const CHn_DIV = 0x04;
/** Direct access to the PWM counter */
const CHn_CTR = 0x08;
/** Counter compare values */
const CHn_CC = 0x0c;
/** Counter wrap value */
const CHn_TOP = 0x10;

/**
 * This register aliases the CSR_EN bits for all channels.
 * Writing to this register allows multiple channels to be enabled
 * or disabled simultaneously, so they can run in perfect sync.
 * For each channel, there is only one physical EN register bit,
 * which can be accessed through here or CHx_CSR.
 */
const EN = 0xa0;
/** Raw Interrupts. INTE·INTF·INTS는 InterruptRegisters가 표준 배치(INTR + 4, + 8, + 12)로 맡는다. */
const INTR = 0xa4;

const INT_MASK = 0xff;

/* CHn_CSR bits */
// CSR에서 저장하는 비트(표 538): DIVMODE[5:4], B_INV, A_INV, PH_CORRECT, EN. PH_ADV·PH_RET은 SC라 저장하지 않는다.
const CSR_STORED_BITS = 0x3f;
// DIV: INT[11:4], FRAC[3:0](표 539)
const DIV_STORED_BITS = 0xfff;
const CSR_PH_ADV = 1 << 7;
const CSR_PH_RET = 1 << 6;
const CSR_DIVMODE_SHIFT = 4;
const CSR_DIVMODE_MASK = 0x3;
const CSR_B_INV = 1 << 3;
const CSR_A_INV = 1 << 2;
const CSR_PH_CORRECT = 1 << 1;
const CSR_EN = 1 << 0;

enum PWMDivMode {
  FreeRunning,
  BGated,
  BRisingEdge,
  BFallingEdge,
}

class PWMChannel {
  readonly timer = new Timer32(this.clock, this.pwm.clockFreq);
  readonly alarmA = new Timer32PeriodicAlarm(this.timer, () => {
    this.setA(false);
  });
  readonly alarmB = new Timer32PeriodicAlarm(this.timer, () => {
    this.setB(false);
  });
  // phase-correct 모드에서 카운터가 내려가다 CC보다 작아지면 출력이 다시 high가 된다.
  // 데이터시트 §4.5.2.1, 그림 107: 출력은 일반 모드와 같이 카운터 < CC이면 high다.
  readonly alarmARise = new Timer32PeriodicAlarm(
    this.timer,
    () => {
      this.setA(true);
    },
    true,
  );
  readonly alarmBRise = new Timer32PeriodicAlarm(
    this.timer,
    () => {
      this.setB(true);
    },
    true,
  );
  readonly alarmBottom = new Timer32PeriodicAlarm(this.timer, () => this.wrap());

  csr: number = 0;
  div: number = 0;
  cc: number = 0;
  top: number = 0;
  lastBValue = false;
  countingUp = true;
  ccUpdated = false;
  topUpdated = false;
  tickCounter = 0;
  divMode = PWMDivMode.FreeRunning;
  /**
   * PH_RET이 카운터를 wrap 지점 뒤로 되돌렸는지 여부.
   * 이때 다음에 wrap 지점을 다시 넘는 것은 하드웨어에 없는 두 번째 wrap이다.
   */
  private retardedPastWrap = false;

  // GPIO pin indices: Table 525. Mapping of PWM channels to GPIO pins on RP2040
  readonly pinA1 = this.index * 2;
  readonly pinB1 = this.index * 2 + 1;
  readonly pinA2 = this.index < 7 ? 16 + this.index * 2 : -1;
  readonly pinB2 = this.index < 7 ? 16 + this.index * 2 + 1 : -1;

  constructor(
    private pwm: RPPWM,
    readonly clock: IClock,
    readonly index: number,
  ) {
    this.alarmA.enable = true;
    this.alarmB.enable = true;
    this.alarmARise.enable = true;
    this.alarmBRise.enable = true;
    this.alarmBottom.enable = true;
    // 카운터가 바뀌면(enable, CTR 쓰기, PH_ADV·PH_RET, 모드 전환) 출력을 카운터와 CC의 비교 결과에 맞춘다.
    this.timer.listeners.push(() => this.refreshOutputs());
  }

  readRegister(offset: number) {
    switch (offset) {
      case CHn_CSR:
        return this.csr;
      case CHn_DIV:
        return this.div;
      case CHn_CTR:
        return this.timer.counter;
      case CHn_CC:
        return this.cc;
      case CHn_TOP:
        return this.top;
    }
    /* Shouldn't get here */
    return 0;
  }

  writeRegister(offset: number, value: number) {
    switch (offset) {
      case CHn_CSR:
        if (value & CSR_EN && !(this.csr & CSR_EN)) {
          this.updateDoubleBuffered();
        }
        // PH_ADV and PH_RET are self-clearing, so they never appear in the stored csr value
        this.csr = value & CSR_STORED_BITS;
        this.divMode = (this.csr >> CSR_DIVMODE_SHIFT) & CSR_DIVMODE_MASK;
        this.setBDirection(this.divMode === PWMDivMode.FreeRunning);
        this.updateEnable();
        this.lastBValue = this.gpioBValue;
        this.timer.mode = value & CSR_PH_CORRECT ? TimerMode.ZigZag : TimerMode.Increment;
        // 끼워 넣거나 지운 펄스는 같은 쓰기로 바뀐 모드(PH_CORRECT, DIVMODE)에서 센다
        // §4.5.2.8(504쪽): PH_ADV는 DIV_INT > 1 또는 DIV_FRAC > 0이어야 하고, PH_RET은 카운트 enable이
        // 계속 낮으면(B 게이트에서 B가 낮음) 거꾸로 세지 않는다. 조건이 안 맞는 쓰기는 무시한다.
        // 가정: 무시한 쓰기도 비트를 지운다. 원문은 펄스를 끼운 뒤에 0으로 돌아온다고 적어, 그대로면
        // 이 비트를 기다리는 pwm_advance_count()가 끝나지 않는다.
        if (value & CSR_EN) {
          if (value & CSR_PH_ADV && this.timer.prescaler > 1) {
            this.advanceCounter(1);
          }
          if (value & CSR_PH_RET && !(this.divMode === PWMDivMode.BGated && !this.gpioBValue)) {
            this.advanceCounter(-1);
          }
        }
        // A_INV·B_INV 변경은 다음 알람을 기다리지 않고 바로 출력에 반영한다
        this.refreshOutputs();
        break;
      case CHn_DIV: {
        this.div = value & DIV_STORED_BITS;
        const intValue = (value >> 4) & 0xff;
        const fracValue = value & 0xf;
        this.timer.prescaler = (intValue ? intValue : 256) + fracValue / 16;
        break;
      }
      case CHn_CTR: {
        // phase-correct에서 내려가는 중이면 방향을 유지한다. TOP보다 큰 값은 올라가는 구간으로 둔다.
        const counter = value & 0xffff;
        this.retardedPastWrap = false;
        this.timer.set(counter, this.timer.countingDown && counter <= this.timer.top);
        break;
      }
      case CHn_CC:
        this.cc = value;
        this.ccUpdated = true;
        break;
      case CHn_TOP:
        this.top = value & 0xffff;
        this.topUpdated = true;
        break;
    }
  }

  reset() {
    this.writeRegister(CHn_CSR, 0);
    this.writeRegister(CHn_DIV, 0x01 << 4);
    this.writeRegister(CHn_CTR, 0);
    this.writeRegister(CHn_CC, 0);
    this.writeRegister(CHn_TOP, 0xffff);
    this.countingUp = true;
    this.timer.enable = false;
    this.timer.reset();
  }

  private updateDoubleBuffered() {
    if (this.ccUpdated) {
      this.alarmB.target = this.alarmBRise.target = this.cc >>> 16;
      this.alarmA.target = this.alarmARise.target = this.cc & 0xffff;
      this.ccUpdated = false;
    }
    if (this.topUpdated) {
      this.timer.top = this.top;
      this.topUpdated = false;
    }
  }

  /**
   * 시간 흐름이 아니라 직접 카운터를 옮긴다(PH_ADV·PH_RET, 에지 모드의 B 핀 에지).
   * 이 경로로 카운터가 0으로 돌아오면 알람이 오지 않으므로 여기서 wrap을 처리한다(§4.5.2.7, §4.5.2.8).
   */
  private advanceCounter(delta: number) {
    // 하드웨어의 PH_RET은 다음 count enable 펄스를 지울 뿐이다(§4.5.2.8, 그림 114).
    // raw 0(방금 wrap한 지점)에서 지우면 카운터는 0에 한 칸 더 머물고 wrap은 다시 나지 않는다.
    // 이 구현은 카운터를 한 칸 되돌리므로, 되돌린 뒤 다시 0으로 넘어가는 wrap 한 번을 건너뛴다.
    if (delta < 0 && this.timer.rawCounter === 0) {
      this.retardedPastWrap = true;
    }
    if (this.timer.advance(delta)) {
      this.wrap();
    }
  }

  /**
   * 카운터가 0으로 돌아올 때 호출한다. phase-correct에서도 카운터가 TOP에서 방향을 바꿀 때는
   * 호출하지 않는다(데이터시트 §4.5.2.7).
   */
  private wrap() {
    if (this.retardedPastWrap) {
      // PH_RET으로 되돌린 wrap 지점을 다시 넘는 경우다. 하드웨어에서는 이 wrap이 나지 않는다.
      this.retardedPastWrap = false;
    } else {
      this.pwm.channelInterrupt(this.index);
      this.updateDoubleBuffered();
    }
    // 카운터 0에서는 CC > 0이면 카운터 < CC이므로 high다
    this.setA(this.alarmA.target > 0);
    this.setB(this.alarmB.target > 0);
  }

  /**
   * EN이 켜진 채널의 출력을 현재 카운터와 적용 중인 CC의 비교(카운터 < CC이면 high)로 맞춘다.
   * enable 직후나 카운터를 직접 옮긴 직후에는 알람이 오기 전까지 출력이 낡은 값으로 남기 때문이다.
   */
  private refreshOutputs() {
    // 에지 모드와 B 게이트 모드에서는 EN이 켜져 있어도 timer.enable이 꺼져 있다. 카운터는 계속 의미가 있다.
    if (!(this.csr & CSR_EN)) {
      return;
    }
    const { counter } = this.timer;
    this.setA(counter < this.alarmA.target);
    this.setB(counter < this.alarmB.target);
  }

  setA(value: boolean) {
    if (this.csr & CSR_A_INV) {
      value = !value;
    }
    this.pwm.gpioSet(this.pinA1, value);
    if (this.pinA2 >= 0) {
      this.pwm.gpioSet(this.pinA2, value);
    }
  }

  setB(value: boolean) {
    if (this.csr & CSR_B_INV) {
      value = !value;
    }
    this.pwm.gpioSet(this.pinB1, value);
    if (this.pinB2 >= 0) {
      this.pwm.gpioSet(this.pinB2, value);
    }
  }

  get gpioBValue() {
    return (
      this.pwm.gpioRead(this.pinB1) || (this.pinB2 >= 0 ? this.pwm.gpioRead(this.pinB2) : false)
    );
  }

  setBDirection(value: boolean) {
    this.pwm.gpioSetDir(this.pinB1, value);
    if (this.pinB2 >= 0) {
      this.pwm.gpioSetDir(this.pinB2, value);
    }
  }

  gpioBChanged() {
    const value = this.gpioBValue;
    if (value === this.lastBValue) {
      return;
    }
    this.lastBValue = value;
    // EN이 꺼져 있으면 이벤트 선택 단계에서 카운트 펄스가 막힌다(§4.5.2.5, 그림 113)
    if (!(this.csr & CSR_EN)) {
      return;
    }
    switch (this.divMode) {
      case PWMDivMode.BGated:
        this.updateEnable();
        break;

      case PWMDivMode.BRisingEdge:
        if (value) {
          this.tickCounter++;
        }
        break;

      case PWMDivMode.BFallingEdge:
        if (!value) {
          this.tickCounter++;
        }
        break;
    }

    if (this.tickCounter >= this.timer.prescaler) {
      this.advanceCounter(1);
      this.tickCounter -= this.timer.prescaler;
    }
  }

  updateEnable() {
    const { csr, divMode } = this;
    const enable = !!(csr & CSR_EN);
    this.timer.enable =
      enable &&
      (divMode === PWMDivMode.FreeRunning || (divMode === PWMDivMode.BGated && this.gpioBValue));
  }

  /** CSR.EN과 같은 물리 비트다. EN 레지스터(0xa0)의 읽기와 원자적 SET·CLR·XOR이 이 값을 쓴다. */
  get en() {
    return this.csr & CSR_EN;
  }

  set en(value: number) {
    if (value && !(this.csr & CSR_EN)) {
      this.updateDoubleBuffered();
    }
    if (value) {
      this.csr |= CSR_EN;
    } else {
      this.csr &= ~CSR_EN;
    }
    this.updateEnable();
    // 에지 모드처럼 timer.enable이 바뀌지 않는 경우에도 켜는 순간 출력을 맞춘다
    this.refreshOutputs();
  }
}

export class RPPWM extends BasePeripheral implements Peripheral {
  readonly channels = [
    new PWMChannel(this, this.rp2040.clock, 0),
    new PWMChannel(this, this.rp2040.clock, 1),
    new PWMChannel(this, this.rp2040.clock, 2),
    new PWMChannel(this, this.rp2040.clock, 3),
    new PWMChannel(this, this.rp2040.clock, 4),
    new PWMChannel(this, this.rp2040.clock, 5),
    new PWMChannel(this, this.rp2040.clock, 6),
    new PWMChannel(this, this.rp2040.clock, 7),
  ];

  readonly interrupts = new InterruptRegisters(
    (irq, level) => this.rp2040.setInterrupt(irq, level),
    { irq: IRQ.PWM_WRAP, intr: INTR, bits: INT_MASK },
  );

  gpioValue = 0;
  gpioDirection = 0;

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    rp2040.gpioOutputSources.register(FUNCTION_PWM, {
      outputEnable: () => this.gpioDirection,
      outputValue: () => this.gpioValue,
    });
    rp2040.clocks.onChange('sys', (hz) => {
      for (const channel of this.channels) {
        channel.timer.frequency = hz;
      }
    });
  }

  readUint32(offset: number) {
    if (offset < EN) {
      const channel = Math.floor(offset / 0x14);
      return this.channels[channel].readRegister(offset % 0x14);
    }
    switch (offset) {
      case EN:
        return (
          (this.channels[7].en << 7) |
          (this.channels[6].en << 6) |
          (this.channels[5].en << 5) |
          (this.channels[4].en << 4) |
          (this.channels[3].en << 3) |
          (this.channels[2].en << 2) |
          (this.channels[1].en << 1) |
          (this.channels[0].en << 0)
        );
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    if (offset < EN) {
      const channel = Math.floor(offset / 0x14);
      return this.channels[channel].writeRegister(offset % 0x14, value);
    }

    switch (offset) {
      case EN:
        this.channels[7].en = value & (1 << 7);
        this.channels[6].en = value & (1 << 6);
        this.channels[5].en = value & (1 << 5);
        this.channels[4].en = value & (1 << 4);
        this.channels[3].en = value & (1 << 3);
        this.channels[2].en = value & (1 << 2);
        this.channels[1].en = value & (1 << 1);
        this.channels[0].en = value & (1 << 0);
        break;
      default:
        super.writeUint32(offset, value);
    }
  }

  get clockFreq() {
    return this.rp2040.clocks.frequency('sys');
  }

  channelInterrupt(index: number) {
    this.interrupts.set(1 << index);

    // 데이터시트 §4.5.2.7: wrap 펄스는 DMA에 한 사이클짜리 요청이다. DMA는 요청 한 번에 한 번 전송한다.
    // 레벨을 남기지 않는 펄스로 내서 요청이 남아 연속 전송되지 않게 한다.
    this.rp2040.dreq.pulse(DREQChannel.DREQ_PWM_WRAP0 + index);
  }

  gpioSet(index: number, value: boolean) {
    const bit = 1 << index;
    const newGpioValue = value ? this.gpioValue | bit : this.gpioValue & ~bit;
    if (this.gpioValue != newGpioValue) {
      this.gpioValue = newGpioValue;
      this.rp2040.gpioOutputSources.outputChanged(bit);
    }
  }

  gpioSetDir(index: number, output: boolean) {
    const bit = 1 << index;
    const newGpioDirection = output ? this.gpioDirection | bit : this.gpioDirection & ~bit;
    if (this.gpioDirection != newGpioDirection) {
      this.gpioDirection = newGpioDirection;
      this.rp2040.gpioOutputSources.outputChanged(bit);
    }
  }

  /**
   * PWM B 입력으로 선택된(FUNCSEL이 PWM인) 핀의 입력 레벨만 돌려준다.
   * 선택되지 않은 핀은 PWM 입력에 연결되지 않으므로 low로 본다(§2.19.1 그림 36, §2.19.2, §4.5.2 Table 536).
   */
  gpioRead(index: number) {
    const pin = this.rp2040.gpio[index];
    return pin.functionSelect === FUNCTION_PWM && pin.inputValue;
  }

  gpioOnInput(index: number) {
    if (this.gpioDirection & (1 << index)) {
      return;
    }
    for (const channel of this.channels) {
      if (channel.pinB1 === index || channel.pinB2 === index) {
        channel.gpioBChanged();
      }
    }
  }

  reset() {
    this.gpioDirection = 0xffffffff;
    // 리셋하면 출력도 low다. 핀에는 알리지 않는다. RP2040이 IO_BANK0 리셋이나 리셋 후처리로 맞춘다.
    // 출력 enable을 먼저 켜 두는 순서가 중요하다. 채널 리셋이 enable을 다시 켜도 값이 같아 알림이 나가지 않는다.
    this.gpioValue = 0;
    for (const channel of this.channels) {
      channel.reset();
    }
    this.interrupts.reset();
  }
}
