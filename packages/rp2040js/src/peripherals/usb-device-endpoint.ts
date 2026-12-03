// USB 장치 모드 엔드포인트 하나(번호 + 방향)의 버퍼 처리.
// DPRAM 버퍼 제어 레지스터에 쓴 값을 해석해 호스트 쪽 전송을 시작하고, 끝난 전송의 결과를 DPRAM에 되쓴다.
// 레지스터·DPRAM 창·알람은 RPUSBController가 갖고, 이 모듈은 DPRAM 접근기(UsbEndpointDpram)와
// 호스트 쪽 동작(UsbEndpointHost)만 주입받는다.

// 비트 위치는 엔드포인트 제어 레지스터(표 416)와 EP0용 SIE_CTRL(표 424)이 같다.
const USB_CTRL_DOUBLE_BUF = 1 << 30;
const USB_CTRL_INTERRUPT_PER_BUFFER = 1 << 29;
const USB_CTRL_INTERRUPT_PER_DOUBLE_BUFFER = 1 << 28;

const USB_BUF_CTRL_AVAILABLE = 1 << 10;
const USB_BUF_CTRL_FULL = 1 << 15;
const USB_BUF_CTRL_LAST_BUFF = 1 << 14;
const USB_BUF_CTRL_DATA1_PID = 1 << 13;
const USB_BUF_CTRL_RESET_SEL = 1 << 12;
const USB_BUF_CTRL_LEN_MASK = 0x3ff;
const USB_BUF1_SHIFT = 16;
const USB_BUF1_OFFSET = 64;

// 엔드포인트 제어 레지스터는 EP1부터 0x08에 8바이트 간격으로 놓이고 OUT은 IN 다음 4바이트다(표 416).
const EP1_IN_CONTROL = 0x8;
// 버퍼 제어 레지스터는 EP0 IN부터 0x80에 8바이트 간격으로 놓이고 OUT은 IN 다음 4바이트다(§4.1.2.7.4).
const EP0_IN_BUFFER_CONTROL = 0x80;
// EP0는 엔드포인트 제어 레지스터가 없고 데이터 버퍼는 0x100에 고정이다(§4.1.2.7.1).
const EP0_BUFFER_OFFSET = 0x100;

/** DPRAM을 32비트 워드와 바이트 구간으로 읽고 쓰는 접근기 */
export interface UsbEndpointDpram {
  readUint32(offset: number): number;
  writeUint32(offset: number, value: number): void;
  slice(offset: number, length: number): Uint8Array;
  set(data: Uint8Array, offset: number): void;
}

/** 엔드포인트가 호스트 쪽으로 내보내는 동작 */
export interface UsbEndpointHost {
  /** OUT 버퍼가 준비됐다. 호스트가 보낼 길이의 상한을 알린다. */
  startRead(endpoint: number, length: number): void;
  /** IN 버퍼를 호스트에 전달하도록 예약한다. */
  scheduleWrite(endpoint: number, buffer: Uint8Array): void;
  /** 끝난 버퍼 `buffer`(0 또는 1)를 CPU가 처리하도록 BUFF_STATUS와 BUFF_CPU_SHOULD_HANDLE에 반영한다. */
  bufferDone(endpoint: number, out: boolean, buffer: number): void;
  /** LAST_BUFF가 켜진 버퍼가 끝났다. SIE_STATUS.TRANS_COMPLETE를 올린다. */
  transferComplete(): void;
  /** SIE_CTRL 값. EP0은 엔드포인트 제어 레지스터가 없어 여기서 버퍼 구성과 인터럽트 빈도를 받는다. */
  sieControl(): number;
  debug(message: string): void;
}

export class UsbDeviceEndpoint {
  /** 다음 전송에 쓸 버퍼 번호. 이중 버퍼에서만 뒤집힌다(§4.1.2.7.4, 379쪽). */
  private select = 0;
  /** 호스트에 OUT 데이터를 청해 놓고 답을 기다리는 중인지 */
  private readPending = false;
  /** CPU가 아직 처리하지 않은 끝난 버퍼 번호. 앞이 먼저 끝난 버퍼다. */
  private unhandled: number[] = [];

  constructor(
    readonly endpoint: number,
    readonly out: boolean,
    private readonly dpram: UsbEndpointDpram,
    private readonly host: UsbEndpointHost,
  ) {}

  /** 이 엔드포인트의 버퍼 제어 레지스터 DPRAM 오프셋 */
  get bufferControlOffset() {
    return EP0_IN_BUFFER_CONTROL + this.endpoint * 8 + (this.out ? 4 : 0);
  }

  private get controlOffset() {
    return EP1_IN_CONTROL + 8 * (this.endpoint - 1) + (this.out ? 4 : 0);
  }

  private get bufferOffset() {
    if (this.endpoint === 0) {
      return EP0_BUFFER_OFFSET;
    }
    return this.dpram.readUint32(this.controlOffset) & 0xffc0;
  }

  /** 버퍼 제어 레지스터에 값을 썼다. 값은 이미 DPRAM에 들어 있다. */
  bufferControlWritten() {
    this.applyResetSelect();
    if (this.out) {
      this.armRead();
    } else {
      this.sendAvailable();
    }
  }

  /**
   * RESET_SEL(표 417 12번 비트, 장치 전용)이 켜져 있으면 선택을 buf0으로 되돌리고 비트를 지운다.
   * 실제 컨트롤러는 전송이 끝날 때 지운다(379쪽). 에뮬레이터는 쓰는 즉시 반영하고 비트를 지운다.
   */
  private applyResetSelect() {
    const offset = this.bufferControlOffset;
    const word = this.dpram.readUint32(offset);
    if (word & USB_BUF_CTRL_RESET_SEL) {
      this.select = 0;
      this.dpram.writeUint32(offset, (word & ~USB_BUF_CTRL_RESET_SEL) >>> 0);
    }
  }

  /** 버퍼 구성과 인터럽트 빈도를 정하는 제어 값 */
  private get control() {
    return this.endpoint === 0 ? this.host.sieControl() : this.dpram.readUint32(this.controlOffset);
  }

  /** 이중 버퍼 엔드포인트인지 */
  private get doubleBuffered() {
    return !!(this.control & USB_CTRL_DOUBLE_BUF);
  }

  /**
   * 끝난 버퍼 `buffer`가 BUFF_STATUS를 올려야 하는지(표 416·424).
   * 버퍼마다 인터럽트가 켜져 있으면 항상 올린다. 2버퍼마다 인터럽트는 이중 버퍼에서만 유효하고 두 번째 버퍼가 끝났을 때 올린다.
   * 둘 다 꺼져 있으면 올리지 않는다.
   */
  private raisesStatus(buffer: number) {
    const control = this.control;
    if (control & USB_CTRL_INTERRUPT_PER_BUFFER) {
      return true;
    }
    return (
      !!(control & USB_CTRL_INTERRUPT_PER_DOUBLE_BUFFER) &&
      !!(control & USB_CTRL_DOUBLE_BUF) &&
      buffer === 1
    );
  }

  /**
   * IN 토큰 처리(§4.1.2.8.2, 380쪽): 선택된 버퍼의 AVAILABLE과 FULL이 모두 켜져 있을 때만 보낸다.
   * 보낸 뒤에는 그 절반에 길이·PID·LAST_BUFF만 남기고 나머지는 0으로 쓰며, 이중 버퍼면 선택을 다른 쪽으로 넘긴다.
   * 에뮬레이터는 토큰을 기다리지 않고 버퍼가 준비되는 대로 보내므로, 준비된 버퍼가 이어지면 한 번에 모두 보낸다.
   */
  private sendAvailable() {
    const offset = this.bufferControlOffset;
    const doubleBuffered = this.doubleBuffered;
    for (let count = doubleBuffered ? 2 : 1; count > 0; count--) {
      const word = this.dpram.readUint32(offset);
      const shift = this.select * USB_BUF1_SHIFT;
      const half = (word >>> shift) & 0xffff;
      if (!(half & USB_BUF_CTRL_AVAILABLE) || !(half & USB_BUF_CTRL_FULL)) {
        return;
      }
      const length = half & USB_BUF_CTRL_LEN_MASK;
      const bufferOffset = this.bufferOffset + this.select * USB_BUF1_OFFSET;
      this.logStart(bufferOffset, length);
      const sent = half & (USB_BUF_CTRL_DATA1_PID | USB_BUF_CTRL_LAST_BUFF | USB_BUF_CTRL_LEN_MASK);
      const kept = word & ~(0xffff << shift);
      this.dpram.writeUint32(offset, (kept | (sent << shift)) >>> 0);
      const buffer = this.dpram.slice(bufferOffset, length);
      this.host.scheduleWrite(this.endpoint, buffer);
      this.markDone(this.select);
      if (half & USB_BUF_CTRL_LAST_BUFF) {
        this.host.transferComplete();
      }
      if (doubleBuffered) {
        this.select ^= 1;
      }
    }
  }

  /**
   * OUT 토큰 처리(§4.1.2.8.3, 380쪽): 선택된 버퍼의 AVAILABLE이 켜져 있고 FULL이 꺼져 있을 때만 호스트에 데이터를 청한다.
   * 호스트 쪽 응답은 비동기라서 응답이 올 때까지 같은 요청을 되풀이하지 않는다.
   */
  private armRead() {
    const half = this.selectedHalf();
    if (!(half & USB_BUF_CTRL_AVAILABLE) || half & USB_BUF_CTRL_FULL) {
      // 준비가 빠진 쓰기는 대기 중인 요청을 취소하지 않는다. 길이와 PID를 먼저 쓰고 AVAILABLE을 나중에 켜는
      // 2단계 쓰기에서 요청이 되풀이되면 호스트 응답이 두 번 와서 두 번째 응답을 버리게 된다.
      return;
    }
    if (this.readPending) {
      return;
    }
    const length = half & USB_BUF_CTRL_LEN_MASK;
    this.logStart(this.bufferOffset + this.select * USB_BUF1_OFFSET, length);
    if (this.endpoint === 0 && length === 0) {
      // EP0의 길이 0 OUT은 IN 컨트롤 전송의 상태 단계다. 실제 호스트는 길이 0 패킷을 보내 끝낸다.
      // USBCDC는 응답하지 않고 곧바로 다음 SETUP을 보낸다. TinyUSB는 AVAILABLE이 남은 버퍼를 다시 준비하면
      // panic하므로, 이 요청은 요청 시점에 AVAILABLE만 지우고 BUFF_STATUS는 올리지 않는다(기존 동작).
      this.writeSelectedHalf(half & ~USB_BUF_CTRL_AVAILABLE);
      this.host.startRead(this.endpoint, length);
      return;
    }
    this.readPending = true;
    this.host.startRead(this.endpoint, length);
  }

  private selectedHalf() {
    const word = this.dpram.readUint32(this.bufferControlOffset);
    return (word >>> (this.select * USB_BUF1_SHIFT)) & 0xffff;
  }

  /** 선택된 절반만 `half`로 바꿔 쓴다. 다른 절반은 그대로 둔다. */
  private writeSelectedHalf(half: number) {
    const offset = this.bufferControlOffset;
    const shift = this.select * USB_BUF1_SHIFT;
    const kept = this.dpram.readUint32(offset) & ~(0xffff << shift);
    this.dpram.writeUint32(offset, (kept | (half << shift)) >>> 0);
  }

  /**
   * 호스트가 OUT 데이터 `buffer`를 보냈다.
   * 선택된 버퍼에 채우고 그 절반을 FULL, 길이, PID, LAST_BUFF만 남긴 값으로 쓴다(AVAILABLE은 지운다).
   */
  readDone(buffer: Uint8Array) {
    this.readPending = false;
    const half = this.selectedHalf();
    if (!(half & USB_BUF_CTRL_AVAILABLE) || half & USB_BUF_CTRL_FULL) {
      // 실제 컨트롤러는 이 경우 NAK로 응답한다. CDC 호스트 쪽에는 재시도가 없어 데이터를 버린다.
      this.host.debug(`OUT 버퍼가 준비되지 않아 데이터를 버림, endPoint=${this.endpoint}`);
      return;
    }
    const length = Math.min(buffer.length, half & USB_BUF_CTRL_LEN_MASK);
    const finished = this.select;
    const bufferOffset = this.bufferOffset + this.select * USB_BUF1_OFFSET;
    this.dpram.set(buffer.subarray(0, length), bufferOffset);
    this.writeSelectedHalf(
      USB_BUF_CTRL_FULL | (half & (USB_BUF_CTRL_DATA1_PID | USB_BUF_CTRL_LAST_BUFF)) | length,
    );
    if (this.doubleBuffered) {
      this.select ^= 1;
    }
    this.markDone(finished);
    if (half & USB_BUF_CTRL_LAST_BUFF) {
      this.host.transferComplete();
    }
    // 이중 버퍼에서 다른 절반이 이미 준비돼 있으면 이어서 청한다.
    this.armRead();
  }

  /**
   * 끝난 버퍼 `buffer`를 CPU가 처리하도록 알린다.
   * 이중 버퍼에서 CPU가 처리하기 전에 두 버퍼가 모두 끝나면 먼저 끝난 버퍼부터 알리고,
   * CPU가 BUFF_STATUS 비트를 지운 뒤 나머지를 다시 알린다(§4.1.2.8.2 상태 단계, 380쪽).
   */
  private markDone(buffer: number) {
    if (!this.raisesStatus(buffer)) {
      return;
    }
    const wasIdle = this.unhandled.length === 0;
    if (this.unhandled.length >= (this.doubleBuffered ? 2 : 1)) {
      this.unhandled.shift();
    }
    this.unhandled.push(buffer);
    if (wasIdle) {
      this.host.bufferDone(this.endpoint, this.out, buffer);
    }
  }

  /** CPU가 이 엔드포인트의 BUFF_STATUS 비트를 지웠다. 처리하지 않은 버퍼가 남았으면 다시 알린다. */
  statusCleared() {
    if (this.unhandled.length === 0) {
      return;
    }
    this.unhandled.shift();
    if (this.unhandled.length > 0) {
      this.host.bufferDone(this.endpoint, this.out, this.unhandled[0]);
    }
  }

  /** 컨트롤러 리셋으로 진행 중이던 전송과 처리 대기 중인 버퍼를 버린다. */
  reset() {
    this.select = 0;
    this.readPending = false;
    this.unhandled = [];
  }

  private logStart(bufferOffset: number, length: number) {
    this.host.debug(
      `Start USB transfer, endPoint=${this.endpoint}, direction=${
        this.out ? 'out' : 'in'
      } buffer=${bufferOffset.toString(16)} length=${length}`,
    );
  }
}
