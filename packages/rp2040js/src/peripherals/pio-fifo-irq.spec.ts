// PIO FIFO와 인터럽트를 확인한다: FIFO 수준 플래그, FDEBUG 멈춤 래치, 멈춤 취소 경로, SHIFTCTRL.FJOIN, INTR·IRQ 라인.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../../test-utils/create-test-driver.js';
import {
  CTRL,
  FSTAT,
  FLEVEL,
  TXF0,
  RXF0,
  INSTR_MEM0,
  SM0_SHIFTCTRL,
  SM0_EXECCTRL,
  SM0_INSTR,
  SM0_PINCTRL,
  INTR,
  IRQ0_INTE,
  FDEBUG,
  NVIC_ISPR,
  NVIC_ICPR,
  PIO_IRQ0,
  INTR_SM0_RXNEMPTY,
  INTR_SM0_TXNFULL,
  TX0_SHIFT,
  RX0_SHIFT,
  FSTAT_RXFULL,
  FSTAT_RXEMPTY,
  FSTAT_TXFULL,
  FSTAT_TXEMPTY,
  FJOIN_RX,
  FJOIN_TX,
  IN_SHIFTDIR,
  OUT_SHIFTDIR,
  SHIFTCTRL_AUTOPULL,
  SHIFTCTRL_AUTOPUSH,
  SHIFTCTRL_PULL_THRESH_SHIFT,
  SHIFTCTRL_PUSH_THRESH_SHIFT,
  EXECCTRL_EXEC_STALLED,
  FDEBUG_TXSTALL,
  FDEBUG_RXSTALL,
  FDEBUG_TXOVER,
  FDEBUG_RXUNDER,
  DBG_PADOUT,
  OUT_COUNT_SHIFT,
  pioCpuHelpers,
} from '../../test-utils/pio-test-utils.js';
import { ICortexTestDriver } from '../../test-utils/test-driver.js';
import { SimulationClock } from '../clock/simulation-clock.js';
import { IRQ as IRQ_NUMBER } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import {
  PIO_DEST_NULL,
  PIO_DEST_PINS,
  PIO_DEST_X,
  PIO_MOV_DEST_Y,
  PIO_OP_NONE,
  PIO_SRC_NULL,
  PIO_SRC_X,
  PIO_SRC_Y,
  PIO_WAIT_SRC_IRQ,
  pioIN,
  pioMOV,
  pioOUT,
  pioPULL,
  pioPUSH,
  pioSET,
  pioWAIT,
} from '../utils/pio-assembler.js';
import { DREQChannel } from './dma.js';

describe('PIO', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  const { resetStateMachines } = pioCpuHelpers(() => cpu);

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

describe('PIO: 비트 31이 서도 부호 없는 값으로 읽는다', () => {
  const PIO0_BASE = 0x50200000;
  const PIO_IRQ_FLAGS = PIO0_BASE + 0x30;
  const PIO_IRQ_FORCE = PIO0_BASE + 0x34;
  const SM3_SHIFTCTRL = PIO0_BASE + 0x118;
  const SM3_INSTR = PIO0_BASE + 0x120;

  it('FJOIN_RX인 SM3의 RX FIFO가 8칸 차면 FLEVEL의 RX3 수준(bit 28~31)을 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(SM3_SHIFTCTRL, FJOIN_RX);
    for (let i = 0; i < 8; i++) {
      rp2040.writeUint32(SM3_INSTR, pioPUSH(false, false));
    }
    expect(rp2040.readUint32(FLEVEL)).toBe(0x80000000);
  });

  it('멈춘 PULL이 EXECCTRL.EXEC_STALLED(bit 31)를 켜면 EXECCTRL을 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(SM0_INSTR, pioPULL(false, true));
    expect(rp2040.readUint32(SM0_EXECCTRL)).toBe((EXECCTRL_EXEC_STALLED | (0x1f << 12)) >>> 0);
  });

  it('IRQ_FORCE에 상위 비트를 써도 IRQ는 하위 8비트만 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(PIO_IRQ_FORCE, 0xffffffff);
    expect(rp2040.readUint32(PIO_IRQ_FLAGS)).toBe(0xff);
  });
});

describe('PIO: 원자적 별칭 쓰기 결과가 비트 31을 켜도 부호 없는 값으로 읽는다', () => {
  const PIO0_BASE = 0x50200000;
  const INPUT_SYNC_BYPASS = PIO0_BASE + 0x38;
  const SM0_PINCTRL_ADDR = PIO0_BASE + 0xdc;
  const ATOMIC_XOR = 0x1000;
  const ATOMIC_SET = 0x2000;

  it('SM0_PINCTRL에 XOR 별칭으로 SIDESET_COUNT 상위 비트를 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(SM0_PINCTRL_ADDR, 0);
    rp2040.writeUint32(SM0_PINCTRL_ADDR | ATOMIC_XOR, 0x80000000);
    expect(rp2040.readUint32(SM0_PINCTRL_ADDR)).toBe(0x80000000);
  });

  it('INPUT_SYNC_BYPASS에 SET 별칭으로 bit 31을 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new SimulationClock());
    rp2040.writeUint32(INPUT_SYNC_BYPASS | ATOMIC_SET, 0x80000000);
    expect(rp2040.readUint32(INPUT_SYNC_BYPASS)).toBe(0x80000000);
  });
});
