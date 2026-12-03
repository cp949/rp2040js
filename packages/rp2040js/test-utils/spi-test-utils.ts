// spi 시험이 함께 쓰는 SPI0 레지스터 주소, 비트 마스크, DMA 채널 0 레지스터와 SPI0 구성·DREQ 읽기 도우미.
// 값은 RP2040 데이터시트 §4.4(SPI)의 레지스터 표 517~과 §2.5.7(DMA 채널 레지스터)을 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { MockClock } from '../src/clock/mock-clock.js';
import { DREQChannel } from '../src/peripherals/dma.js';
import { RP2040 } from '../src/rp2040.js';

export const SPI0_BASE = 0x4003c000;
export const SSPDR = SPI0_BASE + 0x008;
export const SSPRIS = SPI0_BASE + 0x018;
export const SSPCR1 = SPI0_BASE + 0x004;
export const SSE = 1 << 1;

// 원자적 별칭 오프셋(데이터시트 §2.1.2)
export const ATOMIC_SET = 0x2000;
export const ATOMIC_CLEAR = 0x3000;

export const SSPRORINTR = 1 << 0;

export const SSPCR0 = SPI0_BASE + 0x000;
export const DSS_8BIT = 7; // 데이터 크기 8비트
export const SSPDMACR = SPI0_BASE + 0x024;
export const TXDMAE = 1 << 1;
export const RXDMAE = 1 << 0;

// DMA 채널 0 레지스터(데이터시트 §2.5.7)
export const DMA_CH0_READ_ADDR = 0x50000000;
export const DMA_CH0_WRITE_ADDR = 0x50000004;
export const DMA_CH0_TRANS_COUNT = 0x50000008;
export const DMA_CH0_CTRL_TRIG = 0x5000000c;
export const DMA_EN = 1 << 0;
export const DMA_TREQ_SEL_SHIFT = 15;

/** SPI0의 TX·RX DREQ 상태를 읽는다. */
export function spiDREQ(rp2040: RP2040) {
  return {
    tx: rp2040.dreq.isHigh(DREQChannel.DREQ_SPI0_TX),
    rx: rp2040.dreq.isHigh(DREQChannel.DREQ_SPI0_RX),
  };
}

export const SSPSR = SPI0_BASE + 0x00c;

/** 보낸 값을 기록하고 바로 0을 받아 전송을 끝내는 SPI0을 만든다. `sent`에 보낸 값이 쌓인다. */
export function createRecorder() {
  const clock = new MockClock();
  const rp2040 = new RP2040(clock);
  const sent: number[] = [];
  rp2040.spi[0].onTransmit = (value) => {
    sent.push(value);
    rp2040.spi[0].completeTransmit(0);
  };
  rp2040.writeUint32(SSPCR0, DSS_8BIT);
  return { clock, rp2040, sent };
}

export const LBM = 1 << 0;
export const RNE = 1 << 2;
