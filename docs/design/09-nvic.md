# NVIC

코어 하나의 예외 pending·enable·우선순위 상태다. 구현은 `packages/rp2040js/src/nvic.ts`의 `Nvic`이고, `CortexM0Core.nvic`이 코어마다 하나씩 소유한다. 코어가 둘이므로 `Nvic`도 둘이다.

## 구성

| 역할                                | 담당                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 예외 상태와 선택 규칙               | `Nvic`. IRQ 32개와 시스템 예외(NMI, SVCall, PendSV, SysTick)의 pending, IRQ의 enable·active, 우선순위, 라인 레벨, NMI 마스크를 가진다. |
| 실행 우선순위, 진입·반환, 대기 해제 | `CortexM0Core`. IPSR, PRIMASK, 스택 프레임, WFI·WFE, SEVONPEND는 코어에 남는다.                                                        |
| 레지스터 창                         | `RPPPB`. ISER·ICER·ISPR·ICPR·IPR·ICSR·SHPR2·SHPR3 접근을 `Nvic` 메서드로 옮긴다. 필드를 직접 쓰지 않는다.                              |
| IRQ 라인 입력                       | `RP2040.setInterrupt()`와 `RPIO.updateIrqLines()`(IRQ 13)가 두 코어의 `nvic.setLine()`을 부른다.                                       |
| NMI 마스크 입력                     | SYSCFG가 `core.nvic.nmiMask`를 쓴다.                                                                                                   |

`Nvic`은 코어를 import하지 않는다. 상태가 바뀌면 생성자로 받은 `onChange(newlyPending)`를 부르고, 코어는 이 함수에 `exceptionStateChanged()`를 연결한다.

## 코어와 주고받는 규칙

- 코어는 명령 사이에 `nvic.take(executionPriority)`를 부른다. 실행 우선순위는 활성 예외의 우선순위이고, 스레드 모드는 `LOWEST_PRIORITY`(4)다. PRIMASK가 켜져 있으면 0으로 올린다. 코어가 계산해 넘긴다.
- `take()`는 실행 우선순위보다 높은 pending 예외 중 가장 높은 것의 번호를 돌려준다. 없으면 0이다. 같은 우선순위는 선점하지 못한다.
- 시스템 예외(NMI, SVCall, PendSV, SysTick)는 `take()`가 pending을 지운다.
- IRQ는 `take()`가 pending을 그대로 둔다. 코어가 진입을 끝내고 `IPSR`가 그 예외가 되었을 때만 `activate(irq)`를 부른다. HardFault로 승격하거나 lockup이면 pending으로 남는다.
- IRQ 처리기에서 돌아올 때 코어가 `deactivate(irq)`를 부른다. 라인이 아직 high이면 다시 pending이 되고 `onChange(true)`로 알린다.
- SVC 명령은 실행 우선순위가 SVCall보다 낮을 때(숫자가 클 때) `pendSvCall()`로 SVCall을 pending으로 만든다. 명령 실행 중이라 `onChange`를 부르지 않고, 코어가 `interruptsUpdated`를 직접 올린다. SEVONPEND 이벤트를 만들지 않는다.
- 실행 우선순위(PRIMASK 포함)가 SVCall 우선순위보다 높거나 같으면 SVCall을 받을 수 없어 pending 대신 HardFault로 올린다([HardFault와 lockup](05-hardfault.md)). 데이터시트는 쓰지 않아 가정이다.

## 선택 순서

`highestPending()` 하나가 `vectPending`(ICSR VECTPENDING), `pendingPriority`(대기 해제 판단), `take()`의 기준이다.

1. NMI가 pending이면 NMI다.
2. 우선순위 0부터 3까지 차례로 본다. 같은 우선순위 안의 순서는 SVCall, PendSV, SysTick, 번호가 가장 작은 IRQ다.
3. IRQ는 pending이고 enable된 것만 후보다. 시스템 예외는 enable이 없다.
4. 후보가 없으면 0이다.

`vectPending`은 PRIMASK와 실행 우선순위를 보지 않는다(표 106).

## pending 래치

근거는 ARMv6-M NVIC와 Cortex-M0+ Generic User Guide 4.2.9.1이다. IRQ 라인은 레벨 신호이고 pending은 래치다.

- 라인이 low에서 high로 오르면 pending이 된다. 처리 중인 IRQ도 같다.
- 라인이 high이고 IRQ가 활성이 아니면 pending이 된다. 처리 중에는 같은 high 레벨을 다시 써도 pending이 되지 않는다.
- 라인이 low로 내려가도 pending은 남는다. 예외 진입(`activate`)이나 ICPR 쓰기만 지운다.
- ICPR은 처리 중이 아니고 라인이 high인 IRQ의 pending을 지우지 않는다. 처리 중인 IRQ는 라인이 high여도 지운다(해석).
- 처리기에서 돌아올 때 라인이 high이면 다시 pending이 된다.

## NMI

- 코어마다 `nmiMask`(SYSCFG `PROCn_NMI_MASK`, §2.3.2)가 있다. 켠 비트의 IRQ 라인이 하나라도 high이면 그 코어의 NMI 신호가 high다.
- NMI 신호가 low에서 high로 오를 때만 NMI가 pending이 된다(표 128 `NMIPENDSET`). 라인이 이미 high인 상태에서 마스크를 켜도 신호가 오른 것으로 본다.
- ICSR `NMIPENDSET` 쓰기도 NMI를 pending으로 만든다.

## 리셋

`core.reset()`이 `nvic.reset()`을 부른다. `Nvic`은 알림을 보내지 않는다. 코어가 `interruptsUpdated`를 직접 올린다.

- enable, active, IRQ 우선순위(전부 0), SHPR2·SHPR3, SVCall·PendSV·SysTick pending을 지운다.
- IRQ 라인 레벨은 지우지 않는다. 주변장치가 구동하므로 high인 라인은 리셋 뒤 pending이다.
- NMI 신호가 high로 남아 있으면 NMI가 pending으로 남는다(§2.3.2 주의).
- `nmiMask`는 지우지 않는다. SYSCFG 리셋이 0으로 돌린다.
- 리셋 순서표(`08-reset-sequence.md`)의 코어 행이 `core.reset()`을 부르므로 순서표는 `Nvic`을 직접 알지 못한다.

## ICSR와 SHPR

ICSR 읽기·쓰기 비트 배치는 `Nvic`이 가진다(`readIcsr`, `writeIcsr`).

- 읽기: NMIPENDSET, PENDSVSET, PENDSTSET, ISRPENDING(enable된 IRQ가 pending), VECTPENDING, VECTACTIVE. VECTACTIVE는 코어의 IPSR를 인자로 받는다.
- 쓰기: SET 비트를 모두 반영하고 `onChange`를 한 번만 부른다. CLR 비트만 쓰면 부르지 않는다. SET과 CLR을 함께 쓰면 CLR이 이긴다. 기존 동작을 그대로 옮겼다.
- SHPR2는 SVCall(비트 31:30), SHPR3는 PendSV(23:22)와 SysTick(31:30) 우선순위다. 쓰면 `onChange(false)`를 부른다.
- SysTick은 만료 때 TICKINT가 켜져 있으면 `pendSysTick()`을 부른다. 규칙은 [SysTick](13-systick.md)에 있다.

## 경계와 한계

- PPB와 코어는 서로를 부른다. 코어의 `reset()`이 PPB를 부르고, PPB가 `core.IPSR`·`core.VTOR`·`core.SCR`을 읽는다.
- SysTick 만료는 `onException` 콜백으로 `core.nvic.pendSysTick()`만 부른다.
- 예외 진입·반환, SP 뱅크, 스택 프레임, HardFault 승격은 코어에 있다. `Nvic`으로 옮기지 않았다.

## 가정

- 시스템 예외 pending은 SCB 레지스터이지만 선택 규칙이 IRQ와 한 스캔이라 `Nvic`이 함께 가진다.
- 처리 중인 IRQ의 ICPR 동작은 사용자 안내서에 명시가 없어 해석으로 구현했다.

## 검증

- `nvic-state.spec.ts`: `Nvic`만 직접 부르는 단위 시험이다. 라인 래치, `take`·`activate`·`deactivate`, 선택 순서, ICSR, NMI, 리셋.
- `exception-select.spec.ts`: 버스와 `step()`으로 같은 우선순위·다른 우선순위·PRIMASK·활성 예외 아래의 선택을 확인한다. VECTPENDING과 실제로 들어간 예외가 같은지도 본다.
- `nvic.spec.ts`: 라인 레벨, ISPR·ICPR, 진입·반환 래치를 버스 주소로 확인한다.
