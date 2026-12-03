import { RP2040 } from '../rp2040.js';
import { FIFO } from '../utils/fifo.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

const SSPCR0 = 0x000; // Control register 0, SSPCR0 on page 3-4
const SSPCR1 = 0x004; // Control register 1, SSPCR1 on page 3-5
const SSPDR = 0x008; // Data register, SSPDR on page 3-6
const SSPSR = 0x00c; // Status register, SSPSR on page 3-7
const SSPCPSR = 0x010; // Clock prescale register, SSPCPSR on page 3-8
const SSPIMSC = 0x014; // Interrupt mask set or clear register, SSPIMSC on page 3-9
const SSPRIS = 0x018; // Raw interrupt status register, SSPRIS on page 3-10
const SSPMIS = 0x01c; // Masked interrupt status register, SSPMIS on page 3-11
const SSPICR = 0x020; // Interrupt clear register, SSPICR on page 3-11
const SSPDMACR = 0x024; // DMA control register, SSPDMACR on page 3-12
const SSPPERIPHID0 = 0xfe0; // Peripheral identification registers, SSPPeriphID0-3 on page 3-13
const SSPPERIPHID1 = 0xfe4; // Peripheral identification registers, SSPPeriphID0-3 on page 3-13
const SSPPERIPHID2 = 0xfe8; // Peripheral identification registers, SSPPeriphID0-3 on page 3-13
const SSPPERIPHID3 = 0xfec; // Peripheral identification registers, SSPPeriphID0-3 on page 3-13
const SSPPCELLID0 = 0xff0; // PrimeCell identification registers, SSPPCellID0-3 on page 3-16
const SSPPCELLID1 = 0xff4; // PrimeCell identification registers, SSPPCellID0-3 on page 3-16
const SSPPCELLID2 = 0xff8; // PrimeCell identification registers, SSPPCellID0-3 on page 3-16
const SSPPCELLID3 = 0xffc; // PrimeCell identification registers, SSPPCellID0-3 on page 3-16

// SSPCR0 bits:
const SCR_MASK = 0xff;
const SCR_SHIFT = 8;
const SPH = 1 << 7;
const SPO = 1 << 6;
const DSS_MASK = 0xf;
const DSS_SHIFT = 0;

// SSPCR1 bits:
const SOD = 1 << 3;
const MS = 1 << 2;
const SSE = 1 << 1;
const LBM = 1 << 0;

// SSPSR bits:
const BSY = 1 << 4;
const RFF = 1 << 3;
const RNE = 1 << 2;
const TNF = 1 << 1;
const TFE = 1 << 0;

// 정의된 비트(표 518·519·523). 나머지는 Reserved다.
const SSPCR0_MASK = 0xffff;
const SSPCR1_MASK = SOD | MS | SSE | LBM;
const SSPIMSC_MASK = 0xf;
const SSPDR_DATA_MASK = 0xffff;

// SSPCPSR bits:
const CPSDVSR_MASK = 0xfe;

// SSPDMACR bits:
const TXDMAE = 1 << 1;
const RXDMAE = 1 << 0;

// Interrupts:
const SSPTXINTR = 1 << 3;
const SSPRXINTR = 1 << 2;
const SSPRTINTR = 1 << 1;
const SSPRORINTR = 1 << 0;

export interface ISPIDMAChannels {
  rx: DREQChannel;
  tx: DREQChannel;
}

export class RPSPI extends BasePeripheral implements Peripheral {
  readonly rxFIFO = new FIFO(8);
  readonly txFIFO = new FIFO(8);

  // User provided callbacks
  onTransmit: (value: number) => void = () => this.completeTransmit(0);

  private busy = false;
  private control0 = 0;
  private control1 = 0;
  private dmaControl = 0;
  private clockDivisor = 0;

  /**
   * SSPRIS가 raw, SSPIMSC가 enable, SSPMIS가 status다. force가 없다.
   * SSPICR에 쓰면 RTRIS·RORRIS만 지운다. TXRIS·RXRIS는 FIFO 수준을 따른다.
   */
  readonly interrupts: InterruptRegisters;

  get enabled() {
    return !!(this.control1 & SSE);
  }

  /** Data size in bits: 4 to 16 bits */
  get dataBits() {
    return ((this.control0 >> DSS_SHIFT) & DSS_MASK) + 1;
  }

  /** DSS 크기의 하위 비트 마스크. 프레임 밖의 상위 비트를 버릴 때 쓴다(표 520). */
  private get dataMask() {
    return (1 << this.dataBits) - 1;
  }

  /** SSPCR1.MS가 0이면 마스터다(표 519). */
  get masterMode() {
    return !(this.control1 & MS);
  }

  /**
   * SSPCR0의 SPO(극성, CPOL)와 SPH(위상, CPHA)로 정하는 SPI 모드(0~3)다(§4.4 SSPCR0).
   * 번호는 Motorola SPI 관례를 따른다. CPOL·CPHA가 0·0이면 0, 0·1이면 1, 1·0이면 2, 1·1이면 3이다(가정).
   */
  get spiMode() {
    const cpol = this.control0 & SPO ? 2 : 0;
    const cpha = this.control0 & SPH ? 1 : 0;
    return cpol | cpha;
  }

  get clockFrequency() {
    if (!this.clockDivisor) {
      return 0;
    }

    const scr = (this.control0 >> SCR_SHIFT) & SCR_MASK;
    return this.rp2040.clocks.frequency('peri') / (this.clockDivisor * (1 + scr));
  }

  /**
   * DMA 요청(DREQ)을 SSP 상태에 맞춘다. 데이터시트 §4.4.3.16:
   * - SSPTXDMASREQ: TX FIFO에 빈칸이 하나 이상 있을 때 켜진다.
   * - SSPRXDMASREQ: RX FIFO에 데이터가 하나 이상 있을 때 켜진다.
   * - SSE=0이면 TX·RX 요청을 모두 내린다.
   * - TXDMAE·RXDMAE가 0이면 그 방향 요청을 내린다. UART와 같은 해석이다.
   * 에뮬레이터의 DREQ는 단일 요청만 모델링한다. 버스트 요청(BREQ)과 DMACLR은 다루지 않는다.
   */
  private updateDMARequests() {
    const { dreq } = this.rp2040;
    dreq.set(this.dreq.tx, this.enabled && !!(this.dmaControl & TXDMAE) && !this.txFIFO.full);
    dreq.set(this.dreq.rx, this.enabled && !!(this.dmaControl & RXDMAE) && !this.rxFIFO.empty);
  }

  constructor(
    rp2040: RP2040,
    name: string,
    readonly irq: number,
    readonly dreq: ISPIDMAChannels,
  ) {
    super(rp2040, name);
    this.interrupts = new InterruptRegisters(
      (line, level) => this.rp2040.setInterrupt(line, level),
      {
        bits: SSPIMSC_MASK,
        intr: SSPRIS,
        groups: [{ irq, enable: SSPIMSC, status: SSPMIS }],
        clear: [{ offset: SSPICR, bits: SSPRTINTR | SSPRORINTR }],
      },
    );
    this.updateDMARequests();
  }

  /**
   * 레지스터·FIFO·인터럽트를 리셋값으로 돌린다. 진행 중이던 전송은 버린다.
   * 리셋 뒤 외부 장치가 completeTransmit()을 불러도 그 응답은 리셋 뒤 상태에 들어간다.
   */
  reset() {
    this.rxFIFO.reset();
    this.txFIFO.reset();
    this.busy = false;
    this.control0 = 0;
    this.control1 = 0;
    this.dmaControl = 0;
    this.clockDivisor = 0;
    this.interrupts.reset();
    // 빈 TX FIFO는 반 이하다. 그래서 TXRIS가 1이다(표 524 리셋값).
    // fifosUpdated()가 TXRIS·RXRIS와 DMA 요청을 다시 정한다.
    this.fifosUpdated();
  }

  /**
   * SSE=1이고 진행 중 프레임이 없으면 TX FIFO의 다음 값을 보낸다(표 519).
   * LBM=1이면 외부 장치 대신 RX FIFO로 바로 돌려보낸다.
   * §4.4.3.3: 꺼져 있을 때 TX FIFO를 미리 채울 수 있고, 켜면 전송이 시작된다.
   */
  private doTX() {
    if (this.enabled && !this.busy && !this.txFIFO.empty) {
      // 표 520: DSS 크기 밖의 상위 비트는 전송 로직이 무시한다. 그래서 전송 시점의 DSS로 자른다.
      const value = this.txFIFO.pull() & this.dataMask;
      this.busy = true;
      if (this.control1 & LBM) {
        // 표 519 LBM: 송신 시프터 출력이 수신 시프터 입력에 내부로 연결된다.
        // 외부 장치(onTransmit)로는 보내지 않는다(가정). 기본 onTransmit처럼 바로 프레임을 끝낸다.
        this.completeTransmit(value);
        return;
      }
      this.onTransmit(value);
      this.fifosUpdated();
    }
  }

  /**
   * 진행 중 프레임을 끝내고 외부 장치가 보낸 값을 RX FIFO에 넣는다.
   * LBM=1이면 doTX()가 보낸 값으로 직접 부른다.
   * 표 520: 수신 로직은 값을 오른쪽 정렬한다. 그래서 DSS 크기 밖의 상위 비트는 버린다.
   * 프레임 중 DSS가 바뀌는 경우는 데이터시트에 없다. 완료 시점의 DSS로 자른다(가정).
   */
  completeTransmit(rxValue: number) {
    this.busy = false;
    if (!this.rxFIFO.full) {
      this.rxFIFO.push(rxValue & this.dataMask);
    } else {
      this.interrupts.set(SSPRORINTR);
    }
    this.fifosUpdated();
    this.doTX();
  }

  private fifosUpdated() {
    const txLevel = this.txFIFO.itemCount <= this.txFIFO.size / 2 ? SSPTXINTR : 0;
    const rxLevel = this.rxFIFO.itemCount >= this.rxFIFO.size / 2 ? SSPRXINTR : 0;
    this.interrupts.assign(SSPTXINTR | SSPRXINTR, txLevel | rxLevel);

    this.updateDMARequests();
  }

  readUint32(offset: number) {
    switch (offset) {
      case SSPCR0:
        return this.control0;
      case SSPCR1:
        return this.control1;
      case SSPDR:
        if (!this.rxFIFO.empty) {
          const value = this.rxFIFO.pull();
          this.fifosUpdated();
          return value;
        }
        return 0;
      case SSPSR:
        return (
          (this.busy || !this.txFIFO.empty ? BSY : 0) |
          (this.rxFIFO.full ? RFF : 0) |
          (!this.rxFIFO.empty ? RNE : 0) |
          (!this.txFIFO.full ? TNF : 0) |
          (this.txFIFO.empty ? TFE : 0)
        );
      case SSPCPSR:
        return this.clockDivisor;
      case SSPDMACR:
        return this.dmaControl;
      case SSPPERIPHID0:
        return 0x22;
      case SSPPERIPHID1:
        return 0x10;
      case SSPPERIPHID2:
        return 0x34;
      case SSPPERIPHID3:
        return 0x00;
      case SSPPCELLID0:
        return 0x0d;
      case SSPPCELLID1:
        return 0xf0;
      case SSPPCELLID2:
        return 0x05;
      case SSPPCELLID3:
        return 0xb1;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    switch (offset) {
      case SSPCR0:
        this.control0 = value & SSPCR0_MASK;
        return;
      case SSPCR1:
        // 표 519: MS는 SSE=0일 때만 바꿀 수 있다. 쓰기 직전 SSE로 판정한다(가정).
        if (this.enabled) {
          value = (value & ~MS) | (this.control1 & MS);
        }
        this.control1 = value & SSPCR1_MASK;
        // SSE가 바뀌면 DMA 요청이 바뀐다. SSE=1이면 TX FIFO에 기다리던 값을 보낸다.
        // SSE=0이 되어도 진행 중 프레임은 completeTransmit()으로 끝난다(가정).
        this.updateDMARequests();
        this.doTX();
        return;
      case SSPDR:
        if (!this.txFIFO.full) {
          // TX FIFO는 16비트 값을 담는다(표 520 DATA bit 15:0, §4.4.3.3). DSS는 전송할 때 적용한다.
          this.txFIFO.push(value & SSPDR_DATA_MASK);
          this.doTX();
          this.fifosUpdated();
        }
        return;
      case SSPCPSR:
        this.clockDivisor = value & CPSDVSR_MASK;
        return;
      case SSPDMACR:
        // bit 31:2는 Reserved다(표 527)
        this.dmaControl = value & (TXDMAE | RXDMAE);
        this.updateDMARequests();
        return;
      default:
        super.writeUint32(offset, value);
    }
  }
}
