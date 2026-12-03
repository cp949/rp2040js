// ClockFrequencyCounter의 레지스터와 측정 판정을 가짜 소스와 가짜 주파수 조회로 확인한다.
// 칩 모델 없이 `source`·`frequency`만 가짜로 둔다. Vitest의 Node 환경에서 실행한다.
// 레지스터 표는 데이터시트 표 240~247, 측정 값은 docs/design/15-clock-sources.md를 따른다.
import { describe, expect, it } from 'vitest';
import { ClockFrequencyCounter } from './clock-frequency-counter.js';
import type { ClockSource } from './clock-source.js';
import type { ClockName, ClockSourceName } from './peripherals/clocks.js';

const REF_KHZ = 0x80;
const MIN_KHZ = 0x84;
const MAX_KHZ = 0x88;
const DELAY = 0x8c;
const INTERVAL = 0x90;
const SRC = 0x94;
const STATUS = 0x98;
const RESULT = 0x9c;

const STATUS_PASS = 1 << 0;
const STATUS_DONE = 1 << 4;
const STATUS_FAIL = 1 << 16;
const STATUS_SLOW = 1 << 20;
const STATUS_FAST = 1 << 24;
const STATUS_DIED = 1 << 28;

/** 소스 이름과 클록 이름에 값을 정해 두고 조회 호출을 기록하는 카운터를 만든다. */
function setup() {
  const sources: Record<ClockSourceName, { running: boolean; frequency: number }> = {
    pllSys: { running: true, frequency: 125_000_000 },
    pllUsb: { running: true, frequency: 48_000_000 },
    rosc: { running: true, frequency: 6_500_000 },
    xosc: { running: true, frequency: 12_000_000 },
  };
  const clocks: Record<ClockName, number> = {
    ref: 12_000_000,
    sys: 125_000_000,
    peri: 125_000_000,
    adc: 48_000_000,
    rtc: 46_875,
  };
  const calls: string[] = [];
  const counter = new ClockFrequencyCounter({
    source: (name) => {
      calls.push(`source:${name}`);
      return sources[name] as ClockSource;
    },
    frequency: (name) => {
      calls.push(`frequency:${name}`);
      return clocks[name];
    },
  });
  return { counter, sources, clocks, calls };
}

describe('ClockFrequencyCounter: 레지스터', () => {
  it('리셋값은 REF·MIN 0, MAX 0x1ffffff, DELAY 1, INTERVAL 8, SRC·STATUS·RESULT 0이다', () => {
    const { counter } = setup();
    expect(
      [REF_KHZ, MIN_KHZ, MAX_KHZ, DELAY, INTERVAL, SRC, STATUS, RESULT].map((o) => counter.read(o)),
    ).toEqual([0, 0, 0x1ffffff, 1, 8, 0, 0, 0]);
  });

  it('쓴 값은 필드 폭만 남긴다', () => {
    const { counter } = setup();
    counter.write(REF_KHZ, 0xffffffff);
    counter.write(MIN_KHZ, 0xffffffff);
    counter.write(MAX_KHZ, 0xffffffff);
    counter.write(DELAY, 0xffffffff);
    counter.write(INTERVAL, 0xffffffff);
    expect(counter.read(REF_KHZ)).toBe(0xfffff);
    expect(counter.read(MIN_KHZ)).toBe(0x1ffffff);
    expect(counter.read(MAX_KHZ)).toBe(0x1ffffff);
    expect(counter.read(DELAY)).toBe(0x7);
    expect(counter.read(INTERVAL)).toBe(0xf);
  });

  it('STATUS와 RESULT 쓰기는 버린다', () => {
    const { counter } = setup();
    counter.write(STATUS, 0xffffffff);
    counter.write(RESULT, 0xffffffff);
    expect(counter.read(STATUS)).toBe(0);
    expect(counter.read(RESULT)).toBe(0);
  });

  it('reset()은 쓴 값과 측정 결과를 리셋값으로 되돌린다', () => {
    const { counter } = setup();
    counter.write(MIN_KHZ, 5);
    counter.write(DELAY, 3);
    counter.write(SRC, 9);
    counter.reset();
    expect(counter.read(MIN_KHZ)).toBe(0);
    expect(counter.read(DELAY)).toBe(1);
    expect(counter.read(SRC)).toBe(0);
    expect(counter.read(STATUS)).toBe(0);
    expect(counter.read(RESULT)).toBe(0);
  });

  it('contains()는 4바이트 정렬된 0x80~0x9c만 참이다', () => {
    const { counter } = setup();
    expect([0x7c, 0x80, 0x84, 0x9c, 0xa0].map((o) => counter.contains(o))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
    expect(counter.contains(0x81)).toBe(false);
    expect(counter.contains(0x9d)).toBe(false);
  });
});

describe('ClockFrequencyCounter: 측정', () => {
  it('SRC를 쓰면 소스 조회로 잰다. RESULT.KHZ는 [29:5]이고 범위 안이면 PASS다', () => {
    const { counter, calls } = setup();
    counter.write(SRC, 5); // xosc
    expect(calls).toEqual(['source:xosc']);
    expect(counter.read(SRC)).toBe(5);
    expect(counter.read(RESULT)).toBe(12_000 << 5);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_PASS);
  });

  it.each([
    [1, 'pllSys', 125_000],
    [2, 'pllUsb', 48_000],
    [3, 'rosc', 6_500],
    [5, 'xosc', 12_000],
  ])('SRC %i는 소스 %s를 재서 %i kHz를 얻는다', (src, name, khz) => {
    const { counter, calls } = setup();
    counter.write(SRC, src);
    expect(calls).toEqual([`source:${name}`]);
    expect(counter.read(RESULT) >>> 5).toBe(khz);
  });

  it.each([
    [8, 'ref', 12_000],
    [9, 'sys', 125_000],
    [10, 'peri', 125_000],
    [12, 'adc', 48_000],
    [13, 'rtc', 46], // 46875 Hz를 kHz로 내림
  ])('SRC %i는 클록 %s의 주파수 조회 값을 재서 %i kHz를 얻는다', (src, name, khz) => {
    const { counter, calls } = setup();
    counter.write(SRC, src);
    expect(calls).toEqual([`frequency:${name}`]);
    expect(counter.read(RESULT) >>> 5).toBe(khz);
  });

  it('멈춘 소스는 DIED·FAIL·DONE이고 RESULT는 0이다', () => {
    const { counter, sources } = setup();
    counter.write(SRC, 5);
    sources.xosc.running = false;
    counter.write(SRC, 5);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_DIED | STATUS_FAIL);
    expect(counter.read(RESULT)).toBe(0);
  });

  it.each([0, 4, 6, 7, 11, 14, 255])('지원하지 않는 SRC %i는 DIED이고 조회하지 않는다', (src) => {
    const { counter, calls } = setup();
    counter.write(SRC, src);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_DIED | STATUS_FAIL);
    expect(calls).toEqual([]);
  });

  it('SRC는 8비트만 남긴다', () => {
    const { counter } = setup();
    counter.write(SRC, 0x105); // 0x05 xosc
    expect(counter.read(SRC)).toBe(5);
    expect(counter.read(RESULT) >>> 5).toBe(12_000);
  });

  it('MAX보다 크면 FAST·FAIL, MIN보다 작으면 SLOW·FAIL이다', () => {
    const { counter } = setup();
    counter.write(MAX_KHZ, 11_999);
    counter.write(SRC, 5);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_FAST | STATUS_FAIL);
    counter.write(MAX_KHZ, 0x1ffffff);
    counter.write(MIN_KHZ, 12_001);
    counter.write(SRC, 5);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_SLOW | STATUS_FAIL);
  });

  it('MIN·MAX와 같은 값은 PASS다', () => {
    const { counter } = setup();
    counter.write(MIN_KHZ, 12_000);
    counter.write(MAX_KHZ, 12_000);
    counter.write(SRC, 5);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_PASS);
  });

  it('REF_KHZ·DELAY·INTERVAL은 측정 결과에 영향이 없다', () => {
    const { counter } = setup();
    counter.write(REF_KHZ, 1);
    counter.write(DELAY, 7);
    counter.write(INTERVAL, 15);
    counter.write(SRC, 5);
    expect(counter.read(RESULT) >>> 5).toBe(12_000);
    expect(counter.read(STATUS)).toBe(STATUS_DONE | STATUS_PASS);
  });

  it('측정은 SRC를 쓸 때마다 새 조회 값을 쓴다', () => {
    const { counter, clocks } = setup();
    counter.write(SRC, 9);
    clocks.sys = 48_000_000;
    counter.write(SRC, 9);
    expect(counter.read(RESULT) >>> 5).toBe(48_000);
  });
});
