// UsbHostEngine을 칩과 레지스터 없이 가짜 포트로 돌려 컨트롤러에 알리는 일의 순서와 알람 취소를 확인한다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { USBDevice } from '../usb/usb-device.js';
import { UsbHostEngine, UsbHostEvent, UsbHostPort } from './usb-host-engine.js';

const SIE_CTRL_SEND_SETUP = 1 << 1;
const SIE_CTRL_RECEIVE_DATA = 1 << 3;
const TRANSACTION_US = 7;

function createEngine() {
  const clock = new MockClock();
  const dpram = new Uint8Array(4096);
  const view = new DataView(dpram.buffer);
  const events: UsbHostEvent[] = [];
  const regs = { address: 0, sieCtrl: 0, intEnable: 0, intAddress: [] as number[] };
  const port: UsbHostPort = {
    dpram: {
      readUint32: (offset) => view.getUint32(offset, true),
      writeUint32: (offset, value) => view.setUint32(offset, value, true),
      slice: (offset, length) => dpram.slice(offset, offset + length),
      set: (data, offset) => dpram.set(data, offset),
    },
    registers: {
      addressControl: () => regs.address,
      sieControl: () => regs.sieCtrl,
      interruptEndpointControl: () => regs.intEnable,
      interruptEndpointAddress: (index) => regs.intAddress[index] ?? 0,
    },
    emit: (event) => events.push(event),
    transactionDelayMicroseconds: () => TRANSACTION_US,
    debug: () => {},
  };
  const engine = new UsbHostEngine(clock, port);
  const device: USBDevice = {
    address: 0,
    handleSetupPacket: () => ({ status: 'ack' }),
    handleDataOut: () => ({ status: 'ack' }),
    handleDataIn: () => ({ status: 'nak' }),
    onReset: () => {},
  };
  return { clock, engine, events, regs, device, dpram };
}

describe('UsbHostEngine', () => {
  it('장치가 없으면 timeout만 알리고 완료 알람을 예약하지 않는다', () => {
    const { clock, engine, events, regs } = createEngine();
    regs.sieCtrl = SIE_CTRL_SEND_SETUP;
    engine.start();
    clock.advance(TRANSACTION_US * 2);
    expect(events).toEqual(['timeout']);
  });

  it('전송 종류 비트가 없으면 아무것도 알리지 않는다', () => {
    const { engine, events, device } = createEngine();
    engine.device = device;
    engine.start();
    expect(events).toEqual([]);
  });

  it('SETUP은 started와 ack를 알리고 트랜잭션 시간이 지나야 completed를 알린다', () => {
    const { clock, engine, events, regs, device } = createEngine();
    engine.device = device;
    regs.sieCtrl = SIE_CTRL_SEND_SETUP;
    engine.start();
    expect(events).toEqual(['started', 'ack']);
    clock.advance(TRANSACTION_US - 1);
    expect(events).toEqual(['started', 'ack']);
    clock.advance(1);
    expect(events).toEqual(['started', 'ack', 'completed']);
  });

  it('stop은 완료 알람을 취소하고 stopped만 알린다', () => {
    const { clock, engine, events, regs, device } = createEngine();
    engine.device = device;
    regs.sieCtrl = SIE_CTRL_SEND_SETUP;
    engine.start();
    events.length = 0;
    engine.stop();
    clock.advance(TRANSACTION_US * 2);
    expect(events).toEqual(['stopped']);
  });

  it('IN이 NAK이면 buffer 알림 없이 nak만 알린다', () => {
    const { clock, engine, events, regs, device } = createEngine();
    engine.device = device;
    regs.sieCtrl = SIE_CTRL_RECEIVE_DATA;
    engine.start();
    clock.advance(TRANSACTION_US);
    expect(events).toEqual(['started', 'nak', 'completed']);
  });

  it('SOF를 켜면 1ms마다 프레임 번호를 올리고 sof를 알리며 reset은 예약을 취소한다', () => {
    const { clock, engine, events } = createEngine();
    engine.setSofEnabled(true);
    clock.advance(1000);
    expect(engine.sofFrame).toBe(1);
    expect(events).toEqual(['sof']);
    engine.reset();
    clock.advance(5000);
    expect(engine.sofFrame).toBe(0);
    expect(events).toEqual(['sof']);
  });

  it('reset은 붙은 장치를 떼지 않는다', () => {
    const { engine, device } = createEngine();
    engine.device = device;
    engine.reset();
    expect(engine.device).toBe(device);
  });
});
