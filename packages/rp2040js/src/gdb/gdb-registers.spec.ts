/**
 * GDB 레지스터 배치(`gdb-registers.ts`)의 단독 시험.
 * 칩 없이 코어 대역과 문자열만 쓴다. Vitest의 Node 환경에서 돈다.
 * 서버 패킷 수준의 배치 고정은 `gdb-server-registers.spec.ts`에 있다.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  GDB_TARGET_XML,
  type GDBRegisterCore,
  lldbRegisterInfo,
  readAllRegisters,
  readRegister,
  stopReplyRegisters,
  writeRegister,
} from './gdb-registers.js';

// SYSm 번호는 `cortex-m0-core.ts`의 상수를 쓰지 않고 리터럴로 둔다. 상수 값이 바뀌면 시험이 실패해야 한다.
const SYSM_MSP = 8;
const SYSM_PSP = 9;
const SYSM_PRIMASK = 16;
const SYSM_CONTROL = 20;

/** `DebugPort`가 주는 코어의 레지스터 접점만 흉내 낸다. SP 세터는 하위 2비트를 버린다. */
function createFakeCore() {
  const special = new Map<number, number>();
  const specialWrites: [number, number][] = [];
  const registers = new Uint32Array(16);
  const core = {
    registers,
    xPSR: 0,
    get SP() {
      return registers[13];
    },
    set SP(value: number) {
      registers[13] = value & ~3;
    },
    readSpecialRegister(sysm: number) {
      return special.get(sysm) ?? 0;
    },
    writeSpecialRegister(sysm: number, value: number) {
      specialWrites.push([sysm, value]);
      special.set(sysm, value);
    },
  } satisfies GDBRegisterCore;
  return { core, special, specialWrites };
}

/** 32비트 값을 리틀 엔디언 16진수 8자로 바꾼다. */
function le32(value: number) {
  return [0, 8, 16, 24]
    .map((shift) => ((value >>> shift) & 0xff).toString(16).padStart(2, '0'))
    .join('');
}

describe('GDB 레지스터 읽기', () => {
  it('번호 0~15는 코어 레지스터, 16은 xPSR을 읽는다', () => {
    const { core } = createFakeCore();
    core.registers.forEach((_, index) => (core.registers[index] = 0x100 + index));
    core.xPSR = 0x81000000;
    expect(readRegister(core, 0)).toBe(le32(0x100));
    expect(readRegister(core, 15)).toBe(le32(0x10f));
    expect(readRegister(core, 0x10)).toBe(le32(0x81000000));
  });

  it('번호 0x11·0x12·0x13·0x16은 SYSm으로 특수 레지스터를 읽는다', () => {
    const { core, special } = createFakeCore();
    special.set(SYSM_MSP, 0x20002000);
    special.set(SYSM_PSP, 0x20003000);
    special.set(SYSM_PRIMASK, 1);
    special.set(SYSM_CONTROL, 2);
    expect(readRegister(core, 0x11)).toBe(le32(0x20002000));
    expect(readRegister(core, 0x12)).toBe(le32(0x20003000));
    expect(readRegister(core, 0x13)).toBe('01');
    expect(readRegister(core, 0x16)).toBe('02');
  });

  it('BASEPRI(0x14)와 faultmask(0x15)는 0을 1바이트로 돌려주고 경고를 한 번씩 남긴다', () => {
    const { core } = createFakeCore();
    const warn = vi.fn();
    expect(readRegister(core, 0x14, warn)).toBe('00');
    expect(readRegister(core, 0x15, warn)).toBe('00');
    expect(warn.mock.calls).toEqual([['TODO BASEPRI'], ['TODO faultmask']]);
  });

  it('경고 함수가 없어도 BASEPRI를 읽을 수 있다', () => {
    const { core } = createFakeCore();
    expect(readRegister(core, 0x14)).toBe('00');
  });

  it('특수 레지스터 값이 폭보다 크면 낮은 바이트만 돌려준다', () => {
    const { core, special } = createFakeCore();
    special.set(SYSM_CONTROL, 0x1234);
    expect(readRegister(core, 0x16)).toBe('34');
  });

  it.each([-1, 0x17, Number.NaN, 1.5])('없는 번호 %s는 undefined다', (regnum) => {
    const { core } = createFakeCore();
    expect(readRegister(core, regnum)).toBeUndefined();
  });

  it('전체 읽기는 r0~r15와 xPSR을 워드 17개로 잇는다', () => {
    const { core } = createFakeCore();
    core.registers.forEach((_, index) => (core.registers[index] = 0x100 + index));
    core.xPSR = 0x81000000;
    const expected = Array.from({ length: 16 }, (_, index) => le32(0x100 + index)).join('');
    expect(readAllRegisters(core)).toBe(expected + le32(0x81000000));
  });

  it('정지 응답용 목록은 두 자리 16진 번호와 값을 `;`로 잇는다', () => {
    const { core } = createFakeCore();
    core.registers.forEach((_, index) => (core.registers[index] = index));
    core.xPSR = 0x81000000;
    const pairs = stopReplyRegisters(core).split(';');
    expect(pairs).toHaveLength(17);
    expect(pairs[0]).toBe(`00:${le32(0)}`);
    expect(pairs[10]).toBe(`0a:${le32(10)}`);
    expect(pairs[16]).toBe(`10:${le32(0x81000000)}`);
  });
});

describe('GDB 레지스터 쓰기', () => {
  const word = (value: number) =>
    Uint8Array.from(le32(value).match(/../g)!, (b) => parseInt(b, 16));

  it('번호 0~12·14·15는 코어 레지스터 배열에 쓴다', () => {
    const { core } = createFakeCore();
    expect(writeRegister(core, 4, word(0x12345678))).toBe(true);
    expect(writeRegister(core, 15, word(0x20000002))).toBe(true);
    expect(core.registers[4]).toBe(0x12345678);
    expect(core.registers[15]).toBe(0x20000002);
  });

  it('번호 13은 SP 세터로 써서 하위 2비트를 버린다', () => {
    const { core } = createFakeCore();
    writeRegister(core, 13, word(0x20001003));
    expect(core.registers[13]).toBe(0x20001000);
  });

  it('번호 0x10은 xPSR에 쓴다', () => {
    const { core } = createFakeCore();
    writeRegister(core, 0x10, word(0xa0000005));
    expect(core.xPSR).toBe(0xa0000005);
  });

  it('번호 0x11·0x12·0x13·0x16은 SYSm으로 특수 레지스터에 쓴다', () => {
    const { core, specialWrites } = createFakeCore();
    writeRegister(core, 0x11, word(0x20004000));
    writeRegister(core, 0x12, word(0x20005000));
    writeRegister(core, 0x13, Uint8Array.of(1));
    writeRegister(core, 0x16, Uint8Array.of(2));
    expect(specialWrites).toEqual([
      [SYSM_MSP, 0x20004000],
      [SYSM_PSP, 0x20005000],
      [SYSM_PRIMASK, 1],
      [SYSM_CONTROL, 2],
    ]);
  });

  it('BASEPRI(0x14)와 faultmask(0x15) 쓰기는 값을 버리고 경고를 남기며 성공으로 답한다', () => {
    const { core, specialWrites } = createFakeCore();
    const warn = vi.fn();
    expect(writeRegister(core, 0x14, Uint8Array.of(0xff), warn)).toBe(true);
    expect(writeRegister(core, 0x15, Uint8Array.of(1), warn)).toBe(true);
    expect(warn.mock.calls).toEqual([['TODO BASEPRI'], ['TODO faultmask']]);
    expect(specialWrites).toEqual([]);
  });

  it.each([
    [0, 1],
    [0, 5],
    [0x12, 1],
    [0x13, 4],
    [0x16, 0],
  ])('번호 %i에 %i바이트를 쓰면 실패하고 아무것도 바꾸지 않는다', (regnum, length) => {
    const { core, specialWrites } = createFakeCore();
    expect(writeRegister(core, regnum, new Uint8Array(length).fill(0xff))).toBe(false);
    expect(core.registers.every((value) => value === 0)).toBe(true);
    expect(specialWrites).toEqual([]);
  });

  it.each([-1, 0x17, Number.NaN])('없는 번호 %s는 실패한다', (regnum) => {
    const { core } = createFakeCore();
    expect(writeRegister(core, regnum, word(0))).toBe(false);
    expect(writeRegister(core, regnum, Uint8Array.of(0))).toBe(false);
  });
});

describe('GDB target XML과 lldb 정보', () => {
  const regs = Array.from(
    GDB_TARGET_XML.matchAll(/<reg name="(\w+)" bitsize="(\d+)" regnum="(\d+)"/g),
  );

  it('target XML의 regnum은 0부터 22까지 빠짐없이 이어진다', () => {
    expect(regs.map((match) => Number(match[3]))).toEqual(Array.from({ length: 23 }, (_, i) => i));
  });

  it('target XML은 feature 둘로 일반 레지스터와 시스템 레지스터를 나눈다', () => {
    const features = Array.from(
      GDB_TARGET_XML.matchAll(/<feature name="([\w.-]+)">/g),
      (m) => m[1],
    );
    expect(features).toEqual(['org.gnu.gdb.arm.m-profile', 'org.gnu.gdb.arm.m-system']);
    const system = GDB_TARGET_XML.split('<feature name="org.gnu.gdb.arm.m-system">')[1];
    expect(Array.from(system.matchAll(/regnum="(\d+)"/g), (m) => Number(m[1]))).toEqual([
      17, 18, 19, 20, 21, 22,
    ]);
  });

  it('target XML의 비트 폭은 primask 1, basepri 8, faultmask 1, control 2다', () => {
    const widths = new Map(regs.map((match) => [match[1], Number(match[2])]));
    expect(widths.get('primask')).toBe(1);
    expect(widths.get('basepri')).toBe(8);
    expect(widths.get('faultmask')).toBe(1);
    expect(widths.get('control')).toBe(2);
    expect(widths.get('msp')).toBe(32);
  });

  it('lldb 정보의 offset은 번호 × 4이고 gcc·dwarf 번호는 레지스터 번호다', () => {
    for (let index = 0; index <= 16; index++) {
      const info = lldbRegisterInfo(index)!;
      expect(info).toContain(`offset:${index * 4};`);
      expect(info).toContain(`gcc:${index};dwarf:${index};`);
    }
  });

  it('lldb는 xPSR을 cpsr 이름과 flags 역할로 알린다', () => {
    expect(lldbRegisterInfo(16)).toContain('name:cpsr;');
    expect(lldbRegisterInfo(16)).toContain('generic:flags;alt-name:psr;');
  });

  it('lldb 정보는 번호 17부터 없다', () => {
    expect(lldbRegisterInfo(17)).toBeUndefined();
    expect(lldbRegisterInfo(-1)).toBeUndefined();
  });
});
