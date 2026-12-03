/** 예외 번호(ARMv6-M). IPSR와 벡터 테이블 인덱스가 같은 번호를 쓴다. */
export const EXC_RESET = 1;
export const EXC_NMI = 2;
export const EXC_HARDFAULT = 3;
export const EXC_SVCALL = 11;
export const EXC_PENDSV = 14;
export const EXC_SYSTICK = 15;
/** IRQ n의 예외 번호는 `EXC_IRQ_BASE + n`이다. */
export const EXC_IRQ_BASE = 16;

/** 우선순위 숫자의 상한. 스레드 모드의 실행 우선순위이고, 어떤 예외보다 낮다. */
export const LOWEST_PRIORITY = 4;

/** ICSR 비트(표 106). */
export const ICSR_NMIPENDSET = 1 << 31;
export const ICSR_PENDSVSET = 1 << 28;
export const ICSR_PENDSVCLR = 1 << 27;
const SHCSR_SVCALLPENDED = 1 << 15;
export const ICSR_PENDSTSET = 1 << 26;
export const ICSR_PENDSTCLR = 1 << 25;
const ICSR_ISRPENDING = 1 << 22;
const ICSR_VECTPENDING_SHIFT = 12;
const ICSR_VECT_MASK = 0x1ff;

/** 우선순위 칸의 수. 비트 7:6의 2비트 값이라 0~3이다. */
const PRIORITY_LEVELS = 4;
const DEFAULT_PRIORITIES = [0xffffffff, 0x0, 0x0, 0x0];

/**
 * 코어 하나의 예외 pending·enable·우선순위 상태다. `CortexM0Core`가 하나씩 갖는다.
 *
 * - 외부 IRQ 32개와 시스템 예외(NMI, SVCall, PendSV, SysTick)의 pending, IRQ의 enable·active,
 *   IPR·SHPR2·SHPR3 우선순위, IRQ 라인 레벨, NMI 마스크와 신호를 가진다.
 * - IPSR, PRIMASK, 예외 진입·반환, 스택 프레임, 대기 해제는 코어가 맡는다. 코어는 실행 우선순위를
 *   `take()`에 넘기고, 이 모듈은 코어를 모른다.
 * - 상태가 바뀌면 `onChange(newlyPending)`로 알린다. 코어가 대기를 풀고 SEVONPEND 이벤트를 정한다.
 *   `newlyPending`은 pending이 아니던 예외가 pending이 되었을 때만 true다.
 * - pending은 래치다(ARMv6-M, Cortex-M0+ Generic User Guide 4.2.9.1). 라인이 low로 내려가도 남고,
 *   예외 진입(`activate`)이나 ICPR 쓰기만 지운다.
 */
export class Nvic {
  private irqPending = 0;
  private irqEnabled = 0;
  // 주변장치가 setLine()으로 올린 IRQ 라인 레벨. 리셋 뒤와 처리기 반환 때 high인 라인은 다시 pending이 되고,
  // ICPR은 처리 중이 아니고 라인이 high인 IRQ의 pending을 지우지 않는다.
  private lineLevels = 0;
  // 처리 중(활성)인 IRQ. 활성 중에는 라인이 high여도 pending이 되지 않고, 반환할 때 라인을 다시 확인한다.
  private active = 0;
  // 우선순위 값별로 그 우선순위인 IRQ의 비트 집합을 둔다.
  private priorities = [...DEFAULT_PRIORITIES];
  private nmiPending = false;
  private svCallPending = false;
  private pendSvPending = false;
  private sysTickPending = false;
  private shpr2Value = 0;
  private shpr3Value = 0;
  // SYSCFG PROCn_NMI_MASK(§2.3.2). 켠 비트의 IRQ 라인이 하나라도 high면 이 코어의 NMI 신호가 high다.
  private nmiMaskValue = 0;
  // NMI 신호의 현재 레벨. 신호가 올라갈 때만 NMI를 pending으로 만든다(표 128 NMIPENDSET).
  private nmiLine = false;

  constructor(private readonly onChange: (newlyPending: boolean) => void) {}

  /** 코어 리셋 때 부른다. 알리지 않는다. 라인과 NMI 마스크는 주변장치·SYSCFG가 정하므로 지우지 않는다. */
  reset() {
    this.irqEnabled = 0;
    this.irqPending = this.lineLevels;
    this.active = 0;
    this.priorities = [...DEFAULT_PRIORITIES];
    // NMI 신호가 high로 남아 있으면 리셋 뒤 바로 NMI를 받는다(§2.3.2 주의).
    this.nmiPending = this.nmiLine;
    this.svCallPending = false;
    this.pendSvPending = false;
    this.sysTickPending = false;
    this.shpr2Value = 0;
    this.shpr3Value = 0;
  }

  /** pending인 IRQ의 비트 집합이다. enable과 무관하다. */
  get pending() {
    return this.irqPending;
  }

  get enabled() {
    return this.irqEnabled;
  }

  /** 주변장치가 IRQ 라인 레벨을 정한다. 라인이 low에서 high로 오르면 pending이 된다. */
  setLine(irq: number, value: boolean) {
    const irqBit = 1 << irq;
    if (!value) {
      this.lineLevels &= ~irqBit;
      if (this.nmiMaskValue & irqBit) {
        this.updateNmiLine();
      }
      return;
    }
    // 라인이 high이고 IRQ가 활성이 아니면 pending이 된다. 처리 중인 IRQ도 상승 에지에서는 pending이 된다.
    // 라인이 low로 내려가도 pending은 남는다. 예외 진입이나 ICPR 쓰기만 지운다.
    const rising = !(this.lineLevels & irqBit);
    this.lineLevels |= irqBit;
    if (!(this.irqPending & irqBit) && (rising || !(this.active & irqBit))) {
      this.irqPending |= irqBit;
      this.onChange(true);
    }
    if (this.nmiMaskValue & irqBit) {
      this.updateNmiLine();
    }
  }

  /** SYSCFG PROCn_NMI_MASK 값. 쓰면 NMI 신호를 다시 계산한다. */
  get nmiMask() {
    return this.nmiMaskValue;
  }

  set nmiMask(value: number) {
    this.nmiMaskValue = value;
    this.updateNmiLine();
  }

  private updateNmiLine() {
    const high = (this.lineLevels & this.nmiMaskValue) !== 0;
    const rising = high && !this.nmiLine;
    this.nmiLine = high;
    if (rising) {
      this.nmiPending = true;
      this.onChange(true);
    }
  }

  /** ISPR 쓰기. */
  setPending(mask: number) {
    const newlyPending = (mask & ~this.irqPending) !== 0;
    this.irqPending |= mask;
    this.onChange(newlyPending);
  }

  /**
   * ICPR 쓰기.
   * - 처리 중이 아니고 라인이 아직 high인 레벨 IRQ는 상태가 바뀌지 않는다(Cortex-M0+ Generic User Guide 4.2.9.1).
   * - 처리 중인 IRQ는 라인이 high여도 지운다. 처리 중에는 라인 레벨이 pending을 세우지 않기 때문이다(해석).
   */
  clearPending(mask: number) {
    const heldByLine = this.lineLevels & ~this.active;
    this.irqPending &= ~(mask & ~heldByLine);
  }

  /** ISER 쓰기. */
  enable(mask: number) {
    this.irqEnabled |= mask;
    this.onChange(false);
  }

  /** ICER 쓰기. 코어에 알리지 않는다. 끄는 일은 대기를 풀지 않는다. */
  disable(mask: number) {
    this.irqEnabled &= ~mask;
  }

  /** IPR 레지스터 `regIndex`(0~7)의 값. IRQ마다 비트 7:6에 우선순위가 있다. */
  readIpr(regIndex: number) {
    let result = 0;
    for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
      const irq = regIndex * 4 + byteIndex;
      for (let priority = 0; priority < PRIORITY_LEVELS; priority++) {
        if (this.priorities[priority] & (1 << irq)) {
          result |= priority << (8 * byteIndex + 6);
        }
      }
    }
    return result >>> 0;
  }

  writeIpr(regIndex: number, value: number) {
    for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
      const irq = regIndex * 4 + byteIndex;
      const newPriority = (value >> (8 * byteIndex + 6)) & 0x3;
      for (let priority = 0; priority < PRIORITY_LEVELS; priority++) {
        this.priorities[priority] &= ~(1 << irq);
      }
      this.priorities[newPriority] |= 1 << irq;
    }
    this.onChange(false);
  }

  /** SVCall 우선순위(SHPR2 비트 31:30)가 있는 레지스터. */
  get shpr2() {
    return this.shpr2Value;
  }

  set shpr2(value: number) {
    this.shpr2Value = value;
    this.onChange(false);
  }

  /** PendSV(비트 23:22)와 SysTick(비트 31:30)의 우선순위가 있는 레지스터. */
  get shpr3() {
    return this.shpr3Value;
  }

  set shpr3(value: number) {
    this.shpr3Value = value;
    this.onChange(false);
  }

  /** 예외 번호 `n`의 우선순위. 숫자가 작을수록 높다. IRQ가 아닌 번호 중 모르는 예외는 가장 낮다. */
  exceptionPriority(n: number) {
    switch (n) {
      case EXC_RESET:
        return -3;
      case EXC_NMI:
        return -2;
      case EXC_HARDFAULT:
        return -1;
      case EXC_SVCALL:
        return this.shpr2Value >>> 30;
      case EXC_PENDSV:
        return (this.shpr3Value >> 22) & 0x3;
      case EXC_SYSTICK:
        return this.shpr3Value >>> 30;
      default: {
        if (n < EXC_IRQ_BASE) {
          return LOWEST_PRIORITY;
        }
        const irqBit = 1 << (n - EXC_IRQ_BASE);
        for (let priority = 0; priority < PRIORITY_LEVELS; priority++) {
          if (this.priorities[priority] & irqBit) {
            return priority;
          }
        }
        return LOWEST_PRIORITY;
      }
    }
  }

  /**
   * pending이고 받을 수 있는(IRQ는 enable된) 예외 중 우선순위가 가장 높은 것의 예외 번호. 없으면 0이다.
   * - 같은 우선순위에서는 SVCall, PendSV, SysTick, 번호가 작은 IRQ 순이다.
   * - 실행 우선순위와 PRIMASK는 보지 않는다. 받을지는 `take()`가 정한다.
   */
  private highestPending() {
    if (this.nmiPending) {
      return EXC_NMI;
    }
    const svCallPriority = this.shpr2Value >>> 30;
    const pendSvPriority = (this.shpr3Value >> 22) & 0x3;
    const sysTickPriority = this.shpr3Value >>> 30;
    const irqs = this.irqPending & this.irqEnabled;
    for (let priority = 0; priority < LOWEST_PRIORITY; priority++) {
      if (this.svCallPending && priority === svCallPriority) {
        return EXC_SVCALL;
      }
      if (this.pendSvPending && priority === pendSvPriority) {
        return EXC_PENDSV;
      }
      if (this.sysTickPending && priority === sysTickPriority) {
        return EXC_SYSTICK;
      }
      const level = irqs & this.priorities[priority];
      if (level) {
        // 가장 낮은 번호의 켜진 비트
        return EXC_IRQ_BASE + 31 - Math.clz32(level & -level);
      }
    }
    return 0;
  }

  /** VECTPENDING(표 106). enable 레지스터를 반영하고 PRIMASK는 반영하지 않는다. */
  get vectPending() {
    return this.highestPending();
  }

  /** pending이고 받을 수 있는 예외 중 가장 높은 우선순위. 없으면 `LOWEST_PRIORITY`다. */
  get pendingPriority() {
    const exception = this.highestPending();
    return exception ? this.exceptionPriority(exception) : LOWEST_PRIORITY;
  }

  /**
   * 실행 우선순위보다 높은 pending 예외 중 가장 높은 것의 번호를 돌려준다. 없으면 0이다.
   * - 같은 우선순위(활성 예외, NMI 처리 중 NMI)는 선점하지 못한다.
   * - 시스템 예외는 이때 pending을 지운다.
   * - IRQ는 pending을 그대로 둔다. 진입이 끝난 뒤 코어가 `activate()`를 불러야 한다.
   *   HardFault로 승격하거나 lockup이면 pending으로 남아야 하기 때문이다.
   */
  take(executionPriority: number) {
    const exception = this.highestPending();
    if (!exception || this.exceptionPriority(exception) >= executionPriority) {
      return 0;
    }
    switch (exception) {
      case EXC_NMI:
        this.nmiPending = false;
        break;
      case EXC_SVCALL:
        this.svCallPending = false;
        break;
      case EXC_PENDSV:
        this.pendSvPending = false;
        break;
      case EXC_SYSTICK:
        this.sysTickPending = false;
        break;
    }
    return exception;
  }

  /** IRQ 진입이 끝났을 때 부른다. pending을 지우고 IRQ를 활성으로 둔다. 라인은 반환할 때 다시 확인한다. */
  activate(irq: number) {
    this.irqPending &= ~(1 << irq);
    this.active |= 1 << irq;
  }

  /** IRQ 처리기에서 돌아올 때 부른다. 라인이 여전히 high이면 다시 pending이 된다(레벨 인터럽트). */
  deactivate(irq: number) {
    const irqBit = 1 << irq;
    this.active &= ~irqBit;
    if (this.lineLevels & irqBit && !(this.irqPending & irqBit)) {
      this.irqPending |= irqBit;
      this.onChange(true);
    }
  }

  /**
   * SVC 명령이 부른다. 명령 실행 중이라 대기 해제와 SEVONPEND 이벤트를 알리지 않는다.
   * 코어가 `interruptsUpdated`를 직접 올린다.
   */
  pendSvCall() {
    this.svCallPending = true;
  }

  /** SysTick 알람이 부른다. */
  pendSysTick() {
    const newlyPending = !this.sysTickPending;
    this.sysTickPending = true;
    this.onChange(newlyPending);
  }

  /**
   * ICSR 쓰기. SET 비트를 모두 반영하고 한 번만 알린다. CLR만 쓰면 알리지 않는다.
   * 같은 쓰기에 SET과 CLR이 함께 있으면 CLR이 이긴다. 기존 동작을 그대로 옮겼다.
   */
  writeIcsr(value: number) {
    let newlyPending = false;
    if (value & ICSR_NMIPENDSET) {
      newlyPending ||= !this.nmiPending;
      this.nmiPending = true;
    }
    if (value & ICSR_PENDSVSET) {
      newlyPending ||= !this.pendSvPending;
      this.pendSvPending = true;
    }
    if (value & ICSR_PENDSVCLR) {
      this.pendSvPending = false;
    }
    if (value & ICSR_PENDSTSET) {
      newlyPending ||= !this.sysTickPending;
      this.sysTickPending = true;
    }
    if (value & ICSR_PENDSTCLR) {
      this.sysTickPending = false;
    }
    if (value & (ICSR_NMIPENDSET | ICSR_PENDSVSET | ICSR_PENDSTSET)) {
      this.onChange(newlyPending);
    }
  }

  /**
   * SHCSR 쓰기(표 113). SVCALLPENDED(비트 15)가 1이면 SVCall을 pending으로 세우고 0이면 지운다.
   * 새로 pending이 되면 한 번 알린다. 나머지 비트는 예약이다.
   */
  writeShcsr(value: number) {
    const pend = (value & SHCSR_SVCALLPENDED) !== 0;
    const newlyPending = pend && !this.svCallPending;
    this.svCallPending = pend;
    this.onChange(newlyPending);
  }

  /** SHCSR 읽기(표 113). SVCall이 pending이면 SVCALLPENDED(비트 15)가 1이다. */
  readShcsr() {
    return this.svCallPending ? SHCSR_SVCALLPENDED : 0;
  }

  /**
   * 모든 IRQ의 활성 표시를 지운다. AIRCR.VECTCLRACTIVE(표 108)가 부른다.
   * pending은 그대로 둔다.
   */
  clearActive() {
    this.active = 0;
  }

  /** ICSR 읽기. `vectActive`는 코어의 IPSR다. */
  readIcsr(vectActive: number) {
    // ISRPENDING은 enable된 외부 IRQ의 pending만 센다(가정: VECTPENDING과 같이 enable을 반영한다).
    const isrPending = (this.irqPending & this.irqEnabled) !== 0;
    return (
      ((this.nmiPending ? ICSR_NMIPENDSET : 0) |
        (this.pendSvPending ? ICSR_PENDSVSET : 0) |
        (this.sysTickPending ? ICSR_PENDSTSET : 0) |
        (isrPending ? ICSR_ISRPENDING : 0) |
        (this.highestPending() << ICSR_VECTPENDING_SHIFT) |
        (vectActive & ICSR_VECT_MASK)) >>>
      0
    );
  }

  /** 시스템 예외(NMI, SVCall, PendSV, SysTick)가 pending인지 돌려준다. */
  isSystemPending(exception: number) {
    switch (exception) {
      case EXC_NMI:
        return this.nmiPending;
      case EXC_SVCALL:
        return this.svCallPending;
      case EXC_PENDSV:
        return this.pendSvPending;
      case EXC_SYSTICK:
        return this.sysTickPending;
      default:
        return false;
    }
  }
}
