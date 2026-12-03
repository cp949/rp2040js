import { RP2040 } from '../rp2040.js';
import { FIFO } from '../utils/fifo.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';
import { RegisterTable } from './register-table.js';

const IC_CON = 0x00; // I2C Control Register
const IC_TAR = 0x04; // I2C Target Address Register
const IC_SAR = 0x08; // I2C Slave Address Register
const IC_DATA_CMD = 0x10; // I2C Rx/Tx Data Buffer and Command Register
const IC_SS_SCL_HCNT = 0x14; // Standard Speed I2C Clock SCL High Count Register
const IC_SS_SCL_LCNT = 0x18; // Standard Speed I2C Clock SCL Low Count Register
const IC_FS_SCL_HCNT = 0x1c; // Fast Mode or Fast Mode Plus I2C Clock SCL High Count Register
const IC_FS_SCL_LCNT = 0x20; // Fast Mode or Fast Mode Plus I2C Clock SCL Low Count Register
const IC_INTR_STAT = 0x2c; // I2C Interrupt Status Register
const IC_INTR_MASK = 0x30; // I2C Interrupt Mask Register
const IC_RAW_INTR_STAT = 0x34; // I2C Raw Interrupt Status Register
const IC_RX_TL = 0x38; // I2C Receive FIFO Threshold Register
const IC_TX_TL = 0x3c; // I2C Transmit FIFO Threshold Register
const IC_CLR_INTR = 0x40; // Clear Combined and Individual Interrupt Register
const IC_CLR_RX_UNDER = 0x44; // Clear RX_UNDER Interrupt Register
const IC_CLR_RX_OVER = 0x48; // Clear RX_OVER Interrupt Register
const IC_CLR_TX_OVER = 0x4c; // Clear TX_OVER Interrupt Register
const IC_CLR_RD_REQ = 0x50; // Clear RD_REQ Interrupt Register
const IC_CLR_TX_ABRT = 0x54; // Clear TX_ABRT Interrupt Register
const IC_CLR_RX_DONE = 0x58; // Clear RX_DONE Interrupt Register
const IC_CLR_ACTIVITY = 0x5c; // Clear ACTIVITY Interrupt Register
const IC_CLR_STOP_DET = 0x60; // Clear STOP_DET Interrupt Register
const IC_CLR_START_DET = 0x64; // Clear START_DET Interrupt Register
const IC_CLR_GEN_CALL = 0x68; // Clear GEN_CALL Interrupt Register
const IC_ENABLE = 0x6c; // I2C ENABLE Register
const IC_STATUS = 0x70; // I2C STATUS Register
const IC_TXFLR = 0x74; // I2C Transmit FIFO Level Register
const IC_RXFLR = 0x78; // I2C Receive FIFO Level Register
const IC_SDA_HOLD = 0x7c; // I2C SDA Hold Time Length Register
const IC_TX_ABRT_SOURCE = 0x80; // I2C Transmit Abort Source Register
const IC_SLV_DATA_NACK_ONLY = 0x84; // Generate Slave Data NACK Register
const IC_DMA_CR = 0x88; // DMA Control Register
const IC_DMA_TDLR = 0x8c; // DMA Transmit Data Level Register
const IC_DMA_RDLR = 0x90; // DMA Receive Data Level Register
const IC_SDA_SETUP = 0x94; // I2C SDA Setup Register
const IC_ACK_GENERAL_CALL = 0x98; // I2C ACK General Call Register
const IC_ENABLE_STATUS = 0x9c; // I2C Enable Status Register
const IC_FS_SPKLEN = 0xa0; // I2C SS, FS or FM+ spike suppression limit
const IC_CLR_RESTART_DET = 0xa8; // Clear RESTART_DET Interrupt Register
const IC_COMP_PARAM_1 = 0xf4; // Component Parameter Register 1
const IC_COMP_VERSION = 0xf8; // I2C Component Version Register
const IC_COMP_TYPE = 0xfc; // I2C Component Type Register

// IC_CON bits:
const RX_FIFO_FULL_HLD_CTRL = 1 << 9;
const TX_EMPTY_CTRL = 1 << 8;
const IC_SLAVE_DISABLE = 1 << 6;
const IC_RESTART_EN = 1 << 5;
const IC_10BITADDR_MASTER = 1 << 4;
const SPEED_SHIFT = 1;
const SPEED_MASK = 0x3;
const MASTER_MODE = 1 << 0;

// IC_DMA_CR bits:
const TDMAE = 1 << 1;
const RDMAE = 1 << 0;
const DMA_LEVEL_MASK = 0xf; // IC_DMA_TDLR.DMATDL, IC_DMA_RDLR.DMARDL

// IC_TAR bits:
const SPECIAL = 1 << 11;
const GC_OR_START = 1 << 10;

// IC_STATUS bits:
const MST_ACTIVITY = 1 << 5;
const RFF = 1 << 4;
const RFNE = 1 << 3;
const TFE = 1 << 2;
const TFNF = 1 << 1;
const ACTIVITY = 1 << 0;

// IC_ENABLE bits:
const TX_CMD_BLOCK = 1 << 2;
const ABORT = 1 << 1;
const ENABLE = 1 << 0;
// IC_ENABLE에서 쓸 수 있는 비트(표 498): TX_CMD_BLOCK[2], ABORT[1], ENABLE[0]
const IC_ENABLE_WRITE_BITS = 0x7;

// IC_TX_ABRT_SOURCE bits:
const TX_FLUSH_CNT_MASK = 0x1ff;
const TX_FLUSH_CNT_SHIFT = 23;
const ABRT_USER_ABRT = 1 << 16;
const ARB_LOST = 1 << 12;
const ABRT_10B_RD_NORSTRT = 1 << 10;
const ABRT_SBYTE_NORSTRT = 1 << 9;
const ABRT_GCALL_READ = 1 << 5;
const ABRT_GCALL_NOACK = 1 << 4;
const ABRT_TXDATA_NOACK = 1 << 3;
const ABRT_10ADDR2_NOACK = 1 << 2;
const ABRT_10ADDR1_NOACK = 1 << 1;
const ABRT_7B_ADDR_NOACK = 1 << 0;

/* Connection parameters */
export enum I2CMode {
  Write,
  Read,
}

export enum I2CSpeed {
  Invalid,
  /* standard mode (100 kbit/s) */
  Standard,
  /* fast mode (<=400 kbit/s) or fast mode plus (<=1000Kbit/s) */
  FastMode,
  /*  high speed mode (3.4 Mbit/s) */
  HighSpeedMode,
}

enum I2CState {
  Idle,
  Start,
  Connect,
  Connected,
  Stop,
}

// Interrupts
const R_RESTART_DET = 1 << 12; // Slave mode only
const R_GEN_CALL = 1 << 11;
const R_START_DET = 1 << 10;
const R_STOP_DET = 1 << 9;
const R_ACTIVITY = 1 << 8;
const R_RX_DONE = 1 << 7;
const R_TX_ABRT = 1 << 6;
const R_RD_REQ = 1 << 5;
const R_TX_EMPTY = 1 << 4;
const R_TX_OVER = 1 << 3;
const R_RX_FULL = 1 << 2;
const R_RX_OVER = 1 << 1;
const R_RX_UNDER = 1 << 0;
// IC_ENABLE=0이 지우는 상태 비트(표 484). 비활성 중 남은 전송 활동은 모델링하지 않아 바로 지운다.
const DISABLE_CLEARED_INTERRUPTS = R_TX_OVER | R_RX_OVER | R_RX_UNDER | R_ACTIVITY | R_GEN_CALL;

// IC_CON에서 쓸 수 있는 비트(표 474). bit 10은 RO, bit 31:11은 Reserved다.
const IC_CON_WRITE_MASK = 0x3ff;

// IC_ENABLE[0]=0일 때만 쓸 수 있는 설정 레지스터(표 474·475·476·478~481·502·504·508·511).
// IC_TAR는 표 475 설명과 §4.3.6.3 Note를 따른다. 켜진 동안 쓰기를 무시하는 것은 가정이다.
// IC_SLV_DATA_NACK_ONLY는 slave 비활성 조건(IC_STATUS[6]=0)도 있다. slave 활동을 모델링하지 않아 IC_ENABLE[0]만 본다.
const DISABLED_ONLY_REGISTERS = new Set([
  IC_CON,
  IC_TAR,
  IC_SAR,
  IC_SS_SCL_HCNT,
  IC_SS_SCL_LCNT,
  IC_FS_SCL_HCNT,
  IC_FS_SCL_LCNT,
  IC_SDA_HOLD,
  IC_SLV_DATA_NACK_ONLY,
  IC_SDA_SETUP,
  IC_FS_SPKLEN,
]);
// 쓰기 비트와 리셋값(표 475·502·504·508)
const IC_TAR_MASK = 0xfff;
const IC_TAR_ADDRESS_MASK = 0x3ff;
const IC_SDA_HOLD_MASK = 0xffffff;
const IC_SDA_HOLD_RESET = 0x0001;
const IC_SDA_SETUP_MASK = 0xff;
const IC_SDA_SETUP_RESET = 0x64;
const IC_SLV_DATA_NACK_ONLY_MASK = 0x1;
// 하드웨어가 보정하는 최솟값(표 478~481, 511)
const SCL_HCNT_MIN = 6;
const SCL_LCNT_MIN = 8;
const FS_SPKLEN_MIN = 1;

// 리셋값(표 474·476·478~481·475). 필드 초기화와 reset()이 함께 쓴다.
const IC_CON_RESET =
  IC_SLAVE_DISABLE | IC_RESTART_EN | (I2CSpeed.FastMode << SPEED_SHIFT) | MASTER_MODE;
const IC_SS_SCL_HCNT_RESET = 0x0028;
const IC_SS_SCL_LCNT_RESET = 0x002f;
const IC_FS_SCL_HCNT_RESET = 0x0006;
const IC_FS_SCL_LCNT_RESET = 0x000d;
const IC_TAR_RESET = 0x55;
const IC_SAR_RESET = 0x55;
const IC_FS_SPKLEN_RESET = 0x07;

// FIFO entry bits. FIRST_DATA_BYTE는 읽을 때 RX FIFO 항목의 비트 11이다(표 477).
const FIRST_DATA_BYTE = 1 << 11;
const RESTART = 1 << 10;
const STOP = 1 << 9;
const CMD = 1 << 8; // 0 for write, 1 for read

// IC_INTR_MASK 리셋값(0x8ff)과 쓰기 비트 bit 12:0(데이터시트 표 483)
const INTR_MASK_RESET = 0x8ff;
const INTR_MASK_BITS = 0x1fff;

export class RPI2C extends BasePeripheral implements Peripheral {
  private state = I2CState.Idle;
  private busy = false;
  private stop = false;
  private pendingRestart = false;
  /** 현재 전송이 읽기 방향이다. 연결(START 또는 RESTART)할 때 정한다. */
  private readDirection = false;
  private firstByte = false;
  /**
   * IC_CON.RX_FIFO_FULL_HLD_CTRL이 켜진 채 RX FIFO가 가득 차서 붙잡은 바이트.
   * 실제 컨트롤러는 SCL을 낮게 잡고 기다린다. CPU가 RX FIFO를 읽으면 넣고 전송을 이어 간다.
   */
  private heldRead: number | null = null;
  private rxFIFO = new FIFO(16);
  private txFIFO = new FIFO(16);

  // user provided callbacks
  onStart: (repeatedStart: boolean) => void = () => this.completeStart();
  onConnect: (address: number, mode: I2CMode) => void = () => this.completeConnect(false);
  onWriteByte: (value: number) => void = () => this.completeWrite(false);
  onReadByte: (ack: boolean) => void = () => this.completeRead(0xff);
  onStop: () => void = () => this.completeStop();

  enable = 0;
  // IC_ACK_GENERAL_CALL(표 497)은 slave 일반 호출 응답 설정이다. slave 모드를 모델링하지 않아 저장만 한다.
  // IC_CLR_RESTART_DET(표 511)는 읽으면 RESTART_DET를 지우는 RO다. 쓰기는 무시한다.
  private readonly registers = new RegisterTable([
    { offset: IC_ACK_GENERAL_CALL, reset: 1, writeMask: 1 },
    { offset: IC_CLR_RESTART_DET, access: 'ro', get: () => this.clearInterrupts(R_RESTART_DET) },
  ]);
  rxThreshold = 0;
  txThreshold = 0;
  dmaControl = 0;
  dmaTxLevel = 0;
  dmaRxLevel = 0;
  control = IC_CON_RESET;
  ssClockHighPeriod = IC_SS_SCL_HCNT_RESET;
  ssClockLowPeriod = IC_SS_SCL_LCNT_RESET;
  fsClockHighPeriod = IC_FS_SCL_HCNT_RESET;
  fsClockLowPeriod = IC_FS_SCL_LCNT_RESET;
  targetAddress = IC_TAR_RESET;
  slaveAddress = IC_SAR_RESET;
  abortSource = 0;
  /**
   * IC_RAW_INTR_STAT·IC_INTR_MASK·IC_INTR_STAT. 사건 비트는 래치하고 TX_EMPTY·RX_FULL은 FIFO 수준으로 계산한다.
   * 지우기는 `IC_CLR_*` 읽기이고 이 클래스가 처리한다.
   */
  readonly interrupts: InterruptRegisters;
  private spikelen = IC_FS_SPKLEN_RESET;
  private sdaHold = IC_SDA_HOLD_RESET;
  private sdaSetup = IC_SDA_SETUP_RESET;
  private slaveDataNackOnly = 0;

  /**
   * 표 484의 레벨 비트. 사건 비트와 달리 래치하지 않고 읽을 때마다 FIFO 수준으로 계산한다.
   * - TX_EMPTY: I2C가 켜져 있고 TX FIFO 수준이 IC_TX_TL 이하이다.
   *   IC_CON.TX_EMPTY_CTRL이 켜져 있으면 마지막으로 꺼낸 명령의 전송(busy)도 끝나야 한다.
   * - RX_FULL: I2C가 켜져 있고 RX FIFO 수준이 IC_RX_TL보다 크다.
   * - 한계: 꺼진 동안의 상태 머신 활동은 보지 않는다. 꺼지면 TX_EMPTY는 바로 0이다.
   */
  private get levelInterrupts() {
    let status = 0;
    if (this.enable & ENABLE) {
      const shiftDone = !(this.control & TX_EMPTY_CTRL) || !this.busy;
      if (this.txFIFO.itemCount <= this.txThreshold && shiftDone) {
        status |= R_TX_EMPTY;
      }
      if (this.rxFIFO.itemCount > this.rxThreshold) {
        status |= R_RX_FULL;
      }
    }
    return status;
  }

  get speed() {
    return ((this.control >> SPEED_SHIFT) & SPEED_MASK) as I2CSpeed;
  }

  get sclLowPeriod() {
    return this.speed === I2CSpeed.Standard ? this.ssClockLowPeriod : this.fsClockLowPeriod;
  }

  get sclHighPeriod() {
    return this.speed === I2CSpeed.Standard ? this.ssClockHighPeriod : this.fsClockHighPeriod;
  }

  get masterBits() {
    return this.control & IC_10BITADDR_MASTER ? 10 : 7;
  }

  constructor(
    rp2040: RP2040,
    name: string,
    readonly irq: number,
    private readonly dreq: { tx: DREQChannel; rx: DREQChannel },
  ) {
    super(rp2040, name);
    this.interrupts = new InterruptRegisters(
      (line, level) => this.rp2040.setInterrupt(line, level),
      {
        bits: INTR_MASK_BITS,
        intr: IC_RAW_INTR_STAT,
        groups: [{ irq, enable: IC_INTR_MASK, status: IC_INTR_STAT }],
        clear: [],
        computed: () => this.levelInterrupts,
      },
    );
  }

  /** 레지스터·FIFO·인터럽트와 버스 상태를 리셋값으로 돌린다. 진행 중이던 전송은 버린다. */
  reset() {
    this.state = I2CState.Idle;
    this.busy = false;
    this.stop = false;
    this.pendingRestart = false;
    this.readDirection = false;
    this.firstByte = false;
    this.heldRead = null;
    this.rxFIFO.reset();
    this.txFIFO.reset();
    this.enable = 0;
    this.registers.reset();
    this.rxThreshold = 0;
    this.txThreshold = 0;
    this.dmaControl = 0;
    this.dmaTxLevel = 0;
    this.dmaRxLevel = 0;
    this.control = IC_CON_RESET;
    this.ssClockHighPeriod = IC_SS_SCL_HCNT_RESET;
    this.ssClockLowPeriod = IC_SS_SCL_LCNT_RESET;
    this.fsClockHighPeriod = IC_FS_SCL_HCNT_RESET;
    this.fsClockLowPeriod = IC_FS_SCL_LCNT_RESET;
    this.targetAddress = IC_TAR_RESET;
    this.slaveAddress = IC_SAR_RESET;
    this.abortSource = 0;
    this.spikelen = IC_FS_SPKLEN_RESET;
    this.sdaHold = IC_SDA_HOLD_RESET;
    this.sdaSetup = IC_SDA_SETUP_RESET;
    this.slaveDataNackOnly = 0;
    this.updateDMA();
    this.interrupts.reset();
    this.interrupts.write(IC_INTR_MASK, INTR_MASK_RESET, 0);
  }

  /** 마스터가 START부터 STOP까지 버스를 쓰는 중이다. IC_STATUS.ACTIVITY와 같은 조건이다. */
  private get busActive() {
    return this.state !== I2CState.Idle;
  }

  /**
   * ACTIVITY를 지운다(표 494). 버스가 아직 활동 중이면 지우지 않는다.
   * @returns 읽기 전 ACTIVITY 상태(0 또는 1)
   */
  private clearActivity() {
    const value = this.interrupts.raw & R_ACTIVITY ? 1 : 0;
    if (!this.busActive) {
      this.clearInterrupts(R_ACTIVITY);
    }
    return value;
  }

  /**
   * 데이터시트 §4.3.17 IC_DMA_CR·IC_DMA_TDLR·IC_DMA_RDLR의 DMA 요청 조건이다.
   * - TX: TDMAE가 켜져 있고 TX FIFO 수준이 DMATDL 이하이다.
   * - RX: RDMAE가 켜져 있고 RX FIFO 수준이 DMARDL+1 이상이다.
   * IC_ENABLE은 보지 않는다. FIFO 수준이 바뀌는 곳은 모두 checkInterrupts()를 부른다.
   */
  private updateDMA() {
    const { dreq } = this.rp2040;
    dreq.set(this.dreq.tx, !!(this.dmaControl & TDMAE) && this.txFIFO.itemCount <= this.dmaTxLevel);
    dreq.set(this.dreq.rx, !!(this.dmaControl & RDMAE) && this.rxFIFO.itemCount > this.dmaRxLevel);
  }

  checkInterrupts() {
    this.updateDMA();
    this.interrupts.refresh();
  }

  protected clearInterrupts(mask: number) {
    // 지울 비트가 없으면 라인을 다시 보내지 않는다. 같은 레벨의 high를 다시 보내면 NVIC가 pending을 새로 세운다.
    if (this.interrupts.raw & mask) {
      this.updateDMA();
      this.interrupts.clear(mask);
      return 1;
    } else {
      return 0;
    }
  }

  protected setInterrupts(mask: number) {
    if (!(this.interrupts.raw & mask)) {
      this.updateDMA();
      this.interrupts.set(mask);
    }
  }

  protected abort(reason: number) {
    const flushed = this.txFIFO.itemCount;
    // TX_FLUSH_CNT는 bit 31:23이다. 원인 비트(bit 16:0)는 남긴다.
    // TX_ABRT가 서 있는 동안 다시 abort가 나도 비운 항목이 없으면 앞의 수를 덮지 않는다.
    // TX_ABRT 중에는 IC_DATA_CMD 쓰기를 막아 TX FIFO가 비어 있으므로 flushed는 0이다. 방어용으로 남긴다.
    if (flushed || !(this.interrupts.raw & R_TX_ABRT)) {
      this.abortSource &= ~(TX_FLUSH_CNT_MASK << TX_FLUSH_CNT_SHIFT);
      this.abortSource |= flushed << TX_FLUSH_CNT_SHIFT;
    }
    this.abortSource |= reason;
    // 표 484 TX_ABRT Note: TX·RX FIFO를 비운다. IC_CLR_TX_ABRT를 읽기 전까지 TX FIFO는
    // IC_DATA_CMD 쓰기를 막아 비운 상태를 유지한다. RX FIFO는 새 읽기 명령이 없어 비어 있다.
    this.txFIFO.reset();
    this.rxFIFO.reset();
    this.setInterrupts(R_TX_ABRT);
    // FIFO를 비웠다. setInterrupts는 TX_ABRT가 이미 서 있으면 다시 계산하지 않는다.
    this.checkInterrupts();
  }

  protected nextCommand() {
    const enabled = this.enable & ENABLE;
    const blocked = this.enable & TX_CMD_BLOCK;
    if (this.txFIFO.empty || this.busy || blocked || !enabled) {
      return;
    }
    this.busy = true;
    this.checkInterrupts();
    if (this.generalCall && this.state !== I2CState.Idle && this.txFIFO.peek() & CMD) {
      // 표 503 ABRT_GCALL_READ: General Call을 보낸 뒤 이어지는 바이트를 읽기로 프로그램하면 abort하고 STOP을 낸다.
      // RESTART가 붙어도 General Call 주소를 다시 보내지 않고 여기서 멈춘다(가정).
      // 읽기 명령은 버스에서 실행하지 않았으므로 꺼내지 않고 비운다. 주소 NACK처럼 TX_FLUSH_CNT에 센다(해석).
      this.abort(ABRT_GCALL_READ);
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }
    const next = this.txFIFO.peek();
    if (this.state === I2CState.Idle) {
      // 첫 명령의 RESTART 비트는 되돌릴 전송이 없어 START 한 번으로 처리한다. 연결 뒤 다시 RESTART하지 않게 기억한다.
      this.pendingRestart = !!(next & RESTART);
      this.stop = false;
      this.beginStart(false);
      return;
    }
    // 표 477 RESTART: 비트가 1이면 방향과 상관없이, 0이면 방향이 바뀔 때 RESTART 자리를 만든다(가정: 방향이 같은
    // 0은 같은 전송을 잇는다). IC_RESTART_EN=0이면 RESTART 대신 STOP과 START를 보낸다.
    const directionChange = !!(next & CMD) !== this.readDirection;
    const restart =
      this.state === I2CState.Connected &&
      !this.stop &&
      !this.pendingRestart &&
      (!!(next & RESTART) || directionChange);
    if (restart) {
      this.pendingRestart = !!(next & RESTART);
      if (this.control & IC_RESTART_EN) {
        this.beginStart(true);
      } else {
        this.state = I2CState.Stop;
        this.onStop();
      }
      return;
    }
    this.pendingRestart = false;
    const cmd = this.txFIFO.pull();
    const readMode = !!(cmd & CMD);
    this.stop = !!(cmd & STOP);
    if (readMode) {
      this.onReadByte(!this.stop);
    } else {
      this.onWriteByte(cmd & 0xff);
    }
    // TX FIFO 수준이 바뀌었다. TX_EMPTY는 levelInterrupts가 계산한다.
    this.checkInterrupts();
  }

  /** 진행 중인 전송을 STOP으로 끝낸다. 장치가 `completeStop()`을 부를 때까지 busy다. */
  private beginStop() {
    this.stop = true;
    this.busy = true;
    this.state = I2CState.Stop;
    this.onStop();
  }

  private beginStart(repeated: boolean) {
    this.state = I2CState.Start;
    // 표 484: ACTIVITY는 버스 활동을 잡아 지울 때까지 유지한다
    this.setInterrupts(R_ACTIVITY);
    this.onStart(repeated);
  }

  protected pushRX(value: number) {
    if (this.rxFIFO.full) {
      this.setInterrupts(R_RX_OVER);
      return;
    }
    this.rxFIFO.push(value);
    // RX_FULL은 levelInterrupts가 FIFO 수준으로 계산한다
    this.checkInterrupts();
  }

  /**
   * IC_TAR가 General Call 모드다(표 475: SPECIAL=1, GC_OR_START=0).
   * SPECIAL을 지울 때까지 이 모드에 남고, 쓰기만 할 수 있다.
   */
  private get generalCall() {
    return (this.targetAddress & (SPECIAL | GC_OR_START)) === SPECIAL;
  }

  /** 표 503 ABRT_SBYTE_NORSTRT의 원인: IC_RESTART_EN=0이고 IC_TAR가 START BYTE(SPECIAL=1, GC_OR_START=1)다. */
  private get startByteWithoutRestart() {
    return (
      !(this.control & IC_RESTART_EN) &&
      (this.targetAddress & (SPECIAL | GC_OR_START)) === (SPECIAL | GC_OR_START)
    );
  }

  /**
   * IC_TX_ABRT_SOURCE를 지운다(표 503). 비트 9(ABRT_SBYTE_NORSTRT)는 원인이 그대로면 남는다.
   * 원인은 IC_RESTART_EN=0, SPECIAL=1, GC_OR_START=1이다.
   */
  private clearAbortSource() {
    this.abortSource &= this.startByteWithoutRestart ? ABRT_SBYTE_NORSTRT : 0;
  }

  completeStart() {
    if (this.txFIFO.empty || this.state !== I2CState.Start || this.stop) {
      this.onStop();
      return;
    }
    this.state = I2CState.Connect;
    this.setInterrupts(R_START_DET);
    if (this.startByteWithoutRestart) {
      // 표 503 ABRT_SBYTE_NORSTRT: IC_RESTART_EN=0이면 START BYTE를 보낼 수 없다
      this.abort(ABRT_SBYTE_NORSTRT);
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }
    if (this.generalCall) {
      // 표 475: General Call은 bit 9:0을 무시하고 General Call 주소(0x00, 쓰기)를 보낸다
      this.readDirection = false;
      this.onConnect(0x00, I2CMode.Write);
      return;
    }
    // START BYTE(SPECIAL=1, GC_OR_START=1)는 START BYTE와 반복 START를 모델링하지 않는다.
    // §4.3.6.4와 표 484 RESTART_DET Note: START BYTE 뒤 RESTART에 이어 주소 필드가 온다. 그래서 IC_TAR 주소 연결로 근사한다.
    const mode = this.txFIFO.peek() & CMD ? I2CMode.Read : I2CMode.Write;
    this.readDirection = mode === I2CMode.Read;
    if (this.readDirection && this.masterBits === 10 && !(this.control & IC_RESTART_EN)) {
      // 표 503 ABRT_10B_RD_NORSTRT: 10비트 주소 읽기는 RESTART가 필요하다
      this.abort(ABRT_10B_RD_NORSTRT);
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }
    const addressMask = this.masterBits === 10 ? IC_TAR_ADDRESS_MASK : 0x7f;
    this.onConnect(this.targetAddress & addressMask, mode);
  }

  completeConnect(ack: boolean, nackByte = 0) {
    if (!ack || this.stop) {
      if (!ack) {
        // 표 503 ABRT_GCALL_NOACK: General Call 모드(SPECIAL=1)에서 보낸 General Call에만 해당한다
        if (this.generalCall) {
          this.abort(ABRT_GCALL_NOACK);
        } else if (this.control & IC_10BITADDR_MASTER) {
          this.abort(nackByte === 0 ? ABRT_10ADDR1_NOACK : ABRT_10ADDR2_NOACK);
        } else {
          this.abort(ABRT_7B_ADDR_NOACK);
        }
      }
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }

    this.state = I2CState.Connected;
    this.busy = false;
    // TX_EMPTY_CTRL이 켜져 있으면 전송 완료로 TX_EMPTY가 바뀐다
    this.checkInterrupts();
    this.firstByte = true;
    this.nextCommand();
  }

  completeWrite(ack: boolean) {
    if (!ack || this.stop) {
      if (!ack) {
        this.abort(ABRT_TXDATA_NOACK);
      }
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }

    this.busy = false;
    // TX_EMPTY_CTRL이 켜져 있으면 전송 완료로 TX_EMPTY가 바뀐다
    this.checkInterrupts();
    this.nextCommand();
  }

  completeRead(value: number) {
    const entry = value | (this.firstByte ? FIRST_DATA_BYTE : 0);
    if (this.rxFIFO.full && this.control & RX_FIFO_FULL_HLD_CTRL) {
      // 표 474 RX_FIFO_FULL_HLD_CTRL: RX FIFO가 가득 차면 넘치게 두지 않고 버스를 붙잡는다.
      // CPU가 IC_DATA_CMD를 읽어 자리가 나면 finishRead가 이어 간다.
      this.heldRead = entry;
      return;
    }
    this.finishRead(entry);
  }

  private finishRead(entry: number) {
    this.pushRX(entry);
    if (this.stop) {
      this.state = I2CState.Stop;
      this.onStop();
      return;
    }
    this.firstByte = false;
    this.busy = false;
    // TX_EMPTY_CTRL이 켜져 있으면 전송 완료로 TX_EMPTY가 바뀐다
    this.checkInterrupts();
    this.nextCommand();
  }

  completeStop() {
    this.state = I2CState.Idle;
    this.setInterrupts(R_STOP_DET);
    this.busy = false;
    // TX_EMPTY_CTRL이 켜져 있으면 전송 완료로 TX_EMPTY가 바뀐다
    this.checkInterrupts();
    this.pendingRestart = false;
    if (this.enable & ABORT) {
      // 표 498 ABORT: STOP 뒤에 TX FIFO를 비우고 TX_ABRT를 세운 다음 ABORT를 0으로 돌린다
      this.abort(ABRT_USER_ABRT);
      this.enable &= ~ABORT;
    } else {
      this.nextCommand();
    }
  }

  arbitrationLost() {
    this.state = I2CState.Idle;
    this.busy = false;
    if (this.enable & ABORT) {
      // 버스를 잃어 abort할 전송이 없다. ABORT를 끝내고 원인을 함께 남긴다(가정).
      this.enable &= ~ABORT;
      this.stop = false;
      this.abortSource |= ABRT_USER_ABRT;
    }
    // TX_EMPTY_CTRL이 켜져 있으면 전송 완료로 TX_EMPTY가 바뀐다
    this.checkInterrupts();
    this.abort(ARB_LOST);
  }

  readUint32(offset: number) {
    const tableValue = this.registers.read(offset);
    if (tableValue !== undefined) {
      return tableValue;
    }
    switch (offset) {
      case IC_CON:
        return this.control;
      case IC_TAR:
        return this.targetAddress;
      case IC_SAR:
        return this.slaveAddress;
      case IC_DATA_CMD:
        if (this.rxFIFO.empty) {
          this.setInterrupts(R_RX_UNDER);
          return 0;
        }
        {
          const value = this.rxFIFO.pull();
          // RX_FULL은 levelInterrupts가 FIFO 수준으로 계산한다
          this.checkInterrupts();
          if (this.heldRead !== null) {
            const held = this.heldRead;
            this.heldRead = null;
            this.finishRead(held);
          }
          return value;
        }
      case IC_SS_SCL_HCNT:
        return this.ssClockHighPeriod;
      case IC_SS_SCL_LCNT:
        return this.ssClockLowPeriod;
      case IC_FS_SCL_HCNT:
        return this.fsClockHighPeriod;
      case IC_FS_SCL_LCNT:
        return this.fsClockLowPeriod;
      case IC_RX_TL:
        return this.rxThreshold;
      case IC_TX_TL:
        return this.txThreshold;
      case IC_CLR_INTR:
        this.clearAbortSource();
        // ACTIVITY는 IC_CLR_ACTIVITY와 같이 버스가 유휴일 때만 지운다(가정).
        // 활동 중에 지워도 하드웨어는 진행 중인 활동으로 바로 다시 세운다고 본다.
        return (
          this.clearActivity() |
          this.clearInterrupts(
            R_RX_UNDER |
              R_RX_OVER |
              R_TX_OVER |
              R_RD_REQ |
              R_TX_ABRT |
              R_RX_DONE |
              R_STOP_DET |
              R_START_DET |
              R_GEN_CALL,
          )
        );
      case IC_CLR_RX_UNDER:
        return this.clearInterrupts(R_RX_UNDER);
      case IC_CLR_RX_OVER:
        return this.clearInterrupts(R_RX_OVER);
      case IC_CLR_TX_OVER:
        return this.clearInterrupts(R_TX_OVER);
      case IC_CLR_RD_REQ:
        return this.clearInterrupts(R_RD_REQ);
      case IC_CLR_TX_ABRT:
        this.clearAbortSource();
        return this.clearInterrupts(R_TX_ABRT);
      case IC_CLR_RX_DONE:
        return this.clearInterrupts(R_RX_DONE);
      case IC_CLR_ACTIVITY:
        return this.clearActivity();
      case IC_CLR_STOP_DET:
        return this.clearInterrupts(R_STOP_DET);
      case IC_CLR_START_DET:
        return this.clearInterrupts(R_START_DET);
      case IC_CLR_GEN_CALL:
        return this.clearInterrupts(R_GEN_CALL);
      case IC_ENABLE:
        return this.enable;
      case IC_STATUS:
        return (
          (this.busActive ? MST_ACTIVITY | ACTIVITY : 0) |
          (this.rxFIFO.full ? RFF : 0) |
          (!this.rxFIFO.empty ? RFNE : 0) |
          (this.txFIFO.empty ? TFE : 0) |
          (!this.txFIFO.full ? TFNF : 0)
        );
      case IC_TXFLR:
        return this.txFIFO.itemCount;
      case IC_RXFLR:
        return this.rxFIFO.itemCount;
      case IC_DMA_CR:
        return this.dmaControl;
      case IC_DMA_TDLR:
        return this.dmaTxLevel;
      case IC_DMA_RDLR:
        return this.dmaRxLevel;
      case IC_SDA_HOLD:
        return this.sdaHold;
      case IC_SDA_SETUP:
        return this.sdaSetup;
      case IC_SLV_DATA_NACK_ONLY:
        return this.slaveDataNackOnly;
      case IC_TX_ABRT_SOURCE:
        // 표 503: IC_CLR_TX_ABRT·IC_CLR_INTR 읽기만 지운다. 직접 읽기는 값을 바꾸지 않는다.
        return this.abortSource;
      case IC_ENABLE_STATUS:
        // I2C status - read only. bit 0 reflects IC_ENABLE, bit 1,2 relate to i2c slave mode.
        return this.enable & 0x1;
      case IC_FS_SPKLEN:
        return this.spikelen & 0xff;
      case IC_COMP_PARAM_1:
        // From the datasheet:
        // Note This register is not implemented and therefore reads as 0. If it was implemented it would be a constant read-only
        // register that contains encoded information about the component's parameter settings.
        return 0;
      case IC_COMP_VERSION:
        return 0x3230312a;
      case IC_COMP_TYPE:
        return 0x44570140;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    // 켜져 있을 때 쓰기는 효과가 없다(IC_TAR는 가정)
    if (DISABLED_ONLY_REGISTERS.has(offset) && this.enable & ENABLE) {
      return;
    }
    if (this.registers.write(offset, value)) {
      return;
    }
    switch (offset) {
      case IC_CON:
        value &= IC_CON_WRITE_MASK;
        {
          // 표 474·513: 1~IC_MAX_SPEED_MODE(FAST) 밖의 값은 FAST가 된다
          const speed = (value >> SPEED_SHIFT) & SPEED_MASK;
          if (speed === I2CSpeed.Invalid || speed > I2CSpeed.FastMode) {
            value = (value & ~(SPEED_MASK << SPEED_SHIFT)) | (I2CSpeed.FastMode << SPEED_SHIFT);
          }
        }
        this.control = value;
        // TX_EMPTY_CTRL이 바뀌면 TX_EMPTY가 바뀔 수 있다
        this.checkInterrupts();
        return;

      case IC_TAR:
        this.targetAddress = value & IC_TAR_MASK;
        return;

      case IC_SAR:
        this.slaveAddress = value & 0x3ff;
        return;

      case IC_DATA_CMD:
        if (!(this.enable & ENABLE)) {
          // §4.3.10.2.1: 꺼진 동안 버퍼를 비운 채 유지한다. 이때 쓴 데이터와 명령은 잃는다.
          // 표 484: 꺼지면 TX FIFO는 리셋 상태로 묶여 가득 차지 않는다. 그래서 TX_OVER도 서지 않는다.
          return;
        }
        if (this.interrupts.raw & R_TX_ABRT) {
          // 표 484: TX_ABRT를 지우기 전에는 TX FIFO가 flushed 상태라 쓰기를 받지 않는다.
          // IC_CLR_INTR도 TX_ABRT를 지우므로 같이 푼다(표 487, 가정).
          return;
        }
        if (this.txFIFO.full) {
          this.setInterrupts(R_TX_OVER);
        } else {
          this.txFIFO.push(value);
          this.checkInterrupts();
          this.nextCommand();
        }
        return;

      case IC_SS_SCL_HCNT:
        this.ssClockHighPeriod = Math.max(value & 0xffff, SCL_HCNT_MIN);
        return;

      case IC_SS_SCL_LCNT:
        this.ssClockLowPeriod = Math.max(value & 0xffff, SCL_LCNT_MIN);
        return;

      case IC_FS_SCL_HCNT:
        this.fsClockHighPeriod = Math.max(value & 0xffff, SCL_HCNT_MIN);
        return;

      case IC_FS_SCL_LCNT:
        this.fsClockLowPeriod = Math.max(value & 0xffff, SCL_LCNT_MIN);
        return;

      // 표 502·504·508: 값만 저장한다. hold·setup 타이밍과 slave NACK는 모델링하지 않는다.
      case IC_SDA_HOLD:
        this.sdaHold = value & IC_SDA_HOLD_MASK;
        return;

      case IC_SDA_SETUP:
        this.sdaSetup = value & IC_SDA_SETUP_MASK;
        return;

      case IC_SLV_DATA_NACK_ONLY:
        this.slaveDataNackOnly = value & IC_SLV_DATA_NACK_ONLY_MASK;
        return;

      case IC_RX_TL:
        this.rxThreshold = value & 0xff;
        if (this.rxThreshold > this.rxFIFO.size) {
          this.rxThreshold = this.rxFIFO.size;
        }
        this.checkInterrupts();
        return;

      case IC_TX_TL:
        this.txThreshold = value & 0xff;
        if (this.txThreshold > this.txFIFO.size) {
          this.txThreshold = this.txFIFO.size;
        }
        this.checkInterrupts();
        return;

      case IC_DMA_CR:
        this.dmaControl = value & (TDMAE | RDMAE);
        this.checkInterrupts();
        return;

      case IC_DMA_TDLR:
        this.dmaTxLevel = value & DMA_LEVEL_MASK;
        this.checkInterrupts();
        return;

      case IC_DMA_RDLR:
        this.dmaRxLevel = value & DMA_LEVEL_MASK;
        this.checkInterrupts();
        return;

      case IC_ENABLE: {
        // ABORT bit can only be set by software, not cleared.
        // 표 498: ENABLE이 이미 1일 때만 ABORT를 받는다.
        // 진행 중인 전송이 없으면(Idle) STOP 없이 바로 abort를 끝낸다(가정).
        value &= IC_ENABLE_WRITE_BITS;
        const aborting = this.enable & ABORT;
        const abortRequested = !aborting && !!(value & ABORT) && !!(this.enable & ENABLE);
        const startAbort = abortRequested && this.state !== I2CState.Idle;
        // 같은 쓰기로 ENABLE을 끄면 Idle ABORT는 무시한다(가정)
        const idleAbort = abortRequested && this.state === I2CState.Idle && !!(value & ENABLE);
        value = (value & ~ABORT) | aborting | (startAbort ? ABORT : 0);
        // RX_FIFO_FULL_HLD_CTRL로 붙잡은 바이트는 CPU가 읽어야 끝난다. 끄거나 ABORT하면 읽을 CPU를 기다릴 수 없으므로
        // 그 바이트를 버리고 전송을 STOP으로 끝낸다(가정: 비활성화도 ABORT처럼 STOP을 낸다).
        const stopHeld = this.heldRead !== null && (!(value & ENABLE) || startAbort);
        let stopStarted = false;
        if (stopHeld) {
          this.heldRead = null;
        }
        // 지우기가 켜진 enable로 TX_EMPTY를 계산해 라인을 잠시 올리지 않도록 먼저 반영한다.
        this.enable = value;
        if (!(value & ENABLE)) {
          this.txFIFO.reset();
          this.rxFIFO.reset();
          this.heldRead = null;
          if (stopHeld) {
            // STOP_DET가 꺼진 뒤에 서지 않도록 상태 비트를 지우기 전에 끝낸다
            stopStarted = true;
            this.beginStop();
          }
          // 표 484: 꺼지면 FIFO가 비워지고 상태 비트가 지워진다
          this.interrupts.clear(DISABLE_CLEARED_INTERRUPTS);
          // 표 503: TX_FLUSH_CNT는 비활성화 때 0이 된다
          this.abortSource &= ~(TX_FLUSH_CNT_MASK << TX_FLUSH_CNT_SHIFT);
        }
        if (idleAbort) {
          // §4.3.10.4.1 4단계의 M_TX_ABRT 대기가 끝나도록 TX_ABRT를 세운다
          this.abort(ABRT_USER_ABRT);
        }
        if (startAbort) {
          // 현재 전송을 마치면 STOP을 낸다. 전송 중인 바이트가 없으면(버스만 잡은 상태) 바로 STOP을 낸다.
          this.stop = true;
          if (!stopStarted && (stopHeld || !this.busy)) {
            this.beginStop();
          }
        }
        // TX_EMPTY·RX_FULL은 enable과 FIFO 수준을 따른다
        this.checkInterrupts();
        this.nextCommand(); // TX_CMD_BLOCK may have changed
        return;
      }

      case IC_FS_SPKLEN:
        this.spikelen = Math.max(value & 0xff, FS_SPKLEN_MIN);
        return;

      default:
        super.writeUint32(offset, value);
    }
  }
}
