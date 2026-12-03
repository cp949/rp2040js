// GPIO 입력 값 결정 순서(외부 구동 → 핀 자신의 출력 → pull → bus keeper)를 RP2040 버스로 확인한다.
// 근거: 데이터시트 §2.19.4(pull은 출력 드라이버가 꺼졌을 때 레벨을 정한다), §2.19.4.1(PUE·PDE 동시 설정은 bus keeper),
// §2.19.3(레벨·에지 인터럽트는 핀의 논리 값 기준), 표 346(PADS 비트).
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from './clock/mock-clock.js';
import { GPIOPin, GPIOPinState } from './gpio-pin.js';
import { RP2040 } from './rp2040.js';
import { PIO_DEST_PINDIRS, PIO_DEST_PINS, pioSET, pioWAIT } from './utils/pio-assembler.js';

const PADS_BANK0_GPIO0 = 0x4001c004;
const IO_BANK0_BASE = 0x40014000;
const RESETS_RESET = 0x4000c000;
const RESETS_ALL_BLOCKS = 0x1ffffff;
const INTR0 = IO_BANK0_BASE + 0xf0;
const PROC1_INTE0 = 0x130;
const SIO_GPIO_IN = 0xd0000004;
const SIO_GPIO_OUT = 0xd0000010;
const SIO_GPIO_OE = 0xd0000020;
const PIO0_CTRL = 0x50200000;
const PIO0_SM0_INSTR = 0x502000d8;
const PIO1_SM0_INSTR = 0x503000d8;

// 표 346: PDE=bit 2, PUE=bit 3, IE=bit 6, OD=bit 7. 리셋값 0x56은 PDE가 켜져 있다.
const PAD_IE = 0x40;
const PAD_OD = 0x80;
const PAD_PDE = 0x04;
const PAD_PUE = 0x08;
const PAD_NO_PULL = PAD_IE;
const PAD_PULL_UP = PAD_IE | PAD_PUE;
const PAD_PULL_DOWN = PAD_IE | PAD_PDE;
const PAD_KEEPER = PAD_IE | PAD_PUE | PAD_PDE;

const FUNCSEL_PWM = 4;
const FUNCSEL_SIO = 5;
// FUNCSEL 6, 7은 구현의 상수를 import하지 않고 표 280의 번호를 그대로 둔다. 상수가 틀려도 이 테스트가 잡는다.
const FUNCSEL_PIO0 = 6;
const FUNCSEL_PIO1 = 7;

// 핀마다 4비트다. bit 0 LEVEL_LOW, bit 1 LEVEL_HIGH, bit 2 EDGE_LOW, bit 3 EDGE_HIGH(표 315).
const LEVEL_LOW = 1 << 0;
const LEVEL_HIGH = 1 << 1;
const EDGE_HIGH = 1 << 3;

function setPad(rp2040: RP2040, pin: number, value: number) {
  rp2040.writeUint32(PADS_BANK0_GPIO0 + pin * 4, value);
}

function setFunction(rp2040: RP2040, pin: number, funcsel: number) {
  rp2040.writeUint32(IO_BANK0_BASE + pin * 8 + 4, funcsel);
}

function readIn(rp2040: RP2040, pin: number) {
  return !!(rp2040.readUint32(SIO_GPIO_IN) & (1 << pin));
}

const IRQ_IO_BANK0 = 13;

// NVIC pending은 래치라 라인이 내려가도 남는다. 그래서 IRQ 13 라인 레벨은 NVIC의 setLine 호출로 본다.
// 호출 하나는 라인을 한 번 다시 계산했다는 뜻이다.
function irq13Levels(rp2040: RP2040, core: 0 | 1) {
  const setLine = vi.spyOn(rp2040.cores[core].nvic, 'setLine');
  return () => setLine.mock.calls.filter(([irq]) => irq === IRQ_IO_BANK0).map(([, value]) => value);
}

function readIntr(rp2040: RP2040, pin: number) {
  return (rp2040.readUint32(INTR0 + (pin >> 3) * 4) >>> ((pin & 7) * 4)) & 0xf;
}

// 핀이 SIO 출력으로 구동된다.
function driveFromSio(rp2040: RP2040, pin: number, high: boolean) {
  setFunction(rp2040, pin, FUNCSEL_SIO);
  rp2040.writeUint32(SIO_GPIO_OUT, high ? 1 << pin : 0);
  rp2040.writeUint32(SIO_GPIO_OE, 1 << pin);
}

describe('GPIO 입력: pull', () => {
  it('외부에서 구동하지 않고 PUE만 켠 핀은 high로 읽힌다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    expect(readIn(rp2040, 5)).toBe(true);
    expect(rp2040.gpio[5].inputValue).toBe(true);
  });

  it('리셋 직후 PDE 상태의 핀은 low로 읽히고 PUE로 바꾸면 high로 바뀐다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(readIn(rp2040, 5)).toBe(false);
    setPad(rp2040, 5, PAD_PULL_UP);
    expect(readIn(rp2040, 5)).toBe(true);
    setPad(rp2040, 5, PAD_PULL_DOWN);
    expect(readIn(rp2040, 5)).toBe(false);
  });

  it('풀업만 켠 핀의 STATUS INFROMPAD와 INTOPERI가 high다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    const status = rp2040.readUint32(IO_BANK0_BASE + 5 * 8);
    expect(status & (1 << 17)).toBeGreaterThan(0);
    expect(status & (1 << 19)).toBeGreaterThan(0);
  });

  // IE는 pad의 입력 버퍼를 끈다(그림 37). INOVER가 0이면 INTOPERI는 INFROMPAD와 같아야 한다(표 285).
  it('IE가 꺼진 핀은 pull이 high여도 입력, INFROMPAD, INTOPERI가 모두 0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PUE);
    expect(readIn(rp2040, 5)).toBe(false);
    const status = rp2040.readUint32(IO_BANK0_BASE + 5 * 8);
    expect(status & (1 << 17)).toBe(0);
    expect(status & (1 << 19)).toBe(0);
  });

  it('외부 구동 값은 pull보다 우선한다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    rp2040.gpio[5].setInputValue(false);
    expect(readIn(rp2040, 5)).toBe(false);
    setPad(rp2040, 5, PAD_PULL_DOWN);
    rp2040.gpio[5].setInputValue(true);
    expect(readIn(rp2040, 5)).toBe(true);
  });

  it('setInputValue(null)로 외부 구동을 풀면 pull 값으로 돌아간다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    rp2040.gpio[5].setInputValue(false);
    rp2040.gpio[5].setInputValue(null);
    expect(readIn(rp2040, 5)).toBe(true);
  });
});

describe('GPIO 입력: bus keeper와 floating', () => {
  it('PUE와 PDE를 함께 켜면 외부 구동이 풀린 뒤에도 직전 값을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_KEEPER);
    rp2040.gpio[5].setInputValue(true);
    rp2040.gpio[5].setInputValue(null);
    expect(readIn(rp2040, 5)).toBe(true);
    rp2040.gpio[5].setInputValue(false);
    rp2040.gpio[5].setInputValue(null);
    expect(readIn(rp2040, 5)).toBe(false);
  });

  it('high인 핀에 keeper를 켜면 값을 유지하고 풀다운으로 바뀌어도 low가 된다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    setPad(rp2040, 5, PAD_KEEPER);
    expect(readIn(rp2040, 5)).toBe(true);
    setPad(rp2040, 5, PAD_PULL_DOWN);
    expect(readIn(rp2040, 5)).toBe(false);
  });

  it('pull이 없는 핀은 외부 구동을 풀어도 직전 값을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_NO_PULL);
    rp2040.gpio[5].setInputValue(true);
    rp2040.gpio[5].setInputValue(null);
    expect(readIn(rp2040, 5)).toBe(true);
  });
});

describe('GPIO 입력: 핀 자신의 출력', () => {
  it('외부 구동이 없고 OE가 켜진 핀은 자기 출력 값을 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, true);
    expect(readIn(rp2040, 5)).toBe(true);
    rp2040.writeUint32(SIO_GPIO_OUT, 0);
    expect(readIn(rp2040, 5)).toBe(false);
  });

  it('출력 중인 핀에는 pull이 적용되지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    driveFromSio(rp2040, 5, false);
    expect(readIn(rp2040, 5)).toBe(false);
  });

  it('OE를 끄면 pull 값으로 돌아간다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    driveFromSio(rp2040, 5, false);
    rp2040.writeUint32(SIO_GPIO_OE, 0);
    expect(readIn(rp2040, 5)).toBe(true);
  });

  it('pad OD가 켜져 출력 드라이버가 꺼진 핀은 pull 값을 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    setPad(rp2040, 5, PAD_PULL_UP | PAD_OD);
    expect(readIn(rp2040, 5)).toBe(true);
  });

  it('외부 구동 값은 자기 출력보다 우선한다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    rp2040.gpio[5].setInputValue(true);
    expect(readIn(rp2040, 5)).toBe(true);
  });
});

// 핀이 FUNCSEL에 맞는 출력 소스만 읽는지 본다. 주변장치의 출력 enable·값 비트를 직접 세운다.
describe('GPIO 출력 소스 선택', () => {
  const PIN = 3;
  const PIN_BIT = 1 << PIN;

  function setAllSources(rp2040: RP2040, bits: number) {
    rp2040.pwm.gpioDirection = bits;
    rp2040.pwm.gpioValue = bits;
    rp2040.sio.gpioOutputEnable = bits;
    rp2040.sio.gpioValue = bits;
    rp2040.pio[0].pinDirections = bits;
    rp2040.pio[0].pinValues = bits;
    rp2040.pio[1].pinDirections = bits;
    rp2040.pio[1].pinValues = bits;
  }

  // 주변장치 하나만 GPIO3의 출력 enable·값 비트를 켠다. 나머지는 0으로 둔다.
  const raiseOnly: Record<number, (rp2040: RP2040) => void> = {
    [FUNCSEL_PWM]: (rp2040) => {
      rp2040.pwm.gpioDirection = PIN_BIT;
      rp2040.pwm.gpioValue = PIN_BIT;
    },
    [FUNCSEL_SIO]: (rp2040) => {
      rp2040.sio.gpioOutputEnable = PIN_BIT;
      rp2040.sio.gpioValue = PIN_BIT;
    },
    [FUNCSEL_PIO0]: (rp2040) => {
      rp2040.pio[0].pinDirections = PIN_BIT;
      rp2040.pio[0].pinValues = PIN_BIT;
    },
    [FUNCSEL_PIO1]: (rp2040) => {
      rp2040.pio[1].pinDirections = PIN_BIT;
      rp2040.pio[1].pinValues = PIN_BIT;
    },
  };

  it('FUNCSEL 4~7은 각각 PWM, SIO, PIO0, PIO1의 출력만 핀에 낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    const pin = rp2040.gpio[PIN];
    for (const raised of [FUNCSEL_PWM, FUNCSEL_SIO, FUNCSEL_PIO0, FUNCSEL_PIO1]) {
      setAllSources(rp2040, 0);
      raiseOnly[raised](rp2040);
      for (const funcsel of [FUNCSEL_PWM, FUNCSEL_SIO, FUNCSEL_PIO0, FUNCSEL_PIO1]) {
        setFunction(rp2040, PIN, funcsel);
        expect(pin.rawOutputEnable).toBe(funcsel === raised);
        expect(pin.rawOutputValue).toBe(funcsel === raised);
      }
    }
  });

  it('핀은 자기 번호의 비트만 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    // GPIO3 이외의 모든 비트를 켠다.
    setAllSources(rp2040, ~PIN_BIT);
    for (const funcsel of [FUNCSEL_PWM, FUNCSEL_SIO, FUNCSEL_PIO0, FUNCSEL_PIO1]) {
      setFunction(rp2040, PIN, funcsel);
      expect(rp2040.gpio[PIN].rawOutputEnable).toBe(false);
      expect(rp2040.gpio[PIN].rawOutputValue).toBe(false);
    }
  });

  it('출력 소스가 없는 FUNCSEL의 핀은 주변장치가 켜져 있어도 출력하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    setAllSources(rp2040, PIN_BIT);
    for (const funcsel of [0, 1, 2, 3, 8, 9, 31]) {
      setFunction(rp2040, PIN, funcsel);
      expect(rp2040.gpio[PIN].rawOutputEnable).toBe(false);
      expect(rp2040.gpio[PIN].rawOutputValue).toBe(false);
    }
  });

  it('칩 리셋과 모든 블록 리셋 뒤에도 출력 소스 등록이 남아 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    const expectAllSourcesConnected = () => {
      for (const raised of [FUNCSEL_PWM, FUNCSEL_SIO, FUNCSEL_PIO0, FUNCSEL_PIO1]) {
        setAllSources(rp2040, 0);
        raiseOnly[raised](rp2040);
        setFunction(rp2040, PIN, raised);
        expect(rp2040.gpio[PIN].rawOutputEnable).toBe(true);
        expect(rp2040.gpio[PIN].rawOutputValue).toBe(true);
      }
    };
    rp2040.reset();
    expectAllSourcesConnected();
    // RESET 비트를 모두 세웠다가 풀면 sio·pwm·pio가 블록 리셋된다.
    rp2040.writeUint32(RESETS_RESET, 0);
    rp2040.writeUint32(RESETS_RESET, RESETS_ALL_BLOCKS);
    rp2040.writeUint32(RESETS_RESET, 0);
    expectAllSourcesConnected();
  });

  it('QSPI 핀은 출력 소스를 읽지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    setAllSources(rp2040, 0x3f);
    for (const pin of rp2040.qspi) {
      expect(pin.rawOutputEnable).toBe(false);
      expect(pin.rawOutputValue).toBe(false);
    }
  });
});

describe('GPIO 입력: pad 변경 뒤 재평가', () => {
  it('풀업만 켠 핀은 LEVEL_HIGH와 EDGE_HIGH가 켜지고 LEVEL_LOW는 꺼진다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(readIntr(rp2040, 5)).toBe(LEVEL_LOW);
    setPad(rp2040, 5, PAD_PULL_UP);
    expect(readIntr(rp2040, 5)).toBe(EDGE_HIGH | LEVEL_HIGH);
  });

  it('pad 값을 같은 값으로 다시 써도 지운 에지가 되살아나지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    setPad(rp2040, 5, PAD_PULL_UP);
    // INTR의 EDGE_HIGH는 1을 써서 지운다(W1C).
    rp2040.writeUint32(INTR0, EDGE_HIGH << (5 * 4));
    expect(readIntr(rp2040, 5)).toBe(LEVEL_HIGH);
    setPad(rp2040, 5, PAD_PULL_UP);
    expect(readIntr(rp2040, 5)).toBe(LEVEL_HIGH);
  });

  it('출력이 바뀌면 외부 구동이 없는 핀의 에지가 켜진다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, false);
    rp2040.writeUint32(SIO_GPIO_OUT, 1 << 5);
    expect(readIntr(rp2040, 5)).toBe(EDGE_HIGH | LEVEL_HIGH);
  });

  it('pull이 바뀌면 PWM B 게이트를 다시 계산한다', () => {
    const rp2040 = new RP2040(new MockClock());
    // 채널 1의 B 핀은 GPIO3이다. CSR: EN=1, DIVMODE=1(B가 high일 때만 센다).
    setFunction(rp2040, 3, FUNCSEL_PWM);
    rp2040.writeUint32(0x40050000 + 0x14 * 1, 1 | (1 << 4));
    expect(rp2040.pwm.channels[1].timer.enable).toBe(false);
    setPad(rp2040, 3, PAD_PULL_UP);
    expect(rp2040.pwm.channels[1].timer.enable).toBe(true);
  });

  it('pull이 바뀌면 PIO WAIT GPIO가 풀린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(PIO0_CTRL, 1);
    // WAIT 1 GPIO 10: GPIO10이 high가 될 때까지 멈춘다.
    rp2040.writeUint32(PIO0_SM0_INSTR, pioWAIT(true, 0, 10));
    expect(rp2040.pio[0].machines[0].waiting).toBe(true);
    setPad(rp2040, 10, PAD_PULL_UP);
    expect(rp2040.pio[0].machines[0].waiting).toBe(false);
  });
});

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

describe('GPIO 핀 리스너: pad OD', () => {
  it('pad OD가 켜지면 출력 중이던 핀이 입력 상태로 바뀌었다고 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, true);
    const listener = vi.fn();
    rp2040.gpio[5].addListener(listener);
    setPad(rp2040, 5, PAD_PULL_UP | PAD_OD);
    expect(listener).toHaveBeenLastCalledWith(GPIOPinState.InputPullUp, GPIOPinState.High);
    expect(rp2040.gpio[5].value).toBe(GPIOPinState.InputPullUp);
  });

  it('pad OD를 다시 끄면 출력 상태로 돌아온다', () => {
    const rp2040 = new RP2040(new MockClock());
    driveFromSio(rp2040, 5, true);
    setPad(rp2040, 5, PAD_PULL_UP | PAD_OD);
    const listener = vi.fn();
    rp2040.gpio[5].addListener(listener);
    setPad(rp2040, 5, PAD_PULL_UP);
    expect(listener).toHaveBeenLastCalledWith(GPIOPinState.High, GPIOPinState.InputPullUp);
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
