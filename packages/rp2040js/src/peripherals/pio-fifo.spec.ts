// PioFifoPair(TX·RX FIFO 한 쌍)의 규칙을 칩 없이 확인한다. Vitest의 Node 환경에서 실행한다.
// 규칙은 docs/design/22-pio-fifo.md에 있다. 상태 머신·레지스터와 이어지는 동작은 pio-instructions.spec.ts, pio-fifo-irq.spec.ts 등 칩 위의 pio 시험이 확인한다.
// 가상 시계가 필요 없다. FIFO 접근은 모두 동기 호출이다.

import { describe, expect, it } from 'vitest';
import {
  FDEBUG_RXSTALL,
  FDEBUG_RXUNDER,
  FDEBUG_TXOVER,
  FDEBUG_TXSTALL,
  PioFifoPair,
} from './pio-fifo.js';

/**
 * 리셋한 FIFO 한 쌍과 호출 기록을 만든다.
 * 기록은 TX·RX DREQ 레벨과 인터럽트 알림 횟수다. 생성 때 리셋이 낸 DREQ 기록은 비워 둔다.
 */
function createFifos() {
  const log = { tx: [] as boolean[], rx: [] as boolean[], levelsChanged: 0 };
  const fifos = new PioFifoPair({
    txRequest: (level) => log.tx.push(level),
    rxRequest: (level) => log.rx.push(level),
    levelsChanged: () => log.levelsChanged++,
  });
  fifos.reset();
  log.tx.length = 0;
  log.rx.length = 0;
  return { fifos, log };
}

// 깊이 4칸과 가득 참·빔에 따른 DREQ 레벨을 고정한다(§3.5.3).
describe('PioFifoPair: 깊이와 DREQ', () => {
  it('리셋 직후 TX는 비어 있고 RX도 비어 있다', () => {
    const { fifos } = createFifos();
    expect([fifos.txEmpty, fifos.txFull, fifos.rxEmpty, fifos.rxFull]).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect([fifos.txCount, fifos.rxCount, fifos.fdebug]).toEqual([0, 0, 0]);
  });

  it('리셋은 TX DREQ를 올리고 RX DREQ를 내린 채로 알린다', () => {
    const log = { tx: [] as boolean[], rx: [] as boolean[] };
    const fifos = new PioFifoPair({
      txRequest: (level) => log.tx.push(level),
      rxRequest: (level) => log.rx.push(level),
      levelsChanged: () => {
        throw new Error('리셋은 인터럽트를 알리지 않는다');
      },
    });
    fifos.reset();
    expect(log).toEqual({ tx: [true], rx: [false] });
  });

  it('TX는 4칸이고 가득 차면 TX DREQ가 내려간다', () => {
    const { fifos, log } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.write(i);
    }
    expect(fifos.txFull).toBe(true);
    expect(fifos.txCount).toBe(4);
    expect(log.tx).toEqual([true, true, true, false]);
  });

  it('RX에 넣으면 RX DREQ가 오르고 모두 빼면 내려간다', () => {
    const { fifos, log } = createFifos();
    expect(fifos.pushRx(7, 'block')).toBe(true);
    expect(fifos.pushRx(8, 'block')).toBe(true);
    expect(fifos.read()).toBe(7);
    expect(fifos.read()).toBe(8);
    expect(log.rx).toEqual([true, true, true, false]);
  });

  it('FIFO는 먼저 넣은 값을 먼저 돌려준다', () => {
    const { fifos } = createFifos();
    for (const value of [10, 20, 30]) {
      fifos.write(value);
    }
    expect([
      fifos.pullTx(false),
      fifos.pullTx(false),
      fifos.pullTx(false),
      fifos.pullTx(false),
    ]).toEqual([10, 20, 30, null]);
  });
});

// 인터럽트 알림은 INTR의 TXNFULL·RXNEMPTY가 바뀔 때만 나간다. 예외는 FJOIN 변경이며 조건 없이 알린다.
describe('PioFifoPair: 인터럽트 알림', () => {
  it('TX는 가득 참과 아님 사이가 바뀔 때만 알린다', () => {
    const { fifos, log } = createFifos();
    for (let i = 0; i < 3; i++) {
      fifos.write(i);
    }
    expect(log.levelsChanged).toBe(0);
    fifos.write(3); // 가득 참
    expect(log.levelsChanged).toBe(1);
    fifos.pullTx(false); // 가득 참 해제
    expect(log.levelsChanged).toBe(2);
    fifos.pullTx(false); // 가득 참과 무관
    expect(log.levelsChanged).toBe(2);
  });

  it('RX는 빔과 아님 사이가 바뀔 때만 알린다', () => {
    const { fifos, log } = createFifos();
    fifos.pushRx(1, 'block'); // 빔 해제
    expect(log.levelsChanged).toBe(1);
    fifos.pushRx(2, 'block');
    expect(log.levelsChanged).toBe(1);
    fifos.read();
    expect(log.levelsChanged).toBe(1);
    fifos.read(); // 비게 됨
    expect(log.levelsChanged).toBe(2);
  });

  it('상태 머신이 넣고 빼는 경로도 CPU 경로와 같은 조건으로 알린다', () => {
    const { fifos, log } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'block');
    }
    expect(log.levelsChanged).toBe(1);
    for (let i = 0; i < 4; i++) {
      fifos.read();
    }
    expect(log.levelsChanged).toBe(2);
  });

  it('FJOIN을 바꾸면 항상 알린다', () => {
    const { fifos, log } = createFifos();
    fifos.join(true, false);
    expect(log.levelsChanged).toBe(1);
    fifos.join(false, false);
    expect(log.levelsChanged).toBe(2);
  });
});

// FJOIN은 한쪽 FIFO를 8칸으로 합치고 반대쪽을 0칸으로 만든다. 깊이를 바꾸면 두 FIFO를 비운다.
describe('PioFifoPair: FJOIN', () => {
  it('FJOIN_TX는 TX를 8칸으로 하고 RX를 0칸으로 만든다', () => {
    const { fifos } = createFifos();
    fifos.join(true, false);
    for (let i = 0; i < 8; i++) {
      fifos.write(i);
    }
    expect(fifos.txCount).toBe(8);
    expect(fifos.txFull).toBe(true);
    expect(fifos.rxFull).toBe(true);
    expect(fifos.pushRx(1, 'none')).toBe(false);
  });

  it('FJOIN_RX는 RX를 8칸으로 하고 TX를 0칸으로 만든다', () => {
    const { fifos } = createFifos();
    fifos.join(false, true);
    for (let i = 0; i < 8; i++) {
      expect(fifos.pushRx(i, 'none')).toBe(true);
    }
    expect(fifos.rxCount).toBe(8);
    expect(fifos.txFull).toBe(true);
    fifos.write(1);
    expect(fifos.fdebug & FDEBUG_TXOVER).toBe(FDEBUG_TXOVER);
  });

  it('둘 다 켜면 둘 다 0칸이다', () => {
    const { fifos } = createFifos();
    fifos.join(true, true);
    expect([fifos.txFull, fifos.rxFull, fifos.txEmpty, fifos.rxEmpty]).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it('FJOIN을 바꾸면 두 FIFO의 내용을 버리고 DREQ를 새 상태로 맞춘다', () => {
    const { fifos, log } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.write(i);
    }
    fifos.pushRx(9, 'none');
    log.tx.length = 0;
    log.rx.length = 0;
    fifos.join(true, false);
    expect([fifos.txCount, fifos.rxCount]).toEqual([0, 0]);
    // TX는 8칸이 비어 요청을 올리고 RX는 0칸이라 요청을 내린다
    expect(log).toMatchObject({ tx: [true], rx: [false] });
  });
});

// FDEBUG의 네 비트를 세우는 조건과 멈춤 래치의 해제를 고정한다.
describe('PioFifoPair: FDEBUG', () => {
  it('가득 찬 TX에 쓰면 값을 버리고 TXOVER를 세운다', () => {
    const { fifos } = createFifos();
    for (let i = 0; i < 5; i++) {
      fifos.write(i);
    }
    expect(fifos.txCount).toBe(4);
    expect(fifos.fdebug).toBe(FDEBUG_TXOVER);
    expect(fifos.pullTx(false)).toBe(0);
  });

  it('빈 RX를 읽으면 0을 주고 RXUNDER를 세운다', () => {
    const { fifos } = createFifos();
    expect(fifos.read()).toBe(0);
    expect(fifos.fdebug).toBe(FDEBUG_RXUNDER);
  });

  it('TXOVER와 RXUNDER는 write-1-to-clear로 지운다', () => {
    const { fifos } = createFifos();
    fifos.read();
    for (let i = 0; i < 5; i++) {
      fifos.write(i);
    }
    fifos.clearFdebug(FDEBUG_RXUNDER);
    expect(fifos.fdebug).toBe(FDEBUG_TXOVER);
    fifos.clearFdebug(FDEBUG_TXOVER);
    expect(fifos.fdebug).toBe(0);
  });

  it('빈 TX에서 멈추는 꺼내기는 TXSTALL을 세우고 멈추지 않는 꺼내기는 세우지 않는다', () => {
    const { fifos } = createFifos();
    expect(fifos.pullTx(false)).toBeNull();
    expect(fifos.fdebug).toBe(0);
    expect(fifos.pullTx(true)).toBeNull();
    expect(fifos.fdebug).toBe(FDEBUG_TXSTALL);
  });

  it('가득 찬 RX에 넣을 때 block은 RXSTALL을 세우고 데이터를 받지 않는다', () => {
    const { fifos } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'block');
    }
    expect(fifos.pushRx(99, 'block')).toBe(false);
    expect(fifos.fdebug).toBe(FDEBUG_RXSTALL);
    expect(fifos.rxCount).toBe(4);
  });

  it('가득 찬 RX에 넣을 때 none은 아무것도 기록하지 않는다', () => {
    const { fifos } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'block');
    }
    expect(fifos.pushRx(99, 'none')).toBe(false);
    expect(fifos.fdebug).toBe(0);
  });

  it('멈춤 동안의 STALL 비트는 지워도 다시 서고 멈춤이 풀리면 지워진다', () => {
    const { fifos } = createFifos();
    fifos.pullTx(true);
    fifos.clearFdebug(FDEBUG_TXSTALL);
    expect(fifos.fdebug).toBe(FDEBUG_TXSTALL);
    fifos.releaseStall();
    fifos.clearFdebug(FDEBUG_TXSTALL);
    expect(fifos.fdebug).toBe(0);
  });

  it('drop은 한 번의 사건이라 write-1-to-clear로 지워진다', () => {
    const { fifos } = createFifos();
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'block');
    }
    expect(fifos.pushRx(99, 'drop')).toBe(false);
    expect(fifos.fdebug).toBe(FDEBUG_RXSTALL);
    fifos.clearFdebug(FDEBUG_RXSTALL);
    expect(fifos.fdebug).toBe(0);
  });

  it('CPU가 TX에 쓰면 TXSTALL이 다시 서지 않고 RX를 읽으면 RXSTALL이 다시 서지 않는다', () => {
    const { fifos } = createFifos();
    fifos.pullTx(true);
    fifos.write(1);
    fifos.clearFdebug(FDEBUG_TXSTALL);
    expect(fifos.fdebug).toBe(0);

    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'block');
    }
    fifos.pushRx(5, 'block');
    fifos.read();
    fifos.clearFdebug(FDEBUG_RXSTALL);
    expect(fifos.fdebug).toBe(0);
  });

  it('리셋은 FDEBUG 기록과 멈춤을 지운다', () => {
    const { fifos } = createFifos();
    fifos.pullTx(true);
    fifos.read();
    fifos.reset();
    expect(fifos.fdebug).toBe(0);
    fifos.clearFdebug(0);
    expect(fifos.fdebug).toBe(0);
  });
});
