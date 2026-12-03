import { FUNCTION_PIO0, FUNCTION_PIO1 } from '../gpio-output-sources.js';
import { RP2040 } from '../rp2040.js';
import { bitReverse } from '../utils/bit.js';
import { FIFO } from '../utils/fifo.js';
import { DREQChannel } from './dma.js';
import { InterruptRegisters, standardGroup } from './interrupt-registers.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

// Generic registers
const CTRL = 0x000;
const FSTAT = 0x004;
const FDEBUG = 0x008;
const FLEVEL = 0x00c;
const IRQ = 0x030;
const IRQ_FORCE = 0x034;
const INPUT_SYNC_BYPASS = 0x038;
const DBG_PADOUT = 0x03c;
const DBG_PADOE = 0x040;
const DBG_CFGINFO = 0x044;
const INSTR_MEM0 = 0x48;
const INSTR_MEM31 = 0x0c4;

const INTR = 0x128; // Raw Interrupts
const IRQ0_INTE = 0x12c; // Interrupt Enable for irq0 (IRQ0_INTF·IRQ0_INTS는 +4, +8)
const IRQ1_INTE = 0x138; // Interrupt Enable for irq1 (IRQ1_INTF·IRQ1_INTS는 +4, +8)

// State-machine specific registers
const TXF0 = 0x010;
const TXF1 = 0x014;
const TXF2 = 0x018;
const TXF3 = 0x01c;
const RXF0 = 0x020;
const RXF1 = 0x024;
const RXF2 = 0x028;
const RXF3 = 0x02c;
const SM0_CLKDIV = 0x0c8; // Clock divisor register for state machine 0
const SM0_EXECCTRL = 0x0cc; // Execution/behavioural settings for state machine 0
const SM0_SHIFTCTRL = 0x0d0; // Control behaviour of the input/output shift registers for state machine 0
const SM0_ADDR = 0x0d4; // Current instruction address of state machine 0
const SM0_INSTR = 0x0d8; // Write to execute an instruction immediately (including jumps) and then resume execution.
const SM0_PINCTRL = 0x0dc; //State machine pin control
const SM1_CLKDIV = 0x0e0;
const SM1_PINCTRL = 0x0f4;
const SM2_CLKDIV = 0x0f8;
const SM2_PINCTRL = 0x10c;
const SM3_CLKDIV = 0x110;
const SM3_PINCTRL = 0x124;

// FSTAT bits
const FSTAT_TXEMPTY = 1 << 24;
const FSTAT_TXFULL = 1 << 16;
const FSTAT_RXEMPTY = 1 << 8;
const FSTAT_RXFULL = 1 << 0;

// FDEBUG bits
const FDEBUG_TXSTALL = 1 << 24;
const FDEBUG_TXOVER = 1 << 16;
const FDEBUG_RXUNDER = 1 << 8;
const FDEBUG_RXSTALL = 1 << 0;

// SHIFTCTRL bits
const SHIFTCTRL_AUTOPUSH = 1 << 16;
// 표 392: bit 31 = FJOIN_RX, bit 30 = FJOIN_TX
const SHIFTCTRL_FJOIN_TX = 1 << 30;
const SHIFTCTRL_FJOIN_RX = 1 << 31;
const SHIFTCTRL_FJOIN_MASK = (SHIFTCTRL_FJOIN_TX | SHIFTCTRL_FJOIN_RX) >>> 0;
// FIFO 하나는 4칸이다. FJOIN하면 상대 FIFO의 저장소를 가져와 8칸이 된다(§3.5.3).
const FIFO_DEPTH = 4;
const FIFO_JOINED_DEPTH = FIFO_DEPTH * 2;
const SHIFTCTRL_AUTOPULL = 1 << 17;
const SHIFTCTRL_IN_SHIFTDIR = 1 << 18; // 1 = shift input shift register to right (data enters from left). 0 = to left
const SHIFTCTRL_OUT_SHIFTDIR = 1 << 19; // 1 = shift out of output shift register to right. 0 = to left

// EXECCTRL bits
const EXECCTRL_STATUS_SEL = 1 << 4;
const EXECCTRL_OUT_STICKY = 1 << 17;
const EXECCTRL_INLINE_OUT_EN = 1 << 18;
const EXECCTRL_OUT_EN_SEL_SHIFT = 19;
const EXECCTRL_OUT_EN_SEL_MASK = 0x1f;
const EXECCTRL_SIDE_PINDIR = 1 << 29;
const EXECCTRL_SIDE_EN = 1 << 30;
const EXECCTRL_EXEC_STALLED = 1 << 31;

export enum WaitType {
  None,
  Pin,
  rxFIFO,
  txFIFO,
  IRQ,
  Out, // Out instruction
}

function irqIndex(irq: number, machineIndex: number): number {
  const rel = !!(irq & 0x10);
  return rel ? (irq & 0x4) | (((irq & 0x3) + machineIndex) & 0x3) : irq & 0x7;
}

/**
 * `firstPin`에서 시작해 `count`개 핀에 쓰는 마스크와, 그 위치로 돌린 `value`를 만든다.
 * 핀 번호는 GPIO31 다음에 GPIO0으로 이어진다(§3.5.6.1). `count`가 32 이상이면 32핀 전체다.
 */
function pinWindow(value: number, firstPin: number, count: number) {
  const base = count >= 32 ? 0xffffffff : (1 << count) - 1;
  const rotate = (x: number) => (firstPin ? (x << firstPin) | (x >>> (32 - firstPin)) : x);
  const mask = rotate(base);
  return { mask, shifted: rotate(value) & mask };
}

const dreqRx0 = [
  DREQChannel.DREQ_PIO0_RX0,
  DREQChannel.DREQ_PIO0_RX1,
  DREQChannel.DREQ_PIO0_RX2,
  DREQChannel.DREQ_PIO0_RX3,
];
const dreqTx0 = [
  DREQChannel.DREQ_PIO0_TX0,
  DREQChannel.DREQ_PIO0_TX1,
  DREQChannel.DREQ_PIO0_TX2,
  DREQChannel.DREQ_PIO0_TX3,
];
const dreqRx1 = [
  DREQChannel.DREQ_PIO1_RX0,
  DREQChannel.DREQ_PIO1_RX1,
  DREQChannel.DREQ_PIO1_RX2,
  DREQChannel.DREQ_PIO1_RX3,
];
const dreqTx1 = [
  DREQChannel.DREQ_PIO1_TX0,
  DREQChannel.DREQ_PIO1_TX1,
  DREQChannel.DREQ_PIO1_TX2,
  DREQChannel.DREQ_PIO1_TX3,
];

export class StateMachine {
  enabled = false;

  // State machine registers
  x: number = 0;
  y: number = 0;
  pc: number = 0;
  inputShiftReg = 0;
  inputShiftCount = 0;
  outputShiftReg = 0;
  outputShiftCount = 0;
  /** 명령이 끝난 뒤 남은 delay 사이클. 0보다 크면 상태 머신은 이 사이클을 아무것도 실행하지 않고 보낸다. */
  delayCounter = 0;

  execOpcode: number = 0;
  execValid = false;
  updatePC = true;

  clockDivInt: number = 1;
  clockDivFrac: number = 0;
  /** 분주기 누산값. 단위는 CLKDIV.FRAC과 같은 1/256 clk_sys 사이클이다. */
  private dividerAcc = 0;
  execCtrl = 0x1f << 12;
  shiftCtrl = 0b11 << 18;
  pinCtrl = 0x5 << 26;
  readonly rxFIFO = new FIFO(FIFO_JOINED_DEPTH);
  readonly txFIFO = new FIFO(FIFO_JOINED_DEPTH);

  outPinValues: number = 0;
  outPinDirection: number = 0;
  /**
   * OUT_STICKY가 계속 내보내는 가장 최근의 OUT/SET 쓰기(§3.5.6.1 표 391). 레벨과 방향은 따로 기억한다(가정).
   * `mask`는 쓴 핀이고 `shifted`는 그 핀의 값이다. 없으면 내보낼 쓰기가 없다.
   */
  stickyPins: { mask: number; shifted: number } | null = null;
  stickyDirs: { mask: number; shifted: number } | null = null;

  waiting = false;
  waitType = WaitType.None;
  waitIndex = 0;
  waitPolarity = false;
  waitDelay = -1;
  /**
   * 멈춘 명령이 풀릴 때 PC를 다음 명령으로 넘길지 정한다.
   * 프로그램 메모리 명령만 true다. SMx_INSTR로 주입한 명령은 PC를 진행시키지 않고,
   * OUT/MOV EXEC로 실행한 명령은 EXEC 사이클에 PC를 이미 넘겼다(§3.5.7).
   */
  private advanceOnRelease = false;
  /** SMx_INSTR 쓰기로 명령을 실행하는 중이다. 주입한 명령은 delay를 무시한다(§3.5.7). */
  private injecting = false;
  /** 이 상태 머신이 자기 사이클을 실행하는 중이다. 이때 풀린 멈춤만 이 사이클을 마지막 사이클로 쓴다. */
  private stepping = false;

  readonly dreqRx = this.pio.dreqRx[this.index];
  readonly dreqTx = this.pio.dreqTx[this.index];

  constructor(
    readonly rp2040: RP2040,
    readonly pio: RPPIO,
    readonly index: number,
  ) {
    this.txFIFO.capacity = FIFO_DEPTH;
    this.rxFIFO.capacity = FIFO_DEPTH;
    this.updateDMARx();
    this.updateDMATx();
  }

  /** 상태 머신을 끄고 레지스터·FIFO·멈춤 상태를 생성 직후 값으로 돌린다. */
  reset() {
    this.enabled = false;
    this.x = 0;
    this.y = 0;
    this.pc = 0;
    this.inputShiftReg = 0;
    this.inputShiftCount = 0;
    this.outputShiftReg = 0;
    // 리셋과 SM_RESTART에서 OSR 카운터는 32다. 더 밀어낼 비트가 없다(§3.5.4).
    this.outputShiftCount = 32;
    this.delayCounter = 0;
    this.execOpcode = 0;
    this.execValid = false;
    this.updatePC = true;
    this.clockDivInt = 1;
    this.clockDivFrac = 0;
    this.dividerAcc = 0;
    this.execCtrl = 0x1f << 12;
    this.shiftCtrl = 0b11 << 18;
    this.pinCtrl = 0x5 << 26;
    this.txFIFO.capacity = FIFO_DEPTH;
    this.rxFIFO.capacity = FIFO_DEPTH;
    this.outPinValues = 0;
    this.outPinDirection = 0;
    // 블록 리셋은 RPPIO가 래치도 0으로 돌린다. 접어 넣지 않고 버린다.
    this.stickyPins = null;
    this.stickyDirs = null;
    this.waiting = false;
    this.waitType = WaitType.None;
    this.waitIndex = 0;
    this.waitPolarity = false;
    this.waitDelay = -1;
    this.advanceOnRelease = false;
    this.injecting = false;
    this.stepping = false;
    this.updateDMARx();
    this.updateDMATx();
  }

  private updateDMATx() {
    this.rp2040.dreq.set(this.dreqTx, !this.txFIFO.full);
  }

  private updateDMARx() {
    this.rp2040.dreq.set(this.dreqRx, !this.rxFIFO.empty);
  }

  /**
   * SHIFTCTRL의 FJOIN 비트에 맞춰 FIFO 깊이를 바꾼다.
   * 합쳐진 쪽은 8칸이 되고 상대 쪽은 0칸이 된다. 둘 다 켜면 둘 다 0칸이다.
   * 비트가 바뀌면 두 FIFO의 내용을 버린다(§3.5.3 Caution).
   */
  private updateFifoJoin(oldShiftCtrl: number) {
    if (((oldShiftCtrl ^ this.shiftCtrl) & SHIFTCTRL_FJOIN_MASK) === 0) {
      return;
    }
    const joinTx = !!(this.shiftCtrl & SHIFTCTRL_FJOIN_TX);
    const joinRx = !!(this.shiftCtrl & SHIFTCTRL_FJOIN_RX);
    this.txFIFO.capacity = joinRx ? 0 : joinTx ? FIFO_JOINED_DEPTH : FIFO_DEPTH;
    this.rxFIFO.capacity = joinTx ? 0 : joinRx ? FIFO_JOINED_DEPTH : FIFO_DEPTH;
    this.updateDMATx();
    this.updateDMARx();
    this.checkWait();
    this.pio.interrupts.refresh();
  }

  writeFIFO(value: number) {
    if (this.txFIFO.full) {
      this.pio.fdebug |= FDEBUG_TXOVER << this.index;
      return;
    }
    this.txFIFO.push(value);
    this.pio.txStall &= ~(FDEBUG_TXSTALL << this.index);
    this.updateDMATx();
    this.checkWait();
    if (this.txFIFO.full) {
      this.pio.interrupts.refresh();
    }
  }

  readFIFO() {
    if (this.rxFIFO.empty) {
      this.pio.fdebug |= FDEBUG_RXUNDER << this.index;
      return 0;
    }
    const result = this.rxFIFO.pull();
    this.pio.rxStall &= ~(FDEBUG_RXSTALL << this.index);
    this.updateDMARx();
    this.checkWait();
    if (this.rxFIFO.empty) {
      this.pio.interrupts.refresh();
    }
    return result;
  }

  get status() {
    const statusN = this.execCtrl & 0xf;
    if (this.execCtrl & EXECCTRL_STATUS_SEL) {
      return this.rxFIFO.itemCount < statusN ? 0xffffffff : 0;
    } else {
      return this.txFIFO.itemCount < statusN ? 0xffffffff : 0;
    }
  }

  jmpCondition(condition: number) {
    switch (condition) {
      // (no condition): Always
      case 0b000:
        return true;

      // !X: scratch X zero
      case 0b001:
        return this.x === 0;

      // X--: scratch X non-zero, post-decrement
      case 0b010: {
        const oldX = this.x;
        this.x = (this.x - 1) >>> 0;
        return oldX !== 0;
      }

      // !Y: scratch Y zero
      case 0b011:
        return this.y === 0;

      // Y--: scratch Y non-zero, post-decrement
      case 0b100: {
        const oldY = this.y;
        this.y = (this.y - 1) >>> 0;
        return oldY !== 0;
      }

      // X!=Y: scratch X not equal scratch Y
      case 0b101:
        return this.x >>> 0 !== this.y >>> 0;

      // PIN: branch on input pin
      case 0b110: {
        const { gpio } = this.rp2040;
        const { jmpPin } = this;
        return jmpPin < gpio.length ? gpio[jmpPin].inputValue : false;
      }

      // !OSRE: output shift register not empty
      case 0b111:
        return this.outputShiftCount < this.pullThreshold;
    }

    this.pio.error(`jmpCondition with unsupported condition: ${condition}`);
    return false;
  }

  get inPins() {
    const { gpioValues } = this.rp2040;
    const { inBase } = this;
    return inBase ? (gpioValues << (32 - inBase)) | (gpioValues >>> inBase) : gpioValues;
  }

  inSourceValue(source: number) {
    switch (source) {
      // PINS
      case 0b000:
        return this.inPins;

      // X (scratch register X)
      case 0b001:
        return this.x;

      // Y (scratch register Y)
      case 0b010:
        return this.y;

      // NULL (all zeroes)
      case 0b011:
        return 0;

      // Reserved
      case 0b100:
        return 0;

      // Reserved for IN, STATUS for MOV
      case 0b101:
        return this.status;

      // ISR
      case 0b110:
        return this.inputShiftReg;

      // OSR
      case 0b111:
        return this.outputShiftReg;
    }

    this.pio.error(`inSourceValue with unsupported source: ${source}`);
    return 0;
  }

  /**
   * INLINE_OUT_EN이면 OUT 데이터의 OUT_EN_SEL번 비트가 쓰기 enable이다(표 391). 0이면 핀을 쓰지 않는다.
   * 가정: OUT PINS·OUT PINDIRS에만 적용하고 SET·side-set·MOV PINS에는 적용하지 않는다.
   * 데이터 비트는 enable과 별개로 핀에 그대로 간다. 비트 수 위의 비트는 0이라 enable도 0이다.
   * OUT_STICKY와 같이 쓰면 enable 0인 쓰기가 계속 내보내던 쓰기를 거둔다.
   */
  private outWriteEnabled(value: number) {
    if (!(this.execCtrl & EXECCTRL_INLINE_OUT_EN)) {
      return true;
    }
    const select = (this.execCtrl >>> EXECCTRL_OUT_EN_SEL_SHIFT) & EXECCTRL_OUT_EN_SEL_MASK;
    return !!((value >>> select) & 1);
  }

  writeOutValue(destination: number, value: number, bitCount: number) {
    switch (destination) {
      // PINS
      case 0b000:
        if (this.outWriteEnabled(value)) {
          this.setOutPins(value);
        } else {
          this.releaseStickyPins();
        }
        break;

      // X (scratch register X)
      case 0b001:
        this.x = value;
        break;

      // Y (scratch register Y)
      case 0b010:
        this.y = value;
        break;

      // NULL (discard data)
      case 0b011:
        break;

      // PINDIRS
      case 0b100:
        if (this.outWriteEnabled(value)) {
          this.setOutPinDirs(value);
        } else {
          this.releaseStickyDirs();
        }
        break;

      // PC
      case 0b101:
        this.pc = value & 0x1f;
        this.updatePC = false;
        break;

      // ISR (also sets ISR shift counter to Bit count)
      case 0b110:
        this.inputShiftReg = value;
        this.inputShiftCount = bitCount;
        break;

      // EXEC (Execute OSR shift data as instruction)
      case 0b111:
        this.execOpcode = value;
        this.execValid = true;
        break;
    }
  }

  get pushThreshold() {
    const value = (this.shiftCtrl >> 20) & 0x1f;
    return value ? value : 32;
  }

  get pullThreshold() {
    const value = (this.shiftCtrl >> 25) & 0x1f;
    return value ? value : 32;
  }

  get sidesetCount() {
    return (this.pinCtrl >> 29) & 0x7;
  }

  get setCount() {
    return (this.pinCtrl >> 26) & 0x7;
  }

  get outCount() {
    return (this.pinCtrl >> 20) & 0x3f;
  }

  get inBase() {
    return (this.pinCtrl >> 15) & 0x1f;
  }

  get sidesetBase() {
    return (this.pinCtrl >> 10) & 0x1f;
  }

  get setBase() {
    return (this.pinCtrl >> 5) & 0x1f;
  }

  get outBase() {
    return (this.pinCtrl >> 0) & 0x1f;
  }

  get jmpPin() {
    return (this.execCtrl >> 24) & 0x1f;
  }

  get wrapTop() {
    return (this.execCtrl >> 12) & 0x1f;
  }

  get wrapBottom() {
    return (this.execCtrl >> 7) & 0x1f;
  }

  private get outSticky() {
    return !!(this.execCtrl & EXECCTRL_OUT_STICKY);
  }

  /**
   * OUT_STICKY가 내보내던 쓰기를 모두 거둔다.
   * 핀 레벨·방향은 사이클마다 우선순위로 정해진 쓰기만 반영하는 래치라, 아무도 쓰지 않으면 값이 바뀌지 않는다(§3.5.6.1).
   * sticky가 가린 다른 상태 머신의 값이 드러나지 않도록 거두는 창을 래치에 접어 넣는다.
   */
  releaseSticky() {
    this.releaseStickyPins();
    this.releaseStickyDirs();
  }

  private releaseStickyPins() {
    if (this.stickyPins) {
      this.pio.commitPinWindow(this.stickyPins, 'values');
      this.stickyPins = null;
    }
  }

  private releaseStickyDirs() {
    if (this.stickyDirs) {
      this.pio.commitPinWindow(this.stickyDirs, 'directions');
      this.stickyDirs = null;
    }
  }

  /** OUT/SET이 핀 레벨을 쓴다. OUT_STICKY면 이 쓰기를 기억해 계속 내보낸다. */
  private drivePins(value: number, firstPin: number, count: number) {
    this.pio.pinValuesChanged(value, firstPin, count);
    if (this.outSticky) {
      this.stickyPins = pinWindow(value, firstPin, count);
    }
  }

  /** OUT/SET이 핀 방향을 쓴다. OUT_STICKY면 이 쓰기를 기억해 계속 내보낸다. */
  private driveDirs(value: number, firstPin: number, count: number) {
    this.pio.pinDirectionsChanged(value, firstPin, count);
    if (this.outSticky) {
      this.stickyDirs = pinWindow(value, firstPin, count);
    }
  }

  setOutPinDirs(value: number) {
    this.outPinDirection = value;
    this.driveDirs(value, this.outBase, this.outCount);
  }

  setOutPins(value: number) {
    this.outPinValues = value;
    this.drivePins(value, this.outBase, this.outCount);
  }

  outInstruction(arg: number) {
    const bitCount = arg & 0x1f;
    const destination = arg >> 5;

    if (bitCount === 0) {
      // 32비트를 모두 밀어내므로 OSR에는 0이 남는다(§3.4.5.2). JS의 `>>> 32`는 시프트하지 않아 따로 처리한다.
      const value = this.outputShiftReg >>> 0;
      this.outputShiftReg = 0;
      this.writeOutValue(destination, value, 32);
      this.outputShiftCount = 32;
    } else {
      if (this.shiftCtrl & SHIFTCTRL_OUT_SHIFTDIR) {
        const value = this.outputShiftReg & ((1 << bitCount) - 1);
        this.outputShiftReg >>>= bitCount;
        this.writeOutValue(destination, value, bitCount);
      } else {
        const value = this.outputShiftReg >>> (32 - bitCount);
        this.outputShiftReg <<= bitCount;
        this.writeOutValue(destination, value, bitCount);
      }
      this.outputShiftCount += bitCount;
      if (this.outputShiftCount > 32) {
        this.outputShiftCount = 32;
      }
    }
  }

  executeInstruction(opcode: number) {
    const arg = opcode & 0xff;
    switch (opcode >>> 13) {
      /* JMP */
      case 0b000:
        if (this.jmpCondition(arg >> 5)) {
          this.pc = arg & 0x1f;
          this.updatePC = false;
        }
        break;

      /* WAIT */
      case 0b001: {
        const polarity = !!(arg & 0x80);
        const source = (arg >> 5) & 0x3;
        const index = arg & 0x1f;
        switch (source) {
          // GPIO:
          case 0b00:
            this.wait(WaitType.Pin, polarity, index);
            break;

          // PIN:
          case 0b01:
            this.wait(WaitType.Pin, polarity, (index + this.inBase) % 32);
            break;

          // IRQ:
          case 0b10:
            this.wait(WaitType.IRQ, polarity, irqIndex(index, this.index));
            break;
        }
        break;
      }

      /* IN */
      case 0b010: {
        const bitCount = arg & 0x1f;
        let sourceValue = this.inSourceValue(arg >> 5);

        if (bitCount == 0) {
          this.inputShiftReg = sourceValue;
          this.inputShiftCount = 32;
        } else {
          sourceValue &= (1 << bitCount) - 1;
          if (this.shiftCtrl & SHIFTCTRL_IN_SHIFTDIR) {
            this.inputShiftReg >>>= bitCount;
            this.inputShiftReg |= sourceValue << (32 - bitCount);
          } else {
            this.inputShiftReg <<= bitCount;
            this.inputShiftReg |= sourceValue;
          }
          this.inputShiftCount += bitCount;
          if (this.inputShiftCount > 32) {
            this.inputShiftCount = 32;
          }
        }

        if (this.shiftCtrl & SHIFTCTRL_AUTOPUSH && this.inputShiftCount >= this.pushThreshold) {
          if (!this.rxFIFO.full) {
            this.rxFIFO.push(this.inputShiftReg);
            this.updateDMARx();
            this.pio.interrupts.refresh();
          } else {
            this.pio.rxStall |= FDEBUG_RXSTALL << this.index;
            this.pio.fdebug |= this.pio.rxStall;
            this.wait(WaitType.rxFIFO, false, this.inputShiftReg);
          }
          this.inputShiftCount = 0;
          this.inputShiftReg = 0;
        }

        break;
      }

      /* OUT */
      case 0b011: {
        if (this.shiftCtrl & SHIFTCTRL_AUTOPULL && this.outputShiftCount >= this.pullThreshold) {
          this.outputShiftCount = 0;
          if (!this.txFIFO.empty) {
            this.outputShiftReg = this.txFIFO.pull();
            this.updateDMATx();
            this.pio.interrupts.refresh();
          } else {
            this.pio.txStall |= FDEBUG_TXSTALL << this.index;
            this.pio.fdebug |= this.pio.txStall;
            this.wait(WaitType.Out, false, arg);
          }
        }

        if (!this.waiting) {
          this.outInstruction(arg);
          // 시프트로 카운트가 임계값에 닿으면 같은 사이클에 다시 채운다(§3.5.4.2 OUT 사이클 의사코드)
          this.autopullRefill();
        }
        break;
      }

      /* PUSH/PULL */
      case 0b100: {
        const block = !!(arg & (1 << 5));
        const ifFullOrEmpty = !!(arg & (1 << 6));
        if (arg & 0x1f) {
          // Unknown instruction
          break;
        }
        if (arg & 0x80) {
          // PULL
          // 카운트가 PULL_THRESH 아래이고 다음 중 하나면 no-op이다. 카운트도 바꾸지 않는다.
          // - IfEmpty=1이다(§3.4.7.2).
          // - autopull이 켜져 있다. OSR이 가득 찬 것으로 보고 barrier로 동작한다(§3.4.7.2 Note, §3.5.4.2).
          // 그 밖에는 TX FIFO에서 꺼낸다. FIFO가 비면 Block에 따라 멈추거나 X를 복사한다.
          const ifEmpty = ifFullOrEmpty;
          if (
            (ifEmpty || this.shiftCtrl & SHIFTCTRL_AUTOPULL) &&
            this.outputShiftCount < this.pullThreshold
          ) {
            break;
          }
          if (!this.txFIFO.empty) {
            this.outputShiftReg = this.txFIFO.pull();
            this.updateDMATx();
            this.pio.interrupts.refresh();
          } else if (block) {
            this.pio.txStall |= FDEBUG_TXSTALL << this.index;
            this.pio.fdebug |= this.pio.txStall;
            this.wait(WaitType.txFIFO, false, 0);
          } else {
            // non-blocking PULL은 멈추지 않으므로 TXSTALL을 세우지 않는다.
            // FDEBUG.TXSTALL은 blocking PULL과 autopull OUT의 멈춤만 정의한다.
            this.outputShiftReg = this.x;
          }
          this.outputShiftCount = 0;
        } else {
          // PUSH
          // IfFull=1이고 카운트가 PUSH_THRESH 아래이면 no-op이다. ISR과 카운트도 바꾸지 않는다(§3.4.6.2).
          // autopush 설정과는 관계없다. PULL과 달리 autopush는 PUSH 동작을 바꾸지 않는다(§3.5.4.2).
          const ifFull = ifFullOrEmpty;
          if (ifFull && this.inputShiftCount < this.pushThreshold) {
            break;
          }
          if (!this.rxFIFO.full) {
            this.rxFIFO.push(this.inputShiftReg);
            this.updateDMARx();
            this.pio.interrupts.refresh();
          } else if (block) {
            this.pio.rxStall |= FDEBUG_RXSTALL << this.index;
            this.pio.fdebug |= this.pio.rxStall;
            this.wait(WaitType.rxFIFO, false, this.inputShiftReg);
          } else {
            // non-blocking PUSH는 데이터를 버린 한 번의 사건이다. FDEBUG에만 RXSTALL을 세우고
            // 멈춤 래치(rxStall)는 두지 않아 write-1-to-clear로 지워진다(§3.4.6.2).
            this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
          }
          this.inputShiftReg = 0;
          this.inputShiftCount = 0;
        }
        break;
      }

      /* MOV */
      case 0b101: {
        const source = arg & 0x7;
        const op = (arg >> 3) & 0x3;
        const destination = (arg >> 5) & 0x7;
        const value = this.inSourceValue(source);
        const transformedValue = this.transformMovValue(value, op) >>> 0;
        this.setMovDestination(destination, transformedValue);
        break;
      }

      /* IRQ */
      case 0b110: {
        if (arg & 0x80) {
          // Unknown instruction
          break;
        }
        const clear = !!(arg & 0x40);
        const wait = !!(arg & 0x20);
        const irq = irqIndex(arg & 0x1f, this.index);
        if (clear) {
          this.pio.irq &= ~(1 << irq);
          this.pio.irqUpdated();
        } else {
          this.pio.irq |= 1 << irq;
          this.pio.irqUpdated();
          if (wait) {
            this.wait(WaitType.IRQ, false, irq);
          }
        }
        break;
      }

      /* SET */
      case 0b111: {
        const data = arg & 0x1f;
        const destination = arg >> 5;
        switch (destination) {
          case 0b000:
            this.setSetPins(data);
            break;
          case 0b001:
            this.x = data;
            break;
          case 0b010:
            this.y = data;
            break;
          case 0b100:
            this.setSetPinDirs(data);
            break;
        }
        break;
      }
    }

    const { sidesetCount, execCtrl } = this;
    const delaySideset = (opcode >> 8) & 0x1f;
    const sideEn = !!(execCtrl & EXECCTRL_SIDE_EN);
    // SMx_INSTR로 주입한 명령은 delay를 무시한다(§3.5.7).
    // OUT/MOV EXEC 자체의 delay도 무시한다. 대상 명령의 delay만 적용한다(§3.4.5.2).
    const delay =
      this.injecting || this.execValid ? 0 : delaySideset & ((1 << (5 - sidesetCount)) - 1);

    if (sidesetCount && (!sideEn || delaySideset & 0x10)) {
      const sideset = delaySideset >> (5 - sidesetCount);
      this.setSideset(sideset, sideEn ? sidesetCount - 1 : sidesetCount);
    }

    if (this.waiting) {
      if (this.waitDelay < 0) {
        this.waitDelay = delay;
      }
      this.checkWait();
    } else {
      this.delayCounter = delay;
    }
  }

  wait(type: WaitType, polarity: boolean, index: number) {
    this.waiting = true;
    this.waitType = type;
    this.waitPolarity = polarity;
    this.waitIndex = index;
    this.waitDelay = -1;
    this.updatePC = false;
  }

  nextPC() {
    if (this.pc === this.wrapTop) {
      this.pc = this.wrapBottom;
    } else {
      this.pc = (this.pc + 1) & 0x1f;
    }
  }

  /**
   * 상태 머신 한 사이클을 실행한다. 분주기가 클록 인에이블을 낸 사이클에만 부른다.
   * 사이클 하나는 delay 대기, 멈춘 명령의 해제 확인, EXEC 대상 명령, 프로그램 명령 중 하나만 처리한다.
   */
  step() {
    if (this.delayCounter > 0) {
      this.delayCounter--;
    } else {
      this.stepping = true;
      this.runCycle();
      this.stepping = false;
    }
    // 백그라운드 autopull: 사이클 끝에 카운트가 임계값 이상이면 TX FIFO에서 채운다(§3.5.4.2).
    // delay 사이클과 멈춘 명령의 사이클도 OUT 사이클이 아니므로 채운다.
    // 멈춘 OUT·PULL은 카운트를 0으로 두므로 여기서 채우지 않는다.
    // 멈춘 OUT의 카운트 0은 하드웨어와 다른 단순화다. 하드웨어는 채우기 전까지 임계값 이상으로 남긴다.
    this.autopullRefill();
  }

  /** autopull이 켜져 있고 OSR 카운트가 임계값 이상이며 TX FIFO에 데이터가 있으면 OSR을 채운다(§3.5.4.2). */
  private autopullRefill() {
    if (!this.autopullPending || this.txFIFO.empty) {
      return;
    }
    this.outputShiftReg = this.txFIFO.pull();
    this.outputShiftCount = 0;
    this.updateDMATx();
    this.pio.interrupts.refresh();
  }

  /** autopull이 켜져 있고 OSR 카운트가 임계값 이상이라 TX FIFO 데이터를 기다린다 */
  private get autopullPending() {
    return !!(this.shiftCtrl & SHIFTCTRL_AUTOPULL) && this.outputShiftCount >= this.pullThreshold;
  }

  private runCycle() {
    if (this.waiting) {
      // 멈춤이 풀린 사이클이 그 명령의 마지막 사이클이다. 다음 명령은 다음 사이클에 실행한다(§3.2.4).
      this.checkWait();
      return;
    }
    if (this.execValid) {
      // OUT/MOV EXEC의 대상 명령은 EXEC 다음 사이클에 프로그램 명령 대신 실행한다(§3.4.5.2).
      // PC는 EXEC 사이클에 이미 넘겼으므로 대상 명령은 PC를 진행시키지 않는다.
      // 대상 명령이 JMP 등으로 PC를 바꾸면 그 값을 쓴다.
      this.execValid = false;
      this.advanceOnRelease = false;
      this.executeInstruction(this.execOpcode);
      return;
    }

    this.updatePC = true;
    this.advanceOnRelease = true;
    this.executeInstruction(this.pio.instructions[this.pc]);
    if (this.updatePC) {
      this.nextPC();
    }
  }

  setSetPinDirs(value: number) {
    this.driveDirs(value, this.setBase, this.setCount);
  }

  setSetPins(value: number) {
    this.drivePins(value, this.setBase, this.setCount);
  }

  setSideset(value: number, count: number) {
    if (this.execCtrl & EXECCTRL_SIDE_PINDIR) {
      this.pio.pinDirectionsChanged(value, this.sidesetBase, count);
    } else {
      this.pio.pinValuesChanged(value, this.sidesetBase, count);
    }
  }

  transformMovValue(value: number, op: number) {
    switch (op) {
      case 0b00:
        return value;
      case 0b01:
        return ~value;
      case 0b10:
        return bitReverse(value);
      case 0b11:
      default:
        return value; // reserved
    }
  }

  setMovDestination(destination: number, value: number) {
    switch (destination) {
      // PINS
      case 0b000:
        this.setOutPins(value);
        break;

      // X (scratch register X)
      case 0b001:
        this.x = value;
        break;

      // Y (scratch register Y)
      case 0b010:
        this.y = value;
        break;

      // reserved (discard data)
      case 0b011:
        break;

      // EXEC
      case 0b100:
        this.execOpcode = value;
        this.execValid = true;
        break;

      // PC
      case 0b101:
        this.pc = value & 0x1f;
        this.updatePC = false;
        break;

      // ISR (Input shift counter is reset to 0 by this operation, i.e. empty)
      case 0b110:
        this.inputShiftReg = value;
        this.inputShiftCount = 0;
        break;

      // OSR (Output shift counter is reset to 0 by this operation, i.e. full)
      case 0b111:
        this.outputShiftReg = value;
        this.outputShiftCount = 0;
        break;
    }
  }

  readUint32(offset: number) {
    switch (offset + SM0_CLKDIV) {
      case SM0_CLKDIV:
        return (this.clockDivInt << 16) | (this.clockDivFrac << 8);
      case SM0_EXECCTRL:
        return this.execCtrl;
      case SM0_SHIFTCTRL:
        return this.shiftCtrl;
      case SM0_ADDR:
        return this.pc;
      case SM0_INSTR:
        return this.pio.instructions[this.pc];
      case SM0_PINCTRL:
        return this.pinCtrl;
    }
    this.pio.error(`Read from invalid state machine register: ${offset}`);
    return 0;
  }

  writeUint32(offset: number, value: number) {
    switch (offset + SM0_CLKDIV) {
      case SM0_CLKDIV:
        this.clockDivFrac = (value >>> 8) & 0xff;
        this.clockDivInt = value >>> 16;
        // 분주기는 멈추지 않고 이어서 돈다. 누산값이 새 분주비를 넘으면 다음 사이클에 한 번 낸다.
        this.dividerAcc = Math.min(this.dividerAcc, this.divisor - 1);
        break;
      case SM0_EXECCTRL:
        // 비트 6:5는 예약이고 EXEC_STALLED[31]은 RO다(표 391).
        this.execCtrl = ((value & 0x7fffff9f) | (this.execCtrl & 0x80000000)) >>> 0;
        if (!this.outSticky && (this.stickyPins || this.stickyDirs)) {
          this.releaseSticky();
          // 거둔 뒤 다른 OUT_STICKY 상태 머신의 쓰기가 드러나면 그 핀이 바로 바뀐다
          this.pio.checkChangedPins();
        }
        break;
      case SM0_SHIFTCTRL:
        {
          const oldShiftCtrl = this.shiftCtrl;
          // [15:0]은 예약이다(표 392).
          this.shiftCtrl = (value & 0xffff0000) >>> 0;
          this.updateFifoJoin(oldShiftCtrl);
        }
        break;
      case SM0_ADDR:
        /* read-only */
        break;
      case SM0_INSTR:
        // 새 명령이 멈춘 명령(이전 INSTR 또는 프로그램 메모리)을 대체한다(§3.5.7).
        // 프로그램 메모리 명령이 멈춘 경우 PC가 그대로라서 다음 step()에서 다시 실행된다.
        this.cancelWait();
        this.advanceOnRelease = false;
        this.injecting = true;
        this.executeInstruction(value & 0xffff);
        if (this.execValid) {
          // 주입한 OUT/MOV EXEC의 대상 명령도 바로 실행한다(§3.5.7)
          this.execValid = false;
          this.executeInstruction(this.execOpcode);
        }
        this.injecting = false;
        if (this.waiting) {
          this.execCtrl |= EXECCTRL_EXEC_STALLED;
        }
        // 주입한 명령은 바로 실행된다(표 394). 바뀐 핀도 다음 step()을 기다리지 않고 GPIO에 알린다
        this.pio.checkChangedPins();
        break;
      case SM0_PINCTRL:
        this.pinCtrl = value;
        break;
      default:
        this.pio.error(`Write to invalid state machine register: ${offset}`);
    }
  }

  get fifoStat() {
    const result =
      (this.txFIFO.empty ? FSTAT_TXEMPTY : 0) |
      (this.txFIFO.full ? FSTAT_TXFULL : 0) |
      (this.rxFIFO.empty ? FSTAT_RXEMPTY : 0) |
      (this.rxFIFO.full ? FSTAT_RXFULL : 0);
    return result << this.index;
  }

  restart() {
    this.delayCounter = 0;
    this.execValid = false;
    this.inputShiftCount = 0;
    this.outputShiftCount = 32;
    this.inputShiftReg = 0;
    this.cancelWait();
    // OUT_STICKY가 내보내던 쓰기를 거둔다. 핀 값은 마지막으로 적용된 값이 남는다(표 390 SM_RESTART).
    this.releaseSticky();
  }

  /**
   * 멈춘 명령을 취소한다. EXEC_STALLED와 이 머신의 FDEBUG TXSTALL·RXSTALL 래치를 함께 지운다.
   * FDEBUG 플래그 자체는 write-1-to-clear로 지운다.
   */
  private cancelWait() {
    this.waiting = false;
    this.waitType = WaitType.None;
    this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
    this.clearStallLatches();
  }

  private clearStallLatches() {
    this.pio.txStall &= ~(FDEBUG_TXSTALL << this.index);
    this.pio.rxStall &= ~(FDEBUG_RXSTALL << this.index);
  }

  /** CLKDIV를 1/256 사이클 단위로 환산한 값. INT=0은 65536이다(표 390). */
  get divisor() {
    return (this.clockDivInt || 65536) * 256 + this.clockDivFrac;
  }

  /** 분주기 위상을 0으로 되돌린다(CTRL.CLKDIV_RESTART). */
  clkDivRestart() {
    this.dividerAcc = 0;
  }

  /**
   * clk_sys를 `cycles` 사이클 진행시키고 그동안 분주기가 낸 클록 인에이블 수를 돌려준다.
   * 사이클마다 256을 더하고 CLKDIV에 닿으면 빼며 한 번 낸다. 1차 델타-시그마 분주기와 같다(§3.5.5).
   */
  advanceDivider(cycles: number) {
    const total = this.dividerAcc + 256 * cycles;
    const divisor = this.divisor;
    const ticks = Math.floor(total / divisor);
    this.dividerAcc = total - ticks * divisor;
    return ticks;
  }

  /**
   * 다음에 이 상태 머신이 상태를 바꾸는 사이클까지 필요한 clk_sys 사이클 수.
   * delay 중이면 남은 delay를 건너뛰고, 멈춘 명령은 해제 조건을 매 틱 확인한다.
   * 백그라운드 autopull로 채울 데이터가 있으면 다음 틱이다.
   */
  cyclesUntilAction() {
    const ticks = this.autopullPending && !this.txFIFO.empty ? 1 : this.delayCounter + 1;
    return Math.max(1, Math.ceil((ticks * this.divisor - this.dividerAcc) / 256));
  }

  checkWait() {
    if (!this.waiting) {
      return;
    }

    // 멈췄던 OUT PC가 풀리며 PC를 바꿨는지 기록한다. 바꿨으면 풀릴 때 PC를 넘기지 않는다
    let pcWritten = false;
    switch (this.waitType) {
      case WaitType.IRQ: {
        const irqValue = !!(this.pio.irq & (1 << this.waitIndex));
        if (irqValue === this.waitPolarity) {
          this.waiting = false;
          if (irqValue) {
            this.pio.irq &= ~(1 << this.waitIndex);
          }
        }
        break;
      }

      case WaitType.Pin: {
        if (
          this.waitIndex < this.rp2040.gpio.length &&
          this.rp2040.gpio[this.waitIndex].inputValue === this.waitPolarity
        ) {
          this.waiting = false;
        }
        break;
      }

      case WaitType.rxFIFO: {
        if (!this.rxFIFO.full) {
          this.rxFIFO.push(this.waitIndex);
          this.waiting = false;
          this.updateDMARx();
          this.pio.interrupts.refresh();
        }
        break;
      }

      case WaitType.txFIFO: {
        if (!this.txFIFO.empty) {
          this.outputShiftReg = this.txFIFO.pull();
          this.waiting = false;
          this.updateDMATx();
          this.pio.interrupts.refresh();
        }
        break;
      }

      case WaitType.Out: {
        if (!this.txFIFO.empty) {
          this.outputShiftReg = this.txFIFO.pull();
          // OUT PC만 updatePC를 내린다. 멈춤 동안 내려 둔 값은 바로 되돌린다
          this.updatePC = true;
          this.outInstruction(this.waitIndex);
          pcWritten = !this.updatePC;
          this.updatePC = false;
          this.waiting = false;
          this.updateDMATx();
          this.pio.interrupts.refresh();
        }
        break;
      }
    }

    if (!this.waiting) {
      if (this.advanceOnRelease && !pcWritten) {
        this.nextPC();
      }
      const execStalled = this.execCtrl & EXECCTRL_EXEC_STALLED;
      this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
      // 프로그램 명령이 자기 사이클 밖에서 풀린 경우다. CPU의 FIFO·IRQ 접근, 다른 상태 머신의 IRQ, 입력 변화가 원인이다.
      // 멈춘 명령은 다음 사이클에도 실행 중이므로 다음 틱을 그 명령의 마지막 사이클로 쓴다(§3.2.4).
      const externalRelease = this.stepping || this.injecting || execStalled ? 0 : 1;
      // FJOIN 변경처럼 CPU의 FIFO 접근 없이 멈춤이 풀린 경우에도 래치를 남기지 않는다
      this.clearStallLatches();
      if (this.execValid && execStalled) {
        // SMx_INSTR로 주입한 OUT EXEC가 풀렸다. 주입한 명령은 분주기와 delay를 무시하므로 대상 명령도 바로 실행한다(§3.5.7).
        // PC는 주입한 명령이 진행시키지 않는다. 대상 명령이 멈추면 EXEC_STALLED를 다시 켠다.
        this.execValid = false;
        this.advanceOnRelease = false;
        this.delayCounter = 0;
        this.injecting = true;
        this.executeInstruction(this.execOpcode);
        this.injecting = false;
        if (this.waiting) {
          this.execCtrl |= EXECCTRL_EXEC_STALLED;
        }
      } else if (this.execValid) {
        // 프로그램의 OUT EXEC가 풀렸다. 대상 명령은 다음 사이클에 실행한다. OUT EXEC 자체의 delay는 무시한다(§3.4.5.2).
        this.delayCounter = externalRelease;
      } else {
        // delay는 멈춤이 풀린 사이클 뒤에 시작한다(§3.2.4)
        this.delayCounter = Math.max(0, this.waitDelay) + externalRelease;
      }
    }
  }
}
export class RPPIO extends BasePeripheral implements Peripheral {
  readonly instructions = new Uint32Array(32);
  readonly dreqRx = this.index ? dreqRx1 : dreqRx0;
  readonly dreqTx = this.index ? dreqTx1 : dreqTx0;
  readonly machines = [
    new StateMachine(this.rp2040, this, 0),
    new StateMachine(this.rp2040, this, 1),
    new StateMachine(this.rp2040, this, 2),
    new StateMachine(this.rp2040, this, 3),
  ];

  fdebug = 0;
  txStall = 0;
  rxStall = 0;
  inputSyncBypass = 0;
  irq = 0;
  pinValues = 0;
  pinDirections = 0;
  oldPinValues = 0;
  oldPinDirections = 0;
  /**
   * 다음 상태 머신 동작 시각까지 거는 가상 시계 알람.
   * 알람이 불리면 시각을 역산한 값과 무관하게 겨냥한 사이클까지 진행한다.
   * 역산만 쓰면 큰 시각에서 부동소수점 오차로 0사이클이 나와 같은 시각에 알람이 끝없이 다시 걸린다.
   */
  private readonly alarm = this.rp2040.clock.createAlarm(() => {
    this.advance(this.alarmCycle);
    this.schedule();
  });
  /** 사이클 번호 0의 가상 시각(ns). clk_sys가 바뀐 시각이다. */
  private baseNanos = this.rp2040.clock.nanos;
  /** `baseNanos` 이후 분주기와 상태 머신에 반영한 clk_sys 사이클 수 */
  private syncedCycles = 0;
  /** 알람이 겨냥한 사이클 번호(`baseNanos` 기준) */
  private alarmCycle = 0;
  /** `baseNanos` 이후의 사이클 길이를 정하는 clk_sys 주파수(Hz) */
  private sysFreq = 0;

  /**
   * INTR은 FIFO 수준(비트 7:0)과 `irq` 플래그(비트 11:8)에서 계산하는 읽기 전용 값이다.
   * IRQ0 그룹이 `firstIrq`, IRQ1 그룹이 `firstIrq + 1` 라인을 구동한다.
   */
  readonly interrupts: InterruptRegisters;

  /**
   * 명령 메모리, 상태 머신, IRQ 플래그, FDEBUG, 인터럽트 레지스터를 리셋값으로 돌리고 예약한 알람을 취소한다.
   * 핀 출력은 0으로 둔다. GPIO에는 알리지 않는다. RP2040이 IO_BANK0 리셋이나 리셋 후처리로 핀을 다시 맞춘다.
   */
  reset() {
    this.alarm.cancel();
    this.instructions.fill(0);
    for (const machine of this.machines) {
      machine.reset();
    }
    this.fdebug = 0;
    this.txStall = 0;
    this.rxStall = 0;
    this.inputSyncBypass = 0;
    this.irq = 0;
    this.pinValues = 0;
    this.pinDirections = 0;
    this.oldPinValues = 0;
    this.oldPinDirections = 0;
    this.baseNanos = this.rp2040.clock.nanos;
    this.syncedCycles = 0;
    this.alarmCycle = 0;
    this.sysFreq = this.rp2040.clocks.frequency('sys');
    this.interrupts.reset();
  }

  constructor(
    rp2040: RP2040,
    name: string,
    readonly firstIrq: number,
    readonly index: number,
  ) {
    super(rp2040, name);
    // PIO0과 PIO1만 있다. 다른 index는 FUNCSEL이 정해지지 않아 등록에서 RangeError가 난다.
    rp2040.gpioOutputSources.register([FUNCTION_PIO0, FUNCTION_PIO1][index], {
      outputEnable: () => this.outputDirections,
      outputValue: () => this.outputValues,
    });
    this.interrupts = new InterruptRegisters((irq, level) => this.rp2040.setInterrupt(irq, level), {
      bits: 0xfff,
      intr: INTR,
      groups: [standardGroup(firstIrq, IRQ0_INTE), standardGroup(firstIrq + 1, IRQ1_INTE)],
      clear: [],
      computed: () => this.fifoAndIrqFlags,
    });
    this.sysFreq = rp2040.clocks.frequency('sys');
    rp2040.clocks.onChange('sys', (hz) => {
      // 바뀌기 전 주파수로 지금까지의 사이클을 반영한 뒤 새 주파수로 이어간다.
      // 사이클 중간에 바뀌면 남은 부분은 버린다.
      this.advance();
      this.sysFreq = hz;
      this.baseNanos = this.rp2040.clock.nanos;
      this.syncedCycles = 0;
      this.schedule();
    });
  }

  /** FIFO 수준(비트 7:0)과 `irq` 플래그(비트 11:8)로 만드는 INTR 값 */
  private get fifoAndIrqFlags() {
    return (
      ((this.irq & 0xf) << 8) |
      (!this.machines[3].txFIFO.full ? 0x80 : 0) |
      (!this.machines[2].txFIFO.full ? 0x40 : 0) |
      (!this.machines[1].txFIFO.full ? 0x20 : 0) |
      (!this.machines[0].txFIFO.full ? 0x10 : 0) |
      (!this.machines[3].rxFIFO.empty ? 0x08 : 0) |
      (!this.machines[2].rxFIFO.empty ? 0x04 : 0) |
      (!this.machines[1].rxFIFO.empty ? 0x02 : 0) |
      (!this.machines[0].rxFIFO.empty ? 0x01 : 0)
    );
  }

  protected peekUint32(offset: number) {
    // RXFn은 읽으면 RX FIFO에서 꺼낸다.
    switch (offset) {
      case RXF0:
      case RXF1:
      case RXF2:
      case RXF3:
        return 0;
    }
    return super.peekUint32(offset);
  }

  readUint32(offset: number) {
    if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
      return this.machines[0].readUint32(offset - SM0_CLKDIV);
    }
    if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
      return this.machines[1].readUint32(offset - SM1_CLKDIV);
    }
    if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
      return this.machines[2].readUint32(offset - SM2_CLKDIV);
    }
    if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
      return this.machines[3].readUint32(offset - SM3_CLKDIV);
    }

    switch (offset) {
      case CTRL:
        return (
          (this.machines[0].enabled ? 1 << 0 : 0) |
          (this.machines[1].enabled ? 1 << 1 : 0) |
          (this.machines[2].enabled ? 1 << 2 : 0) |
          (this.machines[3].enabled ? 1 << 3 : 0)
        );
      case FSTAT:
        return (
          this.machines[0].fifoStat |
          this.machines[1].fifoStat |
          this.machines[2].fifoStat |
          this.machines[3].fifoStat
        );
      case FDEBUG:
        return this.fdebug;
      case FLEVEL:
        return (
          (this.machines[0].txFIFO.itemCount & 0xf) |
          ((this.machines[0].rxFIFO.itemCount & 0xf) << 4) |
          ((this.machines[1].txFIFO.itemCount & 0xf) << 8) |
          ((this.machines[1].rxFIFO.itemCount & 0xf) << 12) |
          ((this.machines[2].txFIFO.itemCount & 0xf) << 16) |
          ((this.machines[2].rxFIFO.itemCount & 0xf) << 20) |
          ((this.machines[3].txFIFO.itemCount & 0xf) << 24) |
          ((this.machines[3].rxFIFO.itemCount & 0xf) << 28)
        );

      case RXF0:
        return this.machines[0].readFIFO();
      case RXF1:
        return this.machines[1].readFIFO();
      case RXF2:
        return this.machines[2].readFIFO();
      case RXF3:
        return this.machines[3].readFIFO();
      case IRQ:
        return this.irq;
      case IRQ_FORCE:
        return 0;
      case INPUT_SYNC_BYPASS:
        return this.inputSyncBypass;
      case DBG_PADOUT:
        return this.outputValues;
      case DBG_PADOE:
        return this.outputDirections;
      case DBG_CFGINFO:
        return 0x200404;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    // 쓰기가 상태 머신 상태를 바꾸기 전에 지금 시각까지 진행해 두고, 쓴 뒤에 다음 동작 시각을 다시 건다.
    this.advance();
    this.writeRegister(offset, value);
    this.schedule();
  }

  private writeRegister(offset: number, value: number) {
    if (offset >= INSTR_MEM0 && offset <= INSTR_MEM31) {
      const index = (offset - INSTR_MEM0) >> 2;
      this.instructions[index] = value & 0xffff;
      return;
    }
    if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
      this.machines[0].writeUint32(offset - SM0_CLKDIV, value);
      return;
    }
    if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
      this.machines[1].writeUint32(offset - SM1_CLKDIV, value);
      return;
    }
    if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
      this.machines[2].writeUint32(offset - SM2_CLKDIV, value);
      return;
    }
    if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
      this.machines[3].writeUint32(offset - SM3_CLKDIV, value);
      return;
    }
    switch (offset) {
      case CTRL: {
        for (let index = 0; index < 4; index++) {
          this.machines[index].enabled = value & (1 << index) ? true : false;
          if (value & (1 << (4 + index))) {
            this.machines[index].restart();
          }
          if (value & (1 << (8 + index))) {
            this.machines[index].clkDivRestart();
          }
        }
        // SM_RESTART가 OUT_STICKY 쓰기를 거둔 뒤 다른 OUT_STICKY 상태 머신의 쓰기가 드러나면 그 핀이 바뀐다
        this.checkChangedPins();
        break;
      }
      case FDEBUG:
        this.fdebug &= ~this.rawWriteValue;
        this.fdebug |= this.txStall | this.rxStall;
        break;
      case TXF0:
        this.machines[0].writeFIFO(value);
        break;
      case TXF1:
        this.machines[1].writeFIFO(value);
        break;
      case TXF2:
        this.machines[2].writeFIFO(value);
        break;
      case TXF3:
        this.machines[3].writeFIFO(value);
        break;
      case IRQ:
        this.irq &= ~this.rawWriteValue;
        this.irqUpdated();
        break;
      case INPUT_SYNC_BYPASS:
        this.inputSyncBypass = value;
        break;
      case IRQ_FORCE:
        this.irq |= value;
        this.irqUpdated();
        break;
      default:
        super.writeUint32(offset, value);
    }
  }

  /**
   * 핀에 나가는 레벨. 마지막 쓰기(`pinValues`) 위에 OUT_STICKY 상태 머신이 계속 내보내는 쓰기를 번호 순서로 얹는다.
   * 높은 번호가 우선한다(§3.5.6.1). 가정: 다른 상태 머신의 한 번 쓰기가 사이클 하나 동안 보이는 것은 모델링하지 않는다.
   */
  get outputValues() {
    let value = this.pinValues;
    for (const machine of this.machines) {
      if (machine.stickyPins) {
        value = (value & ~machine.stickyPins.mask) | machine.stickyPins.shifted;
      }
    }
    return (value & 0x3fffffff) >>> 0;
  }

  /** 핀 방향(Hi/Lo-Z). `outputValues`와 같은 규칙으로 OUT_STICKY 쓰기를 얹는다. */
  get outputDirections() {
    let value = this.pinDirections;
    for (const machine of this.machines) {
      if (machine.stickyDirs) {
        value = (value & ~machine.stickyDirs.mask) | machine.stickyDirs.shifted;
      }
    }
    return (value & 0x3fffffff) >>> 0;
  }

  /** 핀 창의 값을 래치(`pinValues`·`pinDirections`)에 접어 넣는다. 거둔 OUT_STICKY 쓰기를 마지막 적용값으로 남긴다. */
  commitPinWindow(window: { mask: number; shifted: number }, target: 'values' | 'directions') {
    const key = target === 'values' ? 'pinValues' : 'pinDirections';
    this[key] = ((this[key] & ~window.mask) | window.shifted) & 0x3fffffff;
  }

  pinValuesChanged(value: number, firstPin: number, count: number) {
    const { mask, shifted } = pinWindow(value, firstPin, count);
    this.pinValues = ((this.pinValues & ~mask) | shifted) & 0x3fffffff;
  }

  pinDirectionsChanged(value: number, firstPin: number, count: number) {
    const { mask, shifted } = pinWindow(value, firstPin, count);
    this.pinDirections = ((this.pinDirections & ~mask) | shifted) & 0x3fffffff;
  }

  irqUpdated() {
    for (const machine of this.machines) {
      machine.checkWait();
    }
    this.interrupts.refresh();
  }

  checkChangedPins() {
    const directions = this.outputDirections;
    const values = this.outputValues;
    const changedPins = (this.oldPinDirections ^ directions) | (this.oldPinValues ^ values);
    if (changedPins) {
      this.oldPinDirections = directions;
      this.oldPinValues = values;

      this.rp2040.gpioOutputSources.outputChanged(changedPins);
    }
  }

  /**
   * 분주기를 거치지 않고 켜진 상태 머신마다 한 사이클을 실행한다. 사이클 규칙을 단위로 확인하는 데 쓴다.
   * 실행 중에는 가상 시계 알람이 분주기 틱에 맞춰 상태 머신을 실행한다.
   */
  step() {
    for (const machine of this.machines) {
      // CTRL.SM_ENABLE이 꺼진 머신은 명령 메모리를 실행하지 않는다.
      // SMx_INSTR 쓰기로 즉시 실행하는 경로는 이 루프와 별개다.
      if (machine.enabled) {
        machine.step();
      }
    }
    this.checkChangedPins();
  }

  /**
   * 가상 시계의 현재 시각까지 clk_sys 사이클을 진행한다.
   * 분주기는 SM_ENABLE과 무관하게 돌고, 켜진 상태 머신은 분주기가 낸 틱마다 한 사이클을 실행한다(§3.5.5).
   */
  private advance(minCycle = 0) {
    const { sysFreq } = this;
    const nanos = this.rp2040.clock.nanos;
    if (sysFreq <= 0) {
      this.baseNanos = nanos;
      this.syncedCycles = 0;
      return;
    }
    // 사이클 경계 시각은 baseNanos에서 매번 곱해 구한다. 더해 나가면 오차가 쌓인다.
    // 알람은 사이클 경계 시각에 불려서 나눗셈 결과가 정수에 가깝다. 부동소수점 오차만 흡수한다.
    const elapsed = Math.floor(((nanos - this.baseNanos) * sysFreq) / 1e9 + 1e-6);
    const cycles = Math.max(elapsed, minCycle) - this.syncedCycles;
    if (cycles <= 0) {
      return;
    }
    this.syncedCycles += cycles;
    let executed = false;
    for (const machine of this.machines) {
      let ticks = machine.advanceDivider(cycles);
      if (machine.enabled) {
        for (; ticks > 0; ticks--) {
          machine.step();
          executed = true;
        }
      }
    }
    if (executed) {
      this.checkChangedPins();
    }
  }

  /** 켜진 상태 머신 중 가장 이른 동작 시각에 알람을 건다. 켜진 머신이 없으면 알람을 걸지 않는다. */
  private schedule() {
    this.alarm.cancel();
    if (this.sysFreq <= 0) {
      return;
    }
    let cycles = Infinity;
    for (const machine of this.machines) {
      if (machine.enabled) {
        cycles = Math.min(cycles, machine.cyclesUntilAction());
      }
    }
    if (cycles === Infinity) {
      return;
    }
    this.alarmCycle = this.syncedCycles + cycles;
    const target = this.baseNanos + (this.alarmCycle * 1e9) / this.sysFreq;
    this.alarm.schedule(Math.max(0, target - this.rp2040.clock.nanos));
  }

  stop() {
    for (const machine of this.machines) {
      machine.enabled = false;
    }
    this.alarm.cancel();
  }
}
