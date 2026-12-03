// CLOCKS의 주파수 카운터 FC0를 RP2040 버스로 확인한다.
// 레지스터는 데이터시트 표 240~247(§2.15.7, p.202-204)을 따른다.
import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const CLOCKS_BASE = 0x40008000;
const FC0_REF_KHZ = CLOCKS_BASE + 0x80;
const FC0_MIN_KHZ = CLOCKS_BASE + 0x84;
const FC0_MAX_KHZ = CLOCKS_BASE + 0x88;
const FC0_DELAY = CLOCKS_BASE + 0x8c;
const FC0_INTERVAL = CLOCKS_BASE + 0x90;
const FC0_SRC = CLOCKS_BASE + 0x94;
const FC0_STATUS = CLOCKS_BASE + 0x98;
const FC0_RESULT = CLOCKS_BASE + 0x9c;

const STATUS_PASS = 1 << 0;
const STATUS_DONE = 1 << 4;
const STATUS_RUNNING = 1 << 8;
const STATUS_WAITING = 1 << 12;
const STATUS_FAIL = 1 << 16;
const STATUS_SLOW = 1 << 20;
const STATUS_FAST = 1 << 24;
const STATUS_DIED = 1 << 28;

// FC0_SRC 값(표 245)
const SRC_NULL = 0;
const SRC_PLL_SYS = 1;
const SRC_PLL_USB = 2;
const SRC_ROSC = 3;
const SRC_ROSC_PH = 4;
const SRC_XOSC = 5;
const SRC_CLK_REF = 8;
const SRC_CLK_SYS = 9;
const SRC_CLK_PERI = 10;
const SRC_CLK_USB = 11;
const SRC_CLK_ADC = 12;
const SRC_CLK_RTC = 13;

const PLL_SYS_BASE = 0x40028000;
const PLL_USB_BASE = 0x4002c000;
const XOSC_CTRL = 0x40024000;
const XOSC_DORMANT = 0x40024008;
const ROSC_CTRL = 0x40060000;
const ROSC_DIV = 0x40060010;
const XOSC_ENABLE = (0xfab << 12) | 0xaa0;
const ROSC_DISABLE = 0xd1e << 12;

const MHz = 1_000_000;

/** 12 MHz / 1 * 125 / (6 * 2) = 125 MHz로 PLL을 켠다. */
function startPll(rp2040: RP2040, base: number) {
  rp2040.writeUint32(base + 0x04, 0);
  rp2040.writeUint32(base + 0x00, 1);
  rp2040.writeUint32(base + 0x08, 125);
  rp2040.writeUint32(base + 0x0c, (6 << 16) | (2 << 12));
}

/** 소스를 골라 측정하고 STATUS와 RESULT를 읽는다. */
function measure(rp2040: RP2040, src: number) {
  rp2040.writeUint32(FC0_SRC, src);
  return {
    status: rp2040.readUint32(FC0_STATUS),
    khz: rp2040.readUint32(FC0_RESULT) >>> 5,
    frac: rp2040.readUint32(FC0_RESULT) & 0x1f,
  };
}

const DONE_PASS = STATUS_DONE | STATUS_PASS;
const DONE_DIED = STATUS_DONE | STATUS_DIED | STATUS_FAIL;

describe('FC0: 레지스터', () => {
  it('리셋값은 표 240~247을 따른다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(FC0_REF_KHZ)).toEqual(0);
    expect(rp2040.readUint32(FC0_MIN_KHZ)).toEqual(0);
    expect(rp2040.readUint32(FC0_MAX_KHZ)).toEqual(0x1ffffff);
    expect(rp2040.readUint32(FC0_DELAY)).toEqual(1);
    expect(rp2040.readUint32(FC0_INTERVAL)).toEqual(8);
    expect(rp2040.readUint32(FC0_SRC)).toEqual(0);
    expect(rp2040.readUint32(FC0_STATUS)).toEqual(0);
    expect(rp2040.readUint32(FC0_RESULT)).toEqual(0);
  });

  it('예약 비트는 저장하지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FC0_REF_KHZ, 0xffffffff);
    rp2040.writeUint32(FC0_MIN_KHZ, 0xffffffff);
    rp2040.writeUint32(FC0_MAX_KHZ, 0);
    rp2040.writeUint32(FC0_DELAY, 0xffffffff);
    rp2040.writeUint32(FC0_INTERVAL, 0xffffffff);
    rp2040.writeUint32(FC0_SRC, 0xffffffff);
    expect(rp2040.readUint32(FC0_REF_KHZ)).toEqual(0xfffff);
    expect(rp2040.readUint32(FC0_MIN_KHZ)).toEqual(0x1ffffff);
    expect(rp2040.readUint32(FC0_MAX_KHZ)).toEqual(0);
    expect(rp2040.readUint32(FC0_DELAY)).toEqual(7);
    expect(rp2040.readUint32(FC0_INTERVAL)).toEqual(0xf);
    expect(rp2040.readUint32(FC0_SRC)).toEqual(0xff);
  });

  it('STATUS와 RESULT는 읽기 전용이라 쓰기를 무시한다', () => {
    const rp2040 = new RP2040(new MockClock());
    measure(rp2040, SRC_CLK_SYS);
    const status = rp2040.readUint32(FC0_STATUS);
    const result = rp2040.readUint32(FC0_RESULT);
    rp2040.writeUint32(FC0_STATUS, 0);
    rp2040.writeUint32(FC0_RESULT, 0);
    expect(rp2040.readUint32(FC0_STATUS)).toEqual(status);
    expect(rp2040.readUint32(FC0_RESULT)).toEqual(result);
  });

  it('칩 리셋은 레지스터와 측정 결과를 리셋값으로 되돌린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FC0_MAX_KHZ, 100);
    measure(rp2040, SRC_CLK_SYS);
    rp2040.reset();
    expect(rp2040.readUint32(FC0_MAX_KHZ)).toEqual(0x1ffffff);
    expect(rp2040.readUint32(FC0_SRC)).toEqual(0);
    expect(rp2040.readUint32(FC0_STATUS)).toEqual(0);
    expect(rp2040.readUint32(FC0_RESULT)).toEqual(0);
  });
});

describe('FC0: 측정', () => {
  it('FC0_SRC를 쓰면 바로 DONE이 되고 RUNNING·WAITING은 0이다', () => {
    const status = measure(new RP2040(new MockClock()), SRC_CLK_SYS).status;
    expect(status & STATUS_DONE).toEqual(STATUS_DONE);
    expect(status & (STATUS_RUNNING | STATUS_WAITING)).toEqual(0);
  });

  it('클록 소스는 현재 주파수를 kHz로 내림한 값을 FRAC 0과 함께 낸다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(measure(rp2040, SRC_CLK_REF)).toEqual({ status: DONE_PASS, khz: 6500, frac: 0 });
    expect(measure(rp2040, SRC_CLK_SYS)).toEqual({ status: DONE_PASS, khz: 125_000, frac: 0 });
    expect(measure(rp2040, SRC_CLK_PERI)).toEqual({ status: DONE_PASS, khz: 125_000, frac: 0 });
    expect(measure(rp2040, SRC_CLK_ADC)).toEqual({ status: DONE_PASS, khz: 48_000, frac: 0 });
    // 46875 Hz를 kHz로 내림한 값
    expect(measure(rp2040, SRC_CLK_RTC)).toEqual({ status: DONE_PASS, khz: 46, frac: 0 });
  });

  it('주파수가 kHz로 나누어떨어지지 않으면 내림한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(XOSC_CTRL, XOSC_ENABLE);
    rp2040.xoscFreq = 12_345_999;
    expect(measure(rp2040, SRC_XOSC).khz).toEqual(12_345);
  });

  it('PLL을 켜면 PLL_SYS·PLL_USB 출력을 잰다', () => {
    const rp2040 = new RP2040(new MockClock());
    startPll(rp2040, PLL_SYS_BASE);
    startPll(rp2040, PLL_USB_BASE);
    expect(measure(rp2040, SRC_PLL_SYS)).toEqual({ status: DONE_PASS, khz: 125_000, frac: 0 });
    expect(measure(rp2040, SRC_PLL_USB)).toEqual({ status: DONE_PASS, khz: 125_000, frac: 0 });
  });

  it('XOSC를 켜면 xoscFreq를, ROSC는 DIV를 반영한 주파수를 잰다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(XOSC_CTRL, XOSC_ENABLE);
    expect(measure(rp2040, SRC_XOSC).khz).toEqual(12_000);
    expect(measure(rp2040, SRC_ROSC).khz).toEqual(6500);
    rp2040.writeUint32(ROSC_DIV, 0xaa0 + 8);
    expect(measure(rp2040, SRC_ROSC).khz).toEqual(13_000);
  });

  it('클록 트리가 바뀌면 clk_sys 측정값도 따라간다', () => {
    const rp2040 = new RP2040(new MockClock());
    startPll(rp2040, PLL_SYS_BASE);
    rp2040.writeUint32(CLOCKS_BASE + 0x30, 0x2); // CLK_REF_CTRL.SRC = xosc
    rp2040.writeUint32(CLOCKS_BASE + 0x3c, 0x1); // CLK_SYS_CTRL.SRC = aux(PLL_SYS)
    rp2040.writeUint32(CLOCKS_BASE + 0x40, 2 << 8); // CLK_SYS_DIV = 2
    expect(measure(rp2040, SRC_CLK_SYS).khz).toEqual(62_500);
  });

  it('새 측정은 이전 실패 결과를 지운다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(measure(rp2040, SRC_NULL).status).toEqual(DONE_DIED);
    expect(measure(rp2040, SRC_CLK_SYS).status).toEqual(DONE_PASS);
  });
});

describe('FC0: 측정할 수 없는 소스', () => {
  it.each([
    { name: 'NULL', src: SRC_NULL },
    { name: 'rosc_clksrc_ph', src: SRC_ROSC_PH },
    { name: 'clksrc_gpin0', src: 6 },
    { name: 'clksrc_gpin1', src: 7 },
    { name: 'clk_usb', src: SRC_CLK_USB },
    { name: '14', src: 14 },
    { name: '255', src: 255 },
  ])('$name: DIED·FAIL·DONE으로 끝나고 RESULT는 0이다', ({ src }) => {
    expect(measure(new RP2040(new MockClock()), src)).toEqual({
      status: DONE_DIED,
      khz: 0,
      frac: 0,
    });
  });

  it('리셋 직후 꺼진 PLL과 XOSC는 DIED다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(measure(rp2040, SRC_PLL_SYS).status).toEqual(DONE_DIED);
    expect(measure(rp2040, SRC_PLL_USB).status).toEqual(DONE_DIED);
    expect(measure(rp2040, SRC_XOSC).status).toEqual(DONE_DIED);
  });

  it('PLL의 PD를 켜거나 ROSC를 끄거나 XOSC가 dormant이면 DIED다', () => {
    const rp2040 = new RP2040(new MockClock());
    startPll(rp2040, PLL_SYS_BASE);
    rp2040.writeUint32(PLL_SYS_BASE + 0x04, 1);
    expect(measure(rp2040, SRC_PLL_SYS).status).toEqual(DONE_DIED);

    rp2040.writeUint32(ROSC_CTRL, ROSC_DISABLE | 0xaa0);
    expect(measure(rp2040, SRC_ROSC).status).toEqual(DONE_DIED);

    rp2040.writeUint32(XOSC_CTRL, XOSC_ENABLE);
    expect(measure(rp2040, SRC_XOSC).status).toEqual(DONE_PASS);
    rp2040.writeUint32(XOSC_DORMANT, 0x636f6d61);
    expect(measure(rp2040, SRC_XOSC).status).toEqual(DONE_DIED);
  });

  it('멈춘 소스를 선택한 클록(clk_ref)은 마지막 주파수로 읽힌다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(ROSC_CTRL, ROSC_DISABLE | 0xaa0);
    expect(measure(rp2040, SRC_CLK_REF)).toEqual({ status: DONE_PASS, khz: 6500, frac: 0 });
  });
});

describe('FC0: PASS·SLOW·FAST 판정', () => {
  // clk_sys 125000 kHz로 잰다.
  function measureSys(min: number, max: number) {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FC0_MIN_KHZ, min);
    rp2040.writeUint32(FC0_MAX_KHZ, max);
    return measure(rp2040, SRC_CLK_SYS).status;
  }

  it('MIN과 MAX 사이이면 PASS다', () => {
    expect(measureSys(100_000, 150_000)).toEqual(DONE_PASS);
  });

  it('MIN과 MAX 경계값은 PASS다', () => {
    expect(measureSys(125_000, 125_000)).toEqual(DONE_PASS);
  });

  it('MAX보다 1 kHz 크면 FAST와 FAIL이고 PASS는 0이다', () => {
    expect(measureSys(0, 124_999)).toEqual(STATUS_DONE | STATUS_FAST | STATUS_FAIL);
  });

  it('MIN보다 1 kHz 작으면 SLOW와 FAIL이고 PASS는 0이다', () => {
    expect(measureSys(125_001, 0x1ffffff)).toEqual(STATUS_DONE | STATUS_SLOW | STATUS_FAIL);
  });
});

describe('FC0: pico-sdk frequency_count_khz()', () => {
  // pico-sdk clocks.c의 frequency_count_khz() 순서를 그대로 따른다.
  it('RUNNING을 폴링하고 설정한 뒤 DONE을 폴링해 RESULT >> 5로 kHz를 읽는다', () => {
    const rp2040 = new RP2040(new MockClock());
    let spins = 0;
    while (rp2040.readUint32(FC0_STATUS) & STATUS_RUNNING) {
      expect(++spins).toBeLessThan(10);
    }
    rp2040.writeUint32(FC0_REF_KHZ, rp2040.clocks.frequency('ref') / 1000);
    rp2040.writeUint32(FC0_INTERVAL, 10);
    rp2040.writeUint32(FC0_MIN_KHZ, 0);
    rp2040.writeUint32(FC0_MAX_KHZ, 0xffffffff);
    rp2040.writeUint32(FC0_SRC, SRC_CLK_SYS);
    while (!(rp2040.readUint32(FC0_STATUS) & STATUS_DONE)) {
      expect(++spins).toBeLessThan(10);
    }
    expect(rp2040.readUint32(FC0_RESULT) >>> 5).toEqual((125 * MHz) / 1000);
  });
});
