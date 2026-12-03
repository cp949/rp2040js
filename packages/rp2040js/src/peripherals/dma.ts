import { PacingTimer } from '../dma-pacing.js';
import { DMASequence } from '../dma-sequence.js';
import { DMASniffer } from '../dma-sniffer.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { swap16, swap32 } from '../utils/bit.js';
import { InterruptRegisters, standardGroup } from './interrupt-registers.js';
import { atomicUpdate, BasePeripheral, Peripheral } from './peripheral.js';

export enum DREQChannel {
  DREQ_PIO0_TX0,
  DREQ_PIO0_TX1,
  DREQ_PIO0_TX2,
  DREQ_PIO0_TX3,
  DREQ_PIO0_RX0,
  DREQ_PIO0_RX1,
  DREQ_PIO0_RX2,
  DREQ_PIO0_RX3,
  DREQ_PIO1_TX0,
  DREQ_PIO1_TX1,
  DREQ_PIO1_TX2,
  DREQ_PIO1_TX3,
  DREQ_PIO1_RX0,
  DREQ_PIO1_RX1,
  DREQ_PIO1_RX2,
  DREQ_PIO1_RX3,
  DREQ_SPI0_TX,
  DREQ_SPI0_RX,
  DREQ_SPI1_TX,
  DREQ_SPI1_RX,
  DREQ_UART0_TX,
  DREQ_UART0_RX,
  DREQ_UART1_TX,
  DREQ_UART1_RX,
  DREQ_PWM_WRAP0,
  DREQ_PWM_WRAP1,
  DREQ_PWM_WRAP2,
  DREQ_PWM_WRAP3,
  DREQ_PWM_WRAP4,
  DREQ_PWM_WRAP5,
  DREQ_PWM_WRAP6,
  DREQ_PWM_WRAP7,
  DREQ_I2C0_TX,
  DREQ_I2C0_RX,
  DREQ_I2C1_TX,
  DREQ_I2C1_RX,
  DREQ_ADC,
  DREQ_XIP_STREAM,
  DREQ_XIP_SSITX,
  DREQ_XIP_SSIRX,
  DREQ_MAX,
}

enum TREQ {
  Timer0 = 0x3b,
  Timer1 = 0x3c,
  Timer2 = 0x3d,
  Timer3 = 0x3e,
  Permanent = 0x3f,
}

// Per-channel registers
const CHn_READ_ADDR = 0x000; // DMA Channel n Read Address pointer
const CHn_WRITE_ADDR = 0x004; // DMA Channel n Write Address pointer
const CHn_TRANS_COUNT = 0x008; // DMA Channel n Transfer Count
const CHn_CTRL_TRIG = 0x00c; // DMA Channel n Control and Status
const CHn_AL1_CTRL = 0x010; // Alias for channel n CTRL register
const CHn_AL1_READ_ADDR = 0x014; // Alias for channel n READ_ADDR register
const CHn_AL1_WRITE_ADDR = 0x018; // Alias for channel n WRITE_ADDR register
const CHn_AL1_TRANS_COUNT_TRIG = 0x01c; // Alias for channel n TRANS_COUNT register
const CHn_AL2_CTRL = 0x020; // Alias for channel n CTRL register
const CHn_AL2_TRANS_COUNT = 0x024; // Alias for channel n TRANS_COUNT register
const CHn_AL2_READ_ADDR = 0x028; // Alias for channel n READ_ADDR register
const CHn_AL2_WRITE_ADDR_TRIG = 0x02c; // Alias for channel n WRITE_ADDR register
const CHn_AL3_CTRL = 0x030; // Alias for channel n CTRL register
const CHn_AL3_WRITE_ADDR = 0x034; // Alias for channel n WRITE_ADDR register
const CHn_AL3_TRANS_COUNT = 0x038; // Alias for channel n TRANS_COUNT register
const CHn_AL3_READ_ADDR_TRIG = 0x03c; // Alias for channel n READ_ADDR register
const CHn_DBG_CTDREQ = 0x800;
const CHn_DBG_TCR = 0x804;
// DBG_CTDREQ는 5:0이다(표 152). 데이터시트가 포화값을 말하지 않아 필드 폭의 최댓값으로 정했다.
const MAX_CREDIT = 63;
const CHANNEL_REGISTERS_SIZE = 12 * 0x40;
const CHANNEL_REGISTERS_MASK = 0x83f;

// General DMA registers
const INTR = 0x400; // Interrupt Status (raw)
const INTE0 = 0x404; // Interrupt Enables for IRQ 0 (INTF0·INTS0은 +4, +8)
const INTS0 = 0x40c; // Interrupt Status for IRQ 0
const INTE1 = 0x414; // Interrupt Enables for IRQ 1 (INTF1·INTS1은 +4, +8)
const INTS1 = 0x41c; // Interrupt Status (masked) for IRQ 1
const TIMER0 = 0x420; // Pacing (X/Y) Fractional Timer
const TIMER1 = 0x424; // Pacing (X/Y) Fractional Timer
const TIMER2 = 0x428; // Pacing (X/Y) Fractional Timer
const TIMER3 = 0x42c; // Pacing (X/Y) Fractional Timer
const MULTI_CHAN_TRIGGER = 0x430; // Trigger one or more channels simultaneously
const FIFO_LEVELS = 0x440; // Debug RAF, WAF, TDF levels
const CHAN_ABORT = 0x444; // Abort an in-progress transfer sequence on one or more channels
const N_CHANNELS = 0x448;

// CHn_CTRL_TRIG bits
const AHB_ERROR = 1 << 31;
const READ_ERROR = 1 << 30;
const WRITE_ERROR = 1 << 29;
const BUSY = 1 << 24;
const SNIFF_EN = 1 << 23;
const BSWAP = 1 << 22;
const IRQ_QUIET = 1 << 21;
const TREQ_SEL_MASK = 0x3f;
const TREQ_SEL_SHIFT = 15;
const CHAIN_TO_MASK = 0xf;
const CHAIN_TO_SHIFT = 11;
const RING_SEL = 1 << 10;
const RING_SIZE_MASK = 0xf;
const RING_SIZE_SHIFT = 6;
const INCR_WRITE = 1 << 5;
const INCR_READ = 1 << 4;
const DATA_SIZE_MASK = 0x3;
const DATA_SIZE_SHIFT = 2;
const EN = 1 << 0;
const CHn_CTRL_TRIG_WRITE_MASK = 0xffffff;
const CHn_CTRL_TRIG_WC_MASK = READ_ERROR | WRITE_ERROR;

/**
 * 접근 하나가 버스 오류를 냈는지 판단한다. `faults`는 그 접근 전후로 `RP2040.busFaults`가 늘어난 수다.
 * bus.ts는 32비트 비정렬 접근을 폴트로 1 센다. 코어 HardFault용으로, 내림 정렬한 워드에 접근하면서 센다.
 * DMA는 비정렬 주소를 오류로 보지 않으므로 그 1을 뺀다. 비정렬이면서 매핑도 안 된 주소는 2가 늘어 오류로 남는다.
 * 16·8비트 비정렬은 bus.ts가 세지 않아 보정할 것이 없다.
 */
function busAccessFailed(faults: number, address: number, dataSize: number) {
  const alignmentFault = dataSize === 4 && address & 3 ? 1 : 0;
  return faults - alignmentFault > 0;
}

export class RPDMAChannel {
  private ctrl = 0;
  private readAddr = 0;
  private writeAddr = 0;
  /** DREQ 신용 카운터(DBG_CTDREQ 5:0). TREQ_SEL이 고른 펄스 신호의 펄스를 센다. 레벨 신호를 고른 채널은 0이다. */
  private credit = 0;
  private transCountReload = 0;
  private treqValue = 0;
  private dataSize = 1;
  private chainTo = 0;
  private ringMask = 0;
  private readFn: (address: number) => number = () => 0;
  private writeFn: (address: number, data: number) => void = () => {};
  /** 채널 BSWAP이 켜졌을 때 읽은 데이터에 적용하는 바이트 순서 바꾸기. 8비트 전송은 없다. */
  private swapFn: ((data: number) => number) | undefined;
  private readonly sequence: DMASequence;

  constructor(
    readonly dma: RPDMA,
    readonly rp2040: RP2040,
    readonly index: number,
  ) {
    this.sequence = new DMASequence({
      clock: rp2040.clock,
      enabled: () => !!(this.ctrl & EN),
      moveOne: () => this.moveOne(),
      nextDelay: () => this.nextDelay(),
      onComplete: () => this.complete(),
    });
    this.reset();
  }

  /** TRANS_COUNT에 쓴 값으로 전송 시퀀스를 시작한다. EN이 꺼졌거나 이미 BUSY이면 무시한다. */
  start() {
    this.sequence.start(this.transCountReload);
  }

  get treq() {
    return this.treqValue;
  }

  /**
   * 데이터를 한 번 읽고 쓰고 주소를 증가시킨다. 남은 전송 수는 `DMASequence`가 줄인다.
   * 읽기나 쓰기가 버스 오류를 내면 그 전송을 통째로 실패로 본다. 주소·개수·sniffer 입력을 모두 그대로 두고
   * 오류 비트와 채널 인터럽트 플래그를 올린 뒤 false를 돌려준다. 읽기가 실패하면 쓰기는 하지 않는다.
   */
  private moveOne(): boolean {
    const { rp2040, ctrl, dataSize, ringMask } = this;
    // 신용은 전송을 낼 때 하나 줄고, 전송이 실패해도 돌려주지 않는다(§2.5.3.2).
    if (this.credit > 0) {
      this.credit--;
    }
    const readAddr = this.readAddr;
    const readFaults = rp2040.busFaults;
    let data = this.readFn(readAddr);
    if (busAccessFailed(rp2040.busFaults - readFaults, readAddr, dataSize)) {
      this.failTransfer(READ_ERROR);
      return false;
    }
    if (this.swapFn) {
      data = this.swapFn(data);
    }
    const writeAddr = this.writeAddr;
    const writeFaults = rp2040.busFaults;
    this.writeFn(writeAddr, data);
    if (busAccessFailed(rp2040.busFaults - writeFaults, writeAddr, dataSize)) {
      this.failTransfer(WRITE_ERROR);
      return false;
    }
    if (ctrl & SNIFF_EN) {
      this.dma.sniffer.feed(this.index, data, dataSize * 8);
    }
    if (ctrl & INCR_READ) {
      if (ringMask && !(ctrl & RING_SEL)) {
        // 비트 31이 1인 주소에서 & | 결과가 음수가 되지 않게 부호 없는 값으로 저장한다.
        // 에뮬레이터는 DMA의 SIO 접근을 막지 않아 이런 주소가 링을 돈다(하드웨어에서는 버스 오류).
        this.readAddr =
          ((this.readAddr & ~ringMask) | ((this.readAddr + dataSize) & ringMask)) >>> 0;
      } else {
        this.readAddr += dataSize;
      }
    }
    if (ctrl & INCR_WRITE) {
      if (ringMask && ctrl & RING_SEL) {
        this.writeAddr =
          ((this.writeAddr & ~ringMask) | ((this.writeAddr + dataSize) & ringMask)) >>> 0;
      } else {
        this.writeAddr += dataSize;
      }
    }
    return true;
  }

  /** 오류 비트를 세우고 채널 인터럽트 플래그를 올린다. IRQ_QUIET와 CHAIN_TO는 보지 않는다(표 125 AHB_ERROR). */
  private failTransfer(flag: number) {
    this.ctrl |= flag;
    this.dma.interrupts.set(1 << this.index);
  }

  /**
   * 다음 전송까지 남은 시간(ns). TREQ가 DREQ 레벨이 높거나 신용이 있거나 Permanent이면 0, 페이싱 타이머이면 다음 TREQ까지다.
   * 그 밖의 DREQ(레벨이 낮음)와 TREQ_SEL 40~58은 `null`이라 기다린다.
   * 신용은 TREQ_SEL이 고른 펄스 신호에서만 쌓이므로 Permanent·페이싱 타이머 채널은 항상 0이다.
   */
  private nextDelay() {
    if (
      this.rp2040.dreq.isHigh(this.treqValue) ||
      this.credit > 0 ||
      this.treqValue === TREQ.Permanent
    ) {
      return 0;
    }
    return this.dma.pacingDelay(this.treqValue);
  }

  /** 완료 인터럽트를 올리고 CHAIN_TO 채널을 시작한다. BUSY는 이미 꺼져 있다. */
  private complete() {
    if (!(this.ctrl & IRQ_QUIET)) {
      this.dma.interrupts.set(1 << this.index);
    }
    if (this.chainTo !== this.index) {
      this.dma.channels[this.chainTo]?.start();
    }
  }

  /**
   * 이 채널이 TREQ로 고른 펄스 신호의 펄스를 센다. 최대 63에서 포화한다.
   * 채널이 Idle이거나 EN이 꺼져 있어도 센다. 기다리던 전송은 다시 예약한다.
   */
  addCredit() {
    this.credit = Math.min(this.credit + 1, MAX_CREDIT);
    this.sequence.reschedule();
  }

  /** DREQ 레벨이 올랐을 때 이 채널이 TREQ로 기다리던 전송을 다시 예약한다. */
  wake() {
    this.sequence.reschedule();
  }

  abort() {
    this.sequence.abort();
  }

  readUint32(offset: number) {
    switch (offset) {
      case CHn_READ_ADDR:
      case CHn_AL1_READ_ADDR:
      case CHn_AL2_READ_ADDR:
      case CHn_AL3_READ_ADDR_TRIG:
        return this.readAddr;

      case CHn_WRITE_ADDR:
      case CHn_AL1_WRITE_ADDR:
      case CHn_AL2_WRITE_ADDR_TRIG:
      case CHn_AL3_WRITE_ADDR:
        return this.writeAddr;

      case CHn_TRANS_COUNT:
      case CHn_AL1_TRANS_COUNT_TRIG:
      case CHn_AL2_TRANS_COUNT:
      case CHn_AL3_TRANS_COUNT:
        return this.sequence.remaining;

      case CHn_CTRL_TRIG:
      case CHn_AL1_CTRL:
      case CHn_AL2_CTRL:
      case CHn_AL3_CTRL:
        // AHB_ERROR(RO)는 저장하지 않고 READ_ERROR와 WRITE_ERROR의 OR로 읽는다.
        return (
          ((this.ctrl & ~BUSY) |
            (this.sequence.busy ? BUSY : 0) |
            (this.ctrl & (READ_ERROR | WRITE_ERROR) ? AHB_ERROR : 0)) >>>
          0
        );

      case CHn_DBG_CTDREQ:
        return this.credit;

      case CHn_DBG_TCR:
        return this.transCountReload;
    }

    return 0;
  }

  /**
   * @param clearValue WC 비트(`READ_ERROR`·`WRITE_ERROR`)를 지울 값. 원자적 별칭 쓰기는 읽은 CTRL과 합친 `value`에
   *   이미 선 오류 비트가 남아 있으므로 쓴 원래 값을 따로 넘긴다(데이터시트 §2.1.2).
   */
  writeUint32(offset: number, value: number, clearValue = value) {
    switch (offset) {
      case CHn_READ_ADDR:
      case CHn_AL1_READ_ADDR:
      case CHn_AL2_READ_ADDR:
      case CHn_AL3_READ_ADDR_TRIG:
        this.readAddr = value;
        break;

      case CHn_WRITE_ADDR:
      case CHn_AL1_WRITE_ADDR:
      case CHn_AL2_WRITE_ADDR_TRIG:
      case CHn_AL3_WRITE_ADDR:
        this.writeAddr = value;
        break;

      case CHn_TRANS_COUNT:
      case CHn_AL1_TRANS_COUNT_TRIG:
      case CHn_AL2_TRANS_COUNT:
      case CHn_AL3_TRANS_COUNT:
        this.transCountReload = value;
        break;

      case CHn_CTRL_TRIG:
      case CHn_AL1_CTRL:
      case CHn_AL2_CTRL:
      case CHn_AL3_CTRL: {
        this.ctrl = (this.ctrl & ~CHn_CTRL_TRIG_WRITE_MASK) | (value & CHn_CTRL_TRIG_WRITE_MASK);
        this.ctrl &= ~(clearValue & CHn_CTRL_TRIG_WC_MASK); // Handle write-clear (WC) bits
        const treq = (this.ctrl >> TREQ_SEL_SHIFT) & TREQ_SEL_MASK;
        if (treq !== this.treqValue) {
          this.credit = 0; // TREQ_SEL을 바꾸면 신용을 지운다(데이터시트에 없는 가정)
        }
        this.treqValue = treq;
        this.chainTo = (this.ctrl >> CHAIN_TO_SHIFT) & CHAIN_TO_MASK;
        const ringSize = (this.ctrl >> RING_SIZE_SHIFT) & RING_SIZE_MASK;
        this.ringMask = ringSize ? (1 << ringSize) - 1 : 0;
        switch ((this.ctrl >> DATA_SIZE_SHIFT) & DATA_SIZE_MASK) {
          case 1:
            this.dataSize = 2;
            this.readFn = (address) => this.rp2040.readUint16(address);
            this.writeFn = (address, data) => this.rp2040.writeUint16(address, data);
            this.swapFn = this.ctrl & BSWAP ? swap16 : undefined;
            break;
          case 2:
            this.dataSize = 4;
            this.readFn = (address) => this.rp2040.readUint32(address) >>> 0;
            this.writeFn = (address, data) => this.rp2040.writeUint32(address, data);
            this.swapFn = this.ctrl & BSWAP ? swap32 : undefined;
            break;
          case 0:
          default:
            this.dataSize = 1;
            this.readFn = (address) => this.rp2040.readUint8(address);
            this.writeFn = (address, data) => this.rp2040.writeUint8(address, data);
            this.swapFn = undefined;
        }
        this.sequence.reschedule();
        break;
      }

      case CHn_DBG_CTDREQ:
        // 어떤 값이든 신용을 지운다(표 152). 기다리던 전송은 신용을 다시 보고 예약한다.
        this.credit = 0;
        this.sequence.reschedule();
        break;
    }

    if (
      offset === CHn_AL3_READ_ADDR_TRIG ||
      offset === CHn_AL2_WRITE_ADDR_TRIG ||
      offset === CHn_AL1_TRANS_COUNT_TRIG ||
      offset === CHn_CTRL_TRIG
    ) {
      if (value) {
        this.start();
      } else if (this.ctrl & IRQ_QUIET) {
        // Null trigger interrupts
        this.dma.interrupts.set(1 << this.index);
      }
    }
  }

  /** 채널을 리셋값으로 돌린다. 예약한 전송도 취소한다. CTRL의 CHAIN_TO 리셋값은 채널과 관계없이 0이다(표 125). */
  reset() {
    this.sequence.reset();
    this.ctrl = 0;
    this.readAddr = 0;
    this.writeAddr = 0;
    this.credit = 0;
    this.transCountReload = 0;
    this.writeUint32(CHn_CTRL_TRIG, 0);
  }
}

export class RPDMA extends BasePeripheral implements Peripheral {
  readonly channels = [
    new RPDMAChannel(this, this.rp2040, 0),
    new RPDMAChannel(this, this.rp2040, 1),
    new RPDMAChannel(this, this.rp2040, 2),
    new RPDMAChannel(this, this.rp2040, 3),
    new RPDMAChannel(this, this.rp2040, 4),
    new RPDMAChannel(this, this.rp2040, 5),
    new RPDMAChannel(this, this.rp2040, 6),
    new RPDMAChannel(this, this.rp2040, 7),
    new RPDMAChannel(this, this.rp2040, 8),
    new RPDMAChannel(this, this.rp2040, 9),
    new RPDMAChannel(this, this.rp2040, 10),
    new RPDMAChannel(this, this.rp2040, 11),
  ];

  /**
   * 채널 12개의 완료 인터럽트가 비트 0~11이다. raw를 두 그룹(IRQ0, IRQ1)이 공유한다.
   * INTR과 INTS0·INTS1에 쓰면 쓴 값의 1인 비트를 지운다.
   */
  readonly interrupts = new InterruptRegisters(
    (irq, level) => this.rp2040.setInterrupt(irq, level),
    {
      bits: 0xffff,
      intr: INTR,
      groups: [standardGroup(IRQ.DMA_IRQ0, INTE0), standardGroup(IRQ.DMA_IRQ1, INTE1)],
      clear: [INTR, INTS0, INTS1],
    },
  );
  /** TIMER0~3 레지스터에 쓴 값 */
  private readonly timerValues = [0, 0, 0, 0];
  /** 칩 전체에 하나씩인 페이싱 타이머. 같은 타이머를 고른 채널은 같은 TREQ 시각을 본다. */
  private readonly pacingTimers = [
    new PacingTimer(),
    new PacingTimer(),
    new PacingTimer(),
    new PacingTimer(),
  ];
  /** SNIFF_CTRL·SNIFF_DATA 레지스터와 누산 계산. 채널이 `feed()`로 데이터를 넣는다. */
  readonly sniffer = new DMASniffer();

  /**
   * 모든 채널과 인터럽트·페이싱 타이머·sniffer 레지스터를 리셋값으로 돌린다.
   * DREQ 레벨은 주변장치가 내는 신호라 건드리지 않는다. 칩 리셋은 `RP2040.dreq.reset()`이 내린다.
   */
  reset() {
    for (const channel of this.channels) {
      channel.reset();
    }
    this.timerValues.fill(0);
    for (const timer of this.pacingTimers) {
      timer.restart(0, 0, 0);
    }
    this.sniffer.reset();
    this.interrupts.reset();
  }

  readUint32(offset: number) {
    if ((offset & 0x7ff) < CHANNEL_REGISTERS_SIZE) {
      const channelIndex = (offset & 0x7ff) >> 6;
      return this.channels[channelIndex].readUint32(offset & CHANNEL_REGISTERS_MASK);
    }
    if (this.sniffer.contains(offset)) {
      return this.sniffer.read(offset);
    }
    switch (offset) {
      case TIMER0:
      case TIMER1:
      case TIMER2:
      case TIMER3:
        return this.timerValues[(offset - TIMER0) >> 2];
      case N_CHANNELS:
        return this.channels.length;
      // 쓰기로 동작을 일으키는 레지스터와 FIFO 수준(리셋값 0, 표 149)은 0으로 읽힌다.
      // 별칭 쓰기가 합칠 현재 값도 이 읽기 값이라 SET·XOR·CLR이 0을 기준으로 계산된다.
      case MULTI_CHAN_TRIGGER:
      case CHAN_ABORT:
      case FIFO_LEVELS:
        return 0;
    }
    return super.readUint32(offset);
  }

  /**
   * SNIFF_DATA의 원자적 쓰기는 `DMASniffer`가 누산값에 바로 적용한다.
   * 채널 레지스터의 원자적 쓰기는 합친 값과 함께 쓴 원래 값을 채널에 넘긴다. CTRL의 WC 비트는 원래 값으로 지운다.
   */
  writeUint32Atomic(offset: number, value: number, atomicType: number) {
    if (atomicType !== 0 && this.sniffer.writeAtomic(offset, atomicType, value)) {
      return;
    }
    if (atomicType !== 0 && (offset & 0x7ff) < CHANNEL_REGISTERS_SIZE) {
      // 채널 CTRL의 WC 비트는 쓴 원래 값의 1인 비트로만 지운다. 합친 값으로 지우면 SET·CLR·XOR이
      // 다른 비트를 바꿀 때마다 선 오류 비트가 지워진다.
      const channel = this.channels[(offset & 0x7ff) >> 6];
      const channelOffset = offset & CHANNEL_REGISTERS_MASK;
      const merged = atomicUpdate(channel.readUint32(channelOffset), atomicType, value) >>> 0;
      channel.writeUint32(channelOffset, merged, value);
      return;
    }
    super.writeUint32Atomic(offset, value, atomicType);
  }

  writeUint32(offset: number, value: number) {
    if ((offset & 0x7ff) < CHANNEL_REGISTERS_SIZE) {
      const channelIndex = (offset & 0x7ff) >> 6;
      this.channels[channelIndex].writeUint32(offset & CHANNEL_REGISTERS_MASK, value);
      return;
    }
    if (this.sniffer.contains(offset)) {
      this.sniffer.write(offset, value);
      return;
    }
    switch (offset) {
      case TIMER0:
      case TIMER1:
      case TIMER2:
      case TIMER3:
        this.writeTimer((offset - TIMER0) >> 2, value);
        return;
      case MULTI_CHAN_TRIGGER:
        for (const chan of this.channels) {
          if (value & (1 << chan.index)) {
            chan.start();
          }
        }
        return;
      case CHAN_ABORT:
        for (const chan of this.channels) {
          if (value & (1 << chan.index)) {
            chan.abort();
          }
        }
        return;
      default:
        super.writeUint32(offset, value);
    }
  }

  /** 펄스가 온 채널을 TREQ로 고른 채널마다 신용을 올린다. */
  pulseChannels(dreqChannel: DREQChannel) {
    for (const channel of this.channels) {
      if (channel.treq === dreqChannel) {
        channel.addCredit();
      }
    }
  }

  /** DREQ 레벨이 오른 채널을 TREQ로 기다리는 활성 채널의 전송을 예약한다. */
  wakeChannels(dreqChannel: number) {
    for (const channel of this.channels) {
      if (channel.treq === dreqChannel) {
        channel.wake();
      }
    }
  }

  /**
   * TIMERn을 쓴다. 누산기를 0으로 하고 지금부터 위상을 새로 센다(§2.5.5.1은 초기화 규칙을 말하지 않아 정한 가정).
   * 그 타이머를 TREQ로 고른 채널은 이미 걸린 알람을 새 위상으로 다시 건다.
   */
  private writeTimer(index: number, value: number) {
    this.timerValues[index] = value >>> 0;
    this.pacingTimers[index].restart(value >>> 16, value & 0xffff, this.rp2040.clock.nanos);
    this.wakeChannels(TREQ.Timer0 + index);
  }

  /**
   * 페이싱 타이머 TREQ까지 남은 시간(ns)을 돌려준다. 타이머가 아니거나 X나 Y가 0이면 `null`이다.
   * TREQ는 clk_sys 한 주기에 한 번까지만 나온다. 주기는 지금 clk_sys 주파수로 계산한다.
   * 이미 건 알람은 clk_sys가 바뀌어도 그대로다. 다음 조회부터 새 주기로 위상을 다시 시작한다.
   */
  pacingDelay(treq: number) {
    const timer = this.pacingTimers[treq - TREQ.Timer0];
    if (!timer) {
      return null;
    }
    const now = this.rp2040.clock.nanos;
    const next = timer.nextTreq(now, 1e9 / this.rp2040.clocks.frequency('sys'));
    return next === null ? null : next - now;
  }
}
