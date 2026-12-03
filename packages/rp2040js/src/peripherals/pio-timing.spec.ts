// PIO 명령 사이클 규칙(delay, side-set, 멈춤 해제)과 분주기, 가상 시계 구동을 확인한다.
import { describe, expect, it } from 'vitest';
import {
  CTRL,
  TXF0,
  INSTR_MEM0,
  INSTR_MEM1,
  SM0_INSTR,
  SM0_PINCTRL,
  SET_COUNT_SHIFT,
} from '../../test-utils/pio-test-utils.js';
import { SimulationClock } from '../clock/simulation-clock.js';
import { RP2040 } from '../rp2040.js';
import { Simulator } from '../simulator.js';
import {
  PIO_COND_ALWAYS,
  PIO_COND_XDEC,
  PIO_DEST_EXEC,
  PIO_DEST_X,
  PIO_DEST_Y,
  PIO_MOV_DEST_EXEC,
  PIO_OP_NONE,
  PIO_SRC_X,
  PIO_WAIT_SRC_IRQ,
  pioIRQ,
  pioJMP,
  pioMOV,
  pioOUT,
  pioPULL,
  pioSET,
  pioWAIT,
} from '../utils/pio-assembler.js';

describe('PIO', () => {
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
});
