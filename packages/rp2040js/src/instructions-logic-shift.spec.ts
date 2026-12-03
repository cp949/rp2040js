// Thumb 논리·시프트·회전·바이트 순서·부호/영 확장·비트 시험 명령의 결과값과 플래그를 확인한다.
// 대상: ands, bics, eors, orrs, mvns, tst, asrs, lsls, lsrs, ror, rev·rev16·revsh, sxtb·sxth, uxtb·uxth.
// 환경에 따라 에뮬레이터에서, TEST_GDB_SERVER가 있으면 GDB로 연결한 실물 칩에서 실행한다.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../test-utils/create-test-driver.js';
import {
  r0,
  r1,
  r2,
  r3,
  r4,
  r5,
  runSingleInstruction,
} from '../test-utils/instructions-test-utils.js';
import { ICortexRegisters, ICortexTestDriver } from '../test-utils/test-driver.js';
import {
  opcodeANDS,
  opcodeASRS,
  opcodeASRSreg,
  opcodeBICS,
  opcodeEORS,
  opcodeLSLSimm,
  opcodeLSLSreg,
  opcodeLSRS,
  opcodeLSRSreg,
  opcodeMVNS,
  opcodeORRS,
  opcodeREV,
  opcodeREV16,
  opcodeREVSH,
  opcodeROR,
  opcodeSXTB,
  opcodeSXTH,
  opcodeTST,
  opcodeUXTB,
  opcodeUXTH,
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

  it('should execute `ands r5, r0` instruction', async () => {
    const registers = await runSingle(opcodeANDS(r5, r0), { r5: 0xffff0000, r0: 0xf00fffff });
    expect(registers.r5).toEqual(0xf00f0000);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
  });

  it('should execute an `asrs r3, r2, #31` instruction', async () => {
    const registers = await runSingle(opcodeASRS(r3, r2, 31), { r2: 0x80000000, C: true });
    expect(registers.r3).toEqual(0xffffffff);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(false);
  });

  it('should correctly update the carry flags when executing `asrs r3, r2, #32` instruction', async () => {
    const registers = await runSingle(opcodeASRS(r3, r2, 0), { r2: 0x80000000, C: false });
    expect(registers.r3).toEqual(0xffffffff);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('`asrs r3, r4`는 r4의 하위 8비트만 시프트 양으로 쓴다(r4=0xff500007)', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), { r3: 0x80000040, r4: 0xff500007 });
    expect(registers.r3).toEqual(0xff000000);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('`asrs r3, r4`는 양수를 31비트보다 많이 밀면 0이 되고 C를 끈다(r4=50)', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), { r3: 0x40000040, r4: 50, C: true });
    expect(registers.r3).toEqual(0);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(false);
  });

  it('`asrs r3, r4`는 양수를 31비트 밀면 0이 되고 마지막으로 밀려난 비트 1을 C에 둔다(r4=31)', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), { r3: 0x40000040, r4: 31, C: true });
    expect(registers.r3).toEqual(0);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(true);
  });

  it('`asrs r3, r4`는 음수를 31비트보다 많이 밀면 0xffffffff가 되고 C를 켠다(r4=50)', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), { r3: 0x80000040, r4: 50, C: true });
    expect(registers.r3).toEqual(0xffffffff);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('`asrs r3, r4`는 시프트 양이 0이면 값과 C를 그대로 둔다(r4=0, C=1)', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), { r3: 0x80000040, r4: 0, C: true });
    expect(registers.r3).toEqual(0x80000040);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('should keep the carry flag for `asrs r3, r4` when shift is 0', async () => {
    const registers = await runSingle(opcodeASRSreg(r3, r4), {
      r3: 0x80000000,
      r4: 0x100,
      C: false,
    });
    expect(registers.r3).toEqual(0x80000000);
    expect(registers.C).toEqual(false);
  });

  it('should execute `bics r0, r3` correctly', async () => {
    const registers = await runSingle(opcodeBICS(r0, r3), { r0: 0xff, r3: 0x0f });
    expect(registers.r0).toEqual(0xf0);
    expect(registers.N).toEqual(false);
    expect(registers.Z).toEqual(false);
  });

  it('should execute `bics r0, r3` instruction and set the negative flag correctly', async () => {
    const registers = await runSingle(opcodeBICS(r0, r3), { r0: 0xffffffff, r3: 0x0000ffff });
    expect(registers.r0).toEqual(0xffff0000);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
  });

  it('should execute an `eors r1, r3` instruction', async () => {
    const registers = await runSingle(opcodeEORS(r1, r3), { r1: 0xf0f0f0f0, r3: 0x08ff3007 });
    expect(registers.r1).toEqual(0xf80fc0f7);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
  });

  it('should execute a `mvns r4, r3` instruction', async () => {
    const registers = await runSingle(opcodeMVNS(r4, r3), { r3: 0x11115555 });
    expect(registers.r4).toEqual(0xeeeeaaaa);
    expect(registers.Z).toBe(false);
    expect(registers.N).toBe(true);
  });

  it('should execute `orrs r5, r0` instruction', async () => {
    const registers = await runSingle(opcodeORRS(r5, r0), { r5: 0xf00f0000, r0: 0xf000ffff });
    expect(registers.r5).toEqual(0xf00fffff);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
  });

  it('should execute a `lsls r5, r5, #18` instruction', async () => {
    const registers = await runSingle(opcodeLSLSimm(r5, r5, 18), { r5: 0b00000000000000000011 });
    expect(registers.r5).toEqual(0b11000000000000000000);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.C).toEqual(false);
  });

  it('should execute a `lsls r5, r0` instruction', async () => {
    // bottom byte: 02
    const registers = await runSingle(opcodeLSLSreg(r5, r0), {
      r5: 0b00000000000000000011,
      r0: 0xff003302,
    });
    expect(registers.r5).toEqual(0b00000000000000001100);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.C).toEqual(false);
  });

  it('should execute a lsls r3, r4 instruction when shift >31', async () => {
    const registers = await runSingle(opcodeLSLSreg(r3, r4), { r3: 1, r4: 0x20, C: false });
    expect(registers.r3).toEqual(0);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.N).toEqual(false);
    expect(registers.C).toEqual(true);
    expect(registers.Z).toEqual(true);
  });

  it('should clear the carry flag for `lsls r3, r4` when shift > 32', async () => {
    const registers = await runSingle(opcodeLSLSreg(r3, r4), { r3: 0x80000000, r4: 33, C: true });
    expect(registers.r3).toEqual(0);
    expect(registers.C).toEqual(false);
  });

  it('should execute a `lsls r5, r5, #18` instruction with carry', async () => {
    const registers = await runSingle(opcodeLSLSimm(r5, r5, 18), { r5: 0x00004001 });
    expect(registers.r5).toEqual(0x40000);
    expect(registers.C).toEqual(true);
  });

  it('should execute a `lsrs r5, r0` instruction', async () => {
    const registers = await runSingle(opcodeLSRSreg(r5, r0), { r5: 0xff00000f, r0: 0xff003302 });
    expect(registers.r5).toEqual(0x3fc00003);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.C).toEqual(true);
  });

  it('should return zero for `lsrs r2, r3` with 32 bit shift', async () => {
    const registers = await runSingle(opcodeLSRSreg(r2, r3), { r2: 10, r3: 32 });
    expect(registers.r2).toEqual(0);
    expect(registers.Z).toEqual(true);
    expect(registers.C).toEqual(false);
  });

  it('should keep the carry flag for `lsrs r3, r4` when shift is 0', async () => {
    const registers = await runSingle(opcodeLSRSreg(r3, r4), {
      r3: 0x80000000,
      r4: 0x100,
      C: false,
    });
    expect(registers.r3).toEqual(0x80000000);
    expect(registers.C).toEqual(false);
  });

  it('should execute a `lsrs r1, r1, #1` instruction', async () => {
    const registers = await runSingle(opcodeLSRS(r1, r1, 1), { r1: 0b10 });
    expect(registers.r1).toEqual(0b1);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.C).toEqual(false);
  });

  it('should execute a `lsrs r1, r1, 0` instruction', async () => {
    const registers = await runSingle(opcodeLSRS(r1, r1, 0), { r1: 0xffffffff });
    expect(registers.r1).toEqual(0);
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.C).toEqual(true);
  });

  it('should execute a `rev r3, r1` instruction', async () => {
    const registers = await runSingle(opcodeREV(r2, r3), { r3: 0x11223344 });
    expect(registers.r2).toEqual(0x44332211);
  });

  it('should execute a `rev16 r0, r5` instruction', async () => {
    const registers = await runSingle(opcodeREV16(r0, r5), { r5: 0x11223344 });
    expect(registers.r0).toEqual(0x22114433);
  });

  it('should execute a `revsh r1, r2` instruction', async () => {
    const registers = await runSingle(opcodeREVSH(r1, r2), { r2: 0xeeaa55f0 });
    expect(registers.r1).toEqual(0xfffff055);
  });

  it('should execute a `ror r5, r3` instruction', async () => {
    const registers = await runSingle(opcodeROR(r5, r3), { r5: 0x12345678, r3: 0x2004 });
    expect(registers.r3).toEqual(0x2004);
    expect(registers.r5).toEqual(0x81234567);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('should keep the carry flag for `ror r5, r3` when shift is 0', async () => {
    const registers = await runSingle(opcodeROR(r5, r3), { r5: 0x80000000, r3: 0x100, C: false });
    expect(registers.r5).toEqual(0x80000000);
    expect(registers.C).toEqual(false);
  });

  it('should execute a `ror r5, r3` instruction when r3 > 32', async () => {
    const registers = await runSingle(opcodeROR(r5, r3), { r5: 0x12345678, r3: 0x2044 });
    expect(registers.r3).toEqual(0x2044);
    expect(registers.r5).toEqual(0x81234567);
    expect(registers.N).toEqual(true);
    expect(registers.Z).toEqual(false);
    expect(registers.C).toEqual(true);
  });

  it('should execute a `sxtb r2, r2` instruction with sign bit 1', async () => {
    const registers = await runSingle(opcodeSXTB(r2, r2), { r2: 0x22446688 });
    expect(registers.r2).toEqual(0xffffff88);
  });

  it('should execute a `sxtb r2, r2` instruction with sign bit 0', async () => {
    const registers = await runSingle(opcodeSXTB(r2, r2), { r2: 0x12345678 });
    expect(registers.r2).toEqual(0x78);
  });

  it('should execute a `sxth r2, r5` instruction with sign bit 1', async () => {
    const registers = await runSingle(opcodeSXTH(r2, r5), { r5: 0x22448765 });
    expect(registers.r2).toEqual(0xffff8765);
  });

  it('should execute an `tst r1, r3` instruction when the result is negative', async () => {
    const registers = await runSingle(opcodeTST(r1, r3), { r1: 0xf0000000, r3: 0xf0004000 });
    expect(registers.N).toEqual(true);
  });

  it('should execute an `tst r1, r3` instruction when the registers are different', async () => {
    const registers = await runSingle(opcodeTST(r1, r3), { r1: 0xf0, r3: 0x0f });
    expect(registers.Z).toEqual(true);
  });

  it('should execute an `uxtb r5, r3` instruction', async () => {
    const registers = await runSingle(opcodeUXTB(r5, r3), { r3: 0x12345678 });
    expect(registers.r5).toEqual(0x78);
  });

  it('should execute an `uxth r3, r1` instruction', async () => {
    const registers = await runSingle(opcodeUXTH(r3, r1), { r1: 0x12345678 });
    expect(registers.r3).toEqual(0x5678);
  });
});
