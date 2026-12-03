import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { USBDevice } from '../usb/usb-device.js';

const USBCTRL_REGS = 0x50110000;
const MAIN_CTRL = USBCTRL_REGS + 0x40;
const SIE_STATUS = USBCTRL_REGS + 0x50;
const BUFF_STATUS = USBCTRL_REGS + 0x58;
const BUFF_CPU_SHOULD_HANDLE = USBCTRL_REGS + 0x5c;
const INTR = USBCTRL_REGS + 0x8c;
const INTE = USBCTRL_REGS + 0x90;
const INTF = USBCTRL_REGS + 0x94;
const INTS = USBCTRL_REGS + 0x98;

const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const MAIN_CTRL_CONTROLLER_EN = 1 << 0;
const MAIN_CTRL_HOST_NDEVICE = 1 << 1;
const SIE_STATUS_SPEED_BITS = 0x3 << 8;
const SIE_STATUS_SPEED_FS = 0x2 << 8;
const INTR_HOST_CONN_DIS = 1 << 0;
const INTR_SETUP_REQ = 1 << 16;
const INTR_BUFF_STATUS = 1 << 4;
const SIE_STATUS_SETUP_REC = 1 << 17;

/** 모든 요청에 NAK로 응답하는 최소 장치 */
function nakDevice(): USBDevice {
  const nak = () => ({ status: 'nak' as const });
  return {
    address: 0,
    handleSetupPacket: nak,
    handleDataOut: nak,
    handleDataIn: nak,
    onReset: () => {},
  };
}

function hostWithDevice() {
  const rp2040 = new RP2040(new MockClock());
  rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
  rp2040.usbCtrl.connectDevice(nakDevice());
  return rp2040;
}

describe('RPUSBController: 호스트 연결 인터럽트', () => {
  it('SIE_STATUS.SPEED에 쓰면 INTR.HOST_CONN_DIS가 지워진다', () => {
    const rp2040 = hostWithDevice();
    expect(rp2040.readUint32(INTR) & INTR_HOST_CONN_DIS).toBeTruthy();
    rp2040.writeUint32(SIE_STATUS, SIE_STATUS_SPEED_BITS);
    expect(rp2040.readUint32(INTR) & INTR_HOST_CONN_DIS).toBeFalsy();
  });

  it('SIE_STATUS.SPEED에 써도 연결된 장치의 속도 값은 유지된다', () => {
    // TinyUSB는 인터럽트를 지운 뒤 SPEED를 다시 읽어 장치 속도를 판단한다
    const rp2040 = hostWithDevice();
    rp2040.writeUint32(SIE_STATUS, SIE_STATUS_SPEED_BITS);
    expect(rp2040.readUint32(SIE_STATUS) & SIE_STATUS_SPEED_BITS).toEqual(SIE_STATUS_SPEED_FS);
  });
});

// INTR은 읽기 전용이다. INTE·INTF·INTS와 IRQ 라인은 InterruptRegisters가 맡는다.
describe('RPUSBController: 인터럽트 레지스터와 IRQ 라인', () => {
  const usbPending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.USBCTRL));

  // 장치 모드에서 SETUP 패킷을 받아 INTR.SETUP_REQ를 켠다.
  function deviceWithSetup() {
    const rp2040 = new RP2040(new MockClock());
    rp2040.usbCtrl.sendSetupPacket(new Uint8Array(8));
    expect(rp2040.readUint32(INTR) & INTR_SETUP_REQ).toBeTruthy();
    return rp2040;
  }

  it('INTE로 연 INTR 비트는 INTS에 나오고 IRQ_USBCTRL을 pending으로 만든다', () => {
    const rp2040 = deviceWithSetup();
    expect(rp2040.readUint32(INTS)).toBe(0);
    expect(usbPending(rp2040)).toBe(false);
    rp2040.writeUint32(INTE, INTR_SETUP_REQ);
    expect(rp2040.readUint32(INTS)).toBe(INTR_SETUP_REQ);
    expect(usbPending(rp2040)).toBe(true);
  });

  it('INTF는 INTS에 섞이고 INTR에는 섞이지 않으며 20비트로 잘린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(INTF, 0xfff00001);
    expect(rp2040.readUint32(INTF)).toBe(0x00001);
    expect(rp2040.readUint32(INTR)).toBe(0);
    expect(rp2040.readUint32(INTS)).toBe(1);
    expect(usbPending(rp2040)).toBe(true);
  });

  it('INTE의 XOR·SET·CLR 별칭은 현재 값에 적용된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(INTE, 0x0f);
    rp2040.writeUint32(INTE | ATOMIC_CLEAR, 0x03);
    expect(rp2040.readUint32(INTE)).toBe(0x0c);
    rp2040.writeUint32(INTE | ATOMIC_SET, 0x30);
    expect(rp2040.readUint32(INTE)).toBe(0x3c);
    rp2040.writeUint32(INTE | ATOMIC_XOR, 0x0c);
    expect(rp2040.readUint32(INTE)).toBe(0x30);
  });

  it('INTR 쓰기로는 비트가 지워지지 않고 SIE_STATUS에 쓰면 대응 비트가 내려간다', () => {
    const rp2040 = deviceWithSetup();
    rp2040.writeUint32(INTR, INTR_SETUP_REQ);
    expect(rp2040.readUint32(INTR) & INTR_SETUP_REQ).toBeTruthy();
    rp2040.writeUint32(SIE_STATUS, SIE_STATUS_SETUP_REC);
    expect(rp2040.readUint32(INTR) & INTR_SETUP_REQ).toBeFalsy();
  });

  it('BUFF_STATUS에 비트가 하나라도 남아 있으면 INTR.BUFF_STATUS가 켜져 있고 모두 지우면 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    // 엔드포인트 1의 IN·OUT 버퍼가 준비된 상태를 만든다.
    const usbCtrl = rp2040.usbCtrl as unknown as {
      indicateBufferReady(endpoint: number, out: boolean): void;
    };
    usbCtrl.indicateBufferReady(1, false);
    usbCtrl.indicateBufferReady(1, true);
    expect(rp2040.readUint32(INTR) & INTR_BUFF_STATUS).toBeTruthy();
    rp2040.writeUint32(BUFF_STATUS, 1 << 2);
    expect(rp2040.readUint32(INTR) & INTR_BUFF_STATUS).toBeTruthy();
    rp2040.writeUint32(BUFF_STATUS, 0xffffffff);
    expect(rp2040.readUint32(INTR) & INTR_BUFF_STATUS).toBeFalsy();
  });

  it('리셋하면 INTE·INTF가 0이 되고 IRQ 라인이 내려간다', () => {
    const rp2040 = deviceWithSetup();
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.USBCTRL) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(INTE, INTR_SETUP_REQ);
    expect(level).toBe(true);
    rp2040.usbCtrl.reset();
    expect(level).toBe(false);
    expect([INTE, INTF, INTR].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0, 0]);
  });
});

// 표 434: USB_MUXING. pico-sdk의 hw_enumeration_fix_*()가 SIE_STATUS.CONNECTED를 기다리는 busy wait를 넘기려고
// 디지털 패드 연결(TO_DIGITAL_PAD)이고 PHY 연결(TO_PHY)이 아닐 때 CONNECTED를 올린다.
describe('RPUSBController: USB_MUXING', () => {
  const USB_MUXING = USBCTRL_REGS + 0x74;
  const SIE_STATUS_CONNECTED = 1 << 16;
  const TO_PHY = 1 << 0;
  const TO_DIGITAL_PAD = 1 << 2;
  const SOFTCON = 1 << 3;

  it('TO_DIGITAL_PAD만 켜면 SIE_STATUS.CONNECTED가 올라간다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(SIE_STATUS) & SIE_STATUS_CONNECTED).toBe(0);
    rp2040.writeUint32(USB_MUXING, TO_DIGITAL_PAD | SOFTCON);
    expect(rp2040.readUint32(SIE_STATUS) & SIE_STATUS_CONNECTED).toBe(SIE_STATUS_CONNECTED);
  });

  it('TO_PHY도 켜면 CONNECTED를 올리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(USB_MUXING, TO_DIGITAL_PAD | TO_PHY);
    expect(rp2040.readUint32(SIE_STATUS) & SIE_STATUS_CONNECTED).toBe(0);
  });

  it('TO_DIGITAL_PAD 없이 SOFTCON만 켜도 올리지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(USB_MUXING, SOFTCON);
    expect(rp2040.readUint32(SIE_STATUS) & SIE_STATUS_CONNECTED).toBe(0);
  });
});

// 장치 모드의 엔드포인트 버퍼 동작(§4.1.2.7, §4.1.2.8). DPRAM에 쓴 버퍼 제어 레지스터가 전송을 시작한다.
describe('RPUSBController: 장치 모드 엔드포인트 버퍼', () => {
  const DPRAM = 0x50100000;
  const SIE_CTRL = USBCTRL_REGS + 0x4c;
  const SIE_CTRL_EP0_INT_1BUF = 1 << 29;

  const EP_CTRL_ENABLE = 1 << 31;
  const EP_CTRL_INTERRUPT_PER_BUFFER = 1 << 29;
  const EP_CTRL_TYPE_BULK = 2 << 26;
  const BUF_AVAILABLE = 1 << 10;
  const BUF_FULL = 1 << 15;

  // 엔드포인트 n의 제어 레지스터 DPRAM 오프셋: IN은 0x08 + 8(n-1), OUT은 거기에 4를 더한다.
  const endpointControl = (endpoint: number, out: boolean) =>
    0x08 + 8 * (endpoint - 1) + (out ? 4 : 0);
  const bufferControl = (endpoint: number, out: boolean) => 0x80 + 8 * endpoint + (out ? 4 : 0);
  const BASE = 0x180;

  function device() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const written: { endpoint: number; data: number[] }[] = [];
    const readRequests: { endpoint: number; length: number }[] = [];
    rp2040.usbCtrl.onEndpointWrite = (endpoint, buffer) =>
      written.push({ endpoint, data: [...buffer] });
    rp2040.usbCtrl.onEndpointRead = (endpoint, length) => readRequests.push({ endpoint, length });
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_EP0_INT_1BUF);
    return {
      rp2040,
      clock,
      written,
      readRequests,
      dpramRead: (offset: number) => rp2040.readUint32(DPRAM + offset),
      dpramWrite: (offset: number, value: number) => rp2040.writeUint32(DPRAM + offset, value),
      buffStatus: () => rp2040.readUint32(BUFF_STATUS),
    };
  }

  function configure(dev: ReturnType<typeof device>, endpoint: number, out: boolean, base = BASE) {
    dev.dpramWrite(
      endpointControl(endpoint, out),
      EP_CTRL_ENABLE | EP_CTRL_INTERRUPT_PER_BUFFER | EP_CTRL_TYPE_BULK | base,
    );
  }

  it('단일 버퍼 IN은 AVAILABLE·FULL 쓰기로 데이터를 호스트에 보내고 두 비트를 지운다', () => {
    const dev = device();
    configure(dev, 1, false);
    dev.dpramWrite(BASE, 0x00030201); // 데이터 3바이트
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 3);

    dev.clock.advance(10);

    expect(dev.written).toEqual([{ endpoint: 1, data: [1, 2, 3] }]);
    expect(dev.dpramRead(bufferControl(1, false)) & (BUF_AVAILABLE | BUF_FULL)).toBe(0);
    expect(dev.buffStatus()).toBe(1 << 2); // EP1_IN
  });

  it('단일 버퍼 OUT은 요청 길이를 알리고 호스트 데이터를 버퍼에 채운 뒤 FULL을 켠다', () => {
    const dev = device();
    configure(dev, 1, true);
    dev.dpramWrite(bufferControl(1, true), BUF_AVAILABLE | 8);

    expect(dev.readRequests).toEqual([{ endpoint: 1, length: 8 }]);
    // AVAILABLE은 호스트 데이터로 버퍼를 채운 뒤에 지워진다(표 417).
    expect(dev.dpramRead(bufferControl(1, true)) & BUF_AVAILABLE).toBe(BUF_AVAILABLE);

    dev.rp2040.usbCtrl.endpointReadDone(1, new Uint8Array([9, 8, 7, 6, 5]));
    dev.clock.advance(10);

    const control = dev.dpramRead(bufferControl(1, true));
    expect(control & BUF_AVAILABLE).toBe(0);
    expect(control & BUF_FULL).toBe(BUF_FULL);
    expect(control & 0x3ff).toBe(5);
    expect(dev.dpramRead(BASE)).toBe(0x06070809);
    expect(dev.dpramRead(BASE + 4) & 0xff).toBe(5);
    expect(dev.buffStatus()).toBe(1 << 3); // EP1_OUT
  });

  it('endpointReadDone의 알람이 지나면 데이터를 버퍼에 채운 뒤에 onEndpointReadDone을 부른다', () => {
    const dev = device();
    configure(dev, 1, true);
    dev.dpramWrite(bufferControl(1, true), BUF_AVAILABLE | 8);
    const done: { endpoint: number; full: boolean }[] = [];
    dev.rp2040.usbCtrl.onEndpointReadDone = (endpoint) =>
      done.push({
        endpoint,
        full: !!(dev.dpramRead(bufferControl(1, true)) & BUF_FULL),
      });

    dev.rp2040.usbCtrl.endpointReadDone(1, new Uint8Array([1, 2]));
    expect(done).toEqual([]); // 알람이 지나기 전에는 부르지 않는다
    dev.clock.advance(10);
    expect(done).toEqual([{ endpoint: 1, full: true }]);
  });

  it('OUT 길이는 받은 길이와 요청 길이 중 작은 값이다', () => {
    const dev = device();
    configure(dev, 1, true);
    dev.dpramWrite(bufferControl(1, true), BUF_AVAILABLE | 2);

    dev.rp2040.usbCtrl.endpointReadDone(1, new Uint8Array([1, 2, 3, 4]));
    dev.clock.advance(10);

    expect(dev.dpramRead(bufferControl(1, true)) & 0x3ff).toBe(2);
  });

  it('EP0 IN은 0x100의 버퍼를 보내고 EP0 OUT은 0x100에 채운다', () => {
    const dev = device();
    dev.dpramWrite(0x100, 0x00000a0b);
    dev.dpramWrite(bufferControl(0, false), BUF_AVAILABLE | BUF_FULL | 2);
    dev.clock.advance(10);
    expect(dev.written).toEqual([{ endpoint: 0, data: [0x0b, 0x0a] }]);
    expect(dev.buffStatus()).toBe(1 << 0); // EP0_IN

    dev.rp2040.writeUint32(BUFF_STATUS, 1 << 0);
    dev.dpramWrite(bufferControl(0, true), BUF_AVAILABLE | 64);
    dev.rp2040.usbCtrl.endpointReadDone(0, new Uint8Array([0x55]));
    dev.clock.advance(10);
    expect(dev.dpramRead(0x100) & 0xff).toBe(0x55);
    expect(dev.buffStatus()).toBe(1 << 1); // EP0_OUT
  });

  it('IN 버퍼에 FULL이 없으면 AVAILABLE만 있어도 보내지 않는다(§4.1.2.8.2)', () => {
    const dev = device();
    configure(dev, 1, false);
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | 3);

    dev.clock.advance(10);

    expect(dev.written).toEqual([]);
    expect(dev.buffStatus()).toBe(0);
    expect(dev.dpramRead(bufferControl(1, false)) & BUF_AVAILABLE).toBe(BUF_AVAILABLE);
  });

  it('이중 버퍼 IN은 buf0, buf1 순으로 나가고 RESET_SEL이 선택을 buf0으로 되돌린다', () => {
    const dev = device();
    const EP_DOUBLE = 1 << 30;
    const RESET_SEL = 1 << 12;
    dev.dpramWrite(
      endpointControl(1, false),
      EP_CTRL_ENABLE | EP_DOUBLE | EP_CTRL_INTERRUPT_PER_BUFFER | EP_CTRL_TYPE_BULK | BASE,
    );
    dev.dpramWrite(BASE, 0x000000a0); // buf0
    dev.dpramWrite(BASE + 64, 0x000000b0); // buf1
    dev.dpramWrite(
      bufferControl(1, false),
      (((BUF_AVAILABLE | BUF_FULL | 1) << 16) | BUF_AVAILABLE | BUF_FULL | 1) >>> 0,
    );
    dev.clock.advance(10);
    expect(dev.written).toEqual([
      { endpoint: 1, data: [0xa0] },
      { endpoint: 1, data: [0xb0] },
    ]);

    // 두 버퍼를 보낸 뒤 선택은 buf0이다. buf0을 다시 준비하면 보내고 선택은 buf1이 된다.
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1);
    dev.clock.advance(10);
    // 선택이 buf1이라 buf0만 준비해서는 보내지 않는다.
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1);
    dev.clock.advance(10);
    expect(dev.written).toHaveLength(3);
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1 | RESET_SEL);
    dev.clock.advance(10);
    expect(dev.written).toHaveLength(4);
    expect(dev.dpramRead(bufferControl(1, false)) & RESET_SEL).toBe(0);
  });

  it('이중 버퍼 IN이 둘 다 끝나면 BUFF_STATUS를 지울 때마다 BUFF_CPU_SHOULD_HANDLE이 다음 버퍼를 가리킨다', () => {
    const dev = device();
    const EP_DOUBLE = 1 << 30;
    const EP1_IN_BIT = 1 << 2;
    dev.dpramWrite(
      endpointControl(1, false),
      EP_CTRL_ENABLE | EP_DOUBLE | EP_CTRL_INTERRUPT_PER_BUFFER | EP_CTRL_TYPE_BULK | BASE,
    );
    dev.dpramWrite(
      bufferControl(1, false),
      (((BUF_AVAILABLE | BUF_FULL | 1) << 16) | BUF_AVAILABLE | BUF_FULL | 1) >>> 0,
    );
    expect(dev.buffStatus()).toBe(EP1_IN_BIT);
    expect(dev.rp2040.readUint32(BUFF_CPU_SHOULD_HANDLE) & EP1_IN_BIT).toBe(0); // buf0

    dev.rp2040.writeUint32(BUFF_STATUS, EP1_IN_BIT);
    expect(dev.buffStatus()).toBe(EP1_IN_BIT); // 남은 buf1 때문에 다시 켜진다
    expect(dev.rp2040.readUint32(BUFF_CPU_SHOULD_HANDLE) & EP1_IN_BIT).toBe(EP1_IN_BIT); // buf1

    dev.rp2040.writeUint32(BUFF_STATUS, EP1_IN_BIT);
    expect(dev.buffStatus()).toBe(0);
  });

  it('단일 버퍼에서는 BUFF_STATUS를 지우면 다시 켜지지 않는다', () => {
    const dev = device();
    configure(dev, 1, false);
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1);
    dev.rp2040.writeUint32(BUFF_STATUS, 1 << 2);
    expect(dev.buffStatus()).toBe(0);
    expect(dev.rp2040.readUint32(BUFF_CPU_SHOULD_HANDLE)).toBe(0);
  });

  it('엔드포인트 제어에 인터럽트 비트가 없으면 전송이 끝나도 BUFF_STATUS를 올리지 않는다', () => {
    const dev = device();
    dev.dpramWrite(endpointControl(1, false), EP_CTRL_ENABLE | EP_CTRL_TYPE_BULK | BASE);
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1);
    dev.clock.advance(10);
    expect(dev.written).toHaveLength(1);
    expect(dev.buffStatus()).toBe(0);
  });

  it('이중 버퍼에서 INTERRUPT_PER_DOUBLE_BUFF는 두 번째 버퍼가 끝났을 때만 BUFF_STATUS를 올린다', () => {
    const dev = device();
    const EP_DOUBLE = 1 << 30;
    const EP_INT_PER_DOUBLE = 1 << 28;
    dev.dpramWrite(
      endpointControl(1, true),
      EP_CTRL_ENABLE | EP_DOUBLE | EP_INT_PER_DOUBLE | EP_CTRL_TYPE_BULK | BASE,
    );
    dev.dpramWrite(bufferControl(1, true), ((BUF_AVAILABLE | 8) << 16) | BUF_AVAILABLE | 8);
    dev.rp2040.usbCtrl.endpointReadDone(1, new Uint8Array([1]));
    dev.clock.advance(10);
    expect(dev.buffStatus()).toBe(0);
    dev.rp2040.usbCtrl.endpointReadDone(1, new Uint8Array([2]));
    dev.clock.advance(10);
    expect(dev.buffStatus()).toBe(1 << 3); // EP1_OUT
    expect(dev.rp2040.readUint32(BUFF_CPU_SHOULD_HANDLE) & (1 << 3)).toBe(1 << 3); // buf1
  });

  it('EP0은 SIE_CTRL.EP0_INT_1BUF가 꺼져 있으면 BUFF_STATUS를 올리지 않는다', () => {
    const dev = device();
    dev.rp2040.writeUint32(SIE_CTRL, 0);
    dev.dpramWrite(bufferControl(0, false), BUF_AVAILABLE | BUF_FULL | 1);
    expect(dev.buffStatus()).toBe(0);
  });

  it('LAST_BUFF가 켜진 IN 버퍼를 보내면 SIE_STATUS.TRANS_COMPLETE와 INTR.TRANS_COMPLETE가 올라간다', () => {
    const SIE_TRANS_COMPLETE = 1 << 18;
    const INTR_TRANS_COMPLETE = 1 << 3;
    const LAST_BUFF = 1 << 14;
    const dev = device();
    configure(dev, 1, false);
    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | 1);
    expect(dev.rp2040.readUint32(SIE_STATUS) & SIE_TRANS_COMPLETE).toBe(0);

    dev.dpramWrite(bufferControl(1, false), BUF_AVAILABLE | BUF_FULL | LAST_BUFF | 1);
    expect(dev.rp2040.readUint32(SIE_STATUS) & SIE_TRANS_COMPLETE).toBe(SIE_TRANS_COMPLETE);
    expect(dev.rp2040.readUint32(INTR) & INTR_TRANS_COMPLETE).toBe(INTR_TRANS_COMPLETE);

    dev.rp2040.writeUint32(SIE_STATUS, SIE_TRANS_COMPLETE);
    expect(dev.rp2040.readUint32(SIE_STATUS) & SIE_TRANS_COMPLETE).toBe(0);
    expect(dev.rp2040.readUint32(INTR) & INTR_TRANS_COMPLETE).toBe(0);
  });

  it('EP0 OUT 길이 0 요청(상태 단계)은 호스트의 길이 0 패킷으로 끝나고 그때 BUFF_STATUS가 오른다', () => {
    const dev = device();
    dev.dpramWrite(bufferControl(0, true), BUF_AVAILABLE | 0);
    expect(dev.readRequests).toEqual([{ endpoint: 0, length: 0 }]);
    expect(dev.dpramRead(bufferControl(0, true)) & BUF_AVAILABLE).toBe(BUF_AVAILABLE);
    expect(dev.buffStatus()).toBe(0);

    dev.rp2040.usbCtrl.endpointReadDone(0, new Uint8Array(0));
    dev.clock.advance(100);

    expect(dev.dpramRead(bufferControl(0, true)) & BUF_AVAILABLE).toBe(0);
    expect(dev.buffStatus()).toBe(1 << 1);
  });

  it('AVAILABLE 없이 쓴 버퍼 제어 값은 전송을 시작하지 않는다', () => {
    const dev = device();
    configure(dev, 1, false);
    dev.dpramWrite(bufferControl(1, false), BUF_FULL | 3);

    dev.clock.advance(10);

    expect(dev.written).toEqual([]);
    expect(dev.buffStatus()).toBe(0);
  });
});

// 표 419·420(389쪽): ADDR_ENDP·ADDR_ENDP1..15의 예약 비트는 쓸 수 없다.
// 표 424(390~391쪽): SIE_CTRL의 RESET_BUS·RESUME·STOP_TRANS·START_TRANS는 SC(쓰면 켜지고 스스로 지워짐)이다.
describe('RPUSBController: 호스트 모드 주소 레지스터', () => {
  const ADDR_ENDP = USBCTRL_REGS + 0x00;
  const ADDR_ENDP1 = USBCTRL_REGS + 0x04;
  const ADDR_ENDP15 = USBCTRL_REGS + 0x3c;

  // 표 420: INTEP_PREAMBLE 26, INTEP_DIR 25, ENDPOINT 19:16, ADDRESS 6:0
  const INT_EP_WRITABLE = 0x060f007f;
  // 표 419: ENDPOINT 19:16, ADDRESS 6:0
  const ADDR_ENDP_WRITABLE = 0x000f007f;

  it('ADDR_ENDP1은 예약 비트를 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ADDR_ENDP1, 0xffffffff);
    expect(rp2040.readUint32(ADDR_ENDP1)).toBe(INT_EP_WRITABLE);
  });

  it('ADDR_ENDP15도 예약 비트를 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ADDR_ENDP15, 0xffffffff);
    expect(rp2040.readUint32(ADDR_ENDP15)).toBe(INT_EP_WRITABLE);
  });

  it('ADDR_ENDP1은 SET 별칭 쓰기에서도 예약 비트를 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ADDR_ENDP1 + ATOMIC_SET, 0xffffffff);
    expect(rp2040.readUint32(ADDR_ENDP1)).toBe(INT_EP_WRITABLE);
  });

  it('호스트 모드의 ADDR_ENDP는 예약 비트를 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
    rp2040.writeUint32(ADDR_ENDP, 0xffffffff);
    expect(rp2040.readUint32(ADDR_ENDP)).toBe(ADDR_ENDP_WRITABLE);
  });

  it('장치 모드의 ADDR_ENDP는 예약 비트를 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ADDR_ENDP, 0xffffffff);
    expect(rp2040.readUint32(ADDR_ENDP)).toBe(ADDR_ENDP_WRITABLE);
  });

  it('리셋하면 주소 레지스터가 0이 된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ADDR_ENDP1, 0xffffffff);
    rp2040.reset();
    expect(rp2040.readUint32(ADDR_ENDP1)).toBe(0);
  });
});

describe('RPUSBController: 호스트 모드 SIE_CTRL의 SC 비트', () => {
  const SIE_CTRL = USBCTRL_REGS + 0x4c;
  const SIE_STATUS_ADDR = USBCTRL_REGS + 0x50;
  const SIE_CTRL_START_TRANS = 1 << 0;
  const SIE_CTRL_SEND_SETUP = 1 << 1;
  const SIE_CTRL_RECEIVE_DATA = 1 << 3;
  const SIE_CTRL_STOP_TRANS = 1 << 4;
  const SIE_CTRL_PREAMBLE_EN = 1 << 6;
  const SIE_CTRL_RESUME = 1 << 12;
  const SIE_CTRL_RESET_BUS = 1 << 13;
  const SC_BITS = SIE_CTRL_START_TRANS | SIE_CTRL_STOP_TRANS | SIE_CTRL_RESUME | SIE_CTRL_RESET_BUS;
  const STATUS_TRANS_COMPLETE = 1 << 18;
  const STATUS_RX_TIMEOUT = 1 << 27;
  const TRANSACTION_NS = 5_000;

  // 요청 횟수를 세는 장치. SETUP 요청이 몇 번 갔는지로 트랜잭션 시작을 센다.
  function hostWithCountingDevice() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
    const counts = { setup: 0, reset: 0 };
    const device: USBDevice = {
      ...nakDevice(),
      handleSetupPacket: () => {
        counts.setup++;
        return { status: 'ack' };
      },
      onReset: () => counts.reset++,
    };
    rp2040.usbCtrl.connectDevice(device);
    return { clock, rp2040, counts };
  }

  const startSetup = (rp2040: RP2040) =>
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SEND_SETUP | SIE_CTRL_START_TRANS);
  const sieCtrl = (rp2040: RP2040) => rp2040.readUint32(SIE_CTRL);

  it('트랜잭션이 진행 중이면 START_TRANS가 1로 읽히고 끝나면 0이 된다', () => {
    const { clock, rp2040 } = hostWithCountingDevice();
    startSetup(rp2040);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(SIE_CTRL_START_TRANS);
    clock.advance(TRANSACTION_NS / 1000);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(0);
    expect(rp2040.readUint32(SIE_STATUS_ADDR) & STATUS_TRANS_COMPLETE).toBeTruthy();
  });

  it('진행 중에 다른 비트를 SET 별칭으로 써도 트랜잭션을 다시 시작하지 않는다', () => {
    const { clock, rp2040, counts } = hostWithCountingDevice();
    startSetup(rp2040);
    rp2040.writeUint32(SIE_CTRL + ATOMIC_SET, SIE_CTRL_PREAMBLE_EN);
    expect(counts.setup).toBe(1);
    clock.advance(TRANSACTION_NS / 1000);
    rp2040.writeUint32(SIE_CTRL + ATOMIC_SET, SIE_CTRL_PREAMBLE_EN);
    expect(counts.setup).toBe(1);
  });

  it('진행 중에 START_TRANS 없이 SIE_CTRL을 써도 진행 중인 트랜잭션이 취소되지 않는다', () => {
    const { clock, rp2040 } = hostWithCountingDevice();
    startSetup(rp2040);
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SEND_SETUP);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(SIE_CTRL_START_TRANS);
    rp2040.writeUint32(SIE_CTRL + ATOMIC_CLEAR, SIE_CTRL_START_TRANS);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(SIE_CTRL_START_TRANS);
    clock.advance(TRANSACTION_NS / 1000);
    expect(rp2040.readUint32(SIE_STATUS_ADDR) & STATUS_TRANS_COMPLETE).toBeTruthy();
  });

  it('끝난 뒤에는 START_TRANS를 다시 써서 새 트랜잭션을 시작할 수 있다', () => {
    const { clock, rp2040, counts } = hostWithCountingDevice();
    startSetup(rp2040);
    clock.advance(TRANSACTION_NS / 1000);
    startSetup(rp2040);
    expect(counts.setup).toBe(2);
  });

  it('RESET_BUS는 장치를 한 번 리셋하고 0으로 읽히며 다른 쓰기가 다시 리셋하지 않는다', () => {
    const { rp2040, counts } = hostWithCountingDevice();
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_RESET_BUS);
    expect(counts.reset).toBe(1);
    expect(sieCtrl(rp2040) & SIE_CTRL_RESET_BUS).toBe(0);
    rp2040.writeUint32(SIE_CTRL + ATOMIC_SET, SIE_CTRL_PREAMBLE_EN);
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_PREAMBLE_EN);
    expect(counts.reset).toBe(1);
  });

  it('RESUME은 쓰면 0으로 읽힌다', () => {
    const { rp2040 } = hostWithCountingDevice();
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_RESUME | SIE_CTRL_PREAMBLE_EN);
    expect(sieCtrl(rp2040) & SC_BITS).toBe(0);
    expect(sieCtrl(rp2040) & SIE_CTRL_PREAMBLE_EN).toBe(SIE_CTRL_PREAMBLE_EN);
  });

  it('STOP_TRANS는 진행 중인 트랜잭션을 멈추고 TRANS_COMPLETE 없이 START_TRANS를 지운다', () => {
    const { clock, rp2040 } = hostWithCountingDevice();
    startSetup(rp2040);
    rp2040.writeUint32(SIE_CTRL + ATOMIC_SET, SIE_CTRL_STOP_TRANS);
    expect(sieCtrl(rp2040) & SC_BITS).toBe(0);
    clock.advance(TRANSACTION_NS / 1000);
    expect(rp2040.readUint32(SIE_STATUS_ADDR) & STATUS_TRANS_COMPLETE).toBe(0);
  });

  it('진행 중인 트랜잭션이 없을 때 STOP_TRANS를 써도 0으로 읽히고 이후 시작을 막지 않는다', () => {
    const { rp2040, counts } = hostWithCountingDevice();
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_STOP_TRANS);
    expect(sieCtrl(rp2040) & SC_BITS).toBe(0);
    startSetup(rp2040);
    expect(counts.setup).toBe(1);
  });

  it('장치가 없으면 RX_TIMEOUT을 올리고 START_TRANS를 지운다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
    startSetup(rp2040);
    expect(rp2040.readUint32(SIE_STATUS_ADDR) & STATUS_RX_TIMEOUT).toBeTruthy();
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(0);
  });

  it('전송 종류 비트가 없으면 트랜잭션을 시작하지 않고 START_TRANS를 지운다', () => {
    const { rp2040, counts } = hostWithCountingDevice();
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_START_TRANS);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(0);
    expect(counts.setup).toBe(0);
  });

  it('장치 모드에서 쓴 START_TRANS는 남지 않아 호스트 모드로 바꾼 뒤 시작을 막지 않는다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SEND_SETUP | SIE_CTRL_START_TRANS);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(0);
    let setups = 0;
    rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
    rp2040.usbCtrl.connectDevice({
      ...nakDevice(),
      handleSetupPacket: () => {
        setups++;
        return { status: 'ack' };
      },
    });
    startSetup(rp2040);
    expect(setups).toBe(1);
  });

  it('RECEIVE_DATA 트랜잭션도 끝나면 START_TRANS가 지워진다', () => {
    const { clock, rp2040 } = hostWithCountingDevice();
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_RECEIVE_DATA | SIE_CTRL_START_TRANS);
    clock.advance(TRANSACTION_NS / 1000);
    expect(sieCtrl(rp2040) & SIE_CTRL_START_TRANS).toBe(0);
  });
});

// 호스트 모드의 컨트롤 IN 데이터 경로(§4.1.2.7). DPRAM의 SETUP 패킷과 EPX 버퍼를 통해 장치와 오간다.
// 장치 응답이 한 패킷보다 길면 호스트가 IN을 여러 번 보내 나눠 받는다.
describe('RPUSBController: 호스트 모드 컨트롤 IN 데이터 경로', () => {
  const DPRAM = 0x50100000;
  const SIE_CTRL = USBCTRL_REGS + 0x4c;
  const SIE_CTRL_START_TRANS = 1 << 0;
  const SIE_CTRL_SEND_SETUP = 1 << 1;
  const SIE_CTRL_RECEIVE_DATA = 1 << 3;
  const TRANSACTION_NS = 5_000;
  const HOST_SETUP_PACKET = 0x00;
  const HOST_EPX_BUF_CTRL = 0x80;
  const HOST_EPX_DATA = 0x180;
  const BUF_FULL = 1 << 15;
  const BUF_DATA1_PID = 1 << 13;
  const BUF_AVAILABLE = 1 << 10;
  const BUF_LEN_MASK = 0x3ff;

  // GET_DESCRIPTOR(구성) 요청. wLength는 100바이트다.
  const GET_DESCRIPTOR_SETUP = [0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 100, 0x00];

  function hostWithControlDevice(response: Uint8Array) {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(MAIN_CTRL, MAIN_CTRL_CONTROLLER_EN | MAIN_CTRL_HOST_NDEVICE);
    const received = { setup: [] as number[][], dataIn: 0 };
    rp2040.usbCtrl.connectDevice({
      ...nakDevice(),
      handleSetupPacket: (setup) => {
        received.setup.push(Array.from(setup));
        return { status: 'ack', data: response };
      },
      handleDataIn: () => {
        received.dataIn++;
        return { status: 'nak' };
      },
    });
    return { clock, rp2040, received };
  }

  function sendSetup(rp2040: RP2040, clock: MockClock, setup: number[]) {
    const view = new DataView(new Uint8Array(setup).buffer);
    rp2040.writeUint32(DPRAM + HOST_SETUP_PACKET, view.getUint32(0, true));
    rp2040.writeUint32(DPRAM + HOST_SETUP_PACKET + 4, view.getUint32(4, true));
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_SEND_SETUP | SIE_CTRL_START_TRANS);
    clock.advance(TRANSACTION_NS / 1000);
  }

  // 요청 길이 length로 컨트롤 IN을 한 번 보내고 EPX 버퍼가 돌려준 제어값과 데이터를 읽는다.
  function receiveIn(rp2040: RP2040, clock: MockClock, length: number) {
    rp2040.writeUint32(DPRAM + HOST_EPX_BUF_CTRL, BUF_AVAILABLE | length);
    rp2040.writeUint32(SIE_CTRL, SIE_CTRL_RECEIVE_DATA | SIE_CTRL_START_TRANS);
    clock.advance(TRANSACTION_NS / 1000);
    const bufCtrl = rp2040.readUint32(DPRAM + HOST_EPX_BUF_CTRL);
    const receivedLength = bufCtrl & BUF_LEN_MASK;
    const data = Array.from(rp2040.usbDPRAM.slice(HOST_EPX_DATA, HOST_EPX_DATA + receivedLength));
    return { bufCtrl, data };
  }

  const sequence = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => from + i);

  it('SETUP을 보내면 DPRAM의 8바이트를 장치에 그대로 전달한다', () => {
    const { clock, rp2040, received } = hostWithControlDevice(new Uint8Array(0));
    sendSetup(rp2040, clock, GET_DESCRIPTOR_SETUP);
    expect(received.setup).toEqual([GET_DESCRIPTOR_SETUP]);
  });

  it('응답이 요청 길이보다 길면 요청 길이만 돌려주고 나머지를 다음 IN에 돌려준다', () => {
    const { clock, rp2040 } = hostWithControlDevice(Uint8Array.from(sequence(0, 100)));
    sendSetup(rp2040, clock, GET_DESCRIPTOR_SETUP);
    expect(receiveIn(rp2040, clock, 64).data).toEqual(sequence(0, 64));
    expect(receiveIn(rp2040, clock, 64).data).toEqual(sequence(64, 100));
  });

  it('응답이 요청 길이 이하면 한 번에 돌려주고 다음 IN은 장치의 IN 처리기로 넘어간다', () => {
    const { clock, rp2040, received } = hostWithControlDevice(Uint8Array.from(sequence(0, 18)));
    sendSetup(rp2040, clock, GET_DESCRIPTOR_SETUP);
    expect(receiveIn(rp2040, clock, 64).data).toEqual(sequence(0, 18));
    expect(received.dataIn).toBe(0);
    receiveIn(rp2040, clock, 64);
    expect(received.dataIn).toBe(1);
  });

  it('컨트롤 IN 데이터 패킷은 DATA1부터 시작해 IN마다 PID가 바뀐다', () => {
    const { clock, rp2040 } = hostWithControlDevice(Uint8Array.from(sequence(0, 100)));
    sendSetup(rp2040, clock, GET_DESCRIPTOR_SETUP);
    const first = receiveIn(rp2040, clock, 64);
    const second = receiveIn(rp2040, clock, 64);
    expect(first.bufCtrl & BUF_DATA1_PID).toBe(BUF_DATA1_PID);
    expect(second.bufCtrl & BUF_DATA1_PID).toBe(0);
    expect(first.bufCtrl & BUF_FULL).toBe(BUF_FULL);
  });
});

describe('RPUSBController: 비트 31이 서도 부호 없는 값으로 읽는다', () => {
  const SIE_CTRL = USBCTRL_REGS + 0x4c;
  const EP_ABORT = USBCTRL_REGS + 0x60;
  const EP_ABORT_DONE = USBCTRL_REGS + 0x64;
  const DPRAM = 0x50100000;
  const SIM_TIMING = 1 << 31;

  it('MAIN_CTRL.SIM_TIMING을 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(MAIN_CTRL, SIM_TIMING);
    expect(rp2040.readUint32(MAIN_CTRL)).toBe(0x80000000);
  });

  it('SIE_CTRL의 bit 31을 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SIE_CTRL, 0x80000000);
    expect(rp2040.readUint32(SIE_CTRL)).toBe(0x80000000);
  });

  it('EP_ABORT의 bit 31을 쓰면 EP_ABORT_DONE이 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(EP_ABORT, 0x80000000);
    expect(rp2040.readUint32(EP_ABORT)).toBe(0x80000000);
    expect(rp2040.readUint32(EP_ABORT_DONE)).toBe(0x80000000);
  });

  it('엔드포인트 15 OUT 버퍼가 끝나면 BUFF_STATUS의 bit 31을 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.usbCtrl.onEndpointRead = () => {};
    rp2040.writeUint32(DPRAM + 0x08 + 8 * 14 + 4, (1 << 31) | (1 << 29) | (2 << 26) | 0x180);
    rp2040.writeUint32(DPRAM + 0x80 + 8 * 15 + 4, (1 << 10) | 8);
    rp2040.usbCtrl.endpointReadDone(15, new Uint8Array([1]));
    (rp2040.clock as MockClock).advance(10);
    expect(rp2040.readUint32(BUFF_STATUS)).toBe(0x80000000);
  });
});
