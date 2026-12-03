// SPI0의 상태·인터럽트·DMA 요청 신호를 RP2040 버스로 확인한다. 공개 API만 쓰고 레지스터 주소는 데이터시트 표 517을 따른다.
// 대상: SSPICR(인터럽트 지우기), 리셋 직후 SSPRIS, DMA 요청(DREQ, §4.4.3.16), RX 오버런(SSPRORINTR).
// 경계: 전송·데이터 크기·루프백·모드와 제어 레지스터는 spi-transfer.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  SPI0_BASE,
  SSPDR,
  SSPRIS,
  SSPCR1,
  SSE,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  SSPRORINTR,
  SSPCR0,
  DSS_8BIT,
  SSPDMACR,
  TXDMAE,
  RXDMAE,
  DMA_CH0_READ_ADDR,
  DMA_CH0_WRITE_ADDR,
  DMA_CH0_TRANS_COUNT,
  DMA_CH0_CTRL_TRIG,
  DMA_EN,
  DMA_TREQ_SEL_SHIFT,
  spiDREQ,
  SSPSR,
  createRecorder,
  LBM,
  RNE,
} from '../../test-utils/spi-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

const SSPICR = SPI0_BASE + 0x020;

// 원자적 별칭 오프셋(데이터시트 §2.1.2). SPI는 버스 interposer가 읽기-수정-쓰기로 바꾸지만
// SSPICR의 읽기 값은 데이터시트에 없다. 아래 기대값은 쓴 값의 1인 비트만 지운다는 가정이다.
const ATOMIC_XOR = 0x1000;

const RORIC = 1 << 0;
const RTIC = 1 << 1;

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

const DMA_INCR_READ = 1 << 4;
const DMA_INCR_WRITE = 1 << 5;
const DMA_CHAIN_TO_SHIFT = 11;
const DMA_CHANNEL_STRIDE = 0x40;

const RORIM = 1 << 0;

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
