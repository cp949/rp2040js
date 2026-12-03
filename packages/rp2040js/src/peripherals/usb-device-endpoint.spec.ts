import { beforeEach, describe, expect, it } from 'vitest';
import { UsbDeviceEndpoint, UsbEndpointDpram, UsbEndpointHost } from './usb-device-endpoint.js';

// 버퍼 제어 레지스터 비트(표 417)
const AVAILABLE0 = 1 << 10;
const FULL0 = 1 << 15;
const PID0 = 1 << 13;
const LAST0 = 1 << 14;
const AVAILABLE1 = AVAILABLE0 << 16;
const FULL1 = FULL0 << 16;
const PID1 = PID0 << 16;
const LAST1 = LAST0 << 16;
const RESET_SEL = 1 << 12;

// 엔드포인트 제어 레지스터 비트(표 416)
const EP_DOUBLE_BUFFERED = 1 << 30;
const EP_INT_PER_BUFFER = 1 << 29;
const EP_INT_PER_DOUBLE_BUFFER = 1 << 28;

const ENDPOINT = 1;
const BUFFER_BASE = 0x180;
// EP1 IN의 엔드포인트 제어 레지스터 위치
const IN_CONTROL = 0x08;

type HostEvent =
  | { type: 'write'; data: number[] }
  | { type: 'read'; length: number }
  | { type: 'done'; out: boolean; buffer: number }
  | { type: 'complete' };

/** DPRAM 4KB와 호스트 동작 기록을 갖춘 시험용 환경 */
function setup(
  options: {
    doubleBuffered?: boolean;
    out?: boolean;
    /** 엔드포인트 제어 레지스터의 인터럽트 빈도 비트. 기본은 버퍼마다 */
    interrupt?: 'buffer' | 'double' | 'both' | 'none';
    /** 0이면 EP0이다. EP0의 제어 비트는 SIE_CTRL에서 온다. */
    endpoint?: number;
    sieControl?: number;
  } = {},
) {
  const bytes = new Uint8Array(4096);
  const view = new DataView(bytes.buffer);
  const dpram: UsbEndpointDpram = {
    readUint32: (offset) => view.getUint32(offset, true),
    writeUint32: (offset, value) => view.setUint32(offset, value, true),
    slice: (offset, length) => bytes.slice(offset, offset + length),
    set: (data, offset) => bytes.set(data, offset),
  };
  const events: HostEvent[] = [];
  const host: UsbEndpointHost = {
    startRead: (_endpoint, length) => events.push({ type: 'read', length }),
    scheduleWrite: (_endpoint, buffer) => events.push({ type: 'write', data: [...buffer] }),
    bufferDone: (_endpoint, out, buffer) => events.push({ type: 'done', out, buffer }),
    transferComplete: () => events.push({ type: 'complete' }),
    sieControl: () => options.sieControl ?? 0,
    debug: () => {},
  };
  const out = options.out ?? false;
  const number = options.endpoint ?? ENDPOINT;
  const controlOffset = IN_CONTROL + (out ? 4 : 0);
  const bufferControlOffset = 0x80 + number * 8 + (out ? 4 : 0);
  const base = number === 0 ? 0x100 : BUFFER_BASE;
  const interrupt = options.interrupt ?? 'buffer';
  if (number !== 0) {
    view.setUint32(
      controlOffset,
      ((options.doubleBuffered ? EP_DOUBLE_BUFFERED : 0) |
        (interrupt === 'buffer' || interrupt === 'both' ? EP_INT_PER_BUFFER : 0) |
        (interrupt === 'double' || interrupt === 'both' ? EP_INT_PER_DOUBLE_BUFFER : 0) |
        base) >>>
        0,
      true,
    );
  }
  const endpoint = new UsbDeviceEndpoint(number, out, dpram, host);
  return {
    endpoint,
    events,
    bytes,
    base,
    /** 버퍼 제어 레지스터에 값을 쓰고 모듈에 알린다. 버스가 DPRAM 쓰기 뒤에 하는 일과 같다. */
    writeBufferControl(value: number) {
      view.setUint32(bufferControlOffset, value >>> 0, true);
      endpoint.bufferControlWritten();
    },
    bufferControl: () => view.getUint32(bufferControlOffset, true),
    /** buf0·buf1 데이터 영역에 바이트를 채운다. */
    fill(half: 0 | 1, data: number[]) {
      bytes.set(data, base + half * 64);
    },
  };
}

const writes = (events: HostEvent[]) =>
  events
    .filter((event) => event.type === 'write')
    .map((event) => (event as { data: number[] }).data);

describe('UsbDeviceEndpoint: IN 전송', () => {
  let env: ReturnType<typeof setup>;

  describe('단일 버퍼', () => {
    beforeEach(() => {
      env = setup();
    });

    it('AVAILABLE과 FULL이 모두 켜져 있으면 buf0 데이터를 호스트에 보낸다', () => {
      env.fill(0, [1, 2, 3]);
      env.writeBufferControl(AVAILABLE0 | FULL0 | 3);
      expect(writes(env.events)).toEqual([[1, 2, 3]]);
    });

    it('FULL이 꺼져 있으면 보내지 않는다', () => {
      env.fill(0, [1, 2, 3]);
      env.writeBufferControl(AVAILABLE0 | 3);
      expect(env.events).toEqual([]);
      // 보내지 않았으므로 AVAILABLE도 그대로다.
      expect(env.bufferControl() & AVAILABLE0).toBe(AVAILABLE0);
    });

    it('AVAILABLE이 꺼져 있으면 보내지 않는다', () => {
      env.writeBufferControl(FULL0 | 3);
      expect(env.events).toEqual([]);
    });

    it('보낸 뒤 AVAILABLE·FULL을 지우고 길이·PID·LAST_BUFF만 남기며 나머지는 0으로 쓴다', () => {
      const stall = 1 << 11;
      env.writeBufferControl(AVAILABLE0 | FULL0 | PID0 | LAST0 | stall | 5);
      expect(env.bufferControl()).toBe(PID0 | LAST0 | 5);
    });

    it('buf1 쪽 비트가 켜져 있어도 buf1을 보지 않는다', () => {
      env.fill(1, [9, 9]);
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1 | AVAILABLE1 | FULL1 | (2 << 16));
      expect(writes(env.events)).toEqual([[0]]);
      // buf1 쪽은 손대지 않는다.
      expect(env.bufferControl() >>> 16).toBe((AVAILABLE0 | FULL0 | 2) >>> 0);
    });

    it('연속으로 보내도 항상 buf0을 쓴다', () => {
      env.fill(0, [7]);
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
      expect(writes(env.events)).toEqual([[7], [7]]);
    });
  });

  describe('이중 버퍼', () => {
    beforeEach(() => {
      env = setup({ doubleBuffered: true });
      env.fill(0, [0xa0, 0xa1]);
      env.fill(1, [0xb0, 0xb1, 0xb2]);
    });

    it('buf0이 먼저 나가고 그다음 buf1이 나간다', () => {
      env.writeBufferControl((AVAILABLE1 | FULL1 | (3 << 16) | AVAILABLE0 | FULL0 | 2) >>> 0);
      expect(writes(env.events)).toEqual([
        [0xa0, 0xa1],
        [0xb0, 0xb1, 0xb2],
      ]);
    });

    it('두 버퍼를 보낸 뒤 각 절반에 길이·PID·LAST_BUFF만 남긴다', () => {
      env.writeBufferControl(
        (AVAILABLE1 | FULL1 | PID1 | LAST1 | (3 << 16) | AVAILABLE0 | FULL0 | 2) >>> 0,
      );
      expect(env.bufferControl()).toBe((PID1 | LAST1 | (3 << 16) | 2) >>> 0);
    });

    it('buf0이 준비되지 않았으면 buf1만 준비돼도 보내지 않는다', () => {
      env.writeBufferControl((AVAILABLE1 | FULL1 | (3 << 16)) >>> 0);
      expect(env.events).toEqual([]);
    });

    it('buf0을 준비하면 그제서야 buf0, buf1 순으로 나간다', () => {
      env.writeBufferControl((AVAILABLE1 | FULL1 | (3 << 16)) >>> 0);
      env.writeBufferControl((AVAILABLE1 | FULL1 | (3 << 16) | AVAILABLE0 | FULL0 | 2) >>> 0);
      expect(writes(env.events)).toEqual([
        [0xa0, 0xa1],
        [0xb0, 0xb1, 0xb2],
      ]);
    });

    it('한 번에 하나씩 채워도 buf0 → buf1 → buf0 순서로 번갈아 나간다', () => {
      env.writeBufferControl(AVAILABLE0 | FULL0 | 2);
      env.writeBufferControl((AVAILABLE1 | FULL1 | (3 << 16)) >>> 0);
      env.fill(0, [0xc0]);
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1); // 두 번 보낸 뒤 선택은 다시 buf0
      expect(writes(env.events)).toEqual([[0xa0, 0xa1], [0xb0, 0xb1, 0xb2], [0xc0]]);
    });

    it('선택된 버퍼가 아닌 쪽만 준비돼 있으면 선택된 쪽이 준비될 때까지 기다린다', () => {
      env.writeBufferControl(AVAILABLE0 | FULL0 | 2); // buf0 전송, 다음 선택은 buf1
      env.writeBufferControl(AVAILABLE0 | FULL0 | 2); // buf0만 다시 준비
      expect(writes(env.events)).toEqual([[0xa0, 0xa1]]);
    });
  });
});

describe('UsbDeviceEndpoint: OUT 전송', () => {
  let env: ReturnType<typeof setup>;

  const reads = (events: HostEvent[]) =>
    events
      .filter((event) => event.type === 'read')
      .map((event) => (event as { length: number }).length);
  const dataAt = (half: 0 | 1, length: number) =>
    Array.from(env.bytes.slice(BUFFER_BASE + half * 64, BUFFER_BASE + half * 64 + length));

  describe('단일 버퍼', () => {
    beforeEach(() => {
      env = setup({ out: true });
    });

    it('AVAILABLE이 켜지면 요청 길이를 알린다', () => {
      env.writeBufferControl(AVAILABLE0 | 8);
      expect(reads(env.events)).toEqual([8]);
    });

    it('호스트 데이터를 buf0에 채우고 FULL을 켜며 AVAILABLE을 지우고 길이를 쓴다', () => {
      env.writeBufferControl(AVAILABLE0 | 8);
      env.endpoint.readDone(new Uint8Array([1, 2, 3]));
      expect(dataAt(0, 3)).toEqual([1, 2, 3]);
      expect(env.bufferControl()).toBe(FULL0 | 3);
      expect(env.events.at(-1)).toEqual({ type: 'done', out: true, buffer: 0 });
    });

    it('길이는 받은 길이와 요청 길이 중 작은 값이다', () => {
      env.writeBufferControl(AVAILABLE0 | 2);
      env.endpoint.readDone(new Uint8Array([1, 2, 3, 4]));
      expect(dataAt(0, 4)).toEqual([1, 2, 0, 0]);
      expect(env.bufferControl() & 0x3ff).toBe(2);
    });

    it('길이와 PID, LAST_BUFF만 남기고 나머지는 0으로 쓴다', () => {
      const stall = 1 << 11;
      env.writeBufferControl(AVAILABLE0 | PID0 | LAST0 | stall | 8);
      env.endpoint.readDone(new Uint8Array([1]));
      expect(env.bufferControl()).toBe(FULL0 | PID0 | LAST0 | 1);
    });

    it('FULL이 켜져 있으면 요청하지 않는다', () => {
      env.writeBufferControl(AVAILABLE0 | FULL0 | 8);
      expect(env.events).toEqual([]);
    });

    it('AVAILABLE 없이 쓰면 요청하지 않는다', () => {
      env.writeBufferControl(8);
      expect(env.events).toEqual([]);
    });

    it('요청 중에 다시 써도 같은 요청을 되풀이하지 않는다', () => {
      env.writeBufferControl(AVAILABLE0 | 8);
      env.writeBufferControl(AVAILABLE0 | 8);
      expect(reads(env.events)).toEqual([8]);
    });

    it('전송이 끝난 뒤 다시 AVAILABLE을 쓰면 새로 요청한다', () => {
      env.writeBufferControl(AVAILABLE0 | 8);
      env.endpoint.readDone(new Uint8Array([1]));
      env.writeBufferControl(AVAILABLE0 | 8);
      expect(reads(env.events)).toEqual([8, 8]);
    });

    it('buf1 쪽 비트가 켜져 있어도 buf1을 요청하지 않고 채우지 않는다', () => {
      env.writeBufferControl(AVAILABLE0 | 8 | AVAILABLE1 | (8 << 16));
      env.endpoint.readDone(new Uint8Array([1, 2]));
      expect(reads(env.events)).toEqual([8]);
      expect(dataAt(1, 2)).toEqual([0, 0]);
      expect(env.bufferControl() >>> 16).toBe(AVAILABLE0 | 8);
    });

    it('AVAILABLE 없이 쓴 뒤 다시 AVAILABLE을 켜도 대기 중인 요청을 되풀이하지 않는다', () => {
      // TinyUSB와 pico-sdk는 길이와 PID를 먼저 쓰고 AVAILABLE을 나중에 켜는 2단계로 쓴다.
      env.writeBufferControl(AVAILABLE0 | 64);
      env.writeBufferControl(64);
      env.writeBufferControl(AVAILABLE0 | 64);
      expect(reads(env.events)).toEqual([64]);
      env.endpoint.readDone(new Uint8Array([1, 2]));
      expect(dataAt(0, 2)).toEqual([1, 2]);
      expect(env.bufferControl() & FULL0).toBe(FULL0);
    });

    it('EP0의 길이 0 OUT 요청은 요청 시점에 AVAILABLE을 지우고 BUFF_STATUS를 올리지 않는다', () => {
      const ep0 = setup({ endpoint: 0, out: true });
      ep0.writeBufferControl(AVAILABLE0 | PID0);
      expect(ep0.bufferControl()).toBe(PID0);
      expect(ep0.events).toEqual([{ type: 'read', length: 0 }]);
    });

    it('EP0의 길이 0이 아닌 OUT 요청은 데이터가 올 때까지 AVAILABLE을 둔다', () => {
      const ep0 = setup({ endpoint: 0, out: true });
      ep0.writeBufferControl(AVAILABLE0 | 8);
      expect(ep0.bufferControl()).toBe(AVAILABLE0 | 8);
    });

    it('길이 0 OUT도 EP0이 아니면 데이터가 올 때까지 AVAILABLE을 둔다', () => {
      env.writeBufferControl(AVAILABLE0);
      expect(env.bufferControl()).toBe(AVAILABLE0);
    });

    it('AVAILABLE이 아닌 절반에 도착한 데이터는 버린다', () => {
      env.endpoint.readDone(new Uint8Array([1, 2]));
      expect(dataAt(0, 2)).toEqual([0, 0]);
      expect(env.events).toEqual([]);
    });
  });

  describe('이중 버퍼', () => {
    beforeEach(() => {
      env = setup({ out: true, doubleBuffered: true });
    });

    it('buf0 요청이 끝난 뒤에 buf1을 요청한다', () => {
      env.writeBufferControl((AVAILABLE1 | (6 << 16) | AVAILABLE0 | 4) >>> 0);
      expect(reads(env.events)).toEqual([4]);
      env.endpoint.readDone(new Uint8Array([1, 2]));
      expect(reads(env.events)).toEqual([4, 6]);
    });

    it('buf1에도 데이터를 채우고 FULL과 길이를 쓴다', () => {
      env.writeBufferControl((AVAILABLE1 | (6 << 16) | AVAILABLE0 | 4) >>> 0);
      env.endpoint.readDone(new Uint8Array([1, 2]));
      env.endpoint.readDone(new Uint8Array([7, 8, 9]));
      expect(dataAt(0, 2)).toEqual([1, 2]);
      expect(dataAt(1, 3)).toEqual([7, 8, 9]);
      expect(env.bufferControl()).toBe((FULL1 | (3 << 16) | FULL0 | 2) >>> 0);
    });

    it('buf0이 아닌 buf1만 준비돼 있으면 요청하지 않는다', () => {
      env.writeBufferControl((AVAILABLE1 | (6 << 16)) >>> 0);
      expect(env.events).toEqual([]);
    });

    it('buf0 → buf1 → buf0 순서로 채운다', () => {
      env.writeBufferControl((AVAILABLE1 | (6 << 16) | AVAILABLE0 | 4) >>> 0);
      env.endpoint.readDone(new Uint8Array([1]));
      env.endpoint.readDone(new Uint8Array([2]));
      env.writeBufferControl(AVAILABLE0 | 4);
      env.endpoint.readDone(new Uint8Array([3]));
      expect(dataAt(0, 1)).toEqual([3]);
      expect(dataAt(1, 1)).toEqual([2]);
    });
  });
});

describe('UsbDeviceEndpoint: RESET_SEL(buffer select 초기화)', () => {
  it('IN: buf1이 선택된 상태에서 RESET_SEL을 쓰면 buf0부터 다시 보낸다', () => {
    const env = setup({ doubleBuffered: true });
    env.fill(0, [0xa0]);
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1); // buf0 전송 뒤 선택은 buf1
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(writes(env.events)).toEqual([[0xa0]]); // buf1을 기다리는 중
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1 | RESET_SEL);
    expect(writes(env.events)).toEqual([[0xa0], [0xa0]]);
  });

  it('IN: 보내지 않는 쓰기에서도 선택을 되돌리고 RESET_SEL 비트를 지운다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1); // 선택은 buf1
    env.writeBufferControl(RESET_SEL);
    expect(env.bufferControl()).toBe(0);
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(writes(env.events)).toHaveLength(2); // 되돌린 buf0에서 바로 보낸다
  });

  it('IN: 단일 버퍼는 RESET_SEL이 있어도 buf0을 쓴다', () => {
    const env = setup();
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1 | RESET_SEL);
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(writes(env.events)).toHaveLength(2);
    expect(env.bufferControl() & RESET_SEL).toBe(0);
  });

  it('OUT: buf1이 선택된 상태에서 RESET_SEL을 쓰면 buf0에 채운다', () => {
    const env = setup({ out: true, doubleBuffered: true });
    env.writeBufferControl(AVAILABLE0 | 4);
    env.endpoint.readDone(new Uint8Array([1])); // 선택은 buf1
    env.writeBufferControl(AVAILABLE0 | 4 | RESET_SEL);
    env.endpoint.readDone(new Uint8Array([2]));
    expect(Array.from(env.bytes.slice(BUFFER_BASE, BUFFER_BASE + 1))).toEqual([2]);
    expect(env.bufferControl() & RESET_SEL).toBe(0);
  });

  it('컨트롤러 리셋은 선택을 buf0으로 되돌린다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1); // 선택은 buf1
    env.endpoint.reset();
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(writes(env.events)).toHaveLength(2);
  });
});

describe('UsbDeviceEndpoint: 끝난 버퍼 통지', () => {
  const doneBuffers = (events: HostEvent[]) =>
    events
      .filter((event) => event.type === 'done')
      .map((event) => (event as { buffer: number }).buffer);

  it('IN 단일 버퍼는 buf0이 끝났다고 알린다', () => {
    const env = setup();
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(doneBuffers(env.events)).toEqual([0]);
  });

  it('IN 이중 버퍼는 두 버퍼가 모두 끝나도 CPU가 처리하기 전에는 첫 버퍼만 알린다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl((AVAILABLE1 | FULL1 | (1 << 16) | AVAILABLE0 | FULL0 | 1) >>> 0);
    expect(doneBuffers(env.events)).toEqual([0]);
  });

  it('CPU가 처리하면 남은 버퍼를 다시 알린다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl((AVAILABLE1 | FULL1 | (1 << 16) | AVAILABLE0 | FULL0 | 1) >>> 0);
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0, 1]);
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0, 1]);
  });

  it('끝난 버퍼가 없을 때 처리해도 알리지 않는다', () => {
    const env = setup({ doubleBuffered: true });
    env.endpoint.statusCleared();
    expect(env.events).toEqual([]);
  });

  it('OUT 이중 버퍼는 buf0, buf1 순으로 알린다', () => {
    const env = setup({ out: true, doubleBuffered: true });
    env.writeBufferControl((AVAILABLE1 | (4 << 16) | AVAILABLE0 | 4) >>> 0);
    env.endpoint.readDone(new Uint8Array([1]));
    env.endpoint.readDone(new Uint8Array([2]));
    expect(doneBuffers(env.events)).toEqual([0]);
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0, 1]);
  });

  it('단일 버퍼는 처리 전에 여러 번 끝나도 한 번 처리하면 더 알리지 않는다', () => {
    const env = setup();
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0]);
  });

  it('리셋하면 처리 대기 중인 버퍼를 버린다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl((AVAILABLE1 | FULL1 | (1 << 16) | AVAILABLE0 | FULL0 | 1) >>> 0);
    env.endpoint.reset();
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0]);
  });
});

describe('UsbDeviceEndpoint: 인터럽트 빈도', () => {
  const doneBuffers = (events: HostEvent[]) =>
    events
      .filter((event) => event.type === 'done')
      .map((event) => (event as { buffer: number }).buffer);
  const both = (AVAILABLE1 | FULL1 | (1 << 16) | AVAILABLE0 | FULL0 | 1) >>> 0;

  it('엔드포인트 제어에 인터럽트 비트가 없으면 BUFF_STATUS를 올리지 않는다', () => {
    const env = setup({ interrupt: 'none' });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(env.events.some((event) => event.type === 'write')).toBe(true);
    expect(doneBuffers(env.events)).toEqual([]);
  });

  it('이중 버퍼에서 2버퍼마다 인터럽트면 두 번째 버퍼가 끝났을 때만 올린다', () => {
    const env = setup({ doubleBuffered: true, interrupt: 'double' });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(doneBuffers(env.events)).toEqual([]);
    env.writeBufferControl((AVAILABLE1 | FULL1 | (1 << 16)) >>> 0);
    expect(doneBuffers(env.events)).toEqual([1]);
  });

  it('단일 버퍼에서는 2버퍼마다 인터럽트 비트가 효과가 없다', () => {
    const env = setup({ interrupt: 'double' });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(doneBuffers(env.events)).toEqual([]);
  });

  it('버퍼마다 인터럽트와 2버퍼마다 인터럽트가 함께 켜져 있으면 버퍼마다 올린다', () => {
    const env = setup({ doubleBuffered: true, interrupt: 'both' });
    env.writeBufferControl(both);
    env.endpoint.statusCleared();
    expect(doneBuffers(env.events)).toEqual([0, 1]);
  });

  it('OUT도 같은 빈도 규칙을 따른다', () => {
    const env = setup({ out: true, doubleBuffered: true, interrupt: 'double' });
    env.writeBufferControl((AVAILABLE1 | (4 << 16) | AVAILABLE0 | 4) >>> 0);
    env.endpoint.readDone(new Uint8Array([1]));
    expect(doneBuffers(env.events)).toEqual([]);
    env.endpoint.readDone(new Uint8Array([2]));
    expect(doneBuffers(env.events)).toEqual([1]);
  });

  describe('EP0은 SIE_CTRL을 따른다', () => {
    const EP0_DOUBLE_BUF = 1 << 30;
    const EP0_INT_1BUF = 1 << 29;
    const EP0_INT_2BUF = 1 << 28;

    it('EP0_INT_1BUF가 켜져 있으면 버퍼마다 올린다', () => {
      const env = setup({ endpoint: 0, sieControl: EP0_INT_1BUF });
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
      expect(doneBuffers(env.events)).toEqual([0]);
    });

    it('EP0_INT_1BUF도 EP0_INT_2BUF도 꺼져 있으면 올리지 않는다', () => {
      const env = setup({ endpoint: 0, sieControl: 0 });
      env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
      expect(doneBuffers(env.events)).toEqual([]);
    });

    it('EP0_DOUBLE_BUF이면 buf1을 0x140에서 쓰고 EP0_INT_2BUF는 두 번째에 올린다', () => {
      const env = setup({
        endpoint: 0,
        sieControl: EP0_DOUBLE_BUF | EP0_INT_2BUF,
      });
      env.fill(0, [0xa0]);
      env.fill(1, [0xb0]);
      env.writeBufferControl(both);
      expect(writes(env.events)).toEqual([[0xa0], [0xb0]]);
      expect(env.base).toBe(0x100);
      expect(doneBuffers(env.events)).toEqual([1]);
    });

    it('EP0_DOUBLE_BUF이 꺼져 있으면 단일 버퍼다', () => {
      const env = setup({ endpoint: 0, sieControl: EP0_INT_1BUF });
      env.writeBufferControl(both);
      expect(writes(env.events)).toHaveLength(1);
    });
  });
});

describe('UsbDeviceEndpoint: LAST_BUFF와 전송 완료', () => {
  const completes = (events: HostEvent[]) => events.filter((event) => event.type === 'complete');

  it('IN: LAST_BUFF가 켜진 버퍼를 보내면 전송 완료를 알린다', () => {
    const env = setup();
    env.writeBufferControl(AVAILABLE0 | FULL0 | LAST0 | 1);
    expect(completes(env.events)).toHaveLength(1);
  });

  it('IN: LAST_BUFF가 없으면 알리지 않는다', () => {
    const env = setup();
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(completes(env.events)).toHaveLength(0);
  });

  it('IN 이중 버퍼: buf1에만 LAST_BUFF가 있으면 buf1을 보낼 때 한 번 알린다', () => {
    const env = setup({ doubleBuffered: true });
    env.writeBufferControl(AVAILABLE0 | FULL0 | 1);
    expect(completes(env.events)).toHaveLength(0);
    env.writeBufferControl((AVAILABLE1 | FULL1 | LAST1 | (1 << 16)) >>> 0);
    expect(completes(env.events)).toHaveLength(1);
  });

  it('OUT: LAST_BUFF가 켜진 버퍼를 받으면 전송 완료를 알린다', () => {
    const env = setup({ out: true });
    env.writeBufferControl(AVAILABLE0 | LAST0 | 8);
    expect(completes(env.events)).toHaveLength(0);
    env.endpoint.readDone(new Uint8Array([1]));
    expect(completes(env.events)).toHaveLength(1);
  });

  it('OUT: LAST_BUFF가 없으면 알리지 않는다', () => {
    const env = setup({ out: true });
    env.writeBufferControl(AVAILABLE0 | 8);
    env.endpoint.readDone(new Uint8Array([1]));
    expect(completes(env.events)).toHaveLength(0);
  });

  it('BUFF_STATUS 인터럽트가 꺼져 있어도 전송 완료는 알린다', () => {
    const env = setup({ interrupt: 'none' });
    env.writeBufferControl(AVAILABLE0 | FULL0 | LAST0 | 1);
    expect(completes(env.events)).toHaveLength(1);
  });
});
