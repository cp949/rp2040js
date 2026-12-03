// PIO 시프트 레지스터의 임계값 규칙을 칩 위에서 확인한다: autopull 백그라운드 채우기, PULL IfEmpty, PUSH IfFull, 시프트 카운터 초기값, SHIFTCTRL 연결.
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
  IRQ0_INTE,
  FDEBUG,
  PIO_IRQ0,
  INTR_SM0_TXNFULL,
  TX0_SHIFT,
  RX0_SHIFT,
  FSTAT_RXEMPTY,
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
  DBG_PADOUT,
  OUT_COUNT_SHIFT,
  pioCpuHelpers,
} from '../../test-utils/pio-test-utils.js';
import { ICortexTestDriver } from '../../test-utils/test-driver.js';
import { SimulationClock } from '../clock/simulation-clock.js';
import { RP2040 } from '../rp2040.js';
import {
  PIO_COND_ALWAYS,
  PIO_COND_NOTEMPTYOSR,
  PIO_DEST_NULL,
  PIO_DEST_PINS,
  PIO_DEST_X,
  PIO_DEST_Y,
  PIO_MOV_DEST_ISR,
  PIO_MOV_DEST_OSR,
  PIO_MOV_DEST_X,
  PIO_MOV_DEST_Y,
  PIO_OP_INVERT,
  PIO_OP_NONE,
  PIO_SRC_ISR,
  PIO_SRC_NULL,
  PIO_SRC_OSR,
  PIO_SRC_X,
  PIO_SRC_Y,
  PIO_WAIT_SRC_IRQ,
  pioIN,
  pioJMP,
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

// §3.5.4: 리셋과 SM_RESTART에서 ISR 카운터는 0, OSR 카운터는 32(더 밀어낼 것이 없음)다.
describe('PIO: 시프트 카운터 초기값 (§3.5.4)', () => {
  it('리셋 직후 OSR 카운터는 32이고 ISR 카운터는 0이다', () => {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    expect(sm.outputShiftCount).toBe(32);
    expect(sm.inputShiftCount).toBe(0);
  });

  it('SM_RESTART는 OSR 카운터를 32, ISR 카운터와 값을 0으로 두고 OSR 값은 남긴다', () => {
    const rp2040 = new RP2040();
    const sm = rp2040.pio[0].machines[0];
    rp2040.writeUint32(SM0_INSTR, pioOUT(PIO_DEST_NULL, 4));
    rp2040.writeUint32(SM0_INSTR, pioIN(PIO_SRC_NULL, 4));
    sm.outputShiftCount = 4;
    sm.outputShiftReg = 0xdeadbeef;
    sm.inputShiftReg = 0x1234;
    rp2040.writeUint32(CTRL, 1 << 4);
    expect(sm.outputShiftCount).toBe(32);
    expect(sm.inputShiftCount).toBe(0);
    // OSR의 값은 그대로 두고 ISR의 값은 0으로 되돌린다.
    expect(sm.outputShiftReg >>> 0).toBe(0xdeadbeef);
    expect(sm.inputShiftReg).toBe(0);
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

// SHIFTCTRL 레지스터 비트(AUTOPUSH·AUTOPULL·임계값·방향)가 시프트 유닛에 이어지는 경로와 MOV의 카운트 규칙을 칩 위에서 확인한다.
// 방향·포화·임계값 계산 자체는 pio-shifter.spec.ts에 있다.
describe('PIO: SHIFTCTRL 연결과 MOV의 시프트 카운트', () => {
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
});
