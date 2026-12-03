// IO_BANK0의 GPIO 인터럽트 상태와 dormant_wake 레지스터를 RP2040 버스로 확인한다. 공개 API만 쓴다.
// 레지스터는 데이터시트 §2.19.3과 표 315~326(DORMANT_WAKE)을 따른다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const IO_BANK0_BASE = 0x40014000;
const INTR0 = IO_BANK0_BASE + 0xf0;
const PROC0_INTE0 = IO_BANK0_BASE + 0x100;
const PROC0_INTS0 = IO_BANK0_BASE + 0x120;
const PROC0_INTF0 = IO_BANK0_BASE + 0x110;
const PROC1_INTE0 = IO_BANK0_BASE + 0x130;
const PROC1_INTF0 = IO_BANK0_BASE + 0x140;
const PROC1_INTS0 = IO_BANK0_BASE + 0x150;
const DORMANT_WAKE_INTE0 = IO_BANK0_BASE + 0x160;
const DORMANT_WAKE_INTF0 = IO_BANK0_BASE + 0x170;
const DORMANT_WAKE_INTS0 = IO_BANK0_BASE + 0x180;

const ATOMIC_SET = 0x2000;

// 핀마다 4비트다. bit 0 LEVEL_LOW, bit 1 LEVEL_HIGH, bit 2 EDGE_LOW, bit 3 EDGE_HIGH(표 315).
const LEVEL_LOW = 1 << 0;
const LEVEL_HIGH = 1 << 1;
const EDGE_LOW = 1 << 2;
const EDGE_HIGH = 1 << 3;

// GPIO n의 니블 값을 레지스터 n >> 3의 (n & 7) 위치로 옮긴다.
function nibble(pin: number, bits: number) {
  return (bits << ((pin & 7) * 4)) >>> 0;
}

function registerOf(base: number, pin: number) {
  return base + (pin >> 3) * 4;
}

function readRegister(rp2040: RP2040, base: number, pin: number) {
  return rp2040.readUint32(registerOf(base, pin)) >>> 0;
}

function readIntr(rp2040: RP2040, pin: number) {
  return (readRegister(rp2040, INTR0, pin) >>> ((pin & 7) * 4)) & 0xf;
}

describe('IO_BANK0: GPIO 에지 검출', () => {
  it('리셋 직후 입력이 low이므로 LEVEL_LOW만 켜져 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(readIntr(rp2040, 10)).toEqual(LEVEL_LOW);
  });

  it('입력이 low에서 high로 바뀌면 EDGE_HIGH와 LEVEL_HIGH가 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[10].setInputValue(true);
    expect(readIntr(rp2040, 10)).toEqual(EDGE_HIGH | LEVEL_HIGH);
  });

  it('입력이 high에서 low로 바뀌면 EDGE_LOW와 LEVEL_LOW가 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[10].setInputValue(true);
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_HIGH));
    rp2040.gpio[10].setInputValue(false);
    expect(readIntr(rp2040, 10)).toEqual(EDGE_LOW | LEVEL_LOW);
  });

  it('같은 값을 다시 입력하면 지운 에지 비트가 다시 켜지지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[10].setInputValue(true);
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_HIGH));
    rp2040.gpio[10].setInputValue(true);
    expect(readIntr(rp2040, 10)).toEqual(LEVEL_HIGH);
  });

  it('low 입력을 다시 입력해도 EDGE_LOW는 켜지지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[10].setInputValue(false);
    expect(readIntr(rp2040, 10)).toEqual(LEVEL_LOW);
  });

  it('같은 값 재입력은 INTE로 켠 proc0 INTS에도 나타나지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(PROC0_INTE0, 10), nibble(10, EDGE_HIGH));
    rp2040.gpio[10].setInputValue(true);
    expect(readRegister(rp2040, PROC0_INTS0, 10)).toEqual(nibble(10, EDGE_HIGH));
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_HIGH));
    rp2040.gpio[10].setInputValue(true);
    expect(readRegister(rp2040, PROC0_INTS0, 10)).toEqual(0);
  });
});

describe('IO_BANK0: 입력 enable 변화', () => {
  const PADS_BANK0_GPIO10 = 0x4001c000 + 4 + 10 * 4;
  const PAD_IE = 1 << 6;
  const PAD_RESET = 0x56;

  it('입력이 high일 때 pad의 입력 enable을 끄면 EDGE_LOW가 켜지고 다시 켜면 EDGE_HIGH가 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[10].setInputValue(true);
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_HIGH));
    rp2040.writeUint32(PADS_BANK0_GPIO10, PAD_RESET & ~PAD_IE);
    expect(readIntr(rp2040, 10)).toEqual(EDGE_LOW | LEVEL_LOW);
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_LOW));
    rp2040.writeUint32(PADS_BANK0_GPIO10, PAD_RESET);
    expect(readIntr(rp2040, 10)).toEqual(EDGE_HIGH | LEVEL_HIGH);
  });
});

describe('IO_BANK0: DORMANT_WAKE 레지스터', () => {
  it('INTE는 쓴 값을 읽고 리셋값은 0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(readRegister(rp2040, DORMANT_WAKE_INTE0, 10)).toEqual(0);
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 10), nibble(10, EDGE_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTE0, 10)).toEqual(nibble(10, EDGE_HIGH));
  });

  it('INTE0~INTE3은 핀 8개씩 나누어 담고 GPIO29까지만 쓴다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (let reg = 0; reg < 4; reg++) {
      rp2040.writeUint32(DORMANT_WAKE_INTE0 + reg * 4, 0xffffffff);
    }
    expect(rp2040.readUint32(DORMANT_WAKE_INTE0)).toEqual(0xffffffff);
    expect(rp2040.readUint32(DORMANT_WAKE_INTE0 + 12)).toEqual(0x00ffffff);
  });

  it('INTF는 쓴 값을 읽고 INTS에 그대로 나타난다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTF0, 3), nibble(3, LEVEL_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTF0, 3)).toEqual(nibble(3, LEVEL_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 3)).toEqual(nibble(3, LEVEL_HIGH));
  });

  it('INTS는 INTR과 INTE가 겹친 비트만 보인다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 10), nibble(10, EDGE_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 10)).toEqual(0);
    rp2040.gpio[10].setInputValue(true);
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 10)).toEqual(nibble(10, EDGE_HIGH));
    rp2040.writeUint32(registerOf(INTR0, 10), nibble(10, EDGE_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 10)).toEqual(0);
  });

  it('INTS에 쓰기는 INTS·INTE·INTF를 바꾸지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTS0, 3), nibble(3, LEVEL_LOW | EDGE_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 3)).toEqual(0);
    expect(readRegister(rp2040, DORMANT_WAKE_INTE0, 3)).toEqual(0);
    expect(readRegister(rp2040, DORMANT_WAKE_INTF0, 3)).toEqual(0);
  });

  it('리셋 직후 LEVEL_LOW를 INTE로 켜면 INTS가 바로 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 3), nibble(3, LEVEL_LOW));
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 3)).toEqual(nibble(3, LEVEL_LOW));
  });

  it('proc0 INTE는 dormant_wake INTS에, dormant_wake INTE는 proc0 INTS에 영향을 주지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(PROC0_INTE0, 10), nibble(10, EDGE_HIGH));
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 11), nibble(11, EDGE_HIGH));
    rp2040.gpio[10].setInputValue(true);
    rp2040.gpio[11].setInputValue(true);
    expect(readRegister(rp2040, DORMANT_WAKE_INTS0, 10)).toEqual(nibble(11, EDGE_HIGH));
    expect(readRegister(rp2040, PROC0_INTS0, 10)).toEqual(nibble(10, EDGE_HIGH));
  });

  it('원자적 SET 별칭으로 INTE의 일부 비트만 켠다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 10), nibble(10, LEVEL_LOW));
    rp2040.writeUint32(registerOf(DORMANT_WAKE_INTE0, 10) | ATOMIC_SET, nibble(10, EDGE_HIGH));
    expect(readRegister(rp2040, DORMANT_WAKE_INTE0, 10)).toEqual(nibble(10, LEVEL_LOW | EDGE_HIGH));
  });
});

describe('IO_BANK0: 비트 31이 서도 부호 없는 값으로 읽는다', () => {
  // 레지스터의 여덟 번째 핀 니블(GPIO7·15·23)의 EDGE_HIGH(니블의 bit 3)가 레지스터의 bit 31이다.
  const GPIO7_EDGE_HIGH = nibble(7, EDGE_HIGH);

  it.each([
    { register: 'PROC0_INTE0', base: PROC0_INTE0 },
    { register: 'PROC0_INTF0', base: PROC0_INTF0 },
    { register: 'PROC1_INTE0', base: PROC1_INTE0 },
    { register: 'PROC1_INTF0', base: PROC1_INTF0 },
    { register: 'DORMANT_WAKE_INTF0', base: DORMANT_WAKE_INTF0 },
  ])('$register: 비트 31을 쓰면 같은 값을 부호 없이 읽는다', ({ base }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(base, GPIO7_EDGE_HIGH);
    expect(rp2040.readUint32(base)).toBe(GPIO7_EDGE_HIGH);
  });

  it.each([
    { register: 'PROC0_INTS0', force: PROC0_INTF0, status: PROC0_INTS0 },
    { register: 'PROC1_INTS0', force: PROC1_INTF0, status: PROC1_INTS0 },
    { register: 'DORMANT_WAKE_INTS0', force: DORMANT_WAKE_INTF0, status: DORMANT_WAKE_INTS0 },
  ])('$register: 비트 31이 나타나도 부호 없이 읽는다', ({ force, status }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(force, GPIO7_EDGE_HIGH);
    expect(rp2040.readUint32(status)).toBe(GPIO7_EDGE_HIGH);
  });

  it('PROC0_INTE1은 GPIO15의 EDGE_HIGH(비트 31)를 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(PROC0_INTE0 + 4, nibble(15, EDGE_HIGH));
    expect(rp2040.readUint32(PROC0_INTE0 + 4)).toBe(0x80000000);
  });

  it('INTR0에 GPIO7의 EDGE_HIGH가 켜져도 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.gpio[7].setInputValue(true);
    // 나머지 핀은 입력이 low라 LEVEL_LOW만 켜져 있다
    expect(rp2040.readUint32(INTR0)).toBe(0xa1111111);
  });
});
