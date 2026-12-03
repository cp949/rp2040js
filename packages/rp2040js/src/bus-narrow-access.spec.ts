/**
 * 좁은 접근의 부작용과 주소 표현을 확인한다: 8·16비트 접근이 주변장치·SIO·DPRAM·PPB에 미치는 영향, 부호 있는 주소와 2^32 이상 주소.
 * 경계: 부호 있는 주소는 좁은 접근 쓰기를 함께 쓰므로 이 파일에 둔다.
 *
 * 공통 전제: 메모리 맵 주소 창별 8·16·32비트 읽기·쓰기를 `RP2040.readUintN`·`writeUintN`으로 검사한다.
 * Vitest의 Node 환경에서 칩 모델만 만들고 CPU는 실행하지 않는다.
 * 하드웨어와 다르게 둔 동작도 현재 계약으로 고정한다.
 * 주소는 데이터시트의 값을 리터럴로 쓴다. `bus.ts`의 주소 상수가 바뀌면 테스트가 실패하게 한다.
 * 주소 창 표와 폭 정책은 `docs/design/02-bus.md`에 있다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORD,
  VALUE32,
  VALUE16,
  VALUE8,
  createRP2040,
  busWarnings,
  injectPeripheral,
  narrowWriteWarning,
} from '../test-utils/bus-test-utils.js';
import { RP2040 } from './rp2040.js';

// 원자적 갱신(peripheral.ts)이 console.warn으로 남기는 경고를 기록한다.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 좁은 접근의 부작용. 주변장치·SIO·DPRAM의 좁은 읽기와 주변장치·DPRAM의 좁은 쓰기는 32비트 접근으로 바뀐다.
// SIO·PPB의 좁은 쓰기는 레지스터에 닿지 않는다.
describe('좁은 접근의 부작용', () => {
  it('주변장치 8·16비트 읽기는 정렬한 offset으로 32비트를 읽는다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint8(0x10103);
    rp2040.readUint16(0x10102);
    expect(peripheral.reads).toEqual([0x100, 0x100]);
  });

  it('주변장치 원자적 별칭 읽기는 별칭 비트를 포함한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint32(0x13100);
    expect(peripheral.reads).toEqual([0x3100]);
  });

  it.each([
    ['XOR', 0x11100, 1],
    ['SET', 0x12100, 2],
    ['CLR', 0x13100, 3],
  ])('주변장치 %s 별칭 8·16비트 쓰기는 별칭 종류를 유지한다', (_, address, atomicType) => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    const atomic = vi.spyOn(peripheral, 'writeUint32Atomic');
    rp2040.writeUint8(address + 1, VALUE8);
    rp2040.writeUint16(address + 2, VALUE16);
    expect(atomic.mock.calls).toEqual([
      [0x100, 0x3c3c3c3c, atomicType],
      [0x100, 0x1a2b1a2b, atomicType],
    ]);
  });

  it('USB DPRAM 8·16비트 쓰기는 정렬한 offset과 바뀐 워드로 컨트롤러에 알린다', () => {
    const rp2040 = createRP2040();
    rp2040.usbDPRAMView.setUint32(0x100, WORD, true);
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint8(0x50100101, VALUE8);
    rp2040.writeUint16(0x50100102, VALUE16);
    expect(updated.mock.calls).toEqual([
      [0x100, 0x34333c11],
      [0x100, 0x1a2b3c11],
    ]);
  });

  // 데이터시트 §2.4.3.4: 0xd0000000~0xefffffff는 워드 접근만 지원한다.
  // 읽기-수정-쓰기는 SPINLOCK0를 읽어 잠금을 잡은 뒤 다시 써서 풀었다.
  it.each([
    [8, (rp2040: RP2040) => rp2040.writeUint8(0xd0000100, 0)],
    [16, (rp2040: RP2040) => rp2040.writeUint16(0xd0000100, 0)],
  ] as const)('SIO %i비트 쓰기는 SPINLOCK0를 읽거나 쓰지 않고 경고한다', (width, write) => {
    const rp2040 = createRP2040();
    expect(rp2040.readUint32(0xd0000100)).toEqual(1);
    const sioRead = vi.spyOn(rp2040.sio, 'readUint32');
    const sioWrite = vi.spyOn(rp2040.sio, 'writeUint32');
    write(rp2040);
    expect(sioRead).not.toHaveBeenCalled();
    expect(sioWrite).not.toHaveBeenCalled();
    expect(rp2040.sio.spinLock).toEqual(1);
    expect(busWarnings(rp2040)).toEqual([narrowWriteWarning(width, 0xd0000100)]);
  });

  // 데이터시트 §2.4.4.1·§2.4.5.1: 시스템 제어·NVIC 레지스터의 하프워드·바이트 접근은 Unpredictable이다.
  it('PPB 8·16비트 쓰기는 레지스터를 읽거나 쓰지 않고 경고한다', () => {
    const rp2040 = createRP2040();
    const ppbRead = vi.spyOn(rp2040.ppb, 'readUint32');
    const ppbWrite = vi.spyOn(rp2040.ppb, 'writeUint32');
    rp2040.writeUint8(0xe000ed09, VALUE8);
    rp2040.writeUint16(0xe000ed0a, VALUE16);
    expect(ppbRead).not.toHaveBeenCalled();
    expect(ppbWrite).not.toHaveBeenCalled();
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(8, 0xe000ed09),
      narrowWriteWarning(16, 0xe000ed0a),
    ]);
  });

  it.each([
    { name: 'SIO 앞', address: 0xcffffffc },
    { name: 'PPB 범위 뒤', address: 0xf0000000 },
  ])('$name 주소의 8비트 쓰기는 미매핑 읽기-수정-쓰기 경고를 남긴다', ({ address }) => {
    const rp2040 = createRP2040();
    rp2040.writeUint8(address, VALUE8);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', `Read from invalid memory address: ${address.toString(16)}`],
      ['RP2040', `Write to undefined address: ${address.toString(16)}`],
    ]);
  });

  it('PPB 창 밖의 0xe0 주소 8비트 쓰기도 경고 후 무시한다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint8(0xe0000000, VALUE8);
    expect(busWarnings(rp2040)).toEqual([narrowWriteWarning(8, 0xe0000000)]);
  });
});

// 호출자는 부호 있는 32비트 정수로 주소를 넘길 수 있다. 같은 부호 없는 주소로 접근해야 한다.
// CPU의 레지스터 오프셋 LDR·STR은 두 레지스터의 합을 넘기므로 2^32 이상 주소도 온다.
describe('부호 있는 주소와 2^32 이상 주소', () => {
  it('0xd0000010 | 0으로 SIO GPIO_OUT을 읽고 쓰고, 8·16비트 쓰기는 부호 없는 주소로 경고한다', () => {
    const rp2040 = createRP2040();
    const address = 0xd0000010 | 0;
    rp2040.writeUint32(address, WORD);
    expect(rp2040.readUint32(address)).toEqual(WORD);
    expect(rp2040.readUint16(address + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(address + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    rp2040.writeUint16(address + 2, VALUE16);
    rp2040.writeUint8(address + 1, VALUE8);
    expect(rp2040.sio.gpioValue).toEqual(WORD);
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(16, 0xd0000012),
      narrowWriteWarning(8, 0xd0000011),
    ]);
  });

  it('0xe000ed08 | 0으로 PPB VTOR을 8·16비트로 읽고, 8·16비트 쓰기는 부호 없는 주소로 경고한다', () => {
    const rp2040 = createRP2040();
    const address = 0xe000ed08 | 0;
    rp2040.core.VTOR = WORD;
    expect(rp2040.readUint16(address + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(address + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    rp2040.writeUint16(address + 2, VALUE16);
    rp2040.writeUint8(address + 1, VALUE8);
    expect(rp2040.core.VTOR).toEqual(WORD);
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(16, 0xe000ed0a),
      narrowWriteWarning(8, 0xe000ed09),
    ]);
  });

  // 정렬한 2^32 이상 주소는 2^32로 나눈 나머지 주소와 같게 접근한다.
  // 홀수 주소의 16비트 읽기는 빠른 경로를 놓쳐 결과가 달라지므로 고정하지 않는다.
  it('SRAM 2^32 이상 주소는 2^32로 나눈 나머지 주소로 읽고 쓴다', () => {
    const rp2040 = createRP2040();
    const base = 0x1_2000_0100;
    rp2040.sramView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint32(base)).toEqual(WORD);
    expect(rp2040.readUint16(base + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(base + 1)).toEqual(0x22);
    rp2040.writeUint16(base + 2, VALUE16);
    rp2040.writeUint8(base + 1, VALUE8);
    expect(rp2040.sramView.getUint32(0x100, true)).toEqual(0x1a2b3c11);
    rp2040.writeUint16(base + 3, VALUE16);
    expect(rp2040.sram[0x103]).toEqual(0x2b);
    expect(rp2040.sram[0x104]).toEqual(0x1a);
    rp2040.writeUint32(base + 8, VALUE32);
    expect(rp2040.sramView.getUint32(0x108, true)).toEqual(VALUE32);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it('XIP 미러 2^32 이상 주소는 flash 배열을 읽는다', () => {
    const rp2040 = createRP2040();
    const base = 0x1_1100_0100;
    rp2040.flashView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint32(base)).toEqual(WORD);
    expect(rp2040.readUint16(base + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(base + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });
});
