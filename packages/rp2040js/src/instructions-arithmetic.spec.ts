// Thumb 산술·비교 명령의 결과값과 N·Z·C·V 플래그를 확인한다: adcs, add·adds, adr, cmp·cmn, muls, rsbs, sbcs, sub·subs.
// 경계: SP·PC를 대상으로 하는 add는 이 파일에 둔다. mov·movs는 레지스터 이동이라 instructions-branch-system.spec.ts에 둔다.
// 환경에 따라 에뮬레이터에서, TEST_GDB_SERVER가 있으면 GDB로 연결한 실물 칩에서 실행한다.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../test-utils/create-test-driver.js';
import {
  ip,
  pc,
  r0,
  r1,
  r11,
  r12,
  r2,
  r3,
  r4,
  r5,
  r6,
  r7,
  r8,
  sp,
  runSingleInstruction,
} from '../test-utils/instructions-test-utils.js';
import { ICortexRegisters, ICortexTestDriver } from '../test-utils/test-driver.js';
import {
  opcodeADCS,
  opcodeADDS1,
  opcodeADDS2,
  opcodeADDSreg,
  opcodeADDreg,
  opcodeADDsp2,
  opcodeADDspPlusImm,
  opcodeADR,
  opcodeCMN,
  opcodeCMPimm,
  opcodeCMPregT1,
  opcodeCMPregT2,
  opcodeMULS,
  opcodeNOP,
  opcodeRSBS,
  opcodeSBCS,
  opcodeSUBS1,
  opcodeSUBS2,
  opcodeSUBSreg,
  opcodeSUBsp,
} from './utils/assembler.js';

describe('Cortex-M0+ Instruction Set', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  const runSingle = (opcode: number, initial: Partial<ICortexRegisters> = {}) =>
    runSingleInstruction(cpu, opcode, initial);

  it('should execute `adcs r5, r4` instruction', async () => {
    const registers = await runSingle(opcodeADCS(r5, r4), { r4: 55, r5: 66, C: true });
    expect(registers.r5).toEqual(122);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute `adcs r5, r4` instruction and set negative/overflow flags', async () => {
    const registers = await runSingle(opcodeADCS(r5, r4), {
      r4: 0x7fffffff, // Max signed INT32
      r5: 0,
      C: true,
    });
    expect(registers.r5).toEqual(0x80000000);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should set the overflow flag for `adcs r5, r4` when r5 + carry overflows', async () => {
    const registers = await runSingle(opcodeADCS(r5, r4), { r4: 0, r5: 0x7fffffff, C: true });
    expect(registers.r5).toEqual(0x80000000);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should not set the overflow flag when executing `adcs r3, r2` adding 0 to 0 with carry', async () => {
    const registers = await runSingle(opcodeADCS(r3, r2), { r2: 0, r3: 0, C: true, Z: true });
    expect(registers.r3).toEqual(1);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should set the zero, carry and overflow flag when executing `adcs r0, r0` adding 0x80000000 to 0x80000000', async () => {
    const registers = await runSingle(opcodeADCS(r0, r0), { r0: 0x80000000, C: false });
    expect(registers.r0).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(true);
  });

  it('should execute a `add sp, 0x10` instruction', async () => {
    const registers = await runSingle(opcodeADDsp2(0x10), { sp: 0x10000040 });
    expect(registers.sp).toEqual(0x10000050);
  });

  it('should execute a `add r1, sp, #4` instruction', async () => {
    const registers = await runSingle(opcodeADDspPlusImm(r1, 0x10), { sp: 0x54, r1: 0 });
    expect(registers.sp).toEqual(0x54);
    expect(registers.r1).toEqual(0x64);
  });

  it('should execute `adds r1, r2, #3` instruction', async () => {
    const registers = await runSingle(opcodeADDS1(r1, r2, 3), { r2: 2 });
    expect(registers.r1).toEqual(5);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute `adds r1, #1` instruction', async () => {
    const registers = await runSingle(opcodeADDS2(r1, 1), { r1: 0xffffffff });
    expect(registers.r1).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute `adds r1, r2, r7` instruction', async () => {
    const registers = await runSingle(opcodeADDSreg(r1, r2, r7), { r2: 2, r7: 27 });
    expect(registers.r1).toEqual(29);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute `adds r4, r4, r2` instruction', async () => {
    const registers = await runSingle(opcodeADDSreg(r4, r4, r2), {
      r2: 0x74bc8000,
      r4: 0x43740000,
    });
    expect(registers.r4).toEqual(0xb8308000);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should execute `adds r1, r1, r1` instruction', async () => {
    const registers = await runSingle(opcodeADDSreg(r1, r1, r1), { r1: 0xbf8d1424, C: true });
    expect(registers.r1).toEqual(0x7f1a2848);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(true);
  });

  it('should execute `add r1, ip` instruction', async () => {
    const registers = await runSingle(opcodeADDreg(r1, ip), { r1: 66, r12: 44 });
    expect(registers.r1).toEqual(110);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should not update the flags following `add r3, r12` instruction (encoding T2)', async () => {
    const registers = await runSingle(opcodeADDreg(r3, r12), { r3: 0x00002000, r12: 0xffffe000 });
    expect(registers.r3).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute `add sp, r8` instruction and not update the flags', async () => {
    const registers = await runSingle(opcodeADDreg(sp, r8), { sp: 0x20030000, Z: true, r8: 0x13 });
    expect(registers.sp).toEqual(0x20030010);
    expect(registers.Z).toEqual(true); // assert it didn't update the flags
  });

  it('should execute `add pc, r8` instruction', async () => {
    const registers = await runSingle(opcodeADDreg(pc, r8), { r8: 0x11 });
    expect(registers.pc).toEqual(0x20000014);
  });

  it('should execute `add r7, pc` instruction with correct PC+4 value (word-aligned)', async () => {
    const registers = await runSingle(opcodeADDreg(r7, pc), { r7: 0 });
    // PC value used by ADD should be instruction address + 4
    expect(registers.r7).toEqual(0x20000004);
  });

  it('should execute `add r7, pc` instruction with correct PC+4 value (half-word-aligned)', async () => {
    await cpu.setPC(0x20000000);
    await cpu.writeUint16(0x20000000, opcodeNOP());
    await cpu.writeUint16(0x20000002, opcodeADDreg(r7, pc));
    await cpu.setRegisters({ r7: 0 });
    await cpu.singleStep();
    await cpu.singleStep();
    const registers = await cpu.readRegisters();
    // PC value used by ADD should be instruction address + 4 (no word-alignment)
    expect(registers.r7).toEqual(0x20000006);
  });

  it('should execute `adr r4, #0x50` instruction and set the overflow flag correctly', async () => {
    const registers = await runSingle(opcodeADR(r4, 0x50));
    expect(registers.r4).toEqual(0x20000054);
  });

  it('should execute an `cmn r5, r2` instruction', async () => {
    const registers = await runSingle(opcodeCMN(r7, r2), { r2: 1, r7: -2 });
    expect(registers.r2).toEqual(1);
    expect(registers.r7).toEqual(-2 >>> 0);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute an `cmp r5, #66` instruction', async () => {
    const registers = await runSingle(opcodeCMPimm(r5, 66), { r5: 60 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should correctly set carry flag when executing `cmp r0, #0`', async () => {
    const registers = await runSingle(opcodeCMPimm(r0, 0), { r0: 0x80010133 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute an `cmp r5, r0` instruction', async () => {
    const registers = await runSingle(opcodeCMPregT1(r5, r0), { r5: 60, r0: 56 });
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute an `cmp r2, r0` instruction and not set any flags when r0=0xb71b0000 and r2=0x00b71b00', async () => {
    const registers = await runSingle(opcodeCMPregT1(r2, r0), { r0: 0xb71b0000, r2: 0x00b71b00 });
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should correctly set carry flag when executing `cmp r11, r3` instruction', async () => {
    const registers = await runSingle(opcodeCMPregT2(r11, r3), { r3: 0x00000008, r11: 0xffffffff });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute an `cmp ip, r6` instruction', async () => {
    const registers = await runSingle(opcodeCMPregT2(ip, r6), { r6: 56, r12: 60 });
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should set flags N C when executing `cmp r11, r3` instruction when r3=0 and r11=0x80000000', async () => {
    const registers = await runSingle(opcodeCMPregT2(r11, r3), { r3: 0, r11: 0x80000000 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should set flags N V when executing `cmp r3, r7` instruction when r3=0 and r7=0x80000000', async () => {
    const registers = await runSingle(opcodeCMPregT1(r3, r7), { r3: 0, r7: 0x80000000 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should set flags N V when executing `cmp r11, r3` instruction when r3=0x80000000 and r11=0', async () => {
    const registers = await runSingle(opcodeCMPregT2(r11, r3), { r3: 0x80000000, r11: 0 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should set flags N C when executing `cmp r3, r7` instruction when r3=0x80000000 and r7=0', async () => {
    const registers = await runSingle(opcodeCMPregT1(r3, r7), { r3: 0x80000000, r7: 0 });
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute a `muls r0, r2` instruction', async () => {
    const registers = await runSingle(opcodeMULS(r0, r2), { r0: 5, r2: 1000000 });
    expect(registers.r2).toEqual(5000000);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
  });

  it('should execute a muls instruction with large 32-bit numbers and produce the correct result', async () => {
    const registers = await runSingle(opcodeMULS(r0, r2), { r0: 2654435769, r2: 340573321 });
    expect(registers.r2).toEqual(1);
  });

  it('should execute a `muls r0, r2` instruction and set the Z flag when the result is zero', async () => {
    const registers = await runSingle(opcodeMULS(r0, r2), { r0: 0, r2: 1000000 });
    expect(registers.r2).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
  });

  it('should execute a `muls r0, r2` instruction and set the N flag when the result is negative', async () => {
    const registers = await runSingle(opcodeMULS(r0, r2), { r0: -1, r2: 1000000 });
    expect(registers.r2).toEqual(-1000000 >>> 0);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
  });

  it('`rsbs r0, r3`는 r3=100이면 -100을 만들고 N을 켜며 C를 끈다', async () => {
    // This instruction is also calledasync  `negs`
    const registers = await runSingle(opcodeRSBS(r0, r3), { r3: 100 });
    expect(registers.r0 | 0).toEqual(-100);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('`rsbs r0, r3`는 r3=0이면 0을 만들고 Z와 C를 켠다', async () => {
    // This instruction is also calledasync  `negs`
    const registers = await runSingle(opcodeRSBS(r0, r3), { r3: 0 });
    expect(registers.r0 | 0).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('`sbcs r0, r3`는 C=0이면 빌림 1을 더 빼서 100-55-1=44를 만들고 C를 켠다', async () => {
    const registers = await runSingle(opcodeSBCS(r0, r3), { r0: 100, r3: 55, C: false });
    expect(registers.r0).toEqual(44);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('`sbcs r0, r3`는 C=0이면 0-0xffffffff-1이 0이 되고 Z를 켜며 C를 끈다', async () => {
    const registers = await runSingle(opcodeSBCS(r0, r3), { r0: 0, r3: 0xffffffff, C: false });
    expect(registers.r0).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should not set the overflow flag when the borrow reaches the sign bit in `sbcs r0, r3`', async () => {
    const registers = await runSingle(opcodeSBCS(r0, r3), { r0: 0, r3: 0x7fffffff, C: false });
    expect(registers.r0).toEqual(0x80000000);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute a `sub sp, 0x10` instruction', async () => {
    const registers = await runSingle(opcodeSUBsp(0x10), { sp: 0x10000040 });
    expect(registers.sp).toEqual(0x10000030);
  });

  it('should execute a `subs r1, #1` instruction with overflow', async () => {
    const registers = await runSingle(opcodeSUBS2(r1, 1), { r1: -0x80000000 });
    expect(registers.r1).toEqual(0x7fffffff);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(true);
  });

  it('should execute a `subs r5, r3, 5` instruction', async () => {
    const registers = await runSingle(opcodeSUBS1(r5, r3, 5), { r3: 0 });
    expect(registers.r5 | 0).toEqual(-5);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(false);
  });

  it('should execute a `subs r5, r3, r2` instruction', async () => {
    const registers = await runSingle(opcodeSUBSreg(r5, r3, r2), { r3: 6, r2: 5 });
    expect(registers.r5).toEqual(1);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute a `subs r3, r3, r2` instruction', async () => {
    const registers = await runSingle(opcodeSUBSreg(r3, r3, r2), { r2: 8, r3: 0xffffffff });
    expect(registers.r3).toEqual(0xfffffff7);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });

  it('should execute a `subs r5, r3, r2` instruction and set N V flags', async () => {
    const registers = await runSingle(opcodeSUBSreg(r5, r3, r2), { r3: 0, r2: 0x80000000 });
    expect(registers.r5).toEqual(0x80000000);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
    expect(registers.V).toEqual(true);
  });

  it('should execute a `subs r5, r3, r2` instruction  and set Z C flags', async () => {
    const registers = await runSingle(opcodeSUBSreg(r5, r3, r2), {
      r2: 0x80000000,
      r3: 0x80000000,
    });
    expect(registers.r5).toEqual(0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(true);
    expect(registers.V).toEqual(false);
  });
});
