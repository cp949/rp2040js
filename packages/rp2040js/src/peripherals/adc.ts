import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { FIFO } from '../utils/fifo.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

const CS = 0x00; // ADC Control and Status
const RESULT = 0x04; // Result of most recent ADC conversion
const FCS = 0x08; // FIFO control and status
const FIFO_REG = 0x0c; // Conversion result FIFO
const DIV = 0x10; // Clock divider.0x14 INTR Raw Interrupts
const INTR = 0x14; // Raw Interrupts. INTE·INTF·INTS는 InterruptRegisters가 표준 배치로 맡는다.

// CS bits
const CS_RROBIN_MASK = 0x1f;
const CS_RROBIN_SHIFT = 16;
const CS_AINSEL_MASK = 0x7;
const CS_AINSEL_SHIFT = 12;
const CS_ERR_STICKY = 1 << 10;
const CS_ERR = 1 << 9;
const CS_READY = 1 << 8;
const CS_START_MANY = 1 << 3;
const CS_START_ONE = 1 << 2;
const CS_TS_EN = 1 << 1;
const CS_EN = 1 << 0;
// START_ONE(데이터시트 이름 START_ONCE)은 저장하지 않는다. 데이터시트 §4.9.6 표 589에서 self-clearing(SC)이다.
// 쓰기에서 시작 판정에만 쓰고, 읽으면 0이다. 저장하면 원자적 쓰기가 남은 1을 다시 써서 변환을 시작한다.
const CS_WRITE_MASK =
  (CS_RROBIN_MASK << CS_RROBIN_SHIFT) |
  (CS_AINSEL_MASK << CS_AINSEL_SHIFT) |
  CS_START_MANY |
  CS_TS_EN |
  CS_EN;

// FCS bits
const FCS_THRES_MASK = 0xf;
const FCS_THRESH_SHIFT = 24;
const FCS_LEVEL_MASK = 0xf;
const FCS_LEVEL_SHIFT = 16;
const FCS_OVER = 1 << 11;
const FCS_UNDER = 1 << 10;
const FCS_FULL = 1 << 9;
const FCS_EMPTY = 1 << 8;
const FCS_DREQ_EN = 1 << 3;
const FCS_ERR = 1 << 2;
const FCS_SHIFT = 1 << 1;
const FCS_EN = 1 << 0;
const FCS_WRITE_MASK =
  (FCS_THRES_MASK << FCS_THRESH_SHIFT) | FCS_DREQ_EN | FCS_ERR | FCS_SHIFT | FCS_EN;

// FIFO_REG bits
const FIFO_ERR = 1 << 15;

// DIV bits
const DIV_INT_MASK = 0xffff;
const DIV_INT_SHIFT = 8;
const DIV_FRAC_MASK = 0xff;
const DIV_FRAC_SHIFT = 0;

// Interrupt bits
const FIFO_INT = 1 << 0;

// 데이터시트 §4.9.2.1: 변환 한 번은 96 clk_adc 주기다
const CONVERSION_CYCLES = 96;

export class RPADC extends BasePeripheral implements Peripheral {
  /* Number of ADC channels */
  readonly numChannels = 5;

  /** ADC resolution (in bits) */
  readonly resolution = 12;

  /**
   * Time to read a single sample, in microseconds
   *
   * 96 clk_adc 주기를 현재 clk_adc로 나눈 값이다(데이터시트 §4.9.2.1). 기본 clk_adc 48 MHz에서 2 µs다.
   */
  get sampleTime() {
    return CONVERSION_CYCLES / (this.rp2040.clocks.frequency('adc') / 1e6);
  }

  /**
   * ADC Channel values. Channels 0...3 are connected to GPIO 26...29, and channel 4 is connected to the built-in
   * temperature sensor: T=27-(ADC_voltage-0.706)/0.001721.
   *
   * Changing the values will change the ADC reading, unless you override onADCRead() with a custom implementation.
   */
  readonly channelValues = [0, 0, 0, 0, 0];

  /**
   * Invoked whenever the emulated code performs an ADC read.
   *
   * The default implementation reads the result from the `channelValues` array, and then calls
   * completeADCRead() after `sampleTime` microseconds.
   *
   * If you override the default implementation, make sure to call `completeADCRead()` after
   * `sampleTime` microseconds (or else the ADC read will never complete).
   */
  onADCRead: (channel: number) => void = (channel) => {
    // Default implementation
    this.currentChannel = channel;
    this.sampleAlarm.schedule(this.sampleTime * 1000);
  };

  // 데이터시트 §4.9.2.4: 결과 FIFO는 8칸이다
  readonly fifo = new FIFO(8);
  readonly dreq = DREQChannel.DREQ_ADC;

  // Registers
  cs = 0;
  fcs = 0;
  clockDiv = 0;
  result = 0;

  // Status
  busy = false;
  err = false;

  currentChannel = 0;
  /** Used to simulate ADC sample time */
  sampleAlarm;

  /** For scheduling multi-shot ADC capture */
  multiShotAlarm;

  /** onADCRead를 부르는 중이면 true다. 그 안에서 completeADCRead()가 불리면 동기 완료다. */
  private inOnADCRead = false;

  get temperatueEnable() {
    return this.cs & CS_TS_EN;
  }

  get enabled() {
    return this.cs & CS_EN;
  }

  get divider() {
    return (
      1 +
      ((this.clockDiv >> DIV_INT_SHIFT) & DIV_INT_MASK) +
      ((this.clockDiv >> DIV_FRAC_SHIFT) & DIV_FRAC_MASK) / 256
    );
  }

  /** FIFO 수준이 THRESH 이상이면 FIFO 인터럽트 비트가 켜진다. raw는 FIFO 수준을 따라가는 계산 값이다. */
  readonly interrupts = new InterruptRegisters(
    (irq, level) => this.rp2040.setInterrupt(irq, level),
    {
      irq: IRQ.ADC_FIFO,
      intr: INTR,
      bits: FIFO_INT,
      clear: [],
      computed: () => {
        const thres = (this.fcs >> FCS_THRESH_SHIFT) & FCS_THRES_MASK;
        return this.fifo.itemCount >= thres ? FIFO_INT : 0;
      },
    },
  );

  /**
   * 다중 변환이 동작하는 조건이다. EN과 START_MANY가 모두 켜져 있어야 한다.
   * 데이터시트 §4.9.6 표 589의 EN은 "Power on ADC and enable its clock"이다. EN을 끄면 다중 변환도 멈춘다고 본다.
   */
  private get multiShotEnabled() {
    return !!(this.cs & CS_EN && this.cs & CS_START_MANY);
  }

  private get activeChannel() {
    return (this.cs >> CS_AINSEL_SHIFT) & CS_AINSEL_MASK;
  }

  private set activeChannel(channel: number) {
    this.cs &= ~(CS_AINSEL_MASK << CS_AINSEL_SHIFT);
    this.cs |= (channel & CS_AINSEL_MASK) << CS_AINSEL_SHIFT;
  }

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    this.sampleAlarm = this.rp2040.clock.createAlarm(() =>
      this.completeADCRead(this.channelValues[this.currentChannel], false),
    );
    this.multiShotAlarm = this.rp2040.clock.createAlarm(() => {
      // 데이터시트 §4.9.2.2: 변환 중에 온 트리거는 무시한다
      if (this.multiShotEnabled && !this.busy) {
        this.startADCRead();
      }
    });
  }

  startADCRead() {
    this.busy = true;
    this.inOnADCRead = true;
    try {
      this.onADCRead(this.activeChannel);
    } catch (e) {
      // 변환이 시작되지 않았다. busy가 남으면 READY가 0으로 굳고 다음 변환도 시작하지 않는다.
      this.busy = false;
      throw e;
    } finally {
      this.inOnADCRead = false;
    }
  }

  /** 레지스터·FIFO를 리셋값으로 돌리고 진행 중인 변환과 예약한 알람을 취소한다. 채널 입력값은 그대로다. */
  reset() {
    this.sampleAlarm.cancel();
    this.multiShotAlarm.cancel();
    this.fifo.reset();
    this.cs = 0;
    this.fcs = 0;
    this.clockDiv = 0;
    this.result = 0;
    this.busy = false;
    this.err = false;
    this.currentChannel = 0;
    this.inOnADCRead = false;
    this.rp2040.dreq.set(this.dreq, false);
    this.interrupts.reset();
  }

  /** 데이터시트 §4.9.6 FCS: DREQ_EN이 켜져 있고 FIFO 수준이 THRESH 이상이면 DMA 요청을 낸다. */
  private updateDMA() {
    const thres = (this.fcs >> FCS_THRESH_SHIFT) & FCS_THRES_MASK;
    this.rp2040.dreq.set(this.dreq, !!(this.fcs & FCS_DREQ_EN) && this.fifo.itemCount >= thres);
  }

  completeADCRead(value: number, error: boolean) {
    this.busy = false;
    // 표 590(540쪽): RESULT는 비트 11:0이다.
    this.result = value & 0xfff;
    if (error) {
      this.cs |= CS_ERR_STICKY | CS_ERR;
    } else {
      this.cs &= ~CS_ERR;
    }

    // FIFO
    if (this.fcs & FCS_EN) {
      if (this.fifo.full) {
        this.fcs |= FCS_OVER;
      } else {
        value &= 0xfff; // 12 bits
        if (this.fcs & FCS_SHIFT) {
          value >>= 4;
        }
        if (error && this.fcs & FCS_ERR) {
          value |= FIFO_ERR;
        }
        this.fifo.push(value);
        this.updateDMA();
        this.interrupts.refresh();
      }
    }

    // Round-robin
    const round = (this.cs >> CS_RROBIN_SHIFT) & CS_RROBIN_MASK;
    if (round) {
      // 채널은 0~4다. 4 다음은 0이므로 나머지 연산을 먼저 한 뒤에 검사한다.
      let channel = (this.activeChannel + 1) % this.numChannels;
      while (!(round & (1 << channel))) {
        channel = (channel + 1) % this.numChannels;
      }
      this.activeChannel = channel;
    }

    // Multi-shot conversions
    if (this.multiShotEnabled) {
      // 데이터시트 §4.9.2.2: divider 주기마다 트리거가 오고, 변환(96주기) 중 트리거는 무시된다.
      // 그래서 변환 시작 간격은 ceil(96 / divider) × divider 주기다. 이번 변환의 96주기를 빼고 예약한다.
      // 변환이 끝나는 96주기째에 온 트리거는 받는다고 가정한다. 데이터시트에 경계 규칙이 없다.
      // FRAC의 INT+1·INT+2 교대는 평균 divider로 대신한다. divider가 96 미만이고 FRAC이 0이 아니면
      // 간격이 하드웨어보다 최대 약 2배 길 수 있다(예: INT 94·FRAC 255는 약 192주기).
      // clk_adc는 예약할 때 읽는다. 바뀐 값은 다음 간격부터 반영된다.
      const { divider } = this;
      const waitCycles = Math.ceil(CONVERSION_CYCLES / divider) * divider - CONVERSION_CYCLES;
      const clockMHZ = this.rp2040.clocks.frequency('adc') / 1e6;
      if (this.inOnADCRead) {
        // onADCRead 안에서 바로 완료했다. 완료 시각이 시작 시각과 같아 변환의 96주기가 지나지 않았다.
        // 그래서 waitCycles에 96주기를 더해 예약한다. waitCycles가 0일 때 바로 다시 시작하면 재귀가 끝나지 않는다.
        this.multiShotAlarm.schedule(((waitCycles + CONVERSION_CYCLES) / clockMHZ) * 1000);
      } else if (waitCycles > 0) {
        this.multiShotAlarm.schedule((waitCycles / clockMHZ) * 1000);
      } else {
        this.startADCRead();
      }
    }
  }

  protected peekUint32(offset: number) {
    // FIFO는 읽으면 결과를 꺼내고 언더플로 플래그를 세울 수 있다.
    return offset === FIFO_REG ? 0 : super.peekUint32(offset);
  }

  readUint32(offset: number) {
    switch (offset) {
      case CS:
        // EN이 0이어도 변환 중이 아니면 READY는 1이다. 데이터시트에 EN=0일 때의 READY 값이 없다.
        // 0으로 두면 EN을 켜기 전에 READY를 기다리는 펌웨어가 멈출 수 있어 지금 동작을 유지한다(가정).
        return this.cs | (this.err ? CS_ERR : 0) | (this.busy ? 0 : CS_READY);
      case RESULT:
        return this.result;
      case FCS:
        return (
          this.fcs |
          ((this.fifo.itemCount & FCS_LEVEL_MASK) << FCS_LEVEL_SHIFT) |
          (this.fifo.full ? FCS_FULL : 0) |
          (this.fifo.empty ? FCS_EMPTY : 0)
        );
      case FIFO_REG:
        if (this.fifo.empty) {
          this.fcs |= FCS_UNDER;
          return 0;
        } else {
          const value = this.fifo.pull();
          this.updateDMA();
          // 데이터시트 §4.9.2.6: FIFO를 THRESH보다 낮게 비우면 인터럽트가 지워진다
          this.interrupts.refresh();
          return value;
        }
      case DIV:
        return this.clockDiv;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    switch (offset) {
      case CS: {
        const wasMultiShot = this.multiShotEnabled;
        // WC 비트는 쓴 원래 값(rawWriteValue)으로 지운다. 원자적 쓰기의 value는 읽은 값을 섞어 1이 남아 있다.
        this.cs &= ~(this.rawWriteValue & CS_ERR_STICKY);
        this.cs = (this.cs & ~CS_WRITE_MASK) | (value & CS_WRITE_MASK);
        const multiShot = this.multiShotEnabled;
        if (!multiShot) {
          // EN이나 START_MANY를 끄면 예약한 다음 변환을 취소한다.
          // 방어 코드다. 남은 알람은 완료 때 재예약에 덮이거나 변환 중 발화해 busy 조건에 막힌다(코드 읽기 해석).
          // 임의 연산 9000회로 비교한 결과, 취소 여부가 달라지는 경로는 하나였다. 끄는 쓰기 뒤 다중 변환을 다시 켜는
          // 쓰기에서 onADCRead가 예외를 던지면 busy가 false이고 새 알람이 없다. 이때 취소하지 않았다면 이전 알람이
          // 나중에 발화해 변환을 다시 시작한다. 이 경로는 테스트로 고정하지 않았다.
          this.multiShotAlarm.cancel();
        }
        // EN을 꺼도 진행 중인 변환은 끝까지 진행해 FIFO와 DREQ에 반영한다.
        // 하드웨어 동작은 데이터시트에 없고 실물로 확인하지 않았다(가정).
        // 다중 변환은 조건이 꺼짐에서 켜짐으로 바뀔 때만 시작한다. START_MANY는 레벨 비트다(§4.9.6 표 589).
        // START_ONE은 다중 변환 조건이 켜져 있으면 무시한다. 표 589: "Ignored if start_many is asserted".
        const start = multiShot ? !wasMultiShot : value & CS_EN && value & CS_START_ONE;
        if (start && !this.busy) {
          this.startADCRead();
        }
        break;
      }
      case FCS:
        // WC 비트는 쓴 원래 값으로 지운다. CS의 ERR_STICKY와 같다.
        this.fcs &= ~(this.rawWriteValue & (FCS_OVER | FCS_UNDER));
        this.fcs = (this.fcs & ~FCS_WRITE_MASK) | (value & FCS_WRITE_MASK);
        this.updateDMA();
        this.interrupts.refresh();
        break;
      case DIV:
        // INT[23:8], FRAC[7:0](표 526)
        this.clockDiv = value & 0x00ffffff;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
}
