// RPUART의 수신 인터럽트를 확인한다: RXIFLSEL 기준의 RXINTR, 수신 시간 초과(RTINTR)와 인터럽트 구동 수신.
// UartRxTimeout 알람의 상태는 uart-rx-timeout.spec.ts가 따로 확인한다.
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

// 표 455 UARTIFLS(420쪽), §4.2.6.2 UARTRXINTR(412쪽)
describe('RPUART: RXINTR는 RXIFLSEL 기준을 따른다', () => {
  const UARTDR = 0x00;
  const UARTIFLS = 0x34;
  const UARTRIS = 0x3c;
  const UARTICR = 0x44;
  const RIS_RXINTR = 1 << 4;
  const LCRH_FEN_8N1 = 0x70;
  const LCRH_NOFIFO_8N1 = 0x60;

  function createUart(lcrh = LCRH_FEN_8N1) {
    const rp2040 = new RP2040(new MockClock());
    const uart = rp2040.uart[0];
    uart.writeUint32(OFFSET_UARTLCR_H, lcrh);
    uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
    return uart;
  }
  const rxint = (uart: RPUART) => uart.readUint32(UARTRIS) & RIS_RXINTR;

  it.each([
    [0, 4],
    [1, 8],
    [2, 16],
    [3, 24],
    [4, 28],
    [5, 28],
    [7, 28],
  ])('RXIFLSEL=%i이면 FIFO가 %i단 이상일 때 켜진다', (select, level) => {
    const uart = createUart();
    uart.writeUint32(UARTIFLS, select << 3);
    for (let i = 0; i < level - 1; i++) {
      uart.feedByte(i);
    }
    expect(rxint(uart)).toBe(0);
    uart.feedByte(0xff);
    expect(rxint(uart)).toBe(RIS_RXINTR);
  });

  it('리셋값(1/2)이면 15단까지는 켜지지 않는다', () => {
    const uart = createUart();
    for (let i = 0; i < 15; i++) {
      uart.feedByte(i);
    }
    expect(rxint(uart)).toBe(0);
  });

  it('FIFO를 읽어 기준보다 적어지면 꺼진다', () => {
    const uart = createUart();
    uart.writeUint32(UARTIFLS, 0); // 1/8: 4단
    for (let i = 0; i < 5; i++) {
      uart.feedByte(i);
    }
    uart.readUint32(UARTDR);
    expect(rxint(uart)).toBe(RIS_RXINTR); // 4단이 남아 기준 이상이다
    uart.readUint32(UARTDR);
    expect(rxint(uart)).toBe(0);
  });

  it('UARTICR로 지운 RXINTR는 FIFO가 기준을 다시 가로지를 때까지 꺼져 있다', () => {
    const uart = createUart();
    uart.writeUint32(UARTIFLS, 0);
    for (let i = 0; i < 4; i++) {
      uart.feedByte(i);
    }
    uart.writeUint32(UARTICR, RIS_RXINTR);
    expect(rxint(uart)).toBe(0);
    uart.feedByte(4);
    expect(rxint(uart)).toBe(0);
    for (let i = 0; i < 5; i++) {
      uart.readUint32(UARTDR);
    }
    for (let i = 0; i < 4; i++) {
      uart.feedByte(i);
    }
    expect(rxint(uart)).toBe(RIS_RXINTR);
  });

  it('UARTIFLS를 바꾸면 쌓인 문자 수로 다시 판정한다', () => {
    const uart = createUart();
    for (let i = 0; i < 8; i++) {
      uart.feedByte(i);
    }
    expect(rxint(uart)).toBe(0);
    uart.writeUint32(UARTIFLS, 1 << 3); // 1/4: 8단
    expect(rxint(uart)).toBe(RIS_RXINTR);
    uart.writeUint32(UARTIFLS, 2 << 3);
    expect(rxint(uart)).toBe(0);
  });

  it('FIFO를 끄면 문자 하나로 켜지고 한 번 읽으면 꺼진다', () => {
    const uart = createUart(LCRH_NOFIFO_8N1);
    uart.writeUint32(UARTIFLS, 4 << 3);
    uart.feedByte(0x41);
    expect(rxint(uart)).toBe(RIS_RXINTR);
    uart.readUint32(UARTDR);
    expect(rxint(uart)).toBe(0);
  });
});

// §4.2.6.4 UARTRTINTR(412쪽), 표 455 UARTIFLS(420쪽), 표 456~459의 RTIM·RTRIS·RTMIS·RTIC 비트 6(420~422쪽)
describe('RPUART: 수신 시간 초과(RTINTR)', () => {
  const UARTDR = 0x00;
  const UARTFR = 0x18;
  const UARTIFLS = 0x34;
  const UARTIMSC = 0x38;
  const UARTRIS = 0x3c;
  const UARTIMIS = 0x40;
  const UARTICR = 0x44;
  const RIS_RXINTR = 1 << 4;
  const RIS_RTINTR = 1 << 6;
  const LCRH_FEN_8N1 = 0x70;
  const LCRH_NOFIFO_8N1 = 0x60;
  const FR_RXFE = 1 << 4;
  // IBRD 6250이면 비트 하나가 800 µs다(clk_peri 125 MHz). 32비트 시간은 25600 µs다.
  const TIMEOUT_US = 25_600;
  const pending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.UART0));

  function createUart(lcrh = LCRH_FEN_8N1) {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const uart = rp2040.uart[0];
    uart.writeUint32(UARTIBRD, 6250);
    uart.writeUint32(UARTFBRD, 0);
    uart.writeUint32(OFFSET_UARTLCR_H, lcrh);
    uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
    uart.writeUint32(UARTIFLS, 0); // RXIFLSEL=0: 4문자
    return { clock, rp2040, uart };
  }
  const rtris = (uart: RPUART) => uart.readUint32(UARTRIS) & RIS_RTINTR;

  it('기준보다 적게 받으면 32비트 시간이 지난 뒤에 RTRIS가 켜지고 그 전에는 켜지지 않는다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    expect(uart.readUint32(UARTRIS) & RIS_RXINTR).toBe(0);
    clock.advance(TIMEOUT_US - 1);
    expect(rtris(uart)).toBe(0);
    clock.advance(1);
    expect(rtris(uart)).toBe(RIS_RTINTR);
  });

  it('RTIM을 켜면 RTRIS가 켜질 때 UARTIMIS와 IRQ_UART0이 올라간다', () => {
    const { clock, rp2040, uart } = createUart();
    uart.writeUint32(UARTIMSC, RIS_RTINTR);
    uart.feedByte(0x41);
    clock.advance(TIMEOUT_US - 1);
    expect(pending(rp2040)).toBe(false);
    clock.advance(1);
    expect(uart.readUint32(UARTIMIS)).toBe(RIS_RTINTR);
    expect(pending(rp2040)).toBe(true);
  });

  it('문자를 더 받으면 시간을 처음부터 다시 센다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    clock.advance(20_000);
    uart.feedByte(0x42);
    clock.advance(TIMEOUT_US - 1);
    expect(rtris(uart)).toBe(0);
    clock.advance(1);
    expect(rtris(uart)).toBe(RIS_RTINTR);
  });

  it('FIFO를 읽어도 시간을 다시 세지 않는다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    uart.feedByte(0x42);
    clock.advance(20_000);
    uart.readUint32(UARTDR); // 문자가 하나 남는다
    clock.advance(TIMEOUT_US - 20_000);
    expect(rtris(uart)).toBe(RIS_RTINTR);
  });

  it('FIFO를 모두 읽어 비우면 RTRIS가 내려간다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    uart.feedByte(0x42);
    clock.advance(TIMEOUT_US);
    expect(rtris(uart)).toBe(RIS_RTINTR);
    uart.readUint32(UARTDR);
    expect(rtris(uart)).toBe(RIS_RTINTR); // 하나가 남아 있다
    uart.readUint32(UARTDR);
    expect(rtris(uart)).toBe(0);
  });

  it('시간이 지나기 전에 FIFO를 비우면 RTRIS가 켜지지 않는다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    clock.advance(10_000);
    uart.readUint32(UARTDR);
    clock.advance(2 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
  });

  it('UARTICR의 RTIC로 내리면 다음 문자를 받을 때까지 다시 켜지지 않는다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    clock.advance(TIMEOUT_US);
    uart.writeUint32(UARTICR, RIS_RTINTR);
    expect(rtris(uart)).toBe(0);
    clock.advance(2 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
    uart.feedByte(0x42);
    clock.advance(TIMEOUT_US);
    expect(rtris(uart)).toBe(RIS_RTINTR);
  });

  it('FIFO가 비어 있으면 켜지지 않는다', () => {
    const { clock, uart } = createUart();
    clock.advance(2 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
    expect(uart.readUint32(UARTFR) & FR_RXFE).toBe(FR_RXFE);
  });

  it('FIFO를 끄면 문자마다 RXINTR가 오르고 읽지 않으면 32비트 시간 뒤에 RTRIS도 켜진다', () => {
    const { clock, uart } = createUart(LCRH_NOFIFO_8N1);
    uart.feedByte(0x41);
    expect(uart.readUint32(UARTRIS) & RIS_RXINTR).toBe(RIS_RXINTR);
    clock.advance(TIMEOUT_US - 1);
    expect(rtris(uart)).toBe(0);
    clock.advance(1);
    expect(rtris(uart)).toBe(RIS_RTINTR);
    uart.readUint32(UARTDR);
    expect(uart.readUint32(UARTRIS) & (RIS_RXINTR | RIS_RTINTR)).toBe(0);
  });

  it('LCR_H로 보율을 바꾸면 남은 시간이 새 보율을 따른다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    clock.advance(10_000);
    uart.writeUint32(UARTIBRD, 3125); // 비트 400 µs, 32비트 12800 µs
    uart.writeUint32(OFFSET_UARTLCR_H, LCRH_FEN_8N1);
    clock.advance(2_799);
    expect(rtris(uart)).toBe(0);
    clock.advance(1);
    expect(rtris(uart)).toBe(RIS_RTINTR);
  });

  it('분주기를 설정하지 않았으면 시간을 계산할 수 없어 켜지지 않는다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const uart = rp2040.uart[0];
    uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
    uart.feedByte(0x41);
    clock.advance(10 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
  });

  it('리셋하면 대기 중인 시간 초과가 취소된다', () => {
    const { clock, rp2040, uart } = createUart();
    uart.feedByte(0x41);
    rp2040.reset();
    clock.advance(10 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
  });

  it('FIFO 사용을 바꿔 FIFO가 비워지면 대기 중인 시간 초과가 취소된다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    uart.writeUint32(OFFSET_UARTLCR_H, LCRH_NOFIFO_8N1);
    clock.advance(10 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
  });

  it('UARTEN이 꺼져 있으면 켜지지 않는다', () => {
    const { clock, uart } = createUart();
    uart.feedByte(0x41);
    uart.writeUint32(UARTCR, TXE | RXE);
    clock.advance(2 * TIMEOUT_US);
    expect(rtris(uart)).toBe(0);
  });

  // pico-sdk uart_set_irq_enables(uart, true, ...)와 같이 RXIFLSEL=0, RXIM·RTIM을 켜고 IRQ 핸들러가 FIFO를 읽는다.
  describe('인터럽트 구동 수신', () => {
    const RXIM = 1 << 4;
    const RTIM = 1 << 6;

    it('4문자보다 적게 받아도 시간 초과 인터럽트로 핸들러가 모두 읽는다', () => {
      const { clock, rp2040, uart } = createUart();
      uart.writeUint32(UARTIMSC, RXIM | RTIM);
      const received: number[] = [];
      let handlerCalls = 0;
      // IRQ 핸들러: FIFO가 빌 때까지 읽는다. 인터럽트 소스는 읽어서 내린다.
      const handler = () => {
        handlerCalls++;
        while (!(uart.readUint32(UARTFR) & FR_RXFE)) {
          received.push(uart.readUint32(UARTDR) & 0xff);
        }
      };

      for (const byte of [0x68, 0x69, 0x21]) {
        uart.feedByte(byte);
        clock.advance(2_000);
      }
      expect(pending(rp2040)).toBe(false); // 3문자는 기준(4)보다 적다
      clock.advance(TIMEOUT_US - 2_000);
      expect(pending(rp2040)).toBe(true);
      expect(uart.readUint32(UARTIMIS)).toBe(RIS_RTINTR);

      handler();
      expect(received).toEqual([0x68, 0x69, 0x21]);
      expect(handlerCalls).toBe(1);
      expect(uart.readUint32(UARTIMIS)).toBe(0);

      // 이어서 4문자를 받으면 RXINTR가 먼저 오르고, 모두 읽으면 내려간다.
      for (const byte of [1, 2, 3, 4]) {
        uart.feedByte(byte);
      }
      expect(uart.readUint32(UARTIMIS)).toBe(RXIM);
      handler();
      expect(received.slice(3)).toEqual([1, 2, 3, 4]);
      expect(uart.readUint32(UARTIMIS)).toBe(0);
      clock.advance(2 * TIMEOUT_US);
      expect(uart.readUint32(UARTIMIS)).toBe(0);
    });
  });
});
