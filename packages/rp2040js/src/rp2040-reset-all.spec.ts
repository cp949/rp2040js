// RP2040.reset()이 QSPI·XIP 밖의 주변장치를 전원 인가 상태로 돌리는지 확인한다.
// 기대값은 새 칩(생성 직후)의 읽기 값이다. 새 칩도 생성자에서 reset()을 거치므로,
// 일부 레지스터는 데이터시트 리셋값을 리터럴로 함께 확인한다.
// 근거: 각 블록의 레지스터 표, §4.7.4(watchdog SCRATCH), §2.11.3(dormant).
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from './clock/mock-clock.js';
import { GPIOPinState } from './gpio-pin.js';
import { IRQ } from './irq.js';
import { DREQChannel } from './peripherals/dma.js';
import { RP2040 } from './rp2040.js';

const NVIC_ISPR = 0xe000e200;

/** 가상 시계를 직접 진행하는 칩을 만든다. */
function createRP2040() {
  return new RP2040(new MockClock());
}

// [블록, 주소, 쓸 값]. 쓴 값은 리셋값과 다르고 다른 블록에 부작용이 없는 값이다.
const REGISTERS: Array<[string, number, number]> = [
  ['CLOCKS CLK_REF_CTRL', 0x40008030, 0x2],
  ['CLOCKS CLK_SYS_DIV', 0x40008040, 0x200],
  ['PLL_SYS FBDIV_INT', 0x40028008, 100],
  ['PLL_USB FBDIV_INT', 0x4002c008, 64],
  ['XOSC CTRL', 0x40024000, (0xfab << 12) | 0xaa0],
  ['ROSC DIV', 0x40060010, 0xaa4],
  ['RESETS RESET', 0x4000c000, 0x1],
  ['PSM FRCE_ON', 0x40010000, 0x1],
  ['BUSCTRL PERFSEL0', 0x4003000c, 0x3],
  ['SYSCFG PROC0_NMI_MASK', 0x40004000, 0x1],
  ['IO_BANK0 GPIO0_CTRL', 0x40014004, 0x5],
  ['IO_BANK0 PROC0_INTE0', 0x40014100, 0x8],
  ['IO_BANK0 DORMANT_WAKE_INTE0', 0x40014160, 0x8],
  ['PADS_BANK0 VOLTAGE_SELECT', 0x4001c000, 0x1],
  ['PADS_BANK0 GPIO0', 0x4001c004, 0x5a],
  ['TIMER INTE', 0x40054038, 0x1],
  ['WATCHDOG SCRATCH0', 0x4005800c, 0x1234],
  ['RTC CLKDIV_M1', 0x4005c000, 0x100],
  ['RTC SETUP_0', 0x4005c004, 0x7e8010f],
  ['RTC IRQ_SETUP_0', 0x4005c010, 0x10000000],
  ['DMA CH0_READ_ADDR', 0x50000000, 0x20000000],
  ['DMA INTE0', 0x50000404, 0x1],
  ['DMA SNIFF_CTRL', 0x50000434, 0x1],
  ['PIO0 SM0_CLKDIV', 0x502000c8, 0x20000],
  ['PIO0 SM0_EXECCTRL', 0x502000cc, (0x1f << 12) | 0x80],
  ['PIO0 IRQ0_INTE', 0x5020012c, 0x1],
  ['USB SIE_CTRL', 0x5011004c, 1 << 16], // PULLUP_EN. START_TRANS는 SC라 저장되지 않는다
  ['USB INTE', 0x50110090, 0x1],
  ['SPI0 SSPCR0', 0x4003c000, 0x7],
  ['SPI0 SSPCPSR', 0x4003c010, 0x2],
  ['I2C0 IC_TAR', 0x40044004, 0x42],
  ['I2C0 IC_CON', 0x40044000, 0x63],
  ['ADC DIV', 0x4004c010, 0x100],
  ['ADC INTE', 0x4004c018, 0x1],
  ['PWM INTE', 0x400500a8, 0x1],
  ['PWM INTF', 0x400500ac, 0x1],
  ['SIO GPIO_OUT', 0xd0000010, 0x1],
  ['SIO GPIO_OE', 0xd0000020, 0x1],
];

// 대표 레지스터를 바꾼 뒤 reset()하면 새 칩과 같은 값으로 읽힌다.
describe('RP2040.reset(): 주변장치 레지스터', () => {
  it.each(REGISTERS)('%s: 리셋값으로 돌린다', (_name, address, value) => {
    const fresh = createRP2040();
    const rp2040 = createRP2040();
    rp2040.writeUint32(address, value);
    expect(rp2040.readUint32(address)).not.toBe(fresh.readUint32(address));
    rp2040.reset();
    expect(rp2040.readUint32(address)).toBe(fresh.readUint32(address));
  });

  // 상수를 구현에서 가져오지 않고 데이터시트 리셋값을 리터럴로 둔다. 구현의 리셋값이 바뀌면 실패한다.
  it.each([
    ['WATCHDOG CTRL(PAUSE_DBG0·DBG1·JTAG)', 0x40058000, 0x7000000, 0],
    ['BUSCTRL PERFSEL0', 0x4003000c, 0x1f, 0],
    ['PLL_SYS PWR', 0x40028004, 0x2d, 0],
    ['I2C0 IC_CON', 0x40044000, 0x65, 0x63],
    // 표 125: CHAIN_TO 리셋값은 채널과 관계없이 0이다
    ['DMA CH1_CTRL_TRIG(CHAIN_TO 0)', 0x5000004c, 0, 5 << 11],
    ['USB NAK_POLL(표 432)', 0x5011006c, 0x00100010, 0],
    ['SIO DIV_UDIVISOR(표 42)', 0xd0000064, 0, 7],
  ])('%s의 데이터시트 리셋값으로 돌아간다', (_name, address, resetValue, written) => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(address, written);
    rp2040.reset();
    expect(rp2040.readUint32(address)).toBe(resetValue);
  });

  // 표 47: DIV_CSR은 READY=1, DIRTY=0으로 시작한다. 나눗셈을 한 번 하면 DIRTY가 선다.
  it('SIO DIV_CSR을 READY만 선 리셋값으로 돌린다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0xd0000060, 10); // DIV_UDIVIDEND
    rp2040.writeUint32(0xd0000064, 3); // DIV_UDIVISOR
    expect(rp2040.readUint32(0xd0000078)).toBe(0x3);
    rp2040.reset();
    expect(rp2040.readUint32(0xd0000078)).toBe(0x1);
  });

  it('SIO spinlock을 모두 푼다', () => {
    const rp2040 = createRP2040();
    rp2040.readUint32(0xd0000100); // SPINLOCK0을 잡는다
    expect(rp2040.readUint32(0xd000005c)).toBe(1);
    rp2040.reset();
    expect(rp2040.readUint32(0xd000005c)).toBe(0);
  });

  it('PIO 명령 메모리와 상태 머신 레지스터를 지운다', () => {
    const rp2040 = createRP2040();
    const pio = rp2040.pio[0];
    rp2040.writeUint32(0x50200048, 0xe001); // INSTR_MEM0
    pio.machines[0].x = 5;
    rp2040.reset();
    expect(pio.instructions[0]).toBe(0);
    expect(pio.machines[0].x).toBe(0);
  });
});

// clk_sys는 리스너에 알린 뒤 생성 직후 값(125 MHz)으로 돌아간다. 칩 dormant도 풀린다.
describe('RP2040.reset(): 클록과 dormant', () => {
  it('clk_sys를 125 MHz로 돌리고 리스너에 알린다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x40024000, (0xfab << 12) | 0xaa0); // XOSC 켜기
    rp2040.writeUint32(0x40008030, 0x2); // CLK_REF_CTRL = XOSC
    expect(rp2040.clocks.frequency('sys')).toBe(12_000_000);
    const listener = vi.fn();
    rp2040.clocks.onChange('sys', listener);
    rp2040.reset();
    expect(rp2040.clocks.frequency('sys')).toBe(125_000_000);
    expect(listener).toHaveBeenCalledWith(125_000_000, 12_000_000);
  });

  it('칩 dormant를 푼다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x40060000 + 0x0c, 0x636f6d61); // ROSC DORMANT = coma
    expect(rp2040.core.dormant).toBe(true);
    rp2040.reset();
    expect(rp2040.core.dormant).toBe(false);
  });
});

// 리셋 전에 예약한 주변장치 알람은 리셋 뒤 실행되지 않는다.
describe('RP2040.reset(): 예약한 알람', () => {
  it('TIMER 알람은 취소되고 카운터는 0부터 다시 센다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    rp2040.writeUint32(0x40054038, 0x1); // INTE
    rp2040.writeUint32(0x40054010, 100); // ALARM0 = 100 µs
    clock.advance(50);
    rp2040.reset();
    expect(rp2040.readUint32(0x40054028)).toBe(0); // TIMERAWL
    rp2040.writeUint32(0x40054038, 0x1);
    clock.advance(100);
    expect(rp2040.readUint32(0x40054034) & 1).toBe(0); // INTR
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << IRQ.TIMER_0)).toBe(0);
  });

  it('켜 둔 watchdog은 리셋 뒤 만료하지 않는다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    const trigger = vi.fn();
    rp2040.watchdog.onWatchdogTrigger = trigger;
    rp2040.writeUint32(0x40058004, 1000); // LOAD
    rp2040.writeUint32(0x40058000, 1 << 30); // CTRL.ENABLE
    rp2040.reset();
    clock.advance(10_000);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('켜 둔 PIO 상태 머신은 리셋 뒤 진행하지 않는다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    const sm = rp2040.pio[0].machines[0];
    rp2040.writeUint32(0x50200048, 0x0040); // INSTR_MEM0: jmp x--, 0
    sm.x = 1000;
    rp2040.writeUint32(0x50200000, 1); // CTRL: SM0 켜기
    rp2040.reset();
    sm.x = 1000;
    clock.advance(10);
    expect(sm.x).toBe(1000);
  });

  it('RTC 알람은 리셋 뒤 울리지 않는다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    rp2040.writeUint32(0x4005c024, 1); // INTE
    rp2040.writeUint32(0x4005c00c, 1); // CTRL.RTC_ENABLE
    rp2040.writeUint32(0x4005c014, (1 << 28) | 1); // IRQ_SETUP_1: SEC_ENA, sec=1
    rp2040.writeUint32(0x4005c010, 1 << 28); // IRQ_SETUP_0: MATCH_ENA
    rp2040.reset();
    clock.advance(5_000_000);
    expect(rp2040.readUint32(0x4005c020)).toBe(0); // INTR
  });

  it('DMA 채널의 예약한 전송은 리셋 뒤 실행되지 않는다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    rp2040.writeUint32(0x20000000, 0x11223344);
    rp2040.writeUint32(0x50000000, 0x20000000); // CH0_READ_ADDR
    rp2040.writeUint32(0x50000004, 0x20000100); // CH0_WRITE_ADDR
    rp2040.writeUint32(0x50000008, 1); // CH0_TRANS_COUNT
    // EN, DATA_SIZE=32비트, TREQ_SEL=Permanent로 시작한다. 전송은 시계 알람으로 예약된다.
    rp2040.writeUint32(0x5000000c, 1 | (2 << 2) | (0x3f << 15));
    rp2040.reset();
    clock.advance(10);
    expect(rp2040.readUint32(0x20000100)).toBe(0);
  });
});

// 블록마다 시계 알람을 하나 예약한다. 리셋은 모두 취소하고, 리셋 뒤 다시 예약할 수 있어야 한다.
const ALARM_SOURCES: Array<[string, (rp2040: RP2040) => void]> = [
  ['TIMER ALARM0', (rp2040) => rp2040.writeUint32(0x40054010, 100)],
  [
    'WATCHDOG 카운터',
    (rp2040) => {
      rp2040.writeUint32(0x40058004, 1000); // LOAD
      rp2040.writeUint32(0x40058000, 1 << 30); // CTRL.ENABLE
    },
  ],
  [
    'RTC 알람',
    (rp2040) => {
      rp2040.writeUint32(0x4005c00c, 1); // CTRL.RTC_ENABLE
      rp2040.writeUint32(0x4005c014, (1 << 28) | 1); // IRQ_SETUP_1: SEC_ENA, sec=1
      rp2040.writeUint32(0x4005c010, 1 << 28); // IRQ_SETUP_0: MATCH_ENA
    },
  ],
  [
    'PIO0 상태 머신',
    (rp2040) => {
      rp2040.writeUint32(0x50200048, 0x0040); // INSTR_MEM0: jmp x--, 0
      rp2040.writeUint32(0x50200000, 1); // CTRL: SM0 켜기
    },
  ],
  [
    'PIO1 상태 머신',
    (rp2040) => {
      rp2040.writeUint32(0x50300048, 0x0040);
      rp2040.writeUint32(0x50300000, 1);
    },
  ],
  [
    'DMA 전송',
    (rp2040) => {
      rp2040.writeUint32(0x50000000, 0x20000000); // CH0_READ_ADDR
      rp2040.writeUint32(0x50000004, 0x20000100); // CH0_WRITE_ADDR
      rp2040.writeUint32(0x50000008, 1); // CH0_TRANS_COUNT
      rp2040.writeUint32(0x5000000c, 1 | (2 << 2) | (0x3f << 15)); // EN, 32비트, TREQ Permanent
    },
  ],
  ['PWM 카운터', (rp2040) => rp2040.writeUint32(0x40050000, 1)], // CH0_CSR.EN
  [
    'SysTick',
    (rp2040) => {
      rp2040.writeUint32(0xe000e014, 1000); // SYST_RVR
      rp2040.writeUint32(0xe000e010, 0x5); // SYST_CSR: ENABLE, CLKSOURCE
    },
  ],
  [
    'UART0 전송',
    (rp2040) => {
      rp2040.writeUint32(0x40034024, 1); // UARTIBRD
      rp2040.writeUint32(0x4003402c, 0x60); // UARTLCR_H: 8비트
      rp2040.writeUint32(0x40034030, 0x301); // UARTCR: UARTEN, TXE, RXE
      rp2040.writeUint32(0x40034000, 0x41); // UARTDR
    },
  ],
  ['ADC 연속 변환', (rp2040) => rp2040.writeUint32(0x4004c000, 0x9)], // CS: EN, START_MANY
  ['USB 버스 리셋', (rp2040) => rp2040.usbCtrl.resetDevice()],
  ['USB 엔드포인트 읽기', (rp2040) => rp2040.usbCtrl.endpointReadDone(1, new Uint8Array(4))],
];

describe('RP2040.reset(): 시계 알람 정리', () => {
  it.each(ALARM_SOURCES)('%s의 알람을 취소하고 리셋 뒤 다시 예약할 수 있다', (_name, arm) => {
    const rp2040 = createRP2040();
    rp2040.logger = { debug() {}, info() {}, warn() {}, error() {} };
    const clock = rp2040.clock as MockClock;
    expect(clock.hasAlarm).toBe(false);
    arm(rp2040);
    expect(clock.hasAlarm).toBe(true);
    rp2040.reset();
    expect(clock.hasAlarm).toBe(false);
    arm(rp2040);
    expect(clock.hasAlarm).toBe(true);
  });

  it('두 번 연달아 리셋해도 알람이 남지 않고 한 번 리셋한 칩과 같은 레지스터 값을 읽는다', () => {
    const once = createRP2040();
    const twice = createRP2040();
    for (const rp2040 of [once, twice]) {
      rp2040.logger = { debug() {}, info() {}, warn() {}, error() {} };
      for (const [, arm] of ALARM_SOURCES) {
        arm(rp2040);
      }
    }
    once.reset();
    twice.reset();
    twice.reset();
    expect((twice.clock as MockClock).hasAlarm).toBe(false);
    for (const [, address] of REGISTERS) {
      expect(twice.readUint32(address)).toBe(once.readUint32(address));
    }
  });
});

// IO_BANK0과 PADS_BANK0를 함께 돌려 리셋 도중 에지 인터럽트가 생기지 않는다.
describe('RP2040.reset(): GPIO', () => {
  it('pull-up을 켠 입력 핀을 리셋해도 에지 인터럽트가 남지 않고 리스너는 한 번 불린다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x4001c004, 0x5a); // GPIO0 pad: PUE=1, PDE=0
    rp2040.writeUint32(0x40014100, 0x4); // PROC0_INTE0: GPIO0 EDGE_LOW
    rp2040.writeUint32(0x400140f0, 0xf); // INTR0의 에지 비트를 지운다
    const listener = vi.fn();
    rp2040.gpio[0].addListener(listener);
    rp2040.reset();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(GPIOPinState.InputPullDown, GPIOPinState.InputPullUp);
    expect(rp2040.readUint32(0x400140f0) & 0xc).toBe(0); // INTR0 에지 비트
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << IRQ.IO_BANK0)).toBe(0);
  });
});

// 리셋 도중 리스너가 예외를 던져도 나머지 블록을 끝까지 리셋한다.
describe('RP2040.reset(): 리스너 예외', () => {
  it('클록 리스너가 예외를 던져도 코어까지 리셋하고 예외를 다시 던진다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x40024000, (0xfab << 12) | 0xaa0);
    rp2040.writeUint32(0x40008030, 0x2);
    rp2040.clocks.onChange('sys', () => {
      throw new Error('listener');
    });
    rp2040.writeUint32(0xe000ed08, 0x20000000); // VTOR
    expect(() => rp2040.reset()).toThrow('listener');
    expect(rp2040.readUint32(0xe000ed08)).toBe(0);
  });
});

// PWM wrap DREQ처럼 주변장치가 내리지 않는 DREQ도 리셋 뒤에는 내려가 있다.
describe('RP2040.reset(): DMA DREQ', () => {
  it('PWM wrap DREQ를 내려 리셋 뒤 PWM 페이싱 DMA가 바로 전송하지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.dreq.set(DREQChannel.DREQ_PWM_WRAP0, true);
    rp2040.reset();
    expect(rp2040.dreq.isHigh(DREQChannel.DREQ_PWM_WRAP0)).toBe(false);
  });
});

// watchdog 만료는 RP2040.reset()을 부르지만 SCRATCH와 REASON은 남는다(§4.7.4, REASON 표).
describe('RP2040.reset(): watchdog 리셋 경로', () => {
  it('기본 onWatchdogTrigger는 칩을 리셋하고 SCRATCH와 REASON을 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x4005800c, 0xb007c0d3); // SCRATCH0
    rp2040.writeUint32(0x4001c004, 0x5a); // 리셋 확인용 pad 값
    rp2040.writeUint32(0x40058000, 1 << 31); // CTRL.TRIGGER
    expect(rp2040.readUint32(0x4005800c)).toBe(0xb007c0d3);
    expect(rp2040.readUint32(0x40058008)).toBe(0x2); // REASON.FORCE
    expect(rp2040.readUint32(0x4001c004)).toBe(0x56);
  });

  it('SET 별칭으로 ENABLE이 켜진 CTRL에 TRIGGER를 써도 리셋은 한 번이고 CTRL은 리셋값이다', () => {
    const rp2040 = createRP2040();
    const clock = rp2040.clock as MockClock;
    const reset = vi.spyOn(rp2040, 'reset');
    rp2040.writeUint32(0x40058004, 1000); // LOAD
    rp2040.writeUint32(0x40058000, 1 << 30); // CTRL.ENABLE
    rp2040.writeUint32(0x40058000 + 0x2000, 1 << 31); // hw_set_bits(&ctrl, TRIGGER)
    clock.advance(10_000);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(rp2040.readUint32(0x40058008)).toBe(0x2); // REASON.FORCE
    expect(rp2040.readUint32(0x40058000)).toBe(0x7000000);
  });

  it('reset()을 직접 부르면 SCRATCH와 REASON도 지운다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x4005800c, 0x1234);
    rp2040.reset();
    expect(rp2040.readUint32(0x4005800c)).toBe(0);
    expect(rp2040.readUint32(0x40058008)).toBe(0);
  });
});
