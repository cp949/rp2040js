# 클록 복구(RESUS)

clk_sys의 소스가 멈췄을 때 clk_sys를 clk_ref로 되돌리는 규칙과 CLOCKS 인터럽트다. 구현은 `packages/rp2040js/src/clock-resus.ts`의 `ClockResus`이고, `RPClocks`(`packages/rp2040js/src/peripherals/clocks.ts`)가 하나를 소유한다. 근거는 데이터시트 §2.15.5(p.182), 표 238·239(RESUS_CTRL·RESUS_STATUS), 표 248~257(WAKE_EN·SLEEP_EN·ENABLED·인터럽트 레지스터)과 pico-sdk `clocks_enable_resus()`·`clocks_handle_resus()`다. 윈도우 시작과 반복처럼 데이터시트가 정하지 않은 동작은 "가정" 절에 모았다.

## 구성

| 역할                                                              | 담당                                        |
| ----------------------------------------------------------------- | ------------------------------------------- |
| RESUS_CTRL 저장값, RESUSSED, 강제 플래그, 윈도우 알람, 발동·CLEAR | `ClockResus`                                |
| clk_sys 소스의 멈춤 판정(`isStopped`)                             | `RPClocks.sysSourceStopped`                 |
| 강제 전환 중 clk_sys 주파수와 `CLK_SYS_SELECTED`                  | `RPClocks`가 `ClockResus.forced`를 읽는다   |
| INTR 비트 0, INTE·INTF·INTS, IRQ 17                               | `RPClocks.interrupts`(`InterruptRegisters`) |
| WAKE_EN0/1, SLEEP_EN0/1, ENABLED0/1 저장과 읽기                   | `RPClocks`                                  |
| 판정 시점 호출(`evaluate()`)과 변화 알림(`onChange`) 처리         | `RPClocks`                                  |

`ClockResus`는 `RP2040`과 `RPClocks`를 import하지 않는다. 생성자 인자 `ClockResusOptions`로 받는 것은 다음과 같다.

- `clock`: 윈도우 알람을 만드는 가상 시계.
- `isStopped()`: clk_sys의 소스가 멈췄고 clk_ref로 되살릴 수 있는지.
- `refFrequency()`: clk_ref 주파수(Hz). 윈도우를 열 때 한 번 읽는다. `RPClocks`는 캐시가 아니라 레지스터로 계산한 값을 준다. `CLK_REF_CTRL` 쓰기는 `update()` 전에 판정하기 때문이다. 모델이 없는 소스(GPIN)라 0이면 마지막 값을 준다.
- `onChange()`: RESUSSED나 강제 플래그가 바뀐 뒤 부른다. 새 값은 `resussed`·`forced`로 읽는다.

모듈이 내놓는 것은 `read()`, `write(value)`, `evaluate()`, `reset()`, `resussed`, `forced`다.

## 레지스터

| 레지스터                 | 오프셋      | 리셋값         | 읽기                                                | 쓰기                                     |
| ------------------------ | ----------- | -------------- | --------------------------------------------------- | ---------------------------------------- |
| CLK_SYS_RESUS_CTRL       | 0x78        | 0x000000ff     | 쓴 값(TIMEOUT[7:0], ENABLE[8], FRCE[12], CLEAR[16]) | 위 필드만 저장한다. 나머지 비트는 버린다 |
| CLK_SYS_RESUS_STATUS     | 0x7c        | 0              | RESUSSED[0]                                         | 무시한다(RO)                             |
| CLK_WAKE_EN0 / SLEEP_EN0 | 0xa0 / 0xa8 | 0xffffffff     | 저장한 값                                           | 32비트 저장                              |
| CLK_WAKE_EN1 / SLEEP_EN1 | 0xa4 / 0xac | 0x00007fff     | 저장한 값                                           | [14:0] 저장                              |
| CLK_ENABLED0 / ENABLED1  | 0xb0 / 0xb4 | WAKE_EN과 같음 | WAKE_EN0 / WAKE_EN1 값                              | 무시한다(RO)                             |
| INTR                     | 0xb8        | 0              | 비트 0 = RESUSSED                                   | 무시한다(RO)                             |
| INTE                     | 0xbc        | 0              | 비트 0                                              | 비트 0 저장                              |
| INTF                     | 0xc0        | 0              | 비트 0                                              | 비트 0 저장                              |
| INTS                     | 0xc4        | 0              | `(INTR & INTE) \| INTF`                             | 무시한다(RO)                             |

- SET·CLR·XOR 별칭은 저장한 값을 기준으로 계산한다.
- WAKE_EN·SLEEP_EN은 저장만 한다. 클록을 끄거나 켜지 않는다.
- INTR·INTE·INTF·INTS의 규칙은 [인터럽트 레지스터 묶음](11-interrupt-registers.md)을 따른다. `bits`는 1이고 IRQ는 17(`CLOCKS`)이며 INTR은 지우는 레지스터가 없다(`clear: []`).

## 상태와 전이

`ClockResus`의 상태는 다음과 같다.

- ENABLE, TIMEOUT, FRCE, CLEAR: RESUS_CTRL에 쓴 값.
- RESUSSED: RESUS_STATUS의 값이자 INTR 비트 0의 수준.
- 강제 플래그: clk_sys가 clk_ref에서 나오는 중인지. RESUSSED와 같은 때 켜지고 같은 때 꺼진다.
- 윈도우: TIMEOUT 알람이 걸려 있는지.

| 사건                                 | 조건                                     | 결과                                                                                                |
| ------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 판정(`evaluate()`, `write()`가 포함) | ENABLE=0                                 | 윈도우를 닫는다. 이미 선 RESUSSED·강제 플래그는 지우지 않는다. 새 발동을 막는다.                    |
| 판정                                 | ENABLE=1, FRCE=1                         | TIMEOUT 없이 바로 발동한다.                                                                         |
| 판정                                 | ENABLE=1, FRCE=0, 이미 발동              | 윈도우를 닫는다. CLEAR 전에는 다시 발동하지 않는다.                                                 |
| 판정                                 | ENABLE=1, FRCE=0, 발동 전, `isStopped()` | 윈도우를 연다. 이미 열려 있으면 마감을 유지한다.                                                    |
| 판정                                 | ENABLE=1, FRCE=0, 발동 전, 멈춤이 아님   | 윈도우를 닫는다.                                                                                    |
| 윈도우 알람                          | ENABLE=1이고 그때도 `isStopped()`        | 발동한다.                                                                                           |
| 윈도우 알람                          | 그 밖                                    | 아무것도 하지 않는다.                                                                               |
| `write(value)`                       | 항상                                     | 값을 저장하고 윈도우를 닫은 뒤 판정한다. 윈도우는 지금부터 다시 센다.                               |
| `write(value)`                       | CLEAR=1                                  | 판정 전에 RESUSSED와 강제 플래그를 지운다. 이어지는 판정이 FRCE나 멈춤으로 다시 발동할 수 있다.     |
| `reset()`                            | 항상                                     | 윈도우를 닫고 RESUS_CTRL을 0xff로, RESUSSED·강제 플래그를 0으로 한다. `onChange()`를 부르지 않는다. |

- 발동은 RESUSSED와 강제 플래그를 켠다.
- 윈도우 길이는 TIMEOUT × clk_ref 주기다. clk_ref 주파수는 윈도우를 열 때 읽는다. TIMEOUT이 0이면 0 ns 뒤다.
- `onChange()`는 한 번의 `write()`·`evaluate()`·알람이 끝난 뒤 RESUSSED나 강제 플래그가 이전과 달라졌을 때만 부른다. CLEAR로 지웠다가 FRCE로 다시 서면 달라지지 않아 부르지 않는다.
- `CLK_SYS_RESUS_CTRL`의 CLEAR 비트는 쓴 값 그대로 저장하고 읽힌다. CLEAR=1인 값을 쓸 때마다 지운다. pico-sdk는 CLEAR를 set한 뒤 clear한다.

## 멈춤 판정

`RPClocks.sysSourceStopped`가 다음을 모두 만족할 때 `isStopped()`가 참이다.

| 조건                                                                                                       | 이유                                             |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| chip dormant가 아니다(`core.dormant`).                                                                     | dormant 중에는 소스가 멈추는 것이 정상이다.      |
| `CLK_SYS_CTRL.SRC`가 AUX다.                                                                                | clk_sys가 이미 clk_ref이면 되돌릴 곳이 없다.     |
| `AUXSRC`가 고른 소스가 PLL_SYS·PLL_USB·ROSC·XOSC 중 하나이고 멈췄다.                                       | GPIN 등 모델이 없는 소스는 멈춤으로 보지 않는다. |
| clk_ref의 뿌리 소스가 멈추지 않았다. 뿌리는 `CLK_REF_CTRL`의 SRC·AUXSRC를 따라 ROSC·XOSC·PLL_USB를 찾는다. | clk_ref도 멈추면 되살릴 수 없다(§2.15.5).        |

- 소스의 멈춤은 `ClockSource.running`이 거짓인 것이다. XOSC·ROSC·PLL은 멈춰도 clk_sys 주파수가 마지막 값을 유지하므로 주파수 0으로는 판정하지 못한다.
- PLL은 자기 `running`이 거짓이거나 XOSC의 `running`이 거짓이면 멈춘 것으로 본다. 이 판정에서만 쓴다. `RPPLL.running` 자체는 바꾸지 않는다.
- clk_ref의 뿌리가 모델이 없는 소스(GPIN0·GPIN1, PLL_USB가 아닌 AUX)이면 멈추지 않은 것으로 본다.

## 강제 전환

발동하면 강제 플래그가 켜진다. 그동안 `RPClocks`는 다음처럼 동작한다.

- clk_sys 소스 주파수는 clk_ref 주파수다. `CLK_SYS_CTRL`이 쓴 값은 바꾸지 않고 읽으면 쓴 값이 그대로 나온다.
- `CLK_SYS_DIV`는 그대로 적용한다. DIV=1이면 clk_sys는 clk_ref와 같다.
- `CLK_SYS_SELECTED`는 0x1이다.
- clk_sys 주파수를 바꾸는 알림은 `applyFrequencies()` 경로로 간다. 구독자는 새 주파수를 한 번 받는다.
- 이 값을 읽는 clk_peri 등 다른 클록도 clk_sys를 따른다.
- 강제 플래그는 CLEAR로만 꺼진다. 소스가 다시 살아나거나 `CLK_SYS_CTRL`을 clk_ref로 바꿔도 CLEAR 전에는 남는다.
- CLEAR 뒤 `CLK_SYS_CTRL`이 멈춘 소스를 가리키면 새 윈도우를 열고 다시 발동한다. 계산한 clk_sys 주파수가 0 Hz이면 [클록 트리](01-clock-tree.md)의 0 Hz 규칙대로 마지막 값을 유지한다.

## 판정 호출 시점

`RPClocks`가 다음에서 `evaluate()`를 부른다.

1. `update()`가 끝날 때. 알림 리스너가 예외를 던져도 판정은 한다. 판정에 쓰는 `CLK_REF_CTRL`·`CLK_SYS_CTRL`과 PLL 레지스터 쓰기가 `update()`를 거친다.
2. 발진기(XOSC·ROSC)의 `running`이 바뀔 때(`oscillatorChanged()`). 첫 `update()` 전에도 부른다. 이때 주파수는 다시 계산하지 않는다.
3. `oscillatorDormantChanged()`가 끝날 때. chip dormant 진입과 해제를 반영한다.
4. `checkDormantWake()`가 칩을 깨운 뒤.
5. RESETS가 PLL_SYS·PLL_USB 블록을 리셋한 뒤(`pllReset()`, [리셋 순서](08-reset-sequence.md)의 후처리). 리셋한 PLL은 `onChange`를 부르지 않는다.

`CLK_SYS_RESUS_CTRL` 쓰기는 `write()`가 판정까지 한다. 발동이나 CLEAR로 RESUSSED가 바뀌면 `onChange()`가 `RPClocks.resusChanged()`를 부르고, 이것이 INTR 비트 0을 RESUSSED에 맞춘 뒤 `update()`로 clk_sys를 다시 계산한다.

## 인터럽트

- INTR 비트 0은 RESUSSED의 수준이다(`interrupts.assign`). 래치가 아니라서 CLEAR로 RESUSSED를 지울 때만 내려간다. INTR에 쓰기는 효과가 없다.
- IRQ 17은 INTS(`(INTR & INTE) | INTF`)가 0이 아닌 동안 올라가 있다.
- pico-sdk 흐름: `INTE`에 RESUS 비트를 켜고 IRQ 17을 활성화한다. 발동하면 `INTS`가 서고 핸들러가 `clk_sys` SRC를 clk_ref로 바꾼 뒤 CLEAR를 set·clear한다. RESUSSED가 지워지고 INTS와 IRQ 라인이 내려간다.

## 리셋

`RPClocks.reset()`(칩 리셋 전용)이 `ClockResus.reset()`과 `interrupts.reset()`을 부른다. RESUS_CTRL은 0xff, RESUSSED·강제 플래그는 0이고 윈도우를 취소한다. INTR·INTE·INTF를 0으로 하고 IRQ 17 라인을 내린다. WAKE_EN·SLEEP_EN은 리셋값으로 돌아간다. 주파수는 생성 직후 값(clk_sys 125 MHz 등)으로 돌아간다.

`RPClocks.reset()`은 NVIC 리셋보다 먼저 돈다([리셋 순서표](08-reset-sequence.md)). 이 순서에서도 IRQ 17은 리셋 뒤 pending이 아니다. IRQ 라인이 내려가고 이어서 NVIC가 pending을 지운다.

## 가정

데이터시트가 정하지 않아 이 모델이 정한 동작이다.

- 윈도우 시작과 반복: 멈춤이 시작될 때 TIMEOUT × clk_ref 주기 알람을 한 번 건다. 이미 걸려 있으면 마감을 유지한다. 멈춤이 끝나면 취소한다. 발동한 뒤에는 CLEAR 전까지 다시 걸지 않는다. §2.15.5는 TIMEOUT을 clk_ref 주기 수로 정의하고 시작 시점과 반복을 쓰지 않는다.
- 윈도우 중 clk_ref 주파수가 바뀌어도 마감을 바꾸지 않는다.
- `RESUS_CTRL` 쓰기는 윈도우를 닫고 그 시각부터 다시 센다.
- 전환 뒤 `CLK_SYS_CTRL.SRC` 읽기 값: 쓴 값 그대로다. 데이터시트는 전환 뒤 SRC 값을 정하지 않는다. `CLK_SYS_SELECTED`만 0x1이다.
- INTR 비트 0이 서는 시점: 발동과 같은 시점에 RESUSSED와 함께 선다.
- CLEAR: RESUSSED와 강제 플래그를 지운다. CLEAR=1인 값을 쓸 때마다 지운다. 지운 뒤에도 FRCE나 멈춤이 남아 있으면 다시 발동한다.
- ENABLE=0: 새 발동을 막는다. 이미 선 RESUSSED와 강제 플래그는 지우지 않는다.
- FRCE: ENABLE=1일 때 TIMEOUT 없이 바로 발동한다. FRCE에 ENABLE이 필요한지 데이터시트가 쓰지 않아 필요하다고 정했다.
- dormant 중에는 발동하지 않는다. 데이터시트가 쓰지 않았고 dormant 중에는 소스가 멈추는 것이 정상이다.
- PLL의 뿌리는 XOSC다. XOSC가 멈추면 PLL이 켜져 있어도 멈춘 것으로 본다. [클록 트리](01-clock-tree.md)의 dormant 근원 판정과 같은 가정이다.
- 소스를 되살리는 데 걸리는 시간(XOSC 시작 지연, PLL LOCK 대기)은 모델링하지 않는다. [클록 소스](15-clock-sources.md)와 같다.
- `CLK_SYS_DIV`는 강제 전환 중에도 적용한다.
- 강제 전환 중에도 dormant 근원 판정(`sysOscillator`)은 쓴 `CLK_SYS_CTRL`을 따른다. 강제 전환을 반영하지 않는다.
- `CLK_ENABLED0`·`CLK_ENABLED1`은 `CLK_WAKE_EN0`·`CLK_WAKE_EN1` 값을 읽는다. 데이터시트는 ENABLED를 읽기 전용이고 리셋값 0이라고 쓴다. 리셋 직후 값이 WAKE_EN 리셋값(0xffffffff, 0x7fff)이라 데이터시트 표기와 다르다. 유지하는 이유는 추정이다. 리셋 직후 clk_sys가 돌고 있으므로 ENABLED가 0이면 모순이고, 리셋값 0은 읽기 전용 상태 레지스터의 기본 표기로 본다. 소프트웨어가 읽는 시점은 항상 깨어 있을 때라 WAKE_EN 기준이 맞다. 실물 값은 확인하지 못했다.

## 알려진 한계

- WAKE_EN·SLEEP_EN은 클록을 게이팅하지 않는다. SLEEP 상태(두 코어가 WFI·WFE이고 DMA 전송이 없음, §2.11.2)도 모델링하지 않는다. 구현하지 않는 이유는 아래와 같다.
  - 데이터시트는 꺼진 주변장치의 상태 유지만 적는다(§2.11.1). 레지스터 접근, 진행 중 동작, 인터럽트가 깨우는지는 적지 않는다.
  - SLEEP 중에는 코어가 자고 있어 ENABLED를 읽는 쪽이 없다. 게이팅 없이 SLEEP 상태만 모델링하면 소프트웨어에서 보이는 차이가 없다.
  - 데모 8개는 ENABLED를 읽지 않는다. SLEEP_EN을 쓰는 펌웨어(PicoRuby, MicroPython `machine.lightsleep`)는 게이팅 없이 통과한다.
  - ENABLED가 생성기 CTRL.ENABLE(clk_peri·clk_usb·clk_adc·clk_rtc)을 반영하는지, SLEEPDEEP가 SLEEP 판정에 영향을 주는지도 데이터시트에 서술이 없다.
- clk_ref가 멈추면 되살릴 수 없다. 이 경우 발동하지 않고 clk_sys는 쓴 값을 따른다.
- clk_usb·clk_rtc 등 clk_sys가 아닌 클록은 복구 대상이 아니다.
- 소스를 멈춘 시각에 clk_sys 주파수는 마지막 값을 유지한다. 실물은 복구하기 전까지 클록이 없다.

## 검증

- `packages/rp2040js/src/clock-resus.spec.ts`가 모듈 경계에서 전이를 확인한다. 시계는 `MockClock`이고 `isStopped`·`refFrequency`·`onChange`는 가짜다.
- `packages/rp2040js/src/peripherals/clocks-resus.spec.ts`가 `RP2040`의 버스 경계에서 레지스터 값, pico-sdk 처리 흐름, 멈춤으로 보는 소스와 제외 조건, PLL_USB·ROSC·clk_ref AUX 조합, 윈도우와 FRCE, `CLK_REF_CTRL` 쓰기로 열린 윈도우의 길이, 첫 재계산 전 판정, chip dormant 진입·해제, RESETS PLL 블록 리셋, 칩 리셋, bootrom BOOTSEL 경로의 레지스터 쓰기 순서를 확인한다.
- `packages/rp2040js/src/peripherals/clocks-registers.spec.ts`가 `RP2040`의 버스 경계에서 CLOCKS 인터럽트와 IRQ 17, WAKE_EN·SLEEP_EN·ENABLED 레지스터를 확인한다.
- `apps/demo`의 `pnpm test:bootrom-boot`가 bootrom을 BOOTSEL 경로로 1,000,000개 명령 실행한 뒤 `RESUS_CTRL`이 0x1ff, RESUSSED가 0, clk_sys가 48 MHz인지 확인한다. bootrom은 RESUSSED를 지우지 않으므로 실행 중 한 번이라도 오발동하면 남는다.
