import { FUNCTION_SIO } from './gpio-output-sources.js';
import { HardwareDivider, DIVIDER_BLOCK_SIZE } from './hardware-divider.js';
import { Interpolator, INTERP_BLOCK_SIZE } from './interpolator.js';
import { IRQ } from './irq.js';
import { RP2040 } from './rp2040.js';
import { FIFO } from './utils/fifo.js';

/** `rp2040.logger`에 남기는 구성 요소 이름. */
const LOG_NAME = 'SIO';

const CPUID = 0x000;

// GPIO
const GPIO_IN = 0x004; // Input value for GPIO pins
const GPIO_HI_IN = 0x008; // Input value for QSPI pins
const GPIO_OUT = 0x010; // GPIO output value
const GPIO_OUT_SET = 0x014; // GPIO output value set
const GPIO_OUT_CLR = 0x018; // GPIO output value clear
const GPIO_OUT_XOR = 0x01c; // GPIO output value XOR
const GPIO_OE = 0x020; // GPIO output enable
const GPIO_OE_SET = 0x024; // GPIO output enable set
const GPIO_OE_CLR = 0x028; // GPIO output enable clear
const GPIO_OE_XOR = 0x02c; // GPIO output enable XOR
const GPIO_HI_OUT = 0x030; // QSPI output value
const GPIO_HI_OUT_SET = 0x034; // QSPI output value set
const GPIO_HI_OUT_CLR = 0x038; // QSPI output value clear
const GPIO_HI_OUT_XOR = 0x03c; // QSPI output value XOR
const GPIO_HI_OE = 0x040; // QSPI output enable
const GPIO_HI_OE_SET = 0x044; // QSPI output enable set
const GPIO_HI_OE_CLR = 0x048; // QSPI output enable clear
const GPIO_HI_OE_XOR = 0x04c; // QSPI output enable XOR

const GPIO_MASK = 0x3fffffff;
// 표 29~36(50~51쪽): GPIO_HI_OUT·GPIO_HI_OE와 별칭은 QSPI IO0..5, 비트 5:0만 쓴다.
const GPIO_HI_MASK = 0x3f;

// 코어 간 FIFO(§2.3.1.4, 표 37~39)
const FIFO_ST = 0x050;
const FIFO_WR = 0x054;
const FIFO_RD = 0x058;
const FIFO_DEPTH = 8;
const FIFO_ST_VLD = 1 << 0;
const FIFO_ST_RDY = 1 << 1;
const FIFO_ST_WOF = 1 << 2;
const FIFO_ST_ROE = 1 << 3;
// IRQ 15·16은 FIFO_ST의 VLD | WOF | ROE다
const FIFO_IRQ_BITS = FIFO_ST_VLD | FIFO_ST_WOF | FIFO_ST_ROE;

// 나눗셈기(0x60~0x78)와 보간기 둘(INTERP0 0x80~0xbc, INTERP1 0xc0~0xfc)은 각자의 모듈이
// 블록 상대 오프셋으로 처리한다(§2.3.1.12).
const DIVIDER_START = 0x060;
const INTERP0_START = 0x080;
const INTERP1_START = INTERP0_START + INTERP_BLOCK_SIZE;

/** `readBlock`·`writeBlock`이 오프셋이 두 모듈 범위 밖임을 알리는 표지. */
const NOT_IN_BLOCK = Symbol('NOT_IN_BLOCK');

//SPINLOCK
const SPINLOCK_ST = 0x5c;
const SPINLOCK0 = 0x100;
const SPINLOCK31 = 0x17c;

/**
 * `GPIO_IN`·`GPIO_HI_IN` 읽기 알림을 받는 함수. 읽은 레지스터 이름을 받는다.
 * 읽은 코어는 `rp2040.currentCore.index`, 시각은 `rp2040.clock.nanos`로 얻는다.
 */
export type SIOGpioInReadListener = (register: 'GPIO_IN' | 'GPIO_HI_IN') => void;

/** 코어마다 하나씩 있는 SIO 블록. 나눗셈기 하나와 보간기 둘이다(§2.3.1). */
class CoreLocalSIO {
  readonly divider: HardwareDivider;
  readonly interp0 = new Interpolator(0);
  readonly interp1 = new Interpolator(1);

  /** `consumeCycles`는 나눗셈기가 계산마다 이 코어에 더하는 사이클을 반영한다. */
  constructor(consumeCycles: (cycles: number) => void) {
    this.divider = new HardwareDivider(consumeCycles);
  }
}

/**
 * SIO. GPIO와 spinlock은 두 코어가 공유한다. 나눗셈기와 보간기는 코어별이고,
 * 오프셋 범위를 보고 `rp2040.currentCore`의 것에 넘긴다(§2.3.1).
 */
export class RPSIO {
  gpioValue = 0;
  gpioOutputEnable = 0;
  qspiGpioValue = 0;
  qspiGpioOutputEnable = 0;
  spinLock = 0;
  private coreLocal = this.createCoreLocal();
  // 보낸 코어 번호로 고르는 FIFO. fifos[0]은 core0→core1이다.
  private readonly fifos = [new FIFO(FIFO_DEPTH), new FIFO(FIFO_DEPTH)];
  // 코어별 FIFO_ST.WOF·ROE
  private readonly fifoWriteOverflow = [false, false];
  private readonly fifoReadUnderflow = [false, false];
  private readonly gpioInReadListeners = new Set<SIOGpioInReadListener>();

  constructor(private readonly rp2040: RP2040) {
    rp2040.gpioOutputSources.register(FUNCTION_SIO, {
      outputEnable: () => this.gpioOutputEnable,
      outputValue: () => this.gpioValue,
    });
  }

  private createCoreLocal() {
    return [0, 1].map(
      (index) => new CoreLocalSIO((cycles) => (this.rp2040.cores[index].cycles += cycles)),
    );
  }

  private get local() {
    return this.coreLocal[this.rp2040.currentCore.index];
  }

  /** GPIO 출력, spinlock, 두 코어의 나눗셈기와 interpolator를 리셋값으로 돌린다. */
  reset() {
    this.gpioValue = 0;
    this.gpioOutputEnable = 0;
    this.qspiGpioValue = 0;
    this.qspiGpioOutputEnable = 0;
    this.spinLock = 0;
    this.coreLocal = this.createCoreLocal();
    for (const index of [0, 1]) {
      this.fifos[index].reset();
      this.fifoWriteOverflow[index] = false;
      this.fifoReadUnderflow[index] = false;
    }
    this.updateFifoInterrupts();
  }

  /** 코어 `index`가 보는 FIFO_ST. 수신 FIFO는 다른 코어가 보낸 FIFO다. */
  private fifoStatus(index: number) {
    return (
      (this.fifos[index ^ 1].itemCount > 0 ? FIFO_ST_VLD : 0) |
      (this.fifos[index].itemCount < FIFO_DEPTH ? FIFO_ST_RDY : 0) |
      (this.fifoWriteOverflow[index] ? FIFO_ST_WOF : 0) |
      (this.fifoReadUnderflow[index] ? FIFO_ST_ROE : 0)
    );
  }

  // 레벨 신호다. 두 라인 모두 두 코어의 NVIC에 들어간다(§2.3.1.4).
  private updateFifoInterrupts() {
    this.rp2040.setInterrupt(IRQ.SIO_PROC0, (this.fifoStatus(0) & FIFO_IRQ_BITS) !== 0);
    this.rp2040.setInterrupt(IRQ.SIO_PROC1, (this.fifoStatus(1) & FIFO_IRQ_BITS) !== 0);
  }

  // 빈 FIFO 읽기는 FIFO를 바꾸지 않고 ROE만 세운다. 반환값 0은 가정이다(표 39는 undef).
  private readFifo(index: number) {
    const fifo = this.fifos[index ^ 1];
    let value = 0;
    if (fifo.itemCount > 0) {
      value = fifo.pull();
    } else {
      this.fifoReadUnderflow[index] = true;
    }
    this.updateFifoInterrupts();
    return value;
  }

  // 가득 찬 FIFO 쓰기는 무시하고 WOF만 세운다
  private writeFifo(index: number, value: number) {
    const fifo = this.fifos[index];
    if (fifo.itemCount < FIFO_DEPTH) {
      fifo.push(value);
    } else {
      this.fifoWriteOverflow[index] = true;
    }
    this.updateFifoInterrupts();
  }

  /**
   * 나눗셈기·보간기 범위의 읽기를 현재 코어의 모듈에 넘긴다.
   * 범위 밖이면 `NOT_IN_BLOCK`, 범위 안의 없는 레지스터면 `undefined`를 돌려준다.
   */
  private readBlock(offset: number) {
    const local = this.local;
    if (offset >= DIVIDER_START && offset < DIVIDER_START + DIVIDER_BLOCK_SIZE) {
      return local.divider.read(offset - DIVIDER_START);
    }
    if (offset >= INTERP0_START && offset < INTERP1_START) {
      return local.interp0.read(offset - INTERP0_START);
    }
    if (offset >= INTERP1_START && offset < INTERP1_START + INTERP_BLOCK_SIZE) {
      return local.interp1.read(offset - INTERP1_START);
    }
    return NOT_IN_BLOCK;
  }

  /** `readBlock`의 쓰기 쪽. 범위 안에서 쓴 레지스터가 없으면 `false`를 돌려준다. */
  private writeBlock(offset: number, value: number) {
    const local = this.local;
    if (offset >= DIVIDER_START && offset < DIVIDER_START + DIVIDER_BLOCK_SIZE) {
      return local.divider.write(offset - DIVIDER_START, value);
    }
    if (offset >= INTERP0_START && offset < INTERP1_START) {
      return local.interp0.write(offset - INTERP0_START, value);
    }
    if (offset >= INTERP1_START && offset < INTERP1_START + INTERP_BLOCK_SIZE) {
      return local.interp1.write(offset - INTERP1_START, value);
    }
    return NOT_IN_BLOCK;
  }

  /**
   * `GPIO_IN`·`GPIO_HI_IN`을 읽을 때마다 `callback`을 부른다. 해제 함수를 돌려준다.
   * - 레지스터 단위 알림이다. 핀은 구분하지 않는다.
   * - 값을 계산한 뒤 돌려주기 전에 부르므로 읽은 값은 리스너의 영향을 받지 않는다.
   * - 코어 명령, DMA, 호스트 코드(`rp2040.readUint32`), GDB의 읽기를 구분하지 않는다.
   */
  addGpioInReadListener(callback: SIOGpioInReadListener) {
    this.gpioInReadListeners.add(callback);
    return () => this.gpioInReadListeners.delete(callback);
  }

  private notifyGpioInRead(register: 'GPIO_IN' | 'GPIO_HI_IN') {
    for (const listener of this.gpioInReadListeners) {
      listener(register);
    }
  }

  readUint32(offset: number) {
    if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
      const bitIndexMask = 1 << ((offset - SPINLOCK0) / 4);
      if (this.spinLock & bitIndexMask) {
        return 0;
      } else {
        this.spinLock |= bitIndexMask;
        return bitIndexMask >>> 0;
      }
    }
    const blockValue = this.readBlock(offset);
    if (blockValue !== NOT_IN_BLOCK) {
      if (blockValue !== undefined) {
        return blockValue;
      }
      this.rp2040.logger.warn(LOG_NAME, `Read from invalid SIO address: ${offset.toString(16)}`);
      return 0xffffffff;
    }
    switch (offset) {
      case FIFO_ST:
        return this.fifoStatus(this.rp2040.currentCore.index);
      case FIFO_RD:
        return this.readFifo(this.rp2040.currentCore.index);
      case GPIO_IN: {
        const value = this.rp2040.gpioValues;
        if (this.gpioInReadListeners.size !== 0) {
          this.notifyGpioInRead('GPIO_IN');
        }
        return value;
      }
      case GPIO_HI_IN: {
        const { qspi } = this.rp2040;
        let result = 0;
        for (let qspiIndex = 0; qspiIndex < qspi.length; qspiIndex++) {
          if (qspi[qspiIndex].inputValue) {
            result |= 1 << qspiIndex;
          }
        }
        if (this.gpioInReadListeners.size !== 0) {
          this.notifyGpioInRead('GPIO_HI_IN');
        }
        return result;
      }
      case GPIO_OUT:
        return this.gpioValue;
      case GPIO_OE:
        return this.gpioOutputEnable;
      case GPIO_HI_OUT:
        return this.qspiGpioValue;
      case GPIO_HI_OE:
        return this.qspiGpioOutputEnable;
      case GPIO_OUT_SET:
      case GPIO_OUT_CLR:
      case GPIO_OUT_XOR:
      case GPIO_OE_SET:
      case GPIO_OE_CLR:
      case GPIO_OE_XOR:
      case GPIO_HI_OUT_SET:
      case GPIO_HI_OUT_CLR:
      case GPIO_HI_OUT_XOR:
      case GPIO_HI_OE_SET:
      case GPIO_HI_OE_CLR:
      case GPIO_HI_OE_XOR:
        return 0; // TODO verify with silicone
      case CPUID:
        // 버스에 접근하는 코어의 번호(§2.3.1.1)
        return this.rp2040.currentCore.index;
      case SPINLOCK_ST:
        return this.spinLock >>> 0;
    }
    this.rp2040.logger.warn(LOG_NAME, `Read from invalid SIO address: ${offset.toString(16)}`);
    return 0xffffffff;
  }

  writeUint32(offset: number, value: number) {
    if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
      const bitIndexMask = ~(1 << ((offset - SPINLOCK0) / 4));
      this.spinLock &= bitIndexMask;
      return;
    }
    if (offset === FIFO_WR) {
      this.writeFifo(this.rp2040.currentCore.index, value);
      return;
    }
    if (offset === FIFO_ST) {
      // 어떤 값을 쓰든 쓴 코어의 WOF·ROE를 지운다(§2.3.1.4)
      const index = this.rp2040.currentCore.index;
      this.fifoWriteOverflow[index] = false;
      this.fifoReadUnderflow[index] = false;
      this.updateFifoInterrupts();
      return;
    }
    const blockHandled = this.writeBlock(offset, value);
    if (blockHandled !== NOT_IN_BLOCK) {
      if (!blockHandled) {
        this.rp2040.logger.warn(
          LOG_NAME,
          `Write to invalid SIO address: ${offset.toString(16)}, value=${value.toString(16)}`,
        );
      }
      return;
    }
    const prevGpioValue = this.gpioValue;
    const prevGpioOutputEnable = this.gpioOutputEnable;
    switch (offset) {
      case GPIO_OUT:
        this.gpioValue = value & GPIO_MASK;
        break;
      case GPIO_OUT_SET:
        this.gpioValue |= value & GPIO_MASK;
        break;
      case GPIO_OUT_CLR:
        this.gpioValue &= ~value;
        break;
      case GPIO_OUT_XOR:
        this.gpioValue ^= value & GPIO_MASK;
        break;
      case GPIO_OE:
        this.gpioOutputEnable = value & GPIO_MASK;
        break;
      case GPIO_OE_SET:
        this.gpioOutputEnable |= value & GPIO_MASK;
        break;
      case GPIO_OE_CLR:
        this.gpioOutputEnable &= ~value;
        break;
      case GPIO_OE_XOR:
        this.gpioOutputEnable ^= value & GPIO_MASK;
        break;
      case GPIO_HI_OUT:
        this.qspiGpioValue = value & GPIO_HI_MASK;
        break;
      case GPIO_HI_OUT_SET:
        this.qspiGpioValue |= value & GPIO_HI_MASK;
        break;
      case GPIO_HI_OUT_CLR:
        this.qspiGpioValue &= ~value;
        break;
      case GPIO_HI_OUT_XOR:
        this.qspiGpioValue ^= value & GPIO_HI_MASK;
        break;
      case GPIO_HI_OE:
        this.qspiGpioOutputEnable = value & GPIO_HI_MASK;
        break;
      case GPIO_HI_OE_SET:
        this.qspiGpioOutputEnable |= value & GPIO_HI_MASK;
        break;
      case GPIO_HI_OE_CLR:
        this.qspiGpioOutputEnable &= ~value;
        break;
      case GPIO_HI_OE_XOR:
        this.qspiGpioOutputEnable ^= value & GPIO_HI_MASK;
        break;
      default:
        this.rp2040.logger.warn(
          LOG_NAME,
          `Write to invalid SIO address: ${offset.toString(16)}, value=${value.toString(16)}`,
        );
    }
    const pinsToUpdate =
      (this.gpioValue ^ prevGpioValue) | (this.gpioOutputEnable ^ prevGpioOutputEnable);
    this.rp2040.gpioOutputSources.outputChanged(pinsToUpdate);
  }
}
