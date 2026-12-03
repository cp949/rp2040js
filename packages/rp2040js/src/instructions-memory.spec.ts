// Thumb 메모리 접근 명령의 값과 주소 계산을 확인한다: ldr·ldrb·ldrh·ldrsb·ldrsh, str·strb·strh, ldmia·stmia, push·pop.
// 경계: PC를 쓰는 pop은 이 파일에 둔다. PC 상대 주소를 만드는 adr은 instructions-arithmetic.spec.ts에 둔다.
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
  r6,
  r7,
  runSingleInstruction,
} from '../test-utils/instructions-test-utils.js';
import { ICortexRegisters, ICortexTestDriver } from '../test-utils/test-driver.js';
import { RAM_START_ADDRESS } from './rp2040.js';
import {
  opcodeLDMIA,
  opcodeLDRB,
  opcodeLDRBreg,
  opcodeLDRH,
  opcodeLDRHreg,
  opcodeLDRSB,
  opcodeLDRSH,
  opcodeLDRimm,
  opcodeLDRlit,
  opcodeLDRreg,
  opcodeLDRsp,
  opcodePOP,
  opcodePUSH,
  opcodeSTMIA,
  opcodeSTR,
  opcodeSTRB,
  opcodeSTRBreg,
  opcodeSTRH,
  opcodeSTRHreg,
  opcodeSTRreg,
  opcodeSTRsp,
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

  it('should execute a `pop pc, {r4, r5, r6}` instruction', async () => {
    await cpu.writeUint32(0x200000f0, 0x40);
    await cpu.writeUint32(0x200000f4, 0x50);
    await cpu.writeUint32(0x200000f8, 0x60);
    await cpu.writeUint32(0x200000fc, 0x42);
    const registers = await runSingle(opcodePOP(true, (1 << r4) | (1 << r5) | (1 << r6)), {
      sp: RAM_START_ADDRESS + 0xf0,
    });
    expect(registers.sp).toEqual(RAM_START_ADDRESS + 0x100);
    // assert that the values of r4, r5, r6, pc were poped from the stack correctly
    expect(registers.r4).toEqual(0x40);
    expect(registers.r5).toEqual(0x50);
    expect(registers.r6).toEqual(0x60);
    expect(registers.pc).toEqual(0x42);
  });

  it('should execute a `push {r4, r5, r6, lr}` instruction', async () => {
    const registers = await runSingle(opcodePUSH(true, (1 << r4) | (1 << r5) | (1 << r6)), {
      sp: RAM_START_ADDRESS + 0x100,
      r4: 0x40,
      r5: 0x50,
      r6: 0x60,
      lr: 0x42,
    });
    // assert that the values of r4, r5, r6, lr were pushed into the stack
    expect(registers.sp).toEqual(RAM_START_ADDRESS + 0xf0);
    expect(await cpu.readUint8(0x200000f0)).toEqual(0x40);
    expect(await cpu.readUint8(0x200000f4)).toEqual(0x50);
    expect(await cpu.readUint8(0x200000f8)).toEqual(0x60);
    expect(await cpu.readUint8(0x200000fc)).toEqual(0x42);
  });

  it('should execute a `ldmia r0!, {r1, r2}` instruction', async () => {
    await cpu.writeUint32(0x20000010, 0xf00df00d);
    await cpu.writeUint32(0x20000014, 0x4242);
    const registers = await runSingle(opcodeLDMIA(r0, (1 << r1) | (1 << r2)), { r0: 0x20000010 });
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.r0).toEqual(0x20000018);
    expect(registers.r1).toEqual(0xf00df00d);
    expect(registers.r2).toEqual(0x4242);
  });

  it('should execute a `ldmia r5!, {r5}` instruction without writing back the address to r5', async () => {
    await cpu.writeUint32(0x20000010, 0xf00df00d);
    const registers = await runSingle(opcodeLDMIA(r5, 1 << r5), { r5: 0x20000010 });
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.r5).toEqual(0xf00df00d);
  });

  it('should execute an `ldr r0, [pc, #148]` instruction', async () => {
    await cpu.writeUint32(0x20000000 + 152, 0x42);
    const registers = await runSingle(opcodeLDRlit(r0, 148));
    expect(registers.r0).toEqual(0x42);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute an `ldr r3, [r2, #24]` instruction', async () => {
    await cpu.writeUint32(0x20000000 + 24, 0x55);
    const registers = await runSingle(opcodeLDRimm(r3, r2, 24), { r2: 0x20000000 });
    expect(registers.r3).toEqual(0x55);
  });

  it('should execute an `ldr r3, [sp, #12]` instruction', async () => {
    await cpu.writeUint32(0x20000000 + 12, 0x55);
    const registers = await runSingle(opcodeLDRsp(r3, 12), { sp: 0x20000000 });
    expect(registers.r3).toEqual(0x55);
  });

  it('should execute an `ldr r3, [r5, r6]` instruction', async () => {
    await cpu.writeUint32(0x20000008, 0xff554211);
    const registers = await runSingle(opcodeLDRreg(r3, r5, r6), { r5: 0x20000000, r6: 0x8 });
    expect(registers.r3).toEqual(0xff554211);
  });

  it('should execute an `ldrb r4, [r2, 5]` instruction', async () => {
    await cpu.writeUint16(0x20000005, 0x7766);
    const registers = await runSingle(opcodeLDRB(r4, r2, 5), { r2: 0x20000000 });
    expect(registers.r4).toEqual(0x66);
  });

  it('should execute an `ldrb r3, [r5, r6]` instruction', async () => {
    await cpu.writeUint32(0x20000008, 0xff554211);
    const registers = await runSingle(opcodeLDRBreg(r3, r5, r6), { r5: 0x20000000, r6: 0x8 });
    expect(registers.r3).toEqual(0x11);
  });

  it('should execute an `ldrh r3, [r7, #4]` instruction', async () => {
    await cpu.writeUint32(0x20000004, 0xffff7766);
    const registers = await runSingle(opcodeLDRH(r3, r7, 4), { r7: 0x20000000 });
    expect(registers.r3).toEqual(0x7766);
  });

  it('should execute an `ldrh r3, [r7, #6]` instruction', async () => {
    await cpu.writeUint32(0x20000004, 0x33447766);
    const registers = await runSingle(opcodeLDRH(r3, r7, 6), { r7: 0x20000000 });
    expect(registers.r3).toEqual(0x3344);
  });

  it('should execute an `ldrh r3, [r5, r6]` instruction', async () => {
    await cpu.writeUint32(0x20000008, 0xff554211);
    const registers = await runSingle(opcodeLDRHreg(r3, r5, r6), { r5: 0x20000000, r6: 0x8 });
    expect(registers.r3).toEqual(0x4211);
  });

  it('should execute an `ldrsb r5, [r3, r5]` instruction', async () => {
    // 0x20000006은 워드 정렬이 아니어서 32비트 쓰기는 0x20000004로 내림 정렬된다
    await cpu.writeUint16(0x20000006, 0x85);
    const registers = await runSingle(opcodeLDRSB(r5, r3, r5), { r3: 0x20000000, r5: 6 });
    expect(registers.r5).toEqual(0xffffff85);
  });

  it('should execute an `ldrsh r5, [r3, r5]` instruction', async () => {
    await cpu.writeUint16(0x20000006, 0xf055);
    const registers = await runSingle(opcodeLDRSH(r5, r3, r5), { r3: 0x20000000, r5: 6 });
    expect(registers.r5).toEqual(0xfffff055);
  });

  it('should execute a `stmia r0!, {r1, r2}` instruction', async () => {
    const registers = await runSingle(opcodeSTMIA(r0, (1 << r1) | (1 << r2)), {
      r0: 0x20000010,
      r1: 0xf00df00d,
      r2: 0x4242,
    });
    expect(registers.pc).toEqual(0x20000002);
    expect(registers.r0).toEqual(0x20000018);
    expect(await cpu.readUint32(0x20000010)).toEqual(0xf00df00d);
    expect(await cpu.readUint32(0x20000014)).toEqual(0x4242);
  });

  it('should execute a `str r6, [r4, #20]` instruction', async () => {
    const registers = await runSingle(opcodeSTR(r6, r4, 20), {
      r4: RAM_START_ADDRESS + 0x20,
      r6: 0xf00d,
    });
    expect(await cpu.readUint32(0x20000020 + 20)).toEqual(0xf00d);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `str r6, [r4, r5]` instruction', async () => {
    const registers = await runSingle(opcodeSTRreg(r6, r4, r5), {
      r4: RAM_START_ADDRESS + 0x20,
      r5: 20,
      r6: 0xf00d,
    });
    expect(await cpu.readUint32(0x20000020 + 20)).toEqual(0xf00d);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute an `str r3, [sp, #12]` instruction', async () => {
    await runSingle(opcodeSTRsp(r3, 12), { r3: 0xaa55, sp: 0x20000000 });
    expect(await cpu.readUint8(0x20000000 + 12)).toEqual(0x55);
    expect(await cpu.readUint8(0x20000000 + 13)).toEqual(0xaa);
  });

  it('should execute a `str r2, [r3, r1]` instruction where r1 + r3 > 32 bits', async () => {
    const registers = await runSingle(opcodeSTRreg(r2, r1, r3), {
      r1: -4,
      r3: 0x20041e50,
      r2: 0x4201337,
    });
    expect(await cpu.readUint32(0x20041e4c)).toEqual(0x4201337);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `strb r6, [r4, #20]` instruction', async () => {
    await cpu.writeUint32(0x20000020, 0xf5f4f3f2);
    const registers = await runSingle(opcodeSTRB(r6, r4, 0x1), {
      r4: RAM_START_ADDRESS + 0x20,
      r6: 0xf055,
    });
    // assert that the 2nd byte (at 0x21) changed to 0x55
    expect(await cpu.readUint32(0x20000020)).toEqual(0xf5f455f2);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `strb r6, [r4, r5]` instruction', async () => {
    await cpu.writeUint32(0x20000020, 0xf5f4f3f2);
    const registers = await runSingle(opcodeSTRBreg(r6, r4, r5), {
      r4: RAM_START_ADDRESS + 0x20,
      r5: 1,
      r6: 0xf055,
    });
    // assert that the 2nd byte (at 0x21) changed to 0x55
    expect(await cpu.readUint32(0x20000020)).toEqual(0xf5f455f2);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `strh r6, [r4, #20]` instruction', async () => {
    await cpu.writeUint32(0x20000020, 0xf5f4f3f2);
    const registers = await runSingle(opcodeSTRH(r6, r4, 0x2), {
      r4: RAM_START_ADDRESS + 0x20,
      r6: 0x6655,
    });
    // assert that the 3rd/4th byte (at 0x22) changed to 0x6655
    expect(await cpu.readUint32(0x20000020)).toEqual(0x6655f3f2);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `strh r6, [r4, r1]` instruction', async () => {
    await cpu.writeUint32(0x20000020, 0xf5f4f3f2);
    const registers = await runSingle(opcodeSTRHreg(r6, r4, r1), {
      r4: RAM_START_ADDRESS + 0x20,
      r1: 2,
      r6: 0x6655,
    });
    // assert that the 3rd/4th byte (at 0x22) changed to 0x6655
    expect(await cpu.readUint32(0x20000020)).toEqual(0x6655f3f2);
    expect(registers.pc).toEqual(0x20000002);
  });
});
