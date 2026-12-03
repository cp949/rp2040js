/**
 * 주소 창 구성을 확인한다: 창마다 정렬한 워드의 8·16·32비트 읽기·쓰기, 창 경계, `findPeripheral`, 고정 창과 겹친 맵 키.
 *
 * 공통 전제: 메모리 맵 주소 창별 8·16·32비트 읽기·쓰기를 `RP2040.readUintN`·`writeUintN`으로 검사한다.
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
