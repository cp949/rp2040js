// DMA sniffer(SNIFF_CTRL·SNIFF_DATA)의 CRC·SUM·EVEN 계산과 출력 변환을 RP2040 버스로 확인한다.
// 근거: 데이터시트 §2.5.5.2, 표 147·148.
// 칩 없이 모듈만 확인하는 시험은 src/dma-sniffer.spec.ts에 있다.
// 경계: 채널 전송과 인터럽트는 dma.spec.ts, 전송 시퀀스는 dma-transfer-sequence.spec.ts에 둔다.
import { describe, expect, it } from 'vitest';
import {
  DMA_BASE,
  EN,
  DATA_SIZE_SHIFT,
  INCR_WRITE,
  INCR_READ,
  TREQ_SEL_SHIFT,
  BUSY,
  TREQ_PERMANENT,
} from '../../test-utils/dma-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { bit } from '../utils/bit.js';

// DMA sniffer(데이터시트 §2.5.5.2, 표 147·148)의 계산·출력 변환·채널 선택 계약을 고정한다.
// CRC 기대값은 "123456789" 같은 표준 체크 값이다. 전송은 MockClock으로 진행해 결정적이다.
describe('DMA sniffer', () => {
  const SNIFF_CTRL = DMA_BASE + 0x434;
  const SNIFF_DATA = DMA_BASE + 0x438;
  const CH_SNIFF_EN = bit(23);
  const CH_BSWAP = bit(22);
  const SRC = 0x20001000;
  const DST = 0x20002000;
  const TEXT = [...'123456789'].map((c) => c.charCodeAt(0));

  // SNIFF_CTRL 필드 (표 147)
  const S_EN = bit(0);
  const S_DMACH_SHIFT = 1;
  const S_CALC_SHIFT = 5;
  const S_BSWAP = bit(9);
  const S_OUT_REV = bit(10);
  const S_OUT_INV = bit(11);
  const CALC_CRC32 = 0;
  const CALC_CRC32R = 1;
  const CALC_CRC16 = 2;
  const CALC_CRC16R = 3;
  const CALC_EVEN = 14;
  const CALC_SUM = 15;

  function setup() {
    const clock = new MockClock();
    const cpu = new RP2040(clock);
    return { clock, cpu };
  }

  function sniffCtrl(calc: number, extra = 0, channel = 0) {
    return S_EN | (channel << S_DMACH_SHIFT) | (calc << S_CALC_SHIFT) | extra;
  }

  /** 채널 `channel`이 SRC의 바이트를 `sizeCode`(0=8, 1=16, 2=32비트) 단위로 DST에 복사한다. */
  function transfer(
    { clock, cpu }: ReturnType<typeof setup>,
    bytes: number[],
    sizeCode: number,
    { channel = 0, ctrlExtra = CH_SNIFF_EN } = {},
  ) {
    bytes.forEach((value, i) => cpu.writeUint8(SRC + i, value));
    const base = DMA_BASE + channel * 0x40;
    cpu.writeUint32(base + 0x00, SRC);
    cpu.writeUint32(base + 0x04, DST);
    cpu.writeUint32(base + 0x08, bytes.length >> sizeCode);
    cpu.writeUint32(
      base + 0x0c,
      EN |
        INCR_READ |
        INCR_WRITE |
        (TREQ_PERMANENT << TREQ_SEL_SHIFT) |
        (sizeCode << DATA_SIZE_SHIFT) |
        ctrlExtra,
    );
    clock.advance(1000);
    expect(cpu.readUint32(base + 0x0c) & BUSY).toBe(0);
  }

  it('SNIFF_CTRL은 예약 비트 31:12를 저장하지 않고 리셋값이 0이다', () => {
    const { cpu } = setup();
    expect(cpu.readUint32(SNIFF_CTRL)).toBe(0);
    cpu.writeUint32(SNIFF_CTRL, 0xffffffff);
    expect(cpu.readUint32(SNIFF_CTRL)).toBe(0xfff);
  });

  // 참조 값: "123456789"의 표준 체크 값(CRC 카탈로그).
  it('CRC32(CALC 0)는 CRC-32/MPEG-2 체크 값 0x0376E6E7을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x0376e6e7);
  });

  it('CRC32R에 OUT_REV·OUT_INV를 켜면 표준 CRC-32 체크 값 0xCBF43926을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32R, S_OUT_REV | S_OUT_INV));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0xcbf43926);
  });

  it('CRC16(CALC 2)는 시드 0xFFFF에서 CRC-16/IBM-3740 체크 값 0x29B1을 낸다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC16));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x29b1);
  });

  it('CRC16R에 OUT_REV를 켜면 CRC-16/KERMIT 체크 값 0x2189가 상위 16비트에 나온다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC16R, S_OUT_REV));
    transfer(t, TEXT, 0);
    // OUT_REV는 32비트 전체를 뒤집으므로 16비트 결과는 상위 절반으로 올라간다.
    expect(t.cpu.readUint32(SNIFF_DATA) >>> 16).toBe(0x2189);
  });

  it('SUM(CALC 15)은 전송 데이터를 32비트 누산기에 더한다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xfffffff0);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    transfer(t, TEXT, 0);
    // 0xfffffff0 + 0x1dd는 32비트에서 넘쳐 0x1cd가 된다.
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x1cd);
  });

  it('EVEN(CALC 14)은 1인 비트 수가 홀수이면 1이다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_EVEN));
    transfer(t, TEXT, 0); // "123456789"의 1 비트 합계는 홀수다
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(1);
    t.cpu.writeUint32(SNIFF_DATA, 0);
    transfer(t, [0x03, 0x01, 0x01], 0); // 합계 4
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0);
  });

  // 전송 크기 가정: 8·16·32비트 전송은 전송한 크기 그대로 sniffer에 들어간다.
  // 리틀 엔디언 바이트열을 CRC32R로 처리하면 크기와 상관없이 같은 결과가 나온다.
  it('8·16·32비트 전송이 같은 바이트열에서 같은 CRC32R 결과를 낸다', () => {
    const bytes = [...'12345678'].map((c) => c.charCodeAt(0));
    for (const sizeCode of [0, 1, 2]) {
      const t = setup();
      t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
      t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC32R, S_OUT_REV | S_OUT_INV));
      transfer(t, bytes, sizeCode);
      expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x9ae0daaf);
    }
  });

  it('SNIFF_DATA 쓰기는 시드가 되고 OUT_REV·OUT_INV는 읽기에만 적용된다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0x00000001);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_INV));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0xfffffffe);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_REV));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x80000000);
    // 출력 변환을 켜 둔 채 계산해도 누산값은 변환의 영향을 받지 않는다.
    transfer(t, [0x10, 0x20], 0);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x00000031);
  });

  // 원자적 별칭은 레지스터 안에서 바로 적용된다(§2.1.2). 읽기 변환을 거친 값으로 계산하면 안 된다.
  it('OUT_REV·OUT_INV를 켠 채 SNIFF_DATA 원자적 SET·CLR·XOR은 누산값에 적용된다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_OUT_REV | S_OUT_INV));
    t.cpu.writeUint32(SNIFF_DATA, 0x0000000f);
    t.cpu.writeUint32(SNIFF_DATA + 0x2000, 0x00000100); // SET
    t.cpu.writeUint32(SNIFF_DATA + 0x3000, 0x00000001); // CLR
    t.cpu.writeUint32(SNIFF_DATA + 0x1000, 0x80000000); // XOR
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x8000010e);
  });

  it('sniffer BSWAP은 입력 바이트 순서를 뒤집고 채널 BSWAP과 함께 켜면 상쇄된다', () => {
    const word = [0x44, 0x33, 0x22, 0x11]; // 리틀 엔디언 0x11223344
    const run = (calcExtra: number, ctrlExtra: number) => {
      const t = setup();
      t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, calcExtra));
      transfer(t, word, 2, { ctrlExtra });
      return t.cpu.readUint32(SNIFF_DATA);
    };
    expect(run(0, CH_SNIFF_EN)).toBe(0x11223344);
    expect(run(S_BSWAP, CH_SNIFF_EN)).toBe(0x44332211);
    expect(run(0, CH_SNIFF_EN | CH_BSWAP)).toBe(0x44332211);
    expect(run(S_BSWAP, CH_SNIFF_EN | CH_BSWAP)).toBe(0x11223344);
  });

  it('sniffer BSWAP은 16비트 전송에서 두 바이트를 바꾸고 8비트 전송에서는 영향이 없다', () => {
    const t16 = setup();
    t16.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_BSWAP));
    transfer(t16, [0x22, 0x11], 1);
    expect(t16.cpu.readUint32(SNIFF_DATA)).toBe(0x2211);
    const t8 = setup();
    t8.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, S_BSWAP));
    transfer(t8, [0x22], 0);
    expect(t8.cpu.readUint32(SNIFF_DATA)).toBe(0x22);
  });

  // 데이터시트가 정의하지 않은 CALC 값은 누산값을 바꾸지 않는다고 정했다(가정).
  it.each([4, 13])('정의되지 않은 CALC %i는 누산값을 바꾸지 않는다', (calc) => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0x1234abcd);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(calc));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x1234abcd);
  });

  it('CRC16은 SNIFF_DATA의 하위 16비트만 시드로 쓰고 결과 상위 16비트를 0으로 둔다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xabcdffff);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_CRC16));
    transfer(t, TEXT, 0);
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(0x29b1);
  });

  it('EVEN은 시드의 비트 0만 쓰고 나머지 시드 비트는 버린다', () => {
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 0xfffffffe);
    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_EVEN));
    transfer(t, [0x01], 0); // 시드 비트 0은 0이고 데이터의 1 비트 수는 홀수다
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(1);
    t.cpu.writeUint32(SNIFF_DATA, 0xffffffff);
    transfer(t, [0x03], 0); // 시드 비트 0은 1이고 데이터의 1 비트 수는 짝수다
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(1);
  });

  it('SNIFF_EN이 꺼진 채널, DMACH가 다른 채널, sniffer가 꺼진 상태는 누산값을 바꾸지 않는다', () => {
    const bytes = [1, 2, 3];
    const t = setup();
    t.cpu.writeUint32(SNIFF_DATA, 100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM));
    transfer(t, bytes, 0, { ctrlExtra: 0 }); // 채널 SNIFF_EN 꺼짐
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, 0, 3));
    transfer(t, bytes, 0); // 관찰 대상은 채널 3인데 채널 0이 전송
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM) & ~S_EN);
    transfer(t, bytes, 0); // sniffer EN 꺼짐
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(100);

    t.cpu.writeUint32(SNIFF_CTRL, sniffCtrl(CALC_SUM, 0, 3));
    transfer(t, bytes, 0, { channel: 3 }); // 관찰 대상 채널이 전송
    expect(t.cpu.readUint32(SNIFF_DATA)).toBe(106);
  });
});
