// DMASniffer의 레지스터와 누산 규칙을 채널·버스 없이 확인한다. Vitest의 Node 환경에서 실행한다.
// 계산 결과(CRC 체크 값, OUT_REV·OUT_INV, BSWAP, 전송 크기별 결과)는 peripherals/dma-sniffer-bus.spec.ts가
// 칩 위에서 확인하므로 여기는 모듈 고유 규약(주소 범위, 원자적 쓰기 반환값, 채널 선택, 직접 입력)만 둔다.
// 규칙은 docs/design/24-dma-sniffer.md에 있다.
import { describe, expect, it } from 'vitest';
import { DMASniffer } from './dma-sniffer.js';

const SNIFF_CTRL = 0x434;
const SNIFF_DATA = 0x438;
const ATOMIC_XOR = 1;
const ATOMIC_SET = 2;
const ATOMIC_CLEAR = 3;

const EN = 1 << 0;
const DMACH_SHIFT = 1;
const CALC_SHIFT = 5;
const OUT_INV = 1 << 11;
const CALC_CRC32 = 0;
const CALC_SUM = 15;

/** `calc` 계산을 켠 sniffer. 관찰 채널은 `channel`이다. */
function createSniffer(calc: number, channel = 0) {
  const sniffer = new DMASniffer();
  sniffer.write(SNIFF_CTRL, EN | (channel << DMACH_SHIFT) | (calc << CALC_SHIFT));
  return sniffer;
}

describe('DMASniffer', () => {
  it('SNIFF_CTRL·SNIFF_DATA 오프셋만 자기 레지스터로 판정한다', () => {
    const sniffer = new DMASniffer();
    expect(sniffer.contains(SNIFF_CTRL)).toBe(true);
    expect(sniffer.contains(SNIFF_DATA)).toBe(true);
    expect(sniffer.contains(0x430)).toBe(false);
    expect(sniffer.contains(0x43c)).toBe(false);
    expect(sniffer.contains(0x435)).toBe(false);
  });

  it('SNIFF_CTRL은 예약 비트 31:12를 저장하지 않고 SNIFF_DATA는 부호 없는 값으로 읽는다', () => {
    const sniffer = new DMASniffer();
    sniffer.write(SNIFF_CTRL, 0xffffffff);
    expect(sniffer.read(SNIFF_CTRL)).toBe(0xfff);
    sniffer.write(SNIFF_CTRL, 0);
    sniffer.write(SNIFF_DATA, 0x80000000);
    expect(sniffer.read(SNIFF_DATA)).toBe(0x80000000);
  });

  it('reset은 두 레지스터를 0으로 되돌린다', () => {
    const sniffer = createSniffer(CALC_SUM);
    sniffer.feed(0, 5, 8);
    sniffer.reset();
    expect(sniffer.read(SNIFF_CTRL)).toBe(0);
    expect(sniffer.read(SNIFF_DATA)).toBe(0);
  });

  it('writeAtomic은 SNIFF_DATA만 처리하고 true를 돌려준다. 그 밖의 오프셋은 false이고 값을 바꾸지 않는다', () => {
    const sniffer = new DMASniffer();
    sniffer.write(SNIFF_CTRL, 0x123);
    expect(sniffer.writeAtomic(SNIFF_CTRL, ATOMIC_SET, 0xf00)).toBe(false);
    expect(sniffer.read(SNIFF_CTRL)).toBe(0x123);
    expect(sniffer.writeAtomic(SNIFF_DATA, ATOMIC_SET, 0xf0)).toBe(true);
    expect(sniffer.writeAtomic(SNIFF_DATA, ATOMIC_XOR, 0xff)).toBe(true);
    expect(sniffer.writeAtomic(SNIFF_DATA, ATOMIC_CLEAR, 0x01)).toBe(true);
    expect(sniffer.read(SNIFF_DATA)).toBe(0x0e);
  });

  it('writeAtomic은 OUT_INV가 켜져 있어도 변환 전 누산값에 적용한다', () => {
    const sniffer = new DMASniffer();
    sniffer.write(SNIFF_CTRL, OUT_INV);
    sniffer.write(SNIFF_DATA, 0x0f);
    // 변환된 읽기값(~0x0f)에 SET을 적용하면 결과가 달라진다. XOR은 둘이 같아 구현을 가르지 못한다.
    sniffer.writeAtomic(SNIFF_DATA, ATOMIC_SET, 0x10);
    expect(sniffer.read(SNIFF_DATA)).toBe(~0x1f >>> 0);
  });

  it('contains 밖 오프셋은 읽으면 0이고 쓰면 두 레지스터를 바꾸지 않는다', () => {
    const sniffer = new DMASniffer();
    sniffer.write(SNIFF_CTRL, 0x123);
    sniffer.write(SNIFF_DATA, 0x456);
    sniffer.write(0x43c, 0xffffffff);
    expect(sniffer.read(0x43c)).toBe(0);
    expect(sniffer.read(SNIFF_CTRL)).toBe(0x123);
    expect(sniffer.read(SNIFF_DATA)).toBe(0x456);
  });

  it('feed는 SNIFF_CTRL.DMACH가 가리키는 채널의 데이터만 누산한다', () => {
    const sniffer = createSniffer(CALC_SUM, 3);
    sniffer.feed(0, 10, 32);
    sniffer.feed(3, 7, 32);
    sniffer.feed(11, 100, 32);
    expect(sniffer.read(SNIFF_DATA)).toBe(7);
  });

  it('feed는 EN이 꺼져 있으면 누산하지 않는다', () => {
    const sniffer = createSniffer(CALC_SUM);
    sniffer.write(SNIFF_CTRL, CALC_SUM << CALC_SHIFT);
    sniffer.feed(0, 7, 32);
    expect(sniffer.read(SNIFF_DATA)).toBe(0);
  });

  it('feed로 "123456789"를 8비트씩 넣으면 CRC32(MPEG-2) 체크 값이 나온다', () => {
    const sniffer = createSniffer(CALC_CRC32);
    sniffer.write(SNIFF_DATA, 0xffffffff);
    for (const char of '123456789') {
      sniffer.feed(0, char.charCodeAt(0), 8);
    }
    expect(sniffer.read(SNIFF_DATA)).toBe(0x0376e6e7);
  });
});
