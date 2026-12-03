// PioShifter(ISR·OSR·두 카운트와 IN·OUT·PUSH·PULL·autopush·autopull 규칙)를 칩과 상태 머신 없이 확인한다.
// SHIFTCTRL은 가변 변수로, FIFO는 PioFifoPair로 둔다. Vitest의 Node 환경에서 실행한다.
// 규칙은 docs/design/04-pio-timing.md의 "명령 사이클 규칙", 명령 단위 동작은 pio-instructions.spec.ts, pio-shift-threshold.spec.ts가 확인한다.
import { describe, expect, it } from 'vitest';
import { IN_SHIFTDIR, OUT_SHIFTDIR } from '../../test-utils/pio-test-utils.js';
import { FDEBUG_TXSTALL, PioFifoPair } from './pio-fifo.js';
import { PioShifter } from './pio-shifter.js';

const AUTOPUSH = 1 << 16;
const AUTOPULL = 1 << 17;
const pushThresh = (n: number) => n << 20;
const pullThresh = (n: number) => n << 25;

/** SHIFTCTRL을 바꿀 수 있는 시프트 유닛과 FIFO를 만든다. 시프트 방향은 둘 다 오른쪽이 기본이다. */
function setup(shiftCtrl = IN_SHIFTDIR | OUT_SHIFTDIR) {
  const state = { shiftCtrl };
  const fifos = new PioFifoPair({
    txRequest: () => {},
    rxRequest: () => {},
    levelsChanged: () => {},
  });
  fifos.reset();
  const shifter = new PioShifter({ shiftCtrl: () => state.shiftCtrl, fifos });
  const rxValues = () => {
    const values: number[] = [];
    while (!fifos.rxEmpty) {
      values.push(fifos.read());
    }
    return values;
  };
  return { shifter, fifos, state, rxValues };
}

describe('PioShifter: 초기 상태와 restart()', () => {
  it('생성 직후 ISR은 비어 있고 OSR 카운트는 32다', () => {
    const { shifter } = setup();
    expect([shifter.isr, shifter.isrCount, shifter.osr, shifter.osrCount]).toEqual([0, 0, 0, 32]);
  });

  it('restart()는 OSR 값만 남기고 ISR과 두 카운트를 되돌린다', () => {
    const { shifter } = setup();
    shifter.isr = 0xff;
    shifter.isrCount = 8;
    shifter.osr = 0xaa;
    shifter.osrCount = 3;
    shifter.restart();
    expect([shifter.isr, shifter.isrCount, shifter.osr, shifter.osrCount]).toEqual([
      0, 0, 0xaa, 32,
    ]);
  });
});

describe('PioShifter: shiftIn()', () => {
  it('autopush가 꺼져 있으면 FIFO에 넣지 않고 null을 돌려준다', () => {
    const { shifter, fifos } = setup();
    expect(shifter.shiftIn(0xff, 8)).toBeNull();
    expect(fifos.rxEmpty).toBe(true);
  });

  it('autopush 임계값에 닿으면 ISR을 RX FIFO에 넣고 비운다', () => {
    const { shifter, rxValues } = setup(IN_SHIFTDIR | AUTOPUSH | pushThresh(8));
    shifter.shiftIn(0xab, 8);
    expect(rxValues()).toEqual([0xab000000]);
    expect([shifter.isr, shifter.isrCount]).toEqual([0, 0]);
  });

  it('RX FIFO가 가득 차 있으면 넣지 못한 ISR 값을 돌려주고 ISR은 비운다', () => {
    const { shifter, fifos } = setup(IN_SHIFTDIR | AUTOPUSH | pushThresh(8));
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'none');
    }
    expect(shifter.shiftIn(0xab, 8)! >>> 0).toBe(0xab000000);
    expect([shifter.isr, shifter.isrCount]).toEqual([0, 0]);
  });

  it('autopush 임계값 0은 32비트로 읽는다', () => {
    const { shifter, rxValues } = setup(IN_SHIFTDIR | AUTOPUSH);
    shifter.shiftIn(0, 16);
    expect(rxValues()).toEqual([]);
    shifter.shiftIn(0, 16);
    expect(rxValues()).toEqual([0]);
  });

  it('IN 오른쪽은 ISR을 아래로 밀고 새 비트를 위에서, 왼쪽은 반대로 넣는다', () => {
    const right = setup(IN_SHIFTDIR).shifter;
    right.shiftIn(0xa5, 8);
    right.shiftIn(0x5, 4);
    expect(right.isr >>> 0).toBe(0x5a500000);
    const left = setup(0).shifter;
    left.shiftIn(0xa5, 8);
    left.shiftIn(0x5, 4);
    expect(left.isr >>> 0).toBe(0xa55);
    expect([right.isrCount, left.isrCount]).toEqual([12, 12]);
  });

  it('IN은 비트 수 위의 소스 비트를 버린다', () => {
    const left = setup(0).shifter;
    left.shiftIn(0xffffffff, 4);
    expect(left.isr >>> 0).toBe(0xf);
    const right = setup(IN_SHIFTDIR).shifter;
    right.shiftIn(0xffffffff, 4);
    expect(right.isr >>> 0).toBe(0xf0000000);
  });

  it('비트 수 0은 32비트로 ISR 전체를 바꾸고, 카운트는 32에서 포화한다', () => {
    const { shifter } = setup();
    shifter.shiftIn(0x12345678, 0);
    expect([shifter.isr, shifter.isrCount]).toEqual([0x12345678, 32]);
    shifter.restart();
    shifter.shiftIn(0, 20);
    shifter.shiftIn(0, 20);
    expect(shifter.isrCount).toBe(32);
  });
});

describe('PioShifter: shiftOut()', () => {
  it('OUT 오른쪽은 OSR의 아래 비트를, 왼쪽은 위 비트를 꺼낸다', () => {
    const right = setup(OUT_SHIFTDIR).shifter;
    right.osr = 0x12345678;
    right.osrCount = 0;
    expect(right.shiftOut(4)).toBe(0x8);
    expect(right.osr >>> 0).toBe(0x01234567);
    const left = setup(0).shifter;
    left.osr = 0x12345678;
    left.osrCount = 0;
    expect(left.shiftOut(4)).toBe(0x1);
    expect(left.osr >>> 0).toBe(0x23456780);
    expect([right.osrCount, left.osrCount]).toEqual([4, 4]);
  });

  it('비트 수 0은 32비트를 모두 꺼내 OSR을 0으로 두고 카운트를 32로 만든다', () => {
    const { shifter } = setup();
    shifter.osr = 0x80000001;
    shifter.osrCount = 0;
    expect(shifter.shiftOut(0)).toBe(0x80000001);
    expect([shifter.osr, shifter.osrCount]).toEqual([0, 32]);
  });

  it('카운트는 32에서 포화한다', () => {
    const { shifter } = setup();
    shifter.osrCount = 0;
    shifter.shiftOut(20);
    shifter.shiftOut(20);
    expect(shifter.osrCount).toBe(32);
  });

  it('autopull이 켜져 있어도 shiftOut() 자체는 FIFO를 건드리지 않는다', () => {
    const { shifter, fifos } = setup(OUT_SHIFTDIR | AUTOPULL | pullThresh(8));
    fifos.write(0x11);
    shifter.osrCount = 0;
    shifter.shiftOut(8);
    expect(fifos.txEmpty).toBe(false);
  });
});

describe('PioShifter: push()', () => {
  it('ISR을 RX FIFO에 넣고 ISR과 카운트를 0으로 둔다', () => {
    const { shifter, rxValues } = setup();
    shifter.isr = 0x1234;
    shifter.isrCount = 3;
    expect(shifter.push(true, false)).toBeNull();
    expect(rxValues()).toEqual([0x1234]);
    expect([shifter.isr, shifter.isrCount]).toEqual([0, 0]);
  });

  it('ifFull은 카운트가 임계값 미만이면 아무것도 바꾸지 않고, autopush 설정과 관계없다', () => {
    for (const shiftCtrl of [pushThresh(8), pushThresh(8) | AUTOPUSH]) {
      const { shifter, fifos } = setup(shiftCtrl);
      shifter.isr = 0x1234;
      shifter.isrCount = 7;
      expect(shifter.push(true, true)).toBeNull();
      expect([shifter.isr, shifter.isrCount, fifos.rxEmpty]).toEqual([0x1234, 7, true]);
      shifter.isrCount = 8;
      shifter.push(true, true);
      expect([shifter.isr, shifter.isrCount, fifos.rxEmpty]).toEqual([0, 0, false]);
    }
  });

  it('RX FIFO가 가득 차면 block은 넣지 못한 값을 돌려주고 non-blocking은 null로 버린다', () => {
    const { shifter, fifos } = setup();
    for (let i = 0; i < 4; i++) {
      fifos.pushRx(i, 'none');
    }
    shifter.isr = 0x77;
    expect(shifter.push(true, false)).toBe(0x77);
    shifter.isr = 0x88;
    expect(shifter.push(false, false)).toBeNull();
    expect([shifter.isr, shifter.isrCount]).toEqual([0, 0]);
  });
});

describe('PioShifter: pull()', () => {
  it('TX FIFO에서 꺼내 OSR에 싣고 카운트를 0으로 둔다', () => {
    const { shifter, fifos } = setup();
    fifos.write(0xabcd);
    expect(shifter.pull(true, false, 0)).toBe(false);
    expect([shifter.osr, shifter.osrCount]).toEqual([0xabcd, 0]);
  });

  it('TX FIFO가 비면 block은 멈춤을 알리고 카운트를 0으로 두며 TXSTALL을 세운다', () => {
    const { shifter, fifos } = setup();
    shifter.osr = 0x55;
    expect(shifter.pull(true, false, 9)).toBe(true);
    expect([shifter.osr, shifter.osrCount]).toEqual([0x55, 0]);
    expect(fifos.fdebug & FDEBUG_TXSTALL).not.toBe(0);
  });

  it('TX FIFO가 비면 non-blocking은 x를 OSR에 복사하고 TXSTALL을 세우지 않는다', () => {
    const { shifter, fifos } = setup();
    expect(shifter.pull(false, false, 9)).toBe(false);
    expect([shifter.osr, shifter.osrCount]).toEqual([9, 0]);
    expect(fifos.fdebug & FDEBUG_TXSTALL).toBe(0);
  });

  it('ifEmpty와 autopull barrier는 카운트가 임계값 미만이면 아무것도 바꾸지 않는다', () => {
    for (const [shiftCtrl, ifEmpty] of [
      [pullThresh(8), true],
      [pullThresh(8) | AUTOPULL, false],
    ] as const) {
      const { shifter, fifos } = setup(shiftCtrl);
      fifos.write(0x11);
      shifter.osr = 0x55;
      shifter.osrCount = 7;
      expect(shifter.pull(true, ifEmpty, 0)).toBe(false);
      expect([shifter.osr, shifter.osrCount, fifos.txEmpty]).toEqual([0x55, 7, false]);
      shifter.osrCount = 8;
      shifter.pull(true, ifEmpty, 0);
      expect([shifter.osr, shifter.osrCount, fifos.txEmpty]).toEqual([0x11, 0, true]);
    }
  });
});

describe('PioShifter: osrEmpty·autopullPending·refill()', () => {
  it('osrEmpty는 카운트가 PULL_THRESH 이상일 때 참이고 임계값 0은 32다', () => {
    const { shifter, state } = setup(pullThresh(8));
    shifter.osrCount = 7;
    expect(shifter.osrEmpty).toBe(false);
    shifter.osrCount = 8;
    expect(shifter.osrEmpty).toBe(true);
    state.shiftCtrl = 0;
    shifter.osrCount = 31;
    expect(shifter.osrEmpty).toBe(false);
    shifter.osrCount = 32;
    expect(shifter.osrEmpty).toBe(true);
  });

  it('autopullPending은 autopull이 켜져 있고 OSR이 비었을 때만 참이다', () => {
    const { shifter, state } = setup(pullThresh(8));
    shifter.osrCount = 8;
    expect(shifter.autopullPending).toBe(false);
    state.shiftCtrl = AUTOPULL | pullThresh(8);
    expect(shifter.autopullPending).toBe(true);
    shifter.osrCount = 7;
    expect(shifter.autopullPending).toBe(false);
  });

  it('SHIFTCTRL을 바꾸면 다음 호출부터 새 값을 쓴다', () => {
    const { shifter, state } = setup(0);
    shifter.shiftIn(0xff, 8);
    expect(shifter.isr).toBe(0xff);
    state.shiftCtrl = IN_SHIFTDIR;
    shifter.restart();
    shifter.shiftIn(0xff, 8);
    expect(shifter.isr >>> 0).toBe(0xff000000);
  });

  it('refill()은 TX FIFO 데이터로 OSR을 채우고 카운트를 0으로 둔다', () => {
    const { shifter, fifos } = setup(AUTOPULL | pullThresh(8));
    fifos.write(0xbeef);
    shifter.osrCount = 8;
    shifter.refill();
    expect([shifter.osr, shifter.osrCount, fifos.txEmpty]).toEqual([0xbeef, 0, true]);
  });

  it('refill()은 TX FIFO가 비어도 멈추지 않고 카운트를 그대로 둔다', () => {
    const { shifter, fifos } = setup(AUTOPULL | pullThresh(8));
    shifter.osr = 0x55;
    shifter.osrCount = 8;
    shifter.refill();
    expect([shifter.osr, shifter.osrCount]).toEqual([0x55, 8]);
    expect(fifos.fdebug).toBe(0);
  });

  it('refill()은 autopull이 꺼져 있거나 카운트가 임계값 미만이면 FIFO를 건드리지 않는다', () => {
    const off = setup(pullThresh(8));
    off.fifos.write(1);
    off.shifter.osrCount = 8;
    off.shifter.refill();
    expect(off.fifos.txEmpty).toBe(false);
    const below = setup(AUTOPULL | pullThresh(8));
    below.fifos.write(1);
    below.shifter.osrCount = 7;
    below.shifter.refill();
    expect(below.fifos.txEmpty).toBe(false);
  });
});
