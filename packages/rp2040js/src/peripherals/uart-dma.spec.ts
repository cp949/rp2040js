// UARTDMACR와 UART DREQ 계약을 확인한다: UARTDMACR 저장, RX·TX DREQ, DMA 채널을 거친 송수신.
// 경계: FIFO 상태를 DMA로 읽고 쓰는 동작 중 FIFO 시험과 함께 보는 것은 uart-fifo.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  OFFSET_UARTLCR_H,
  UARTCR,
  UARTDMACR,
  UARTEN,
  TXE,
  RXE,
  RXDMAE,
  TXDMAE,
  DMAONERR,
  UART0_DR,
  DMA_CH0_READ_ADDR,
  DMA_CH0_WRITE_ADDR,
  DMA_CH0_TRANS_COUNT,
  DMA_CH0_CTRL_TRIG,
  DMA_EN,
  DMA_INCR_WRITE,
  DMA_TREQ_SEL_SHIFT,
  DMA_BUSY,
  DEST_ADDR,
} from '../../test-utils/uart-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

describe('UART', () => {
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
});
