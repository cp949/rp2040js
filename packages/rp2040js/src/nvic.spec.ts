// NVIC pending의 설정·해제와 ICSR의 pending 표시를 RP2040 버스로 확인한다.
// 근거: ARMv6-M NVIC 의미와 Cortex-M0+ Generic User Guide 4.2.9.1의 해석(pending은 래치이고, 처리 중이 아니고
// 라인이 아직 high인 레벨 IRQ는 ICPR로 상태가 바뀌지 않으며, 처리기에서 돌아올 때 라인을 다시 확인한다),
// 데이터시트 표 106(ICSR VECTPENDING은 enable 레지스터를 반영하고 PRIMASK는 반영하지 않는다).
// 이 모델의 하드웨어 IRQ 라인은 레벨 신호다. setInterrupt()가 라인 레벨을 정한다.
import { describe, expect, it } from 'vitest';
import { MockClock } from './clock/mock-clock.js';
import { RP2040 } from './rp2040.js';
import { opcodeBX, opcodeNOP } from './utils/assembler.js';

const ICSR = 0xe000ed04;
const VTOR = 0xe000ed08;
const NVIC_ISER = 0xe000e100;
const NVIC_ISPR = 0xe000e200;
const NVIC_ICPR = 0xe000e280;

// ICSR 필드(표 106)
const PENDSVSET = 1 << 28;
const PENDSTSET = 1 << 26;
const ISRPENDING = 1 << 22;
const VECTPENDING_SHIFT = 12;

const IRQ_TIMER0 = 0;
const IRQ_TIMER1 = 1;
const IRQ_RTC = 25;
const EXC_PENDSV = 14;
const EXC_SYSTICK = 15;

const CODE = 0x20000000;
const VECTOR_TABLE = 0x20000100;
const HANDLER = 0x20000200;

/** 모든 IRQ 벡터가 NOP 처리기를 가리키는 칩을 만든다. */
function createRP2040() {
  const rp2040 = new RP2040(new MockClock());
  for (let vector = 2; vector < 48; vector++) {
    rp2040.writeUint32(VECTOR_TABLE + vector * 4, HANDLER | 1);
  }
  rp2040.writeUint32(VTOR, VECTOR_TABLE);
  rp2040.writeUint16(CODE, opcodeNOP());
  rp2040.writeUint16(HANDLER, opcodeNOP());
  rp2040.core.SP = 0x20001000;
  rp2040.core.PC = CODE;
  return rp2040;
}

// ICPR은 하드웨어 IRQ(0~25)를 포함해 모든 IRQ의 pending을 지운다. 처리 중이 아니고 라인이 아직 high인 IRQ는 바뀌지 않는다.
describe('NVIC ICPR', () => {
  it.each([
    ['TIMER_IRQ_0', IRQ_TIMER0],
    ['RTC_IRQ', IRQ_RTC],
  ])('ISPR로 세운 %s는 라인이 low면 ICPR로 지워진다', (_name, irq) => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(NVIC_ISPR, 1 << irq);
    rp2040.writeUint32(NVIC_ICPR, 1 << irq);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
  });

  it.each([
    ['TIMER_IRQ_0', IRQ_TIMER0],
    ['RTC_IRQ', IRQ_RTC],
  ])('라인이 high인 %s는 ICPR 뒤에도 다시 pending이다', (_name, irq) => {
    const rp2040 = createRP2040();
    rp2040.setInterrupt(irq, true);
    rp2040.writeUint32(NVIC_ICPR, 1 << irq);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe((1 << irq) >>> 0);
  });
});

// 예외 진입은 그 IRQ의 pending을 지운다. 라인은 처리기에서 돌아올 때 다시 확인한다.
describe('IRQ 예외 진입', () => {
  it('ISPR로 세운 IRQ는 라인이 low면 진입할 때 pending이 지워진다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.writeUint32(NVIC_ISPR, 1 << IRQ_TIMER0);
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
  });

  it('진입은 같은 우선순위로 pending인 다른 IRQ의 pending을 지우지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(NVIC_ISER, (1 << IRQ_TIMER0) | (1 << IRQ_TIMER1));
    rp2040.writeUint32(NVIC_ISPR, (1 << IRQ_TIMER0) | (1 << IRQ_TIMER1));
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER1);
  });

  it('라인이 high로 남은 IRQ는 처리기에서 돌아온 뒤 다시 들어간다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14)); // 처리기: nop; bx lr
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.step(); // bx lr로 반환
    expect(rp2040.core.IPSR).toBe(0);
    rp2040.step(); // 다시 진입 + nop
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
  });

  it('처리기 안에서 라인이 내려간 IRQ는 돌아온 뒤 다시 들어가지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.setInterrupt(IRQ_TIMER0, false);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 주 프로그램의 nop
    expect(rp2040.core.IPSR).toBe(0);
    expect(rp2040.core.PC).toBe(CODE + 2);
  });

  it('처리기 안에서 ISPR로 자기 IRQ를 다시 세우면 돌아온 뒤 한 번만 다시 들어간다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.writeUint32(NVIC_ISPR, 1 << IRQ_TIMER0);
    rp2040.step(); // 진입 + nop
    rp2040.writeUint32(NVIC_ISPR, 1 << IRQ_TIMER0);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 다시 진입 + nop
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 주 프로그램의 nop
    expect(rp2040.core.IPSR).toBe(0);
    expect(rp2040.core.PC).toBe(CODE + 2);
  });

  // 아래 두 경우는 반환할 때 라인을 다시 확인하는 규칙을 확인한다.
  it('처리기가 라인이 high일 때 ICPR을 쓰고 라인을 내리면 돌아온 뒤 다시 들어가지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.writeUint32(NVIC_ICPR, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, false);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 주 프로그램의 nop
    expect(rp2040.core.IPSR).toBe(0);
    expect(rp2040.core.PC).toBe(CODE + 2);
  });

  it('처리기 안에서 라인이 내려갔다 다시 올라가면 돌아온 뒤 한 번 더 들어간다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.setInterrupt(IRQ_TIMER0, false);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 다시 진입 + nop
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, false);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 주 프로그램의 nop
    expect(rp2040.core.IPSR).toBe(0);
    expect(rp2040.core.PC).toBe(CODE + 2);
  });

  it('라인이 high여도 처리기 안에서는 pending이 아니고 돌아올 때 다시 pending이 된다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
    // 처리 중에는 같은 high 레벨을 다시 써도 pending이 되지 않는다
    rp2040.setInterrupt(IRQ_TIMER0, true);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
    rp2040.core.PM = true; // 반환 뒤 바로 다시 들어가지 않게 막는다
    rp2040.step(); // bx lr로 반환
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
  });
});

// pending은 래치다. 라인이 내려가도 남고 예외 진입이나 ICPR로만 지워진다.
describe('NVIC pending 래치', () => {
  it('라인이 low로 내려가도 pending은 남는다', () => {
    const rp2040 = createRP2040();
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.setInterrupt(IRQ_TIMER0, false);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
  });

  it('ISPR로 세운 TIMER_IRQ_1은 TIMER INTE를 써서 라인이 다시 low로 쓰여도 남는다', () => {
    const rp2040 = createRP2040();
    rp2040.core.PM = true;
    rp2040.writeUint32(NVIC_ISPR, 1 << 1);
    rp2040.writeUint32(0x40054038, 1); // TIMER INTE: 알람 0만 켠다
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << 1);
  });

  it('PRIMASK로 막은 동안 들어온 짧은 펄스는 PRIMASK를 풀면 처리된다', () => {
    const rp2040 = createRP2040();
    rp2040.core.PM = true;
    rp2040.writeUint32(NVIC_ISER, 1 << 5);
    rp2040.setInterrupt(5, true);
    rp2040.setInterrupt(5, false);
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(0);
    rp2040.core.PM = false;
    rp2040.core.interruptsUpdated = true;
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(16 + 5);
  });

  it('enable되지 않은 동안 들어온 짧은 펄스는 ISER로 enable하면 처리된다', () => {
    const rp2040 = createRP2040();
    rp2040.setInterrupt(5, true);
    rp2040.setInterrupt(5, false);
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(0);
    rp2040.writeUint32(NVIC_ISER, 1 << 5);
    rp2040.step();
    expect(rp2040.core.IPSR).toBe(16 + 5);
  });

  // 해석: 라인은 처리 중이 아닌 IRQ만 pending으로 붙잡는다. 그래서 ICPR이 남겨 두는 것도 처리 중이 아닌 IRQ뿐이다.
  it('처리 중인 IRQ의 pending은 라인이 high여도 ICPR로 지워지고 반환 뒤에는 지워지지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.writeUint32(NVIC_ISPR, 1 << IRQ_TIMER0);
    rp2040.writeUint32(NVIC_ICPR, 1 << IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
    rp2040.core.PM = true; // 반환 뒤 바로 다시 들어가지 않게 막는다
    rp2040.step(); // bx lr로 반환
    expect(rp2040.core.IPSR).toBe(0);
    // 반환으로 처리 중이 끝났으므로 high인 라인이 pending을 붙잡는다
    rp2040.writeUint32(NVIC_ICPR, 1 << IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
  });

  it('처리 중에 코어를 리셋하면 처리 중 기록이 지워져 high인 라인의 pending이 ICPR 뒤에도 남는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입
    rp2040.core.reset();
    rp2040.writeUint32(NVIC_ICPR, 1 << IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
  });

  it('처리 중에 라인이 low→high→low로 펄스를 내면 상승 에지가 pending으로 남아 돌아온 뒤 다시 들어간다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    rp2040.writeUint32(NVIC_ISER, 1 << IRQ_TIMER0);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // 진입 + nop
    rp2040.setInterrupt(IRQ_TIMER0, false);
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.setInterrupt(IRQ_TIMER0, false);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
    rp2040.step(); // bx lr로 반환
    rp2040.step(); // 다시 진입 + nop
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
  });

  it('높은 우선순위 IRQ가 선점했다 돌아와도 처리 중인 IRQ는 pending이 되지 않고 자기 처리기에서 돌아올 때 된다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint16(HANDLER + 2, opcodeBX(14));
    // IRQ 0은 우선순위 1, IRQ 5는 우선순위 0이다
    rp2040.writeUint32(0xe000e400, 1 << 6); // NVIC_IPR0
    rp2040.writeUint32(NVIC_ISER, (1 << IRQ_TIMER0) | (1 << 5));
    rp2040.setInterrupt(IRQ_TIMER0, true);
    rp2040.step(); // IRQ 0 진입 + nop
    rp2040.setInterrupt(5, true);
    rp2040.setInterrupt(5, false);
    rp2040.step(); // IRQ 5가 선점 + nop
    expect(rp2040.core.IPSR).toBe(16 + 5);
    rp2040.step(); // IRQ 5에서 반환
    expect(rp2040.core.IPSR).toBe(16 + IRQ_TIMER0);
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(0);
    rp2040.core.PM = true;
    rp2040.step(); // IRQ 0의 bx lr로 반환
    expect(rp2040.readUint32(NVIC_ISPR)).toBe(1 << IRQ_TIMER0);
  });
});

// VECTPENDING은 enable 레지스터를 반영한다(표 106). ISRPENDING은 외부 IRQ만 센다.
describe('ICSR pending 표시', () => {
  it('enable되지 않은 IRQ의 pending은 VECTPENDING과 ISRPENDING에 나타나지 않는다', () => {
    const rp2040 = createRP2040();
    rp2040.setInterrupt(5, true);
    expect(rp2040.readUint32(ICSR)).toBe(0);
  });

  it('VECTPENDING은 우선순위가 높아도 enable되지 않은 IRQ를 건너뛰고 enable된 IRQ 번호를 보고한다', () => {
    const rp2040 = createRP2040();
    rp2040.core.PM = true;
    // IRQ 3은 우선순위 0(기본)이고 enable되지 않았다. IRQ 5는 우선순위 3이다.
    rp2040.writeUint32(0xe000e404, 3 << 14);
    rp2040.writeUint32(NVIC_ISER, 1 << 5);
    rp2040.setInterrupt(3, true);
    rp2040.setInterrupt(5, true);
    expect((rp2040.readUint32(ICSR) >>> VECTPENDING_SHIFT) & 0x1ff).toBe(16 + 5);
  });

  it('enable된 IRQ의 pending은 VECTPENDING과 ISRPENDING에 나타난다', () => {
    const rp2040 = createRP2040();
    rp2040.core.PM = true; // PRIMASK는 VECTPENDING에 반영하지 않는다
    rp2040.writeUint32(NVIC_ISER, 1 << 5);
    rp2040.setInterrupt(5, true);
    expect(rp2040.readUint32(ICSR)).toBe(ISRPENDING | ((16 + 5) << VECTPENDING_SHIFT));
  });

  it.each([
    ['PendSV', PENDSVSET, EXC_PENDSV],
    ['SysTick', PENDSTSET, EXC_SYSTICK],
  ])(
    '%s pending은 VECTPENDING에 나타나지만 외부 IRQ가 아니라 ISRPENDING은 0이다',
    (_name, setBit, exc) => {
      const rp2040 = createRP2040();
      rp2040.core.PM = true;
      rp2040.writeUint32(ICSR, setBit);
      expect(rp2040.readUint32(ICSR)).toBe(setBit | (exc << VECTPENDING_SHIFT));
    },
  );
});

describe('비트 31이 서도 부호 없는 값으로 읽는다', () => {
  it('ICSR.NMIPENDSET(bit 31)이 켜지면 ICSR을 부호 없이 읽는다', () => {
    const rp2040 = createRP2040();
    rp2040.core.PM = true;
    rp2040.writeUint32(ICSR, 1 << 31);
    expect(rp2040.readUint32(ICSR)).toBe((0x80000000 | (2 << VECTPENDING_SHIFT)) >>> 0);
  });

  it('IPR0에서 IRQ 3의 우선순위가 3이면 NVIC_IPR0을 부호 없이 읽는다', () => {
    const rp2040 = createRP2040();
    rp2040.writeUint32(0xe000e400, 3 << 30);
    expect(rp2040.readUint32(0xe000e400)).toBe(0xc0000000);
  });
});
