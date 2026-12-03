// 장치 모드의 엔드포인트 버퍼 동작을 RP2040 버스로 확인한다: DPRAM에 쓴 버퍼 제어 레지스터가 전송을 시작하는 경로와 BUFF_STATUS·SIE_STATUS·INTR 변화.
// 근거: 데이터시트 §4.1.2.7, §4.1.2.8.
// 경계: DPRAM 배열만으로 보는 엔드포인트 규칙은 usb-device-endpoint.spec.ts, 공통 레지스터는 usb.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  USBCTRL_REGS,
  SIE_CTRL,
  SIE_STATUS,
  BUFF_STATUS,
  INTR,
} from '../../test-utils/usb-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const BUFF_CPU_SHOULD_HANDLE = USBCTRL_REGS + 0x5c;

// 장치 모드의 엔드포인트 버퍼 동작(§4.1.2.7, §4.1.2.8). DPRAM에 쓴 버퍼 제어 레지스터가 전송을 시작한다.
describe('RPUSBController: 장치 모드 엔드포인트 버퍼', () => {
  const DPRAM = 0x50100000;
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

  it('엔드포인트 15 OUT 버퍼가 끝나면 BUFF_STATUS의 비트 31을 부호 없이 읽는다', () => {
    const dev = device();
    configure(dev, 15, true);
    dev.dpramWrite(bufferControl(15, true), BUF_AVAILABLE | 8);
    dev.rp2040.usbCtrl.endpointReadDone(15, new Uint8Array([1]));
    dev.clock.advance(10);
    expect(dev.buffStatus()).toBe(0x80000000);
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
