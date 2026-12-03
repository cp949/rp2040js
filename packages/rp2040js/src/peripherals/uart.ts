import { RP2040 } from '../rp2040.js';
import { FIFO } from '../utils/fifo.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';
import { RegisterTable } from './register-table.js';

const UARTDR = 0x0;
// 읽으면 UARTRSR, 쓰면 UARTECR다.
const UARTRSR = 0x4;
const UARTFR = 0x18;
const UARTILPR = 0x20;
const UARTIBRD = 0x24;
const UARTFBRD = 0x28;
const UARTLCR_H = 0x2c;
const UARTCR = 0x30;
// UARTCR에서 쓸 수 있는 비트(표 417): CTSEN~LBE[15:7], SIRLP·SIREN·UARTEN[2:0]. [6:3]은 예약이다.
const UARTCR_WRITE_BITS = 0xff87;
const UARTIFLS = 0x34;
const UARTIMSC = 0x38;
const UARTIRIS = 0x3c;
const UARTIMIS = 0x40;
const UARTICR = 0x44;
const UART_INT_MASK = 0x7ff;
const UARTDMACR = 0x48;
const UARTPERIPHID0 = 0xfe0;
const UARTPERIPHID1 = 0xfe4;
const UARTPERIPHID2 = 0xfe8;
const UARTPERIPHID3 = 0xfec;
const UARTPCELLID0 = 0xff0;
const UARTPCELLID1 = 0xff4;
const UARTPCELLID2 = 0xff8;
const UARTPCELLID3 = 0xffc;

// UARTFR bits:
const TXFE = 1 << 7;
const RXFF = 1 << 6;
const TXFF = 1 << 5;
const RXFE = 1 << 4;
const BUSY = 1 << 3;

// UARTRSR bits:
const RSR_OE = 1 << 3;

// UARTLCR_H bits:
const STP2 = 1 << 3;
const PEN = 1 << 1;
const FEN = 1 << 4;

// UARTCR bits:
const RXE = 1 << 9;
const TXE = 1 << 8;
const UARTEN = 1 << 0;
const LBE = 1 << 7;

// UARTDMACR bits (데이터시트 §4.2.8 Table 460)
const RXDMAE = 1 << 0;
const TXDMAE = 1 << 1;
const DMAONERR = 1 << 2;
const DMACR_MASK = RXDMAE | TXDMAE | DMAONERR;

// Interrupt bits
const UARTOEINTR = 1 << 10;
const UARTTXINTR = 1 << 5;
const UARTRXINTR = 1 << 4;
const UARTRTINTR = 1 << 6;

// 수신 시간 초과는 마지막 문자를 받은 뒤 32비트 시간 동안 새 문자가 없을 때 켜진다(§4.2.6.4, 412쪽).
const RX_TIMEOUT_BITS = 32;

// RX FIFO 항목에서 오버런을 나타내는 비트(데이터시트 표 443, UARTDR 비트 11)
const DR_OE = 1 << 11;

// 데이터시트 §4.2.2.4, §4.2.2.5: TX·RX FIFO는 각각 32칸이다. FEN=0이면 1칸이다.
const FIFO_DEPTH = 32;

// UARTIFLS(데이터시트 표 455). 리셋값은 RXIFLSEL=0b010, TXIFLSEL=0b010이다.
const IFLS_RESET = 0x12;
const IFLS_MASK = 0x3f;
const TXIFLSEL_MASK = 0x7;
const RXIFLSEL_SHIFT = 3;
const RXIFLSEL_MASK = 0x7;
// IFLSEL별 인터럽트 기준(FIFO 칸 수). TX는 이하, RX는 이상이다. 1/8, 1/4, 1/2, 3/4, 7/8이다.
// 0b101~0b111은 reserved라 7/8로 둔다.
const INTERRUPT_LEVELS = [4, 8, 16, 24, 28];

export interface IUARTDMAChannels {
  rx: DREQChannel;
  tx: DREQChannel;
}

export class RPUART extends BasePeripheral implements Peripheral {
  private ctrlRegister = RXE | TXE;
  // 적외선 저전력 분주기(표 421 ILPDVSR[7:0])는 IrDA를 모델링하지 않아 저장만 한다.
  private readonly registers = new RegisterTable([{ offset: UARTILPR, writeMask: 0xff }]);
  private lineCtrlRegister = 0;
  private dmaControlRegister = 0;
  private rxFIFO = new FIFO(FIFO_DEPTH);
  private txFIFO = new FIFO(FIFO_DEPTH);
  /**
   * UARTRIS가 raw, UARTIMSC가 enable, UARTMIS가 status다. force가 없다.
   * UARTICR에 쓰면 raw를 지운다.
   */
  readonly interrupts: InterruptRegisters;
  /**
   * 마지막으로 확인한 TX FIFO가 인터럽트 기준 이하였으면 true.
   * TXINTR는 이 값이 false에서 true로 바뀔 때만 켜진다.
   */
  private txLevelMet = true;
  /**
   * 마지막으로 확인한 RX FIFO가 인터럽트 기준 이상이었으면 true.
   * RXINTR는 이 값이 false에서 true로 바뀔 때만 켜진다.
   */
  private rxLevelMet = false;
  private fifoLevelSelect = IFLS_RESET;
  /** UARTIBRD·UARTFBRD에 쓴 값. LCR_H를 쓸 때 아래 반영값이 된다. */
  private intDivisor = 0;
  private fracDivisor = 0;
  /** LCR_H 쓰기로 반영한 분주기. 보율과 프레임 시간이 쓴다. */
  private latchedIntDivisor = 0;
  private latchedFracDivisor = 0;
  /** 시프트 레지스터가 프레임을 내보내는 중이면 true */
  private txShifting = false;
  private txShiftByte = 0;
  private readonly txAlarm;
  /** 수신 시간 초과(RTINTR) 알람. 마지막 문자를 받은 뒤 32비트 시간에 울린다. */
  private readonly rxTimeoutAlarm;
  /** 시간 초과 알람이 예약돼 있으면 true. 울렸거나 취소됐으면 false다. */
  private rxTimeoutArmed = false;
  /** 마지막으로 문자를 받은 시각(ns). 보율이 바뀌면 이 시각을 기준으로 남은 시간을 다시 계산한다. */
  private lastRxNanos = 0;
  /** UARTRSR.OE. UARTECR 쓰기로만 지워진다. */
  private rsrOverrun = false;
  /** 오버런이 났고 아직 FIFO에 복사하지 않은 상태. 다음에 FIFO에 들어가는 문자의 UARTDR.OE가 된다. */
  private dataOverrun = false;

  public onByte?: (value: number) => void;
  public onBaudRateChange?: (baudRate: number) => void;

  constructor(
    rp2040: RP2040,
    name: string,
    readonly irq: number,
    readonly dreq: IUARTDMAChannels,
  ) {
    super(rp2040, name);
    this.interrupts = new InterruptRegisters(
      (line, level) => this.rp2040.setInterrupt(line, level),
      {
        bits: UART_INT_MASK,
        intr: UARTIRIS,
        groups: [{ irq, enable: UARTIMSC, status: UARTIMIS }],
        clear: [UARTICR],
      },
    );
    // FEN=0이 리셋 상태이므로 FIFO는 1칸이다.
    this.rxFIFO.capacity = 1;
    this.txFIFO.capacity = 1;
    this.txAlarm = rp2040.clock.createAlarm(() => this.txFrameDone());
    this.rxTimeoutAlarm = rp2040.clock.createAlarm(() => this.rxTimeout());
    rp2040.clocks.onChange('peri', () => this.clkPeriChanged());
  }

  /**
   * 레지스터, FIFO, 전송 중인 프레임, DMA 요청을 리셋 상태로 되돌린다.
   * `onByte`와 `onBaudRateChange` 같은 호스트 콜백은 유지한다.
   */
  reset() {
    this.txAlarm.cancel();
    this.cancelRxTimeout();
    this.txShifting = false;
    this.ctrlRegister = RXE | TXE;
    this.registers.reset();
    this.lineCtrlRegister = 0;
    this.dmaControlRegister = 0;
    this.fifoLevelSelect = IFLS_RESET;
    this.intDivisor = 0;
    this.fracDivisor = 0;
    this.latchedIntDivisor = 0;
    this.latchedFracDivisor = 0;
    this.rsrOverrun = false;
    this.dataOverrun = false;
    this.rxFIFO.capacity = 1;
    this.txFIFO.capacity = 1;
    // 데이터시트 표 457: TXRIS 리셋값은 0이다. 빈 FIFO는 기준 이하이므로 다음 쓰기 전까지 TXINTR가 꺼져 있다.
    this.txLevelMet = true;
    this.rxLevelMet = false;
    this.interrupts.reset();
    this.updateDMARequests();
  }

  get enabled() {
    return !!(this.ctrlRegister & UARTEN);
  }

  get txEnabled() {
    return !!(this.ctrlRegister & TXE);
  }

  get rxEnabled() {
    return !!(this.ctrlRegister & RXE);
  }

  get fifosEnabled() {
    return !!(this.lineCtrlRegister & FEN);
  }

  /**
   * Number of bits per UART character
   */
  get wordLength() {
    switch ((this.lineCtrlRegister >>> 5) & 0x3) {
      case 0b00:
        return 5;
      case 0b01:
        return 6;
      case 0b10:
        return 7;
      case 0b11:
        return 8;
    }
  }

  get baudDivider() {
    return this.latchedIntDivisor + this.latchedFracDivisor / 64;
  }

  get baudRate() {
    return Math.round(this.rp2040.clocks.frequency('peri') / (this.baudDivider * 16));
  }

  /** Re-reports the baud rate, unless the firmware has not set the divider yet. */
  private clkPeriChanged() {
    if (this.rxTimeoutArmed) {
      this.scheduleRxTimeout();
    }
    if (this.baudDivider) {
      this.onBaudRateChange?.(this.baudRate);
    }
  }

  /**
   * DMA 요청(DREQ)을 UART 상태에 맞춘다. 데이터시트 §4.2.5:
   * - UARTRXDMASREQ: RXDMAE가 1이고 RX FIFO에 문자가 하나 이상 있을 때 켜진다.
   * - UARTTXDMASREQ: TXDMAE가 1이고 TX FIFO에 빈 칸이 하나 이상 있을 때 켜진다.
   * - UART가 꺼지면(UARTEN=0) 모든 요청이 꺼진다.
   * 에뮬레이터의 DREQ는 단일 요청 하나뿐이라 버스트 요청(BREQ)과 DMACLR은 다루지 않는다.
   * DMAONERR는 오류 인터럽트(UARTEINTR)가 없는 모델이라 저장만 한다.
   */
  private updateDMARequests() {
    const { dreq } = this.rp2040;
    dreq.set(
      this.dreq.rx,
      this.enabled && !!(this.dmaControlRegister & RXDMAE) && !this.rxFIFO.empty,
    );
    dreq.set(
      this.dreq.tx,
      this.enabled && !!(this.dmaControlRegister & TXDMAE) && !this.txFIFO.full,
    );
  }

  /**
   * FEN에 맞춰 두 FIFO의 깊이를 정한다. 깊이가 바뀌면 FIFO에 있던 문자는 버려진다.
   * 데이터시트는 FEN을 바꾸는 순서를 UART를 끈 상태로 제한하므로 이 경우만 영향이 있다.
   */
  private updateFifoDepth() {
    const depth = this.fifosEnabled ? FIFO_DEPTH : 1;
    if (this.rxFIFO.capacity === depth) {
      return;
    }
    this.rxFIFO.capacity = depth;
    this.txFIFO.capacity = depth;
    // 용량을 바꾸면 FIFO의 문자가 모두 사라진다. 비었으므로 시간 초과 조건도 없다.
    this.cancelRxTimeout();
    this.updateTxInterrupt();
    this.updateRxInterrupt();
    this.updateDMARequests();
  }

  /**
   * UARTLCR은 30비트이고 UARTLCR_H, UARTIBRD, UARTFBRD로 접근한다(§4.2.3.2, 407쪽).
   * pico-sdk는 더미 LCR_H 쓰기로 분주기를 반영시킨다(uart_set_baudrate, 414쪽). 그래서 LCR_H를 쓸 때 반영한다.
   * 반영한 분주기가 바뀌면 보율 변경을 알린다.
   */
  private latchDivisors() {
    if (
      this.latchedIntDivisor === this.intDivisor &&
      this.latchedFracDivisor === this.fracDivisor
    ) {
      return;
    }
    this.latchedIntDivisor = this.intDivisor;
    this.latchedFracDivisor = this.fracDivisor;
    this.clkPeriChanged();
  }

  /**
   * 한 프레임을 내보내는 데 걸리는 시간(ns)을 돌려준다. IBRD가 0이면 0을 돌려준다.
   * 프레임은 시작 비트 1개, 데이터 비트, 패리티 비트(PEN), 정지 비트 1~2개(STP2)다.
   * 비트 하나는 16 x 분주기 개의 clk_peri 주기다(데이터시트 §4.2.3.2).
   */
  private get frameNanos() {
    if (!this.latchedIntDivisor) {
      return 0;
    }
    const bits =
      1 +
      (5 + ((this.lineCtrlRegister >>> 5) & 0x3)) +
      (this.lineCtrlRegister & PEN ? 1 : 0) +
      (this.lineCtrlRegister & STP2 ? 2 : 1);
    return (bits * 16 * this.baudDivider * 1e9) / this.rp2040.clocks.frequency('peri');
  }

  /**
   * 시프트 레지스터가 비어 있고 UARTEN·TXE가 켜져 있으면 TX FIFO의 다음 문자를 시프트 레지스터로 옮겨
   * 프레임 시간 뒤에 내보낸다. 분주기가 없으면 시간을 계산할 수 없어 바로 내보낸다.
   * 데이터시트 표 449 BUSY: UART가 꺼져 있어도 FIFO에 문자가 있으면 BUSY가 켜지지만 전송은 시작하지 않는다.
   */
  private startTransmit() {
    while (!this.txShifting && this.enabled && this.txEnabled && !this.txFIFO.empty) {
      const value = this.txFIFO.pull();
      const nanos = this.frameNanos;
      if (nanos) {
        this.txShiftByte = value;
        this.txShifting = true;
        this.txAlarm.schedule(nanos);
      } else {
        this.emitByte(value);
      }
    }
    this.updateTxInterrupt();
    this.updateDMARequests();
  }

  private txFrameDone() {
    this.txShifting = false;
    this.emitByte(this.txShiftByte);
    this.startTransmit();
  }

  /**
   * 내보낸 문자를 처리한다. LBE=1이면 UARTTXD가 UARTRXD로 연결돼 RX로 돌아온다(§4.2.3.2.6, 409쪽).
   * 돌아온 문자는 외부로 보내지 않는다(가정). SPI의 LBM과 같다. 받는 쪽은 단어 길이 밖의 비트를 버린다.
   */
  private emitByte(value: number) {
    if (this.ctrlRegister & LBE) {
      const bits = 5 + ((this.lineCtrlRegister >>> 5) & 0x3);
      this.feedByte(value & ((1 << bits) - 1));
      return;
    }
    this.onByte?.(value);
  }

  /**
   * TXINTR는 TX FIFO가 기준 이하가 되는 순간 켜지고, 기준을 넘기면 꺼진다.
   * UARTICR로 지운 뒤에는 FIFO가 기준을 다시 가로지를 때까지 꺼져 있다.
   * 기준은 FIFO를 켜면 UARTIFLS.TXIFLSEL이 정하고, 끄면 holding register가 비었을 때다.
   * 데이터시트 §4.2.6.3 Note: 리셋 뒤 데이터를 쓰기 전에는 켜지지 않는다.
   */
  private updateTxInterrupt(alsoClear = 0) {
    const txLevelSelect = Math.min(this.fifoLevelSelect & TXIFLSEL_MASK, 4);
    const level = this.fifosEnabled ? INTERRUPT_LEVELS[txLevelSelect] : 0;
    const met = this.txFIFO.itemCount <= level;
    // 기준을 넘으면 TXINTR를 끄고, 기준 아래로 새로 내려오면 켠다. 그대로면 건드리지 않는다.
    // `alsoClear` 비트를 같이 지워 어느 경우든 IRQ 라인은 한 번만 보낸다.
    const touchTx = !met || !this.txLevelMet;
    this.interrupts.assign(alsoClear | (touchTx ? UARTTXINTR : 0), met && touchTx ? UARTTXINTR : 0);
    this.txLevelMet = met;
  }

  /**
   * RXINTR는 RX FIFO가 기준 이상이 되는 순간 켜지고, 기준보다 적어지면 꺼진다(§4.2.6.2, 412쪽).
   * UARTICR로 지운 뒤에는 FIFO가 기준을 다시 가로지를 때까지 꺼져 있다.
   * 기준은 FIFO를 켜면 UARTIFLS.RXIFLSEL이 정하고, 끄면 문자 하나다.
   * 기준에 못 미치는 문자는 수신 시간 초과(RTINTR)가 읽게 한다.
   */
  private updateRxInterrupt() {
    const rxLevelSelect = Math.min((this.fifoLevelSelect >> RXIFLSEL_SHIFT) & RXIFLSEL_MASK, 4);
    const level = this.fifosEnabled ? INTERRUPT_LEVELS[rxLevelSelect] : 1;
    const met = this.rxFIFO.itemCount >= level;
    const touchRx = !met || !this.rxLevelMet;
    this.interrupts.assign(touchRx ? UARTRXINTR : 0, met && touchRx ? UARTRXINTR : 0);
    this.rxLevelMet = met;
  }

  /**
   * 32비트 시간(ns). 비트 하나는 16 x 분주기 개의 clk_peri 주기다(§4.2.3.2).
   * 분주기를 반영하지 않았으면 시간을 계산할 수 없어 0을 돌려준다.
   */
  private get rxTimeoutNanos() {
    if (!this.latchedIntDivisor) {
      return 0;
    }
    return (RX_TIMEOUT_BITS * 16 * this.baudDivider * 1e9) / this.rp2040.clocks.frequency('peri');
  }

  /**
   * 마지막 문자를 받은 시각에서 32비트 시간 뒤로 알람을 맞춘다. 보율이 바뀌면 같은 기준 시각으로 다시 맞춘다.
   * 분주기가 없으면 시간 초과를 세지 않는다(가정). 이미 시간이 지났으면 바로 처리한다.
   */
  private scheduleRxTimeout() {
    const period = this.rxTimeoutNanos;
    if (!period) {
      this.cancelRxTimeout();
      return;
    }
    const remaining = this.lastRxNanos + period - this.rp2040.clock.nanos;
    if (remaining <= 0) {
      this.rxTimeoutAlarm.cancel();
      this.rxTimeout();
      return;
    }
    this.rxTimeoutArmed = true;
    this.rxTimeoutAlarm.schedule(remaining);
  }

  /** 대기 중인 시간 초과를 취소하고 RTRIS를 내린다. */
  private cancelRxTimeout() {
    this.rxTimeoutAlarm.cancel();
    this.rxTimeoutArmed = false;
    this.interrupts.assign(UARTRTINTR, 0);
  }

  /**
   * RTINTR는 RX FIFO가 비어 있지 않은 채 새 문자가 32비트 시간 동안 없을 때 켜진다(§4.2.6.4, 412쪽).
   * FIFO를 읽어 모두 비우거나 UARTICR로 지우면 내려간다. 켜진 뒤에는 새 문자를 받을 때까지 다시 켜지지 않는다.
   * 가정:
   * - FIFO를 읽어도 시간을 다시 세지 않는다. 원문은 문자를 받는 경우만 적는다.
   * - FIFO를 꺼도(한 칸) 같은 조건을 쓴다. 원문은 FIFO 사용 여부로 나누지 않고 "holding register"를 읽는 경우도 적는다.
   * - UARTEN이 꺼져 있으면 켜지 않는다.
   */
  private rxTimeout() {
    this.rxTimeoutArmed = false;
    if (this.enabled && !this.rxFIFO.empty) {
      this.interrupts.set(UARTRTINTR);
    }
  }

  get flags() {
    const busy = this.txShifting || !this.txFIFO.empty;
    return (
      (this.txFIFO.empty ? TXFE : 0) |
      (this.rxFIFO.full ? RXFF : 0) |
      (this.txFIFO.full ? TXFF : 0) |
      (this.rxFIFO.empty ? RXFE : 0) |
      (busy ? BUSY : 0)
    );
  }

  /**
   * 호스트가 UART로 문자를 보낸다. UARTEN이나 RXE가 꺼져 있으면 받지 않는다.
   * RX FIFO가 가득 차 있으면 문자를 버리고 UARTRSR.OE와 OEINTR를 켠다.
   * 데이터시트 §4.2.3.2.4: 오버런 상태는 자리가 난 뒤 다음에 들어오는 문자와 함께 FIFO에 복사된다.
   */
  feedByte(value: number) {
    if (!this.enabled || !this.rxEnabled) {
      return;
    }
    // 가득 차서 버리는 문자도 받은 문자다. 시간 초과를 처음부터 다시 센다.
    this.lastRxNanos = this.rp2040.clock.nanos;
    this.scheduleRxTimeout();
    if (this.rxFIFO.full) {
      this.rsrOverrun = true;
      this.dataOverrun = true;
      this.interrupts.set(UARTOEINTR);
      return;
    }
    this.rxFIFO.push((value & 0xff) | (this.dataOverrun ? DR_OE : 0));
    this.dataOverrun = false;
    this.updateRxInterrupt();
    this.updateDMARequests();
  }

  readUint32(offset: number) {
    const tableValue = this.registers.read(offset);
    if (tableValue !== undefined) {
      return tableValue;
    }
    switch (offset) {
      case UARTDR: {
        const value = this.rxFIFO.pull();
        if (this.rxFIFO.empty) {
          this.cancelRxTimeout();
        }
        this.updateRxInterrupt();
        this.updateDMARequests();
        return value;
      }
      case UARTRSR:
        return this.rsrOverrun ? RSR_OE : 0;
      case UARTFR:
        return this.flags;
      case UARTIBRD:
        return this.intDivisor;
      case UARTFBRD:
        return this.fracDivisor;
      case UARTLCR_H:
        return this.lineCtrlRegister;
      case UARTCR:
        return this.ctrlRegister;
      case UARTIFLS:
        return this.fifoLevelSelect;
      case UARTDMACR:
        return this.dmaControlRegister;
      case UARTPERIPHID0:
        return 0x11;
      case UARTPERIPHID1:
        return 0x10;
      case UARTPERIPHID2:
        return 0x34;
      case UARTPERIPHID3:
        return 0x00;
      case UARTPCELLID0:
        return 0x0d;
      case UARTPCELLID1:
        return 0xf0;
      case UARTPCELLID2:
        return 0x05;
      case UARTPCELLID3:
        return 0xb1;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    if (this.registers.write(offset, value)) {
      return;
    }
    switch (offset) {
      case UARTDR:
        // TX FIFO가 가득 찬 채로 쓴 문자는 버려진다.
        if (!this.txFIFO.full) {
          this.txFIFO.push(value & 0xff);
          // 문자가 FIFO에 들어간 상태를 먼저 반영한다.
          // FEN=0에서 holding register가 찼다가 시프트 레지스터로 비는 순간 TXINTR가 켜진다(§4.2.6.3 Note).
          this.updateTxInterrupt();
        }
        this.startTransmit();
        break;

      case UARTRSR:
        // UARTECR: 어떤 값을 써도 오류 비트가 모두 지워진다.
        this.rsrOverrun = false;
        break;

      case UARTIBRD:
        this.intDivisor = value & 0xffff;
        break;

      case UARTFBRD:
        this.fracDivisor = value & 0x3f;
        break;

      case UARTLCR_H:
        this.lineCtrlRegister = value & 0xff;
        this.latchDivisors();
        this.updateFifoDepth();
        break;

      case UARTCR:
        this.ctrlRegister = value & UARTCR_WRITE_BITS;
        this.startTransmit();
        break;

      case UARTIFLS:
        this.fifoLevelSelect = value & IFLS_MASK;
        this.updateTxInterrupt();
        this.updateRxInterrupt();
        break;

      case UARTDMACR:
        this.dmaControlRegister = value & DMACR_MASK;
        this.updateDMARequests();
        break;

      default:
        super.writeUint32(offset, value);
    }
  }
}
