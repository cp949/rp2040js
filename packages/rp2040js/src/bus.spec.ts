/**
 * 메모리 맵 주소 창별 8·16·32비트 읽기·쓰기를 `RP2040.readUintN`·`writeUintN`으로 검사한다.
 * Vitest의 Node 환경에서 칩 모델만 만들고 CPU는 실행하지 않는다.
 * 하드웨어와 다르게 둔 동작도 현재 계약으로 고정한다.
 * 주소는 데이터시트의 값을 리터럴로 쓴다. `bus.ts`의 주소 상수가 바뀌면 테스트가 실패하게 한다.
 * 주소 창 표와 폭 정책은 `docs/design/02-bus.md`에 있다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORD,
  VALUE32,
  VALUE16,
  VALUE8,
  createRP2040,
  busWarnings,
  RecordingPeripheral,
  injectPeripheral,
  xipMirrorWriteWarning,
  narrowWriteWarning,
} from '../test-utils/bus-test-utils.js';
import { RP2040 } from './rp2040.js';
import { opcodeSTR, opcodeSTRB, opcodeSTRH } from './utils/assembler.js';

// 원자적 갱신(peripheral.ts)이 console.warn으로 남기는 경고를 기록한다.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 쓰기 결과의 종류.
 * - `store`: 쓴 바이트만 바뀐다.
 * - `replicate`: 좁은 값을 32비트로 복제해 워드 전체를 쓴다.
 * - `ignore`: 워드가 바뀌지 않는다.
 * - `wordOnly`: 32비트 쓰기만 워드를 바꾸고 8·16비트 쓰기는 경고 후 무시한다.
 */
type WriteKind = 'store' | 'replicate' | 'ignore' | 'wordOnly';

/** 쓰기 종류별로 32비트, 16비트(+2), 8비트(+1) 쓰기의 테스트 제목 */
const WRITE_LABELS: Record<WriteKind, [string, string, string]> = {
  store: ['쓴 바이트만 바꾼다', '쓴 바이트만 바꾼다', '쓴 바이트만 바꾼다'],
  replicate: [
    '값을 32비트로 복제해 워드 전체를 쓴다',
    '값을 32비트로 복제해 워드 전체를 쓴다',
    '값을 32비트로 복제해 워드 전체를 쓴다',
  ],
  ignore: ['워드를 바꾸지 않는다', '워드를 바꾸지 않는다', '워드를 바꾸지 않는다'],
  wordOnly: ['워드를 바꾼다', '무시된다', '무시된다'],
};

/** 쓰기 종류별로 32비트, 16비트(+2), 8비트(+1) 쓰기 뒤의 워드 */
const WRITE_RESULTS: Record<WriteKind, [number, number, number]> = {
  store: [VALUE32, 0x1a2b2211, 0x34333c11],
  replicate: [VALUE32, 0x1a2b1a2b, 0x3c3c3c3c],
  ignore: [WORD, WORD, WORD],
  wordOnly: [VALUE32, WORD, WORD],
};

/** 정렬 접근 표의 행. 정렬한 워드 하나를 여러 폭으로 읽고 쓴다. */
interface WindowCase {
  /** 주소 창 이름 */
  name: string;

  /** 워드 주소 */
  address: number;

  /** 워드에 `WORD`를 넣는 준비 함수 */
  fill(rp2040: RP2040): void;

  /** 저장소의 워드 값. 저장소가 없는 창은 버스로 읽은 값 */
  peek(rp2040: RP2040): number;

  /** 쓰기 결과의 종류 */
  write: WriteKind;

  /** 쓰기마다 XIP 미러 쓰기 경고를 남기는지 여부 */
  writeWarning: boolean;

  /** 32비트 쓰기가 저장하는 비트. 예약 비트가 있는 레지스터는 마스크 밖 비트를 0으로 읽는다. 기본은 전체 */
  storedBits?: number;

  /** `fill` 뒤 워드를 읽은 값. 기본은 `WORD`. `fill`이 버스로 쓰는 예약 비트 있는 레지스터는 마스크한 값이다 */
  filledWord?: number;
}

/** 버스로 값을 넣고 읽는 창의 `fill`·`peek` */
const viaBus = (address: number) => ({
  fill: (rp2040: RP2040) => rp2040.writeUint32(address, WORD),
  peek: (rp2040: RP2040) => rp2040.readUint32(address),
});

/** flash 배열의 0x100 워드를 쓰는 창의 `fill`·`peek` */
const flashWord = {
  fill: (rp2040: RP2040) => rp2040.flashView.setUint32(0x100, WORD, true),
  peek: (rp2040: RP2040) => rp2040.flashView.getUint32(0x100, true),
};

const windowCases: WindowCase[] = [
  {
    name: '부트 ROM',
    address: 0x100,
    fill: (rp2040) => {
      const rom = new Uint32Array(0x41);
      rom[0x40] = WORD;
      rp2040.loadBootrom(rom);
    },
    peek: (rp2040) => rp2040.bootrom[0x40],
    write: 'ignore',
    writeWarning: false,
  },
  { name: 'flash XIP', address: 0x10000100, ...flashWord, write: 'ignore', writeWarning: false },
  {
    name: 'XIP_NOALLOC 미러',
    address: 0x11000100,
    ...flashWord,
    write: 'ignore',
    writeWarning: true,
  },
  {
    name: 'XIP_NOCACHE 미러',
    address: 0x12000100,
    ...flashWord,
    write: 'ignore',
    writeWarning: true,
  },
  {
    name: 'XIP_NOCACHE_NOALLOC 미러',
    address: 0x13000100,
    ...flashWord,
    write: 'ignore',
    writeWarning: true,
  },
  {
    name: 'SRAM',
    address: 0x20000100,
    fill: (rp2040) => rp2040.sramView.setUint32(0x100, WORD, true),
    peek: (rp2040) => rp2040.sramView.getUint32(0x100, true),
    write: 'store',
    writeWarning: false,
  },
  {
    // 뱅크 1의 워드 1은 시스템 워드 5(sram 오프셋 0x14)다
    name: 'SRAM 비스트라이프 미러',
    address: 0x21010004,
    fill: (rp2040) => rp2040.sramView.setUint32(0x14, WORD, true),
    peek: (rp2040) => rp2040.sramView.getUint32(0x14, true),
    write: 'store',
    writeWarning: false,
  },
  {
    name: 'USB DPRAM',
    address: 0x50100100,
    fill: (rp2040) => rp2040.usbDPRAMView.setUint32(0x100, WORD, true),
    peek: (rp2040) => rp2040.usbDPRAMView.getUint32(0x100, true),
    write: 'store',
    writeWarning: false,
  },
  {
    // GPIO_OUT은 비트 31:30을 버린다. 이 표의 값은 그 비트가 모두 0이다.
    name: 'SIO GPIO_OUT',
    address: 0xd0000010,
    fill: (rp2040) => (rp2040.sio.gpioValue = WORD),
    peek: (rp2040) => rp2040.sio.gpioValue,
    write: 'wordOnly',
    writeWarning: false,
  },
  {
    name: 'PPB VTOR',
    address: 0xe000ed08,
    fill: (rp2040) => (rp2040.core.VTOR = WORD),
    peek: (rp2040) => rp2040.core.VTOR,
    write: 'wordOnly',
    writeWarning: false,
    // 표 107: TBLOFF[31:8]만 저장한다.
    storedBits: 0xffffff00,
  },
  {
    name: 'APB 주변장치 WATCHDOG SCRATCH0',
    address: 0x4005800c,
    ...viaBus(0x4005800c),
    write: 'replicate',
    writeWarning: false,
  },
  {
    name: 'AHB 주변장치 DMA CH0_READ_ADDR',
    address: 0x50000000,
    ...viaBus(0x50000000),
    write: 'replicate',
    writeWarning: false,
  },
  {
    name: 'SSI BAUDR',
    address: 0x18000014,
    ...viaBus(0x18000014),
    write: 'replicate',
    writeWarning: false,
    // 표 608: SCKDV[15:0]만 저장한다.
    storedBits: 0xffff,
    filledWord: 0x2211,
  },
  {
    name: '주입한 주변장치',
    address: 0x10100,
    fill: (rp2040) => (injectPeripheral(rp2040).value = WORD),
    peek: (rp2040) => (rp2040.peripherals[0x10] as RecordingPeripheral).value,
    write: 'replicate',
    writeWarning: false,
  },
];

// 창마다 정렬한 워드를 32·16·8비트로 읽고 쓴다.
// 16·8비트 읽기는 모든 창에서 워드의 해당 바이트를 돌려준다.
describe('주소 창별 정렬 접근', () => {
  describe.each(windowCases)('$name', (windowCase) => {
    const { address, fill, peek, write, writeWarning, storedBits = 0xffffffff } = windowCase;
    const filledWord = windowCase.filledWord ?? WORD;
    const [rawAfter32, rawAfter16, rawAfter8] = WRITE_RESULTS[write];
    const after32 = (rawAfter32 & storedBits) >>> 0;
    // 복제 쓰기는 16·8비트도 버스가 32비트 쓰기로 바꿔 보내므로 같은 마스크를 받는다. 나머지는 쓰기를 무시한다.
    const narrowBits = write === 'replicate' ? storedBits : 0xffffffff;
    const after16 = (rawAfter16 & narrowBits) >>> 0;
    const after8 = (rawAfter8 & narrowBits) >>> 0;
    const [label32, label16, label8] = WRITE_LABELS[write];

    function prepare() {
      const rp2040 = createRP2040();
      fill(rp2040);
      return rp2040;
    }

    it('32·16·8비트 읽기가 워드와 그 하프워드·바이트를 돌려준다', () => {
      const rp2040 = prepare();
      expect(rp2040.readUint32(address)).toEqual(filledWord);
      expect(rp2040.readUint16(address)).toEqual(filledWord & 0xffff);
      expect(rp2040.readUint16(address + 2)).toEqual(filledWord >>> 16);
      expect([0, 1, 2, 3].map((i) => rp2040.readUint8(address + i))).toEqual([
        filledWord & 0xff,
        (filledWord >>> 8) & 0xff,
        (filledWord >>> 16) & 0xff,
        filledWord >>> 24,
      ]);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
      expect(console.warn).not.toHaveBeenCalled();
    });

    it(`32비트 쓰기는 ${label32}`, () => {
      const rp2040 = prepare();
      rp2040.writeUint32(address, VALUE32);
      expect(peek(rp2040)).toEqual(after32);
    });

    it(`+2 주소 16비트 쓰기는 ${label16}`, () => {
      const rp2040 = prepare();
      rp2040.writeUint16(address + 2, VALUE16);
      expect(peek(rp2040)).toEqual(after16);
    });

    it(`+1 주소 8비트 쓰기는 ${label8}`, () => {
      const rp2040 = prepare();
      rp2040.writeUint8(address + 1, VALUE8);
      expect(peek(rp2040)).toEqual(after8);
    });

    const warningLabel = writeWarning
      ? '정렬한 주소로 남는다'
      : write === 'wordOnly'
        ? '8·16비트 쓰기에만 남는다'
        : '없다';
    it(`쓰기 경고는 ${warningLabel}`, () => {
      const rp2040 = prepare();
      rp2040.writeUint32(address, VALUE32);
      rp2040.writeUint16(address + 2, VALUE16);
      rp2040.writeUint8(address + 1, VALUE8);
      const message = xipMirrorWriteWarning(address);
      if (writeWarning) {
        expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([message, message, message]);
      } else if (write === 'wordOnly') {
        expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([
          narrowWriteWarning(16, address + 2),
          narrowWriteWarning(8, address + 1),
        ]);
      } else {
        expect(rp2040.logger.warn).not.toHaveBeenCalled();
      }
      expect(console.warn).not.toHaveBeenCalled();
    });
  });

  it('USB DPRAM 32비트 쓰기는 offset과 값으로 컨트롤러에 알린다', () => {
    const rp2040 = createRP2040();
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint32(0x50100100, VALUE32);
    expect(updated.mock.calls).toEqual([[0x100, VALUE32]]);
  });

  describe('미매핑 주소 0x30000000', () => {
    const address = 0x30000000;

    it('읽기는 폭과 관계없이 모든 비트가 1이고 32비트 주소로 경고한다', () => {
      const rp2040 = createRP2040();
      expect(rp2040.readUint32(address)).toEqual(0xffffffff);
      expect(rp2040.readUint16(address + 2)).toEqual(0xffff);
      expect(rp2040.readUint8(address + 3)).toEqual(0xff);
      const message = 'Read from invalid memory address: 30000000';
      expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([
        ['RP2040', message],
        ['RP2040', message],
        ['RP2040', message],
      ]);
    });

    it('32비트 쓰기는 쓰기 경고만 남긴다', () => {
      const rp2040 = createRP2040();
      rp2040.writeUint32(address, VALUE32);
      expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([
        ['RP2040', 'Write to undefined address: 30000000'],
      ]);
    });

    it.each([
      ['16비트', (rp2040: RP2040) => rp2040.writeUint16(address + 2, VALUE16)],
      ['8비트', (rp2040: RP2040) => rp2040.writeUint8(address + 1, VALUE8)],
    ])('%s 쓰기는 정렬한 주소의 읽기 경고와 쓰기 경고를 남긴다', (_, write) => {
      const rp2040 = createRP2040();
      write(rp2040);
      expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([
        ['RP2040', 'Read from invalid memory address: 30000000'],
        ['RP2040', 'Write to undefined address: 30000000'],
      ]);
    });
  });
});

// 창의 마지막 워드는 그 창이 맡고, 창 앞뒤의 주소는 미매핑이다.
// 마지막 워드에 WORD를 쓴 뒤 읽은 값으로 창이 맡았는지 확인한다.
describe('주소 창 경계', () => {
  it.each([
    // ROM 쓰기는 효과가 없어 기본 ROM 값 0이 남는다
    { name: '부트 ROM', last: 0x00003ffc, next: 0x00004000, lastRead: 0 },
    { name: 'SRAM', last: 0x20041ffc, next: 0x20042000, lastRead: WORD },
    // 뱅크 3의 마지막 워드는 sram 오프셋 0x3fffc다
    { name: 'SRAM 비스트라이프 미러', last: 0x2103fffc, next: 0x21040000, lastRead: WORD },
    { name: 'USB DPRAM', last: 0x50100ffc, next: 0x50101000, lastRead: WORD },
    // SIO·PPB 마지막 워드는 없는 레지스터다. 각자 경고하고 모든 비트가 1인 값을 돌려준다.
    { name: 'SIO', last: 0xdffffffc, next: 0xe0000000, lastRead: 0xffffffff },
    { name: 'PPB', last: 0xe000effc, next: 0xe000f000, lastRead: 0xffffffff },
  ])('$name: 마지막 워드는 창이 맡고 다음 주소는 미매핑이다', ({ last, next, lastRead }) => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(last, WORD);
    expect(rp2040.readUint32(last)).toEqual(lastRead);
    expect(busWarnings(rp2040)).toEqual([]);
    vi.mocked(rp2040.logger.warn).mockClear();
    expect(rp2040.readUint32(next)).toEqual(0xffffffff);
    rp2040.writeUint32(next, 0);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', `Read from invalid memory address: ${next.toString(16)}`],
      ['RP2040', `Write to undefined address: ${next.toString(16)}`],
    ]);
  });

  it('flash 미러 전체: 마지막 워드는 미러가 맡고 다음 주소는 XIP_CTRL의 CTRL이다', () => {
    const rp2040 = createRP2040();
    // XIP 미러 쓰기는 무시되고 쓰기 경고를 남긴다. 지운 flash 값이 남는다.
    rp2040.writeUint32(0x13fffffc, WORD);
    expect(rp2040.readUint32(0x13fffffc)).toEqual(0xffffffff);
    expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(0x13fffffc)]);
    vi.mocked(rp2040.logger.warn).mockClear();
    // CTRL 리셋값은 EN·ERR_BADWRITE다(표 156)
    expect(rp2040.readUint32(0x14000000)).toEqual(0x3);
    expect(busWarnings(rp2040)).toEqual([]);
  });

  it.each([
    { name: 'flash 앞', address: 0x0ffffffc },
    { name: 'SRAM 비스트라이프 미러 앞', address: 0x20fffffc },
    { name: 'USB DPRAM 앞', address: 0x500ffffc },
    { name: 'SIO 앞', address: 0xcffffffc },
    { name: 'PPB 앞', address: 0xe000dffc },
    { name: 'APB 맵의 빈 슬롯', address: 0x40068000 },
  ])('$name 주소는 미매핑이다', ({ address }) => {
    const rp2040 = createRP2040();
    expect(rp2040.readUint32(address)).toEqual(0xffffffff);
    rp2040.writeUint32(address, 0);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', `Read from invalid memory address: ${address.toString(16)}`],
      ['RP2040', `Write to undefined address: ${address.toString(16)}`],
    ]);
  });

  // 하드웨어에 슬레이브가 있지만 모델이 없는 16KB 창이다(§2.2.2.9)
  it('XIP_AUX 창은 경고만 남기고 busFaults를 올리지 않으며 창 다음 주소는 미매핑 폴트다', () => {
    const rp2040 = createRP2040();
    expect(rp2040.readUint32(0x50403ffc)).toEqual(0xffffffff);
    rp2040.writeUint32(0x50400000, 0);
    expect(rp2040.busFaults).toEqual(0);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', 'Read from invalid memory address: 50403ffc'],
      ['RP2040', 'Write to undefined address: 50400000'],
    ]);
    rp2040.readUint32(0x50404000);
    expect(rp2040.busFaults).toEqual(1);
  });

  it('SRAM 비스트라이프 미러 마지막 워드는 sram 오프셋 0x3fffc다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x2103fffc, WORD);
    expect(rp2040.sramView.getUint32(0x3fffc, true)).toEqual(WORD);
  });

  it('SIO·PPB의 없는 마지막 워드는 각 주변장치가 경고한다', () => {
    const rp2040 = createRP2040();
    rp2040.readUint32(0xdffffffc);
    rp2040.readUint32(0xe000effc);
    expect(vi.mocked(rp2040.logger.warn).mock.calls).toEqual([
      ['SIO', 'Read from invalid SIO address: ffffffc'],
      ['PPB', 'Unimplemented peripheral read from 0xffc'],
    ]);
  });
});

// 32비트 비정렬 접근은 오류 로그를 남기고 주소를 4바이트 경계로 내림 정렬해 창에 넘긴다.
// 하드웨어는 비정렬 워드 접근에서 HardFault를 낸다(데이터시트 §2.4.8 표 110 CCR.UNALIGN_TRP).
describe('32비트 비정렬 접근', () => {
  // base 워드에 WORD, base+4 워드에 0x55를 넣는다
  function fillPair(view: DataView, base: number) {
    view.setUint32(base, WORD, true);
    view.setUint32(base + 4, 0x55, true);
  }

  // 비정렬 접근 오류 로그
  function alignmentError(access: 'read from' | 'write to', address: number) {
    return ['RP2040', `${access} address ${address.toString(16)}, which is not 32 bit aligned`];
  }

  it.each([
    {
      name: 'flash XIP',
      address: 0x10000101,
      fill: (rp2040: RP2040) => fillPair(rp2040.flashView, 0x100),
    },
    {
      name: 'XIP 미러',
      address: 0x11000103,
      fill: (rp2040: RP2040) => fillPair(rp2040.flashView, 0x100),
    },
    {
      name: 'SRAM',
      address: 0x20000102,
      fill: (rp2040: RP2040) => fillPair(rp2040.sramView, 0x100),
    },
    {
      // 0x21010005는 sram 오프셋 0x15다. 내림 정렬하면 sram 오프셋 0x14다.
      name: 'SRAM 비스트라이프 미러',
      address: 0x21010005,
      fill: (rp2040: RP2040) => fillPair(rp2040.sramView, 0x14),
    },
    {
      name: 'USB DPRAM',
      address: 0x50100101,
      fill: (rp2040: RP2040) => fillPair(rp2040.usbDPRAMView, 0x100),
    },
    {
      name: '부트 ROM',
      address: 0x101,
      fill: (rp2040: RP2040) => {
        const rom = new Uint32Array(0x42);
        rom[0x40] = WORD;
        rom[0x41] = 0x55;
        rp2040.loadBootrom(rom);
      },
    },
  ])('$name 읽기는 내림 정렬한 워드를 돌려준다', ({ address, fill }) => {
    const rp2040 = createRP2040();
    fill(rp2040);
    expect(rp2040.readUint32(address)).toEqual(WORD);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('read from', address),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'SRAM', address: 0x20000103, view: (rp2040: RP2040) => rp2040.sramView },
    { name: 'USB DPRAM', address: 0x50100102, view: (rp2040: RP2040) => rp2040.usbDPRAMView },
  ])('$name 쓰기는 내림 정렬한 워드에 쓴다', ({ address, view }) => {
    const rp2040 = createRP2040();
    fillPair(view(rp2040), 0x100);
    rp2040.writeUint32(address, VALUE32);
    expect(view(rp2040).getUint32(0x100, true)).toEqual(VALUE32);
    expect(view(rp2040).getUint32(0x104, true)).toEqual(0x55);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', address),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  // 0x10 창 쓰기는 flash를 바꾸지 않는다. 비정렬 오류 로그와 그 폴트 1회만 남고 창 쓰기 경고는 없다.
  it('flash XIP 쓰기는 정렬 오류 로그만 남기고 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    fillPair(rp2040.flashView, 0x100);
    rp2040.writeUint32(0x10000101, VALUE32);
    expect(rp2040.flashView.getUint32(0x100, true)).toEqual(WORD);
    expect(rp2040.flashView.getUint32(0x104, true)).toEqual(0x55);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0x10000101),
    ]);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    expect(rp2040.busFaults).toBe(1);
  });

  it('flash 끝 3바이트 안의 읽기는 마지막 워드를 읽고 쓰기는 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    fillPair(rp2040.flashView, 0xfffff8);
    expect(rp2040.readUint32(0x10fffffd)).toEqual(0x55);
    rp2040.writeUint32(0x10fffffd, VALUE32);
    expect(rp2040.flashView.getUint32(0xfffff8, true)).toEqual(WORD);
    expect(rp2040.flashView.getUint32(0xfffffc, true)).toEqual(0x55);
    expect(busWarnings(rp2040)).toEqual([]);
  });

  it.each([
    {
      name: 'SRAM',
      address: 0x20041ffd,
      view: (rp2040: RP2040) => rp2040.sramView,
      base: 0x41ff8,
      notified: false,
    },
    {
      name: 'USB DPRAM',
      address: 0x50100ffd,
      view: (rp2040: RP2040) => rp2040.usbDPRAMView,
      base: 0xff8,
      notified: true,
    },
  ])(
    '$name 끝 3바이트 안의 읽기·쓰기는 마지막 워드에 접근한다',
    ({ address, view, base, notified }) => {
      const rp2040 = createRP2040();
      fillPair(view(rp2040), base);
      const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
      expect(rp2040.readUint32(address)).toEqual(0x55);
      rp2040.writeUint32(address, VALUE32);
      expect(view(rp2040).getUint32(base, true)).toEqual(WORD);
      expect(view(rp2040).getUint32(base + 4, true)).toEqual(VALUE32);
      expect(updated.mock.calls).toEqual(notified ? [[0xffc, VALUE32]] : []);
      expect(busWarnings(rp2040)).toEqual([]);
    },
  );

  it('주변장치 읽기·쓰기는 정렬한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint32(0x10101);
    rp2040.writeUint32(0x10102, VALUE32);
    expect(peripheral.reads).toEqual([0x100]);
    expect(peripheral.writes).toEqual([[0x100, VALUE32]]);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('read from', 0x10101),
      alignmentError('write to', 0x10102),
    ]);
  });

  it('USB DPRAM 쓰기는 정렬한 offset으로 컨트롤러에 알린다', () => {
    const rp2040 = createRP2040();
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint32(0x50100101, VALUE32);
    expect(updated.mock.calls).toEqual([[0x100, VALUE32]]);
  });

  it('SIO·PPB 읽기·쓰기는 정렬한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const sioRead = vi.spyOn(rp2040.sio, 'readUint32');
    const sioWrite = vi.spyOn(rp2040.sio, 'writeUint32');
    const ppbRead = vi.spyOn(rp2040.ppb, 'readUint32');
    const ppbWrite = vi.spyOn(rp2040.ppb, 'writeUint32');
    rp2040.readUint32(0xd0000013);
    rp2040.writeUint32(0xd0000011, VALUE32);
    rp2040.readUint32(0xe000ed0b);
    rp2040.writeUint32(0xe000ed09, VALUE32);
    expect(sioRead.mock.calls).toEqual([[0x10]]);
    expect(sioWrite.mock.calls).toEqual([[0x10, VALUE32]]);
    expect(ppbRead.mock.calls).toEqual([[0xd08]]);
    expect(ppbWrite.mock.calls).toEqual([[0xd08, VALUE32]]);
  });

  it('XIP 미러 쓰기는 정렬 오류 로그와 정렬한 주소의 미러 쓰기 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0x11000101, VALUE32);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0x11000101),
    ]);
    expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(0x11000100)]);
  });

  it('부호 있는 비정렬 주소는 부호 없는 주소로 로그를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0xd0000011 | 0, WORD);
    expect(rp2040.readUint32(0xd0000013 | 0)).toEqual(WORD);
    expect(vi.mocked(rp2040.logger.error).mock.calls).toEqual([
      alignmentError('write to', 0xd0000011),
      alignmentError('read from', 0xd0000013),
    ]);
  });
});

// 16비트 홀수 주소. flash 0x10 창의 읽기와 SRAM의 읽기·쓰기는 DataView로 그 주소부터 접근한다.
// flash 쓰기는 워드를 읽고 바꿔 다시 쓴다.
// 다른 창의 읽기는 주소의 비트 1만 보고 하프워드를 고른다.
describe('16비트 홀수 주소 접근', () => {
  it.each([
    { name: 'flash XIP', address: 0x10000101, expected: 0x3322, hex: '0x3322' },
    { name: 'XIP 미러', address: 0x11000101, expected: 0x2211, hex: '0x2211' },
    { name: 'XIP 미러 +3', address: 0x11000103, expected: 0x3433, hex: '0x3433' },
  ])('$name 읽기는 $hex 값을 돌려준다', ({ address, expected }) => {
    const rp2040 = createRP2040();
    rp2040.flashView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint16(address)).toEqual(expected);
    expect(rp2040.logger.error).not.toHaveBeenCalled();
  });

  it('SRAM 읽기는 주소부터 2바이트를 읽는다', () => {
    const rp2040 = createRP2040();
    rp2040.sramView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint16(0x20000101)).toEqual(0x3322);
  });

  it('SRAM +1 쓰기는 주소부터 2바이트를 쓴다', () => {
    const rp2040 = createRP2040();
    rp2040.sramView.setUint32(0x100, WORD, true);
    rp2040.writeUint16(0x20000101, VALUE16);
    expect(rp2040.sramView.getUint32(0x100, true)).toEqual(0x341a2b11);
  });

  it('flash +1 쓰기는 flash를 바꾸지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.flashView.setUint32(0x100, WORD, true);
    rp2040.writeUint16(0x10000101, VALUE16);
    expect(rp2040.flashView.getUint32(0x100, true)).toEqual(WORD);
    expect(rp2040.busFaults).toBe(0);
  });

  it('SRAM +3 쓰기는 다음 워드의 첫 바이트까지 쓴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x20000103, VALUE16);
    expect(rp2040.sram[0x103]).toEqual(0x2b);
    expect(rp2040.sram[0x104]).toEqual(0x1a);
  });

  it('SRAM 마지막 바이트 쓰기는 바이트 둘로 나뉘고 넘친 바이트는 미매핑 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x20041fff, VALUE16);
    expect(rp2040.sram[0x41fff]).toEqual(0x2b);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', 'Read from invalid memory address: 20042000'],
      ['RP2040', 'Write to undefined address: 20042000'],
    ]);
  });

  // 마지막 바이트는 빠른 경로의 범위 검사에서 빠져 워드의 상위 하프워드를 돌려준다
  it.each([
    {
      name: 'flash',
      address: 0x10ffffff,
      view: (rp2040: RP2040) => rp2040.flashView,
      base: 0xfffffc,
    },
    { name: 'SRAM', address: 0x20041fff, view: (rp2040: RP2040) => rp2040.sramView, base: 0x41ffc },
  ])(
    '$name 마지막 바이트 읽기는 마지막 워드의 상위 하프워드를 돌려준다',
    ({ address, view, base }) => {
      const rp2040 = createRP2040();
      view(rp2040).setUint32(base, WORD, true);
      expect(rp2040.readUint16(address)).toEqual(0x3433);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
    },
  );

  it('flash 마지막 바이트 쓰기는 바이트 둘로 나뉘고 flash는 그대로이며 넘친 바이트만 XIP 미러 쓰기 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(0x10ffffff, VALUE16);
    expect(rp2040.flash[0xffffff]).toEqual(0xff);
    expect(rp2040.flash[0]).toEqual(0xff);
    expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(0x11000000)]);
  });

  it('USB DPRAM 마지막 바이트 쓰기는 바이트 둘로 나뉘고 넘친 바이트는 미매핑 경고를 남긴다', () => {
    const rp2040 = createRP2040();
    rp2040.usbDPRAMView.setUint32(0xffc, WORD, true);
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint16(0x50100fff, VALUE16);
    expect(rp2040.usbDPRAM[0xfff]).toEqual(0x2b);
    expect(updated.mock.calls).toEqual([[0xffc, 0x2b332211]]);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', 'Read from invalid memory address: 50101000'],
      ['RP2040', 'Write to undefined address: 50101000'],
    ]);
  });
});

// 좁은 접근의 부작용. 주변장치·SIO·DPRAM의 좁은 읽기와 주변장치·DPRAM의 좁은 쓰기는 32비트 접근으로 바뀐다.
// SIO·PPB의 좁은 쓰기는 레지스터에 닿지 않는다.
describe('좁은 접근의 부작용', () => {
  it('주변장치 8·16비트 읽기는 정렬한 offset으로 32비트를 읽는다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint8(0x10103);
    rp2040.readUint16(0x10102);
    expect(peripheral.reads).toEqual([0x100, 0x100]);
  });

  it('주변장치 원자적 별칭 읽기는 별칭 비트를 포함한 offset을 넘긴다', () => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    rp2040.readUint32(0x13100);
    expect(peripheral.reads).toEqual([0x3100]);
  });

  it.each([
    ['XOR', 0x11100, 1],
    ['SET', 0x12100, 2],
    ['CLR', 0x13100, 3],
  ])('주변장치 %s 별칭 8·16비트 쓰기는 별칭 종류를 유지한다', (_, address, atomicType) => {
    const rp2040 = createRP2040();
    const peripheral = injectPeripheral(rp2040);
    const atomic = vi.spyOn(peripheral, 'writeUint32Atomic');
    rp2040.writeUint8(address + 1, VALUE8);
    rp2040.writeUint16(address + 2, VALUE16);
    expect(atomic.mock.calls).toEqual([
      [0x100, 0x3c3c3c3c, atomicType],
      [0x100, 0x1a2b1a2b, atomicType],
    ]);
  });

  it('USB DPRAM 8·16비트 쓰기는 정렬한 offset과 바뀐 워드로 컨트롤러에 알린다', () => {
    const rp2040 = createRP2040();
    rp2040.usbDPRAMView.setUint32(0x100, WORD, true);
    const updated = vi.spyOn(rp2040.usbCtrl, 'DPRAMUpdated');
    rp2040.writeUint8(0x50100101, VALUE8);
    rp2040.writeUint16(0x50100102, VALUE16);
    expect(updated.mock.calls).toEqual([
      [0x100, 0x34333c11],
      [0x100, 0x1a2b3c11],
    ]);
  });

  // 데이터시트 §2.4.3.4: 0xd0000000~0xefffffff는 워드 접근만 지원한다.
  // 읽기-수정-쓰기는 SPINLOCK0를 읽어 잠금을 잡은 뒤 다시 써서 풀었다.
  it.each([
    [8, (rp2040: RP2040) => rp2040.writeUint8(0xd0000100, 0)],
    [16, (rp2040: RP2040) => rp2040.writeUint16(0xd0000100, 0)],
  ] as const)('SIO %i비트 쓰기는 SPINLOCK0를 읽거나 쓰지 않고 경고한다', (width, write) => {
    const rp2040 = createRP2040();
    expect(rp2040.readUint32(0xd0000100)).toEqual(1);
    const sioRead = vi.spyOn(rp2040.sio, 'readUint32');
    const sioWrite = vi.spyOn(rp2040.sio, 'writeUint32');
    write(rp2040);
    expect(sioRead).not.toHaveBeenCalled();
    expect(sioWrite).not.toHaveBeenCalled();
    expect(rp2040.sio.spinLock).toEqual(1);
    expect(busWarnings(rp2040)).toEqual([narrowWriteWarning(width, 0xd0000100)]);
  });

  // 데이터시트 §2.4.4.1·§2.4.5.1: 시스템 제어·NVIC 레지스터의 하프워드·바이트 접근은 Unpredictable이다.
  it('PPB 8·16비트 쓰기는 레지스터를 읽거나 쓰지 않고 경고한다', () => {
    const rp2040 = createRP2040();
    const ppbRead = vi.spyOn(rp2040.ppb, 'readUint32');
    const ppbWrite = vi.spyOn(rp2040.ppb, 'writeUint32');
    rp2040.writeUint8(0xe000ed09, VALUE8);
    rp2040.writeUint16(0xe000ed0a, VALUE16);
    expect(ppbRead).not.toHaveBeenCalled();
    expect(ppbWrite).not.toHaveBeenCalled();
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(8, 0xe000ed09),
      narrowWriteWarning(16, 0xe000ed0a),
    ]);
  });

  it.each([
    { name: 'SIO 앞', address: 0xcffffffc },
    { name: 'PPB 범위 뒤', address: 0xf0000000 },
  ])('$name 주소의 8비트 쓰기는 미매핑 읽기-수정-쓰기 경고를 남긴다', ({ address }) => {
    const rp2040 = createRP2040();
    rp2040.writeUint8(address, VALUE8);
    expect(busWarnings(rp2040)).toEqual([
      ['RP2040', `Read from invalid memory address: ${address.toString(16)}`],
      ['RP2040', `Write to undefined address: ${address.toString(16)}`],
    ]);
  });

  it('PPB 창 밖의 0xe0 주소 8비트 쓰기도 경고 후 무시한다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint8(0xe0000000, VALUE8);
    expect(busWarnings(rp2040)).toEqual([narrowWriteWarning(8, 0xe0000000)]);
  });
});

// 호출자는 부호 있는 32비트 정수로 주소를 넘길 수 있다. 같은 부호 없는 주소로 접근해야 한다.
// CPU의 레지스터 오프셋 LDR·STR은 두 레지스터의 합을 넘기므로 2^32 이상 주소도 온다.
describe('부호 있는 주소와 2^32 이상 주소', () => {
  it('0xd0000010 | 0으로 SIO GPIO_OUT을 읽고 쓰고, 8·16비트 쓰기는 부호 없는 주소로 경고한다', () => {
    const rp2040 = createRP2040();
    const address = 0xd0000010 | 0;
    rp2040.writeUint32(address, WORD);
    expect(rp2040.readUint32(address)).toEqual(WORD);
    expect(rp2040.readUint16(address + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(address + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    rp2040.writeUint16(address + 2, VALUE16);
    rp2040.writeUint8(address + 1, VALUE8);
    expect(rp2040.sio.gpioValue).toEqual(WORD);
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(16, 0xd0000012),
      narrowWriteWarning(8, 0xd0000011),
    ]);
  });

  it('0xe000ed08 | 0으로 PPB VTOR을 8·16비트로 읽고, 8·16비트 쓰기는 부호 없는 주소로 경고한다', () => {
    const rp2040 = createRP2040();
    const address = 0xe000ed08 | 0;
    rp2040.core.VTOR = WORD;
    expect(rp2040.readUint16(address + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(address + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    rp2040.writeUint16(address + 2, VALUE16);
    rp2040.writeUint8(address + 1, VALUE8);
    expect(rp2040.core.VTOR).toEqual(WORD);
    expect(busWarnings(rp2040)).toEqual([
      narrowWriteWarning(16, 0xe000ed0a),
      narrowWriteWarning(8, 0xe000ed09),
    ]);
  });

  // 정렬한 2^32 이상 주소는 2^32로 나눈 나머지 주소와 같게 접근한다.
  // 홀수 주소의 16비트 읽기는 빠른 경로를 놓쳐 결과가 달라지므로 고정하지 않는다.
  it('SRAM 2^32 이상 주소는 2^32로 나눈 나머지 주소로 읽고 쓴다', () => {
    const rp2040 = createRP2040();
    const base = 0x1_2000_0100;
    rp2040.sramView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint32(base)).toEqual(WORD);
    expect(rp2040.readUint16(base + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(base + 1)).toEqual(0x22);
    rp2040.writeUint16(base + 2, VALUE16);
    rp2040.writeUint8(base + 1, VALUE8);
    expect(rp2040.sramView.getUint32(0x100, true)).toEqual(0x1a2b3c11);
    rp2040.writeUint16(base + 3, VALUE16);
    expect(rp2040.sram[0x103]).toEqual(0x2b);
    expect(rp2040.sram[0x104]).toEqual(0x1a);
    rp2040.writeUint32(base + 8, VALUE32);
    expect(rp2040.sramView.getUint32(0x108, true)).toEqual(VALUE32);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it('XIP 미러 2^32 이상 주소는 flash 배열을 읽는다', () => {
    const rp2040 = createRP2040();
    const base = 0x1_1100_0100;
    rp2040.flashView.setUint32(0x100, WORD, true);
    expect(rp2040.readUint32(base)).toEqual(WORD);
    expect(rp2040.readUint16(base + 2)).toEqual(0x3433);
    expect(rp2040.readUint8(base + 1)).toEqual(0x22);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });
});

// 공개 메서드 findPeripheral은 주소가 속한 16KB 창의 주변장치를 돌려준다.
describe('findPeripheral', () => {
  it('맵의 주변장치를 접근할 때마다 찾는다', () => {
    const rp2040 = createRP2040();
    expect(rp2040.findPeripheral(0x10100)).toBeUndefined();
    const peripheral = injectPeripheral(rp2040);
    expect(rp2040.findPeripheral(0x10100)).toBe(peripheral);
    expect(rp2040.findPeripheral(0x13ffc)).toBe(peripheral);
    expect(rp2040.findPeripheral(0x14000)).toBeUndefined();
    expect(rp2040.findPeripheral(0x50000000)).toBe(rp2040.dma);
  });
});

// 맵 키가 고정 창과 겹치면 읽기와 쓰기가 다른 대상으로 간다. 기본 맵에는 겹치는 키가 없다.
// - 읽기는 고정 창을 먼저 찾는다.
// - 32비트 쓰기는 맵을 먼저 찾는다.
// - 8·16비트 쓰기는 SRAM 빠른 경로 다음에 맵을 찾는다.
describe('고정 창과 겹친 맵 키', () => {
  it('부트 ROM 창 키 0의 주변장치는 쓰기만 받는다', () => {
    const rp2040 = createRP2040();
    const rom = new Uint32Array(0x41);
    rom[0x40] = WORD;
    rp2040.loadBootrom(rom);
    const peripheral = injectPeripheral(rp2040, 0);
    expect(rp2040.readUint32(0x100)).toEqual(WORD);
    expect(rp2040.readUint16(0x102)).toEqual(0x3433);
    expect(rp2040.readUint8(0x101)).toEqual(0x22);
    rp2040.writeUint32(0x100, VALUE32);
    rp2040.writeUint16(0x102, VALUE16);
    rp2040.writeUint8(0x101, VALUE8);
    expect(peripheral.reads).toEqual([]);
    expect(peripheral.writes).toEqual([
      [0x100, VALUE32],
      [0x100, 0x1a2b1a2b],
      [0x100, 0x3c3c3c3c],
    ]);
    expect(rp2040.bootrom[0x40]).toEqual(WORD);
  });

  it('SRAM 창 키 0x20000의 주변장치는 32비트 쓰기만 받는다', () => {
    const rp2040 = createRP2040();
    rp2040.sramView.setUint32(0x100, WORD, true);
    const peripheral = injectPeripheral(rp2040, 0x20000);
    expect(rp2040.readUint32(0x20000100)).toEqual(WORD);
    expect(rp2040.readUint16(0x20000102)).toEqual(0x3433);
    expect(rp2040.readUint8(0x20000101)).toEqual(0x22);
    rp2040.writeUint32(0x20000100, VALUE32);
    rp2040.writeUint16(0x20000102, VALUE16);
    rp2040.writeUint8(0x20000101, VALUE8);
    expect(peripheral.reads).toEqual([]);
    expect(peripheral.writes).toEqual([[0x100, VALUE32]]);
    expect(rp2040.sramView.getUint32(0x100, true)).toEqual(0x1a2b3c11);
  });
});

// 데이터시트는 0x10 XIP 창 쓰기를 캐시 항목 삭제로만 설명한다(§2.6.3.2, §2.6.3.6 표 156).
// 소프트웨어가 flash를 읽기 전용 메모리로 다룰 수 있다고 쓴다(§2.6.3). "flash가 바뀌지 않는다"를 직접 쓴 문장은 없고 이는 해석이다.
// 폭과 CTRL.EN 상태에 관계없이 같다는 것은 가정이다. 캐시가 없어 무효화 효과는 모델하지 않는다.
describe('0x10 XIP 창 쓰기', () => {
  const XIP_CTRL = 0x14000000;
  const CTRL_EN = 1 << 0;
  const CTRL_ERR_BADWRITE = 1 << 1;
  const CTRL_POWER_DOWN = 1 << 3;

  /** 0x00~0x1ff를 서로 다른 바이트로 채워 쓰기가 닿으면 보이게 한다. */
  function createFilled() {
    const rp2040 = createRP2040();
    for (let i = 0; i < 0x200; i++) {
      rp2040.flash[i] = (i * 7 + 3) & 0xff;
    }
    return rp2040;
  }

  const flashHead = (rp2040: RP2040) => Array.from(rp2040.flash.subarray(0, 0x200));

  it.each([
    { name: '32비트', write: (rp2040: RP2040) => rp2040.writeUint32(0x10000100, VALUE32) },
    { name: '16비트', write: (rp2040: RP2040) => rp2040.writeUint16(0x10000102, VALUE16) },
    {
      name: '16비트 홀수 주소',
      write: (rp2040: RP2040) => rp2040.writeUint16(0x10000101, VALUE16),
    },
    {
      name: '16비트 워드 경계에 걸침',
      write: (rp2040: RP2040) => rp2040.writeUint16(0x10000103, VALUE16),
    },
    { name: '8비트', write: (rp2040: RP2040) => rp2040.writeUint8(0x10000101, VALUE8) },
  ])('$name 쓰기는 flash를 바꾸지 않고 경고와 버스 폴트를 내지 않는다', ({ write }) => {
    const rp2040 = createFilled();
    const before = flashHead(rp2040);
    write(rp2040);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
    expect(rp2040.logger.error).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('창의 첫 워드와 마지막 워드 쓰기도 flash를 바꾸지 않는다', () => {
    const rp2040 = createFilled();
    rp2040.flashView.setUint32(0xfffffc, WORD, true);
    const before = flashHead(rp2040);
    rp2040.writeUint32(0x10000000, VALUE32);
    rp2040.writeUint32(0x10fffffc, VALUE32);
    rp2040.writeUint8(0x10fffffd, VALUE8);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.flashView.getUint32(0xfffffc, true)).toEqual(WORD);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  it('쓴 뒤에도 창 읽기는 flash 내용을 돌려준다', () => {
    const rp2040 = createFilled();
    const word = rp2040.flashView.getUint32(0x100, true);
    rp2040.writeUint32(0x10000100, VALUE32);
    expect(rp2040.readUint32(0x10000100)).toEqual(word);
    expect(rp2040.readUint8(0x10000100)).toEqual(word & 0xff);
  });

  it.each([
    { name: '리셋 값(EN 1, ERR_BADWRITE 1)', ctrl: undefined },
    { name: 'EN 0', ctrl: CTRL_ERR_BADWRITE },
    { name: 'ERR_BADWRITE 0', ctrl: CTRL_EN },
    { name: 'POWER_DOWN 1', ctrl: CTRL_POWER_DOWN | CTRL_ERR_BADWRITE },
    { name: '모두 0', ctrl: 0 },
  ])('XIP CTRL이 $name 상태여도 같다', ({ ctrl }) => {
    const rp2040 = createFilled();
    if (ctrl !== undefined) {
      rp2040.writeUint32(XIP_CTRL, ctrl);
    }
    const before = flashHead(rp2040);
    rp2040.writeUint32(0x10000100, VALUE32);
    rp2040.writeUint16(0x10000102, VALUE16);
    rp2040.writeUint8(0x10000101, VALUE8);
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  // pico-sdk xip_cache_invalidate_range()는 XIP_BASE+offset에 0을 써 캐시 항목을 지운다(xip_cache.c).
  it('pico-sdk 캐시 무효화 패턴(범위의 모든 워드에 0 쓰기)은 flash를 바꾸지 않는다', () => {
    const rp2040 = createFilled();
    const before = flashHead(rp2040);
    for (let offset = 0; offset < 0x200; offset += 4) {
      rp2040.writeUint32(0x10000000 + offset, 0);
    }
    expect(flashHead(rp2040)).toEqual(before);
    expect(rp2040.busFaults).toBe(0);
    expect(rp2040.logger.warn).not.toHaveBeenCalled();
  });

  describe('0x11~0x13 미러는 ERR_BADWRITE 규칙을 그대로 따른다', () => {
    const mirrors = [
      { name: '0x11 미러', address: 0x11000100 },
      { name: '0x12 미러', address: 0x12000100 },
      { name: '0x13 미러', address: 0x13000100 },
    ];

    it.each(mirrors)(
      'ERR_BADWRITE 1이면 $name 쓰기가 버스 폴트를 올리고 flash는 그대로다',
      ({ address }) => {
        const rp2040 = createFilled();
        const before = flashHead(rp2040);
        rp2040.writeUint32(address, VALUE32);
        expect(flashHead(rp2040)).toEqual(before);
        expect(rp2040.busFaults).toBe(1);
        expect(busWarnings(rp2040)).toEqual([xipMirrorWriteWarning(address)]);
      },
    );

    it.each(mirrors)('ERR_BADWRITE 0이면 $name 쓰기는 조용히 무시한다', ({ address }) => {
      const rp2040 = createFilled();
      rp2040.writeUint32(XIP_CTRL, CTRL_EN);
      const before = flashHead(rp2040);
      rp2040.writeUint32(address, VALUE32);
      expect(flashHead(rp2040)).toEqual(before);
      expect(rp2040.busFaults).toBe(0);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('코어 명령', () => {
    it.each([
      { name: 'STR', opcode: opcodeSTR(0, 1, 0) },
      { name: 'STRH', opcode: opcodeSTRH(0, 1, 0) },
      { name: 'STRB', opcode: opcodeSTRB(0, 1, 0) },
    ])('$name 의 0x10 창 쓰기는 폴트 없이 끝나고 flash를 바꾸지 않는다', ({ opcode }) => {
      const rp2040 = createFilled();
      const before = flashHead(rp2040);
      rp2040.writeUint16(0x20000000, opcode);
      rp2040.core.PC = 0x20000000;
      rp2040.core.registers[0] = VALUE32;
      rp2040.core.registers[1] = 0x10000100;
      rp2040.step();
      expect(rp2040.core.PC).toBe(0x20000002);
      expect(rp2040.core.IPSR).toBe(0);
      expect(rp2040.busFaults).toBe(0);
      expect(flashHead(rp2040)).toEqual(before);
    });
  });
});
