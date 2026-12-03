// pio 시험이 함께 쓰는 레지스터 주소, 비트 마스크, 시프트 값과 CPU 구동 보조 함수.
// 값은 RP2040 데이터시트 PIO 장의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { PIO_COND_ALWAYS, pioJMP } from '../src/utils/pio-assembler.js';
import { ICortexTestDriver } from './test-driver.js';

export const CTRL = 0x50200000;
export const FSTAT = 0x50200004;
export const FLEVEL = 0x5020000c;
export const TXF0 = 0x50200010;
export const RXF0 = 0x50200020;
export const IRQ = 0x50200030;
export const INSTR_MEM0 = 0x50200048;
export const INSTR_MEM1 = 0x5020004c;
export const INSTR_MEM2 = 0x50200050;
export const INSTR_MEM3 = 0x50200054;
export const INSTR_MEM4 = 0x50200058;
export const INSTR_MEM5 = 0x5020005c;
export const SM0_SHIFTCTRL = 0x502000d0;
export const SM0_EXECCTRL = 0x502000cc;
export const SM0_ADDR = 0x502000d4;
export const SM0_INSTR = 0x502000d8;
export const SM0_PINCTRL = 0x502000dc;
export const SM1_ADDR = 0x502000ec;
export const SM2_ADDR = 0x50200104;
export const SM3_ADDR = 0x5020011c;
export const SM2_INSTR = 0x50200108;
export const INTR = 0x50200128;
export const IRQ0_INTE = 0x5020012c;
export const FDEBUG = 0x50200008; // Debug register

export const NVIC_ISPR = 0xe000e200;
export const NVIC_ICPR = 0xe000e280;

// Interrupt flags
export const PIO_IRQ0 = 1 << 7;
export const INTR_SM0_RXNEMPTY = 1 << 0;
export const INTR_SM0_TXNFULL = 1 << 4;

// SHIFTs for FLEVEL
export const TX0_SHIFT = 0;
export const RX0_SHIFT = 4;

// FSTAT bits (SM0)
export const FSTAT_RXFULL = 1 << 0;
export const FSTAT_RXEMPTY = 1 << 8;
export const FSTAT_TXFULL = 1 << 16;
export const FSTAT_TXEMPTY = 1 << 24;

// SM0_SHIFTCTRL bits (표 392: bit 31 = FJOIN_RX, bit 30 = FJOIN_TX)
export const FJOIN_RX = (1 << 31) >>> 0;
export const FJOIN_TX = 1 << 30;
export const IN_SHIFTDIR = 1 << 18;
export const OUT_SHIFTDIR = 1 << 19;
export const SHIFTCTRL_AUTOPULL = 1 << 17;
export const SHIFTCTRL_AUTOPUSH = 1 << 16;
export const SHIFTCTRL_PULL_THRESH_SHIFT = 25;
export const SHIFTCTRL_PUSH_THRESH_SHIFT = 20;

// EXECCTRL bits:
export const EXECCTRL_EXEC_STALLED = 1 << 31;
export const EXECCTRL_STATUS_SEL = 1 << 4;
export const EXECCTRL_WRAP_BOTTOM_SHIFT = 7;
export const EXECCTRL_WRAP_TOP_SHIFT = 12;
export const EXECCTRL_STATUS_N_SHIFT = 0;

// FDEBUG bits
export const FDEBUG_TXSTALL = 1 << 24;
export const FDEBUG_RXSTALL = 1 << 0;
export const FDEBUG_TXOVER = 1 << 16;
export const FDEBUG_RXUNDER = 1 << 8;

export const DBG_PADOUT = 0x5020003c;
export const DBG_PADOE = 0x50200040;

export const SET_COUNT_SHIFT = 26;
export const SET_COUNT_BASE = 5;
export const OUT_COUNT_SHIFT = 20;

export const VALID_PINS_MASK = 0x3fffffff;

/**
 * CPU 구동기로 PIO를 다루는 시험이 쓰는 보조 함수.
 * 구동기는 시험마다 새로 만들어지므로 `getCpu`로 그때그때 받는다.
 */
export function pioCpuHelpers(getCpu: () => ICortexTestDriver) {
  // 이전 구현은 CTRL 쓰기가 상태 머신을 최대 1000스텝 동기 실행했다. 같은 만큼 가상 시계를 진행한다(분주비 1).
  async function enableSM0() {
    const cpu = getCpu();
    await cpu.writeUint32(CTRL, 1);
    await cpu.advanceClock(1000);
  }

  async function resetStateMachines() {
    const cpu = getCpu();
    await cpu.writeUint32(CTRL, 0xf0);
    await cpu.writeUint32(SM0_INSTR, pioJMP(PIO_COND_ALWAYS, 0)); // Jump machine 0 to address 0
    // Clear FIFOs
    await cpu.writeUint32(SM0_SHIFTCTRL, FJOIN_TX);
    // Values at reset
    await cpu.writeUint32(SM0_SHIFTCTRL, IN_SHIFTDIR | OUT_SHIFTDIR);
    await cpu.writeUint32(SM0_PINCTRL, 5 << SET_COUNT_SHIFT);
  }

  return { enableSM0, resetStateMachines };
}
