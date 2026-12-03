// 클록 복구(RESUS)를 RP2040 버스로 확인한다. dormant 상태는 `core.dormant`로 읽는다.
// 대상: CLK_SYS_RESUS_CTRL·STATUS, pico-sdk 처리 흐름, 멈춤으로 보는 소스, 소스 조합, 재계산, dormant, FRCE, 리셋.
// 근거: 데이터시트 §2.15.5(clk_sys 복구), 표 238(CLK_SYS_RESUS_CTRL), 표 239(CLK_SYS_RESUS_STATUS).
// pico-sdk `clocks_enable_resus()`·`clocks_handle_resus()`의 레지스터 순서를 따른다.
// 경계: CLOCKS 인터럽트 레지스터와 WAKE_EN·SLEEP_EN·ENABLED 저장은 clocks-registers.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  CLK_REF_CTRL,
  CLK_SYS_CTRL,
  CLK_SYS_DIV,
  CLK_USB_CTRL,
  CLK_USB_DIV,
  CLK_SYS_RESUS_CTRL,
  WAKE_EN0,
  WAKE_EN1,
  PLL_CS,
  PLL_PWR,
  PLL_FBDIV_INT,
  PLL_PRIM,
  XOSC_CTRL,
  XOSC_DORMANT,
  ROSC_CTRL,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  MHz,
  RESUS_ENABLE,
  RESUS_FRCE,
  RESUS_CLEAR,
  OSC_ENABLE,
  OSC_DISABLE,
  XOSC_FREQ_RANGE,
  ROSC_FREQ_RANGE,
  CLK_REF_SRC_XOSC,
  CLK_REF_SRC_AUX_PLL_USB,
  CLK_SYS_SRC_AUX,
  CLK_SYS_AUXSRC_PLL_SYS,
  CLK_SYS_AUXSRC_PLL_USB,
  CLK_SYS_AUXSRC_ROSC,
  CLK_SYS_AUXSRC_XOSC,
  CLK_SYS_AUXSRC_GPIN0,
  DORMANT_COMA,
  DORMANT_WAKE,
  DORMANT_WAKE_INTE1,
  GPIO10_EDGE_HIGH,
  createRP2040,
  createSdkChip,
  CLK_SYS_SELECTED,
  CLK_SYS_RESUS_STATUS,
  PLL_USB_BASE,
} from '../../test-utils/clocks-resus-test-utils.js';
import { RP2040 } from '../rp2040.js';

/** PLL_USB를 12 MHz × 40 / (5 × 2) = 48 MHz로 켠다. */
function initPllUsb(rp2040: RP2040) {
  rp2040.writeUint32(PLL_USB_BASE + 0x04, 0);
  rp2040.writeUint32(PLL_USB_BASE + 0x00, 1);
  rp2040.writeUint32(PLL_USB_BASE + 0x08, 40);
  rp2040.writeUint32(PLL_USB_BASE + 0x0c, (5 << 16) | (2 << 12));
}

/** clk_ref는 ROSC(6.5 MHz)이고 clk_sys는 AUX로 `auxsrc`를 고른다. XOSC는 켜 둔다. */
function createChipWithRefFromRosc(auxsrc: number) {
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
const status = (rp2040: RP2040) => rp2040.readUint32(CLK_SYS_RESUS_STATUS);
/** CLK_SYS_SELECTED를 읽는다. */
const selected = (rp2040: RP2040) => rp2040.readUint32(CLK_SYS_SELECTED);

describe('CLK_SYS_RESUS_CTRL·CLK_SYS_RESUS_STATUS 레지스터', () => {
  it('리셋 직후 CTRL은 0xff이고 STATUS는 0이다', () => {
    const { rp2040 } = createRP2040();
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0xff);
    expect(status(rp2040)).toEqual(0);
  });

  it('TIMEOUT·ENABLE·FRCE·CLEAR만 저장하고 나머지 비트는 버린다', () => {
    const { rp2040 } = createRP2040();
    // ENABLE·FRCE를 끄고 쓴다. TIMEOUT 0x5a와 예약 비트(31:17, 15:13, 11:9)만 1이다.
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, 0xfffee05a);
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0x5a);
  });

  it('SET·CLR 별칭은 저장한 값을 기준으로 계산한다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_ENABLE);
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0x1ff);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_CLEAR, 0xf);
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0x1f0);
  });
});

describe('클록 복구: pico-sdk 처리 흐름', () => {
  it('PLL_SYS가 꺼지고 TIMEOUT clk_ref 주기가 지나면 clk_sys가 clk_ref로 돌아간다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    // TIMEOUT 6 × clk_ref 12 MHz 주기 = 500 ns
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    expect(selected(rp2040)).toEqual(0x2);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
    expect(selected(rp2040)).toEqual(0x1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
  });

  it('복구한 뒤에도 CLK_SYS_CTRL은 펌웨어가 쓴 값을 읽어 준다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    expect(rp2040.readUint32(CLK_SYS_CTRL)).toEqual(CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS);
  });

  it('복구한 clk_sys를 구독자에게 한 번 알리고, CLK_SYS_DIV를 그대로 적용한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_DIV, 2 << 8);
    const changes: Array<[number, number]> = [];
    rp2040.clocks.onChange('sys', (hz, oldHz) => changes.push([hz, oldHz]));
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    expect(changes).toEqual([[6 * MHz, 62.5 * MHz]]);
  });

  it('핸들러 순서(SRC를 clk_ref로, CLEAR 설정·해제) 뒤 RESUSSED가 지워지고 clk_sys는 clk_ref에 남는다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
    // clocks_handle_resus: clk_sys SRC를 clk_ref로 설정하고, RESUSSED를 확인한 뒤 CLEAR를 켰다 끈다.
    rp2040.writeUint32(CLK_SYS_CTRL, 0);
    expect(status(rp2040)).toEqual(1);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_CLEAR, RESUS_CLEAR);
    expect(status(rp2040)).toEqual(0);
    expect(selected(rp2040)).toEqual(0x1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
    // SRC가 clk_ref이므로 PLL이 꺼져 있어도 다시 발동하지 않는다.
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('CLEAR 뒤에도 clk_sys가 멈춘 소스를 가리키면 새 윈도우 뒤에 다시 복구한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_CLEAR, RESUS_CLEAR);
    expect(status(rp2040)).toEqual(0);
    // PLL이 꺼져 있어 계산값이 0 Hz이므로 clk_sys는 마지막 값(clk_ref)을 유지한다.
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
  });

  it('PLL을 다시 켜고 CLEAR하면 clk_sys가 PLL_SYS로 돌아간다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    rp2040.writeUint32(PLL_PWR, 0);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_CLEAR, RESUS_CLEAR);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });
});

describe('클록 복구: 멈춤으로 보는 소스', () => {
  it('clk_sys 소스가 XOSC이고 clk_ref가 ROSC일 때 XOSC를 끄면 복구한다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_XOSC);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    // 6 × clk_ref 6.5 MHz 주기 = 923.08 ns
    clock.advance(0.92);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(6.5 * MHz);
  });

  it('clk_sys 소스가 ROSC이고 clk_ref가 XOSC일 때 ROSC를 끄면 복구한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_ROSC);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(ROSC_CTRL, OSC_DISABLE | ROSC_FREQ_RANGE);
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
  });

  it('PLL_SYS가 켜져 있어도 XOSC가 꺼지면 PLL이 멈춘 것으로 보고 복구한다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_PLL_SYS);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
  });

  it('clk_sys와 clk_ref가 같은 XOSC에서 나오면 되살릴 수 없으므로 복구하지 않는다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });

  it('clk_sys가 이미 clk_ref이면 복구하지 않는다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_CTRL, 0);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('모델링하지 않은 GPIN0 소스는 멈춘 것으로 보지 않는다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_GPIN0);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('chip dormant 중에는 복구하지 않는다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_XOSC);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_DORMANT, DORMANT_COMA);
    expect(rp2040.core.dormant).toEqual(true);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('ENABLE=0이면 소스가 멈춰도 복구하지 않는다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });
});

describe('클록 복구: 소스 조합', () => {
  it('clk_sys 소스가 PLL_USB이면 PLL_USB가 꺼진 것을 멈춤으로 본다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_PLL_USB);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
  });

  it('PLL_USB도 XOSC가 꺼지면 멈춘 것으로 본다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_PLL_USB);
    initPllUsb(rp2040);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
  });

  it('clk_sys와 clk_ref가 같은 ROSC에서 나오면 ROSC를 꺼도 복구하지 않는다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_ROSC);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(ROSC_CTRL, OSC_DISABLE | ROSC_FREQ_RANGE);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('clk_ref가 PLL_USB에서 나오고 PLL_USB가 멈췄으면 복구하지 않는다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_XOSC);
    rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_AUX_PLL_USB);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('clk_ref가 PLL_USB에서 나오고 PLL_USB가 켜져 있으면 ROSC가 꺼질 때 복구한다', () => {
    const { clock, rp2040 } = createChipWithRefFromRosc(CLK_SYS_AUXSRC_ROSC);
    initPllUsb(rp2040);
    rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_AUX_PLL_USB);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(ROSC_CTRL, OSC_DISABLE | ROSC_FREQ_RANGE);
    // 6 × clk_ref 48 MHz 주기 = 125 ns
    clock.advance(0.12);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(48 * MHz);
  });
});

describe('클록 복구: 재계산 경로', () => {
  it('첫 재계산 전에도 소스가 멈추는 것을 판정한다', () => {
    const { clock, rp2040 } = createRP2040();
    rp2040.writeUint32(XOSC_CTRL, OSC_ENABLE | XOSC_FREQ_RANGE);
    // 레지스터를 직접 바꿔 CLOCKS 쓰기(재계산)를 거치지 않는다.
    rp2040.clocks.sysCtrl = CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC;
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
  });

  it('clk_sys 리스너가 예외를 던져도 윈도우를 정리한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    // 꺼진 PLL의 분주를 바꿔 두면 다시 켤 때 clk_sys가 125 MHz에서 100 MHz로 바뀐다.
    rp2040.writeUint32(PLL_FBDIV_INT, 100);
    expect(clock.hasAlarm).toBe(true);
    rp2040.clocks.onChange('sys', () => {
      throw new Error('리스너 오류');
    });
    expect(() => rp2040.writeUint32(PLL_PWR, 0)).toThrow('리스너 오류');
    expect(clock.hasAlarm).toBe(false);
    expect(status(rp2040)).toEqual(0);
  });
});

describe('클록 복구: chip dormant', () => {
  /** XOSC가 clk_sys의 소스이고 ref는 ROSC다. GPIO10 EDGE_HIGH가 dormant를 깨운다. */
  function createDormantChip() {
    const chip = createChipWithRefFromRosc(CLK_SYS_AUXSRC_XOSC);
    chip.rp2040.writeUint32(DORMANT_WAKE_INTE1, GPIO10_EDGE_HIGH);
    chip.rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    chip.rp2040.writeUint32(XOSC_DORMANT, DORMANT_COMA);
    expect(chip.rp2040.core.dormant).toEqual(true);
    // dormant 중에 XOSC를 끈다. 깨어나도 XOSC는 켜지지 않는다.
    chip.rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    return chip;
  }

  it('DORMANT에 wake를 써서 깨어난 뒤에도 소스가 멈춰 있으면 그때부터 윈도우를 센다', () => {
    const { clock, rp2040 } = createDormantChip();
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    rp2040.writeUint32(XOSC_DORMANT, DORMANT_WAKE);
    expect(rp2040.core.dormant).toEqual(false);
    clock.advance(0.9);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.1);
    expect(status(rp2040)).toEqual(1);
  });

  it('dormant_wake로 깨어난 뒤에도 소스가 멈춰 있으면 그때부터 윈도우를 센다', () => {
    const { clock, rp2040 } = createDormantChip();
    rp2040.gpio[10].setInputValue(true);
    expect(rp2040.core.dormant).toEqual(false);
    clock.advance(0.9);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.1);
    expect(status(rp2040)).toEqual(1);
  });
});

describe('클록 복구: 윈도우와 FRCE', () => {
  it('윈도우는 소스가 멈춘 시각부터 센다. ENABLE을 켠 시각부터가 아니다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
  });

  it('윈도우 중 PLL이 다시 켜지면 취소한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(0.3);
    rp2040.writeUint32(PLL_PWR, 0);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });

  it('윈도우 중 RESUS_CTRL을 다시 쓰면 그 시각부터 다시 센다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(0.3);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
  });

  it('TIMEOUT 0이면 윈도우 없이 바로 복구한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 0);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(0);
    expect(status(rp2040)).toEqual(1);
  });

  it('ENABLE과 FRCE를 쓰면 소스가 멈추지 않아도 바로 복구한다', () => {
    const { rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | RESUS_FRCE | 0xff);
    expect(status(rp2040)).toEqual(1);
    expect(selected(rp2040)).toEqual(0x1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
  });

  it('FRCE가 켜져 있으면 CLEAR를 해도 복구한 상태로 남는다', () => {
    const { rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | RESUS_FRCE | 0xff);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    expect(status(rp2040)).toEqual(1);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_CLEAR, RESUS_FRCE | RESUS_CLEAR);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });

  it('CLK_REF_CTRL 쓰기로 윈도우가 열리면 새 clk_ref 주파수로 센다', () => {
    const { clock, rp2040 } = createRP2040();
    // clk_sys와 clk_ref가 모두 XOSC(12 MHz)다. XOSC를 끄면 clk_ref도 멈춰 윈도우가 열리지 않는다.
    rp2040.writeUint32(XOSC_CTRL, OSC_ENABLE | XOSC_FREQ_RANGE);
    rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
    rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_XOSC);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 0xff);
    rp2040.writeUint32(XOSC_CTRL, OSC_DISABLE | XOSC_FREQ_RANGE);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    // clk_ref를 ROSC(6.5 MHz)로 옮기면 윈도우가 열린다. 255 × 6.5 MHz 주기 = 39.23 µs다.
    // 이전 clk_ref(12 MHz)로 세면 21.25 µs에 발동한다.
    rp2040.writeUint32(CLK_REF_CTRL, 0);
    clock.advance(39.2);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.1);
    expect(status(rp2040)).toEqual(1);
  });

  it('복구한 뒤 ENABLE을 꺼도 RESUSSED와 clk_ref 전환이 남는다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(1);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, 6);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
  });
});

describe('클록 복구: 재계산과 알림', () => {
  it('clk_sys 리스너가 예외를 던져도 그 쓰기가 만든 멈춤을 판정한다', () => {
    const { clock, rp2040 } = createRP2040();
    // PLL_SYS는 켜고 XOSC는 꺼 둔다. clk_sys를 PLL_SYS로 옮기는 순간 멈춘 소스를 가리킨다.
    rp2040.writeUint32(PLL_PWR, 0);
    rp2040.writeUint32(PLL_CS, 1);
    rp2040.writeUint32(PLL_FBDIV_INT, 125);
    rp2040.writeUint32(PLL_PRIM, (6 << 16) | (2 << 12));
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    let thrown = false;
    rp2040.clocks.onChange('sys', () => {
      if (!thrown) {
        thrown = true;
        throw new Error('리스너 오류');
      }
    });
    expect(() =>
      rp2040.writeUint32(CLK_SYS_CTRL, CLK_SYS_SRC_AUX | CLK_SYS_AUXSRC_PLL_SYS),
    ).toThrow('리스너 오류');
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
  });
});

// RESETS.RESET에서 PLL_SYS(비트 12) 블록을 리셋하면 PLL은 꺼짐(PWR 0x2d)으로 돌아간다(표 203).
describe('클록 복구: RESETS 블록 리셋', () => {
  const RESETS_RESET = 0x4000c000;
  const RESET_PLL_SYS = 1 << 12;

  /** 리셋 직후 블록은 리셋 중이다. 풀었다가 다시 걸어야 블록 리셋이 일어난다. */
  function enterReset(rp2040: RP2040) {
    rp2040.writeUint32(RESETS_RESET | ATOMIC_CLEAR, RESET_PLL_SYS);
    rp2040.writeUint32(RESETS_RESET | ATOMIC_SET, RESET_PLL_SYS);
  }

  it('clk_sys 소스인 PLL_SYS를 블록 리셋하면 멈춤으로 보고 복구한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    enterReset(rp2040);
    clock.advance(0.49);
    expect(status(rp2040)).toEqual(0);
    clock.advance(0.01);
    expect(status(rp2040)).toEqual(1);
    expect(rp2040.clocks.frequency('sys')).toEqual(12 * MHz);
  });

  it('clk_sys가 clk_ref일 때 PLL_SYS를 블록 리셋하면 복구하지 않는다', () => {
    const { clock, rp2040 } = createSdkChip();
    // pico-sdk clocks_init()은 clk_sys를 clk_ref로 옮긴 뒤 PLL을 리셋한다.
    rp2040.writeUint32(CLK_SYS_CTRL, 0);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    enterReset(rp2040);
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
  });
});

describe('클록 복구: 칩 리셋', () => {
  it('리셋하면 RESUS_CTRL·RESUSSED·clk_ref 전환이 리셋값으로 돌아간다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | RESUS_FRCE | 6);
    clock.advance(1);
    expect(status(rp2040)).toEqual(1);
    rp2040.reset();
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0xff);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });

  it('리셋하면 대기 중인 윈도우를 취소한다', () => {
    const { clock, rp2040 } = createSdkChip();
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    rp2040.writeUint32(PLL_PWR, 1);
    clock.advance(0.3);
    rp2040.reset();
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });
});

// bootrom B1이 BOOTSEL 경로(flash 부팅 대신 USB 부트)에서 CLOCKS·ROSC·XOSC·PLL_SYS에 쓰는 순서다.
// 데모의 bootrom 실행에서 쓰기를 기록한 값이다. 시각은 리셋 뒤 경과 나노초다. ROSC·XOSC CTRL은 FREQ_RANGE를 0으로 쓴다.
// RESUS_CTRL=0x1ff는 XOSC·PLL이 꺼진 채 쓰고, clk_sys는 PLL_SYS가 켜진 뒤에 AUX로 바꾼다.
describe('클록 복구: bootrom BOOTSEL 경로', () => {
  it('XOSC·PLL이 꺼진 상태에서 RESUS_CTRL을 켜도 clk_sys를 PLL_SYS로 옮길 때까지 복구하지 않는다', () => {
    const { clock, rp2040 } = createRP2040();
    // XOSC 모델은 FREQ_RANGE 0을 경고한다. 이 테스트는 복구만 보므로 로그를 끈다.
    rp2040.logger = { debug() {}, info() {}, warn() {}, error() {} };
    const writes: Array<[number, number, number]> = [
      [128, WAKE_EN0, 0xffffffff],
      [168, WAKE_EN1, 0xffffffff],
      [12216, ROSC_CTRL, OSC_ENABLE],
      [12272, CLK_REF_CTRL | ATOMIC_CLEAR, 0x3],
      [13657, CLK_SYS_RESUS_CTRL, 0x1ff],
      [14734, CLK_SYS_CTRL | ATOMIC_CLEAR, 0x1],
      [16734, CLK_SYS_DIV, 0x100],
      [17503, CLK_USB_DIV, 0x100],
      [18580, XOSC_CTRL, OSC_ENABLE],
      [25195, PLL_CS, 0x1],
      [26118, PLL_FBDIV_INT, 0x64],
      [27195, PLL_PRIM, 0x55000],
      [28272, PLL_PWR | ATOMIC_CLEAR, 0x21],
      [30118, PLL_PWR | ATOMIC_CLEAR, 0x8],
      [31041, CLK_SYS_CTRL, 0x0],
      [32272, CLK_USB_CTRL, 0x820],
      [33349, CLK_SYS_CTRL | ATOMIC_SET, 0x1],
    ];
    for (const [nanos, address, value] of writes) {
      clock.tick(nanos - clock.nanos);
      rp2040.writeUint32(address, value);
      expect(status(rp2040)).toEqual(0);
    }
    clock.advance(1000);
    expect(status(rp2040)).toEqual(0);
    expect(rp2040.readUint32(CLK_SYS_RESUS_CTRL)).toEqual(0x1ff);
    expect(rp2040.clocks.frequency('sys')).toEqual(48 * MHz);
  });
});
