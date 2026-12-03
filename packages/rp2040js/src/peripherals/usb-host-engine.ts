import { IAlarm, IClock } from '../clock/clock.js';
import {
  parseSetupPacket,
  StandardRequest,
  USBDevice,
  USBTransferResult,
} from '../usb/usb-device.js';
import { UsbEndpointDpram } from './usb-device-endpoint.js';

/** 호스트 모드 인터럽트 엔드포인트 수. INT_EP_CTRL 비트 15:1과 ADDR_ENDP1~15가 가리킨다(표 420·431). */
export const USB_HOST_INTERRUPT_ENDPOINTS = 15;

// USB DPRAM 호스트 모드 배치(pico-sdk hardware/structs/usb.h)
// 0x00-0x07: setup_packet (8 bytes)
// 0x08-0x7f: int_ep_ctrl[15] (15 × 8 bytes, ctrl + spare per entry)
// 0x80: epx_buf_ctrl (4 bytes)
// 0x88-0xff: int_ep_buffer_ctrl[15] (15 × 8 bytes, ctrl + spare per entry)
// 0x180+: epx_data buffer
const HOST_SETUP_PACKET = 0x00;
const HOST_INT_EP_CTRL_BASE = 0x08; // int_ep_ctrl[0] at 0x08, stride 8
const HOST_INT_EP_BUF_CTRL_BASE = 0x88; // int_ep_buffer_ctrl[0] at 0x88, stride 8
const HOST_EPX_BUF_CTRL = 0x80;
const HOST_EPX_DATA = 0x180;

const EP_CTRL_HOST_INTERRUPT_INTERVAL_LSB = 16;

const USB_BUF_CTRL_AVAILABLE = 1 << 10;
const USB_BUF_CTRL_FULL = 1 << 15;
const USB_BUF_CTRL_DATA1_PID = 1 << 13;
const USB_BUF_CTRL_LEN_MASK = 0x3ff;

// SIE_CTRL의 전송 종류 비트(표 424)
const SIE_CTRL_RECEIVE_DATA = 1 << 3;
const SIE_CTRL_SEND_DATA = 1 << 2;
const SIE_CTRL_SEND_SETUP = 1 << 1;

/**
 * 호스트 엔진이 컨트롤러에 알리는 일. 컨트롤러가 SIE_STATUS·BUFF_STATUS·SIE_CTRL·INTR에 반영한다.
 * - `ack`·`nak`·`stall`: SIE_STATUS의 ACK_REC·NAK_REC·STALL_REC를 올린다. 인터럽트는 갱신하지 않는다.
 *   갱신은 `completed`가 한다. `stop()`으로 멈춘 트랜잭션은 `completed`가 오지 않아, 다음에 SIE_STATUS를
 *   갱신하는 일이 생길 때까지 STALL 인터럽트를 올리지 않는다.
 * - `timeout`: RX_TIMEOUT을 올리고 바로 인터럽트를 갱신한다.
 * - `started`·`stopped`: SIE_CTRL.START_TRANS를 올리고 내린다.
 * - `completed`: START_TRANS를 내리고 TRANS_COMPLETE를 올리며 인터럽트를 갱신한다.
 * - `sof`: INTR.HOST_SOF를 올린다.
 * - `buffer`: BUFF_STATUS의 `bit`를 올리고 인터럽트를 갱신한다.
 */
export type UsbHostEvent =
  | 'ack'
  | 'nak'
  | 'stall'
  | 'timeout'
  | 'started'
  | 'stopped'
  | 'completed'
  | 'sof'
  | { type: 'buffer'; bit: number };

/** 엔진이 트랜잭션을 만들 때 읽는 호스트 모드 레지스터. */
export interface UsbHostRegisters {
  /** ADDR_ENDP(호스트 모드, 표 419): 장치 주소 6:0, 엔드포인트 19:16. */
  addressControl(): number;
  /** SIE_CTRL(표 424). `start()`가 부를 때 방금 쓴 값이 저장돼 있어야 한다. */
  sieControl(): number;
  /** INT_EP_CTRL(표 431): 비트 i+1이 인터럽트 엔드포인트 i의 폴링 허용이다. */
  interruptEndpointControl(): number;
  /** ADDR_ENDP1~15(표 420): 장치 주소 6:0, 엔드포인트 19:16, 방향 25(1이면 OUT). */
  interruptEndpointAddress(index: number): number;
}

/** 엔진이 컨트롤러에서 받는 것. 모듈은 칩 모델과 레지스터 객체를 import하지 않는다. */
export interface UsbHostPort {
  /** USB DPRAM 접근기. 호스트 모드 배치(setup 패킷, 엔드포인트 제어, 버퍼 제어, EPX 데이터)를 읽고 쓴다. */
  dpram: UsbEndpointDpram;
  /** 트랜잭션을 만들 때 읽는 레지스터 */
  registers: UsbHostRegisters;
  /** 컨트롤러가 SIE_STATUS·BUFF_STATUS·SIE_CTRL·INTR에 반영할 일을 알린다. */
  emit(event: UsbHostEvent): void;
  /** 트랜잭션 하나가 끝나기까지 걸리는 시간(µs). 방향과 길이에 상관없이 일정하다. */
  transactionDelayMicroseconds(): number;
  /** 디버그 로그 */
  debug(message: string): void;
}

/**
 * RP2040이 USB 호스트일 때 붙은 장치(`USBDevice`)로 보내는 트랜잭션을 만든다.
 * SETUP·IN·OUT 처리, 컨트롤 전송 상태(대기 응답, 상태 단계, 데이터 토글), SOF, 인터럽트 엔드포인트 폴링이 여기 있다.
 * 호스트 모드 판정과 레지스터 맵은 `RPUSBController`가 맡는다.
 */
export class UsbHostEngine {
  /** 붙어 있는 장치. 없으면 트랜잭션이 RX_TIMEOUT으로 끝난다. 리셋은 장치를 떼지 않는다. */
  device: USBDevice | null = null;
  /** SOF 프레임 번호. 컨트롤러가 SOF_WR·SOF_RD의 11비트로 읽고 쓴다. */
  sofFrame = 0;

  private sofEnabled = false;
  private pendingSetupResponse: Uint8Array | null = null;
  // DATA0/DATA1 토글. 가정: 엔드포인트별로 두지 않고 IN·OUT이 하나를 공유한다.
  private controlDataPid = 1;
  private expectingStatusPhase = false; // True when expecting IN status for control OUT
  private readonly sofAlarm: IAlarm;
  private readonly transactionAlarm: IAlarm;

  constructor(
    clock: IClock,
    private readonly port: UsbHostPort,
  ) {
    this.sofAlarm = clock.createAlarm(() => this.generateSOF());
    this.transactionAlarm = clock.createAlarm(() => this.completeTransaction());
  }

  /** 예약한 SOF와 트랜잭션 알람을 취소하고 전송 상태를 처음으로 돌린다. 붙은 장치는 그대로다. */
  reset() {
    this.sofAlarm.cancel();
    this.transactionAlarm.cancel();
    this.sofFrame = 0;
    this.sofEnabled = false;
    this.pendingSetupResponse = null;
    this.controlDataPid = 1;
    this.expectingStatusPhase = false;
  }

  /** SIE_CTRL.SOF_EN이 바뀐 값을 알린다. 켤 때 SOF를 예약한다. 끌 때 예약된 SOF를 취소한다. */
  setSofEnabled(enabled: boolean) {
    if (enabled && !this.sofEnabled) {
      this.sofEnabled = true;
      this.scheduleSofPacket();
      this.port.debug('SOF generation enabled');
    } else if (!enabled && this.sofEnabled) {
      this.sofEnabled = false;
      this.sofAlarm.cancel();
      this.port.debug('SOF generation disabled');
    }
  }

  /** 버스 리셋. 장치에 알리고 데이터 토글을 DATA1로 되돌린다. */
  busReset() {
    this.port.debug('USB bus reset initiated');
    this.device?.onReset();
    this.controlDataPid = 1; // Reset data toggle
  }

  /**
   * SIE_CTRL의 SEND_SETUP·RECEIVE_DATA·SEND_DATA에 맞춰 트랜잭션을 시작한다. 장치가 없으면 RX_TIMEOUT으로 끝낸다.
   * 전송 종류 비트가 없으면 보낼 패킷이 없어 START_TRANS를 남기지 않는다(가정).
   * 각 처리기가 완료 알람을 예약하고, 알람이 끝날 때 `completed`로 START_TRANS를 내린다.
   */
  start() {
    const { registers } = this.port;
    const addressControl = registers.addressControl();
    const sieControl = registers.sieControl();
    const epNum = (addressControl >> 16) & 0xf;

    this.port.debug(
      `Host transaction: dev=${addressControl & 0x7f} ep=${epNum} sieCtrl=0x${sieControl.toString(16)}`,
    );

    if (!this.device) {
      // No device connected - timeout
      this.port.emit('timeout');
      return;
    }

    if (!(sieControl & (SIE_CTRL_SEND_SETUP | SIE_CTRL_RECEIVE_DATA | SIE_CTRL_SEND_DATA))) {
      return;
    }

    this.port.emit('started');

    // Determine transaction type
    if (sieControl & SIE_CTRL_SEND_SETUP) {
      this.handleSetupTransaction();
    } else if (sieControl & SIE_CTRL_RECEIVE_DATA) {
      this.handleInTransaction(epNum);
    } else if (sieControl & SIE_CTRL_SEND_DATA) {
      this.handleOutTransaction(epNum);
    }
  }

  /**
   * 진행 중인 트랜잭션을 멈춘다. 트랜잭션의 DPRAM 반영과 BUFF_STATUS는 시작할 때 이미 끝났다.
   * 완료 알람을 취소해 TRANS_COMPLETE를 올리지 않고 START_TRANS를 지운다.
   */
  stop() {
    this.transactionAlarm.cancel();
    this.port.emit('stopped');
    this.port.debug('Host transaction stopped');
  }

  private scheduleSofPacket() {
    if (this.sofEnabled) {
      // SOF every 1ms = 1,000,000 ns
      this.sofAlarm.schedule(1_000_000);
    }
  }

  private generateSOF() {
    this.sofFrame = (this.sofFrame + 1) & 0x7ff;
    this.port.emit('sof');

    // Poll interrupt endpoints
    this.pollInterruptEndpoints();

    // Schedule next SOF
    this.scheduleSofPacket();
  }

  private scheduleTransactionDone() {
    this.transactionAlarm.schedule(this.port.transactionDelayMicroseconds() * 1000);
  }

  private pollInterruptEndpoints() {
    const { dpram, registers } = this.port;
    const enabled = registers.interruptEndpointControl();
    // Debug: log if any interrupt endpoints are enabled
    if (enabled && this.sofFrame % 100 === 0) {
      this.port.debug(`INT_EP poll: intEpCtrl=0x${enabled.toString(16)} sofFrame=${this.sofFrame}`);
    }
    // Check each enabled interrupt endpoint
    for (let i = 0; i < USB_HOST_INTERRUPT_ENDPOINTS; i++) {
      const epCtrlBit = 1 << (i + 1);
      if (!(enabled & epCtrlBit)) continue;

      const addrEndp = registers.interruptEndpointAddress(i);
      const devAddr = addrEndp & 0x7f;
      const epNum = (addrEndp >> 16) & 0xf;
      const isOut = !!(addrEndp & (1 << 25)); // INTEP_DIR bit

      // Debug: log endpoint config
      if (this.sofFrame % 500 === 0) {
        this.port.debug(
          `INT_EP[${i}]: addrEndp=0x${addrEndp.toString(
            16,
          )} devAddr=${devAddr} epNum=${epNum} connectedAddr=${this.device?.address}`,
        );
      }

      if (!this.device || this.device.address !== devAddr) continue;

      // Get the endpoint control register for interval checking
      const epCtrlOffset = HOST_INT_EP_CTRL_BASE + i * 8;
      const epCtrl = dpram.readUint32(epCtrlOffset);
      const interval = ((epCtrl >> EP_CTRL_HOST_INTERRUPT_INTERVAL_LSB) & 0x1ff) + 1;

      // 프레임 번호가 주기의 배수일 때만 폴링한다. 엔드포인트별 카운터 없이 프레임 번호로 근사한다(가정).
      if (this.sofFrame % interval !== 0) continue;

      // Get buffer control
      const bufCtrlOffset = HOST_INT_EP_BUF_CTRL_BASE + i * 8;
      const bufCtrl = dpram.readUint32(bufCtrlOffset);

      // Debug: log buffer status
      if (this.sofFrame % 500 === 0) {
        this.port.debug(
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
        const result = this.device.handleDataIn(epAddr);

        if (result.status === 'ack' && result.data) {
          // Write data to the interrupt endpoint buffer
          const bufferOffset = epCtrl & 0xffc0;
          dpram.set(result.data, bufferOffset);

          // Update buffer control
          let newBufCtrl = bufCtrl & ~USB_BUF_CTRL_AVAILABLE;
          newBufCtrl |= USB_BUF_CTRL_FULL;
          newBufCtrl =
            (newBufCtrl & ~USB_BUF_CTRL_LEN_MASK) | (result.data.length & USB_BUF_CTRL_LEN_MASK);
          dpram.writeUint32(bufCtrlOffset, newBufCtrl);

          // Set buffer status for this interrupt endpoint
          // Interrupt EPs use bits 2+ in buff_status (bit 0 is epx IN, bit 1 is epx OUT)
          this.port.emit({ type: 'buffer', bit: 1 << ((i + 1) * 2) });
        }
      }
    }
  }

  private handleSetupTransaction() {
    const { dpram } = this.port;
    // Read setup packet from DPRAM
    const setupPacket = dpram.slice(HOST_SETUP_PACKET, 8);
    const setup = parseSetupPacket(setupPacket);

    this.port.debug(
      `SETUP: bmRequestType=0x${setup.bmRequestType.toString(16)} bRequest=${
        setup.bRequest
      } wValue=0x${setup.wValue.toString(16)} wIndex=${setup.wIndex} wLength=${setup.wLength}`,
    );

    // Forward to device
    const device = this.device!;
    const result = device.handleSetupPacket(setupPacket);

    // Handle SET_ADDRESS specially
    if (setup.bRequest === StandardRequest.SetAddress && setup.type === 0) {
      const newAddr = setup.wValue & 0x7f;
      device.address = newAddr;
      device.onAddressAssigned?.(newAddr);
      this.port.debug(`Device address set to ${newAddr}`);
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
    this.port.emit('ack');

    // Schedule transaction completion
    this.scheduleTransactionDone();
  }

  private handleInTransaction(epNum: number) {
    const { dpram } = this.port;
    const epAddr = 0x80 | epNum;
    let result: USBTransferResult;

    if (epNum === 0 && this.expectingStatusPhase) {
      // Control OUT status phase - return zero-length ACK
      result = { status: 'ack', data: new Uint8Array(0) };
      this.expectingStatusPhase = false;
      this.port.debug('Control OUT status phase (ZLP)');
    } else if (epNum === 0 && this.pendingSetupResponse) {
      // Control IN - return pending setup response
      const pending = this.pendingSetupResponse;

      // Get requested length from buffer control
      const bufCtrl = dpram.readUint32(HOST_EPX_BUF_CTRL);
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
      result = this.device!.handleDataIn(epAddr);
    }

    if (result.status === 'ack' && result.data) {
      // Write data to EPX data buffer
      dpram.set(result.data, HOST_EPX_DATA);

      // Update buffer control with actual length and FULL flag
      let bufCtrl = dpram.readUint32(HOST_EPX_BUF_CTRL);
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

      dpram.writeUint32(HOST_EPX_BUF_CTRL, bufCtrl);

      // Set buffer status
      this.port.emit({ type: 'buffer', bit: 1 }); // Bit 0 for EPX

      this.port.emit('ack');
    } else {
      this.recordNakOrStall(result);
    }

    this.scheduleTransactionDone();
  }

  private handleOutTransaction(epNum: number) {
    const { dpram } = this.port;
    const epAddr = epNum; // OUT endpoint

    // Read data from EPX data buffer
    const bufCtrl = dpram.readUint32(HOST_EPX_BUF_CTRL);
    const dataLen = bufCtrl & USB_BUF_CTRL_LEN_MASK;
    const data = dpram.slice(HOST_EPX_DATA, dataLen);

    let result: USBTransferResult;
    if (epNum === 0 && dataLen === 0) {
      // Zero-length status phase for control transfer
      result = { status: 'ack' };
    } else {
      result = this.device!.handleDataOut(epAddr, data);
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

    dpram.writeUint32(HOST_EPX_BUF_CTRL, newBufCtrl);

    if (result.status === 'ack') {
      this.port.emit('ack');
      this.port.emit({ type: 'buffer', bit: 1 }); // Bit 0 for EPX
    } else {
      this.recordNakOrStall(result);
    }

    this.scheduleTransactionDone();
  }

  // 장치의 NAK·STALL 응답을 SIE_STATUS에 남긴다. ACK는 호출하는 쪽이 전송 방향에 맞게 처리한다.
  private recordNakOrStall(result: USBTransferResult) {
    if (result.status === 'nak') {
      this.port.emit('nak');
    } else if (result.status === 'stall') {
      this.port.emit('stall');
    }
  }

  private completeTransaction() {
    this.port.emit('completed');
    this.port.debug('Host transaction complete');
  }
}
