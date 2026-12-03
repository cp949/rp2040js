import { type ClockSource, ClockSourceNotifier } from '../clock-source.js';
import { BasePeripheral, Peripheral } from './peripheral.js';

// PLL register offsets
const PLL_CS = 0x00; // Control and Status
const PLL_PWR = 0x04; // Power control
const PLL_FBDIV_INT = 0x08; // Feedback divisor
const PLL_PRIM = 0x0c; // Primary post dividers

// 쓸 수 있는 비트. 나머지는 예약이라 저장하지 않는다(표 276~279). CS의 LOCK[31]은 RO다.
const PLL_CS_WRITE_BITS = 0x13f; // BYPASS[8], REFDIV[5:0]
const PLL_PWR_WRITE_BITS = 0x2d; // VCOPD[5], POSTDIVPD[3], DSMPD[2], PD[0]
const PLL_FBDIV_INT_WRITE_BITS = 0xfff;
const PLL_PRIM_WRITE_BITS = 0x77000; // POSTDIV1[18:16], POSTDIV2[14:12]

// PLL_CS bits
const PLL_CS_LOCK = 1 << 31;
const PLL_CS_BYPASS = 1 << 8;
const PLL_CS_REFDIV_MASK = 0x3f;

// PLL_PWR bits(데이터시트 표 277)
const PLL_PWR_PD = 1 << 0;
const PLL_PWR_VCOPD = 1 << 5;

// PLL_FBDIV_INT bits
const PLL_FBDIV_INT_MASK = 0xfff;

// PLL_PRIM bits
const PLL_PRIM_POSTDIV1_SHIFT = 16;
const PLL_PRIM_POSTDIV2_SHIFT = 12;
const PLL_PRIM_POSTDIV_MASK = 0x7;

/**
 * RP2040 PLL peripheral.
 *
 * 꺼짐: PWR.PD가 1이거나, PWR.VCOPD가 1이고 CS.BYPASS가 0이다. 꺼지면 CS.LOCK은 0이고 주파수는 0이다.
 * BYPASS가 1이면 VCO가 꺼져도(VCOPD=1) 기준 클록을 출력한다(표 277). 이때 CS.LOCK은 0이다(가정: 표 277은
 * 이 조합의 LOCK 값을 정하지 않는다. VCO가 꺼져 있으므로 0으로 둔다).
 * PD와 VCOPD가 모두 0이면 지연 없이 LOCK이 1이 된다(가정: 데이터시트 §2.18은 LOCK 대기를 쓰지만 지연 모델이 없다).
 * 켜져 있으면 분주 레지스터로 출력 주파수를 계산한다.
 *
 *   f_out = (f_ref / REFDIV * FBDIV) / (POSTDIV1 * POSTDIV2)
 *
 * `RPClocks`가 이 주파수로 clk_sys를 계산해 `set_sys_clock_khz()` 같은 설정을 따른다.
 */
export class RPPLL extends BasePeripheral implements Peripheral, ClockSource {
  private readonly notifier = new ClockSourceNotifier();
  private cs = 0x1; // REFDIV = 1
  private pwr = 0x2d; // VCO and post dividers powered down
  private fbdivInt = 0;
  private prim = 0x77000; // POSTDIV1 = 7, POSTDIV2 = 7

  /** 레지스터를 리셋값으로 돌린다. 주파수 재계산은 RPClocks.reset()이 한다. */
  reset() {
    this.cs = 0x1;
    this.pwr = 0x2d;
    this.fbdivInt = 0;
    this.prim = 0x77000;
  }

  get refdiv() {
    return this.cs & PLL_CS_REFDIV_MASK;
  }

  get fbdiv() {
    return this.fbdivInt & PLL_FBDIV_INT_MASK;
  }

  get postdiv1() {
    return (this.prim >>> PLL_PRIM_POSTDIV1_SHIFT) & PLL_PRIM_POSTDIV_MASK;
  }

  get postdiv2() {
    return (this.prim >>> PLL_PRIM_POSTDIV2_SHIFT) & PLL_PRIM_POSTDIV_MASK;
  }

  /** 출력이 나온다. PD=0이고 VCOPD=0이거나 BYPASS=1이다. FC0 측정과 `frequency`가 쓴다. */
  get running() {
    if (this.pwr & PLL_PWR_PD) {
      return false;
    }
    return !(this.pwr & PLL_PWR_VCOPD) || !!(this.cs & PLL_CS_BYPASS);
  }

  /** VCO가 돌고 있다. PD와 VCOPD가 모두 0이다. CS.LOCK이 이 값을 따른다. */
  private get vcoRunning() {
    return !(this.pwr & (PLL_PWR_PD | PLL_PWR_VCOPD));
  }

  onChange(listener: () => void) {
    return this.notifier.add(listener);
  }

  /** PLL output frequency, in Hz, derived from the current register values. 꺼져 있으면 0이다. */
  get frequency() {
    if (!this.running) {
      return 0;
    }
    const refFreq = this.rp2040.xoscFreq / (this.refdiv || 1);
    if (this.cs & PLL_CS_BYPASS) {
      return refFreq;
    }
    const postdiv = (this.postdiv1 || 1) * (this.postdiv2 || 1);
    return (refFreq * this.fbdiv) / postdiv;
  }

  readUint32(offset: number) {
    switch (offset) {
      case PLL_CS:
        return ((this.cs & ~PLL_CS_LOCK) | (this.vcoRunning ? PLL_CS_LOCK : 0)) >>> 0;
      case PLL_PWR:
        return this.pwr;
      case PLL_FBDIV_INT:
        return this.fbdivInt;
      case PLL_PRIM:
        return this.prim;
      default:
        return super.readUint32(offset);
    }
  }

  writeUint32(offset: number, value: number) {
    switch (offset) {
      case PLL_CS:
        this.cs = value & PLL_CS_WRITE_BITS;
        break;
      case PLL_PWR:
        this.pwr = value & PLL_PWR_WRITE_BITS;
        break;
      case PLL_FBDIV_INT:
        this.fbdivInt = value & PLL_FBDIV_INT_WRITE_BITS;
        break;
      case PLL_PRIM:
        this.prim = value & PLL_PRIM_WRITE_BITS;
        break;
      default:
        super.writeUint32(offset, value);
        return;
    }
    this.notifier.emit();
  }
}
