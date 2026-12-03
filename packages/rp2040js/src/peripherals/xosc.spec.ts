// XOSC STATUS.BADWRITE(WC)와 잘못된 값 쓰기를 RP2040 버스로 확인한다. 공개 API만 쓴다.
// 레지스터는 데이터시트 표 260(CTRL), 표 261(STATUS), 표 262(DORMANT)를 따른다.
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const XOSC_BASE = 0x40024000;
const CTRL = XOSC_BASE + 0x00;
const STATUS = XOSC_BASE + 0x04;
const DORMANT = XOSC_BASE + 0x08;

// 원자적 별칭 오프셋(데이터시트 §2.1.2). 별칭이 WC 비트에 주는 효과는 데이터시트에 없다.
// 아래 기대값은 쓴 값의 1인 비트만 지운다는 가정이다.
// CLR로 bit 24를 쓰는 경우는 하드웨어 기대값의 근거가 없어 확인하지 않는다.
const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const STATUS_BADWRITE = 1 << 24;
const STATUS_STABLE_SHIFT = 31;
const STATUS_ENABLED = 1 << 12;

// CTRL.ENABLE는 [23:12], FREQ_RANGE는 [11:0]이다(표 260).
const CTRL_ENABLE_DISABLE = 0xd1e << 12;
const CTRL_ENABLE_ENABLE = 0xfab << 12;
const FREQ_RANGE_1_15MHZ = 0xaa0;

// DORMANT의 유효값은 "coma"와 "wake"뿐이다(표 262).
const DORMANT_COMA = 0x636f6d61;
const DORMANT_WAKE = 0x77616b65;

// CTRL.ENABLE(bit 23:12)에 잘못된 값을 써서 BADWRITE를 켠다.
function setupBadWrite() {
  const rp2040 = new RP2040(new MockClock());
  rp2040.writeUint32(CTRL, 0x123 << 12);
  expect(rp2040.readUint32(STATUS) & STATUS_BADWRITE).toEqual(STATUS_BADWRITE);
  return rp2040;
}

describe('RPXOSC: STATUS.BADWRITE', () => {
  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
    { alias: 'CLR', bits: ATOMIC_CLEAR },
  ])('원자적 $alias 쓰기로 BADWRITE가 아닌 비트만 써도 BADWRITE는 지워지지 않는다', ({ bits }) => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS | bits, STATUS_ENABLED);
    expect(rp2040.readUint32(STATUS) & STATUS_BADWRITE).toEqual(STATUS_BADWRITE);
  });

  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
  ])('원자적 $alias 쓰기로 BADWRITE에 1을 쓰면 BADWRITE가 지워진다', ({ bits }) => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS | bits, STATUS_BADWRITE);
    expect(rp2040.readUint32(STATUS) & STATUS_BADWRITE).toEqual(0);
  });

  it('일반 쓰기는 BADWRITE에 1을 쓸 때만 BADWRITE를 지운다', () => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS, STATUS_ENABLED);
    expect(rp2040.readUint32(STATUS) & STATUS_BADWRITE).toEqual(STATUS_BADWRITE);
    rp2040.writeUint32(STATUS, STATUS_BADWRITE);
    expect(rp2040.readUint32(STATUS) & STATUS_BADWRITE).toEqual(0);
  });
});

function readBadWrite(rp2040: RP2040) {
  return rp2040.readUint32(STATUS) & STATUS_BADWRITE;
}

function readEnabled(rp2040: RP2040) {
  return rp2040.readUint32(STATUS) & STATUS_ENABLED;
}

// bit 31은 부호 있는 정수로 읽히므로 시프트로 꺼낸다.
function readStable(rp2040: RP2040) {
  return (rp2040.readUint32(STATUS) >>> STATUS_STABLE_SHIFT) & 1;
}

function clearBadWrite(rp2040: RP2040) {
  rp2040.writeUint32(STATUS, STATUS_BADWRITE);
  expect(readBadWrite(rp2040)).toEqual(0);
}

// 유효한 ENABLE과 FREQ_RANGE를 한 번에 쓴 상태로 만든다.
function setupValidCtrl() {
  const rp2040 = new RP2040(new MockClock());
  rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
  expect(readBadWrite(rp2040)).toEqual(0);
  return rp2040;
}

describe('RPXOSC: CTRL.FREQ_RANGE 잘못된 값', () => {
  // 표 260: 0xaa0~0xaa3만 유효하다. 0도 열거되지 않은 값이므로 잘못된 값이다.
  it.each([
    { hex: '0x000', value: 0x000 },
    { hex: '0xa9f', value: 0xa9f },
    { hex: '0xaa4', value: 0xaa4 },
  ])('FREQ_RANGE $hex 쓰기는 BADWRITE를 켠다', ({ value }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | value);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    // 유효한 ENABLE은 FREQ_RANGE와 따로 처리된다.
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
  });

  it.each([
    { hex: '0xaa0', value: 0xaa0 },
    { hex: '0xaa1', value: 0xaa1 },
    { hex: '0xaa3', value: 0xaa3 },
  ])('FREQ_RANGE $hex 쓰기는 BADWRITE를 켜지 않고 값을 저장한다', ({ value }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | value);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | value);
  });

  it('잘못된 FREQ_RANGE는 이전 값을 유지하고 ENABLE 필드는 쓴 값을 따른다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | 0xaa1);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | 0xaa4);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_DISABLE | 0xaa1);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | 0);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | 0xaa1);
  });

  it('리셋 직후 FREQ_RANGE는 0이고 잘못된 값을 써도 0을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(CTRL) & 0xfff).toEqual(0);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | 0xaa4);
    expect(rp2040.readUint32(CTRL) & 0xfff).toEqual(0);
  });

  it('원자적 쓰기는 합친 값으로 FREQ_RANGE를 판정한다', () => {
    // 0x003만 쓰면 잘못된 값이지만 0xaa0과 합친 0xaa3은 유효하다.
    const merged = setupValidCtrl();
    merged.writeUint32(CTRL | ATOMIC_SET, 0x003);
    expect(readBadWrite(merged)).toEqual(0);
    expect(merged.readUint32(CTRL) & 0xfff).toEqual(0xaa3);

    // 0xaa3만 쓰면 유효하지만 0xaa0과 XOR한 0x003은 잘못된 값이라 이전 값을 유지한다.
    const invalid = setupValidCtrl();
    invalid.writeUint32(CTRL | ATOMIC_XOR, 0xaa3);
    expect(readBadWrite(invalid)).toEqual(STATUS_BADWRITE);
    expect(invalid.readUint32(CTRL) & 0xfff).toEqual(FREQ_RANGE_1_15MHZ);
  });

  it('잘못된 FREQ_RANGE는 저장되지 않아 BADWRITE를 지운 뒤 ENABLE을 SET으로 써도 다시 켜지지 않는다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | 0xaa4);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    clearBadWrite(rp2040);
    rp2040.writeUint32(CTRL | ATOMIC_SET, CTRL_ENABLE_ENABLE);
    expect(readBadWrite(rp2040)).toEqual(0);
  });
});

describe('RPXOSC: CTRL.ENABLE 잘못된 값', () => {
  // 표 260: 3358(DISABLE)과 4011(ENABLE)만 유효하다. 0도 잘못된 값이고 잘못된 값은 발진기를 켠다.
  it.each([
    { hex: '0x000', enable: 0x000 },
    { hex: '0x123', enable: 0x123 },
    { hex: '0xfac', enable: 0xfac },
  ])('ENABLE $hex 쓰기는 BADWRITE를 켜고 발진기를 켠다', ({ enable }) => {
    const rp2040 = new RP2040(new MockClock());
    const value = (enable << 12) | FREQ_RANGE_1_15MHZ;
    rp2040.writeUint32(CTRL, value);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
    expect(rp2040.readUint32(CTRL)).toEqual(value);
  });

  it('DISABLE 쓰기는 BADWRITE 없이 발진기를 끄고, 잘못된 ENABLE을 쓰면 다시 켜진다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_1_15MHZ);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(readEnabled(rp2040)).toEqual(0);
    rp2040.writeUint32(CTRL, (0x123 << 12) | FREQ_RANGE_1_15MHZ);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
  });

  // 표 261: ENABLED는 "enabled but not necessarily running and stable"이다.
  // 가정: dormant 중에도 ENABLED는 enabled 그대로 읽는다. dormant 중 0이 된다는 문장이 없다.
  it.each([
    { name: 'ENABLE(0xfab)', enable: 0xfab, release: DORMANT_WAKE, badWrite: 0 },
    {
      name: '잘못된 ENABLE(0x123)',
      enable: 0x123,
      release: DORMANT_WAKE,
      badWrite: STATUS_BADWRITE,
    },
    {
      name: '잘못된 ENABLE(0x000)',
      enable: 0x000,
      release: DORMANT_WAKE,
      badWrite: STATUS_BADWRITE,
    },
    {
      name: 'ENABLE(0xfab) 뒤 잘못된 DORMANT(0)',
      enable: 0xfab,
      release: 0,
      badWrite: STATUS_BADWRITE,
    },
  ])(
    'dormant 중 $name 쓰기는 ENABLED만 켜고 WAKE 처리에서 STABLE이 켜진다',
    ({ enable, release, badWrite }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(DORMANT, DORMANT_COMA);
      rp2040.writeUint32(CTRL, (enable << 12) | FREQ_RANGE_1_15MHZ);
      expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
      expect(readStable(rp2040)).toEqual(0);

      rp2040.writeUint32(DORMANT, release);
      expect(readBadWrite(rp2040)).toEqual(badWrite);
      expect(readStable(rp2040)).toEqual(1);
    },
  );

  it('dormant 중 DISABLE 쓰기는 ENABLED를 끄고 dormant를 유지하며 WAKE에서도 STABLE이 켜지지 않는다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_1_15MHZ);
    expect(readEnabled(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(0);

    // DISABLE이 dormant를 풀었다면 이 쓰기가 STABLE을 켠다.
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(0);

    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(1);
  });

  it('잘못된 FREQ_RANGE와 DISABLE을 함께 쓰면 BADWRITE를 켜고 발진기를 끄며 FREQ_RANGE는 이전 값을 유지한다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | 0xaa4);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(readEnabled(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(0);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_DISABLE | FREQ_RANGE_1_15MHZ);
  });

  // 원문에 없는 가정이다. 실물에서 첫 쓰기의 ENABLE 0이 BADWRITE를 켜는지 확인하지 못했다.
  it('Pico SDK 순서는 첫 쓰기의 ENABLE 0이 BADWRITE를 켜고, 마치면 enabled·stable·FREQ_RANGE 0xaa0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, FREQ_RANGE_1_15MHZ);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    clearBadWrite(rp2040);
    rp2040.writeUint32(CTRL | ATOMIC_SET, CTRL_ENABLE_ENABLE);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
  });
});

describe('RPXOSC: DORMANT', () => {
  it('리셋 직후 DORMANT 읽기 값은 WAKE이고 dormant 상태가 아니다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
    // dormant 상태가 아니면 ENABLE 쓰기가 STABLE을 켠다.
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(readStable(rp2040)).toEqual(1);
  });

  it.each([
    { hex: '0x00000000', value: 0 },
    { hex: '0x636f6d60', value: DORMANT_COMA - 1 },
    { hex: '0x77616b66', value: DORMANT_WAKE + 1 },
  ])('DORMANT $hex 쓰기는 BADWRITE를 켜고 WAKE를 선택한다', ({ value }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, value);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
  });

  it('dormant 중 잘못된 값을 쓰면 WAKE처럼 dormant가 풀리고 STABLE이 돌아온다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(readStable(rp2040)).toEqual(0);
    rp2040.writeUint32(DORMANT, 0);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(readStable(rp2040)).toEqual(1);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
  });

  it('발진기가 꺼진 상태에서 잘못된 DORMANT를 쓰면 BADWRITE만 켜고 STABLE은 켜지지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, 0);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(readStable(rp2040)).toEqual(0);
    expect(readEnabled(rp2040)).toEqual(0);
  });

  it('유효한 DORMANT 쓰기는 BADWRITE를 켜지 않고 STABLE 전이를 유지한다', () => {
    const rp2040 = setupValidCtrl();
    expect(readStable(rp2040)).toEqual(1);

    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(0);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_COMA);

    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(1);
  });

  it('원자적 SET 쓰기로 coma 위에 0을 쓰면 합친 값이 coma라 BADWRITE가 켜지지 않고 dormant가 유지된다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(DORMANT | ATOMIC_SET, 0);
    expect(readBadWrite(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(0);
  });

  it('원자적 SET 쓰기로 coma 위에 wake를 쓰면 합친 값이 잘못돼 BADWRITE가 켜지고 WAKE가 선택된다', () => {
    const rp2040 = setupValidCtrl();
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(DORMANT | ATOMIC_SET, DORMANT_WAKE);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(1);
  });
});

// ClockSource 계약: running은 ENABLE이고 STABLE이며 dormant가 아닐 때만 true다.
describe('RPXOSC: 클록 소스', () => {
  const source = (rp2040: RP2040) => rp2040.clocks.source('xosc');

  it('리셋 직후에는 꺼져 있어 running이 false다', () => {
    expect(source(new RP2040(new MockClock())).running).toEqual(false);
  });

  it('ENABLE을 쓰면 running이 true이고 DISABLE을 쓰면 false다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(source(rp2040).running).toEqual(true);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_1_15MHZ);
    expect(source(rp2040).running).toEqual(false);
  });

  it('dormant에 들어가면 running이 false이고 깨우면 true다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(source(rp2040).running).toEqual(false);
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(source(rp2040).running).toEqual(true);
  });

  it('frequency는 xoscFreq이고 running이 false여도 값을 낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(source(rp2040).frequency).toEqual(12_000_000);
    rp2040.xoscFreq = 16_000_000;
    expect(source(rp2040).frequency).toEqual(16_000_000);
  });

  it('running이 바뀔 때와 xoscFreq가 바뀔 때만 onChange로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const listener = vi.fn();
    source(rp2040).onChange(listener);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(listener).toHaveBeenCalledTimes(1);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(listener).toHaveBeenCalledTimes(1);
    rp2040.xoscFreq = 16_000_000;
    expect(listener).toHaveBeenCalledTimes(2);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('RPXOSC: CTRL 예약 비트', () => {
  it('[31:24]는 예약이라 저장하지 않고 0으로 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, 0xff000000 | CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
  });
});

describe('RPXOSC: STATUS가 bit 31을 켜도 부호 없는 값으로 읽는다', () => {
  it('ENABLE을 쓰면 STABLE(bit 31)과 ENABLED를 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(rp2040.readUint32(STATUS)).toBe(0x80001000);
  });

  it('잘못된 쓰기로 BADWRITE가 서도 STABLE과 함께 부호 없이 읽는다', () => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_1_15MHZ);
    expect(rp2040.readUint32(STATUS)).toBe(0x81001000);
  });
});
