# PIO 타이밍

`RPPIO`(`packages/rp2040js/src/peripherals/pio.ts`)는 가상 시계의 알람으로 상태 머신을 진행한다. 호스트 타이머는 쓰지 않는다.

시간 환산과 알람은 `PioCycleDriver`, 상태 머신별 분주기는 `PioClockDivider`(둘 다 `peripherals/pio-cycle-driver.ts`)가 맡는다. `RPPIO`는 레지스터 쓰기 앞뒤에 `advance()`·`schedule()`을 부르고 clk_sys 변경을 `frequencyChanged()`로 넘긴다.

## 사이클 모델

| 요소             | 동작                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| clk_sys 사이클   | `PioCycleDriver`의 `syncedCycles`는 `baseNanos` 이후 반영한 사이클 수다. 길이는 `rp2040.clocks.frequency('sys')`다.       |
| 분주기           | 상태 머신마다 `PioClockDivider`가 누산값을 둔다. 사이클마다 256을 더하고 `divisor`(INT×256+FRAC)에 닿으면 빼며 틱을 낸다. |
| 상태 머신 사이클 | 틱마다 `StateMachine.step()`을 한 번 실행한다. 꺼진 상태 머신도 분주기는 돈다.                                            |
| 알람             | 켜진 상태 머신 중 가장 이른 동작까지 한 번만 건다. delay 중인 머신은 남은 delay만큼 건너뛰고, 멈춘 머신은 매 틱 확인한다. |

- 백그라운드 autopull로 채울 TX 데이터가 있는 머신은 알람을 다음 틱에 건다.
- 반영 시점: 알람 콜백, 레지스터 쓰기 직전, clk_sys 변경 알림. 쓰기 직후에는 알람을 다시 건다.
- 사이클 경계 시각은 `baseNanos + 사이클 번호 × 주기`로 매번 계산한다. 더해 나가지 않는다.
- 알람 콜백은 시각을 역산한 값과 무관하게 알람이 겨냥한 사이클까지 진행한다. 큰 시각에서는 역산 오차로 0사이클이 나와 같은 시각에 알람이 되풀이될 수 있다.
- `INT=0`은 65536이다(표 390). `CLKDIV` 쓰기는 누산값을 새 분주비보다 작게 맞춘다.
- `CLKDIV_RESTART`는 누산값을 0으로 만든다.
- clk_sys가 바뀌면 이전 주파수로 지금까지의 사이클을 반영한다. 그 시각을 새 `baseNanos`로 두고 새 주파수로 이어간다. 사이클 중간의 남은 시간은 버린다.
- dormant와 WFI: `Simulator`가 시계를 진행하지 않으면 알람도 불리지 않아 PIO도 멈춘다. WFI로 시계를 건너뛰면 PIO 알람이 다음 알람이 되어 사이클마다 진행한다.

## 명령 사이클 규칙

ISR·OSR·두 카운트와 IN·OUT·PUSH·PULL·autopush·autopull 규칙은 `PioShifter`(`peripherals/pio-shifter.ts`)가 가진다. 아래 autopull·PUSH·PULL 규칙은 이 module의 규칙이다. `StateMachine`은 module이 알려 주는 멈춤(넣지 못한 ISR 값, TX FIFO 대기)으로 `wait`·`checkWait`·PC·delay를 처리한다.

| 상황               | 규칙                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| delay              | 명령이 끝난 사이클 뒤에 `delayCounter`만큼 아무것도 실행하지 않는다(§3.2.2).                                   |
| 멈춘 명령          | 조건이 맞는 사이클이 마지막 사이클이다. delay는 그 뒤에 시작한다(§3.2.4).                                      |
| OUT/MOV EXEC       | 한 사이클에 실행하고 대상 명령은 다음 사이클에 프로그램 명령 대신 실행한다. EXEC의 delay는 무시한다(§3.4.5.2). |
| `SMx_INSTR` 주입   | 분주기와 delay를 무시하고 즉시 실행한다. 주입한 OUT/MOV EXEC의 대상 명령도 즉시 실행한다(§3.5.7).              |
| 외부 이벤트로 풀림 | 상태 머신 자기 사이클 밖에서 풀리면 다음 틱이 그 명령의 마지막 사이클이다. delay는 그 뒤에 시작한다(§3.2.4).   |
| autopull           | 사이클 끝에 OSR 카운트가 PULL_THRESH 이상이고 TX FIFO가 비어 있지 않으면 OSR을 채운다(§3.5.4.2).               |

- autopull 채우기는 카운트를 0으로 만든다. OUT은 시프트 직후 같은 검사를 한다. `SMx_INSTR`로 주입한 OUT도 같다.
- OSR을 채운 PULL과 MOV OSR은 카운트를 0으로 만들어 채운 값을 덮지 않는다. no-op인 PULL(IfEmpty, autopull barrier)은 카운트를 바꾸지 않는다.
- IfFull=1인 PUSH는 ISR 카운트가 PUSH_THRESH 미만이면 no-op이다. autopush 설정과는 관계없다(§3.4.6.2). autopush는 PUSH 동작을 바꾸지 않는다(§3.5.4.2).
- no-op인 PULL과 PUSH도 side-set과 delay를 적용한다.

## 핀 출력

핀 레벨·방향 래치, OUT_STICKY 창, 변경 핀 알림은 `PioPinOutput`(`peripherals/pio-pin-output.ts`)이 가진다. `RPPIO.pins`가 한 블록에 하나를 갖고, 상태 머신은 자기 번호와 쓰기 창(`drive`)만 넘긴다.

| 상황         | 규칙                                                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 핀 번호      | GPIO31 다음에 GPIO0으로 이어진다. 래치는 GPIO0~GPIO29 30개만 남긴다(§3.5.6.1).                                                                                                                       |
| 같은 핀 쓰기 | 한 사이클에 번호가 낮은 상태 머신부터 적용해 높은 번호가 이긴다. 쓰지 않는 사이클에는 마지막 쓰기가 남는다(§3.5.6.1).                                                                                |
| OUT_STICKY   | 켠 상태 머신의 마지막 OUT·SET·MOV PINS 쓰기를 레벨과 방향별로 기억해 래치 위에 번호 순서로 얹는다. 사이드셋은 sticky가 되지 않는다(표 391).                                                          |
| 거두기       | OUT_STICKY를 끄거나 enable 0인 OUT, SM_RESTART, 블록 리셋이 거둔다. 거두는 창은 래치에 접어 넣는다. 블록 리셋은 접지 않고 버린다.                                                                    |
| 알림 순서    | `checkChanged()`는 사이클 뒤, `SMx_INSTR` 주입 뒤, EXECCTRL로 OUT_STICKY를 끈 뒤와 CTRL 쓰기 뒤에 부른다. 블록 리셋은 알리지 않는다. 래치 위에 sticky를 얹은 값이 바뀐 핀만 GPIO 출력 소스에 알린다. |

가정: 다른 상태 머신의 한 번 쓰기가 사이클 하나 동안 보이는 것은 모델링하지 않는다. 래치와 sticky를 레벨과 방향별로 따로 기억하는 것은 데이터시트에 없는 가정이다.

## 가정

- 분주기 누산값은 0에서 시작한다. 첫 틱이 나오는 사이클은 데이터시트에 없다. 누산값이 `divisor`에 닿는 사이클에 낸다.
- 입력 동기기(`INPUT_SYNC_BYPASS`)의 2사이클 지연은 모델링하지 않는다.
- 외부 이벤트는 CPU의 FIFO·IRQ 접근, 다른 상태 머신의 IRQ, 입력 변화다. 해제의 부수 효과(FIFO 이동, IRQ 지우기, PC 진행)는 이벤트 시각에 바로 반영한다. FIFO 이동에 딸린 DREQ·인터럽트 알림·FDEBUG 기록은 `PioFifoPair`가 맡는다([22](22-pio-fifo.md)).
- delay 사이클과 멈춘 WAIT·IRQ·PUSH 사이클도 autopull로 채운다. §3.5.4.2는 OUT이 아닌 사이클 전체에 의사코드를 적용한다. autopull은 두 OUT 사이 어느 시점에나 일어날 수 있다고도 쓴다.
- 꺼진 상태 머신(`SM_ENABLE` 0)은 사이클이 없어 백그라운드 autopull로 채우지 않는다. `SMx_INSTR`로 주입한 OUT의 시프트 직후 채우기만 일어난다. 꺼진 머신의 autopull은 데이터시트에서 확인하지 못했다.
- 한계: 멈춘 OUT은 카운트를 0으로 둔다. 하드웨어는 채우기 전까지 임계값 이상으로 남긴다. 그래서 `SMx_INSTR` 주입으로 멈춘 OUT을 취소하면 다시 실행한 OUT이 이전 OSR을 내보낸다.
- 한계: 멈춘 PULL도 카운트를 0으로 둔다. `SMx_INSTR` 주입으로 멈춘 PULL을 취소하면 다시 실행한 `pull ifempty`나 autopull 중 PULL은 no-op으로 지나간다.
- 한계: 빈 OSR(카운트가 임계값 이상)에서 실행한 OUT은 TX FIFO에서 채우고 같은 사이클에 출력한다. 하드웨어는 채우는 사이클에 멈추고 다음 사이클에 출력한다(§3.5.4.2).
- 한계: 같은 사이클 안에서 상태 머신은 SM0부터 차례로 실행한다. 번호가 작은 머신이 올린 IRQ로 번호가 큰 머신이 풀리면 반대 방향보다 다음 명령이 한 사이클 이르다.

## 테스트

- 명령 사이클 규칙은 `pio.step()`으로 사이클 하나씩 진행해 확인한다.
- `peripherals/pio-shifter.spec.ts`는 `PioShifter`의 IN·OUT 방향, 카운트 포화, 임계값 경계, PUSH·PULL no-op 조건, 백그라운드 autopull을 칩 없이 확인한다.
- `peripherals/pio-cycle-driver.spec.ts`는 가짜 시계와 가짜 상태 머신으로 분주기, 사이클 환산, 부동소수점 오차 흡수, 알람이 겨냥한 사이클까지의 진행, 주파수 변경 때 기준 다시 잡기, 시계 건너뛰기를 확인한다.
- `peripherals/pio-pin-output.spec.ts`는 `PioPinOutput`의 핀 창 계산, GPIO31 이어짐, `release`의 대상 선택과 반환값, 변경 핀 알림의 중복 억제, reset을 칩 없이 확인한다. 우선순위·거두기 규칙과 GPIO 연동은 `pio-pins.spec.ts`가 본다.
- 분주기는 `SimulationClock.tick()`으로 사이클을 진행해 확인한다. 테스트 드라이버는 `advanceClock()`을 쓴다.
