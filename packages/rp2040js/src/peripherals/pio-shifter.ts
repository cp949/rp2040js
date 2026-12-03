import type { PioFifoPair } from './pio-fifo.js';

// 상태 머신 하나의 시프트 유닛. ISR·OSR·두 카운트와 IN·OUT·PUSH·PULL·autopush·autopull 규칙을 가진다.
// 규칙은 docs/design/04-pio-timing.md의 "명령 사이클 규칙"에 있다.
// 칩 모델과 상태 머신을 import하지 않고 SHIFTCTRL 값과 FIFO 한 쌍만 받는다.
// 멈춤(wait·waitType)과 PC·딜레이는 상태 머신이 맡는다. 이 module은 멈춰야 하는지만 돌려준다.

// SHIFTCTRL 비트(표 392)
const SHIFTCTRL_AUTOPUSH = 1 << 16;
const SHIFTCTRL_AUTOPULL = 1 << 17;
// 1이면 오른쪽으로 민다. 0이면 왼쪽이다.
const SHIFTCTRL_IN_SHIFTDIR = 1 << 18;
const SHIFTCTRL_OUT_SHIFTDIR = 1 << 19;
const SHIFTCTRL_PUSH_THRESH_SHIFT = 20;
const SHIFTCTRL_PULL_THRESH_SHIFT = 25;
const SHIFTCTRL_THRESH_MASK = 0x1f;

/** `PioShifter`가 상태 머신 대신 받는 SHIFTCTRL 조회와 FIFO */
export interface PioShifterOptions {
  /** 지금의 SHIFTCTRL 값. 방향·임계값·autopush·autopull을 매번 여기서 읽는다. */
  shiftCtrl: () => number;

  /** PUSH·autopush가 넣고 PULL·autopull이 꺼내는 TX·RX FIFO 한 쌍 */
  fifos: PioFifoPair;
}

/** 상태 머신 하나의 ISR·OSR·카운트와 시프트·PUSH·PULL·autopush·autopull 규칙 */
export class PioShifter {
  /** 입력 시프트 레지스터 */
  isr = 0;
  /** ISR에 들어간 비트 수. 0에서 32까지다. */
  isrCount = 0;
  /** 출력 시프트 레지스터 */
  osr = 0;
  /** OSR에서 밀어낸 비트 수. 32이면 더 밀어낼 비트가 없다(§3.5.4). */
  osrCount = 32;

  private readonly options: PioShifterOptions;

  constructor(options: PioShifterOptions) {
    this.options = options;
  }

  /**
   * 리셋과 SM_RESTART의 상태로 돌린다. ISR과 두 카운트만 되돌리고 OSR 값은 그대로 둔다(표 390).
   * 리셋은 이어서 `osr`을 0으로 쓴다.
   */
  restart() {
    this.isr = 0;
    this.isrCount = 0;
    this.osrCount = 32;
  }

  private get pushThreshold() {
    return (this.options.shiftCtrl() >> SHIFTCTRL_PUSH_THRESH_SHIFT) & SHIFTCTRL_THRESH_MASK || 32;
  }

  private get pullThreshold() {
    return (this.options.shiftCtrl() >> SHIFTCTRL_PULL_THRESH_SHIFT) & SHIFTCTRL_THRESH_MASK || 32;
  }

  /** OSR 카운트가 PULL_THRESH 이상이라 비어 있다고 본다. JMP !OSRE가 이 값을 반대로 읽는다. */
  get osrEmpty() {
    return this.osrCount >= this.pullThreshold;
  }

  /** autopull이 켜져 있고 OSR이 비어 TX FIFO 데이터를 기다린다(§3.5.4.2). */
  get autopullPending() {
    return !!(this.options.shiftCtrl() & SHIFTCTRL_AUTOPULL) && this.osrEmpty;
  }

  /**
   * IN. `source` 값의 아래 `bitCount`비트를 ISR로 민다. `bitCount` 0은 32비트다.
   * autopush가 켜져 있고 카운트가 PUSH_THRESH 이상이면 ISR을 RX FIFO에 넣고 ISR을 비운다.
   * RX FIFO가 가득 차 있으면 넣지 못한 값을 돌려준다. 상태 머신이 이 값으로 멈춘다.
   * 멈추지 않으면 `null`이다.
   */
  shiftIn(source: number, bitCount: number) {
    const shiftCtrl = this.options.shiftCtrl();
    if (bitCount === 0) {
      this.isr = source;
      this.isrCount = 32;
    } else {
      source &= (1 << bitCount) - 1;
      if (shiftCtrl & SHIFTCTRL_IN_SHIFTDIR) {
        this.isr >>>= bitCount;
        this.isr |= source << (32 - bitCount);
      } else {
        this.isr <<= bitCount;
        this.isr |= source;
      }
      this.isrCount += bitCount;
      if (this.isrCount > 32) {
        this.isrCount = 32;
      }
    }
    if (shiftCtrl & SHIFTCTRL_AUTOPUSH && this.isrCount >= this.pushThreshold) {
      return this.flushIsr(true);
    }
    return null;
  }

  /**
   * OUT. OSR에서 `bitCount`비트를 밀어내 돌려준다. `bitCount` 0은 32비트다.
   * OSR에는 비트를 밀어낸 자리가 0으로 남고 카운트는 32에서 포화한다.
   * 밀어낸 값을 쓰는 곳(핀, X, Y, PC, ISR, EXEC)은 상태 머신이 정한다.
   */
  shiftOut(bitCount: number) {
    if (bitCount === 0) {
      // 32비트를 모두 밀어내므로 OSR에는 0이 남는다(§3.4.5.2). JS의 `>>> 32`는 시프트하지 않아 따로 처리한다.
      const value = this.osr >>> 0;
      this.osr = 0;
      this.osrCount = 32;
      return value;
    }
    let value: number;
    if (this.options.shiftCtrl() & SHIFTCTRL_OUT_SHIFTDIR) {
      value = this.osr & ((1 << bitCount) - 1);
      this.osr >>>= bitCount;
    } else {
      value = this.osr >>> (32 - bitCount);
      this.osr <<= bitCount;
    }
    this.osrCount += bitCount;
    if (this.osrCount > 32) {
      this.osrCount = 32;
    }
    return value;
  }

  /**
   * PUSH. ISR을 RX FIFO에 넣고 ISR과 카운트를 0으로 둔다.
   * `ifFull`이고 카운트가 PUSH_THRESH 미만이면 아무것도 바꾸지 않는다(§3.4.6.2). autopush 설정과는 관계없다.
   * `block`이고 RX FIFO가 가득 차 있으면 넣지 못한 값을 돌려준다. 상태 머신이 이 값으로 멈춘다.
   * non-blocking이면 가득 차도 값을 버리고 FDEBUG.RXSTALL만 세운다. 멈추지 않으면 `null`이다.
   */
  push(block: boolean, ifFull: boolean) {
    if (ifFull && this.isrCount < this.pushThreshold) {
      return null;
    }
    return this.flushIsr(block);
  }

  /**
   * PULL. TX FIFO에서 꺼내 OSR에 싣고 카운트를 0으로 둔다. 멈춰야 하면 `true`다.
   * 카운트가 PULL_THRESH 미만이고 `ifEmpty`이거나 autopull이 켜져 있으면 아무것도 바꾸지 않는다(§3.4.7.2).
   * TX FIFO가 비어 있으면 `block`일 때 멈추고 카운트만 0으로 둔다. non-blocking이면 `x`를 OSR에 복사한다.
   * autopull OUT이 멈추는 경우도 이 메서드가 처리한다(`block`, `ifEmpty` 거짓).
   */
  pull(block: boolean, ifEmpty: boolean, x: number) {
    if (
      (ifEmpty || this.options.shiftCtrl() & SHIFTCTRL_AUTOPULL) &&
      this.osrCount < this.pullThreshold
    ) {
      return false;
    }
    // non-blocking PULL은 멈추지 않으므로 TXSTALL을 세우지 않는다.
    // FDEBUG.TXSTALL은 blocking PULL과 autopull OUT의 멈춤만 정의한다.
    const pulled = this.options.fifos.pullTx(block);
    let stalled = false;
    if (pulled !== null) {
      this.osr = pulled;
    } else if (block) {
      stalled = true;
    } else {
      this.osr = x;
    }
    this.osrCount = 0;
    return stalled;
  }

  /**
   * 백그라운드 autopull. autopull이 켜져 있고 OSR이 비어 있으며 TX FIFO에 데이터가 있으면 OSR을 채운다(§3.5.4.2).
   * 멈추지 않으므로 TXSTALL을 세우지 않는다. 비어 있으면 카운트를 그대로 둔다.
   */
  refill() {
    if (!this.autopullPending) {
      return;
    }
    const pulled = this.options.fifos.pullTx(false);
    if (pulled === null) {
      return;
    }
    this.osr = pulled;
    this.osrCount = 0;
  }

  /** ISR을 RX FIFO에 넣고 비운다. 넣지 못해 멈춰야 하면 그 값을 돌려준다. */
  private flushIsr(block: boolean) {
    // non-blocking PUSH는 데이터를 버린 한 번의 사건이다. FDEBUG에만 RXSTALL을 세우고
    // 멈춤 래치는 두지 않아 write-1-to-clear로 지워진다(§3.4.6.2).
    const stalledValue =
      !this.options.fifos.pushRx(this.isr, block ? 'block' : 'drop') && block ? this.isr : null;
    this.isr = 0;
    this.isrCount = 0;
    return stalledValue;
  }
}
