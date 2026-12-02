/**
 * SIO 나눗셈기 하나(§2.3.1.5). 코어마다 하나씩 있다.
 * 레지스터는 `read`·`write`의 블록 상대 오프셋으로만 접근한다.
 */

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
  write(offset: number, value: number): boolean {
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
      this.quotient = this.dividend > 0 ? -1 : 1;
      this.remainder = this.dividend;
    } else {
      if (signed) {
        this.quotient = (this.dividend | 0) / (this.divisor | 0);
        this.remainder = (this.dividend | 0) % (this.divisor | 0);
      } else {
        this.quotient = (this.dividend >>> 0) / (this.divisor >>> 0);
        this.remainder = (this.dividend >>> 0) % (this.divisor >>> 0);
      }
    }
    this.csr = 0b11;
    this.consumeCycles(DIVIDE_CYCLES);
  }
}
