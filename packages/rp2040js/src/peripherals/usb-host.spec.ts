// RP2040이 USB 호스트로 동작할 때 장치로 보내는 트랜잭션을 확인한다: SETUP·IN·OUT 처리, 컨트롤 전송 상태,
// NAK·STALL 기록, SOF, 인터럽트 엔드포인트 폴링. 호스트 모드의 ADDR_ENDP 예약 비트, SIE_CTRL SC 비트와 컨트롤 IN 데이터 경로는 usb-host-control.spec.ts가 다룬다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { USBDevice, USBTransferResult } from '../usb/usb-device.js';

const USBCTRL_REGS = 0x50110000;
const DPRAM = 0x50100000;
const ADDR_ENDP1 = USBCTRL_REGS + 0x04;
const MAIN_CTRL = USBCTRL_REGS + 0x40;
const SOF_WR = USBCTRL_REGS + 0x44;
const SOF_RD = USBCTRL_REGS + 0x48;
const SIE_CTRL = USBCTRL_REGS + 0x4c;
const SIE_STATUS = USBCTRL_REGS + 0x50;
const INT_EP_CTRL = USBCTRL_REGS + 0x54;
const BUFF_STATUS = USBCTRL_REGS + 0x58;
const INTR = USBCTRL_REGS + 0x8c;

const MAIN_CTRL_HOST = (1 << 1) | (1 << 0);
const SIE_CTRL_START_TRANS = 1 << 0;
const SIE_CTRL_SEND_SETUP = 1 << 1;
const SIE_CTRL_SEND_DATA = 1 << 2;
const SIE_CTRL_RECEIVE_DATA = 1 << 3;
const SIE_CTRL_SOF_EN = 1 << 9;
const SIE_CTRL_RESET_BUS = 1 << 13;
const STATUS_NAK_REC = 1 << 28;
const STATUS_STALL_REC = 1 << 29;
const STATUS_ACK_REC = 1 << 30;
const STATUS_TRANS_COMPLETE = 1 << 18;
const INTR_BUFF_STATUS = 1 << 4;
const INTR_STALL = 1 << 10;
const INTR_HOST_SOF = 1 << 2;

const HOST_SETUP_PACKET = 0x00;
const HOST_INT_EP_CTRL_BASE = 0x08;
const HOST_EPX_BUF_CTRL = 0x80;
const HOST_INT_EP_BUF_CTRL_BASE = 0x88;
const HOST_EPX_DATA = 0x180;
const BUF_FULL = 1 << 15;
const BUF_DATA1_PID = 1 << 13;
const BUF_AVAILABLE = 1 << 10;
const BUF_LEN_MASK = 0x3ff;

const TRANSACTION_US = 5;
const SOF_US = 1000;

// bmRequestType, bRequest, wValue, wIndex, wLength
const setupPacket = (type: number, request: number, value = 0, length = 0) => [
  type,
  request,
  value & 0xff,
  value >> 8,
  0,
  0,
  length & 0xff,
  length >> 8,
];
const SET_ADDRESS = (address: number) => setupPacket(0x00, 0x05, address);
const GET_DESCRIPTOR = setupPacket(0x80, 0x06, 0x0100, 64);

interface DeviceCalls {
  setup: number[][];
  dataIn: number[];
  dataOut: { endpoint: number; data: number[] }[];
  resets: number;
  assigned: number[];
}

/** 호출을 기록하고 정해 둔 응답을 돌려주는 장치 */
function createDevice(responses: {
  setup?: USBTransferResult;
  dataIn?: USBTransferResult;
  dataOut?: USBTransferResult;
  address?: number;
}) {
  const calls: DeviceCalls = { setup: [], dataIn: [], dataOut: [], resets: 0, assigned: [] };
  const device: USBDevice = {
    address: responses.address ?? 0,
    handleSetupPacket: (setup) => {
      calls.setup.push(Array.from(setup));
      return responses.setup ?? { status: 'ack' };
    },
    handleDataIn: (endpoint) => {
      calls.dataIn.push(endpoint);
      return responses.dataIn ?? { status: 'nak' };
    },
    handleDataOut: (endpoint, data) => {
      calls.dataOut.push({ endpoint, data: Array.from(data) });
      return responses.dataOut ?? { status: 'ack' };
    },
    onReset: () => calls.resets++,
    onAddressAssigned: (address) => calls.assigned.push(address),
  };
  return { device, calls };
}

function createHost(responses: Parameters<typeof createDevice>[0] = {}) {
  const clock = new MockClock();
  const rp2040 = new RP2040(clock);
  rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_HOST);
  const { device, calls } = createDevice(responses);
  rp2040.usbCtrl.connectDevice(device);
  const transaction = (sieCtrl: number) => {
    rp2040.writeUint32(SIE_CTRL, sieCtrl | SIE_CTRL_START_TRANS);
  };
  return {
    clock,
    rp2040,
    device,
    calls,
    transaction,
    finish: () => clock.advance(TRANSACTION_US),
    sendSetup(packet: number[]) {
      const view = new DataView(new Uint8Array(packet).buffer);
      rp2040.writeUint32(DPRAM + HOST_SETUP_PACKET, view.getUint32(0, true));
      rp2040.writeUint32(DPRAM + HOST_SETUP_PACKET + 4, view.getUint32(4, true));
      transaction(SIE_CTRL_SEND_SETUP);
      clock.advance(TRANSACTION_US);
    },
    /** EPX 버퍼 제어에 AVAILABLE과 길이를 쓰고 IN 트랜잭션을 한 번 보낸다. */
    receive(length: number) {
      rp2040.writeUint32(DPRAM + HOST_EPX_BUF_CTRL, BUF_AVAILABLE | length);
      transaction(SIE_CTRL_RECEIVE_DATA);
      clock.advance(TRANSACTION_US);
      return rp2040.readUint32(DPRAM + HOST_EPX_BUF_CTRL);
    },
    /** EPX 데이터 버퍼에 data를 쓰고 OUT 트랜잭션을 한 번 보낸다. */
    send(data: number[]) {
      rp2040.usbDPRAM.set(data, HOST_EPX_DATA);
      rp2040.writeUint32(DPRAM + HOST_EPX_BUF_CTRL, BUF_AVAILABLE | data.length);
      transaction(SIE_CTRL_SEND_DATA);
      clock.advance(TRANSACTION_US);
      return rp2040.readUint32(DPRAM + HOST_EPX_BUF_CTRL);
    },
    status: () => rp2040.readUint32(SIE_STATUS),
  };
}

describe('RPUSBController: 호스트 SETUP 트랜잭션', () => {
  it('SETUP은 트랜잭션이 시작될 때 ACK_REC를 올리고 TRANS_COMPLETE는 트랜잭션 시간 뒤에 올린다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SEND_SETUP | SIE_CTRL_START_TRANS);
    expect(host.status() & STATUS_ACK_REC).toBe(STATUS_ACK_REC);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(0);
    host.clock.advance(TRANSACTION_US - 1);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(0);
    host.clock.advance(1);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(STATUS_TRANS_COMPLETE);
  });

  it('SET_ADDRESS는 장치 주소를 바꾸고 onAddressAssigned를 한 번 부른다', () => {
    const host = createHost();
    host.sendSetup(SET_ADDRESS(0x2a));
    expect(host.calls.setup).toEqual([SET_ADDRESS(0x2a)]);
    expect(host.device.address).toBe(0x2a);
    expect(host.calls.assigned).toEqual([0x2a]);
  });

  it('SET_ADDRESS의 주소는 7비트로 자른다', () => {
    const host = createHost();
    host.sendSetup(SET_ADDRESS(0x1ab));
    expect(host.device.address).toBe(0x2b);
  });

  it('bRequest가 5여도 표준 요청이 아니면 주소를 바꾸지 않는다', () => {
    const host = createHost();
    host.sendSetup(setupPacket(0x20, 0x05, 0x2a));
    expect(host.device.address).toBe(0);
    expect(host.calls.assigned).toEqual([]);
  });

  it('데이터가 없는 컨트롤 OUT 뒤 첫 IN은 길이 0 ACK 상태 단계이고 장치의 IN 처리기를 부르지 않는다', () => {
    const host = createHost();
    host.sendSetup(SET_ADDRESS(5));
    const bufCtrl = host.receive(0);
    expect(bufCtrl & BUF_LEN_MASK).toBe(0);
    expect(bufCtrl & BUF_FULL).toBe(BUF_FULL);
    expect(bufCtrl & BUF_AVAILABLE).toBe(0);
    expect(host.status() & STATUS_ACK_REC).toBe(STATUS_ACK_REC);
    expect(host.rp2040.readUint32(BUFF_STATUS) & 1).toBe(1);
    expect(host.calls.dataIn).toEqual([]);
    host.receive(0);
    expect(host.calls.dataIn).toEqual([0x80]);
  });

  it('데이터가 있는 컨트롤 IN SETUP 뒤에는 상태 단계로 보지 않고 대기 응답을 돌려준다', () => {
    const host = createHost({ setup: { status: 'ack', data: Uint8Array.from([7, 8, 9]) } });
    host.sendSetup(GET_DESCRIPTOR);
    const bufCtrl = host.receive(64);
    expect(bufCtrl & BUF_LEN_MASK).toBe(3);
    expect(Array.from(host.rp2040.usbDPRAM.slice(HOST_EPX_DATA, HOST_EPX_DATA + 3))).toEqual([
      7, 8, 9,
    ]);
    expect(host.calls.dataIn).toEqual([]);
  });

  it('SETUP이 새로 오면 남은 대기 응답을 버리고 데이터 토글을 DATA1로 되돌린다', () => {
    const host = createHost({ setup: { status: 'ack', data: Uint8Array.from([1, 2, 3, 4]) } });
    host.sendSetup(GET_DESCRIPTOR);
    expect(host.receive(2) & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
    host.sendSetup(GET_DESCRIPTOR);
    const bufCtrl = host.receive(4);
    expect(bufCtrl & BUF_LEN_MASK).toBe(4);
    expect(bufCtrl & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
  });
});

describe('RPUSBController: 호스트 IN·OUT 트랜잭션', () => {
  it('비제어 엔드포인트 IN은 장치의 IN 처리기에 0x80|번호로 요청하고 받은 데이터를 EPX 버퍼에 쓴다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: Uint8Array.from([0xaa, 0xbb]) } });
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 1 << 16);
    const bufCtrl = host.receive(64);
    expect(host.calls.dataIn).toEqual([0x81]);
    expect(bufCtrl & BUF_LEN_MASK).toBe(2);
    expect(bufCtrl & BUF_FULL).toBe(BUF_FULL);
    expect(bufCtrl & BUF_AVAILABLE).toBe(0);
    expect(Array.from(host.rp2040.usbDPRAM.slice(HOST_EPX_DATA, HOST_EPX_DATA + 2))).toEqual([
      0xaa, 0xbb,
    ]);
    expect(host.rp2040.readUint32(BUFF_STATUS) & 1).toBe(1);
    expect(host.rp2040.readUint32(INTR) & INTR_BUFF_STATUS).toBe(INTR_BUFF_STATUS);
  });

  it('IN이 NAK이면 NAK_REC만 올리고 버퍼 제어와 BUFF_STATUS를 바꾸지 않는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    const before = BUF_AVAILABLE | 64;
    expect(host.receive(64)).toBe(before);
    expect(host.status() & (STATUS_NAK_REC | STATUS_STALL_REC | STATUS_ACK_REC)).toBe(
      STATUS_NAK_REC,
    );
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(0);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(STATUS_TRANS_COMPLETE);
  });

  it('IN이 STALL이면 STALL_REC를 올리고 STALL 인터럽트는 트랜잭션이 끝날 때 올린다', () => {
    const host = createHost({ dataIn: { status: 'stall' } });
    host.rp2040.writeUint32(DPRAM + HOST_EPX_BUF_CTRL, BUF_AVAILABLE | 8);
    host.transaction(SIE_CTRL_RECEIVE_DATA);
    expect(host.status() & STATUS_STALL_REC).toBe(STATUS_STALL_REC);
    expect(host.rp2040.readUint32(INTR) & INTR_STALL).toBe(0);
    host.finish();
    expect(host.rp2040.readUint32(INTR) & INTR_STALL).toBe(INTR_STALL);
  });

  it('OUT은 EPX 버퍼의 데이터를 장치에 엔드포인트 번호와 함께 보내고 ACK_REC와 BUFF_STATUS를 올린다', () => {
    const host = createHost();
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 2 << 16);
    const bufCtrl = host.send([1, 2, 3]);
    expect(host.calls.dataOut).toEqual([{ endpoint: 2, data: [1, 2, 3] }]);
    expect(bufCtrl & BUF_AVAILABLE).toBe(0);
    expect(bufCtrl & BUF_LEN_MASK).toBe(3);
    expect(host.status() & STATUS_ACK_REC).toBe(STATUS_ACK_REC);
    expect(host.rp2040.readUint32(BUFF_STATUS) & 1).toBe(1);
  });

  it('엔드포인트 0의 길이 0 OUT은 장치를 부르지 않고 ACK한다', () => {
    const host = createHost();
    host.send([]);
    expect(host.calls.dataOut).toEqual([]);
    expect(host.status() & STATUS_ACK_REC).toBe(STATUS_ACK_REC);
  });

  it('OUT이 NAK이면 NAK_REC만 올리고 BUFF_STATUS를 올리지 않지만 버퍼의 AVAILABLE은 지운다', () => {
    const host = createHost({ dataOut: { status: 'nak' } });
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 1 << 16);
    const bufCtrl = host.send([9]);
    expect(host.status() & (STATUS_NAK_REC | STATUS_STALL_REC | STATUS_ACK_REC)).toBe(
      STATUS_NAK_REC,
    );
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(0);
    expect(bufCtrl & BUF_AVAILABLE).toBe(0);
  });

  it('OUT이 STALL이면 STALL_REC를 올린다', () => {
    const host = createHost({ dataOut: { status: 'stall' } });
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 1 << 16);
    host.send([9]);
    expect(host.status() & (STATUS_NAK_REC | STATUS_STALL_REC | STATUS_ACK_REC)).toBe(
      STATUS_STALL_REC,
    );
  });

  it('IN과 OUT은 데이터 토글을 함께 쓴다. 첫 패킷은 DATA1이고 이어서 번갈아 바뀐다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: Uint8Array.from([1]) } });
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 1 << 16);
    expect(host.receive(8) & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
    expect(host.send([1]) & BUF_DATA1_PID).toBe(0);
    expect(host.receive(8) & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
  });

  it('RESET_BUS는 데이터 토글을 DATA1로 되돌린다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: Uint8Array.from([1]) } });
    host.rp2040.writeUint32(USBCTRL_REGS + 0x00, 1 << 16);
    host.receive(8);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_RESET_BUS);
    expect(host.calls.resets).toBe(1);
    expect(host.receive(8) & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
  });
});

describe('RPUSBController: 호스트 SOF', () => {
  it('SOF_EN을 켜면 1ms마다 프레임 번호가 오르고 HOST_SOF 인터럽트가 선다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US - 1);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(0);
    expect(host.rp2040.readUint32(INTR) & INTR_HOST_SOF).toBe(0);
    host.clock.advance(1);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(1);
    expect(host.rp2040.readUint32(INTR) & INTR_HOST_SOF).toBe(INTR_HOST_SOF);
    host.clock.advance(SOF_US * 2);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(3);
  });

  it('SOF_EN을 끄면 예약된 SOF가 취소되어 프레임 번호가 더 오르지 않는다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    host.rp2040.writeUint32(SIE_CTRL, 0);
    host.clock.advance(SOF_US * 5);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(1);
  });

  it('SOF_EN을 껐다 다시 켜면 켠 시점부터 1ms 간격으로 오르고 SOF가 둘로 늘지 않는다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US / 2);
    host.rp2040.writeUint32(SIE_CTRL, 0);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US - 1);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(0);
    host.clock.advance(1);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(1);
    host.clock.advance(SOF_US * 2);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(3);
  });

  it('SOF_EN이 켜진 채 같은 값을 다시 써도 SOF 예약을 늘리지 않는다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(1);
  });

  it('SOF_WR로 프레임 번호를 정하고 11비트에서 0으로 감긴다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SOF_WR, 0x7ff);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(0x7ff);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(0);
  });

  it('리셋은 SOF 예약을 취소하고 프레임 번호를 0으로 되돌린다', () => {
    const host = createHost();
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US * 2);
    host.rp2040.reset();
    host.rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_HOST);
    host.clock.advance(SOF_US * 3);
    expect(host.rp2040.readUint32(SOF_RD)).toBe(0);
  });
});

describe('RPUSBController: 호스트 인터럽트 엔드포인트 폴링', () => {
  const REPORT = Uint8Array.from([1, 2, 3]);
  const BUFFER_OFFSET = 0x200;

  /** 인터럽트 엔드포인트 0을 장치 주소 0의 엔드포인트 1 IN으로 설정한다. */
  function configure(
    host: ReturnType<typeof createHost>,
    options: { interval?: number; out?: boolean; devAddr?: number } = {},
  ) {
    const { rp2040 } = host;
    rp2040.writeUint32(INT_EP_CTRL, 1 << 1);
    rp2040.writeUint32(
      ADDR_ENDP1,
      (options.devAddr ?? 0) | (1 << 16) | (options.out ? 1 << 25 : 0),
    );
    rp2040.writeUint32(
      DPRAM + HOST_INT_EP_CTRL_BASE,
      (((options.interval ?? 1) - 1) << 16) | BUFFER_OFFSET,
    );
    rp2040.writeUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE, BUF_AVAILABLE);
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
  }

  it('SOF마다 장치의 IN 처리기에서 받은 데이터를 엔드포인트 버퍼에 쓰고 FULL과 길이를 올린다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: REPORT } });
    configure(host);
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([0x81]);
    expect(Array.from(host.rp2040.usbDPRAM.slice(BUFFER_OFFSET, BUFFER_OFFSET + 3))).toEqual([
      1, 2, 3,
    ]);
    const bufCtrl = host.rp2040.readUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE);
    expect(bufCtrl & BUF_FULL).toBe(BUF_FULL);
    expect(bufCtrl & BUF_AVAILABLE).toBe(0);
    expect(bufCtrl & BUF_LEN_MASK).toBe(3);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(1 << 2);
    expect(host.rp2040.readUint32(INTR) & INTR_BUFF_STATUS).toBe(INTR_BUFF_STATUS);
  });

  it('버퍼가 AVAILABLE이 아니면 장치에 요청하지 않는다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: REPORT } });
    configure(host);
    host.rp2040.writeUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE, 0);
    host.clock.advance(SOF_US * 3);
    expect(host.calls.dataIn).toEqual([]);
  });

  it('장치가 NAK하면 버퍼와 BUFF_STATUS를 바꾸지 않고 다음 SOF에 다시 묻는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host);
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([0x81, 0x81]);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(0);
    expect(host.rp2040.readUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE)).toBe(BUF_AVAILABLE);
  });

  it('주기가 2면 프레임 번호가 2의 배수일 때만 묻는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host, { interval: 2 });
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([]);
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([0x81]);
  });

  it('INT_EP_CTRL에서 켜지 않은 엔드포인트는 폴링하지 않는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host);
    host.rp2040.writeUint32(INT_EP_CTRL, 0);
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([]);
  });

  it('장치 주소가 다르면 폴링하지 않는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host, { devAddr: 9 });
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([]);
  });

  it('장치 주소가 SET_ADDRESS로 바뀐 뒤에는 새 주소와 맞는 엔드포인트를 폴링한다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host, { devAddr: 9 });
    host.sendSetup(SET_ADDRESS(9));
    // sendSetup이 쓰는 SIE_CTRL에는 SOF_EN이 없어 SOF가 꺼진다. 다시 켠다.
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([0x81]);
  });

  it('OUT 방향 엔드포인트는 폴링하지 않는다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host, { out: true });
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([]);
  });

  it('장치를 떼면 폴링을 멈춘다', () => {
    const host = createHost({ dataIn: { status: 'nak' } });
    configure(host);
    host.clock.advance(SOF_US);
    host.rp2040.usbCtrl.disconnectDevice();
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([0x81]);
  });
});

describe('RPUSBController: 호스트 인터럽트 엔드포인트 여러 개', () => {
  const ADDR_ENDP_BASE = USBCTRL_REGS + 0x04;

  /** 인터럽트 엔드포인트 index(0~14)를 장치 주소 0의 엔드포인트 epNum IN으로 켜고 버퍼를 AVAILABLE로 만든다. */
  function enableEndpoint(
    host: ReturnType<typeof createHost>,
    index: number,
    epNum: number,
    bufferOffset: number,
  ) {
    const { rp2040 } = host;
    rp2040.writeUint32(INT_EP_CTRL, rp2040.readUint32(INT_EP_CTRL) | (1 << (index + 1)));
    rp2040.writeUint32(ADDR_ENDP_BASE + index * 4, epNum << 16);
    rp2040.writeUint32(DPRAM + HOST_INT_EP_CTRL_BASE + index * 8, bufferOffset);
    rp2040.writeUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE + index * 8, BUF_AVAILABLE);
  }

  it('엔드포인트 1은 ADDR_ENDP2, DPRAM 0x10·0x90, BUFF_STATUS 비트 4를 쓴다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: Uint8Array.from([5, 6]) } });
    enableEndpoint(host, 1, 3, 0x300);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([0x83]);
    expect(Array.from(host.rp2040.usbDPRAM.slice(0x300, 0x302))).toEqual([5, 6]);
    const bufCtrl = host.rp2040.readUint32(DPRAM + 0x90);
    expect(bufCtrl & BUF_FULL).toBe(BUF_FULL);
    expect(bufCtrl & BUF_LEN_MASK).toBe(2);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(1 << 4);
  });

  it('엔드포인트 0과 1이 함께 켜져 있으면 한 SOF에서 둘 다 FULL이 되고 BUFF_STATUS 두 비트가 선다', () => {
    const host = createHost({ dataIn: { status: 'ack', data: Uint8Array.from([7]) } });
    enableEndpoint(host, 0, 1, 0x200);
    enableEndpoint(host, 1, 2, 0x300);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US);
    expect(host.calls.dataIn).toEqual([0x81, 0x82]);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe((1 << 2) | (1 << 4));
    expect(host.rp2040.readUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE) & BUF_FULL).toBe(BUF_FULL);
    expect(host.rp2040.readUint32(DPRAM + 0x90) & BUF_FULL).toBe(BUF_FULL);
    expect(host.rp2040.usbDPRAM[0x200]).toBe(7);
    expect(host.rp2040.usbDPRAM[0x300]).toBe(7);
  });

  it('장치가 STALL로 응답해도 인터럽트 엔드포인트는 STALL_REC와 BUFF_STATUS를 올리지 않고 버퍼를 그대로 둔다', () => {
    const host = createHost({ dataIn: { status: 'stall' } });
    enableEndpoint(host, 0, 1, 0x200);
    host.rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SOF_EN);
    host.clock.advance(SOF_US * 2);
    expect(host.calls.dataIn).toEqual([0x81, 0x81]);
    expect(host.status() & STATUS_STALL_REC).toBe(0);
    expect(host.rp2040.readUint32(INTR) & INTR_STALL).toBe(0);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(0);
    expect(host.rp2040.readUint32(DPRAM + HOST_INT_EP_BUF_CTRL_BASE)).toBe(BUF_AVAILABLE);
  });
});

describe('RPUSBController: 호스트 IN의 예외와 리셋', () => {
  it('장치가 데이터 없이 ACK하면 ack·BUFF_STATUS 없이 버퍼를 그대로 두고 트랜잭션만 끝낸다', () => {
    const host = createHost({ dataIn: { status: 'ack' } });
    expect(host.receive(64)).toBe(BUF_AVAILABLE | 64);
    expect(host.status() & (STATUS_NAK_REC | STATUS_STALL_REC | STATUS_ACK_REC)).toBe(0);
    expect(host.rp2040.readUint32(BUFF_STATUS)).toBe(0);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(STATUS_TRANS_COMPLETE);
    expect(host.calls.dataIn).toEqual([0x80]);
  });

  it('트랜잭션 도중 칩을 리셋하면 완료 알람이 취소되고 컨트롤 전송 상태가 처음으로 돌아간다', () => {
    const host = createHost({
      setup: { status: 'ack', data: Uint8Array.from([1, 2, 3, 4]) },
      dataIn: { status: 'ack', data: Uint8Array.from([9]) },
    });
    host.sendSetup(GET_DESCRIPTOR);
    host.receive(2); // 대기 응답 [3, 4]가 남고 토글은 DATA0이다
    host.rp2040.writeUint32(DPRAM + HOST_EPX_BUF_CTRL, BUF_AVAILABLE | 2);
    host.transaction(SIE_CTRL_RECEIVE_DATA); // 진행 중
    host.rp2040.reset();
    host.clock.advance(TRANSACTION_US * 2);
    expect(host.status() & STATUS_TRANS_COMPLETE).toBe(0);
    expect(host.rp2040.readUint32(SIE_CTRL) & SIE_CTRL_START_TRANS).toBe(0);

    host.rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_HOST);
    host.calls.dataIn.length = 0;
    const bufCtrl = host.receive(8);
    expect(host.calls.dataIn).toEqual([0x80]); // 대기 응답이 아니라 장치의 IN 처리기로 간다
    expect(bufCtrl & BUF_LEN_MASK).toBe(1);
    expect(bufCtrl & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
  });
});
