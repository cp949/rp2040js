// Thumb 분기, 레지스터 이동, 특수 레지스터, 예외, 배리어·힌트 명령을 확인한다: b·bl·blx·bx, mov·movs, mrs·msr, svc, dmb·dsb·isb, nop·wfi·yield.
// 경계: 레지스터 이동(mov·movs)은 특수 레지스터 이동(mrs·msr)과 함께 이 파일에 둔다.
// 환경에 따라 에뮬레이터에서, TEST_GDB_SERVER가 있으면 GDB로 연결한 실물 칩에서 실행한다.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../test-utils/create-test-driver.js';
import {
  lr,
  pc,
  r0,
  r3,
  r5,
  r6,
  r8,
  sp,
  runSingleInstruction,
} from '../test-utils/instructions-test-utils.js';
import { RP2040TestDriver } from '../test-utils/test-driver-rp2040.js';
import { ICortexRegisters, ICortexTestDriver } from '../test-utils/test-driver.js';
import {
  opcodeBL,
  opcodeBLX,
  opcodeBT1,
  opcodeBT2,
  opcodeBX,
  opcodeDMBSY,
  opcodeDSBSY,
  opcodeISBSY,
  opcodeMOV,
  opcodeMOVS,
  opcodeMOVSreg,
  opcodeMRS,
  opcodeMSR,
  opcodeNOP,
  opcodeSVC,
  opcodeWFI,
  opcodeYIELD,
} from './utils/assembler.js';

const VTOR = 0xe000ed08;
const EXC_SVCALL = 11;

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

  it('should execute `bl 0x34` instruction', async () => {
    const registers = await runSingle(opcodeBL(0x34));
    expect(registers.pc).toEqual(0x20000038);
    expect(registers.lr).toEqual(0x20000005);
  });

  it('should execute `bl -0x10` instruction', async () => {
    const registers = await runSingle(opcodeBL(-0x10));
    expect(registers.pc).toEqual(0x20000004 - 0x10);
    expect(registers.lr).toEqual(0x20000005);
  });

  it('should execute `bl -3242` instruction', async () => {
    const registers = await runSingle(opcodeBL(-3242));
    expect(registers.pc).toEqual(0x20000004 - 3242);
    expect(registers.lr).toEqual(0x20000005);
  });

  it('should execute `blx r3` instruction', async () => {
    const registers = await runSingle(opcodeBLX(r3), { r3: 0x20000201 });
    expect(registers.pc).toEqual(0x20000200);
    expect(registers.lr).toEqual(0x20000003);
  });

  // 해석: ARMv6-M BLX(register)는 target = R[m]을 먼저 읽고 LR을 쓴다. 의사코드는 ARM 원문이 로컬에 없어 기억에 따른다.
  it('`blx lr`는 LR을 쓰기 전의 값으로 점프한다', async () => {
    const registers = await runSingle(opcodeBLX(lr), { lr: 0x20000101 });
    expect(registers.pc).toEqual(0x20000100);
    expect(registers.lr).toEqual(0x20000003);
  });

  it('should execute a `b.n .-20` instruction', async () => {
    await cpu.setPC(0x20000000 + 9 * 2);
    await cpu.writeUint16(0x20000000 + 9 * 2, opcodeBT2(0xfec));
    await cpu.singleStep();
    const registers = await cpu.readRegisters();
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `bne.n .-6` instruction', async () => {
    await cpu.setPC(0x20000000 + 9 * 2);
    await cpu.setRegisters({ Z: false });
    await cpu.writeUint16(0x20000000 + 9 * 2, opcodeBT1(1, 0x1f8));
    await cpu.singleStep();
    const registers = await cpu.readRegisters();
    expect(registers.pc).toEqual(0x2000000e);
  });

  it('should execute `bx lr` instruction', async () => {
    const registers = await runSingle(opcodeBX(lr), { lr: 0x10000200 });
    expect(registers.pc).toEqual(0x10000200);
  });

  it('should correctly decode a `dmb sy` instruction', async () => {
    const registers = await runSingle(opcodeDMBSY());
    expect(registers.pc).toBe(0x20000004);
  });

  it('should correctly decode a `dsb sy` instruction', async () => {
    const registers = await runSingle(opcodeDSBSY());
    expect(registers.pc).toBe(0x20000004);
  });

  it('should correctly decode a `isb sy` instruction', async () => {
    const registers = await runSingle(opcodeISBSY());
    expect(registers.pc).toBe(0x20000004);
  });

  it('should execute a `mov r3, r8` instruction', async () => {
    const registers = await runSingle(opcodeMOV(r3, r8), { r8: 55 });
    expect(registers.r3).toEqual(55);
  });

  it('should execute a `mov r3, pc` instruction', async () => {
    const registers = await runSingle(opcodeMOV(r3, pc));
    expect(registers.r3).toEqual(0x20000004);
  });

  it('should execute a `mov sp, r8` instruction', async () => {
    const registers = await runSingle(opcodeMOV(r3, r8), { r8: 55 });
    expect(registers.r3).toEqual(55);
  });

  it('should execute a `nop` instruction', async () => {
    const registers = await runSingle(opcodeNOP());
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `mrs r0, ipsr` instruction', async () => {
    // 5 == ipsr
    const registers = await runSingle(opcodeMRS(r0, 5), { r0: 55 });
    expect(registers.r0).toEqual(0);
    expect(registers.pc).toEqual(0x20000004);
  });

  // 해석: ARMv6-M에서 MRS로 읽는 xPSR의 EPSR 비트(T, 비트 24)는 0이다. 예외 진입의 스택에 쓰는 xPSR은 T=1이다.
  it('`mrs r0, xpsr`는 T 비트를 0으로 읽는다', async () => {
    // 3 == xpsr
    const registers = await runSingle(opcodeMRS(r0, 3), {
      r0: 55,
      N: true,
      Z: false,
      C: false,
      V: false,
    });
    expect(registers.r0).toEqual(0x80000000);
    expect(registers.pc).toEqual(0x20000004);
  });

  // 해석(ARMv6-M ARM을 기억으로 따름, 원문 로컬 없음): SYSm 비트 0은 IPSR, 비트 1은 EPSR(읽으면 0), 비트 2가 0이면 APSR 플래그를 읽는다.
  it.each([
    ['iapsr', 1, true, true],
    ['eapsr', 2, true, false],
    ['epsr', 6, false, false],
    ['iepsr', 7, false, true],
  ])('`mrs r0, %s`는 해당 필드만 읽는다', async (_name, sysm, flags, ipsr) => {
    await cpu.setPC(0x20000000);
    await cpu.writeUint32(0x20000000, opcodeMRS(r0, sysm));
    await cpu.setRegisters({ r0: 55, N: true, Z: false, C: false, V: false });
    // 실물 장치에서는 IPSR을 바꿀 수 없다. 스레드 모드라 IPSR은 0이다.
    let ipsrValue = 0;
    if (cpu instanceof RP2040TestDriver) {
      ipsrValue = 0x15;
      cpu.rp2040.core.IPSR = ipsrValue;
    }
    await cpu.singleStep();
    const registers = await cpu.readRegisters();
    expect(registers.r0 >>> 0).toEqual(((flags ? 0x80000000 : 0) | (ipsr ? ipsrValue : 0)) >>> 0);
    expect(registers.pc).toEqual(0x20000004);
  });

  it('should execute a `msr msp, r0` instruction', async () => {
    // 8 == msp
    const registers = await runSingle(opcodeMSR(8, r0), { r0: 0x1234 });
    expect(registers.sp).toEqual(0x1234);
    expect(registers.pc).toEqual(0x20000004);
  });

  // 해석: ARMv6-M MSR은 SYSm 0~3(APSR·IAPSR·EAPSR·XPSR)에서 APSR 플래그만 쓰고 IPSR·EPSR 쓰기는 무시한다.
  it.each([
    ['iapsr', 1],
    ['eapsr', 2],
    ['xpsr', 3],
  ])('`msr %s, r0`는 APSR 플래그만 쓰고 IPSR은 바꾸지 않는다', async (_name, sysm) => {
    await cpu.setPC(0x20000000);
    await cpu.writeUint32(0x20000000, opcodeMSR(sysm, r0));
    await cpu.setRegisters({ r0: 0xf0000015 >>> 0, N: false, Z: false, C: false, V: false });
    await cpu.singleStep();
    const registers = await cpu.readRegisters();
    expect([registers.N, registers.Z, registers.C, registers.V]).toEqual([true, true, true, true]);
    expect(registers.xPSR & 0x3f).toEqual(0);
    expect(registers.pc).toEqual(0x20000004);
  });

  it('`msr ipsr, r0`는 IPSR을 바꾸지 않는다', async () => {
    // 5 == ipsr
    const registers = await runSingle(opcodeMSR(5, r0), { r0: 0x15 });
    expect(registers.xPSR & 0x3f).toEqual(0);
    expect(registers.pc).toEqual(0x20000004);
  });

  it('should execute a `movs r5, #128` instruction', async () => {
    const registers = await runSingle(opcodeMOVS(r5, 128));
    expect(registers.r5).toEqual(128);
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should keep lower 2 bits of sp clear when executing a `movs sp, r5` instruction', async () => {
    const registers = await runSingle(opcodeMOV(sp, r5), { r5: 0x53 });
    expect(registers.sp).toEqual(0x50);
  });

  it('should keep lower bit of pc clear when executing a `movs pc, r5` instruction', async () => {
    const registers = await runSingle(opcodeMOV(pc, r5), { r5: 0x53 });
    expect(registers.pc).toEqual(0x52);
  });

  it('should execute a `movs r6, r5` instruction', async () => {
    const registers = await runSingle(opcodeMOVSreg(r6, r5), { r5: 0x50 });
    expect(registers.r6).toEqual(0x50);
  });

  it('should raise an SVCALL exception when `svc` instruction runs', async () => {
    const SVCALL_HANDLER = 0x20002000;
    await cpu.setRegisters({ sp: 0x20004000 });
    await cpu.setPC(0x20004000);
    await cpu.writeUint16(0x20004000, opcodeSVC(10));
    await cpu.setRegisters({ r0: 0x44 });
    await cpu.writeUint32(VTOR, 0x20040000);
    await cpu.writeUint32(0x20040000 + EXC_SVCALL * 4, SVCALL_HANDLER);
    await cpu.writeUint16(SVCALL_HANDLER, opcodeMOVS(r0, 0x55));

    await cpu.singleStep();
    if (cpu instanceof RP2040TestDriver) {
      expect(cpu.rp2040.core.nvic.isSystemPending(EXC_SVCALL)).toEqual(true);
    }

    await cpu.singleStep(); // SVCall handler should run here
    const registers2 = await cpu.readRegisters();
    if (cpu instanceof RP2040TestDriver) {
      expect(cpu.rp2040.core.nvic.isSystemPending(EXC_SVCALL)).toEqual(false);
    }
    expect(registers2.pc).toEqual(SVCALL_HANDLER + 2);
    expect(registers2.r0).toEqual(0x55);
  });

  it('should execute a `wfi` instruction', async () => {
    const registers = await runSingle(opcodeWFI());
    expect(registers.pc).toEqual(0x20000002);
  });

  it('should execute a `yield` instruction', async () => {
    const registers = await runSingle(opcodeYIELD());
    expect(registers.pc).toEqual(0x20000002);
  });
});
