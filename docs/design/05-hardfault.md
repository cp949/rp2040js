# HardFault와 lockup

`CortexM0Core`(`packages/rp2040js/src/cortex-m0-core.ts`)는 정의되지 않은 명령과 버스 폴트 접근에서 HardFault(예외 번호 3, 우선순위 -1)로 진입한다. M0+에는 BusFault·UsageFault가 없어 모든 폴트가 HardFault다. HardFault는 PRIMASK로 막을 수 없다.

## 진입 조건

| 원인                                           | 판단                                                                                                                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 정의되지 않은 16·32비트 인코딩                 | `executeInstruction()`이 부르는 `executeGroup0`~`executeGroupf`의 마지막 `else`(`raiseUndefinedInstruction()`). ARMv6-M 명령 인코딩 표에 없는 모든 인코딩이다. |
| UDF(T1 `0xdexx`, T2 `UDF.W`)                   | 정의되지 않은 명령과 같은 경로다. `onBreak`를 부르지 않는다.                                                                                                   |
| 코어 명령이 낸 버스 폴트 접근                  | 명령 시작과 끝의 `RP2040.busFaults`가 다르면 그 명령이 낸 폴트다.                                                                                              |
| 32비트 접근(LDR·STR·LDMIA·STMIA)의 비정렬 주소 | 코어의 `readUint32`·`writeUint32`가 접근하지 않고 `busFaults`를 올린다.                                                                                        |
| LDRH·LDRSH·STRH의 홀수 주소 접근               | 코어가 접근하지 않고 `busFaults`를 올린다. ARMv6-M은 비정렬 접근이 항상 폴트다.                                                                                |
| SVC를 받을 수 없는 실행 우선순위               | 실행 우선순위가 SVCall 우선순위보다 높거나 같으면 pending 대신 HardFault로 올린다.                                                                             |
| 예외 진입 중 벡터 읽기·스택 프레임 쓰기 폴트   | `exceptionEntry()`가 같은 카운터를 본다. 승격 규칙은 아래 lockup 절에 있다.                                                                                    |

- SVC 승격은 `executionPriority(true) <= SVCall 우선순위`이다. PRIMASK=1, 같은 우선순위 처리기 안, SVCall보다 높은 우선순위 처리기 안이 해당한다. HardFault·NMI 처리기 안은 lockup이다. 스레드 모드에서 PRIMASK가 0이면 승격하지 않는다.
- 승격한 SVC의 ReturnAddress는 SVC 명령 자신이다. 폴트로 보고 `raiseHardFault(opcodePC, …)`를 쓴다.

- 할당되지 않은 힌트(`0xbfX0`)는 NOP이다. 하위 4비트가 0이 아닌 `0xbfXY`는 IT(ARMv7-M)라 정의되지 않았다.
- `BKPT`는 HardFault가 아니다. `RP2040.onBreak`를 부른다. gdb 서버와 `Simulator`가 이 훅을 쓴다.
- 버스 폴트 접근은 [버스](02-bus.md)가 센다. 미매핑 주소 읽기·쓰기, 32비트 비정렬 접근, XIP 미러 쓰기(XIP_CTRL `CTRL.ERR_BADWRITE`가 1일 때)가 해당한다. XIP 캐시 SRAM 창(`0x15000000`)은 `CTRL.EN`이나 `CTRL.POWER_DOWN`이 1이면 폴트이고, 모델이 없는 XIP_AUX 창은 폴트가 아니다.
- 16비트 비정렬 폴트는 버스가 아니라 코어의 LDRH·LDRSH·STRH가 판단한다. 버스의 16비트 접근은 명령 페치·DMA·GDB도 지나므로 바꾸지 않는다.
- 32비트 비정렬 폴트도 코어가 먼저 판단한다. 폴트 접근은 읽지도 쓰지도 않고 `busFaults`만 올린다. 버스(`RP2040.readUint32`·`writeUint32`)는 DMA·GDB용으로 내림 정렬한 워드에 접근하는 동작을 그대로 둔다.
- 비정렬 폴트가 난 LDR·LDRH·LDRSH는 Rt를 바꾸지 않는다. 비정렬 STR·STRH·STMIA는 메모리를 바꾸지 않는다. 비정렬 LDMIA는 해당 워드를 0으로 읽는다. 미매핑 주소 폴트는 버스가 값을 돌려주므로 아래 한계 절을 따른다.
- SP는 항상 4바이트 정렬이다(`SP` 쓰기가 하위 2비트를 지운다). 그래서 PUSH·POP과 예외 진입·반환의 스택 접근은 비정렬 폴트를 내지 않는다.
- 코어는 폴트를 throw로 전달하지 않는다. 명령 끝에서 `busFaults` 카운터를 비교한다.
- DMA·GDB·테스트가 `rp2040.readUint32` 같은 메서드로 낸 폴트 접근도 `busFaults`를 올리지만 코어는 자기 명령 전후만 비교하므로 폴트를 내지 않는다. DMA 전송은 시계 알람에서 실행되어 명령 중간에 끼지 않는다.

## 스택 프레임

- `exceptionEntry(3)`을 그대로 쓴다. 프레임 구조는 다른 예외와 같다.
- ReturnAddress는 폴트를 낸 명령 주소다(precise fault). 스택에 쌓기 전에 PC를 그 주소로 되돌린다.
- 폴트를 낸 명령이 이미 바꾼 레지스터와 메모리는 되돌리지 않는다(가정). 하드웨어에서 롤백 범위를 정하는 근거는 데이터시트에 없다.
- 비정렬 접근은 이 규칙의 예외다. 접근 자체를 하지 않으므로 바꾸는 것이 없다(가정).
- 예외 진입은 벡터를 먼저 읽고 스택 프레임을 쓴다. 벡터 읽기가 폴트를 내면 상태를 바꾸지 않은 채 승격하거나 lockup한다.
- 스택 프레임 쓰기가 폴트를 내면 SP는 이미 줄어 있다. 그 아래에 HardFault 프레임을 다시 쌓는다. 같은 SP라 또 폴트가 나면 lockup이다.

## lockup

- 조건: HardFault(IPSR 3)나 NMI(IPSR 2)를 처리하는 중에 fault가 나거나, HardFault 진입 자체가 폴트를 낸다.
- 조건: HardFault·NMI 처리 중 시작한 예외 진입(HardFault를 선점한 NMI)의 벡터 읽기·스택 쓰기가 폴트를 낸다. HardFault로 다시 들어가지 않는다. 데이터시트 §2.4.3.6.1은 "Exceptions on stacking from HardFault to NMI lockup at NMI priority."라고 쓴다.
- 그 밖의 예외 진입에서 난 폴트는 HardFault로 승격한다.
- 상태: `core.lockedUp`이 켜지고 `Lockup:` 오류 로그를 남긴다. PC는 폴트 명령 주소에 둔다.
- 동작: `executeInstruction()`은 1사이클만 쓰고 아무것도 실행하지 않는다. 명령 시작의 예외 진입이 lockup으로 끝난 step도 명령을 실행하지 않는다. 인터럽트·NMI를 받지 않는다. `Simulator`는 WFI처럼 다음 알람까지 시계를 진행하므로 타이머·주변장치는 계속 돈다. 알람이 없으면 시계를 진행하지 않고 `setTimeout`으로 기다린다.
- 해제: `core.reset()`만 푼다. `rp2040.reset()`도 이 메서드를 부른다. 워치독 만료는 `onWatchdogTrigger` 훅을 부르고, 기본 훅이 `rp2040.reset()`이라 lockup도 풀린다.
- `core.reset()`은 IPSR, 스레드 모드, PRIMASK, CONTROL도 리셋 값으로 돌린다. HardFault 처리 중 값이 남으면 리셋 뒤 첫 fault가 바로 lockup이 된다.
- `core.reset()`은 VTOR을 0으로 돌린 뒤 0번지 벡터 테이블에서 SP·PC를 읽는다. NVIC enable·우선순위, SHPR2·SHPR3, ICSR·`ISPR`로 세운 pending, SVCall pending도 지우고 SysTick을 리셋한다. 주변장치가 high로 유지하는 IRQ 라인은 다시 pending이 된다. LR은 0xffffffff로 둔다(ARMv6-M B1.5.5).
- 예외 진입은 벡터의 bit 0(Thumb 비트)을 지운 주소를 PC에 둔다(B1.5.6).
- 가정: NMI 처리 중 fault를 lockup으로 본다. 이 저장소의 데이터시트 발췌에는 근거 절이 없다. ARMv6-M은 우선순위 -2 이하 처리 중 fault를 lockup으로 둔다.
- 가정: lockup 상태의 NMI 동작은 데이터시트에 없어 받지 않는다.

## 사이클 비용

`executeInstruction()`의 반환값이 명령 하나의 사이클이다. `CoreScheduler`가 이 값으로 시계를 진행한다.

| 항목       | 사이클                                                                            | 근거          |
| ---------- | --------------------------------------------------------------------------------- | ------------- |
| `PUSH {…}` | 1+N. N은 레지스터 수이고 LR을 포함한다. `push {lr}`=2, `push {r4, lr}`=3          | 표 82, 주석 c |
| `POP {…}`  | 1+N. PC를 포함하면 3+N이고 N에 PC가 든다. `pop {pc}`=4, `pop {r4, pc}`=5          | 표 82, 주석 c |
| 예외 진입  | 진입을 끝낸 걸음에 15를 더한다. IRQ·NMI·SysTick·PendSV·SVCall·HardFault 모두 같다 | §2.4.3.6.1    |

- 진입한 걸음은 처리기 첫 명령까지 실행한다. 반환값은 15 + 처리기 첫 명령 비용이다. 진입을 별도 걸음으로 나누지 않는다.
- WFI·WFE에서 깨어난 진입도 같은 값이다.
- 진입 중 스택 쓰기 폴트로 HardFault로 승격해도 15는 한 번만 더한다. 처리기 첫 명령이 폴트를 내 진입이 두 번 끝나면 두 번 더한다.
- lockup에 걸린 진입은 끝나지 않은 것이라 더하지 않는다.
- 예외 반환 비용은 데이터시트가 쓰지 않아 더하지 않는다.
- 15는 대기 상태 없는 메모리에서 요청부터 처리기 첫 명령 준비까지의 값이다. 최악값이 아닌 고정값으로 쓴다.
- 속도: 6명령 루프 1천 2백만 명령의 중앙값(5회)을 기준 커밋과 3라운드 번갈아 쟀다(tsx, 다른 작업이 도는 기계, 노이즈 3~4 MIPS). 직접 호출은 47.5 → 48.3 MIPS, 스케줄러 경로는 41.4 → 40.7 MIPS로 노이즈 안이다.

## 가정과 한계

데이터시트에 있는 것: 다음 두 가지는 데이터시트가 쓰고, ARM 공개 자료도 같다.

- 인터럽트 지연은 대기 상태 없는 메모리에서 최악 15사이클이다(§2.4.3.6.1. Arm 커뮤니티 블로그의 인터럽트 지연 비교표도 같다).
- 비정렬 접근은 모두 HardFault를 낸다(표 110 `CCR.UNALIGN_TRP`. Cortex-M0+ Devices Generic User Guide, DUI0662도 같다).

가정: 데이터시트가 쓰지 않았고 ARM 문서를 근거로 삼은 규칙이다. 로컬에서 ARMv6-M ARM(DDI0419)·Cortex-M0+ TRM(DDI0484) 원문을 확인하지 못했다.

가정 목록:

- 비정렬 폴트에서 읽기·쓰기를 하지 않는다. 폴트 난 LDR은 Rt를 바꾸지 않는다.
- 받을 수 없는 SVC는 HardFault로 올린다. 규칙은 위 진입 조건 절에 있다.
- 예외 진입 15사이클을 고정값으로 쓰고 모든 진입에 같은 값을 쓴다.

한계: 모델링하지 않는다.

- SIO 나눗셈기의 8사이클은 `core.cycles`에만 더하고 시계에 반영하지 않는다([멀티코어](06-multicore.md)).
- `cyclesIO`의 주소 범위표는 버스의 주소 창 표와 따로 있다.
- 예외 반환 비용. 데이터시트가 쓰지 않는다.
- 미매핑 주소를 읽은 LDR·LDMIA·POP은 대상 레지스터를 그대로 두지 않고 버스가 돌려준 `0xffffffff`를 쓴다.
- 폴트 난 LDM·STM·PUSH·POP의 베이스 레지스터와 앞쪽 워드 부수 효과. HardFault 스택의 R0~R3·SP가 실보드와 다를 수 있다.
- 진입 15사이클의 시점. 진입 비용을 별도 걸음으로 나누지 않고 진입 걸음에 합친다. 그래서 처리기 첫 명령은 진입 15사이클이 지나기 전 시각에 실행된다(clk_sys 125 MHz에서 약 120ns 이르다). 한 걸음은 최대 15+12+15사이클(진입, `POP {r0-r7, pc}`, 그 명령의 HardFault 진입)까지 커지고, 그 사이에 든 알람은 걸음이 끝난 뒤 울린다. 설계에서 정한 결과라 코드는 바꾸지 않는다.
- tail-chaining. Cortex-M0+는 구현하지만 이 모델은 반환과 진입을 따로 하므로 연속 예외가 실제보다 비싸다.
- 8사이클 READY 지연 모델과 CPU·DMA 버스 경합.

## 펌웨어의 HardFault 핸들러

- pico-sdk의 기본 `isr_hardfault`는 `bkpt #0`이다. `Simulator`는 `onBreak`에서 멈추므로 HardFault에 들어간 pico-sdk 펌웨어는 그 자리에서 멈춘다.
