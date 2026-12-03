// RESETS 블록 리셋을 RP2040 버스로 확인한다. 근거: 데이터시트 §2.14, 표 203(RESET)·205(RESET_DONE).
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { GPIOPinState } from '../gpio-pin.js';
import { RP2040 } from '../rp2040.js';
import { PIO_DEST_PINDIRS, PIO_DEST_PINS, pioSET } from '../utils/pio-assembler.js';

const RESETS_BASE = 0x4000c000;
const RESET = RESETS_BASE + 0x0;
const RESET_DONE = RESETS_BASE + 0x8;
// 원자적 별칭(§2.1.2). pico-sdk reset_block()은 SET, unreset_block()은 CLR로 쓴다.
const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;
const ALL_BLOCKS = 0x1ffffff;

const I2C0_IC_TAR = 0x40044004;
const I2C0_IC_ENABLE = 0x4004406c;
const I2C0_IC_DATA_CMD = 0x40044010;
const I2C0_IC_TXFLR = 0x40044074;

const IO_BANK0_GPIO0_CTRL = 0x40014004;
const PADS_BANK0_GPIO0 = 0x4001c004;

/** 펌웨어가 모든 블록의 리셋을 푼 칩을 만든다. 새 칩은 모든 블록이 리셋 상태다(표 203). */
function createReleasedChip(clock = new MockClock()) {
  const rp2040 = new RP2040(clock);
  rp2040.writeUint32(RESET | ATOMIC_CLEAR, ALL_BLOCKS);
  return rp2040;
}

/** pico-sdk reset_unreset_block_num_wait_blocking()처럼 블록을 리셋했다가 푼다. */
function resetBlock(rp2040: RP2040, bit: number) {
  rp2040.writeUint32(RESET | ATOMIC_SET, 1 << bit);
  rp2040.writeUint32(RESET | ATOMIC_CLEAR, 1 << bit);
}

describe('RPReset: RESET·RESET_DONE', () => {
  it('새 칩과 reset() 뒤의 RESET은 표 203 리셋값 0x1ffffff이고 RESET_DONE은 0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(RESET)).toBe(ALL_BLOCKS);
    expect(rp2040.readUint32(RESET_DONE)).toBe(0);
    rp2040.writeUint32(RESET, 0);
    rp2040.reset();
    expect(rp2040.readUint32(RESET)).toBe(ALL_BLOCKS);
    expect(rp2040.readUint32(RESET_DONE)).toBe(0);
  });

  it('RESET_DONE은 RESET이 0인 블록만 1이다', () => {
    const rp2040 = createReleasedChip();
    expect(rp2040.readUint32(RESET_DONE)).toBe(ALL_BLOCKS);
    rp2040.writeUint32(RESET, ALL_BLOCKS);
    expect(rp2040.readUint32(RESET_DONE)).toBe(0);
    rp2040.writeUint32(RESET | ATOMIC_CLEAR, 1 << 3); // I2C0만 리셋에서 푼다
    expect(rp2040.readUint32(RESET_DONE)).toBe(1 << 3);
  });

  it('RESET은 bit 24:0만 저장한다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(RESET, 0xffffffff);
    expect(rp2040.readUint32(RESET)).toBe(ALL_BLOCKS);
  });

  // bootrom B1은 flash 부팅에서 TIMER·IO_QSPI·PADS_QSPI만 리셋에서 푼다(실행 기록, test:bootrom-boot가 확인)
  it('bootFromFlash()는 bootrom처럼 TIMER·IO_QSPI·PADS_QSPI만 리셋에서 푼다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.bootFromFlash();
    const released = (1 << 21) | (1 << 9) | (1 << 6);
    expect(rp2040.readUint32(RESET)).toBe(ALL_BLOCKS & ~released);
    expect(rp2040.readUint32(RESET_DONE)).toBe(released);
  });
});

// 표 203 비트 순서. 비트가 0에서 1로 바뀌면 그 블록 레지스터가 리셋값으로 돌아간다.
describe('RPReset: 블록 리셋', () => {
  it.each([
    { block: 'ADC', bit: 0, address: 0x4004c010, value: 0x1234, reset: 0 }, // DIV
    { block: 'BUSCTRL', bit: 1, address: 0x4003000c, value: 0x5, reset: 0x1f }, // PERFSEL0
    { block: 'DMA', bit: 2, address: 0x50000000, value: 0x20001000, reset: 0 }, // CH0_READ_ADDR
    { block: 'I2C0', bit: 3, address: I2C0_IC_TAR, value: 0x42, reset: 0x55 }, // IC_TAR
    { block: 'I2C1', bit: 4, address: 0x40048004, value: 0x42, reset: 0x55 }, // IC_TAR
    { block: 'IO_BANK0', bit: 5, address: IO_BANK0_GPIO0_CTRL, value: 0x2, reset: 0x1f }, // GPIO0_CTRL
    { block: 'IO_QSPI', bit: 6, address: 0x4001800c, value: 0x300, reset: 0x1f }, // GPIO_QSPI_SS_CTRL(FUNCSEL 0x1f)
    { block: 'PADS_BANK0', bit: 8, address: 0x4001c000, value: 1, reset: 0 }, // VOLTAGE_SELECT
    // GPIO pad 레지스터는 PADS_BANK0 블록이다. IO_BANK0를 리셋해도 그대로다(표 345·346).
    { block: 'PADS_BANK0 GPIO0 pad', bit: 8, address: PADS_BANK0_GPIO0, value: 0x5a, reset: 0x56 },
    { block: 'PADS_QSPI', bit: 9, address: 0x40020000, value: 1, reset: 0 }, // VOLTAGE_SELECT
    { block: 'PIO0', bit: 10, address: 0x502000c8, value: 0x20000, reset: 0x10000 }, // SM0_CLKDIV
    { block: 'PIO1', bit: 11, address: 0x503000c8, value: 0x20000, reset: 0x10000 }, // SM0_CLKDIV
    { block: 'PLL_SYS', bit: 12, address: 0x40028008, value: 100, reset: 0 }, // FBDIV_INT
    { block: 'PLL_USB', bit: 13, address: 0x4002c008, value: 100, reset: 0 }, // FBDIV_INT
    { block: 'PWM', bit: 14, address: 0x40050010, value: 0x100, reset: 0xffff }, // CH0_TOP
    { block: 'RTC', bit: 15, address: 0x4005c000, value: 0x100, reset: 0 }, // CLKDIV_M1
    { block: 'SPI0', bit: 16, address: 0x4003c000, value: 0x7, reset: 0 }, // SSPCR0
    { block: 'SPI1', bit: 17, address: 0x40040000, value: 0x7, reset: 0 }, // SSPCR0
    { block: 'SYSCFG', bit: 18, address: 0x40004000, value: 0x1, reset: 0 }, // PROC0_NMI_MASK
    { block: 'TIMER', bit: 21, address: 0x40054010, value: 0x1000, reset: 0 }, // ALARM0
    { block: 'UART0', bit: 22, address: 0x40034024, value: 0x10, reset: 0 }, // UARTIBRD
    { block: 'UART1', bit: 23, address: 0x40038024, value: 0x10, reset: 0 }, // UARTIBRD
    { block: 'USBCTRL', bit: 24, address: 0x50110000, value: 0x5, reset: 0 }, // ADDR_ENDP
  ])(
    '$block 비트를 켜면 그 블록 레지스터가 리셋값으로 돌아간다',
    ({ bit, address, value, reset }) => {
      const rp2040 = createReleasedChip();
      rp2040.writeUint32(address, value);
      expect(rp2040.readUint32(address)).toBe(value);
      // 다른 블록을 모두 리셋해도 이 블록은 그대로다
      rp2040.writeUint32(RESET | ATOMIC_SET, ALL_BLOCKS & ~(1 << bit));
      expect(rp2040.readUint32(address)).toBe(value);
      rp2040.writeUint32(RESET | ATOMIC_SET, 1 << bit);
      expect(rp2040.readUint32(address)).toBe(reset);
      rp2040.writeUint32(RESET | ATOMIC_CLEAR, 1 << bit);
      expect(rp2040.readUint32(RESET_DONE) & (1 << bit)).toBe(1 << bit);
    },
  );

  it('IO_BANK0와 PADS_BANK0를 함께 리셋하면 GPIO CTRL과 pad가 모두 리셋값으로 돌아간다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(IO_BANK0_GPIO0_CTRL, 0x2);
    rp2040.writeUint32(PADS_BANK0_GPIO0, 0x5a);
    rp2040.writeUint32(RESET | ATOMIC_SET, (1 << 5) | (1 << 8));
    expect(rp2040.readUint32(IO_BANK0_GPIO0_CTRL)).toBe(0x1f);
    expect(rp2040.readUint32(PADS_BANK0_GPIO0)).toBe(0x56);
  });

  it('리셋 상태로 시작한 블록은 다시 1을 써도 리셋하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(I2C0_IC_TAR, 0x42); // 리셋 중 쓰기는 모델에서 반영된다(가정)
    rp2040.writeUint32(RESET | ATOMIC_SET, 1 << 3);
    expect(rp2040.readUint32(I2C0_IC_TAR)).toBe(0x42);
  });

  it('1에서 0으로 풀 때는 블록을 리셋하지 않는다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(RESET | ATOMIC_SET, 1 << 3);
    rp2040.writeUint32(I2C0_IC_TAR, 0x42); // 리셋 중 쓰기는 모델에서 반영된다(가정)
    rp2040.writeUint32(RESET | ATOMIC_CLEAR, 1 << 3);
    expect(rp2040.readUint32(I2C0_IC_TAR)).toBe(0x42);
  });

  it('XOR 별칭으로 켜면 리셋하고 다시 XOR로 끄면 리셋하지 않는다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(I2C0_IC_TAR, 0x42);
    rp2040.writeUint32(RESET | ATOMIC_XOR, 1 << 3);
    expect(rp2040.readUint32(I2C0_IC_TAR)).toBe(0x55);
    rp2040.writeUint32(I2C0_IC_TAR, 0x42);
    rp2040.writeUint32(RESET | ATOMIC_XOR, 1 << 3);
    expect(rp2040.readUint32(I2C0_IC_TAR)).toBe(0x42);
    expect(rp2040.readUint32(RESET_DONE) & (1 << 3)).toBe(1 << 3);
  });

  it('이미 1인 비트를 다시 써도 블록을 다시 리셋하지 않는다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(RESET | ATOMIC_SET, 1 << 3);
    rp2040.writeUint32(I2C0_IC_TAR, 0x42); // 리셋 중 쓰기는 모델에서 반영된다(가정)
    rp2040.writeUint32(RESET | ATOMIC_SET, 1 << 3);
    expect(rp2040.readUint32(I2C0_IC_TAR)).toBe(0x42);
  });

  // 이슈 #59 재현: IC_ENABLE=1에서 I2C0 블록을 리셋하면 꺼지고 뒤에 쓴 IC_DATA_CMD는 버려진다
  it('I2C0 블록 리셋은 IC_ENABLE을 0으로 돌려 뒤에 쓴 IC_DATA_CMD를 버리게 한다', () => {
    const rp2040 = createReleasedChip();
    rp2040.writeUint32(I2C0_IC_ENABLE, 1);
    resetBlock(rp2040, 3);
    expect(rp2040.readUint32(I2C0_IC_ENABLE)).toBe(0);
    rp2040.writeUint32(I2C0_IC_DATA_CMD, 0x11);
    expect(rp2040.readUint32(I2C0_IC_TXFLR)).toBe(0);
  });

  // IO_QSPI를 리셋하면 SS가 pull-up으로 high가 된다. flash는 CS가 올라가야 받던 WREN을 확정한다.
  it('IO_QSPI 블록 리셋은 SS를 올려 CS를 내린 채 받던 WREN을 확정한다', () => {
    const rp2040 = createReleasedChip();
    const SSI_BASE = 0x18000000;
    const IO_QSPI_SS_CTRL = 0x4001800c;
    const OUTOVER_LOW = 2 << 8;
    const OUTOVER_HIGH = 3 << 8;
    // bootrom처럼 8비트 프레임으로 SSI를 켜고 CS를 내린 채 바이트를 보낸다
    const send = (bytes: number[]) => {
      const response: number[] = [];
      for (const byte of bytes) {
        rp2040.writeUint32(SSI_BASE + 0x60, byte); // DR0
        rp2040.readUint32(SSI_BASE + 0x28); // SR
        response.push(rp2040.readUint32(SSI_BASE + 0x60));
      }
      return response;
    };
    rp2040.writeUint32(SSI_BASE + 0x08, 0); // SSIENR
    rp2040.writeUint32(SSI_BASE + 0x00, 7 << 16); // CTRLR0: 8비트
    rp2040.writeUint32(SSI_BASE + 0x08, 1);
    rp2040.writeUint32(IO_QSPI_SS_CTRL, OUTOVER_LOW);
    send([0x06]); // WREN
    rp2040.writeUint32(RESET | ATOMIC_SET, 1 << 6); // IO_QSPI
    expect(rp2040.ioQspi.ssPadHigh).toBe(true);
    rp2040.writeUint32(RESET | ATOMIC_CLEAR, 1 << 6);
    rp2040.writeUint32(IO_QSPI_SS_CTRL, OUTOVER_LOW);
    const status = send([0x05, 0])[1]; // RDSR1
    rp2040.writeUint32(IO_QSPI_SS_CTRL, OUTOVER_HIGH);
    expect(status & (1 << 1)).toBe(1 << 1); // WEL
  });
});

// 블록 리셋이 다른 블록과 외부 연결에 남기는 효과
describe('RPReset: 블록 리셋의 부작용', () => {
  // DREQ는 주변장치가 DMA에 내는 신호다. DMA를 리셋해도 비어 있는 PIO TX FIFO는 계속 요청한다.
  it('DMA만 리셋해도 PIO0 TX0 DREQ가 남아 그 DREQ를 기다리는 채널이 전송한다', () => {
    const clock = new MockClock();
    const rp2040 = createReleasedChip(clock);
    resetBlock(rp2040, 2);
    const PIO0_FLEVEL = 0x5020000c;
    rp2040.writeUint32(0x20000000, 0x12345678);
    rp2040.writeUint32(0x50000000, 0x20000000); // CH0_READ_ADDR
    rp2040.writeUint32(0x50000004, 0x50200010); // CH0_WRITE_ADDR: PIO0 TXF0
    rp2040.writeUint32(0x50000008, 1); // CH0_TRANS_COUNT
    // EN, DATA_SIZE 워드, CHAIN_TO 자기 자신(0), TREQ_SEL 0(DREQ_PIO0_TX0)
    rp2040.writeUint32(0x5000000c, 1 | (2 << 2));
    clock.advance(10);
    expect(rp2040.readUint32(PIO0_FLEVEL) & 0xf).toBe(1);
  });

  it('PIO0 블록 리셋은 PIO가 구동하던 핀의 바뀐 값을 GPIO 리스너에 알린다', () => {
    const rp2040 = createReleasedChip();
    const states: GPIOPinState[] = [];
    rp2040.gpio[0].addListener((state) => states.push(state));
    rp2040.writeUint32(IO_BANK0_GPIO0_CTRL, 6); // FUNCSEL PIO0
    rp2040.writeUint32(0x502000d8, pioSET(PIO_DEST_PINDIRS, 1)); // SM0_INSTR
    rp2040.writeUint32(0x502000d8, pioSET(PIO_DEST_PINS, 1));
    rp2040.pio[0].step();
    // 주입한 명령이 바꾼 핀은 바로 알린다. 방향을 출력으로 바꾼 순간은 low다.
    expect(states).toEqual([GPIOPinState.Low, GPIOPinState.High]);
    resetBlock(rp2040, 10);
    // 출력이 꺼지고 pad 리셋값의 pull-down이 남는다
    expect(states).toEqual([GPIOPinState.Low, GPIOPinState.High, GPIOPinState.InputPullDown]);
  });

  it('PWM 블록 리셋은 PWM 출력을 low로 돌리고 GPIO 리스너에 알린다', () => {
    const clock = new MockClock();
    const rp2040 = createReleasedChip(clock);
    const states: GPIOPinState[] = [];
    rp2040.gpio[0].addListener((state) => states.push(state));
    rp2040.writeUint32(IO_BANK0_GPIO0_CTRL, 4); // FUNCSEL PWM(채널 0A)
    rp2040.writeUint32(0x40050010, 10); // CH0_TOP
    rp2040.writeUint32(0x4005000c, 11); // CH0_CC: A가 TOP보다 커서 늘 high다
    rp2040.writeUint32(0x40050000, 1); // CH0_CSR.EN
    clock.advance(10);
    expect(rp2040.gpio[0].value).toBe(GPIOPinState.High);
    resetBlock(rp2040, 14);
    expect(rp2040.gpio[0].value).toBe(GPIOPinState.Low);
    expect(states.at(-1)).toBe(GPIOPinState.Low);
  });

  it('IO_BANK0 블록 리셋은 setInputValue()로 준 외부 입력을 유지한다', () => {
    const rp2040 = createReleasedChip();
    const SIO_GPIO_IN = 0xd0000004;
    rp2040.gpio[0].setInputValue(true);
    resetBlock(rp2040, 5);
    expect(rp2040.readUint32(SIO_GPIO_IN) & 1).toBe(1);
  });

  it('TIMER 블록 리셋은 예약한 알람을 취소해 리셋 뒤에 울리지 않는다', () => {
    const clock = new MockClock();
    const rp2040 = createReleasedChip(clock);
    const TIMER_BASE = 0x40054000;
    rp2040.writeUint32(TIMER_BASE + 0x38, 1); // INTE.ALARM_0
    rp2040.writeUint32(TIMER_BASE + 0x10, rp2040.readUint32(TIMER_BASE + 0x28) + 100); // ALARM0 = TIMERAWL + 100
    resetBlock(rp2040, 21);
    clock.advance(200);
    expect(rp2040.readUint32(TIMER_BASE + 0x34)).toBe(0); // INTR
  });

  // NVIC pending은 코어 상태라 남는다. 블록 리셋이 IRQ 라인을 내려야 ICPR이 pending을 지운다.
  it('TIMER 블록 리셋은 IRQ 라인을 내려 ICPR이 pending을 지울 수 있게 한다', () => {
    const rp2040 = createReleasedChip();
    const NVIC_ISPR = 0xe000e200;
    const NVIC_ICPR = 0xe000e280;
    rp2040.writeUint32(0x40054038, 1); // INTE.ALARM_0
    rp2040.writeUint32(0x4005403c, 1); // INTF.ALARM_0
    rp2040.writeUint32(NVIC_ICPR, 1);
    expect(rp2040.readUint32(NVIC_ISPR) & 1).toBe(1); // 라인이 high라 남는다
    resetBlock(rp2040, 21);
    rp2040.writeUint32(NVIC_ICPR, 1);
    expect(rp2040.readUint32(NVIC_ISPR) & 1).toBe(0);
  });

  it('UART0 블록 리셋은 보내던 프레임을 버리고 onByte 콜백은 유지한다', () => {
    const clock = new MockClock();
    const rp2040 = createReleasedChip(clock);
    const sent: number[] = [];
    rp2040.uart[0].onByte = (value) => sent.push(value);
    const configure = () => {
      rp2040.writeUint32(0x40034024, 6250); // UARTIBRD: 8N1 프레임 8000 µs
      rp2040.writeUint32(0x4003402c, 0x70); // UARTLCR_H: 8비트, FIFO
      rp2040.writeUint32(0x40034030, 0x301); // UARTCR: UARTEN, TXE, RXE
    };
    configure();
    rp2040.writeUint32(0x40034000, 0x41); // UARTDR
    resetBlock(rp2040, 22);
    clock.advance(10_000);
    expect(sent).toEqual([]);
    configure();
    rp2040.writeUint32(0x40034000, 0x42);
    clock.advance(10_000);
    expect(sent).toEqual([0x42]);
  });
});
