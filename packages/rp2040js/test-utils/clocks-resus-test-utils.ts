// clocks-resus·clocks-registers 시험이 함께 쓰는 CLOCKS·PLL·XOSC·ROSC 레지스터 주소, 필드 값과 칩 구성 도우미.
// 값은 RP2040 데이터시트 클록 장과 PLL·XOSC·ROSC 절의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { expect } from 'vitest';
import { MockClock } from '../src/clock/mock-clock.js';
import { RP2040 } from '../src/rp2040.js';

export const CLOCKS_BASE = 0x40008000;
export const CLK_REF_CTRL = CLOCKS_BASE + 0x30;
export const CLK_SYS_CTRL = CLOCKS_BASE + 0x3c;
export const CLK_SYS_DIV = CLOCKS_BASE + 0x40;
export const CLK_USB_CTRL = CLOCKS_BASE + 0x54;
export const CLK_USB_DIV = CLOCKS_BASE + 0x58;
export const CLK_SYS_SELECTED = CLOCKS_BASE + 0x44;
export const CLK_SYS_RESUS_CTRL = CLOCKS_BASE + 0x78;
export const CLK_SYS_RESUS_STATUS = CLOCKS_BASE + 0x7c;
export const WAKE_EN0 = CLOCKS_BASE + 0xa0;
export const WAKE_EN1 = CLOCKS_BASE + 0xa4;
export const SLEEP_EN0 = CLOCKS_BASE + 0xa8;
export const SLEEP_EN1 = CLOCKS_BASE + 0xac;
export const ENABLED0 = CLOCKS_BASE + 0xb0;
export const ENABLED1 = CLOCKS_BASE + 0xb4;
export const INTR = CLOCKS_BASE + 0xb8;
export const INTE = CLOCKS_BASE + 0xbc;
export const INTF = CLOCKS_BASE + 0xc0;
export const INTS = CLOCKS_BASE + 0xc4;

export const PLL_SYS_BASE = 0x40028000;
export const PLL_CS = PLL_SYS_BASE + 0x00;
export const PLL_PWR = PLL_SYS_BASE + 0x04;
export const PLL_FBDIV_INT = PLL_SYS_BASE + 0x08;
export const PLL_PRIM = PLL_SYS_BASE + 0x0c;

export const PLL_USB_BASE = 0x4002c000;

export const XOSC_CTRL = 0x40024000;
export const XOSC_DORMANT = 0x40024008;
export const ROSC_CTRL = 0x40060000;

export const ATOMIC_XOR = 0x1000;
export const ATOMIC_SET = 0x2000;
export const ATOMIC_CLEAR = 0x3000;

export const MHz = 1_000_000;

// CLK_SYS_RESUS_CTRL 필드(표 238)
export const RESUS_ENABLE = 1 << 8;
export const RESUS_FRCE = 1 << 12;
export const RESUS_CLEAR = 1 << 16;

// 발진기 CTRL: ENABLE는 [23:12], FREQ_RANGE는 [11:0]이다.
export const OSC_ENABLE = 0xfab << 12;
export const OSC_DISABLE = 0xd1e << 12;
export const XOSC_FREQ_RANGE = 0xaa0;
export const ROSC_FREQ_RANGE = 0xaa0;

export const CLK_REF_SRC_XOSC = 0x2;
/** CLK_REF_CTRL.SRC = clksrc_clk_ref_aux, AUXSRC = clksrc_pll_usb */
export const CLK_REF_SRC_AUX_PLL_USB = 0x1 | (0x0 << 5);
export const CLK_SYS_SRC_AUX = 0x1;
export const CLK_SYS_AUXSRC_PLL_SYS = 0x0 << 5;
export const CLK_SYS_AUXSRC_PLL_USB = 0x1 << 5;
export const CLK_SYS_AUXSRC_ROSC = 0x2 << 5;
export const CLK_SYS_AUXSRC_XOSC = 0x3 << 5;
export const CLK_SYS_AUXSRC_GPIN0 = 0x4 << 5;

export const DORMANT_COMA = 0x636f6d61;
export const DORMANT_WAKE = 0x77616b65;

// IO_BANK0 dormant_wake INTE1(GPIO8~15)과 GPIO10의 EDGE_HIGH 비트(표 315)
export const DORMANT_WAKE_INTE1 = 0x40014000 + 0x164;
export const GPIO10_EDGE_HIGH = (1 << 3) << 8;

/** 가상 시계(MockClock)로 만든 칩 모델과 시계를 돌려준다. */
export function createRP2040() {
  const clock = new MockClock();
  return { clock, rp2040: new RP2040(clock) };
}

/** pico-sdk `clocks_init()` 뒤 상태다. XOSC 12 MHz, PLL_SYS 125 MHz, clk_ref=XOSC, clk_sys=PLL_SYS. */
export function createSdkChip() {
  const { clock, rp2040 } = createRP2040();
  rp2040.writeUint32(XOSC_CTRL, OSC_ENABLE | XOSC_FREQ_RANGE);
  rp2040.writeUint32(PLL_PWR, 0);
  rp2040.writeUint32(PLL_CS, 1);
  rp2040.writeUint32(PLL_FBDIV_INT, 125);
  rp2040.writeUint32(PLL_PRIM, (6 << 16) | (2 << 12));
  rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
  rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS);
  expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  return { clock, rp2040 };
}

/** PLL_USB를 12 MHz × 40 / (5 × 2) = 48 MHz로 켠다. */
export function initPllUsb(rp2040: RP2040) {
  rp2040.writeUint32(PLL_USB_BASE + 0x04, 0);
  rp2040.writeUint32(PLL_USB_BASE + 0x00, 1);
  rp2040.writeUint32(PLL_USB_BASE + 0x08, 40);
  rp2040.writeUint32(PLL_USB_BASE + 0x0c, (5 << 16) | (2 << 12));
}

/** clk_ref는 ROSC(6.5 MHz)이고 clk_sys는 AUX로 `auxsrc`를 고른다. XOSC는 켜 둔다. */
export function createChipWithRefFromRosc(auxsrc: number) {
  const { clock, rp2040 } = createRP2040();
  rp2040.writeUint32(XOSC_CTRL, OSC_ENABLE | XOSC_FREQ_RANGE);
  rp2040.writeUint32(PLL_PWR, 0);
  rp2040.writeUint32(PLL_CS, 1);
  rp2040.writeUint32(PLL_FBDIV_INT, 125);
  rp2040.writeUint32(PLL_PRIM, (6 << 16) | (2 << 12));
  rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | auxsrc);
  return { clock, rp2040 };
}

/** CLK_SYS_RESUS_STATUS를 읽는다. */
export const status = (rp2040: RP2040) => rp2040.readUint32(CLK_SYS_RESUS_STATUS);
/** CLK_SYS_SELECTED를 읽는다. */
export const selected = (rp2040: RP2040) => rp2040.readUint32(CLK_SYS_SELECTED);
