// ROSC 레지스터를 RP2040 버스로 확인한다. 공개 API만 쓴다.
// 레지스터는 데이터시트 표 265(목록), 표 266(CTRL), 표 269(DORMANT), 표 270(DIV), 표 272(STATUS)를 따른다.
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const ROSC_BASE = 0x40060000;
const CTRL = ROSC_BASE + 0x00;
const FREQA = ROSC_BASE + 0x04;
const FREQB = ROSC_BASE + 0x08;
const DORMANT = ROSC_BASE + 0x0c;
const DIV = ROSC_BASE + 0x10;
const STATUS = ROSC_BASE + 0x18;

const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const STATUS_BADWRITE = 1 << 24;
const STATUS_ENABLED = 1 << 12;
const STATUS_STABLE_SHIFT = 31;

// CTRL.ENABLE는 [23:12]다(표 266).
const CTRL_ENABLE_DISABLE = 0xd1e << 12;
const CTRL_ENABLE_ENABLE = 0xfab << 12;

// FREQ_RANGE는 [11:0]이다. 리셋값은 0xaa0이다(표 266).
const FREQ_RANGE_RESET = 0xaa0;

const DORMANT_COMA = 0x636f6d61;
const DORMANT_WAKE = 0x77616b65;

function readStable(rp2040: RP2040) {
  return rp2040.readUint32(STATUS) >>> STATUS_STABLE_SHIFT;
}

function readEnabled(rp2040: RP2040) {
  return rp2040.readUint32(STATUS) & STATUS_ENABLED;
}

function readBadWrite(rp2040: RP2040) {
  return rp2040.readUint32(STATUS) & STATUS_BADWRITE;
}

describe('RPROSC: 리셋 상태', () => {
  it('칩은 ROSC로 시작하므로 리셋 직후 발진 중이다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it('CTRL은 FREQ_RANGE 리셋값과 발진 중인 ENABLE을, DORMANT는 WAKE를 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | FREQ_RANGE_RESET);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
  });
});

describe('RPROSC: CTRL.ENABLE', () => {
  it('DISABLE을 쓰면 ENABLED와 STABLE이 꺼지고 ENABLE을 쓰면 다시 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    expect(readEnabled(rp2040)).toEqual(0);
    expect(readStable(rp2040)).toEqual(0);
    expect(readBadWrite(rp2040)).toEqual(0);

    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it.each([
    { name: '0', enable: 0x000 },
    { name: '0x123', enable: 0x123 },
    { name: '0xfac', enable: 0xfac },
  ])('잘못된 ENABLE 값($name)은 발진기를 켜고 BADWRITE를 켠다', ({ enable }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    rp2040.writeUint32(CTRL, (enable << 12) | FREQ_RANGE_RESET);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(1);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
  });

  it('FREQ_RANGE는 값을 검증하지 않고 쓴 값을 저장한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | 0xfa7);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE | 0xfa7);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE);
    expect(rp2040.readUint32(CTRL)).toEqual(CTRL_ENABLE_ENABLE);
    expect(readBadWrite(rp2040)).toEqual(0);
  });
});

describe('RPROSC: DORMANT', () => {
  it('coma를 쓰면 STABLE이 꺼지고 ENABLED는 유지되며 DORMANT는 coma를 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(readStable(rp2040)).toEqual(0);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_COMA);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it('wake를 쓰면 발진 중인 ROSC의 STABLE이 켜지고 DORMANT는 WAKE를 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(1);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it.each([
    { name: '0', value: 0 },
    { name: 'coma보다 1 큰 값', value: DORMANT_COMA + 1 },
    { name: 'wake보다 1 큰 값', value: DORMANT_WAKE + 1 },
  ])('잘못된 값($name)을 쓰면 WAKE를 선택하고 BADWRITE를 켠다', ({ value }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(DORMANT, value);
    expect(rp2040.readUint32(DORMANT)).toEqual(DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(1);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
  });

  it('발진기가 꺼진 상태에서 wake를 써도 STABLE은 켜지지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(0);
  });

  it('dormant 중 ENABLE을 쓰면 ENABLED만 켜고 wake에서 STABLE이 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_RESET);
    expect(readEnabled(rp2040)).toEqual(STATUS_ENABLED);
    expect(readStable(rp2040)).toEqual(0);
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(readStable(rp2040)).toEqual(1);
  });
});

describe('RPROSC: STATUS.BADWRITE', () => {
  function setupBadWrite() {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, 0x123 << 12);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    return rp2040;
  }

  it('BADWRITE에 1을 쓰면 지워지고 다른 비트를 쓰면 지워지지 않는다', () => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS, STATUS_ENABLED);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
    rp2040.writeUint32(STATUS, STATUS_BADWRITE);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
  ])('원자적 $alias 쓰기로 BADWRITE에 1을 쓰면 BADWRITE가 지워진다', ({ bits }) => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS | bits, STATUS_BADWRITE);
    expect(readBadWrite(rp2040)).toEqual(0);
  });

  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
    { alias: 'CLR', bits: ATOMIC_CLEAR },
  ])('원자적 $alias 쓰기로 BADWRITE가 아닌 비트만 써도 BADWRITE는 지워지지 않는다', ({ bits }) => {
    const rp2040 = setupBadWrite();
    rp2040.writeUint32(STATUS | bits, STATUS_ENABLED);
    expect(readBadWrite(rp2040)).toEqual(STATUS_BADWRITE);
  });
});

describe('RPROSC: FREQA·FREQB·DIV', () => {
  it('쓴 값을 저장해 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FREQA, 0x96960777);
    rp2040.writeUint32(FREQB, 0x96960555);
    rp2040.writeUint32(DIV, 0xaa0 + 4);
    // bit 31이 켜진 값은 JS에서 음수로 읽히므로 부호 없는 값으로 바꿔 비교한다.
    expect(rp2040.readUint32(FREQA) >>> 0).toEqual(0x96960777);
    expect(rp2040.readUint32(FREQB) >>> 0).toEqual(0x96960555);
    expect(rp2040.readUint32(DIV)).toEqual(0xaa4);
  });

  it('예약 비트는 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FREQA, 0xffffffff);
    rp2040.writeUint32(FREQB, 0xffffffff);
    rp2040.writeUint32(DIV, 0xffffffff);
    rp2040.writeUint32(CTRL, 0xffffffff);
    expect(rp2040.readUint32(FREQA) >>> 0).toEqual(0xffff7777);
    expect(rp2040.readUint32(FREQB) >>> 0).toEqual(0xffff7777);
    expect(rp2040.readUint32(DIV)).toEqual(0xfff);
    expect(rp2040.readUint32(CTRL)).toEqual(0xffffff);
  });

  it('DIV의 리셋값은 0xaa0 + 16이다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(DIV)).toEqual(0xab0);
  });
});

describe('RPROSC: SDK 호출 순서', () => {
  // SDK rosc.c의 rosc_disable, rosc_restart가 쓰고 읽는 순서를 따른다. rosc_set_dormant는 DORMANT 테스트가 본다.
  it('rosc_disable과 rosc_restart의 STABLE 폴링이 끝나고 BADWRITE는 켜지지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    // rosc_disable: ctrl의 ENABLE만 DISABLE로 바꿔 쓴다.
    const tmp = (rp2040.readUint32(CTRL) & ~(0xfff << 12)) | CTRL_ENABLE_DISABLE;
    rp2040.writeUint32(CTRL, tmp);
    expect(readStable(rp2040)).toEqual(0);
    // rosc_restart: ctrl에 ENABLE만 쓴다. FREQ_RANGE는 0이다.
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE);
    expect(readStable(rp2040)).toEqual(1);
    expect(readBadWrite(rp2040)).toEqual(0);
  });
});

// ClockSource 계약: running은 ENABLE이고 STABLE이며 dormant가 아닐 때만 true다.
describe('RPROSC: 클록 소스', () => {
  const source = (rp2040: RP2040) => rp2040.clocks.source('rosc');

  it('리셋 직후에는 발진 중이라 running이 true다', () => {
    expect(source(new RP2040(new MockClock())).running).toEqual(true);
  });

  it('DISABLE을 쓰면 running이 false이고 ENABLE을 쓰면 true다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    expect(source(rp2040).running).toEqual(false);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_RESET);
    expect(source(rp2040).running).toEqual(true);
  });

  it('dormant에 들어가면 running이 false이고 깨우면 true다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    expect(source(rp2040).running).toEqual(false);
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(source(rp2040).running).toEqual(true);
  });

  it('frequency는 roscFreq이고 running이 false여도 값을 낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    expect(source(rp2040).frequency).toEqual(6_500_000);
    rp2040.roscFreq = 7_000_000;
    expect(source(rp2040).frequency).toEqual(7_000_000);
  });

  it('running이 바뀔 때와 roscFreq가 바뀔 때만 onChange로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const listener = vi.fn();
    source(rp2040).onChange(listener);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_RESET);
    expect(listener).toHaveBeenCalledTimes(0);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    expect(listener).toHaveBeenCalledTimes(1);
    rp2040.roscFreq = 7_000_000;
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

// 표 270: DIV = 0xaa0 + div. div=0은 32분주, 1~31은 그대로, 그 밖의 값은 31이다. 리셋은 div=16이다.
describe('RPROSC: DIV가 출력 주파수에 주는 효과', () => {
  const DIV_BASE = 0xaa0;
  const MHz = 1_000_000;

  it.each([
    { name: 'div=16(리셋값)', value: DIV_BASE + 16, hz: 6.5 * MHz },
    { name: 'div=1', value: DIV_BASE + 1, hz: 104 * MHz },
    { name: 'div=8', value: DIV_BASE + 8, hz: 13 * MHz },
    { name: 'div=31(마지막 유효값)', value: DIV_BASE + 31, hz: (6.5 * MHz * 16) / 31 },
    { name: 'div=0은 32분주', value: DIV_BASE + 0, hz: 3.25 * MHz },
    { name: '0xaa0+32(첫 무효값)은 div=31', value: DIV_BASE + 32, hz: (6.5 * MHz * 16) / 31 },
    { name: '0xaa0보다 작은 값은 div=31', value: DIV_BASE - 1, hz: (6.5 * MHz * 16) / 31 },
    { name: '0은 div=31', value: 0, hz: (6.5 * MHz * 16) / 31 },
  ])('$name: frequency는 $hz Hz다', ({ value, hz }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DIV, value);
    expect(rp2040.clocks.source('rosc').frequency).toBeCloseTo(hz, 3);
  });

  it('DIV를 바꿔도 roscFreq는 div=16일 때의 주파수 그대로다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    expect(rp2040.roscFreq).toEqual(6.5 * MHz);
  });

  it('roscFreq를 바꾸면 현재 DIV를 반영한 주파수를 낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    rp2040.roscFreq = 7 * MHz;
    expect(rp2040.clocks.source('rosc').frequency).toEqual(14 * MHz);
  });

  it('DIV를 쓰면 ROSC에서 오는 clk_ref가 따라가고 onChange("ref")로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const seen: Array<[number, number]> = [];
    rp2040.clocks.onChange('ref', (hz, oldHz) => seen.push([hz, oldHz]));
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    expect(seen).toEqual([[13 * MHz, 6.5 * MHz]]);
    expect(rp2040.clocks.frequency('ref')).toEqual(13 * MHz);
  });

  it('같은 DIV를 다시 쓰면 알리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    const listener = vi.fn();
    rp2040.clocks.onChange('ref', listener);
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    expect(listener).not.toHaveBeenCalled();
  });

  it('DIV로 주파수가 바뀌면 소스 onChange로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const listener = vi.fn();
    rp2040.clocks.source('rosc').onChange(listener);
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('칩 리셋은 DIV와 clk_ref를 리셋값으로 되돌린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(DIV, DIV_BASE + 8);
    rp2040.reset();
    expect(rp2040.readUint32(DIV)).toEqual(0xab0);
    expect(rp2040.clocks.source('rosc').frequency).toEqual(6.5 * MHz);
    expect(rp2040.clocks.frequency('ref')).toEqual(6.5 * MHz);
  });
});

// 표 273: RANDOMBIT[0]만 읽는다(RO). 리셋값은 0x1이다.
describe('RPROSC: RANDOMBIT', () => {
  const RANDOMBIT = ROSC_BASE + 0x1c;

  function readBits(rp2040: RP2040, count: number) {
    return Array.from({ length: count }, () => rp2040.readUint32(RANDOMBIT));
  }

  it('bit 0만 쓰고 나머지 비트는 0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (const value of readBits(rp2040, 64)) {
      expect(value & ~1).toEqual(0);
    }
  });

  it('첫 읽기는 표 273의 리셋값 1이다', () => {
    expect(new RP2040(new MockClock()).readUint32(RANDOMBIT)).toEqual(1);
  });

  it('값이 0과 1을 모두 낸다', () => {
    const bits = readBits(new RP2040(new MockClock()), 64);
    expect(bits).toContain(0);
    expect(bits).toContain(1);
  });

  it('칩이 달라도 같은 순서로 읽는다(고정 시드)', () => {
    expect(readBits(new RP2040(new MockClock()), 64)).toEqual(
      readBits(new RP2040(new MockClock()), 64),
    );
  });

  it('칩 리셋은 순서를 시드로 되돌린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const first = readBits(rp2040, 64);
    rp2040.reset();
    expect(readBits(rp2040, 64)).toEqual(first);
  });

  it('쓰기는 무시하고 원자적 별칭 쓰기도 순서를 바꾸지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const expected = readBits(new RP2040(new MockClock()), 8);
    rp2040.writeUint32(RANDOMBIT, 0);
    rp2040.writeUint32(RANDOMBIT | ATOMIC_SET, 1);
    rp2040.writeUint32(RANDOMBIT | ATOMIC_XOR, 1);
    expect(readBits(rp2040, 8)).toEqual(expected);
  });

  it('MicroPython os.urandom처럼 8비트씩 모은 바이트가 모두 같지 않다', () => {
    const rp2040 = new RP2040(new MockClock());
    const bytes = Array.from({ length: 8 }, () => {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        byte = (byte << 1) | rp2040.readUint32(RANDOMBIT);
      }
      return byte;
    });
    expect(new Set(bytes).size).toBeGreaterThan(1);
  });
});

// 표 274: COUNT는 ROSC 주파수로 0까지 세고 멈추는 감소 카운터다. 0이 아닌 값을 쓰면 시작한다.
// 기본 주파수는 6.5 MHz(DIV 리셋값 16)라 1 µs에 6.5번 센다.
describe('RPROSC: COUNT', () => {
  const COUNT = ROSC_BASE + 0x20;

  function create() {
    const clock = new MockClock();
    return { clock, rp2040: new RP2040(clock) };
  }

  it('쓴 값을 바로 읽고 시간이 지나면 ROSC 주파수로 줄어든다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 100);
    expect(rp2040.readUint32(COUNT)).toBe(100);
    clock.advance(5); // 32.5번 센 뒤: 정수로 32번 줄었다
    expect(rp2040.readUint32(COUNT)).toBe(68);
  });

  it('0에 이르면 멈추고 그대로 0이다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 100);
    clock.advance(16); // 104번 센 시간이라 100을 넘었다
    expect(rp2040.readUint32(COUNT)).toBe(0);
    clock.advance(1000);
    expect(rp2040.readUint32(COUNT)).toBe(0);
  });

  it('0을 쓰면 멈추고, 다시 0이 아닌 값을 쓰면 그 값에서 새로 센다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 200);
    clock.advance(10);
    rp2040.writeUint32(COUNT, 0);
    expect(rp2040.readUint32(COUNT)).toBe(0);
    rp2040.writeUint32(COUNT, 50);
    expect(rp2040.readUint32(COUNT)).toBe(50);
    clock.advance(2); // 13번 센 뒤
    expect(rp2040.readUint32(COUNT)).toBe(37);
  });

  it('쓰기는 하위 8비트만 쓴다', () => {
    const { rp2040 } = create();
    rp2040.writeUint32(COUNT, 0x1ff);
    expect(rp2040.readUint32(COUNT)).toBe(0xff);
  });

  it('DIV를 바꾸면 그때까지는 이전 주파수로, 그 뒤는 새 주파수로 센다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 0xff);
    clock.advance(10); // 6.5 MHz로 65번
    rp2040.writeUint32(DIV, 0xaa0 + 8); // 분주비 8: 주파수는 13 MHz
    clock.advance(5); // 13 MHz로 65번
    expect(rp2040.readUint32(COUNT)).toBe(0xff - 65 - 65);
  });

  it('기준 주파수(roscFreq)를 바꿔도 바꾸기 전 구간은 이전 주파수로 센다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 200);
    clock.advance(10); // 6.5 MHz로 65번
    rp2040.roscFreq = 13e6;
    clock.advance(5); // 13 MHz로 65번
    expect(rp2040.readUint32(COUNT)).toBe(70);
  });

  it('주파수가 나누어떨어지지 않아도 정수 경계의 읽기 값이 한 칸 늦지 않는다', () => {
    const { clock, rp2040 } = create();
    // 분주비 12: 15 µs에 정확히 130번이다. 부동소수 계산은 129.99999999999997이다.
    rp2040.writeUint32(DIV, 0xaa0 + 12);
    rp2040.writeUint32(COUNT, 255);
    clock.advance(15);
    expect(rp2040.readUint32(COUNT)).toBe(125);
  });

  it('ROSC가 꺼져 있는 동안은 세지 않는다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 200);
    clock.advance(10); // 65번
    rp2040.writeUint32(CTRL, CTRL_ENABLE_DISABLE | FREQ_RANGE_RESET);
    clock.advance(1000);
    expect(rp2040.readUint32(COUNT)).toBe(135);
    rp2040.writeUint32(CTRL, CTRL_ENABLE_ENABLE | FREQ_RANGE_RESET);
    clock.advance(2); // 13번
    expect(rp2040.readUint32(COUNT)).toBe(122);
  });

  it('dormant로 멈춘 동안은 세지 않고 깨어난 뒤부터 다시 센다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 200);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    clock.advance(1000);
    // 외부 깨움(GPIO 등)이 없어도 ROSC에 wake를 직접 쓴다.
    rp2040.writeUint32(DORMANT, DORMANT_WAKE);
    expect(rp2040.readUint32(COUNT)).toBe(200);
    clock.advance(2); // 13번
    expect(rp2040.readUint32(COUNT)).toBe(187);
  });

  it('칩 dormant에서 GPIO로 깨어나면 멈춘 동안은 세지 않고 그 시점부터 센다', () => {
    const { clock, rp2040 } = create();
    // clk_sys 근원이 ROSC인 리셋 직후 상태에서 GPIO10 EDGE_HIGH를 dormant_wake에 켠다(표 315).
    rp2040.writeUint32(0x40014000 + 0x164, 1 << (8 + 3));
    rp2040.writeUint32(COUNT, 200);
    rp2040.writeUint32(DORMANT, DORMANT_COMA);
    clock.advance(1000);
    rp2040.gpio[10].setInputValue(true);
    expect(rp2040.readUint32(COUNT)).toBe(200);
    clock.advance(2); // 13번
    expect(rp2040.readUint32(COUNT)).toBe(187);
  });

  it('칩 리셋은 0으로 되돌린다', () => {
    const { clock, rp2040 } = create();
    rp2040.writeUint32(COUNT, 200);
    rp2040.reset();
    clock.advance(1);
    expect(rp2040.readUint32(COUNT)).toBe(0);
  });
});

describe('RPROSC: 비트 31이 서도 부호 없는 값으로 읽는다', () => {
  it('리셋 직후 STATUS는 STABLE(bit 31)과 ENABLED를 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(STATUS)).toBe(0x80001000);
  });

  it('FREQA와 FREQB는 PASSWD가 bit 31을 포함해도 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FREQA, 0x96967777);
    rp2040.writeUint32(FREQB, 0x96967777);
    expect(rp2040.readUint32(FREQA)).toBe(0x96967777);
    expect(rp2040.readUint32(FREQB)).toBe(0x96967777);
  });
});
