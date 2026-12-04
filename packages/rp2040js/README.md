# @cp949/rp2040js

JavaScript와 TypeScript에서 Raspberry Pi Pico(RP2040)를 에뮬레이션한다. Node.js에서 실행한다.

- Cortex-M0+ 코어 하나로 ARMv6-M 명령어를 실행한다. 두 번째 코어는 만들지 않는다.
- SIO, PIO, DMA, UART, SPI, I²C, ADC, PWM, 타이머, 워치독, RTC, USB 컨트롤러, 클록을 에뮬레이션한다.
- GDB 원격 프로토콜 서버와 USB CDC 호스트 연결을 제공한다.
- 부트 ROM 이미지와 펌웨어는 호출자가 공급한다.

## 설치

```sh
npm install @cp949/rp2040js
```

CommonJS `require`와 ESM `import`를 지원한다. 타입 선언이 패키지에 들어 있다. Node.js 버전 조건은 `package.json`의 `engines`를 따른다.

## 빠른 시작

플래시 시작 주소에 Thumb 명령 두 개를 두고 실행한다.

```js
import { Simulator } from '@cp949/rp2040js';

const simulator = new Simulator();
const { rp2040 } = simulator;

// movs r0, #42 (0x202a), bkpt #0 (0xbe00)을 리틀 엔디언으로 둔다.
rp2040.flash.set([0x2a, 0x20, 0x00, 0xbe]);

rp2040.core.PC = 0x10000000;
simulator.execute(); // BKPT가 실행을 멈춘다.
console.log('r0:', rp2040.core.registers[0]); // r0: 42
```

- `rp2040.flash`는 XIP 주소 `0x10000000`에서 읽는 바이트 배열이다. 펌웨어 이미지는 이 배열에 복사한다. 버스로 `0x10000000` 창에 쓰면(코어·DMA) flash는 바뀌지 않는다. GDB `M` 패킷의 flash 범위 쓰기는 버스를 거치지 않고 이 배열을 바꾼다. 하드웨어와 다른 디버거 전용 동작이다.
- 부트 ROM을 거쳐 시작하려면 `rp2040.loadBootrom()`으로 ROM 이미지를 넣는다. 패키지에는 ROM 이미지가 없다.
- `rp2040.loadBootrom()`과 `rp2040.reset()`은 `rp2040.flash`를 지우지 않는다. flash는 생성할 때 지운 상태(0xff)다.
- 같은 인스턴스에 다른 이미지를 넣을 때는 먼저 `rp2040.flash.fill(0xff)`로 지운다. 지우지 않으면 새 이미지가 덮지 않은 영역에 이전 이미지와 파일시스템 내용이 남는다.
- `rp2040.reset()`은 칩을 전원 인가 리셋(POR) 상태로 돌린다. 코어와 주변장치를 생성 직후 상태로 돌리고 주변장치가 예약한 시계 알람을 취소한다. 리셋 종류(RUN·watchdog)별 범위 차이는 모델링하지 않는다.
- 생성 직후 상태는 데이터시트 리셋값과 몇 군데 다르다. 클록 주파수는 pico-sdk 기본 설정 뒤 값(clk_sys 125 MHz 등)이다. TIMER와 RTC는 리셋 시점부터 다시 센다.
- RESETS `RESET`은 표 203 리셋값 0x1ffffff(모든 블록이 리셋 상태)에서 시작한다. 비트가 0에서 1로 바뀌면 그 블록을 리셋한다. 리셋 상태인 블록의 레지스터도 읽고 쓸 수 있다.
- 리셋은 SRAM, USB DPRAM, flash 데이터, VREG_AND_CHIP_RESET, 외부 입력(`setInputValue()`로 준 GPIO 구동, ADC 채널 값, 콜백)을 바꾸지 않는다.
- `rp2040.reset()`은 flash 칩의 WEL을 끈다. CS가 내려간 구간에서 받던 명령은 확정하지 않고 버린다.
- 부트 ROM을 리셋부터 실행하면 flash 앞 256바이트를 표준 SPI 읽기(`0x03`)로 SRAM5 끝 256바이트(`0x20041f00`)에 복사한다. CRC32가 맞으면 부트 2단계로 들어간다. 맞지 않으면 약 0.5초 동안 다시 시도한 뒤 USB 부팅으로 넘어간다(§2.8.1.3.1).
- QSPI SS를 외부에서 low로 구동하면(`rp2040.qspi[1].setInputValue(false)`) 부트 ROM은 BOOTSEL 버튼으로 보고 flash 부팅 없이 USB 부팅으로 넘어간다.
- 부트 2단계가 있는 펌웨어(pico-sdk, MicroPython 등)를 부트 ROM 없이 시작하려면 PC를 직접 쓰지 않고 `rp2040.bootFromFlash()`를 호출한다. 이 메서드는 부트 ROM이 하는 설정(RESETS에서 TIMER·IO_QSPI·PADS_QSPI 리셋 해제, IO_QSPI SS의 FUNCSEL 0, SSI `SER` 1)을 하고 PC를 `0x10000000`에 둔다. 이 설정이 없으면 flash가 SSI 명령을 받지 못해 부트 2단계가 멈춘다.
- 펌웨어가 SSI로 flash를 쓰고 지우면 `rp2040.flash`가 바로 바뀐다. 쓰기·지우기는 즉시 끝난다.
- UF2와 Intel HEX를 적재하는 기능은 패키지에 없다. 데모의 [`load-flash.ts`](https://github.com/cp949/rp2040js/blob/main/apps/demo/load-flash.ts)와 [`intelhex.ts`](https://github.com/cp949/rp2040js/blob/main/apps/demo/intelhex.ts)를 참고한다.

## 실행 루프

`simulator.execute()`는 명령을 최대 100만 개 실행한 뒤 `setTimeout`으로 이벤트 루프에 양보하고 이어서 실행한다. `simulator.stop()`이나 `BKPT`가 실행을 멈춘다.

- 명령 실행 시간은 clk_sys(`rp2040.clocks.frequency('sys')`) 기준으로 계산한다. 펌웨어가 클록을 바꾸면 다음 명령부터 새 주기를 쓴다.
- 코어가 정의되지 않은 명령이나 UDF를 실행하거나 버스 에러 접근(미매핑 주소, 비정렬 32·16비트, XIP_CTRL `CTRL.ERR_BADWRITE`가 1(리셋값)일 때의 XIP 미러 쓰기, `CTRL.EN`이 1(리셋값)이거나 `POWER_DOWN`이 1일 때의 XIP 캐시 SRAM `0x15000000` 접근)을 하면 HardFault 예외로 진입한다. HardFault·NMI 처리 중 다시 fault가 나면 코어가 lockup으로 멈추고 `Lockup:` 오류 로그를 남긴다. 시계와 주변장치는 다음 알람까지 계속 진행한다. 리셋만 lockup을 푼다. 자세한 규칙은 [HardFault와 lockup](https://github.com/cp949/rp2040js/blob/main/docs/design/05-hardfault.md)에 있다.
- NVIC pending은 래치다. 주변장치가 IRQ 라인을 올리면 pending이 되고, 라인이 내려가도 남는다. 예외 진입이나 `ICPR` 쓰기만 지우고, 처리 중이 아니고 라인이 아직 high인 IRQ는 `ICPR`로 지워지지 않는다. 처리기에서 돌아올 때 라인이 여전히 high이면 다시 pending이 된다.
- 시간은 `simulator.clock`의 가상 시계로 센다. 타이머와 주변장치 이벤트가 이 시계를 따른다.
- `simulator.realtime`이 꺼져 있고(기본) 코어가 WFI·WFE로 대기 중이거나 lockup이면 `execute()`는 다음 가상 시계 알람까지 시계를 건너뛴다. 알람이 없으면 시계를 진행하지 않고 `setTimeout`으로만 기다린다. 다음 입력이 코어를 풀면 이어서 실행한다.
  - WFI는 PRIMASK를 무시했을 때 활성 예외를 선점할 우선순위의 pending 예외가 있으면 풀린다. 진입할 때 이미 있으면 잠들지 않는다. IRQ 라인(GPIO 입력, `uart.feedByte()` 등), SysTick, ICSR·NVIC `ISPR` 쓰기와 pending IRQ를 enable하는 `ISER`, 우선순위 레지스터 쓰기가 해당한다. 비활성 IRQ는 대기를 풀지 않는다.
  - 대기를 푼 예외는 다음 명령 경계에서 받는다. PRIMASK=1이면 깨어나기만 하고 예외는 받지 않는다.
  - WFE는 이벤트 레지스터나 지금 선점할 수 있는 pending 예외로 풀린다. SCR.SEVONPEND가 켜져 있으면 비활성 IRQ를 포함해 새로 pending된 예외가 이벤트를 세운다. SCR의 SLEEPDEEP·SLEEPONEXIT는 저장만 한다.
  - `rp2040.core.reset()`은 대기와 lockup을 푼다. VTOR을 0으로 돌려 0번지 벡터 테이블에서 SP·PC를 읽는다. NVIC enable·우선순위, SHPR2·SHPR3, ICSR·`ISPR`로 세운 pending을 지우고 SysTick을 멈춘다. 주변장치가 high로 유지하는 IRQ 라인은 다시 pending이 된다.
  - 부트 ROM 없이 시작했다면 `core.reset()` 뒤 `bootFromFlash()`와 SP를 다시 설정한다. 빈 0번지 벡터 테이블에서는 SP·PC가 0이다.
  - `core.reset()`은 LR을 0xffffffff로 둔다. `bootFromFlash()`는 bootrom처럼 LR을 0으로 두어 부트 2단계가 flash 벡터 테이블로 넘어가게 한다.
- 칩에는 코어가 둘 있다. `rp2040.cores`는 `[core0, core1]`이고 `rp2040.core`는 `cores[0]`이다.
  - core1은 `loadBootrom()`으로 bootrom을 실었을 때만 실행한다. 리셋 뒤 bootrom에서 잠들어 있다가 pico_multicore 같은 펌웨어의 FIFO 기동 절차로 시작한다. bootrom 없이 시작한 칩이나 PSM `FRCE_OFF.PROC1`로 끈 core1은 실행하지 않는다. `rp2040.core1Held`가 이 상태를 돌려준다. `FRCE_OFF.PROC1`을 풀면 core1을 리셋한다.
  - `execute()`는 가상 시각이 덜 앞선 코어부터 명령 하나씩 번갈아 실행한다. core1이 잠들어 있거나 꺼져 있으면 시간 진행은 단일 코어 때와 같다.
  - `rp2040.currentCore`는 지금 명령을 실행하는 코어다. SIO의 `CPUID`, 코어별 나눗셈기·보간기·FIFO, NVIC·SysTick(PPB)이 이 값으로 고른다. 명령 밖의 접근(주변장치 알람 콜백, 호스트 코드의 `rp2040.readUint32`)은 core0으로 본다. GDB 메모리 접근은 GDB에서 고른 스레드의 코어로 본다. 코어 명령이 동기로 부른 콜백(`uart.onByte`, GPIO 리스너, `onBreak`)은 그 명령을 실행한 코어로 본다. `rp2040.ppb`는 core0의 PPB다.
  - `rp2040.step(core)`는 `core`(기본값 core0)가 명령 하나를 실행할 때까지 돌고, 그 사이 다른 코어의 차례가 오면 그 코어도 실행한다. `rp2040.stepAlone(core)`는 `core`만 명령 하나를 실행한다. 둘 다 시계는 진행하지 않고, 리셋으로 잡혀 있는 core1은 실행하지 않는다.
  - 어느 코어가 `BKPT`를 실행해도 `onBreak`를 부른다.
- 펌웨어가 clk_sys의 근원 발진기(XOSC·ROSC)를 dormant로 만들면 `execute()`는 명령을 실행하지 않고 가상 시계도 진행하지 않는다. `setTimeout`으로만 기다린다. GPIO 입력(`rp2040.gpio[n].setInputValue()`)이 IO_BANK0 dormant_wake 조건을 채우면 깨어나 이어서 실행한다. RTC 알람으로 dormant에서 깨우는 경로는 지원하지 않는다.
- `simulator.realtime = true`이면 가상 시계가 실제 경과 시간(`simulator.wallClock()`, 기본 `performance.now()`)을 앞서지 않는다. 사람이 보는 화면에서 펌웨어의 `sleep`과 깜박임을 실물 빠르기로 보일 때 쓴다.
  - 코어가 잠든 동안에는 다음 알람이 더 뒤이거나 알람이 없어도 실제 경과 시각까지만 시계를 진행한다. 명령을 실행할 때는 실제 시각을 한 명령 넘게 앞서지 않는다.
  - 실제 시각보다 `simulator.realtimeMaxLagNanos`(기본 50 ms) 넘게 뒤처지면 넘은 시간을 버린다. 실행 타이머가 늦게 돌거나 계산이 실제보다 느려도 뒤의 `sleep`이 짧아지지 않는다. 상한 안의 밀림은 따라잡는다.
  - 실제보다 느리게 도는 계산은 빨라지지 않는다.
  - 기준점은 `realtime`을 켜는 순간과, `stop()` 뒤 다시 `execute()`하는 순간이다. 멈춘 동안의 실제 시간은 따라잡지 않는다.

## 주변장치 연결

| 대상      | API                                                                                       |
| --------- | ----------------------------------------------------------------------------------------- |
| UART 출력 | `rp2040.uart[0].onByte = (value) => { ... }`                                              |
| GPIO      | `rp2040.gpio[n]`의 `addListener`, `setInputValue`                                         |
| GPIO 읽기 | `rp2040.sio.addGpioInReadListener((register) => { ... })`                                 |
| USB CDC   | `new USBCDC(rp2040.usbCtrl)`의 `onSerialData`, `sendSerialByte`                           |
| PIO       | `rp2040.pio[0]`, `rp2040.pio[1]`                                                          |
| 클록      | `rp2040.clocks.frequency('sys')`, `rp2040.clocks.onChange('sys', (hz, oldHz) => { ... })` |
| 리셋 원인 | `rp2040.vregAndChipReset.chipReset('power-on' \| 'run' \| 'debug-port')`                  |
| watchdog  | `rp2040.watchdog.onWatchdogTrigger = () => { ... }`                                       |

- `rp2040.sio.addGpioInReadListener()`는 SIO `GPIO_IN`·`GPIO_HI_IN`을 읽을 때마다 읽은 레지스터 이름(`'GPIO_IN'`·`'GPIO_HI_IN'`)으로 콜백을 부르고, 해제 함수를 돌려준다. 핀은 구분하지 않는다. 코어 명령, DMA, 호스트의 `rp2040.readUint32`, GDB의 읽기를 구분하지 않는다. 읽은 코어는 `rp2040.currentCore.index`, 시각은 `rp2040.clock.nanos`다. 콜백은 읽은 명령이 시작한 시각에 불리고, 값은 콜백의 영향을 받지 않는다.
- `rp2040.gpio[n].ctrl`, `padValue`, `irqStatus`, `irqEnableMask`, `irqForceMask`는 읽기 전용이다. pad와 CTRL은 펌웨어가 레지스터로 쓰고, 호스트 코드는 `writePad`, `writeCtrl`, `writeIrqEnable`, `writeIrqForce`로 쓴다.
- `onByte`는 펌웨어가 UARTDR에 쓴 문자의 프레임 전송이 끝나는 시점(IBRD·FBRD·LCR_H 기준 가상 시간)에 호출한다. IBRD가 0이면 쓰는 즉시 호출한다. 호스트가 `uart.feedByte(value)`로 보낸 문자는 UARTEN과 RXE가 켜져 있을 때만 받고, RX FIFO(32칸, FEN=0이면 1칸)가 가득 차면 버리고 오버런을 표시한다.
- 펌웨어가 클록 레지스터를 쓰기 전 clk_sys·clk_peri는 125 MHz, clk_adc는 48 MHz다. 리셋 값이 아니라 pico-sdk 기본 설정 뒤의 값이다.
- 재계산을 일으키는 첫 CLOCKS·PLL·ROSC `DIV` 레지스터 쓰기나 `clocks.update()` 호출이 모든 클록을 그 시점 레지스터로 다시 계산한다. 재계산을 일으키는 레지스터 목록은 [클록 트리 설계 문서](https://github.com/cp949/rp2040js/blob/main/docs/design/01-clock-tree.md)의 "재계산 시점"에 있다.
- clk_usb·clk_rtc는 계산하지 않는다.
- XOSC·ROSC·PLL은 클록 소스로 동작한다. 규칙은 [클록 소스 설계 문서](https://github.com/cp949/rp2040js/blob/main/docs/design/15-clock-sources.md)에 있다.
  - PLL은 `PWR.PD`가 1이거나 `PWR.VCOPD`가 1이고 `CS.BYPASS`가 0이면 꺼진다. 이때 `CS.LOCK`은 0이고 `pllSys.frequency`·`pllUsb.frequency`는 0이다. `BYPASS=1`이면 `VCOPD=1`이어도 기준 클록을 내고 `LOCK`은 0이다(데이터시트가 정하지 않아 둔 가정). 리셋 직후 PLL은 꺼져 있다. `PWR`을 0으로 쓰면 지연 없이 `LOCK`이 1이 된다.
  - XOSC의 `STABLE`과 PLL의 `LOCK`은 지연 없이 바뀐다. 시작 지연은 모델링하지 않는다.
  - 소스가 0 Hz이거나 XOSC·ROSC가 멈춰도 클록은 마지막 주파수를 유지한다. 실물은 클록이 멈춘다.
  - `rp2040.roscFreq`는 ROSC `DIV`가 리셋값(div=16)일 때의 주파수다. `DIV`를 바꾸면 ROSC 출력과 clk_ref가 따라간다.
  - ROSC `RANDOMBIT`은 고정 시드의 의사난수 비트열이다. 칩 리셋이 시드로 되돌린다.
- CLOCKS의 주파수 카운터 FC0는 `FC0_SRC`를 쓰면 즉시 측정을 끝낸다. 지원하는 소스는 `pll_sys`·`pll_usb`·`rosc`·`xosc`·`clk_ref`·`clk_sys`·`clk_peri`·`clk_adc`다.
  - 결과는 주파수를 kHz로 내림한 값이다. `FRAC`은 0이다.
  - 꺼진 PLL·XOSC·ROSC와 지원하지 않는 소스(`NULL`, `rosc_ph`, GPIN, `clk_usb`, `clk_rtc`)는 `DIED`·`FAIL`·`DONE`으로 끝난다.
  - `FC0_REF_KHZ`·`FC0_DELAY`·`FC0_INTERVAL`은 저장만 한다.
- CLOCKS의 클록 복구(RESUS)는 `CLK_SYS_RESUS_CTRL`의 ENABLE이 켜진 채 clk_sys의 소스(PLL·ROSC·XOSC)가 멈추면 TIMEOUT × clk_ref 주기 뒤에 clk_sys를 clk_ref로 되돌린다. 규칙은 [클록 복구 설계 문서](https://github.com/cp949/rp2040js/blob/main/docs/design/17-clock-resus.md)에 있다.
  - 되돌린 동안 `CLK_SYS_CTRL`은 쓴 값 그대로 읽히고 `CLK_SYS_SELECTED`는 1이다. `CLK_SYS_RESUS_STATUS`(`RESUSSED`)는 `CLEAR`로 지운다. `FRCE`는 멈춤 없이 바로 되돌린다.
  - clk_ref의 소스도 멈췄거나 clk_sys가 이미 clk_ref이거나 chip dormant 중이거나 소스가 GPIN이면 되돌리지 않는다. 멈춤은 소스의 동작 상태로 판정한다. PLL은 기준 XOSC가 멈추면 같이 멈춘 것으로 본다.
  - CLOCKS 인터럽트(`INTR`·`INTE`·`INTF`·`INTS`)는 `RESUSSED`를 따르고 IRQ 17을 올린다.
  - `CLK_WAKE_EN0/1`·`CLK_SLEEP_EN0/1`은 저장만 한다. 클록을 게이팅하지 않는다. `CLK_ENABLED0/1`은 `CLK_WAKE_EN0/1` 값을 읽는다.
- TIMER, watchdog 카운터, `CLKSOURCE=0`인 SysTick은 WATCHDOG `TICK`의 박자를 센다. 박자 주파수는 clk_ref ÷ `TICK.CYCLES`다.
  - `CYCLES`가 0이면 1 µs로 본다. 리셋 직후 값이다.
  - clk_ref가 ROSC(6.5 MHz)인 동안 `CYCLES`=12이면 박자는 약 541.7 kHz라 1 µs보다 느리다.
  - `TICK.ENABLE`=0이면 이 카운터들이 선다. `TICK.COUNT`는 0으로 읽힌다.
  - 박자 주파수와 정수 박자 수는 `rp2040.tickGenerator`의 `frequency`·`ticks`로 읽는다.
- watchdog이 만료하거나 펌웨어가 `CTRL.TRIGGER`를 쓰면 `onWatchdogTrigger`를 부른다. 기본 처리기는 `rp2040.reset()`이다. 리셋 범위는 `reset()`과 같고 PSM·RESETS의 WDSEL 선택은 따르지 않는다. 기본 처리기는 watchdog의 SCRATCH·REASON을 리셋 뒤에 되살린다. `reset()`을 직접 부르면 둘도 지운다.
- 생성 직후 CHIP_RESET은 전원 인가 리셋(`HAD_POR`)을 읽는다. `chipReset()`은 원인에 맞는 `HAD_*` 필드 하나를 세우고 VREG·BOD를 리셋값으로 되돌린다. 코어와 다른 주변장치는 리셋하지 않는다. `debug-port`는 `PSM_RESTART_FLAG`도 세우고 `power-on`·`run`은 지운다. 이 비트가 서 있으면 부트 ROM은 flash 부팅 대신 safe mode에 머문다.
- `setInputValue(true | false)`는 외부 회로가 핀을 구동하는 값이다. `setInputValue(null)`은 구동을 풀어서 핀이 외부에서 구동되지 않는 상태가 된다. 핀이 읽는 값은 외부 구동, 핀 자신의 출력(OE가 켜졌고 pad OD가 꺼진 경우), pad의 pull-up·pull-down 순서로 정한다. PUE와 PDE가 모두 켜졌거나 pull이 없으면 직전 값을 유지한다.

공개 API 전체는 [`src/index.ts`](https://github.com/cp949/rp2040js/blob/main/packages/rp2040js/src/index.ts)에 있다.

## GDB 서버

`@cp949/rp2040js/gdb-tcp-server` 진입점이 TCP GDB 서버를 제공한다.

```js
import { Simulator } from '@cp949/rp2040js';
import { GDBTCPServer } from '@cp949/rp2040js/gdb-tcp-server';

const simulator = new Simulator();
// 부트 ROM과 플래시 이미지를 넣은 뒤 실행한다.
const gdbServer = new GDBTCPServer(simulator, 3333);
```

GDB 서버는 두 코어를 스레드로 보인다. core0이 스레드 1, core1이 스레드 2다. GDB의 `info threads`로 두 코어를 보고 `thread 2`로 core1의 레지스터와 메모리를 본다. 중단점에서 정지하면 BKPT를 실행한 코어의 스레드로 정지한다. GDB가 중단점을 건너뛰려고 한 스레드만 단계 실행하면 다른 코어는 멈춰 있다. 다른 스레드도 계속하라는 단계 실행에서는 다른 코어도 함께 진행한다. 한 스레드만 계속 실행하는 요청(`set scheduler-locking on`의 continue)은 그 코어만 실행하고 다른 코어는 멈춰 둔다.

## rp2040js에서 옮겨 오기

이 패키지는 [`rp2040js`](https://www.npmjs.com/package/rp2040js) 1.4.3의 포크다. 공개 API와 진입점은 같다. 설치 이름과 import 경로를 바꾼다.

```sh
npm uninstall rp2040js
npm install @cp949/rp2040js
```

```js
import { Simulator } from '@cp949/rp2040js';
import { GDBTCPServer } from '@cp949/rp2040js/gdb-tcp-server';
```

부트 ROM 없이 `rp2040.core.PC = 0x10000000`으로 부트 2단계가 있는 펌웨어를 시작하던 코드는 `rp2040.bootFromFlash()`로 바꾼다. 리셋 상태에서는 flash가 SSI 명령을 받지 못해 부트 2단계가 멈춘다.

watchdog 만료의 기본 처리기가 경고 로그 대신 `rp2040.reset()`을 부른다. 만료 뒤에도 칩을 그대로 두려면 `rp2040.watchdog.onWatchdogTrigger`를 바꾼다.

`reset()`과 `loadBootrom()`은 모든 주변장치를 리셋한다. 이전에는 코어·PWM·UART 밖의 주변장치 상태가 남았다.

`loadBootrom()`이나 `reset()`이 flash를 지운다고 보고 같은 인스턴스에 이미지를 다시 넣던 코드는 이미지를 넣기 전에 `rp2040.flash.fill(0xff)`를 부른다.

레지스터·메모리·실행 시간 동작이 데이터시트 기준으로 바뀌었다. 바뀐 동작과 확인 범위는 [하드웨어 정확도 검토](https://github.com/cp949/rp2040js/blob/main/docs/rp2040-hardware-audit.md)에 있다.

## 라이선스

MIT. [LICENSE](https://github.com/cp949/rp2040js/blob/main/LICENSE)를 따른다.

## 원본 프로젝트

- [wokwi/rp2040js](https://github.com/wokwi/rp2040js)
- [npm `rp2040js`](https://www.npmjs.com/package/rp2040js)
