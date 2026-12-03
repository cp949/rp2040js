// DMA 주소 링(데이터시트 §2.5.7 CH0_CTRL_TRIG의 RING_SIZE·RING_SEL)을 `RP2040`의 버스 경계에서 확인한다.
// RING_SIZE n > 0이면 주소의 하위 n비트만 바뀌어 (1 << n)바이트 경계에서 감긴다. 0이면 감지 않는다.
// RING_SEL이 0이면 읽기 주소, 1이면 쓰기 주소가 감긴다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { bit } from '../utils/bit.js';

const DMA_BASE = 0x50000000;
const EN = bit(0);
const INCR_READ = bit(4);
const INCR_WRITE = bit(5);
const RING_SIZE_SHIFT = 6;
const RING_SEL = bit(10);
const DATA_SIZE_SHIFT = 2;
const TREQ_SEL_SHIFT = 15;
const TREQ_PERMANENT = 0x3f;

const READ_ADDR = 0x00;
const WRITE_ADDR = 0x04;
const TRANS_COUNT = 0x08;
const CTRL_TRIG = 0x0c;
/** CH0_CTRL_TRIG의 BUSY 비트(비트 24) */
const CTRL_BUSY = 1 << 24;

const SRC = 0x20001000;
const DST = 0x20003000;
/** 주소의 비트 31이 1인 영역(SIO). 링 계산이 부호 있는 값을 만들면 주소 레지스터 읽기가 음수가 된다. */
const SIO_BASE = 0xd0000000;
const SIO_GPIO_OUT = SIO_BASE + 0x10;

interface Transfer {
  read: number;
  write: number;
  count: number;
  /** 0 = 바이트, 1 = 반워드, 2 = 워드 */
  sizeCode?: number;
  ringSize?: number;
  ringSel?: boolean;
  incrRead?: boolean;
  incrWrite?: boolean;
}

/** 채널 0을 설정해 트리거하고 끝날 때까지 시계를 진행한다. */
function run(cpu: RP2040, clock: MockClock, t: Transfer) {
  const {
    read,
    write,
    count,
    sizeCode = 2,
    ringSize = 0,
    ringSel = false,
    incrRead = true,
    incrWrite = true,
  } = t;
  cpu.writeUint32(DMA_BASE + READ_ADDR, read);
  cpu.writeUint32(DMA_BASE + WRITE_ADDR, write);
  cpu.writeUint32(DMA_BASE + TRANS_COUNT, count);
  cpu.writeUint32(
    DMA_BASE + CTRL_TRIG,
    EN |
      (incrRead ? INCR_READ : 0) |
      (incrWrite ? INCR_WRITE : 0) |
      (ringSize << RING_SIZE_SHIFT) |
      (ringSel ? RING_SEL : 0) |
      (TREQ_PERMANENT << TREQ_SEL_SHIFT) |
      (sizeCode << DATA_SIZE_SHIFT),
  );
  clock.advance(100);
  // 시계를 충분히 진행했는지 확인한다. 전송이 남았으면 이후 단언이 잘못된 이유로 실패한다.
  expect(cpu.readUint32(DMA_BASE + CTRL_TRIG) & CTRL_BUSY).toBe(0);
  expect(cpu.readUint32(DMA_BASE + TRANS_COUNT)).toBe(0);
}

function setup() {
  const clock = new MockClock();
  return { clock, cpu: new RP2040(clock) };
}

const readAddr = (cpu: RP2040) => cpu.readUint32(DMA_BASE + READ_ADDR);
const writeAddr = (cpu: RP2040) => cpu.readUint32(DMA_BASE + WRITE_ADDR);
const words = (cpu: RP2040, address: number, count: number) =>
  Array.from({ length: count }, (_, i) => cpu.readUint32(address + i * 4) >>> 0);

describe('DMA 주소 링: 읽기 주소 (RING_SEL=0)', () => {
  it('RING_SIZE=3이면 읽기 주소가 8바이트 경계에서 감기고 쓰기 주소는 계속 늘어난다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0xa0);
    cpu.writeUint32(SRC + 4, 0xa1);
    cpu.writeUint32(SRC + 8, 0xff); // 링 밖이라 읽히지 않는다
    run(cpu, clock, { read: SRC, write: DST, count: 6, ringSize: 3 });
    expect(words(cpu, DST, 6)).toEqual([0xa0, 0xa1, 0xa0, 0xa1, 0xa0, 0xa1]);
    expect(readAddr(cpu)).toBe(SRC);
    expect(writeAddr(cpu)).toBe(DST + 24);
  });

  it('링 안의 중간 주소에서 시작해도 상위 비트는 그대로이고 하위 비트만 감긴다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0xb0);
    cpu.writeUint32(SRC + 4, 0xb1);
    run(cpu, clock, { read: SRC + 4, write: DST, count: 3, ringSize: 3 });
    expect(words(cpu, DST, 3)).toEqual([0xb1, 0xb0, 0xb1]);
    expect(readAddr(cpu)).toBe(SRC);
  });

  it('반워드 전송도 데이터 크기만큼 늘다가 링 경계에서 감긴다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0x00020001);
    run(cpu, clock, { read: SRC, write: DST, count: 4, sizeCode: 1, ringSize: 2 });
    // 링 4바이트: 반워드 0x0001, 0x0002, 다시 0x0001, 0x0002
    expect(words(cpu, DST, 2)).toEqual([0x00020001, 0x00020001]);
    expect(readAddr(cpu)).toBe(SRC);
  });

  it('바이트 전송은 RING_SIZE=1(2바이트)에서 두 바이트를 번갈아 읽는다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0x44332211);
    run(cpu, clock, { read: SRC, write: DST, count: 4, sizeCode: 0, ringSize: 1 });
    // 읽은 바이트: 0x11, 0x22, 0x11, 0x22
    expect(cpu.readUint32(DST) >>> 0).toBe(0x22112211);
    expect(readAddr(cpu)).toBe(SRC);
  });

  it('RING_SIZE=15는 32KB 경계에서 감긴다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(0x20000000, 0xc0);
    cpu.writeUint32(0x20007ffc, 0xc1);
    run(cpu, clock, { read: 0x20007ffc, write: DST, count: 2, ringSize: 15 });
    expect(words(cpu, DST, 2)).toEqual([0xc1, 0xc0]);
    expect(readAddr(cpu)).toBe(0x20000004);
  });

  it('RING_SIZE=0이면 감지 않는다', () => {
    const { clock, cpu } = setup();
    for (let i = 0; i < 4; i++) {
      cpu.writeUint32(SRC + i * 4, 0xd0 + i);
    }
    run(cpu, clock, { read: SRC, write: DST, count: 4, ringSize: 0 });
    expect(words(cpu, DST, 4)).toEqual([0xd0, 0xd1, 0xd2, 0xd3]);
    expect(readAddr(cpu)).toBe(SRC + 16);
  });

  it('읽기 주소가 늘지 않으면 링은 아무 영향이 없다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0xe0);
    run(cpu, clock, { read: SRC, write: DST, count: 3, ringSize: 3, incrRead: false });
    expect(words(cpu, DST, 3)).toEqual([0xe0, 0xe0, 0xe0]);
    expect(readAddr(cpu)).toBe(SRC);
  });

  it('읽기 링에서는 쓰기 주소가 감기지 않는다', () => {
    const { clock, cpu } = setup();
    run(cpu, clock, { read: SRC, write: DST, count: 4, ringSize: 3 });
    expect(writeAddr(cpu)).toBe(DST + 16);
  });
});

describe('DMA 주소 링: 쓰기 주소 (RING_SEL=1)', () => {
  it('RING_SIZE=3이면 쓰기 주소가 8바이트 경계에서 감기고 읽기 주소는 계속 늘어난다', () => {
    const { clock, cpu } = setup();
    for (let i = 0; i < 4; i++) {
      cpu.writeUint32(SRC + i * 4, 0x10 + i);
    }
    run(cpu, clock, { read: SRC, write: DST, count: 4, ringSize: 3, ringSel: true });
    // 쓰기가 8바이트 안에서 감겨 마지막 두 값이 남는다
    expect(words(cpu, DST, 2)).toEqual([0x12, 0x13]);
    expect(cpu.readUint32(DST + 8)).toBe(0);
    expect(writeAddr(cpu)).toBe(DST);
    expect(readAddr(cpu)).toBe(SRC + 16);
  });

  it('링 안의 중간 주소에서 시작해도 상위 비트는 그대로이고 하위 비트만 감긴다', () => {
    const { clock, cpu } = setup();
    for (let i = 0; i < 3; i++) {
      cpu.writeUint32(SRC + i * 4, 0x20 + i);
    }
    run(cpu, clock, { read: SRC, write: DST + 4, count: 3, ringSize: 3, ringSel: true });
    // 쓰기 위치: DST+4, DST+0, DST+4
    expect(words(cpu, DST, 2)).toEqual([0x21, 0x22]);
    expect(writeAddr(cpu)).toBe(DST);
  });

  it('쓰기 링에서는 읽기 주소가 감기지 않는다', () => {
    const { clock, cpu } = setup();
    run(cpu, clock, { read: SRC, write: DST, count: 4, ringSize: 3, ringSel: true });
    expect(readAddr(cpu)).toBe(SRC + 16);
  });

  it('쓰기 주소가 늘지 않으면 링은 아무 영향이 없다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0x30);
    cpu.writeUint32(SRC + 4, 0x31);
    run(cpu, clock, {
      read: SRC,
      write: DST,
      count: 2,
      ringSize: 3,
      ringSel: true,
      incrWrite: false,
    });
    expect(cpu.readUint32(DST)).toBe(0x31);
    expect(writeAddr(cpu)).toBe(DST);
  });
});

// 전제: 에뮬레이터는 DMA의 SIO 접근을 막지 않아 비트 31 주소가 링을 돈다(하드웨어에서는 버스 오류).
describe('DMA 주소 링: 비트 31이 1인 주소', () => {
  it('읽기 링이 SIO 영역(0xd0000000)에서 돌아도 READ_ADDR는 양수로 읽힌다', () => {
    const { clock, cpu } = setup();
    run(cpu, clock, { read: SIO_BASE, write: DST, count: 1, ringSize: 3 });
    expect(readAddr(cpu)).toBe(SIO_BASE + 4);
  });

  it('쓰기 링이 SIO 영역(0xd0000010)에서 돌아도 WRITE_ADDR는 양수로 읽힌다', () => {
    const { clock, cpu } = setup();
    cpu.writeUint32(SRC, 0x5);
    run(cpu, clock, { read: SRC, write: SIO_GPIO_OUT, count: 1, ringSize: 3, ringSel: true });
    expect(writeAddr(cpu)).toBe(SIO_GPIO_OUT + 4);
  });
});
