# 클록 소스

클록 트리에 주파수를 내는 XOSC, ROSC, PLL의 공통 인터페이스와 규칙이다. 구현은 `packages/rp2040js/src/clock-source.ts`의 `ClockSource`와 `peripherals/xosc.ts`·`rosc.ts`·`pll.ts`다. 근거는 데이터시트 §2.15.4·§2.15.6.2(주파수 카운터), §2.16.2·§2.16.3(XOSC), §2.17.4·§2.17.5(ROSC 분주기·난수), §2.18.3(PLL), 표 240~247, 표 270, 표 273, 표 276·277이다. 클록 계산은 [클록 트리](01-clock-tree.md)가 맡는다.

## 구성

| 역할                                                  | 담당                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 소스 상태(`running`, `frequency`, `onChange`) 제공    | `RPXOSC`, `RPROSC`, `RPPLL`이 각자 `ClockSource`를 구현한다. PLL_SYS·PLL_USB는 같은 `RPPLL`이다.       |
| 소스를 보고 clk_ref·clk_sys·clk_peri·clk_adc를 계산   | `RPClocks`. `source(name)`으로 소스 객체를 찾는다.                                                     |
| 소스 변경 구독                                        | `RPClocks`. XOSC·ROSC는 `registerSource()`로, PLL은 생성자에서 구독한다.                               |
| 소스와 클록 주파수를 재는 주파수 카운터 FC0           | `ClockFrequencyCounter`. 레지스터는 CLOCKS 블록의 0x80~0x9c이고 `RPClocks`가 이 범위만 넘긴다.         |
| clk_sys 소스가 멈췄을 때 clk_ref로 되돌리는 클록 복구 | `ClockResus`. 멈춤 판정은 소스의 `running`을 읽는 `RPClocks`가 맡는다([클록 복구](17-clock-resus.md)). |

중앙 모듈은 없다. 소스마다 자기 상태를 직접 낸다. `ClockSourceNotifier`는 구독자 목록만 가진 작은 도우미다.

## 인터페이스

| 멤버                 | 의미                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `running`            | 지금 동작 중인가. 판정은 소스마다 다르다.                                                                                  |
| `frequency`          | 출력 주파수(Hz). 0은 이 소스가 주파수를 내지 않는다는 뜻이다.                                                              |
| `onChange(listener)` | `running`이나 `frequency`가 바뀔 때 부른다. 해제 함수를 돌려준다. 칩 리셋 중에는 부르지 않는다. PLL은 예외다(아래 PLL 절). |

- `ClockSource`는 공개 진입점에서 내보내지 않는다.
- 리스너는 등록 순서로 불린다. 리스너가 예외를 던져도 나머지 리스너를 부르고, 마친 뒤 첫 예외를 다시 던진다. [클록 트리](01-clock-tree.md)의 구독 규칙과 같다.
- `running`은 STABLE·FC0 판정, PLL의 출력 여부, 클록 복구의 멈춤 판정에 쓴다. PLL의 LOCK은 `running`이 아니라 VCO 동작(PD=0, VCOPD=0)을 따른다. 클록 트리의 주파수 계산은 `frequency`만 읽는다.

## 소스별 규칙

### XOSC

- `running`: ENABLE 상태이고, STABLE이고, dormant가 아니다.
- `frequency`: `running`과 관계없이 `RP2040.xoscFreq`다. 기본값은 12 MHz다.
- 리셋 직후는 꺼져 있다. CTRL에 ENABLE을 쓰면 지연 없이 STABLE이 된다.
- `onChange`는 `running`이 바뀔 때와 `xoscFreq`가 바뀔 때 부른다.

### ROSC

- `running`: XOSC와 같다. 리셋 직후는 켜져 있다.
- `frequency`: `running`과 관계없이 `roscFreq × 16 ÷ 실효 분주비`다.
- 실효 분주비는 DIV의 [11:0]에서 정한다(표 270). `DIV = 0xaa0 + div`일 때 `div=0`은 32, 1~31은 그대로, 그 밖의 값은 31이다. 리셋값은 div=16(0xab0)이라 기본 6.5 MHz는 그대로다.
- `RP2040.roscFreq`는 DIV가 리셋값(div=16)일 때의 주파수다. DIV를 바꿔도 `roscFreq`는 변하지 않는다. 실효값은 소스의 `frequency`로 읽는다.
- DIV를 쓰면 `clocks.update()`를 불러 clk_ref를 다시 계산한다. `TickGenerator`는 `onChange('ref')`로 새 박자 주파수를 받는다. 첫 CLOCKS 쓰기 전에도 같다.
- RANDOMBIT(0x1c)은 bit 0에 의사난수 비트를 낸다. 읽을 때마다 xorshift32가 한 걸음 진행한다. 고정 시드에서 시작하고 칩 리셋이 시드로 되돌린다. 첫 읽기는 표 273의 리셋값 1이다. 쓰기는 무시한다. 별칭(SET·CLR·XOR) 쓰기는 순서를 진행하지 않는다.
- COUNT(표 274)는 ROSC 주파수로 0까지 세고 멈춘다. 0이 아닌 값을 쓰면 시작하고 0을 쓰면 멈춘다. ROSC가 켜져 있고 안정적이며 dormant가 아닌 동안만 센다. 주파수나 상태가 바뀌면 그 전 구간은 이전 주파수로 센다. 8비트이고 읽을 때 남은 값을 올림한다.
- PHASE는 저장만 한다(리셋값 0x8, 쓸 수 있는 비트 [11:0]). 위상 이동 출력이 없다.
- 구현하지 않는 것: PASSWD가 FREQA·FREQB 구동 세기에 주는 주파수 효과, DIV_RUNNING.

### PLL

- `running`: PWR.PD(bit 0)가 0이고, PWR.VCOPD(bit 5)가 0이거나 CS.BYPASS(bit 8)가 1이다. 출력이 나오는지를 뜻한다.
- `running`이 거짓이면 `frequency`는 0이다. 참이면 BYPASS=1일 때 기준 클록(`xoscFreq ÷ REFDIV`)이고 아니면 분주 레지스터로 계산한 값이다.
- CS.LOCK은 PD=0이고 VCOPD=0일 때 즉시 1이다. 그 밖에는 0이다.

| PD  | VCOPD    | BYPASS   | `running` | `frequency`  | LOCK |
| --- | -------- | -------- | --------- | ------------ | ---- |
| 0   | 0        | 0        | 참        | 분주 계산 값 | 1    |
| 0   | 0        | 1        | 참        | 기준 클록    | 1    |
| 0   | 1        | 1        | 참        | 기준 클록    | 0    |
| 0   | 1        | 0        | 거짓      | 0            | 0    |
| 1   | 0 또는 1 | 0 또는 1 | 거짓      | 0            | 0    |

- 리셋값 PWR은 0x2d(꺼짐)라 리셋 직후 LOCK은 0이다(표 276·277).
- 기준 주파수는 `RP2040.xoscFreq`다. XOSC가 꺼져 있어도 `xoscFreq`로 계산한다.
- CS·PWR·FBDIV_INT·PRIM 쓰기는 값이 그대로여도 `onChange`를 부르고, `RPClocks`가 다시 계산한다.
- `xoscFreq`가 바뀌면 PLL의 `frequency`도 바뀌지만 PLL의 `onChange`는 불리지 않는다. `RPClocks`는 XOSC의 `onChange`로 다시 계산하므로 클록은 따라간다.
- FBDIV 범위(16~320), VCO 범위(750~1600 MHz), REFDIV=0은 검사하지 않는다.

## 클록 트리와 소스

- `RPClocks`는 소스 객체의 `frequency`로 주파수를 계산한다. 소스가 0 Hz를 내면 [클록 트리](01-clock-tree.md)의 0 Hz 규칙대로 클록은 마지막 값을 유지한다.
- XOSC·ROSC가 멈춰도(`running=false`) `frequency`는 그대로라 클록은 바뀌지 않는다. 소스를 켜지 않고 `CLK_REF_CTRL.SRC`를 XOSC로 쓰는 코드와 테스트가 계속 같은 주파수를 얻는다.
- PLL이 꺼지면 `frequency`가 0이라 PLL을 소스로 쓰는 클록은 마지막 값을 유지한다.
- PLL 블록만 리셋하면 클록을 다시 계산하지 않는다. 리셋한 PLL은 꺼져 있어 0 Hz라 마지막 값이 유지된다. 순서는 [리셋 순서표](08-reset-sequence.md)에 있다.
- 소비자(UART, TIMER, 박자 생성기)가 받는 주파수와 `SELECTED`는 소스 인터페이스를 도입하기 전과 같다.

## 주파수 카운터 FC0

CLOCKS 블록의 FC0 레지스터(0x80~0x9c)는 표 240~247의 필드 폭과 리셋값을 따른다.

| 레지스터     | 오프셋 | 필드                 | 리셋값    |
| ------------ | ------ | -------------------- | --------- |
| FC0_REF_KHZ  | 0x80   | [19:0]               | 0         |
| FC0_MIN_KHZ  | 0x84   | [24:0]               | 0         |
| FC0_MAX_KHZ  | 0x88   | [24:0]               | 0x1ffffff |
| FC0_DELAY    | 0x8c   | [2:0]                | 1         |
| FC0_INTERVAL | 0x90   | [3:0]                | 8         |
| FC0_SRC      | 0x94   | [7:0]                | 0         |
| FC0_STATUS   | 0x98   | RO                   | 0         |
| FC0_RESULT   | 0x9c   | KHZ[29:5], FRAC[4:0] | 0         |

- `ClockFrequencyCounter`는 소스 조회(`source`)와 클록 주파수 조회(`frequency`)만 주입받는다. `RP2040`과 `RPClocks`를 가져오지 않는다.
- FC0_SRC 쓰기가 측정을 시작하고 즉시 끝낸다. DONE=1, RUNNING=0, WAITING=0이다. 가상 시계로 측정 구간을 흉내 내지 않는다.
- FC0_STATUS 비트: PASS[0], DONE[4], RUNNING[8], WAITING[12], FAIL[16], SLOW[20], FAST[24], DIED[28].

측정 값:

| FC0_SRC         | 재는 대상                                |
| --------------- | ---------------------------------------- |
| 1 pll_sys       | PLL_SYS 소스. `running`이면 `frequency`. |
| 2 pll_usb       | PLL_USB 소스. 같은 규칙.                 |
| 3 rosc          | ROSC 소스. DIV를 반영한 `frequency`.     |
| 5 xosc          | XOSC 소스. 같은 규칙.                    |
| 8 clk_ref       | `clocks.frequency('ref')`                |
| 9 clk_sys       | `clocks.frequency('sys')`                |
| 10 clk_peri     | `clocks.frequency('peri')`               |
| 12 clk_adc      | `clocks.frequency('adc')`                |
| 13 clk_rtc      | `clocks.frequency('rtc')`                |
| 그 밖의 모든 값 | 재지 않는다. DIED·FAIL·DONE으로 끝난다.  |

- RESULT.KHZ는 주파수를 kHz로 내림한 값이다. FRAC은 0이다.
- 소스(1·2·3·5)가 멈췄으면(`running=false`) DIED·FAIL·DONE으로 끝나고 RESULT는 0이다.
- 클록(8·9·10·12·13)은 멈춤이 없다. 클록 트리가 마지막 값을 유지하므로 그 값을 잰다.
- 지원하지 않는 값은 0 NULL, 4 rosc_ph, 6·7 GPIN, 11 clk_usb, 14 이상이다.
- 판정: `FC0_MIN_KHZ ≤ kHz ≤ FC0_MAX_KHZ`이면 PASS다. kHz가 MAX보다 크면 FAST, MIN보다 작으면 SLOW다. DIED·FAST·SLOW 중 하나라도 서면 FAIL이다. 판정 결과는 DONE과 함께 선다.
- pico-sdk `frequency_count_khz()`는 RUNNING이 0이기를 기다리고, 레지스터를 설정하고 `FC0_SRC`를 쓴 뒤, DONE을 기다려 `RESULT >> 5`를 읽는다. 에뮬레이터에서 이 순서가 끝까지 돈다.
- FC0_REF_KHZ·FC0_DELAY·FC0_INTERVAL은 저장만 하고 결과에 영향이 없다.
- 칩 리셋은 FC0 레지스터와 결과를 리셋값으로 되돌린다.

## 가정과 한계

데이터시트 원문과 대조한 것: 표 240~247(FC0), 표 270(DIV), 표 273(RANDOMBIT), 표 276·277(PLL CS·PWR).
데이터시트 원문과 대조하지 못한 것은 아래 가정이다.

- XOSC·PLL의 STABLE·LOCK은 지연 없이 즉시 바뀐다. §2.16.2·§2.16.3의 STARTUP 지연과 PLL의 LOCK 대기 시간은 모델링하지 않는다.
- BYPASS=1이고 VCOPD=1이며 PD=0인 PLL은 기준 클록을 낸다. 표 277이 VCOPD·POSTDIVPD를 "PLL 출력이 필요 없거나 bypass=1일 때" 올린다고 쓰고, BYPASS가 VCO 대신 기준 클록을 출력으로 낸다는 서술에 근거한다. 이 조합의 CS.LOCK은 표 277이 정하지 않아 0으로 둔 가정이다(VCO가 꺼져 있다). PD=1이면 BYPASS와 관계없이 꺼진 것으로 본다. POSTDIVPD와 DSMPD는 주파수와 LOCK에 영향이 없다.
- FBDIV 범위, VCO 범위, REFDIV=0일 때의 LOCK 동작을 데이터시트가 정하지 않아 검사하지 않는다.
- FC0 결과의 FRAC 단위를 데이터시트가 정하지 않아 0으로 둔다.
- FC0_SRC=0(NULL)을 DIED로 처리한다. 표 245는 NULL의 결과를 정하지 않는다.
- FC0 측정은 즉시 끝난다. `REF_KHZ`·`DELAY`·`INTERVAL`에 따른 실제 측정 시간과 정밀도는 모델링하지 않는다.
- 멈춘 XOSC·ROSC를 clk_ref나 clk_sys의 근원으로 골라도 클록 주파수는 마지막 값을 유지한다. 실물에서는 클록이 멈춘다. FC0 clk_* 측정도 마지막 값을 낸다. 클록 복구가 켜져 있으면 멈춘 clk_sys 소스를 감지해 clk_ref로 되돌린다([클록 복구](17-clock-resus.md)).
- ROSC RANDOMBIT은 발진기 출력을 읽는 실물과 달리 의사난수다. 비트열의 통계적 품질은 검증하지 않았다.
- 클록 복구(RESUS)와 CLOCKS 인터럽트는 [클록 복구](17-clock-resus.md)가 정한다. PLL은 기준인 XOSC가 멈추면 같이 멈춘 것으로 보는 판정을 그 문서가 쓴다. `RPPLL.running`은 바뀌지 않는다.

## 검증

- `packages/rp2040js/src/peripherals/pll.spec.ts`가 PWR·LOCK·주파수·`onChange`와 꺼진 PLL에서 clk_sys가 마지막 값을 유지하는지 확인한다.
- `packages/rp2040js/src/peripherals/xosc.spec.ts`와 `rosc.spec.ts`가 `running`·`frequency`·`onChange`를 확인한다. `rosc.spec.ts`는 DIV 주파수, clk_ref 추종, RANDOMBIT도 확인한다.
- `packages/rp2040js/src/peripherals/clocks-fc0.spec.ts`가 FC0 레지스터, 소스별 측정, DIED, PASS·SLOW·FAST 경계, pico-sdk 호출 순서를 확인한다.
- `packages/rp2040js/src/clock-frequency-counter.spec.ts`가 칩 없이 가짜 소스·가짜 주파수 조회로 SRC 번호와 조회 함수의 대응, 지원하지 않는 SRC의 DIED, SRC 8비트 폭, 주소 범위를 확인한다. 레지스터 폭과 PASS·SLOW·FAST 판정은 위 `clocks-fc0.spec.ts`가 맡는다.
- MicroPython `os.urandom`이 서로 다른 바이트를 내는지는 [외부 펌웨어 호환성](../firmware-compatibility.md)에 있다.
