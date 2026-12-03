# 클록 트리

`RPClocks`(`packages/rp2040js/src/peripherals/clocks.ts`)는 PLL·CLOCKS 레지스터와 클록 소스(XOSC·ROSC·PLL, [클록 소스](15-clock-sources.md))의 주파수로 클록 주파수를 계산한다. 계산한 값을 캐시하고, 바뀐 클록을 구독자에게 알린다. `RP2040`은 어떤 주변장치가 클록을 쓰는지 모른다.

## 공개 API

| API                                                    | 동작                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `rp2040.clocks.frequency(name)`                        | 다시 계산하지 않고 캐시한 주파수(Hz)를 돌려준다.                   |
| `rp2040.clocks.onChange(name, (hz, oldHz) => { ... })` | 클록이 바뀔 때마다 새 값과 이전 값으로 리스너를 부른다.            |
| `rp2040.clocks.update()`                               | 레지스터와 발진기 주파수로 다시 계산하고 바뀐 클록을 알린다.       |
| `ClockName`                                            | 클록 이름 `'ref' \| 'sys' \| 'peri' \| 'adc' \| 'rtc'`의 타입이다. |

- clk_usb는 계산하지 않는다.
- `onChange()`는 해제 함수(`() => boolean`)를 돌려준다. 동작은 "구독" 절에 있다.
- `refFreq`·`sysFreq`·`periFreq`·`adcFreq`·`rtcFreq` getter는 레지스터로 매번 계산한 값이다. 캐시하지 않고 0 Hz도 그대로 돌려준다. 소비자는 `frequency()`를 쓴다.
- `oscillatorChanged()`는 XOSC·ROSC 소스의 `onChange`가 부르는 내부 훅이다. `RP2040`의 `xoscFreq`·`roscFreq` setter가 소스를 거쳐 이 훅에 닿는다.
- `registerSource()`·`source()`는 내부용이다. [클록 소스](15-clock-sources.md)가 소유와 호출을 설명한다.
- `registerOscillator()`·`registerDormantWakeSource()`·`oscillatorDormantChanged()`·`checkDormantWake()`·`sysOscillator`도 내부용이다. 아래 "dormant" 절이 소유와 호출 순서를 설명한다.

호환 API는 위 API에 위임한다.

- `RP2040.clkSys`·`clkPeri`: 읽기 전용 getter. `frequency('sys')`·`frequency('peri')`와 같은 값이다.
- `RP2040.addClockListener(listener)`: `onChange('sys', listener)`와 같다. 지원 중단.
- `RP2040.updateClocks()`: `clocks.update()`와 같다. 지원 중단.

## 기본값

첫 `update()` 전에 `frequency()`가 돌려주는 값이다.

| 클록 | 값                                               | 근거                                                                    |
| ---- | ------------------------------------------------ | ----------------------------------------------------------------------- |
| ref  | `RPClocks` 생성 시점의 ROSC 기본 주파수(6.5 MHz) | 리셋 레지스터 `CLK_REF_CTRL.SRC`=ROSC, DIV=1로 계산한 값과 같다.        |
| sys  | 125 MHz                                          | pico-sdk 기본 설정 `SYS_CLK_HZ`가 PLL_SYS로 만드는 값이다.              |
| peri | 125 MHz                                          | pico-sdk 기본 설정이 clk_peri를 clk_sys에 연결한다.                     |
| adc  | 48 MHz                                           | pico-sdk 기본 설정이 clk_adc를 PLL_USB(`USB_CLK_HZ` 48 MHz)에 연결한다. |
| rtc  | 46875 Hz                                         | pico-sdk `clocks_init()`가 clk_rtc를 PLL_USB 48 MHz ÷ 1024로 맞춘다.    |

- sys·peri·adc·rtc 기본값은 리셋 값이 아니다. 클록 레지스터를 쓰지 않고 코드를 바로 실행하는 테스트와 이미지가 SDK 설정 뒤와 같은 속도로 돈다.
- pico-sdk를 `PICO_USE_FASTEST_SUPPORTED_CLOCK`으로 빌드하면 clk_sys가 200 MHz다. 그 펌웨어가 PLL·CLOCKS 레지스터를 쓰면 계산값으로 바뀐다.

## 재계산 시점

아래에서 `update()`가 돈다.

1. CLOCKS 레지스터 쓰기: `CLK_REF_CTRL`, `CLK_REF_DIV`, `CLK_SYS_CTRL`, `CLK_SYS_DIV`, `CLK_PERI_CTRL`, `CLK_ADC_CTRL`, `CLK_ADC_DIV`, `CLK_RTC_CTRL`, `CLK_RTC_DIV`.
2. PLL_SYS·PLL_USB 레지스터 쓰기: `CS`, `PWR`, `FBDIV_INT`, `PRIM`.
3. ROSC `DIV` 쓰기. 첫 `update()` 전에도 계산한다.
4. `rp2040.xoscFreq`·`roscFreq`에 다른 값을 쓸 때, XOSC·ROSC의 동작 상태가 바뀔 때. 첫 `update()` 뒤에만 다시 계산한다.
5. `clocks.update()` 직접 호출.
6. 클록 복구가 clk_sys를 clk_ref로 강제 전환하거나 CLEAR로 되돌릴 때.

`update()`는 주파수 알림을 마친 뒤 클록 복구의 멈춤 판정을 부른다. 알림 리스너가 예외를 던져도 판정은 한다. 첫 `update()` 전에 소스의 동작 상태가 바뀌면 다시 계산하지 않고 판정만 한다.

첫 `update()` 전에 발진기 주파수를 바꾸면 값만 저장한다. 다시 계산하지 않고 알리지도 않는다.

- 이유: 리셋 레지스터로 계산하면 clk_sys가 clk_ref(ROSC)가 된다. 펌웨어가 클록을 설정하기 전에 125 MHz 기본값이 6.5 MHz로 바뀐다.
- 저장한 값은 첫 `update()`에서 반영된다.
- 발진기 주파수를 setter로 받는 이유: 첫 `update()` 뒤에는 값을 바꾼 뒤 `clocks.update()` 호출을 빠뜨려도 캐시가 발진기와 어긋나지 않는다.

첫 `update()`는 모든 클록을 그 시점의 레지스터 상태로 계산한다. 예: 펌웨어가 `CLK_PERI_CTRL`만 쓰면 clk_sys도 리셋 레지스터대로 clk_ref(ROSC)가 된다.

## 0 Hz 규칙

계산 결과가 0 Hz인 클록은 마지막 값을 유지한다. 알리지 않는다.

0 Hz가 되는 경우는 세 가지 의미로 나뉜다.

모델이 없다:

- GPIN0·GPIN1, clk_ref AUX 소스 중 PLL_USB가 아닌 것.
- 이 경우 마지막 값 유지는 모델이 없어서 쓰는 대체 동작이다.

클록 생성기가 멈췄다:

- `ENABLE`이 꺼지거나 `KILL`이 켜진 clk_peri·clk_adc·clk_rtc. 리셋 상태의 clk_adc도 `ENABLE`이 꺼져 있다.

소스가 꺼졌다:

- PWR.PD가 켜졌거나, PWR.VCOPD가 켜지고 BYPASS가 꺼진 PLL을 소스로 쓰는 클록. PLL 리셋 상태가 이 경우다. [클록 소스](15-clock-sources.md)가 PLL의 꺼짐을 정한다.
- BYPASS가 꺼지고 `FBDIV_INT`가 0인 PLL을 소스로 쓰는 클록.
- 이 경우 실물은 클록이 멈춘다. 에뮬레이터는 마지막 값을 유지한다. 클록 복구가 켜져 있고 이 소스가 clk_sys의 소스이면 clk_ref로 되돌린다([클록 복구](17-clock-resus.md)).

이유: 소비자가 주파수로 나눈다. 예: `Simulator`의 명령 주기 `1e9 / frequency('sys')`.

XOSC·ROSC는 멈춰도(`running=false`) `frequency`를 그대로 내므로 0 Hz가 아니다. `running`은 STABLE·FC0 판정, PLL의 출력 여부, 클록 복구의 멈춤 판정에 쓴다.

## 알림 순서

1. ref·sys·peri·adc·rtc를 모두 계산해 캐시에 확정한다.
2. 값이 바뀐 클록만 ref → sys → peri → adc → rtc 순서로 알린다.
3. 같은 클록의 리스너는 등록 순서로 부른다.

- 리스너 안에서 `frequency()`는 확정된 새 값을 돌려준다. 다른 클록도 같다. 예: sys 리스너가 읽은 peri는 새 값이다.
- 계산한 값이 캐시와 같으면 알리지 않는다.
- 리스너가 예외를 던져도 나머지 리스너를 부른다.
- 알림을 마친 뒤 첫 예외를 다시 던진다. 두 번째 이후 예외는 버린다.
- 이유: 캐시를 먼저 확정한다. 알림을 멈추면 남은 리스너가 이 변경을 다시 받지 못한다.

리스너가 클록 레지스터를 써서 `update()`가 다시 돌면(재진입):

- 안쪽 호출은 그 호출에서 바뀐 클록의 리스너를 모두 부른다. 지금 실행 중인 리스너도 다시 불린다.
- 바깥 호출은 클록마다 리스너를 부르기 전에 캐시를 확인한다. 캐시가 바깥 호출이 확정한 값과 다르면 그 클록의 남은 리스너를 부르지 않는다.
- 안쪽 호출의 `oldHz`는 바깥 호출이 확정한 값이다. 바깥 호출에서 아직 알림을 받지 못한 리스너도 이 값을 이전 값으로 받는다.
- 안쪽 호출이 값을 바깥 호출이 확정한 값으로 되돌리면 바깥 호출은 남은 리스너에 바깥 호출의 `(hz, oldHz)`를 계속 보낸다.
- 안쪽 호출의 리스너 예외는 레지스터를 쓴 리스너로 전파된다. 그 리스너가 예외를 잡지 않으면 남은 코드는 실행되지 않고, 바깥 호출이 이 예외를 다른 리스너 예외처럼 받는다.

## 구독

- 구독 목록은 클록마다 하나의 `Set`이다. 같은 함수를 같은 클록에 다시 등록해도 한 번만 불린다.
- `addClockListener(f)`와 `onChange('sys', f)`는 같은 목록을 쓴다.
- 해제 함수를 부르면 그 뒤로 알리지 않는다. 리스너가 등록돼 있었으면 `true`, 이미 없었으면 `false`를 돌려준다.
- 같은 함수를 두 번 등록해도 등록은 하나다. 먼저 부른 해제 함수가 `true`, 나중에 부른 해제 함수가 `false`를 돌려준다.
- 알림 도중 아직 부르지 않은 리스너를 해제하면, 그 알림에서도 부르지 않는다. `Set` 순회는 삭제한 원소를 방문하지 않는다.
- 알림 도중 같은 클록에 새로 등록한 리스너는 그 알림에서도 불린다. `Set` 순회는 추가한 원소를 방문한다.

## 소비자

| 소비자               | 방식                                                                                                                     | 클록 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---- |
| `RPPPB` SysTick      | `onChange`로 `SysTick.processorFrequency`를 바꾼다.                                                                      | sys  |
| `TickGenerator`      | `onChange`로 박자 주파수(clk_ref ÷ `TICK.CYCLES`)를 다시 계산한다. TIMER·watchdog·SysTick(CLKSOURCE=0)이 이 박자를 센다. | ref  |
| `RPPWM` 채널 타이머  | `onChange`로 채널마다 `Timer32.frequency`를 바꾼다.                                                                      | sys  |
| `RPUART`             | `onChange`로 받아, 분주기가 설정돼 있으면 보율을 다시 알린다.                                                            | peri |
| `Simulator`          | 명령마다 `frequency()`를 읽는다.                                                                                         | sys  |
| `RPSPI`              | 클록 계산 때 `frequency()`를 읽는다.                                                                                     | peri |
| `RPDMA` pacing timer | TREQ 예약 때 `frequency()`를 읽는다.                                                                                     | sys  |
| `RPADC` 변환         | 변환 완료와 다음 변환을 예약할 때 `frequency()`를 읽는다.                                                                | adc  |
| `RP2040RTC`          | `onChange`로 이미 센 틱을 이전 값으로 합친 뒤, 틱 길이((CLKDIV_M1+1) ÷ clk_rtc)와 RTC_ACTIVE 지연을 새 값으로 바꾼다.    | rtc  |

- 구독하는 소비자는 생성자에서 등록하고 해제하지 않는다. 주변장치와 `RPClocks`의 수명이 `RP2040`과 같다.
- `RPADC` 변환 시간 `sampleTime`은 96 clk_adc 주기다(데이터시트 §4.9.2.1). 48 MHz에서 2 µs다.
- `RPADC` 다중 변환 간격은 ceil(96 / `DIV` 주기) × `DIV` 주기 clk_adc 주기다. `DIV` 주기는 1 + INT + FRAC/256이다. 변환 중에 온 트리거를 무시하는 규칙(§4.9.2.2)에서 나온다.
  - 변환이 끝나는 96주기째에 온 트리거는 받는다고 가정한다. 데이터시트는 이 경계를 정하지 않고 "generally n will be >= 96"이라고만 쓴다. 하드웨어가 이 트리거를 무시하면 `DIV` 주기 48은 3 µs(48 MHz), 96은 192주기 간격이 된다.
  - FRAC의 INT+1·INT+2 교대는 평균 주기로 대신한다. `DIV` 주기가 96 이상이거나 FRAC이 0이면 하드웨어 평균과 같다. 96 미만이고 FRAC이 0이 아니면 간격이 하드웨어보다 최대 약 2배 길 수 있다. 예: INT 94·FRAC 255는 약 192주기, 하드웨어 모델은 약 96.4주기다.
- 읽는 소비자는 사용 시점의 값을 쓴다. 이미 예약한 DMA TREQ 알람과 ADC 변환 완료·다음 변환 알람은 클록이 바뀌어도 이전 간격을 유지한다. DMA 페이싱 타이머는 다음 조회에서 주기 길이가 달라졌으면 그 시각부터 위상을 새로 시작한다([DMA 페이싱](18-dma-pacing.md)).

## dormant

`core.dormant`는 chip dormant 상태(데이터시트 §2.11.3)다. `RPClocks`만 바꾸고, 다른 모듈은 읽기만 한다. WFI 대기(`core.waiting`)와 별개이며 인터럽트로 풀리지 않는다.

| 소비자                  | 동작                                                                            |
| ----------------------- | ------------------------------------------------------------------------------- |
| `RP2040.step()`         | dormant이면 명령을 실행하지 않는다.                                             |
| `Simulator.execute()`   | 실행 루프를 끝내고 `setTimeout(0)`으로만 기다린다. 가상 시계를 진행하지 않는다. |
| `GPIOPin.setInputValue` | 입력을 반영한 뒤 `checkDormantWake()`를 부른다.                                 |

- 진입: 발진기(`RPXOSC`·`RPROSC`)가 `DORMANT`에 쓴 뒤 `oscillatorDormantChanged()`를 부른다. `sysOscillator`(clk_sys 근원 발진기)가 dormant이면 `core.dormant`를 켠다. 진입 시점에 깨우기 조건이 이미 충족돼 있으면 바로 깬다.
- 근원 판정: clk_sys가 clk_ref이면 clk_ref의 근원(ROSC·XOSC·AUX의 PLL_USB)을 따른다. clk_sys가 AUX이면 AUXSRC를 따른다. PLL은 XOSC에서 나오므로 xosc로 본다. GPIN은 발진기가 없어 멈추지 않는다.
- 깨우기: IO_BANK0의 dormant_wake INTS가 하나라도 켜지면 dormant인 발진기를 모두 깨운다. INTE·INTF 쓰기와 입력 변화에서 `checkDormantWake()`를 부른다. IO_BANK0은 `registerDormantWakeSource()`로 판정 함수를 등록한다. INTS는 `GPIOPin.irqMasked(enable, force)`로 계산한다.
- 근원 변경: `CLK_REF_CTRL`·`CLK_SYS_CTRL`을 쓰면 `update()`보다 먼저 `oscillatorDormantChanged()`를 불러 정지 여부를 다시 판단한다.
- 가정: 데이터시트는 "DORMANT does not halt PLLs"라고 쓴다. 에뮬레이터는 PLL이 XOSC에서 나오므로 XOSC가 dormant이면 PLL 근원도 멈춘 것으로 본다. SDK는 PLL을 끈 뒤에 dormant에 들어가므로 준수 펌웨어에는 영향이 없다.
- `RP2040.reset()`은 발진기·PLL·CLOCKS를 리셋하고 `core.dormant`를 지운다. 주파수는 생성 직후 값(clk_sys 125 MHz 등)으로 돌아가고 바뀐 클록의 리스너를 부른다.
- 한계: 정지 중에는 DMA와 PIO도 진행하지 않는다. PIO는 가상 시계 알람으로 진행하므로 시계가 멈추면 같이 멈춘다([PIO 타이밍](04-pio-timing.md)).
