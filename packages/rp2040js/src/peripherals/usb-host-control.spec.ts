// 호스트 모드의 제어 레지스터와 컨트롤 IN 데이터 경로를 RP2040 버스로 확인한다: ADDR_ENDP 예약 비트, SIE_CTRL의 SC 비트, 여러 패킷으로 나눠 받는 컨트롤 IN.
// 근거: 데이터시트 표 419·420, 표 424, §4.1.2.7.
// 경계: SETUP·IN·OUT·SOF·인터럽트 엔드포인트 폴링 같은 트랜잭션은 usb-host.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  USBCTRL_REGS,
  MAIN_CTRL,
  SIE_CTRL,
  nakDevice,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  MAIN_CTRL_CONTROLLER_EN,
  MAIN_CTRL_HOST_NDEVICE,
} from '../../test-utils/usb-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { USBDevice } from '../usb/usb-device.js';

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
