/**
 * 0x10 XIP 창 쓰기와 0x11~0x13 미러 쓰기를 확인한다. 0x10 창 쓰기는 flash를 바꾸지 않는다. 미러 쓰기는 ERR_BADWRITE 규칙을 따른다.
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
  xipMirrorWriteWarning,
} from '../test-utils/bus-test-utils.js';
import { RP2040 } from './rp2040.js';
import { opcodeSTR, opcodeSTRB, opcodeSTRH } from './utils/assembler.js';

// 원자적 갱신(peripheral.ts)이 console.warn으로 남기는 경고를 기록한다.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 데이터시트는 0x10 XIP 창 쓰기를 캐시 항목 삭제로만 설명한다(§2.6.3.2, §2.6.3.6 표 156).
// 소프트웨어가 flash를 읽기 전용 메모리로 다룰 수 있다고 쓴다(§2.6.3). "flash가 바뀌지 않는다"를 직접 쓴 문장은 없고 이는 해석이다.
// 폭과 CTRL.EN 상태에 관계없이 같다는 것은 가정이다. 캐시가 없어 무효화 효과는 모델하지 않는다.
describe('0x10 XIP 창 쓰기', () => {
  const XIP_CTRL = 0x14000000;
  const CTRL_EN = 1 << 0;
  const CTRL_ERR_BADWRITE = 1 << 1;
  const CTRL_POWER_DOWN = 1 << 3;

  /** 0x00~0x1ff를 서로 다른 바이트로 채워 쓰기가 닿으면 보이게 한다. */
  function createFilled() {
    const rp2040 = createRP2040();
    for (let i = 0; i < 0x200; i++) {
      rp2040.flash[i] = (i * 7 + 3) & 0xff;
    }
    return rp2040;
  }

  const flashHead = (rp2040: RP2040) => Array.from(rp2040.flash.subarray(0, 0x200));

  it.each([
    { name: '32비트', write: (rp2040: RP2040) => rp2040.writeUint32(0x10000100, VALUE32) },
    { name: '16비트', write: (rp2040: RP2040) => rp2040.writeUint16(0x10000102, VALUE16) },
    {
      name: '16비트 홀수 주소',
      write: (rp2040: RP2040) => rp2040.writeUint16(0x10000101, VALUE16),
    },
    {
      name: '16비트 워드 경계에 걸침',
      write: (rp2040: RP2040) => rp2040.writeUint16(0x10000103, VALUE16),
    },
    { name: '8비트', write: (rp2040: RP2040) => rp2040.writeUint8(0x10000101, VALUE8) },
  ])('$name 쓰기는 flash를 바꾸지 않고 경고와 버스 폴트를 내지 않는다', ({ write }) => {
    const rp2040 = createFilled();
    const before = flashHead(rp2040);
    write(rp2040);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    expect(rp2040.logger.error).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('창의 첫 워드와 마지막 워드 쓰기도 flash를 바꾸지 않는다', () => {
    const rp2040 = createFilled();
    rp2040.flashView.setUint32(0xfffffc, WORD, true);
    const before = flashHead(rp2040);
    rp2040.writeUint32(0x10000000, VALUE32);
    rp2040.writeUint32(0x10fffffc, VALUE32);
    rp2040.writeUint8(0x10fffffd, VALUE8);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.flashView.getUint32(0xfffffc, true)).toEqual(WORD);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it('쓴 뒤에도 창 읽기는 flash 내용을 돌려준다', () => {
    const rp2040 = createFilled();
    const word = rp2040.flashView.getUint32(0x100, true);
    rp2040.writeUint32(0x10000100, VALUE32);
    expect(rp2040.readUint32(0x10000100)).toEqual(word);
    expect(rp2040.readUint8(0x10000100)).toEqual(word & 0xff);
  });

  it.each([
    { name: '리셋 값(EN 1, ERR_BADWRITE 1)', ctrl: undefined },
    { name: 'EN 0', ctrl: CTRL_ERR_BADWRITE },
    { name: 'ERR_BADWRITE 0', ctrl: CTRL_EN },
    { name: 'POWER_DOWN 1', ctrl: CTRL_POWER_DOWN | CTRL_ERR_BADWRITE },
    { name: '모두 0', ctrl: 0 },
  ])('XIP CTRL이 $name 상태여도 같다', ({ ctrl }) => {
    const rp2040 = createFilled();
    if (ctrl !== undefined) {
      rp2040.writeUint32(XIP_CTRL, ctrl);
    }
    const before = flashHead(rp2040);
    rp2040.writeUint32(0x10000100, VALUE32);
    rp2040.writeUint16(0x10000102, VALUE16);
    rp2040.writeUint8(0x10000101, VALUE8);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  // pico-sdk xip_cache_invalidate_range()는 XIP_BASE+offset에 0을 써 캐시 항목을 지운다(xip_cache.c).
  it('pico-sdk 캐시 무효화 패턴(범위의 모든 워드에 0 쓰기)은 flash를 바꾸지 않는다', () => {
    const rp2040 = createFilled();
    const before = flashHead(rp2040);
    for (let offset = 0; offset < 0x200; offset += 4) {
      rp2040.writeUint32(0x10000000 + offset, 0);
    }
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  describe('0x11~0x13 미러는 ERR_BADWRITE 규칙을 그대로 따른다', () => {
    const mirrors = [
      { name: '0x11 미러', address: 0x11000100 },
      { name: '0x12 미러', address: 0x12000100 },
      { name: '0x13 미러', address: 0x13000100 },
    ];

    it.each(mirrors)(
      'ERR_BADWRITE 1이면 $name 쓰기가 버스 폴트를 올리고 flash는 그대로다',
      ({ address }) => {
        const rp2040 = createFilled();
        const before = flashHead(rp2040);
        rp2040.writeUint32(address, VALUE32);
        expect(flashHead(rp2040)).toEqual(before);
        expect(rp2040.busFaults).toBe(1);
        expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(address)]);
      },
    );

    it.each(mirrors)('ERR_BADWRITE 0이면 $name 쓰기는 조용히 무시한다', ({ address }) => {
      const rp2040 = createFilled();
      rp2040.writeUint32(XIP_CTRL, CTRL_EN);
      const before = flashHead(rp2040);
      rp2040.writeUint32(address, VALUE32);
      expect(flashHead(rp2040)).toEqual(before);
      expect(rp2040.busFaults).toBe(0);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('코어 명령', () => {
    it.each([
      { name: 'STR', opcode: opcodeSTR(0, 1, 0) },
      { name: 'STRH', opcode: opcodeSTRH(0, 1, 0) },
      { name: 'STRB', opcode: opcodeSTRB(0, 1, 0) },
    ])('$name 의 0x10 창 쓰기는 폴트 없이 끝나고 flash를 바꾸지 않는다', ({ opcode }) => {
      const rp2040 = createFilled();
      const before = flashHead(rp2040);
      rp2040.writeUint16(0x20000000, opcode);
      rp2040.core.PC = 0x20000000;
      rp2040.core.registers[0] = VALUE32;
      rp2040.core.registers[1] = 0x10000100;
      rp2040.step();
      expect(rp2040.core.PC).toBe(0x20000002);
      expect(rp2040.core.IPSR).toBe(0);
      expect(rp2040.busFaults).toBe(0);
      expect(flashHead(rp2040)).toEqual(before);
    });
  });
});
