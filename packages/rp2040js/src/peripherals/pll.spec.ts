// PLL의 PWR·CS.LOCK과 주파수를 RP2040 버스로 확인한다.
// 레지스터는 데이터시트 표 276(CS)·표 277(PWR)을 따른다.
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

const PLL_SYS_BASE = 0x40028000;
const PLL_USB_BASE = 0x4002c000;
const CS = 0x00;
const PWR = 0x04;
const FBDIV_INT = 0x08;
const PRIM = 0x0c;

const CS_LOCK = 1 << 31;
const PWR_PD = 1 << 0;
const PWR_VCOPD = 1 << 5;

const CLOCKS_BASE = 0x40008000;
const CLK_REF_CTRL = CLOCKS_BASE + 0x30;
const CLK_SYS_CTRL = CLOCKS_BASE + 0x3c;
const FC0_SRC = CLOCKS_BASE + 0x94;
const FC0_STATUS = CLOCKS_BASE + 0x98;
const FC0_RESULT = CLOCKS_BASE + 0x9c;

const CS_BYPASS = 1 << 8;
const FC0_DONE_PASS = (1 << 4) | (1 << 0);
const FC0_DONE_DIED = (1 << 4) | (1 << 28) | (1 << 16);

const MHz = 1_000_000;

/** 12 MHz / 1 * 125 / (6 * 2) = 125 MHz. PWR는 쓰지 않는다. */
function configure(rp2040: RP2040, base: number) {
  rp2040.writeUint32(base + CS, 1);
  rp2040.writeUint32(base + FBDIV_INT, 125);
  rp2040.writeUint32(base + PRIM, (6 << 16) | (2 << 12));
}

describe.each([
  { name: 'PLL_SYS', base: PLL_SYS_BASE, pll: (r: RP2040) => r.pllSys },
  { name: 'PLL_USB', base: PLL_USB_BASE, pll: (r: RP2040) => r.pllUsb },
])('RPPLL($name): 전원과 LOCK', ({ base, pll }) => {
  it('리셋 직후에는 꺼져 있어 LOCK이 0이고 주파수가 0이다', () => {
    const rp2040 = new RP2040(new MockClock());
    configure(rp2040, base);
    expect(rp2040.readUint32(base + CS) & CS_LOCK).toEqual(0);
    expect(pll(rp2040).frequency).toEqual(0);
  });

  it('PWR을 0으로 쓰면 바로 LOCK이 1이 되고 주파수가 나온다', () => {
    const rp2040 = new RP2040(new MockClock());
    configure(rp2040, base);
    rp2040.writeUint32(base + PWR, 0);
    expect(rp2040.readUint32(base + CS) & CS_LOCK).toEqual(CS_LOCK);
    expect(pll(rp2040).frequency).toEqual(125 * MHz);
  });

  it.each([
    { bit: 'PD', value: PWR_PD },
    { bit: 'VCOPD', value: PWR_VCOPD },
  ])('BYPASS가 0일 때 $bit 비트가 1이면 LOCK이 0이고 주파수가 0이다', ({ value }) => {
    const rp2040 = new RP2040(new MockClock());
    configure(rp2040, base);
    rp2040.writeUint32(base + PWR, value);
    expect(rp2040.readUint32(base + CS) & CS_LOCK).toEqual(0);
    expect(pll(rp2040).frequency).toEqual(0);
  });

  it('LOCK은 읽기 전용이라 CS에 써도 바뀌지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(base + CS, CS_LOCK | 1);
    expect(rp2040.readUint32(base + CS) & CS_LOCK).toEqual(0);
  });

  it('PWR 쓰기와 FBDIV 쓰기는 onChange로 알린다', () => {
    const rp2040 = new RP2040(new MockClock());
    const listener = vi.fn();
    pll(rp2040).onChange(listener);
    rp2040.writeUint32(base + PWR, 0);
    rp2040.writeUint32(base + FBDIV_INT, 100);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('앞 리스너가 예외를 던져도 뒤 리스너를 부르고 첫 예외를 다시 던진다', () => {
    const rp2040 = new RP2040(new MockClock());
    const first = new Error('첫 리스너');
    const second = vi.fn();
    pll(rp2040).onChange(() => {
      throw first;
    });
    pll(rp2040).onChange(() => {
      throw new Error('둘째 리스너');
    });
    pll(rp2040).onChange(second);
    expect(() => rp2040.writeUint32(base + PWR, 0)).toThrow(first);
    expect(second).toHaveBeenCalledTimes(1);
    // 상태는 이미 바뀌었다
    expect(rp2040.readUint32(base + CS) & CS_LOCK).toEqual(CS_LOCK);
  });

  it('PD를 켠 PLL running은 false이고 PD·VCOPD를 모두 끄면 true다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(pll(rp2040).running).toEqual(false);
    rp2040.writeUint32(base + PWR, 0);
    expect(pll(rp2040).running).toEqual(true);
    rp2040.writeUint32(base + PWR, PWR_VCOPD);
    expect(pll(rp2040).running).toEqual(false);
  });
});

/** FC0로 PLL 출력을 재서 상태와 kHz를 돌려준다. */
function measure(rp2040: RP2040, src: number) {
  rp2040.writeUint32(FC0_SRC, src);
  return {
    status: rp2040.readUint32(FC0_STATUS),
    khz: rp2040.readUint32(FC0_RESULT) >>> 5,
  };
}

// 기준 클록은 12 MHz / REFDIV 2 = 6 MHz다. 일반 출력은 125 MHz다.
describe.each([
  { name: 'PLL_SYS', base: PLL_SYS_BASE, src: 1, pll: (r: RP2040) => r.pllSys },
  { name: 'PLL_USB', base: PLL_USB_BASE, src: 2, pll: (r: RP2040) => r.pllUsb },
])('RPPLL($name): BYPASS와 VCOPD 조합', ({ base, src, pll }) => {
  /** FBDIV·PRIM을 쓰고 REFDIV 2와 지정한 BYPASS, PWR로 맞춘다. */
  function setup(rp2040: RP2040, { bypass, pwr }: { bypass: boolean; pwr: number }) {
    configure(rp2040, base);
    rp2040.writeUint32(base + CS, 2 | (bypass ? CS_BYPASS : 0));
    rp2040.writeUint32(base + PWR, pwr);
  }

  it.each([
    {
      조합: 'PD=0 VCOPD=0 BYPASS=0',
      bypass: false,
      pwr: 0,
      hz: 62_500_000,
      lock: true,
      running: true,
      khz: 62_500,
    },
    {
      조합: 'PD=0 VCOPD=0 BYPASS=1',
      bypass: true,
      pwr: 0,
      hz: 6 * MHz,
      lock: true,
      running: true,
      khz: 6_000,
    },
    {
      조합: 'PD=0 VCOPD=1 BYPASS=1',
      bypass: true,
      pwr: PWR_VCOPD,
      hz: 6 * MHz,
      lock: false,
      running: true,
      khz: 6_000,
    },
    {
      조합: 'PD=0 VCOPD=1 BYPASS=0',
      bypass: false,
      pwr: PWR_VCOPD,
      hz: 0,
      lock: false,
      running: false,
      khz: undefined,
    },
    {
      조합: 'PD=1 VCOPD=0 BYPASS=1',
      bypass: true,
      pwr: PWR_PD,
      hz: 0,
      lock: false,
      running: false,
      khz: undefined,
    },
    {
      조합: 'PD=1 VCOPD=1 BYPASS=1',
      bypass: true,
      pwr: PWR_PD | PWR_VCOPD,
      hz: 0,
      lock: false,
      running: false,
      khz: undefined,
    },
  ])('$조합: 주파수·LOCK·running·FC0', ({ bypass, pwr, hz, lock, running, khz }) => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040, { bypass, pwr });
    expect(pll(rp2040).frequency).toEqual(hz);
    expect((rp2040.readUint32(base + CS) & CS_LOCK) !== 0).toEqual(lock);
    expect(pll(rp2040).running).toEqual(running);
    const result = measure(rp2040, src);
    if (khz === undefined) {
      expect(result).toEqual({ status: FC0_DONE_DIED, khz: 0 });
    } else {
      expect(result).toEqual({ status: FC0_DONE_PASS, khz });
    }
  });

  it('BYPASS를 끄면 VCOPD가 1인 PLL은 기준 클록에서 0 Hz로 돌아간다', () => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040, { bypass: true, pwr: PWR_VCOPD });
    expect(pll(rp2040).frequency).toEqual(6 * MHz);
    rp2040.writeUint32(base + CS, 2);
    expect(pll(rp2040).frequency).toEqual(0);
    expect(pll(rp2040).running).toEqual(false);
    expect(measure(rp2040, src).status).toEqual(FC0_DONE_DIED);
  });

  it('VCOPD가 1일 때 BYPASS를 켜거나 끄면 onChange로 알리고 주파수가 따라간다', () => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040, { bypass: false, pwr: PWR_VCOPD });
    const frequencies: number[] = [];
    pll(rp2040).onChange(() => frequencies.push(pll(rp2040).frequency));
    rp2040.writeUint32(base + CS, 2 | CS_BYPASS);
    rp2040.writeUint32(base + CS, 2);
    expect(frequencies).toEqual([6 * MHz, 0]);
  });

  it('BYPASS인 PLL을 clk_sys가 쓰면 VCOPD를 켜도 기준 클록을 따른다', () => {
    const rp2040 = new RP2040(new MockClock());
    setup(rp2040, { bypass: true, pwr: PWR_VCOPD });
    rp2040.writeUint32(CLK_REF_CTRL, 0x2);
    rp2040.writeUint32(CLK_SYS_CTRL, base === PLL_SYS_BASE ? 0x1 : 0x1 | (1 << 5));
    expect(rp2040.clocks.frequency('sys')).toEqual(6 * MHz);
  });
});

describe('RPPLL: 클록 트리', () => {
  it('clk_sys가 쓰는 PLL을 끄면 clk_sys는 마지막 값을 유지한다', () => {
    const rp2040 = new RP2040(new MockClock());
    configure(rp2040, PLL_SYS_BASE);
    rp2040.writeUint32(PLL_SYS_BASE + PWR, 0);
    rp2040.writeUint32(CLK_REF_CTRL, 0x2);
    rp2040.writeUint32(CLK_SYS_CTRL, 0x1);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
    rp2040.writeUint32(PLL_SYS_BASE + PWR, PWR_PD);
    expect(rp2040.clocks.frequency('sys')).toEqual(125 * MHz);
  });
});

describe.each([
  { pll: 'PLL_SYS', base: PLL_SYS_BASE },
  { pll: 'PLL_USB', base: PLL_USB_BASE },
])('RPPLL($pll): CS.LOCK이 서도 부호 없는 값으로 읽는다', ({ base }) => {
  it('LOCK이 켜지면 CS가 bit 31을 포함한 부호 없는 값이다', () => {
    const rp2040 = new RP2040(new MockClock());
    configure(rp2040, base);
    rp2040.writeUint32(base + PWR, 0);
    expect(rp2040.readUint32(base + CS)).toBe(0x80000001);
  });
});
