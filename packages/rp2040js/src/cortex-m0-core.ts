import { APB_START_ADDRESS, SIO_START_ADDRESS } from './bus.js';
import { EXC_HARDFAULT, EXC_IRQ_BASE, EXC_NMI, EXC_SVCALL, Nvic } from './nvic.js';
import type { RP2040 } from './rp2040.js';

/* oxlint-disable eslint/no-unused-vars */

const SYSM_APSR = 0;
const SYSM_IAPSR = 1;
const SYSM_EAPSR = 2;
const SYSM_XPSR = 3;
const SYSM_IPSR = 5;
const SYSM_EPSR = 6;
const SYSM_IEPSR = 7;
export const SYSM_MSP = 8;
export const SYSM_PSP = 9;
export const SYSM_PRIMASK = 16;
export const SYSM_CONTROL = 20;

/* oxlint-enable eslint/no-unused-vars */

// SCR 비트(데이터시트 표 109)
const SCR_SLEEPONEXIT = 1 << 1;
const SCR_SLEEPDEEP = 1 << 2;
const SCR_SEVONPEND = 1 << 4;
const SCR_WRITE_BITS = SCR_SEVONPEND | SCR_SLEEPDEEP | SCR_SLEEPONEXIT;

export enum ExecutionMode {
  Mode_Thread,
  Mode_Handler,
}

function signExtend8(value: number) {
  return (value << 24) >> 24;
}

function signExtend16(value: number) {
  return (value << 16) >> 16;
}

const spRegister = 13;
const pcRegister = 15;

enum StackPointerBank {
  SPmain,
  SPprocess,
}

const LOG_NAME = 'CortexM0Core';

/**
 * 예외 진입 사이클. 데이터시트 §2.4.3.6.1은 "최악 15사이클"이라 하고, 대기 상태 없는 메모리에서
 * 요청부터 처리기 첫 명령 준비까지가 15다. 최악값이 아닌 고정값으로 모든 진입에 쓴다(가정).
 * 예외 반환 비용은 데이터시트가 말하지 않아 더하지 않는다.
 */
const EXCEPTION_ENTRY_CYCLES = 15;

export class CortexM0Core {
  readonly registers = new Uint32Array(16);
  bankedSP: number = 0;
  cycles: number = 0;
  eventRegistered = false;
  waiting = false;
  // 대기가 WFE로 시작했다. WFE는 이벤트 레지스터로도 풀린다. WFI로 시작하면 false다.
  // 외부에서 waiting만 바꾸면 이 값은 그대로 남는다.
  private waitingForEvent = false;
  // chip dormant 상태(§2.11.3). WFI 대기(waiting)와 별개이고 인터럽트로 풀리지 않는다.
  // 바꾸는 쪽은 RPClocks뿐이고 다른 코드는 읽기만 한다. waiting과 달리 reset()은 지우지 않는다.
  dormant = false;

  // lockup 상태. HardFault·NMI 처리 중 fault가 나면 켜지고, 리셋(reset())만 푼다. 인터럽트로 풀리지 않는다.
  // 시계와 주변장치는 계속 진행한다. 켜져 있으면 executeInstruction()이 아무 명령도 실행하지 않는다.
  lockedUp = false;

  // 이미 처리한 버스 폴트 수(rp2040.busFaults). 명령 시작에 맞추고, 명령이 끝났을 때 더 늘었으면
  // 그 명령이 낸 폴트다. HardFault 진입·예외 진입도 자기 폴트를 처리한 뒤 값을 맞춘다.
  private busFaultsSeen = 0;

  // 이 걸음에서 끝낸 예외 진입의 비용. exceptionEntry()가 진입을 끝낼 때마다 더하고 executeInstruction()이 걸음의
  // 반환값에 더한 뒤 지운다. 진입 중 폴트로 HardFault로 승격하면 앞 진입은 끝나지 않아 한 번만 더해진다.
  // 처리기 첫 명령이 폴트를 내 진입이 두 번 끝나면 두 번 더한다.
  private entryCycles = 0;

  // APSR fields
  public N: boolean = false;
  public C: boolean = false;
  public Z: boolean = false;
  public V: boolean = false;

  // How many bytes to rewind the last break instruction
  public breakRewind = 0;

  // PRIMASK fields
  public PM: boolean = false;

  // CONTROL fields
  public SPSEL: StackPointerBank = StackPointerBank.SPmain;
  public nPRIV: boolean = false;

  currentMode: ExecutionMode = ExecutionMode.Mode_Thread;
  public IPSR: number = 0;
  /** 이 코어의 예외 pending·enable·우선순위 상태. 상태가 바뀌면 `exceptionStateChanged()`가 불린다. */
  readonly nvic = new Nvic((newlyPending) => this.exceptionStateChanged(newlyPending));
  interruptsUpdated = false;
  VTOR = 0;
  /** System Control Register(표 109). SEVONPEND만 동작에 쓰고 SLEEPDEEP·SLEEPONEXIT는 저장만 한다. */
  private scr = 0;

  /** Hook to listen for function calls - branch-link (BL/BLX) instructions */
  blTaken = (core: CortexM0Core, blx: boolean) => {
    void core; // surpress unused variable warnings
    void blx;
  };

  /** @param index 코어 번호. SIO `CPUID`가 돌려주는 값이다. */
  constructor(
    readonly rp2040: RP2040,
    readonly index: 0 | 1 = 0,
  ) {
    this.SP = 0xfffffffc;
    this.bankedSP = 0xfffffffc;
  }

  get logger() {
    return this.rp2040.logger;
  }

  reset() {
    // 리셋은 스레드 모드, IPSR 0, PRIMASK 0, CONTROL 0으로 시작한다(ARMv6-M TakeReset).
    // HardFault 처리 중 lockup에서 리셋하면 이 값들이 남아 다음 fault가 바로 lockup이 되므로 지운다.
    this.IPSR = 0;
    this.currentMode = ExecutionMode.Mode_Thread;
    this.PM = false;
    this.nPRIV = false;
    this.SPSEL = StackPointerBank.SPmain;
    this.interruptsUpdated = true;
    // NVIC·SCB 상태를 리셋값으로 돌린다(ARMv6-M B1.5.5). VTOR이 0이라 리셋 벡터는 0번지에서 읽는다.
    // IRQ 라인은 주변장치가 구동하므로 high인 라인만 pending으로 남긴다.
    this.VTOR = 0;
    this.nvic.reset();
    // SysTick도 코어(PPB) 레지스터라 함께 리셋한다. 켜 둔 채로 두면 리셋 직후 SysTick 예외가 들어온다.
    this.rp2040.ppbFor(this).reset();
    this.SP = this.rp2040.readUint32(this.VTOR);
    // ARMv6-M TakeReset에서 LR은 UNKNOWN이다. ARMv7-M처럼 잘못된 예외 반환 값 0xffffffff로 둔다(가정).
    // 다른 범용 레지스터도 UNKNOWN이라 그대로 둔다.
    this.LR = 0xffffffff;
    this.PC = this.rp2040.readUint32(this.VTOR + 4) & 0xfffffffe;
    this.cycles = 0;
    this.entryCycles = 0;
    this.rp2040.scheduler.resetCoreTime(this);
    this.lockedUp = false;
    // 리셋은 WFI·WFE 대기도 끝낸다. dormant는 클록 상태라 RPClocks가 푼다.
    this.waiting = false;
    this.waitingForEvent = false;
    // 리셋은 이벤트 레지스터를 지운다(§2.4.2.8.2). SCR 리셋값은 0이다(표 109).
    this.eventRegistered = false;
    this.scr = 0;
  }

  /**
   * 활성 예외 상태를 모두 지우고 스레드 모드로 돌아온다. AIRCR.VECTCLRACTIVE(표 108)가 부른다.
   * 스택은 다시 만들지 않는다. 디버거가 다시 설정해야 한다.
   */
  clearActiveExceptions() {
    this.IPSR = 0;
    this.currentMode = ExecutionMode.Mode_Thread;
    this.nvic.clearActive();
    this.interruptsUpdated = true;
  }

  get SCR() {
    return this.scr;
  }

  set SCR(value: number) {
    this.scr = value & SCR_WRITE_BITS;
  }

  get SP() {
    return this.registers[13];
  }

  set SP(value: number) {
    this.registers[13] = value & ~0x3;
  }

  get LR() {
    return this.registers[14];
  }

  set LR(value: number) {
    this.registers[14] = value;
  }

  get PC() {
    return this.registers[15];
  }

  set PC(value: number) {
    this.registers[15] = value;
  }

  get APSR() {
    return (
      (this.N ? 0x80000000 : 0) |
      (this.Z ? 0x40000000 : 0) |
      (this.C ? 0x20000000 : 0) |
      (this.V ? 0x10000000 : 0)
    );
  }

  set APSR(value: number) {
    this.N = !!(value & 0x80000000);
    this.Z = !!(value & 0x40000000);
    this.C = !!(value & 0x20000000);
    this.V = !!(value & 0x10000000);
  }

  get xPSR() {
    return this.APSR | this.IPSR | (1 << 24);
  }

  set xPSR(value: number) {
    this.APSR = value;
    this.IPSR = value & 0x3f;
  }

  checkCondition(cond: number) {
    // Evaluate base condition.
    let result = false;
    switch (cond >> 1) {
      case 0b000:
        result = this.Z;
        break;
      case 0b001:
        result = this.C;
        break;
      case 0b010:
        result = this.N;
        break;
      case 0b011:
        result = this.V;
        break;
      case 0b100:
        result = this.C && !this.Z;
        break;
      case 0b101:
        result = this.N === this.V;
        break;
      case 0b110:
        result = this.N === this.V && !this.Z;
        break;
      case 0b111:
        result = true;
        break;
    }
    return cond & 0b1 && cond != 0b1111 ? !result : result;
  }

  /**
   * 32비트 읽기. 비정렬 주소는 읽지 않고 폴트로 센다(ARMv6-M은 비정렬 접근이 폴트다, 읽기·쓰기 안 함은 가정).
   * 버스(`RP2040.readUint32`)는 DMA·GDB용으로 내림 정렬한 워드를 읽으므로 코어가 먼저 막는다.
   * 폴트일 때 돌려주는 0은 값으로 쓰지 않는다. 레지스터를 채우는 LDR은 `loadWord()`로 Rt를 그대로 둔다.
   */
  readUint32(address: number) {
    if (address & 3) {
      this.rp2040.busFaults++;
      return 0;
    }
    return this.rp2040.readUint32(address);
  }

  /** LDR의 32비트 읽기. 비정렬 주소는 폴트로 세고 Rt를 바꾸지 않는다. */
  private loadWord(Rt: number, address: number) {
    if (address & 3) {
      this.rp2040.busFaults++;
      return;
    }
    this.registers[Rt] = this.rp2040.readUint32(address);
  }

  readUint16(address: number) {
    return this.rp2040.readUint16(address);
  }

  readUint8(address: number) {
    return this.rp2040.readUint8(address);
  }

  /** 32비트 쓰기. 비정렬 주소는 쓰지 않고 폴트로 센다. 읽기와 같은 규칙이다. */
  writeUint32(address: number, value: number) {
    if (address & 3) {
      this.rp2040.busFaults++;
      return;
    }
    this.rp2040.writeUint32(address, value);
  }

  writeUint16(address: number, value: number) {
    this.rp2040.writeUint16(address, value);
  }

  writeUint8(address: number, value: number) {
    this.rp2040.writeUint8(address, value);
  }

  /**
   * LDRH·LDRSH의 하프워드 읽기. 홀수 주소는 읽지 않고 폴트로 세며 Rt를 바꾸지 않는다(ARMv6-M은 비정렬 접근이 항상 폴트다).
   * 명령 페치는 이 경로를 지나지 않는다. PC는 항상 짝수다.
   */
  private loadHalfword(Rt: number, address: number, signed = false) {
    if (address & 1) {
      this.rp2040.busFaults++;
      return;
    }
    const value = this.rp2040.readUint16(address);
    this.registers[Rt] = signed ? signExtend16(value) : value;
  }

  /** STRH의 하프워드 쓰기. 홀수 주소는 쓰지 않고 폴트로 센다. */
  private storeHalfword(address: number, value: number) {
    if (address & 1) {
      this.rp2040.busFaults++;
      return;
    }
    this.rp2040.writeUint16(address, value);
  }

  switchStack(stack: StackPointerBank) {
    if (this.SPSEL !== stack) {
      const temp = this.SP;
      this.SP = this.bankedSP;
      this.bankedSP = temp;
      this.SPSEL = stack;
    }
  }

  get SPprocess() {
    return this.SPSEL === StackPointerBank.SPprocess ? this.SP : this.bankedSP;
  }

  set SPprocess(value: number) {
    if (this.SPSEL === StackPointerBank.SPprocess) {
      this.SP = value;
    } else {
      this.bankedSP = (value & ~0x3) >>> 0;
    }
  }

  get SPmain() {
    return this.SPSEL === StackPointerBank.SPmain ? this.SP : this.bankedSP;
  }

  set SPmain(value: number) {
    if (this.SPSEL === StackPointerBank.SPmain) {
      this.SP = value;
    } else {
      this.bankedSP = (value & ~0x3) >>> 0;
    }
  }

  exceptionEntry(exceptionNumber: number) {
    // 벡터를 먼저 읽는다. 읽기가 폴트를 내면 상태를 바꾸기 전에 HardFault로 승격하거나 lockup한다.
    // 같은 명령 안에서 앞서 난 폴트(raiseHardFault 경로 등)와 구분하려고 진입 시점의 값과 비교한다.
    const faultsAtEntry = this.rp2040.busFaults;
    const vector = this.readUint32(this.VTOR + 4 * exceptionNumber);
    if (this.rp2040.busFaults !== faultsAtEntry) {
      this.escalateEntryFault(exceptionNumber);
      return;
    }
    // PushStack:
    let framePtr = 0;
    let framePtrAlign = 0;
    if (this.SPSEL && this.currentMode === ExecutionMode.Mode_Thread) {
      framePtrAlign = this.SPprocess & 0b100 ? 1 : 0;
      this.SPprocess = (this.SPprocess - 0x20) & ~0b100;
      framePtr = this.SPprocess;
    } else {
      framePtrAlign = this.SPmain & 0b100 ? 1 : 0;
      this.SPmain = (this.SPmain - 0x20) & ~0b100;
      framePtr = this.SPmain;
    }
    /* only the stack locations, not the store order, are architected */
    this.writeUint32(framePtr, this.registers[0]);
    this.writeUint32(framePtr + 0x4, this.registers[1]);
    this.writeUint32(framePtr + 0x8, this.registers[2]);
    this.writeUint32(framePtr + 0xc, this.registers[3]);
    this.writeUint32(framePtr + 0x10, this.registers[12]);
    this.writeUint32(framePtr + 0x14, this.LR);
    this.writeUint32(framePtr + 0x18, this.PC & ~1); // ReturnAddress(ExceptionType);
    this.writeUint32(framePtr + 0x1c, (this.xPSR & ~(1 << 9)) | (framePtrAlign << 9));
    // 프레임 쓰기가 폴트를 냈으면 SP는 이미 줄었고, 그 아래에 HardFault 프레임을 다시 쌓는다
    if (this.rp2040.busFaults !== faultsAtEntry) {
      this.escalateEntryFault(exceptionNumber);
      return;
    }
    if (this.currentMode == ExecutionMode.Mode_Handler) {
      this.LR = 0xfffffff1;
    } else {
      if (!this.SPSEL) {
        this.LR = 0xfffffff9;
      } else {
        this.LR = 0xfffffffd;
      }
    }
    // ExceptionTaken:
    this.currentMode = ExecutionMode.Mode_Handler; // Enter Handler Mode, now Privileged
    this.IPSR = exceptionNumber;
    this.switchStack(StackPointerBank.SPmain);
    this.eventRegistered = true;
    // 벡터의 bit 0은 Thumb 상태 비트다. PC에는 지운 주소를 둔다(ARMv6-M B1.5.6).
    this.PC = vector & 0xfffffffe;
    this.entryCycles += EXCEPTION_ENTRY_CYCLES;
  }

  /**
   * 예외 진입 중(벡터 읽기, 스택 프레임 쓰기) 버스 폴트가 났을 때의 처리.
   * - HardFault 진입이면 더 올릴 예외가 없어 lockup이다.
   * - HardFault·NMI 처리 중의 진입(HardFault를 선점한 NMI)도 lockup이다. HardFault로 다시 들어갈 수 없다.
   *   데이터시트 §2.4.3.6.1: "Exceptions on stacking from HardFault to NMI lockup at NMI priority."
   * - 그 밖의 예외는 HardFault로 승격한다.
   * IPSR은 진입을 끝내기 전이라 아직 진입 전 예외 번호다.
   */
  private escalateEntryFault(exceptionNumber: number) {
    this.busFaultsSeen = this.rp2040.busFaults;
    if (exceptionNumber === EXC_HARDFAULT || this.IPSR === EXC_HARDFAULT || this.IPSR === EXC_NMI) {
      this.enterLockup(`bus fault while entering exception ${exceptionNumber}`);
    } else {
      this.logger.warn(
        LOG_NAME,
        `HardFault: bus fault while entering exception ${exceptionNumber} at ${(this.PC & ~1).toString(16)}`,
      );
      this.exceptionEntry(EXC_HARDFAULT);
    }
    this.busFaultsSeen = this.rp2040.busFaults;
  }

  private enterLockup(reason: string) {
    this.lockedUp = true;
    this.logger.error(
      LOG_NAME,
      `Lockup: ${reason} at ${(this.PC & ~1).toString(16)} while handling exception ${this.IPSR}`,
    );
  }

  /**
   * HardFault(벡터 3, 우선순위 -1)로 진입한다. PRIMASK로 막지 못한다.
   * faultPC는 폴트를 낸 명령 주소이고 스택 프레임의 ReturnAddress가 된다(precise fault).
   * 폴트를 낸 명령이 이미 바꾼 레지스터와 메모리는 되돌리지 않는다.
   * HardFault나 NMI를 처리하는 중이면(IPSR 3, 2) 같은 우선순위 이하 예외로 진입할 수 없어 lockup이 된다.
   * lockup에서는 PC를 폴트 명령 주소에 두고 멈춘다.
   */
  raiseHardFault(faultPC: number, reason: string) {
    this.PC = faultPC;
    // 이 명령이 낸 폴트는 여기서 처리한다. 명령 끝에서 다시 처리하지 않게 맞춘다
    this.busFaultsSeen = this.rp2040.busFaults;
    if (this.IPSR === EXC_HARDFAULT || this.IPSR === EXC_NMI) {
      this.enterLockup(reason);
      return;
    }
    this.logger.warn(LOG_NAME, `HardFault: ${reason} at ${faultPC.toString(16)}`);
    this.exceptionEntry(EXC_HARDFAULT);
    this.busFaultsSeen = this.rp2040.busFaults;
  }

  exceptionReturn(excReturn: number) {
    const returningException = this.IPSR;
    let framePtr = this.SPmain;
    switch (excReturn & 0xf) {
      case 0b0001: // Return to Handler
        this.currentMode = ExecutionMode.Mode_Handler;
        this.switchStack(StackPointerBank.SPmain);
        break;
      case 0b1001: // Return to Thread using Main stack
        this.currentMode = ExecutionMode.Mode_Thread;
        this.switchStack(StackPointerBank.SPmain);
        break;
      case 0b1101: // Return to Thread using Process stack
        framePtr = this.SPprocess;
        this.currentMode = ExecutionMode.Mode_Thread;
        this.switchStack(StackPointerBank.SPprocess);
        break;
      // Assigning CurrentMode to Mode_Thread causes a drop in privilege
      // if CONTROL.nPRIV is set to 1
    }

    // PopStack:
    this.registers[0] = this.readUint32(framePtr); // Stack accesses are performed as Unprivileged accesses if
    this.registers[1] = this.readUint32(framePtr + 0x4); // CONTROL<0>=='1' && EXC_RETURN<3>=='1' Privileged otherwise
    this.registers[2] = this.readUint32(framePtr + 0x8);
    this.registers[3] = this.readUint32(framePtr + 0xc);
    this.registers[12] = this.readUint32(framePtr + 0x10);
    this.LR = this.readUint32(framePtr + 0x14);
    this.PC = this.readUint32(framePtr + 0x18);
    const psr = this.readUint32(framePtr + 0x1c);

    const framePtrAlign = psr & (1 << 9) ? 0b100 : 0;

    switch (excReturn & 0xf) {
      case 0b0001: // Returning to Handler mode
        this.SPmain = (this.SPmain + 0x20) | framePtrAlign;
        break;

      case 0b1001: // Returning to Thread mode using Main stack
        this.SPmain = (this.SPmain + 0x20) | framePtrAlign;
        break;

      case 0b1101: // Returning to Thread mode using Process stack
        this.SPprocess = (this.SPprocess + 0x20) | framePtrAlign;
        break;
    }

    this.APSR = psr & 0xf0000000;
    const forceThread = this.currentMode == ExecutionMode.Mode_Thread && this.nPRIV;
    this.IPSR = forceThread ? 0 : psr & 0x3f;
    this.interruptsUpdated = true;
    // IRQ에서 돌아올 때 라인이 여전히 high이면 다시 pending이 된다(ARMv6-M NVIC 레벨 인터럽트).
    if (returningException >= EXC_IRQ_BASE && returningException < EXC_IRQ_BASE + 32) {
      this.nvic.deactivate(returningException - EXC_IRQ_BASE);
    }
    // Thumb bit should always be one! EPSR<24> = psr<24>; // Load valid EPSR bits from memory
    this.eventRegistered = true;
    // if CurrentMode == Mode_Thread && SCR.SLEEPONEXIT == '1' then
    // SleepOnExit(); // IMPLEMENTATION DEFINED
  }

  /**
   * 실행 우선순위. 활성 예외의 우선순위이고, 스레드 모드는 LOWEST_PRIORITY다.
   * withPrimask가 true면 PRIMASK=1일 때 0으로 올린다.
   */
  private executionPriority(withPrimask: boolean) {
    const active = this.nvic.exceptionPriority(this.IPSR);
    return withPrimask && this.PM ? Math.min(active, 0) : active;
  }

  /**
   * 예외의 pending·enable·우선순위가 바뀌면 부른다. 대기 해제와 SEVONPEND 이벤트를 이 메서드가 모두 처리한다.
   * - newlyPending이 true이고 SCR.SEVONPEND가 켜져 있으면 이벤트 레지스터를 세운다(§2.4.2.8.2).
   *   enable되지 않은 IRQ도 포함한다(표 109).
   * - 대기가 풀릴 조건이 되면 waiting을 끈다. 예외는 다음 executeInstruction()이 실행 우선순위대로 받는다.
   */
  exceptionStateChanged(newlyPending = false) {
    this.interruptsUpdated = true;
    if (newlyPending && this.scr & SCR_SEVONPEND) {
      this.eventRegistered = true;
    }
    this.checkWakeup();
  }

  /** 다른 코어의 SEV를 받는다. 이벤트 레지스터를 세우고 WFE 대기면 깨어난다(§2.4.2.8.2). */
  receiveEvent() {
    this.eventRegistered = true;
    this.checkWakeup();
  }

  /**
   * 대기를 풀 조건을 확인한다.
   * - WFI: PRIMASK가 0이라면 선점할 우선순위의 pending 예외가 있으면 끝난다. PRIMASK=1이어도 깨어나지만 예외는 받지 않는다(§2.4.2.8.3).
   * - WFE: 이벤트 레지스터가 서 있거나 지금 선점할 수 있는 pending 예외가 있으면 끝난다(§2.4.2.8.2).
   *   선점 판단은 PRIMASK를 포함한다(가정). 깨운 사건은 이벤트 레지스터를 세운다.
   */
  private checkWakeup() {
    if (!this.waiting) {
      return;
    }
    if (this.waitingForEvent) {
      if (this.nvic.pendingPriority < this.executionPriority(true)) {
        this.eventRegistered = true;
      }
      if (!this.eventRegistered) {
        return;
      }
    } else if (this.nvic.pendingPriority >= this.executionPriority(false)) {
      return;
    }
    this.waiting = false;
    this.waitingForEvent = false;
  }

  checkForInterrupts() {
    // 예외는 실행 우선순위(활성 예외와 PRIMASK)보다 높을 때만 받는다. NMI도 같은 우선순위(NMI 처리 중)는 선점하지 못한다.
    // WFI·WFE 대기를 푸는 조건은 exceptionStateChanged()가 따로 정한다.
    const exception = this.nvic.take(this.executionPriority(true));
    if (!exception) {
      this.interruptsUpdated = false;
      return false;
    }
    this.exceptionEntry(exception);
    // 진입이 끝나야 IRQ의 pending이 활성으로 바뀐다. HardFault로 승격하거나 lockup이면 pending으로 남는다.
    if (exception >= EXC_IRQ_BASE && this.IPSR === exception) {
      this.nvic.activate(exception - EXC_IRQ_BASE);
    }
    return true;
  }

  readSpecialRegister(sysm: number) {
    switch (sysm) {
      case SYSM_APSR:
        return this.APSR;

      case SYSM_XPSR:
        // 해석: ARMv6-M에서 MRS로 읽는 EPSR 비트(T, 비트 24)는 0이다. 예외 스택에 쓰는 xPSR은 T=1을 유지한다.
        return (this.xPSR & ~(1 << 24)) >>> 0;

      // 해석(ARMv6-M ARM을 기억으로 따름, 원문 로컬 없음): SYSm 비트 0은 IPSR, 비트 1은 EPSR, 비트 2가 0이면 APSR 플래그를 읽는다.
      // EPSR 비트(T)는 MRS로 읽으면 0이다.
      case SYSM_IAPSR:
        return (this.APSR | this.IPSR) >>> 0;

      case SYSM_EAPSR:
        return this.APSR >>> 0;

      case SYSM_IPSR:
      case SYSM_IEPSR:
        return this.IPSR;

      case SYSM_EPSR:
        return 0;

      case SYSM_PRIMASK:
        return this.PM ? 1 : 0;

      case SYSM_MSP:
        return this.SPmain;

      case SYSM_PSP:
        return this.SPprocess;

      case SYSM_CONTROL:
        return (this.SPSEL === StackPointerBank.SPprocess ? 2 : 0) | (this.nPRIV ? 1 : 0);

      default:
        this.logger.warn(LOG_NAME, `MRS with unimplemented SYSm value: ${sysm}`);
        return 0;
    }
  }

  writeSpecialRegister(sysm: number, value: number) {
    switch (sysm) {
      // MSR은 APSR 플래그만 쓴다. IPSR·EPSR 쓰기는 무시한다(ARMv6-M MSR, 해석).
      // IPSR을 바꾸면 처리기 반환이 끝내는 예외와 처리 중 IRQ 기록이 어긋난다.
      case SYSM_APSR:
      case SYSM_IAPSR:
      case SYSM_EAPSR:
      case SYSM_XPSR:
        this.APSR = value;
        break;

      case SYSM_IPSR:
      case SYSM_EPSR:
      case SYSM_IEPSR:
        break;

      case SYSM_PRIMASK:
        this.PM = !!(value & 1);
        this.interruptsUpdated = true;
        break;

      case SYSM_MSP:
        this.SPmain = value;
        break;

      case SYSM_PSP:
        this.SPprocess = value;
        break;

      case SYSM_CONTROL:
        this.nPRIV = !!(value & 1);
        if (this.currentMode === ExecutionMode.Mode_Thread) {
          this.switchStack(value & 2 ? StackPointerBank.SPprocess : StackPointerBank.SPmain);
        }
        break;

      // 구현하지 않은 SYSm에 쓰는 MSR은 값을 버린다. 반환값은 없다.
      default:
        this.logger.warn(LOG_NAME, `MSR with unimplemented SYSm value: ${sysm}`);
        break;
    }
  }

  BXWritePC(address: number) {
    if (this.currentMode == ExecutionMode.Mode_Handler && address >>> 28 == 0b1111) {
      this.exceptionReturn(address & 0x0fffffff);
    } else {
      this.PC = address & ~1;
    }
  }

  private substractUpdateFlags(minuend: number, subtrahend: number, borrow = 0) {
    const result = minuend - subtrahend - borrow;
    this.N = !!(result & 0x80000000);
    this.Z = (result & 0xffffffff) === 0;
    this.C = minuend >= subtrahend + borrow;
    this.V =
      (!!(result & 0x80000000) && !(minuend & 0x80000000) && !!(subtrahend & 0x80000000)) ||
      (!(result & 0x80000000) && !!(minuend & 0x80000000) && !(subtrahend & 0x80000000));
    return result;
  }

  private addUpdateFlags(addend1: number, addend2: number, carry = 0) {
    const unsignedSum = (addend1 + addend2 + carry) >>> 0;
    const signedSum = (addend1 | 0) + (addend2 | 0) + carry;
    const result = addend1 + addend2 + carry;
    this.N = !!(result & 0x80000000);
    this.Z = (result & 0xffffffff) === 0;
    this.C = result === unsignedSum ? false : true;
    this.V = (result | 0) === signedSum ? false : true;
    return result & 0xffffffff;
  }

  cyclesIO(addr: number, write = false) {
    addr = addr >>> 0;
    if (addr >= SIO_START_ADDRESS && addr < SIO_START_ADDRESS + 0x10000000) {
      return 0;
    }
    if (addr >= APB_START_ADDRESS && addr < APB_START_ADDRESS + 0x10000000) {
      return write ? 4 : 3;
    }
    return 1;
  }

  // 현재 코어를 이 코어로 바꿔 명령 하나를 실행한다. 처리기가 예외를 던져도 core0으로 돌린다.
  private executeAsCurrentCore(): number {
    const { rp2040 } = this;
    rp2040.currentCore = this;
    try {
      return this.executeInstruction();
    } finally {
      rp2040.currentCore = rp2040.core;
    }
  }

  /**
   * 명령 하나를 실행하고 사이클 수를 돌려준다. 실행하는 동안 `rp2040.currentCore`는 이 코어다.
   * 처리기가 예외를 던져도 끝나면 core0으로 돌린다. 호스트 코드의 SIO·PPB 접근은 core0으로 본다.
   */
  executeInstruction() {
    // 명령 밖의 현재 코어는 core0이다. core1만 현재 코어를 바꿔 다시 들어온다.
    // core0은 이 비교 하나만 더 해 단일 코어 실행 비용을 지킨다.
    if (this.rp2040.currentCore !== this) {
      return this.executeAsCurrentCore();
    }
    if (this.lockedUp) {
      // 코어는 멈췄지만 시계는 흘러야 하므로 1사이클만 쓴다
      this.cycles += 1;
      return 1;
    }
    this.busFaultsSeen = this.rp2040.busFaults;
    if (this.interruptsUpdated) {
      if (this.checkForInterrupts()) {
        this.waiting = false;
        this.waitingForEvent = false;
      }
      // 예외 진입이 lockup으로 끝났으면 이 step에서 명령을 실행하지 않는다
      if (this.lockedUp) {
        this.cycles += 1;
        return 1;
      }
    }
    // ARM Thumb instruction encoding - 16 bits / 2 bytes
    const opcodePC = this.PC & ~1; //ensure no LSB set PC are executed
    const opcode = this.readUint16(opcodePC);
    const wideInstruction = opcode >> 12 === 0b1111 || opcode >> 11 === 0b11101;
    const opcode2 = wideInstruction ? this.readUint16(opcodePC + 2) : 0;
    this.PC += 2;
    let deltaCycles: number;
    switch (opcode >> 12) {
      case 0x0:
        deltaCycles = this.executeGroup0(opcode, opcode2, opcodePC);
        break;
      case 0x1:
        deltaCycles = this.executeGroup1(opcode, opcode2, opcodePC);
        break;
      case 0x2:
        deltaCycles = this.executeGroup2(opcode, opcode2, opcodePC);
        break;
      case 0x3:
        deltaCycles = this.executeGroup3(opcode, opcode2, opcodePC);
        break;
      case 0x4:
        deltaCycles = this.executeGroup4(opcode, opcode2, opcodePC);
        break;
      case 0x5:
        deltaCycles = this.executeGroup5(opcode, opcode2, opcodePC);
        break;
      case 0x6:
        deltaCycles = this.executeGroup6(opcode, opcode2, opcodePC);
        break;
      case 0x7:
        deltaCycles = this.executeGroup7(opcode, opcode2, opcodePC);
        break;
      case 0x8:
        deltaCycles = this.executeGroup8(opcode, opcode2, opcodePC);
        break;
      case 0x9:
        deltaCycles = this.executeGroup9(opcode, opcode2, opcodePC);
        break;
      case 0xa:
        deltaCycles = this.executeGroupa(opcode, opcode2, opcodePC);
        break;
      case 0xb:
        deltaCycles = this.executeGroupb(opcode, opcode2, opcodePC);
        break;
      case 0xc:
        deltaCycles = this.executeGroupc(opcode, opcode2, opcodePC);
        break;
      case 0xd:
        deltaCycles = this.executeGroupd(opcode, opcode2, opcodePC);
        break;
      case 0xe:
        deltaCycles = this.executeGroupe(opcode, opcode2, opcodePC);
        break;
      default: // 0xf
        deltaCycles = this.executeGroupf(opcode, opcode2, opcodePC);
        break;
    }

    // 이 명령의 메모리 접근이 폴트를 냈다. 폴트 명령 주소를 ReturnAddress로 HardFault에 진입한다
    if (this.rp2040.busFaults !== this.busFaultsSeen) {
      this.raiseHardFault(opcodePC, 'bus fault');
    }

    if (this.entryCycles) {
      deltaCycles += this.entryCycles;
      this.entryCycles = 0;
    }
    this.cycles += deltaCycles;
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x0인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup0(opcode: number, opcode2: number, opcodePC: number) {
    // LSLS (immediate)
    if (opcode >> 11 === 0b00000) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      const result = input << imm5;
      this.registers[Rd] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
      this.C = imm5 ? !!(input & (1 << (32 - imm5))) : this.C;
    }
    // LSRS (immediate)
    else if (opcode >> 11 === 0b00001) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      const result = imm5 ? input >>> imm5 : 0;
      this.registers[Rd] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
      this.C = !!((input >>> (imm5 ? imm5 - 1 : 31)) & 0x1);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return 1;
  }

  /**
   * opcode 상위 4비트가 0x1인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup1(opcode: number, opcode2: number, opcodePC: number) {
    // ADDS (Encoding T1)
    if (opcode >> 9 === 0b0001110) {
      const imm3 = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.addUpdateFlags(this.registers[Rn], imm3);
    }
    // ADDS (register)
    else if (opcode >> 9 === 0b0001100) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.addUpdateFlags(this.registers[Rn], this.registers[Rm]);
    }
    // ASRS (immediate)
    else if (opcode >> 11 === 0b00010) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      const shiftN = imm5 ? imm5 : 32;
      const result = shiftN < 32 ? input >> shiftN : (input & 0x80000000) >> 31;
      this.registers[Rd] = result;
      this.N = !!(result & 0x80000000);
      this.Z = (result & 0xffffffff) === 0;
      this.C = input & (1 << (shiftN - 1)) ? true : false;
    }
    // SUBS (Encoding T1)
    else if (opcode >> 9 === 0b0001111) {
      const imm3 = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.substractUpdateFlags(this.registers[Rn], imm3);
    }
    // SUBS (register)
    else if (opcode >> 9 === 0b0001101) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return 1;
  }

  /**
   * opcode 상위 4비트가 0x2인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup2(opcode: number, opcode2: number, opcodePC: number) {
    // CMP immediate
    if (opcode >> 11 === 0b00101) {
      const Rn = (opcode >> 8) & 0x7;
      const imm8 = opcode & 0xff;
      this.substractUpdateFlags(this.registers[Rn], imm8);
    }
    // MOVS
    else if (opcode >> 11 === 0b00100) {
      const value = opcode & 0xff;
      const Rd = (opcode >> 8) & 7;
      this.registers[Rd] = value;
      this.N = !!(value & 0x80000000);
      this.Z = value === 0;
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return 1;
  }

  /**
   * opcode 상위 4비트가 0x3인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup3(opcode: number, opcode2: number, opcodePC: number) {
    // ADDS (Encoding T2)
    if (opcode >> 11 === 0b00110) {
      const imm8 = opcode & 0xff;
      const Rdn = (opcode >> 8) & 0x7;
      this.registers[Rdn] = this.addUpdateFlags(this.registers[Rdn], imm8);
    }
    // SUBS (Encoding T2)
    else if (opcode >> 11 === 0b00111) {
      const imm8 = opcode & 0xff;
      const Rdn = (opcode >> 8) & 0x7;
      this.registers[Rdn] = this.substractUpdateFlags(this.registers[Rdn], imm8);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return 1;
  }

  /**
   * opcode 상위 4비트가 0x4인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup4(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // ADCS
    if (opcode >> 6 === 0b0100000101) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      this.registers[Rdn] = this.addUpdateFlags(
        this.registers[Rdn],
        this.registers[Rm],
        this.C ? 1 : 0,
      );
    }
    // ADD (register)
    else if (opcode >> 8 === 0b01000100) {
      const Rm = (opcode >> 3) & 0xf;
      const Rdn = ((opcode & 0x80) >> 4) | (opcode & 0x7);
      const leftValue = Rdn === pcRegister ? this.PC + 2 : this.registers[Rdn];
      const rightValue = Rm === pcRegister ? this.PC + 2 : this.registers[Rm];
      const result = leftValue + rightValue;
      if (Rdn !== spRegister && Rdn !== pcRegister) {
        this.registers[Rdn] = result;
      } else if (Rdn === pcRegister) {
        this.registers[Rdn] = result & ~0x1;
        deltaCycles++;
      } else if (Rdn === spRegister) {
        this.registers[Rdn] = result & ~0x3;
      }
    }
    // ANDS (Encoding T2)
    else if (opcode >> 6 === 0b0100000000) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const result = this.registers[Rdn] & this.registers[Rm];
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = (result & 0xffffffff) === 0;
    }
    // ASRS (register)
    else if (opcode >> 6 === 0b0100000100) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const input = this.registers[Rdn];
      const shiftN = (this.registers[Rm] & 0xff) < 32 ? this.registers[Rm] & 0xff : 32;
      const result = shiftN < 32 ? input >> shiftN : (input & 0x80000000) >> 31;
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = (result & 0xffffffff) === 0;
      this.C = shiftN ? !!(input & (1 << (shiftN - 1))) : this.C;
    }
    // BICS
    else if (opcode >> 6 === 0b0100001110) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const result = (this.registers[Rdn] &= ~this.registers[Rm]);
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
    }
    // BLX
    else if (opcode >> 7 === 0b010001111 && (opcode & 0x7) === 0) {
      const Rm = (opcode >> 3) & 0xf;
      // ARMv6-M 의사코드(원문은 로컬에 없다): target = R[m]을 먼저 읽고 LR을 쓴다. BLX LR이 새 LR로 점프하면 안 된다.
      const target = this.registers[Rm];
      this.LR = this.PC | 0x1;
      this.PC = target & ~1;
      deltaCycles++;
      this.blTaken(this, true);
    }
    // BX
    else if (opcode >> 7 === 0b010001110 && (opcode & 0x7) === 0) {
      const Rm = (opcode >> 3) & 0xf;
      this.BXWritePC(this.registers[Rm]);
      deltaCycles++;
    }
    // CMN (register)
    else if (opcode >> 6 === 0b0100001011) {
      const Rm = (opcode >> 3) & 0x7;
      const Rn = opcode & 0x7;
      this.addUpdateFlags(this.registers[Rn], this.registers[Rm]);
    }
    // CMP (register)
    else if (opcode >> 6 === 0b0100001010) {
      const Rm = (opcode >> 3) & 0x7;
      const Rn = opcode & 0x7;
      this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
    }
    // CMP (register) encoding T2
    else if (opcode >> 8 === 0b01000101) {
      const Rm = (opcode >> 3) & 0xf;
      const Rn = ((opcode >> 4) & 0x8) | (opcode & 0x7);
      this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
    }
    // EORS
    else if (opcode >> 6 === 0b0100000001) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const result = this.registers[Rm] ^ this.registers[Rdn];
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
    }
    // LDR (literal)
    else if (opcode >> 11 === 0b01001) {
      const imm8 = (opcode & 0xff) << 2;
      const Rt = (opcode >> 8) & 7;
      const nextPC = this.PC + 2;
      const addr = (nextPC & 0xfffffffc) + imm8;
      deltaCycles += this.cyclesIO(addr);
      this.loadWord(Rt, addr);
    }
    // LSLS (register)
    else if (opcode >> 6 === 0b0100000010) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const input = this.registers[Rdn];
      const shiftCount = this.registers[Rm] & 0xff;
      const result = shiftCount >= 32 ? 0 : input << shiftCount;
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
      this.C = shiftCount ? shiftCount <= 32 && !!(input & (1 << (32 - shiftCount))) : this.C;
    }
    // LSRS (register)
    else if (opcode >> 6 === 0b0100000011) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const shiftAmount = this.registers[Rm] & 0xff;
      const input = this.registers[Rdn];
      const result = shiftAmount < 32 ? input >>> shiftAmount : 0;
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
      this.C = shiftAmount ? shiftAmount <= 32 && !!((input >>> (shiftAmount - 1)) & 0x1) : this.C;
    }
    // MOV
    else if (opcode >> 8 === 0b01000110) {
      const Rm = (opcode >> 3) & 0xf;
      const Rd = ((opcode >> 4) & 0x8) | (opcode & 0x7);
      let value = Rm === pcRegister ? this.PC + 2 : this.registers[Rm];
      if (Rd === pcRegister) {
        deltaCycles++;
        value &= ~1;
      } else if (Rd === spRegister) {
        value &= ~3;
      }
      this.registers[Rd] = value;
    }
    // MULS
    else if (opcode >> 6 === 0b0100001101) {
      const Rn = (opcode >> 3) & 0x7;
      const Rdm = opcode & 0x7;
      const result = Math.imul(this.registers[Rn], this.registers[Rdm]);
      this.registers[Rdm] = result;
      this.N = !!(result & 0x80000000);
      this.Z = (result & 0xffffffff) === 0;
    }
    // MVNS
    else if (opcode >> 6 === 0b0100001111) {
      const Rm = (opcode >> 3) & 7;
      const Rd = opcode & 7;
      const result = ~this.registers[Rm];
      this.registers[Rd] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
    }
    // ORRS (Encoding T2)
    else if (opcode >> 6 === 0b0100001100) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const result = this.registers[Rdn] | this.registers[Rm];
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = (result & 0xffffffff) === 0;
    }
    // ROR
    else if (opcode >> 6 === 0b0100000111) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      const input = this.registers[Rdn];
      const shiftN = this.registers[Rm] & 0xff;
      const shift = shiftN % 32;
      const result = (input >>> shift) | (input << (32 - shift));
      this.registers[Rdn] = result;
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
      this.C = shiftN ? !!(result & 0x80000000) : this.C;
    }
    // NEGS / RSBS
    else if (opcode >> 6 === 0b0100001001) {
      const Rn = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.substractUpdateFlags(0, this.registers[Rn]);
    }
    // SBCS (Encoding T1)
    else if (opcode >> 6 === 0b0100000110) {
      const Rm = (opcode >> 3) & 0x7;
      const Rdn = opcode & 0x7;
      this.registers[Rdn] = this.substractUpdateFlags(
        this.registers[Rdn],
        this.registers[Rm],
        this.C ? 0 : 1,
      );
    }
    // TST
    else if (opcode >> 6 == 0b0100001000) {
      const Rm = (opcode >> 3) & 0x7;
      const Rn = opcode & 0x7;
      const result = this.registers[Rn] & this.registers[Rm];
      this.N = !!(result & 0x80000000);
      this.Z = result === 0;
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x5인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup5(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDR (register)
    if (opcode >> 9 === 0b0101100) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(addr);
      this.loadWord(Rt, addr);
    }
    // LDRB (register)
    else if (opcode >> 9 === 0b0101110) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(addr);
      this.registers[Rt] = this.readUint8(addr);
    }
    // LDRH (register)
    else if (opcode >> 9 === 0b0101101) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(addr);
      this.loadHalfword(Rt, addr);
    }
    // LDRSB
    else if (opcode >> 9 === 0b0101011) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(addr);
      this.registers[Rt] = signExtend8(this.readUint8(addr));
    }
    // LDRSH
    else if (opcode >> 9 === 0b0101111) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(addr);
      this.loadHalfword(Rt, addr, true);
    }
    // STR (register)
    else if (opcode >> 9 === 0b0101000) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(address, true);
      this.writeUint32(address, this.registers[Rt]);
    }
    // STRB (register)
    else if (opcode >> 9 === 0b0101010) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(address, true);
      this.writeUint8(address, this.registers[Rt]);
    }
    // STRH (register)
    else if (opcode >> 9 === 0b0101001) {
      const Rm = (opcode >> 6) & 0x7;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rm] + this.registers[Rn];
      deltaCycles += this.cyclesIO(address, true);
      this.storeHalfword(address, this.registers[Rt]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x6인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup6(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDR (immediate)
    if (opcode >> 11 === 0b01101) {
      const imm5 = ((opcode >> 6) & 0x1f) << 2;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rn] + imm5;
      deltaCycles += this.cyclesIO(addr);
      this.loadWord(Rt, addr);
    }
    // STR (immediate)
    else if (opcode >> 11 === 0b01100) {
      const imm5 = ((opcode >> 6) & 0x1f) << 2;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rn] + imm5;
      deltaCycles += this.cyclesIO(address, true);
      this.writeUint32(address, this.registers[Rt]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x7인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup7(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDRB (immediate)
    if (opcode >> 11 === 0b01111) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rn] + imm5;
      deltaCycles += this.cyclesIO(addr);
      this.registers[Rt] = this.readUint8(addr);
    }
    // STRB (immediate)
    else if (opcode >> 11 === 0b01110) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rn] + imm5;
      deltaCycles += this.cyclesIO(address, true);
      this.writeUint8(address, this.registers[Rt]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x8인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup8(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDRH (immediate)
    if (opcode >> 11 === 0b10001) {
      const imm5 = (opcode >> 6) & 0x1f;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const addr = this.registers[Rn] + (imm5 << 1);
      deltaCycles += this.cyclesIO(addr);
      this.loadHalfword(Rt, addr);
    }
    // STRH (immediate)
    else if (opcode >> 11 === 0b10000) {
      const imm5 = ((opcode >> 6) & 0x1f) << 1;
      const Rn = (opcode >> 3) & 0x7;
      const Rt = opcode & 0x7;
      const address = this.registers[Rn] + imm5;
      deltaCycles += this.cyclesIO(address, true);
      this.storeHalfword(address, this.registers[Rt]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0x9인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroup9(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDR (sp + immediate)
    if (opcode >> 11 === 0b10011) {
      const Rt = (opcode >> 8) & 0x7;
      const imm8 = opcode & 0xff;
      const addr = this.SP + (imm8 << 2);
      deltaCycles += this.cyclesIO(addr);
      this.loadWord(Rt, addr);
    }
    // STR (sp + immediate)
    else if (opcode >> 11 === 0b10010) {
      const Rt = (opcode >> 8) & 0x7;
      const imm8 = opcode & 0xff;
      const address = this.SP + (imm8 << 2);
      deltaCycles += this.cyclesIO(address, true);
      this.writeUint32(address, this.registers[Rt]);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0xa인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupa(opcode: number, opcode2: number, opcodePC: number) {
    // ADD (register = SP plus immediate)
    if (opcode >> 11 === 0b10101) {
      const imm8 = opcode & 0xff;
      const Rd = (opcode >> 8) & 0x7;
      this.registers[Rd] = this.SP + (imm8 << 2);
    }
    // ADR
    else if (opcode >> 11 === 0b10100) {
      const imm8 = opcode & 0xff;
      const Rd = (opcode >> 8) & 0x7;
      this.registers[Rd] = (opcodePC & 0xfffffffc) + 4 + (imm8 << 2);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return 1;
  }

  /**
   * opcode 상위 4비트가 0xb인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupb(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // ADD (SP plus immediate)
    if (opcode >> 7 === 0b101100000) {
      const imm32 = (opcode & 0x7f) << 2;
      this.SP += imm32;
    }
    // BKPT
    else if (opcode >> 8 === 0b10111110) {
      const imm8 = opcode & 0xff;
      this.breakRewind = 2;
      this.rp2040.onBreak(imm8);
    }
    // CPSID i
    else if (opcode === 0xb672) {
      this.PM = true;
    }
    // CPSIE i
    else if (opcode === 0xb662) {
      this.PM = false;
      this.interruptsUpdated = true;
    }
    // POP
    else if (opcode >> 9 === 0b1011110) {
      const P = (opcode >> 8) & 1;
      let address = this.SP;
      for (let i = 0; i <= 7; i++) {
        if (opcode & (1 << i)) {
          this.registers[i] = this.readUint32(address);
          address += 4;
          deltaCycles++;
        }
      }
      if (P) {
        this.SP = address + 4;
        this.BXWritePC(this.readUint32(address));
        // 표 82 주석 c: PC를 읽으면 3+N이고 N에 PC가 든다. 위 반복은 PC 밖의 레지스터만 센다
        deltaCycles += 3;
      } else {
        this.SP = address;
      }
    }
    // PUSH
    else if (opcode >> 9 === 0b1011010) {
      let bitCount = 0;
      for (let i = 0; i <= 8; i++) {
        if (opcode & (1 << i)) {
          bitCount++;
        }
      }
      let address = this.SP - 4 * bitCount;
      for (let i = 0; i <= 7; i++) {
        if (opcode & (1 << i)) {
          this.writeUint32(address, this.registers[i]);
          deltaCycles++;
          address += 4;
        }
      }
      if (opcode & (1 << 8)) {
        this.writeUint32(address, this.registers[14]);
        // 표 82: PUSH는 1+N이고 N에 LR이 든다
        deltaCycles++;
      }
      this.SP -= 4 * bitCount;
    }
    // REV
    else if (opcode >> 6 === 0b1011101000) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      this.registers[Rd] =
        ((input & 0xff) << 24) |
        (((input >> 8) & 0xff) << 16) |
        (((input >> 16) & 0xff) << 8) |
        ((input >> 24) & 0xff);
    }
    // REV16
    else if (opcode >> 6 === 0b1011101001) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      this.registers[Rd] =
        (((input >> 16) & 0xff) << 24) |
        (((input >> 24) & 0xff) << 16) |
        ((input & 0xff) << 8) |
        ((input >> 8) & 0xff);
    }
    // REVSH
    else if (opcode >> 6 === 0b1011101011) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      const input = this.registers[Rm];
      this.registers[Rd] = signExtend16(((input & 0xff) << 8) | ((input >> 8) & 0xff));
    }
    // NOP
    else if (opcode === 0b1011111100000000) {
      // Do nothing!
    }
    // SEV
    else if (opcode === 0b1011111101000000) {
      // 다른 코어에만 이벤트를 보낸다. 자기 이벤트 레지스터는 그대로다(§2.3.3, §2.4.2.8.2).
      this.rp2040.cores[this.index ^ 1].receiveEvent();
    }
    // SUB (SP minus immediate)
    else if (opcode >> 7 === 0b101100001) {
      const imm32 = (opcode & 0x7f) << 2;
      this.SP -= imm32;
    }
    // SXTB
    else if (opcode >> 6 === 0b1011001001) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = signExtend8(this.registers[Rm]);
    }
    // SXTH
    else if (opcode >> 6 === 0b1011001000) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = signExtend16(this.registers[Rm]);
    }
    // UXTB
    else if (opcode >> 6 == 0b1011001011) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.registers[Rm] & 0xff;
    }
    // UXTH
    else if (opcode >> 6 == 0b1011001010) {
      const Rm = (opcode >> 3) & 0x7;
      const Rd = opcode & 0x7;
      this.registers[Rd] = this.registers[Rm] & 0xffff;
    }
    // WFE
    else if (opcode === 0b1011111100100000) {
      deltaCycles++;
      if (this.eventRegistered) {
        this.eventRegistered = false;
      } else {
        this.waiting = true;
        this.waitingForEvent = true;
        this.checkWakeup();
      }
    }
    // WFI
    else if (opcode === 0b1011111100110000) {
      deltaCycles++;
      // 이미 pending인 깨우기 예외가 있으면 잠들지 않는다
      this.waiting = true;
      this.waitingForEvent = false;
      this.checkWakeup();
    }
    // YIELD
    else if (opcode === 0b1011111100010000) {
      // do nothing for now. Wait for event!
      this.logger.info(LOG_NAME, 'Yield');
    }
    // 할당되지 않은 힌트. ARMv6-M은 NOP처럼 실행한다. 하위 4비트가 0이 아닌 0xbfXY는 IT(ARMv7-M)라 정의되지 않았다.
    else if (opcode >> 8 === 0b10111111 && (opcode & 0xf) === 0) {
      // Do nothing!
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0xc인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupc(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // LDMIA
    if (opcode >> 11 === 0b11001) {
      const Rn = (opcode >> 8) & 0x7;
      const registers = opcode & 0xff;
      let address = this.registers[Rn];
      for (let i = 0; i < 8; i++) {
        if (registers & (1 << i)) {
          this.registers[i] = this.readUint32(address);
          address += 4;
          deltaCycles++;
        }
      }
      // Write back
      if (!(registers & (1 << Rn))) {
        this.registers[Rn] = address;
      }
    }
    // STMIA
    else if (opcode >> 11 === 0b11000) {
      const Rn = (opcode >> 8) & 0x7;
      const registers = opcode & 0xff;
      let address = this.registers[Rn];
      for (let i = 0; i < 8; i++) {
        if (registers & (1 << i)) {
          this.writeUint32(address, this.registers[i]);
          address += 4;
          deltaCycles++;
        }
      }
      // Write back
      if (!(registers & (1 << Rn))) {
        this.registers[Rn] = address;
      }
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0xd인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupd(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // B (with cond)
    if (opcode >> 12 === 0b1101 && ((opcode >> 9) & 0x7) !== 0b111) {
      let imm8 = (opcode & 0xff) << 1;
      const cond = (opcode >> 8) & 0xf;
      if (imm8 & (1 << 8)) {
        imm8 = (imm8 & 0x1ff) - 0x200;
      }
      if (this.checkCondition(cond)) {
        this.PC += imm8 + 2;
        deltaCycles++;
      }
    }
    // SVC
    else if (opcode >> 8 === 0b11011111) {
      // 실행 우선순위가 SVCall보다 높거나 같으면(PRIMASK=1, 같은 우선순위 처리기 안, HardFault 처리기 안)
      // SVCall을 받을 수 없어 HardFault로 올린다. 반환 주소는 SVC 명령이다. 데이터시트는 침묵하는 가정이다.
      if (this.executionPriority(true) <= this.nvic.exceptionPriority(EXC_SVCALL)) {
        this.raiseHardFault(opcodePC, 'SVC cannot be taken at the current execution priority');
      } else {
        this.nvic.pendSvCall();
        this.interruptsUpdated = true;
      }
    }
    // UDF (정의되지 않은 명령을 일부러 실행한다. HardFault로 진입한다)
    else if (opcode >> 8 == 0b11011110) {
      this.raiseHardFault(opcodePC, `UDF #${opcode & 0xff}`);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0xe인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupe(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // B
    if (opcode >> 11 === 0b11100) {
      let imm11 = (opcode & 0x7ff) << 1;
      if (imm11 & (1 << 11)) {
        imm11 = (imm11 & 0x7ff) - 0x800;
      }
      this.PC += imm11 + 2;
      deltaCycles++;
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /**
   * opcode 상위 4비트가 0xf인 명령을 실행하고 사이클 수를 돌려준다.
   * 원래 executeInstruction()의 else-if 사슬에서 이 그룹 몫만 순서 그대로 옮겼다.
   */
  private executeGroupf(opcode: number, opcode2: number, opcodePC: number) {
    let deltaCycles = 1;
    // BL
    if (opcode >> 11 === 0b11110 && opcode2 >> 14 === 0b11 && ((opcode2 >> 12) & 0x1) == 1) {
      const imm11 = opcode2 & 0x7ff;
      const J2 = (opcode2 >> 11) & 0x1;
      const J1 = (opcode2 >> 13) & 0x1;
      const imm10 = opcode & 0x3ff;
      const S = (opcode >> 10) & 0x1;
      const I1 = 1 - (S ^ J1);
      const I2 = 1 - (S ^ J2);
      const imm32 =
        ((S ? 0b11111111 : 0) << 24) | ((I1 << 23) | (I2 << 22) | (imm10 << 12) | (imm11 << 1));
      this.LR = (this.PC + 2) | 0x1;
      this.PC += 2 + imm32;
      deltaCycles += 2;
      this.blTaken(this, false);
    }
    // DMB SY
    else if (opcode === 0xf3bf && (opcode2 & 0xfff0) === 0x8f50) {
      this.PC += 2;
      deltaCycles += 2;
    }
    // DSB SY
    else if (opcode === 0xf3bf && (opcode2 & 0xfff0) === 0x8f40) {
      this.PC += 2;
      deltaCycles += 2;
    }
    // ISB SY
    else if (opcode === 0xf3bf && (opcode2 & 0xfff0) === 0x8f60) {
      this.PC += 2;
      deltaCycles += 2;
    }
    // MRS
    else if (opcode === 0b1111001111101111 && opcode2 >> 12 == 0b1000) {
      const SYSm = opcode2 & 0xff;
      const Rd = (opcode2 >> 8) & 0xf;
      this.registers[Rd] = this.readSpecialRegister(SYSm);
      this.PC += 2;
      deltaCycles += 2;
    }
    // MSR
    else if (opcode >> 4 === 0b111100111000 && opcode2 >> 8 == 0b10001000) {
      const SYSm = opcode2 & 0xff;
      const Rn = opcode & 0xf;
      this.writeSpecialRegister(SYSm, this.registers[Rn]);
      this.PC += 2;
      deltaCycles += 2;
    }
    // UDF (Encoding T2)
    else if (opcode >> 4 === 0b111101111111 && opcode2 >> 12 === 0b1010) {
      const imm16 = ((opcode & 0xf) << 12) | (opcode2 & 0xfff);
      this.raiseHardFault(opcodePC, `UDF.W #${imm16}`);
    }
    // 이 그룹에 없는 인코딩은 정의되지 않은 명령이다.
    else {
      this.raiseUndefinedInstruction(opcode, opcode2, opcodePC);
    }
    return deltaCycles;
  }

  /** ARMv6-M 명령 인코딩 표에 없는 16·32비트 인코딩은 정의되지 않은 명령이다. */
  private raiseUndefinedInstruction(opcode: number, opcode2: number, opcodePC: number) {
    this.raiseHardFault(
      opcodePC,
      `undefined instruction 0x${opcode.toString(16)} (0x${opcode2.toString(16)})`,
    );
  }
}
