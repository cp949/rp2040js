import { RP2040 } from '../rp2040.js';
import type { InterruptRegisters } from './interrupt-registers.js';

const ATOMIC_NORMAL = 0;
const ATOMIC_XOR = 1;
const ATOMIC_SET = 2;
const ATOMIC_CLEAR = 3;

/** 별칭 쓰기 결과를 부호 없는 32비트 값으로 돌려준다. 저장한 값을 그대로 읽는 레지스터가 bit 31에서 음수가 되지 않게 한다. */
export function atomicUpdate(currentValue: number, atomicType: number, newValue: number) {
  switch (atomicType) {
    case ATOMIC_XOR:
      return (currentValue ^ newValue) >>> 0;
    case ATOMIC_SET:
      return (currentValue | newValue) >>> 0;
    case ATOMIC_CLEAR:
      return (currentValue & ~newValue) >>> 0;
    default:
      console.warn('Atomic update called with invalid writeType', atomicType);
      return newValue;
  }
}

export interface Peripheral {
  readUint32(offset: number): number;
  writeUint32(offset: number, value: number): void;
  writeUint32Atomic(offset: number, value: number, atomicType: number): void;
}

export class BasePeripheral implements Peripheral {
  protected rawWriteValue = 0;

  /**
   * 인터럽트 레지스터 묶음. 있으면 이 묶음이 맡은 offset의 읽기와 원자적 쓰기를 먼저 처리한다.
   * 하위 클래스의 `readUint32`가 맡은 offset은 하위 클래스가 먼저 처리한다.
   */
  interrupts?: InterruptRegisters;

  constructor(
    protected rp2040: RP2040,
    readonly name: string,
  ) {}

  /**
   * 별칭(SET·CLR·XOR) 쓰기가 합칠 현재 값. 기본은 `readUint32`와 같다. 칩이 별칭을 레지스터에서
   * 직접 처리해 읽기 없이 적용하는 주변장치(데이터시트 §2.1.2)는, 읽기 부작용이 있는 레지스터를
   * override해 0을 돌려준다. I2C·UART·SPI·SSI는 칩의 bus interposer가 별칭 쓰기를 실제 읽기-수정-쓰기로
   * 바꾸므로 override하지 않는다. 읽기 부작용도 칩과 같다.
   */
  protected peekUint32(offset: number) {
    return this.readUint32(offset);
  }

  readUint32(offset: number) {
    const interruptValue = this.interrupts?.read(offset);
    if (interruptValue !== undefined) {
      return interruptValue;
    }
    this.warn(`Unimplemented peripheral read from 0x${offset.toString(16)}`);
    if (offset > 0x1000) {
      this.warn('Unimplemented read from peripheral in the atomic operation region');
    }
    return 0xffffffff;
  }

  writeUint32(offset: number, value: number) {
    // 하위 클래스를 거치지 않고 부르는 직접 쓰기와, 하위 클래스가 처리하지 않은 offset이 여기로 온다.
    if (this.interrupts?.write(offset, value, ATOMIC_NORMAL)) {
      return;
    }
    this.warn(
      `Unimplemented peripheral write to 0x${offset.toString(16)}: 0x${value.toString(16)}`,
    );
  }

  writeUint32Atomic(offset: number, value: number, atomicType: number) {
    this.rawWriteValue = value;
    if (this.interrupts?.write(offset, value, atomicType)) {
      return;
    }
    const newValue =
      atomicType != ATOMIC_NORMAL
        ? atomicUpdate(this.peekUint32(offset), atomicType, value)
        : value;
    this.writeUint32(offset, newValue);
  }

  debug(msg: string) {
    this.rp2040.logger.debug(this.name, msg);
  }

  info(msg: string) {
    this.rp2040.logger.info(this.name, msg);
  }

  warn(msg: string) {
    this.rp2040.logger.warn(this.name, msg);
  }

  error(msg: string) {
    this.rp2040.logger.error(this.name, msg);
  }
}

export class UnimplementedPeripheral extends BasePeripheral {}
