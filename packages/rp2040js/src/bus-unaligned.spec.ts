/**
 * 비정렬 접근을 확인한다: 32비트 비정렬 접근(내림 정렬과 오류 로그), 16비트 홀수 주소 접근.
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
  createRP2040,
  busWarnings,
  injectPeripheral,
  xipMirrorWriteWarning,
} from '../test-utils/bus-test-utils.js';
import { RP2040 } from './rp2040.js';

// 원자적 갱신(peripheral.ts)이 console.warn으로 남기는 경고를 기록한다.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 32비트 비정렬 접근은 오류 로그를 남기고 주소를 4바이트 경계로 내림 정렬해 창에 넘긴다.
// 하드웨어는 비정렬 워드 접근에서 HardFault를 낸다(데이터시트 §2.4.8 표 110 CCR.UNALIGN_TRP).
describe('32비트 비정렬 접근', () => {
  // base 워드에 WORD, base+4 워드에 0x55를 넣는다
  function fillPair(view: DataView, base: number) {
    view.setUint32(base, WORD, true);
    view.setUint32(base + 4, 0x55, true);
  }

  // 비정렬 접근 오류 로그
  function alignmentError(access: 'read from' | 'write to', address: number) {
    return ['RP2040', `${access} address ${address.toString(16)}, which is not 32 bit aligned`];
  }

  it.each([
    {
      name: 'flash XIP',
      address: 0x10000101,
      fill: (rp2040: RP2040) => fillPair(rp2040.flashView, 0x100),
    },
    {
      name: 'XIP 미러',
      address: 0x11000103,
      fill: (rp2040: RP2040) => fillPair(rp2040.flashView, 0x100),
    },
    {
      name: 'SRAM',
      address: 0x20000102,
      fill: (rp2040: RP2040) => fillPair(rp2040.sramView, 0x100),
    },
    {
      // 0x21010005는 sram 오프셋 0x15다. 내림 정렬하면 sram 오프셋 0x14다.
      name: 'SRAM 비스트라이프 미러',
      address: 0x21010005,
      fill: (rp2040: RP2040) => fillPair(rp2040.sramView, 0x14),
    },
    {
      name: 'USB DPRAM',
      address: 0x50100101,
      fill: (rp2040: RP2040) => fillPair(rp2040.usbDPRAMView, 0x100),
    },
    {
      name: '부트 ROM',
      address: 0x101,
      fill: (rp2040: RP2040) => {
        const rom = new Uint32Array(0x42);
        rom[0x40] = WORD;
        rom[0x41] = 0x55;
        rp2040.loadBootrom(rom);
      },
    },
  ])('$name 읽기는 내림 정렬한 워드를 돌려준다', ({ address, fill }) => {
    const rp2040 = createRP2040();
    fill(rp2040);
    expect(rp2040.readUint32(address)).toEqual(WORD);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('read from', address),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'SRAM', address: 0x20000103, view: (rp2040: RP2040) => rp2040.sramView },
    { name: 'USB DPRAM', address: 0x50100102, view: (rp2040: RP2040) => rp2040.usbDPRAMView },
  ])('$name 쓰기는 내림 정렬한 워드에 쓴다', ({ address, view }) => {
    const rp2040 = createRP2040();
    fillPair(view(rp2040), 0x100);
    rp2040.writeUint32(address, VALUE32);
    expect(view(rp2040).getUint32(0x100, true)).toEqual(VALUE32);
    expect(view(rp2040).getUint32(0x104, true)).toEqual(0x55);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', address),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  // 0x10 창 쓰기는 flash를 바꾸지 않는다. 비정렬 오류 로그와 그 폴트 1회만 남고 창 쓰기 경고는 없다.
  it('flash XIP 쓰기는 정렬 오류 로그만 남기고 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    fillPair(rp2040.flashView, 0x100);
    rp2040.writeUint32(0x10000101, VALUE32);
    expect(rp2040.flashView.getUint32(0x100, true)).toEqual(WORD);
    expect(rp2040.flashView.getUint32(0x104, true)).toEqual(0x55);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0x10000101),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    expect(rp2040.busFaults).toBe(1);
  });

  it('flash 끝 3바이트 안의 읽기는 마지막 워드를 읽고 쓰기는 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    fillPair(rp2040.flashView, 0xfffff8);
    expect(rp2040.readUint32(0x10fffffd)).toEqual(0x55);
    rp2040.writeUint32(0x10fffffd, VALUE32);
    expect(rp2040.flashView.getUint32(0xfffff8, true)).toEqual(WORD);
    expect(rp2040.flashView.getUint32(0xfffffc, true)).toEqual(0x55);
    expect(busWarnings(rp2040)).toEqual([]);
  });

  it.each([
    {
      name: 'SRAM',
      address: 0x20041ffd,
      view: (rp2040: RP2040) => rp2040.sramView,
      base: 0x41ff8,
      notified: false,
    },
    {
      name: 'USB DPRAM',
      address: 0x50100ffd,
      view: (rp2040: RP2040) => rp2040.usbDPRAMView,
      base: 0xff8,
      notified: true,
    },
  ])(
    '$name 끝 3바이트 안의 읽기·쓰기는 마지막 워드에 접근한다',
    ({ address, view, base, notified }) => {
      const rp2040 = createRP2040();
      fillPair(view(rp2040), base);
      const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
      expect(rp2040.readUint32(address)).toEqual(0x55);
      rp2040.writeUint32(address, VALUE32);
      expect(view(rp2040).getUint32(base, true)).toEqual(WORD);
      expect(view(rp2040).getUint32(base + 4, true)).toEqual(VALUE32);
      expect(updated.mock.calls).toEqual(notified ? [[0xffc, VALUE32]] : []);
      expect(busWarnings(rp2040)).toEqual([]);
    },
  );

  it('주변장치 읽기·쓰기는 정렬한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint32(0x10101);
    rp2040.writeUint32(0x10102, VALUE32);
    expect(peripheral.reads).toEqual([0x100]);
    expect(peripheral.writes).toEqual([[0x100, VALUE32]]);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('read from', 0x10101),
      alignmentError('write to', 0x10102),
    ]);
  });

  it('USB DPRAM 쓰기는 정렬한 offset으로 컨트롤러에 알린다', () => {
    const rp2040 = createRP2040();
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint32(0x50100101, VALUE32);
    expect(updated.mock.calls).toEqual([[0x100, VALUE32]]);
  });

  it('SIO·PPB 읽기·쓰기는 정렬한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const sioRead = vi.spyOn(rp2040.sio, 'readUint32');
    const sioWrite = vi.spyOn(rp2040.sio, 'writeUint32');
    const ppbRead = vi.spyOn(rp2040.ppb, 'readUint32');
    const ppbWrite = vi.spyOn(rp2040.ppb, 'writeUint32');
    rp2040.readUint32(0xd0000013);
    rp2040.writeUint32(0xd0000011, VALUE32);
    rp2040.readUint32(0xe000ed0b);
    rp2040.writeUint32(0xe000ed09, VALUE32);
    expect(sioRead.mock.calls).toEqual([[0x10]]);
    expect(sioWrite.mock.calls).toEqual([[0x10, VALUE32]]);
    expect(ppbRead.mock.calls).toEqual([[0xd08]]);
    expect(ppbWrite.mock.calls).toEqual([[0xd08, VALUE32]]);
  });

  it('XIP 미러 쓰기는 정렬 오류 로그와 정렬한 주소의 미러 쓰기 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x11000101, VALUE32);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0x11000101),
    ]);
    expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(0x11000100)]);
  });

  it('부호 있는 비정렬 주소는 부호 없는 주소로 로그를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0xd0000011 | 0, WORD);
    expect(rp2040.readUint32(0xd0000013 | 0)).toEqual(WORD);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0xd0000011),
      alignmentError('read from', 0xd0000013),
    ]);
  });
});

// 16비트 홀수 주소. flash 0x10 창의 읽기와 SRAM의 읽기·쓰기는 DataView로 그 주소부터 접근한다.
// flash 쓰기는 워드를 읽고 바꿔 다시 쓴다.
// 다른 창의 읽기는 주소의 비트 1만 보고 하프워드를 고른다.
describe('16비트 홀수 주소 접근', () => {
  it.each([
    { name: 'flash XIP', address: 0x10000101, expected: 0x3322, hex: '0x3322' },
    { name: 'XIP 미러', address: 0x11000101, expected: 0x2211, hex: '0x2211' },
    { name: 'XIP 미러 +3', address: 0x11000103, expected: 0x3433, hex: '0x3433' },
  ])('$name 읽기는 $hex 값을 돌려준다', ({ address, expected }) => {
    const rp2040 = createRP2040();
    rp2040.flashView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint16(address)).toEqual(expected);
    expect(rp2040.logger.error).not.toHaveBeenCalled();
  });

  it('SRAM 읽기는 주소부터 2바이트를 읽는다', () => {
    const rp2040 = createRP2040();
    rp2040.sramView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint16(0x20000101)).toEqual(0x3322);
  });

  it('SRAM +1 쓰기는 주소부터 2바이트를 쓴다', () => {
    const rp2040 = createRP2040();
    rp2040.sramView.setUint32(0x100, WORD, true);
    rp2040.writeUint16(0x20000101, VALUE16);
    expect(rp2040.sramView.getUint32(0x100, true)).toEqual(0x341a2b11);
  });

  it('flash +1 쓰기는 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.flashView.setUint32(0x100, WORD, true);
    rp2040.writeUint16(0x10000101, VALUE16);
    expect(rp2040.flashView.getUint32(0x100, true)).toEqual(WORD);
    expect(rp2040.busFaults).toBe(0);
  });

  it('SRAM +3 쓰기는 다음 워드의 첫 바이트까지 쓴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x20000103, VALUE16);
    expect(rp2040.sram[0x103]).toEqual(0x2b);
    expect(rp2040.sram[0x104]).toEqual(0x1a);
  });

  it('SRAM 마지막 바이트 쓰기는 바이트 둘로 나뉘고 넘친 바이트는 미매핑 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x20041fff, VALUE16);
    expect(rp2040.sram[0x41fff]).toEqual(0x2b);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', 'Read from invalid memory address: 20042000'],
      ['RP2040', 'Write to undefined address: 20042000'],
    ]);
  });

  // 마지막 바이트는 빠른 경로의 범위 검사에서 빠져 워드의 상위 하프워드를 돌려준다
  it.each([
    {
      name: 'flash',
      address: 0x10ffffff,
      view: (rp2040: RP2040) => rp2040.flashView,
      base: 0xfffffc,
    },
    { name: 'SRAM', address: 0x20041fff, view: (rp2040: RP2040) => rp2040.sramView, base: 0x41ffc },
  ])(
    '$name 마지막 바이트 읽기는 마지막 워드의 상위 하프워드를 돌려준다',
    ({ address, view, base }) => {
      const rp2040 = createRP2040();
      view(rp2040).setUint32(base, WORD, true);
      expect(rp2040.readUint16(address)).toEqual(0x3433);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
    },
  );

  it('flash 마지막 바이트 쓰기는 바이트 둘로 나뉘고 flash는 그대로이며 넘친 바이트만 XIP 미러 쓰기 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x10ffffff, VALUE16);
    expect(rp2040.flash[0xffffff]).toEqual(0xff);
    expect(rp2040.flash[0]).toEqual(0xff);
    expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(0x11000000)]);
  });

  it('USB DPRAM 마지막 바이트 쓰기는 바이트 둘로 나뉘고 넘친 바이트는 미매핑 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.usbDPRAMView.setUint32(0xffc, WORD, true);
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint16(0x50100fff, VALUE16);
    expect(rp2040.usbDPRAM[0xfff]).toEqual(0x2b);
    expect(updated.mock.calls).toEqual([[0xffc, 0x2b332211]]);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', 'Read from invalid memory address: 50101000'],
      ['RP2040', 'Write to undefined address: 50101000'],
    ]);
  });
});
