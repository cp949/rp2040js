import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';
import { RPUART } from './uart.js';

const UARTIBRD = 0x24;
const UARTFBRD = 0x28;
const OFFSET_UARTLCR_H = 0x2c;
const UARTCR = 0x30;
const UARTDMACR = 0x48;

// UARTCR·UARTDMACR 비트
const UARTEN = 1 << 0;
const TXE = 1 << 8;
const RXE = 1 << 9;
const RXDMAE = 1 << 0;
const TXDMAE = 1 << 1;
const DMAONERR = 1 << 2;

const UART0_DR = 0x40034000;
const DMA_CH0_READ_ADDR = 0x50000000;
const DMA_CH0_WRITE_ADDR = 0x50000004;
const DMA_CH0_TRANS_COUNT = 0x50000008;
const DMA_CH0_CTRL_TRIG = 0x5000000c;
const DMA_EN = 1 << 0;
const DMA_INCR_READ = 1 << 4;
const DMA_INCR_WRITE = 1 << 5;
const DMA_TREQ_SEL_SHIFT = 15;
const DMA_BUSY = 1 << 24;
const DEST_ADDR = 0x20001000;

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

  // UARTDMACR과 UART DREQ 계약을 고정한다(데이터시트 §4.2.5, §4.2.8 Table 460).
  // - RX DREQ는 UARTEN·RXDMAE와 RX FIFO 상태를 따른다.
  // - TX DREQ는 UARTEN·TXDMAE를 따른다.
  // MockClock은 advance()로만 진행하므로 DMA 전송 시점이 결정적이다.
  describe('UARTDMACR와 DMA 요청(DREQ)', () => {
    // UARTEN·TXE·RXE를 켜고 FIFO를 켠 UART0을 만든다. UARTDMACR은 0인 채로 둔다.
    // pico-sdk의 uart_init도 FIFO를 켠다. FEN=0이면 RX가 1칸이라 문자 여러 개를 쌓는 테스트가 성립하지 않는다.
    function createUart() {
      const rp2040 = new RP2040(new MockClock());
      const uart = rp2040.uart[0];
      uart.writeUint32(OFFSET_UARTLCR_H, 0x70);
      uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
      return { rp2040, uart };
    }

    it('UARTDMACR이 RXDMAE·TXDMAE·DMAONERR만 저장하고 읽힌다', () => {
      // 데이터시트 §4.2.8 Table 460: 비트 31:3은 예약이다.
      const { uart } = createUart();
      expect(uart.readUint32(UARTDMACR)).toEqual(0);
      uart.writeUint32(UARTDMACR, 0xffff_ffff);
      expect(uart.readUint32(UARTDMACR)).toEqual(RXDMAE | TXDMAE | DMAONERR);
    });

    it('RX DREQ는 RXDMAE가 켜져 있고 RX FIFO에 문자가 있을 때만 켜진다', () => {
      // 데이터시트 §4.2.5: UARTRXDMASREQ는 RX FIFO에 문자가 있고 RXDMAE가 1일 때 켜진다.
      const { rp2040, uart } = createUart();
      const { dreq } = rp2040;

      uart.feedByte(0x41);
      expect(dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBeFalsy();

      uart.writeUint32(UARTDMACR, RXDMAE);
      expect(dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);

      uart.readUint32(0); // UARTDR을 읽어 FIFO를 비운다.
      expect(dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);

      uart.feedByte(0x42);
      expect(dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);

      uart.writeUint32(UARTDMACR, 0);
      expect(dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);
    });

    it('FIFO에 문자가 둘 이상이면 마지막 문자를 읽을 때까지 RX DREQ가 유지된다', () => {
      const { rp2040, uart } = createUart();
      uart.writeUint32(UARTDMACR, RXDMAE);
      uart.feedByte(1);
      uart.feedByte(2);
      uart.readUint32(0);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);
      uart.readUint32(0);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);
    });

    it('UARTEN을 끄면 RX·TX DREQ가 모두 꺼진다', () => {
      // 데이터시트 §4.2.5: UART가 꺼지면 모든 요청 신호가 꺼진다.
      const { rp2040, uart } = createUart();
      uart.writeUint32(UARTDMACR, RXDMAE | TXDMAE);
      uart.feedByte(0x41);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(true);

      uart.writeUint32(UARTCR, TXE | RXE);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(false);
    });

    it('UARTEN을 켜면 이미 FIFO에 있는 문자의 RX DREQ가 켜진다', () => {
      const { rp2040, uart } = createUart();
      uart.writeUint32(UARTDMACR, RXDMAE);
      uart.feedByte(0x41);
      uart.writeUint32(UARTCR, TXE | RXE);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);
      uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);
    });

    it('TX DREQ는 TXDMAE가 켜져 있을 때만 켜진다', () => {
      // 데이터시트 §4.2.5: TXDMAE가 0이면 TX 요청 신호가 꺼진다. TX FIFO에는 빈 칸이 있다.
      const { rp2040, uart } = createUart();
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBeFalsy();
      uart.writeUint32(UARTDMACR, TXDMAE);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(true);
      uart.writeUint32(UARTDMACR, 0);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(false);
    });

    it('UART1은 UART1의 DREQ 번호를 쓴다', () => {
      const rp2040 = new RP2040(new MockClock());
      const uart = rp2040.uart[1];
      uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
      uart.writeUint32(UARTDMACR, RXDMAE | TXDMAE);
      uart.feedByte(0x41);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART1_RX)).toBe(true);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART1_TX)).toBe(true);
      expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBeFalsy();
    });

    it('DMA 채널이 문자가 도착하는 만큼 UARTDR에서 읽어 메모리에 쓴다', () => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      const uart = rp2040.uart[0];
      uart.writeUint32(OFFSET_UARTLCR_H, 0x70);
      uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
      uart.writeUint32(UARTDMACR, RXDMAE);

      rp2040.writeUint32(DMA_CH0_READ_ADDR, UART0_DR);
      rp2040.writeUint32(DMA_CH0_WRITE_ADDR, DEST_ADDR);
      rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 3);
      rp2040.writeUint32(
        DMA_CH0_CTRL_TRIG,
        DMA_EN | DMA_INCR_WRITE | (DREQChannel.DREQ_UART0_RX << DMA_TREQ_SEL_SHIFT),
      ); // 데이터 크기는 1바이트(0)

      clock.advance(1000);
      expect(rp2040.readUint32(DMA_CH0_CTRL_TRIG) & DMA_BUSY).toEqual(DMA_BUSY);
      expect(rp2040.readUint32(DMA_CH0_TRANS_COUNT)).toEqual(3);

      uart.feedByte(0x11);
      uart.feedByte(0x22);
      clock.advance(1000);
      expect(rp2040.readUint32(DMA_CH0_TRANS_COUNT)).toEqual(1);
      expect(rp2040.readUint8(DEST_ADDR)).toEqual(0x11);
      expect(rp2040.readUint8(DEST_ADDR + 1)).toEqual(0x22);
      expect(rp2040.readUint32(DMA_CH0_CTRL_TRIG) & DMA_BUSY).toEqual(DMA_BUSY);

      uart.feedByte(0x33);
      clock.advance(1000);
      expect(rp2040.readUint8(DEST_ADDR + 2)).toEqual(0x33);
      expect(rp2040.readUint32(DMA_CH0_CTRL_TRIG) & DMA_BUSY).toEqual(0);
    });
  });

  // TX FIFO·프레임 전송·RX 오버런 계약을 고정한다(데이터시트 §4.2.2.4, §4.2.2.5, §4.2.3.2.4, 표 447~449).
  // 분주기 IBRD=6250, FBRD=0이면 clk_peri 125 MHz에서 1250 baud다. 1비트가 800 µs라 프레임 시간이 정수 µs로 떨어진다.
  describe('FIFO와 프레임 전송', () => {
    const UARTDR = 0x00;
    const UARTRSR = 0x04;
    const UARTFR = 0x18;
    const UARTIFLS = 0x34;
    const UARTRIS = 0x3c;
    const UARTICR = 0x44;
    const UART0_BASE = 0x40034000;

    const FR_BUSY = 1 << 3;
    const FR_RXFE = 1 << 4;
    const FR_TXFF = 1 << 5;
    const FR_RXFF = 1 << 6;
    const FR_TXFE = 1 << 7;
    const RIS_RXINTR = 1 << 4;
    const RIS_TXINTR = 1 << 5;
    const RIS_OEINTR = 1 << 10;
    const RSR_OE = 1 << 3;
    const DR_OE = 1 << 11;

    // LCR_H 값. WLEN=0b11(8비트)은 0x60, WLEN=0b00(5비트)은 0x00이다.
    const LCRH_FEN_8N1 = 0x70; // 8비트, 패리티 없음, 정지 비트 1, FIFO 켬
    const LCRH_NOFIFO_8N1 = 0x60;
    const LCRH_FEN_5N1 = 0x10;
    const LCRH_FEN_8E2 = 0x70 | 0x02 | 0x08; // PEN, STP2

    const FRAME_8N1_US = 8000; // 10비트 x 800 µs

    // UARTEN·TXE·RXE를 켠 UART0과 전송된 바이트 기록을 만든다.
    function createUart(lcrh = LCRH_FEN_8N1) {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      const uart = rp2040.uart[0];
      const sent: number[] = [];
      uart.onByte = (value) => sent.push(value);
      uart.writeUint32(UARTIBRD, 6250);
      uart.writeUint32(UARTFBRD, 0);
      uart.writeUint32(OFFSET_UARTLCR_H, lcrh);
      uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
      return { clock, rp2040, uart, sent };
    }

    describe('TX 프레임 시간', () => {
      it('UARTDR에 쓴 바이트는 프레임 시간이 지난 뒤에 onByte로 나간다', () => {
        const { clock, uart, sent } = createUart();
        uart.writeUint32(UARTDR, 0x41);
        expect(sent).toEqual([]);
        clock.advance(7000);
        expect(sent).toEqual([]);
        clock.advance(1000);
        expect(sent).toEqual([0x41]);
      });

      it('프레임 시간은 LCR_H의 WLEN, PEN, STP2를 따른다', () => {
        // 시작 1 + 데이터 5 + 정지 1 = 7비트 = 5600 µs
        const short = createUart(LCRH_FEN_5N1);
        short.uart.writeUint32(UARTDR, 0x01);
        short.clock.advance(5000);
        expect(short.sent).toEqual([]);
        short.clock.advance(1000);
        expect(short.sent).toEqual([0x01]);

        // 시작 1 + 데이터 8 + 패리티 1 + 정지 2 = 12비트 = 9600 µs
        const long = createUart(LCRH_FEN_8E2);
        long.uart.writeUint32(UARTDR, 0x02);
        long.clock.advance(9000);
        expect(long.sent).toEqual([]);
        long.clock.advance(1000);
        expect(long.sent).toEqual([0x02]);
      });

      it('분주기를 설정하지 않았으면 바이트가 바로 나간다', () => {
        // IBRD=0은 데이터시트에서 유효하지 않다. 시간을 계산할 수 없으므로 지연 없이 내보낸다.
        const rp2040 = new RP2040(new MockClock());
        const uart = rp2040.uart[0];
        const sent: number[] = [];
        uart.onByte = (value) => sent.push(value);
        uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
        uart.writeUint32(UARTDR, 0x41);
        uart.writeUint32(UARTDR, 0x42);
        expect(sent).toEqual([0x41, 0x42]);
        expect(uart.readUint32(UARTFR) & (FR_BUSY | FR_TXFF)).toEqual(0);
      });

      it('UARTEN 또는 TXE가 꺼져 있으면 전송하지 않고, 켜면 FIFO에 남은 바이트가 나간다', () => {
        // 데이터시트 표 449 BUSY: UART가 꺼져 있어도 TX FIFO가 비어 있지 않으면 켜진다.
        for (const disabledCr of [TXE | RXE, UARTEN | RXE]) {
          const { clock, uart, sent } = createUart();
          uart.writeUint32(UARTCR, disabledCr);
          uart.writeUint32(UARTDR, 0x41);
          clock.advance(20000);
          expect(sent).toEqual([]);
          expect(uart.readUint32(UARTFR) & (FR_BUSY | FR_TXFE)).toEqual(FR_BUSY);

          uart.writeUint32(UARTCR, UARTEN | TXE | RXE);
          clock.advance(FRAME_8N1_US);
          expect(sent).toEqual([0x41]);
        }
      });
    });

    describe('TX FIFO와 UARTFR 플래그', () => {
      it('리셋 직후 UARTFR은 TXFE와 RXFE만 켜진다', () => {
        const { uart } = createUart();
        expect(uart.readUint32(UARTFR)).toEqual(FR_TXFE | FR_RXFE);
      });

      it('BUSY는 마지막 프레임의 정지 비트까지 켜져 있고 TXFE는 FIFO가 비면 켜진다', () => {
        const { clock, uart } = createUart();
        uart.writeUint32(UARTDR, 0x41); // 시프트 레지스터로 바로 들어간다.
        uart.writeUint32(UARTDR, 0x42); // FIFO에 남는다.
        expect(uart.readUint32(UARTFR) & (FR_BUSY | FR_TXFE)).toEqual(FR_BUSY);

        clock.advance(FRAME_8N1_US); // 0x41이 나가고 0x42가 시프트 레지스터로 옮겨진다.
        expect(uart.readUint32(UARTFR) & (FR_BUSY | FR_TXFE)).toEqual(FR_BUSY | FR_TXFE);

        clock.advance(FRAME_8N1_US);
        expect(uart.readUint32(UARTFR) & (FR_BUSY | FR_TXFE)).toEqual(FR_TXFE);
      });

      it('FIFO를 켜면 TX FIFO는 32단이고 가득 찬 뒤 쓴 바이트는 버려진다', () => {
        // 첫 바이트는 시프트 레지스터로 들어가므로 FIFO에는 32바이트가 더 들어간다.
        const { clock, uart, sent } = createUart();
        for (let i = 0; i < 32; i++) {
          uart.writeUint32(UARTDR, i);
          expect(uart.readUint32(UARTFR) & FR_TXFF).toEqual(0);
        }
        uart.writeUint32(UARTDR, 32);
        expect(uart.readUint32(UARTFR) & FR_TXFF).toEqual(FR_TXFF);
        uart.writeUint32(UARTDR, 0xee); // 버려진다.

        clock.advance(40 * FRAME_8N1_US);
        expect(sent).toEqual(Array.from({ length: 33 }, (_, i) => i));
        expect(uart.readUint32(UARTFR) & (FR_TXFF | FR_TXFE | FR_BUSY)).toEqual(FR_TXFE);
      });

      it('FIFO를 끄면 TX는 1바이트 holding register다', () => {
        const { clock, uart, sent } = createUart(LCRH_NOFIFO_8N1);
        uart.writeUint32(UARTDR, 1);
        expect(uart.readUint32(UARTFR) & FR_TXFF).toEqual(0);
        uart.writeUint32(UARTDR, 2);
        expect(uart.readUint32(UARTFR) & FR_TXFF).toEqual(FR_TXFF);
        uart.writeUint32(UARTDR, 3); // 버려진다.

        clock.advance(5 * FRAME_8N1_US);
        expect(sent).toEqual([1, 2]);
      });
    });

    describe('TX 인터럽트', () => {
      it('TXINTR는 TX FIFO가 절반(16단)을 넘으면 꺼지고 절반 이하로 내려오면 켜진다', () => {
        const { clock, uart } = createUart();
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);

        // 첫 바이트는 시프트 레지스터로 가므로 18번 쓰면 FIFO가 17단이다.
        for (let i = 0; i < 18; i++) {
          uart.writeUint32(UARTDR, i);
        }
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);

        clock.advance(FRAME_8N1_US); // FIFO가 16단이 된다.
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);

        uart.writeUint32(UARTDR, 18); // FIFO가 다시 17단이 된다.
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);

        clock.advance(FRAME_8N1_US);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
      });

      it('UARTICR로 지운 TXINTR는 FIFO가 기준을 다시 가로지를 때까지 꺼져 있다', () => {
        const { clock, rp2040, uart } = createUart();
        rp2040.writeUint32(UART0_BASE + UARTICR, RIS_TXINTR);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);

        uart.writeUint32(UARTDR, 1);
        clock.advance(FRAME_8N1_US);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);

        for (let i = 0; i < 18; i++) {
          uart.writeUint32(UARTDR, i);
        }
        clock.advance(FRAME_8N1_US);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
      });

      it('FIFO를 끄면 TXINTR는 holding register가 비어 있을 때 켜진다', () => {
        const { clock, uart } = createUart(LCRH_NOFIFO_8N1);
        uart.writeUint32(UARTDR, 1); // 시프트 레지스터로 들어가 holding register는 비어 있다.
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
        uart.writeUint32(UARTDR, 2);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);
        clock.advance(FRAME_8N1_US);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
      });

      it('리셋 뒤 TX FIFO가 기준을 넘지 않으면 TXINTR는 켜지지 않는다', () => {
        // 데이터시트 §4.2.6.3 Note: TXINTR는 기준을 가로지를 때 켜진다.
        // 데이터를 쓰기 전에 UART와 인터럽트를 켜면 인터럽트는 켜지지 않는다. 표 457 TXRIS 리셋값도 0이다.
        const { clock, uart } = createUart();
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);
        for (let i = 0; i < 3; i++) {
          uart.writeUint32(UARTDR, i);
        }
        clock.advance(4 * FRAME_8N1_US);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);
      });

      it('FIFO를 끄면 쓴 문자가 holding register를 떠날 때 TXINTR가 켜진다', () => {
        // 데이터시트 §4.2.6.3 Note: 쓴 데이터가 1칸 위치를 떠나 비어야 켜진다.
        const { uart } = createUart(LCRH_NOFIFO_8N1);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);
        uart.writeUint32(UARTDR, 1);
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
      });

      it('UARTIFLS의 TXIFLSEL이 TX 인터럽트 기준을 정한다', () => {
        // 데이터시트 표 455: 리셋값은 RXIFLSEL=0b010, TXIFLSEL=0b010이다. TXIFLSEL=0b000은 1/8(4단) 이하다.
        const { clock, uart } = createUart();
        expect(uart.readUint32(UARTIFLS)).toEqual(0x12);
        uart.writeUint32(UARTIFLS, 0x10);
        expect(uart.readUint32(UARTIFLS)).toEqual(0x10);

        // 첫 바이트는 시프트 레지스터로 가므로 6번 쓰면 FIFO가 5단이다.
        for (let i = 0; i < 6; i++) {
          uart.writeUint32(UARTDR, i);
        }
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(0);
        clock.advance(FRAME_8N1_US); // FIFO가 4단이 된다.
        expect(uart.readUint32(UARTRIS) & RIS_TXINTR).toEqual(RIS_TXINTR);
      });
    });

    describe('TX DMA', () => {
      it('TX DREQ는 TX FIFO가 가득 차면 꺼지고 빈 칸이 생기면 다시 켜진다', () => {
        // 데이터시트 §4.2.5: UARTTXDMASREQ는 TX FIFO에 빈 칸이 하나 이상 있을 때 켜진다.
        const { clock, rp2040, uart } = createUart();
        uart.writeUint32(UARTDMACR, TXDMAE);
        const tx = DREQChannel.DREQ_UART0_TX;
        expect(rp2040.dreq.isHigh(tx)).toBe(true);

        for (let i = 0; i < 33; i++) {
          uart.writeUint32(UARTDR, i);
        }
        expect(rp2040.dreq.isHigh(tx)).toBe(false);

        clock.advance(FRAME_8N1_US);
        expect(rp2040.dreq.isHigh(tx)).toBe(true);
      });

      it('DMA가 40바이트를 UARTDR로 보내도 유실 없이 순서대로 나간다', () => {
        const { clock, rp2040, uart, sent } = createUart();
        uart.writeUint32(UARTDMACR, TXDMAE);
        const source = Array.from({ length: 40 }, (_, i) => 0x30 + i);
        source.forEach((value, i) => rp2040.writeUint8(DEST_ADDR + i, value));

        rp2040.writeUint32(DMA_CH0_READ_ADDR, DEST_ADDR);
        rp2040.writeUint32(DMA_CH0_WRITE_ADDR, UART0_DR);
        rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 40);
        rp2040.writeUint32(
          DMA_CH0_CTRL_TRIG,
          DMA_EN | DMA_INCR_READ | (DREQChannel.DREQ_UART0_TX << DMA_TREQ_SEL_SHIFT),
        ); // 데이터 크기는 1바이트(0)

        clock.advance(50 * FRAME_8N1_US);
        expect(sent).toEqual(source);
        expect(rp2040.readUint32(DMA_CH0_CTRL_TRIG) & DMA_BUSY).toEqual(0);
      });
    });

    describe('RX FIFO와 오버런', () => {
      it('FIFO를 켜면 RX FIFO는 32단이고 RXFF가 켜진다', () => {
        const { uart } = createUart();
        for (let i = 0; i < 31; i++) {
          uart.feedByte(i);
        }
        expect(uart.readUint32(UARTFR) & FR_RXFF).toEqual(0);
        uart.feedByte(31);
        expect(uart.readUint32(UARTFR) & (FR_RXFF | FR_RXFE)).toEqual(FR_RXFF);
      });

      it('RX FIFO가 가득 차면 새 바이트를 버리고 UARTRSR.OE와 OEINTR를 켠다', () => {
        const { rp2040, uart } = createUart();
        for (let i = 0; i < 32; i++) {
          uart.feedByte(i);
        }
        expect(uart.readUint32(UARTRSR)).toEqual(0);
        expect(uart.readUint32(UARTRIS) & RIS_OEINTR).toEqual(0);

        uart.feedByte(0xee);
        expect(uart.readUint32(UARTRSR)).toEqual(RSR_OE);
        expect(uart.readUint32(UARTRIS) & RIS_OEINTR).toEqual(RIS_OEINTR);

        // FIFO 내용은 그대로이고 새 바이트는 들어가지 않았다.
        for (let i = 0; i < 32; i++) {
          expect(uart.readUint32(UARTDR) & 0xff).toEqual(i);
        }
        expect(uart.readUint32(UARTFR) & FR_RXFE).toEqual(FR_RXFE);

        // OE는 UARTECR 쓰기로, OEINTR는 UARTICR로 지운다.
        uart.writeUint32(UARTRSR, 0);
        expect(uart.readUint32(UARTRSR)).toEqual(0);
        rp2040.writeUint32(UART0_BASE + UARTICR, RIS_OEINTR);
        expect(uart.readUint32(UARTRIS) & RIS_OEINTR).toEqual(0);
      });

      it('UARTDR.OE는 FIFO에 자리가 난 뒤 처음 들어온 문자에 붙는다', () => {
        // 데이터시트 §4.2.3.2.4: 빈 칸이 생긴 뒤 다음 문자가 올 때 오버런 상태가 FIFO에 함께 복사되고 지워진다.
        const { uart } = createUart();
        for (let i = 0; i < 33; i++) {
          uart.feedByte(i);
        }
        expect(uart.readUint32(UARTDR)).toEqual(0); // 오버런 직전 문자에는 OE가 없다.
        uart.feedByte(0x99);
        for (let i = 1; i < 32; i++) {
          expect(uart.readUint32(UARTDR)).toEqual(i);
        }
        expect(uart.readUint32(UARTDR)).toEqual(DR_OE | 0x99);

        uart.feedByte(0xbb);
        expect(uart.readUint32(UARTDR)).toEqual(0xbb);
      });

      it('FIFO를 끄면 RX는 1바이트이고 두 번째 문자는 오버런이다', () => {
        const { uart } = createUart(LCRH_NOFIFO_8N1);
        uart.feedByte(0x41);
        expect(uart.readUint32(UARTFR) & FR_RXFF).toEqual(FR_RXFF);
        uart.feedByte(0x42);
        expect(uart.readUint32(UARTRSR)).toEqual(RSR_OE);
        expect(uart.readUint32(UARTDR)).toEqual(0x41);
        expect(uart.readUint32(UARTFR) & FR_RXFE).toEqual(FR_RXFE);
      });

      it('UARTEN 또는 RXE가 꺼져 있으면 feedByte는 문자를 받지 않는다', () => {
        for (const disabledCr of [TXE | RXE, UARTEN | TXE]) {
          const { uart } = createUart();
          uart.writeUint32(UARTCR, disabledCr);
          uart.feedByte(0x41);
          expect(uart.readUint32(UARTFR) & FR_RXFE).toEqual(FR_RXFE);
          expect(uart.readUint32(UARTRIS) & RIS_RXINTR).toEqual(0);
        }
      });
    });

    describe('리셋', () => {
      it('RP2040.reset()이 UART 레지스터, FIFO, 전송 중인 프레임, DREQ를 초기화한다', () => {
        const { clock, rp2040, uart, sent } = createUart();
        uart.writeUint32(UARTDMACR, RXDMAE | TXDMAE);
        uart.writeUint32(UARTIFLS, 0);
        uart.feedByte(0x41);
        uart.writeUint32(UARTDR, 0x42);
        uart.writeUint32(UARTDR, 0x43);
        expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(true);
        expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(true);

        rp2040.reset();

        expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_RX)).toBe(false);
        expect(rp2040.dreq.isHigh(DREQChannel.DREQ_UART0_TX)).toBe(false);
        expect(uart.readUint32(UARTCR)).toEqual(TXE | RXE);
        expect(uart.readUint32(UARTIBRD)).toEqual(0);
        expect(uart.readUint32(OFFSET_UARTLCR_H)).toEqual(0);
        expect(uart.readUint32(UARTDMACR)).toEqual(0);
        expect(uart.readUint32(UARTFR)).toEqual(FR_TXFE | FR_RXFE);
        expect(uart.readUint32(UARTRIS)).toEqual(0);
        expect(uart.readUint32(UARTIFLS)).toEqual(0x12);

        clock.advance(2 * FRAME_8N1_US);
        expect(sent).toEqual([]);
      });
    });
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
