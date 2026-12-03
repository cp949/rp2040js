// RPPWM의 카운터 동작을 확인한다: DIV 쓰기, PH_ADV·PH_RET, B 핀 입력으로 세는 분주 모드, 전체 EN 레지스터(0xa0).
// 경계: B 핀 입력 모드는 카운터를 세는 방식이라 이 파일에 둔다. A·B 출력 파형은 pwm-output.spec.ts에 둔다.
// B 핀으로 세는 모드에서 A 출력과 wrap 인터럽트를 보는 시험도 그 묶음과 함께 이 파일에 둔다.
import { describe, expect, it } from 'vitest';
import {
  PWM_BASE,
  CH0_CSR,
  CH0_DIV,
  CH0_CTR,
  CH0_TOP,
  CH1_CSR,
  CH1_TOP,
  PWM_EN,
  PWM_INTR,
  ATOMIC_XOR,
  ATOMIC_SET,
  ATOMIC_CLEAR,
  CSR_PH_ADV,
  CSR_PH_RET,
  CSR_EN,
  CSR_PH_CORRECT,
} from '../../test-utils/pwm-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { GPIOPinState } from '../gpio-pin.js';
import { RP2040 } from '../rp2040.js';

describe('RPPWM', () => {
  describe('DIV 쓰기', () => {
    it('EN이 꺼진 채널의 DIV를 써도 카운터가 흐르지 않는다', () => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_CTR, 10);

      rp2040.writeUint32(CH0_DIV, 2 << 4);
      clock.advance(1000);

      expect(rp2040.readUint32(CH0_CTR)).toBe(10);
    });
  });

  describe('PH_ADV / PH_RET', () => {
    it('should advance the counter by 1 when setting the PH_ADV bit', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_DIV, 2 << 4); // PH_ADV는 DIV가 1보다 클 때만 동작한다(§4.5.2.8)
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      // pwm_advance_count() sets the bit through the atomic set alias
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(11);
    });

    it('should retard the counter by 1 when setting the PH_RET bit', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_RET);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(9);
    });

    // §4.5.2.8(504쪽): 카운터는 사이클당 한 번보다 빨리 셀 수 없으므로 PH_ADV는 DIV_INT > 1 또는 DIV_FRAC > 0이어야 한다.
    it('DIV가 1이면 PH_ADV는 카운터를 바꾸지 않고 비트는 0으로 읽힌다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(10);
      expect(rp2040.readUint32(CH0_CSR) & CSR_PH_ADV).toEqual(0);
    });

    it.each([
      ['DIV_INT가 2', 2 << 4],
      ['DIV_INT가 1이고 DIV_FRAC가 0이 아님', (1 << 4) | 1],
      ['DIV_INT가 0(256)', 0],
    ])('%s이면 PH_ADV가 카운터를 한 칸 올린다', (_name, div) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_DIV, div);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(11);
    });

    // §4.5.2.8: 카운트 enable이 계속 낮으면 PH_RET으로 거꾸로 세지 않는다. B 게이트에서 B가 낮은 경우다.
    it('B 게이트 모드에서 B 입력이 낮으면 PH_RET은 카운터를 바꾸지 않는다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, (1 << 4) | CSR_EN); // DIVMODE=1(B 게이트)
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_RET);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(10);
      expect(rp2040.readUint32(CH0_CSR) & CSR_PH_RET).toEqual(0);
    });

    it('should self-clear the PH_ADV and PH_RET bits', () => {
      // pwm_advance_count() polls the bit until it reads back as zero
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_PH_ADV | CSR_PH_RET);
      expect(rp2040.readUint32(CH0_CSR) & (CSR_PH_ADV | CSR_PH_RET)).toEqual(0);
    });

    it('should wrap around to TOP when retarding the counter past zero', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 0);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_RET);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(0xffff);
    });

    it('should not change the counter when the channel is not running', () => {
      // Both bits are documented as acting on a running counter
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(10);
    });

    it('should apply the advance when EN and PH_ADV are set in the same write', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_DIV, 2 << 4);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR, 0);
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(11);
    });

    it('should not advance the counter on the write that clears EN', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 10);
      rp2040.writeUint32(CH0_CSR, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(10);
    });

    it('should bring the wrap interrupt forward by one cycle when advancing', () => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_DIV, 2 << 4);
      rp2040.writeUint32(CH0_TOP, 999);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 0);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      // DIV 2에서 1000칸은 16000ns다. 한 칸(16ns)을 당기면 wrap은 15984ns에 난다
      clock.tick(15983);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
      clock.tick(1);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(1);
    });

    // 데이터시트 §4.5.2.8, 그림 114: PH_ADV는 카운트 enable 펄스를 하나 끼워 넣는다.
    // 카운터가 wrap하면 일반 카운트와 같이 인터럽트 요청이 난다(§4.5.2.7).
    it('일반 모드에서 카운터가 TOP일 때 PH_ADV를 쓰면 같은 쓰기에서 wrap 인터럽트가 난다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_DIV, 2 << 4);
      rp2040.writeUint32(CH0_TOP, 999);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 999);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(0);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(1);
    });

    it('phase-correct에서 카운터가 내려온 끝일 때 PH_ADV를 쓰면 같은 쓰기에서 wrap 인터럽트가 난다', () => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_DIV, 2 << 4);
      rp2040.writeUint32(CH0_TOP, 3);
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_PH_CORRECT);
      // 주기는 8칸이다. 7칸째가 내려온 끝(카운터 0)이고 8칸째에 0으로 돌아온다. DIV 2에서 한 칸은 16ns다.
      clock.tick(7 * 16);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(0);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(0);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(1);
    });

    it('PH_RET으로 0에서 TOP으로 돌아가도 wrap 인터럽트는 나지 않는다', () => {
      // wrap은 카운터가 TOP을 지나 0으로 돌아올 때의 이벤트다(§4.5.2.7). 뒤로 가는 경우는 wrap이 아니다.
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_TOP, 999);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 0);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_RET);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(999);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
    });

    // 데이터시트 §4.5.2.8, 그림 114: PH_RET은 다음 count enable 펄스를 지운다.
    // wrap 직후에 쓰면 카운터가 0에 한 칸 더 머물 뿐이고 wrap은 TOP + 1칸 뒤에 한 번 난다.
    it('wrap 직후 PH_RET을 쓰면 한 칸 뒤에 wrap 인터럽트가 다시 나지 않는다', () => {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_TOP, 9);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      // 125MHz에서 한 칸은 8ns다. 10칸 뒤에 첫 wrap이 난다.
      clock.tick(10 * 8);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(1);
      rp2040.writeUint32(PWM_INTR, 1);
      rp2040.writeUint32(CH0_CSR | ATOMIC_SET, CSR_PH_RET);
      clock.tick(8);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(0);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
      clock.tick(9 * 8);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
      clock.tick(8);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(1);
    });

    it('PH_CORRECT와 PH_ADV를 같이 쓰면 바뀐 모드로 센다', () => {
      // 일반 모드에서 TOP이면 PH_ADV가 wrap을 낸다. phase-correct에서는 TOP에서 방향만 바뀐다.
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_DIV, 2 << 4);
      rp2040.writeUint32(CH0_TOP, 9);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH0_CTR, 9);
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_PH_CORRECT | CSR_PH_ADV);
      expect(rp2040.readUint32(CH0_CTR)).toEqual(9);
      expect(rp2040.readUint32(PWM_INTR) & 1).toEqual(0);
    });
  });

  describe('B 핀 입력', () => {
    const CH0_CSR_ADDR = PWM_BASE + 0x00;
    const CH1_DIV = PWM_BASE + 0x18;
    const CH1_CTR = PWM_BASE + 0x1c;
    const CSR_DIVMODE_RISING = 2 << 4;
    // IO_BANK0 GPIO3_CTRL. GPIO3은 채널 1의 B 핀이다.
    const GPIO3_CTRL = 0x40014000 + 3 * 8 + 4;
    const FUNCSEL_PWM = 4;

    function setupRisingEdgeOnChannel1() {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PWM);
      rp2040.writeUint32(CH1_DIV, 1 << 4);
      rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_RISING | CSR_EN);
      return rp2040;
    }

    it('상승 에지 모드에서 B 핀이 올라가면 카운터가 1 증가한다', () => {
      const rp2040 = setupRisingEdgeOnChannel1();
      rp2040.gpio[3].setInputValue(true);
      expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
    });

    it('다른 채널의 B 핀이 출력이어도 입력 채널의 B 핀 에지를 센다', () => {
      const rp2040 = setupRisingEdgeOnChannel1();
      // 채널 0을 free-running으로 켜면 GPIO1·GPIO17이 출력 방향이 된다.
      rp2040.writeUint32(CH0_CSR_ADDR, CSR_EN);
      rp2040.gpio[3].setInputValue(true);
      expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
    });

    describe('B 입력으로 선택된 핀만 읽는다', () => {
      // 채널 1의 B 핀은 GPIO3과 GPIO19다(Table 525). GPIO19_CTRL의 FUNCSEL 기본값은 31(NULL)이다.
      const GPIO19_CTRL = 0x40014000 + 19 * 8 + 4;
      const CSR_DIVMODE_GATED = 1 << 4;

      it('PWM이 아닌 다른 B 핀이 high여도 선택된 B 핀의 에지를 센다', () => {
        const rp2040 = setupRisingEdgeOnChannel1();
        rp2040.gpio[19].setInputValue(true);
        for (let i = 0; i < 5; i++) {
          rp2040.gpio[3].setInputValue(true);
          rp2040.gpio[3].setInputValue(false);
        }
        expect(rp2040.readUint32(CH1_CTR)).toEqual(5);
      });

      it('B 핀이 하나도 PWM으로 선택되지 않으면 B 게이트 모드는 카운트하지 않는다', () => {
        const clock = new MockClock();
        const rp2040 = new RP2040(clock);
        rp2040.gpio[3].setInputValue(true);
        rp2040.writeUint32(CH1_DIV, 1 << 4);
        rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_GATED | CSR_EN);
        clock.tick(800);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(0);
      });

      it('두 B 핀이 모두 PWM이면 OR로 본다', () => {
        const rp2040 = setupRisingEdgeOnChannel1();
        rp2040.writeUint32(GPIO19_CTRL, FUNCSEL_PWM);
        rp2040.gpio[19].setInputValue(true);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
        // GPIO19가 high인 동안 GPIO3의 상승은 OR 결과를 바꾸지 않는다
        rp2040.gpio[3].setInputValue(true);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
      });

      // FUNCSEL을 바꾸면 PWM이 보는 B 입력도 바뀐다. 핀 입력이 그대로여도 게이트와 에지에 반영한다.
      it('B 게이트 모드에서 high인 B 핀을 PWM으로 선택하면 카운트를 시작하고 선택을 풀면 멈춘다', () => {
        const clock = new MockClock();
        const rp2040 = new RP2040(clock);
        rp2040.gpio[3].setInputValue(true);
        rp2040.writeUint32(CH1_DIV, 1 << 4);
        rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_GATED | CSR_EN);
        rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PWM);
        clock.tick(800);
        const counted = rp2040.readUint32(CH1_CTR);
        expect(counted).toBeGreaterThan(0);
        rp2040.writeUint32(GPIO3_CTRL, 31);
        clock.tick(800);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(counted);
      });

      it('상승 에지 모드에서 high인 B 핀을 PWM으로 선택하면 에지 하나를 센다', () => {
        const rp2040 = setupRisingEdgeOnChannel1();
        rp2040.gpio[19].setInputValue(true);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(0);
        rp2040.writeUint32(GPIO19_CTRL, FUNCSEL_PWM);
        expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
      });
    });

    describe('상승 에지 모드의 wrap과 출력', () => {
      // 채널 1의 A 핀은 GPIO2다(Table 525). B 핀은 GPIO3이고 입력이다.
      const GPIO2_CTRL = 0x40014000 + 2 * 8 + 4;
      const CH1_CC = PWM_BASE + 0x20;
      const INTR_CH1 = 1 << 1;

      /** TOP=3, CC A=2로 채널 1을 상승 에지 모드로 켠다. */
      function setupEdgeMode() {
        const rp2040 = new RP2040(new MockClock());
        rp2040.writeUint32(GPIO2_CTRL, FUNCSEL_PWM);
        rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PWM);
        rp2040.writeUint32(CH1_DIV, 1 << 4);
        rp2040.writeUint32(CH1_TOP, 3);
        rp2040.writeUint32(CH1_CC, 2);
        rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_RISING | CSR_EN);
        const pulse = () => {
          rp2040.gpio[3].setInputValue(true);
          rp2040.gpio[3].setInputValue(false);
        };
        const outputA = () => rp2040.gpio[2].value === GPIOPinState.High;
        return { rp2040, pulse, outputA };
      }

      // 데이터시트 §4.5.2.5: 에지 모드에서 카운터는 B 핀 에지마다 1씩 센다.
      // §4.5.2.7: 카운터가 wrap할 때마다 인터럽트 요청이 난다. 카운트 근원에 따른 예외가 없다.
      it('카운터가 TOP에서 0으로 돌아오는 에지에서 wrap 인터럽트가 난다', () => {
        const { rp2040, pulse } = setupEdgeMode();
        for (let i = 0; i < 3; i++) {
          pulse();
        }
        expect(rp2040.readUint32(CH1_CTR)).toEqual(3);
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(0);
        pulse();
        expect(rp2040.readUint32(CH1_CTR)).toEqual(0);
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(INTR_CH1);
      });

      it('A 출력은 카운터 < CC이면 high다(CC A=2)', () => {
        const { pulse, outputA, rp2040 } = setupEdgeMode();
        // 카운터 0~3과 wrap 뒤 0·1을 차례로 본다.
        const levels = [outputA()];
        for (let i = 0; i < 5; i++) {
          pulse();
          levels.push(outputA());
        }
        expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
        expect(levels).toEqual([true, true, false, false, true, true]);
      });

      it('EN 레지스터(0xa0)로 켜도 A 출력이 카운터 < CC를 따른다', () => {
        const rp2040 = new RP2040(new MockClock());
        rp2040.writeUint32(GPIO2_CTRL, FUNCSEL_PWM);
        rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PWM);
        rp2040.writeUint32(CH1_DIV, 1 << 4);
        rp2040.writeUint32(CH1_CC, 2);
        rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_RISING);
        rp2040.writeUint32(PWM_BASE + 0xa0, 1 << 1);
        expect(rp2040.gpio[2].value).toBe(GPIOPinState.High);
      });

      it('EN이 꺼져 있으면 B 핀 에지를 세지 않고 wrap 인터럽트도 내지 않는다', () => {
        // 데이터시트 §4.5.2.5, 그림 113: EN이 이벤트 선택 출력을 막는다.
        const { rp2040, pulse } = setupEdgeMode();
        pulse();
        rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_RISING);
        for (let i = 0; i < 4; i++) {
          pulse();
        }
        expect(rp2040.readUint32(CH1_CTR)).toEqual(1);
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(0);
      });

      it('wrap 직후 PH_RET을 쓰면 다음 에지가 wrap 인터럽트를 다시 내지 않는다', () => {
        // 데이터시트 §4.5.2.8: PH_RET은 다음 count enable 펄스를 지운다. 다음 에지에서 카운터는 0에 머문다.
        const { rp2040, pulse } = setupEdgeMode();
        for (let i = 0; i < 4; i++) {
          pulse();
        }
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(INTR_CH1);
        rp2040.writeUint32(PWM_INTR, INTR_CH1);
        rp2040.writeUint32(CH1_CSR | ATOMIC_SET, CSR_PH_RET);
        pulse();
        expect(rp2040.readUint32(CH1_CTR)).toEqual(0);
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(0);
        for (let i = 0; i < 4; i++) {
          pulse();
        }
        expect(rp2040.readUint32(PWM_INTR) & INTR_CH1).toEqual(INTR_CH1);
      });

      it('CC 변경은 wrap 때 반영된다', () => {
        const { rp2040, pulse, outputA } = setupEdgeMode();
        rp2040.writeUint32(CH1_CC, 1);
        pulse(); // 카운터 1: 아직 CC=2가 적용 중이라 high
        expect(outputA()).toBe(true);
        for (let i = 0; i < 3; i++) {
          pulse(); // 카운터 2, 3, 0(wrap)
        }
        expect(outputA()).toBe(true); // 카운터 0 < 1
        pulse(); // 카운터 1: 새 CC=1이라 low
        expect(outputA()).toBe(false);
      });
    });
  });

  describe('EN 레지스터(0xa0)', () => {
    // 데이터시트 §4.5.3 Table 543: bit n이 채널 n의 EN이다.
    // 채널마다 물리 EN 비트는 하나뿐이라 CHn_CSR.EN과 같은 값이다.
    it('CHn_CSR로 켠 채널이 EN 읽기에 나온다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b1);
      rp2040.writeUint32(CH1_CSR, CSR_EN);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b11);
    });

    it('EN 레지스터로 켠 채널의 CHn_CSR.EN이 켜지고 EN 읽기에도 나온다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(PWM_EN, 0b101);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b101);
      expect(rp2040.readUint32(CH0_CSR) & CSR_EN).toEqual(CSR_EN);
      expect(rp2040.readUint32(CH1_CSR) & CSR_EN).toEqual(0);
      expect(rp2040.readUint32(PWM_BASE + 0x14 * 2) & CSR_EN).toEqual(CSR_EN);
    });

    it('원자적 SET으로 한 채널을 켜도 이미 켜진 채널이 유지된다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(PWM_EN | ATOMIC_SET, 1 << 2);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b101);
      expect(rp2040.readUint32(CH0_CSR) & CSR_EN).toEqual(CSR_EN);
    });

    it('원자적 CLR은 지정한 채널만 끈다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(PWM_EN, 0b111);
      rp2040.writeUint32(PWM_EN | ATOMIC_CLEAR, 1 << 1);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b101);
    });

    it('원자적 XOR은 지정한 채널만 뒤집는다', () => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(PWM_EN, 0b011);
      rp2040.writeUint32(PWM_EN | ATOMIC_XOR, 0b110);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b101);
    });

    it('EN으로 켠 채널은 실제로 카운트한다', () => {
      const CH1_CTR = PWM_BASE + 0x1c;
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(PWM_EN | ATOMIC_SET, 1 << 1);
      rp2040.writeUint32(CH0_CTR, 0);
      rp2040.writeUint32(CH1_CTR, 0);
      clock.tick(800);
      expect(rp2040.readUint32(CH0_CTR)).toBeGreaterThan(0);
      expect(rp2040.readUint32(CH1_CTR)).toBeGreaterThan(0);
    });

    it('원자적 SET은 이미 켜진 phase-correct·에지 모드 채널의 방향과 분주 누적을 유지한다', () => {
      // EN 쓰기는 8개 채널의 EN을 모두 다시 쓴다.
      // 이미 켜진 채널은 같은 값을 다시 받으므로 카운트 상태가 그대로여야 한다.
      const CH1_DIV = PWM_BASE + 0x18;
      const CH1_CTR = PWM_BASE + 0x1c;
      const GPIO3_CTRL = 0x40014000 + 3 * 8 + 4;
      const FUNCSEL_PWM = 4;
      const CSR_DIVMODE_RISING = 2 << 4;
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      // 채널 0: phase-correct, TOP 99. 150주기(125MHz에서 1200ns) 뒤에는 내려가는 중이다.
      rp2040.writeUint32(CH0_TOP, 99);
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_PH_CORRECT);
      // 채널 1: 상승 에지 모드, DIV 2. 상승 에지 두 번에 카운터가 1 오른다.
      rp2040.writeUint32(GPIO3_CTRL, FUNCSEL_PWM);
      rp2040.writeUint32(CH1_DIV, 2 << 4);
      rp2040.writeUint32(CH1_CSR, CSR_DIVMODE_RISING | CSR_EN);
      const pulse = () => {
        rp2040.gpio[3].setInputValue(true);
        rp2040.gpio[3].setInputValue(false);
      };
      clock.tick(1200);
      // 에지 세 번: 카운터 1, 분주 누적 에지 1
      pulse();
      pulse();
      pulse();
      const ch0Before = rp2040.readUint32(CH0_CTR);
      expect(ch0Before).toBe(49);
      expect(rp2040.readUint32(CH1_CTR)).toBe(1);

      rp2040.writeUint32(PWM_EN | ATOMIC_SET, 1 << 2);
      expect(rp2040.readUint32(PWM_EN)).toEqual(0b111);
      expect(rp2040.readUint32(CH0_CTR)).toBe(ch0Before);
      expect(rp2040.readUint32(CH1_CTR)).toBe(1);

      // 채널 0은 계속 내려가고, 채널 1은 남은 에지 하나로 카운터가 오른다
      clock.tick(80);
      expect(rp2040.readUint32(CH0_CTR)).toBe(ch0Before - 10);
      pulse();
      expect(rp2040.readUint32(CH1_CTR)).toBe(2);
    });
  });
});
