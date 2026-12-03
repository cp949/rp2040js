import { IAlarm } from '../clock/clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import {
  parseSetupPacket,
  StandardRequest,
  USBDevice,
  USBTransferResult,
} from '../usb/usb-device.js';
import { InterruptRegisters } from './interrupt-registers.js';
import { BasePeripheral } from './peripheral.js';
import { RegisterTable } from './register-table.js';
import { UsbDeviceEndpoint, UsbEndpointDpram, UsbEndpointHost } from './usb-device-endpoint.js';

const ENDPOINT_COUNT = 16;
const USB_HOST_INTERRUPT_ENDPOINTS = 15;

// USB DPSRAM Registers - Device mode
const EP0_IN_BUFFER_CONTROL = 0x80;
const EP15_OUT_BUFFER_CONTROL = 0xfc;

// USB DPRAM Registers - Host mode
// Host DPRAM layout (from pico-sdk hardware/structs/usb.h):
// 0x00-0x07: setup_packet (8 bytes)
// 0x08-0x7f: int_ep_ctrl[15] (15 × 8 bytes, ctrl + spare per entry)
// 0x80: epx_buf_ctrl (4 bytes)
// 0x84: _spare0 (4 bytes)
// 0x88-0xff: int_ep_buffer_ctrl[15] (15 × 8 bytes, ctrl + spare per entry)
// 0x100: epx_ctrl (4 bytes)
// 0x104-0x17f: _spare1 (124 bytes)
// 0x180+: epx_data buffer (up to end of DPRAM)
const HOST_SETUP_PACKET = 0x00;
const HOST_INT_EP_CTRL_BASE = 0x08; // int_ep_ctrl[0] at 0x08, stride 8
const HOST_INT_EP_BUF_CTRL_BASE = 0x88; // int_ep_buffer_ctrl[0] at 0x88, stride 8
const HOST_EPX_BUF_CTRL = 0x80;
const HOST_EPX_DATA = 0x180;

// Endpoint Control bits
const EP_CTRL_HOST_INTERRUPT_INTERVAL_LSB = 16;

// Buffer Control bits
const USB_BUF_CTRL_AVAILABLE = 1 << 10;
const USB_BUF_CTRL_FULL = 1 << 15;
const USB_BUF_CTRL_LEN_MASK = 0x3ff;
const USB_BUF_CTRL_DATA1_PID = 1 << 13;

// USB Peripheral Registers
const ADDR_ENDP = 0x0;
const ADDR_ENDP1 = 0x04;
const ADDR_ENDP15 = 0x3c;
const MAIN_CTRL = 0x40;
const SOF_WR = 0x44;
const SOF_RD = 0x48;
const SIE_CTRL = 0x4c;
const SIE_STATUS = 0x50;
const INT_EP_CTRL = 0x54;
const BUFF_STATUS = 0x58;
const BUFF_CPU_SHOULD_HANDLE = 0x5c;
const EP_ABORT = 0x60;
const EP_ABORT_DONE = 0x64;
const EP_STALL_ARM = 0x68;
const NAK_POLL = 0x6c;
// NAK_POLL 리셋값(표 432): DELAY_FS·DELAY_LS 모두 0x10
const NAK_POLL_RESET = 0x00100010;
const EP_STATUS_STALL_NAK = 0x70;
const USB_MUXING = 0x74;
const USB_PWR = 0x78;
const USBPHY_DIRECT = 0x7c;
const USBPHY_DIRECT_OVERRIDE = 0x80;
const USBPHY_TRIM = 0x84;
// INTE·INTF·INTS는 InterruptRegisters가 INTR 다음의 표준 배치로 맡는다.
const INTR = 0x8c;

// MAIN_CTRL bits
const SIM_TIMING = 1 << 31;
const HOST_NDEVICE = 1 << 1;
const CONTROLLER_EN = 1 << 0;

// ADDR_ENDP 쓰기 가능 비트. 예약 비트는 저장하지 않는다.
// 표 419(389쪽): ENDPOINT 19:16, ADDRESS 6:0
const ADDR_ENDP_WRITE_MASK = 0x000f007f;
// 표 420(389쪽): INTEP_PREAMBLE 26, INTEP_DIR 25, ENDPOINT 19:16, ADDRESS 6:0
const INT_EP_ADDR_WRITE_MASK = 0x060f007f;

// SIE_CTRL bits (host mode)
const SIE_CTRL_RESET_BUS = 1 << 13;
const SIE_CTRL_STOP_TRANS = 1 << 4;
const SIE_CTRL_SOF_EN = 1 << 9;
const SIE_CTRL_RECEIVE_DATA = 1 << 3;
const SIE_CTRL_SEND_DATA = 1 << 2;
const SIE_CTRL_SEND_SETUP = 1 << 1;
const SIE_CTRL_START_TRANS = 1 << 0;
// 표 424(390~391쪽)에서 SC(쓰면 켜지고 스스로 지워짐)가 아닌 RW 비트: 31:24, 18:15, 11:8, 6, 3:1.
// 나머지는 예약이거나 SC라 저장하지 않는다. START_TRANS는 트랜잭션이 끝날 때까지만 따로 남긴다.
const SIE_CTRL_RW_MASK = 0xff078f4e;

// SIE_STATUS bits
const SIE_DATA_SEQ_ERROR = 1 << 31;
const SIE_ACK_REC = 1 << 30;
const SIE_STALL_REC = 1 << 29;
const SIE_NAK_REC = 1 << 28;
const SIE_RX_TIMEOUT = 1 << 27;
const SIE_RX_OVERFLOW = 1 << 26;
const SIE_BIT_STUFF_ERROR = 1 << 25;
const SIE_CRC_ERROR = 1 << 24;
const SIE_BUS_RESET = 1 << 19;
const SIE_TRANS_COMPLETE = 1 << 18;
const SIE_SETUP_REC = 1 << 17;
const SIE_CONNECTED = 1 << 16;
const SIE_RESUME = 1 << 11;
const SIE_SPEED_FS_VALUE = 2; // Full speed
const SIE_SUSPENDED = 1 << 4;
const SIE_LINE_STATE_MASK = 0x3;
const SIE_LINE_STATE_SHIFT = 2;
const SIE_VBUS_DETECTED = 1 << 0;

// 쓸 수 있는 비트. 나머지는 예약이라 저장하지 않는다.
const INT_EP_CTRL_WRITE_BITS = 0xfffe; // INT_EP_ACTIVE[15:1](표 431)
const EP_STALL_ARM_WRITE_BITS = 0x3; // EP0_OUT, EP0_IN(표 433)
const NAK_POLL_WRITE_BITS = 0x03ff03ff; // DELAY_FS[25:16], DELAY_LS[9:0](표 434)
const USB_PWR_WRITE_BITS = 0x3f; // 표 435

// USB_MUXING bits
const SOFTCON = 1 << 3;
const TO_DIGITAL_PAD = 1 << 2;
const TO_EXTPHY = 1 << 1;
const TO_PHY = 1 << 0;

// USB_PWR bits
const PWR_VBUS_DETECT = 1 << 3;
const PWR_VBUS_DETECT_OVERRIDE_EN = 1 << 2;

// INTR bits (directly from RP2040 datasheet)
const INTR_SETUP_REQ = 1 << 16;
const INTR_DEV_RESUME_FROM_HOST = 1 << 15;
const INTR_DEV_SUSPEND = 1 << 14;
const INTR_DEV_CONN_DIS = 1 << 13;
const INTR_BUS_RESET = 1 << 12;
const INTR_VBUS_DETECT = 1 << 11;
const INTR_STALL = 1 << 10;
const INTR_ERROR_CRC = 1 << 9;
const INTR_ERROR_BIT_STUFF = 1 << 8;
const INTR_ERROR_RX_OVERFLOW = 1 << 7;
const INTR_ERROR_RX_TIMEOUT = 1 << 6;
const INTR_ERROR_DATA_SEQ = 1 << 5;
const INTR_BUFF_STATUS = 1 << 4;
const INTR_TRANS_COMPLETE = 1 << 3;
const INTR_HOST_SOF = 1 << 2;
const INTR_HOST_CONN_DIS = 1 << 0;

// SIE Line states
enum SIELineState {
  SE0 = 0b00,
  J = 0b01,
  K = 0b10,
  SE1 = 0b11,
}

const SIE_WRITECLEAR_MASK =
  SIE_DATA_SEQ_ERROR |
  SIE_ACK_REC |
  SIE_STALL_REC |
  SIE_NAK_REC |
  SIE_RX_TIMEOUT |
  SIE_RX_OVERFLOW |
  SIE_BIT_STUFF_ERROR |
  SIE_CONNECTED |
  SIE_CRC_ERROR |
  SIE_BUS_RESET |
  SIE_TRANS_COMPLETE |
  SIE_SETUP_REC |
  SIE_RESUME;

class USBEndpointAlarm {
  buffers: Uint8Array[] = [];

  constructor(readonly alarm: IAlarm) {}

  schedule(buffer: Uint8Array, delayNanos: number) {
    this.buffers.push(buffer);
    this.alarm.schedule(delayNanos);
  }
}

export class RPUSBController extends BasePeripheral {
  // Common registers
  private addrEndp = 0;
  private mainCtrl = 0;
  private sieStatus = 0;
  private buffStatus = 0;
  private buffCpuShouldHandle = 0;

  // Host mode registers
  private sieCtrl = 0;
  private sofFrameNumber = 0;
  private devAddrCtrl = 0; // Device address and endpoint for non-interrupt transfers
  // oxlint-disable-next-line unicorn/no-new-array -- 고정 길이 배열을 만든 뒤 0으로 채운다.
  private intEpAddrCtrl: number[] = new Array(USB_HOST_INTERRUPT_ENDPOINTS).fill(0);
  private intEpCtrl = 0; // Interrupt endpoint control (enable bits)
  private usbPwr = 0;
  // PHY 직접 제어와 연결 선택(표 434, 436~438). PHY 모델이 없어 값을 저장만 한다.
  // USBPHY_DIRECT의 RX_*·과전압·과전류(RO, 22:16·21:19)는 라인 상태를 모델링하지 않아 0으로 읽는다.
  private readonly registers = new RegisterTable([
    {
      offset: USB_MUXING,
      writeMask: SOFTCON | TO_DIGITAL_PAD | TO_EXTPHY | TO_PHY,
      // hw_enumeration_fix_force_ls_j() / hw_enumeration_fix_finish()의 busy wait를 넘기는 우회.
      set: (value) => {
        if (value & TO_DIGITAL_PAD && !(value & TO_PHY)) {
          this.sieStatus |= SIE_CONNECTED;
        }
      },
    },
    // RW: TX_DIFFMODE~TX_DP_OE[15:8], DM_PULLDN_EN~DM_PULLUP_HISEL[6:4], DP_PULLDN_EN~DP_PULLUP_HISEL[2:0]
    { offset: USBPHY_DIRECT, writeMask: 0xff77 },
    { offset: USBPHY_DIRECT_OVERRIDE, writeMask: 0x9fff },
    // DM_PULLDN_TRIM[12:8], DP_PULLDN_TRIM[4:0]. 리셋은 둘 다 0x1f
    { offset: USBPHY_TRIM, reset: 0x1f1f, writeMask: 0x1f1f },
  ]);
  private nakPoll = NAK_POLL_RESET;
  private epAbort = 0;
  private epAbortDone = 0;
  private epStallArm = 0;
  private epStatusStallNak = 0;

  // Host mode state
  private hostMode = false;
  private sofEnabled = false;
  private connectedDevice: USBDevice | null = null;
  private pendingSetupResponse: Uint8Array | null = null;
  private controlDataPid = 1; // DATA0/DATA1 toggle for control transfers
  private expectingStatusPhase = false; // True when expecting IN status for control OUT

  // 장치 모드 엔드포인트. 인덱스는 번호 * 2 + (OUT이면 1)이다.
  private readonly deviceEndpoints: UsbDeviceEndpoint[] = [];

  // Alarms
  private readonly endpointReadAlarms: USBEndpointAlarm[];
  private readonly endpointWriteAlarms: USBEndpointAlarm[];
  private readonly resetAlarm: IAlarm;
  private readonly sofAlarm: IAlarm;
  private readonly hostTransactionAlarm: IAlarm;

  // Device mode callbacks
  onUSBEnabled?: () => void;
  onResetReceived?: () => void;
  onEndpointWrite?: (endpoint: number, buffer: Uint8Array) => void;
  onEndpointRead?: (endpoint: number, byteCount: number) => void;
  /**
   * `endpointReadDone`로 예약한 데이터가 장치 엔드포인트에 전달된 뒤에 불린다.
   * 호스트 모델이 다음 전송을 시작해도 되는 시점을 안다.
   */
  onEndpointReadDone?: (endpoint: number) => void;

  readDelayMicroseconds = 10;
  writeDelayMicroseconds = 10; // Determined empirically
  hostTransactionDelayMicroseconds = 5; // Host transaction delay

  /** INTR은 읽기 전용이다. 비트는 SIE_STATUS·BUFF_STATUS를 따라 켜지고 내려가거나 호스트 이벤트가 켠다. */
  readonly interrupts = new InterruptRegisters(
    (irq, level) => this.rp2040.setInterrupt(irq, level),
    { irq: IRQ.USBCTRL, intr: INTR, bits: 0xfffff, clear: [] },
  );

  /**
   * 컨트롤러 레지스터와 호스트 모드 상태를 리셋값으로 돌리고 예약한 엔드포인트·버스 알람을 취소한다.
   * DPRAM 내용과 호스트 모드에 붙인 장치(connectedDevice)는 그대로다. DPRAM은 SRAM처럼 리셋으로 지워지지 않는다.
   */
  reset() {
    for (const endpointAlarm of [...this.endpointReadAlarms, ...this.endpointWriteAlarms]) {
      endpointAlarm.alarm.cancel();
      endpointAlarm.buffers = [];
    }
    for (const endpoint of this.deviceEndpoints) {
      endpoint.reset();
    }
    this.resetAlarm.cancel();
    this.sofAlarm.cancel();
    this.hostTransactionAlarm.cancel();
    this.addrEndp = 0;
    this.mainCtrl = 0;
    this.sieStatus = 0;
    this.buffStatus = 0;
    this.buffCpuShouldHandle = 0;
    this.sieCtrl = 0;
    this.sofFrameNumber = 0;
    this.devAddrCtrl = 0;
    this.intEpAddrCtrl.fill(0);
    this.intEpCtrl = 0;
    this.usbPwr = 0;
    this.registers.reset();
    this.nakPoll = NAK_POLL_RESET;
    this.epAbort = 0;
    this.epAbortDone = 0;
    this.epStallArm = 0;
    this.epStatusStallNak = 0;
    this.hostMode = false;
    this.sofEnabled = false;
    this.pendingSetupResponse = null;
    this.controlDataPid = 1;
    this.expectingStatusPhase = false;
    this.interrupts.reset();
  }

  constructor(rp2040: RP2040, name: string) {
    super(rp2040, name);
    const clock = rp2040.clock;
    const dpram: UsbEndpointDpram = {
      readUint32: (offset) => rp2040.usbDPRAMView.getUint32(offset, true),
      writeUint32: (offset, value) => rp2040.usbDPRAMView.setUint32(offset, value, true),
      slice: (offset, length) => rp2040.usbDPRAM.slice(offset, offset + length),
      set: (data, offset) => rp2040.usbDPRAM.set(data, offset),
    };
    const endpointHost: UsbEndpointHost = {
      startRead: (endpoint, length) => this.onEndpointRead?.(endpoint, length),
      scheduleWrite: (endpoint, buffer) =>
        this.endpointWriteAlarms[endpoint].schedule(buffer, this.writeDelayMicroseconds * 1000),
      bufferDone: (endpoint, out, buffer) => this.indicateBufferReady(endpoint, out, buffer),
      transferComplete: () => {
        this.sieStatus |= SIE_TRANS_COMPLETE;
        this.sieStatusUpdated();
      },
      sieControl: () => this.sieCtrl,
      debug: (message) => this.debug(message),
    };
    for (let i = 0; i < ENDPOINT_COUNT; ++i) {
      this.deviceEndpoints.push(
        new UsbDeviceEndpoint(i, false, dpram, endpointHost),
        new UsbDeviceEndpoint(i, true, dpram, endpointHost),
      );
    }
    this.endpointReadAlarms = [];
    this.endpointWriteAlarms = [];
    for (let i = 0; i < ENDPOINT_COUNT; ++i) {
      this.endpointReadAlarms.push(
        new USBEndpointAlarm(
          clock.createAlarm(() => {
            const buffer = this.endpointReadAlarms[i].buffers.shift();
            if (buffer) {
              this.deviceEndpoints[i * 2 + 1].readDone(buffer);
              this.onEndpointReadDone?.(i);
            }
          }),
        ),
      );
      this.endpointWriteAlarms.push(
        new USBEndpointAlarm(
          clock.createAlarm(() => {
            for (const buffer of this.endpointWriteAlarms[i].buffers) {
              this.onEndpointWrite?.(i, buffer);
            }
            this.endpointWriteAlarms[i].buffers = [];
          }),
        ),
      );
    }
    this.resetAlarm = clock.createAlarm(() => {
      this.sieStatus |= SIE_BUS_RESET;
      this.sieStatusUpdated();
    });

    // Host mode alarms
    this.sofAlarm = clock.createAlarm(() => {
      this.generateSOF();
    });
    this.hostTransactionAlarm = clock.createAlarm(() => {
      this.completeHostTransaction();
    });
  }

  readUint32(offset: number) {
    const tableValue = this.registers.read(offset);
    if (tableValue !== undefined) {
      return tableValue;
    }
    // Handle interrupt endpoint address registers (ADDR_ENDP1 through ADDR_ENDP15)
    if (offset >= ADDR_ENDP1 && offset <= ADDR_ENDP15 && (offset & 0x3) === 0) {
      const epIndex = (offset - ADDR_ENDP1) >> 2;
      return this.intEpAddrCtrl[epIndex];
    }

    switch (offset) {
      case ADDR_ENDP:
        return this.hostMode ? this.devAddrCtrl : this.addrEndp;
      case MAIN_CTRL:
        return this.mainCtrl;
      case SOF_WR:
        return 0; // Write-only
      case SOF_RD:
        return this.sofFrameNumber & 0x7ff;
      case SIE_CTRL:
        return this.sieCtrl;
      case SIE_STATUS:
        // In host mode, reading SIE_STATUS acknowledges the connection event
        // Clear HOST_CONN_DIS interrupt once firmware reads the status
        if (this.hostMode && this.interrupts.raw & INTR_HOST_CONN_DIS) {
          this.interrupts.clear(INTR_HOST_CONN_DIS);
        }
        return this.sieStatus;
      case INT_EP_CTRL:
        return this.intEpCtrl;
      case BUFF_STATUS:
        return this.buffStatus;
      case BUFF_CPU_SHOULD_HANDLE:
        return this.buffCpuShouldHandle >>> 0;
      case EP_ABORT:
        return this.epAbort;
      case EP_ABORT_DONE:
        return this.epAbortDone;
      case EP_STALL_ARM:
        return this.epStallArm;
      case NAK_POLL:
        return this.nakPoll;
      case EP_STATUS_STALL_NAK:
        return this.epStatusStallNak;
      case USB_PWR:
        return this.usbPwr;
    }
    return super.readUint32(offset);
  }

  writeUint32(offset: number, value: number) {
    if (this.registers.write(offset, value)) {
      return;
    }
    // Handle interrupt endpoint address registers (ADDR_ENDP1 through ADDR_ENDP15)
    if (offset >= ADDR_ENDP1 && offset <= ADDR_ENDP15 && (offset & 0x3) === 0) {
      const epIndex = (offset - ADDR_ENDP1) >> 2;
      this.intEpAddrCtrl[epIndex] = value & INT_EP_ADDR_WRITE_MASK;
      return;
    }

    switch (offset) {
      case ADDR_ENDP:
        if (this.hostMode) {
          this.devAddrCtrl = value & ADDR_ENDP_WRITE_MASK;
        } else {
          this.addrEndp = value & ADDR_ENDP_WRITE_MASK;
        }
        break;
      case MAIN_CTRL:
        this.mainCtrl = value & (SIM_TIMING | CONTROLLER_EN | HOST_NDEVICE);
        this.hostMode = !!(value & HOST_NDEVICE);
        if (value & CONTROLLER_EN) {
          if (this.hostMode) {
            this.debug('USB Host mode enabled');
            // In host mode, check if a device is already connected
            if (this.connectedDevice) {
              this.onDeviceConnected();
            }
          } else {
            this.onUSBEnabled?.();
          }
        }
        break;
      case SOF_WR:
        this.sofFrameNumber = value & 0x7ff;
        break;
      case SIE_CTRL:
        this.handleSieCtrlWrite(value);
        break;
      case INT_EP_CTRL:
        this.intEpCtrl = value & INT_EP_CTRL_WRITE_BITS;
        break;
      case BUFF_STATUS: {
        const cleared = this.buffStatus & this.rawWriteValue;
        this.buffStatus &= ~this.rawWriteValue;
        // 처리하지 않은 버퍼가 남은 엔드포인트는 비트를 다시 켠다.
        if (!this.hostMode) {
          for (let bit = 0; bit < this.deviceEndpoints.length; bit++) {
            if (cleared & (1 << bit)) {
              this.deviceEndpoints[bit].statusCleared();
            }
          }
        }
        this.buffStatusUpdated();
        break;
      }
      case EP_ABORT:
        this.epAbort = value;
        // Immediately mark as done
        this.epAbortDone |= value;
        break;
      case EP_ABORT_DONE:
        this.epAbortDone &= ~this.rawWriteValue;
        break;
      case EP_STALL_ARM:
        this.epStallArm = value & EP_STALL_ARM_WRITE_BITS;
        break;
      case NAK_POLL:
        this.nakPoll = value & NAK_POLL_WRITE_BITS;
        break;
      case EP_STATUS_STALL_NAK:
        this.epStatusStallNak &= ~this.rawWriteValue;
        break;
      case USB_PWR:
        this.usbPwr = value & USB_PWR_WRITE_BITS;
        // VBUS detect override - set VBUS detected in SIE_STATUS
        if (value & PWR_VBUS_DETECT_OVERRIDE_EN) {
          if (value & PWR_VBUS_DETECT) {
            this.sieStatus |= SIE_VBUS_DETECTED;
          } else {
            this.sieStatus &= ~SIE_VBUS_DETECTED;
          }
        }
        break;
      case SIE_STATUS:
        this.sieStatus &= ~(this.rawWriteValue & SIE_WRITECLEAR_MASK);
        // 데이터시트 표 425(SIE_STATUS)·표 439(INTR): SPEED에 쓰면 HOST_CONN_DIS 인터럽트가 지워진다.
        // SPEED 값은 연결된 장치를 나타내므로 유지한다 (TinyUSB가 해제 후 다시 읽음).
        if (this.hostMode && this.rawWriteValue & (0x3 << 8)) {
          this.interrupts.clear(INTR_HOST_CONN_DIS);
        }
        if (this.rawWriteValue & SIE_BUS_RESET) {
          if (!this.hostMode) {
            this.onResetReceived?.();
          }
          this.sieStatus &= ~(SIE_LINE_STATE_MASK << SIE_LINE_STATE_SHIFT);
          this.sieStatus |= (SIELineState.J << SIE_LINE_STATE_SHIFT) | SIE_CONNECTED;
        }
        this.sieStatusUpdated();
        break;

      default:
        super.writeUint32(offset, value);
    }
  }

  DPRAMUpdated(offset: number, _value: number) {
    // Skip device-mode buffer control handling in host mode
    if (this.hostMode) {
      return;
    }
    if (offset >= EP0_IN_BUFFER_CONTROL && offset <= EP15_OUT_BUFFER_CONTROL) {
      const index = (offset - EP0_IN_BUFFER_CONTROL) >> 2;
      this.deviceEndpoints[index]?.bufferControlWritten();
    }
  }

  endpointReadDone(endpoint: number, buffer: Uint8Array, delay = this.readDelayMicroseconds) {
    this.endpointReadAlarms[endpoint].schedule(buffer, delay * 1000);
  }

  resetDevice() {
    this.resetAlarm.schedule(10_000_000); // USB reset takes ~10ms
  }

  sendSetupPacket(setupPacket: Uint8Array) {
    this.rp2040.usbDPRAM.set(setupPacket);
    this.sieStatus |= SIE_SETUP_REC;
    this.sieStatusUpdated();
  }

  private indicateBufferReady(endpoint: number, out: boolean, buffer = 0) {
    const bit = 1 << (endpoint * 2 + (out ? 1 : 0));
    this.buffStatus |= bit;
    // 끝난 버퍼가 buf1이면 1, buf0이면 0(표 428)
    this.buffCpuShouldHandle = (this.buffCpuShouldHandle & ~bit) | (buffer ? bit : 0);
    this.buffStatusUpdated();
  }

  private buffStatusUpdated() {
    this.interrupts.assign(INTR_BUFF_STATUS, this.buffStatus ? INTR_BUFF_STATUS : 0);
  }

  private sieStatusUpdated() {
    // SIE_STATUS의 비트에 대응하는 INTR 비트를 모아 한 번에 맞춘다.
    let mask = 0;
    let value = 0;
    if (this.hostMode) {
      // Host mode interrupt mapping
      const intRegisterMap = [
        [SIE_TRANS_COMPLETE, INTR_TRANS_COMPLETE],
        [SIE_STALL_REC, INTR_STALL],
        [SIE_CRC_ERROR, INTR_ERROR_CRC],
        [SIE_BIT_STUFF_ERROR, INTR_ERROR_BIT_STUFF],
        [SIE_RX_OVERFLOW, INTR_ERROR_RX_OVERFLOW],
        [SIE_RX_TIMEOUT, INTR_ERROR_RX_TIMEOUT],
        [SIE_DATA_SEQ_ERROR, INTR_ERROR_DATA_SEQ],
      ];
      for (const [sieBit, intRawBit] of intRegisterMap) {
        mask |= intRawBit;
        if (this.sieStatus & sieBit) {
          value |= intRawBit;
        }
      }
    } else {
      // Device mode interrupt mapping
      const intRegisterMap = [
        [SIE_TRANS_COMPLETE, INTR_TRANS_COMPLETE],
        [SIE_SETUP_REC, INTR_SETUP_REQ],
        [SIE_RESUME, INTR_DEV_RESUME_FROM_HOST],
        [SIE_SUSPENDED, INTR_DEV_SUSPEND],
        [SIE_CONNECTED, INTR_DEV_CONN_DIS],
        [SIE_BUS_RESET, INTR_BUS_RESET],
        [SIE_VBUS_DETECTED, INTR_VBUS_DETECT],
        [SIE_STALL_REC, INTR_STALL],
        [SIE_CRC_ERROR, INTR_ERROR_CRC],
        [SIE_BIT_STUFF_ERROR, INTR_ERROR_BIT_STUFF],
        [SIE_RX_OVERFLOW, INTR_ERROR_RX_OVERFLOW],
        [SIE_RX_TIMEOUT, INTR_ERROR_RX_TIMEOUT],
        [SIE_DATA_SEQ_ERROR, INTR_ERROR_DATA_SEQ],
      ];
      for (const [sieBit, intRawBit] of intRegisterMap) {
        mask |= intRawBit;
        if (this.sieStatus & sieBit) {
          value |= intRawBit;
        }
      }
    }
    this.interrupts.assign(mask, value);
  }

  // ============ Host Mode Methods ============

  /**
   * Connect a simulated USB device to the host controller.
   */
  connectDevice(device: USBDevice): void {
    this.connectedDevice = device;
    if (this.hostMode && this.mainCtrl & CONTROLLER_EN) {
      this.onDeviceConnected();
    }
  }

  /**
   * Disconnect the simulated USB device from the host controller.
   */
  disconnectDevice(): void {
    if (this.connectedDevice && this.hostMode) {
      this.connectedDevice = null;
      // Clear speed bits to indicate disconnection
      this.sieStatus &= ~(0x3 << 8); // Clear speed bits
      this.interrupts.set(INTR_HOST_CONN_DIS);
    }
    this.connectedDevice = null;
  }

  private onDeviceConnected(): void {
    // Set full-speed device connected (value 2 in speed field, bits 9:8)
    this.sieStatus &= ~(0x3 << 8);
    this.sieStatus |= SIE_SPEED_FS_VALUE << 8;
    this.interrupts.set(INTR_HOST_CONN_DIS);
    this.debug('USB device connected (full-speed)');
  }

  /**
   * 표 424의 SC 비트(RESET_BUS, RESUME, STOP_TRANS, START_TRANS)는 쓰면 동작하고 스스로 지워진다.
   * 별칭 SET·XOR 쓰기는 읽은 값에 쓴 값을 합쳐 보내므로, 남아 있는 SC 비트가 다시 동작하면 안 된다.
   * - RESET_BUS·STOP_TRANS: 즉시 처리하고 저장하지 않는다. RESUME은 원격 깨우기를 모델링하지 않아 저장하지 않는다.
   * - START_TRANS: 트랜잭션이 진행 중일 때만 1로 남고, 이미 1이면 다시 쓰여도 새 트랜잭션을 시작하지 않는다.
   *   0을 써도 진행 중인 트랜잭션은 멈추지 않는다(멈추려면 STOP_TRANS).
   * - 같은 쓰기에 STOP_TRANS와 START_TRANS가 함께 오면 STOP_TRANS를 우선한다(데이터시트에 순서가 없어 가정).
   */
  private handleSieCtrlWrite(value: number): void {
    const running = this.sieCtrl & SIE_CTRL_START_TRANS;
    this.sieCtrl = (value & SIE_CTRL_RW_MASK) | running;

    // Handle SOF enable/disable
    if (value & SIE_CTRL_SOF_EN && !this.sofEnabled) {
      this.sofEnabled = true;
      this.scheduleSofPacket();
      this.debug('SOF generation enabled');
    } else if (!(value & SIE_CTRL_SOF_EN) && this.sofEnabled) {
      this.sofEnabled = false;
      this.debug('SOF generation disabled');
    }

    // Handle bus reset
    if (value & SIE_CTRL_RESET_BUS) {
      this.debug('USB bus reset initiated');
      if (this.connectedDevice) {
        this.connectedDevice.onReset();
      }
      this.controlDataPid = 1; // Reset data toggle
    }

    if (value & SIE_CTRL_STOP_TRANS) {
      this.stopHostTransaction();
    } else if (value & SIE_CTRL_START_TRANS && !running) {
      this.startHostTransaction();
    }
  }

  /**
   * 진행 중인 트랜잭션을 멈춘다. 트랜잭션의 DPRAM 반영과 BUFF_STATUS는 시작할 때 이미 끝났다.
   * 여기서는 완료 알람을 취소해 TRANS_COMPLETE를 올리지 않고 START_TRANS를 지운다.
   */
  private stopHostTransaction(): void {
    this.hostTransactionAlarm.cancel();
    this.sieCtrl &= ~SIE_CTRL_START_TRANS;
    this.debug('Host transaction stopped');
  }

  private scheduleSofPacket(): void {
    if (this.sofEnabled) {
      // SOF every 1ms = 1,000,000 ns
      this.sofAlarm.schedule(1_000_000);
    }
  }

  private generateSOF(): void {
    this.sofFrameNumber = (this.sofFrameNumber + 1) & 0x7ff;
    this.interrupts.set(INTR_HOST_SOF);

    // Poll interrupt endpoints
    this.pollInterruptEndpoints();

    // Schedule next SOF
    this.scheduleSofPacket();
  }

  private pollInterruptEndpoints(): void {
    // Debug: log if any interrupt endpoints are enabled
    if (this.intEpCtrl && this.sofFrameNumber % 100 === 0) {
      this.debug(
        `INT_EP poll: intEpCtrl=0x${this.intEpCtrl.toString(16)} sofFrame=${this.sofFrameNumber}`,
      );
    }
    // Check each enabled interrupt endpoint
    for (let i = 0; i < USB_HOST_INTERRUPT_ENDPOINTS; i++) {
      const epCtrlBit = 1 << (i + 1);
      if (!(this.intEpCtrl & epCtrlBit)) continue;

      const addrEndp = this.intEpAddrCtrl[i];
      const devAddr = addrEndp & 0x7f;
      const epNum = (addrEndp >> 16) & 0xf;
      const isOut = !!(addrEndp & (1 << 25)); // INTEP_DIR bit

      // Debug: log endpoint config
      if (this.sofFrameNumber % 500 === 0) {
        this.debug(
          `INT_EP[${i}]: addrEndp=0x${addrEndp.toString(
            16,
          )} devAddr=${devAddr} epNum=${epNum} connectedAddr=${this.connectedDevice?.address}`,
        );
      }

      if (!this.connectedDevice || this.connectedDevice.address !== devAddr) continue;

      // Get the endpoint control register for interval checking
      const epCtrlOffset = HOST_INT_EP_CTRL_BASE + i * 8;
      const epCtrl = this.rp2040.usbDPRAMView.getUint32(epCtrlOffset, true);
      const interval = ((epCtrl >> EP_CTRL_HOST_INTERRUPT_INTERVAL_LSB) & 0x1ff) + 1;

      // Check if it's time to poll (simplified: poll every SOF for now)
      if (this.sofFrameNumber % interval !== 0) continue;

      // Get buffer control
      const bufCtrlOffset = HOST_INT_EP_BUF_CTRL_BASE + i * 8;
      const bufCtrl = this.rp2040.usbDPRAMView.getUint32(bufCtrlOffset, true);

      // Debug: log buffer status
      if (this.sofFrameNumber % 500 === 0) {
        this.debug(
          `INT_EP[${i}]: bufCtrl=0x${bufCtrl.toString(16)} available=${!!(
            bufCtrl & USB_BUF_CTRL_AVAILABLE
          )}`,
        );
      }

      // Only poll if buffer is available
      if (!(bufCtrl & USB_BUF_CTRL_AVAILABLE)) continue;

      // For IN endpoints, request data from device
      if (!isOut) {
        const epAddr = 0x80 | epNum; // IN endpoint
        const result = this.connectedDevice.handleDataIn(epAddr);

        if (result.status === 'ack' && result.data) {
          // Write data to the interrupt endpoint buffer
          const bufferOffset = epCtrl & 0xffc0;
          this.rp2040.usbDPRAM.set(result.data, bufferOffset);

          // Update buffer control
          let newBufCtrl = bufCtrl & ~USB_BUF_CTRL_AVAILABLE;
          newBufCtrl |= USB_BUF_CTRL_FULL;
          newBufCtrl =
            (newBufCtrl & ~USB_BUF_CTRL_LEN_MASK) | (result.data.length & USB_BUF_CTRL_LEN_MASK);
          this.rp2040.usbDPRAMView.setUint32(bufCtrlOffset, newBufCtrl, true);

          // Set buffer status for this interrupt endpoint
          // Interrupt EPs use bits 2+ in buff_status (bit 0 is epx IN, bit 1 is epx OUT)
          this.buffStatus |= 1 << ((i + 1) * 2);
          this.buffStatusUpdated();
        }
      }
    }
  }

  private startHostTransaction(): void {
    if (!this.hostMode) return;

    const devAddr = this.devAddrCtrl & 0x7f;
    const epNum = (this.devAddrCtrl >> 16) & 0xf;

    this.debug(
      `Host transaction: dev=${devAddr} ep=${epNum} sieCtrl=0x${this.sieCtrl.toString(16)}`,
    );

    if (!this.connectedDevice) {
      // No device connected - timeout
      this.sieStatus |= SIE_RX_TIMEOUT;
      this.sieStatusUpdated();
      return;
    }

    // 전송 종류 비트가 없으면 보낼 패킷이 없다. START_TRANS를 남기지 않는다(가정).
    if (!(this.sieCtrl & (SIE_CTRL_SEND_SETUP | SIE_CTRL_RECEIVE_DATA | SIE_CTRL_SEND_DATA))) {
      return;
    }

    // 각 처리기가 완료 알람을 예약한다. 알람이 끝날 때 START_TRANS를 지운다.
    this.sieCtrl |= SIE_CTRL_START_TRANS;

    // Determine transaction type
    if (this.sieCtrl & SIE_CTRL_SEND_SETUP) {
      this.handleSetupTransaction(devAddr);
    } else if (this.sieCtrl & SIE_CTRL_RECEIVE_DATA) {
      this.handleInTransaction(devAddr, epNum);
    } else if (this.sieCtrl & SIE_CTRL_SEND_DATA) {
      this.handleOutTransaction(devAddr, epNum);
    }
  }

  private handleSetupTransaction(_devAddr: number): void {
    // Read setup packet from DPRAM
    const setupPacket = this.rp2040.usbDPRAM.slice(HOST_SETUP_PACKET, HOST_SETUP_PACKET + 8);
    const setup = parseSetupPacket(setupPacket);

    this.debug(
      `SETUP: bmRequestType=0x${setup.bmRequestType.toString(16)} bRequest=${
        setup.bRequest
      } wValue=0x${setup.wValue.toString(16)} wIndex=${setup.wIndex} wLength=${setup.wLength}`,
    );

    // Forward to device
    const result = this.connectedDevice!.handleSetupPacket(setupPacket);

    // Handle SET_ADDRESS specially
    if (setup.bRequest === StandardRequest.SetAddress && setup.type === 0) {
      const newAddr = setup.wValue & 0x7f;
      this.connectedDevice!.address = newAddr;
      this.connectedDevice!.onAddressAssigned?.(newAddr);
      this.debug(`Device address set to ${newAddr}`);
    }

    // Store response data for subsequent IN transaction
    if (setup.direction === 'in' && result.data) {
      this.pendingSetupResponse = result.data;
      this.expectingStatusPhase = false;
    } else {
      this.pendingSetupResponse = null;
      // Control OUT transfer - next IN will be status phase (zero-length ACK)
      this.expectingStatusPhase = true;
    }

    // Reset data toggle for data phase
    this.controlDataPid = 1;

    // SETUP always gets ACK (or STALL if error, but we handle that later)
    this.sieStatus |= SIE_ACK_REC;

    // Schedule transaction completion
    this.hostTransactionAlarm.schedule(this.hostTransactionDelayMicroseconds * 1000);
  }

  private handleInTransaction(devAddr: number, epNum: number): void {
    const epAddr = 0x80 | epNum;
    let result: USBTransferResult;

    if (epNum === 0 && this.expectingStatusPhase) {
      // Control OUT status phase - return zero-length ACK
      result = { status: 'ack', data: new Uint8Array(0) };
      this.expectingStatusPhase = false;
      this.debug('Control OUT status phase (ZLP)');
    } else if (epNum === 0 && this.pendingSetupResponse) {
      // Control IN - return pending setup response
      const pending = this.pendingSetupResponse;

      // Get requested length from buffer control
      const bufCtrl = this.rp2040.usbDPRAMView.getUint32(HOST_EPX_BUF_CTRL, true);
      const maxLen = bufCtrl & USB_BUF_CTRL_LEN_MASK;

      // 요청 길이를 넘는 응답은 잘라 보내고 나머지를 다음 IN에 남긴다.
      // 다 보냈으면 대기 응답을 비워 다음 IN이 장치의 IN 처리기로 가게 한다.
      if (pending.length > maxLen) {
        result = { status: 'ack', data: pending.slice(0, maxLen) };
        this.pendingSetupResponse = pending.slice(maxLen);
      } else {
        result = { status: 'ack', data: pending };
        this.pendingSetupResponse = null;
      }
    } else {
      result = this.connectedDevice!.handleDataIn(epAddr);
    }

    if (result.status === 'ack' && result.data) {
      // Write data to EPX data buffer
      this.rp2040.usbDPRAM.set(result.data, HOST_EPX_DATA);

      // Update buffer control with actual length and FULL flag
      let bufCtrl = this.rp2040.usbDPRAMView.getUint32(HOST_EPX_BUF_CTRL, true);
      bufCtrl &= ~USB_BUF_CTRL_LEN_MASK;
      bufCtrl |= result.data.length & USB_BUF_CTRL_LEN_MASK;
      bufCtrl |= USB_BUF_CTRL_FULL;
      bufCtrl &= ~USB_BUF_CTRL_AVAILABLE;

      // Set DATA1 PID for control transfers
      if (this.controlDataPid) {
        bufCtrl |= USB_BUF_CTRL_DATA1_PID;
      } else {
        bufCtrl &= ~USB_BUF_CTRL_DATA1_PID;
      }
      this.controlDataPid ^= 1;

      this.rp2040.usbDPRAMView.setUint32(HOST_EPX_BUF_CTRL, bufCtrl, true);

      // Set buffer status
      this.buffStatus |= 1; // Bit 0 for EPX
      this.buffStatusUpdated();

      this.sieStatus |= SIE_ACK_REC;
    } else if (result.status === 'nak') {
      this.sieStatus |= SIE_NAK_REC;
    } else if (result.status === 'stall') {
      this.sieStatus |= SIE_STALL_REC;
    }

    this.hostTransactionAlarm.schedule(this.hostTransactionDelayMicroseconds * 1000);
  }

  private handleOutTransaction(devAddr: number, epNum: number): void {
    const epAddr = epNum; // OUT endpoint

    // Read data from EPX data buffer
    const bufCtrl = this.rp2040.usbDPRAMView.getUint32(HOST_EPX_BUF_CTRL, true);
    const dataLen = bufCtrl & USB_BUF_CTRL_LEN_MASK;
    const data = this.rp2040.usbDPRAM.slice(HOST_EPX_DATA, HOST_EPX_DATA + dataLen);

    let result: USBTransferResult;
    if (epNum === 0 && dataLen === 0) {
      // Zero-length status phase for control transfer
      result = { status: 'ack' };
    } else {
      result = this.connectedDevice!.handleDataOut(epAddr, data);
    }

    // Update buffer control
    let newBufCtrl = bufCtrl;
    newBufCtrl &= ~USB_BUF_CTRL_AVAILABLE;

    // Toggle DATA PID
    if (this.controlDataPid) {
      newBufCtrl |= USB_BUF_CTRL_DATA1_PID;
    } else {
      newBufCtrl &= ~USB_BUF_CTRL_DATA1_PID;
    }
    this.controlDataPid ^= 1;

    this.rp2040.usbDPRAMView.setUint32(HOST_EPX_BUF_CTRL, newBufCtrl, true);

    if (result.status === 'ack') {
      this.sieStatus |= SIE_ACK_REC;
      this.buffStatus |= 1; // Bit 0 for EPX
      this.buffStatusUpdated();
    } else if (result.status === 'nak') {
      this.sieStatus |= SIE_NAK_REC;
    } else if (result.status === 'stall') {
      this.sieStatus |= SIE_STALL_REC;
    }

    this.hostTransactionAlarm.schedule(this.hostTransactionDelayMicroseconds * 1000);
  }

  private completeHostTransaction(): void {
    // Clear START_TRANS bit
    this.sieCtrl &= ~SIE_CTRL_START_TRANS;

    // Set transaction complete
    this.sieStatus |= SIE_TRANS_COMPLETE;
    this.sieStatusUpdated();

    this.debug('Host transaction complete');
  }
}
