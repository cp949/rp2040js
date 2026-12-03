// clocks 시험이 함께 쓰는 CLOCKS·PLL·UART0 레지스터 주소, CLK_*_CTRL 필드 값과 PLL·clk_sys 구성 도우미.
// 값은 RP2040 데이터시트 클록 장과 PLL 절의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { RP2040 } from '../src/rp2040.js';

export const CLOCKS_BASE = 0x40008000;
export const CLK_REF_CTRL = CLOCKS_BASE + 0x30;
export const CLK_REF_DIV = CLOCKS_BASE + 0x34;
export const CLK_SYS_CTRL = CLOCKS_BASE + 0x3c;
export const CLK_SYS_DIV = CLOCKS_BASE + 0x40;
export const CLK_PERI_CTRL = CLOCKS_BASE + 0x48;
export const CLK_ADC_CTRL = CLOCKS_BASE + 0x60;
export const CLK_ADC_DIV = CLOCKS_BASE + 0x64;
export const CLK_RTC_CTRL = CLOCKS_BASE + 0x6c;
export const CLK_RTC_DIV = CLOCKS_BASE + 0x70;
export const CLK_RTC_SELECTED = CLOCKS_BASE + 0x74;

export const PLL_SYS_BASE = 0x40028000;
export const PLL_USB_BASE = 0x4002c000;
// PLL register offsets
export const PLL_CS = 0x00;
export const PLL_PWR = 0x04;
export const PLL_FBDIV_INT = 0x08;
export const PLL_PRIM = 0x0c;

export const UART0_BASE = 0x40034000;
export const UARTIBRD = UART0_BASE + 0x24;
export const UARTFBRD = UART0_BASE + 0x28;
export const UARTLCR_H = UART0_BASE + 0x2c;

export const MHz = 1_000_000;

/** CLK_REF_CTRL.SRC = xosc_clksrc */
export const CLK_REF_SRC_XOSC = 0x2;
/** CLK_SYS_CTRL.SRC = clksrc_clk_sys_aux */
export const CLK_SYS_SRC_AUX = 0x1;
/** CLK_SYS_CTRL.AUXSRC = clksrc_pll_sys */
export const CLK_SYS_AUXSRC_PLL_SYS = 0x0 << 5;
/** CLK_SYS_CTRL.AUXSRC = xosc_clksrc */
export const CLK_SYS_AUXSRC_XOSC = 0x3 << 5;
/** CLK_SYS_CTRL.AUXSRC = clksrc_gpin0 */
export const CLK_SYS_AUXSRC_GPIN0 = 0x4 << 5;
/** CLK_PERI_CTRL.ENABLE */
export const CLK_PERI_ENABLE = 1 << 11;
/** CLK_PERI_CTRL.KILL */
export const CLK_PERI_KILL = 1 << 10;
/** CLK_PERI_CTRL.AUXSRC = clk_sys */
export const CLK_PERI_AUXSRC_CLK_SYS = 0x0 << 5;
/** CLK_PERI_CTRL.AUXSRC = clksrc_pll_usb */
export const CLK_PERI_AUXSRC_PLL_USB = 0x2 << 5;
/** CLK_PERI_CTRL.AUXSRC = rosc_clksrc_ph */
export const CLK_PERI_AUXSRC_ROSC = 0x3 << 5;
/** CLK_ADC_CTRL.ENABLE */
export const CLK_RTC_ENABLE = 1 << 11;
export const CLK_RTC_KILL = 1 << 10;
/** CLK_RTC_CTRL.AUXSRC (표 235) */
export const CLK_RTC_AUXSRC_PLL_USB = 0x0 << 5;
export const CLK_RTC_AUXSRC_PLL_SYS = 0x1 << 5;
export const CLK_RTC_AUXSRC_ROSC = 0x2 << 5;
export const CLK_RTC_AUXSRC_XOSC = 0x3 << 5;
export const CLK_RTC_AUXSRC_GPIN0 = 0x4 << 5;
export const CLK_ADC_ENABLE = 1 << 11;
/** CLK_ADC_CTRL.KILL */
export const CLK_ADC_KILL = 1 << 10;
/** CLK_ADC_CTRL.AUXSRC = clksrc_pll_usb */
export const CLK_ADC_AUXSRC_PLL_USB = 0x0 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_pll_sys */
export const CLK_ADC_AUXSRC_PLL_SYS = 0x1 << 5;
/** CLK_ADC_CTRL.AUXSRC = rosc_clksrc_ph */
export const CLK_ADC_AUXSRC_ROSC = 0x2 << 5;
/** CLK_ADC_CTRL.AUXSRC = xosc_clksrc */
export const CLK_ADC_AUXSRC_XOSC = 0x3 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_gpin0 */
export const CLK_ADC_AUXSRC_GPIN0 = 0x4 << 5;
/** CLK_ADC_CTRL.AUXSRC = clksrc_gpin1 */
export const CLK_ADC_AUXSRC_GPIN1 = 0x5 << 5;

/** Configures a PLL the way pico-sdk's `pll_init()` does. PD·VCOPD를 꺼야 PLL이 주파수를 낸다. */
export function initPll(
  rp2040: RP2040,
  base: number,
  { refdiv = 1, fbdiv = 125, postdiv1 = 6, postdiv2 = 2 } = {},
) {
  rp2040.writeUint32(base + PLL_PWR, 0);
  rp2040.writeUint32(base + PLL_CS, refdiv);
  rp2040.writeUint32(base + PLL_FBDIV_INT, fbdiv);
  rp2040.writeUint32(base + PLL_PRIM, (postdiv1 << 16) | (postdiv2 << 12));
}

/**
 * Configures PLL_SYS, then points clk_ref at the crystal and clk_sys at PLL_SYS, as
 * `clocks_init()` / `set_sys_clock_khz()` do.
 */
export function setSysClock(rp2040: RP2040, pllConfig = {}) {
  initPll(rp2040, PLL_SYS_BASE, pllConfig);
  rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
  rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS);
}

/** clk_sys를 200 MHz로 둔다. 12 MHz / 1 * 100 / (6 * 1). arduino-pico의 Pico 기본값이다. */
export const sys200 = (rp2040: RP2040) =>
  setSysClock(rp2040, { fbdiv: 100, postdiv1: 6, postdiv2: 1 });
/** PLL_USB를 pico-sdk clocks_init()처럼 48 MHz로 둔다. 12 / 1 * 40 / (5 * 2). */
export const usb48 = (rp2040: RP2040) =>
  initPll(rp2040, PLL_USB_BASE, { fbdiv: 40, postdiv1: 5, postdiv2: 2 });
