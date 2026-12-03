// PIO 명령(SET·MOV·JMP·PULL·PUSH·OUT·IRQ·WAIT)의 실행 결과, wrap, SMx_INSTR 주입과 EXEC 명령의 PC 처리를 확인한다.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../../test-utils/create-test-driver.js';
import {
  CTRL,
  FLEVEL,
  TXF0,
  RXF0,
  IRQ,
  INSTR_MEM0,
  INSTR_MEM1,
  INSTR_MEM2,
  INSTR_MEM3,
  INSTR_MEM4,
  INSTR_MEM5,
  SM0_SHIFTCTRL,
  SM0_EXECCTRL,
  SM0_ADDR,
  SM0_INSTR,
  SM0_PINCTRL,
  SM1_ADDR,
  SM2_ADDR,
  SM3_ADDR,
  SM2_INSTR,
  INTR,
  FDEBUG,
  TX0_SHIFT,
  RX0_SHIFT,
  IN_SHIFTDIR,
  OUT_SHIFTDIR,
  SHIFTCTRL_AUTOPULL,
  SHIFTCTRL_AUTOPUSH,
  SHIFTCTRL_PULL_THRESH_SHIFT,
  SHIFTCTRL_PUSH_THRESH_SHIFT,
  EXECCTRL_EXEC_STALLED,
  EXECCTRL_STATUS_SEL,
  EXECCTRL_WRAP_BOTTOM_SHIFT,
  EXECCTRL_WRAP_TOP_SHIFT,
  EXECCTRL_STATUS_N_SHIFT,
  FDEBUG_TXSTALL,
  DBG_PADOUT,
  OUT_COUNT_SHIFT,
  VALID_PINS_MASK,
  pioCpuHelpers,
} from '../../test-utils/pio-test-utils.js';
import { ICortexTestDriver } from '../../test-utils/test-driver.js';
import { RP2040 } from '../rp2040.js';
import {
  PIO_COND_ALWAYS,
  PIO_COND_NOTEMPTYOSR,
  PIO_COND_NOTX,
  PIO_COND_NOTY,
  PIO_COND_XDEC,
  PIO_COND_XNEY,
  PIO_COND_YDEC,
  PIO_DEST_EXEC,
  PIO_DEST_NULL,
  PIO_DEST_PC,
  PIO_DEST_PINS,
  PIO_DEST_X,
  PIO_DEST_Y,
  PIO_MOV_DEST_ISR,
  PIO_MOV_DEST_OSR,
  PIO_MOV_DEST_PC,
  PIO_MOV_DEST_X,
  PIO_MOV_DEST_Y,
  PIO_OP_BITREV,
  PIO_OP_INVERT,
  PIO_OP_NONE,
  PIO_SRC_NULL,
  PIO_SRC_STATUS,
  PIO_SRC_X,
  PIO_SRC_Y,
  PIO_WAIT_SRC_IRQ,
  pioIN,
  pioIRQ,
  pioJMP,
  pioMOV,
  pioOUT,
  pioPULL,
  pioPUSH,
  pioSET,
  pioWAIT,
} from '../utils/pio-assembler.js';

describe('PIO', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  const { enableSM0, resetStateMachines } = pioCpuHelpers(() => cpu);

  it('should execute a `MOV PINS, ~X` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 29));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_INVERT, PIO_SRC_X));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(~29 & VALID_PINS_MASK);
  });

  it('should correctly `MOV PINS, ::X` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 0b11001));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_BITREV, PIO_SRC_X));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(0x98000000 & VALID_PINS_MASK);
  });

  it('should correctly a `MOV Y, X` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 11));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_X));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_Y));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(11);
  });

  it('should correctly a `MOV PC, Y` instruction', async () => {
    await resetStateMachines();
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 23));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_PC, PIO_OP_NONE, PIO_SRC_Y));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(23);
  });

  it('RXF0에 SET 별칭으로 써도 RX FIFO의 값을 꺼내지 않는다', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_EXECCTRL, 2 << EXECCTRL_STATUS_N_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_STATUS));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    await cpu.writeUint32(RXF0 + 0x2000, 0); // 별칭 쓰기. 읽기 부작용이 없어야 한다
    expect(await cpu.readUint32(RXF0)).toBe(0xffffffff);
  });

  it('should correctly a `MOV ISR, STATUS` instruction when the STATUS_SEL is 0 (TX FIFO)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_EXECCTRL, 2 << EXECCTRL_STATUS_N_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_STATUS));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect(await cpu.readUint32(RXF0)).toBe(0xffffffff);

    await cpu.writeUint32(TXF0, 1);
    await cpu.writeUint32(TXF0, 2);
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_STATUS));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect(await cpu.readUint32(RXF0)).toBe(0);
  });

  it('should correctly a `MOV ISR, STATUS` instruction when the STATUS_SEL is 1 (RX FIFO)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_EXECCTRL, (1 << EXECCTRL_STATUS_N_SHIFT) | EXECCTRL_STATUS_SEL);

    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_STATUS));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_STATUS));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect(await cpu.readUint32(RXF0)).toBe(0xffffffff);
    expect(await cpu.readUint32(RXF0)).toBe(0);
  });

  it('should correctly execute a `JMP` (always) instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 10));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(10);
  });

  it('should correctly execute a `JMP !X` instruction', async () => {
    await resetStateMachines();
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 5));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTX, 8));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 0));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTX, 8));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(8);
  });

  it('should correctly execute a `JMP X--` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 5));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_XDEC, 12));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(12);
    // X should be 4:
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_X));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(4);
    // now set X to zero and ensure that we don't jump again
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 0));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_XDEC, 6));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(12);
  });

  it('should correctly execute a `JMP !Y` instruction', async () => {
    await resetStateMachines();
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 6));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTY, 8));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 0));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTY, 8));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(8);
  });

  it('should correctly execute a `JMP Y--` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 15));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_YDEC, 12));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(12);
    // Y should be 14:
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_Y));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(14);
    // now set X to zero and ensure that we don't jump again
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 0));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_YDEC, 6));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(12);
  });

  it('should correctly execute a `JMP X!=Y` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 23));
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 23));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_XNEY, 26));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    // Set X to a value different from Y:
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 3));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_XNEY, 26));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(26);
  });

  it('should correctly execute a `JMP OSRE` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    // The following command fills the OSR (Output Shift Register)
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_OSR, PIO_OP_NONE, PIO_SRC_NULL));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTEMPTYOSR, 11));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(11);
    // Now empty the OSR by shifting bits out of it, and observe that the JMP isn't taken
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_NULL, 32));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_NOTEMPTYOSR, 22));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(11);
  });

  it('should correctly execute a program with `PULL` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(TXF0, 0x42f00d43);
    expect(await cpu.readUint32(FLEVEL)).toEqual(1 << TX0_SHIFT); // TX0 should have 1 item
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect(await cpu.readUint32(FLEVEL)).toEqual(0 << TX0_SHIFT); // TX0 should now have 0 items
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 32));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(0x42f00d43 & VALID_PINS_MASK);
  });

  it('should correctly execute the `OUT EXEC` instructions', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(TXF0, pioJMP(PIO_COND_ALWAYS, 16));
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_EXEC, 32));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(16);
  });

  it('should correctly execute the `OUT PC` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(TXF0, 29);
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(0);
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PC, 32));
    expect(await cpu.readUint32(SM0_ADDR)).toBe(29);
  });

  it('should correctly execute a program with a `PUSH` instruction', async () => {
    await resetStateMachines();
    expect(await cpu.readUint32(FLEVEL)).toEqual(0 << RX0_SHIFT); // RX0 should have 0 items
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 9));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 32));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect(await cpu.readUint32(FLEVEL)).toEqual(1 << RX0_SHIFT); // RX0 should now have 1 item
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect(await cpu.readUint32(FLEVEL)).toEqual(2 << RX0_SHIFT); // RX0 should now have 2 item
    expect(await cpu.readUint32(RXF0)).toBe(9); // What we had in X
    expect(await cpu.readUint32(FLEVEL)).toEqual(1 << RX0_SHIFT); // RX0 should now have 1 item
    expect(await cpu.readUint32(RXF0)).toBe(0); // ISR should be zeroed after the first push
    expect(await cpu.readUint32(FLEVEL)).toEqual(0 << RX0_SHIFT); // RX0 should have 0 items
  });

  it('should correctly execute a program with an `IRQ 2` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ, 0xff);
    await cpu.writeUint32(SM0_INSTR, pioIRQ(false, false, 2));
    expect(await cpu.readUint32(IRQ)).toEqual(1 << 2);
    await cpu.writeUint32(SM0_INSTR, pioIRQ(true, false, 2));
    expect(await cpu.readUint32(IRQ)).toEqual(0);
  });

  it('should correctly execute a program with an `IRQ 3 rel` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ, 0xff);
    await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 0x13));
    expect(await cpu.readUint32(IRQ)).toEqual(1 << 1);
    await cpu.writeUint32(SM2_INSTR, pioIRQ(true, false, 0x13));
    expect(await cpu.readUint32(IRQ)).toEqual(0);
    await cpu.writeUint32(SM0_INSTR, pioIRQ(false, false, 0x13));
    expect(await cpu.readUint32(IRQ)).toEqual(1 << 3);
  });

  it('should correctly execute a program with an `WAIT IRQ 7` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ, 0xff);
    await cpu.writeUint32(INSTR_MEM0, pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_X));
    await cpu.writeUint32(INSTR_MEM1, pioWAIT(true, PIO_WAIT_SRC_IRQ, 7));
    await cpu.writeUint32(INSTR_MEM2, pioJMP(PIO_COND_ALWAYS, 2));
    await enableSM0(); // Starts State Machine #0
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);
    await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 5)); // Set IRQ 5
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);
    await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 7)); // Set IRQ 7
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(2);
    expect(await cpu.readUint32(IRQ)).toEqual(1 << 5); // Wait should have cleared IRQ 7
  });

  it('should correctly execute a program with an `WAIT 0 IRQ 7` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ, 0xff);
    await cpu.writeUint32(SM0_INSTR, pioIRQ(false, false, 7)); // Set IRQ 7
    await cpu.writeUint32(INSTR_MEM0, pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_X));
    await cpu.writeUint32(INSTR_MEM1, pioWAIT(false, PIO_WAIT_SRC_IRQ, 7));
    await cpu.writeUint32(INSTR_MEM2, pioJMP(PIO_COND_ALWAYS, 2));
    await enableSM0(); // Starts State Machine #0
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);
    await cpu.writeUint32(IRQ, 1 << 7); // Clear IRQ 7
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(2);
  });

  it('should update INTR after executing an `IRQ 2` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ, 0xff); // Clear all IRQs
    await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 0x2));
    expect((await cpu.readUint32(INTR)) & 0xf00).toEqual(1 << 10);
  });

  it('should correctly compare X to 0xffffffff after executing a `mov x, ~null` instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(TXF0, 0xffffffff);
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_X, PIO_OP_INVERT, PIO_SRC_NULL)); // X <- ~0 = 0xffffffff
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_Y, 32)); // Y <- 0xffffffff
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 8));
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_XNEY, 16)); // Shouldn't take the jump
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(8); // Assert that the 2nd jump wasn't taken
  });

  it('should wrap the program when it gets to EXECCTRL_WRAP_TOP', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_EXECCTRL,
      (1 << EXECCTRL_WRAP_BOTTOM_SHIFT) | (2 << EXECCTRL_WRAP_TOP_SHIFT),
    );

    // State machine Pseudo code:
    //   jmp .label2
    // .wrap_target
    // label1:
    //   jmp label1
    // label2:
    //   mov x, null
    // .wrap
    // label3:
    //   jmp label3

    await cpu.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_ALWAYS, 2));
    await cpu.writeUint32(INSTR_MEM1, pioJMP(PIO_COND_ALWAYS, 1)); // infinite loop
    await cpu.writeUint32(INSTR_MEM2, pioMOV(PIO_DEST_X, PIO_OP_NONE, PIO_SRC_X));
    await cpu.writeUint32(INSTR_MEM3, pioJMP(PIO_COND_ALWAYS, 3)); // infinite loop

    await enableSM0(); // Starts State Machine #0
    expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);
  });

  it('CTRL.SM_ENABLE이 꺼진 상태 머신은 명령을 실행하지 않는다', async () => {
    // 0번과 1번 명령 모두 1번으로 점프한다. 실행된 머신만 ADDR이 1이 된다.
    await cpu.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_ALWAYS, 1));
    await cpu.writeUint32(INSTR_MEM1, pioJMP(PIO_COND_ALWAYS, 1));

    await enableSM0(); // SM0만 활성화

    expect([
      await cpu.readUint32(SM0_ADDR),
      await cpu.readUint32(SM1_ADDR),
      await cpu.readUint32(SM2_ADDR),
      await cpu.readUint32(SM3_ADDR),
    ]).toEqual([1, 0, 0, 0]);
  });

  it('should automatically pull when Autopull is enabled', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPULL | (4 << SHIFTCTRL_PULL_THRESH_SHIFT) | OUT_SHIFTDIR,
    );
    await cpu.writeUint32(TXF0, 0x5);
    await cpu.writeUint32(TXF0, 0x6);
    await cpu.writeUint32(TXF0, 0x7);

    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 4)); // 5
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 4));
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 4)); // 6
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 4));
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 4)); // 7
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 4));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));

    expect(await cpu.readUint32(RXF0)).toEqual(0x567);
  });

  it('should not Autopull in the middle of OUT instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPULL | (4 << SHIFTCTRL_PULL_THRESH_SHIFT) | OUT_SHIFTDIR,
    );
    await cpu.writeUint32(TXF0, 0x25);
    await cpu.writeUint32(TXF0, 0x36);

    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));

    expect(await cpu.readUint32(RXF0)).toEqual(0x25);
  });

  it('should stall until the TX FIFO fills when executing an OUT instruction with Autopull', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPULL | (4 << SHIFTCTRL_PULL_THRESH_SHIFT) | OUT_SHIFTDIR,
    );

    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 4));

    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
      EXECCTRL_EXEC_STALLED,
    );

    console.log('now writing to TXF0');
    await cpu.writeUint32(TXF0, 0x36); // Unstalls the machine
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
  });

  it('should automatically push when Autopush is enabled', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPUSH | (8 << SHIFTCTRL_PUSH_THRESH_SHIFT) | OUT_SHIFTDIR,
    );

    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 0x13));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));

    expect(await cpu.readUint32(RXF0)).toEqual(0x13);
  });

  it('should only Autopush at the end the the IN instruction', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPUSH | (8 << SHIFTCTRL_PUSH_THRESH_SHIFT) | OUT_SHIFTDIR,
    );

    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_X, PIO_OP_INVERT, PIO_SRC_NULL));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 16));

    expect(await cpu.readUint32(RXF0)).toEqual(0xffff);
  });

  it('should stall until the RX FIFO has capacity when executing an IN instruction with Autopush', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPUSH | (8 << SHIFTCTRL_PUSH_THRESH_SHIFT) | OUT_SHIFTDIR,
    );

    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 15));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 16));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 17));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 18));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 19));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 8)); // Should fill the RX FIFO and stall!

    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
      EXECCTRL_EXEC_STALLED,
    );

    expect(await cpu.readUint16(RXF0)).toEqual(15); // Unstalls the machine
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
    expect(await cpu.readUint16(RXF0)).toEqual(16);
    expect(await cpu.readUint16(RXF0)).toEqual(17);
    expect(await cpu.readUint16(RXF0)).toEqual(18);
    expect(await cpu.readUint16(RXF0)).toEqual(19);
  });

  describe('INSTR 주입·EXEC 명령의 PC 처리 (§3.5.7)', () => {
    const SM0_RESTART = 1 << 4;
    const PIO_NOP = () => pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_Y);

    it('SMx_INSTR로 실행한 즉시 만족하는 WAIT는 PC를 진행시키지 않는다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(IRQ, 0xff);
      await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 5));
      await cpu.writeUint32(SM0_INSTR, pioIRQ(false, false, 7));
      await cpu.writeUint32(SM0_INSTR, pioWAIT(true, PIO_WAIT_SRC_IRQ, 7));
      expect(await cpu.readUint32(IRQ)).toEqual(0); // 조건이 맞아 IRQ 7을 소비했다
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
    });

    it('SMx_INSTR로 주입한 WAIT가 멈췄다 풀려도 PC는 진행하지 않는다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(IRQ, 0xff);
      await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 5));
      await cpu.writeUint32(SM0_INSTR, pioWAIT(true, PIO_WAIT_SRC_IRQ, 6));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
      await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 6));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
    });

    it('프로그램 명령이 멈춘 동안 주입한 WAIT가 풀려도 프로그램 명령을 건너뛰지 않는다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(IRQ, 0xff);
      await cpu.writeUint32(INSTR_MEM0, pioWAIT(true, PIO_WAIT_SRC_IRQ, 7));
      await cpu.writeUint32(INSTR_MEM1, pioJMP(PIO_COND_ALWAYS, 1));
      await enableSM0(); // SM0 시작: 0번 WAIT에서 멈춘다
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(0);

      await cpu.writeUint32(SM0_INSTR, pioWAIT(true, PIO_WAIT_SRC_IRQ, 6)); // 주입한 명령도 멈춘다
      await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 6));
      // 주입한 명령이 끝났다. 멈췄던 프로그램 명령이 다시 실행되어 PC는 0에 남는다
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(0);

      // IRQ 7을 올리고 SM0을 껐다 켜서 프로그램을 다시 실행한다. 건너뛰지 않았다면 0번 WAIT가 IRQ 7을 소비한다
      await cpu.writeUint32(SM2_INSTR, pioIRQ(false, false, 7));
      await cpu.writeUint32(CTRL, 0);
      await enableSM0();
      expect((await cpu.readUint32(IRQ)) & (1 << 7)).toEqual(0);
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);
    });

    describe('OUT EXEC로 실행한 명령이 멈춘 경우', () => {
      // 4번: OUT EXEC, 5번: 제자리 점프. OSR에는 blocking PULL 명령을 미리 넣어 둔다.
      // TX FIFO가 비어 있어 EXEC로 실행한 PULL이 멈춘다.
      async function startStalledOutExec() {
        await resetStateMachines();
        await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
        await cpu.writeUint32(INSTR_MEM4, pioOUT(PIO_DEST_EXEC, 32));
        await cpu.writeUint32(INSTR_MEM5, pioJMP(PIO_COND_ALWAYS, 5));
        await cpu.writeUint32(TXF0, pioPULL(false, true));
        await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
        await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 4));
        await cpu.writeUint32(FDEBUG, 0xffffffff);
        await enableSM0(); // SM0 시작
        // 5번이 제자리 점프라 PC만으로는 멈춤을 구별할 수 없다. TXSTALL 래치로 멈춤을 확인한다
        expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXSTALL).toEqual(FDEBUG_TXSTALL);
      }

      it('PC는 OUT EXEC 사이클에 이미 다음 명령으로 넘어가고 멈춤이 풀려도 더 진행하지 않는다', async () => {
        await startStalledOutExec();
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);

        await cpu.writeUint32(TXF0, 0x1234); // 멈춘 PULL이 풀려 값을 꺼낸다
        expect((await cpu.readUint32(FLEVEL)) & (0xf << TX0_SHIFT)).toEqual(0);
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
      });

      it('SM_RESTART로 취소해도 OUT EXEC를 다시 실행하지 않는다', async () => {
        await startStalledOutExec();
        await cpu.writeUint32(CTRL, SM0_RESTART); // SM0 정지와 함께 재시작
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);

        await enableSM0();
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
      });

      it('SMx_INSTR로 취소해도 OUT EXEC를 다시 실행하지 않는다', async () => {
        await startStalledOutExec();
        await cpu.writeUint32(SM0_INSTR, PIO_NOP());
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
      });
    });

    it('프로그램의 OUT EXEC 대상이 JMP면 PC는 점프 대상이고 더 진행하지 않는다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(INSTR_MEM1, pioOUT(PIO_DEST_EXEC, 32));
      await cpu.writeUint32(INSTR_MEM2, pioJMP(PIO_COND_ALWAYS, 2));
      await cpu.writeUint32(INSTR_MEM5, pioJMP(PIO_COND_ALWAYS, 5));
      await cpu.writeUint32(TXF0, pioJMP(PIO_COND_ALWAYS, 5));
      await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
      await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 1));
      await enableSM0();
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
    });

    it('WRAP_TOP의 OUT EXEC 대상이 멈추면 PC는 WRAP_BOTTOM으로 넘어간다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(
        SM0_EXECCTRL,
        (2 << EXECCTRL_WRAP_BOTTOM_SHIFT) | (4 << EXECCTRL_WRAP_TOP_SHIFT),
      );
      await cpu.writeUint32(INSTR_MEM2, pioJMP(PIO_COND_ALWAYS, 2));
      await cpu.writeUint32(INSTR_MEM4, pioOUT(PIO_DEST_EXEC, 32));
      await cpu.writeUint32(TXF0, pioPULL(false, true));
      await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
      await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 4));
      await enableSM0(); // TX FIFO가 비어 EXEC로 실행한 PULL이 멈춘다
      expect(await cpu.readUint32(SM0_ADDR)).toEqual(2);
    });

    describe('autopull로 멈춘 OUT이 풀리는 경우', () => {
      // 빈 TX FIFO에서 autopull OUT이 멈춘다. CPU가 TX FIFO에 쓰면 그 자리에서 멈춤이 풀린다.
      async function enableAutopull() {
        await resetStateMachines();
        await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR | SHIFTCTRL_AUTOPULL);
      }

      /** SM0을 멈춘 뒤 X를 RX FIFO로 내보내 읽는다. */
      async function readX() {
        await cpu.writeUint32(CTRL, 0);
        await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_ISR, PIO_OP_NONE, PIO_SRC_X));
        await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
        return cpu.readUint32(RXF0);
      }

      it('프로그램의 OUT EXEC가 풀리면 대상 명령을 다음 프로그램 명령보다 먼저 실행한다', async () => {
        await enableAutopull();
        // 1번: OUT EXEC, 2번: X <- Y, 3번: 제자리 점프. 대상 명령은 Y에 7을 넣는다
        await cpu.writeUint32(INSTR_MEM1, pioOUT(PIO_DEST_EXEC, 32));
        await cpu.writeUint32(INSTR_MEM2, pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_Y));
        await cpu.writeUint32(INSTR_MEM3, pioJMP(PIO_COND_ALWAYS, 3));
        await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_Y, 0));
        await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 1));
        await enableSM0();
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);

        await cpu.writeUint32(TXF0, pioSET(PIO_DEST_Y, 7));
        // SM0을 껐다 켜서 남은 프로그램을 실행한다
        await cpu.writeUint32(CTRL, 0);
        await enableSM0();
        expect(await readX()).toEqual(7);
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(3);
      });

      it('SMx_INSTR로 주입한 OUT EXEC가 풀리면 대상 명령을 실행한다', async () => {
        await enableAutopull();
        await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 2));
        await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_EXEC, 32));
        expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
          EXECCTRL_EXEC_STALLED,
        );

        await cpu.writeUint32(TXF0, pioJMP(PIO_COND_ALWAYS, 5));
        expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(5);
      });

      it('프로그램의 OUT PC가 풀리면 PC는 OSR에서 꺼낸 값이다', async () => {
        await enableAutopull();
        await cpu.writeUint32(INSTR_MEM1, pioOUT(PIO_DEST_PC, 5));
        await cpu.writeUint32(INSTR_MEM3, pioJMP(PIO_COND_ALWAYS, 3));
        await cpu.writeUint32(INSTR_MEM4, pioJMP(PIO_COND_ALWAYS, 4));
        await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 1));
        await enableSM0();
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(1);

        await cpu.writeUint32(TXF0, 3);
        expect(await cpu.readUint32(SM0_ADDR)).toEqual(3);
      });
    });
  });
});

// INTR은 FIFO 수준과 irq 플래그에서 계산한다. IRQ0 그룹과 IRQ1 그룹이 서로 다른 라인을 구동한다.
// §3.4.5.2: OUT은 OSR에서 비트 수만큼 밀어내고 출력 시프트 카운트를 그만큼 올린다(32에서 포화).
// 비트 수 32(00000으로 인코딩)도 OSR을 모두 밀어내 OSR에는 0이 남는다.
describe('PIO: OUT 비트 수 32', () => {
  function createMachine(shiftCtrl: number) {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    rp2040.writeUint32(SM0_SHIFTCTRL, shiftCtrl);
    return { rp2040, sm };
  }

  it.each([
    ['오른쪽', OUT_SHIFTDIR],
    ['왼쪽', 0],
  ])('%s 시프트에서 OUT X, 32는 OSR을 비우고 이어지는 OUT은 0을 읽는다', (_name, shiftCtrl) => {
    const { rp2040, sm } = createMachine(shiftCtrl);
    rp2040.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_OSR, PIO_OP_INVERT, PIO_SRC_NULL));
    rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_X, 32));
    expect(sm.x).toBe(0xffffffff);
    expect(sm.outputShiftReg).toBe(0);
    rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_Y, 8));
    expect(sm.y).toBe(0);
  });

  it('OUT ISR, 32는 ISR 카운트를 32로 두고 OSR을 비운다', () => {
    const { rp2040, sm } = createMachine(OUT_SHIFTDIR);
    rp2040.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_OSR, PIO_OP_INVERT, PIO_SRC_NULL));
    rp2040.writeUint32(SM0_INSTR, pioOUT(6, 32));
    expect(sm.inputShiftReg).toBe(0xffffffff);
    expect(sm.inputShiftCount).toBe(32);
    expect(sm.outputShiftReg).toBe(0);
  });
});
