import { describe, expect, it } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { GPIOPinState } from '../gpio-pin.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';

const PWM_BASE = 0x40050000;
const CH0_CSR = PWM_BASE + 0x00;
const CH0_DIV = PWM_BASE + 0x04;
const CH0_CTR = PWM_BASE + 0x08;
const CH0_CC = PWM_BASE + 0x0c;
const CH0_TOP = PWM_BASE + 0x10;
const CH1_CSR = PWM_BASE + 0x14;
const CH1_TOP = PWM_BASE + 0x24;
const PWM_EN = PWM_BASE + 0xa0;
const PWM_INTR = PWM_BASE + 0xa4;
const PWM_INTE = PWM_BASE + 0xa8;
const PWM_INTF = PWM_BASE + 0xac;
const PWM_INTS = PWM_BASE + 0xb0;

const ATOMIC_XOR = 0x1000;
const ATOMIC_SET = 0x2000;
const ATOMIC_CLEAR = 0x3000;

/* CH0_CSR bits */
const CSR_PH_ADV = 1 << 7;
const CSR_PH_RET = 1 << 6;
const CSR_EN = 1 << 0;
const CSR_PH_CORRECT = 1 << 1;
const CSR_A_INV = 1 << 2;
const CSR_B_INV = 1 << 3;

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

  describe('출력 파형', () => {
    // 채널 0의 A·B 출력은 GPIO0·GPIO1이다(데이터시트 Table 525). 시스템 클럭은 125MHz라 1사이클이 8ns다.
    const GPIO0_CTRL = 0x40014000 + 4;
    const GPIO1_CTRL = 0x40014000 + 1 * 8 + 4;
    const FUNCSEL_PWM = 4;
    const NANOS_PER_CYCLE = 8;
    const TOP = 1000;
    const CC_A = 100;
    const CC_B = 250;

    interface Edge {
      cycle: number;
      high: boolean;
    }

    /** TOP=1000, DIV=1로 채널 0을 켜고 A·B 핀의 변화 시각(사이클)을 기록한다. CC 기본값은 A=100·B=250이다. */
    function setupChannel0(csr: number, ccA = CC_A, ccB = CC_B) {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(GPIO0_CTRL, FUNCSEL_PWM);
      rp2040.writeUint32(GPIO1_CTRL, FUNCSEL_PWM);
      rp2040.writeUint32(CH0_TOP, TOP);
      rp2040.writeUint32(CH0_CC, (ccB << 16) | ccA);
      const start = clock.nanos;
      const edgesA: Edge[] = [];
      const edgesB: Edge[] = [];
      const record = (edges: Edge[]) => (state: GPIOPinState) => {
        edges.push({
          cycle: (clock.nanos - start) / NANOS_PER_CYCLE,
          high: state === GPIOPinState.High,
        });
      };
      rp2040.gpio[0].addListener(record(edgesA));
      rp2040.gpio[1].addListener(record(edgesB));
      rp2040.writeUint32(CH0_CSR, csr | CSR_EN);
      const run = (cycles: number) => clock.tick(cycles * NANOS_PER_CYCLE);
      return { rp2040, edgesA, edgesB, run };
    }

    /** 변화 목록에서 지정한 사이클의 출력 레벨을 구한다. 첫 변화 전에는 low다. */
    function levelAt(edges: Edge[], cycle: number) {
      let level = false;
      for (const edge of edges) {
        if (edge.cycle > cycle) break;
        level = edge.high;
      }
      return level;
    }

    function highCycles(edges: Edge[], from: number, to: number) {
      let count = 0;
      for (let cycle = from; cycle < to; cycle++) {
        if (levelAt(edges, cycle)) count++;
      }
      return count;
    }

    function toTuples(edges: Edge[]) {
      return edges.map(({ cycle, high }) => [cycle, high]);
    }

    describe('phase-correct', () => {
      it('주기가 (TOP+1)×2 = 2002 사이클이다', () => {
        // 데이터시트 §4.5.2.6: period = (TOP + 1) × (PH_CORRECT + 1) × DIV
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        // 카운터는 TOP까지 올라간 뒤 TOP에서 한 사이클 더 머물고 0까지 내려오며, 2002사이클째에 다시 0에서 올라간다.
        const checkpoints = [1000, 1001, 1002, 2001, 2002, 2003, 4004];
        let elapsed = 0;
        const counters = checkpoints.map((cycle) => {
          run(cycle - elapsed);
          elapsed = cycle;
          return rp2040.readUint32(CH0_CTR);
        });
        expect(counters).toEqual([1000, 1000, 999, 0, 0, 1, 0]);
      });

      it('올라갈 때와 내려갈 때 모두 카운터 < CC이면 A·B가 high다', () => {
        // 데이터시트 §4.5.2.1, 그림 107: 출력은 일반 모드와 같은 비교를 쓴다.
        const { edgesA, edgesB, run } = setupChannel0(CSR_PH_CORRECT);
        run(8008);
        // 카운터 0에서 high, 올라가며 CC에서 low, 내려오며 CC 아래(2002-CC 사이클째)에서 high
        expect(toTuples(edgesA)).toEqual([
          [0, true],
          [100, false],
          [1902, true],
          [2102, false],
          [3904, true],
          [4104, false],
          [5906, true],
          [6106, false],
          [7908, true],
        ]);
        expect(toTuples(edgesB)).toEqual([
          [0, true],
          [250, false],
          [1752, true],
          [2252, false],
          [3754, true],
          [4254, false],
          [5756, true],
          [6256, false],
          [7758, true],
        ]);
      });

      it('한 주기 동안 high 사이클 수가 2×CC다', () => {
        const { edgesA, edgesB, run } = setupChannel0(CSR_PH_CORRECT);
        run(4004);
        expect(highCycles(edgesA, 2002, 4004)).toEqual(2 * CC_A);
        expect(highCycles(edgesB, 2002, 4004)).toEqual(2 * CC_B);
      });

      it('A_INV·B_INV는 출력 레벨을 뒤집는다', () => {
        const { edgesA, edgesB, run } = setupChannel0(CSR_PH_CORRECT | CSR_A_INV | CSR_B_INV);
        run(4004);
        expect(highCycles(edgesA, 2002, 4004)).toEqual(2002 - 2 * CC_A);
        expect(highCycles(edgesB, 2002, 4004)).toEqual(2002 - 2 * CC_B);
        expect(levelAt(edgesA, 0)).toBe(false);
        expect(levelAt(edgesA, 100)).toBe(true);
      });

      it('wrap 인터럽트는 카운터가 0으로 돌아올 때만 난다(8008 사이클 동안 4회)', () => {
        // 데이터시트 §4.5.2.7: phase-correct에서는 카운터가 0으로 돌아올 때 인터럽트 요청이 난다.
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        let count = 0;
        const clearAndCount = () => {
          if (rp2040.readUint32(PWM_INTR) & 1) {
            count++;
            rp2040.writeUint32(PWM_INTR, 1);
          }
        };
        for (let cycle = 0; cycle < 8008; cycle++) {
          run(1);
          clearAndCount();
          // TOP에서 방향이 바뀌는 1001·1002사이클째(2002 주기 안)에는 인터럽트가 없어야 한다.
          if (cycle % 2002 === 1001 || cycle % 2002 === 1002) {
            expect(rp2040.readUint32(PWM_INTR) & 1).toBe(0);
          }
        }
        expect(count).toBe(4);
      });

      it('wrap 인터럽트와 CC 갱신은 카운터가 0에서 0으로 넘어갈 때(2002사이클째) 일어난다', () => {
        // 데이터시트 §4.5.2.3: phase-correct에서 CC·TOP 사본은 0→0 전환 시점에 갱신된다.
        const { rp2040, edgesA, run } = setupChannel0(CSR_PH_CORRECT);
        run(10);
        rp2040.writeUint32(CH0_CC, (CC_B << 16) | 300);
        run(2001 - 10);
        expect(rp2040.readUint32(CH0_CTR)).toBe(0);
        expect(rp2040.readUint32(PWM_INTR) & 1).toBe(0);
        run(1);
        expect(rp2040.readUint32(PWM_INTR) & 1).toBe(1);
        run(2002);
        // 첫 주기는 이전 CC(100)로 내려오고, 2002사이클째부터 새 CC(300)를 쓴다.
        expect(toTuples(edgesA)).toEqual([
          [0, true],
          [100, false],
          [1902, true],
          [2302, false],
          [3704, true],
        ]);
      });

      it.each([
        { name: 'CC=0이면 항상 low다', cc: 0, high: 0 },
        { name: 'CC=TOP이면 카운터가 TOP인 두 사이클만 low다', cc: TOP, high: 2000 },
        { name: 'CC=TOP+1이면 항상 high다', cc: TOP + 1, high: 2002 },
        { name: 'CC>TOP+1이어도 항상 high다', cc: 0xffff, high: 2002 },
      ])('$name', ({ cc, high }) => {
        // 데이터시트 §4.5.2.2: 0%와 100% 출력은 토글 없이 유지된다.
        const { edgesA, run } = setupChannel0(CSR_PH_CORRECT, cc);
        run(4004);
        expect(highCycles(edgesA, 2002, 4004)).toBe(high);
        if (high === 0 || high === 2002) {
          expect(edgesA.length).toBeLessThanOrEqual(1);
        }
      });

      it('내려가는 중 EN을 껐다 켜도 카운터는 계속 내려간다', () => {
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        run(1500);
        expect(rp2040.readUint32(CH0_CTR)).toBe(501);
        rp2040.writeUint32(CH0_CSR, CSR_PH_CORRECT);
        rp2040.writeUint32(CH0_CSR, CSR_PH_CORRECT | CSR_EN);
        run(1);
        expect(rp2040.readUint32(CH0_CTR)).toBe(500);
      });

      it('내려가는 중 DIV를 바꿔도 카운터는 계속 내려간다', () => {
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        run(1500);
        rp2040.writeUint32(CH0_DIV, 2 << 4);
        run(2);
        expect(rp2040.readUint32(CH0_CTR)).toBe(500);
      });

      it('내려가는 중 CTR을 쓰면 쓴 값에서 계속 내려간다', () => {
        // 데이터시트는 CTR 쓰기가 방향을 바꾼다고 쓰지 않는다. 방향은 카운터 값과 별개 상태로 본다.
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        run(1500);
        rp2040.writeUint32(CH0_CTR, 300);
        run(1);
        expect(rp2040.readUint32(CH0_CTR)).toBe(299);
      });

      it('내려가는 중 PH_ADV는 카운터를 한 칸 더 내린다', () => {
        // 데이터시트 §4.5.2.8: PH_ADV는 카운트 enable 펄스를 하나 끼워 넣는다.
        const { rp2040, run } = setupChannel0(CSR_PH_CORRECT);
        rp2040.writeUint32(CH0_DIV, 2 << 4); // PH_ADV는 DIV가 1보다 클 때만 동작한다. 한 칸은 2사이클이다.
        run(3000);
        rp2040.writeUint32(CH0_CSR, CSR_PH_CORRECT | CSR_EN | CSR_PH_ADV);
        expect(rp2040.readUint32(CH0_CTR)).toBe(500);
      });
    });

    it('실행 중 A_INV를 바꾸면 출력이 바로 뒤집힌다', () => {
      const { rp2040, edgesA, run } = setupChannel0(0);
      run(50);
      rp2040.writeUint32(CH0_CSR, CSR_EN | CSR_A_INV);
      expect(levelAt(edgesA, 50)).toBe(false);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      expect(levelAt(edgesA, 50)).toBe(true);
    });

    describe('일반 모드', () => {
      it('enable 직후 CC > 0이면 카운터 0에서 출력이 high다', () => {
        // 데이터시트 §4.5.2.1: 카운터 < CC이면 high이므로 카운터 0에서 high다.
        const { edgesA, edgesB, run } = setupChannel0(0);
        // 2002사이클째의 두 번째 wrap 직전까지 본다.
        run(2001);
        expect(toTuples(edgesA)).toEqual([
          [0, true],
          [100, false],
          [1001, true],
          [1101, false],
        ]);
        expect(toTuples(edgesB)).toEqual([
          [0, true],
          [250, false],
          [1001, true],
          [1251, false],
        ]);
      });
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

  describe('INTR 쓰기', () => {
    // 채널 0·1이 모두 랩해 INTR 비트 0·1이 켜진 상태를 만든다. TOP 99는 100주기, 125MHz에서 800ns다.
    function setupTwoPendingChannels() {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      rp2040.writeUint32(CH0_TOP, 99);
      rp2040.writeUint32(CH1_TOP, 99);
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      rp2040.writeUint32(CH1_CSR, CSR_EN);
      clock.tick(800);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b11);
      return rp2040;
    }

    it.each([
      { alias: 'SET', bits: ATOMIC_SET },
      { alias: 'XOR', bits: ATOMIC_XOR },
      { alias: 'CLR', bits: ATOMIC_CLEAR },
    ])('원자적 $alias 쓰기는 값의 1인 비트의 인터럽트만 지운다', ({ bits }) => {
      const rp2040 = setupTwoPendingChannels();
      rp2040.writeUint32(PWM_INTR | bits, 0b01);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b10);
    });

    it('일반 쓰기는 값의 1인 비트의 인터럽트만 지운다', () => {
      const rp2040 = setupTwoPendingChannels();
      rp2040.writeUint32(PWM_INTR, 0b01);
      expect(rp2040.readUint32(PWM_INTR)).toEqual(0b10);
    });
  });

  describe('wrap DMA 요청(DREQ)', () => {
    const DMA_CH0_READ_ADDR = 0x50000000;
    const DMA_CH0_WRITE_ADDR = 0x50000004;
    const DMA_CH0_TRANS_COUNT = 0x50000008;
    const DMA_CH0_CTRL_TRIG = 0x5000000c;
    const DMA_EN = 1 << 0;
    const DMA_DATA_SIZE_WORD = 2 << 2;
    const DMA_INCR_READ = 1 << 4;
    const DMA_INCR_WRITE = 1 << 5;
    const DMA_TREQ_SHIFT = 15;
    const DREQ_PWM_WRAP0 = 24;
    const SRC = 0x20001000;
    const DST = 0x20002000;

    // 데이터시트 §4.5.2.7: wrap 펄스는 DMA에 한 사이클짜리 요청이고, DMA는 요청 한 번에 한 번 전송한다.
    // TOP 99는 100주기, 125MHz에서 800ns다.
    function setup() {
      const clock = new MockClock();
      const rp2040 = new RP2040(clock);
      for (let i = 0; i < 4; i++) {
        rp2040.writeUint32(SRC + i * 4, i + 1);
      }
      rp2040.writeUint32(CH0_TOP, 99);
      rp2040.writeUint32(DMA_CH0_READ_ADDR, SRC);
      rp2040.writeUint32(DMA_CH0_WRITE_ADDR, DST);
      rp2040.writeUint32(DMA_CH0_TRANS_COUNT, 4);
      rp2040.writeUint32(
        DMA_CH0_CTRL_TRIG,
        DMA_EN |
          DMA_DATA_SIZE_WORD |
          DMA_INCR_READ |
          DMA_INCR_WRITE |
          (DREQ_PWM_WRAP0 << DMA_TREQ_SHIFT),
      );
      rp2040.writeUint32(CH0_CSR, CSR_EN);
      return { clock, rp2040 };
    }
    const copied = (rp2040: RP2040) =>
      [0, 1, 2, 3].map((i) => rp2040.readUint32(DST + i * 4)).filter((v) => v !== 0).length;

    it('wrap마다 한 번만 전송하고 다음 wrap까지 전송하지 않는다', () => {
      const { clock, rp2040 } = setup();
      expect(copied(rp2040)).toBe(0);
      clock.tick(800);
      expect(copied(rp2040)).toBe(1);
      clock.tick(700);
      expect(copied(rp2040)).toBe(1);
      clock.tick(100);
      expect(copied(rp2040)).toBe(2);
    });
  });
});

// INTE·INTF·INTS와 IRQ 라인은 InterruptRegisters가 맡는다. 칩 주소로 같은 계약을 확인한다.
describe('RPPWM: 인터럽트 레지스터와 IRQ 라인', () => {
  const wrapPending = (rp2040: RP2040) => !!(rp2040.core.nvic.pending & (1 << IRQ.PWM_WRAP));

  // 채널 0이 한 번 wrap한 상태를 만든다. TOP 9이면 10사이클(125 MHz에서 80 ns)마다 wrap한다.
  function wrapOnce() {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    rp2040.writeUint32(CH0_TOP, 9);
    rp2040.writeUint32(CH0_CSR, CSR_EN);
    clock.tick(85);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    return rp2040;
  }

  it('INTE로 연 채널의 wrap은 INTS에 나오고 IRQ_PWM_WRAP을 pending으로 만든다', () => {
    const rp2040 = wrapOnce();
    expect(rp2040.readUint32(PWM_INTS)).toBe(0);
    expect(wrapPending(rp2040)).toBe(false);
    rp2040.writeUint32(PWM_INTE, 1);
    expect(rp2040.readUint32(PWM_INTE)).toBe(1);
    expect(rp2040.readUint32(PWM_INTS)).toBe(1);
    expect(wrapPending(rp2040)).toBe(true);
  });

  it('INTF는 INTS에 섞이고 INTR에는 섞이지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(PWM_INTF, 0x80);
    expect(rp2040.readUint32(PWM_INTR)).toBe(0);
    expect(rp2040.readUint32(PWM_INTS)).toBe(0x80);
    expect(wrapPending(rp2040)).toBe(true);
  });

  it('INTE·INTF의 XOR·SET·CLR 별칭은 현재 값에 적용된다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (const reg of [PWM_INTE, PWM_INTF]) {
      rp2040.writeUint32(reg, 0x0f);
      rp2040.writeUint32(reg | ATOMIC_CLEAR, 0x03);
      expect(rp2040.readUint32(reg)).toBe(0x0c);
      rp2040.writeUint32(reg | ATOMIC_SET, 0x30);
      expect(rp2040.readUint32(reg)).toBe(0x3c);
      rp2040.writeUint32(reg | ATOMIC_XOR, 0x0c);
      expect(rp2040.readUint32(reg)).toBe(0x30);
    }
  });

  it('INTR에 쓴 1인 비트만 지우고 INTS 쓰기는 값을 바꾸지 않는다', () => {
    const rp2040 = wrapOnce();
    rp2040.writeUint32(PWM_INTS, 1);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    rp2040.writeUint32(PWM_INTR | ATOMIC_XOR, 0x02);
    expect(rp2040.readUint32(PWM_INTR)).toBe(1);
    rp2040.writeUint32(PWM_INTR | ATOMIC_XOR, 0x01);
    expect(rp2040.readUint32(PWM_INTR)).toBe(0);
  });

  it('리셋하면 INTR·INTE·INTF가 0이 되고 IRQ 라인이 내려간다', () => {
    const rp2040 = wrapOnce();
    let level = false;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      if (irq === IRQ.PWM_WRAP) {
        level = value;
      }
      setInterrupt(irq, value);
    };
    rp2040.writeUint32(PWM_INTE, 1);
    rp2040.writeUint32(PWM_INTF, 2);
    expect(level).toBe(true);
    rp2040.pwm.reset();
    expect(level).toBe(false);
    expect([PWM_INTR, PWM_INTE, PWM_INTF].map((reg) => rp2040.readUint32(reg))).toEqual([0, 0, 0]);
  });
});

describe('RPPWM: 원자적 별칭 쓰기 결과가 비트 31을 켜도 부호 없는 값으로 읽는다', () => {
  it.each([
    { alias: 'XOR', bits: ATOMIC_XOR },
    { alias: 'SET', bits: ATOMIC_SET },
  ])('CH0_CC에 $alias 별칭으로 0x80000000을 쓰면 0x80000000으로 읽는다', ({ bits }) => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(CH0_CC | bits, 0x80000000);
    expect(rp2040.readUint32(CH0_CC)).toBe(0x80000000);
  });
});
