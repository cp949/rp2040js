import { describe, expect, it } from 'vitest';
import { HardwareDivider } from './hardware-divider.js';

// SIO 나눗셈기 블록 안의 상대 오프셋(§2.3.1.12)
const UDIVIDEND = 0x00;
const UDIVISOR = 0x04;
const SDIVIDEND = 0x08;
const SDIVISOR = 0x0c;
const QUOTIENT = 0x10;
const REMAINDER = 0x14;
const CSR = 0x18;

const CSR_READY = 0b01;
const CSR_DIRTY = 0b10;

function createDivider() {
  const consumed: number[] = [];
  const divider = new HardwareDivider((cycles) => consumed.push(cycles));
  return { divider, consumed };
}

function read(divider: HardwareDivider, offset: number) {
  const value = divider.read(offset);
  if (value === undefined) {
    throw new Error(`읽을 수 없는 오프셋: 0x${offset.toString(16)}`);
  }
  return value;
}

/** 나뉘는 수와 나누는 수를 순서대로 쓰고 몫과 나머지를 부호 없는 값으로 읽는다. */
function divide(divider: HardwareDivider, signed: boolean, dividend: number, divisor: number) {
  divider.write(signed ? SDIVIDEND : UDIVIDEND, dividend >>> 0);
  divider.write(signed ? SDIVISOR : UDIVISOR, divisor >>> 0);
  return { remainder: read(divider, REMAINDER) >>> 0, quotient: read(divider, QUOTIENT) >>> 0 };
}

describe('HardwareDivider 연산(§2.3.1.5)', () => {
  it('부호 없는 123456 / 321은 몫 384 나머지 192다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 123456, 321)).toEqual({ quotient: 384, remainder: 192 });
  });

  it('부호 있는 123456 / -321은 몫 -384 나머지 192다', () => {
    const { divider } = createDivider();
    const { quotient, remainder } = divide(divider, true, 123456, -321);

    expect([quotient | 0, remainder | 0]).toEqual([-384, 192]);
  });

  it('부호 있는 -3000 / 2는 몫 -1500 나머지 0이다', () => {
    const { divider } = createDivider();
    const { quotient, remainder } = divide(divider, true, -3000, 2);

    expect([quotient | 0, remainder | 0]).toEqual([-1500, 0]);
  });

  it('부호 있는 0x80000000 / 2는 몫 0xc0000000이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, 0x80000000, 2)).toEqual({ quotient: 0xc0000000, remainder: 0 });
  });

  it('부호 없는 0x80000000 / 2는 몫 0x40000000이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 0x80000000, 2)).toEqual({ quotient: 0x40000000, remainder: 0 });
  });

  it('나뉘는 수와 나누는 수의 쓰기가 서로 다른 별칭이어도 같은 값을 읽는다', () => {
    const { divider } = createDivider();
    divider.write(SDIVIDEND, 77);
    divider.write(UDIVISOR, 5);

    expect(read(divider, UDIVIDEND)).toBe(77);
    expect(read(divider, SDIVISOR)).toBe(5);
  });

  it('나누는 수만 다시 쓰면 직전 나뉘는 수로 새 계산을 시작한다', () => {
    const { divider } = createDivider();
    divide(divider, false, 99, 7);
    divider.write(UDIVISOR, 9);

    expect(read(divider, QUOTIENT)).toBe(11);
    expect(read(divider, REMAINDER)).toBe(0);
  });
});

describe('HardwareDivider CSR와 사이클(§2.3.1.5, 표 47)', () => {
  it('리셋 직후 CSR는 READY만 1이다', () => {
    const { divider } = createDivider();

    expect(read(divider, CSR)).toBe(CSR_READY);
  });

  it('연산자를 쓰면 READY·DIRTY가 서고 몫을 읽으면 DIRTY가 지워진다', () => {
    const { divider } = createDivider();
    divider.write(UDIVIDEND, 10);
    divider.write(UDIVISOR, 3);

    expect(read(divider, CSR)).toBe(CSR_READY | CSR_DIRTY);
    read(divider, REMAINDER);
    expect(read(divider, CSR)).toBe(CSR_READY | CSR_DIRTY);
    read(divider, QUOTIENT);
    expect(read(divider, CSR)).toBe(CSR_READY);
  });

  it('결과 레지스터에 쓰면 READY·DIRTY가 선다', () => {
    const { divider } = createDivider();
    divider.write(QUOTIENT, 5);
    expect(read(divider, CSR)).toBe(CSR_READY | CSR_DIRTY);
    read(divider, QUOTIENT);
    divider.write(REMAINDER, 1);

    expect(read(divider, CSR)).toBe(CSR_READY | CSR_DIRTY);
    expect(read(divider, REMAINDER)).toBe(1);
  });

  it('연산자 쓰기마다 8사이클을 소모하고 결과 쓰기는 소모하지 않는다', () => {
    const { divider, consumed } = createDivider();
    divider.write(UDIVIDEND, 10);
    divider.write(UDIVISOR, 3);
    divider.write(QUOTIENT, 1);
    divider.write(REMAINDER, 1);

    expect(consumed).toEqual([8, 8]);
  });

  it('CSR는 읽기 전용이고 없는 오프셋은 읽을 수 없다', () => {
    const { divider } = createDivider();

    expect(divider.write(CSR, 0)).toBe(false);
    expect(divider.read(0x1c)).toBeUndefined();
  });
});
