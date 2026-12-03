import { s32, u32 } from './utils/bit.js';

/** SIO 안에서 나눗셈기 블록은 0x60부터 0x78(`DIV_CSR`)까지다(§2.3.1.12). */
export const DIVIDER_BLOCK_SIZE = 0x1c;
const UDIVIDEND = 0x00;
const UDIVISOR = 0x04;
const SDIVIDEND = 0x08;
const SDIVISOR = 0x0c;
const QUOTIENT = 0x10;
const REMAINDER = 0x14;
const CSR = 0x18;

/** 계산 하나가 끝날 때까지 걸리는 사이클 수(§2.3.1.5). */
const DIVIDE_CYCLES = 8;

/**
 * SIO 나눗셈기 하나(§2.3.1.5). 코어마다 하나씩 있다.
 * 레지스터는 `read`·`write`의 블록 상대 오프셋으로만 접근한다.
 */
export class HardwareDivider {
  private dividend = 0;
  private divisor = 0;
  private quotient = 0;
  private remainder = 0;
  // 리셋값(표 47): READY=1, DIRTY=0
  private csr = 0b01;

  /** `consumeCycles`는 계산 하나마다 이 나눗셈기를 가진 코어에 사이클을 더한다. */
  constructor(private readonly consumeCycles: (cycles: number) => void) {}

  /** 블록 상대 오프셋의 레지스터를 읽는다. 없는 오프셋이면 `undefined`를 돌려준다. */
  read(offset: number): number | undefined {
    switch (offset) {
      case UDIVIDEND:
      case SDIVIDEND:
        return this.dividend;
      case UDIVISOR:
      case SDIVISOR:
        return this.divisor;
      case QUOTIENT:
        this.csr &= ~0b10;
        return this.quotient;
      case REMAINDER:
        return this.remainder;
      case CSR:
        return this.csr;
    }
    return undefined;
  }

  /** 블록 상대 오프셋의 레지스터에 쓴다. 쓸 수 없는 오프셋(`CSR`)이면 `false`를 돌려준다. */
  write(offset: number, input: number): boolean {
    // 버스가 넘기는 값은 부호가 섞일 수 있어 레지스터 폭인 부호 없는 32비트로 맞춘다
    const value = u32(input);
    switch (offset) {
      case UDIVIDEND:
        this.dividend = value;
        this.divide(false);
        return true;
      case SDIVIDEND:
        this.dividend = value;
        this.divide(true);
        return true;
      case UDIVISOR:
        this.divisor = value;
        this.divide(false);
        return true;
      case SDIVISOR:
        this.divisor = value;
        this.divide(true);
        return true;
      case QUOTIENT:
        this.quotient = value;
        this.csr = 0b11;
        return true;
      case REMAINDER:
        this.remainder = value;
        this.csr = 0b11;
        return true;
    }
    return false;
  }

  private divide(signed: boolean) {
    if (this.divisor == 0) {
      // 0 나누기는 표 45의 부호 규칙(두 수의 부호가 다르면 몫이 음수)을 따르지 않는다.
      // 이 규칙은 기존 실물 테스트값(3000 ÷ 0 = -1, -3000 ÷ 0 = 1)과 맞지 않는다.
      // §2.3.1.5는 0 나누기 결과를 적지 않아, 실물 테스트값에 맞는 모델을 쓴다.
      // 크기로 부호 없는 나눗셈을 하면 몫이 0xffffffff이고 나머지는 나뉘는 수다.
      // 부호 있는 나눗셈은 나뉘는 수가 음수일 때만 몫의 부호를 뒤집는다.
      // 나누는 수 0은 양수로 본다.
      // 부호 있는 0 ÷ 0 = -1은 실물 근거가 없는 모델 값이다.
      // CPU가 쓴 값은 u32로 저장되어 있다. 부호는 나뉘는 수를 s32로 해석해 정한다.
      const flipSign = signed && s32(this.dividend) < 0;
      this.quotient = flipSign ? u32(-0xffffffff) : 0xffffffff;
      this.remainder = this.dividend;
    } else if (signed) {
      // 몫은 0 쪽으로 버리고 나머지는 나뉘는 수의 부호를 따른다(표 46).
      // 0x80000000 ÷ -1처럼 몫이 넘치면 u32로 감겨 0x80000000이 된다.
      const dividend = s32(this.dividend);
      const divisor = s32(this.divisor);
      const magnitude = Math.abs(dividend);
      const divisorMagnitude = Math.abs(divisor);
      const remainder = magnitude % divisorMagnitude;
      const quotient = (magnitude - remainder) / divisorMagnitude;
      this.quotient = u32(dividend < 0 !== divisor < 0 ? -quotient : quotient);
      this.remainder = u32(dividend < 0 ? -remainder : remainder);
    } else {
      const remainder = this.dividend % this.divisor;
      this.quotient = (this.dividend - remainder) / this.divisor;
      this.remainder = remainder;
    }
    this.csr = 0b11;
    this.consumeCycles(DIVIDE_CYCLES);
  }
}
