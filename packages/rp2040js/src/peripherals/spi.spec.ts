// SPI0 레지스터를 RP2040 버스로 확인한다. 공개 API만 쓰고 레지스터 주소는 데이터시트 표 517을 따른다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

const SPI0_BASE = 0x4003c000;
const SSPDR = SPI0_BASE + 0x008;
const SSPRIS = SPI0_BASE + 0x018;
const SSPICR = SPI0_BASE + 0x020;
const SSPCR1 = SPI0_BASE + 0x004;
const SSE = 1 << 1;

// 원자적 별칭 오프셋(데이터시트 §2.1.2). SPI는 버스 interposer가 읽기-수정-쓰기로 바꾸지만
// SSPICR의 읽기 값은 데이터시트에 없다. 아래 기대값은 쓴 값의 1인 비트만 지운다는 가정이다.
const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const RORIC = 1 << 0;
const RTIC = 1 << 1;
const SSPRORINTR = 1 << 0;

// 수신 FIFO(8칸)를 채운 뒤 하나 더 보내 SSPRORINTR(수신 오버런)를 켠다.
// 기본 onTransmit이 바로 완료하므로 SSPDR 쓰기마다 수신 FIFO에 값이 쌓인다.
function setupOverrun() {
  const rp2040 = new RP2040(new MockClock());
  rp2040.writeUint32(SSPCR1, SSE); // 꺼져 있으면 전송하지 않는다
  for (let i = 0; i < 9; i++) {
    rp2040.writeUint32(SSPDR, 0);
  }
  expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toEqual(SSPRORINTR);
  return rp2040;
}

// SSPRTINTR(수신 타임아웃)는 에뮬레이터가 켜지 않아 RTIC가 지우는 경로는 확인하지 못한다.
// SSPRORINTR로 쓰지 않은 비트가 남는지만 확인한다.
describe('RPSPI: SSPICR', () => {
  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
    { alias: 'CLR', bits: ATOMIC_CLEAR },
  ])('원자적 $alias 쓰기로 RTIC만 써도 SSPRORINTR는 지워지지 않는다', ({ bits }) => {
    const rp2040 = setupOverrun();
    rp2040.writeUint32(SSPICR | bits, RTIC);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toEqual(SSPRORINTR);
  });

  // CLR는 읽기 값이 0이면 지울 비트가 없어, 하드웨어 기대값이 없으므로 확인하지 않는다.
  it.each([
    { alias: 'SET', bits: ATOMIC_SET },
    { alias: 'XOR', bits: ATOMIC_XOR },
  ])('원자적 $alias 쓰기로 RORIC에 1을 쓰면 SSPRORINTR가 지워진다', ({ bits }) => {
    const rp2040 = setupOverrun();
    rp2040.writeUint32(SSPICR | bits, RORIC);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toEqual(0);
  });

  it('일반 쓰기는 RORIC에 1을 쓸 때만 SSPRORINTR를 지운다', () => {
    const rp2040 = setupOverrun();
    rp2040.writeUint32(SSPICR, RTIC);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toEqual(SSPRORINTR);
    rp2040.writeUint32(SSPICR, RORIC);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toEqual(0);
  });
});

// 리셋 직후 TX FIFO는 비어 있어 반 이하다. 그래서 TXRIS가 1이다(표 524 리셋값 0x8).
describe('RPSPI: 리셋 직후 SSPRIS', () => {
  const SSPIMSC = SPI0_BASE + 0x014;
  const SSPMIS = SPI0_BASE + 0x01c;
  const TXRIS = 1 << 3;
  const NVIC_ISPR = 0xe000e200;
  const SPI0_IRQ = IRQ.SPI0;

  it('생성 직후와 reset() 뒤 SSPRIS는 0x8이고 TX FIFO가 4칸을 넘으면 TXRIS가 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(SSPRIS)).toBe(TXRIS);
    // 전송을 멈춘다. SSE를 켜야 첫 쓰기 값이 전송 중으로 빠지고 나머지가 TX FIFO(8칸)에 남는다.
    rp2040.spi[0].onTransmit = () => {};
    rp2040.writeUint32(SSPCR1, SSE);
    for (let i = 0; i < 5; i++) {
      rp2040.writeUint32(SSPDR, i);
    }
    // 4칸은 반 이하라 TXRIS가 남고, 5칸이 되면 내려간다
    expect(rp2040.readUint32(SSPRIS) & TXRIS).toBe(TXRIS);
    rp2040.writeUint32(SSPDR, 5);
    expect(rp2040.readUint32(SSPRIS) & TXRIS).toBe(0);
    rp2040.reset();
    expect(rp2040.readUint32(SSPRIS)).toBe(TXRIS);
  });

  it('리셋 직후 SSPMIS는 0이고 TXIM을 켜면 TXMIS가 서고 SPI0_IRQ가 pending이 된다', () => {
    const rp2040 = new RP2040(new MockClock());
    // SSPIMSC 리셋값 0이 TXRIS를 가려 리셋 직후 IRQ 라인은 low다
    expect(rp2040.readUint32(SSPMIS)).toBe(0);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << SPI0_IRQ)).toBe(0);
    rp2040.writeUint32(SSPIMSC, TXRIS);
    expect(rp2040.readUint32(SSPMIS)).toBe(TXRIS);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << SPI0_IRQ)).toBe(1 << SPI0_IRQ);
  });
});

const SSPCR0 = SPI0_BASE + 0x000;
const DSS_8BIT = 7; // 데이터 크기 8비트
const SSPDMACR = SPI0_BASE + 0x024;
const TXDMAE = 1 << 1;
const RXDMAE = 1 << 0;

// DMA 채널 0 레지스터(데이터시트 §2.5.7)
const DMA_CH0_READ_ADDR = 0x50000000;
const DMA_CH0_WRITE_ADDR = 0x50000004;
const DMA_CH0_TRANS_COUNT = 0x50000008;
const DMA_CH0_CTRL_TRIG = 0x5000000c;
const DMA_EN = 1 << 0;
const DMA_INCR_READ = 1 << 4;
const DMA_INCR_WRITE = 1 << 5;
const DMA_CHAIN_TO_SHIFT = 11;
const DMA_TREQ_SEL_SHIFT = 15;
const DMA_CHANNEL_STRIDE = 0x40;

/** SPI0의 TX·RX DREQ 상태를 읽는다. */
function spiDREQ(rp2040: RP2040) {
  return {
    tx: rp2040.dreq.isHigh(DREQChannel.DREQ_SPI0_TX),
    rx: rp2040.dreq.isHigh(DREQChannel.DREQ_SPI0_RX),
  };
}

// §4.4.3.16: SSP가 꺼져 있거나 DMA enable 비트가 0이면 요청 신호를 모두 내린다.
describe('RPSPI: DMA 요청(DREQ)', () => {
  it('리셋 직후에는 TX FIFO가 비어 있어도 SSE·TXDMAE가 0이라 TX DREQ가 내려가 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
  });

  it('TXDMAE만 켜고 SSE가 0이면 TX DREQ가 서지 않고 SSE를 켜면 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPDMACR, TXDMAE);
    expect(spiDREQ(rp2040).tx).toBe(false);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(spiDREQ(rp2040).tx).toBe(true);
  });

  it('SSE만 켜고 SSPDMACR가 0이면 RX FIFO에 데이터가 있어도 DREQ가 서지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12); // 기본 onTransmit이 바로 완료해 RX FIFO에 1개
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
  });

  it('RXDMAE를 켜면 RX FIFO에 데이터가 있는 동안 RX DREQ가 서고 다 읽으면 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12);
    rp2040.writeUint32(SSPDMACR, RXDMAE);
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: true });
    rp2040.readUint32(SSPDR);
    expect(spiDREQ(rp2040).rx).toBe(false);
  });

  it('TX DREQ는 TX FIFO가 가득 차면 내려가고 빈칸이 생기면 다시 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    spi.onTransmit = () => {}; // 전송을 끝내지 않아 TX FIFO가 남는다
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDMACR, TXDMAE);
    // 첫 값은 전송 중으로 빠지고 나머지 8개가 TX FIFO 8칸을 채운다
    for (let i = 0; i < 9; i++) rp2040.writeUint32(SSPDR, i);
    expect(spiDREQ(rp2040).tx).toBe(false);
    spi.completeTransmit(0);
    expect(spiDREQ(rp2040).tx).toBe(true);
  });

  it('SSPDMACR에 0을 쓰거나 SSE를 끄면 서 있던 DREQ가 바로 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12);
    rp2040.writeUint32(SSPDMACR, TXDMAE | RXDMAE);
    expect(spiDREQ(rp2040)).toEqual({ tx: true, rx: true });
    rp2040.writeUint32(SSPDMACR, 0);
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
    rp2040.writeUint32(SSPDMACR, TXDMAE | RXDMAE);
    rp2040.writeUint32(SSPCR1, 0);
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
  });

  // 마지막으로 켜는 조건이 SSE든 TXDMAE든, 그 쓰기에서 TX DREQ가 서며 기다리던 채널이 깨어나야 한다
  it.each([
    { label: 'SSPDMACR.TXDMAE', first: SSPCR1, firstValue: SSE, last: SSPDMACR, lastValue: TXDMAE },
    { label: 'SSPCR1.SSE', first: SSPDMACR, firstValue: TXDMAE, last: SSPCR1, lastValue: SSE },
  ])(
    'DMA 채널을 먼저 켜도 $label 비트를 켜기 전에는 SSPDR로 전송하지 않는다',
    ({ first, firstValue, last, lastValue }) => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      const sent: number[] = [];
      rp2040.spi[0].onTransmit = (value) => {
        sent.push(value);
        rp2040.spi[0].completeTransmit(0);
      };
      rp2040.writeUint32(SSPCR0, DSS_8BIT);
      rp2040.writeUint32(first, firstValue);
      rp2040.writeUint8(0x20001000, 0x5a);
      // 채널 0: SRAM 1바이트를 SSPDR로, SPI0 TX DREQ로 페이싱
      rp2040.writeUint32(DMA_CH0_READ_ADDR, 0x20001000);
      rp2040.writeUint32(DMA_CH0_WRITE_ADDR, SSPDR);
      rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 1);
      rp2040.writeUint32(
        DMA_CH0_CTRL_TRIG,
        DMA_EN | (DREQChannel.DREQ_SPI0_TX << DMA_TREQ_SEL_SHIFT),
      );
      clock.advance(10);
      expect(sent).toEqual([]);
      rp2040.writeUint32(last, lastValue);
      clock.advance(10);
      expect(sent).toEqual([0x5a]);
    },
  );

  it('TXDMAE만 켜면 RX FIFO에 데이터가 있어도 RX DREQ는 서지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12); // RX FIFO 1개, TX FIFO 빔
    rp2040.writeUint32(SSPDMACR, TXDMAE);
    expect(spiDREQ(rp2040)).toEqual({ tx: true, rx: false });
  });

  it('RX FIFO가 가득 차도 RX DREQ는 서 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDMACR, RXDMAE);
    for (let i = 0; i < 8; i++) rp2040.writeUint32(SSPDR, i); // RX FIFO 8칸을 채운다
    expect(spiDREQ(rp2040).rx).toBe(true);
  });

  it('reset() 뒤 SSPDMACR는 0이고 서 있던 DREQ가 내려가며 SSE만 켜서는 다시 서지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12);
    rp2040.writeUint32(SSPDMACR, TXDMAE | RXDMAE);
    expect(spiDREQ(rp2040)).toEqual({ tx: true, rx: true });
    rp2040.reset();
    expect(rp2040.readUint32(SSPDMACR)).toBe(0);
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
    // SSPDMACR 리셋값 0이 TX DREQ를 막는다
    rp2040.writeUint32(SSPCR1, SSE);
    expect(spiDREQ(rp2040).tx).toBe(false);
  });

  it('SSPDMACR는 bit 1:0만 저장하고 예약 비트만 쓰면 DREQ가 서지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPDMACR, 0xffffffff);
    expect(rp2040.readUint32(SSPDMACR)).toBe(TXDMAE | RXDMAE);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x12); // RX FIFO 1개, TX FIFO 빔
    rp2040.writeUint32(SSPDMACR, 0xfffffffc);
    expect(rp2040.readUint32(SSPDMACR)).toBe(0);
    expect(spiDREQ(rp2040)).toEqual({ tx: false, rx: false });
  });
});

const SSPSR = SPI0_BASE + 0x00c;
const TFE = 1 << 0;
const BSY = 1 << 4;

// 보낸 값을 기록하고 바로 0을 받아 전송을 끝내는 SPI0을 만든다
function createRecorder() {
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

// 표 519 SSE: 0이면 SSP 동작이 꺼진다
describe('RPSPI: SSPCR1.SSE와 전송', () => {
  it('SSE=0이면 SSPDR에 쓴 값을 전송하지 않고 TX FIFO에 남긴다', () => {
    const { rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPDR, 0x11);
    expect(sent).toEqual([]);
    expect(rp2040.readUint32(SSPSR) & TFE).toBe(0);
    // 표 521: TX FIFO가 비어 있지 않으면 BSY다
    expect(rp2040.readUint32(SSPSR) & BSY).toBe(BSY);
  });

  it('SSE를 켜면 TX FIFO에 기다리던 값을 순서대로 전송한다', () => {
    const { rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x11, 0x22]);
    expect(rp2040.readUint32(SSPSR) & TFE).toBe(TFE);
  });

  it('전송 중 SSE를 끄면 진행 중 프레임만 끝내고 다음 값은 SSE를 다시 켤 때 보낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    const sent: number[] = [];
    spi.onTransmit = (value) => sent.push(value); // 전송 완료는 테스트가 부른다
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPCR1, 0);
    spi.completeTransmit(0xa5);
    expect(sent).toEqual([0x11]);
    expect(rp2040.readUint32(SSPDR)).toBe(0xa5);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x11, 0x22]);
  });

  it('SSE를 켜면 CPU가 미리 쓴 값 뒤에 TX DREQ로 깨어난 DMA 값이 이어진다', () => {
    const { clock, rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPDMACR, TXDMAE);
    rp2040.writeUint8(0x20001000, 0x5a);
    // 채널 0: SRAM 1바이트를 SSPDR로, SPI0 TX DREQ로 페이싱
    rp2040.writeUint32(DMA_CH0_READ_ADDR, 0x20001000);
    rp2040.writeUint32(DMA_CH0_WRITE_ADDR, SSPDR);
    rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 1);
    rp2040.writeUint32(
      DMA_CH0_CTRL_TRIG,
      DMA_EN | (DREQChannel.DREQ_SPI0_TX << DMA_TREQ_SEL_SHIFT),
    );
    clock.advance(10);
    expect(sent).toEqual([]);
    expect(spiDREQ(rp2040).tx).toBe(false);
    rp2040.writeUint32(SSPCR1, SSE);
    clock.advance(10);
    expect(sent).toEqual([0x11, 0x22, 0x5a]);
  });

  it('진행 중 프레임이 끝나기 전에는 SSE를 여러 번 껐다 켜도 다음 값을 보내지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    const sent: number[] = [];
    spi.onTransmit = (value) => sent.push(value); // 전송 완료는 테스트가 부른다
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPDR, 0x33);
    for (let i = 0; i < 2; i++) {
      rp2040.writeUint32(SSPCR1, 0);
      rp2040.writeUint32(SSPCR1, SSE);
    }
    expect(sent).toEqual([0x11]);
    spi.completeTransmit(0x01);
    expect(sent).toEqual([0x11, 0x22]);
    // 두 번째 프레임 중에 끄면 완료 뒤에도 다음 값은 SSE를 켤 때까지 기다린다
    rp2040.writeUint32(SSPCR1, 0);
    spi.completeTransmit(0x02);
    expect(sent).toEqual([0x11, 0x22]);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x11, 0x22, 0x33]);
    expect(rp2040.readUint32(SSPDR)).toBe(0x01);
    expect(rp2040.readUint32(SSPDR)).toBe(0x02);
  });

  it('SSE=0에서 TX FIFO가 8칸 차면 TNF가 0이 되고 더 쓴 값은 버려져 SSE를 켜면 앞의 8개만 보낸다', () => {
    const TNF = 1 << 1;
    const { rp2040, sent } = createRecorder();
    for (let i = 0; i < 9; i++) {
      rp2040.writeUint32(SSPDR, i);
    }
    expect(rp2040.readUint32(SSPSR) & (TNF | TFE | BSY)).toBe(BSY);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(rp2040.readUint32(SSPSR) & (TNF | TFE | BSY)).toBe(TNF | TFE);
  });

  it('SSE=0에서도 TXRIS와 IRQ 라인은 TX FIFO 수준을 따르고 SSE를 켜 FIFO가 줄면 다시 선다', () => {
    const SSPIMSC = SPI0_BASE + 0x014;
    const TXRIS = 1 << 3;
    const NVIC_ISPR = 0xe000e200;
    const NVIC_ICPR = 0xe000e280;
    const SPI0_IRQ = 1 << IRQ.SPI0;
    const rp2040 = new RP2040(new MockClock());
    // NVIC pending은 래치다. ICPR로 지운 뒤에도 pending이면 라인이 high다.
    const irqLineHigh = () => {
      rp2040.writeUint32(NVIC_ICPR, SPI0_IRQ);
      return (rp2040.readUint32(NVIC_ISPR) & SPI0_IRQ) !== 0;
    };
    rp2040.spi[0].onTransmit = () => {}; // 첫 프레임이 끝나지 않게 둔다
    rp2040.writeUint32(SSPIMSC, TXRIS);
    expect(irqLineHigh()).toBe(true);
    for (let i = 0; i < 5; i++) {
      rp2040.writeUint32(SSPDR, i);
    }
    // 5칸은 반을 넘는다
    expect(rp2040.readUint32(SSPRIS) & TXRIS).toBe(0);
    expect(irqLineHigh()).toBe(false);
    // 하나가 전송으로 빠져 4칸이 남는다
    rp2040.writeUint32(SSPCR1, SSE);
    expect(rp2040.readUint32(SSPRIS) & TXRIS).toBe(TXRIS);
    expect(irqLineHigh()).toBe(true);
  });

  it('SSPCR1에 SSE만 빼고 모든 비트를 써도 전송하지 않는다', () => {
    const { rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPCR1, ~SSE >>> 0);
    rp2040.writeUint32(SSPDR, 0x11);
    expect(sent).toEqual([]);
  });
});

// 표 518·519·523: Reserved 비트는 저장하지 않는다
describe('RPSPI: 제어 레지스터 Reserved 비트', () => {
  it.each([
    { name: 'SSPCR0', address: SSPCR0, bits: 0xffff },
    { name: 'SSPCR1', address: SSPCR1, bits: 0xf },
    { name: 'SSPIMSC', address: SPI0_BASE + 0x014, bits: 0xf },
  ])(
    '$name 레지스터는 정의된 비트만 저장하고 Reserved 비트는 0으로 읽는다',
    ({ address, bits }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(address, 0xffffffff);
      expect(rp2040.readUint32(address)).toBe(bits);
    },
  );

  // 마지막 정의 비트와 바로 위 첫 Reserved 비트만 쓴다
  it.each([
    { name: 'SSPCR0', address: SSPCR0, lastBit: 15 },
    { name: 'SSPCR1', address: SSPCR1, lastBit: 3 },
    { name: 'SSPIMSC', address: SPI0_BASE + 0x014, lastBit: 3 },
  ])(
    '$name 레지스터는 마지막 정의 비트(bit $lastBit)를 저장하고 바로 위 Reserved 비트는 버린다',
    ({ address, lastBit }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(address, (0b11 << lastBit) >>> 0);
      expect(rp2040.readUint32(address)).toBe((1 << lastBit) >>> 0);
    },
  );
});

const MS = 1 << 2;
const DSS_16BIT = 15; // 데이터 크기 16비트

// 표 519 MS: 0이면 마스터다. SSE=0일 때만 바꿀 수 있다.
describe('RPSPI: SSPCR1.MS', () => {
  it('masterMode는 SSPCR1.MS를 읽고 DSS가 8비트여도 마스터를 돌려준다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    rp2040.writeUint32(SSPCR0, DSS_8BIT); // bit 2가 1이다
    expect(spi.masterMode).toBe(true);
    rp2040.writeUint32(SSPCR1, MS);
    expect(spi.masterMode).toBe(false);
  });

  it('SSE=1이면 MS 쓰기를 무시하고 SSE=0이면 반영한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPCR1, SSE | MS);
    expect(rp2040.readUint32(SSPCR1)).toBe(SSE);
    expect(rp2040.spi[0].masterMode).toBe(true);
    rp2040.writeUint32(SSPCR1, 0);
    rp2040.writeUint32(SSPCR1, MS);
    expect(rp2040.readUint32(SSPCR1)).toBe(MS);
  });

  it('SSE=0에서 SSE와 MS를 한 번에 쓰면 MS가 반영된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE | MS);
    expect(rp2040.readUint32(SSPCR1)).toBe(SSE | MS);
    expect(rp2040.spi[0].masterMode).toBe(false);
  });

  // pico-sdk 1.5.1 이상의 spi_set_slave 순서: SSE를 끄고, MS를 켜고, SSE를 다시 켠다
  it('원자적 별칭으로 SSE를 끈 뒤 MS를 켜면 슬레이브가 된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPCR1 | ATOMIC_SET, MS); // SSE=1이라 무시된다
    expect(rp2040.spi[0].masterMode).toBe(true);
    rp2040.writeUint32(SSPCR1 | ATOMIC_CLEAR, SSE);
    rp2040.writeUint32(SSPCR1 | ATOMIC_SET, MS);
    rp2040.writeUint32(SSPCR1 | ATOMIC_SET, SSE);
    expect(rp2040.readUint32(SSPCR1)).toBe(SSE | MS);
    expect(rp2040.spi[0].masterMode).toBe(false);
  });

  it('SSE를 끄는 쓰기에서 함께 쓴 MS도 무시한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE);
    // 쓰기 직전 SSE가 1이라 MS를 바꿀 수 없다(가정)
    rp2040.writeUint32(SSPCR1, MS);
    expect(rp2040.readUint32(SSPCR1)).toBe(0);
  });

  it('SSE=1이면 MS를 지우는 쓰기도 무시해 슬레이브로 남는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE | MS);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(rp2040.readUint32(SSPCR1)).toBe(SSE | MS);
    rp2040.writeUint32(SSPCR1 | ATOMIC_CLEAR, MS);
    expect(rp2040.readUint32(SSPCR1)).toBe(SSE | MS);
    expect(rp2040.spi[0].masterMode).toBe(false);
  });

  it('SSE와 MS를 함께 지우는 쓰기는 SSE만 끄고 MS는 남긴다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR1, SSE | MS);
    // 쓰기 직전 SSE가 1이라 MS를 바꿀 수 없다(가정)
    rp2040.writeUint32(SSPCR1, 0);
    expect(rp2040.readUint32(SSPCR1)).toBe(MS);
    rp2040.writeUint32(SSPCR1, 0);
    expect(rp2040.readUint32(SSPCR1)).toBe(0);
    expect(rp2040.spi[0].masterMode).toBe(true);
  });
});

// 표 520: DSS 크기 밖의 상위 비트는 전송 로직이 무시한다. TX FIFO는 16비트 값을 담는다(§4.4.3.3).
describe('RPSPI: SSPDR 데이터 크기', () => {
  it('SSE=0에서 미리 쓴 16비트 값은 나중에 DSS를 16비트로 설정해도 잘리지 않고 전송된다', () => {
    const { rp2040, sent } = createRecorder(); // DSS 8비트
    rp2040.writeUint32(SSPDR, 0x1234);
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x1234]);
  });

  it('전송 시점의 DSS로 상위 비트를 버린다', () => {
    const { rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    rp2040.writeUint32(SSPDR, 0x1234);
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x34]);
  });

  it('SSPDR 쓰기는 bit 15:0을 TX FIFO에 넣고 bit 31:16은 버린다', () => {
    const { rp2040, sent } = createRecorder(); // DSS 8비트
    rp2040.writeUint32(SSPDR, 0xabcd1234);
    expect(rp2040.spi[0].txFIFO.peek()).toBe(0x1234);
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    expect(sent).toEqual([0x1234]);
  });

  // DSS 경계: 3은 4비트, 15는 16비트다(표 518)
  it.each([
    { size: '4비트', dss: 3, expected: 0xf },
    { size: '16비트', dss: DSS_16BIT, expected: 0xffff },
  ])(
    'DSS $size: 모든 비트가 1인 값을 쓰면 DSS 크기의 하위 비트만 전송한다',
    ({ dss, expected }) => {
      const { rp2040, sent } = createRecorder();
      rp2040.writeUint32(SSPCR0, dss);
      rp2040.writeUint32(SSPCR1, SSE);
      rp2040.writeUint32(SSPDR, 0xffffffff);
      expect(sent).toEqual([expected]);
    },
  );

  it('SSE=1에서 진행 중 프레임 뒤에 기다리던 값은 그사이 바꾼 DSS로 잘린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    const sent: number[] = [];
    spi.onTransmit = (value) => sent.push(value); // 전송 완료는 테스트가 부른다
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x1111);
    rp2040.writeUint32(SSPDR, 0x2222);
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    spi.completeTransmit(0);
    expect(sent).toEqual([0x1111, 0x22]);
  });
});

// 표 520: 수신 로직은 값을 오른쪽 정렬한다. DSS 크기 밖의 상위 비트는 받지 않는다.
describe('RPSPI: 수신 값 데이터 크기', () => {
  it.each([
    { size: '4비트', dss: 3, received: 0xabcd, expected: 0xd },
    { size: '8비트', dss: DSS_8BIT, received: 0xabcd, expected: 0xcd },
    { size: '16비트', dss: DSS_16BIT, received: 0x1abcd, expected: 0xabcd },
  ])(
    'DSS $size: 외부 장치가 준 값에서 DSS 크기의 하위 비트만 SSPDR로 읽힌다',
    ({ dss, received, expected }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.spi[0].onTransmit = () => rp2040.spi[0].completeTransmit(received);
      rp2040.writeUint32(SSPCR0, dss);
      rp2040.writeUint32(SSPCR1, SSE);
      rp2040.writeUint32(SSPDR, 0);
      expect(rp2040.readUint32(SSPDR)).toBe(expected);
    },
  );

  it('RX FIFO에 들어간 값은 나중에 DSS를 넓혀도 다시 늘어나지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.spi[0].onTransmit = () => rp2040.spi[0].completeTransmit(0xabcd);
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0);
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    expect(rp2040.readUint32(SSPDR)).toBe(0xcd);
  });
});

const LBM = 1 << 0;
const SSPRIS_RXRIS = 1 << 2;
const RNE = 1 << 2;

// 표 519 LBM: 1이면 송신 시프터 출력이 수신 시프터 입력에 내부로 연결된다.
// 외부 장치(onTransmit)로 보내지 않는 것은 가정이다.
describe('RPSPI: SSPCR1.LBM 루프백', () => {
  it('LBM=1이면 보낸 값이 RX FIFO로 돌아오고 onTransmit을 부르지 않는다', () => {
    const { rp2040, sent } = createRecorder(); // DSS 8비트
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    rp2040.writeUint32(SSPDR, 0xa5);
    expect(sent).toEqual([]);
    expect(rp2040.readUint32(SSPDR)).toBe(0xa5);
  });

  it('루프백 값은 전송 시점의 DSS로 자른다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPCR0, DSS_16BIT);
    rp2040.writeUint32(SSPCR1, LBM); // SSE=0이라 기다린다
    rp2040.writeUint32(SSPDR, 0x1234);
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    expect(rp2040.readUint32(SSPDR)).toBe(0x34);
  });

  it('SSE=0이면 돌아오지 않고 SSE를 켜면 기다리던 값이 순서대로 돌아온다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPCR1, LBM);
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPDR, 0x33);
    expect(rp2040.readUint32(SSPSR) & RNE).toBe(0);
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    expect([0, 1, 2].map(() => rp2040.readUint32(SSPDR))).toEqual([0x11, 0x22, 0x33]);
  });

  it('RX FIFO 8칸을 넘으면 RORRIS가 서고 반 이상 차면 RXRIS가 선다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    for (let i = 0; i < 3; i++) rp2040.writeUint32(SSPDR, i);
    expect(rp2040.readUint32(SSPRIS) & SSPRIS_RXRIS).toBe(0);
    rp2040.writeUint32(SSPDR, 3);
    expect(rp2040.readUint32(SSPRIS) & SSPRIS_RXRIS).toBe(SSPRIS_RXRIS);
    for (let i = 4; i < 8; i++) rp2040.writeUint32(SSPDR, i);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toBe(0); // 8칸이 찼을 뿐이다
    rp2040.writeUint32(SSPDR, 8);
    expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toBe(SSPRORINTR);
  });

  it('RXIM을 켜면 루프백으로 RX FIFO가 반 이상 찰 때 SPI0_IRQ가 pending이 된다', () => {
    const SSPIMSC = SPI0_BASE + 0x014;
    const NVIC_ISPR = 0xe000e200;
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPIMSC, SSPRIS_RXRIS); // RXIM
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    for (let i = 0; i < 3; i++) rp2040.writeUint32(SSPDR, i);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << IRQ.SPI0)).toBe(0);
    rp2040.writeUint32(SSPDR, 3);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << IRQ.SPI0)).toBe(1 << IRQ.SPI0);
  });

  it('RXDMAE가 켜져 있으면 돌아온 값으로 RX DREQ가 선다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPDMACR, RXDMAE);
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    expect(spiDREQ(rp2040).rx).toBe(false);
    rp2040.writeUint32(SSPDR, 0x5a);
    expect(spiDREQ(rp2040).rx).toBe(true);
  });

  it('LBM은 프레임 시작 시점에 판정해 LBM=0으로 시작한 프레임은 외부 값으로 끝난다', () => {
    const rp2040 = new RP2040(new MockClock());
    const spi = rp2040.spi[0];
    const sent: number[] = [];
    spi.onTransmit = (value) => sent.push(value); // 전송 완료는 테스트가 부른다
    rp2040.writeUint32(SSPCR0, DSS_8BIT);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPDR, 0x22);
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    spi.completeTransmit(0x77);
    expect(sent).toEqual([0x11]);
    expect([0, 1].map(() => rp2040.readUint32(SSPDR))).toEqual([0x77, 0x22]);
  });

  it('LBM을 끄면 다시 onTransmit으로 외부 장치에 보낸다', () => {
    const { rp2040, sent } = createRecorder();
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    rp2040.writeUint32(SSPDR, 0x11);
    rp2040.writeUint32(SSPCR1, SSE);
    rp2040.writeUint32(SSPDR, 0x22);
    expect(sent).toEqual([0x22]);
    // 외부 장치가 0을 돌려줬다
    expect([0, 1].map(() => rp2040.readUint32(SSPDR))).toEqual([0x11, 0]);
  });
});

const RORIM = 1 << 0;

describe('RPSPI: RX 오버런', () => {
  const SSPIMSC = SPI0_BASE + 0x014;
  const SSPMIS = SPI0_BASE + 0x01c;
  const NVIC_ISPR = 0xe000e200;
  const NVIC_ICPR = 0xe000e280;
  const SPI0_PENDING = 1 << IRQ.SPI0;

  it('RORIM만 켜고 RX FIFO가 찬 뒤 1프레임을 더 보내면 SPI0 IRQ가 pending이 된다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPIMSC, RORIM);
    rp2040.writeUint32(SSPCR1, SSE);
    for (let i = 0; i < 9; i++) rp2040.writeUint32(SSPDR, i);
    expect(rp2040.readUint32(SSPMIS) & RORIM).toBe(RORIM);
    expect(rp2040.readUint32(NVIC_ISPR) & SPI0_PENDING).toBe(SPI0_PENDING);
  });

  // NVIC는 라인이 high인 IRQ의 pending을 ICPR로 지워도 다시 세운다. 그래서 ICPR 뒤 pending으로 라인 레벨을 본다.
  it('RORIC로 지우면 IRQ 라인이 내려가고 RX FIFO가 찬 채로 다시 오버런하면 다시 pending이 된다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPIMSC, RORIM);
    rp2040.writeUint32(SSPCR1, SSE);
    for (let i = 0; i < 9; i++) rp2040.writeUint32(SSPDR, i);
    rp2040.writeUint32(SSPICR, RORIC);
    rp2040.writeUint32(NVIC_ICPR, SPI0_PENDING);
    expect(rp2040.readUint32(SSPMIS) & RORIM).toBe(0);
    expect(rp2040.readUint32(NVIC_ISPR) & SPI0_PENDING).toBe(0);
    rp2040.writeUint32(SSPDR, 9);
    expect(rp2040.readUint32(SSPMIS) & RORIM).toBe(RORIM);
    expect(rp2040.readUint32(NVIC_ISPR) & SPI0_PENDING).toBe(SPI0_PENDING);
  });

  // 데이터시트는 RX FIFO가 찬 뒤 받은 프레임을 어떻게 하는지 쓰지 않는다(표 523 RORIM: "Receive FIFO written to while full").
  // 이 구현은 그 프레임을 버리고 FIFO의 값을 지킨다(가정). 보낸 값을 구분하려고 LBM 루프백으로 받는다.
  it('RX FIFO가 찬 뒤 받은 프레임은 버리고 FIFO에 있던 8개 값은 그대로 둔다', () => {
    const { rp2040 } = createRecorder();
    rp2040.writeUint32(SSPCR1, SSE | LBM);
    for (let i = 0; i < 10; i++) rp2040.writeUint32(SSPDR, i);
    expect(Array.from({ length: 8 }, () => rp2040.readUint32(SSPDR))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(rp2040.readUint32(SSPSR) & RNE).toBe(0);
  });

  // TX·RX DMA 전이중 전송: 실물은 프레임 시간 동안 RX DMA가 FIFO를 비운다.
  // 모델은 프레임 시간이 0이라, 같은 시각의 DMA 채널이 번갈아 돌아야 RX가 넘치지 않는다.
  it.each([
    { name: 'LBM 루프백', lbm: true, expected: Array.from({ length: 16 }, (_, i) => i + 1) },
    { name: '기본 onTransmit', lbm: false, expected: Array(16).fill(0) },
  ])(
    '$name 경로로 TX·RX DMA 16프레임을 보내면 RX가 모두 받고 오버런이 없다',
    ({ lbm, expected }) => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      const src = 0x20001000;
      const dst = 0x20002000;
      for (let i = 0; i < 16; i++) rp2040.writeUint8(src + i, i + 1);
      rp2040.writeUint32(SSPCR0, DSS_8BIT);
      rp2040.writeUint32(SSPDMACR, TXDMAE | RXDMAE);
      rp2040.writeUint32(SSPCR1, SSE | (lbm ? LBM : 0));
      // 채널 n의 레지스터 주소: 채널 0 주소 + n × 0x40
      const ch = (n: number, ch0Reg: number) => ch0Reg + n * DMA_CHANNEL_STRIDE;
      // 채널 1: SSPDR → dst, SPI0 RX DREQ
      rp2040.writeUint32(ch(1, DMA_CH0_READ_ADDR), SSPDR);
      rp2040.writeUint32(ch(1, DMA_CH0_WRITE_ADDR), dst);
      rp2040.writeUint32(ch(1, DMA_CH0_TRANS_COUNT), 16);
      rp2040.writeUint32(
        ch(1, DMA_CH0_CTRL_TRIG),
        DMA_EN |
          DMA_INCR_WRITE |
          (1 << DMA_CHAIN_TO_SHIFT) |
          (DREQChannel.DREQ_SPI0_RX << DMA_TREQ_SEL_SHIFT),
      );
      // 채널 0: src → SSPDR, SPI0 TX DREQ
      rp2040.writeUint32(ch(0, DMA_CH0_READ_ADDR), src);
      rp2040.writeUint32(ch(0, DMA_CH0_WRITE_ADDR), SSPDR);
      rp2040.writeUint32(ch(0, DMA_CH0_TRANS_COUNT), 16);
      rp2040.writeUint32(
        ch(0, DMA_CH0_CTRL_TRIG),
        DMA_EN | DMA_INCR_READ | (DREQChannel.DREQ_SPI0_TX << DMA_TREQ_SEL_SHIFT),
      );
      clock.advance(100);
      expect(Array.from({ length: 16 }, (_, i) => rp2040.readUint8(dst + i))).toEqual(expected);
      expect(rp2040.readUint32(SSPRIS) & SSPRORINTR).toBe(0);
      expect(rp2040.readUint32(ch(1, DMA_CH0_TRANS_COUNT))).toBe(0);
    },
  );
});

// 데이터시트 §4.4 SSPCR0: SPO(비트 6)는 SSPCLKOUT 극성(CPOL), SPH(비트 7)는 위상(CPHA)이다.
// 모드 번호는 Motorola SPI 관례(CPOL·CPHA = 0·0이 0, 0·1이 1, 1·0이 2, 1·1이 3)를 따른다(가정).
describe('RPSPI: spiMode', () => {
  const SPO = 1 << 6;
  const SPH = 1 << 7;

  it.each([
    ['CPOL=0·CPHA=0', 0, 0],
    ['CPOL=0·CPHA=1', 1, SPH],
    ['CPOL=1·CPHA=0', 2, SPO],
    ['CPOL=1·CPHA=1', 3, SPO | SPH],
  ])('SSPCR0의 %s은 SPI 모드 %i다', (_name, mode, bits) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SSPCR0, bits);
    expect(rp2040.spi[0].spiMode).toBe(mode);
  });
});
