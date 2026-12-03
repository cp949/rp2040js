import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../../test-utils/create-test-driver.js';
import { ICortexTestDriver } from '../../test-utils/test-driver.js';
import { MockClock } from '../clock/mock-clock.js';
import { SimulationClock } from '../clock/simulation-clock.js';
import { GPIOPinState } from '../gpio-pin.js';
import { IRQ as IRQ_NUMBER } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { Simulator } from '../simulator.js';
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
  PIO_DEST_PINDIRS,
  PIO_DEST_PINS,
  PIO_DEST_X,
  PIO_DEST_Y,
  PIO_MOV_DEST_EXEC,
  PIO_MOV_DEST_ISR,
  PIO_MOV_DEST_OSR,
  PIO_MOV_DEST_PC,
  PIO_MOV_DEST_X,
  PIO_MOV_DEST_Y,
  PIO_OP_BITREV,
  PIO_OP_INVERT,
  PIO_OP_NONE,
  PIO_SRC_ISR,
  PIO_SRC_NULL,
  PIO_SRC_OSR,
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
import { DREQChannel } from './dma.js';

const CTRL = 0x50200000;
const FSTAT = 0x50200004;
const FLEVEL = 0x5020000c;
const TXF0 = 0x50200010;
const RXF0 = 0x50200020;
const IRQ = 0x50200030;
const INSTR_MEM0 = 0x50200048;
const INSTR_MEM1 = 0x5020004c;
const INSTR_MEM2 = 0x50200050;
const INSTR_MEM3 = 0x50200054;
const INSTR_MEM4 = 0x50200058;
const INSTR_MEM5 = 0x5020005c;
const SM0_SHIFTCTRL = 0x502000d0;
const SM0_EXECCTRL = 0x502000cc;
const SM0_ADDR = 0x502000d4;
const SM0_INSTR = 0x502000d8;
const SM0_PINCTRL = 0x502000dc;
const SM1_ADDR = 0x502000ec;
const SM2_ADDR = 0x50200104;
const SM3_ADDR = 0x5020011c;
const SM2_INSTR = 0x50200108;
const INTR = 0x50200128;
const IRQ0_INTE = 0x5020012c;
const FDEBUG = 0x50200008; // Debug register

const NVIC_ISPR = 0xe000e200;
const NVIC_ICPR = 0xe000e280;

// Interrupt flags
const PIO_IRQ0 = 1 << 7;
const INTR_SM0_RXNEMPTY = 1 << 0;
const INTR_SM0_TXNFULL = 1 << 4;

// SHIFTs for FLEVEL
const TX0_SHIFT = 0;
const RX0_SHIFT = 4;

// FSTAT bits (SM0)
const FSTAT_RXFULL = 1 << 0;
const FSTAT_RXEMPTY = 1 << 8;
const FSTAT_TXFULL = 1 << 16;
const FSTAT_TXEMPTY = 1 << 24;

// SM0_SHIFTCTRL bits (표 392: bit 31 = FJOIN_RX, bit 30 = FJOIN_TX)
const FJOIN_RX = (1 << 31) >>> 0;
const FJOIN_TX = 1 << 30;
const IN_SHIFTDIR = 1 << 18;
const OUT_SHIFTDIR = 1 << 19;
const SHIFTCTRL_AUTOPULL = 1 << 17;
const SHIFTCTRL_AUTOPUSH = 1 << 16;
const SHIFTCTRL_PULL_THRESH_SHIFT = 25;
const SHIFTCTRL_PUSH_THRESH_SHIFT = 20;

// EXECCTRL bits:
const EXECCTRL_EXEC_STALLED = 1 << 31;
const EXECCTRL_STATUS_SEL = 1 << 4;
const EXECCTRL_WRAP_BOTTOM_SHIFT = 7;
const EXECCTRL_WRAP_TOP_SHIFT = 12;
const EXECCTRL_STATUS_N_SHIFT = 0;

// FDEBUG bits
const FDEBUG_TXSTALL = 1 << 24;
const FDEBUG_RXSTALL = 1 << 0;
const FDEBUG_TXOVER = 1 << 16;
const FDEBUG_RXUNDER = 1 << 8;

const DBG_PADOUT = 0x5020003c;
const DBG_PADOE = 0x50200040;

const SET_COUNT_SHIFT = 26;
const SET_COUNT_BASE = 5;
const OUT_COUNT_SHIFT = 20;

const VALID_PINS_MASK = 0x3fffffff;

describe('PIO', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  // 이전 구현은 CTRL 쓰기가 상태 머신을 최대 1000스텝 동기 실행했다. 같은 만큼 가상 시계를 진행한다(분주비 1).
  async function enableSM0() {
    await cpu.writeUint32(CTRL, 1);
    await cpu.advanceClock(1000);
  }

  async function resetStateMachines() {
    await cpu.writeUint32(CTRL, 0xf0);
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 0)); // Jump machine 0 to address 0
    // Clear FIFOs
    await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX);
    // Values at reset
    await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR);
    await cpu.writeUint32(SM0_PINCTRL, 5 << SET_COUNT_SHIFT);
  }

  it('should execute a `SET PINS` instruction correctly', async () => {
    // SET PINS, 13
    // then check the debug register and verify that that output from the pins matches the PINS value
    const shiftAmount = 0;
    const pinsQty = 5;
    const pinsValue = 13;
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_PINCTRL,
      (pinsQty << SET_COUNT_SHIFT) | (shiftAmount << SET_COUNT_BASE),
    );
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, pinsValue));
    expect((await cpu.readUint32(DBG_PADOUT)) & (((1 << pinsQty) - 1) << shiftAmount)).toBe(
      pinsValue << shiftAmount,
    );
  });

  it('should execute a `MOV PINS, X` instruction correctly', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 8));
    await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_X));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(8);
  });

  describe('핀 범위가 GPIO31을 넘을 때 (§3.5.6.1)', () => {
    it('SET PINS가 GPIO31 다음 GPIO0으로 이어진다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_PINCTRL, (5 << SET_COUNT_SHIFT) | (30 << SET_COUNT_BASE));
      await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b11111));
      // 데이터 비트 0~4는 GPIO30, 31, 0, 1, 2에 간다. GPIO30·31은 칩에 없어 값이 남지 않는다.
      expect(await cpu.readUint32(DBG_PADOUT)).toBe(0b00111);
    });

    it('SET PINS의 하위 비트만 GPIO31에 가고 나머지는 GPIO0으로 이어진다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_PINCTRL, (2 << SET_COUNT_SHIFT) | (31 << SET_COUNT_BASE));
      await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b10));
      expect(await cpu.readUint32(DBG_PADOUT)).toBe(0b1);
    });

    it('SET PINDIRS가 GPIO31 다음 GPIO0으로 이어진다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_PINCTRL, (5 << SET_COUNT_SHIFT) | (30 << SET_COUNT_BASE));
      await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0b11111));
      expect(await cpu.readUint32(DBG_PADOE)).toBe(0b00111);
    });

    it('OUT_COUNT가 32이고 OUT_BASE가 0이 아니면 데이터가 OUT_BASE만큼 회전해 GPIO에 간다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_PINCTRL, (32 << OUT_COUNT_SHIFT) | 4);
      await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 0xf));
      await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_X));
      // 데이터 비트 0~3이 GPIO4~7에 간다
      expect(await cpu.readUint32(DBG_PADOUT)).toBe(0xf0);
    });

    it('OUT_COUNT가 32이면 데이터 비트 28~31이 GPIO0~3으로 이어진다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_PINCTRL, (32 << OUT_COUNT_SHIFT) | 4);
      await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_X, PIO_OP_INVERT, PIO_SRC_NULL));
      await cpu.writeUint32(SM0_INSTR, pioMOV(PIO_DEST_PINS, PIO_OP_NONE, PIO_SRC_X));
      // X = 0xffffffff. 모든 GPIO가 켜진다.
      expect(await cpu.readUint32(DBG_PADOUT)).toBe(VALID_PINS_MASK);
    });
  });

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

  it('should update TXNFULL flag in INTR according to the level of the TX FIFO (issue #73)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ0_INTE, INTR_SM0_TXNFULL);
    expect((await cpu.readUint32(INTR)) & INTR_SM0_TXNFULL).toEqual(INTR_SM0_TXNFULL);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(PIO_IRQ0);
    await cpu.writeUint32(TXF0, 1);
    await cpu.writeUint32(TXF0, 2);
    await cpu.writeUint32(TXF0, 3);
    await cpu.writeUint32(NVIC_ICPR, PIO_IRQ0);
    expect((await cpu.readUint32(INTR)) & INTR_SM0_TXNFULL).toEqual(INTR_SM0_TXNFULL);
    await cpu.writeUint32(TXF0, 3);
    await cpu.writeUint32(NVIC_ICPR, PIO_IRQ0);

    // At this point, TX FIFO should be full and the flag/interrupt will be cleared
    expect((await cpu.readUint32(INTR)) & INTR_SM0_TXNFULL).toEqual(0);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(0);

    // Pull an item, so TX FIFO should be "not empty" again
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect((await cpu.readUint32(INTR)) & INTR_SM0_TXNFULL).toEqual(INTR_SM0_TXNFULL);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(PIO_IRQ0);
  });

  it('should set TXSTALL flag in FDEBUG when trying to pull from an empty TX FIFO and only clear it after TX is no longer stalled', async () => {
    await resetStateMachines();

    // Clear FDEBUG register
    await cpu.writeUint32(FDEBUG, 0xffffffff);
    expect(await cpu.readUint32(FDEBUG)).toBe(0);

    // Make sure TX FIFO is empty
    expect(await cpu.readUint32(FLEVEL)).toEqual(0 << TX0_SHIFT);

    // 빈 TX FIFO에서 blocking PULL을 실행한다. block 인자 true가 Blk 비트다(§3.4.7.1).
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, true));
    // 멈춤을 확인해 이 테스트가 blocking PULL 경로를 지나는지 고정한다
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
      EXECCTRL_EXEC_STALLED,
    );

    // Check that the TXSTALL flag is set
    expect((await cpu.readUint32(FDEBUG)) & (FDEBUG_TXSTALL << 0)).toEqual(FDEBUG_TXSTALL << 0);

    // Try clearing the TXSTALL flag while TX FIFO is still empty
    await cpu.writeUint32(FDEBUG, FDEBUG_TXSTALL << 0);

    // Verify the flag is NOT cleared because TX is still stalled
    expect((await cpu.readUint32(FDEBUG)) & (FDEBUG_TXSTALL << 0)).toEqual(FDEBUG_TXSTALL << 0);

    // Push something to TX FIFO to unstall it
    await cpu.writeUint32(TXF0, 42);
    // 멈췄던 PULL이 42를 꺼내 TX FIFO가 다시 비고 멈춤이 풀린다
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
    expect(await cpu.readUint32(FLEVEL)).toEqual(0 << TX0_SHIFT);

    // Now try clearing the flag again
    await cpu.writeUint32(FDEBUG, FDEBUG_TXSTALL << 0);

    // Now the flag should be cleared
    expect((await cpu.readUint32(FDEBUG)) & (FDEBUG_TXSTALL << 0)).toEqual(0);
  });

  it('non-blocking PULL은 TX FIFO가 비어도 멈추지 않고 X를 OSR에 복사한다 (§3.4.7.2)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 9));
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 32));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(9);
  });

  it('non-blocking PULL은 빈 TX FIFO에서 FDEBUG.TXSTALL을 세우지 않는다 (§3.4.7.2, FDEBUG 표)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(FDEBUG, 0xffffffff);
    // TXSTALL은 blocking PULL과 autopull OUT의 멈춤만 정의한다. non-blocking은 멈추지 않는다
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, false));
    expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXSTALL).toEqual(0);
  });

  it('non-blocking PUSH가 세운 RXSTALL은 write-1-to-clear로 지워진다 (§3.4.6.2)', async () => {
    await resetStateMachines();
    // FJOIN_TX로 RX FIFO를 0칸으로 만들어 항상 가득 찬 상태로 둔다(표 392)
    await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
    await cpu.writeUint32(FDEBUG, 0xffffffff);
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(FDEBUG_RXSTALL);
    // 상태 머신은 멈추지 않았고 버려진 데이터는 한 번의 사건이므로 W1C 뒤 다시 세워지지 않는다
    await cpu.writeUint32(FDEBUG, FDEBUG_RXSTALL);
    expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(0);
  });

  it('non-blocking PUSH는 RX FIFO가 가득 차도 멈추지 않고 ISR을 비우며 RXSTALL을 세운다 (§3.4.6.2)', async () => {
    await resetStateMachines();
    // FJOIN_TX로 RX FIFO를 0칸으로 만들어 항상 가득 찬 상태로 둔다(표 392)
    await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
    await cpu.writeUint32(FDEBUG, 0xffffffff);
    await cpu.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 9));
    await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_X, 32));
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
    expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(FDEBUG_RXSTALL);

    // FJOIN을 풀어 RX를 되살린 뒤 다시 PUSH하면 ISR이 0이다(버려진 값이 ISR에 남지 않았다)
    await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR);
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect((await cpu.readUint32(FLEVEL)) & (0xf << RX0_SHIFT)).toEqual(1 << RX0_SHIFT);
    expect(await cpu.readUint32(RXF0)).toBe(0);
  });

  describe('멈춤 취소 경로', () => {
    const SM0_RESTART = 1 << 4;
    const PIO_NOP = () => pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_Y);

    it('SM_RESTART는 멈춘 PULL의 EXEC_STALLED와 TXSTALL 래치를 지운다 (CTRL SM_RESTART, §3.5.7)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      await cpu.writeUint32(SM0_INSTR, pioPULL(false, true));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );

      await cpu.writeUint32(CTRL, SM0_RESTART);
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
      // 멈춤이 끝났으므로 W1C 뒤에 TXSTALL이 다시 세워지지 않는다
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXSTALL).toEqual(0);
    });

    it('멈춘 INSTR 위에 NOP을 쓰면 멈춤이 취소되어 이후 TX 쓰기가 FIFO에 남는다 (§3.5.7)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_INSTR, pioPULL(false, true));
      await cpu.writeUint32(SM0_INSTR, PIO_NOP());
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);

      await cpu.writeUint32(TXF0, 0x77);
      // 취소된 PULL이 데이터를 꺼내지 않았으므로 TX FIFO에 1칸이 남는다
      expect((await cpu.readUint32(FLEVEL)) & (0xf << TX0_SHIFT)).toEqual(1 << TX0_SHIFT);
    });

    it('FJOIN 변경으로 풀린 autopush 멈춤은 RXSTALL 래치를 남기지 않는다 (§3.5.3)', async () => {
      await resetStateMachines();
      const base = SHIFTCTRL_AUTOPUSH | (8 << SHIFTCTRL_PUSH_THRESH_SHIFT) | IN_SHIFTDIR;
      await cpu.writeUint32(SM0_SHIFTCTRL, base | FJOIN_TX);
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      // FJOIN_TX면 RX FIFO가 0칸이므로 autopush가 멈춘다
      await cpu.writeUint32(SM0_INSTR, pioIN(PIO_SRC_NULL, 8));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(FDEBUG_RXSTALL);

      // FJOIN을 풀면 RX FIFO가 4칸이 되어 멈춤이 풀린다
      await cpu.writeUint32(SM0_SHIFTCTRL, base);
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(0);
    });

    // 멈춤이 이어지는 동안에는 W1C 뒤에도 STALL 플래그가 다시 서고, 풀린 뒤에만 지워진다.
    // 풀림 경로에서 래치를 지우는 변경이 멈춤 중 재설정을 깨지 않는지 고정한다.
    it('멈춘 blocking PUSH의 RXSTALL은 W1C 뒤 다시 서고 RX를 읽어 풀린 뒤에만 지워진다 (FDEBUG 표)', async () => {
      await resetStateMachines();
      for (let i = 0; i < 4; i++) {
        await cpu.writeUint32(SM0_INSTR, pioPUSH(false, true));
      }
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      // RX FIFO 4칸이 가득 차 다섯 번째 PUSH가 멈춘다
      await cpu.writeUint32(SM0_INSTR, pioPUSH(false, true));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(FDEBUG_RXSTALL);

      await cpu.readUint32(RXF0);
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXSTALL).toEqual(0);
    });

    it('멈춘 autopull OUT의 TXSTALL은 W1C 뒤 다시 서고 TX 쓰기로 풀린 뒤에만 지워진다 (FDEBUG 표)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(
        SM0_SHIFTCTRL,
        SHIFTCTRL_AUTOPULL | (8 << SHIFTCTRL_PULL_THRESH_SHIFT) | OUT_SHIFTDIR,
      );
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      // 재시작 뒤 OSR 카운트가 32라 autopull이 필요하지만 TX FIFO가 비어 OUT이 멈춘다
      await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_NULL, 8));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXSTALL).toEqual(FDEBUG_TXSTALL);

      await cpu.writeUint32(TXF0, 1);
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(0);
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXSTALL).toEqual(0);
    });
  });

  it('autopull이 켜져 있고 OSR이 가득 차면 IfEmpty 0 PULL도 no-op이다 (§3.4.7.2 Note, §3.5.4.2)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPULL | (8 << SHIFTCTRL_PULL_THRESH_SHIFT) | OUT_SHIFTDIR,
    );
    await cpu.writeUint32(SM0_PINCTRL, 32 << OUT_COUNT_SHIFT);
    await cpu.writeUint32(TXF0, 0x11);
    await cpu.writeUint32(TXF0, 0x22);

    await cpu.writeUint32(SM0_INSTR, pioPULL(false, true)); // OSR = 0x11
    // OSR이 가득 찬 상태의 PULL은 barrier이므로 0x22를 꺼내지 않는다
    await cpu.writeUint32(SM0_INSTR, pioPULL(false, true));
    expect((await cpu.readUint32(FLEVEL)) & (0xf << TX0_SHIFT)).toEqual(1 << TX0_SHIFT);
    await cpu.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 32));
    expect(await cpu.readUint32(DBG_PADOUT)).toBe(0x11);
  });

  it('should update RXFNEMPTY flag in INTR according to the level of the RX FIFO (issue #73)', async () => {
    await resetStateMachines();
    await cpu.writeUint32(IRQ0_INTE, INTR_SM0_RXNEMPTY);
    await cpu.writeUint32(NVIC_ICPR, PIO_IRQ0);

    // RX FIFO starts empty
    expect((await cpu.readUint32(INTR)) & INTR_SM0_RXNEMPTY).toEqual(0);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(0);

    // Push an item so it's no longer empty...
    await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
    expect((await cpu.readUint32(INTR)) & INTR_SM0_RXNEMPTY).toEqual(INTR_SM0_RXNEMPTY);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(PIO_IRQ0);

    // Read the item and it should be empty again
    await cpu.readUint32(RXF0);
    await cpu.writeUint32(NVIC_ICPR, PIO_IRQ0);
    expect((await cpu.readUint32(INTR)) & INTR_SM0_RXNEMPTY).toEqual(0);
    expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(0);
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

  describe('SHIFTCTRL.FJOIN', () => {
    const SM0_FSTAT_MASK = FSTAT_RXFULL | FSTAT_RXEMPTY | FSTAT_TXFULL | FSTAT_TXEMPTY;
    const RX0_LEVEL_MASK = 0xf << RX0_SHIFT;
    const TX0_LEVEL_MASK = 0xf << TX0_SHIFT;

    async function pushRx(count: number) {
      for (let i = 0; i < count; i++) {
        await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
      }
    }

    it('FJOIN_TX를 켜면 TX FIFO가 8칸이 되고 RX FIFO는 FULL이면서 EMPTY가 된다 (표 392, §3.5.3)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      for (let i = 1; i <= 7; i++) {
        await cpu.writeUint32(TXF0, i);
      }
      expect((await cpu.readUint32(FSTAT)) & FSTAT_TXFULL).toEqual(0);
      await cpu.writeUint32(TXF0, 8);
      await cpu.writeUint32(TXF0, 9); // 가득 찬 FIFO에 쓴 값은 버려진다
      expect((await cpu.readUint32(FLEVEL)) & TX0_LEVEL_MASK).toEqual(8 << TX0_SHIFT);
      expect((await cpu.readUint32(FSTAT)) & SM0_FSTAT_MASK).toEqual(
        FSTAT_TXFULL | FSTAT_RXFULL | FSTAT_RXEMPTY,
      );
      // RX가 0칸이므로 blocking PUSH는 멈춘다(§3.5.3). pioPUSH의 두 번째 인자 true가 Block 비트다.
      await cpu.writeUint32(SM0_INSTR, pioPUSH(false, true));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
      expect((await cpu.readUint32(FLEVEL)) & RX0_LEVEL_MASK).toEqual(0);
      // 0칸 RX를 읽으면 빈 FIFO 읽기와 같이 RXUNDER를 세운다
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      await cpu.readUint32(RXF0);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_RXUNDER).toEqual(FDEBUG_RXUNDER);
    });

    it('FJOIN_RX를 켜면 RX FIFO가 8칸이 되고 TX FIFO는 FULL이면서 EMPTY가 된다 (표 392, §3.5.3)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_RX | IN_SHIFTDIR | OUT_SHIFTDIR);
      await pushRx(7);
      expect((await cpu.readUint32(FSTAT)) & FSTAT_RXFULL).toEqual(0);
      await pushRx(1);
      expect((await cpu.readUint32(FLEVEL)) & RX0_LEVEL_MASK).toEqual(8 << RX0_SHIFT);
      expect((await cpu.readUint32(FSTAT)) & SM0_FSTAT_MASK).toEqual(
        FSTAT_RXFULL | FSTAT_TXFULL | FSTAT_TXEMPTY,
      );
      // TX가 0칸이므로 쓴 값은 가득 찬 FIFO 쓰기와 같이 버려지고 TXOVER를 세운다
      await cpu.writeUint32(FDEBUG, 0xffffffff);
      await cpu.writeUint32(TXF0, 1);
      expect((await cpu.readUint32(FLEVEL)) & TX0_LEVEL_MASK).toEqual(0);
      expect((await cpu.readUint32(FDEBUG)) & FDEBUG_TXOVER).toEqual(FDEBUG_TXOVER);
      // blocking PULL은 멈춘다
      await cpu.writeUint32(SM0_INSTR, pioPULL(false, true));
      expect((await cpu.readUint32(SM0_EXECCTRL)) & EXECCTRL_EXEC_STALLED).toEqual(
        EXECCTRL_EXEC_STALLED,
      );
    });

    it('두 비트를 모두 켜면 두 FIFO 모두 쓸 수 없다 (§3.5.3)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | FJOIN_RX | IN_SHIFTDIR | OUT_SHIFTDIR);
      await cpu.writeUint32(TXF0, 1);
      // non-blocking PUSH라 멈추지 않고 값을 버린다
      await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
      expect(await cpu.readUint32(FLEVEL)).toEqual(0);
      expect((await cpu.readUint32(FSTAT)) & SM0_FSTAT_MASK).toEqual(SM0_FSTAT_MASK);
    });

    it('FJOIN 비트가 바뀌면 두 FIFO를 비우고, FJOIN 밖의 비트만 바뀌면 비우지 않는다 (표 392)', async () => {
      await resetStateMachines();
      await cpu.writeUint32(TXF0, 1);
      await cpu.writeUint32(TXF0, 2);
      await pushRx(3);
      expect(await cpu.readUint32(FLEVEL)).toEqual((2 << TX0_SHIFT) | (3 << RX0_SHIFT));

      // FJOIN 비트가 그대로면 같은 값이든 다른 필드가 바뀌든 FIFO 내용을 유지한다
      await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(await cpu.readUint32(FLEVEL)).toEqual((2 << TX0_SHIFT) | (3 << RX0_SHIFT));
      await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR);
      expect(await cpu.readUint32(FLEVEL)).toEqual((2 << TX0_SHIFT) | (3 << RX0_SHIFT));

      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(await cpu.readUint32(FLEVEL)).toEqual(0);
    });

    // 두 비트가 모두 켜졌을 때 TX를 우선하는 구현은 이 전환에서 TX 깊이가 8로 같아 비우지 않는다.
    it('FJOIN_TX에서 FJOIN_TX|FJOIN_RX를 거쳐 돌아오면 이전 TX 항목이 남지 않는다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      for (let i = 1; i <= 5; i++) {
        await cpu.writeUint32(TXF0, i);
      }
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | FJOIN_RX | IN_SHIFTDIR | OUT_SHIFTDIR);
      // 다시 TX만 join하면 이전 항목이 남아 있지 않아야 한다
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(await cpu.readUint32(FLEVEL)).toEqual(0);
      expect((await cpu.readUint32(FSTAT)) & FSTAT_TXEMPTY).toEqual(FSTAT_TXEMPTY);
    });

    it('FJOIN 변경 직후 INTR과 NVIC가 새 FIFO 상태를 반영한다', async () => {
      await resetStateMachines();
      await cpu.writeUint32(IRQ0_INTE, INTR_SM0_TXNFULL);
      // TX를 가득 채우면 TXNFULL이 꺼진다
      for (let i = 1; i <= 4; i++) {
        await cpu.writeUint32(TXF0, i);
      }
      await cpu.writeUint32(SM0_INSTR, pioPUSH(false, false));
      expect((await cpu.readUint32(INTR)) & (INTR_SM0_TXNFULL | INTR_SM0_RXNEMPTY)).toEqual(
        INTR_SM0_RXNEMPTY,
      );
      // IRQ0 라인이 low인 상태에서 래치된 pending을 지운다. 이후 pending은 FJOIN 변경이 라인을 올려야 생긴다.
      await cpu.writeUint32(NVIC_ICPR, PIO_IRQ0);
      expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(0);

      // FJOIN_TX로 FIFO가 비워지고 TX가 8칸이 되므로 TXNFULL이 켜지고 RXNEMPTY는 꺼진다
      await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      expect((await cpu.readUint32(INTR)) & (INTR_SM0_TXNFULL | INTR_SM0_RXNEMPTY)).toEqual(
        INTR_SM0_TXNFULL,
      );
      expect((await cpu.readUint32(NVIC_ISPR)) & PIO_IRQ0).toEqual(PIO_IRQ0);
    });

    // DMA DREQ는 레지스터로 읽을 수 없어 테스트 드라이버 대신 RP2040 인스턴스를 직접 쓴다.
    // FJOIN별 DREQ 규칙은 pio-fifo.spec.ts가 칩 없이 확인한다. 여기서는 SHIFTCTRL 쓰기가 DREQ 채널 TX0·RX0까지 이어지는지만 본다.
    it('FJOIN 변경 직후 DMA DREQ가 새 FIFO 상태를 반영한다', () => {
      const rp2040 = new RP2040();
      const { dreq } = rp2040;
      const dreqTx = () => !!dreq.isHigh(DREQChannel.DREQ_PIO0_TX0);
      const dreqRx = () => !!dreq.isHigh(DREQChannel.DREQ_PIO0_RX0);
      for (let i = 1; i <= 4; i++) {
        rp2040.writeUint32(TXF0, i);
      }
      expect(dreqTx()).toBe(false);

      // TX가 8칸이 되고 비워지므로 TX DREQ가 켜진다
      rp2040.writeUint32(SM0_SHIFTCTRL, FJOIN_TX | IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(dreqTx()).toBe(true);
      expect(dreqRx()).toBe(false);

      // RX만 합치면 TX는 0칸(가득 참)이므로 TX DREQ가 꺼진다
      rp2040.writeUint32(SM0_SHIFTCTRL, FJOIN_RX | IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(dreqTx()).toBe(false);
      rp2040.writeUint32(SM0_INSTR, pioPUSH(false, false));
      expect(dreqRx()).toBe(true);

      // FJOIN 해제로 RX를 비우면 RX DREQ가 꺼진다
      rp2040.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR);
      expect(dreqRx()).toBe(false);
      expect(dreqTx()).toBe(true);
      rp2040.pio[0].stop();
    });
  });
  // 상태 머신 한 사이클을 `pio.step()` 한 번으로 진행한다. CTRL을 쓰면 실행 루프가 돌아 사이클 수를 셀 수 없으므로
  // SM_ENABLE 대신 `enabled`를 직접 켠다.
  describe('명령 사이클 규칙 (§3.2.2, §3.2.4, §3.4.5.2)', () => {
    function createMachine(program: number[]) {
      const rp2040 = new RP2040();
      const pio = rp2040.pio[0];
      program.forEach((opcode, index) => {
        rp2040.writeUint32(INSTR_MEM0 + index * 4, opcode);
      });
      const sm = pio.machines[0];
      sm.enabled = true;
      const step = (count = 1) => {
        for (let i = 0; i < count; i++) {
          pio.step();
        }
      };
      return { rp2040, pio, sm, step };
    }

    it('delay가 있는 명령은 delay 사이클만큼 다음 명령 실행을 늦춘다', () => {
      const { sm, step } = createMachine([pioSET(PIO_DEST_X, 1, 2), pioSET(PIO_DEST_Y, 1)]);
      step();
      expect(sm.x).toBe(1);
      step(2); // delay 2사이클
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('side-set이 있으면 delay 필드는 남은 비트만 쓴다', () => {
      // sideset_count=1이면 delay는 4비트이고 bit 12는 side-set 값이다
      const { rp2040, sm, step } = createMachine([
        pioSET(PIO_DEST_X, 1, 3) | (1 << 12),
        pioSET(PIO_DEST_Y, 1),
      ]);
      rp2040.writeUint32(SM0_PINCTRL, (1 << 29) | (5 << SET_COUNT_SHIFT));
      step();
      step(3); // delay 3사이클
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('멈췄던 명령은 풀린 사이클이 마지막 사이클이고 delay는 그 뒤에 시작한다', () => {
      const { pio, sm, step } = createMachine([
        pioWAIT(true, PIO_WAIT_SRC_IRQ, 7, 2),
        pioSET(PIO_DEST_Y, 1),
      ]);
      step(3); // WAIT가 IRQ 7을 기다린다
      expect(sm.y).toBe(0);
      pio.irq |= 1 << 7;
      step(); // 조건이 맞는 사이클. 다음 명령은 아직 실행하지 않는다
      expect(sm.y).toBe(0);
      expect(pio.irq & (1 << 7)).toBe(0);
      step(2); // delay 2사이클
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('SMx_INSTR로 주입한 명령은 delay를 무시하고 프로그램의 다음 명령을 늦추지 않는다', () => {
      const { rp2040, sm, step } = createMachine([pioSET(PIO_DEST_Y, 1)]);
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_X, 1, 5));
      expect(sm.x).toBe(1);
      step();
      expect(sm.y).toBe(1);
    });

    it('OUT EXEC는 한 사이클에 실행하고 OSR의 명령은 다음 사이클에 실행한다', () => {
      const { rp2040, sm, step } = createMachine([
        pioPULL(false, false),
        pioOUT(PIO_DEST_EXEC, 32),
        pioSET(PIO_DEST_Y, 1),
      ]);
      rp2040.writeUint32(TXF0, pioSET(PIO_DEST_X, 5));
      step(2); // PULL, OUT EXEC
      expect(sm.x).toBe(0);
      step(); // OSR의 SET X, 5
      expect(sm.x).toBe(5);
      expect(sm.y).toBe(0);
      step(); // 프로그램의 다음 명령
      expect(sm.y).toBe(1);
    });

    it('MOV EXEC도 대상 명령을 다음 사이클에 실행한다', () => {
      const { sm, step } = createMachine([
        pioMOV(PIO_MOV_DEST_EXEC, PIO_OP_NONE, PIO_SRC_X),
        pioSET(PIO_DEST_Y, 1),
      ]);
      sm.x = pioSET(PIO_DEST_X, 6);
      step();
      expect(sm.x).toBe(pioSET(PIO_DEST_X, 6));
      step();
      expect(sm.x).toBe(6);
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('OUT EXEC 자체의 delay는 무시하고 대상 명령의 delay는 적용한다', () => {
      const { rp2040, sm, step } = createMachine([
        pioPULL(false, false),
        pioOUT(PIO_DEST_EXEC, 32, 3),
        pioSET(PIO_DEST_Y, 1),
      ]);
      rp2040.writeUint32(TXF0, pioSET(PIO_DEST_X, 1, 1));
      step(3); // PULL, OUT EXEC, 대상 명령
      expect(sm.x).toBe(1);
      step(); // 대상 명령의 delay 1사이클
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('SM_RESTART는 남은 delay 사이클을 지운다', () => {
      const { sm, step } = createMachine([pioSET(PIO_DEST_X, 1, 5), pioSET(PIO_DEST_Y, 1)]);
      step();
      sm.restart();
      step();
      expect(sm.y).toBe(1);
    });

    it('CPU의 FIFO 쓰기로 풀린 명령은 다음 사이클을 마지막 사이클로 쓴다', () => {
      const { rp2040, sm, step } = createMachine([pioPULL(false, true), pioSET(PIO_DEST_Y, 1)]);
      step(2); // PULL이 빈 TX FIFO에서 멈춘다
      rp2040.writeUint32(TXF0, 5);
      step(); // 멈춘 PULL의 마지막 사이클
      expect(sm.y).toBe(0);
      step();
      expect(sm.y).toBe(1);
    });

    it('다른 상태 머신이 올린 IRQ로 풀린 WAIT는 같은 사이클에 다음 명령을 실행하지 않는다', () => {
      const SM1_INSTR = 0x502000f0;
      const { rp2040, pio, step } = createMachine([
        pioIRQ(false, false, 0),
        pioJMP(PIO_COND_ALWAYS, 1),
        pioWAIT(true, PIO_WAIT_SRC_IRQ, 0),
        pioSET(PIO_DEST_Y, 1),
        pioJMP(PIO_COND_ALWAYS, 4),
      ]);
      const [sm0, sm1] = pio.machines;
      rp2040.writeUint32(SM1_INSTR, pioJMP(PIO_COND_ALWAYS, 2));
      sm0.enabled = false;
      sm1.enabled = true;
      step(); // SM1의 WAIT가 멈춘다
      sm0.enabled = true;
      step(); // SM0이 IRQ 0을 올리고 SM1의 WAIT가 풀린다
      expect(sm1.y).toBe(0);
      step();
      expect(sm1.y).toBe(1);
    });
  });
  // 가상 시계를 clk_sys 사이클 단위로 진행해 분주기를 확인한다. 상태 머신은 `JMP X--` 제자리 루프를 돌아
  // 틱 수를 X의 감소량으로 센다.
  describe('분주기와 가상 시계 구동 (§3.5.5)', () => {
    const SM0_CLKDIV = 0x502000c8;
    const SM1_CLKDIV = 0x502000e0;
    const CLK_REF_CTRL = 0x40008030;
    const CLK_REF_SRC_XOSC = 2;
    const CTRL_SM0 = 1;
    const CTRL_SM1 = 1 << 1;
    const CTRL_CLKDIV_RESTART_SM0 = 1 << 8;
    const START_X = 1000;

    function createCounter() {
      const rp2040 = new RP2040();
      const { pio, clock } = { pio: rp2040.pio[0], clock: rp2040.clock as SimulationClock };
      rp2040.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_XDEC, 0));
      for (const sm of pio.machines) {
        sm.x = START_X;
      }
      const runCycles = (cycles: number) => clock.tick((cycles * 1e9) / rp2040.clkSys);
      /** 제자리 루프가 실행한 횟수 */
      const executed = (index = 0) => START_X - pio.machines[index].x;
      return { rp2040, pio, clock, runCycles, executed };
    }

    it('CLKDIV 1.0이면 clk_sys 사이클마다 한 번 실행한다', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 1 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(10);
      expect(executed()).toBe(10);
    });

    it('CLKDIV 정수부 N이면 N 사이클마다 한 번 실행한다', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 4 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(3);
      expect(executed()).toBe(0);
      runCycles(1);
      expect(executed()).toBe(1);
      runCycles(7);
      expect(executed()).toBe(2);
      runCycles(1);
      expect(executed()).toBe(3);
    });

    it('CLKDIV 소수부는 누산기로 평균 간격을 맞춘다 (2.5 사이클)', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, (2 << 16) | (128 << 8));
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(3);
      expect(executed()).toBe(1);
      runCycles(2);
      expect(executed()).toBe(2);
      runCycles(5);
      expect(executed()).toBe(4);
    });

    it('CLKDIV 정수부 0은 65536으로 읽는다 (표 390)', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 0);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(65535);
      expect(executed()).toBe(0);
      runCycles(1);
      expect(executed()).toBe(1);
    });

    it('CLKDIV는 정수부가 32768 이상이어도 부호 없는 32비트로 읽힌다', () => {
      const { rp2040, pio } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 0x80004000);
      expect(pio.readUint32(0xc8)).toBe(0x80004000);
      expect(rp2040.readUint32(SM0_CLKDIV)).toBe(0x80004000);
      rp2040.writeUint32(SM0_CLKDIV, 0xffffff00);
      expect(pio.readUint32(0xc8)).toBe(0xffffff00);
    });

    it('상태 머신마다 분주기가 따로 돈다', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 1 << 16);
      rp2040.writeUint32(SM1_CLKDIV, 2 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0 | CTRL_SM1);
      runCycles(10);
      expect(executed(0)).toBe(10);
      expect(executed(1)).toBe(5);
    });

    it('delay는 분주된 상태 머신 사이클 단위로 센다', () => {
      const { rp2040, pio, runCycles } = createCounter();
      rp2040.writeUint32(INSTR_MEM0, pioSET(PIO_DEST_X, 1, 2));
      rp2040.writeUint32(INSTR_MEM1, pioSET(PIO_DEST_Y, 1));
      rp2040.writeUint32(SM0_CLKDIV, 3 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(3);
      expect(pio.machines[0].x).toBe(1);
      runCycles(8); // 틱 1에서 실행하고 delay 2틱을 지나 틱 4(12번째 사이클)에서 다음 명령을 실행한다
      expect(pio.machines[0].y).toBe(0);
      runCycles(1);
      expect(pio.machines[0].y).toBe(1);
    });

    it('CLKDIV_RESTART는 분주기 위상을 0으로 되돌린다', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 4 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(2);
      rp2040.writeUint32(CTRL, CTRL_SM0 | CTRL_CLKDIV_RESTART_SM0);
      runCycles(3); // 재시작하지 않았다면 2사이클 뒤에 첫 틱이 나왔을 것이다
      expect(executed()).toBe(0);
      runCycles(1);
      expect(executed()).toBe(1);
    });

    it('상태 머신이 꺼져 있어도 분주기는 멈추지 않는다 (CTRL.CLKDIV_RESTART 설명)', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 4 << 16);
      runCycles(2);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(1);
      expect(executed()).toBe(0);
      runCycles(1); // 분주기 시작 후 4번째 사이클
      expect(executed()).toBe(1);
    });

    it('실행 중 clk_sys가 바뀌면 이후 사이클은 새 주파수로 센다', () => {
      const { rp2040, runCycles, executed } = createCounter();
      rp2040.writeUint32(SM0_CLKDIV, 1 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      runCycles(10); // 125 MHz
      rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC); // clk_sys 12 MHz
      expect(rp2040.clkSys).toBe(12_000_000);
      runCycles(10.5);
      expect(executed()).toBe(20);
    });

    it('가상 시각이 커져도 사이클 경계 역산 오차로 알람이 같은 시각에 되풀이되지 않는다', () => {
      // 2^42 ns에서 clk_sys 12 MHz로 바꾸면 사이클 경계 시각을 거꾸로 나눈 값이 정수보다 1e-6 이상 작아진다.
      // 알람이 겨냥한 사이클까지 진행하지 않으면 0사이클로 판정해 같은 시각에 알람을 끝없이 다시 건다.
      const { rp2040, pio, clock, executed } = createCounter();
      clock.tick(2 ** 42);
      rp2040.writeUint32(CLK_REF_CTRL, CLK_REF_SRC_XOSC);
      expect(rp2040.clkSys).toBe(12_000_000);
      let alarms = 0;
      const advance = Reflect.get(pio, 'advance') as (minCycle?: number) => void;
      Reflect.set(pio, 'advance', (minCycle?: number) => {
        alarms++;
        if (alarms > 1000) {
          throw new Error('PIO 알람이 같은 시각에 되풀이된다');
        }
        advance.call(pio, minCycle);
      });
      rp2040.writeUint32(CTRL, CTRL_SM0);
      clock.tick((10 * 1e9) / 12_000_000);
      expect(executed()).toBe(10);
    });

    it('CPU가 WFI로 시계를 건너뛰어도 상태 머신이 사이클마다 진행한다', () => {
      const sim = new Simulator();
      const { rp2040 } = sim;
      const sm = rp2040.pio[0].machines[0];
      rp2040.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_XDEC, 0));
      sm.x = 2_000_000;
      rp2040.writeUint32(SM0_CLKDIV, 1 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      rp2040.core.waiting = true;
      // 반복 예산 1,000,000은 반복마다 1과 건너뛴 사이클 수를 더해 센다. PIO 알람이 사이클마다 있어 500,000사이클을 돈다.
      sim.execute();
      sim.stop();
      expect(2_000_000 - sm.x).toBeGreaterThan(499_000);
      expect(2_000_000 - sm.x).toBeLessThanOrEqual(500_001);
    });

    it('dormant 동안은 가상 시계가 멈춰 상태 머신도 진행하지 않는다', () => {
      const sim = new Simulator();
      const { rp2040 } = sim;
      const sm = rp2040.pio[0].machines[0];
      rp2040.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_XDEC, 0));
      sm.x = 100;
      rp2040.writeUint32(SM0_CLKDIV, 1 << 16);
      rp2040.writeUint32(CTRL, CTRL_SM0);
      rp2040.core.dormant = true;
      sim.execute();
      sim.stop();
      expect(sm.x).toBe(100);
    });
  });

  // autopull은 OUT 밖의 사이클에도 OSR 카운트가 임계값 이상이고 TX FIFO에 데이터가 있으면 OSR을 채운다(§3.5.4.2).
  // OUT 사이클은 시프트 뒤 카운트가 임계값에 닿으면 같은 사이클에 채운다.
  // MOV·PULL은 카운트를 0으로 만들어 채운 값을 지킨다.
  describe('autopull 백그라운드 채우기 (§3.5.4.2)', () => {
    const CTRL_SM0_ENABLE_RESTART = 0x11;
    const PIO_NOP = () => pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_Y);
    const AUTOPULL_32 = SHIFTCTRL_AUTOPULL | OUT_SHIFTDIR | IN_SHIFTDIR;

    /** autopull(기본 임계값 32)을 켜고 재시작해 OSR 카운트가 32(빈 OSR)인 SM0을 만든다. */
    function createAutopullMachine(program: number[], shiftCtrl = AUTOPULL_32) {
      const rp2040 = new RP2040();
      const pio = rp2040.pio[0];
      program.forEach((opcode, index) => {
        rp2040.writeUint32(INSTR_MEM0 + index * 4, opcode);
      });
      rp2040.writeUint32(SM0_SHIFTCTRL, shiftCtrl);
      rp2040.writeUint32(CTRL, CTRL_SM0_ENABLE_RESTART);
      const sm = pio.machines[0];
      const step = (count = 1) => {
        for (let i = 0; i < count; i++) {
          pio.step();
        }
      };
      const txLevel = () => rp2040.readUint32(FLEVEL) & (0xf << TX0_SHIFT);
      return { rp2040, sm, step, txLevel };
    }

    it('OUT이 아닌 사이클 뒤 MOV x, osr은 TX FIFO에서 채운 값을 읽는다', () => {
      const { rp2040, sm, step, txLevel } = createAutopullMachine([
        PIO_NOP(),
        pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_OSR),
      ]);
      rp2040.writeUint32(TXF0, 0x12345678);
      step(); // NOP 사이클 끝에 채운다
      expect(txLevel()).toBe(0);
      step();
      expect(sm.x >>> 0).toBe(0x12345678);
    });

    it('OUT이 아닌 사이클 뒤 JMP !OSRE는 채운 OSR을 비어 있지 않다고 보고 분기한다', () => {
      const { rp2040, sm, step } = createAutopullMachine([
        PIO_NOP(),
        pioJMP(PIO_COND_NOTEMPTYOSR, 3),
        pioSET(PIO_DEST_X, 1),
        pioSET(PIO_DEST_Y, 1),
      ]);
      rp2040.writeUint32(TXF0, 1);
      step(2);
      expect(sm.pc).toBe(3);
    });

    it('OUT으로 카운트가 임계값에 닿으면 같은 사이클에 다시 채워 다음 MOV가 새 값을 읽는다', () => {
      const { rp2040, sm, step, txLevel } = createAutopullMachine([
        pioPULL(false, true),
        pioOUT(PIO_DEST_NULL, 32),
        pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_OSR),
      ]);
      rp2040.writeUint32(TXF0, 0xaaaa);
      rp2040.writeUint32(TXF0, 0xbbbb);
      step(); // PULL이 0xaaaa를 꺼내고 카운트를 0으로 만든다. 채울 조건이 아니다
      expect(txLevel()).toBe(1 << TX0_SHIFT);
      step(); // OUT 32가 카운트를 32로 만들고 같은 사이클에 0xbbbb를 채운다
      expect(txLevel()).toBe(0);
      step();
      expect(sm.x >>> 0).toBe(0xbbbb);
    });

    it('SMx_INSTR로 주입한 OUT도 시프트로 임계값에 닿으면 바로 다시 채운다', () => {
      const rp2040 = new RP2040();
      // 상태 머신은 꺼 둔다. 주입한 명령만 실행된다.
      rp2040.writeUint32(
        SM0_SHIFTCTRL,
        (AUTOPULL_32 & ~(0x1f << SHIFTCTRL_PULL_THRESH_SHIFT)) | (8 << SHIFTCTRL_PULL_THRESH_SHIFT),
      );
      rp2040.writeUint32(CTRL, 0x10); // SM0 재시작, 카운트 32
      rp2040.writeUint32(TXF0, 0x11);
      rp2040.writeUint32(TXF0, 0x22);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_NULL, 8)); // 0x11을 채워 8비트를 내보내고 0x22를 채운다
      expect(rp2040.readUint32(FLEVEL) & (0xf << TX0_SHIFT)).toBe(0);
    });

    it('AUTOPULL이 꺼져 있으면 빈 OSR이어도 사이클 끝에 채우지 않는다', () => {
      const { rp2040, step, txLevel } = createAutopullMachine(
        [PIO_NOP()],
        OUT_SHIFTDIR | IN_SHIFTDIR,
      );
      rp2040.writeUint32(TXF0, 1);
      step();
      expect(txLevel()).toBe(1 << TX0_SHIFT);
    });

    it('OUT 뒤 카운트가 PULL_THRESH보다 1 작으면 다시 채우지 않는다', () => {
      const thresh8 =
        (AUTOPULL_32 & ~(0x1f << SHIFTCTRL_PULL_THRESH_SHIFT)) | (8 << SHIFTCTRL_PULL_THRESH_SHIFT);
      const { rp2040, step, txLevel } = createAutopullMachine(
        [pioPULL(false, true), pioOUT(PIO_DEST_NULL, 7), PIO_NOP()],
        thresh8,
      );
      rp2040.writeUint32(TXF0, 0xaa);
      rp2040.writeUint32(TXF0, 0xbb);
      step(3); // PULL이 0xaa를 꺼낸다. OUT 7 뒤 카운트 7은 임계값 8 아래다
      expect(txLevel()).toBe(1 << TX0_SHIFT);
    });

    it('가득 찬 8단 TX FIFO(FJOIN_TX)에서 채우면 TX DREQ와 TXNFULL 인터럽트가 켜진다', () => {
      const { rp2040, step, txLevel } = createAutopullMachine([PIO_NOP()], AUTOPULL_32 | FJOIN_TX);
      const dreqTx = () => !!rp2040.dreq.isHigh(DREQChannel.DREQ_PIO0_TX0);
      const irqPending = () => !!(rp2040.core.nvic.pending & PIO_IRQ0);
      for (let i = 0; i < 8; i++) {
        rp2040.writeUint32(TXF0, i);
      }
      rp2040.writeUint32(IRQ0_INTE, INTR_SM0_TXNFULL);
      expect(dreqTx()).toBe(false);
      expect(irqPending()).toBe(false);
      step();
      expect(txLevel()).toBe(7 << TX0_SHIFT);
      expect(dreqTx()).toBe(true);
      expect(irqPending()).toBe(true);
    });

    it('MOV로 OSR에 쓴 값은 백그라운드 autopull이 덮어쓰지 않는다', () => {
      const { rp2040, sm, step, txLevel } = createAutopullMachine([
        pioSET(PIO_DEST_X, 7),
        pioMOV(PIO_MOV_DEST_OSR, PIO_OP_NONE, PIO_SRC_X),
        PIO_NOP(),
        pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_OSR),
      ]);
      // TX FIFO가 빈 채로 MOV OSR까지 실행한다. MOV가 카운트를 0으로 만들어야 뒤에 쓴 값을 채우지 않는다.
      step(2);
      rp2040.writeUint32(TXF0, 0x11);
      step(2);
      expect(sm.y).toBe(7);
      expect(txLevel()).toBe(1 << TX0_SHIFT);
    });

    it('멈춘 WAIT 사이클도 OUT이 아니므로 OSR을 채운다', () => {
      const { rp2040, sm, step, txLevel } = createAutopullMachine([
        pioWAIT(true, PIO_WAIT_SRC_IRQ, 7),
      ]);
      step(); // IRQ 7이 꺼져 있어 멈춘다
      rp2040.writeUint32(TXF0, 1);
      step();
      expect(sm.waiting).toBe(true);
      expect(txLevel()).toBe(0);
    });

    it('가상 시계 구동에서 delay 중 TX FIFO에 쓰면 다음 SM 사이클에 채운다', () => {
      const rp2040 = new RP2040();
      const clock = rp2040.clock as SimulationClock;
      rp2040.writeUint32(INSTR_MEM0, pioJMP(PIO_COND_ALWAYS, 0, 31));
      rp2040.writeUint32(SM0_SHIFTCTRL, AUTOPULL_32);
      rp2040.writeUint32(CTRL, CTRL_SM0_ENABLE_RESTART);
      const runCycles = (cycles: number) => clock.tick((cycles * 1e9) / rp2040.clkSys);
      runCycles(2); // JMP 사이클 뒤 delay 31사이클 중이다
      rp2040.writeUint32(TXF0, 1);
      runCycles(1);
      expect(rp2040.readUint32(FLEVEL) & (0xf << TX0_SHIFT)).toBe(0);
    });
  });

  // PULL의 IfEmpty=1은 출력 시프트 카운트가 PULL_THRESH에 닿기 전에는 아무것도 하지 않는다(§3.4.7.2).
  // autopull이 꺼져 있어도 같다. Block은 임계값에 닿은 뒤의 빈 FIFO 처리만 정한다.
  // 상태 머신은 꺼 두고 SMx_INSTR 주입으로 명령을 하나씩 실행한다.
  describe('PULL IfEmpty (§3.4.7.2)', () => {
    const SM0_RESTART = 1 << 4;
    const SHIFT_RIGHT = OUT_SHIFTDIR | IN_SHIFTDIR;
    const FIRST = 0x12345680;
    // OUT 7비트를 오른쪽으로 내보낸 뒤 OSR에 남는 값
    const FIRST_AFTER_7 = FIRST >>> 7;

    /**
     * 임계값 8로 두고 OSR에 FIRST를 채운 뒤 7비트를 내보내 카운트를 7(임계값 직전)로 만든다.
     * autopull이 꺼져 있어 PULL은 IfEmpty 규칙만 따른다.
     */
    function createMachine(shiftCtrl = SHIFT_RIGHT | (8 << SHIFTCTRL_PULL_THRESH_SHIFT)) {
      const rp2040 = new RP2040();
      const sm = rp2040.pio[0].machines[0];
      const exec = (opcode: number) => rp2040.writeUint32(SM0_INSTR, opcode);
      rp2040.writeUint32(SM0_SHIFTCTRL, shiftCtrl);
      rp2040.writeUint32(CTRL, SM0_RESTART);
      rp2040.writeUint32(TXF0, FIRST);
      exec(pioPULL(false, true)); // 카운트 0
      exec(pioOUT(PIO_DEST_NULL, 7)); // 카운트 7
      const osr = () => {
        exec(pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_OSR));
        return sm.y >>> 0;
      };
      const txLevel = () => rp2040.readUint32(FLEVEL) & (0xf << TX0_SHIFT);
      const stalled = () => rp2040.readUint32(SM0_EXECCTRL) & EXECCTRL_EXEC_STALLED;
      const txStall = () => rp2040.readUint32(FDEBUG) & FDEBUG_TXSTALL;
      return { rp2040, sm, exec, osr, txLevel, stalled, txStall };
    }

    it('카운트가 임계값 직전(7)이면 pull ifempty는 OSR·TX FIFO·카운트를 바꾸지 않는다', () => {
      const { rp2040, exec, osr, txLevel } = createMachine();
      rp2040.writeUint32(TXF0, 0x22);
      exec(pioPULL(true, true));
      expect(osr()).toBe(FIRST_AFTER_7);
      expect(txLevel()).toBe(1 << TX0_SHIFT);
      // 카운트가 7로 남았으면 1비트를 더 내보내 임계값에 닿고 다음 pull ifempty가 꺼낸다
      exec(pioOUT(PIO_DEST_NULL, 1));
      exec(pioPULL(true, true));
      expect(osr()).toBe(0x22);
    });

    it('카운트가 임계값 미만이면 TX FIFO가 비어도 pull ifempty block은 멈추지 않고 noblock은 X를 복사하지 않는다', () => {
      const { sm, exec, osr, stalled, txStall } = createMachine();
      exec(pioPULL(true, true));
      expect(stalled()).toBe(0);
      expect(txStall()).toBe(0);
      sm.x = 0x99;
      exec(pioPULL(true, false));
      expect(osr()).toBe(FIRST_AFTER_7);
    });

    it('카운트가 임계값(8)에 닿으면 pull ifempty가 TX FIFO에서 꺼낸다', () => {
      const { rp2040, exec, osr, txLevel } = createMachine();
      exec(pioOUT(PIO_DEST_NULL, 1));
      rp2040.writeUint32(TXF0, 0x22);
      exec(pioPULL(true, true));
      expect(osr()).toBe(0x22);
      expect(txLevel()).toBe(0);
    });

    it('카운트가 임계값에 닿고 TX FIFO가 비면 pull ifempty block은 멈추고 TXSTALL을 세운다', () => {
      const { exec, stalled, txStall } = createMachine();
      exec(pioOUT(PIO_DEST_NULL, 1));
      exec(pioPULL(true, true));
      expect(stalled()).toBe(EXECCTRL_EXEC_STALLED);
      expect(txStall()).toBe(FDEBUG_TXSTALL);
    });

    it('카운트가 임계값에 닿고 TX FIFO가 비면 pull ifempty noblock은 X를 OSR에 복사한다', () => {
      const { sm, exec, osr } = createMachine();
      exec(pioOUT(PIO_DEST_NULL, 1));
      sm.x = 0x99;
      exec(pioPULL(true, false));
      expect(osr()).toBe(0x99);
    });

    it('PULL_THRESH 0(32)에서 재시작 직후 카운트 32이면 pull ifempty가 꺼낸다', () => {
      const rp2040 = new RP2040();
      const sm = rp2040.pio[0].machines[0];
      rp2040.writeUint32(SM0_SHIFTCTRL, SHIFT_RIGHT);
      rp2040.writeUint32(CTRL, SM0_RESTART);
      rp2040.writeUint32(TXF0, 0x33);
      rp2040.writeUint32(SM0_INSTR, pioPULL(true, true));
      rp2040.writeUint32(SM0_INSTR, pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_OSR));
      expect(sm.y).toBe(0x33);
    });

    it('autopull이 켜져 있어도 카운트가 임계값 미만이면 pull ifempty는 no-op이다', () => {
      const { rp2040, exec, osr, txLevel } = createMachine(
        SHIFT_RIGHT | SHIFTCTRL_AUTOPULL | (8 << SHIFTCTRL_PULL_THRESH_SHIFT),
      );
      rp2040.writeUint32(TXF0, 0x22);
      exec(pioPULL(true, true));
      expect(osr()).toBe(FIRST_AFTER_7);
      expect(txLevel()).toBe(1 << TX0_SHIFT);
    });

    it('autopull이 꺼져 있으면 IfEmpty 0 PULL은 카운트가 임계값 미만이어도 TX FIFO에서 꺼낸다', () => {
      const { rp2040, exec, osr, txLevel } = createMachine();
      rp2040.writeUint32(TXF0, 0x22);
      exec(pioPULL(false, true));
      expect(osr()).toBe(0x22);
      expect(txLevel()).toBe(0);
    });

    it('PULL_THRESH 0(32)에서 카운트 31이면 pull ifempty는 no-op이고 32에 닿으면 꺼낸다', () => {
      // 임계값 필드 0을 32가 아닌 0으로 읽으면 카운트 31에서도 꺼낸다
      const { rp2040, exec, osr } = createMachine(SHIFT_RIGHT);
      exec(pioOUT(PIO_DEST_NULL, 24)); // 카운트 31
      rp2040.writeUint32(TXF0, 0x22);
      exec(pioPULL(true, true));
      expect(osr()).toBe(FIRST >>> 31);
      exec(pioOUT(PIO_DEST_NULL, 1)); // 카운트 32
      exec(pioPULL(true, true));
      expect(osr()).toBe(0x22);
    });

    it('no-op인 pull ifempty도 side-set과 delay를 적용한다', () => {
      // 주입한 명령은 delay를 무시하므로 프로그램으로 실행한다(§3.5.7)
      const rp2040 = new RP2040();
      const pio = rp2040.pio[0];
      const sm = pio.machines[0];
      const SIDE_1 = 1 << 12; // sideset_count=1이면 bit 12가 side-set 값이고 delay는 4비트다
      const program = [
        pioPULL(false, false), // 빈 FIFO에서 X를 복사하고 카운트를 0으로 만든다
        pioPULL(true, true, 2) | SIDE_1,
        pioSET(PIO_DEST_Y, 1),
      ];
      program.forEach((opcode, index) => rp2040.writeUint32(INSTR_MEM0 + index * 4, opcode));
      rp2040.writeUint32(SM0_SHIFTCTRL, SHIFT_RIGHT | (8 << SHIFTCTRL_PULL_THRESH_SHIFT));
      rp2040.writeUint32(SM0_PINCTRL, 1 << 29);
      sm.enabled = true;
      pio.step();
      pio.step(); // 카운트 0 < 8이라 no-op이다. 빈 FIFO에서도 멈추지 않는다
      expect(pio.pinValues & 1).toBe(1);
      pio.step();
      pio.step(); // delay 2사이클
      expect(sm.y).toBe(0);
      pio.step();
      expect(sm.y).toBe(1);
    });
  });

  // PUSH의 IfFull=1은 입력 시프트 카운트가 PUSH_THRESH에 닿기 전에는 아무것도 하지 않는다(§3.4.6.2).
  // 원문은 autopush 조건을 두지 않는다. autopush가 켜져도 PUSH에 따로 정한 동작은 없다(§3.5.4.2).
  // 상태 머신은 꺼 두고 SMx_INSTR 주입으로 명령을 하나씩 실행한다.
  describe('PUSH IfFull (§3.4.6.2)', () => {
    const SM0_RESTART = 1 << 4;
    const SHIFT_RIGHT = OUT_SHIFTDIR | IN_SHIFTDIR;
    const THRESH_8 = 8 << SHIFTCTRL_PUSH_THRESH_SHIFT;
    // X의 하위 7비트를 오른쪽 시프트로 넣은 ISR 값
    const ISR_AFTER_7 = (0x7f << 25) >>> 0;

    /**
     * 재시작으로 ISR 카운트를 0으로 두고 X=0xffffffff에서 7비트를 넣어 카운트를 7(임계값 직전)로 만든다.
     * 기본값은 autopush를 끈 PUSH_THRESH 8이다.
     */
    function createMachine(shiftCtrl = SHIFT_RIGHT | THRESH_8) {
      const rp2040 = new RP2040();
      const sm = rp2040.pio[0].machines[0];
      const exec = (opcode: number) => rp2040.writeUint32(SM0_INSTR, opcode);
      rp2040.writeUint32(SM0_SHIFTCTRL, shiftCtrl);
      rp2040.writeUint32(CTRL, SM0_RESTART);
      const fillRx = () => {
        // 가득 찬 RX FIFO를 만든다. 카운트 0의 IfFull 0 PUSH는 0을 넣는다
        for (let i = 0; i < 4; i++) {
          exec(pioPUSH(false, false));
        }
      };
      const isr = () => {
        exec(pioMOV(PIO_MOV_DEST_Y, PIO_OP_NONE, PIO_SRC_ISR));
        return sm.y >>> 0;
      };
      const rxLevel = () => (rp2040.readUint32(FLEVEL) >> RX0_SHIFT) & 0xf;
      const stalled = () => rp2040.readUint32(SM0_EXECCTRL) & EXECCTRL_EXEC_STALLED;
      const rxStall = () => rp2040.readUint32(FDEBUG) & FDEBUG_RXSTALL;
      const in7 = () => {
        sm.x = 0xffffffff;
        exec(pioIN(PIO_SRC_X, 7)); // 카운트 7
      };
      return { rp2040, sm, exec, fillRx, isr, rxLevel, stalled, rxStall, in7 };
    }

    it('카운트가 임계값 직전(7)이면 push iffull은 ISR·RX FIFO·카운트를 바꾸지 않는다', () => {
      const { rp2040, exec, isr, rxLevel, in7 } = createMachine();
      in7();
      exec(pioPUSH(true, true));
      expect(rxLevel()).toBe(0);
      expect(isr()).toBe(ISR_AFTER_7);
      // 카운트가 7로 남았으면 1비트를 더 넣어 임계값에 닿고 다음 push iffull이 넣는다
      exec(pioIN(PIO_SRC_X, 1));
      exec(pioPUSH(true, true));
      expect(rxLevel()).toBe(1);
      expect(rp2040.readUint32(RXF0) >>> 0).toBe(0xff000000);
    });

    it('카운트가 임계값 미만이면 RX FIFO가 가득 차도 push iffull block은 멈추지 않고 noblock은 RXSTALL을 세우지 않는다', () => {
      const { exec, fillRx, isr, rxLevel, stalled, rxStall, in7 } = createMachine();
      fillRx();
      in7();
      exec(pioPUSH(true, true));
      expect(stalled()).toBe(0);
      exec(pioPUSH(true, false));
      expect(rxStall()).toBe(0);
      expect(rxLevel()).toBe(4);
      expect(isr()).toBe(ISR_AFTER_7);
    });

    it('카운트가 임계값(8)에 닿으면 push iffull이 RX FIFO에 넣고 ISR과 카운트를 0으로 만든다', () => {
      const { rp2040, exec, isr, rxLevel, in7 } = createMachine();
      in7();
      exec(pioIN(PIO_SRC_X, 1));
      exec(pioPUSH(true, true));
      expect(rp2040.readUint32(RXF0) >>> 0).toBe(0xff000000);
      expect(isr()).toBe(0);
      // 카운트가 0이 됐으면 7비트를 넣어도 임계값 전이라 push iffull은 넣지 않는다
      in7();
      exec(pioPUSH(true, true));
      expect(rxLevel()).toBe(0);
    });

    it('카운트가 임계값에 닿고 RX FIFO가 가득 차면 push iffull block은 멈추고 RXSTALL을 세운다', () => {
      const { exec, fillRx, stalled, rxStall, in7 } = createMachine();
      fillRx();
      in7();
      exec(pioIN(PIO_SRC_X, 1));
      exec(pioPUSH(true, true));
      expect(stalled()).toBe(EXECCTRL_EXEC_STALLED);
      expect(rxStall()).toBe(FDEBUG_RXSTALL);
    });

    it('카운트가 임계값에 닿고 RX FIFO가 가득 차면 push iffull noblock은 ISR을 지우고 RXSTALL을 세운다', () => {
      const { exec, fillRx, isr, rxLevel, stalled, rxStall, in7 } = createMachine();
      fillRx();
      in7();
      exec(pioIN(PIO_SRC_X, 1));
      exec(pioPUSH(true, false));
      expect(stalled()).toBe(0);
      expect(rxStall()).toBe(FDEBUG_RXSTALL);
      expect(rxLevel()).toBe(4);
      expect(isr()).toBe(0);
    });

    it('PUSH_THRESH 0(32)에서 카운트 31이면 push iffull은 no-op이고 32에 닿으면 넣는다', () => {
      // 임계값 필드 0을 32가 아닌 0으로 읽으면 카운트 31에서도 넣는다
      const { rp2040, sm, exec, rxLevel } = createMachine(SHIFT_RIGHT);
      sm.x = 0xffffffff;
      exec(pioIN(PIO_SRC_X, 31));
      exec(pioPUSH(true, true));
      expect(rxLevel()).toBe(0);
      exec(pioIN(PIO_SRC_X, 1));
      exec(pioPUSH(true, true));
      expect(rp2040.readUint32(RXF0) >>> 0).toBe(0xffffffff);
    });

    it('IfFull 0 PUSH는 카운트가 임계값 미만이어도 RX FIFO에 넣는다', () => {
      const { rp2040, exec, isr, in7 } = createMachine();
      in7();
      exec(pioPUSH(false, true));
      expect(rp2040.readUint32(RXF0) >>> 0).toBe(ISR_AFTER_7);
      expect(isr()).toBe(0);
    });

    it('autopush가 켜져 있으면 카운트가 임계값 미만일 때 push iffull은 no-op이고 IfFull 0 PUSH는 넣는다', () => {
      const { rp2040, exec, rxLevel, in7 } = createMachine(
        SHIFT_RIGHT | SHIFTCTRL_AUTOPUSH | THRESH_8,
      );
      in7(); // 카운트 7은 임계값 전이라 autopush하지 않는다
      exec(pioPUSH(true, true));
      expect(rxLevel()).toBe(0);
      exec(pioPUSH(false, true));
      expect(rp2040.readUint32(RXF0) >>> 0).toBe(ISR_AFTER_7);
    });

    it('no-op인 push iffull도 side-set과 delay를 적용한다', () => {
      // 주입한 명령은 delay를 무시하므로 프로그램으로 실행한다(§3.5.7)
      const rp2040 = new RP2040();
      const pio = rp2040.pio[0];
      const sm = pio.machines[0];
      const SIDE_1 = 1 << 12; // sideset_count=1이면 bit 12가 side-set 값이고 delay는 4비트다
      const program = [pioPUSH(true, true, 2) | SIDE_1, pioSET(PIO_DEST_Y, 1)];
      program.forEach((opcode, index) => rp2040.writeUint32(INSTR_MEM0 + index * 4, opcode));
      rp2040.writeUint32(SM0_SHIFTCTRL, SHIFT_RIGHT | THRESH_8);
      rp2040.writeUint32(SM0_PINCTRL, 1 << 29);
      sm.enabled = true;
      pio.step(); // 카운트 0 < 8이라 no-op이다
      expect((rp2040.readUint32(FLEVEL) >> RX0_SHIFT) & 0xf).toBe(0);
      expect(pio.pinValues & 1).toBe(1);
      pio.step();
      pio.step(); // delay 2사이클
      expect(sm.y).toBe(0);
      pio.step();
      expect(sm.y).toBe(1);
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

// 표 391 EXECCTRL: OUT_STICKY(17), INLINE_OUT_EN(18), OUT_EN_SEL(23:19)와 §3.5.6.1 출력 우선순위
describe('PIO: OUT_STICKY·INLINE_OUT_EN·OUT_EN_SEL', () => {
  const SM1_EXECCTRL = 0x502000e4;
  const SM1_INSTR = 0x502000f0;
  const SM1_PINCTRL = 0x502000f4;
  const OUT_STICKY = 1 << 17;
  const INLINE_OUT_EN = 1 << 18;
  const OUT_EN_SEL_SHIFT = 19;
  const SM1_RESTART = 1 << 5;
  // 핀 0~3에 OUT과 SET을 보낸다
  const PINCTRL = (4 << OUT_COUNT_SHIFT) | (4 << SET_COUNT_SHIFT);

  function createPio() {
    const rp2040 = new RP2040();
    rp2040.writeUint32(SM0_PINCTRL, PINCTRL);
    rp2040.writeUint32(SM1_PINCTRL, PINCTRL);
    // OUT은 OSR의 낮은 비트부터 보낸다
    rp2040.writeUint32(SM0_SHIFTCTRL, OUT_SHIFTDIR);
    rp2040.writeUint32(0x502000e8, OUT_SHIFTDIR);
    const pads = () => rp2040.readUint32(DBG_PADOUT) & 0xf;
    const padsEnable = () => rp2040.readUint32(DBG_PADOE) & 0xf;
    /** SM의 OSR을 value로 채운다 */
    const loadOsr = (instr: number, value: number) => {
      rp2040.writeUint32(instr, pioSET(PIO_DEST_X, value));
      rp2040.writeUint32(instr, pioMOV(PIO_MOV_DEST_OSR, PIO_OP_NONE, PIO_SRC_X));
    };
    return { rp2040, pads, padsEnable, loadOsr };
  }

  describe('OUT_STICKY', () => {
    it('켠 상태 머신의 마지막 SET은 낮은 번호 상태 머신의 이후 쓰기에 가려지지 않는다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      expect(pads()).toBe(0b1111);
    });

    it('OUT_STICKY가 꺼진 상태 머신은 마지막에 쓴 상태 머신의 값이 남는다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      expect(pads()).toBe(0);
    });

    it('핀 방향 쓰기도 계속 내보낸다', () => {
      const { rp2040, padsEnable } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINDIRS, 0b1111));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0));
      expect(padsEnable()).toBe(0b1111);
    });

    it('OUT PINS의 마지막 쓰기도 계속 내보내고 새로 쓰면 값이 바뀐다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      loadOsr(SM1_INSTR, 0b1010);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINS, 4));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      expect(pads()).toBe(0b1010);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b0001));
      expect(pads()).toBe(0b0001);
    });

    it('OUT_STICKY를 끄면 더 이상 내보내지 않는다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      rp2040.writeUint32(SM1_EXECCTRL, 0x1f << 12);
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      expect(pads()).toBe(0);
    });

    it('SM_RESTART는 내보내던 쓰기를 거두고 핀 값은 그대로 둔다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      rp2040.writeUint32(CTRL, SM1_RESTART);
      expect(pads()).toBe(0b1111);
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      expect(pads()).toBe(0);
    });

    // §3.5.6.1: 아무도 쓰지 않으면 핀 값은 바뀌지 않는다. 거둔 쓰기가 마지막으로 적용된 값이다.
    describe('거둬도 마지막으로 적용된 값이 남는다', () => {
      /** SM1이 sticky로 1111을 내보내고, 가려진 SM0의 SET 0이 이어진 상태 */
      function hiddenWrite() {
        const fixture = createPio();
        fixture.rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
        fixture.rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
        fixture.rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
        expect(fixture.pads()).toBe(0b1111);
        return fixture;
      }

      it('OUT_STICKY를 끄면 가려졌던 낮은 번호의 값이 아니라 sticky 값이 남는다', () => {
        const { rp2040, pads } = hiddenWrite();
        rp2040.writeUint32(SM1_EXECCTRL, 0x1f << 12);
        expect(pads()).toBe(0b1111);
      });

      it('SM_RESTART로 거둬도 sticky 값이 남는다', () => {
        const { rp2040, pads } = hiddenWrite();
        rp2040.writeUint32(CTRL, SM1_RESTART);
        expect(pads()).toBe(0b1111);
      });

      it('낮은 번호 sticky를 끄면 높은 번호가 한 번 쓴 값이 아니라 sticky 값이 남는다', () => {
        const { rp2040, pads } = createPio();
        rp2040.writeUint32(SM0_EXECCTRL, (0x1f << 12) | OUT_STICKY);
        rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
        rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0));
        expect(pads()).toBe(0b1111);
        rp2040.writeUint32(SM0_EXECCTRL, 0x1f << 12);
        expect(pads()).toBe(0b1111);
      });

      it('방향도 같은 규칙이다', () => {
        const { rp2040, padsEnable } = createPio();
        rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
        rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINDIRS, 0b1111));
        rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0));
        rp2040.writeUint32(SM1_EXECCTRL, 0x1f << 12);
        expect(padsEnable()).toBe(0b1111);
      });
    });

    it('레벨과 방향은 따로 기억한다. 방향 쓰기가 레벨 sticky를 지우지 않는다', () => {
      const { rp2040, pads, padsEnable } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b0101));
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINDIRS, 0b1111));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0));
      expect(pads()).toBe(0b0101);
      expect(padsEnable()).toBe(0b1111);
    });

    it('sticky 상태 머신 둘이 같은 핀을 쓰면 번호가 높은 쪽이 이긴다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b0101));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      expect(pads()).toBe(0b0101);
    });

    it('PIO 블록 리셋은 sticky를 거둔다', () => {
      const { rp2040, pads, padsEnable } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
      rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINDIRS, 0b1111));
      rp2040.pio[0].reset();
      expect(pads()).toBe(0);
      expect(padsEnable()).toBe(0);
    });
  });

  describe('INLINE_OUT_EN', () => {
    const inline = (bit: number) => (0x1f << 12) | INLINE_OUT_EN | (bit << OUT_EN_SEL_SHIFT);

    it('OUT 데이터의 OUT_EN_SEL 비트가 0이면 OUT PINS는 핀을 쓰지 않고 OSR만 민다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, inline(3));
      loadOsr(SM0_INSTR, 0b0111);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 4));
      expect(pads()).toBe(0);
      expect(rp2040.pio[0].machines[0].outputShiftCount).toBe(4);
    });

    it('OUT_EN_SEL 비트가 1이면 OUT PINS가 핀을 쓴다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, inline(3));
      loadOsr(SM0_INSTR, 0b1011);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 4));
      expect(pads()).toBe(0b1011);
    });

    it('OUT PINDIRS도 같은 enable을 따른다', () => {
      const { rp2040, padsEnable, loadOsr } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, inline(3));
      loadOsr(SM0_INSTR, 0b0111);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINDIRS, 4));
      expect(padsEnable()).toBe(0);
      loadOsr(SM0_INSTR, 0b1111);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINDIRS, 4));
      expect(padsEnable()).toBe(0b1111);
    });

    it('비트 수보다 위의 비트를 고르면 enable은 0이다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, inline(4));
      loadOsr(SM0_INSTR, 0b1111);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 4));
      expect(pads()).toBe(0);
    });

    it('INLINE_OUT_EN이 꺼져 있으면 OUT_EN_SEL을 무시한다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, (0x1f << 12) | (3 << OUT_EN_SEL_SHIFT));
      loadOsr(SM0_INSTR, 0b0111);
      rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_PINS, 4));
      expect(pads()).toBe(0b0111);
    });

    it('SET은 enable과 무관하게 핀을 쓴다', () => {
      const { rp2040, pads } = createPio();
      rp2040.writeUint32(SM0_EXECCTRL, inline(3));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b0101));
      expect(pads()).toBe(0b0101);
    });

    it('OUT_STICKY와 같이 쓰면 enable 0인 OUT이 내보내던 쓰기를 거두지만 아무도 쓰지 않으면 값이 그대로다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, inline(3) | OUT_STICKY);
      loadOsr(SM1_INSTR, 0b1111);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINS, 4));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b0010));
      expect(pads()).toBe(0b1111);
      loadOsr(SM1_INSTR, 0b0000);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINS, 4));
      // §3.5.6.1: 쓰는 상태 머신이 없으면 핀 값은 바뀌지 않는다
      expect(pads()).toBe(0b1111);
    });

    it('거둔 뒤에는 낮은 번호 상태 머신의 쓰기가 다시 보인다', () => {
      const { rp2040, pads, loadOsr } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, inline(3) | OUT_STICKY);
      loadOsr(SM1_INSTR, 0b1111);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINS, 4));
      loadOsr(SM1_INSTR, 0b0000);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINS, 4));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b0010));
      expect(pads()).toBe(0b0010);
    });

    it('enable 0인 OUT PINDIRS는 방향 sticky를 거둔다', () => {
      const { rp2040, padsEnable, loadOsr } = createPio();
      rp2040.writeUint32(SM1_EXECCTRL, inline(3) | OUT_STICKY);
      loadOsr(SM1_INSTR, 0b1111);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINDIRS, 4));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0));
      expect(padsEnable()).toBe(0b1111);
      loadOsr(SM1_INSTR, 0b0000);
      rp2040.writeUint32(SM1_INSTR, pioOUT(PIO_DEST_PINDIRS, 4));
      rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0));
      expect(padsEnable()).toBe(0);
    });
  });
});

// §3.5.6.1: 같은 사이클에 여러 상태 머신이 같은 핀을 쓰면 번호가 높은 쪽이 이긴다. 쓰지 않은 사이클에는 값이 그대로다.
describe('PIO: 같은 핀을 쓰는 상태 머신 우선순위 (§3.5.6.1)', () => {
  function createPio(programs: number[][]) {
    const rp2040 = new RP2040(new MockClock());
    const pio = rp2040.pio[0];
    let slot = 0;
    programs.forEach((program, machine) => {
      const start = slot;
      program.forEach((opcode) => rp2040.writeUint32(INSTR_MEM0 + slot++ * 4, opcode));
      // 프로그램 끝에서 되돌아가지 않도록 wrap을 프로그램 범위로 둔다
      const execctrl =
        ((slot - 1) << EXECCTRL_WRAP_TOP_SHIFT) | (start << EXECCTRL_WRAP_BOTTOM_SHIFT);
      rp2040.writeUint32(0x502000cc + machine * 0x18, execctrl);
      rp2040.writeUint32(0x502000dc + machine * 0x18, 1 << SET_COUNT_SHIFT);
      rp2040.writeUint32(0x502000d8 + machine * 0x18, pioJMP(PIO_COND_ALWAYS, start));
      pio.machines[machine].enabled = true;
    });
    return { rp2040, pio };
  }

  it('같은 사이클의 쓰기는 번호가 낮은 상태 머신부터 적용되어 높은 번호가 이긴다', () => {
    const { pio } = createPio([[pioSET(PIO_DEST_PINS, 1)], [pioSET(PIO_DEST_PINS, 0)]]);
    pio.step();
    expect(pio.pinValues & 1).toBe(0);
  });

  it('높은 번호 상태 머신이 쓰지 않는 사이클에는 낮은 번호의 쓰기가 보인다', () => {
    // SM1은 첫 사이클에 0을 쓰고 이후에는 NOP처럼 SET X만 한다
    const { pio } = createPio([
      [pioSET(PIO_DEST_X, 0), pioSET(PIO_DEST_PINS, 1)],
      [pioSET(PIO_DEST_PINS, 0), pioSET(PIO_DEST_X, 0)],
    ]);
    pio.step();
    expect(pio.pinValues & 1).toBe(0); // 두 SM 모두 첫 명령: SM0은 SET X, SM1은 핀 0 쓰기
    pio.step();
    expect(pio.pinValues & 1).toBe(1); // SM0만 핀을 쓴다
  });

  it('가상 시계가 여러 사이클을 한 번에 진행해도 같은 사이클에서는 높은 번호가 이긴다', () => {
    const { rp2040, pio } = createPio([
      [pioSET(PIO_DEST_PINS, 1), pioSET(PIO_DEST_PINS, 1)],
      [pioSET(PIO_DEST_PINS, 0), pioSET(PIO_DEST_PINS, 0)],
    ]);
    const clock = rp2040.clock as MockClock;
    clock.advance(1000);
    expect(pio.pinValues & 1).toBe(0);
  });

  it('블록이 다른 PIO는 서로 다른 FUNCSEL로 선택되어 합쳐지지 않는다', () => {
    const rp2040 = new RP2040();
    rp2040.writeUint32(0x50200000 + 0xd8, pioSET(PIO_DEST_PINS, 1));
    rp2040.writeUint32(0x50300000 + 0xd8, pioSET(PIO_DEST_PINS, 0));
    expect(rp2040.pio[0].pinValues & 1).toBe(1);
    expect(rp2040.pio[1].pinValues & 1).toBe(0);
  });
});

// SMx_INSTR는 명령을 바로 실행한다(표 394). 주입한 명령이 바꾼 핀도 바로 GPIO에 나가야 한다.
describe('PIO: SMx_INSTR 주입이 바꾼 핀 알림', () => {
  const GPIO3_CTRL = 0x40014000 + 3 * 8 + 4;
  const FUNCSEL_PIO0 = 6;

  function createPio() {
    const rp2040 = new RP2040();
    rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PIO0);
    // SET은 GPIO3 하나
    rp2040.writeUint32(SM0_PINCTRL, (1 << SET_COUNT_SHIFT) | (3 << SET_COUNT_BASE));
    const states: GPIOPinState[] = [];
    rp2040.gpio[3].addListener((state) => states.push(state));
    return { rp2040, states };
  }

  it('주입한 SET PINDIRS·SET PINS가 다음 step() 전에 GPIO 핀에 나간다', () => {
    const { rp2040, states } = createPio();
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 1));
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 1));
    expect(states.at(-1)).toBe(GPIOPinState.High);
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
    expect(states.at(-1)).toBe(GPIOPinState.Low);
  });

  it('sticky가 가린 쓰기는 GPIO 출력에 나가지 않고, 거두면 이후 쓰기가 바로 반영된다', () => {
    const { rp2040, states } = createPio();
    const OUT_STICKY = 1 << 17;
    // SM1이 sticky로 GPIO3을 high로 잡고 있고 SM0이 low를 쓴다
    rp2040.writeUint32(0x502000f4, (1 << SET_COUNT_SHIFT) | (3 << SET_COUNT_BASE));
    rp2040.writeUint32(0x502000e4, (0x1f << 12) | OUT_STICKY);
    rp2040.writeUint32(0x502000f0, pioSET(PIO_DEST_PINDIRS, 1));
    rp2040.writeUint32(0x502000f0, pioSET(PIO_DEST_PINS, 1));
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
    expect(states.at(-1)).toBe(GPIOPinState.High);
    expect(rp2040.gpio[3].outputValue).toBe(true);
    // 거둬도 마지막으로 적용된 값(sticky 값)이 남는다. 이후 SM0이 쓰면 바로 바뀐다.
    rp2040.writeUint32(0x502000e4, 0x1f << 12);
    expect(states.at(-1)).toBe(GPIOPinState.High);
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
    expect(states.at(-1)).toBe(GPIOPinState.Low);
    expect(rp2040.gpio[3].outputValue).toBe(false);
  });
});

// CTRL.SM_RESTART가 sticky를 거두면 다른 sticky 상태 머신의 쓰기가 드러난 핀을 바로 알린다.
describe('PIO: SM_RESTART가 sticky를 거둘 때 핀 알림', () => {
  const OUT_STICKY = 1 << 17;
  const SM0_EXECCTRL_ADDR = 0x502000cc;
  const SM2_EXECCTRL_ADDR = 0x502000fc;
  const SM2_PINCTRL_ADDR = 0x5020010c;
  const SM2_RESTART = 1 << 6;

  it('SM2를 SM_RESTART하면 가려졌던 SM0의 sticky 쓰기가 드러나 GPIO 출력이 바로 바뀐다', () => {
    const rp2040 = new RP2040();
    for (let pin = 0; pin < 4; pin++) {
      rp2040.writeUint32(0x40014000 + pin * 8 + 4, 6); // FUNCSEL PIO0
    }
    rp2040.writeUint32(SM0_PINCTRL, 4 << SET_COUNT_SHIFT);
    rp2040.writeUint32(SM2_PINCTRL_ADDR, 4 << SET_COUNT_SHIFT);
    rp2040.writeUint32(SM0_EXECCTRL_ADDR, (0x1f << 12) | OUT_STICKY);
    rp2040.writeUint32(SM2_EXECCTRL_ADDR, (0x1f << 12) | OUT_STICKY);
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 0b1111));
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
    rp2040.writeUint32(SM2_INSTR, pioSET(PIO_DEST_PINS, 0b0101));
    // 핀 상태는 알림을 받아야 바뀐다. 출력 값을 직접 읽으면 알림 경로를 확인하지 못한다.
    const states = [1, 3].map((pin) => {
      const seen: GPIOPinState[] = [];
      rp2040.gpio[pin].addListener((state) => seen.push(state));
      return seen;
    });
    // 높은 번호 SM2가 이긴다: GPIO1·GPIO3은 low
    expect(rp2040.gpio[1].outputValue).toBe(false);
    // PIO 상태 머신을 돌리지 않고 CTRL만 써서 SM0의 쓰기가 드러난다
    rp2040.writeUint32(CTRL, SM2_RESTART);
    expect(states.map((seen) => seen.at(-1))).toEqual([GPIOPinState.High, GPIOPinState.High]);
  });
});

// §3.5.4: 리셋과 SM_RESTART에서 ISR 카운터는 0, OSR 카운터는 32(더 밀어낼 것이 없음)다.
describe('PIO: 시프트 카운터 초기값 (§3.5.4)', () => {
  it('리셋 직후 OSR 카운터는 32이고 ISR 카운터는 0이다', () => {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    expect(sm.outputShiftCount).toBe(32);
    expect(sm.inputShiftCount).toBe(0);
  });

  it('SM_RESTART는 OSR 카운터를 32, ISR 카운터를 0으로 둔다', () => {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_NULL, 4));
    rp2040.writeUint32(SM0_INSTR, pioIN(PIO_SRC_NULL, 4));
    sm.outputShiftCount = 4;
    rp2040.writeUint32(CTRL, 1 << 4);
    expect(sm.outputShiftCount).toBe(32);
    expect(sm.inputShiftCount).toBe(0);
  });

  it('리셋 직후 autopull은 첫 OUT에서 TX FIFO를 OSR로 채운다', () => {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    rp2040.writeUint32(
      SM0_SHIFTCTRL,
      SHIFTCTRL_AUTOPULL | OUT_SHIFTDIR | (8 << SHIFTCTRL_PULL_THRESH_SHIFT) | (3 << 18),
    );
    rp2040.writeUint32(TXF0, 0xa5);
    rp2040.writeUint32(0x502000d8, pioSET(PIO_DEST_X, 0)); // 주입 명령은 autopull을 확인하지 않는다
    rp2040.writeUint32(INSTR_MEM0, pioOUT(PIO_DEST_X, 8));
    sm.enabled = true;
    rp2040.writeUint32(0x502000d8, pioJMP(PIO_COND_ALWAYS, 0));
    rp2040.pio[0].step();
    expect(sm.x).toBe(0xa5);
  });
});

describe('PIO: 인터럽트 레지스터와 IRQ 라인', () => {
  const PIO0_BASE = 0x50200000;
  const PIO_INTR = PIO0_BASE + 0x128;
  const PIO_IRQ_FLAGS = PIO0_BASE + 0x30;
  const PIO_IRQ_FORCE = PIO0_BASE + 0x34;
  const IRQ0_INTF = PIO0_BASE + 0x130;
  const IRQ0_INTS = PIO0_BASE + 0x134;
  const IRQ1_INTE = PIO0_BASE + 0x138;
  const IRQ1_INTF = PIO0_BASE + 0x13c;
  const IRQ1_INTS = PIO0_BASE + 0x140;
  const ATOMIC_XOR = 0x1000;
  const ATOMIC_SET = 0x2000;
  const ATOMIC_CLEAR = 0x3000;
  const SM_IRQ0_FLAG = 1 << 8;
  const pending = (rp2040: RP2040, irq: number) => !!(rp2040.core.nvic.pending & (1 << irq));

  it('irq 플래그는 INTR 비트 8~11에 나오고 IRQ 레지스터에 쓰면 지워진다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(PIO_IRQ_FORCE, 0x1);
    expect(rp2040.readUint32(PIO_INTR) & 0xf00).toBe(SM_IRQ0_FLAG);
    rp2040.writeUint32(PIO_IRQ_FLAGS | ATOMIC_XOR, 0x2);
    expect(rp2040.readUint32(PIO_INTR) & 0xf00).toBe(SM_IRQ0_FLAG);
    rp2040.writeUint32(PIO_IRQ_FLAGS, 0x1);
    expect(rp2040.readUint32(PIO_INTR) & 0xf00).toBe(0);
  });

  it('IRQ1_INTE는 IRQ1 라인만, IRQ0_INTF는 IRQ0 라인만 올린다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(PIO_IRQ_FORCE, 0x1);
    rp2040.writeUint32(IRQ1_INTE, SM_IRQ0_FLAG);
    expect(rp2040.readUint32(IRQ1_INTS)).toBe(SM_IRQ0_FLAG);
    expect(rp2040.readUint32(IRQ0_INTS)).toBe(0);
    expect(pending(rp2040, IRQ_NUMBER.PIO0_IRQ1)).toBe(true);
    expect(pending(rp2040, IRQ_NUMBER.PIO0_IRQ0)).toBe(false);
    rp2040.writeUint32(IRQ0_INTF, 0x1);
    expect(rp2040.readUint32(IRQ0_INTS)).toBe(0x1);
    expect(pending(rp2040, IRQ_NUMBER.PIO0_IRQ0)).toBe(true);
  });

  it('WAIT 1 IRQ가 플래그를 지우면 IRQ 라인이 내려간다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ_NUMBER.PIO0_IRQ0) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(INSTR_MEM0, pioWAIT(true, PIO_WAIT_SRC_IRQ, 0));
    rp2040.writeUint32(IRQ0_INTE, SM_IRQ0_FLAG);
    rp2040.writeUint32(PIO_IRQ_FORCE, 0x1);
    expect(level).toBe(true);
    rp2040.pio[0].machines[0].enabled = true;
    rp2040.pio[0].step();
    expect(rp2040.readUint32(PIO_IRQ_FLAGS) & 0x1).toBe(0);
    expect(level).toBe(false);
  });

  it('INTF의 XOR·SET·CLR 별칭은 현재 값에 적용되고 12비트로 잘린다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    for (const reg of [IRQ0_INTF, IRQ1_INTF]) {
      rp2040.writeUint32(reg, 0xffff000f);
      expect(rp2040.readUint32(reg)).toBe(0x00f);
      rp2040.writeUint32(reg | ATOMIC_CLEAR, 0x3);
      rp2040.writeUint32(reg | ATOMIC_SET, 0x30);
      rp2040.writeUint32(reg | ATOMIC_XOR, 0xc);
      expect(rp2040.readUint32(reg)).toBe(0x30);
    }
  });

  it('INTR 쓰기는 값을 바꾸지 않고 리셋하면 INTE·INTF가 0이 되며 라인이 내려간다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ_NUMBER.PIO0_IRQ1) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(PIO_IRQ_FORCE, 0x1);
    rp2040.writeUint32(PIO_INTR, 0xfff);
    expect(rp2040.readUint32(PIO_INTR) & 0xf00).toBe(SM_IRQ0_FLAG);
    rp2040.writeUint32(IRQ1_INTF, 0x1);
    rp2040.writeUint32(IRQ1_INTE, SM_IRQ0_FLAG);
    expect(rp2040.readUint32(IRQ1_INTE)).toBe(SM_IRQ0_FLAG);
    expect(level).toBe(true);
    rp2040.pio[0].reset();
    expect(level).toBe(false);
    expect([IRQ1_INTF, IRQ1_INTE].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0]);
  });
});

// 시프트 유닛(ISR·OSR·두 카운트)의 방향·포화·임계값 경계를 고정한다.
// IN은 방향 비트(18)에 따라 ISR의 위나 아래로 밀어 넣고, OUT은 방향 비트(19)에 따라 OSR의 아래나 위에서 꺼낸다.
// 카운트는 32에서 포화한다(§3.4.4.2, §3.4.5.2).
describe('PIO: 시프트 유닛 방향·카운트·임계값 경계', () => {
  const PULL_THRESH_8 = 8 << SHIFTCTRL_PULL_THRESH_SHIFT;
  const PUSH_THRESH_8 = 8 << SHIFTCTRL_PUSH_THRESH_SHIFT;
  const SM0_RESTART = 1 << 4;

  function createMachine(shiftCtrl: number) {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    const exec = (opcode: number) => rp2040.writeUint32(SM0_INSTR, opcode);
    rp2040.writeUint32(SM0_SHIFTCTRL, shiftCtrl);
    rp2040.writeUint32(CTRL, SM0_RESTART);
    // TX FIFO를 거쳐 OSR에 값을 싣는다(카운트 0).
    const loadOsr = (value: number) => {
      rp2040.writeUint32(TXF0, value);
      exec(pioPULL(false, false));
    };
    // OSR을 거쳐 X에 32비트 패턴을 싣는다.
    const loadX = (value: number) => {
      loadOsr(value);
      exec(pioMOV(PIO_MOV_DEST_X, PIO_OP_NONE, PIO_SRC_OSR));
    };
    return { rp2040, sm, exec, loadOsr, loadX };
  }

  it('IN 오른쪽 시프트는 ISR을 아래로 밀고 새 비트를 위에서 넣는다', () => {
    const { sm, exec, loadX } = createMachine(IN_SHIFTDIR);
    loadX(0x000000a5);
    exec(pioIN(PIO_SRC_X, 8));
    expect(sm.inputShiftReg >>> 0).toBe(0xa5000000);
    exec(pioIN(PIO_SRC_X, 4));
    expect(sm.inputShiftReg >>> 0).toBe(0x5a500000);
    expect(sm.inputShiftCount).toBe(12);
  });

  it('IN 왼쪽 시프트는 ISR을 위로 밀고 새 비트를 아래에서 넣는다', () => {
    const { sm, exec, loadX } = createMachine(0);
    loadX(0x000000a5);
    exec(pioIN(PIO_SRC_X, 8));
    expect(sm.inputShiftReg >>> 0).toBe(0x000000a5);
    exec(pioIN(PIO_SRC_X, 4));
    expect(sm.inputShiftReg >>> 0).toBe(0x00000a55);
    expect(sm.inputShiftCount).toBe(12);
  });

  it('IN은 비트 수 위의 소스 비트를 버린다', () => {
    const { sm, exec, loadX } = createMachine(0);
    loadX(0xffffffff);
    exec(pioIN(PIO_SRC_X, 4));
    expect(sm.inputShiftReg >>> 0).toBe(0xf);
  });

  it('IN X, 32는 ISR 전체를 소스로 바꾸고 카운트를 32로 둔다', () => {
    const { sm, exec, loadX } = createMachine(IN_SHIFTDIR);
    loadX(0x12345678);
    exec(pioIN(PIO_SRC_NULL, 4));
    exec(pioIN(PIO_SRC_X, 32));
    expect(sm.inputShiftReg >>> 0).toBe(0x12345678);
    expect(sm.inputShiftCount).toBe(32);
  });

  it('ISR 카운트는 32에서 포화한다', () => {
    const { sm, exec } = createMachine(IN_SHIFTDIR);
    exec(pioIN(PIO_SRC_NULL, 20));
    exec(pioIN(PIO_SRC_NULL, 20));
    expect(sm.inputShiftCount).toBe(32);
  });

  it('autopush는 카운트가 임계값에 정확히 닿을 때 넣고 ISR과 카운트를 0으로 둔다', () => {
    const { rp2040, sm, exec, loadX } = createMachine(
      IN_SHIFTDIR | SHIFTCTRL_AUTOPUSH | PUSH_THRESH_8,
    );
    loadX(0xf);
    exec(pioIN(PIO_SRC_X, 4));
    expect(rp2040.readUint32(FSTAT) & FSTAT_RXEMPTY).toBeTruthy();
    exec(pioIN(PIO_SRC_X, 4));
    expect(rp2040.readUint32(FSTAT) & FSTAT_RXEMPTY).toBe(0);
    expect(rp2040.readUint32(RXF0) >>> 0).toBe(0xff000000);
    expect(sm.inputShiftReg).toBe(0);
    expect(sm.inputShiftCount).toBe(0);
  });

  it('PUSH_THRESH 0은 32비트로 읽어 31비트까지는 autopush하지 않는다', () => {
    const { rp2040, sm, exec } = createMachine(IN_SHIFTDIR | SHIFTCTRL_AUTOPUSH);
    exec(pioIN(PIO_SRC_NULL, 16));
    exec(pioIN(PIO_SRC_NULL, 15));
    expect(sm.inputShiftCount).toBe(31);
    expect(rp2040.readUint32(FSTAT) & FSTAT_RXEMPTY).toBeTruthy();
    exec(pioIN(PIO_SRC_NULL, 1));
    expect(rp2040.readUint32(FSTAT) & FSTAT_RXEMPTY).toBe(0);
    expect(sm.inputShiftCount).toBe(0);
  });

  it('OUT 오른쪽 시프트는 OSR의 아래 비트를 꺼내고 OSR을 아래로 민다', () => {
    const { sm, exec, loadOsr } = createMachine(OUT_SHIFTDIR);
    loadOsr(0x12345678);
    exec(pioOUT(PIO_DEST_X, 4));
    expect(sm.x).toBe(0x8);
    expect(sm.outputShiftReg >>> 0).toBe(0x01234567);
    expect(sm.outputShiftCount).toBe(4);
  });

  it('OUT 왼쪽 시프트는 OSR의 위 비트를 꺼내고 OSR을 위로 민다', () => {
    const { sm, exec, loadOsr } = createMachine(0);
    loadOsr(0x12345678);
    exec(pioOUT(PIO_DEST_X, 4));
    expect(sm.x).toBe(0x1);
    expect(sm.outputShiftReg >>> 0).toBe(0x23456780);
    expect(sm.outputShiftCount).toBe(4);
  });

  it('OSR 카운트는 32에서 포화한다', () => {
    const { sm, exec, loadOsr } = createMachine(OUT_SHIFTDIR);
    loadOsr(0x12345678);
    exec(pioOUT(PIO_DEST_NULL, 20));
    exec(pioOUT(PIO_DEST_NULL, 20));
    expect(sm.outputShiftCount).toBe(32);
  });

  it('JMP !OSRE는 카운트가 임계값 아래일 때만 분기한다', () => {
    const { sm, exec, loadOsr } = createMachine(OUT_SHIFTDIR | PULL_THRESH_8);
    loadOsr(0x12345678);
    exec(pioOUT(PIO_DEST_NULL, 7));
    exec(pioJMP(PIO_COND_NOTEMPTYOSR, 9));
    expect(sm.pc).toBe(9);
    exec(pioJMP(PIO_COND_ALWAYS, 0));
    exec(pioOUT(PIO_DEST_NULL, 1));
    exec(pioJMP(PIO_COND_NOTEMPTYOSR, 9));
    expect(sm.pc).toBe(0);
  });

  it('autopull 임계값 32에서 OUT X, 32는 카운트를 32로 만든 같은 사이클에 다시 채운다', () => {
    const { rp2040, sm, exec } = createMachine(OUT_SHIFTDIR | SHIFTCTRL_AUTOPULL);
    rp2040.writeUint32(TXF0, 0xaaaaaaaa);
    rp2040.writeUint32(TXF0, 0xbbbbbbbb);
    exec(pioOUT(PIO_DEST_X, 32)); // 리셋 직후 카운트 32라 먼저 채운 뒤 내보낸다
    expect(sm.x >>> 0).toBe(0xaaaaaaaa);
    expect(sm.outputShiftReg >>> 0).toBe(0xbbbbbbbb);
    expect(sm.outputShiftCount).toBe(0);
  });

  it('MOV ISR과 MOV OSR은 카운트를 0으로 둔다', () => {
    const { sm, exec } = createMachine(0);
    exec(pioIN(PIO_SRC_NULL, 8));
    exec(pioMOV(PIO_MOV_DEST_ISR, PIO_OP_INVERT, PIO_SRC_NULL));
    expect(sm.inputShiftReg >>> 0).toBe(0xffffffff);
    expect(sm.inputShiftCount).toBe(0);
    exec(pioMOV(PIO_MOV_DEST_OSR, PIO_OP_INVERT, PIO_SRC_NULL));
    expect(sm.outputShiftReg >>> 0).toBe(0xffffffff);
    expect(sm.outputShiftCount).toBe(0);
  });

  it('SM_RESTART는 OSR의 값은 두고 카운트만 32로, ISR은 값과 카운트를 모두 0으로 둔다', () => {
    const { rp2040, sm, exec } = createMachine(0);
    exec(pioMOV(PIO_MOV_DEST_OSR, PIO_OP_INVERT, PIO_SRC_NULL));
    exec(pioMOV(PIO_MOV_DEST_ISR, PIO_OP_INVERT, PIO_SRC_NULL));
    exec(pioIN(PIO_SRC_NULL, 4));
    rp2040.writeUint32(CTRL, SM0_RESTART);
    expect(sm.outputShiftReg >>> 0).toBe(0xffffffff);
    expect(sm.outputShiftCount).toBe(32);
    expect(sm.inputShiftReg).toBe(0);
    expect(sm.inputShiftCount).toBe(0);
  });
});
