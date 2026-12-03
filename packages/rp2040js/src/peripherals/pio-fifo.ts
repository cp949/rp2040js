import { FIFO } from '../utils/fifo.js';

/**
 * 상태 머신 하나의 TX·RX FIFO 한 쌍과 거기에 딸린 부수효과.
 *
 * 규칙은 docs/design/22-pio-fifo.md에 있다.
 * 칩 모델을 import하지 않고 DREQ 레벨과 인터럽트 알림만 `PioFifoLines`로 받는다.
 * - FIFO가 바뀌면 DREQ 레벨을 알린다. TX는 "차지 않음", RX는 "비지 않음"이 요청 조건이다(§3.5.3).
 * - INTR의 TXNFULL·RXNEMPTY가 바뀌는 순간에만 인터럽트 알림을 보낸다.
 *   TX가 가득 참과 아님 사이, RX가 빔과 아님 사이가 해당한다.
 * - FDEBUG의 TXOVER·RXUNDER·TXSTALL·RXSTALL을 이 상태 머신 몫으로 기록한다(PIO_FDEBUG 레지스터).
 */

// FIFO 하나는 4칸이다. FJOIN하면 상대 FIFO의 저장소를 가져와 8칸이 된다(§3.5.3).
const FIFO_DEPTH = 4;
const FIFO_JOINED_DEPTH = FIFO_DEPTH * 2;

/** FDEBUG 비트. 상태 머신 0의 위치이고 상태 머신 n은 n비트 왼쪽에 있다. */
export const FDEBUG_RXSTALL = 1 << 0;
export const FDEBUG_RXUNDER = 1 << 8;
export const FDEBUG_TXOVER = 1 << 16;
export const FDEBUG_TXSTALL = 1 << 24;
const FDEBUG_ALL = FDEBUG_RXSTALL | FDEBUG_RXUNDER | FDEBUG_TXOVER | FDEBUG_TXSTALL;

/** `PioFifoPair`가 바깥에 알리는 신호. 칩 모델 대신 이것만 안다. */
export interface PioFifoLines {
  /** TX DREQ 레벨이 바뀔 수 있다. `level`은 TX FIFO가 차지 않음이다. */
  txRequest(level: boolean): void;
  /** RX DREQ 레벨이 바뀔 수 있다. `level`은 RX FIFO가 비지 않음이다. */
  rxRequest(level: boolean): void;
  /** INTR의 TXNFULL 또는 RXNEMPTY가 바뀌었다. */
  levelsChanged(): void;
}

/**
 * RX FIFO가 가득 차서 넣지 못했을 때 남기는 기록이다.
 * - `block`: 상태 머신이 멈춘다. RXSTALL이 FDEBUG에 서고 멈춤이 풀릴 때까지 지운 뒤에도 다시 선다.
 * - `drop`: 데이터를 버린 한 번의 사건이다. FDEBUG의 RXSTALL만 세운다(§3.4.6.2 non-blocking PUSH).
 * - `none`: 기록하지 않는다. 이미 멈춰 있던 명령을 다시 시도하는 경우다.
 */
export type RxFullAction = 'block' | 'drop' | 'none';

export class PioFifoPair {
  private readonly tx = new FIFO(FIFO_JOINED_DEPTH);
  private readonly rx = new FIFO(FIFO_JOINED_DEPTH);
  /** FDEBUG 비트(상태 머신 0 위치) */
  private flags = 0;
  /** 멈춰 있는 동안 FDEBUG에 다시 서는 TXSTALL·RXSTALL */
  private stalls = 0;

  constructor(private readonly lines: PioFifoLines) {
    this.tx.capacity = FIFO_DEPTH;
    this.rx.capacity = FIFO_DEPTH;
  }

  /** FIFO를 비우고 깊이와 FDEBUG 기록을 생성 직후 값으로 돌린다. 인터럽트는 알리지 않는다. */
  reset() {
    this.tx.capacity = FIFO_DEPTH;
    this.rx.capacity = FIFO_DEPTH;
    this.flags = 0;
    this.stalls = 0;
    this.publishRequests();
  }

  /**
   * FJOIN 설정에 맞춰 깊이를 바꾸고 두 FIFO의 내용을 버린다(§3.5.3 Caution).
   * 합쳐진 쪽은 8칸, 상대 쪽은 0칸이다. 둘 다 합치면 둘 다 0칸이다.
   */
  join(joinTx: boolean, joinRx: boolean) {
    this.tx.capacity = joinRx ? 0 : joinTx ? FIFO_JOINED_DEPTH : FIFO_DEPTH;
    this.rx.capacity = joinTx ? 0 : joinRx ? FIFO_JOINED_DEPTH : FIFO_DEPTH;
    this.publishRequests();
    this.lines.levelsChanged();
  }

  // --- CPU 쪽 (TXFn·RXFn 레지스터) ---

  /** CPU가 TX FIFO에 쓴다. 가득 차 있으면 값을 버리고 TXOVER를 세운다. */
  write(value: number) {
    if (this.tx.full) {
      this.flags |= FDEBUG_TXOVER;
      return;
    }
    this.tx.push(value);
    this.stalls &= ~FDEBUG_TXSTALL;
    this.txMoved(false);
  }

  /** CPU가 RX FIFO에서 읽는다. 비어 있으면 0을 돌려주고 RXUNDER를 세운다. */
  read() {
    if (this.rx.empty) {
      this.flags |= FDEBUG_RXUNDER;
      return 0;
    }
    const value = this.rx.pull();
    this.stalls &= ~FDEBUG_RXSTALL;
    this.rxMoved(false);
    return value;
  }

  // --- 상태 머신 쪽 (PUSH·IN autopush·PULL·OUT autopull) ---

  /** 상태 머신이 RX FIFO에 넣는다. 가득 차 있으면 `onFull`대로 기록하고 `false`를 돌려준다. */
  pushRx(value: number, onFull: RxFullAction) {
    if (this.rx.full) {
      if (onFull === 'block') {
        this.stalls |= FDEBUG_RXSTALL;
        this.flags |= FDEBUG_RXSTALL;
      } else if (onFull === 'drop') {
        this.flags |= FDEBUG_RXSTALL;
      }
      return false;
    }
    const wasEmpty = this.rx.empty;
    this.rx.push(value);
    this.rxMoved(wasEmpty);
    return true;
  }

  /**
   * 상태 머신이 TX FIFO에서 꺼낸다. 비어 있으면 `null`이다.
   * `block`이면 상태 머신이 멈추므로 TXSTALL을 세운다(blocking PULL, autopull OUT).
   * non-blocking PULL과 멈춘 명령을 다시 시도하는 경우는 `false`다.
   */
  pullTx(block: boolean) {
    if (this.tx.empty) {
      if (block) {
        this.stalls |= FDEBUG_TXSTALL;
        this.flags |= FDEBUG_TXSTALL;
      }
      return null;
    }
    const wasFull = this.tx.full;
    const value = this.tx.pull();
    this.txMoved(wasFull);
    return value;
  }

  /** 상태 머신의 멈춤이 풀리거나 취소됐다. 멈춤 동안 다시 서던 TXSTALL·RXSTALL을 놓는다. 이미 선 FDEBUG 비트는 남는다. */
  releaseStall() {
    this.stalls = 0;
  }

  // --- FDEBUG ---

  /** FDEBUG 비트(상태 머신 0 위치). 상태 머신 n의 몫은 `n`비트 왼쪽으로 옮겨 쓴다. */
  get fdebug() {
    return this.flags;
  }

  /** FDEBUG의 write-1-to-clear. 멈춰 있는 동안의 STALL 비트는 지워도 다시 선다. */
  clearFdebug(mask: number) {
    this.flags = ((this.flags & ~mask) | this.stalls) & FDEBUG_ALL;
  }

  // --- 수준 읽기 (FSTAT, FLEVEL, INTR, STATUS) ---

  get txEmpty() {
    return this.tx.empty;
  }

  get txFull() {
    return this.tx.full;
  }

  get rxEmpty() {
    return this.rx.empty;
  }

  get rxFull() {
    return this.rx.full;
  }

  get txCount() {
    return this.tx.itemCount;
  }

  get rxCount() {
    return this.rx.itemCount;
  }

  private publishRequests() {
    this.lines.txRequest(!this.tx.full);
    this.lines.rxRequest(!this.rx.empty);
  }

  private txMoved(wasFull: boolean) {
    this.lines.txRequest(!this.tx.full);
    if (this.tx.full !== wasFull) {
      this.lines.levelsChanged();
    }
  }

  private rxMoved(wasEmpty: boolean) {
    this.lines.rxRequest(!this.rx.empty);
    if (this.rx.empty !== wasEmpty) {
      this.lines.levelsChanged();
    }
  }
}
