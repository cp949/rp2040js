// USB 장치 모드 엔드포인트 하나(번호 + 방향)의 버퍼 처리.
// DPRAM 버퍼 제어 레지스터에 쓴 값을 해석해 호스트 쪽 전송을 시작하고, 끝난 전송의 결과를 DPRAM에 되쓴다.
// 레지스터·DPRAM 창·알람은 RPUSBController가 갖고, 이 모듈은 DPRAM 접근기(UsbEndpointDpram)와
// 호스트 쪽 동작(UsbEndpointHost)만 주입받는다.

const USB_CTRL_DOUBLE_BUF = 1 << 30;

const USB_BUF_CTRL_AVAILABLE = 1 << 10;
const USB_BUF_CTRL_FULL = 1 << 15;
const USB_BUF_CTRL_LAST_BUFF = 1 << 14;
const USB_BUF_CTRL_DATA1_PID = 1 << 13;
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
  /** 버퍼 하나가 끝났다. BUFF_STATUS에 반영한다. */
  bufferDone(endpoint: number, out: boolean): void;
  debug(message: string): void;
}

export class UsbDeviceEndpoint {
  /** 다음 전송에 쓸 버퍼 번호. 이중 버퍼에서만 뒤집힌다(§4.1.2.7.4, 379쪽). */
  private select = 0;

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

  /** 버퍼 제어 레지스터에 `value`를 썼다. */
  bufferControlWritten(value: number) {
    if (this.out) {
      this.armOutLegacy(value);
    } else {
      this.sendAvailable();
    }
  }

  /** 이중 버퍼 엔드포인트인지 */
  private get doubleBuffered() {
    if (this.endpoint === 0) {
      return false;
    }
    return !!(this.dpram.readUint32(this.controlOffset) & USB_CTRL_DOUBLE_BUF);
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
      this.host.bufferDone(this.endpoint, false);
      this.host.scheduleWrite(this.endpoint, buffer);
      if (doubleBuffered) {
        this.select ^= 1;
      }
    }
  }

  /** 기존 OUT 처리. 이후 단계에서 규칙대로 바꾼다. */
  private armOutLegacy(value: number) {
    if (!(value & USB_BUF_CTRL_AVAILABLE)) {
      return;
    }
    const offset = this.bufferControlOffset;
    const doubleBuffer = this.doubleBuffered;
    if (doubleBuffer && (value >> USB_BUF1_SHIFT) & USB_BUF_CTRL_AVAILABLE) {
      const bufferLength = (value >> USB_BUF1_SHIFT) & USB_BUF_CTRL_LEN_MASK;
      this.logStart(this.bufferOffset + USB_BUF1_OFFSET, bufferLength);
      value &= ~(USB_BUF_CTRL_AVAILABLE << USB_BUF1_SHIFT);
      this.dpram.writeUint32(offset, value);
      this.host.startRead(this.endpoint, bufferLength);
    }
    const bufferLength = value & USB_BUF_CTRL_LEN_MASK;
    this.logStart(this.bufferOffset, bufferLength);
    value &= ~USB_BUF_CTRL_AVAILABLE;
    this.dpram.writeUint32(offset, value);
    this.host.startRead(this.endpoint, bufferLength);
  }

  /** 호스트가 OUT 데이터 `buffer`를 보냈다. */
  readDone(buffer: Uint8Array) {
    const bufferOffset = this.bufferOffset;
    const offset = this.bufferControlOffset;
    let bufControl = this.dpram.readUint32(offset);
    const requestedLength = bufControl & USB_BUF_CTRL_LEN_MASK;
    const newLength = Math.min(buffer.length, requestedLength);
    bufControl |= USB_BUF_CTRL_FULL;
    bufControl = (bufControl & ~USB_BUF_CTRL_LEN_MASK) | (newLength & USB_BUF_CTRL_LEN_MASK);
    this.dpram.writeUint32(offset, bufControl);
    this.dpram.set(buffer.subarray(0, newLength), bufferOffset);
    this.host.bufferDone(this.endpoint, true);
  }

  private logStart(bufferOffset: number, length: number) {
    this.host.debug(
      `Start USB transfer, endPoint=${this.endpoint}, direction=${
        this.out ? 'out' : 'in'
      } buffer=${bufferOffset.toString(16)} length=${length}`,
    );
  }
}
