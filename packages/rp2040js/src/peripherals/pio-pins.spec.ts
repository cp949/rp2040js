// PIO 핀 출력을 확인한다: SET·OUT·MOV PINS, 핀 범위 감김, OUT_STICKY·INLINE_OUT_EN, 같은 핀을 쓰는 상태 머신의 우선순위, GPIO 알림.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDriver } from '../../test-utils/create-test-driver.js';
import {
  CTRL,
  INSTR_MEM0,
  SM0_SHIFTCTRL,
  SM0_EXECCTRL,
  SM0_INSTR,
  SM0_PINCTRL,
  SM2_INSTR,
  OUT_SHIFTDIR,
  EXECCTRL_WRAP_BOTTOM_SHIFT,
  EXECCTRL_WRAP_TOP_SHIFT,
  DBG_PADOUT,
  DBG_PADOE,
  SET_COUNT_SHIFT,
  SET_COUNT_BASE,
  OUT_COUNT_SHIFT,
  VALID_PINS_MASK,
  pioCpuHelpers,
} from '../../test-utils/pio-test-utils.js';
import { ICortexTestDriver } from '../../test-utils/test-driver.js';
import { MockClock } from '../clock/mock-clock.js';
import { GPIOPinState } from '../gpio-pin.js';
import { RP2040 } from '../rp2040.js';
import {
  PIO_COND_ALWAYS,
  PIO_DEST_PINDIRS,
  PIO_DEST_PINS,
  PIO_DEST_X,
  PIO_MOV_DEST_OSR,
  PIO_OP_INVERT,
  PIO_OP_NONE,
  PIO_SRC_NULL,
  PIO_SRC_X,
  pioJMP,
  pioMOV,
  pioOUT,
  pioSET,
} from '../utils/pio-assembler.js';

describe('PIO', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  const { resetStateMachines } = pioCpuHelpers(() => cpu);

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

// 핀 래치와 OUT_STICKY 창의 경계 동작을 고정한다. 핀 출력 module을 분리할 때 바뀌지 않아야 하는 규칙이다.
describe('PIO: 핀 래치와 OUT_STICKY 창의 경계', () => {
  const SM0_PINCTRL_ADDR = 0x502000dc;
  const SM1_EXECCTRL = 0x502000e4;
  const SM1_INSTR = 0x502000f0;
  const SM1_PINCTRL = 0x502000f4;
  const OUT_STICKY = 1 << 17;
  const SIDESET_COUNT_SHIFT = 29;
  const NOP_SIDE_1 = 0xb042; // MOV Y, Y side 1 (SIDESET_COUNT 1, 선택 사이드셋 아님)

  it('OUT_STICKY가 켜진 상태 머신의 사이드셋 쓰기는 sticky가 되지 않는다', () => {
    const rp2040 = new RP2040();
    rp2040.writeUint32(SM0_PINCTRL_ADDR, 1 << SET_COUNT_SHIFT);
    rp2040.writeUint32(SM1_PINCTRL, 1 << SIDESET_COUNT_SHIFT);
    rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
    rp2040.writeUint32(SM1_INSTR, NOP_SIDE_1);
    expect(rp2040.readUint32(DBG_PADOUT) & 1).toBe(1);
    // 사이드셋은 sticky가 아니라 낮은 번호 SM0의 이후 쓰기가 값을 바꾼다
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
    expect(rp2040.readUint32(DBG_PADOUT) & 1).toBe(0);
  });

  it('GPIO31을 넘어 GPIO0으로 이어지는 sticky 창도 다른 상태 머신의 이후 쓰기에 가려지지 않는다', () => {
    const rp2040 = new RP2040();
    // SM1: GPIO30~GPIO1 네 핀(GPIO30·31은 없는 핀), SM0: GPIO0~3 네 핀
    rp2040.writeUint32(SM1_PINCTRL, (4 << SET_COUNT_SHIFT) | (30 << SET_COUNT_BASE));
    rp2040.writeUint32(SM0_PINCTRL_ADDR, 4 << SET_COUNT_SHIFT);
    rp2040.writeUint32(SM1_EXECCTRL, (0x1f << 12) | OUT_STICKY);
    rp2040.writeUint32(SM1_INSTR, pioSET(PIO_DEST_PINS, 0b1111));
    rp2040.writeUint32(SM0_INSTR, pioSET(PIO_DEST_PINS, 0));
    // GPIO30·GPIO31은 없는 핀이라 래치에서 잘린다. GPIO0·GPIO1만 sticky로 남는다.
    expect(rp2040.readUint32(DBG_PADOUT)).toBe(0b11);
  });
});
