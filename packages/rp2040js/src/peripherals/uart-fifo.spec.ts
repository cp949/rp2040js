// TX FIFO, 프레임 전송, RX 오버런과 RX FIFO 상태, UARTCR.LBE 루프백을 확인한다.
// 경계: LBE 루프백은 레지스터 저장을 보는 시험이 일부 있지만 데이터 경로를 보는 시험이 대부분이라 이 파일에 둔다.
import { describe, expect, it } from 'vitest';
import {
  UARTIBRD,
  UARTFBRD,
  OFFSET_UARTLCR_H,
  UARTCR,
  UARTDMACR,
  UARTEN,
  TXE,
  RXE,
  RXDMAE,
  TXDMAE,
  UART0_DR,
  DMA_CH0_READ_ADDR,
  DMA_CH0_WRITE_ADDR,
  DMA_CH0_TRANS_COUNT,
  DMA_CH0_CTRL_TRIG,
  DMA_EN,
  DMA_INCR_READ,
  DMA_TREQ_SEL_SHIFT,
  DMA_BUSY,
  DEST_ADDR,
} from '../../test-utils/uart-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

describe('UART', () => {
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
