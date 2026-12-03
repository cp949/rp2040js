// GPIO 입력 값 결정 순서(외부 구동 → 핀 자신의 출력 → pull → bus keeper)를 RP2040 버스로 확인한다.
// 근거: 데이터시트 §2.19.4(pull은 출력 드라이버가 꺼졌을 때 레벨을 정한다), §2.19.4.1(PUE·PDE 동시 설정은 bus keeper),
// §2.19.3(레벨·에지 인터럽트는 핀의 논리 값 기준), 표 346(PADS 비트).
// 대상: pull, bus keeper와 floating, 핀 자신의 출력, FUNCSEL별 출력 소스, pad 변경 뒤 재평가, pad OD 리스너.
// 경계: 인터럽트 라인 갱신, 핀 갱신 알림의 순서·횟수, 인터럽트 니블 계산은 gpio-pin-notify.spec.ts에 둔다.
// 칩 없이 모듈 경계에서 보는 pad 해석과 출력 소스 등록부는 gpio-pad.spec.ts, gpio-output-sources.spec.ts에 있다.
import { describe, expect, it, vi } from 'vitest';
import {
  IO_BANK0_BASE,
  RESETS_RESET,
  INTR0,
  SIO_GPIO_OUT,
  SIO_GPIO_OE,
  PIO0_CTRL,
  PIO0_SM0_INSTR,
  PAD_IE,
  PAD_PUE,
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
import { GPIOPinState } from './gpio-pin.js';
import { RP2040 } from './rp2040.js';
import { pioWAIT } from './utils/pio-assembler.js';

const RESETS_ALL_BLOCKS = 0x1ffffff;
const SIO_GPIO_IN = 0xd0000004;

const PAD_OD = 0x80;
const PAD_PDE = 0x04;
const PAD_NO_PULL = PAD_IE;
const PAD_PULL_DOWN = PAD_IE | PAD_PDE;
const PAD_KEEPER = PAD_IE | PAD_PUE | PAD_PDE;

function readIn(rp2040: RP2040, pin: number) {
  return !!(rp2040.readUint32(SIO_GPIO_IN) & (1 << pin));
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
