import { s32, u32 } from './utils/bit.js';

/**
 * 보간기 하나의 레지스터 오프셋. SIO 안에서 INTERP0은 0x80, INTERP1은 0xc0부터 시작하므로
 * 이 값은 블록 시작에서 잰 상대 오프셋이다(§2.3.1.12).
 */
export const INTERP_BLOCK_SIZE = 0x40;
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

// ACCUMx_ADD의 쓰기 필드는 RW 23:0이고 31:24는 예약이다(표 61·62). 읽기는 32비트다.
// 실물 칩으로 확인하지 않았고 데이터시트 필드 정의를 따른 해석이다.
const ACCUM_ADD_MASK = 0xffffff;

export class InterpolatorConfig {
  shift = 0;
  maskLSB = 0;
  maskMSB = 0;
  signed = false;
  crossInput = false;
  crossResult = false;
  addRaw = false;
  forceMSB = 0;
  blend = false;
  clamp = false;
  overf0 = false;
  overf1 = false;
  overf = false;

  constructor(value: number) {
    this.shift = (value >>> 0) & 0b11111;
    this.maskLSB = (value >>> 5) & 0b11111;
    this.maskMSB = (value >>> 10) & 0b11111;
    this.signed = Boolean((value >>> 15) & 1);
    this.crossInput = Boolean((value >>> 16) & 1);
    this.crossResult = Boolean((value >>> 17) & 1);
    this.addRaw = Boolean((value >>> 18) & 1);
    this.forceMSB = (value >>> 19) & 0b11;
    this.blend = Boolean((value >>> 21) & 1);
    this.clamp = Boolean((value >>> 22) & 1);
    this.overf0 = Boolean((value >>> 23) & 1);
    this.overf1 = Boolean((value >>> 24) & 1);
    this.overf = Boolean((value >>> 25) & 1);
  }

  toUint32() {
    return (
      ((this.shift & 0b11111) << 0) |
      ((this.maskLSB & 0b11111) << 5) |
      ((this.maskMSB & 0b11111) << 10) |
      ((Number(this.signed) & 1) << 15) |
      ((Number(this.crossInput) & 1) << 16) |
      ((Number(this.crossResult) & 1) << 17) |
      ((Number(this.addRaw) & 1) << 18) |
      ((this.forceMSB & 0b11) << 19) |
      ((Number(this.blend) & 1) << 21) |
      ((Number(this.clamp) & 1) << 22) |
      ((Number(this.overf0) & 1) << 23) |
      ((Number(this.overf1) & 1) << 24) |
      ((Number(this.overf) & 1) << 25)
    );
  }
}

/**
 * SIO 보간기 하나(§2.3.1.6~2.3.1.9). 코어마다 INTERP0·INTERP1 두 개가 있다.
 * 레지스터는 `read`·`write`의 블록 상대 오프셋으로만 접근한다.
 */
export class Interpolator {
  private accum0 = 0;
  private accum1 = 0;
  private base0 = 0;
  private base1 = 0;
  private base2 = 0;
  private ctrl0 = 0;
  private ctrl1 = 0;
  // 버스에 보이는 lane 결과. FORCE_MSB가 OR된 값이다
  private result0 = 0;
  private result1 = 0;
  // 누산기로 되돌아가는 lane 결과. FORCE_MSB가 없다(표 59·60)
  private lane0 = 0;
  private lane1 = 0;
  private result2 = 0;
  private smresult0 = 0;
  private smresult1 = 0;

  /** `index`는 INTERP 번호다. BLEND는 0번, CLAMP는 1번에만 있다. */
  constructor(private readonly index: number) {
    this.update();
  }

  /**
   * 블록 상대 오프셋의 레지스터를 읽는다. POP은 읽으면서 누산기를 갱신한다.
   * 읽을 수 없는 오프셋(`BASE_1AND0`은 쓰기 전용)이면 `undefined`를 돌려준다.
   */
  read(offset: number): number | undefined {
    switch (offset) {
      case ACCUM0:
        return this.accum0;
      case ACCUM1:
        return this.accum1;
      case BASE0:
        return this.base0;
      case BASE1:
        return this.base1;
      case BASE2:
        return this.base2;
      case CTRL_LANE0:
        return this.ctrl0;
      case CTRL_LANE1:
        return this.ctrl1;
      case PEEK_LANE0:
        return this.result0;
      case PEEK_LANE1:
        return this.result1;
      case PEEK_FULL:
        return this.result2;
      case POP_LANE0: {
        const value = this.result0;
        this.writeback();
        return value;
      }
      case POP_LANE1: {
        const value = this.result1;
        this.writeback();
        return value;
      }
      case POP_FULL: {
        const value = this.result2;
        this.writeback();
        return value;
      }
      case ACCUM0_ADD:
        return this.smresult0;
      case ACCUM1_ADD:
        return this.smresult1;
    }
    return undefined;
  }

  /** 블록 상대 오프셋의 레지스터에 쓴다. 쓸 수 없는 오프셋(POP·PEEK)이면 `false`를 돌려준다. */
  write(offset: number, input: number): boolean {
    // 버스가 넘기는 값은 부호가 섞일 수 있어 레지스터 폭인 부호 없는 32비트로 맞춘다
    const value = u32(input);
    switch (offset) {
      case ACCUM0:
        this.accum0 = value;
        break;
      case ACCUM1:
        this.accum1 = value;
        break;
      case BASE0:
        this.base0 = value;
        break;
      case BASE1:
        this.base1 = value;
        break;
      case BASE2:
        this.base2 = value;
        break;
      case CTRL_LANE0:
        this.ctrl0 = value;
        break;
      case CTRL_LANE1:
        this.ctrl1 = value;
        break;
      case ACCUM0_ADD:
        this.accum0 = u32(this.accum0 + (value & ACCUM_ADD_MASK));
        break;
      case ACCUM1_ADD:
        this.accum1 = u32(this.accum1 + (value & ACCUM_ADD_MASK));
        break;
      case BASE_1AND0:
        this.setBase01(value);
        return true;
      default:
        return false;
    }
    this.update();
    return true;
  }

  private update() {
    const N = this.index;
    const ctrl0 = new InterpolatorConfig(this.ctrl0);
    const ctrl1 = new InterpolatorConfig(this.ctrl1);

    const do_clamp = ctrl0.clamp && N == 1;
    const do_blend = ctrl0.blend && N == 0;

    ctrl0.clamp = do_clamp;
    ctrl0.blend = do_blend;
    ctrl1.clamp = false;
    ctrl1.blend = false;
    ctrl1.overf0 = false;
    ctrl1.overf1 = false;
    ctrl1.overf = false;

    const input0 = s32(ctrl0.crossInput ? this.accum1 : this.accum0);
    const input1 = s32(ctrl1.crossInput ? this.accum0 : this.accum1);

    const msbmask0 = ctrl0.maskMSB == 31 ? 0xffffffff : (1 << (ctrl0.maskMSB + 1)) - 1;
    const msbmask1 = ctrl1.maskMSB == 31 ? 0xffffffff : (1 << (ctrl1.maskMSB + 1)) - 1;
    const mask0 = msbmask0 & ~((1 << ctrl0.maskLSB) - 1);
    const mask1 = msbmask1 & ~((1 << ctrl1.maskLSB) - 1);

    const uresult0 = (input0 >>> ctrl0.shift) & mask0;
    const uresult1 = (input1 >>> ctrl1.shift) & mask1;

    const overf0 = Boolean((input0 >>> ctrl0.shift) & ~msbmask0);
    const overf1 = Boolean((input1 >>> ctrl1.shift) & ~msbmask1);
    const overf = overf0 || overf1;

    const sextmask0 = uresult0 & (1 << ctrl0.maskMSB) ? -1 << ctrl0.maskMSB : 0;
    const sextmask1 = uresult1 & (1 << ctrl1.maskMSB) ? -1 << ctrl1.maskMSB : 0;

    const sresult0 = uresult0 | sextmask0;
    const sresult1 = uresult1 | sextmask1;

    const result0 = ctrl0.signed ? sresult0 : uresult0;
    const result1 = ctrl1.signed ? sresult1 : uresult1;

    const addresult0 = this.base0 + (ctrl0.addRaw ? input0 : result0);
    const addresult1 = this.base1 + (ctrl1.addRaw ? input1 : result1);
    const addresult2 = this.base2 + result0 + (do_blend ? 0 : result1);

    const uclamp0 =
      u32(result0) < u32(this.base0)
        ? this.base0
        : u32(result0) > u32(this.base1)
          ? this.base1
          : result0;
    const sclamp0 =
      s32(result0) < s32(this.base0)
        ? this.base0
        : s32(result0) > s32(this.base1)
          ? this.base1
          : result0;
    const clamp0 = ctrl0.signed ? sclamp0 : uclamp0;

    const alpha1 = result1 & 0xff;
    const ublend1 =
      u32(this.base0) + (Math.floor((alpha1 * (u32(this.base1) - u32(this.base0))) / 256) | 0);
    const sblend1 =
      s32(this.base0) + (Math.floor((alpha1 * (s32(this.base1) - s32(this.base0))) / 256) | 0);
    const blend1 = ctrl1.signed ? sblend1 : ublend1;

    this.smresult0 = u32(result0);
    this.smresult1 = u32(result1);
    // 데이터시트 표 59·60: FORCE_MSB는 버스에 보이는 결과의 29:28비트에만 OR한다.
    // 내부 32비트 경로(누산기 되돌림)는 lane0·lane1 값을 그대로 쓴다.
    this.lane0 = u32(do_blend ? alpha1 : do_clamp ? clamp0 : addresult0);
    this.lane1 = u32(do_blend ? blend1 : addresult1);
    // blend 모드의 lane0(PEEK0·POP0)는 FORCE_MSB를 넣지 않는다.
    // 표 59의 일반 규칙은 FORCE_MSB를 29:28비트에 OR한다고 하지만,
    // §2.3.1.8(쪽 35)은 blend의 PEEK0·POP0 결과 31:24비트를 0이라고 적는다.
    // 두 규칙이 겹치면 31:24비트가 0이어야 하는 쪽을 따른다.
    this.result0 = do_blend ? this.lane0 : u32(this.lane0 | (ctrl0.forceMSB << 28));
    // lane1의 FORCE_MSB는 CTRL_LANE1에 있다(표 60)
    this.result1 = u32(this.lane1 | (ctrl1.forceMSB << 28));
    this.result2 = u32(addresult2);

    ctrl0.overf0 = overf0;
    ctrl0.overf1 = overf1;
    ctrl0.overf = overf;
    this.ctrl0 = ctrl0.toUint32();
    this.ctrl1 = ctrl1.toUint32();
  }

  private writeback() {
    const ctrl0 = new InterpolatorConfig(this.ctrl0);
    const ctrl1 = new InterpolatorConfig(this.ctrl1);

    // FORCE_MSB는 내부 32비트 경로에 영향이 없으므로 FORCE_MSB 없는 lane 결과를 되돌린다
    this.accum0 = ctrl0.crossResult ? this.lane1 : this.lane0;
    this.accum1 = ctrl1.crossResult ? this.lane0 : this.lane1;

    this.update();
  }

  private setBase01(value: number) {
    const N = this.index;
    const ctrl0 = new InterpolatorConfig(this.ctrl0);
    const ctrl1 = new InterpolatorConfig(this.ctrl1);

    const do_blend = ctrl0.blend && N == 0;

    const input0 = value & 0xffff;
    const input1 = (value >>> 16) & 0xffff;

    const sextmask0 = input0 & (1 << 15) ? -1 << 15 : 0;
    const sextmask1 = input1 & (1 << 15) ? -1 << 15 : 0;

    const base0 = (do_blend ? ctrl1.signed : ctrl0.signed) ? input0 | sextmask0 : input0;
    const base1 = ctrl1.signed ? input1 | sextmask1 : input1;

    this.base0 = u32(base0);
    this.base1 = u32(base1);

    this.update();
  }
}
