// GPIO 핀 값이 바뀔 때 나가는 알림과 인터럽트를 칩 모델에서 확인한다. NVIC `setLine` 호출은 spy로 센다.
// 대상: IO_BANK0 인터럽트 라인(IRQ 13) 갱신, 핀 갱신 알림의 순서와 횟수, 인터럽트 니블(INTR·INTE·INTF·INTS)의 계산과 쓰기.
// 근거: 데이터시트 §2.19.3, 표 315.
// 경계: 입력 값을 정하는 순서와 출력 소스는 gpio-pin.spec.ts에 둔다.
import { describe, expect, it, vi } from 'vitest';
import {
  IO_BANK0_BASE,
  RESETS_RESET,
  SIO_GPIO_OUT,
  SIO_GPIO_OE,
  PIO0_CTRL,
  PIO0_SM0_INSTR,
  PAD_PULL_UP,
  FUNCSEL_PWM,
  FUNCSEL_SIO,
  FUNCSEL_PIO0,
  FUNCSEL_PIO1,
  LEVEL_LOW,
  LEVEL_HIGH,
  EDGE_HIGH,
  setPad,
  setFunction,
  readIntr,
  driveFromSio,
} from '../test-utils/gpio-test-utils.js';
import { MockClock } from './clock/mock-clock.js';
import { GPIOPin, GPIOPinState } from './gpio-pin.js';
import { RP2040 } from './rp2040.js';
import { PIO_DEST_PINDIRS, PIO_DEST_PINS, pioSET, pioWAIT } from './utils/pio-assembler.js';

const PROC1_INTE0 = 0x130;
const PIO1_SM0_INSTR = 0x503000d8;

const IRQ_IO_BANK0 = 13;

// NVIC pending은 래치라 라인이 내려가도 남는다. 그래서 IRQ 13 라인 레벨은 NVIC의 setLine 호출로 본다.
// 호출 하나는 라인을 한 번 다시 계산했다는 뜻이다.
function irq13Levels(rp2040: RP2040, core: 0 | 1) {
  const setLine = vi.spyOn(rp2040.cores[core].nvic, 'setLine');
  return () => setLine.mock.calls.filter(([irq]) => irq === IRQ_IO_BANK0).map(([, value]) => value);
}

describe('GPIO 인터럽트 라인 갱신', () => {
  // 핀 레벨이 바뀔 때마다 30핀을 다시 훑으면 비트뱅잉·PIO 출력이 많은 펌웨어가 느려진다.
  it('두 코어의 INTE가 모두 0이면 출력을 토글해도 IO 인터럽트 라인을 다시 계산하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    const levels = irq13Levels(rp2040, 0);
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    rp2040.writeUint32(SIO_GPIO_OUT, 0);
    expect(readIntr(rp2040, 5) & LEVEL_LOW).toBe(LEVEL_LOW);
    expect(levels()).toEqual([]);
  });

  it('core0 INTE가 켠 INTR 비트가 바뀌면 core0 IRQ 13 라인이 바로 오른다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    rp2040.gpio[5].writeIrqEnable(LEVEL_HIGH);
    const levels = irq13Levels(rp2040, 0);
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    expect(levels().at(-1)).toBe(true);
    rp2040.writeUint32(SIO_GPIO_OUT, 0);
    expect(levels().at(-1)).toBe(false);
  });

  it('core1 INTE만 켠 INTR 비트가 바뀌어도 core1 IRQ 13 라인이 바로 오른다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    rp2040.writeUint32(IO_BANK0_BASE + PROC1_INTE0, 0);
    rp2040.writeUint32(IO_BANK0_BASE + PROC1_INTE0, LEVEL_HIGH << 20);
    const levels = irq13Levels(rp2040, 1);
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    expect(levels().at(-1)).toBe(true);
    rp2040.writeUint32(SIO_GPIO_OUT, 0);
    expect(levels().at(-1)).toBe(false);
  });
});

// 핀 값이 바뀔 수 있는 경로(주변장치 출력, pad, CTRL, 리셋)가 알림을 내는 순서와 횟수를 고정한다.
describe('GPIO 핀 갱신 알림', () => {
  // RESETS 레지스터의 블록 비트(데이터시트 표 203). 리셋 순서 표가 쓰는 이름과 맞춘다.
  const RESET_PIO0 = 1 << 10;
  const RESET_PIO1 = 1 << 11;
  const RESET_UART0 = 1 << 22;
  const RESET_PWM = 1 << 14;
  const RESET_IO_BANK0 = 1 << 5;
  const RESET_PADS_BANK0 = 1 << 8;

  function releaseAllBlocks(rp2040: RP2040) {
    rp2040.writeUint32(RESETS_RESET, 0);
  }

  function resetBlocks(rp2040: RP2040, mask: number) {
    rp2040.writeUint32(RESETS_RESET, mask);
    rp2040.writeUint32(RESETS_RESET, 0);
  }

  // PIO0 상태 머신 0이 핀 0을 high로 구동하게 한다.
  function driveFromPio0(rp2040: RP2040) {
    setFunction(rp2040, 0, FUNCSEL_PIO0);
    rp2040.writeUint32(PIO0_SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 1));
    rp2040.writeUint32(PIO0_SM0_INSTR, pioSET(PIO_DEST_PINS, 1));
    rp2040.pio[0].step();
  }

  // PWM 핀 0을 high로 구동하게 한다. 내부 진입점(gpioSet)을 쓴다. 이 describe는 알림 경로를 고정하는 데 목적이 있어 레지스터로 만들지 않는다.
  function driveFromPwm(rp2040: RP2040) {
    setFunction(rp2040, 0, FUNCSEL_PWM);
    rp2040.pwm.gpioSet(0, true);
  }

  it('SIO 한 번 쓰기로 여러 핀이 바뀌면 핀 번호 오름차순으로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const order: number[] = [];
    for (const pin of [9, 2, 5]) {
      setFunction(rp2040, pin, FUNCSEL_SIO);
      rp2040.gpio[pin].addListener(() => order.push(pin));
    }
    rp2040.writeUint32(SIO_GPIO_OUT, (1 << 2) | (1 << 5) | (1 << 9));
    rp2040.writeUint32(SIO_GPIO_OE, (1 << 2) | (1 << 5) | (1 << 9));
    expect(order).toEqual([2, 5, 9]);
  });

  it('출력 값이 그대로면 SIO를 다시 써도 리스너를 부르지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, true);
    const listener = vi.fn();
    rp2040.gpio[5].addListener(listener);
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    rp2040.writeUint32(SIO_GPIO_OE, 1 << 5);
    expect(listener).not.toHaveBeenCalled();
  });

  it('리스너가 불릴 때 핀의 입력 값과 INTR은 이미 새 값이다', () => {
    const rp2040 = new RP2040(new MockClock());
    setFunction(rp2040, 5, FUNCSEL_SIO);
    rp2040.writeUint32(SIO_GPIO_OE, 1 << 5);
    const seen: { input: boolean; intr: number }[] = [];
    rp2040.gpio[5].addListener(() => {
      seen.push({ input: rp2040.gpio[5].inputValue, intr: readIntr(rp2040, 5) });
    });
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    expect(seen).toEqual([{ input: true, intr: EDGE_HIGH | LEVEL_HIGH }]);
  });

  it('PIO가 핀 출력을 바꾸면 핀 리스너를 부른다', () => {
    const rp2040 = new RP2040(new MockClock());
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    driveFromPio0(rp2040);
    expect(listener).toHaveBeenLastCalledWith(GPIOPinState.High, expect.anything());
  });

  it('출력이 바뀌면 PIO WAIT GPIO가 풀린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(PIO0_CTRL, 1);
    rp2040.writeUint32(PIO0_SM0_INSTR, pioWAIT(true, 0, 10));
    expect(rp2040.pio[0].machines[0].waiting).toBe(true);
    driveFromSio(rp2040, 10, true);
    expect(rp2040.pio[0].machines[0].waiting).toBe(false);
  });

  it('PIO0 블록과 IO_BANK0·PADS_BANK0를 함께 리셋해도 구동하던 핀의 리스너는 한 번 불린다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    driveFromPio0(rp2040);
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    resetBlocks(rp2040, RESET_PIO0 | RESET_IO_BANK0 | RESET_PADS_BANK0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullDown, GPIOPinState.High);
  });

  it('PIO1 블록만 리셋하면 구동하던 핀이 pull 값으로 돌아가고 리스너가 한 번 불린다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    setFunction(rp2040, 0, FUNCSEL_PIO1);
    rp2040.writeUint32(PIO1_SM0_INSTR, pioSET(PIO_DEST_PINDIRS, 1));
    rp2040.writeUint32(PIO1_SM0_INSTR, pioSET(PIO_DEST_PINS, 1));
    rp2040.pio[1].step();
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    resetBlocks(rp2040, RESET_PIO1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullUp, GPIOPinState.High);
  });

  it('핀 출력과 관계없는 블록을 리셋해도 핀 리스너를 부르지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    driveFromSio(rp2040, 5, true);
    const listener = vi.fn();
    rp2040.gpio[5].addListener(listener);
    resetBlocks(rp2040, RESET_UART0);
    expect(listener).not.toHaveBeenCalled();
  });

  it('칩 리셋은 PIO가 구동하던 핀의 리스너를 한 번만 부른다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    driveFromPio0(rp2040);
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    rp2040.reset();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullDown, GPIOPinState.High);
  });

  it('PWM 블록과 IO_BANK0·PADS_BANK0를 함께 리셋해도 구동하던 핀의 리스너는 한 번 불린다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    driveFromPwm(rp2040);
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    resetBlocks(rp2040, RESET_PWM | RESET_IO_BANK0 | RESET_PADS_BANK0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullDown, GPIOPinState.High);
  });

  it('PIO0 블록과 PADS_BANK0만 함께 리셋하면 pad가 바뀐 시점에 한 번 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    driveFromPio0(rp2040);
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    resetBlocks(rp2040, RESET_PIO0 | RESET_PADS_BANK0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullDown, GPIOPinState.High);
  });

  it('PWM 블록과 PADS_BANK0만 함께 리셋하면 pad 쓰기가 한 번 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    releaseAllBlocks(rp2040);
    setPad(rp2040, 0, PAD_PULL_UP);
    driveFromPwm(rp2040);
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    resetBlocks(rp2040, RESET_PWM | RESET_PADS_BANK0);
    // PWM 리셋은 출력 enable을 모두 켜고 출력 값을 low로 돌린다.
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.Low, GPIOPinState.High);
  });
});

// IO_BANK0 인터럽트 니블(INTR·INTE·INTF·INTS)의 계산과 쓰기를 레지스터 없이 핀 자신의 interface로 확인한다.
describe('GPIO 핀 인터럽트 니블', () => {
  const LEVEL_HIGH = 1 << 1;

  it('INTS는 INTR과 INTE의 AND에 INTF를 OR한 값이다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    // 리셋 직후 입력이 low라 INTR은 LEVEL_LOW(비트 0)만 켜져 있다.
    expect(pin.irqStatus).toBe(1);
    expect(pin.irqMasked(0b0001, 0)).toBe(0b0001);
    expect(pin.irqMasked(0b0010, 0)).toBe(0);
    expect(pin.irqMasked(0b0010, 0b1000)).toBe(0b1000);
    expect(pin.irqMasked(0b0001, 0b1000)).toBe(0b1001);
  });

  it('core0 INTS는 쓴 INTE·INTF를 적용한다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    expect(pin.irqMaskedStatus).toBe(0);
    expect(pin.rawInterrupt).toBe(false);
    pin.writeIrqEnable(0b0001);
    expect(pin.irqEnableMask).toBe(0b0001);
    expect(pin.irqMaskedStatus).toBe(0b0001);
    expect(pin.rawInterrupt).toBe(true);
    pin.writeIrqEnable(0);
    pin.writeIrqForce(LEVEL_HIGH);
    expect(pin.irqForceMask).toBe(LEVEL_HIGH);
    expect(pin.irqMaskedStatus).toBe(LEVEL_HIGH);
  });

  it('INTE·INTF 값이 바뀔 때만 IRQ 13 라인을 다시 계산한다', () => {
    const rp2040 = new RP2040(new MockClock());
    const levels = irq13Levels(rp2040, 0);
    const pin = rp2040.gpio[3];
    // 리셋 직후 GPIO3의 LEVEL_LOW가 서 있다. INTE를 켜면 라인이 오르고 끄면 내려간다.
    pin.writeIrqEnable(0b0001);
    pin.writeIrqEnable(0b0001);
    expect(levels()).toEqual([true]);
    pin.writeIrqEnable(0);
    pin.writeIrqEnable(0);
    expect(levels()).toEqual([true, false]);
    pin.writeIrqForce(0b0001);
    pin.writeIrqForce(0b0001);
    expect(levels()).toEqual([true, false, true]);
  });

  it('리셋은 INTE·INTF를 지운다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    pin.writeIrqEnable(0b1111);
    pin.writeIrqForce(0b1111);
    pin.reset(0x56);
    expect(pin.irqEnableMask).toBe(0);
    expect(pin.irqForceMask).toBe(0);
  });

  const IRQOVER_SHIFT = 28;
  const IRQOVER_NORMAL = 0;
  const IRQOVER_INVERT = 1;
  const IRQOVER_LOW = 2;
  const IRQOVER_HIGH = 3;
  const STATUS_IRQTOPROC = 1 << 26;
  const STATUS_IRQFROMPAD = 1 << 24;

  // IRQOVER는 CTRL의 비트 29:28이다. 표 285의 IRQTOPROC은 IRQOVER 적용 뒤, IRQFROMPAD는 적용 전 값이다.
  function setIrqOver(pin: GPIOPin, mode: number) {
    pin.writeCtrl((pin.ctrl & ~(0x3 << IRQOVER_SHIFT)) | (mode << IRQOVER_SHIFT));
  }

  it('core0 IRQOVER는 INTS가 켜진 핀의 인터럽트 라인을 반전·강제한다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    // 리셋 직후 LEVEL_LOW가 켜져 있으므로 INTE의 비트 0이 INTS를 켠다.
    pin.writeIrqEnable(0b0001);
    const cases: [number, boolean][] = [
      [IRQOVER_NORMAL, true],
      [IRQOVER_INVERT, false],
      [IRQOVER_LOW, false],
      [IRQOVER_HIGH, true],
    ];
    for (const [mode, expected] of cases) {
      setIrqOver(pin, mode);
      expect(pin.irqValue).toBe(expected);
    }
  });

  it('core0 IRQOVER는 INTS가 꺼진 핀도 반전·강제한다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    const cases: [number, boolean][] = [
      [IRQOVER_NORMAL, false],
      [IRQOVER_INVERT, true],
      [IRQOVER_LOW, false],
      [IRQOVER_HIGH, true],
    ];
    for (const [mode, expected] of cases) {
      setIrqOver(pin, mode);
      expect(pin.irqValue).toBe(expected);
    }
  });

  it('STATUS의 IRQFROMPAD는 IRQOVER 전, IRQTOPROC은 IRQOVER 뒤 값이다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    pin.writeIrqEnable(0b0001);
    expect(pin.status & STATUS_IRQFROMPAD).toBe(STATUS_IRQFROMPAD);
    expect(pin.status & STATUS_IRQTOPROC).toBe(STATUS_IRQTOPROC);
    setIrqOver(pin, IRQOVER_INVERT);
    expect(pin.status & STATUS_IRQFROMPAD).toBe(STATUS_IRQFROMPAD);
    expect(pin.status & STATUS_IRQTOPROC).toBe(0);
  });

  // IRQOVER와 PROC1_INTE0를 쓴 뒤 core1 IRQ 13 라인의 마지막 레벨을 읽는다.
  function core1Irq13Level(mode: number, proc1Enable: number) {
    const rp2040 = new RP2040(new MockClock());
    const levels = irq13Levels(rp2040, 1);
    setIrqOver(rp2040.gpio[0], mode);
    rp2040.writeUint32(IO_BANK0_BASE + PROC1_INTE0, proc1Enable);
    return levels().at(-1);
  }

  it('core1 IRQ 13 라인은 PROC1 INTS에 IRQOVER를 적용한다', () => {
    // PROC1_INTE0의 비트 0은 GPIO0의 LEVEL_LOW다. 리셋 직후 켜져 있다.
    expect(core1Irq13Level(IRQOVER_NORMAL, 0b0001)).toBe(true);
    expect(core1Irq13Level(IRQOVER_INVERT, 0b0001)).toBe(false);
    expect(core1Irq13Level(IRQOVER_LOW, 0b0001)).toBe(false);
    expect(core1Irq13Level(IRQOVER_HIGH, 0b0001)).toBe(true);
  });

  it('core1 IRQ 13 라인은 INTS가 꺼진 핀도 IRQOVER로 반전·강제한다', () => {
    expect(core1Irq13Level(IRQOVER_NORMAL, 0)).toBe(false);
    expect(core1Irq13Level(IRQOVER_INVERT, 0)).toBe(true);
    expect(core1Irq13Level(IRQOVER_LOW, 0)).toBe(false);
    expect(core1Irq13Level(IRQOVER_HIGH, 0)).toBe(true);
  });

  it.each([0, 1] as const)(
    'CTRL을 써서 IRQOVER만 바꿔도 core%i IRQ 13 라인이 바로 바뀐다',
    (core) => {
      const rp2040 = new RP2040(new MockClock());
      const levels = irq13Levels(rp2040, core);
      setIrqOver(rp2040.gpio[3], IRQOVER_HIGH);
      expect(levels().at(-1)).toBe(true);
      setIrqOver(rp2040.gpio[3], IRQOVER_LOW);
      expect(levels().at(-1)).toBe(false);
    },
  );

  it('IRQOVER가 그대로인 CTRL 쓰기는 IRQ 13 라인을 다시 계산하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[3];
    const levels = irq13Levels(rp2040, 0);
    pin.writeCtrl(pin.ctrl);
    pin.writeCtrl((pin.ctrl & ~0x1f) | 5);
    expect(levels()).toEqual([]);
  });
});
