// SPI0의 전송과 제어 레지스터를 RP2040 버스로 확인한다. 공개 API만 쓰고 레지스터 주소는 데이터시트 표 517을 따른다.
// 대상: SSPCR1.SSE·MS·LBM, SSPCR0 데이터 크기(DSS)와 spiMode, 제어 레지스터 Reserved 비트, 송수신 값.
// 경계: 상태 레지스터·인터럽트·DMA 요청 신호는 spi-status.spec.ts에 둔다.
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

const TFE = 1 << 0;
const BSY = 1 << 4;

const MS = 1 << 2;
const DSS_16BIT = 15; // 데이터 크기 16비트

const SSPRIS_RXRIS = 1 << 2;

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
