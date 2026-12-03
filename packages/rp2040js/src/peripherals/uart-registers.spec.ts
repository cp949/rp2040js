// RPUART의 레지스터 동작을 확인한다: LCR_H·IBRD·FBRD에서 계산하는 word length와 baud rate, 인터럽트 레지스터(UARTRIS·UARTIMSC·UARTIMIS·UARTICR)와 IRQ 라인, UARTCR.LBE 루프백.
import { describe, expect, it } from 'vitest';
import {
  UARTIBRD,
  UARTFBRD,
  OFFSET_UARTLCR_H,
  UARTCR,
  UARTEN,
  TXE,
  RXE,
} from '../../test-utils/uart-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { RPUART } from './uart.js';

describe('UART', () => {
  it('should correctly return wordLength based on UARTLCR_H value', () => {
    const rp2040 = new RP2040();
    const uart = new RPUART(rp2040, 'UART', 0, { rx: 0, tx: 0 });
    uart.writeUint32(OFFSET_UARTLCR_H, 0x70);
    expect(uart.wordLength).toEqual(8);
  });

  it('should correctly calculate the baud rate based on UARTIBRD, UARTFBRD values', () => {
    const rp2040 = new RP2040();
    const uart = new RPUART(rp2040, 'UART', 0, { rx: 0, tx: 0 });
    uart.writeUint32(UARTIBRD, 67); // Values taken from example in section 4.2.7.1. of the datasheet
    uart.writeUint32(UARTFBRD, 52);
    // PL011은 LCR_H를 쓸 때 분주기를 반영한다. pico-sdk는 더미 LCR_H 쓰기를 한다.
    uart.writeUint32(OFFSET_UARTLCR_H, 0);
    expect(uart.baudRate).toEqual(115207);
  });
});

// UARTRIS가 raw, UARTIMSC가 enable, UARTIMIS가 status다. UARTICR에 쓰면 raw를 지운다. force는 없다.
describe('RPUART: 인터럽트 레지스터와 IRQ 라인', () => {
  const UARTIMSC = 0x38;
  const UARTRIS = 0x3c;
  const UARTIMIS = 0x40;
  const UARTICR = 0x44;
  const RXINTR = 1 << 4;
  const ATOMIC_XOR = 0x1000;
  const ATOMIC_SET = 0x2000;
  const ATOMIC_CLEAR = 0x3000;
  const pending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.UART0));

  // 문자 하나를 받아 RXINTR가 켜진 UART0을 만든다.
  function receivedByte() {
    const rp2040 = new RP2040(new MockClock());
    const uart = rp2040.uart[0];
    uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
    uart.feedByte(0x41);
    expect(uart.readUint32(UARTRIS) & RXINTR).toBe(RXINTR);
    return { rp2040, uart };
  }

  it('UARTIMSC로 연 비트는 UARTIMIS에 나오고 IRQ_UART0을 pending으로 만든다', () => {
    const { rp2040, uart } = receivedByte();
    expect(uart.readUint32(UARTIMIS)).toBe(0);
    expect(pending(rp2040)).toBe(false);
    uart.writeUint32(UARTIMSC, RXINTR);
    expect(uart.readUint32(UARTIMIS)).toBe(RXINTR);
    expect(pending(rp2040)).toBe(true);
  });

  it('UARTIMSC는 11비트만 저장하고 XOR·SET·CLR 별칭은 현재 값에 적용된다', () => {
    const rp2040 = new RP2040(new MockClock());
    const uart = rp2040.uart[0];
    uart.writeUint32(UARTIMSC, 0xffff);
    expect(uart.readUint32(UARTIMSC)).toBe(0x7ff);
    uart.writeUint32(UARTIMSC, 0x0f);
    rp2040.writeUint32(0x40034000 + UARTIMSC + ATOMIC_CLEAR, 0x03);
    rp2040.writeUint32(0x40034000 + UARTIMSC + ATOMIC_SET, 0x30);
    rp2040.writeUint32(0x40034000 + UARTIMSC + ATOMIC_XOR, 0x0c);
    expect(uart.readUint32(UARTIMSC)).toBe(0x30);
  });

  it('UARTICR는 쓴 값의 1인 비트만 지우고 별칭에서도 같다', () => {
    const { rp2040, uart } = receivedByte();
    rp2040.writeUint32(0x40034000 + UARTICR + ATOMIC_XOR, 1 << 3);
    expect(uart.readUint32(UARTRIS) & RXINTR).toBe(RXINTR);
    rp2040.writeUint32(0x40034000 + UARTICR + ATOMIC_XOR, RXINTR);
    expect(uart.readUint32(UARTRIS) & RXINTR).toBe(0);
  });

  it('UARTRIS·UARTIMIS 쓰기는 값을 바꾸지 않고 리셋하면 UARTIMSC가 0이 되며 라인이 내려간다', () => {
    const { rp2040, uart } = receivedByte();
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.UART0) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    uart.writeUint32(UARTIMSC, RXINTR);
    expect(level).toBe(true);
    uart.writeUint32(UARTRIS, 0xffffffff);
    uart.writeUint32(UARTIMIS, 0xffffffff);
    expect(uart.readUint32(UARTRIS) & RXINTR).toBe(RXINTR);
    expect(uart.readUint32(UARTIMIS) & RXINTR).toBe(RXINTR);
    expect(level).toBe(true);
    uart.reset();
    expect(level).toBe(false);
    expect([UARTIMSC, UARTRIS].map((reg) => uart.readUint32(reg))).toEqual([0, 0]);
  });
});

// 데이터시트 §4.2.3.2(407쪽)는 UARTLCR이 30비트이고 UARTLCR_H, UARTIBRD, UARTFBRD 쓰기로 접근한다고 적는다.
// pico-sdk uart_set_baudrate()(414쪽)는 "PL011 needs a (dummy) LCR_H write to latch in the divisors"라고 적는다.
describe('RPUART: IBRD·FBRD는 LCR_H를 쓸 때 반영된다', () => {
  const UARTFR = 0x18;

  function createUart() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const uart = rp2040.uart[0];
    const rates: number[] = [];
    const sent: number[] = [];
    uart.onBaudRateChange = (rate) => rates.push(rate);
    uart.onByte = (value) => sent.push(value);
    return { clock, rp2040, uart, rates, sent };
  }

  it('IBRD·FBRD를 쓰면 읽기에는 바로 보이지만 LCR_H를 쓰기 전에는 보율이 바뀌지 않는다', () => {
    const { uart, rates } = createUart();
    uart.writeUint32(UARTIBRD, 67);
    uart.writeUint32(UARTFBRD, 52);
    expect(uart.readUint32(UARTIBRD)).toBe(67);
    expect(uart.readUint32(UARTFBRD)).toBe(52);
    expect(uart.baudDivider).toBe(0);
    expect(rates).toEqual([]);
  });

  it('LCR_H를 쓰면 분주기를 반영하고 보율 변경을 한 번 알린다', () => {
    const { uart, rates } = createUart();
    uart.writeUint32(UARTIBRD, 67);
    uart.writeUint32(UARTFBRD, 52);
    uart.writeUint32(OFFSET_UARTLCR_H, 0x60);
    expect(rates).toEqual([115207]);
    expect(uart.baudDivider).toBeCloseTo(67 + 52 / 64);
  });

  it('분주기가 그대로면 LCR_H를 다시 써도 보율 변경을 알리지 않는다', () => {
    const { uart, rates } = createUart();
    uart.writeUint32(UARTIBRD, 67);
    uart.writeUint32(UARTFBRD, 52);
    uart.writeUint32(OFFSET_UARTLCR_H, 0);
    uart.writeUint32(OFFSET_UARTLCR_H, 0x60);
    expect(rates).toEqual([115207]);
  });

  it('프레임 시간은 LCR_H로 반영한 분주기를 쓴다', () => {
    const { clock, uart, sent } = createUart();
    uart.writeUint32(UARTIBRD, 6250);
    uart.writeUint32(OFFSET_UARTLCR_H, 0x60);
    uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
    uart.writeUint32(UARTIBRD, 1); // LCR_H를 쓰기 전이라 프레임 시간이 바뀌지 않는다
    uart.writeUint32(0x0, 0x41);
    clock.advance(7_999);
    expect(sent).toEqual([]);
    clock.advance(2);
    expect(sent).toEqual([0x41]);
    expect(uart.readUint32(UARTFR) & (1 << 3)).toBe(0);
  });

  it('리셋하면 반영한 분주기도 0이 된다', () => {
    const { rp2040, uart } = createUart();
    uart.writeUint32(UARTIBRD, 67);
    uart.writeUint32(OFFSET_UARTLCR_H, 0);
    rp2040.reset();
    expect(uart.baudDivider).toBe(0);
  });
});

// §4.2.3.2.6(409쪽), 표 454 LBE(419쪽)
describe('RPUART: UARTCR.LBE 루프백', () => {
  const UARTDR = 0x00;
  const UARTFR = 0x18;
  const LBE = 1 << 7;
  const FR_RXFE = 1 << 4;

  function createUart(control = UARTEN | TXE | RXE | LBE, lcrh = 0x70) {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const uart = rp2040.uart[0];
    const sent: number[] = [];
    uart.onByte = (value) => sent.push(value);
    uart.writeUint32(OFFSET_UARTLCR_H, lcrh);
    uart.writeUint32(UARTCR, control);
    return { clock, uart, sent };
  }

  it('UARTCR 비트 7을 저장하고 읽는다', () => {
    const { uart } = createUart();
    expect(uart.readUint32(UARTCR)).toBe(UARTEN | TXE | RXE | LBE);
  });

  it('LBE=1이면 보낸 문자가 RX FIFO로 돌아오고 외부로 나가지 않는다', () => {
    const { uart, sent } = createUart();
    uart.writeUint32(UARTDR, 0x41);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(0);
    expect(uart.readUint32(UARTDR)).toBe(0x41);
    expect(sent).toEqual([]);
  });

  it('프레임 시간이 지난 뒤에 RX FIFO로 돌아온다', () => {
    const { clock, uart } = createUart();
    uart.writeUint32(UARTIBRD, 6250);
    uart.writeUint32(OFFSET_UARTLCR_H, 0x70);
    uart.writeUint32(UARTDR, 0x41);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(FR_RXFE);
    clock.advance(8_000);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(0);
    expect(uart.readUint32(UARTDR)).toBe(0x41);
  });

  it('받는 쪽은 단어 길이로 자른다', () => {
    const { uart } = createUart(UARTEN | TXE | RXE | LBE, 0x10); // WLEN=5
    uart.writeUint32(UARTDR, 0xff);
    expect(uart.readUint32(UARTDR)).toBe(0x1f);
  });

  it('LBE=0이면 외부로 나가고 돌아오지 않는다', () => {
    const { uart, sent } = createUart(UARTEN | TXE | RXE);
    uart.writeUint32(UARTDR, 0x41);
    expect(sent).toEqual([0x41]);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(FR_RXFE);
  });

  it('RXE가 꺼져 있으면 돌아온 문자를 받지 않는다', () => {
    const { uart, sent } = createUart(UARTEN | TXE | LBE);
    uart.writeUint32(UARTDR, 0x41);
    expect(sent).toEqual([]);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(FR_RXFE);
  });

  it('돌아온 문자가 RX 인터럽트를 켠다', () => {
    const { uart } = createUart(UARTEN | TXE | RXE | LBE, 0x60);
    uart.writeUint32(UARTDR, 0x41);
    expect(uart.readUint32(0x3c) & (1 << 4)).toBe(1 << 4);
  });
});
