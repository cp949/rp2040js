# SysTick

코어 하나의 SysTick 타이머가 따르는 카운터 규칙, 클록 선택, 만료 알림, 리셋이다. 구현은 `packages/rp2040js/src/systick.ts`의 `SysTick`이다. 코어마다 `RPPPB`(`packages/rp2040js/src/peripherals/ppb.ts`)가 하나씩 소유하고, 레지스터 접근을 넘긴다. 근거는 데이터시트 §2.4.8, §4.6.1.1과 ARMv6-M B3.3이다.

## 구성

| 역할                                                 | 담당                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| CVR 계산, 만료 판정, COUNTFLAG, TICKINT 판정         | `SysTick`                                                                            |
| 다음 만료 시각의 알람                                | `SysTick`이 `IClock.createAlarm()`으로 만든 알람 하나                                |
| SYST_CSR·RVR·CVR·CALIB 레지스터 접근을 모듈에 넘기기 | `RPPPB`                                                                              |
| clk_sys 주파수를 모듈에 알리기                       | `RPPPB`가 `RPClocks.onChange('sys')`로 `SysTick.processorFrequency`를 쓴다           |
| 만료 때 SysTick 예외 pending 세우기                  | `RPPPB`가 넘긴 `onException` 콜백이 `core.nvic.pendSysTick()`을 부른다               |
| 코어 리셋 때 SysTick 리셋                            | `CortexM0Core.reset()`이 `RPPPB.reset()`을 부르고, 이것이 `SysTick.reset()`을 부른다 |

`SysTick`은 칩 모델, 코어, NVIC를 import하지 않는다. 생성자 인자 `SysTickOptions`로 받는 것은 다음과 같다.

- `clock`: 현재 시각과 알람을 주는 가상 시계.
- `reference`: CLKSOURCE=0일 때 세는 기준 tick의 공급원(`TickSource`: `ticks`, `nanosUntilTick`, `onChange`). `RPPPB`는 [박자 생성기](14-tick-generator.md)를 넘긴다.
- `processorFrequency`: CLKSOURCE=1일 때 세는 프로세서 클록의 주파수. 값은 clk_sys다.
- `onException`: 만료 때 TICKINT가 켜져 있으면 부르는 콜백.

## 레지스터

| 레지스터   | 오프셋 | 리셋값     | 읽기                                  | 쓰기                                          |
| ---------- | ------ | ---------- | ------------------------------------- | --------------------------------------------- |
| SYST_CSR   | 0x010  | 0          | ENABLE, TICKINT, CLKSOURCE, COUNTFLAG | ENABLE, TICKINT, CLKSOURCE만 반영한다         |
| SYST_RVR   | 0x014  | 0x00ffffff | 저장한 24비트 값                      | 하위 24비트를 저장한다                        |
| SYST_CVR   | 0x018  | 0x00ffffff | 지금의 카운터 값                      | 쓴 값을 무시하고 CVR과 COUNTFLAG를 0으로 한다 |
| SYST_CALIB | 0x01c  | 0x0000270f | 상수                                  | 무시한다                                      |

- ARMv6-M은 RVR·CVR의 리셋값을 UNKNOWN으로 둔다. 이 모델은 0x00ffffff로 정한다.
- SYST_CSR의 비트는 ENABLE 0, TICKINT 1, CLKSOURCE 2, COUNTFLAG 16이다.
- COUNTFLAG는 SYST_CSR의 필드라 리셋값이 0이다(표 89).
- SYST_CSR 읽기는 COUNTFLAG를 지운다.
- SYST_CSR 쓰기는 COUNTFLAG를 바꾸지 않는다.

## 카운터 규칙

카운터는 ENABLE=1이고 클록 주파수가 0보다 큰 동안 tick마다 센다.

- CVR이 1 이상이면 tick마다 1 줄어든다.
- CVR이 0이면 다음 tick에 RVR 값을 싣는다.
- 만료는 CVR이 1에서 0으로 바뀌는 전이다. 0에서 RVR을 싣는 tick은 만료가 아니다.
- 만료는 COUNTFLAG를 켠다.
- 만료에서 TICKINT=1이면 `onException`을 부른다. COUNTFLAG는 TICKINT와 관계없이 켠다.
- 주기는 RVR + 1 tick이다. RVR이 N이면 만료에서 만료까지 N + 1 tick이다.
- RVR이 0이면 재장전 뒤 CVR이 0에 머물고 더 만료하지 않는다.
- CVR이 1 이상인 채 RVR이 0이면 0까지 내려갈 때 한 번 만료한다.
- RVR 쓰기는 진행 중인 카운트다운을 바꾸지 않는다. 다음 재장전부터 새 값을 싣는다.
- CVR 쓰기는 CVR을 0으로 하고 카운트를 그 시각부터 다시 시작한다. ENABLE=1이면 다음 tick에 RVR을 싣는다.
- ENABLE을 끄면 CVR이 그 값에서 멈춘다. 다시 켜면 그 값에서 이어서 센다.
- 한 번에 여러 주기가 지난 뒤 반영해도 COUNTFLAG는 켜진 채이고, CVR은 그 시각의 값이다.

## 클록

| CLKSOURCE | 세는 클록                                                                  |
| --------- | -------------------------------------------------------------------------- |
| 0         | `reference`가 센 정수 박자. RP2040에서는 watchdog의 tick 생성기(§4.7.2)다. |
| 1         | `processorFrequency`. clk_sys다.                                           |

- 기준 tick의 속도는 박자 생성기가 정한다. 리셋 직후는 공칭 1 µs이고 `TICK.CYCLES`·clk_ref·`TICK.ENABLE`을 따른다.
- 기준 tick이 정지하면(`TICK.ENABLE`=0) CVR이 서고 알람이 없다. 다시 돌면 이어서 센다.
- 기준 tick의 속도가 바뀌면 `reference.onChange`로 그때까지 센 tick을 반영하고 알람을 다시 잡는다. CLKSOURCE=1이면 아무것도 하지 않는다.
- CLKSOURCE=0은 시계가 아니라 `reference.ticks`의 증가분으로 센다. 센 tick 수는 정수이고 `reference`가 소수 µs를 처리한다.
- CLKSOURCE나 clk_sys가 바뀌면 그 시각까지 센 tick을 먼저 반영한다. 그 뒤 새 클록으로 이어서 센다.
- CLKSOURCE=1로 세는 동안 ENABLE·CLKSOURCE가 바뀐 시각과 clk_sys가 바뀐 시각의 1 tick 미만 경과는 버린다.
- CLKSOURCE=0은 기준 tick의 경계에서 센다. ENABLE·CLKSOURCE를 바꾸거나 CVR을 쓴 뒤 첫 tick은 다음 기준 tick 경계다.
- CLKSOURCE=1에서 프로세서 클록이 0 Hz이면 카운터가 멈추고 알람이 없다. 0 Hz 규칙은 [클록 트리](01-clock-tree.md)를 따른다.
- CLKSOURCE=0일 때 clk_sys가 바뀌어도 카운터는 영향을 받지 않는다.

## 시각과 알람

모듈은 CVR을 기준 시각의 값과 경과 tick으로 계산한다. 값을 tick마다 갱신하지 않는다.

- 알람은 다음 만료 시각에 하나만 잡는다.
- 만료가 없으면(ENABLE=0, 0 Hz, RVR=0이고 CVR=0) 알람을 잡지 않는다.
- SYST_CSR·CVR 읽기, SYST_CSR·RVR·CVR 쓰기, clk_sys 변경은 그 시각까지 센 tick을 먼저 반영한다.
- SYST_RVR·CALIB 읽기는 저장한 값만 돌려준다.
- 센 tick을 반영하거나 레지스터를 쓰거나 CLKSOURCE=1에서 clk_sys가 바뀌거나 CLKSOURCE=0에서 기준 tick이 바뀌면 알람을 다시 잡는다.
- CLKSOURCE=1의 경과 tick 수는 경과 시간에 주파수를 곱해 내림한다. 부동소수점 오차 1e-6 tick 안의 값은 가까운 정수로 본다.
- CLKSOURCE=1은 반영한 만큼만 기준 시각을 옮긴다. 1 tick 미만의 경과는 다음 반영에 이어진다.
- CLKSOURCE=0은 `reference.ticks`에서 기준 tick 수를 뺀 값이 경과 tick이다. 반영한 만큼 기준 tick 수를 올린다.
- 알람이 울리면 시각에서 tick을 다시 계산하지 않고, 알람을 잡을 때 정한 tick 수만큼 센다.
- 모듈은 디버거 정지를 알지 못한다. 가상 시계가 진행하는 동안 센다.

## 리셋

`SysTick.reset()`은 알람을 지우고 다음 값으로 돌린다.

- ENABLE, TICKINT, CLKSOURCE, COUNTFLAG는 0이다.
- RVR과 CVR는 0x00ffffff다.
- 리셋 뒤 `onException`은 불리지 않는다.

`core.reset()`이 코어의 SysTick을 리셋한다. core1 리셋은 core1의 SysTick만 리셋한다.

## 가정

- 만료 시각은 카운터가 0이 되는 순간이다.
- CVR이 0인 채 켜면 첫 만료는 RVR + 1 tick 뒤다. 켠 뒤 첫 tick에 RVR을 싣고, RVR tick을 더 세어 0이 된다.
- RVR이 0이어도 CVR이 1 이상이면 0까지 내려갈 때 한 번 만료한다. ARMv6-M의 "1에서 0으로 셀 때만 만료" 규칙을 따른 해석이다.
- 세 가정 모두 데이터시트와 ARM 원문으로 대조하지 않았다.

## 검증

- `packages/rp2040js/src/systick.spec.ts`가 모듈 경계에서 규칙을 확인한다. 시계는 `MockClock`이고 기준 tick 공급원은 가짜 `TickSource`다.
- `packages/rp2040js/src/peripherals/clocks-consumers.spec.ts`가 CLKSOURCE와 clk_sys 변경을 `RP2040`으로 확인한다.
- `packages/rp2040js/src/core-reset.spec.ts`, `packages/rp2040js/src/multicore.spec.ts`가 리셋과 코어별 SysTick을 확인한다.
- `packages/rp2040js/src/sleep.spec.ts`가 SysTick 만료로 WFI·WFE 대기가 풀리는지 확인한다.
