/**
 * GDB 레지스터 배치(`gdb-registers.ts`)의 단독 시험.
 * 칩 없이 코어 대역과 문자열만 쓴다. Vitest의 Node 환경에서 돈다.
 * 번호별 배치, 폭, T05, target XML, lldb 정보는 `gdb-server-registers.spec.ts`가 패킷 수준에서 고정한다.
 * 여기는 module 호출 규약(실패 시 상태 불변, 경고 함수 생략, 낮은 바이트, 정수가 아닌 번호)만 확인한다.
 */
import { describe, expect, it } from 'vitest';
import { type GDBRegisterCore, readRegister, writeRegister } from './gdb-registers.js';

// SYSm 번호는 `cortex-m0-core.ts`의 상수를 쓰지 않고 리터럴로 둔다. 상수 값이 바뀌면 시험이 실패해야 한다.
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

describe('GDB 레지스터 읽기 규약', () => {
  it('경고 함수가 없어도 BASEPRI를 읽을 수 있다', () => {
    const { core } = createFakeCore();
    expect(readRegister(core, 0x14)).toBe('00');
  });

  it('특수 레지스터 값이 폭보다 크면 낮은 바이트만 돌려준다', () => {
    const { core, special } = createFakeCore();
    special.set(SYSM_CONTROL, 0x1234);
    expect(readRegister(core, 0x16)).toBe('34');
  });

  it.each([Number.NaN, 1.5])('정수가 아닌 번호 %s는 undefined다', (regnum) => {
    const { core } = createFakeCore();
    expect(readRegister(core, regnum)).toBeUndefined();
  });
});

describe('GDB 레지스터 쓰기 규약', () => {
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

  it.each([Number.NaN, 1.5])('정수가 아닌 번호 %s는 실패한다', (regnum) => {
    const { core } = createFakeCore();
    expect(writeRegister(core, regnum, Uint8Array.of(0, 0, 0, 0))).toBe(false);
    expect(writeRegister(core, regnum, Uint8Array.of(0))).toBe(false);
  });
});
