import { GPIOPin } from '../gpio-pin.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { GPIO_PAD_RESET } from './pads.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

const GPIO_CTRL_LAST = 0x0ec;
// GPIOn_CTRL에서 쓸 수 있는 비트(표 283): IRQOVER[29:28], INOVER[17:16], OEOVER[13:12], OUTOVER[9:8], FUNCSEL[4:0]
const GPIO_CTRL_WRITE_BITS = 0x3003331f;
const INTR0 = 0xf0;
const PROC0_INTE0 = 0x100;
const PROC0_INTF0 = 0x110;
const PROC0_INTS0 = 0x120;
const PROC0_INTS3 = 0x12c;
// core1 인터럽트 레지스터(표 303~314). proc0과 같은 배치이고 INTR을 공유한다.
const PROC1_INTE0 = 0x130;
const PROC1_INTF0 = 0x140;
const PROC1_INTS0 = 0x150;
const PROC1_INTS3 = 0x15c;
// dormant_wake 레지스터(표 315~326). 핀마다 proc0와 같은 4비트 배치다.
// INTR은 proc0와 공유한다.
const DORMANT_WAKE_INTE0 = 0x160;
const DORMANT_WAKE_INTF0 = 0x170;
const DORMANT_WAKE_INTS0 = 0x180;
const DORMANT_WAKE_INTS3 = 0x18c;

export class RPIO extends BasePeripheral implements Peripheral {
  // dormant_wake의 핀별 4비트 INTE·INTF. 핀 상태가 아니라 이 블록의 레지스터 값이라 여기에 둔다. INTS 식은 `GPIOPin.irqMasked`가 맡는다.
  private readonly dormantWakeEnable: Uint8Array;
  private readonly dormantWakeForce: Uint8Array;
  // core1(proc1)의 핀별 4비트 INTE·INTF. proc0 값은 GPIOPin이 가진다.
  private readonly proc1Enable: Uint8Array;
  private readonly proc1Force: Uint8Array;

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    this.dormantWakeEnable = new Uint8Array(rp2040.gpio.length);
    this.dormantWakeForce = new Uint8Array(rp2040.gpio.length);
    this.proc1Enable = new Uint8Array(rp2040.gpio.length);
    this.proc1Force = new Uint8Array(rp2040.gpio.length);
    rp2040.clocks.registerDormantWakeSource(() => this.dormantWakeRequested);
  }

  getPinFromOffset(offset: number) {
    const gpioIndex = offset >>> 3;
    return {
      gpio: this.rp2040.gpio[gpioIndex],
      isCtrl: !!(offset & 0x4),
    };
  }

  /**
   * IO_BANK0 레지스터를 리셋값으로 돌린다. `resetPads`가 true면 PADS_BANK0 pad도 리셋값 0x56(표 346)으로 돌린다.
   * 두 블록을 함께 돌려야 리셋 도중 에지 인터럽트가 생기지 않는다. false면 pad 값은 그대로다.
   */
  reset(resetPads = true) {
    this.dormantWakeEnable.fill(0);
    this.dormantWakeForce.fill(0);
    this.proc1Enable.fill(0);
    this.proc1Force.fill(0);
    for (const pin of this.rp2040.gpio) {
      pin.reset(resetPads ? GPIO_PAD_RESET : pin.padValue);
    }
    this.updateIrqLines();
  }

  /**
   * IRQ 13(IO_BANK0) 라인을 두 코어의 NVIC에 다시 보낸다. IRQ 13은 코어별 신호다.
   * core0은 `PROC0_INTS`, core1은 `PROC1_INTS`를 본다(§2.19.3). 핀 30개를 모두 훑는다.
   */
  updateIrqLines() {
    let core0Line = false;
    for (const pin of this.rp2040.gpio) {
      if (pin.irqValue) {
        core0Line = true;
      }
    }
    this.rp2040.cores[0].nvic.setLine(IRQ.IO_BANK0, core0Line);
    this.rp2040.cores[1].nvic.setLine(IRQ.IO_BANK0, this.proc1Interrupt);
  }

  /**
   * 핀의 INTR 비트 `changed`가 바뀌었다. 두 코어 중 하나라도 켠(INTE) 비트일 때만 IRQ 13 라인을 다시 계산한다.
   * INTF·IRQOVER는 상태와 무관하므로 볼 필요가 없다. 토글마다 30핀을 훑으면 GPIO가 많은 펌웨어가 느려진다.
   */
  pinIrqStatusChanged(pin: GPIOPin, changed: number) {
    if (changed & (pin.irqEnableMask | this.proc1Enable[pin.index])) {
      this.updateIrqLines();
    }
  }

  /** core1 NVIC로 가는 IRQ 13 레벨. `PROC1_INTS` 중 하나라도 켜지면 true다(CTRL.IRQOVER 적용 뒤). */
  private get proc1Interrupt() {
    for (const pin of this.rp2040.gpio) {
      if (pin.applyIrqOverride(this.proc1Status(pin) !== 0)) {
        return true;
      }
    }
    return false;
  }

  private proc1Status(pin: GPIOPin) {
    return pin.irqMasked(this.proc1Enable[pin.index], this.proc1Force[pin.index]);
  }

  /** dormant_wake INTS가 하나라도 켜져 있으면 true다. 어느 핀·비트든 깨우기 조건이다. */
  get dormantWakeRequested() {
    return this.rp2040.gpio.some((pin) => this.dormantWakeStatus(pin) !== 0);
  }

  private dormantWakeStatus(pin: GPIOPin) {
    return pin.irqMasked(this.dormantWakeEnable[pin.index], this.dormantWakeForce[pin.index]);
  }

  // 레지스터 하나가 담는 핀 8개의 니블을 낮은 핀부터 낮은 비트에 모아 읽는다.
  private readNibbles(offset: number, nibble: (pin: GPIOPin) => number) {
    const startIndex = (offset & 0xf) * 2;
    const { gpio } = this.rp2040;
    let result = 0;
    for (let index = 7; index >= 0; index--) {
      const pin = gpio[index + startIndex];
      if (!pin) {
        continue;
      }
      result <<= 4;
      result |= nibble(pin);
    }
    // 레지스터의 여덟 번째 핀 니블이 비트 31까지 올라와 부호 있는 정수가 되므로 부호 없는 값으로 돌려준다
    return result >>> 0;
  }

  readUint32(offset: number) {
    if (offset <= GPIO_CTRL_LAST) {
      const { gpio, isCtrl } = this.getPinFromOffset(offset);
      return isCtrl ? gpio.ctrl : gpio.status;
    }
    if (offset >= INTR0 && offset <= PROC0_INTS3) {
      switch (offset & ~0xf) {
        case INTR0:
          return this.readNibbles(offset, (pin) => pin.irqStatus);
        case PROC0_INTE0:
          return this.readNibbles(offset, (pin) => pin.irqEnableMask);
        case PROC0_INTF0:
          return this.readNibbles(offset, (pin) => pin.irqForceMask);
        case PROC0_INTS0:
          return this.readNibbles(offset, (pin) => pin.irqMaskedStatus);
      }
      return 0;
    }
    if (offset >= PROC1_INTE0 && offset <= PROC1_INTS3) {
      switch (offset & ~0xf) {
        case PROC1_INTE0:
          return this.readNibbles(offset, (pin) => this.proc1Enable[pin.index]);
        case PROC1_INTF0:
          return this.readNibbles(offset, (pin) => this.proc1Force[pin.index]);
        case PROC1_INTS0:
          return this.readNibbles(offset, (pin) => this.proc1Status(pin));
      }
    }
    if (offset >= DORMANT_WAKE_INTE0 && offset <= DORMANT_WAKE_INTS3) {
      switch (offset & ~0xf) {
        case DORMANT_WAKE_INTE0:
          return this.readNibbles(offset, (pin) => this.dormantWakeEnable[pin.index]);
        case DORMANT_WAKE_INTF0:
          return this.readNibbles(offset, (pin) => this.dormantWakeForce[pin.index]);
        case DORMANT_WAKE_INTS0:
          return this.readNibbles(offset, (pin) => this.dormantWakeStatus(pin));
      }
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    if (offset <= GPIO_CTRL_LAST) {
      const { gpio, isCtrl } = this.getPinFromOffset(offset);
      if (isCtrl) {
        gpio.writeCtrl(value & GPIO_CTRL_WRITE_BITS);
      }
      return;
    }
    if (offset >= INTR0 && offset <= PROC0_INTS3) {
      const startIndex = (offset & 0xf) * 2;
      const register = offset & ~0xf;
      const { gpio } = this.rp2040;
      for (let index = 0; index < 8; index++) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        const pinValue = (value >> (index * 4)) & 0xf;
        const pinRawWriteValue = (this.rawWriteValue >> (index * 4)) & 0xf;
        switch (register) {
          case INTR0:
            pin.updateIRQValue(pinRawWriteValue);
            break;
          case PROC0_INTE0:
            pin.writeIrqEnable(pinValue);
            break;
          case PROC0_INTF0:
            pin.writeIrqForce(pinValue);
            break;
        }
      }
      return;
    }
    if (offset >= PROC1_INTE0 && offset <= PROC1_INTS3) {
      const startIndex = (offset & 0xf) * 2;
      const register = offset & ~0xf;
      const { gpio } = this.rp2040;
      // INTS는 읽기 전용이다
      const target =
        register === PROC1_INTE0
          ? this.proc1Enable
          : register === PROC1_INTF0
            ? this.proc1Force
            : null;
      if (target) {
        for (let index = 0; index < 8; index++) {
          const pin = gpio[index + startIndex];
          if (pin) {
            target[pin.index] = (value >> (index * 4)) & 0xf;
          }
        }
        this.updateIrqLines();
      }
      return;
    }
    if (offset >= DORMANT_WAKE_INTE0 && offset <= DORMANT_WAKE_INTS3) {
      const startIndex = (offset & 0xf) * 2;
      const register = offset & ~0xf;
      const { gpio } = this.rp2040;
      for (let index = 0; index < 8; index++) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        const pinValue = (value >> (index * 4)) & 0xf;
        switch (register) {
          case DORMANT_WAKE_INTE0:
            this.dormantWakeEnable[pin.index] = pinValue;
            break;
          case DORMANT_WAKE_INTF0:
            this.dormantWakeForce[pin.index] = pinValue;
            break;
        }
      }
      // dormant 중에 디버거가 INTE·INTF를 써서 깨우기 조건이 충족될 수 있다.
      this.rp2040.clocks.checkDormantWake();
      return;
    }

    super.writeUint32(offset, value);
  }
}
