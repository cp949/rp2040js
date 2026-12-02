import { describe, expect, it } from 'vitest';
import { HardwareDivider } from './hardware-divider.js';
import { u32 } from './utils/bit.js';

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

/** 나뉘는 수와 나누는 수를 순서대로 쓰고 몫과 나머지를 레지스터 값 그대로 읽는다. */
function divide(divider: HardwareDivider, signed: boolean, dividend: number, divisor: number) {
  divider.write(signed ? SDIVIDEND : UDIVIDEND, dividend >>> 0);
  divider.write(signed ? SDIVISOR : UDIVISOR, divisor >>> 0);
  return { remainder: read(divider, REMAINDER), quotient: read(divider, QUOTIENT) };
}

describe('HardwareDivider 연산(§2.3.1.5)', () => {
  it('부호 없는 123456 / 321은 몫 384 나머지 192다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 123456, 321)).toEqual({ quotient: 384, remainder: 192 });
  });

  it('부호 있는 123456 / -321은 몫 -384 나머지 192다', () => {
    const { divider } = createDivider();
    const { quotient, remainder } = divide(divider, true, 123456, -321);

    expect({ quotient, remainder }).toEqual({ quotient: u32(-384), remainder: 192 });
  });

  it('부호 있는 -3000 / 2는 몫 -1500 나머지 0이다', () => {
    const { divider } = createDivider();
    const { quotient, remainder } = divide(divider, true, -3000, 2);

    expect({ quotient, remainder }).toEqual({ quotient: u32(-1500), remainder: 0 });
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

// §2.3.1.5에 0으로 나누기 규칙이 없다. 기존 실물 테스트값과 맞는 모델을 쓴다.
describe('HardwareDivider 0으로 나누기', () => {
  function raw(signed: boolean, dividend: number, divisor: number) {
    const { divider } = createDivider();
    divider.write(signed ? SDIVIDEND : UDIVIDEND, dividend);
    divider.write(signed ? SDIVISOR : UDIVISOR, divisor);
    return { quotient: read(divider, QUOTIENT), remainder: read(divider, REMAINDER) };
  }

  it('부호 없는 123456 / 0은 몫 0xffffffff 나머지 123456이다', () => {
    expect(raw(false, 123456, 0)).toEqual({ quotient: 0xffffffff, remainder: 123456 });
  });

  it('부호 없는 0x80000000 / 0은 나뉘는 수를 양수로 보고 몫 0xffffffff를 낸다', () => {
    expect(raw(false, 0x80000000, 0)).toEqual({ quotient: 0xffffffff, remainder: 0x80000000 });
  });

  it('부호 있는 3000 / 0은 몫 -1 나머지 3000이다', () => {
    expect(raw(true, 3000, 0)).toEqual({ quotient: 0xffffffff, remainder: 3000 });
  });

  it('부호 있는 -3000 / 0은 CPU가 쓴 u32 값에서도 몫 1 나머지 -3000이다', () => {
    expect(raw(true, 0xfffff448, 0)).toEqual({ quotient: 1, remainder: 0xfffff448 });
  });

  it('부호 있는 0 / 0은 두 수를 모두 양수로 보고 몫 -1 나머지 0이다', () => {
    expect(raw(true, 0, 0)).toEqual({ quotient: 0xffffffff, remainder: 0 });
  });

  it('부호 있는 0x80000000 / 0은 나뉘는 수가 음수라 몫 1 나머지 0x80000000이다', () => {
    expect(raw(true, 0x80000000, 0)).toEqual({ quotient: 1, remainder: 0x80000000 });
  });

  it('JS 음수로 쓴 값도 u32로 저장하고 같은 결과를 낸다', () => {
    expect(raw(true, -3000, 0)).toEqual({ quotient: 1, remainder: 0xfffff448 });
  });
});

describe('HardwareDivider 정수 몫', () => {
  it('부호 없는 7 / 2는 몫 3 나머지 1이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 7, 2)).toEqual({ quotient: 3, remainder: 1 });
  });

  it('부호 없는 0xffffffff / 2는 몫 0x7fffffff 나머지 1이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 0xffffffff, 2)).toEqual({ quotient: 0x7fffffff, remainder: 1 });
  });

  it('부호 없는 123456 / 321은 몫 384(소수 아님) 나머지 192다', () => {
    const { divider } = createDivider();

    expect(divide(divider, false, 123456, 321)).toEqual({ quotient: 384, remainder: 192 });
  });

  it('부호 있는 나눗셈의 몫은 0 쪽으로 버리고 나머지는 나뉘는 수의 부호를 따른다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, 7, 2)).toEqual({ quotient: 3, remainder: 1 });
    expect(divide(divider, true, -7, 2)).toEqual({ quotient: u32(-3), remainder: u32(-1) });
    expect(divide(divider, true, 7, -2)).toEqual({ quotient: u32(-3), remainder: 1 });
    expect(divide(divider, true, -7, -2)).toEqual({ quotient: 3, remainder: u32(-1) });
  });

  it('부호 있는 -1 / 2는 몫 0 나머지 -1이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, -1, 2)).toEqual({ quotient: 0, remainder: u32(-1) });
  });

  it('부호 있는 0x80000000 / -1은 몫이 넘쳐 0x80000000으로 감기고 나머지는 0이다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, 0x80000000, -1)).toEqual({ quotient: 0x80000000, remainder: 0 });
  });

  it('부호 있는 0x80000000 / 1과 0x80000000 / 0x80000000을 계산한다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, 0x80000000, 1)).toEqual({ quotient: 0x80000000, remainder: 0 });
    expect(divide(divider, true, 0x80000000, 0x80000000)).toEqual({ quotient: 1, remainder: 0 });
  });

  it('부호 있는 0x7fffffff / -0x80000000은 몫 0 나머지 0x7fffffff다', () => {
    const { divider } = createDivider();

    expect(divide(divider, true, 0x7fffffff, 0x80000000)).toEqual({
      quotient: 0,
      remainder: 0x7fffffff,
    });
  });
});
