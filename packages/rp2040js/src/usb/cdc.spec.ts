import { describe, expect, it, vi } from 'vitest';
import { RPUSBController } from '../peripherals/usb.js';
import { extractEndpointNumbers, USBCDC } from './cdc.js';

// 디스크립터 바이트를 디스크립터 단위로 한 줄씩 묶으려고 배열 spread를 쓴다.
/* oxlint-disable unicorn/no-useless-spread */

describe('extractEndpointNumbers', () => {
  it('should not die if the descriptors are invalid', () => {
    expect(extractEndpointNumbers([0])).toEqual({
      in: -1,
      out: -1,
      controlInterface: -1,
    });

    expect(extractEndpointNumbers([9])).toEqual({
      in: -1,
      out: -1,
      controlInterface: -1,
    });
  });

  it('should extract the endpoint numbers from Pi Pico SDK descriptors', () => {
    const sdkCDCDescriptors = [
      ...[9, 2, 84, 0, 3, 1, 0, 128, 125],
      ...[8, 11, 0, 2, 2, 2, 0, 0],
      ...[9, 4, 0, 0, 1, 2, 2, 0, 4],
      ...[5, 36, 0, 32, 1],
      ...[5, 36, 1, 0, 1],
      ...[4, 36, 2, 2],
      ...[5, 36, 6, 0, 1],
      ...[7, 5, 129, 3, 8, 0, 16],
      ...[9, 4, 1, 0, 2, 10, 0, 0, 0],
      ...[7, 5, 2, 2, 64, 0, 0],
      ...[7, 5, 130, 2, 64, 0, 0],
      ...[9, 4, 2, 0, 0, 255, 0, 1, 5],
    ];
    expect(extractEndpointNumbers(sdkCDCDescriptors)).toEqual({
      in: 2,
      out: 2,
      controlInterface: 0,
    });
  });

  it('should extract the endpoint numbers from MicroPython descriptors', () => {
    const micropythonDescriptors = [
      ...[9, 2, 75, 0, 2, 1, 0, 128, 125], // Configuration descriptor
      ...[8, 11, 0, 2, 2, 2, 0, 0],
      ...[9, 4, 0, 0, 1, 2, 2, 0, 4], // Interface descriptor
      ...[5, 36, 0, 32, 1],
      ...[5, 36, 1, 0, 1],
      ...[4, 36, 2, 2],
      ...[5, 36, 6, 0, 1],
      ...[7, 5, 129, 3, 8, 0, 16], // Endpoint (interrupt)
      ...[9, 4, 1, 0, 2, 10, 0, 0, 0], // interface (CDC-Data class)
      ...[7, 5, 2, 2, 64, 0, 0], // Endpoint (bulk)
      ...[7, 5, 130, 2, 64, 0, 0], // Endpoint (bulk)
    ];
    expect(extractEndpointNumbers(micropythonDescriptors)).toEqual({
      in: 2,
      out: 2,
      controlInterface: 0,
    });
  });

  it('should extract the endpoint numbers from CircuitPython descriptors', () => {
    const circuitPythonDescriptors = [
      ...[9, 2, 218, 0, 6, 1, 0, 128, 50],
      ...[8, 11, 0, 2, 2, 2, 0, 0],
      ...[9, 4, 0, 0, 1, 2, 2, 0, 4],
      ...[5, 36, 0, 16, 1],
      ...[5, 36, 1, 1, 1],
      ...[4, 36, 2, 2],
      ...[5, 36, 6, 0, 1],
      ...[7, 5, 129, 3, 64, 0, 16],
      ...[9, 4, 1, 0, 2, 10, 0, 0, 5],
      ...[7, 5, 2, 2, 64, 0, 0],
      ...[7, 5, 130, 2, 64, 0, 0],
      ...[9, 4, 2, 0, 2, 8, 6, 80, 6],
      ...[7, 5, 131, 2, 64, 0, 0],
      ...[7, 5, 3, 2, 64, 0, 0],
      ...[9, 4, 3, 0, 2, 3, 0, 0, 7],
      ...[9, 33, 17, 1, 0, 1, 34, 195, 0],
      ...[7, 5, 132, 3, 64, 0, 8],
      ...[7, 5, 4, 3, 64, 0, 8],
      ...[9, 4, 4, 0, 0, 1, 1, 0, 11],
      ...[9, 36, 1, 0, 1, 9, 0, 1, 5],
      ...[9, 4, 5, 0, 2, 1, 3, 0, 10],
      ...[7, 36, 1, 0, 1, 37, 0],
      ...[6, 36, 2, 1, 1, 8],
      ...[6, 36, 2, 2, 2, 0],
      ...[9, 36, 3, 1, 3, 1, 2, 1, 9],
      ...[9, 36, 3, 2, 4, 1, 1, 1, 0],
      ...[7, 5, 5, 2, 64, 0, 0],
      ...[5, 37, 1, 1, 1],
      ...[7, 5, 133, 2, 64, 0, 0],
      ...[5, 37, 1, 1, 3],
    ];
    expect(extractEndpointNumbers(circuitPythonDescriptors)).toEqual({
      in: 2,
      out: 2,
      controlInterface: 0,
    });
  });

  it('should extract the endpoint numbers from Arduino Core descriptors', () => {
    const arduinoCoreDescriptors = [
      ...[9, 2, 75, 0, 2, 1, 0, 192, 250],
      ...[8, 11, 0, 2, 2, 2, 0, 0],
      ...[9, 4, 0, 0, 1, 2, 2, 1, 0], //     Interface
      ...[5, 36, 0, 16, 1],
      ...[5, 36, 1, 3, 1],
      ...[4, 36, 2, 6],
      ...[5, 36, 6, 0, 1],
      ...[7, 5, 130, 3, 64, 0, 16], // Endpoint
      ...[9, 4, 1, 0, 2, 10, 0, 0, 0], //  Interface
      ...[7, 5, 129, 2, 64, 0, 0], // Endpoint
      ...[7, 5, 1, 2, 64, 0, 0], // Endpoint
    ];
    expect(extractEndpointNumbers(arduinoCoreDescriptors)).toEqual({
      in: 1,
      out: 1,
      controlInterface: 0,
    });
  });

  // 호스트 OS는 첫 CDC를 첫 직렬 포트(ttyACM0 등)로 연다. R2P2 PicoRuby는 REPL을 첫 CDC에 낸다.
  it('CDC가 여러 개면 첫 CDC 데이터 인터페이스의 엔드포인트를 고른다', () => {
    expect(extractEndpointNumbers(picorubyDescriptors)).toEqual({
      in: 2,
      out: 2,
      controlInterface: 0,
    });
  });

  it('CDC 앞에 다른 인터페이스가 있으면 고른 CDC의 통신 인터페이스 번호를 돌려준다', () => {
    expect(extractEndpointNumbers(hidThenCDCDescriptors)).toEqual({
      in: 3,
      out: 3,
      controlInterface: 1,
    });
  });
});

/**
 * R2P2-FEMTORUBY 4.0.5(Pico)의 설정 디스크립터 앞부분: CDC 3개(인터페이스 0/1, 2/3, 4/5)와 HID 1개.
 * 에뮬레이터에서 열거해 덤프한 바이트다. 뒤의 HID 2개는 뺐다.
 */
const picorubyDescriptors = [
  ...[9, 2, 232, 0, 7, 1, 0, 160, 50],
  // CDC 0: 통신 인터페이스 0, 데이터 인터페이스 1(엔드포인트 2)
  ...[8, 11, 0, 2, 2, 2, 0, 0],
  ...[9, 4, 0, 0, 1, 2, 2, 0, 4],
  ...[5, 36, 0, 32, 1],
  ...[5, 36, 1, 0, 1],
  ...[4, 36, 2, 6],
  ...[5, 36, 6, 0, 1],
  ...[7, 5, 129, 3, 8, 0, 16],
  ...[9, 4, 1, 0, 2, 10, 0, 0, 0],
  ...[7, 5, 2, 2, 64, 0, 0],
  ...[7, 5, 130, 2, 64, 0, 0],
  // CDC 1: 통신 인터페이스 2, 데이터 인터페이스 3(엔드포인트 4)
  ...[8, 11, 2, 2, 2, 2, 0, 0],
  ...[9, 4, 2, 0, 1, 2, 2, 0, 5],
  ...[5, 36, 0, 32, 1],
  ...[5, 36, 1, 0, 3],
  ...[4, 36, 2, 6],
  ...[5, 36, 6, 2, 3],
  ...[7, 5, 131, 3, 8, 0, 16],
  ...[9, 4, 3, 0, 2, 10, 0, 0, 0],
  ...[7, 5, 4, 2, 64, 0, 0],
  ...[7, 5, 132, 2, 64, 0, 0],
  // CDC 2: 통신 인터페이스 4, 데이터 인터페이스 5(엔드포인트 6)
  ...[8, 11, 4, 2, 2, 2, 0, 0],
  ...[9, 4, 4, 0, 1, 2, 2, 0, 6],
  ...[5, 36, 0, 32, 1],
  ...[5, 36, 1, 0, 5],
  ...[4, 36, 2, 6],
  ...[5, 36, 6, 4, 5],
  ...[7, 5, 133, 3, 8, 0, 16],
  ...[9, 4, 5, 0, 2, 10, 0, 0, 0],
  ...[7, 5, 6, 2, 64, 0, 0],
  ...[7, 5, 134, 2, 64, 0, 0],
  // HID 인터페이스 6
  ...[9, 4, 6, 0, 1, 3, 1, 1, 7],
  ...[9, 33, 17, 1, 0, 1, 34, 65, 0],
  ...[7, 5, 135, 3, 16, 0, 10],
];

/** HID(인터페이스 0) 뒤에 CDC(통신 1, 데이터 2, 엔드포인트 3)가 오는 합성 디스크립터. */
const hidThenCDCDescriptors = [
  ...[9, 2, 100, 0, 3, 1, 0, 128, 50],
  ...[9, 4, 0, 0, 1, 3, 1, 1, 0],
  ...[9, 33, 17, 1, 0, 1, 34, 65, 0],
  ...[7, 5, 129, 3, 16, 0, 10],
  ...[8, 11, 1, 2, 2, 2, 0, 0],
  ...[9, 4, 1, 0, 1, 2, 2, 0, 0],
  ...[5, 36, 0, 32, 1],
  ...[5, 36, 1, 0, 2],
  ...[4, 36, 2, 2],
  ...[5, 36, 6, 1, 2],
  ...[7, 5, 130, 3, 8, 0, 16],
  ...[9, 4, 2, 0, 2, 10, 0, 0, 0],
  ...[7, 5, 3, 2, 64, 0, 0],
  ...[7, 5, 131, 2, 64, 0, 0],
];

const micropythonDescriptors = [
  ...[9, 2, 75, 0, 2, 1, 0, 128, 125], // Configuration descriptor
  ...[8, 11, 0, 2, 2, 2, 0, 0],
  ...[9, 4, 0, 0, 1, 2, 2, 0, 4], // Interface descriptor
  ...[5, 36, 0, 32, 1],
  ...[5, 36, 1, 0, 1],
  ...[4, 36, 2, 2],
  ...[5, 36, 6, 0, 1],
  ...[7, 5, 129, 3, 8, 0, 16], // Endpoint (interrupt)
  ...[9, 4, 1, 0, 2, 10, 0, 0, 0], // interface (CDC-Data class)
  ...[7, 5, 2, 2, 64, 0, 0], // Endpoint (bulk OUT 2)
  ...[7, 5, 130, 2, 64, 0, 0], // Endpoint (bulk IN 2)
];

/** 장치가 컨트롤 읽기의 상태 단계(길이 0 OUT)를 요청하고 호스트의 길이 0 패킷이 전달된 상황을 흉내 낸다. */
function finishStatusStage(usb: RPUSBController) {
  usb.onEndpointRead!(0, 0);
  usb.onEndpointReadDone!(0);
}

/** A USBCDC on a fake controller, enumerated with MicroPython's descriptors (OUT endpoint 2). */
function createEnumeratedCDC() {
  const reads: { endpoint: number; data: number[] }[] = [];
  const usb = {
    resetDevice() {},
    sendSetupPacket() {},
    endpointReadDone(endpoint: number, buffer: Uint8Array) {
      reads.push({ endpoint, data: Array.from(buffer) });
    },
  } as Partial<RPUSBController> as RPUSBController;
  const cdc = new USBCDC(usb);
  usb.onEndpointWrite!(0, new Uint8Array(0)); // ack -> host asks for the configuration
  usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
  finishStatusStage(usb);
  usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors));
  finishStatusStage(usb);
  reads.length = 0;
  return { cdc, usb, reads };
}

describe('USBCDC host', () => {
  it('should not answer an OUT transfer with an empty packet when it has no data', () => {
    const { usb, reads } = createEnumeratedCDC();
    usb.onEndpointRead!(2, 64);
    // A real host NAKs until it has data; an empty packet would make the device
    // re-arm at once and flood it with interrupts.
    expect(reads).toEqual([]);
  });

  it('should complete a pending OUT transfer as soon as data is sent', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    usb.onEndpointRead!(2, 64);
    cdc.sendSerialByte(0x41);
    expect(reads).toEqual([{ endpoint: 2, data: [0x41] }]);

    // Bytes sent while no transfer is armed wait for the next one.
    cdc.sendSerialByte(0x42);
    cdc.sendSerialByte(0x43);
    expect(reads).toHaveLength(1);
    usb.onEndpointRead!(2, 64);
    expect(reads[1]).toEqual({ endpoint: 2, data: [0x42, 0x43] });
  });

  it('should complete an OUT transfer at once when data is already queued', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    cdc.sendSerialByte(0x31);
    cdc.sendSerialByte(0x32);
    cdc.sendSerialByte(0x33);
    usb.onEndpointRead!(2, 2);
    expect(reads).toEqual([{ endpoint: 2, data: [0x31, 0x32] }]);
    usb.onEndpointRead!(2, 64);
    expect(reads[1]).toEqual({ endpoint: 2, data: [0x33] });
  });

  it('장치가 읽지 않는 동안 2000바이트를 보내도 순서대로 하나도 잃지 않고 전달한다', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    const sent = Array.from({ length: 2000 }, (_, i) => (i * 7 + 3) & 0xff);
    for (const byte of sent) {
      cdc.sendSerialByte(byte);
    }
    // 장치가 OUT 읽기를 걸 때마다 최대 64바이트를 받는다. 모두 비운 뒤에도 한 번 더 건다.
    for (let i = 0; i < Math.ceil(sent.length / 64) + 1; i++) {
      usb.onEndpointRead!(2, 64);
    }
    expect(reads.flatMap((read) => read.data)).toEqual(sent);
  });

  it('쌓인 데이터를 모두 읽은 뒤 다시 보내도 새로 보낸 순서대로 전달한다', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    for (let i = 0; i < 600; i++) {
      cdc.sendSerialByte(i & 0xff);
    }
    for (let i = 0; i < Math.ceil(600 / 64); i++) {
      usb.onEndpointRead!(2, 64);
    }
    reads.length = 0;

    cdc.sendSerialByte(0xa1);
    cdc.sendSerialByte(0xa2);
    usb.onEndpointRead!(2, 64);
    expect(reads).toEqual([{ endpoint: 2, data: [0xa1, 0xa2] }]);
  });

  it('should ignore reads on other endpoints', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    usb.onEndpointRead!(1, 64);
    cdc.sendSerialByte(0x41);
    expect(reads).toEqual([]);
  });
});

describe('USBCDC 컨트롤 읽기의 상태 단계', () => {
  /** 열거를 시작해 첫 설정 디스크립터 요청(9바이트)까지 보낸 호스트와 보낸 SETUP·읽기 완료 기록 */
  function startEnumeration() {
    const setups: number[][] = [];
    const reads: { endpoint: number; data: number[] }[] = [];
    const usb = {
      resetDevice() {},
      sendSetupPacket(packet: Uint8Array) {
        setups.push(Array.from(packet));
      },
      endpointReadDone(endpoint: number, buffer: Uint8Array) {
        reads.push({ endpoint, data: Array.from(buffer) });
      },
    } as Partial<RPUSBController> as RPUSBController;
    const cdc = new USBCDC(usb);
    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_ADDRESS 응답
    setups.length = 0;
    return { cdc, usb, setups, reads };
  }

  it('데이터 단계를 받아도 상태 단계가 끝나기 전에는 다음 SETUP을 보내지 않는다', () => {
    const { usb, setups } = startEnumeration();
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    expect(setups).toEqual([]);
  });

  it('장치가 상태 단계를 요청하면 길이 0 패킷으로 답하고 전달된 뒤에 다음 SETUP을 보낸다', () => {
    const { usb, setups, reads } = startEnumeration();
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    usb.onEndpointRead!(0, 0);
    expect(reads).toEqual([{ endpoint: 0, data: [] }]);
    // 길이 0 패킷이 전달되기 전에는 다음 컨트롤 전송이 섞이지 않게 SETUP을 보내지 않는다.
    expect(setups).toEqual([]);

    usb.onEndpointReadDone!(0);
    expect(setups).toHaveLength(1);
    expect(setups[0][1]).toBe(6); // GET_DESCRIPTOR(전체 길이)
  });

  it('장치가 데이터 단계가 끝나기 전에 상태 단계를 요청해도 데이터를 받은 뒤에 답한다', () => {
    const { usb, setups, reads } = startEnumeration();
    usb.onEndpointRead!(0, 0);
    expect(reads).toEqual([]);

    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    expect(reads).toEqual([{ endpoint: 0, data: [] }]);
    expect(setups).toEqual([]);
    usb.onEndpointReadDone!(0);
    expect(setups).toHaveLength(1);
  });

  it('다음 SETUP은 한 번만 보낸다', () => {
    const { usb, setups } = startEnumeration();
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    finishStatusStage(usb);
    usb.onEndpointReadDone!(0);
    expect(setups).toHaveLength(1);
  });

  it('다른 엔드포인트의 읽기 완료는 다음 SETUP을 보내지 않는다', () => {
    const { usb, setups } = startEnumeration();
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    usb.onEndpointRead!(0, 0);
    usb.onEndpointReadDone!(2);
    expect(setups).toEqual([]);
  });

  it('USB를 다시 켜면 이전 열거의 상태 단계 대기를 버린다', () => {
    const { usb, setups } = startEnumeration();
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    usb.onUSBEnabled!();
    usb.onEndpointReadDone!(0);
    expect(setups).toEqual([]);
  });

  it('USB를 다시 켜면 이전 열거의 상태 요청도 버려 새 열거의 데이터 단계 전에 길이 0 패킷을 보내지 않는다', () => {
    const { usb, reads } = startEnumeration();
    usb.onEndpointRead!(0, 0); // 데이터 단계 전에 상태 단계를 요청했다
    usb.onUSBEnabled!();
    usb.onEndpointWrite!(0, new Uint8Array(0)); // 새 열거의 SET_ADDRESS 응답
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    expect(reads).toEqual([]);
  });

  it('9바이트와 전체 디스크립터 두 단계가 각각 상태 단계를 끝낸 뒤에만 다음 SETUP을 보낸다', () => {
    const { usb, setups, reads } = startEnumeration();
    const requests = () => setups.map((setup) => setup[1]);

    // 첫 단계: 장치가 상태 단계를 데이터보다 먼저 요청한다.
    usb.onEndpointRead!(0, 0);
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    expect(reads).toHaveLength(1);
    expect(requests()).toEqual([]);
    usb.onEndpointReadDone!(0);
    expect(requests()).toEqual([6]); // GET_DESCRIPTOR(전체 길이)

    // 둘째 단계: 첫 단계의 상태 요청이 남아 있으면 길이 0 패킷이 바로 나간다.
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors));
    expect(reads).toHaveLength(1);
    expect(requests()).toEqual([6]); // SET_CONFIGURATION은 상태 단계가 끝난 뒤에 보낸다
    usb.onEndpointRead!(0, 0);
    expect(reads).toHaveLength(2);
    expect(requests()).toEqual([6]);
    usb.onEndpointReadDone!(0);
    expect(requests()).toEqual([6, 9]); // SET_CONFIGURATION
  });
});

describe('USBCDC 설정 디스크립터 길이', () => {
  // wTotalLength가 65(= 64 + 1)라 마지막 데이터 패킷이 1바이트다.
  const descriptors65 = [
    ...[9, 2, 65, 0, 2, 1, 0, 128, 125], // Configuration descriptor
    ...[9, 4, 0, 0, 1, 2, 2, 0, 4], // Interface descriptor (CDC 통신)
    ...[5, 36, 0, 32, 1],
    ...[5, 36, 1, 0, 1],
    ...[4, 36, 2, 2],
    ...[7, 5, 129, 3, 8, 0, 16], // Endpoint (interrupt)
    ...[9, 4, 1, 0, 2, 10, 0, 0, 0], // Interface descriptor (CDC 데이터)
    ...[7, 5, 2, 2, 64, 0, 0], // Endpoint (bulk OUT 2)
    ...[7, 5, 130, 2, 64, 0, 0], // Endpoint (bulk IN 2)
    ...[3, 48, 0], // 알 수 없는 디스크립터. 길이를 65바이트로 맞춘다.
  ];

  it('전체 길이가 65바이트인 장치 응답이 열거를 끝낸다', () => {
    expect(descriptors65).toHaveLength(65);
    const setups: number[][] = [];
    const usb = {
      resetDevice() {},
      sendSetupPacket(packet: Uint8Array) {
        setups.push(Array.from(packet));
      },
      endpointReadDone() {},
    } as Partial<RPUSBController> as RPUSBController;
    const cdc = new USBCDC(usb);
    const connected = vi.fn();
    cdc.onDeviceConnected = connected;
    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_ADDRESS 응답
    usb.onEndpointWrite!(0, new Uint8Array(descriptors65.slice(0, 9)));
    finishStatusStage(usb);
    setups.length = 0;

    // 전체 디스크립터는 64바이트와 1바이트 두 패킷으로 온다.
    usb.onEndpointWrite!(0, new Uint8Array(descriptors65.slice(0, 64)));
    usb.onEndpointWrite!(0, new Uint8Array(descriptors65.slice(64)));
    finishStatusStage(usb);
    expect(setups.map((setup) => setup[1])).toEqual([9]); // SET_CONFIGURATION

    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_CONFIGURATION 응답
    expect(connected).toHaveBeenCalledTimes(1);
  });
});

// 장치가 USB를 다시 켜면(칩 리셋 뒤 펌웨어 재시작) 호스트 모델이 처음부터 다시 열거해야 한다.
describe('USBCDC 재열거', () => {
  it('장치가 USB를 다시 켜면 설정 디스크립터를 다시 요청하고 연결 콜백을 다시 부른다', () => {
    const setups: number[][] = [];
    const { cdc, usb } = createEnumeratedCDC();
    usb.sendSetupPacket = (packet: Uint8Array) => {
      setups.push(Array.from(packet));
    };
    const connected = vi.fn();
    cdc.onDeviceConnected = connected;
    usb.onEndpointWrite!(0, new Uint8Array(0)); // 첫 열거의 SET_CONFIGURATION 응답
    expect(connected).toHaveBeenCalledTimes(1);

    usb.onUSBEnabled!();
    setups.length = 0;
    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_ADDRESS 응답
    // 설정 디스크립터 9바이트를 다시 요청한다(GET_DESCRIPTOR, wLength 9)
    expect(setups[0].slice(0, 2)).toEqual([0x80, 6]);
    expect(setups[0][6]).toBe(9);
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors.slice(0, 9)));
    finishStatusStage(usb);
    usb.onEndpointWrite!(0, new Uint8Array(micropythonDescriptors));
    finishStatusStage(usb);
    // 전체 디스크립터를 다시 받은 뒤에만 SET_CONFIGURATION을 한 번 보낸다(bRequest 9)
    expect(setups.map((setup) => setup[1])).toEqual([6, 6, 9]);
    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_CONFIGURATION 응답
    expect(connected).toHaveBeenCalledTimes(2);
  });

  it('USB를 다시 켜면 이전 열거의 OUT 대기와 IN 엔드포인트를 다시 열거할 때까지 쓰지 않는다', () => {
    const { cdc, usb, reads } = createEnumeratedCDC();
    const serial = vi.fn();
    cdc.onSerialData = serial;
    usb.onEndpointRead!(2, 64); // 보낼 데이터가 없어 대기한다
    usb.onUSBEnabled!();
    cdc.sendSerialByte(0x41);
    usb.onEndpointWrite!(2, new Uint8Array([0x42]));
    expect(reads).toEqual([]);
    expect(serial).not.toHaveBeenCalled();
  });
});

describe('USBCDC 제어 신호', () => {
  /** 디스크립터 전체 길이를 헤더에 맞춰 열거하고 SET_CONFIGURATION 응답까지 보낸 뒤 셋업 패킷을 돌려준다. */
  function enumerate(descriptors: number[]) {
    const setups: number[][] = [];
    const usb = {
      resetDevice() {},
      sendSetupPacket(packet: Uint8Array) {
        setups.push(Array.from(packet));
      },
      endpointReadDone() {},
    } as Partial<RPUSBController> as RPUSBController;
    const cdc = new USBCDC(usb);
    const header = [...descriptors.slice(0, 9)];
    header[2] = descriptors.length & 0xff;
    header[3] = descriptors.length >> 8;
    usb.onEndpointWrite!(0, new Uint8Array(0));
    usb.onEndpointWrite!(0, new Uint8Array(header));
    finishStatusStage(usb);
    usb.onEndpointWrite!(0, new Uint8Array([...header, ...descriptors.slice(9)]));
    finishStatusStage(usb);
    usb.onEndpointWrite!(0, new Uint8Array(0)); // SET_CONFIGURATION 응답
    return { cdc, usb, setups };
  }

  // USB CDC PSTN 1.2 §6.3.12: SET_CONTROL_LINE_STATE는 bmRequestType 0x21(클래스, 인터페이스)이고
  // wIndex는 통신 인터페이스 번호다.
  it('DTR·RTS를 고른 CDC의 통신 인터페이스로 보낸다', () => {
    const { setups } = enumerate(hidThenCDCDescriptors);
    const lineState = setups.at(-1)!;
    expect(lineState.slice(0, 2)).toEqual([0x21, 0x22]);
    expect(lineState[2]).toBe(0x03); // DTR | RTS
    expect(lineState[4]).toBe(1); // wIndex 하위 바이트
  });

  it('CDC가 여러 개면 첫 CDC의 bulk 엔드포인트로 데이터를 주고받는다', () => {
    const { cdc, usb } = enumerate(picorubyDescriptors);
    const received: number[] = [];
    cdc.onSerialData = (buffer) => received.push(...buffer);
    usb.onEndpointWrite!(6, new Uint8Array([0x58]));
    usb.onEndpointWrite!(2, new Uint8Array([0x41]));
    expect(received).toEqual([0x41]);
  });
});
