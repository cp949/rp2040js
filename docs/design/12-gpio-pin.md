# GPIO 핀

IO_BANK0 핀 하나의 출력 소스 선택, pad 레벨 해석, 출력 변경 알림, pad·CTRL 쓰기 순서, 인터럽트 니블 규칙이다. 구현은 `packages/rp2040js/src/gpio-pin.ts`의 `GPIOPin`, `packages/rp2040js/src/gpio-output-sources.ts`의 `GpioOutputSources`, `packages/rp2040js/src/gpio-pad.ts`의 `resolvePadLevel`과 `padDriven`이다. 칩은 `rp2040.gpio[0..29]`로 핀을 가진다.

## 구성

| 역할                                              | 담당                                    |
| ------------------------------------------------- | --------------------------------------- |
| FUNCSEL로 출력 소스를 고르고 STATUS를 만든다      | `GPIOPin`                               |
| FUNCSEL별 출력 소스를 보관하고 출력 변경을 알린다 | `GpioOutputSources`(칩 하나에 하나)     |
| 출력 enable·출력 값을 값으로 준다                 | sio, pwm, pio0, pio1                    |
| pad 레벨을 정하는 순서                            | `resolvePadLevel`                       |
| pad 값 보관과 쓰기 순서                           | `GPIOPin.padValue`·`writePad`           |
| INTR·INTE·INTF·INTS 니블                          | `GPIOPin`                               |
| CTRL 쓰기 순서                                    | `GPIOPin.writeCtrl`                     |
| pad·CTRL 레지스터 접근                            | `RPPADS`, `RPIO`                        |
| QSPI SS pad 레벨                                  | `RPIOQSPI`가 `resolvePadLevel`을 부른다 |

`GPIOPin`은 출력 enable과 출력 값을 읽을 때 sio, pwm, pio를 참조하지 않는다. 출력 소스가 어느 주변장치인지는 `GpioOutputSources`에 등록된 값으로만 안다.

## 출력 소스

출력 소스는 FUNCSEL이 고르는 주변장치가 핀에 주는 두 값이다.

- 출력 enable: 비트 n이 GPIOn의 OE(OEFROMPERI)다.
- 출력 값: 비트 n이 GPIOn의 OUT(OUTFROMPERI)다.

두 값은 호출할 때마다 읽는 함수 쌍으로 등록한다.
값을 복사해 두지 않는다.
주변장치가 비트를 바꾸면 다음 해석부터 보인다.

| FUNCSEL | 출력 소스 |
| ------- | --------- |
| 4       | PWM       |
| 5       | SIO       |
| 6       | PIO0      |
| 7       | PIO1      |

- 등록되지 않은 FUNCSEL은 출력 enable과 출력 값이 모두 0이다.
- 표 280의 SPI(1), UART(2), I2C(3), 클록(8), USB(9)와 FUNCSEL 필드 설명(표 286)의 NULL(31)이 여기에 든다. 0과 10~30도 같다.
- 이 모델은 미등록 FUNCSEL의 주변장치 출력을 GPIO 핀에 연결하지 않는다.
- 같은 FUNCSEL을 두 번 등록하면 `RangeError`를 던진다.
- 등록은 주변장치 생성자가 한다. `RP2040`은 `GpioOutputSources`를 sio, pwm, pio보다 먼저 만든다.
- 칩 리셋과 블록 리셋은 등록을 지우지 않는다. 리셋하는 것은 주변장치의 비트 값이다.
- `GPIOPin`은 등록부에서 자기 FUNCSEL의 값을 읽고 자기 비트만 고른다. 비트 위치는 핀 번호다.

## 출력 변경 알림

주변장치는 출력 enable이나 출력 값 비트를 바꾼 뒤 `GpioOutputSources.outputChanged(mask)`를 부른다. 비트 n이 GPIOn이다.

- 마스크에서 켜진 비트의 핀을 핀 번호 오름차순으로 한 번씩 갱신한다.
- 갱신은 핀의 `checkForUpdates()`다.
- pad 레벨이 바뀌었으면 입력을 다시 반영한다.
- 핀 상태가 바뀌었으면 리스너를 부른다.
- 마스크가 0이면 아무것도 하지 않는다.
- GPIO 0~29 밖의 비트는 무시한다.
- 핀을 갱신하는 동작은 `GpioOutputSources` 생성자가 받는 콜백이다.
- `RP2040`이 `gpio[pin].checkForUpdates()`를 넘긴다.
- 등록부가 `GPIOPin`을 import하면 둘이 서로를 import하게 되므로 콜백으로 받는다.
- 바뀌지 않은 비트를 마스크에 넣어도 된다. 갱신이 이전 상태와 비교해서 바뀐 것만 반영한다.
- 칩 리셋과 블록 리셋 뒤에는 리셋 순서 표의 후처리가 GPIO 0~29 전체 마스크로 한 번 부른다(`08-reset-sequence.md`).
- sio, pwm, pio는 리셋 중에 `outputChanged`를 부르지 않는다. PIO·PWM 행이 IO_BANK0·PADS_BANK0 행보다 앞이어서 부르면 리스너가 중간 값을 한 번 더 받는다.
- PWM 리셋은 출력 enable을 먼저 모두 켜 두므로 채널 리셋이 enable을 다시 켜도 알림이 나가지 않는다.

## pad와 CTRL 쓰기

`RPPADS`와 `RPIO`는 레지스터 값을 `GPIOPin`의 메서드에 넘긴다. 갱신 순서는 `GPIOPin`이 정한다.

- `writePad(value)`: pad 값을 쓰고 핀을 갱신한다. 값이 바뀌었으면 입력을 다시 반영한다. QSPI 핀도 같은 메서드를 쓴다.
- `writeCtrl(value)`: CTRL을 쓰고 핀을 갱신한다. FUNCSEL이 PWM이거나 PWM이었던 핀의 CTRL이 바뀌면 PWM B 입력을 다시 계산한다.
- `writeCtrl`은 IRQOVER가 바뀐 쓰기에서만 IRQ 13 라인을 다시 계산한다. IRQOVER가 INTS 적용 뒤의 라인 값을 바꾸기 때문이다(표 285 `IRQTOPROC`). IRQOVER가 같은 쓰기는 30핀을 훑지 않는다.
- `GPIOPin` 밖에서 `checkForUpdates()`를 부르는 곳은 `GpioOutputSources`의 콜백뿐이다.

## pad 레벨 해석

`resolvePadLevel`은 입력 값 묶음을 받아 pad 레벨 하나를 돌려준다. 상태는 부르는 쪽이 가진다. 우선순위는 위에서부터다.

1. 외부 회로가 구동하면 그 값이다.
2. 출력 드라이버가 켜져 있으면 출력 값이다. 켜진 조건은 `OEToPad`가 참이고 pad OD가 꺼진 것이다.
3. PUE와 PDE 중 하나만 켜졌으면 pull 방향이다. PUE면 high, PDE면 low다.
4. 그 밖에는 직전 pad 레벨이다.

이 순서의 이유는 다음과 같다.

- 출력 드라이버가 켜진 동안 pull은 적용되지 않는다(데이터시트 §2.19.4).
- pad OD는 주변장치의 OE보다 우선한다(데이터시트 표 346). OD가 켜지면 `OEToPad`가 참이어도 출력하지 않는다.
- PUE와 PDE가 함께 켜지면 bus keeper다. 직전 레벨을 유지한다(데이터시트 §2.19.4.1). 3번에서 걸러지고 4번이 처리한다.
- 외부 구동 값은 모델 밖 회로를 뜻하는 확장이다. 데이터시트가 정한 규칙이 아니다. 외부가 구동하면 출력 드라이버와 pull보다 앞선다고 정했다.

`OEToPad`와 출력 값은 출력 소스의 값에 CTRL의 OEOVER·OUTOVER를 적용한 것이다. `OEFROMPERI`와 `OUTFROMPERI`는 적용 전 값이다. STATUS에는 두 쌍이 따로 나온다.

## 입력과 listener 상태

- IE는 pad의 입력 버퍼를 끈다(데이터시트 그림 37).
- `INFROMPAD`에 IE를 반영하는 것은 모델 선택이다. 데이터시트 표 285는 `INFROMPAD`를 override 적용 전 값으로만 정의한다.
- `INTOPERI`는 `INFROMPAD`에 INOVER를 적용한 값이다(표 285, INOVER는 표 286).
- listener가 받는 `GPIOPinState`는 출력 드라이버가 켜졌는지로 갈린다. 켜진 조건은 pad 레벨 해석 2번과 같다.
  - 켜졌으면 출력 값에 따라 `High` 또는 `Low`다.
  - 꺼졌고 PUE와 PDE가 모두 켜졌으면 `InputBusKeeper`다.
  - 꺼졌고 PDE만 켜졌으면 `InputPullDown`이다.
  - 꺼졌고 PUE만 켜졌으면 `InputPullUp`이다.
  - 그 밖에는 `Input`이다.

## 인터럽트 니블

`GPIOPin`은 핀 하나의 INTR 니블과 core0(proc0)의 INTE·INTF 니블을 가진다. 비트 0은 LEVEL_LOW, 1은 LEVEL_HIGH, 2는 EDGE_LOW, 3은 EDGE_HIGH다.

- INTS 니블은 `(INTR & INTE) | INTF`다. `irqMasked(enable, force)`가 이 식을 한 곳에서 계산한다.
- core0은 자기 INTE·INTF를 `irqMaskedStatus`로 읽는다. core1(proc1)과 dormant_wake는 `RPIO`가 가진 INTE·INTF를 `irqMasked`에 넘긴다.
- IRQ 13 라인(두 코어 NVIC로 가는 신호)은 `RPIO`가 계산한다. 핀은 `RPIO.updateIrqLines()`로 전체 재계산을 요청하고 `RPIO.pinIrqStatusChanged()`로 INTR 변화를 알린다.
- `writeIrqEnable`과 `writeIrqForce`는 값이 바뀔 때만 IRQ 13 라인을 다시 계산한다.
- `writeCtrl`은 CTRL.IRQOVER(비트 29:28)가 바뀔 때만 IRQ 13 라인을 다시 계산한다. IRQOVER는 INTE·INTF·INTR과 무관하게 라인을 강제하거나 반전한다.
- 핀의 입력이 바뀌어 INTR이 바뀌면 `refreshInput`이 `RPIO.pinIrqStatusChanged`를 부른다. core0 또는 core1의 INTE가 켜진 비트가 바뀐 때만 라인을 다시 계산한다.
- `ctrl`, `padValue`, `irqStatus`, `irqEnableMask`, `irqForceMask`는 읽기 전용이다. 쓰기는 `writeCtrl`, `writePad`, `writeIrqEnable`, `writeIrqForce`, `reset`이 한다.

## QSPI SS pad

`RPIOQSPI`는 SS pad 레벨을 `resolvePadLevel`로 정한다. SS pad는 GPIO가 아니어서 다음이 다르다.

- 외부 구동을 모델링하지 않는다. 외부 값을 넘기지 않는다.
- FUNCSEL 0(`xip_ss_n`)일 때만 SSI가 SS를 구동한다.
- 직전 pad 레벨의 초기값은 high다. SS pad는 리셋 때 pull-up이기 때문이다.
- `RPIOQSPI.reset()`은 직전 pad 레벨을 high로 되돌린다.
- 직전 pad 레벨은 `RPIOQSPI`가 가진다. pad 레벨을 계산하는 호출마다 갱신한다. `ssPadHigh` 읽기와 STATUS 읽기가 여기에 든다.
- STATUS의 `INFROMPAD`에 IE를 적용하지 않는다. `INTOPERI`는 pad 레벨에 INOVER만 적용한다.

`GPIOPin`은 QSPI 핀의 pad 레지스터 값(`rp2040.qspi[n].padValue`) 보관과 SIO `GPIO_HI_IN`의 입력 값 공급에도 쓰인다. QSPI 핀의 `ctrl`은 FUNCSEL 31로 고정이고 FUNCSEL 31은 등록되어 있지 않아 출력 enable이 항상 0이다.

알려진 한계: `GPIO_HI_IN`의 SS 비트는 `GPIOPin`이 가진 pad 레벨을 읽는다. 이 값은 SSI가 SS를 구동하는 것을 모른다. SSI가 SS를 low로 구동해도 pull-up 때문에 high로 남을 수 있다. `RPIOQSPI`의 STATUS가 보고하는 `INFROMPAD`와 어긋난다.

QSPI 핀도 `refreshInput`에서 INTR 계산, dormant 깨우기 확인, PIO WAIT 확인을 거친다. 핀 번호 0~5가 GPIO 0~5와 겹쳐 같은 번호의 GPIO 쪽 평가가 한 번 더 돈다. 평가는 현재 상태를 다시 계산할 뿐이라 결과가 바뀌지 않는다. QSPI pad 쓰기는 FUNCSEL과 관계없이 `pwm.gpioOnInput`을 부르지만, PWM이 직전 B 입력과 비교하므로 GPIO 쪽 상태가 바뀌지 않는다.
