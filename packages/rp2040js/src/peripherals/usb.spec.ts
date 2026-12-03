// USB 컨트롤러의 공통 레지스터를 RP2040 버스로 확인한다: 호스트 연결 인터럽트, INTR·INTE·INTF·INTS와 IRQ 라인, USB_MUXING, 비트 31 읽기.
// 근거: 데이터시트 §4.1, 표 434(USB_MUXING).
// 경계: 장치 모드 엔드포인트 버퍼는 usb-device-buffer.spec.ts, 호스트 모드의 주소·SIE_CTRL·컨트롤 IN 경로는 usb-host-control.spec.ts,
// 호스트 트랜잭션은 usb-host.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  USBCTRL_REGS,
  MAIN_CTRL,
  SIE_CTRL,
  SIE_STATUS,
  BUFF_STATUS,
  INTR,
  nakDevice,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  MAIN_CTRL_CONTROLLER_EN,
  MAIN_CTRL_HOST_NDEVICE,
} from '../../test-utils/usb-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';

const EP_ABORT = USBCTRL_REGS + 0x60;
const EP_ABORT_DONE = USBCTRL_REGS + 0x64;
const INTE = USBCTRL_REGS + 0x90;
const INTF = USBCTRL_REGS + 0x94;
const INTS = USBCTRL_REGS + 0x98;

const ATOMIC_XOR = 0x1000;

const SIE_STATUS_SPEED_BITS = 0x3 << 8;
const SIE_STATUS_SPEED_FS = 0x2 << 8;
const INTR_HOST_CONN_DIS = 1 << 0;
const INTR_SETUP_REQ = 1 << 16;
const INTR_BUFF_STATUS = 1 << 4;
const SIE_STATUS_SETUP_REC = 1 << 17;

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

describe('RPUSBController: 비트 31이 서도 부호 없는 값으로 읽는다', () => {
  const SIM_TIMING = 1 << 31;

  it('MAIN_CTRL.SIM_TIMING을 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(MAIN_CTRL, SIM_TIMING);
    expect(rp2040.readUint32(MAIN_CTRL)).toBe(0x80000000);
  });

  it('SIE_CTRL의 비트 31을 쓰면 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(SIE_CTRL, 0x80000000);
    expect(rp2040.readUint32(SIE_CTRL)).toBe(0x80000000);
  });

  it('EP_ABORT와 EP_ABORT_DONE이 비트 31을 부호 없이 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(EP_ABORT, 0x80000000);
    expect(rp2040.readUint32(EP_ABORT)).toBe(0x80000000);
    expect(rp2040.readUint32(EP_ABORT_DONE)).toBe(0x80000000);
  });
});
