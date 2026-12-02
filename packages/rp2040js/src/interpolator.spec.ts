import { describe, expect, it } from 'vitest';
import { Interpolator } from './interpolator.js';

// SIO 보간기 블록 안의 상대 오프셋(§2.3.1.12)
const ACCUM0 = 0x00;
const ACCUM1 = 0x04;
const BASE0 = 0x08;
const BASE1 = 0x0c;
const BASE2 = 0x10;
const POP_LANE0 = 0x14;
const POP_LANE1 = 0x18;
const POP_FULL = 0x1c;
const PEEK_LANE0 = 0x20;
const PEEK_LANE1 = 0x24;
const PEEK_FULL = 0x28;
const CTRL_LANE0 = 0x2c;
const CTRL_LANE1 = 0x30;
const ACCUM0_ADD = 0x34;
const ACCUM1_ADD = 0x38;
const BASE_1AND0 = 0x3c;

interface Ctrl {
  shift?: number;
  maskLSB?: number;
  maskMSB?: number;
  signed?: boolean;
  crossInput?: boolean;
  crossResult?: boolean;
  addRaw?: boolean;
  forceMSB?: number;
  blend?: boolean;
  clamp?: boolean;
}

/** Pico SDK의 `interp_default_config()`처럼 마스크 31:0을 기본으로 CTRL 값을 만든다(표 59·60). */
function ctrl(config: Ctrl = {}) {
  return (
    (((config.shift ?? 0) & 0b11111) |
      (((config.maskLSB ?? 0) & 0b11111) << 5) |
      (((config.maskMSB ?? 31) & 0b11111) << 10) |
      (Number(config.signed ?? false) << 15) |
      (Number(config.crossInput ?? false) << 16) |
      (Number(config.crossResult ?? false) << 17) |
      (Number(config.addRaw ?? false) << 18) |
      ((config.forceMSB ?? 0) << 19) |
      (Number(config.blend ?? false) << 21) |
      (Number(config.clamp ?? false) << 22)) >>>
    0
  );
}

function read(interp: Interpolator, offset: number) {
  const value = interp.read(offset);
  if (value === undefined) {
    throw new Error(`읽을 수 없는 오프셋: 0x${offset.toString(16)}`);
  }
  return value;
}

const s32 = (value: number) => value | 0;
const hex = (value: number) => value.toString(16).padStart(8, '0');

describe('Interpolator 데이터시트 예제(§2.3.1.6~2.3.1.9)', () => {
  it('lane0 POP을 반복하면 BASE0만큼 늘어나는 9단 표를 만든다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl());
    interp0.write(ACCUM0, 0);
    interp0.write(BASE0, 9);

    const results = Array.from({ length: 10 }, () => read(interp0, POP_LANE0));

    expect(results).toEqual([9, 18, 27, 36, 45, 54, 63, 72, 81, 90]);
  });

  it('ACCUM0 = 0xdeadbeef를 8만큼 밀고 비트 7:4를 마스크해 부호 확장하면 0xffffffb0이다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(ACCUM0, 0xdeadbeef);
    interp0.write(CTRL_LANE0, ctrl({ shift: 8, maskLSB: 4, maskMSB: 7, signed: true }));

    expect(read(interp0, ACCUM0_ADD)).toBe(0xffffffb0);
  });

  it('ACCUM0_ADD를 읽으면 BASE를 더하지 않은 lane 값이 니블마다 나온다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(ACCUM0, 0x1234abcd);
    interp0.write(BASE0, 0x1000); // 더해지면 안 된다
    const nibbles = (signed: boolean) =>
      Array.from({ length: 8 }, (_, i) => {
        interp0.write(CTRL_LANE0, ctrl({ maskLSB: i * 4, maskMSB: i * 4 + 3, signed }));
        return hex(read(interp0, ACCUM0_ADD));
      });

    expect(nibbles(false)).toEqual([
      '0000000d',
      '000000c0',
      '00000b00',
      '0000a000',
      '00040000',
      '00300000',
      '02000000',
      '10000000',
    ]);
    expect(nibbles(true)).toEqual([
      'fffffffd',
      'ffffffc0',
      'fffffb00',
      'ffffa000',
      '00040000',
      '00300000',
      '02000000',
      '10000000',
    ]);
  });

  it('CROSS_RESULT를 둘 다 켜면 POP이 두 누산기의 값을 서로 바꿔 넣는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ crossResult: true }));
    interp0.write(CTRL_LANE1, ctrl({ crossResult: true }));
    interp0.write(ACCUM0, 123);
    interp0.write(ACCUM1, 456);
    interp0.write(BASE0, 1);
    interp0.write(BASE1, 0);

    const pairs = Array.from({ length: 5 }, () => {
      const peek0 = read(interp0, PEEK_LANE0);
      const pop1 = read(interp0, POP_LANE1);
      return [peek0, pop1];
    });

    expect(pairs).toEqual([
      [124, 456],
      [457, 124],
      [125, 457],
      [458, 125],
      [126, 458],
    ]);
  });

  describe('blend 모드', () => {
    function blendInterpolator(lane1: Ctrl = {}) {
      const interp0 = new Interpolator(0);
      interp0.write(CTRL_LANE0, ctrl({ blend: true }));
      interp0.write(CTRL_LANE1, ctrl(lane1));
      return interp0;
    }

    it('alpha가 0~255일 때 PEEK1은 BASE0~BASE1을 255/256까지 보간한다', () => {
      const interp0 = blendInterpolator();
      interp0.write(BASE0, 500);
      interp0.write(BASE1, 1000);

      const results = [0, 1, 2, 3, 4, 5, 6].map((i) => {
        interp0.write(ACCUM1, Math.trunc((255 * i) / 6));
        return s32(read(interp0, PEEK_LANE1));
      });

      expect(results).toEqual([500, 582, 666, 748, 832, 914, 998]);
    });

    it('lane1 SIGNED가 켜지면 음수 BASE0도 부호 있게 보간한다', () => {
      const interp0 = blendInterpolator({ signed: true });
      interp0.write(BASE0, -1000);
      interp0.write(BASE1, 1000);

      const results = [0, 1, 2, 3, 4, 5, 6].map((i) => {
        interp0.write(ACCUM1, Math.trunc((255 * i) / 6));
        return s32(read(interp0, PEEK_LANE1));
      });

      expect(results).toEqual([-1000, -672, -336, -8, 328, 656, 992]);
    });

    it('lane1 SIGNED가 꺼지면 같은 BASE를 부호 없이 보간한다', () => {
      const interp0 = blendInterpolator();
      interp0.write(BASE0, -1000);
      interp0.write(BASE1, 1000);

      const results = [0, 1, 2, 3, 4, 5, 6].map((i) => {
        interp0.write(ACCUM1, Math.trunc((255 * i) / 6));
        return hex(read(interp0, PEEK_LANE1));
      });

      expect(results).toEqual([
        'fffffc18',
        'd5fffd60',
        'aafffeb0',
        '80fffff8',
        '56000148',
        '2c000290',
        '010003e0',
      ]);
    });

    it('BASE_1AND0 쓰기는 blend에서 lane1 SIGNED로 두 BASE를 부호 확장한다', () => {
      const interp0 = blendInterpolator();
      interp0.write(ACCUM1, 128);

      interp0.write(BASE_1AND0, 0x30005000);
      expect(hex(read(interp0, PEEK_LANE1))).toBe('00004000');

      interp0.write(BASE_1AND0, 0xe000f000);
      expect(hex(read(interp0, PEEK_LANE1))).toBe('0000e800');

      interp0.write(CTRL_LANE1, ctrl({ signed: true }));
      interp0.write(BASE_1AND0, 0xe000f000);
      expect(hex(read(interp0, PEEK_LANE1))).toBe('ffffe800');
    });
  });

  it('clamp 모드는 PEEK0을 BASE0~BASE1 범위로 자른다', () => {
    const interp1 = new Interpolator(1);
    interp1.write(
      CTRL_LANE0,
      ctrl({ clamp: true, shift: 2, maskLSB: 0, maskMSB: 29, signed: true }),
    );
    interp1.write(BASE0, 0);
    interp1.write(BASE1, 255);

    const results = [-1024, -768, -512, -256, 0, 256, 512, 768, 1024].map((accum) => {
      interp1.write(ACCUM0, accum);
      return s32(read(interp1, PEEK_LANE0));
    });

    expect(results).toEqual([0, 0, 0, 0, 0, 64, 128, 192, 255]);
  });
});

describe('Interpolator 레지스터 접근', () => {
  it('리셋 직후 모든 읽기 레지스터가 0이다(표 48~62)', () => {
    const interp0 = new Interpolator(0);
    const readable = [
      ACCUM0,
      ACCUM1,
      BASE0,
      BASE1,
      BASE2,
      POP_LANE0,
      POP_LANE1,
      POP_FULL,
      PEEK_LANE0,
      PEEK_LANE1,
      PEEK_FULL,
      CTRL_LANE0,
      CTRL_LANE1,
      ACCUM0_ADD,
      ACCUM1_ADD,
    ];
    expect(readable.map((offset) => read(interp0, offset))).toEqual(readable.map(() => 0));
  });

  it('BASE_1AND0은 쓰기 전용이라 읽을 수 없다(표 63)', () => {
    expect(new Interpolator(0).read(BASE_1AND0)).toBeUndefined();
  });

  it('POP·PEEK은 읽기 전용이라 쓸 수 없다(표 53~58)', () => {
    const interp0 = new Interpolator(0);
    for (const offset of [POP_LANE0, POP_LANE1, POP_FULL, PEEK_LANE0, PEEK_LANE1, PEEK_FULL]) {
      expect(interp0.write(offset, 1)).toBe(false);
    }
  });

  it('PEEK은 상태를 바꾸지 않고 POP은 누산기를 갱신한다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl());
    interp0.write(BASE0, 5);

    read(interp0, PEEK_LANE0);
    expect(read(interp0, ACCUM0)).toBe(0);

    read(interp0, POP_LANE0);
    expect(read(interp0, ACCUM0)).toBe(5);
  });

  it('FULL 결과는 BASE2에 두 lane 값을 더한 값이다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl());
    interp0.write(CTRL_LANE1, ctrl());
    interp0.write(ACCUM0, 3);
    interp0.write(ACCUM1, 4);
    interp0.write(BASE2, 100);

    expect(read(interp0, PEEK_FULL)).toBe(107);
  });

  it('ADD_RAW를 켜면 lane 결과에 마스크 전 입력을 더한다(표 59)', () => {
    const interp0 = new Interpolator(0);
    interp0.write(ACCUM0, 0x1234);
    interp0.write(BASE0, 1);
    interp0.write(CTRL_LANE0, ctrl({ addRaw: true, maskMSB: 3 }));

    expect(read(interp0, PEEK_LANE0)).toBe(0x1235);
  });
});

// 표 59·60: FORCE_MSB는 버스에 보이는 lane 결과의 29:28비트에만 OR한다. 내부 32비트 경로는 바뀌지 않는다.
describe('Interpolator FORCE_MSB', () => {
  it('POP은 버스 결과에만 FORCE_MSB를 넣고 누산기에는 넣지 않는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b11 }));
    interp0.write(BASE0, 0x10);

    expect(read(interp0, POP_LANE0)).toBe(0x30000010);
    expect(read(interp0, ACCUM0)).toBe(0x10);
  });

  it('두 번째 POP도 누산기에 쌓인 FORCE_MSB 없이 이어서 더한다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b10 }));
    interp0.write(BASE0, 0x10);

    read(interp0, POP_LANE0);

    expect(read(interp0, POP_LANE0)).toBe(0x20000020);
    expect(read(interp0, ACCUM0)).toBe(0x20);
  });

  it('CROSS_RESULT로 반대 누산기에 들어가는 값에도 FORCE_MSB가 없다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b01 }));
    interp0.write(CTRL_LANE1, ctrl({ crossResult: true }));
    interp0.write(BASE0, 0x10);

    read(interp0, POP_FULL);

    expect(read(interp0, ACCUM1)).toBe(0x10);
  });

  it('ACCUM0_ADD로 읽는 lane의 raw shift·mask 값에도 FORCE_MSB가 없다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b11 }));
    interp0.write(ACCUM0, 0x5);

    expect(read(interp0, ACCUM0_ADD)).toBe(0x5);
  });
});

// 표 60: lane1의 FORCE_MSB는 CTRL_LANE1에 있다
describe('Interpolator lane1 FORCE_MSB', () => {
  it('lane1 결과는 CTRL_LANE1의 FORCE_MSB를 쓴다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE1, ctrl({ forceMSB: 0b10 }));
    interp0.write(BASE1, 0x10);

    expect(read(interp0, PEEK_LANE1)).toBe(0x20000010);
  });

  it('lane1 결과는 CTRL_LANE0의 FORCE_MSB를 쓰지 않는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b11 }));
    interp0.write(BASE1, 0x10);

    expect(read(interp0, PEEK_LANE1)).toBe(0x10);
    expect(read(interp0, PEEK_LANE0)).toBe(0x30000000);
  });

  it('lane1 POP도 FORCE_MSB 없는 값을 ACCUM1에 되돌린다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE1, ctrl({ forceMSB: 0b11 }));
    interp0.write(BASE1, 0x10);

    expect(read(interp0, POP_LANE1)).toBe(0x30000010);
    expect(read(interp0, ACCUM1)).toBe(0x10);
  });

  it('blend 모드의 lane1 보간 결과도 CTRL_LANE1의 FORCE_MSB를 받는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ blend: true }));
    interp0.write(CTRL_LANE1, ctrl({ forceMSB: 0b01 }));
    interp0.write(BASE0, 100);
    interp0.write(BASE1, 100);

    expect(read(interp0, PEEK_LANE1)).toBe(0x10000064);
  });
});

// 표 61·62: ACCUMx_ADD의 쓰기 필드는 RW 23:0이고 31:24는 예약이다.
// 쓴 값은 ACCUMx에 더해지고, 읽으면 lane의 raw shift·mask 값이다(32비트)
describe('Interpolator ACCUM_ADD', () => {
  it('ACCUM0_ADD 쓰기가 32비트로 감긴다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(ACCUM0, 0xffffffff);

    interp0.write(ACCUM0_ADD, 1);

    expect(read(interp0, ACCUM0)).toBe(0);
  });

  it('ACCUM1_ADD 쓰기가 32비트로 감긴다', () => {
    const interp1 = new Interpolator(1);
    interp1.write(ACCUM1, 0xffffff00);

    interp1.write(ACCUM1_ADD, 0x1ff);

    expect(read(interp1, ACCUM1)).toBe(0xff);
  });

  it('쓰기 값의 31:24비트(예약)는 더하지 않는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(ACCUM0, 0x10);
    interp0.write(ACCUM1, 0x20);

    interp0.write(ACCUM0_ADD, 0xff000005);
    interp0.write(ACCUM1_ADD, 0xffffffff);

    expect(read(interp0, ACCUM0)).toBe(0x15);
    expect(read(interp0, ACCUM1)).toBe(0x20 + 0xffffff);
  });

  it('감긴 누산기에서 lane의 raw 값을 읽는다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl());
    interp0.write(BASE0, 0x1000); // 더해지면 안 된다
    interp0.write(ACCUM0, 0xfffffff0);

    interp0.write(ACCUM0_ADD, 0x20);

    expect(read(interp0, ACCUM0_ADD)).toBe(0x10);
  });

  it('JS 음수로 쓴 값도 부호 없는 32비트로 저장한다', () => {
    const interp0 = new Interpolator(0);

    interp0.write(ACCUM0, -1);
    interp0.write(BASE0, -1000);
    interp0.write(ACCUM1, -2);

    expect(read(interp0, ACCUM0)).toBe(0xffffffff);
    expect(read(interp0, BASE0)).toBe(0xfffffc18);
    expect(read(interp0, ACCUM1)).toBe(0xfffffffe);
  });
});

// §2.3.1.8(쪽 35): blend의 PEEK0·POP0는 결과 31:24비트가 0이다. FORCE_MSB를 넣지 않는다.
describe('Interpolator blend lane0 FORCE_MSB', () => {
  function blendWithForceMSB() {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ blend: true, forceMSB: 0b11 }));
    interp0.write(CTRL_LANE1, ctrl());
    interp0.write(ACCUM1, 0x1ab);
    return interp0;
  }

  it('PEEK0은 lane1 값의 하위 8비트만 돌려주고 FORCE_MSB를 넣지 않는다', () => {
    expect(read(blendWithForceMSB(), PEEK_LANE0)).toBe(0xab);
  });

  it('POP0도 FORCE_MSB 없이 alpha를 돌려주고 ACCUM0에 alpha를 되돌린다', () => {
    const interp0 = blendWithForceMSB();

    expect(read(interp0, POP_LANE0)).toBe(0xab);
    expect(read(interp0, ACCUM0)).toBe(0xab);
  });

  it('blend가 아니면 같은 FORCE_MSB가 PEEK0의 29:28비트에 들어간다', () => {
    const interp0 = new Interpolator(0);
    interp0.write(CTRL_LANE0, ctrl({ forceMSB: 0b11 }));

    expect(read(interp0, PEEK_LANE0)).toBe(0x30000000);
  });
});
