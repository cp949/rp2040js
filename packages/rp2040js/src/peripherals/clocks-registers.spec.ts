// CLOCKS 인터럽트와 WAKE_EN·SLEEP_EN·ENABLED 레지스터를 RP2040 버스로 확인한다. IRQ는 `core.nvic.pending`과 `setInterrupt`로 읽는다.
// 대상: INTR·INTE·INTF·INTS(표 254~257), WAKE_EN0·1, SLEEP_EN0·1, ENABLED0·1.
// 경계: 인터럽트를 올리는 클록 복구 동작은 clocks-resus.spec.ts에 둔다. 여기서는 복구를 일으켜 인터럽트 레지스터를 확인하는 시험만 둔다.
import { describe, expect, it, vi } from 'vitest';
import {
  CLK_SYS_CTRL,
  CLK_SYS_RESUS_CTRL,
  CLK_SYS_RESUS_STATUS,
  WAKE_EN0,
  WAKE_EN1,
  SLEEP_EN0,
  SLEEP_EN1,
  ENABLED0,
  ENABLED1,
  INTR,
  INTE,
  INTF,
  INTS,
  PLL_PWR,
  ATOMIC_XOR,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  RESUS_ENABLE,
  RESUS_CLEAR,
  createRP2040,
  createSdkChip,
} from '../../test-utils/clocks-resus-test-utils.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';

// INTR·INTE·INTF·INTS는 비트 0(CLK_SYS_RESUS) 하나뿐이다(표 254~257).
describe('CLOCKS 인터럽트', () => {
  const pending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.CLOCKS));

  /** RESUS를 TIMEOUT 6으로 켜고 PLL_SYS를 꺼서 복구가 일어나기 직전 상태로 둔다. */
  function createStoppedChip() {
    const chip = createSdkChip();
    chip.rp2040.writeUint32(CLK_SYS_RESUS_CTRL, RESUS_ENABLE | 6);
    chip.rp2040.writeUint32(PLL_PWR, 1);
    return chip;
  }

  it('리셋 직후 INTR·INTE·INTF·INTS는 0이고 IRQ가 서 있지 않다', () => {
    const { rp2040 } = createRP2040();
    for (const address of [INTR, INTE, INTF, INTS]) {
      expect(rp2040.readUint32(address)).toEqual(0);
    }
    expect(pending(rp2040)).toBe(false);
  });

  it('복구하면 INTR이 서고 INTE가 켜져 있으면 INTS와 IRQ 17이 선다', () => {
    const { clock, rp2040 } = createStoppedChip();
    rp2040.writeUint32(INTE, 1);
    clock.advance(0.49);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(pending(rp2040)).toBe(false);
    clock.advance(0.01);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(rp2040.readUint32(INTS)).toEqual(1);
    expect(pending(rp2040)).toBe(true);
  });

  it('INTE가 꺼져 있으면 INTR만 서고 INTS와 IRQ는 서지 않는다', () => {
    const { clock, rp2040 } = createStoppedChip();
    clock.advance(1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(rp2040.readUint32(INTS)).toEqual(0);
    expect(pending(rp2040)).toBe(false);
  });

  it('복구한 뒤 INTE를 켜면 그때 IRQ 17이 선다', () => {
    const { clock, rp2040 } = createStoppedChip();
    clock.advance(1);
    rp2040.writeUint32(INTE, 1);
    expect(pending(rp2040)).toBe(true);
  });

  it('INTF가 켜져 있으면 복구하지 않아도 INTS와 IRQ 17이 서고 INTR은 0이다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(INTF, 1);
    expect(rp2040.readUint32(INTF)).toEqual(1);
    expect(rp2040.readUint32(INTS)).toEqual(1);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(pending(rp2040)).toBe(true);
  });

  it('INTE·INTF는 비트 0만 저장하고 별칭 쓰기도 따른다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(INTE, 0xffffffff);
    expect(rp2040.readUint32(INTE)).toEqual(1);
    rp2040.writeUint32(INTE | ATOMIC_XOR, 1);
    expect(rp2040.readUint32(INTE)).toEqual(0);
    rp2040.writeUint32(INTE | ATOMIC_SET, 1);
    expect(rp2040.readUint32(INTE)).toEqual(1);
    rp2040.writeUint32(INTE | ATOMIC_CLEAR, 1);
    expect(rp2040.readUint32(INTE)).toEqual(0);
  });

  it('읽기 전용인 INTR·INTS·RESUS_STATUS·ENABLED에 쓰면 무시하고 경고하지 않는다', () => {
    const { rp2040 } = createRP2040();
    const warn = vi.fn();
    rp2040.logger = { debug() {}, info() {}, warn, error() {} };
    for (const address of [INTR, INTS, CLK_SYS_RESUS_STATUS, ENABLED0, ENABLED1]) {
      rp2040.writeUint32(address, 1);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('INTR은 읽기 전용이라 써서 지울 수 없다. CLEAR가 지우면 라인이 내려간다', () => {
    const { clock, rp2040 } = createStoppedChip();
    const levels: boolean[] = [];
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.CLOCKS) {
        levels.push(value);
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(INTE, 1);
    clock.advance(1);
    rp2040.writeUint32(INTR, 1);
    expect(rp2040.readUint32(INTR)).toEqual(1);
    expect(levels.at(-1)).toBe(true);
    rp2040.writeUint32(CLK_SYS_CTRL, 0);
    rp2040.writeUint32(CLK_SYS_RESUS_CTRL | ATOMIC_SET, RESUS_CLEAR);
    expect(rp2040.readUint32(INTR)).toEqual(0);
    expect(rp2040.readUint32(INTS)).toEqual(0);
    expect(levels.at(-1)).toBe(false);
  });

  it('칩 리셋은 INTR·INTE·INTF를 지우고 IRQ 17을 내린다', () => {
    const { clock, rp2040 } = createStoppedChip();
    rp2040.writeUint32(INTE, 1);
    rp2040.writeUint32(INTF, 1);
    clock.advance(1);
    expect(pending(rp2040)).toBe(true);
    rp2040.reset();
    for (const address of [INTR, INTE, INTF, INTS]) {
      expect(rp2040.readUint32(address)).toEqual(0);
    }
    expect(pending(rp2040)).toBe(false);
  });
});

// WAKE_EN0·SLEEP_EN0은 32비트 전부, WAKE_EN1·SLEEP_EN1은 [14:0]이 정의돼 있고 리셋값은 정의된 비트가 모두 1이다.
// 클록 게이팅은 하지 않고 저장만 한다. ENABLED0·ENABLED1은 WAKE_EN 값과 같게 읽는다(가정).
describe('CLOCKS WAKE_EN·SLEEP_EN·ENABLED 레지스터', () => {
  const EN1_MASK = 0x7fff;

  it('리셋 직후 정의된 비트가 모두 1이고 ENABLED는 WAKE_EN과 같다', () => {
    const { rp2040 } = createRP2040();
    expect(rp2040.readUint32(WAKE_EN0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(WAKE_EN1)).toEqual(EN1_MASK);
    expect(rp2040.readUint32(SLEEP_EN0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(SLEEP_EN1)).toEqual(EN1_MASK);
    expect(rp2040.readUint32(ENABLED0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(ENABLED1)).toEqual(EN1_MASK);
  });

  it.each([
    { register: 'WAKE_EN0', address: WAKE_EN0, mask: 0xffffffff },
    { register: 'WAKE_EN1', address: WAKE_EN1, mask: EN1_MASK },
    { register: 'SLEEP_EN0', address: SLEEP_EN0, mask: 0xffffffff },
    { register: 'SLEEP_EN1', address: SLEEP_EN1, mask: EN1_MASK },
  ])('$register 레지스터는 쓴 값을 정의된 비트만 저장하고 경고하지 않는다', ({ address, mask }) => {
    const { rp2040 } = createRP2040();
    const warn = vi.fn();
    rp2040.logger = { debug() {}, info() {}, warn, error() {} };
    rp2040.writeUint32(address, 0x12345678);
    expect(rp2040.readUint32(address)).toEqual(0x12345678 & mask);
    rp2040.writeUint32(address, 0xffffffff);
    expect(rp2040.readUint32(address)).toEqual(mask);
    rp2040.writeUint32(address, 0);
    expect(rp2040.readUint32(address)).toEqual(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('SET·CLR·XOR 별칭은 저장한 값을 기준으로 계산한다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(WAKE_EN0 | ATOMIC_CLEAR, 0xf0);
    expect(rp2040.readUint32(WAKE_EN0)).toEqual(0xffffff0f);
    rp2040.writeUint32(WAKE_EN0 | ATOMIC_XOR, 0xff);
    expect(rp2040.readUint32(WAKE_EN0)).toEqual(0xfffffff0);
    rp2040.writeUint32(WAKE_EN1, 0);
    rp2040.writeUint32(WAKE_EN1 | ATOMIC_SET, 0x5);
    expect(rp2040.readUint32(WAKE_EN1)).toEqual(0x5);
  });

  it('ENABLED는 읽기 전용이고 WAKE_EN을 바꾸면 따라간다', () => {
    const { rp2040 } = createRP2040();
    rp2040.writeUint32(ENABLED0, 0);
    rp2040.writeUint32(ENABLED1, 0);
    expect(rp2040.readUint32(ENABLED0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(ENABLED1)).toEqual(EN1_MASK);
    rp2040.writeUint32(WAKE_EN0, 0x1234);
    rp2040.writeUint32(WAKE_EN1, 0x56);
    expect(rp2040.readUint32(ENABLED0)).toEqual(0x1234);
    expect(rp2040.readUint32(ENABLED1)).toEqual(0x56);
    rp2040.writeUint32(SLEEP_EN0, 0);
    expect(rp2040.readUint32(ENABLED0)).toEqual(0x1234);
  });

  it('칩 리셋이 WAKE_EN·SLEEP_EN을 리셋값으로 돌린다', () => {
    const { rp2040 } = createRP2040();
    for (const address of [WAKE_EN0, WAKE_EN1, SLEEP_EN0, SLEEP_EN1]) {
      rp2040.writeUint32(address, 0);
    }
    rp2040.reset();
    expect(rp2040.readUint32(WAKE_EN0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(WAKE_EN1)).toEqual(EN1_MASK);
    expect(rp2040.readUint32(SLEEP_EN0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(SLEEP_EN1)).toEqual(EN1_MASK);
  });
});
