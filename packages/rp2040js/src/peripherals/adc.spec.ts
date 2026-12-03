import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

const ADC_BASE = 0x4004c000;
const CS = ADC_BASE + 0x00;
const FCS = ADC_BASE + 0x08;
const FIFO = ADC_BASE + 0x0c;
const DIV = ADC_BASE + 0x10;
const INTR = ADC_BASE + 0x14;
const INTE = ADC_BASE + 0x18;
const INTF = ADC_BASE + 0x1c;
const INTS = ADC_BASE + 0x20;
/** 원자적 set·clear 별칭(데이터시트 §2.1.2). 레지스터 주소에 더한다. */
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

const CLOCKS_BASE = 0x40008000;
const CLK_ADC_CTRL = CLOCKS_BASE + 0x60;
/** CLK_ADC_CTRL.ENABLE | AUXSRC = xosc_clksrc: clk_adc = XOSC 12 MHz */
const CLK_ADC_XOSC = (1 << 11) | (0x3 << 5);

const CS_EN = 1 << 0;
const CS_START_ONE = 1 << 2;
const CS_TS_EN = 1 << 1;
const CS_START_MANY = 1 << 3;
const CS_READY = 1 << 8;
const CS_ERR_STICKY = 1 << 10;
const CS_AINSEL_SHIFT = 12;
const CS_RROBIN_SHIFT = 16;

const FCS_EN = 1 << 0;
const FCS_SHIFT = 1 << 1;
const FCS_DREQ_EN = 1 << 3;
const FCS_THRESH_SHIFT = 24;
const FCS_FULL = 1 << 9;
const FCS_UNDER = 1 << 10;
const FCS_OVER = 1 << 11;
const FCS_LEVEL_SHIFT = 16;

/** 기본 clk_adc 48 MHz에서 변환 1회의 소요 시간(µs). 96 clk_adc 주기다. */
const SAMPLE_US = 2;

function fifoLevel(rp2040: RP2040) {
  return (rp2040.readUint32(FCS) >>> FCS_LEVEL_SHIFT) & 0xf;
}

describe('RPADC', () => {
  it('라운드로빈은 RROBIN에 켜진 채널을 차례로 변환한다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const channels: number[] = [];
    const onADCRead = rp2040.adc.onADCRead;
    rp2040.adc.onADCRead = (channel) => {
      channels.push(channel);
      onADCRead(channel);
    };
    // AINSEL=1에서 시작해 채널 1, 2를 번갈아 변환한다
    rp2040.writeUint32(
      CS,
      (0b00110 << CS_RROBIN_SHIFT) | (1 << CS_AINSEL_SHIFT) | CS_START_MANY | CS_EN,
    );
    clock.advance(SAMPLE_US * 3);
    expect(channels.slice(0, 4)).toEqual([1, 2, 1, 2]);
  });

  // RROBIN은 변환이 끝나면 AINSEL이 켜진 다음 입력으로 돈다고 적는다(§4.9.2.1, 535쪽). 채널 4 다음은 채널 0이다.
  it('라운드로빈은 채널 4 다음에 채널 0으로 돌아온다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const channels: number[] = [];
    const onADCRead = rp2040.adc.onADCRead;
    rp2040.adc.onADCRead = (channel) => {
      channels.push(channel);
      onADCRead(channel);
    };
    rp2040.writeUint32(CS, (0b11111 << CS_RROBIN_SHIFT) | CS_START_MANY | CS_EN);
    clock.advance(SAMPLE_US * 6);
    expect(channels.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 0, 1]);
  });

  it('RROBIN이 채널 0과 4만 켜면 두 채널을 번갈아 변환한다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const channels: number[] = [];
    const onADCRead = rp2040.adc.onADCRead;
    rp2040.adc.onADCRead = (channel) => {
      channels.push(channel);
      onADCRead(channel);
    };
    rp2040.writeUint32(CS, (0b10001 << CS_RROBIN_SHIFT) | CS_START_MANY | CS_EN);
    clock.advance(SAMPLE_US * 4);
    expect(channels.slice(0, 5)).toEqual([0, 4, 0, 4, 0]);
  });

  // 표 590(540쪽): RESULT는 비트 11:0이다.
  it('RESULT는 12비트만 돌려준다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.adc.completeADCRead(0x1abc, false);
    expect(rp2040.readUint32(ADC_BASE + 0x04)).toBe(0xabc);
  });

  it('FIFO는 8개 결과를 넘치지 않고 담는다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(FCS, FCS_EN);
    for (let i = 0; i < 8; i++) {
      rp2040.writeUint32(CS, CS_START_ONE | CS_EN);
      clock.advance(SAMPLE_US);
    }
    const fcs = rp2040.readUint32(FCS);
    expect(fifoLevel(rp2040)).toEqual(8);
    expect(fcs & FCS_FULL).toBeTruthy();
    expect(fcs & FCS_OVER).toBeFalsy();
  });

  it('CS.ERR_STICKY에 1을 쓰면 그 비트가 지워진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.adc.completeADCRead(0, true);
    expect(rp2040.readUint32(CS) & CS_ERR_STICKY).toBeTruthy();
    rp2040.writeUint32(CS, CS_ERR_STICKY);
    expect(rp2040.readUint32(CS) & CS_ERR_STICKY).toBeFalsy();
  });

  it('CS.ERR_STICKY 쓰기는 FCS.UNDER를 지우지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.readUint32(FIFO); // 빈 FIFO 읽기로 UNDER 설정
    expect(rp2040.readUint32(FCS) & FCS_UNDER).toBeTruthy();
    rp2040.writeUint32(CS, CS_ERR_STICKY);
    expect(rp2040.readUint32(FCS) & FCS_UNDER).toBeTruthy();
  });
});

describe('RPADC: clk_adc와 변환 시간', () => {
  // 데이터시트 §4.9.2.1: 변환 한 번은 96 clk_adc 주기다. 48 MHz에서 2 µs, 12 MHz에서 8 µs다.
  const adcXosc = (rp2040: RP2040) => rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_XOSC);
  it.each([
    { state: '기본값 48 MHz', setup: () => {}, us: 2 },
    { state: 'XOSC 12 MHz', setup: adcXosc, us: 8 },
  ])('단일 변환은 $us µs 뒤 READY가 켜진다(clk_adc $state)', ({ setup, us }) => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    setup(rp2040);
    expect(rp2040.adc.sampleTime).toBe(us);
    rp2040.writeUint32(CS, CS_START_ONE | CS_EN);
    clock.advance(us - 0.01);
    expect(rp2040.readUint32(CS) & CS_READY).toBeFalsy();
    clock.advance(0.02);
    expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
  });

  it('변환 중에 clk_adc가 바뀌면 진행 중인 변환은 이전 시간을 쓰고 다음 변환부터 새 시간을 쓴다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(CS, CS_START_ONE | CS_EN);
    clock.advance(1);
    adcXosc(rp2040);
    clock.advance(1.01);
    expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
    rp2040.writeUint32(CS, CS_START_ONE | CS_EN);
    clock.advance(7.99);
    expect(rp2040.readUint32(CS) & CS_READY).toBeFalsy();
    clock.advance(0.02);
    expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
  });
});

describe('RPADC: clk_adc와 다중 변환 간격', () => {
  // 데이터시트 §4.9.2.2: DIV를 쓰면 1 + INT + FRAC/256 clk_adc 주기마다 트리거가 온다.
  // 변환(96주기) 중에 온 트리거는 무시하므로 간격은 ceil(96 / divider) × divider 주기다.
  const adcXosc = (rp2040: RP2040) => rp2040.writeUint32(CLK_ADC_CTRL, CLK_ADC_XOSC);
  it.each([
    { state: '기본값 48 MHz', setup: () => {}, int: 959, periodUs: 20, period: '20' },
    { state: 'XOSC 12 MHz', setup: adcXosc, int: 959, periodUs: 80, period: '80' },
    // 이슈 #5의 세 경우
    { state: 'XOSC 12 MHz(트리거 2번째마다)', setup: adcXosc, int: 59, periodUs: 10, period: '10' },
    {
      state: '기본값 48 MHz(트리거 2번째마다)',
      setup: () => {},
      int: 59,
      periodUs: 2.5,
      period: '2.5',
    },
    {
      state: '기본값 48 MHz(트리거 2번째마다)',
      setup: () => {},
      int: 47,
      periodUs: 2,
      period: '2',
    },
    // divider 96은 매 트리거를 받는 가장 작은 값, 95는 트리거 하나를 건너뛰는 첫 값이다.
    // 변환이 끝나는 96주기째 트리거를 받는다는 가정에 따른 값이다. 데이터시트에 경계 규칙이 없다.
    { state: 'XOSC 12 MHz(매 트리거)', setup: adcXosc, int: 95, periodUs: 8, period: '8' },
    {
      state: 'XOSC 12 MHz(트리거 2번째마다)',
      setup: adcXosc,
      int: 94,
      periodUs: 190 / 12,
      period: '190/12',
    },
    // INT 0은 하드웨어의 DIV = 0(연속 변환)을 대표한다. 96주기마다 변환한다.
    { state: 'XOSC 12 MHz(연속 변환)', setup: adcXosc, int: 0, periodUs: 8, period: '8' },
    // FRAC은 평균 divider로 계산한다. 960.5주기다.
    {
      state: '기본값 48 MHz(FRAC 128)',
      setup: () => {},
      int: 959,
      frac: 128,
      periodUs: 960.5 / 48,
      period: '960.5/48',
    },
  ])(
    'clk_adc $state, DIV INT $int → $period µs마다 변환을 시작한다',
    ({ setup, int, frac = 0, periodUs }) => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      setup(rp2040);
      const starts: number[] = [];
      const onADCRead = rp2040.adc.onADCRead;
      rp2040.adc.onADCRead = (channel) => {
        starts.push(clock.micros);
        onADCRead(channel);
      };
      rp2040.writeUint32(DIV, (int << 8) | frac);
      rp2040.writeUint32(CS, CS_START_MANY | CS_EN);
      // 190/12 µs처럼 나누어떨어지지 않는 간격이 있어 근삿값으로 비교한다.
      const near = (us: number) => expect.closeTo(us, 6);
      clock.advance(periodUs * 2 - 0.01);
      expect(starts).toEqual([0, near(periodUs)]);
      clock.advance(0.02);
      expect(starts).toEqual([0, near(periodUs), near(periodUs * 2)]);
    },
  );
});

/** 기본 clk_adc 48 MHz에서 DIV INT `div`로 다중 변환을 켜고 onADCRead 호출 시각(µs)을 기록한다. */
function startMultiShot(div = 959) {
  const clock = new MockClock();
  const rp2040 = new RP2040(clock);
  const starts: number[] = [];
  const onADCRead = rp2040.adc.onADCRead;
  rp2040.adc.onADCRead = (channel) => {
    starts.push(clock.micros);
    onADCRead(channel);
  };
  rp2040.writeUint32(DIV, div << 8);
  rp2040.writeUint32(CS, CS_START_MANY | CS_EN);
  return { clock, rp2040, starts };
}

describe('RPADC: 다중 변환 알람과 진행 중 변환', () => {
  // 데이터시트 §4.9.2.2: 변환 중에 온 트리거는 무시한다.
  // 기본 clk_adc 48 MHz·DIV INT 959는 20 µs 간격이다. 첫 변환이 2 µs에 끝나면 다음 시작 알람은 20 µs다.

  it.each([
    {
      // 이슈 #7의 재현 경로. START_MANY를 끌 때 20 µs 알람이 취소되는지 본다.
      state: 'START_MANY를 껐다가 켜서',
      restart: (rp2040: RP2040, clock: MockClock) => {
        clock.advance(5);
        rp2040.writeUint32(CS, CS_EN);
        clock.advance(14);
        rp2040.writeUint32(CS, CS_START_MANY | CS_EN);
      },
    },
    {
      // 20 µs 알람이 변환 중에 발화해도 무시하는지 본다. CS 쓰기로는 알람 대기 중에 변환을 시작할 수 없어
      // 공개 메서드로 시작한다.
      state: 'startADCRead()를 불러',
      restart: (rp2040: RP2040, clock: MockClock) => {
        clock.advance(19);
        rp2040.adc.startADCRead();
      },
    },
  ])(
    '$state 19 µs에 시작한 변환은 20 µs 알람에 다시 시작되지 않고 39 µs에 다음 변환을 시작한다',
    ({ restart }) => {
      const { clock, rp2040, starts } = startMultiShot();
      restart(rp2040, clock);
      clock.advance(1.99); // 20.99 µs
      expect(starts).toEqual([0, 19]);
      expect(rp2040.readUint32(CS) & CS_READY).toBeFalsy();
      clock.advance(0.02); // 21.01 µs: 19 µs에 시작한 변환이 2 µs 뒤 끝났다
      expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
      clock.advance(18);
      expect(starts).toEqual([0, 19, expect.closeTo(39, 6)]);
    },
  );

  it('START_MANY를 끄면 예약된 알람이 무효가 되어 EN 없이 다시 켜도 변환을 시작하지 않는다', () => {
    const { clock, rp2040, starts } = startMultiShot();
    clock.advance(5);
    rp2040.writeUint32(CS, CS_EN);
    clock.advance(5);
    rp2040.writeUint32(CS, CS_START_MANY);
    clock.advance(20);
    expect(starts).toEqual([0]);
  });
});

describe('RPADC: CS 제어 비트와 다중 변환', () => {
  // 데이터시트 §4.9.6 표 589: START_MANY는 "Continuously perform conversions whilst this bit is 1"이다.
  // START_ONCE는 "Ignored if start_many is asserted"다. EN은 "Power on ADC and enable its clock"이다.

  it.each([
    // DIV INT 959는 20 µs 간격이다. 첫 변환이 2 µs에 끝나고 다음 시작 알람은 20 µs다.
    { state: '다음 변환을 기다리는 중(DIV INT 959)', div: 959, offAt: 5, periodUs: 20 },
    { state: '변환 중(DIV INT 959)', div: 959, offAt: 1, periodUs: 20 },
    // DIV 0은 변환이 끝나자마자 다음 변환을 시작하는 경로다.
    { state: '변환 중(DIV 0)', div: 0, offAt: 1, periodUs: SAMPLE_US },
  ])(
    '$state EN을 끄면 다중 변환이 멈추고, 다시 켜면 그 시점부터 다중 변환을 이어간다',
    ({ div, offAt, periodUs }) => {
      const { clock, rp2040, starts } = startMultiShot(div);
      clock.advance(offAt);
      rp2040.writeUint32(CS, CS_START_MANY);
      clock.advance(30 - offAt);
      expect(starts).toEqual([0]);
      // EN을 켜면 바로 변환을 시작한다고 본다.
      // 데이터시트 §4.9.2는 EN 뒤 짧은 power-up을 거쳐 READY가 켜진다고 쓰지만 주기 수는 없다.
      rp2040.writeUint32(CS, CS_START_MANY | CS_EN);
      clock.advance(periodUs + 0.01);
      expect(starts).toEqual([0, 30, expect.closeTo(30 + periodUs, 6)]);
    },
  );

  it.each([
    {
      state: 'AINSEL만 바꿔 CS를 다시 써도',
      value: CS_START_MANY | CS_EN | (1 << CS_AINSEL_SHIFT),
    },
    { state: 'START_ONE을 써도', value: CS_START_MANY | CS_EN | CS_START_ONE },
  ])('START_MANY가 켜진 상태에서 $state 변환을 더 시작하지 않는다', ({ value }) => {
    const { clock, rp2040, starts } = startMultiShot();
    clock.advance(5);
    rp2040.writeUint32(CS, value);
    clock.advance(15.01);
    expect(starts).toEqual([0, 20]);
  });

  it.each([
    // DIV 0은 바로 다시 시작하면 재귀가 끝나지 않는 경로다. 간격은 96 clk_adc 주기다.
    { div: 0, periodUs: SAMPLE_US },
    // divider가 96의 약수가 아니면 waitCycles가 0보다 크다. 기본 onADCRead와 같은 간격이어야 한다.
    { div: 959, periodUs: 20 },
    { div: 4, periodUs: 100 / 48 },
  ])(
    'onADCRead가 completeADCRead()를 바로 불러도 DIV INT $div 다중 변환이 $periodUs µs마다 시작한다',
    ({ div, periodUs }) => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      const starts: number[] = [];
      rp2040.adc.onADCRead = () => {
        starts.push(clock.micros);
        rp2040.adc.completeADCRead(0, false);
      };
      rp2040.writeUint32(DIV, div << 8);
      rp2040.writeUint32(CS, CS_START_MANY | CS_EN);
      clock.advance(periodUs * 2.5);
      const near = (us: number) => expect.closeTo(us, 6);
      expect(starts).toEqual([0, near(periodUs), near(periodUs * 2)]);
    },
  );
});

describe('RPADC: 원자적 쓰기와 onADCRead 예외', () => {
  it('START_ONE은 읽으면 0이라 단일 변환 뒤 원자적 clear가 변환을 다시 시작하지 않는다', () => {
    // pico-sdk adc_read()는 원자적 set으로 START_ONCE를 쓴다. 데이터시트 §4.9.6 표 589: START_ONCE는 self-clearing이다.
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const starts: number[] = [];
    const onADCRead = rp2040.adc.onADCRead;
    rp2040.adc.onADCRead = (channel) => {
      starts.push(clock.micros);
      onADCRead(channel);
    };
    rp2040.writeUint32(CS, CS_EN);
    rp2040.writeUint32(CS + ATOMIC_SET, CS_START_ONE);
    expect(rp2040.readUint32(CS) & CS_START_ONE).toBe(0);
    clock.advance(SAMPLE_US * 2);
    rp2040.writeUint32(CS + ATOMIC_CLEAR, CS_START_MANY);
    clock.advance(SAMPLE_US + 1);
    expect(starts).toEqual([0]);
  });

  it.each([
    {
      flag: 'CS.ERR_STICKY',
      setup: (rp2040: RP2040) => rp2040.adc.completeADCRead(0, true),
      address: CS + ATOMIC_SET,
      value: CS_TS_EN,
      read: (rp2040: RP2040) => rp2040.readUint32(CS) & CS_ERR_STICKY,
    },
    {
      flag: 'FCS.OVER',
      setup: (rp2040: RP2040) => {
        rp2040.writeUint32(FCS, FCS_EN);
        for (let i = 0; i < 9; i++) rp2040.adc.completeADCRead(0, false);
      },
      address: FCS + ATOMIC_SET,
      value: FCS_SHIFT,
      read: (rp2040: RP2040) => rp2040.readUint32(FCS) & FCS_OVER,
    },
    {
      flag: 'FCS.UNDER',
      setup: (rp2040: RP2040) => {
        rp2040.writeUint32(FCS, FCS_EN | FCS_SHIFT);
        rp2040.readUint32(FIFO); // 빈 FIFO 읽기로 UNDER 설정
      },
      address: FCS + ATOMIC_CLEAR,
      value: FCS_SHIFT,
      read: (rp2040: RP2040) => rp2040.readUint32(FCS) & FCS_UNDER,
    },
  ])(
    '원자적 쓰기로 다른 비트를 바꿔도 $flag 비트는 지워지지 않는다',
    ({ setup, address, value, read }) => {
      // WC 비트는 쓴 값에 1이 있을 때만 지운다. 원자적 쓰기는 읽은 값을 다시 쓰므로 쓴 원래 값으로 판정한다.
      const rp2040 = new RP2040(new MockClock());
      setup(rp2040);
      expect(read(rp2040)).toBeTruthy();
      rp2040.writeUint32(address, value);
      expect(read(rp2040)).toBeTruthy();
    },
  );

  it('원자적 clear로 CS.ERR_STICKY에 1을 쓰면 그 비트가 지워진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.adc.completeADCRead(0, true);
    rp2040.writeUint32(CS + ATOMIC_CLEAR, CS_ERR_STICKY);
    expect(rp2040.readUint32(CS) & CS_ERR_STICKY).toBeFalsy();
  });

  it('일반 쓰기로 FCS.OVER·UNDER에 1을 쓰면 그 비트가 지워진다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(FCS, FCS_EN);
    rp2040.readUint32(FIFO); // 빈 FIFO 읽기로 UNDER 설정
    for (let i = 0; i < 9; i++) rp2040.adc.completeADCRead(0, false);
    expect(rp2040.readUint32(FCS) & (FCS_OVER | FCS_UNDER)).toBe(FCS_OVER | FCS_UNDER);
    rp2040.writeUint32(FCS, FCS_EN | FCS_OVER | FCS_UNDER);
    expect(rp2040.readUint32(FCS) & (FCS_OVER | FCS_UNDER)).toBe(0);
  });

  it('onADCRead가 예외를 던지면 그 예외를 전달하고 ADC는 다음 변환을 받는다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const onADCRead = rp2040.adc.onADCRead;
    rp2040.adc.onADCRead = () => {
      throw new Error('채널 읽기 실패');
    };
    expect(() => rp2040.writeUint32(CS, CS_START_ONE | CS_EN)).toThrow('채널 읽기 실패');
    expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
    rp2040.adc.onADCRead = onADCRead;
    rp2040.writeUint32(CS, CS_START_ONE | CS_EN);
    expect(rp2040.readUint32(CS) & CS_READY).toBeFalsy();
    clock.advance(SAMPLE_US + 0.01);
    expect(rp2040.readUint32(CS) & CS_READY).toBeTruthy();
  });
});

describe('RPADC: FCS와 DMA 요청(DREQ)', () => {
  const THRESH_1 = 1 << FCS_THRESH_SHIFT;
  const THRESH_2 = 2 << FCS_THRESH_SHIFT;

  // fcs로 FIFO를 설정한 뒤 변환 결과 1개를 채운다.
  function setupOneSample(fcs: number) {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(FCS, fcs);
    rp2040.writeUint32(CS, CS_EN | CS_START_ONE);
    clock.advance(SAMPLE_US + 1);
    expect(fifoLevel(rp2040)).toBe(1);
    return rp2040;
  }
  const adcDreq = (rp2040: RP2040) => rp2040.dreq.isHigh(DREQChannel.DREQ_ADC);

  // 데이터시트 §4.9.6 FCS: DREQ_EN이 1이면 FIFO 수준이 THRESH 이상일 때 DMA 요청을 낸다.
  it('FIFO에 이미 THRESH 이상이 차 있을 때 DREQ_EN을 켜면 DMA 요청을 낸다', () => {
    const rp2040 = setupOneSample(FCS_EN | THRESH_1);
    expect(adcDreq(rp2040)).toBe(false);
    rp2040.writeUint32(FCS, FCS_EN | FCS_DREQ_EN | THRESH_1);
    expect(adcDreq(rp2040)).toBe(true);
  });

  it('DREQ_EN을 끄면 DMA 요청을 내린다', () => {
    const rp2040 = setupOneSample(FCS_EN | FCS_DREQ_EN | THRESH_1);
    expect(adcDreq(rp2040)).toBe(true);
    rp2040.writeUint32(FCS, FCS_EN | THRESH_1);
    expect(adcDreq(rp2040)).toBe(false);
  });

  it('THRESH를 FIFO 수준보다 크게 바꾸면 DMA 요청을 내린다', () => {
    const rp2040 = setupOneSample(FCS_EN | FCS_DREQ_EN | THRESH_1);
    expect(adcDreq(rp2040)).toBe(true);
    rp2040.writeUint32(FCS, FCS_EN | FCS_DREQ_EN | THRESH_2);
    expect(adcDreq(rp2040)).toBe(false);
  });
});

describe('RPADC: FIFO 인터럽트 라인', () => {
  const THRESH_2 = 2 << FCS_THRESH_SHIFT;

  // 변환 결과를 정확히 count개 채우고 ADC_FIFO IRQ 라인의 마지막 레벨을 기록한다.
  // Nvic의 라인 레벨은 비공개라 setInterrupt 호출을 가로채 관찰한다.
  function setup(count: number) {
    const rp2040 = new RP2040(new MockClock());
    const line = { level: false };
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.ADC_FIFO) {
        line.level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(FCS, FCS_EN | THRESH_2);
    rp2040.writeUint32(INTE, 1);
    for (let i = 0; i < count; i++) {
      rp2040.adc.completeADCRead(0, false);
    }
    return { rp2040, line };
  }

  // 데이터시트 §4.9.2.6: FIFO를 FCS.THRESH보다 낮게 비우면 인터럽트가 지워진다.
  it('FIFO 수준이 THRESH와 같으면 IRQ 라인이 유지되고 THRESH보다 낮아지면 내려간다', () => {
    const { rp2040, line } = setup(3);
    expect(fifoLevel(rp2040)).toBe(3);
    expect(line.level).toBe(true);
    rp2040.readUint32(FIFO);
    expect(fifoLevel(rp2040)).toBe(2);
    expect(line.level).toBe(true);
    rp2040.readUint32(FIFO);
    expect(fifoLevel(rp2040)).toBe(1);
    expect(line.level).toBe(false);
  });

  // 데이터시트 §4.9.2.6: INTR은 FIFO 수준이 THRESH 이상일 때 켜지고, INTS는 INTE·INTF를 반영한다.
  it('INTR은 FIFO 수준을 따르고 INTE·INTF는 INTS에만 섞인다', () => {
    const { rp2040, line } = setup(2);
    expect(rp2040.readUint32(INTR)).toBe(1);
    expect(rp2040.readUint32(INTS)).toBe(1);
    rp2040.writeUint32(INTE, 0);
    expect(rp2040.readUint32(INTS)).toBe(0);
    expect(line.level).toBe(false);
    rp2040.writeUint32(INTF, 1);
    expect(rp2040.readUint32(INTR)).toBe(1);
    expect(rp2040.readUint32(INTS)).toBe(1);
    expect(line.level).toBe(true);
    rp2040.readUint32(FIFO);
    expect(rp2040.readUint32(INTR)).toBe(0);
    expect(rp2040.readUint32(INTS)).toBe(1);
  });

  it('INTR 쓰기는 값을 바꾸지 않고, 리셋하면 INTE·INTF가 0이 되며 라인이 내려간다', () => {
    const { rp2040, line } = setup(2);
    rp2040.writeUint32(INTR, 1);
    expect(rp2040.readUint32(INTR)).toBe(1);
    rp2040.writeUint32(INTF, 1);
    rp2040.adc.reset();
    expect([INTE, INTF].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0]);
    expect(line.level).toBe(false);
  });
});
