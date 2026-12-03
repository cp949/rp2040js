// gpio-pin 시험이 함께 쓰는 PADS_BANK0·IO_BANK0·SIO·PIO0 레지스터 주소, pad·FUNCSEL·인터럽트 비트와 핀 설정·읽기 도우미.
// 값은 RP2040 데이터시트 §2.19(GPIO)의 표 280·315·346을 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { RP2040 } from '../src/rp2040.js';

export const PADS_BANK0_GPIO0 = 0x4001c004;
export const IO_BANK0_BASE = 0x40014000;
export const RESETS_RESET = 0x4000c000;
export const INTR0 = IO_BANK0_BASE + 0xf0;
export const SIO_GPIO_OUT = 0xd0000010;
export const SIO_GPIO_OE = 0xd0000020;
export const PIO0_CTRL = 0x50200000;
export const PIO0_SM0_INSTR = 0x502000d8;

// 표 346: PDE=bit 2, PUE=bit 3, IE=bit 6, OD=bit 7. 리셋값 0x56은 PDE가 켜져 있다.
export const PAD_IE = 0x40;
export const PAD_PUE = 0x08;
export const PAD_PULL_UP = PAD_IE | PAD_PUE;

export const FUNCSEL_PWM = 4;
export const FUNCSEL_SIO = 5;

// FUNCSEL 6, 7은 구현의 상수를 import하지 않고 표 280의 번호를 그대로 둔다. 상수가 틀려도 이 테스트가 잡는다.
export const FUNCSEL_PIO0 = 6;
export const FUNCSEL_PIO1 = 7;

// 핀마다 4비트다. bit 0 LEVEL_LOW, bit 1 LEVEL_HIGH, bit 2 EDGE_LOW, bit 3 EDGE_HIGH(표 315).
export const LEVEL_LOW = 1 << 0;
export const LEVEL_HIGH = 1 << 1;
export const EDGE_HIGH = 1 << 3;

/** PADS_BANK0의 핀 pad 레지스터에 값을 쓴다. */
export function setPad(rp2040: RP2040, pin: number, value: number) {
  rp2040.writeUint32(PADS_BANK0_GPIO0 + pin * 4, value);
}

/** IO_BANK0의 핀 CTRL.FUNCSEL을 정한다. */
export function setFunction(rp2040: RP2040, pin: number, funcsel: number) {
  rp2040.writeUint32(IO_BANK0_BASE + pin * 8 + 4, funcsel);
}

/** IO_BANK0 INTR에서 핀의 4비트 니블(LEVEL_LOW·LEVEL_HIGH·EDGE_LOW·EDGE_HIGH)을 읽는다. */
export function readIntr(rp2040: RP2040, pin: number) {
  return (rp2040.readUint32(INTR0 + (pin >> 3) * 4) >>> ((pin & 7) * 4)) & 0xf;
}

/** 핀을 SIO 출력으로 바꿔 `high` 값으로 구동한다. */
export function driveFromSio(rp2040: RP2040, pin: number, high: boolean) {
  setFunction(rp2040, pin, FUNCSEL_SIO);
  rp2040.writeUint32(SIO_GPIO_OUT, high ? 1 << pin : 0);
  rp2040.writeUint32(SIO_GPIO_OE, 1 << pin);
}
