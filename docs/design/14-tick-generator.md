# 박자 생성기

TIMER, watchdog, SysTick(CLKSOURCE=0)이 세는 기준 박자(tick)를 만드는 모듈의 규칙이다. 구현은 `packages/rp2040js/src/tick-generator.ts`의 `TickGenerator`다. 칩에서는 WATCHDOG 블록의 tick 생성기가 clk_ref를 `TICK.CYCLES`로 나눠 TIMER, watchdog, SysTick에 공칭 1 µs tick을 준다. 근거는 데이터시트 §4.7.2, 표 571(`TICK`), §4.6.4, §4.6.1.1, §2.4.8이다.

## 구성

| 역할                                                   | 담당                                                                                    |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 박자 주파수 계산, 정수 박자 수, 남은 시간, 변경 알림   | `TickGenerator`. `RP2040`이 하나 만들어 `rp2040.tickGenerator`로 가진다.                |
| `TICK` 레지스터(WATCHDOG 0x2c) 읽기·쓰기를 모듈에 넘김 | `RPWatchdog`. SET·CLR·XOR 별칭은 `BasePeripheral`이 읽고-수정하고-쓰는 방식으로 합친다. |
| 박자를 세는 소비자                                     | `RPTimer`, `RPWatchdog`의 카운터, `SysTick`                                             |
| clk_ref 주파수                                         | `RPClocks`. 모듈이 `onChange('ref')`를 구독한다.                                        |

모듈은 `RP2040`을 import하지 않는다. 생성자 인자는 가상 시계와 `frequency`·`onChange`를 가진 클록 묶음이다.

## 소비자 인터페이스

소비자는 아래 멤버만 쓴다. `SysTick`은 `ticks`·`nanosUntilTick`·`onChange`만 가진 `TickSource` 타입으로 받는다.

| 멤버                 | 의미                                                                               |
| -------------------- | ---------------------------------------------------------------------------------- |
| `frequency`          | 박자 주파수(Hz). 정지면 0이다.                                                     |
| `ticks`              | 지금까지 센 정수 박자 수. 정지 중에는 늘지 않는다. 리셋해도 줄지 않는다.           |
| `nanosUntilTick(n)`  | 박자 수가 `n`이 될 때까지 남은 시간(ns). 이미 지났으면 0이고, 정지면 `Infinity`다. |
| `onChange(listener)` | 주파수나 정지 상태가 바뀔 때 부른다. 해제 함수를 돌려준다.                         |

- 소비자는 `ticks`의 차이로 센다. 절대값에 의미를 두지 않는다.
- 박자마다 알람을 올리지 않는다. 필요한 시각은 `nanosUntilTick`으로 계산해 소비자의 알람 하나에 건다.
- `nanosUntilTick`이 `Infinity`이면 알람을 잡지 않는다. 박자가 다시 돌면 `onChange`로 다시 잡는다.

## TICK 레지스터

| 필드      | 비트  | 접근 | 리셋값        | 모델                             |
| --------- | ----- | ---- | ------------- | -------------------------------- |
| `COUNT`   | 19:11 | RO   | 정해지지 않음 | 0으로 읽힌다. 모델링하지 않는다. |
| `RUNNING` | 10    | RO   | 정해지지 않음 | `ENABLE`과 같다.                 |
| `ENABLE`  | 9     | RW   | 1             | 0이면 박자가 선다.               |
| `CYCLES`  | 8:0   | RW   | 0             | 저장하고 그대로 읽는다.          |

- 쓰기는 `ENABLE`과 `CYCLES`만 받는다. `RUNNING`·`COUNT`와 비트 31:20은 무시한다.
- SET 별칭 쓰기는 읽은 값에 합쳐 쓴다. bootrom은 `TICK`에 `0xc`(`CYCLES`=12, `ENABLE`=0)를 쓰고 SET 별칭으로 `0x200`을 쓴다. 이 경로는 `CYCLES`를 읽을 수 있어야 `CYCLES`=12, `ENABLE`=1이 된다.
- `reset()`은 `ENABLE`=1, `CYCLES`=0으로 돌린다. 칩 리셋은 `ResetSequence`의 TIMER 행과 watchdog 행 사이에서 부른다. TIMER가 알람을 지운 뒤에 알리고, watchdog이 리셋하기 전에 박자가 리셋값이 돼 있어야 한다.

## 박자 주파수

| 조건                   | 주파수                        |
| ---------------------- | ----------------------------- |
| `ENABLE`=0             | 0 Hz. 박자가 선다.            |
| `ENABLE`=1, `CYCLES`=0 | 1 MHz(공칭 1 µs)              |
| `ENABLE`=1, `CYCLES`>0 | `frequency('ref')` ÷ `CYCLES` |

- 정지는 `ENABLE`=0일 때만이다. clk_ref가 0 Hz로 계산돼 값을 유지하는 규칙은 [클록 트리](01-clock-tree.md)의 "0 Hz 규칙"을 따른다. 모듈은 이 규칙에 손대지 않는다.
- clk_ref가 바뀌면 박자 주파수를 다시 계산한다. 계산한 주파수가 같으면 알리지 않는다.
- 리셋 직후 clk_ref는 ROSC(6.5 MHz)다. 이때 `CYCLES`=12는 약 541.7 kHz라 하드웨어대로 1 µs보다 느리다. 펌웨어가 clk_ref를 XOSC(12 MHz)로 바꾸면 1 MHz가 된다.
- dormant는 가상 시계가 멈추면서 박자도 같이 멈춘다. 모듈은 dormant를 알지 못한다.

## 박자 수 계산

- `ticks`는 기준 시각의 박자 수에 그 뒤 경과 박자를 더한 값이다. 경과 박자는 읽을 때 계산한다.
- 경과 박자는 경과 시간에 주파수를 곱해 내림한다.
- 부동소수점 오차 안의 값은 가까운 정수로 본다. 허용치는 1e-6 박자와, 시계 나노초 크기에 맞춰 키운 값 중 큰 쪽이다. 나노초가 커질수록 부동소수점 간격이 커서다.
- `nanosUntilTick(n)`이 돌려준 시간만큼 시계가 가면 `ticks`는 `n` 이상이다.

속도가 바뀔 때(`CYCLES` 쓰기, `ENABLE` 변경, clk_ref 변경으로 주파수가 달라질 때):

1. 그 시각까지 센 정수 박자를 `ticks`에 반영한다.
2. 1박자 미만의 경과는 버린다.
3. 기준 시각을 지금으로 옮기고 새 주파수로 이어서 센다.
4. 리스너를 부른다.

- 리스너가 불릴 때 `ticks`는 바뀌기 전까지 센 값이고 `frequency`는 새 값이다.
- 주파수가 같으면 1박자 미만의 경과도 버리지 않는다. 예: `CYCLES`만 바뀌고 박자는 그대로인 쓰기.
- 리스너가 던져도 나머지 리스너를 부르고, 마친 뒤 첫 예외를 다시 던진다.

## 소비자

| 소비자              | 방식                                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RPTimer`           | 카운터는 정수 박자 하나가 1 µs다. 알람은 `nanosUntilTick`으로 목표 박자의 시각에 건다. 박자가 바뀌거나 멈추고 재개하면 대기 중인 알람을 다시 잡는다. |
| `RPWatchdog` 카운터 | `Timer32`의 주파수를 박자 주파수의 2배로 둔다(errata RP2040-E1: 박자마다 두 번 줄어든다). 박자가 0 Hz이면 카운터를 멈춘다.                           |
| `SysTick`           | CLKSOURCE=0이면 `ticks`의 증가분으로 센다. 규칙은 [SysTick](13-systick.md)에 있다. CLKSOURCE=1은 clk_sys를 센다.                                     |

- TIMER의 `PAUSE`·`DBGPAUSE` 동작은 박자와 별개다. 박자가 돌아도 둘 중 하나가 멈추라고 하면 카운터는 선다.
- E1 보정(박자의 2배)은 `RPWatchdog`에만 있다.
- RTC와 clk_sys 소비자(PWM, PIO, DMA 등)는 박자 생성기를 쓰지 않는다. RTC는 `clk_nanos` 기준 1초를 센다.

## 가정과 한계

- `CYCLES`=0일 때 공칭 1 µs로 본다. 데이터시트는 `CYCLES`=0의 동작을 정하지 않는다. 데이터시트 원문과 대조하지 않았다.
- 속도가 바뀔 때 1박자 미만의 경과를 버린다. 하드웨어 분주기의 위상은 모델링하지 않는다.
- `RUNNING`은 `ENABLE`을 따른다. 표 571은 `RUNNING`의 리셋값을 정하지 않는다.
- `COUNT`는 모델링하지 않아 항상 0이다. `COUNT`를 읽어 tick 진행을 보는 펌웨어는 지원하지 않는다.

## 검증

- `packages/rp2040js/src/tick-generator.spec.ts`가 모듈 경계에서 `CYCLES` 저장·읽기, SET 별칭 경로, `ENABLE` 정지·재개, clk_ref 추종, 속도 변경 시 박자 누적을 확인한다. 시계는 `MockClock`이다.
- `packages/rp2040js/src/peripherals/timer.spec.ts`가 TIMER의 알람 경계와 박자 정지·재개를 확인한다.
- `packages/rp2040js/src/peripherals/watchdog.spec.ts`가 watchdog 카운터가 박자 속도와 정지를 따르는지 확인한다.
- `packages/rp2040js/src/systick.spec.ts`는 가짜 `TickSource`로 SysTick이 박자 생성기 없이 도는지 확인한다.
- `packages/rp2040js/src/peripherals/clocks-consumers.spec.ts`가 `RP2040`에서 SysTick CLKSOURCE=0이 `TICK.CYCLES`·`ENABLE`·clk_ref를 따르는지 확인한다.
