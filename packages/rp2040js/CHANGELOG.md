# @cp949/rp2040js

## 2.2.0

### Minor Changes

- e7b9cd0: SIO `GPIO_IN`·`GPIO_HI_IN` 읽기 알림을 더한다.

  - 공개 멤버를 더했다.
    - `RPSIO.addGpioInReadListener(callback)`: 두 레지스터를 읽을 때마다 읽은 레지스터 이름으로 `callback`을 부르고 해제 함수를 돌려준다.
    - `SIOGpioInReadListener`: 콜백 타입
  - 읽은 값과 리스너가 없을 때의 읽기 경로는 그대로다.

## 2.1.0

### Minor Changes

- a1a4d92: 클록 트리에 clk_rtc를 추가한다.

  - 기능 추가: `ClockName`에 `'rtc'`가 생긴다. `clocks.frequency('rtc')`·`onChange('rtc', ...)`로 읽고, `CLK_RTC_CTRL`·`CLK_RTC_DIV`(INT[31:8]·FRAC[7:0])를 쓰면 다시 계산한다. FC0_SRC 13(clk_rtc)을 잰다.
  - 기본값은 46875 Hz다. pico-sdk `clocks_init()`가 clk_rtc를 PLL_USB 48 MHz ÷ 1024로 맞추는 값이다.
  - 동작 변경: 이전에는 `CLK_RTC_CTRL`·`CLK_RTC_DIV`를 저장만 하고 주파수를 계산하지 않았다. FC0_SRC 13은 DIED였다.

- acb166b: PIO의 EXECCTRL.OUT_STICKY·INLINE_OUT_EN·OUT_EN_SEL을 구현한다.

  - 추가: OUT_STICKY(비트 17)를 켠 상태 머신은 가장 최근의 OUT/SET 쓰기를 계속 내보낸다(표 391). 핀 값은 번호가 높은 상태 머신의 쓰기가 우선한다(§3.5.6.1). `DBG_PADOUT`·`DBG_PADOE`와 GPIO 출력이 이 값을 따른다. SM_RESTART(표 390), OUT_STICKY를 끄는 쓰기, enable 0인 OUT은 내보내던 쓰기를 거두고, 그 쓰기가 마지막으로 적용된 값으로 핀에 남는다. 아무도 쓰지 않으면 핀 값이 바뀌지 않기 때문이다(§3.5.6.1). sticky에 가려졌던 다른 상태 머신의 값이 드러나지 않는다. 이전에는 이 비트를 저장만 했다.
  - 추가: INLINE_OUT_EN(비트 18)을 켜면 OUT 데이터의 OUT_EN_SEL(비트 23:19)번 비트가 `OUT PINS`·`OUT PINDIRS`의 쓰기 enable이다. 0이면 핀을 쓰지 않고 OSR만 민다. OUT_STICKY와 같이 쓰면 enable 0인 쓰기가 내보내던 쓰기를 거둔다. 이전에는 이 비트를 저장만 했다.
  - 가정: 원문은 OUT_STICKY가 따라가는 쓰기를 "OUT/SET"이라고만 적는다. MOV PINS(OUT 핀 매핑 사용)를 포함하고 side-set은 제외한다. 레벨과 방향은 따로 기억한다.
  - 가정: INLINE_OUT_EN은 OUT PINS·OUT PINDIRS에만 적용한다. SET·side-set·MOV PINS에는 적용하지 않는다. enable 비트도 데이터 비트이므로 OUT_COUNT 안이면 핀에 그대로 간다. 비트 수보다 위의 비트를 고르면 enable은 0이다.
  - 가정: 다른 상태 머신의 한 번 쓰기가 사이클 하나 동안 보이는 것은 모델링하지 않는다. OUT_STICKY 쓰기는 항상 얹힌다. SM_ENABLE이 꺼져도 내보낸다.

- f75adc3: USB 컨트롤러에 OUT 데이터 전달을 알리는 콜백을 추가한다.

  - 추가: `RPUSBController.onEndpointReadDone(endpoint)` 콜백. `endpointReadDone`으로 예약한 데이터가 장치 엔드포인트에 전달된 직후에 불린다. 전달된 데이터는 이미 버퍼에 채워지고 BUFF_STATUS가 올라간 상태다. 콜백을 설정하지 않으면 동작이 바뀌지 않는다. `USBCDC`는 이 콜백으로 컨트롤 읽기의 상태 단계가 끝난 뒤에 다음 SETUP을 보낸다.

### Patch Changes

- 8aa6021: ADC의 라운드로빈과 RESULT를 데이터시트대로 고친다.

  - 동작 변경: 라운드로빈이 채널 4 다음에 채널 0을 건너뛰지 않는다(§4.9.2.1 535쪽). RROBIN=0b10001이면 채널 0과 4를 번갈아 변환한다. 이전에는 채널 4 다음에 채널 1부터 찾아 채널 0을 건너뛰었다.
  - 동작 변경: RESULT가 비트 11:0만 돌려준다(표 590 540쪽). `onADCRead`가 `completeADCRead()`에 12비트보다 큰 값을 넘기면 상위 비트를 버린다. 이전에는 그대로 읽혔다.

- 00990c3: CPU의 `BLX LR`과 `MRS xPSR`을 고친다.

  - 동작 변경: `BLX LR`이 점프 대상을 먼저 읽고 LR을 쓴다. 이전에는 LR을 새 반환 주소로 바꾼 뒤 읽어 바로 다음 명령으로 점프했다. ARMv6-M ARM 원문이 로컬에 없어 의사코드(`target = R[m]`을 먼저 읽고 LR을 쓴 뒤 분기)를 기억대로 따른다(가정).
  - 동작 변경: `MRS Rd, xPSR`가 EPSR의 T 비트(비트 24)를 0으로 읽는다. 이전에는 1로 읽혔다. ARMv6-M에서 MRS로 읽은 EPSR 비트는 0이라고 알려진 동작을 따른다(해석, 원문 없음). 예외 진입이 스택에 쓰는 xPSR과 디버거(GDB)가 읽는 xPSR은 T=1을 유지한다.

- 06c6a6c: `MRS`가 IAPSR·EAPSR·EPSR·IEPSR(SYSm 1·2·6·7)를 읽게 한다.

  - 동작 변경: 이전에는 경고를 남기고 0을 읽었다. 이제 IAPSR은 APSR 플래그와 IPSR, EAPSR은 APSR 플래그, EPSR은 0, IEPSR은 IPSR을 읽는다.
  - 가정: ARMv6-M Architecture Reference Manual 원문이 로컬에 없어 의사코드를 기억으로 따랐다(SYSm 비트 0은 IPSR, 비트 1은 EPSR로 읽으면 0, 비트 2가 0이면 APSR 플래그).

- 71cebd0: DMA 주소 링이 비트 31이 1인 주소에서 돌 때 `CHn_READ_ADDR`·`CHn_WRITE_ADDR`를 읽은 값이 음수로 나오던 문제를 고친다. 링 계산 결과를 부호 없는 값으로 저장한다. 에뮬레이터는 DMA의 SIO 접근을 막지 않아 `0xd0000000` 같은 주소가 링을 돈다(하드웨어에서는 버스 오류). 전송이 쓰는 주소는 버스가 부호 없는 값으로 바꾸므로 이전에도 맞았고, 바뀌는 것은 이 두 레지스터를 읽은 값뿐이다.
- b6bc516: DMA sniffer를 `DMASniffer` 모듈로 모으면서 `RPDMA`의 공개 멤버를 정리한다.

  - 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
    - `RPDMA.sniff()`: `RPDMA.sniffer`의 `feed()`로 옮겼다. 계산 규칙은 같다.
  - 공개 멤버를 더했다.
    - `RPDMA.sniffer`: SNIFF_CTRL·SNIFF_DATA 레지스터와 누산 계산을 가진 `DMASniffer`

- 37b5dc2: GDB 서버의 `p` 응답 폭을 target XML과 맞춘다.

  - 동작 변경: `p13`~`p16`(primask, basepri, faultmask, control)이 1바이트를 돌려준다. target XML의 비트 폭이 1·8·1·2비트이기 때문이다. 이전에는 4바이트를 돌려줬다.
  - `P`는 이미 이 번호에서 1바이트를 받았다. 이제 `p`와 `P`의 폭이 같다.
  - `g`와 번호 0~0x12의 `p`는 그대로 4바이트다.
  - 동작 변경: 없는 레지스터 번호(0x16 초과, 해석할 수 없는 번호)의 `p`는 빈 응답 대신 `E00`으로 답한다. 빈 응답은 미지원 패킷이라는 뜻이라 GDB가 그 세션에서 `p`를 다시 쓰지 않는다.
  - 번호를 해석할 수 없는 `P`는 `E00`으로 답한다.

- d5ebdac: I2C의 데이터시트 위반 네 건을 고친다.

  - 동작 변경: IC_DATA_CMD를 읽을 때 FIRST_DATA_BYTE가 비트 11에 선다(표 477, 453쪽). 이전에는 비트 10에 서서 RESTART와 같은 위치였다.
  - 동작 변경: 마스터가 방향이 바뀌는 명령 앞에서 RESTART를 보낸다. IC_DATA_CMD의 RESTART 비트(비트 10)가 1이면 방향이 같아도 RESTART를 보낸다(표 477, 454쪽). `onStart(true)`가 이때 불린다. 이전에는 RESTART 비트가 있을 때만 보냈고 방향이 바뀌어도 같은 전송에서 읽기와 쓰기를 이어 갔다.
  - 동작 변경: IC_CON.IC_RESTART_EN이 0이면 RESTART 자리에 STOP과 START를 보낸다(표 477, 454쪽). 중간 STOP에서 STOP_DET가 선다. START BYTE는 ABRT_SBYTE_NORSTRT, 10비트 주소 읽기는 ABRT_10B_RD_NORSTRT로 abort한다(표 474 451쪽, 표 503 470쪽). ABRT_SBYTE_NORSTRT는 IC_CLR_TX_ABRT를 읽어도 원인이 남아 있으면 지워지지 않는다.
  - 동작 변경: 첫 명령의 RESTART 비트는 `onStart(false)` 한 번이다. 이전에는 `onStart(true)`를 불렀다.
  - 동작 변경: IC_CON.RX_FIFO_FULL_HLD_CTRL(비트 9)이 1이면 RX FIFO가 가득 찼을 때 RX_OVER로 버리지 않고 읽기를 멈춘다. CPU가 IC_DATA_CMD를 읽어 자리가 나면 멈춘 바이트를 넣고 전송을 이어 간다(표 474, 451쪽).
  - 가정: RX_FIFO_FULL_HLD_CTRL로 읽기를 붙잡은 채 IC_ENABLE.ENABLE을 0으로 쓰거나 ABORT를 쓰면, 붙잡은 바이트를 버리고 전송을 STOP으로 끝낸다. CPU가 읽어야 끝나는 바이트라 그대로 두면 컨트롤러가 멈춘다. 원문은 이 경우를 정하지 않는다.
  - 가정: RESTART 비트가 0이고 방향이 같을 때는 IC_RESTART_EN과 상관없이 같은 전송을 잇는다. 표 477은 방향이 바뀔 때만 RESTART 또는 STOP과 START를 요구한다.
  - 가정: 고속 모드는 IC_RESTART_EN=0일 때 금지 동작이지만 고속 모드를 모델링하지 않아 abort하지 않는다.
  - 내부 변경: 리셋값을 필드 초기화와 `reset()`이 같은 상수로 쓴다.

- aee1225: `SMx_CLKDIV`을 읽을 때 INT가 32768 이상이면 음수가 나오던 문제를 고친다. 이제 다른 레지스터처럼 부호 없는 32비트 값을 돌려준다. 예를 들어 INT 0x8000, FRAC 0x40을 쓰면 `0x80004000`을 읽는다.
- ad31348: PIO의 분주기를 `StateMachine.divider`로 모으면서 공개 멤버를 정리한다.

  - 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
    - `StateMachine.clockDivInt`, `StateMachine.clockDivFrac`, `StateMachine.divisor`: CLKDIV 값은 `StateMachine.divider`가 가진다. 레지스터(`SMx_CLKDIV`)로 읽고 쓰는 값은 같다.
    - `StateMachine.clkDivRestart()`, `StateMachine.advanceDivider()`: `StateMachine.divider`의 `restart()`·`advance()`로 옮겼다.
  - 공개 멤버를 더했다.
    - `StateMachine.divider`: CLKDIV와 분주기 누산값을 가진 `PioClockDivider`

- f25ece1: PIO의 FIFO 구현을 `StateMachine.fifos`로 모으면서 공개 멤버를 정리한다.

  - 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
    - `StateMachine.rxFIFO`, `StateMachine.txFIFO`: `StateMachine.fifos`(TX·RX FIFO 한 쌍)로 옮겼다.
    - `StateMachine.outPinValues`, `StateMachine.outPinDirection`: 읽는 곳이 없는 값이었다.
    - `RPPIO.txStall`, `RPPIO.rxStall`: 멈춤 래치는 `StateMachine.fifos`가 상태 머신마다 가진다.
    - `RP2040.gpioIrqStatusChanged`, `RP2040.updateIOInterrupt`: IO_BANK0 인터럽트 라인 계산을 `RPIO`가 맡는다.
  - `RPPIO.fdebug`를 필드에서 private getter로 바꿨다. FDEBUG는 PIO 레지스터(`0x50200008`)로 읽는다.
  - 공개 멤버를 더했다.
    - `StateMachine.fifos`
    - `RP2040.ioBank0`: private에서 public으로 바꿨다. `pwm`·`clocks` 같은 다른 주변장치 필드와 같은 방식이다.

- ebd3b20: PIO의 주입 명령 핀 알림과 OSR 카운터 리셋값을 데이터시트대로 고친다.

  - 동작 변경: `SMx_INSTR`로 주입한 명령이 바꾼 핀이 다음 클록을 기다리지 않고 바로 GPIO 출력에 나간다(표 394 "execute an instruction immediately"). `OUT_STICKY`를 끄는 쓰기나 `CTRL.SM_RESTART`로 거둔 뒤 다른 `OUT_STICKY` 상태 머신의 쓰기가 드러나면 그 핀도 바로 바뀐다.
  - 동작 변경: 리셋 직후 OSR 시프트 카운터가 32다(§3.5.4 "At reset, or upon CTRL_SM_RESTART assertion ... OSR to 32"). 이전에는 0이라 autopull을 켜도 첫 `OUT`이 TX FIFO를 가져오지 않았다. `SM_RESTART`는 이미 32였다.
  - 같은 핀을 여러 상태 머신이 쓸 때 번호가 높은 쪽이 이기는 동작(§3.5.6.1)은 이미 맞았다. 같은 사이클에서 상태 머신을 번호순으로 실행하기 때문이다. 테스트로 고정한다.

- 68b0143: PIO의 `OUT <dest>, 32`가 OSR을 밀어내게 고친다.

  - 동작 변경: 비트 수 32(00000으로 인코딩)도 OSR에서 32비트를 모두 밀어낸다(§3.4.5.2). 이후 OSR은 0이다. 이전에는 OSR을 그대로 두어 이어지는 `OUT`이 같은 값을 다시 읽었다.

- 75363bb: PIO의 핀 출력 래치와 OUT_STICKY 창을 `RPPIO.pins`로 모으면서 공개 멤버를 정리한다.

  - 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
    - `RPPIO.outputValues`, `RPPIO.outputDirections`: `RPPIO.pins`의 같은 이름 멤버로 옮겼다. 핀 출력 값은 `DBG_PADOUT`·`DBG_PADOE` 레지스터로도 읽는다.
    - `RPPIO.pinValuesChanged()`, `RPPIO.pinDirectionsChanged()`, `RPPIO.commitPinWindow()`, `RPPIO.checkChangedPins()`: `RPPIO.pins`의 `drive()`·`release()`·`checkChanged()`로 옮겼다.
    - `RPPIO.oldPinValues`, `RPPIO.oldPinDirections`: `RPPIO.pins` 안으로 옮겼다.
    - `StateMachine.stickyPins`, `StateMachine.stickyDirs`, `StateMachine.releaseSticky()`: sticky 창은 `RPPIO.pins`가 상태 머신 번호별로 가진다.
  - 공개 멤버를 더했다.
    - `RPPIO.pins`: 핀 레벨·방향 래치, OUT_STICKY 창, 변경 핀 알림을 가진 `PioPinOutput`
  - `RPPIO.pinValues`, `RPPIO.pinDirections`는 `RPPIO.pins`의 래치를 읽고 쓰는 접근자로 남는다. 읽고 쓰는 값은 같다.
  - `StateMachine.reset()`은 sticky 창을 지우지 않는다. 블록 리셋(`RPPIO.reset()`)이 지운다.

- 0e58ac4: PIO의 ISR·OSR·카운트와 IN·OUT·PUSH·PULL 규칙을 `StateMachine.shifter`로 모으면서 공개 멤버를 정리한다.

  - 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
    - `StateMachine.pushThreshold`, `StateMachine.pullThreshold`: 임계값은 `StateMachine.shifter`가 SHIFTCTRL에서 읽는다.
  - 공개 멤버를 더했다.
    - `StateMachine.shifter`: ISR·OSR·두 카운트와 시프트 규칙을 가진 `PioShifter`
  - `StateMachine.inputShiftReg`, `inputShiftCount`, `outputShiftReg`, `outputShiftCount`는 필드에서 접근자로 바꿨다. 읽고 쓰는 방식과 값은 같고 `StateMachine.shifter`의 `isr`·`isrCount`·`osr`·`osrCount`로 이어진다.

- f25ece1: PIO의 WAIT 1 IRQ와 USB 호스트 컨트롤 IN의 오류를 고친다.

  - 수정: `WAIT 1 IRQ n`이 IRQ 플래그를 지울 때 PIO의 IRQ 라인을 다시 계산한다. 이전에는 플래그만 지우고 INTE로 켠 IRQ 라인이 high로 남았다.
  - 수정: USB 호스트 모드에서 컨트롤 IN 응답이 EPX 버퍼의 요청 길이보다 길면 요청 길이만큼만 돌려주고 나머지를 다음 IN에 돌려준다. 이전에는 나머지를 버렸다. 예를 들어 100바이트 응답에 64바이트씩 요청하면 64바이트와 36바이트를 받는다.

- 9c58142: PWM의 PH_ADV·PH_RET이 데이터시트의 동작 조건을 따르게 고친다.

  - 동작 변경: PH_ADV는 DIV_INT > 1 또는 DIV_FRAC > 0일 때만 카운터를 한 칸 올린다(§4.5.2.8 504쪽). DIV가 1이면 카운터를 바꾸지 않는다.
  - 동작 변경: B 게이트 모드에서 B 입력이 낮으면 PH_RET은 카운터를 되돌리지 않는다.
  - 가정: 조건이 맞지 않아 무시한 PH_ADV·PH_RET도 비트는 0으로 읽힌다. 원문은 펄스를 끼운 뒤에 0으로 돌아온다고만 적어, 그대로 두면 비트를 기다리는 `pwm_advance_count()`가 끝나지 않는다.
  - 가정: PH_RET 무시 조건은 "카운트 enable이 계속 낮은 경우" 중 B 게이트의 B 낮음만 다룬다.

- 937f05b: bit 31이 켜지면 음수로 읽히던 레지스터를 부호 없는 값으로 읽도록 고친다.

  - IO_BANK0: `INTR0`~`INTR2` 등(GPIO7·15·23), `PROC0_INTE0`·`PROC0_INTF0`·`PROC0_INTS0`, `PROC1_INTE0`·`PROC1_INTF0`·`PROC1_INTS0`, `DORMANT_WAKE_INTE0`·`DORMANT_WAKE_INTF0`·`DORMANT_WAKE_INTS0`. 레지스터의 여덟 번째 핀 니블이 비트 31에 닿으면 음수가 나왔다.
  - PLL: `PLL_SYS`·`PLL_USB`의 `CS`(LOCK이 서면 음수).
  - ROSC: `STATUS`(STABLE), `FREQA`·`FREQB`(PASSWD).
  - XOSC: `STATUS`(STABLE).
  - USB: `MAIN_CTRL`(SIM_TIMING), `SIE_CTRL`, `EP_ABORT`, `EP_ABORT_DONE`, `BUFF_STATUS`(엔드포인트 15 OUT).
  - PIO: `SMx_EXECCTRL`(EXEC_STALLED), `FLEVEL`(RX3 수준).
  - SIO: `SPINLOCK31`, `SPINLOCK_ST`.
  - NVIC·PPB: `ICSR`(NMIPENDSET), `NVIC_IPR0`~`NVIC_IPR7`.
  - 동작 변경: PIO `IRQ_FORCE`는 비트 7:0만 `IRQ`에 반영한다(§3.7). 이전에는 `IRQ_FORCE`의 비트 8~31이 `IRQ` 읽기 값에 남았다(0xffffffff를 쓰면 -1).
  - 별칭 쓰기(XOR·SET·CLR): `atomicUpdate`가 결과를 부호 없는 값으로 돌려준다. 쓴 값을 그대로 저장하는 `PWM CHn_CC`, `PIO SMx_PINCTRL`·`INPUT_SYNC_BYPASS`, `CLOCKS CLK_*_DIV`가 별칭 쓰기로 bit 31이 서면 음수로 읽혔다.

- 226821d: RTC가 데이터시트(§4.8)대로 동작하게 고친다.

  - 동작 변경: RTC_ENABLE이 꺼져 있으면 시각이 멈춘다. 다시 켜면 멈춘 시각에서 이어서 센다.
  - 동작 변경: 한 틱은 `(CLKDIV_M1 + 1) / clk_rtc`초다. 기본 clk_rtc는 46875 Hz다. 이전에는 CLKDIV_M1과 상관없이 1초였다. 펌웨어가 `rtc_init()`으로 CLKDIV_M1을 46874로 쓰면 1 Hz다.
  - 동작 변경: 리셋 직후 RTC_0·RTC_1은 0이다. 이전에는 2021-01-01이었다.
  - 동작 변경: CTRL.LOAD는 쓰는 즉시 SETUP 값을 적재하고 0으로 읽힌다. 이전에는 RTC_ENABLE을 같이 쓸 때까지 대기했고, RTC를 켠 채 LOAD만 쓰면 RTC가 꺼졌다.
  - 동작 변경: YEAR가 4로 나누어떨어지면 윤년이다(§4.8.2). 100·400년 예외는 없다. CTRL.FORCE_NOTLEAPYEAR(비트 8)를 저장하고 켜면 윤년을 끈다.
  - 가정: RTC_0·RTC_1의 리셋값은 데이터시트에 undef라 0으로 둔다. 범위 밖 값(월 0·13, 일 0)은 다음 단위로 넘겨 센다.
  - 가정: RTC를 켜거나 LOAD하는 시각부터 틱 위상을 센다. FORCE_NOTLEAPYEAR를 바꿔도 현재 시각과 요일은 유지한다.

- 59d550d: RTC가 clk_rtc를 따르고, RTC_0 읽기가 RTC_1을 래치하며, RTC_ACTIVE가 늦게 서게 한다(§4.8.4·§4.8.5.3).

  - 동작 변경: RTC 틱이 클록 트리의 clk_rtc를 따른다. 틱 도중 clk_rtc가 바뀌면 이미 센 틱은 이전 값으로 합친다.
  - 동작 변경: RTC_0을 읽으면 RTC_1이 래치된다. 다음 RTC_0 읽기까지 RTC_1은 그 값을 낸다. 이전에는 RTC_1이 항상 현재 날짜였다.
  - 동작 변경: RTC_ACTIVE는 RTC_ENABLE이 바뀐 뒤 clk_rtc 2주기(§4.8.4 "2 clk_rtc clock periods") 뒤에 따른다. 이전에는 바로 따랐다.
  - 가정: RTC_0을 읽은 적이 없으면 RTC_1은 현재 날짜를 낸다(리셋값 undef). RTC_ACTIVE만 늦추고 시각 세기와 알람은 쓴 시각부터 시작한다. MATCH_ACTIVE는 지연 없이 따른다.

- 5f02132: SIO 보간기와 나눗셈기의 데이터시트 위반 다섯 건을 고친다.

  - 동작 변경: 보간기 FORCE_MSB가 누산기에 들어가지 않는다(표 59·60). POP을 거듭해도 29:28비트가 누산기에 쌓이지 않고, CROSS_RESULT로 반대 누산기에 들어가는 값에도 없다. PEEK·POP이 돌려주는 값에는 FORCE_MSB가 이전처럼 들어간다.
  - 동작 변경: 보간기 lane1 결과가 `CTRL_LANE1`의 FORCE_MSB를 쓴다. 이전에는 `CTRL_LANE0`의 값을 썼다.
  - 동작 변경: ACCUM0_ADD·ACCUM1_ADD 쓰기는 값의 23:0비트만 더하고 누산기를 32비트로 감는다(표 61·62). 이전에는 누산기가 32비트를 넘었고 31:24비트도 더했다. 읽기는 이전처럼 lane의 raw 값(32비트)이다.
  - 동작 변경: 나눗셈기 몫을 정수 나눗셈으로 구하고 0 쪽으로 버려 u32로 저장한다. 이전에는 소수로 저장했다. `0x80000000 ÷ -1`은 0x80000000으로 감긴다.
  - 동작 변경: 나눗셈기 0 나누기의 몫 부호를 나뉘는 수를 s32로 해석해 정한다. CPU가 쓴 -3000 ÷ 0이 몫 1이 된다. 부호 있는 0 ÷ 0의 몫이 1에서 -1(0xffffffff)로 바뀌며, 이 값은 실물 근거 없는 모델 값이다.
  - 가정: ACCUMx_ADD 쓰기가 23:0만 반영하는 것은 필드 정의(RW 23:0, 31:24 예약)를 따른 해석이고 실물 칩으로 확인하지 않았다.
  - 가정: 표 45의 부호 규칙(두 수의 부호가 다르면 몫이 음수)은 기존 실물 테스트값(3000 ÷ 0 = -1, -3000 ÷ 0 = 1)과 맞지 않아 0 나누기에 따르지 않는다. 0 나누기 결과는 실물 테스트값에 맞춘 모델이다. blend 모드 lane0가 FORCE_MSB를 넣지 않는 것은 표 59와 §2.3.1.8의 두 문장을 합친 해석이다.
  - 제거: `RP2040.sio`(`RPSIO`)의 `divDividend`·`interp0` 같은 공개 접근자와 `updateHardwareDivider()`를 지운다.
  - 내부 변경: 보간기와 나눗셈기가 SIO 밖의 `Interpolator`·`HardwareDivider` 모듈로 나뉘었다.

- eb7d4f4: SIO의 GPIO_HI_OUT·GPIO_HI_OE가 QSPI 핀 6개만 저장하게 고친다.

  - 동작 변경: GPIO_HI_OUT, GPIO_HI_OE와 SET·CLR·XOR 별칭이 비트 5:0만 저장하고 읽는다(표 29~36 50~51쪽). 이전에는 비트 29:0을 저장해 읽을 때 예약 비트가 보였다.

- 1eadffd: `RPSPI.spiMode`가 모드 2와 3을 서로 바꿔 돌려주던 오류를 고친다.

  - 수정: SSPCR0의 SPO(CPOL)=1·SPH(CPHA)=0이면 모드 2, SPO=1·SPH=1이면 모드 3을 돌려준다. 전에는 반대였다. 모드 0과 1은 그대로다.
  - 모드 번호는 Motorola SPI 관례(CPOL·CPHA = 0·0이 0, 0·1이 1, 1·0이 2, 1·1이 3)를 따른다. 데이터시트는 SPO·SPH 비트만 정의하므로 번호 매김은 가정이다.

- f8b0580: UART의 데이터시트 위반 세 건을 고치고 수신 시간 초과 인터럽트를 추가한다.

  - 동작 변경: RXINTR가 UARTIFLS.RXIFLSEL 기준을 따른다(표 455 420쪽, §4.2.6.2 412쪽). FIFO를 켜면 RX FIFO가 1/8, 1/4, 1/2, 3/4, 7/8(4, 8, 16, 24, 28단) 이상이 될 때 켜지고 기준보다 적어지면 꺼진다. UARTICR로 지우면 기준을 다시 가로지를 때까지 꺼져 있다. FIFO를 끄면 문자 하나로 켜지고 한 번 읽으면 꺼진다. 이전에는 문자를 받을 때마다 켰다.
  - 추가: 수신 시간 초과 인터럽트(RTINTR, UARTRIS·UARTMIS·UARTIMSC·UARTICR의 비트 6, 표 456~459 420~422쪽). RX FIFO가 비어 있지 않은 채 마지막 문자를 받은 뒤 32비트 시간(32 x 16 x 분주기 clk_peri 주기, §4.2.6.4 412쪽) 동안 새 문자가 없으면 켜진다. RX FIFO를 모두 읽어 비우거나 UARTICR의 RTIC로 쓰면 내려간다. RXIFLSEL=0(4문자) 같은 기준에 못 미치는 문자도 인터럽트로 읽을 수 있다(pico-sdk `uart_set_irq_enables`). `onBaudRateChange`로 알려지는 보율 변경과 clk_peri 변경은 대기 중인 시간 초과의 남은 시간에 반영된다.
  - 동작 변경: UARTIBRD·UARTFBRD 값이 UARTLCR_H를 쓸 때 반영된다(§4.2.3.2 407쪽, pico-sdk 목록 414쪽). 두 레지스터 읽기는 쓴 값을 바로 돌려주고, `baudRate`·`baudDivider`·프레임 시간·`onBaudRateChange`는 LCR_H를 쓴 뒤의 값을 쓴다. 반영한 분주기가 바뀐 LCR_H 쓰기에서만 `onBaudRateChange`가 불린다. 이전에는 IBRD·FBRD를 쓸 때마다 불렀다.
  - 추가: UARTCR.LBE(비트 7) 루프백(§4.2.3.2.6 409쪽, 표 454 419쪽). LBE=1이면 보낸 문자가 프레임 시간 뒤 RX FIFO로 돌아오고 `onByte`로 나가지 않는다. 받는 쪽은 단어 길이 밖의 비트를 버리고 UARTEN·RXE가 켜져 있어야 받는다.
  - 가정: 루프백한 문자를 외부로 내보내지 않는다. 데이터시트는 UARTTXD 경로가 UARTRXD로 연결된다고만 적는다. SPI의 LBM과 같다.
  - 가정: reserved인 RXIFLSEL 0b101~0b111은 7/8로 둔다. TXIFLSEL과 같다.
  - 가정: 시간 초과는 새 문자를 받을 때만 시간을 다시 센다. FIFO를 읽어도 다시 세지 않는다. 원문 §4.2.6.4는 "no more data is received during a 32-bit period"만 적는다. 켜진 뒤에는 UARTICR로 지워도 FIFO에 문자가 남아 있는 한 다시 켜지지 않고, 다음 문자를 받으면 다시 센다.
  - 가정: 시간 초과는 FIFO를 껐을 때(한 칸)도 같은 조건을 쓴다. 원문은 FIFO 사용 여부로 나누지 않는다. FIFO를 끄면 문자마다 RXINTR도 오른다.
  - 가정: 분주기를 반영하지 않았으면(IBRD=0) 시간을 계산할 수 없어 시간 초과를 세지 않는다. UARTEN이 꺼져 있으면 켜지 않는다. 가득 차서 버려지는 문자도 시간을 다시 센다.
  - 가정: RXINTR는 TXINTR와 같이 기준을 가로지를 때 켜진다. UARTICR로 지운 뒤 FIFO가 기준 이상인 채 문자가 더 와도 RXRIS는 다시 서지 않는다. RTIM을 켠 경우 RTRIS가 대신 알린다.

- 823ed38: `USBCDC`가 마지막 데이터 패킷이 1바이트인 설정 디스크립터를 버리는 문제를 고친다.

  - 동작 변경: 설정 디스크립터의 전체 길이(wTotalLength)가 패킷 크기의 배수보다 1 큰 장치(예: 65바이트 = 64 + 1)도 열거를 끝낸다. 이전에는 EP0의 1바이트 데이터를 버려 전체 길이에 닿지 못했고 SET_CONFIGURATION을 보내지 않았다.

- e89efd4: USB 장치 엔드포인트의 버퍼 처리가 데이터시트를 따르도록 고친다.

  - 동작 변경: IN은 선택된 버퍼의 AVAILABLE과 FULL이 모두 켜졌을 때만 보낸다(§4.1.2.8.2). 이전에는 FULL을 보지 않았다. 보낸 절반은 길이, PID, LAST_BUFF만 남기고 나머지를 0으로 쓴다.
  - 동작 변경: 이중 버퍼는 buf0에서 시작해 전송이 끝날 때마다 buf0과 buf1을 번갈아 쓴다. 이전에는 IN이 buf1을 먼저 보냈고 OUT은 buf0만 채웠다. OUT은 선택된 절반의 버퍼에 데이터를 채우고 그 절반에 FULL과 길이를 쓴다.
  - 동작 변경: OUT의 AVAILABLE은 호스트 데이터로 버퍼를 채운 뒤에 지워진다. 이전에는 요청을 알릴 때 지웠다. 준비되지 않은 절반에 도착한 데이터는 버린다.
  - 동작 변경: 버퍼 제어 레지스터의 RESET_SEL(12번 비트)이 버퍼 선택을 buf0으로 되돌리고 비트가 지워진다.
  - 동작 변경: BUFF_CPU_SHOULD_HANDLE이 끝난 버퍼 번호를 돌려준다. 이전에는 항상 0이었다. 이중 버퍼에서 두 버퍼가 모두 끝나면 CPU가 BUFF_STATUS 비트를 지울 때 비트가 다시 켜진다.
  - 동작 변경: BUFF_STATUS를 올리는 빈도가 엔드포인트 제어의 INTERRUPT_PER_BUFF(29번 비트)와 INTERRUPT_PER_DOUBLE_BUFF(28번 비트)를 따른다. 둘 다 꺼져 있으면 올리지 않는다. EP0은 SIE_CTRL의 EP0_INT_1BUF·EP0_INT_2BUF를 따르고, EP0_DOUBLE_BUF이면 0x100과 0x140을 이중 버퍼로 쓴다. 이전에는 이중 버퍼 IN의 buf0을 빼고 항상 올렸다.
  - 동작 변경: LAST_BUFF가 켜진 버퍼를 보내거나 받으면 SIE_STATUS.TRANS_COMPLETE가 올라가고 INTR.TRANS_COMPLETE가 따라 켜진다.
  - 동작 변경: `USBCDC`가 컨트롤 읽기 전송(설정 디스크립터 요청)의 상태 단계를 끝낸다. 장치가 EP0 OUT(길이 0)을 요청하면 길이 0 패킷으로 답하고, 그 패킷이 전달된 뒤에 다음 SETUP을 보낸다. 이전에는 상태 단계를 끝내지 않고 데이터를 받자마자 다음 SETUP을 보냈다. 상태 단계의 EP0 OUT을 준비하지 않는 펌웨어는 열거가 멈춘다.
  - 가정: 인터럽트 빈도 비트가 둘 다 켜졌을 때는 버퍼마다 올린다. 2버퍼마다 인터럽트는 buf1이 끝났을 때 올린다. OUT에서도 LAST_BUFF가 TRANS_COMPLETE를 올린다. 모두 데이터시트 문장에서 고른 해석이고 실물 칩으로 확인하지 않았다.
  - 가정: 에뮬레이터는 호스트 토큰을 만들지 않아 IN을 버퍼 제어 레지스터를 쓰는 시점에 보낸 것으로 처리한다. BUFF_STATUS도 이 시점에 올린다.
  - 내부 변경: 엔드포인트의 버퍼 처리가 `RPUSBController` 밖의 `UsbDeviceEndpoint` 모듈로 나뉘었다.

- 37e6185: USB 호스트 모드 레지스터의 데이터시트 위반을 고친다.

  - 동작 변경: ADDR_ENDP1..15가 예약 비트를 저장하지 않는다(표 420 389쪽). 쓰기 가능 비트는 INTEP_PREAMBLE(26), INTEP_DIR(25), ENDPOINT(19:16), ADDRESS(6:0)다. 이전에는 쓴 값을 그대로 읽었다.
  - 동작 변경: ADDR_ENDP는 호스트·장치 모드 모두 ENDPOINT(19:16)와 ADDRESS(6:0)만 저장한다(표 419 389쪽). 이전에는 호스트 모드 읽기에 마스크가 없었다. 장치 모드 읽기 마스크는 비트 18:15와 6:0이라 ENDPOINT와 어긋났다.
  - 동작 변경: SIE_CTRL의 SC 비트(RESET_BUS 13, RESUME 12, STOP_TRANS 4, START_TRANS 0)가 쓰면 동작하고 스스로 지워진다(표 424 390~391쪽). RESET_BUS·RESUME·STOP_TRANS는 0으로 읽는다. START_TRANS는 트랜잭션이 진행 중일 때만 1로 읽고 끝나면 0이 된다. 이전에는 쓴 값이 남아, 별칭 SET 쓰기가 진행 중인 트랜잭션을 다시 시작하거나 RESET_BUS를 반복했다.
  - 동작 변경: 진행 중인 트랜잭션은 START_TRANS에 0을 쓰거나 CLR 별칭으로 지워도 멈추지 않는다. STOP_TRANS가 멈춘다. 완료 알람을 취소해 TRANS_COMPLETE를 올리지 않고 START_TRANS를 지운다.
  - 동작 변경: 장치가 없어 RX_TIMEOUT이 나거나, 장치 모드이거나, 전송 종류 비트(SEND_SETUP·RECEIVE_DATA·SEND_DATA)가 없으면 START_TRANS가 남지 않는다. 이전에는 1로 남아 이후 시작을 막을 수 있었다.
  - 동작 변경: SIE_CTRL이 예약 비트(23:19, 14, 7, 5)를 저장하지 않는다.
  - 가정: 같은 쓰기에 STOP_TRANS와 START_TRANS가 함께 오면 STOP_TRANS를 우선한다. 진행 중에 START_TRANS=1을 다시 쓰면 새 트랜잭션 없이 무시한다. 데이터시트에 순서와 중복 쓰기 동작이 없다.
  - 가정: STOP_TRANS는 DPRAM 반영과 BUFF_STATUS를 되돌리지 않는다. 시뮬레이터는 이 둘을 트랜잭션 시작 때 처리한다. RESUME은 원격 깨우기를 모델링하지 않아 쓴 뒤 동작 없이 지운다.

- 8d57e02: USB 호스트 모드에서 `SIE_CTRL.SOF_EN`을 끈 뒤에도 이미 예약된 SOF가 하나 더 나가 `SOF_RD`가 한 번 더 오르고 `INTR.HOST_SOF`가 서던 문제를 고친다. 끄면 예약된 SOF를 취소한다.

## 2.0.0

### Major Changes

- 5c2c44f: ADC 변환 시간을 96 clk_adc 주기로 계산한다(데이터시트 §4.9.2.1, 이슈 #5).

  - 깨지는 변경: `RPADC.sampleTime`이 필드(`readonly sampleTime = 2`)에서 읽기 전용 getter가 된다. 96 / clk_adc(µs)를 돌려준다. 기본 clk_adc 48 MHz에서는 이전과 같은 2 µs다.
    - 하위 클래스가 이 이름을 필드로 다시 선언하면 TypeScript 오류(TS2610)가 난다. 인스턴스의 own property가 아니다. 그래서 `Object.keys(rp2040.adc)`에 나오지 않는다.
    - strict mode 코드에서 값을 쓰면 `TypeError`가 난다.
    - 선언 타입이 리터럴 `2`에서 `number`가 된다.
    - 옮기는 방법: 변환 시간을 바꾸려면 `CLK_ADC_CTRL`·`CLK_ADC_DIV`로 clk_adc를 바꾼다. 단일 변환(`CS.START_ONE`)과 `onADCRead` 기본 구현이 이 값을 쓴다.
  - 동작 변경: 다중 변환(`CS.START_MANY`) 시작 간격은 ceil(96 / `DIV` 주기) × `DIV` 주기 clk_adc 주기다. `DIV` 주기는 1 + INT + FRAC/256이다. 변환 중에 온 트리거는 무시된다(§4.9.2.2). 이전에는 max(`DIV` 주기 / clk_adc, 2 µs)였다.
    - 예: clk_adc 12 MHz·`DIV` INT 59에서 5 µs → 10 µs, 48 MHz·INT 59에서 2 µs → 2.5 µs, 12 MHz·`DIV` 0에서 2 µs → 8 µs. 48 MHz·INT 47은 2 µs 그대로다.
    - 변환이 끝나는 96주기째에 온 트리거는 받는다고 가정한다. 데이터시트에 이 경계 규칙이 없다.
    - FRAC은 평균 `DIV` 주기로 계산한다. `DIV` 주기가 96 미만이고 FRAC이 0이 아니면 간격이 하드웨어보다 최대 약 2배 길 수 있다. 예: INT 94·FRAC 255는 이전 96주기, 이제 약 192주기다.

- fe7b807: 클록 주파수를 `rp2040.clocks`에서 읽고 구독한다.

  - 추가: `rp2040.clocks.frequency(name)`이 clk_ref·clk_sys·clk_peri·clk_adc 주파수(Hz)를 돌려준다. 이름 타입 `ClockName`(`'ref' | 'sys' | 'peri' | 'adc'`)을 내보낸다.
  - 추가: `rp2040.clocks.onChange(name, (hz, oldHz) => { ... })`가 클록 변경을 알린다. 해제 함수를 돌려준다.
  - 추가: `rp2040.clocks.update()`가 레지스터와 발진기 주파수로 클록을 다시 계산하고 바뀐 클록을 알린다.
  - 깨지는 변경: `RP2040.clkSys`·`clkPeri`가 필드에서 읽기 전용 getter가 된다.
    - 하위 클래스가 이 이름을 필드로 다시 선언하면 TypeScript 오류(TS2610)가 난다. 인스턴스의 own property가 아니다. 그래서 `Object.keys(rp2040)`에 나오지 않는다.
    - strict mode 코드에서 값을 쓰면 `TypeError`가 난다. non-strict 코드(`'use strict'`가 없는 CommonJS 등)에서는 오류 없이 무시되고 클록이 바뀌지 않는다.
    - 옮기는 방법: 펌웨어처럼 CLOCKS 레지스터(`0x40008000`부터)를 쓴다. 쓴 뒤 `clocks.frequency()`가 계산값을 돌려주고 구독자가 알림을 받는다.
    - clk_sys 예: `rp2040.writeUint32(0x4000803c, (3 << 5) | 1)`은 `CLK_SYS_CTRL`의 SRC를 AUX, AUXSRC를 XOSC로 둬 clk_sys를 `xoscFreq`(12 MHz)로 만든다. 다른 주파수는 PLL_SYS(`0x40028000`)의 `FBDIV_INT`·`PRIM`을 설정한 뒤 AUXSRC를 PLL_SYS(0)로 둔다.
    - clk_peri 예: `rp2040.writeUint32(0x40008048, 1 << 11)`은 `CLK_PERI_CTRL`의 ENABLE을 켜고 AUXSRC를 clk_sys(0)로 둔다. AUXSRC(비트 7:5)는 1 PLL_SYS, 2 PLL_USB, 3 ROSC, 4 XOSC다.
    - 주의: 첫 레지스터 쓰기가 모든 클록을 레지스터 상태로 다시 계산한다. `CLK_SYS_CTRL`을 쓰지 않았으면 clk_sys가 리셋 상태대로 clk_ref(ROSC 6.5 MHz)가 된다. `CLK_ADC_CTRL`·`CLK_ADC_DIV` 쓰기도 첫 재계산이 된다. clk_peri만 바꿀 때도 clk_sys를 먼저 설정한다.
  - 깨지는 변경: `RP2040.xoscFreq`·`roscFreq`가 필드에서 getter·setter로 바뀐다. 하위 클래스가 이 이름을 필드로 다시 선언하면 TypeScript 오류(TS2610)가 난다. `Object.keys(rp2040)`에는 `xoscFreq`·`roscFreq` 대신 내부 필드 `xoscHz`·`roscHz`가 나온다. 값 읽기·쓰기는 그대로 쓴다.
  - 깨지는 변경: CLOCKS·PLL 레지스터 쓰기가 `RP2040.updateClocks()`를 거치지 않고 `rp2040.clocks.update()`를 부른다. `updateClocks()`를 재정의해 클록 재계산을 가로채던 하위 클래스는 `clocks.onChange()`를 쓴다.
  - 깨지는 변경: `RPUART.clkPeriChanged()`가 private이 된다. UART가 clk_peri 변경을 직접 구독한다. 외부에서 호출할 필요가 없다.
  - 지원 중단: `RP2040.addClockListener(listener)` 대신 `rp2040.clocks.onChange('sys', listener)`를 쓴다. `RP2040.updateClocks()` 대신 `rp2040.clocks.update()`를 쓴다. 두 메서드는 새 API에 위임한다.
  - 동작 변경: 첫 클록 재계산(PLL·CLOCKS 레지스터 쓰기나 `clocks.update()` 호출) 뒤 `xoscFreq`·`roscFreq`를 바꾸면 클록을 바로 다시 계산하고 알린다. 이전에는 다음 재계산 때 반영했다.
  - 동작 변경: clk_sys 리스너 안에서 읽는 `clkPeri`가 새 값이다. 모든 클록 값을 확정한 뒤 ref → sys → peri → adc 순서로 알린다.
  - 동작 변경: 클록 리스너가 예외를 던져도 나머지 리스너를 부르고, 알림을 마친 뒤 첫 예외를 다시 던진다. 예외는 재계산을 일으킨 호출에서 나온다.
    - CLOCKS·PLL 레지스터 쓰기
    - `clocks.update()`, `updateClocks()`
    - 첫 재계산 뒤의 `xoscFreq`·`roscFreq` setter
    - 리스너 안의 레지스터 쓰기(재진입)
  - 동작 변경: 리스너가 클록 레지스터를 써서 클록이 다시 바뀌면, 바깥 알림은 그 클록의 남은 리스너에 이전 값을 보내지 않는다. 안쪽 재계산이 새 값을 알린다.
  - 동작 변경: clk_adc를 `CLK_ADC_CTRL`(ENABLE·KILL·AUXSRC)과 `CLK_ADC_DIV`(INT)로 계산한다. ADC 다중 변환(`CS.START_MANY`) 시작 간격은 48 MHz 고정 대신 clk_adc로 계산한다. 예: clk_adc 12 MHz, `DIV` INT 959에서 간격은 80 µs다.
    - 간격 공식과 변환 시간은 "ADC 변환 시간을 96 clk_adc 주기로 계산한다" 항목에 있다.

- 4970474: Node.js 22.12.0 미만 지원을 중단한다.

  - 깨지는 변경: `engines.node`가 `>=18.0.0`에서 `>= 22.12.0`으로 바뀐다. Node 18·20과 Node 22.12.0 미만은 지원하지 않는다.
  - 이유: Node 20은 2026년 4월에 지원이 끝났다. 개발에 쓰는 vitest 5가 Node 22.12.0 이상을 요구한다.
  - 라이브러리 API와 빌드 결과물(`dist`)은 바뀌지 않는다.

- ed1210f: GPIO 핀의 출력 소스 선택, pad 레벨 해석, 갱신 알림을 `GPIOPin` 한 곳으로 모았다. 핀 출력이 바뀐 경로와 순서는 그대로다.

  - 깨지는 변경: `GPIOPin`의 `ctrl`, `padValue`, `irqStatus`, `irqEnableMask`, `irqForceMask`가 읽기 전용이다. 이전에는 쓸 수 있었다. 쓰기는 `writeCtrl`, `writePad`, `writeIrqEnable`, `writeIrqForce`를 쓴다. 필드를 직접 쓰면 입력 반영, 인터럽트 계산, PWM B 입력 갱신이 빠졌다.
  - 변경: `GPIOPin.settlePad()`가 비공개다. `reset()`이 부른다.
  - 추가: `GPIOPin.irqMasked(enable, force)`와 `irqMaskedStatus`가 INTS 니블을 `(INTR & INTE) | INTF`로 계산한다. core1과 dormant_wake의 INTS도 같은 식이다.
  - 추가: `RP2040.gpioOutputSources`는 FUNCSEL별 출력 소스 등록부다. 타입은 패키지 진입점으로 내보내지 않는다.
  - 수정: 블록 리셋 뒤에는 어느 블록이든 모든 GPIO 핀을 한 번 다시 평가한다. 이전에는 PIO0·PIO1·PWM을 IO_BANK0 없이 리셋할 때만 했다. 값이 바뀐 핀의 리스너만 불리므로 그 밖의 동작은 같다.

- fcc2890: 주변장치의 인터럽트 레지스터(raw·enable·force·status)와 IRQ 라인 갱신을 `InterruptRegisters`로 모았다. 대상은 ADC, DMA, I2C, PIO, PWM, RTC, SPI, Timer, UART, USB다.

  - 추가: `BasePeripheral.interrupts`(선택 필드)가 `InterruptRegisters`를 가리킨다. 위 주변장치는 `interrupts.raw`로 raw 값을, `interrupts.status(group)`으로 status 값을 읽는다. `interrupts.refresh()`가 IRQ 라인을 현재 값으로 다시 보낸다. `InterruptRegisters`는 패키지 진입점에서 내보내지 않는다.
  - 깨지는 변경: 아래 공개 멤버를 없앴다. 대신 `peripheral.interrupts`를 쓴다. enable·force 값은 레지스터를 읽는다.
    - `RPADC`: `intEnable`, `intForce`, `intRaw`, `intStatus`, `checkInterrupts()`
    - `RPDMA`: `intRaw`, `intStatus0`, `intStatus1`, `checkInterrupts()`
    - `RPI2C`: `intRaw`, `intEnable`, `intStatus`
    - `RPPIO`: `irq0IntEnable`, `irq0IntForce`, `irq1IntEnable`, `irq1IntForce`, `intRaw`, `irq0IntStatus`, `irq1IntStatus`, `checkInterrupts()`
    - `RPPWM`·`RPSPI`: `intStatus`, `checkInterrupts()`
    - `RPUART`: `checkInterrupts()`
    - `RPTimer`·`RPUSBController`: `intStatus`
  - 동작 변경: 상태가 바뀔 때마다 그 주변장치의 IRQ 라인을 모두 다시 보낸다. 레벨이 같아도 보낸다. USB의 `SIE_STATUS` 쓰기, I2C의 `IC_ENABLE`로 끄는 쓰기와 `reset()`은 호출이 한 번 늘어난다. 라인의 최종 레벨은 같다.
  - 동작 변경: `writeUint32`를 버스를 거치지 않고 직접 불러도 INTE·INTF·INTR 지우기를 처리한다.

- 0d7acb8: 패키지를 `@cp949/rp2040js` 이름으로 게시한다. `rp2040js` `1.4.3`에서 갈라진 포크다. 공개 API와 진입점은 같다.

  `rp2040js`에서 옮겨 오는 코드는 설치 이름과 import 경로를 바꾼다.

  ```sh
  npm uninstall rp2040js
  npm install @cp949/rp2040js
  ```

  ```js
  import { Simulator } from '@cp949/rp2040js';
  import { GDBTCPServer } from '@cp949/rp2040js/gdb-tcp-server';
  ```

- 6c4de29: SysTick을 ARMv6-M B3.3 규칙에 맞춘다. 이전에는 카운터가 0이 되는 즉시 RVR을 다시 싣고 만료를 냈다. 그래서 주기가 RVR tick이었고, CVR이 0인 채 켜면 바로 만료했다.

  - 수정: 만료는 CVR이 1에서 0이 되는 전이에서만 낸다. 주기는 RVR + 1 tick이다. 0에서 RVR을 싣는 tick은 만료가 아니다.
  - 수정: `SYST_CVR` 쓰기가 CVR과 COUNTFLAG를 지운다. 이전에는 CVR만 지웠다.
  - 수정: `SYST_RVR`는 24비트로 잘라 저장한다. 읽기도 24비트 값을 돌려준다. 새 값은 진행 중인 주기가 아니라 다음 재장전부터 적용한다.
  - 수정: RVR이 0이면 재장전 뒤 만료가 없다.
  - 영향: CVR이 0인 채 켜면 첫 만료가 RVR + 1 tick 뒤다.
  - 깨지는 변경: `RPPPB`(`RP2040.ppb`)의 공개 멤버 `systickCountFlag`, `systickClkSource`, `systickIntEnable`, `systickReload`, `systickTimer`, `systickAlarm`을 없앴다. 대신 PPB 레지스터를 읽는다. 예: `rp2040.ppb.readUint32(0x18)`은 core0의 `SYST_CVR`, `rp2040.ppbFor(rp2040.cores[1]).readUint32(0x10)`은 core1의 `SYST_CSR`다. `SYST_CSR` 읽기는 COUNTFLAG를 지운다.
  - 가정: 만료 시각은 카운터가 0이 되는 순간이다. 데이터시트와 ARM 원문은 대조하지 않았다.

### Minor Changes

- 82359b9: PLL가 꺼진 상태와 `CS.LOCK`을 모델링한다. XOSC·ROSC·PLL은 같은 클록 소스 인터페이스(`running`, `frequency`, `onChange`)를 구현하고 `RPClocks`가 이 객체를 본다.

  - 수정: `PLL_SYS`·`PLL_USB`는 `PWR.PD`(bit 0)가 1이거나, `PWR.VCOPD`(bit 5)가 1이고 `CS.BYPASS`가 0이면 꺼진다. 꺼지면 `CS.LOCK`이 0이고 `pllSys.frequency`·`pllUsb.frequency`가 0이다. `BYPASS=1`이면 `VCOPD=1`이어도 기준 클록을 내고, 이때 `LOCK`은 0이다(데이터시트가 정하지 않아 둔 가정). `PD`와 `VCOPD`가 모두 0이면 지연 없이 `LOCK`이 1이다. 이전에는 `LOCK`이 항상 1이었고 `PWR`과 관계없이 주파수를 냈다. 리셋 직후 `PWR`은 0x2d(꺼짐)라 `LOCK`은 0이다.
  - 영향: `PWR`을 쓰지 않고 `FBDIV_INT`·`PRIM`만 쓰는 호스트 코드는 PLL 주파수를 얻지 못한다. `clocks.update()`는 0 Hz를 마지막 값 유지로 처리하므로 clk_sys는 그대로 남는다. pico-sdk `pll_init()`은 `PD`·`VCOPD`를 먼저 끈다.
  - 추가: 소스의 `onChange` 리스너가 예외를 던져도 나머지 리스너를 부르고, 마친 뒤 첫 예외를 다시 던진다. `clocks.onChange()`와 같은 규칙이다.
  - 변경 없음: `RP2040.xoscFreq`·`roscFreq`·`pllSys`·`pllUsb`의 이름과 모양, 소비자에게 주는 주파수와 `SELECTED`.
  - 가정: `LOCK`은 `PWR` 쓰기 즉시 바뀐다(데이터시트 §2.18은 LOCK 대기를 쓰지만 지연 모델이 없다). `FBDIV`·VCO 범위(750~1600 MHz)·`REFDIV=0`은 검사하지 않는다. 데이터시트가 범위 밖 `LOCK` 동작을 정하지 않는다.

- af8ad06: CLOCKS의 주파수 카운터 FC0(`0x80`~`0x9c`)를 구현한다. 이전에는 읽기가 `0xffffffff`를 돌려줘서 `STATUS.RUNNING`이 늘 1이었다. 그래서 pico-sdk `frequency_count_khz()`가 `RUNNING`을 기다리며 멈췄다.

  - 추가: `FC0_REF_KHZ`, `FC0_MIN_KHZ`, `FC0_MAX_KHZ`, `FC0_DELAY`, `FC0_INTERVAL`, `FC0_SRC`, `FC0_STATUS`, `FC0_RESULT`를 표 240~247의 필드 폭과 리셋값대로 처리한다. `FC0_SRC` 쓰기가 측정을 시작하고, 측정은 쓰기 즉시 끝난다(`DONE=1`, `RUNNING=0`, `WAITING=0`).
  - 추가: `FC0_SRC`가 1(`pll_sys`)·2(`pll_usb`)·3(`rosc`)·5(`xosc`)이면 소스가 동작 중일 때 `RESULT.KHZ`에 주파수를 kHz로 내림한 값을 낸다. 8(`clk_ref`)·9(`clk_sys`)·10(`clk_peri`)·12(`clk_adc`)는 클록 트리의 현재 주파수를 쓴다. `FRAC`은 0이다.
  - 추가: `MIN_KHZ ≤ kHz ≤ MAX_KHZ`이면 `PASS`다. `MAX_KHZ`보다 크면 `FAST`, `MIN_KHZ`보다 작으면 `SLOW`이고 둘 다 `FAIL`이 켜진다.
  - 추가: 꺼진 PLL, 꺼졌거나 dormant인 XOSC·ROSC, 지원하지 않는 값(0 `NULL`, 4 `rosc_ph`, 6·7 GPIN, 11 `clk_usb`, 13 `clk_rtc`, 14 이상)은 `DIED`·`FAIL`·`DONE`으로 끝나고 `RESULT`는 0이다.
  - 가정: 데이터시트에 `FRAC` 단위가 없어 0으로 둔다. `NULL`을 `DIED`로 처리한다. `REF_KHZ`·`DELAY`·`INTERVAL`은 저장만 하고 결과에 영향이 없다. 측정은 가상 시계를 쓰지 않는다. 멈춘 소스를 고른 클록(clk_ref 등)은 마지막 주파수를 잰다.

- 8356a99: GDB 서버가 `vCont;c:N`에서 적은 스레드만 계속 실행하고 나머지 코어는 멈춰 둔다. GDB `set scheduler-locking on`의 continue가 이 형식이다. 이전에는 두 코어를 다 실행했다.

  - 추가: `CoreScheduler.setDebugHalted(core, halted)`와 읽기 전용 `CoreScheduler.debugHalted`(코어 번호별 boolean 배열). 멈춘 코어는 실행 대상이 아니다. `Simulator.execute()`, `RP2040.step()`, `RP2040.stepAlone()`이 따른다. 칩 리셋으로 풀리지 않는다.
  - 수정: watchdog이 `CTRL.PAUSE_DBG0`·`PAUSE_DBG1`을 따른다. 해당 코어가 디버거로 멈춘 동안 카운터를 멈춘다(데이터시트 §4.7.6). 이전에는 저장만 했다. `CTRL.ENABLE`은 카운터가 멈춰 있어도 쓴 값 그대로 읽힌다.
  - Ctrl-C 정지는 멈춰 둔 스레드가 아니라 실행 중이던 스레드로 알린다.
  - GDB 서버는 계속 실행 요청마다 이 값을 새로 정한다. 단계 실행(`vCont;s`)과 마지막 연결 해제는 모두 푼다.
  - 없는 스레드를 계속 실행하라고 하면 `E01`로 답하고 실행하지 않는다.
  - `Hc`가 `c`·`s` 패킷의 대상을 고른다. `Hc N` 뒤의 `c`는 스레드 N만 실행한다. `s` 패킷을 지원한다. 이전에는 `Hc`를 무시했고 `s`에 빈 응답을 보냈다.
  - 수정: LLDB의 `vCont;c:2;s:1`에서 core0을 단계 실행하는 동안 core1도 진행한다. 이전에는 core0만 실행했다.

- 217c7d7: core1과 SIO 코어 간 FIFO를 구현한다. pico_multicore로 core1을 띄우는 펌웨어가 실행된다.

  - `RP2040.cores`(`[core0, core1]`), `RP2040.currentCore`, `RP2040.core1Held`를 더한다. `RP2040.core`는 계속 core0이다.
  - core1은 bootrom을 실었을 때 bootrom의 기동 절차로 시작한다. bootrom이 없거나 PSM `FRCE_OFF.PROC1`이 켜져 있으면 실행하지 않는다. `FRCE_OFF.PROC1`을 풀면 core1을 리셋한다.
  - `Simulator.execute()`와 `RP2040.step()`은 두 코어를 명령 하나씩 번갈아 실행한다. core1이 잠들어 있거나 꺼져 있으면 시간 진행은 이전과 같다.
  - SIO: `CPUID`는 현재 코어 번호를 돌려준다. `FIFO_ST`·`FIFO_WR`·`FIFO_RD`와 `SIO_IRQ_PROC0`·`SIO_IRQ_PROC1`을 구현한다. 나눗셈기와 보간기는 코어마다 따로 둔다.
  - 코어마다 NVIC·SysTick(PPB)을 따로 둔다. `RP2040.ppb`는 core0 것이다. `SEV`는 다른 코어의 이벤트 레지스터를 세운다.
  - IO_BANK0 `PROC1_INTE`·`PROC1_INTF`·`PROC1_INTS`가 core1의 IO_IRQ_BANK0 라인을 정한다. SYSCFG `PROC0_NMI_MASK`·`PROC1_NMI_MASK`가 고른 IRQ가 각 코어의 NMI가 된다. 전에는 값만 저장했다.
  - 동작 변경: bootrom을 실은 칩에서 core1이 bootrom 코드를 실행한다. 가짜 bootrom을 싣고 `step()`·`execute()`를 쓰는 테스트는 core1을 PSM `FRCE_OFF.PROC1`로 꺼야 이전과 같다.
  - GDB 서버: 단계 실행(`vCont;s`) 중에 `BKPT`를 실행하면 정지 응답을 두 번 보내던 문제를 고친다. 이제 단계 응답 하나만 보낸다.
  - GDB 서버: 코어를 스레드로 보인다. core0이 스레드 1, core1이 스레드 2다. `qfThreadInfo`·`qC`·`Hg`·`T`와 `vCont;s:N`을 처리한다. 정지 응답이 `S05`·`S02` 대신 `T05thread:N;`·`T02thread:N;`이다. core1이 실행하는 코드의 중단점도 건너뛰어 계속 실행할 수 있다.
  - `RP2040.step(core)`가 단계 실행할 코어를 받는다. 기본값은 core0이다. `RP2040.stepAlone(core)`는 다른 코어를 멈춰 둔 채 `core`만 명령 하나를 실행한다.

- 2bb69a4: ROSC `DIV`가 출력 주파수에 반영되고 `RANDOMBIT`이 의사난수 비트를 낸다. 이전에는 `DIV`를 저장만 했고 `RANDOMBIT`은 미구현이라 `0xffffffff`를 읽었다. 그래서 MicroPython v1.20.0의 `os.urandom`이 모든 바이트가 같은 값(`2a2a2a2a2a2a2a2a`)을 냈다.

  - 수정: ROSC 출력 주파수는 `roscFreq × 16 ÷ 실효 분주비`다. 실효 분주비는 표 270을 따른다. `DIV = 0xaa0 + div`에서 `div=0`은 32, 1~31은 그대로, 그 밖의 값은 31이다. 리셋값은 div=16이라 기본 6.5 MHz는 그대로다. `DIV`를 쓰면 clk_ref가 따라가고 `clocks.onChange('ref')`와 박자 생성기가 새 주파수를 받는다.
  - 변경: `RP2040.roscFreq`는 "`DIV`가 리셋값(div=16)일 때의 주파수"다. `DIV`를 바꿔도 `roscFreq`는 변하지 않는다. `roscFreq`를 쓰면 현재 `DIV`를 반영한 주파수가 나온다.
  - 추가: `RANDOMBIT`(`0x1c`)은 bit 0에 의사난수 비트를 낸다. 고정 시드에서 읽을 때마다 진행하고 칩 리셋이 시드로 되돌린다. 첫 읽기는 표 273의 리셋값 1이다. 쓰기는 무시한다.
  - 가정: 실물 `RANDOMBIT`은 발진기 출력을 읽는다. 에뮬레이터는 xorshift32 비트열로 대신한다. `PASSWD`의 구동 세기 효과, `COUNT`, `PHASE`, `STATUS.DIV_RUNNING`은 구현하지 않는다.

- 6db4484: `Simulator`에 실제 시간 맞춤을 더한다. 기본은 꺼져 있고, 끈 동안의 동작은 그대로다.

  - 새 API: `simulator.realtime`을 켜면 가상 시계가 실제 경과 시간(`simulator.wallClock()`, 기본 `performance.now()`)을 앞서지 않는다. 코어가 잠든 동안 다음 알람으로 건너뛰지 않고 실제 경과 시각까지만 진행한다.
  - 새 API: `simulator.realtimeMaxLagNanos`(기본 50 ms). 실제 시각보다 이보다 더 뒤처지면 넘은 시간을 버린다.
  - 새 매개변수: `CoreScheduler.executeNext(clock, untilNanos)`. 실행 대상이 없을 때 시계를 `untilNanos`까지만 진행한다. 이때 알람이 없어도 `untilNanos`까지 진행한다. 생략하면 이전과 같다.

- 56b6b33: WATCHDOG `TICK`(0x2c)을 박자 생성기가 맡는다. `rp2040.tickGenerator`가 TIMER·watchdog·SysTick에 줄 박자의 주파수와 정지 상태를 가진다.

  - 추가: `rp2040.tickGenerator`와 `TickGenerator`·`TickSource` 타입. `frequency`(Hz, 정지면 0), `ticks`(정수 박자 수), `nanosUntilTick(n)`, `onChange(listener)`를 쓴다. `onChange`는 해제 함수를 돌려준다.
  - 수정: `TICK` 읽기가 `CYCLES`를 돌려준다. 이전에는 `RUNNING|ENABLE`만 돌려줬고 `CYCLES`를 저장하지 않았다. 그래서 bootrom처럼 `TICK`에 `0xc`를 쓴 뒤 SET 별칭(`0x4005a02c`)으로 `0x200`을 쓰면 `CYCLES`가 지워졌다. 이제 `CYCLES=12`, `ENABLE=1`이 남는다.
  - 수정: `TICK.CYCLES`가 0이 아니면 박자 주파수는 clk_ref ÷ `CYCLES`다. `CYCLES=0`이면 공칭 1 µs(1 MHz)다. clk_ref가 바뀌면 따라간다.
  - 수정: `RP2040.reset()`이 `TICK`을 리셋값(`ENABLE=1`, `CYCLES=0`)으로 돌린다.
  - 가정: `CYCLES=0`은 공칭 1 µs로 본다. `RUNNING`은 `ENABLE`을 따른다. `COUNT`는 모델링하지 않아 0이다. 속도가 바뀔 때 1박자 미만 경과는 버린다.

- 6131d21: watchdog 만료의 기본 처리기가 칩을 리셋한다(데이터시트 §4.7.1). 이전 기본 처리기는 경고 로그만 남겨 watchdog으로 재부팅하는 펌웨어(zeptoforth `reboot`, pico-sdk `watchdog_reboot`)가 그 자리에서 멈췄다.

  - 추가: `rp2040.watchdog` 필드와 `RPWatchdog` export. 이전에는 `rp2040.peripherals[0x40058]`를 캐스트해야 `onWatchdogTrigger`를 바꿀 수 있었다.
  - 수정: 기본 `onWatchdogTrigger`가 `rp2040.reset()`을 부른다. 타이머 만료와 `CTRL.TRIGGER` 쓰기 모두 같다. lockup도 풀린다.
  - 근사: 리셋 범위는 `rp2040.reset()`과 같다. PSM·RESETS의 WDSEL 선택은 따르지 않는다.
  - 변경 없음: watchdog 자신의 SCRATCH·REASON·CTRL·LOAD는 리셋하지 않는다. §4.7.4에 따라 SCRATCH는 soft reset 뒤에도 남는다. 나머지 레지스터의 처리는 데이터시트에 적혀 있지 않다.
  - 이전 동작이 필요하면 `rp2040.watchdog.onWatchdogTrigger`를 바꾼다.

### Patch Changes

- 3d84d72: ADC `CS`의 `EN`·`START_MANY`·`START_ONE` 처리를 데이터시트 §4.9.6 표 589의 `CS` 설명에 맞춘다(이슈 #8).

  - 수정: 다중 변환은 `EN`과 `START_MANY`가 모두 켜져 있을 때만 이어진다. 이전에는 `START_MANY`가 켜진 채로 `EN`을 꺼도 다음 변환이 시작됐다.
  - 수정: `EN`과 `START_MANY`가 이미 켜진 상태에서 `CS`를 다시 쓰거나 `START_ONE`을 써도 변환을 더 시작하지 않는다. 이전에는 변환 중이 아니면 변환을 하나 더 시작했다.
    - `CS` 쓰기는 `EN`과 `START_MANY`가 모두 켜지는 순간에 다중 변환을 시작한다.
    - 그 순간 변환 중이면 바로 시작하지 않는다. 진행 중인 변환이 끝난 뒤 다중 변환을 이어간다.
  - 수정: `onADCRead` 재정의 안에서 `completeADCRead()`를 바로 부를 때의 스택 오버플로를 고쳤다.
    - 해당 조건: 96 / `DIV` 주기가 정수다. 예: `DIV` 0, `DIV` INT 47(`DIV` 주기 48).
    - 이전에는 다음 변환을 바로 시작해 재귀가 끝나지 않았다.
    - 이제 다음 변환을 96 clk_adc 주기 뒤로 예약한다.
    - 기본 `onADCRead`와 비동기로 완료하는 재정의의 타이밍은 그대로다.

- fae5785: ADC DMA 요청(DREQ)을 `FCS`의 `DREQ_EN`과 `THRESH`에 맞춰 계산한다(데이터시트 §4.9.6 `FCS`).

  - 수정 전: `FCS` 쓰기가 DREQ를 다시 계산하지 않았다. FIFO에 데이터가 있는 채로 `DREQ_EN`을 켜면 다음 변환 전까지 요청이 서지 않았다. `DREQ_EN`을 끄거나 `THRESH`를 올려도 이미 선 요청이 남아 DMA가 계속 읽었다.
  - 수정 후: DREQ는 `DREQ_EN`이 1이고 FIFO 수준이 `THRESH` 이상일 때만 선다. `FCS` 쓰기, 변환 완료, `FIFO` 읽기에서 다시 계산한다.

- fcc2890: ADC `FIFO` 읽기 뒤에 `ADC_FIFO` IRQ 라인을 다시 계산한다. 근거는 데이터시트 §4.9.2.6이다. FIFO를 `FCS.THRESH`보다 낮게 비우면 인터럽트가 지워진다.

  - 수정: `FIFO` 읽기가 DMA 요청만 다시 계산하고 IRQ 라인은 다시 계산하지 않았다. `INTE`로 켠 채 FIFO를 비워도 `ADC_FIFO` 라인이 높게 남았다.

- 0009946: ADC의 후속 결함을 고친다(이슈 #9). 근거는 데이터시트 §4.9.6 표 589(`CS`)·표 591(`FCS`)이다.

  - 동작 변경: `CS.START_ONE`(데이터시트 이름 `START_ONCE`)은 읽으면 0이다(self-clearing). 이전에는 쓴 값이 남아, 원자적 set·clear·xor 쓰기가 그 1을 다시 써서 단일 변환을 시작할 수 있었다.
  - 동작 변경: 원자적 쓰기는 `CS.ERR_STICKY`와 `FCS.OVER`·`UNDER`를, 쓴 값의 해당 비트가 1일 때만 지운다. set·clear·xor 별칭 모두 UART·Timer·USB·PIO와 같은 방식이며, 별칭별 하드웨어 동작은 데이터시트에 없다. 이전에는 다른 비트를 set·clear·xor해도 켜져 있던 오류 플래그가 지워질 수 있었다.
  - 수정: `onADCRead` 재정의 안에서 `completeADCRead()`를 바로 부르고 96 / `DIV` 주기가 정수가 아니면, 다중 변환 시작 간격이 96 clk_adc 주기 짧았다. 이제 기본 `onADCRead`와 간격이 같다. 예: 48 MHz·`DIV` INT 959에서 18 µs → 20 µs.
  - 수정: `onADCRead`가 예외를 던지면 ADC가 변환 중 상태로 남아 다음 변환을 시작하지 않았다. 이제 변환 중 상태를 해제하고 예외를 다시 던진다.

- 1d46e9f: ADC 다중 변환(`CS.START_MANY`)의 다음 시작 알람이 진행 중인 변환을 다시 시작하지 않는다(데이터시트 §4.9.2.2, 이슈 #7).

  - 수정: 변환 중에 다음 시작 알람이 발화하면 무시한다. 이전에는 진행 중인 변환을 처음부터 다시 시작해 완료가 늦어지고 시작 기록이 한 번 더 남았다.
  - 수정: `CS` 쓰기로 `START_MANY`를 끄면 예약된 다음 시작 알람을 취소한다. 이전에는 `START_MANY`를 다시 켰을 때 남은 알람이 발화했다. 껐다가 `EN` 없이 `START_MANY`만 다시 켜도 남은 알람이 변환을 시작했다.

- 416de52: ADC `FIFO`와 PIO `RXF0`~`RXF3`에 SET·CLR·XOR 별칭으로 써도 FIFO에서 값을 꺼내지 않는다. 이전에는 별칭 쓰기가 레지스터를 먼저 읽어서 결과가 사라졌다.

  - 근거: 데이터시트 §2.1.2. 이 둘은 칩이 별칭을 직접 처리하므로 읽기가 없다. I2C·UART·SPI·SSI는 bus interposer가 읽기-수정-쓰기로 바꾸므로 이전 동작을 그대로 둔다.
  - 주변장치를 직접 구현하는 경우 `BasePeripheral`에 보호된 메서드 `peekUint32`가 추가됐다. 기본 동작은 이전과 같다.

- 1e4f57b: CLOCKS 블록에 클록 복구(RESUS)를 구현한다.

  - `CLK_SYS_RESUS_CTRL`이 쓴 값(TIMEOUT[7:0], ENABLE[8], FRCE[12], CLEAR[16])을 저장하고 읽어 준다. 리셋값은 0xff다. 이전에는 쓰기를 무시하고 0xff를 읽었다.
  - ENABLE이 켜진 채 clk_sys의 소스(PLL_SYS·PLL_USB·ROSC·XOSC)가 멈추면 TIMEOUT × clk_ref 주기 뒤에 clk_sys를 clk_ref로 되돌린다. `CLK_SYS_SELECTED`는 1, `CLK_SYS_RESUS_STATUS`는 1이 되고 `CLK_SYS_CTRL`은 펌웨어가 쓴 값 그대로 읽힌다. clk_sys 구독자는 새 주파수를 받는다.
  - clk_ref의 뿌리 소스도 멈췄거나, clk_sys가 이미 clk_ref이거나, chip dormant 중이거나, 소스가 GPIN처럼 모델이 없으면 되돌리지 않는다.
  - `CLEAR`를 쓰면 `RESUSSED`와 강제 전환을 지운다. `FRCE`는 멈춤 없이 즉시 복구한다. 이전에는 `CLK_SYS_RESUS_STATUS`가 항상 0이었다.
  - CLOCKS 인터럽트(`INTR`·`INTE`·`INTF`·`INTS`, 0xb8~0xc4)를 구현한다. 비트 0(`CLK_SYS_RESUS`)이 `RESUSSED` 수준이다. `INTS`가 켜진 동안 IRQ 17(`CLOCKS`)이 올라가 있고, `CLEAR`로 `RESUSSED`를 지우면 내려간다. 이전에는 네 레지스터가 0xffffffff로 읽혔고 IRQ 17을 올리는 곳이 없었다.
  - `CLK_WAKE_EN0`·`CLK_WAKE_EN1`·`CLK_SLEEP_EN0`·`CLK_SLEEP_EN1`(0xa0~0xac)이 쓴 값을 저장한다. EN0은 32비트, EN1은 [14:0]이고 리셋값은 정의된 비트가 모두 1이다. 클록 게이팅은 하지 않는다. `CLK_ENABLED0`·`CLK_ENABLED1`(0xb0, 0xb4)은 `CLK_WAKE_EN`과 같은 값을 읽는다. 이전에는 이 레지스터들이 0xffffffff로 읽혔고 쓰기는 "Unimplemented" 경고만 남겼다.

- 9c6ae91: 코어의 사이클 비용과 폴트를 데이터시트와 Cortex-M0+ 규칙에 맞춘다.

  - 동작 변경: `PUSH {…, LR}`은 1+N, `POP {…, PC}`는 3+N 사이클이다(표 82 주석 c, N에 LR·PC 포함). `push {lr}`는 2, `pop {pc}`는 4, `pop {r4, pc}`는 5가 되어 이전보다 1~2사이클 늘었다.
  - 동작 변경: 예외 진입 걸음의 사이클에 15를 더한다(§2.4.3.6.1). IRQ·NMI·SysTick·PendSV·SVCall·HardFault와 WFI·WFE에서 깨어난 진입이 모두 같다. 인터럽트가 잦은 펌웨어는 시간이 더 걸린다. 예외 반환 비용은 더하지 않는다.
  - 동작 변경: 코어의 비정렬 32비트 접근이 버스에 접근하지 않고 폴트로 센다. 폴트 난 STR·STMIA는 내림 정렬한 워드를 바꾸지 않고, 폴트 난 LDR·LDRH·LDRSH는 Rt를 바꾸지 않는다. 버스를 직접 부르는 DMA·GDB는 이전과 같이 내림 정렬한 워드를 읽는다.
  - 동작 변경: 코어의 비정렬 32비트 접근은 버스의 `not 32 bit aligned` 오류 로그를 남기지 않는다. 그래서 기본 로거(`ConsoleLogger`의 `throwOnError`)에서도 예외를 던지지 않고 펌웨어가 HardFault로 진입한다. HardFault 진입은 경고 로그를 남긴다.
  - 동작 변경: 실행 우선순위(PRIMASK 포함)가 SVCall 우선순위보다 높거나 같을 때 SVC가 pending 대신 HardFault로 올라간다. HardFault·NMI 처리기 안은 lockup이다. ReturnAddress는 SVC 명령이다. PRIMASK를 켠 채 SVC를 쓰는 펌웨어가 영향을 받는다.
  - 가정: 비정렬 폴트의 읽기·쓰기 안 함, SVC 승격 규칙, 진입 15사이클의 고정값 사용은 데이터시트에 없다. 최악 지연 15사이클(§2.4.3.6.1)과 비정렬 HardFault(표 110)는 데이터시트에 있고 ARM 공개 자료도 같다.
  - 한계: SIO 나눗셈기 8사이클은 시계에 반영하지 않는다. 예외 반환 비용, tail-chaining, 폴트 난 LDM·STM·PUSH·POP의 부수 효과는 모델링하지 않는다.

- a6f5602: 코어 리셋이 NVIC·SCB 상태와 VTOR을 리셋값으로 돌리고, 예외 진입이 PC에서 Thumb 비트를 지운다(이슈 #38, ARMv6-M B1.5.5·B1.5.6).

  - 수정: `core.reset()`이 VTOR을 0으로 돌린 뒤 0번지 벡터 테이블에서 SP·PC를 읽는다. 이전에는 펌웨어가 바꾼 VTOR에서 리셋 벡터를 읽었다.
  - 수정: `core.reset()`이 NVIC enable, IRQ 우선순위, SHPR2·SHPR3, ICSR의 NMI·PendSV·SysTick pending, SVCall pending, `ISPR`로 세운 pending을 지운다. SysTick도 멈추고 `SYST_CSR`를 0으로 돌린다. 이전에는 리셋 뒤 이전 pending IRQ를 바로 받을 수 있었다.
  - 주변장치가 high로 유지하는 IRQ 라인은 리셋 뒤 다시 pending이 된다. 코어 리셋은 주변장치를 리셋하지 않는다.
  - 수정: 예외 진입이 벡터의 bit 0을 지운 주소를 PC에 둔다. 이전에는 PC와 GDB 표시에 bit 0이 남았다. 처리기에서 PC를 읽는 `MOV`·`ADD`(상위 레지스터) 결과도 1 컸다.
  - 옮길 때 주의: 부트 ROM 없이 `bootFromFlash()`나 `core.PC`로 시작한 경우 `core.reset()`은 빈 0번지 벡터 테이블에서 SP·PC를 0으로 읽는다. 리셋 뒤 `bootFromFlash()`와 SP를 다시 설정한다.
  - 변경 없음: 이벤트 레지스터와 SCR, 대기·lockup, IPSR·모드·PRIMASK·CONTROL 초기화는 이전과 같다.
  - 지원하지 않는 것: 벡터 bit 0이 0일 때의 INVSTATE HardFault. PC에는 bit 0을 지운 주소를 두고 그대로 실행한다.

- 991d022: DMA가 버스 오류에서 멈추고, 펄스 DREQ를 신용으로 세고, 페이싱 타이머가 칩 전체 누산기로 동작한다(데이터시트 §2.5.3.2, §2.5.5.1, 표 125·145·152).

  - 버스 오류: 매핑 안 된 주소를 읽거나 쓰는 DMA 채널은 `CTRL.READ_ERROR`·`WRITE_ERROR`와 `AHB_ERROR`를 세우고 BUSY를 끄며 멈춘다. 채널 인터럽트 플래그는 `IRQ_QUIET`와 관계없이 올리고 `CHAIN_TO`는 시작하지 않는다. 이전에는 오류를 내지 않고 정상 완료했다. 두 비트는 1을 써서 지운다. 원자적 별칭(SET·CLR·XOR)은 쓴 값의 1인 비트만 지운다. 실패한 전송은 주소·`TRANS_COUNT`·sniffer 입력을 그대로 둔다. 32비트 비정렬 주소는 오류가 아니다.
  - DREQ 신용: PWM wrap 같은 펄스 신호를 `TREQ_SEL`로 고른 채널은 Idle이거나 `EN`이 꺼져 있어도 펄스를 센다(최대 63). 전송마다 1 줄고 `CHn_DBG_CTDREQ`로 읽는다. 이전에는 기다리는 채널이 없으면 펄스가 사라지고 같은 시각의 펄스 둘이 전송 하나가 됐으며 `DBG_CTDREQ`는 항상 0이었다.
  - 페이싱: `TIMER0`~`TIMER3`은 칩 전체에 하나씩이고 정수 누산기로 TREQ를 낸다. 같은 타이머를 고른 채널은 같은 TREQ 시각을 본다. 위상은 `TIMERn`을 쓴 순간에 시작하고, `TIMERn`을 쓰면 대기 중인 채널의 알람을 다시 건다. 이전에는 채널마다 호출 시점부터 간격을 새로 세어 `TIMERn`을 바꿔도 이미 걸린 알람이 옛 간격으로 울렸다.
  - 가정: 오류 뒤 상태, 신용 최대값 63, 위상 시작 시점은 데이터시트가 정하지 않았다. `docs/design/18-dma-pacing.md`에 모았다.
  - 한계: RP2040-E13(중단 때 가짜 완료 인터럽트)은 모델링하지 않는다. 이미 건 TREQ 알람은 clk_sys가 바뀌어도 옛 주기로 울린다.

- f3aa6b3: DMA 전송 시퀀스의 수명 규칙(BUSY, 남은 전송 수, 완료, 중단)을 바로잡는다.

  - 길이 0(`TRANS_COUNT`=0)으로 트리거하면 BUSY가 영구히 남던 결함을 고친다. BUSY를 켜고 0 ns 뒤 전송 없이 완료한다. 완료 인터럽트와 `CHAIN_TO` 시작은 일반 완료와 같다.
  - 길이 0으로 트리거되어 BUSY가 남은 채널에서 `CTRL`을 다시 쓰거나 DREQ가 올라도 가짜 전송을 하지 않는다. `TRANS_COUNT`는 음수가 되지 않는다.
  - `CHAN_ABORT`가 `TRANS_COUNT`를 0으로 지운다.
  - `CTRL` 쓰기로 TREQ가 바뀌면 이미 걸린 전송 알람을 새 TREQ에 맞춘다. DREQ를 기다리는 TREQ이면 알람을 지운다.
  - 전송 중에 채널 자신의 EN을 끄거나 중단하면 다음 전송을 예약하지 않는다.
  - 전송 중에 채널을 중단하고 다시 시작하면 새 시퀀스가 `TRANS_COUNT`에 쓴 수만큼 전송한다. 이전에는 중단 전에 하던 전송이 새 시퀀스에서 하나 빠졌고, 길이 0으로 다시 시작하면 `TRANS_COUNT`가 -1로 남았다.
  - `CHAN_ABORT`, `MULTI_CHAN_TRIGGER`, `FIFO_LEVELS`를 읽으면 0이다. 이전에는 0xffffffff이라 `CHAN_ABORT` SET 별칭에 1을 쓰면 12채널이 모두 중단되고 `MULTI_CHAN_TRIGGER` SET 별칭에 1을 쓰면 12채널이 모두 시작했다. SET·XOR·CLR 별칭은 이제 0을 기준으로 계산한다.

- e788a0c: DMA sniffer(`SNIFF_CTRL`, `SNIFF_DATA`)를 구현한다(데이터시트 §2.5.5.2, 표 147·148, 이슈 #19).

  - 채널 `CTRL.SNIFF_EN`이 켜져 있고 `SNIFF_CTRL.EN`이 켜졌으며 `DMACH`가 그 채널일 때만 누산값이 바뀐다. 이전에는 두 레지스터를 읽으면 `0xffffffff`, 쓰면 경고만 남겼다.
  - `CALC` 0(CRC32), 1(CRC32R), 2(CRC16), 3(CRC16R), 14(EVEN), 15(SUM)를 지원한다. 리셋값은 CRC32다. `SNIFF_DATA`에 쓴 값이 시드가 된다.
  - `BSWAP`은 채널 `BSWAP` 뒤의 데이터에 적용되어 둘을 함께 켜면 상쇄된다. `OUT_REV`·`OUT_INV`는 읽는 값에만 적용되고 계산에는 영향이 없다. `SNIFF_CTRL` 예약 비트 31:12는 저장하지 않는다.
  - `SNIFF_DATA`의 원자적 SET·CLR·XOR 별칭은 `OUT_REV`·`OUT_INV`와 무관하게 누산값에 적용한다(§2.1.2).
  - 데이터시트에 없어 정한 가정:
    - 8·16비트 전송은 전송 크기 그대로 계산한다. 리틀 엔디언 바이트열은 전송 크기와 무관하게 같은 CRC32R 결과를 낸다.
    - CRC16은 `SNIFF_DATA` 하위 16비트를 레지스터로 쓰고 결과의 상위 16비트는 0이다.
    - EVEN은 시드 비트 0에 데이터 패리티를 더한다.
    - 정의되지 않은 `CALC` 값(4~13)은 누산값을 바꾸지 않는다.
    - `OUT_REV`는 32비트 전체를 뒤집는다. CRC16 결과에 쓰면 상위 16비트에 나온다.

- 7177568: dormant 깨우기 경로를 추가한다(이슈 #15). 이전에는 펌웨어가 XOSC·ROSC를 dormant로 만들면 `STATUS.STABLE`이 켜지지 않아 SDK의 `xosc_dormant()`, `rosc_set_dormant()` 폴링이 끝나지 않았다.

  - 추가: clk_sys의 근원 발진기(clk_ref 경유, PLL은 XOSC 근원)가 `DORMANT`에 coma 값(0x636f6d61)을 쓰면 칩이 dormant에 들어간다. core는 명령을 실행하지 않고 `SimulationClock`도 진행하지 않는다. 알람과 타이머가 멈춘다. `RP2040.step()`은 아무것도 실행하지 않는다.
  - 추가: `Simulator.execute()`는 dormant 동안 빈 반복 없이 `setTimeout(0)`으로 양보하며 기다린다. 실행 중에 dormant가 되면 그 명령까지 실행하고 멈춘다.
  - 추가: IO_BANK0 dormant_wake INTS가 0이 아니게 되면 칩이 깨어난다. dormant인 발진기를 모두 깨우고, 켜져 있으면 `STABLE`이 켜지며 `DORMANT`는 WAKE로 읽힌다. 진입할 때 INTS가 이미 켜져 있으면 바로 깨어난다.
  - 변경 없음: 근원이 아닌 발진기만 dormant이면 실행은 계속된다. 깨우기 신호는 GPIO뿐이다. RTC 깨우기는 아직 없다(이슈 #16).
  - 가정: 깨어날 때 startup 지연 없이 즉시 `STABLE`이 된다. dormant 중에는 시계가 멈춰 있어 지연을 관찰할 수 없다. 깨어난 뒤 `DORMANT`는 WAKE로 읽힌다. 데이터시트에 근거가 없다.
  - 가정: 깨우기 요청은 `INTS`가 하나라도 켜진 상태다. proc0 INTE는 깨우기에 영향이 없다. 입력 변화 시점(`GPIOPin.setInputValue`)과 진입 시점에 확인한다.
  - 추가: 정지 중 디버거가 쓴 `DORMANT` wake, dormant_wake `INTE`·`INTF`, `CLK_REF_CTRL`·`CLK_SYS_CTRL`의 근원 변경도 정지 상태를 다시 판단한다.
  - 가정: 데이터시트 §2.11.3은 "DORMANT does not halt PLLs"라고 쓴다. 에뮬레이터는 clk_sys 근원이 PLL이면 XOSC로 보고 XOSC가 dormant일 때 칩을 멈춘다. SDK는 PLL을 끈 뒤 dormant에 들어가므로 준수 펌웨어에는 영향이 없다.
  - 가정: 깨어날 때 dormant인 발진기를 모두 깨운다. 데이터시트 §2.11.3은 발진기 하나를 다시 시작한다고 쓴다.
  - 한계: 정지 중에는 DMA와 PIO도 진행하지 않는다.

- dedad06: GDB 서버가 `c` 패킷에 바로 `OK`를 보내지 않는다. 응답은 정지할 때 보내는 정지 응답(`T05thread:N;`) 하나다. GDB 원격 프로토콜의 `c` 응답 규칙을 따른다.

  - 수정: 이전에는 `OK`를 먼저 보내 `c`를 쓰는 디버거가 그것을 응답으로 받았다. 실제 정지 응답은 그 뒤에 따로 왔다.
  - 추가: `c addr`는 마지막으로 정지한 스레드의 PC를 `addr`로 바꾸고 실행한다.

- 561f03c: `GDBServer`가 마지막 연결을 끊을 때 `rp2040.onBreak`를 연결 전 값으로 되돌린다.

  - 수정 전: 연결을 끊은 뒤에도 서버의 `onBreak`가 남아 BKPT마다 `target.stop()`을 불렀다. 사용자가 둔 `onBreak`는 다시 불리지 않았다.
  - 수정 후: 첫 연결을 받을 때 기존 `onBreak`를 저장하고, 연결이 모두 끊기면 복원한다. 연결이 남아 있는 동안은 서버의 `onBreak`를 유지한다.

- fce1eb3: GDB 서버의 메모리 쓰기(`M`)가 정렬된 4바이트를 32비트 쓰기 하나로 보낸다. 나머지 바이트는 전처럼 8비트로 쓴다. SIO·PPB의 8·16비트 쓰기를 무시하게 되면서 디버거의 워드 쓰기(예: `VTOR`)가 반영되지 않던 문제를 막는다. 주변장치 레지스터에도 바이트를 복제한 값 대신 워드 값 그대로 쓴다.
- 64bd720: GPIO 에지 검출을 데이터시트 §2.19.3에 맞추고 IO_BANK0 `DORMANT_WAKE_INTE·INTF·INTS`를 추가한다(이슈 #15).

  - 수정: `GPIOPin.setInputValue()`는 입력 레벨이 실제로 바뀔 때만 `INTR`의 EDGE_HIGH·EDGE_LOW를 켠다. 이전에는 같은 값을 다시 입력해도 켜졌고, high를 다시 입력하면 지운 EDGE_HIGH가 되살아났다. 레벨 비트는 입력마다 현재 값을 따른다.
  - 수정: 리셋 직후 `INTR`의 LEVEL_LOW가 켜져 있다. 핀은 low로 시작하는데 이전에는 첫 `setInputValue()` 전까지 꺼져 있었다.
  - 추가: `DORMANT_WAKE_INTE0~3`(0x160), `INTF0~3`(0x170), `INTS0~3`(0x180)이다. `INTS = (INTR & INTE) | INTF`이며 `INTR`은 proc0와 공유한다. proc0 INTE·INTF와 dormant_wake INTE·INTF는 서로 독립이다. dormant 깨우기 연결은 같은 릴리스의 dormant 깨우기 항목이 맡는다.
  - 가정: 에지가 비교하는 입력은 핀 입력과 입력 enable(pad IE)을 합친 레벨이다. 입력 enable이 바뀌어 레벨이 바뀌면 에지가 켜진다. 기존 레벨 계산을 그대로 쓴다.

- f0fe097: GPIO `CTRL`의 IRQOVER를 바꾸면 IRQ 13 라인을 바로 다시 계산한다(데이터시트 표 285 `IRQTOPROC`, 이슈 #62).

  - 수정 전: IRQOVER를 써도 다음 입력 변화나 INTE·INTF 쓰기 전까지 core0·core1의 IRQ 13 라인이 이전 값으로 남았다.
  - 수정 후: IRQOVER가 바뀐 `CTRL` 쓰기에서 두 코어의 라인을 다시 계산한다. IRQOVER가 같은 쓰기는 다시 계산하지 않는다.

- f690aac: GPIO pad 레지스터(`PADS_BANK0` GPIO0~29)의 리셋값을 데이터시트 표 346의 `0x56`으로 바꾼다. 이전 값은 `0x36`이라 IE(입력 활성화)가 0이었다. 그래서 펌웨어가 pad를 설정하기 전에는 GPIO 입력이 `SIO GPIO_IN`과 주변장치에 보이지 않았다. DRIVE 리셋값도 12 mA에서 4 mA로 바뀐다.
- b80795a: 외부에서 구동하지 않는 GPIO 핀이 pad pull 값과 핀 자신의 출력 값을 읽는다(데이터시트 §2.19.4, §2.19.4.1). 이전에는 `setInputValue()`로 넣은 값만 읽어서 풀업을 켠 핀도 0으로 읽혔다.

  - 입력 값 결정 순서: 외부 구동(`setInputValue(true | false)`) → 핀 자신의 출력(OE가 켜졌고 pad OD가 꺼졌을 때) → pull → 직전 값 유지. 출력 중인 핀에는 pull이 적용되지 않는다. PUE와 PDE가 함께 켜진 bus keeper와 pull이 없는 핀은 직전 값을 유지한다.
  - 추가: `setInputValue(null)`은 외부 구동을 푼다. 반환 타입과 `true`·`false` 동작은 그대로다.
  - 수정: PADS의 PUE·PDE·OD만 바꿔도 INTR의 에지·레벨, `INFROMPAD`, PIO WAIT GPIO, PWM B 입력을 다시 계산한다. 이전에는 IE가 바뀔 때만 계산했다. 풀업만 켠 핀은 LEVEL_LOW가 아니라 LEVEL_HIGH를 낸다.
  - 수정: 핀 출력(SIO·PIO·PWM)이 바뀌면 외부 구동이 없는 핀의 입력과 에지도 따라 바뀐다. `STATUS.INFROMPAD`는 IE를 적용하고 INOVER를 적용하기 전 pad 입력을 보인다. IE가 꺼진 핀은 0이다.
  - 수정: QSPI SS처럼 리셋 직후 pull-up이 켜진 핀은 리셋 직후 high로 읽힌다.
  - 가정: pull이 없고 외부 구동도 없는 핀은 floating이지만 값을 임의로 정할 수 없어 직전 값을 유지한다. 시뮬레이션이 입력을 한 번도 구동하지 않은 핀의 초기값은 low다.

- 7abdf6b: 코어가 HardFault로 진입하는 경로를 구현한다(이슈 #6). 이전에는 정의되지 않은 명령이 경고만 남기고 넘어가고, 하드웨어에서 폴트가 나는 접근은 경고 뒤 대체 값으로 처리됐다.

  - 동작 변경: 정의되지 않은 16·32비트 명령과 UDF가 HardFault(벡터 3)로 진입한다. 스택 프레임의 ReturnAddress는 폴트를 낸 명령 주소다. UDF는 더 이상 `onBreak`를 부르지 않는다. `BKPT`는 그대로 `onBreak`다. pico-sdk의 기본 HardFault 핸들러(`bkpt #0`)에 걸리면 `Simulator`가 멈춘다.
  - 동작 변경: 코어 명령이 낸 버스 폴트 접근이 HardFault가 된다. 대상은 미매핑 주소 읽기·쓰기(부트 ROM 창 밖 포함), 32비트 비정렬 접근, LDRH·LDRSH·STRH의 홀수 주소 접근, XIP 미러(`0x11`~`0x13`) 쓰기다. 읽기 값(`0xffffffff`)과 쓰기 무시는 DMA·GDB 접근에서 그대로다. 구현된 주변장치의 예약·미구현 레지스터는 지금처럼 경고만 남긴다. 하드웨어에 있지만 모델이 없는 XIP_AUX(`0x50400000`) 창은 경고만 남긴다.
  - 동작 변경: HardFault나 NMI를 처리하는 중 다시 fault가 나거나, HardFault 진입이나 HardFault를 선점한 NMI 진입의 벡터 읽기·스택 쓰기가 폴트를 내면 코어가 lockup으로 멈추고 `Lockup:` 오류를 남긴다. `core.lockedUp`으로 확인한다. 시계와 주변장치는 계속 진행하고 `core.reset()`이 lockup을 풀고 IPSR·스레드 모드·PRIMASK·CONTROL을 리셋 값으로 돌린다. 다른 예외 진입 중 벡터 읽기·스택 쓰기 폴트는 HardFault로 승격한다.
  - 옮길 때 주의: 리셋 없이 `core.PC`만 지정해 실행하고 인터럽트를 받는 코드는 `core.SP`를 유효한 주소로 정해야 한다. 생성 직후 SP 기본값(`0xfffffffc`)은 미매핑이라 예외 프레임 쓰기가 폴트를 내 lockup이 된다. `rp2040.reset()`이나 `loadBootrom()`은 벡터 테이블에서 SP를 읽는다.
  - 추가: `RP2040.busFaults`(폴트 접근 수), `CortexM0Core.lockedUp`, `CortexM0Core.raiseHardFault()`.
  - 가정: 폴트를 낸 명령이 이미 바꾼 레지스터는 되돌리지 않는다. NMI 처리 중 fault와 lockup 중 NMI 동작은 데이터시트에 근거가 없어 ARMv6-M 일반 규칙을 따른다.
  - 남은 항목: DMA·GDB의 16비트 비정렬 접근은 폴트로 세지 않는다. DMA 버스 에러 보고(`CHn_CTRL.READ_ERROR`·`WRITE_ERROR`)는 구현하지 않는다.

- 0d7acb8: RP2040 데이터시트와 다르게 동작하던 레지스터와 메모리 동작을 고친다.

  - clocks: `CLK_REF_DIV`·`CLK_ADC_DIV`를 읽으면 INT 필드(비트 9:8)를 돌려준다. `CLK_RTC_DIV`는 INT(31:8)와 FRAC(7:0)를 모두 돌려준다. 이전에는 세 레지스터 모두 비트 5:4만 돌려주어 쓴 분주값을 읽을 수 없었다.
  - ADC: 라운드로빈 변환이 `CS.RROBIN`에 지정한 채널을 변환한다. 이전에는 채널 1~3이 채널 0으로 바뀌었다.
  - ADC: 결과 FIFO가 4칸에서 8칸으로 늘어난다.
  - ADC: `CS.ERR_STICKY`에 1을 쓰면 `CS.ERR_STICKY`가 지워진다. 이전에는 `FCS.UNDER`가 지워졌다.
  - USB: 호스트 모드에서 `SIE_STATUS.SPEED`에 쓰면 `INTR.HOST_CONN_DIS`가 지워진다. `SPEED` 값은 유지한다.
  - PIO: `CTRL.SM_ENABLE`이 꺼진 상태 머신은 명령 메모리를 실행하지 않는다. `SMx_INSTR` 쓰기로 즉시 실행하는 명령은 그대로 실행한다.
  - timer: `PAUSE`가 1이면 카운터와 알람이 멈추고, 0이 되면 남은 카운트부터 이어 간다.
  - timer: `TIMELW`에 쓴 뒤 `TIMEHW`에 쓰면 64비트 카운터가 그 값으로 바뀌고, 무장된 알람은 새 카운터를 기준으로 다시 걸린다.
  - 메모리: `0x21000000`–`0x2103FFFF`의 스트라이프 없는 SRAM 미러가 SRAM 뱅크 0~3에 매핑된다. 이전에는 읽으면 `0xFFFFFFFF`를 돌려주었다.
  - 메모리: 부트 ROM 영역에 쓰면 무시한다. 이전에는 ROM 내용이 바뀌었다. GDB 메모리 쓰기도 같다. ROM 내용은 `loadBootrom()`으로만 바꾼다.
  - DMA: pacing timer(`TIMER0`~`TIMER3`)가 TREQ를 `(X/Y) * clk_sys` 속도로 낸다. 간격은 clk_sys 1주기 이상이다. 이전에는 간격이 `(X/Y) / clk_sys`로 계산되어 X=1, Y=1000에서 8 µs 대신 8e-6 µs였다.
  - DMA: `TIMER3`의 X를 비트 31:16에서 읽는다. 이전에는 비트 31:4를 X로 읽었다.
  - `Simulator`: 명령 실행 시간을 125 MHz 고정값 대신 clk_sys 기준으로 계산한다. 실행 중 클록이 바뀌면 다음 명령부터 새 주기를 적용한다.

- fd7e66a: I2C 마스터가 STOP 없이 버스를 잡고 다음 명령을 기다릴 때(Connected, busy=false) `IC_ENABLE.ABORT`를 쓰면 STOP을 내고 Idle로 돌아간다(이슈 #51, 데이터시트 §4.3.10.4, 표 498).

  - 수정: Connected·busy=false에서 ABORT를 쓰면 바로 `onStop`을 부른다. 이전에는 STOP을 내지 않아 Connected에 남았다. ABORT 비트와 `IC_STATUS.ACTIVITY`도 남았다. 다음 `IC_DATA_CMD`는 START 없이 바이트를 보냈다.
  - 수정: ABORT는 STOP 완료 뒤 TX FIFO를 비우고 TX_ABRT(`ABRT_USER_ABRT`)를 세운 다음 0이 된다. 전송 중(busy=true) ABORT도 같은 순서다. 이전에는 ABORT를 쓰는 즉시 TX FIFO를 비우고 TX_ABRT를 세웠다.
  - 수정: ENABLE이 이미 1이 아니면 ABORT 쓰기를 무시한다.
  - 수정: abort가 `IC_TX_ABRT_SOURCE.TX_FLUSH_CNT`(bit 31:23)를 지우고 다시 쓴다. 이전에는 shift 없는 마스크로 bit 8:0을 지웠다. 그래서 읽어서 지우기 전에 abort가 다시 나면 앞의 원인 비트가 지워졌고, 앞의 TX_FLUSH_CNT 비트는 지워지지 않고 OR로 쌓였다.
  - 수정: TX_ABRT가 서 있는 동안 다시 abort가 나도 비운 항목이 없으면 TX_FLUSH_CNT를 덮지 않는다. 그래서 ABORT 중 주소·데이터 NACK가 나면 NACK가 비운 수가 남는다.
  - 가정: 진행 중인 전송이 없으면(Idle) ABORT는 STOP 없이 바로 0이 된다. 이때 TX_ABRT를 세우는 동작은 #54에서 정한다.
  - 가정: ABORT 대기 중 `arbitrationLost()`가 오면 ABORT를 끝내고 `ABRT_USER_ABRT`를 함께 남긴다.
  - 영향: pico-sdk `hardware_i2c`와 MicroPython rp2 포트는 ABORT를 쓰지 않는다.

- 5311e7b: I2C `IC_CON` 쓰기를 `IC_ENABLE`=0일 때로 제한하고 raw ACTIVITY를 버스 활동으로 세운다(이슈 #47, 데이터시트 표 474, 표 484, 표 494).

  - 수정: `IC_ENABLE`=1일 때 `IC_CON` 쓰기를 무시한다. 꺼져 있을 때는 bit 9:0만 저장한다. bit 10은 RO, bit 31:11은 Reserved다.
  - 수정: 마스터가 START 조건을 내면 `IC_RAW_INTR_STAT.ACTIVITY`가 선다. 전송이 끝나 유휴가 되어도 지울 때까지 남는다.
  - 수정: `IC_CLR_ACTIVITY` 읽기는 버스가 유휴일 때만 ACTIVITY를 지운다. 읽기 값은 읽기 전 ACTIVITY 상태다.
  - 가정: `IC_CLR_INTR` 읽기도 ACTIVITY는 버스가 유휴일 때만 지운다. 데이터시트는 이 경우를 따로 쓰지 않는다.
  - 유지: `IC_ENABLE`=0은 ACTIVITY를 바로 지운다.
  - 영향: pico-sdk는 `IC_ENABLE`=0일 때만 `IC_CON`을 쓴다. ACTIVITY는 `IC_INTR_MASK` 리셋값(0x8ff)에서 마스크되어 있다. 그래서 SDK 기본 경로의 IRQ 동작은 이전과 같다.

- d9411b1: I2C 설정 레지스터를 `IC_ENABLE[0]`=0일 때만 쓰게 하고 최솟값·SPEED를 보정하며 `IC_FS_SPKLEN` 홀수 쓰기를 고친다(이슈 #50, 데이터시트 표 474·475·476·478~481·511·513, §4.3.6.3).

  - 수정: `IC_TAR`·`IC_SAR`·`IC_SS_SCL_HCNT`·`IC_SS_SCL_LCNT`·`IC_FS_SCL_HCNT`·`IC_FS_SCL_LCNT`·`IC_FS_SPKLEN`은 `IC_ENABLE[0]`=1일 때 쓰기를 무시한다.
  - 수정: 최솟값보다 작은 값을 쓰면 최솟값으로 저장한다. SS·FS HCNT는 6, SS·FS LCNT는 8, `IC_FS_SPKLEN`은 1이다.
  - 수정: `IC_FS_SPKLEN`은 bit 7:0을 저장하고 홀수 값도 받는다. 이전에는 쓴 값의 bit 0을 `IC_ENABLE`처럼 검사해 홀수 값을 무시했다. pico-sdk `i2c_set_baudrate()`가 쓰는 값(125 MHz·400 kHz에서 11)도 무시됐다.
  - 수정: `IC_CON.SPEED`에 0·3을 쓰면 2(Fast)로 저장한다. 이전에는 0을 3(High speed)으로 바꾸고 3은 그대로 뒀다.
  - 근거: `IC_TAR`는 표 475 설명 "This register can be written to only when IC_ENABLE[0] is set to 0"과 §4.3.6.3 Note "The DW_apb_i2c must be completely disabled before the target slave address register ( IC_TAR ) can be reprogrammed."를 따른다.
  - 가정: 켜진 동안 `IC_TAR` 쓰기를 무시하는 것은 가정이다. 다른 레지스터와 달리 표 475에는 "Writes at other times have no effect" 문구가 없다. 표 475 Note의 TX FIFO 사용 중 TAR 갱신은 반영하지 않는다.
  - 영향: pico-sdk는 `enable = 0`을 쓴 뒤에만 이 레지스터와 `IC_CON`을 쓴다. 그래서 SDK 경로는 쓰기 보호의 영향을 받지 않는다.

- 2cc902b: I2C `IC_ENABLE`=0인 동안 쓴 `IC_DATA_CMD`를 버린다(이슈 #58, 데이터시트 §4.3.10.2.1).

  - 수정: `IC_ENABLE[0]`=0이면 `IC_DATA_CMD` 쓰기가 TX FIFO에 쌓이지 않는다. `IC_TXFLR`은 0으로 남는다. 켠 뒤에도 꺼진 동안 쓴 값은 전송되지 않는다. 이전에는 TX FIFO에 남아 켜면 전송됐다. `TX_CMD_BLOCK`만 켠 상태도 꺼진 상태다. 읽기·RESTART·STOP 명령도 같다.
  - 수정: 기준은 `IC_ENABLE[0]`이다(표 484 TX_EMPTY, 표 498). 전송 중에 끈 뒤 남은 전송이 끝나기 전에 쓴 값도 버린다.
  - 근거: 표 484에서 꺼진 TX FIFO는 리셋 상태로 묶여 가득 차지 않는다. 그래서 버릴 때 TX_OVER가 서지 않는다(해석). 다른 오류 비트도 쓰기와 관련된 조건이 없어 세우지 않는다.
  - 영향: pico-sdk `i2c_init()`·쓰기·읽기 함수와 MicroPython rp2 포트는 `enable = 1` 뒤에만 `data_cmd`를 쓴다. 그래서 SDK·MicroPython 경로는 이전과 같다.

- 1a567f2: I2C `IC_DMA_CR`(0x88), `IC_DMA_TDLR`(0x8c), `IC_DMA_RDLR`(0x90)을 구현하고 DMA 요청(DREQ)을 낸다(데이터시트 §4.3.17).

  - 수정 전: 세 레지스터는 읽으면 `0xffffffff`였고 쓰기는 무시됐다. I2C DREQ를 내지 않아 DREQ_I2Cn_TX·RX로 페이싱하는 DMA 채널이 진행하지 않았다.
  - 수정 후: `IC_DMA_CR`의 `TDMAE`(비트 1)·`RDMAE`(비트 0)와 `IC_DMA_TDLR`·`IC_DMA_RDLR`(각 4비트)을 저장하고 읽는다. 리셋값은 0이다.
  - TX DREQ는 `TDMAE`가 1이고 TX FIFO 수준이 `DMATDL` 이하일 때 선다. RX DREQ는 `RDMAE`가 1이고 RX FIFO 수준이 `DMARDL`+1 이상일 때 선다.
  - 타입 변경: `RPI2C` 생성자가 네 번째 인자 `{ tx, rx }`(DREQ 채널 번호)를 받는다. `RP2040`이 만드는 `i2c[0]`·`i2c[1]`에는 영향이 없다.

- 0e2bbe2: I2C 마스터 주소 단계의 7-bit 마스크와 General Call을 데이터시트에 맞춘다(이슈 #55, 데이터시트 표 475, 표 484, 표 503, §4.3.6.4). PR #56 참고.

  - 수정: 7-bit 모드에서는 `IC_TAR` bit 6:0만 `onConnect`에 넘긴다. 이전에는 bit 7:0을 넘겨 0x80 이상의 주소가 나갔다.
  - 수정: General Call(`IC_TAR.SPECIAL`=1, `GC_OR_START`=0)은 bit 9:0을 무시하고 주소 0x00, 쓰기 모드로 연결한다. 아무도 ACK하지 않으면 `ABRT_GCALL_NOACK`를 세운다. SPECIAL을 지울 때까지 General Call 모드에 남는다.
  - 수정: General Call을 보낸 뒤 읽기 명령은 읽지 않고 `ABRT_GCALL_READ`로 abort한 뒤 STOP을 낸다. 첫 명령이 읽기여도 General Call 주소(쓰기)를 먼저 보낸다.
  - 해석: `ABRT_GCALL_READ`는 실행하지 않은 읽기 명령과 그 뒤 명령을 TX FIFO에서 비우고 `TX_FLUSH_CNT`에 센다. 주소 NACK가 첫 명령을 세는 것과 같은 기준이다.
  - 해석: 첫 명령이 읽기이고 General Call에 아무도 ACK하지 않으면 주소 단계에서 끝나므로 `ABRT_GCALL_NOACK`만 세운다.
  - 가정: 읽기 명령에 RESTART가 붙어도 General Call 주소를 다시 보내지 않고 abort한다. 표 503 문장만으로는 반복 START 전후를 정할 수 없다.
  - 가정: SPECIAL=0이면 bit 9:0이 0이어도 일반 7-bit 주소로 보고 NACK에 `ABRT_7B_ADDR_NOACK`를 세운다. 표 475 SPECIAL=0 "use IC_TAR normally"와 표 503 bit 0 "the address sent was not acknowledged"를 따른다. 버스에 나가는 바이트는 General Call 주소와 같은 0x00 쓰기이고 실물은 확인하지 않았다. 이전에는 주소 0을 General Call로 보고 `ABRT_GCALL_NOACK`를 세웠다.
  - 가정: START BYTE(SPECIAL=1, GC_OR_START=1)는 START BYTE와 반복 START를 모델링하지 않고 IC_TAR 주소 연결로 근사한다. §4.3.6.4는 START BYTE 뒤 RESTART를 내고, 표 484 RESTART_DET Note는 START BYTE 전송에서 RESTART가 주소 필드보다 먼저 온다고 쓴다. `ABRT_SBYTE_ACKDET`·`ABRT_SBYTE_NORSTRT`는 세우지 않는다.
  - 영향: pico-sdk는 7비트 주소만 쓰고 SPECIAL을 켜지 않는다. 그래서 SDK 경로는 이전과 같다.

- f1b72da: I2C raw 인터럽트 `TX_EMPTY`·`RX_FULL`이 FIFO 수준과 `IC_ENABLE`을 따르고, `IC_ENABLE`=0이 상태 비트를 지운다(이슈 #45, 데이터시트 표 484).

  - 수정: `TX_EMPTY`는 I2C가 켜져 있고 TX FIFO 수준이 `IC_TX_TL` 이하일 때 1이다. `IC_CON.TX_EMPTY_CTRL`이 켜져 있으면 마지막으로 꺼낸 명령의 전송도 끝나야 한다(pico-sdk `i2c_init()`이 켠다). 이전에는 `IC_ENABLE`=1 직후 빈 FIFO에서도 0이었고, I2C를 끈 뒤에도 1로 남았다. 주소 NACK로 TX FIFO를 비운 뒤에도 0이었다.
  - 수정: `RX_FULL`은 I2C가 켜져 있고 RX FIFO 수준이 `IC_RX_TL`보다 클 때 1이다. 수준이 `IC_RX_TL` 이하가 되거나 `IC_RX_TL`을 올리면 꺼진다. 이전에는 `IC_DATA_CMD`를 한 번 읽으면 수준과 관계없이 꺼졌고, I2C를 끈 뒤에도 남았다.
  - 수정: `IC_ENABLE`=0은 `TX_OVER`·`RX_OVER`·`RX_UNDER`·`ACTIVITY`·`GEN_CALL`을 지운다. `TX_ABRT`·`START_DET`·`STOP_DET`는 남는다. IRQ 라인은 위 값과 `IC_INTR_MASK`로 다시 계산한다.
  - 한계: 꺼진 동안의 상태 머신 활동은 보지 않는다. `IC_ENABLE`=0을 쓰면 `TX_EMPTY`는 바로 0이 되고 상태 비트도 바로 지운다. 진행 중이던 외부 콜백(`completeWrite()` 등)은 계속 실행된다.
  - 한계: 꺼진 동안 늦게 온 읽기 데이터는 RX FIFO에 들어간다.

- 4a6c492: I2C `IC_SDA_HOLD`·`IC_SDA_SETUP`·`IC_SLV_DATA_NACK_ONLY`를 저장하고 `IC_TAR` bit 11:0을 저장한다(이슈 #52, 데이터시트 표 475, 표 502, 표 504, 표 508).

  - 수정: `IC_SDA_HOLD`는 리셋값 0x00000001을 갖고 bit 23:0을 저장한다. 이전에는 값을 저장하지 않아 읽기가 늘 1이었다. 쓴 값의 bit 0이 0이면 "Unimplemented write to IC_SDA_HOLD" 경고가 났다(pico-sdk `i2c_set_baudrate()`, 125 MHz·400 kHz에서 38). bit 0이 1이면 경고 없이 무시됐다.
  - 수정: `IC_SDA_SETUP`(리셋값 0x64, bit 7:0)과 `IC_SLV_DATA_NACK_ONLY`(리셋값 0, bit 0)를 구현한다. 이전에는 미구현 레지스터 경고를 냈다.
  - 수정: 세 레지스터는 `IC_ENABLE[0]`=1일 때 쓰기를 무시한다. #50의 설정 레지스터 보호와 같은 경로다.
  - 수정: `IC_TAR`는 bit 11:0(SPECIAL, GC_OR_START 포함)을 저장한다. 주소 단계에서 이 비트를 쓰는 방법은 #55에서 정한다.
  - 변경: 공개 필드 `RPI2C.targetAddress`는 `IC_TAR` bit 11:0 값을 담는다. 주소만 필요하면 `& 0x3ff`를 쓴다.
  - 한계: SDA hold·setup 타이밍, slave NACK은 모델링하지 않는다. `IC_SDA_SETUP`의 최솟값 2는 하드웨어 보정 문구가 없어 쓴 값을 그대로 저장한다.
  - 가정: `IC_SLV_DATA_NACK_ONLY`는 slave 비활성 조건(`IC_STATUS[6]`=0)도 요구한다(표 504). slave 활동을 모델링하지 않아 `IC_ENABLE[0]`만 검사한다.
  - 영향: pico-sdk `i2c_set_baudrate()`는 `enable = 0` 뒤에 `IC_SDA_HOLD`의 TX_HOLD만 XOR 별칭으로 바꾼다. 이제 이 값이 저장되고 RX_HOLD는 남는다.

- 57ee461: I2C `IC_INTR_MASK`와 SPI `SSPRIS.TXRIS`의 리셋값을 데이터시트에 맞춘다(이슈 #44, 데이터시트 표 483, 표 524).

  - 수정: I2C `IC_INTR_MASK`는 생성 직후와 `reset()` 뒤 0x8ff(M_GEN_CALL, M_RX_DONE~M_RX_UNDER)를 읽는다.
  - 수정: I2C `IC_INTR_MASK` 쓰기가 bit 12:0을 저장하고 IRQ 라인을 다시 계산한다. 이전에는 쓰기를 무시해 마스크가 늘 0이었고, `IC_INTR_STAT`와 IRQ 라인에 인터럽트가 나타나지 않았다.
  - 수정: SPI `SSPRIS`는 생성 직후와 `reset()` 뒤 TXRIS(0x8)를 읽는다. TX FIFO가 비어 반 이하이기 때문이다. `SSPMIS`와 IRQ 라인도 이 값으로 계산한다.
  - 변경 없음: PLL `CS.LOCK`은 이전처럼 1로 읽는다. 리셋 직후 클록을 125 MHz로 두는 모델의 가정과 맞다.

- 0778d4c: I2C TX abort의 FIFO 처리와 `IC_TX_ABRT_SOURCE` 읽기를 데이터시트에 맞춘다(이슈 #54, 데이터시트 표 484, 표 498, 표 503, §4.3.10.4).

  - 수정: TX abort는 TX FIFO와 함께 RX FIFO도 비운다. ABORT로 인한 abort도 같다. 이전에는 TX FIFO만 비웠다. 그래서 NACK 전에 받은 값이 다음 읽기에 섞일 수 있었다.
  - 수정: TX_ABRT가 서 있는 동안 `IC_DATA_CMD` 쓰기는 TX FIFO에 들어가지 않는다. `IC_CLR_TX_ABRT`를 읽어 TX_ABRT를 지우면 다시 받는다. 이전에는 abort 직후 새 명령을 받아 전송했다.
  - 수정: `IC_TX_ABRT_SOURCE`를 직접 읽어도 값이 바뀌지 않는다. 이전에는 bit 9 외의 비트가 지워졌다. 지우기는 `IC_CLR_TX_ABRT`·`IC_CLR_INTR` 읽기만 한다.
  - 수정: `IC_ENABLE`=0이면 `TX_FLUSH_CNT`가 0이 된다. 원인 비트는 남는다.
  - 수정: 진행 중인 전송이 없을 때(Idle) ABORT를 쓰면 TX FIFO를 비우고 TX_ABRT(`ABRT_USER_ABRT`)를 세운 다음 ABORT를 0으로 둔다. `TX_CMD_BLOCK`으로 멈춘 명령도 비우고 그 수를 `TX_FLUSH_CNT`에 쓴다. 이전에는 ABORT만 0으로 두고 TX_ABRT를 세우지 않았다.
  - 가정: Idle ABORT의 TX_ABRT는 실물에서 확인하지 않았다. §4.3.10.4.1 4단계의 `M_TX_ABRT` 대기가 끝나도록 세운다.
  - 가정: `IC_CLR_INTR` 읽기도 TX_ABRT를 지우므로 flushed 상태를 같이 푼다(표 487).
  - 가정: 비활성화는 flushed 상태를 풀지 않는다. 표 484는 `IC_CLR_TX_ABRT` 읽기만 해제 조건으로 쓴다.
  - 가정: ENABLE을 끄는 같은 쓰기에 ABORT를 쓰면 Idle ABORT는 무시한다.
  - 영향: pico-sdk `i2c_write_blocking_internal()`·`i2c_read_blocking_internal()`은 abort 뒤 `tx_abrt_source`를 읽고 `clr_tx_abrt`를 읽은 다음 다음 전송을 시작한다. 그래서 타임아웃이 없으면 SDK 경로의 다음 전송은 이전과 같다.

- cbf9bed: `ConsoleLogger` 로그 시각의 밀리초를 앞을 0으로 채운 세 자리로 쓴다. 이전에는 12 ms를 `.12 `로, 5 ms를 `.5 `로 써서 `.120`·`.500`과 구별할 수 없었다.
- 36d9951: `MSR`이 PSR 계열 특수 레지스터에 APSR 플래그만 쓴다(이슈 #43 리뷰, ARMv6-M `MSR`).

  - 수정: `MSR IPSR`·`MSR XPSR`이 IPSR을 바꾸지 않는다. 이전에는 쓴 값의 하위 6비트를 IPSR에 넣었다. 처리기 반환이 끝낼 예외와 NVIC의 처리 중 IRQ 기록이 어긋날 수 있었다.
  - 수정: `MSR IAPSR`·`MSR EAPSR`이 APSR 플래그(N·Z·C·V)를 쓴다. 이전에는 쓰지 않고 경고만 남겼다.
  - 변경 없음: `MSR EPSR`·`MSR IEPSR`은 아무것도 쓰지 않는다. GDB의 xPSR 쓰기는 이전처럼 IPSR도 바꾼다.
  - 가정: SYSm 0~3은 APSR 플래그만 쓰고 IPSR·EPSR 쓰기는 무시한다. ARM 원문은 확인하지 않았고 ARMv6-M `MSR` 동작의 해석이다.

- 5b95519: NVIC `ICPR`과 IRQ 예외 진입이 하드웨어 IRQ의 pending을 지우고, ICSR의 pending 표시가 enable 레지스터를 반영한다(이슈 #41, ARMv6-M NVIC, 데이터시트 표 106).

  - 수정: `ICPR` 쓰기는 쓴 비트의 pending을 지운다. 라인이 high인 레벨 IRQ는 다시 pending이 된다. 이전에는 IRQ 0~24의 pending을 지우지 못했다. 하드웨어 IRQ 중 RTC(IRQ 25)만 라인과 관계없이 지웠다. 그래서 `ISPR`로 세운 하드웨어 IRQ를 `irq_clear()`로 지울 수 없었다.
  - 수정: IRQ 예외 진입이 그 IRQ의 pending을 지운다. 이전에는 하드웨어 IRQ의 pending을 남겨 `ISPR`로 세운 IRQ가 처리기에서 돌아온 뒤 다시 들어갔다.
  - 수정: ICSR `VECTPENDING`이 enable되지 않은 IRQ의 번호를 보고하지 않는다. PRIMASK는 이전처럼 반영하지 않는다(표 106).
  - 수정: ICSR `ISRPENDING`은 enable된 외부 IRQ의 pending만 센다. 이전에는 PendSV·SysTick·SVCall pending과 enable되지 않은 IRQ도 셌다.
  - 가정: `ISRPENDING`도 `VECTPENDING`처럼 enable 레지스터를 반영한다. 표 106은 "External interrupt pending flag"라고만 쓴다.
  - 변경 없음: #37 깨우기 경로와 #38 리셋 초기화는 그대로다. 라인 레벨과 pending의 관계는 이슈 #43의 변경을 따른다.

- bcdf7be: NVIC IRQ pending을 래치로 다룬다(이슈 #43, ARMv6-M NVIC). 이전에는 IRQ 라인이 low로 내려가면 pending을 지웠다. 그래서 `irq_set_pending()`으로 세운 pending이 무관한 주변장치 레지스터 쓰기 뒤 사라졌다. 예: TIMER `INTE` 쓰기가 네 알람 라인을 모두 다시 써서 `ISPR`의 TIMER_IRQ_1이 지워졌다. 인터럽트를 막은 동안 들어온 짧은 펄스도 사라졌다.

  - 수정: 라인이 high이고 IRQ가 처리 중이 아니면 pending이 된다. 라인이 내려가도 pending은 남는다. pending은 예외 진입이나 `ICPR` 쓰기만 지운다.
  - 수정: 처리기에서 돌아올 때 라인이 여전히 high이면 다시 pending이 된다. 처리 중에는 라인이 high여도 pending이 되지 않는다. #41의 "진입할 때 라인이 high면 다시 pending" 근사를 이 규칙으로 바꾼다.
  - 수정: IRQ 진입이 HardFault로 승격하거나 lockup으로 끝나면 그 IRQ는 pending으로 남는다.
  - 동작 변경: 주변장치가 라인을 올렸다 내리기 전에 CPU가 받지 못한 IRQ도 처리기가 한 번 실행된다.
  - 가정: 처리 중에도 라인의 상승 에지는 pending을 세운다. 같은 high 레벨을 다시 쓰는 것은 에지가 아니다.
  - 가정: `ICPR`은 처리 중이 아니고 라인이 아직 high인 IRQ의 pending을 바꾸지 않는다. 라인이 low이거나 처리 중인 IRQ의 pending은 지운다.
  - 가정: ARM ARM 원문은 확인하지 않았다. 래치, 반환 시 재확인, 위 두 규칙은 Cortex-M0+ Generic User Guide 4.2.9.1의 레벨 인터럽트 설명에 근거한 해석이다.

- c17f383: PIO autopull이 OUT 밖에서 OSR을 다시 채우는 백그라운드 autopull을 구현한다(이슈 #34, 데이터시트 §3.5.4.2). 이전에는 OUT이나 PULL을 실행할 때만 채웠다. 그래서 OUT 없이 `MOV x, osr`나 `JMP !OSRE`로 OSR을 보는 프로그램이 하드웨어와 다른 값과 분기를 봤다.

  - 추가: autopull이 켜져 있으면 상태 머신 사이클이 끝날 때마다 OSR 카운트가 `PULL_THRESH` 이상이고 TX FIFO가 비어 있지 않은지 본다. 조건이 맞으면 TX FIFO에서 OSR을 채우고 카운트를 0으로 만든다. delay 사이클과 멈춘 명령의 사이클도 포함한다.
  - 추가: OUT이 시프트로 카운트를 임계값에 닿게 하면 같은 사이클에 다시 채운다. `SMx_INSTR`로 주입한 OUT도 같다.
  - 변경 없음: `MOV`·`PULL`로 채운 OSR은 카운트가 0이라 덮어쓰지 않는다. autopull 중 카운트가 임계값 아래인 `PULL`은 이전처럼 no-op이다.
  - 가상 시계 구동에서 delay 중 TX FIFO에 데이터가 들어오면 다음 상태 머신 사이클에 채운다. FIFO가 가득 차 있었다면 TX DREQ와 TXNFULL 인터럽트도 그 사이클에 바뀐다.
  - 가정: 멈춘 WAIT·IRQ·PUSH 사이클도 OUT 사이클이 아니므로 채운다. §3.5.4.2 의사코드는 OUT이 아닌 사이클 전체에 적용된다.
  - 한계: 빈 OSR에서 실행한 OUT은 이전처럼 채우기와 출력을 한 사이클에 한다. 하드웨어는 채우는 사이클에 멈추고 다음 사이클에 출력한다.

- 7000602: PIO가 `setTimeout` 대신 가상 시계(`SimulationClock`)로 진행하고 CLKDIV와 delay를 반영하도록 고친다(이슈 #23). OUT/MOV EXEC의 대상 명령도 다음 사이클에 실행한다(이슈 #31 남은 항목).

  - 수정: 상태 머신마다 CLKDIV 분주기를 둔다. 분주기는 clk_sys 사이클마다 256을 더하고 INT×256+FRAC에 닿으면 빼며 클록 인에이블을 낸다. `INT=0`은 65536이다(표 390). 상태 머신은 클록 인에이블이 나온 사이클에만 한 사이클을 실행한다. 이전에는 CLKDIV를 무시하고 호스트 타이머 속도로 돌았다.
  - 수정: 명령 delay와 side-set 뒤 남은 delay 비트를 반영한다. delay는 멈춘 명령이 풀린 사이클 뒤에 시작한다(§3.2.4). 멈춘 명령이 풀리는 사이클에는 다음 명령을 실행하지 않는다.
  - 수정: OUT/MOV EXEC는 한 사이클에 실행하고 대상 명령은 다음 사이클에 실행한다. OUT/MOV EXEC 자체의 delay는 무시하고 대상 명령의 delay는 적용한다(§3.4.5.2).
  - 수정: `CTRL.CLKDIV_RESTART`가 분주기 위상을 0으로 되돌린다. `CTRL.SM_RESTART`는 남은 delay와 대기 중인 EXEC 명령도 지운다(§3.5.7).
  - 변경: PIO 진행이 `Simulator`의 가상 시계를 따른다. WFI로 시계를 건너뛰어도, clk_sys가 바뀌어도, dormant로 시계가 멈춰도 같은 시계로 맞는다. `CTRL` 쓰기가 상태 머신을 동기 실행하던 동작은 없어졌다. 상태 머신을 진행하려면 가상 시계를 진행해야 한다.
  - 가정: 분주기 누산값은 0에서 시작한다. 분주기는 `SM_ENABLE`과 무관하게 흐른다(`CTRL.CLKDIV_RESTART` 설명). 첫 클록 인에이블이 나오는 사이클은 데이터시트에 없다. 이 구현에서는 누산값이 CLKDIV에 닿는 사이클이다.
  - 가정: 외부 이벤트(CPU의 FIFO·IRQ 접근, 다른 상태 머신의 IRQ, 입력 변화)가 멈춘 명령을 풀면 다음 사이클이 그 명령의 마지막 사이클이고 delay는 그 뒤에 시작한다. `SMx_INSTR`로 주입한 명령은 분주기와 delay를 무시하고 즉시 실행하며, 주입한 OUT/MOV EXEC의 대상 명령도 즉시 실행한다(§3.5.7).

- fb2dd06: PIO `SHIFTCTRL.FJOIN_TX`·`FJOIN_RX`가 FIFO 깊이를 바꾸도록 고친다(이슈 #18, upstream `wokwi/rp2040js #72`). 이전에는 SHIFTCTRL 값을 저장만 하고 FIFO를 4칸으로 고정했다.

  - 수정: `FJOIN_TX`(bit 30)를 켜면 TX FIFO가 8칸, RX FIFO가 0칸이다. `FJOIN_RX`(bit 31)는 반대다. 두 비트를 모두 켜면 두 FIFO 모두 0칸이다. 0칸 FIFO는 FSTAT에서 FULL과 EMPTY가 함께 켜진다(표 392, §3.5.3).
  - 수정: FJOIN 비트가 바뀌면 두 FIFO의 내용을 버린다(표 392). 같은 값을 다시 쓰거나 FJOIN 밖의 필드만 바꾸면 비우지 않는다.
  - 수정: FIFO 깊이가 바뀌면 FSTAT, FLEVEL, INTR, NVIC, DMA DREQ가 새 상태를 반영한다.
  - 수정: `pio.spec.ts`의 `FJOIN_RX` 상수가 bit 30(실제로는 FJOIN_TX)이었다. 표 392에 맞춰 이름을 고친다.
  - 추가: 내부 `FIFO`에 `capacity`를 둔다. 기본값은 버퍼 크기와 같아 UART·SPI·I2C·ADC·CDC 동작은 그대로다. `capacity`를 바꾸면 저장된 항목을 버린다.
  - 가정: 0칸 FIFO에서 `TXF` 쓰기는 FDEBUG.TXOVER, `RXF` 읽기는 FDEBUG.RXUNDER를 세운다. 데이터시트가 직접 쓰지 않으며 가득 찬·빈 FIFO와 같은 경로를 따른다.
  - 가정: SM 재시작(CTRL.SM_RESTART)은 SHIFTCTRL의 FJOIN을 건드리지 않는다.

- 3fb6a8e: PIO의 `SMx_INSTR` 주입 명령과 OUT/MOV EXEC 명령이 PC를 §3.5.7대로 처리하도록 고친다(이슈 #31).

  - 수정: `SMx_INSTR`로 실행한 WAIT가 즉시 만족되거나 멈췄다 풀려도 PC가 1 늘지 않는다. 이전에는 PC가 늘어 다음 명령으로 넘어갔다.
  - 수정: 프로그램 메모리 명령이 멈춘 동안 멈추는 명령을 `SMx_INSTR`로 주입해도, 주입한 명령이 끝난 뒤 멈췄던 프로그램 명령을 건너뛰지 않고 다시 실행한다.
  - 수정: OUT/MOV EXEC로 실행한 명령은 EXEC 사이클에 PC를 다음 명령으로 넘긴다. 대상 명령이 멈추면 `SM_RESTART`나 `SMx_INSTR`로 취소해도 OUT/MOV EXEC를 다시 실행하지 않는다. 멈춤이 풀려도 PC를 다시 진행하지 않는다. 대상 명령이 JMP 등으로 PC를 바꾸면 그 값을 쓴다.
  - 수정: autopull로 멈춘 OUT EXEC가 풀리면 대상 명령을 바로 실행한다. 이전에는 프로그램의 다음 명령을 먼저 실행했고, `SMx_INSTR`로 주입한 경우 대상 명령이 실행되지 않고 남았다.
  - 수정: autopull로 멈춘 OUT PC가 풀리면 PC는 OSR에서 꺼낸 값이다. 이전에는 그 값에서 1 더 진행했다.
  - 변경 없음: `SMx_INSTR`로 주입한 JMP는 PC를 바꾼다. 그 밖의 프로그램 메모리 명령의 PC 처리는 그대로다.
  - 가정: `SMx_INSTR`로 주입한 OUT/MOV EXEC는 PC를 진행시키지 않고, 그 안에서 EXEC로 실행한 명령이 멈춰도 같다. §3.5.7은 INSTR이 PC를 진행시키지 않는다고만 쓴다.

- 8fe8546: PIO non-blocking PULL·PUSH의 `FDEBUG` STALL 플래그를 데이터시트에 맞춘다(이슈 #28).

  - non-blocking PULL은 빈 TX FIFO에서 `TXSTALL`을 세우지 않는다. 데이터시트는 blocking PULL과 autopull OUT의 멈춤만 정의한다.
  - non-blocking PUSH가 가득 찬 RX FIFO에서 세운 `RXSTALL`은 write-1-to-clear로 지워진다. 상태 머신은 멈추지 않았고, 버려진 데이터는 한 번의 사건이다(§3.4.6.2).
  - 가정: non-blocking PULL이 `TXSTALL`을 세우지 않는다는 근거는 데이터시트가 `RXSTALL`에만 non-blocking 문장을 둔 비대칭이다. 실물 하드웨어로 확인하지 않았다.

- d57ad7c: PIO 핀 범위가 GPIO31을 넘으면 GPIO0으로 이어지고, pad OD가 켜진 핀은 리스너에 입력 상태로 알린다.

  - PIO: `OUT`·`SET`·side-set의 핀 범위가 GPIO31 다음 GPIO0으로 이어진다(§3.5.6.1). 이전에는 넘친 비트가 사라졌고, `OUT_COUNT`가 32이면 `OUT_BASE`와 관계없이 회전하지 않았다.
  - GPIO: `GPIOPin.value`와 리스너 알림이 pad OD(표 346)를 반영한다. 이전에는 OD가 켜져도 출력 상태로 알렸다. 입력 값 계산은 이미 OD를 반영하고 있었다.

- aca45fd: PIO `PULL`이 IfEmpty 비트를 따르게 한다(이슈 #39, 데이터시트 §3.4.7.2). 이전에는 `PULL`이 IfEmpty 비트를 읽지 않았다. autopull이 꺼져 있으면 출력 시프트 카운트가 `PULL_THRESH`에 닿기 전에도 `pull ifempty`가 TX FIFO에서 꺼냈다. 그래서 OSR에 남은 데이터를 버리고 FIFO 데이터를 먼저 소비했다.

  - 수정: IfEmpty=1이면 카운트가 `PULL_THRESH` 미만일 때 OSR·TX FIFO·카운트를 바꾸지 않는다. autopull이 꺼져 있어도 같다. 이때 TX FIFO가 비어도 blocking PULL은 멈추지 않고 non-blocking PULL은 X를 복사하지 않는다.
  - 변경 없음: 카운트가 임계값 이상이면 IfEmpty=0과 같다. TX FIFO에서 꺼내고, 비어 있으면 Block=1은 멈추고 Block=0은 X를 OSR에 복사한다. autopull이 켜져 있으면 IfEmpty와 관계없이 카운트가 임계값 미만인 PULL은 no-op이다.

- 9a8ea90: PIO `PUSH`의 IfFull 비트가 autopush 설정과 관계없이 동작하게 한다(데이터시트 §3.4.6.2). 이전에는 autopush가 켜져 있을 때만 IfFull을 적용했다. autopush가 꺼져 있으면 `push iffull`이 입력 시프트 카운트가 `PUSH_THRESH`에 닿기 전에도 ISR을 RX FIFO에 넣고 ISR을 지웠다. RX FIFO가 가득 차 있으면 block은 멈추고 noblock은 `FDEBUG.RXSTALL`을 세웠다.

  - 수정: IfFull=1이면 카운트가 `PUSH_THRESH` 미만일 때 ISR·RX FIFO·카운트를 바꾸지 않는다. RX FIFO가 가득 차도 멈추거나 `RXSTALL`을 세우지 않는다. `PUSH_THRESH` 0은 32로 읽는다.
  - 변경 없음: IfFull=0 `PUSH`와 카운트가 임계값 이상인 `push iffull`은 이전과 같다. no-op인 `PUSH`도 side-set과 delay를 적용한다.

- b8a4684: PIO 멈춤 취소 경로와 autopull 중 PULL 동작을 데이터시트에 맞춘다(이슈 #30).

  - 수정: `CTRL.SM_RESTART`가 멈춘 명령의 `EXECCTRL.EXEC_STALLED`와 해당 머신의 FDEBUG `TXSTALL`·`RXSTALL` 래치를 지운다. 이전에는 `EXEC_STALLED`가 1로 남고 FDEBUG를 W1C로 지운 뒤에도 `TXSTALL`이 다시 세워졌다(§3.5.7).
  - 수정: `SMx_INSTR` 쓰기가 멈춘 명령을 취소하고 새 명령으로 대체한다. 멈춘 INSTR 위에 NOP을 쓰면 `EXEC_STALLED`가 풀리고, 이후 TX 쓰기가 취소된 PULL로 소비되지 않는다(§3.5.7).
  - 수정: FJOIN 변경처럼 CPU의 FIFO 접근 없이 멈춤이 풀려도 `TXSTALL`·`RXSTALL` 래치를 지운다. 이전에는 RX를 읽을 때까지 `RXSTALL`을 W1C로 지울 수 없었다.
  - 수정: autopull이 켜져 있으면 OSR이 가득 찬 동안 `PULL`은 IfEmpty 비트와 관계없이 no-op이다. 이전에는 IfEmpty 0인 `PULL`이 OSR의 데이터를 버리고 TX FIFO에서 새 워드를 꺼냈다(§3.4.7.2 Note, §3.5.4.2).
  - 가정: "OSR이 가득 찼다"는 출력 시프트 카운트가 `PULL_THRESH` 미만인 상태로 본다. 하드웨어는 카운트가 임계값에 닿으면 백그라운드 autopull로 OSR을 다시 채우기 때문이다. 에뮬레이터는 OUT 밖의 백그라운드 autopull을 구현하지 않아 카운트가 임계값 이상이면 `PULL`이 TX FIFO를 꺼낸다.
  - 가정: 프로그램 메모리의 PULL이 멈춘 동안 INSTR을 쓰면 PC는 그대로이므로 INSTR 실행 뒤 같은 PULL이 다시 실행되어 멈춘다. 실물에서 확인하지 않았다.

- 2080da6: PWM B 입력이 FUNCSEL이 PWM이 아닌 GPIO의 입력 레벨도 읽던 문제를 고친다(이슈 #29). 채널의 B 입력은 FUNCSEL이 PWM인 B 핀(GPIO 2n+1, 16+2n+1)의 입력만 OR한다(데이터시트 §4.5.2 Table 536 아래, §2.19.2).

  - 수정 전: PWM이 아닌 다른 B 핀이 high이면 에지 모드가 에지를 세지 못했다. B 핀이 하나도 PWM으로 선택되지 않아도 게이트 모드가 카운트했다.
  - 수정 후: 선택되지 않은 핀은 low로 본다.
  - GPIOx_CTRL 쓰기로 B 핀의 FUNCSEL이나 INOVER가 바뀌면 B 게이트·에지를 다시 계산한다. high인 B 핀을 PWM으로 선택하면 게이트가 열리고 상승 에지 모드는 에지 하나를 센다.
  - 가정: B 핀이 하나도 선택되지 않았을 때 B 입력은 0이다(데이터시트에 명시된 문장은 없다).

- 9243a9a: PWM: 채널 B 핀 입력 모드(`DIVMODE` = 게이트·상승 에지·하강 에지)에서 B 핀 입력 변화를 반영한다. 이전에는 방향 검사가 비트 AND 대신 논리 AND(`&&`)로 되어 있었다. 리셋 직후부터 모든 B 핀 입력을 무시했다.
- 7810a76: PWM 카운터가 시간이 아니라 직접 움직이는 경로(DIVMODE 상승·하강 에지 모드, `CSR.PH_ADV`)에서 wrap 인터럽트, CC 갱신, A·B 출력이 나오지 않던 문제를 고친다(이슈 #25).

  - 수정: 에지 모드에서 카운터가 TOP을 지나 0으로 돌아오면 wrap 인터럽트(INTR, DREQ)를 내고 CC·TOP 사본을 갱신한다(§4.5.2.7).
  - 수정: `PH_ADV`로 카운터가 0으로 돌아오면 같은 쓰기에서 wrap을 처리한다. 일반 모드와 phase-correct 모두 해당한다(§4.5.2.8).
  - 수정: 에지 모드와 B 게이트 모드에서도 EN이 켜져 있으면 A·B 출력을 카운터 < CC 비교로 맞춘다(§4.5.2.1, §4.5.2.5). 이전에는 `timer.enable`이 꺼진 채널의 출력이 갱신되지 않았다.
  - 수정: `PH_ADV`·`PH_RET`은 같은 쓰기로 바뀐 `PH_CORRECT`·DIVMODE에서 센다.
  - 수정: wrap 직후 `PH_RET`을 쓰면 카운터가 한 칸 뒤에 다시 0을 넘어도 wrap 인터럽트·DREQ·CC 갱신을 다시 내지 않는다. 하드웨어의 `PH_RET`은 다음 펄스를 지워 카운터를 0에 한 칸 더 머물게 한다(§4.5.2.8).
  - 수정: 에지 모드에서 EN이 꺼져 있으면 B 핀 에지를 세지 않는다(§4.5.2.5, 그림 113).
  - 가정: `PH_RET`으로 0에서 TOP으로 돌아가는 것은 wrap이 아니다. 인터럽트를 내지 않는다.
  - 가정: B 게이트 모드에서 B가 low여서 카운터가 멈춘 동안에도 출력은 현재 카운터와 CC의 비교 결과를 따른다.
  - `Timer32.advance()`는 카운터가 앞으로 가다 한 주기를 넘으면 `true`를 돌려준다. 이 클래스는 공개 진입점에서 내보내지 않는다.

- e845488: PWM `EN`(0xa0) 레지스터 읽기가 항상 0이던 문제를 고친다(이슈 #27). 채널의 `CSR.EN`과 같은 물리 비트를 읽는다(데이터시트 §4.5.3 Table 543).

  - 수정 전: `EN`의 원자적 SET·CLR·XOR이 읽은 값 0에 쓴 값을 합쳐 다시 써서, 한 채널을 켜면 이미 켜진 다른 채널이 꺼졌다. `pwm_set_mask_enabled()` 같은 SDK 호출이 이 경로를 쓴다.
  - 수정 후: `EN`을 읽으면 채널 n의 `CSR.EN`이 bit n에 나온다. 원자적 쓰기는 지정한 채널만 바꾼다.
  - 가정: `EN` 쓰기는 8개 채널 모두에 `CSR.EN`을 다시 적용한다. 이미 켜진 채널에 켜기를 반복해도 카운터, phase-correct 방향, 에지 모드 분주 누적, 출력은 바뀌지 않는다.

- 10257a7: PWM phase-correct 모드의 출력·주기·wrap 인터럽트를 데이터시트에 맞춘다(이슈 #17, upstream `wokwi/rp2040js #149`). 이전에는 `CSR.PH_CORRECT=1`이면 출력이 한 번도 high가 되지 않았고, 주기와 인터럽트 횟수도 틀렸다.

  - 수정: phase-correct 주기를 (TOP+1)×2×DIV 사이클로 계산한다(§4.5.2.6). TOP=1000, DIV=1이면 2002 사이클이다. 카운터는 TOP과 0에서 각각 두 사이클씩 머문다.
  - 수정: phase-correct 출력은 일반 모드와 같이 카운터 < CC이면 high다. 올라갈 때와 내려갈 때 모두 적용하고 채널 A·B, `A_INV`·`B_INV`에 적용한다(§4.5.2.1, 그림 107).
  - 수정: phase-correct wrap 인터럽트는 카운터가 0으로 돌아올 때만 난다(§4.5.2.7). TOP=1000, DIV=1이면 8008 사이클 동안 4회다.
  - 수정: 일반 모드에서 enable 직후 CC > 0이면 카운터 0에서 출력이 high다. 이전에는 첫 주기가 끝나는 시점(TOP+1 사이클)까지 low였다.
  - 추가: 실행 중인 채널의 카운터가 바뀌면(enable, `CTR` 쓰기, `PH_ADV`·`PH_RET`, 모드 전환) 출력을 카운터와 CC의 비교 결과에 맞춘다.
  - 수정: 실행 중 `A_INV`·`B_INV`를 바꾸면 다음 알람을 기다리지 않고 출력에 바로 반영한다.
  - 수정: phase-correct에서 카운터가 내려가는 중에 EN을 껐다 켜거나, `DIV`를 쓰거나, 시스템 클럭이 바뀌거나, B 핀 level 모드로 멈췄다 다시 세도 방향이 유지된다. 이전에는 다시 올라가기 시작했다.
  - 근거: CC·TOP 사본은 카운터가 0에서 0으로 넘어가는 시점에 갱신된다(§4.5.2.3). 따라서 0은 두 사이클 머문다.
  - 가정: 카운터가 TOP에서 방향을 바꿀 때도 TOP을 두 사이클 센다. 주기 공식 (TOP+1)×2와 맞추기 위한 모델이며 데이터시트가 직접 쓰지 않는다.
  - 가정: wrap 인터럽트는 CC·TOP 갱신과 같은 0→0 전환 시점에 난다. TOP=1000, DIV=1이면 첫 인터럽트가 2002 사이클째다.
  - 가정: `CTR` 쓰기는 phase-correct의 카운트 방향을 바꾸지 않는다. 쓴 값이 TOP보다 크면 올라가는 구간으로 둔다.
  - 가정: `CC` 값이 TOP보다 크면 phase-correct 출력은 항상 high다(카운터 < CC가 항상 참).

- 7cb2534: PWM wrap DMA 요청(DREQ)을 wrap마다 한 번만 낸다(데이터시트 §4.5.2.7).

  - 수정 전: 첫 wrap에서 선 요청이 내려가지 않았다. DREQ_PWM_WRAPn으로 페이싱하는 DMA 채널은 첫 wrap 뒤 남은 전송을 한꺼번에 끝냈다.
  - 수정 후: wrap 펄스는 한 사이클짜리 요청이다. 기다리는 DMA 채널은 wrap 한 번에 한 번 전송한다.
  - 이 변경의 한계였던 요청 손실(채널이 시작 전이거나 전송 중일 때)은 DREQ 신용 카운터(`CHn_DBG_CTDREQ`)로 해소했다(`dma-bus-error-credit-pacing`).

- 219a986: `PADS_QSPI` 레지스터가 올바른 QSPI 핀에 연결되도록 고친다. 레지스터 순서는 SCLK, SD0~3, SS인데, 이전에는 `rp2040.qspi` 배열(SCLK, SS, SD0~3) 인덱스로 바로 찾았다. 그래서 SD0(0x08)에 쓴 값이 SS 핀에 들어갔다. QSPI pad 리셋값도 데이터시트 값으로 바꾼다. SD0~3은 `0x52`(풀다운 해제), SS는 `0x5a`(풀업)다. SCLK는 `0x56` 그대로다.
- a54c4b6: 주변장치 레지스터를 데이터시트 표에 맞춘다. 레지스터 선언 표(`RegisterTable`)로 리셋값·쓰기 마스크·접근 종류를 선언하고, 어긋난 블록에만 쓴다. 설계는 `docs/design/19-register-table.md`다.

  - 추가(PPB): AIRCR는 VECTKEY가 0x05FA일 때만 쓴다. SYSRESETREQ는 쓴 코어만 리셋하고, VECTCLRACTIVE는 디버거가 멈춘 코어의 활성 예외를 지운다. 읽으면 상위 16비트가 0xFA05다. CCR(0x208), SHCSR(SVCALLPENDED), MPU(TYPE·CTRL·RNR·RBAR·RASR)를 추가한다. MPU는 값만 저장하고 접근을 검사하지 않는다. 필드와 조건은 데이터시트 표 107~118을 따른다. 데이터시트가 "Reads as Unknown"으로 둔 AIRCR 읽기 상위 16비트(0xFA05)만 ARMv6-M ARM을 따른다.
  - 추가: SYSCFG(PROC_CONFIG·PROC_IN_SYNC_BYPASS·DBGFORCE·MEMPOWERDOWN), USB(USBPHY_DIRECT·OVERRIDE·TRIM), ROSC(PHASE·COUNT), BUSCTRL(BUS_PRIORITY·ACK), XIP_CTRL(STREAM_ADDR·CTR·FIFO), SSI(MWCR·TXFTLR·RXFTLR·DMATDLR·DMARDLR·IMR·ISR·RISR·*ICR), PADS_BANK0(SWCLK·SWD), UART(UARTILPR), I2C(IC_ACK_GENERAL_CALL·IC_CLR_RESTART_DET)가 미구현 경고와 `0xffffffff` 대신 데이터시트의 리셋값을 읽는다. 쓰기 효과가 없는 레지스터가 많다. 목록과 한계는 설계 문서에 있다.
  - 동작 변경: 예약 비트를 저장하지 않는다. 읽으면 0이다. 대상은 PPB VTOR·SHPR2·SHPR3, PLL, IO_BANK0 GPIO CTRL, PADS, PWM CSR·DIV, UARTCR, I2C IC_ENABLE, XOSC CTRL, ADC DIV, CLK_USB_DIV, RTC SETUP, USB, SSI, PIO SM EXECCTRL·SHIFTCTRL이다.
    - 예: PPB VTOR에 `0xffffffff`를 쓰면 `0xffffff00`을 읽는다. PWM CSR의 PH_ADV·PH_RET 비트는 저장하지 않는다.
  - 동작 변경: BUSCTRL `BUS_PRIORITY_ACK`는 리셋값 0이고 `BUS_PRIORITY`를 쓰면 1이 된다. 이전에는 항상 1이었다.
  - 동작 변경: TIMER `DBGPAUSE`의 리셋값은 0x6이다. 이전에는 0x7이었다. 비트 0은 예약이다.

- 0fdb7a1: `RESETS.RESET` 비트를 켜면 그 블록을 리셋하고 `RESET_DONE`이 리셋에서 빠진 블록만 1로 보이게 한다(이슈 #59, 데이터시트 §2.14, 표 203, 표 205).

  - 수정: `RESET` 비트가 0에서 1로 바뀌면 그 블록 주변장치를 리셋값으로 돌린다. 대응은 표 203을 따른다. 이미 1인 비트는 다시 리셋하지 않는다. 이전에는 값만 저장했다. 그래서 pico-sdk `i2c_deinit()`·`spi_deinit()`·`uart_deinit()` 뒤에도 FIFO, 인터럽트, `IC_ENABLE` 같은 상태가 남았다.
  - 수정: `RESET_DONE`은 `RESET`이 0인 블록만 1이다. 이전에는 늘 0x1ffffff였다.
  - 수정: `RESET`은 표 203 리셋값 0x1ffffff(모든 블록이 리셋 상태)에서 시작한다. `reset()` 뒤에도 같다. 이전에는 0이었다.
  - 수정: `bootFromFlash()`는 bootrom B1처럼 TIMER·IO_QSPI·PADS_QSPI만 리셋에서 푼다. 부트 2단계 진입 때 `RESET`은 bootrom 경로와 같은 0x1dffdbf다.
  - 수정: GPIO pad 레지스터는 PADS_BANK0 비트로 리셋한다. IO_BANK0 비트만 켜면 pad는 그대로다.
  - 수정: DMA를 리셋해도 다른 주변장치의 DREQ 레벨은 그대로다. PIO·PWM을 리셋하면 바뀐 핀 출력을 GPIO 리스너에 알린다. PWM 리셋은 출력을 low로 돌린다.
  - 가정: 0→1 쓰기에서 블록이 바로 리셋값이 된다. `RESET`이 0이 되면 `RESET_DONE`이 바로 1이 된다. 리셋 중 레지스터 접근은 막지 않는다.
  - 한계: JTAG·SYSINFO·TBMAN 비트는 바꿀 상태가 없어 아무것도 하지 않는다. WDSEL은 저장만 한다. PLL을 리셋해도 클록 주파수는 마지막 값을 유지한다. TIMER는 리셋 해제가 아니라 리셋을 건 시점부터 다시 센다.

- 64bd720: ROSC(`0x40060000`)를 구현한다(이슈 #15). 이전에는 미구현 주변장치라 읽기가 `0xffffffff`를 돌려줬다. 그래서 SDK `rosc_disable()`이 `STATUS.STABLE`이 꺼지기를 기다리며 멈췄다.

  - 추가: `CTRL`, `STATUS`, `DORMANT`는 XOSC(이슈 #11~#14)와 같은 규칙으로 동작한다. `CTRL.ENABLE`의 `DISABLE`은 `ENABLED`와 `STABLE`을 끈다. 잘못된 `ENABLE` 값(0 포함)은 발진기를 켜고 `BADWRITE`를 켠다. `DORMANT`는 coma를 쓰면 `STABLE`이 꺼지고, wake나 잘못된 값을 쓰면 켜진다. 잘못된 값은 `BADWRITE`를 켜고 `WAKE`를 읽는다. `BADWRITE`는 쓰기로 1을 쓴 비트만 지운다.
  - 추가: `FREQA`, `FREQB`, `DIV`는 쓴 값을 저장만 한다. 클록 주파수에는 영향이 없다.
  - 변경 없음: `PHASE`, `RANDOMBIT`, `COUNT`는 구현하지 않는다. 발진기를 꺼도 clk_ref·clk_sys의 ROSC 주파수 계산은 바뀌지 않는다.
  - 가정: 칩은 ROSC로 시작하므로 리셋 직후 `ENABLED`와 `STABLE`이 켜져 있다. `CTRL` 리셋값은 `ENABLE` 필드를 0xfab(리셋값 undef)로 가정한 0xfabaa0이다. `DIV` 리셋값은 표 270 본문의 "resets to div=16"에 따라 0xab0이다.
  - 가정: `CTRL.FREQ_RANGE`는 값을 검증하지 않는다. 표 266은 잘못된 값의 동작을 쓰지 않고 리셋값 0xaa0이 열거된 값(0xfa4~0xfa7)에 없다. SDK `rosc_restart()`도 `FREQ_RANGE` 0을 쓴다.
  - 가정: 데이터시트 §B.2.2(RP2040-E10)는 ROSC의 `BADWRITE`를 신뢰할 수 없다고 한다. 표 266·269가 잘못된 값이라고 쓴 `ENABLE`과 `DORMANT`만 `BADWRITE`를 켜고, `FREQA`·`FREQB`·`DIV`·`PHASE`와 `FREQ_RANGE`는 켜지 않는다. SDK는 이 필드를 쓰지 않는다.
  - 가정: dormant 중 `CTRL.ENABLE` 쓰기는 `ENABLED`만 켜고 `STABLE`은 wake에서 켠다(XOSC와 같다).

- 6bf413d: `RP2040.reset()`이 칩을 전원 인가 리셋(POR) 상태로 돌린다(이슈 #42). 이전에는 코어, PWM, UART와 QSPI·XIP 경로만 리셋했다. 같은 인스턴스에서 펌웨어를 다시 실행하면 이전 실행의 DMA 채널, PIO 상태 머신, 타이머 알람, GPIO 설정, 클록 설정이 남았다.

  - 수정: 클록·PLL·XOSC·ROSC, RESETS·PSM, IO_BANK0·PADS_BANK0, TIMER·WATCHDOG·RTC, DMA, PIO, USB, SPI·I2C, ADC, SIO, BUSCTRL, SYSCFG `PROC0_NMI_MASK`, PWM INTR·INTE·INTF를 생성 직후 값으로 돌린다. 리셋 종류(RUN·watchdog)별 범위 차이는 모델링하지 않는다.
  - 수정: 주변장치가 예약한 시계 알람(TIMER 알람, watchdog 카운터, RTC 알람, DMA 전송, PIO 사이클, USB 엔드포인트·버스 알람, ADC 변환, UART 전송)을 취소한다. 리셋 전에 예약한 알람은 리셋 뒤 실행되지 않는다.
  - 수정: CLOCKS는 주파수를 생성 직후 값(clk_sys 125 MHz 등)으로 돌리고 바뀐 클록의 리스너를 부른다. 칩 dormant도 푼다.
  - 수정: IO_BANK0과 PADS_BANK0를 함께 돌린다. 리셋 도중 에지 인터럽트가 생기지 않고 GPIO 리스너는 최종 상태로 한 번 불린다.
  - 수정: `core.reset()`이 LR을 0xffffffff로 둔다. ARMv6-M TakeReset에서 LR은 UNKNOWN이라 ARMv7-M 값을 따랐다(가정). `bootFromFlash()`는 LR을 0으로 둔다. bootrom은 LR 0으로 부트 2단계에 들어가고, 부트 2단계는 LR이 0일 때만 flash 벡터 테이블로 넘어간다. 이전에는 `reset()` 뒤 `bootFromFlash()`로 다시 시작하면 이전 실행의 LR로 돌아가 비정렬 접근 오류로 멈췄다.
  - 수정: `USBCDC`가 장치의 USB 재활성(`onUSBEnabled`)에서 열거 상태를 지우고 처음부터 다시 열거한다. 이전에는 리셋 뒤 다시 켠 장치에 설정을 보내지 않아 시리얼 출력을 받지 못했다.
  - 동작 변경: watchdog 기본 처리기(`onWatchdogTrigger`)는 `reset()` 뒤 SCRATCH와 REASON을 되살린다(§4.7.4, REASON 표). `reset()`을 직접 부르면 둘도 지운다.
  - 가정: watchdog 리셋 경로에서도 CTRL·LOAD·TICK은 지운다. §4.7.1은 watchdog이 rst_n_run으로만 리셋된다고 쓰지만, 만료한 카운터로 ENABLE을 남기면 리셋 직후 다시 만료한다.
  - 변경 없음: SRAM, USB DPRAM, flash 데이터, VREG_AND_CHIP_RESET, 외부 입력(GPIO 외부 구동, ADC 채널 값, 콜백)은 그대로다.
  - 가정: 리셋값은 생성 직후 값이다. RESETS는 모든 블록이 리셋에서 풀린 상태(RESET_DONE 0x1ffffff)로 시작한다. 데이터시트 리셋값(모든 블록이 리셋 중)과 다르지만 이 모델은 RESETS로 블록을 멈추지 않는다.
  - 한계: SPI·I2C·ADC가 외부 콜백을 기다리던 전송·변환은 버린다. 리셋 뒤 외부 코드가 완료 함수(`completeTransmit()`, `completeADCRead()` 등)를 부르면 그 값은 리셋 뒤 상태에 들어간다.
  - 수정: DMA DREQ를 모두 내린 뒤 주변장치가 자기 DREQ를 다시 정한다. PWM wrap DREQ처럼 주변장치가 내리지 않던 DREQ가 리셋 뒤 남지 않는다.
  - 수정: watchdog `CTRL`에 TRIGGER와 다른 필드를 함께 쓰면 필드를 먼저 반영하고 TRIGGER를 마지막에 처리한다. SET 별칭으로 TRIGGER를 쓸 때 리셋 뒤 ENABLE이 되살아나 두 번째 리셋이 일어나지 않는다.
  - 수정: 리셋 도중 클록·GPIO 리스너가 예외를 던져도 나머지 블록과 코어를 끝까지 리셋하고 첫 예외를 다시 던진다.
  - 수정: 리셋값을 데이터시트에 맞춘다. DMA `CHn_CTRL_TRIG`의 CHAIN_TO는 자기 채널 번호 대신 0이다(표 125). USB `NAK_POLL`은 0 대신 0x00100010이다(표 432). SIO `DIV_UDIVISOR`는 1 대신 0이고 `DIV_CSR`은 READY=1로 시작한다(표 42, 표 47).

- 77bad95: `RP2040.reset()`이 QSPI·XIP 경로의 주변장치와 flash 칩의 휘발성 상태를 리셋값으로 돌리고 flash 데이터는 지우지 않는다(이슈 #40, 데이터시트 SSI 레지스터 표, 표 156, 표 329~336, 표 350~356).

  - 수정: `reset()`이 XIP_CTRL `CTRL`, SSI 레지스터와 수신 FIFO, IO_QSPI 핀 CTRL, PADS_QSPI pad 레지스터와 `VOLTAGE_SELECT`를 리셋값으로 돌린다. 이전에는 같은 인스턴스에서 다시 시작하면 이전 실행의 XIP·QSPI 설정이 남은 채로 bootrom과 부트 2단계가 돌았다.
  - 수정: `reset()`이 SPI flash 모델의 WEL을 끈다. CS가 내려간 구간에서 받던 명령은 확정하지 않고 버린다. 리셋 뒤 CS 레벨을 다시 계산한다. 상태 레지스터의 비휘발 비트(QE 등)는 그대로다.
  - 동작 변경: `reset()`과 `loadBootrom()`이 `rp2040.flash`를 0xff로 지우지 않는다. flash는 생성할 때 0xff로 채운다. 이전에는 flash 이미지를 넣은 뒤 `loadBootrom()`을 부르면 이미지가 지워졌다.
  - 옮길 때 주의: 같은 인스턴스에 다른 이미지를 다시 넣는 코드는 이미지를 넣기 전에 `rp2040.flash.fill(0xff)`를 부른다. 부르지 않으면 새 이미지가 덮지 않은 영역에 이전 이미지의 뒷부분과 파일시스템 내용이 남는다. MicroPython처럼 flash의 파일시스템 영역을 마운트하는 펌웨어는 이전 파일시스템을 읽는다.
  - 수정: SSI `SPI_CTRLR0`의 리셋값을 0에서 데이터시트 값 0x03000000(XIP_CMD 0x03)으로 바꾼다.
  - 변경 없음: VREG_AND_CHIP_RESET은 `reset()`이 바꾸지 않는다. 리셋 원인은 `vregAndChipReset.chipReset()`이 정한다.
  - 지원하지 않는 것: 다른 주변장치(클록·PLL·XOSC·ROSC, RESETS·PSM, IO_BANK0·PADS_BANK0, 타이머·워치독·RTC, DMA, PIO, USB, SPI·I2C, ADC, SIO, BUSCTRL, SYSCFG `PROC0_NMI_MASK`)와 PWM의 INTR·INTE·INTF는 `reset()`이 리셋하지 않는다. 리셋 종류(POR·RUN·워치독)별 범위를 모델링해야 한다.
  - 가정: `reset()`은 flash 칩도 전원이 다시 들어온 것으로 보고 휘발성 상태를 지운다. 실물의 RUN 핀 리셋은 flash 칩을 리셋하지 않는다.

- f82264b: RTC 알람 인터럽트를 구현한다(데이터시트 §4.8.3, §4.8.5.4, 표 573~585). 펌웨어가 알람을 설정하고 WFI로 sleep에 들어갔다가 알람으로 깨어난다.

  - 레지스터: `CLKDIV_M1`(16비트 저장), `IRQ_SETUP_0`·`IRQ_SETUP_1`(필드와 enable 저장, 예약 비트는 버림), `INTR`·`INTE`·`INTF`·`INTS`를 추가한다. 이전에는 `IRQ_SETUP_0`을 읽으면 항상 0이 나왔고 나머지 레지스터는 없었다. SDK `rtc_enable_alarm()`은 `MATCH_ACTIVE`를 폴링하므로 끝나지 않았다.
  - 일치 규칙: `MATCH_ENA`가 켜져 있고 enable된 필드(year·month·day·dotw·hour·min·sec)가 모두 현재 시각과 같을 때 `INTR`이 선다. enable가 꺼진 필드는 비교하지 않는다. 그래서 초만 맞추면 매분 반복하는 알람이 된다.
  - `INTR`은 수준이다. 일치하는 동안 서 있고, `MATCH_ENA`를 끄거나 일치 구간(enable된 가장 작은 단위 하나)이 끝나면 내려간다. SDK `rtc_irq_handler`가 알람을 꺼서 인터럽트를 지우는 방식과 맞다. `INTS`는 `(INTR & INTE) | INTF`이고 `IRQ.RTC`(25)로 전달한다.
  - 알람 시각은 가상 시계 알람으로 예약한다. `Simulator`가 WFI 중에 다음 알람까지 시계를 건너뛰므로, 알람 시각에 코어가 `RTC_IRQ`로 깨어난다. 일치하는 시각이 없는 알람(2월 30일 등)은 정해진 탐색 단계 수까지 찾아보고 예약하지 않는다. LOAD 시각은 정수 나노초로 내려 둔다. 그래서 클록을 바꾼 뒤 가상 시계가 소수 나노초여도 알람 시각의 초가 반올림으로 어긋나지 않는다.
  - 동작 변경: RTC 시각을 UTC 달력으로 계산한다. 이전에는 호스트 시간대의 `Date`를 썼다. 시간대나 서머타임이 있는 호스트에서 알람이 건너뛰거나 시각이 어긋날 수 있었다. 펌웨어가 쓰고 읽는 값은 달라지지 않는다.
  - 동작 변경: 요일(`DOTW`)은 LOAD한 값에서 하루마다 1씩 오른다. 이전에는 날짜에서 계산해 펌웨어가 쓴 요일을 무시했다. 데이터시트는 RTC가 요일을 계산하지 않고 올리기만 한다고 쓴다(§4.8.1.1). 요일 알람도 이 값으로 맞춘다.
  - 가정: `MATCH_ACTIVE`는 `MATCH_ENA`를 지연 없이 따른다(실물은 clk_rtc 영역을 건너는 지연이 있다, §4.8.4). SLEEP_EN·SLEEPDEEP은 저장만 하고, WFI는 SLEEP_EN과 관계없이 인터럽트로 깨어난다. RTC 시간은 가상 시계로 세며 clk_rtc·`CLKDIV_M1`을 따르지 않는다(이전과 같다).
  - 지원하지 않는 것: RTC 알람으로 dormant에서 깨우기. 데이터시트는 dormant 중 RTC가 외부 클록(GPIN)으로 돌아야 한다고 쓴다(§4.8.5.5). 이 에뮬레이터에는 외부 클록 모델이 없고 dormant 중에는 가상 시계가 멈춘다.

- 9c46c2d: 가상 시계 알람이 없을 때 코어가 WFI·WFE로 대기 중이거나 lockup이면 `Simulator.execute()`가 시계를 진행하지 않는 바쁜 루프를 돌던 문제를 고친다(이슈 #33).

  - 수정: 알람이 없고 코어가 진행할 수 없으면 루프를 끝내고 `setTimeout`으로 양보한다. dormant 대기와 같은 방식이다. 이전에는 타이머 실행마다 시계 진행(`tick(0)`)을 100만 번 불러 호스트 CPU를 계속 썼다.
  - 외부 입력이 코어를 풀면 다음 타이머 실행에서 이어 간다. NVIC에서 활성화된 외부 IRQ 라인(GPIO 입력, UART 수신 등)이 새로 올라오면 대기를 푼다. `core.reset()`은 lockup과 대기를 푼다.
  - 수정: `core.reset()`이 WFI·WFE 대기(`waiting`)를 지운다. 이전에는 WFI 중 리셋해도 대기가 남아 알람이 없으면 다시 실행되지 않았다. dormant는 이전처럼 리셋으로 풀리지 않는다.
  - 알람이 있으면 이전처럼 다음 알람까지 시계를 건너뛴다.
  - 한계: 대기 중에는 `setTimeout(0)` 간격으로 상태를 다시 확인한다. 외부 입력에는 다음 타이머 실행에서 반응한다.

- 87a6f09: 구현하지 않은 SIO 주소를 읽거나 쓸 때 남기는 경고를 `console.warn` 대신 `rp2040.logger.warn`(구성 요소 이름 `SIO`)으로 보낸다. 이제 `rp2040.logger`의 로그 수준으로 이 경고를 끌 수 있다.

  - 재현: core1을 띄우는 펌웨어(GP2040-CE, PicoBB, debugprobe, PicoMite)는 구현하지 않은 SIO FIFO(0x50·0x54·0x58)를 초당 수십만 번 읽고 쓴다. `LogLevel.Error`로 설정해도 경고가 출력돼 30초 실행에 출력이 약 0.9 GB 쌓였다.
  - 읽기 결과(0xffffffff)와 쓰기 무시는 그대로다.

- cd17d95: SIO·PPB 범위(`0xd0000000`~`0xefffffff`)의 8·16비트 쓰기를 경고 후 무시한다. 데이터시트 §2.4.3.4는 이 범위에서 워드 접근만 지원한다. 이전에는 32비트로 읽고 바꿔 다시 썼다. 그래서 `STRB`·`STRH`가 SIO 레지스터의 읽기 부작용을 일으켰다. 예를 들어 `SPINLOCKn`을 읽어 잡은 뒤 다시 써서 잠금이 풀렸다. 8·16비트 읽기는 그대로 32비트로 읽고 하프워드·바이트를 고른다.
- 561f03c: SP의 하위 2비트를 모든 쓰기 경로에서 0으로 만든다(ARMv6-M: SP 비트 1:0은 RES0).

  - 수정 전: GDB `P` 명령으로 r13에 쓰면 홀수 SP가 남았다. 지금 쓰지 않는 스택 포인터(MSP·PSP 중 비활성 쪽)에 `MSR`이나 GDB `P`로 쓰는 경우에도 하위 비트가 남았다.
  - 수정 후: `P`로 r13을 쓸 때 SP 세터를 거친다. 비활성 스택 포인터의 세터도 `& ~3`으로 맞춘다.

- a156720: SPI DMA 요청(DREQ)을 `SSPCR1.SSE`와 `SSPDMACR`로 막는다(이슈 #46, 데이터시트 §4.4.3.16, 표 527).

  - 수정: TX DREQ는 SSE와 TXDMAE가 1이고 TX FIFO에 빈칸이 있을 때만 선다. RX DREQ는 SSE와 RXDMAE가 1이고 RX FIFO에 데이터가 있을 때만 선다. 이전에는 SSE·DMA enable 비트와 관계없이 FIFO 상태만 따랐다. 그래서 SPI TX DREQ로 페이싱하는 DMA 채널을 `SSPDMACR`보다 먼저 켜면 바로 전송을 시작했다.
  - 수정: `SSPCR1`·`SSPDMACR` 쓰기 뒤 DREQ를 다시 계산한다.
  - 수정: `SSPDMACR`는 bit 1:0만 저장한다. bit 31:2는 Reserved다.
  - 영향: pico-sdk `spi_init()`은 SSE·TXDMAE·RXDMAE를 모두 켠다. 그래서 SDK 기본 경로의 동작은 이전과 같다.
  - 한계: 버스트 요청(BREQ)과 DMACLR은 다루지 않는다. SSE=0이어도 `SSPDR`에 쓴 값은 전송된다.

- 31ab354: SPI flash 모델에 READ DATA(`0x03`)를 구현해 bootrom이 리셋부터 부트 2단계로 들어간다(이슈 #35, 데이터시트 §2.8.1.2, §2.8.1.3.1). 이전에는 읽기 명령이 0을 돌려줘 bootrom이 CRC32 검사에 실패하고 USB 부팅으로 넘어갔다.

  - 추가: READ DATA는 주소 3바이트 뒤부터 그 주소의 flash 바이트를 차례로 돌려준다. 주소는 flash 끝에서 0번지로 감긴다. 명령과 주소를 보내는 동안의 응답은 0이다.
  - bootrom B1은 표준 SPI 모드의 `0x03` 읽기로 256바이트를 SRAM5 끝 256바이트(`0x20041f00`)에 복사하고 CRC32가 맞으면 들어간다. 데이터시트는 bootrom이 `0x03` 읽기로 부트 2단계를 읽는다고 쓴다. dual·quad 읽기와 fast read(`0x0b`)는 구현하지 않는다.
  - 변경 없음: SIO `GPIO_HI_IN`은 QSPI SS pad의 pull-up을 반영한다. 외부 구동이 없으면 SS를 1로 읽어 bootrom이 flash 부팅을 한다. 외부에서 low로 구동하면(BOOTSEL) flash 부팅을 건너뛴다.
  - 테스트: GPIO_HI_IN의 SS pull-up 테스트를 더했다. 데모 통합 테스트 `pnpm test:bootrom-boot`가 부트 2단계 진입과 BOOTSEL 판정을 확인한다.

- 90676bf: SPI `SSPCR1.LBM`=1이면 전송한 프레임을 RX FIFO로 돌려보낸다(이슈 #53, 데이터시트 표 519).

  - 수정: LBM=1이면 전송 시점의 DSS로 자른 TX 값이 RX FIFO에 들어간다. 이전에는 LBM을 저장만 했다. 그래서 값을 `onTransmit`으로 외부 장치에 보내고 RX FIFO에는 외부 장치의 응답을 넣었다.
  - 수정: 루프백 프레임은 기본 `onTransmit`과 같은 시점에 바로 끝난다. SSE 게이팅, RX FIFO 가득 참(RORRIS), TXRIS·RXRIS, DREQ는 LBM=0과 같은 코드로 계산한다.
  - 가정: LBM=1이면 `onTransmit`을 부르지 않는다. 표 519는 내부 연결만 쓰고 외부 핀(SSPTXD) 출력 여부는 쓰지 않는다.
  - 가정: LBM은 프레임 시작 시점의 값으로 판정한다. LBM=0일 때 시작한 프레임은 외부 장치의 `completeTransmit()` 값으로 끝난다.
  - 영향: pico-sdk는 LBM을 켜지 않는다. 그래서 SDK 기본 경로는 이전과 같다.
  - 한계: SPI 클록 기반 전송 시간을 모델링하지 않는다. 프레임 전송 시간은 0이다.

- b36594b: SPI `masterMode`가 `SSPCR1.MS`를 읽게 하고, SSE=1일 때 MS 쓰기를 막고, `SSPDR` 송신 값은 전송 시점, 수신 값은 수신 완료 시점의 데이터 크기로 자른다(이슈 #49, 데이터시트 표 519, 표 520).

  - 수정: `RPSPI.masterMode`는 `SSPCR1.MS`=0일 때 true다. 이전에는 `SSPCR0` bit 2(DSS의 일부)를 읽어 8비트 프레임이면 마스터 모드에서도 false였다.
  - 수정: 쓰기 직전 SSE=1이면 `SSPCR1` 쓰기의 MS 비트를 무시한다. SSE=0에서 SSE와 MS를 한 번에 쓰면 MS가 반영된다.
  - 가정: 판정은 쓰기 직전 SSE로 한다. 그래서 SSE를 끄는 같은 쓰기의 MS 변경도 무시한다.
  - 수정: `SSPDR` 쓰기는 bit 15:0을 TX FIFO에 넣는다. DSS는 전송할 때 적용해 상위 비트를 버린다. `RPSPI.txFIFO`를 직접 읽으면 DSS 밖의 상위 비트가 보인다. 이전에는 쓰는 시점의 DSS로 잘랐다. 그래서 SSE=0에서 미리 채운 뒤 `SSPCR0`을 설정하면 값이 잘렸다.
  - 수정: `completeTransmit(rxValue)`는 수신 완료 시점의 DSS 크기 밖 상위 비트를 버리고 RX FIFO에 넣는다(표 520 "The receive logic automatically right-justifies"). 이전에는 넘긴 값을 그대로 넣어 `SSPDR` 읽기에 DSS 밖 비트와 bit 31:16이 보였다.
  - 가정: 프레임 중 DSS가 바뀌는 경우는 데이터시트에 없어 수신 완료 시점의 DSS로 자른다.
  - 영향: pico-sdk `spi_init()`은 모든 버전에서 `SSPCR0`을 설정한 뒤 SSE를 켠다. 그래서 init 경로는 이전과 같다.
  - 영향: pico-sdk 1.5.1 이상의 `spi_set_slave()`·`spi_set_format()`은 SSE를 끈 뒤 MS·`SSPCR0`을 바꾸고 다시 켠다. 1.5.0 이하의 `spi_set_slave()`는 SSE를 끄지 않아, `spi_init()` 뒤에 부르면 MS 변경이 무시된다. 데이터시트 표 519와 같은 동작이다.

- 23f2c43: SPI RX 오버런이 IRQ 라인을 세우게 하고, TX·RX DMA를 같이 쓸 때 RX FIFO가 넘치지 않게 한다(이슈 #57).

  - 수정: RX FIFO가 가득 찬 상태에서 프레임이 끝나 `SSPRORINTR`이 서면 IRQ 라인을 바로 갱신한다. 이전에는 `fifosUpdated()`가 바뀐 값을 비교 기준으로 잡아 IRQ 라인을 건너뛰었다. 그래서 RORIM만 켜면 `SSPMIS.RORMIS`=1인데 SPI0 IRQ가 pending이 되지 않았다.
  - 수정: 내장 시계(`SimulationClock`, `Simulator.clock`)는 같은 시각에 예약한 알람을 예약한 순서대로 울린다. 이전에는 나중에 예약한 알람이 먼저 울렸다. 그래서 `schedule(0)`으로 다시 예약한 DMA 채널이 같은 시각의 다른 채널보다 앞에 서서 끝까지 독점했다. TX·RX DMA로 9프레임 이상 보내면 RX FIFO가 넘쳤다(LBM 루프백, 기본 동기 `onTransmit`).
  - 영향: 같은 나노초에 예약된 알람끼리의 순서만 바뀐다. `rp2040.clock.createAlarm()`으로 만든 사용자 알람도 같은 시각이면 예약 순서로 울린다. 코어 실행(core0·core1)은 알람이 아니라 스케줄러와 `clock.tick()`으로 진행해 바뀌지 않는다. 같은 시각에 여러 DMA 채널이 대기하면 번갈아 전송한다.
  - 한계: SPI 프레임 전송 시간은 여전히 0이다. DMA `HIGH_PRIORITY`는 반영하지 않는다.

- fc3fca4: SPI가 `SSPCR1.SSE`=0일 때 전송하지 않게 하고 제어 레지스터의 Reserved 비트를 저장하지 않는다(이슈 #48, 데이터시트 §4.4.3.3, 표 518, 표 519, 표 523).

  - 수정: SSE=0이면 `SSPDR`에 쓴 값은 TX FIFO에 남고 `onTransmit`을 부르지 않는다. 이전에는 SSE와 관계없이 바로 전송했다.
  - 수정: SSE가 1이 되면 TX FIFO에 기다리던 값을 순서대로 보낸다. SSE를 켜는 쓰기에서 #46의 TX DREQ도 선다. DMA 값은 CPU가 미리 쓴 값 뒤에 이어진다.
  - 수정: `SSPCR0`은 bit 15:0, `SSPCR1`·`SSPIMSC`는 bit 3:0만 저장한다. Reserved 비트는 0으로 읽는다.
  - 가정: 전송 중 SSE를 끄면 진행 중 프레임은 `completeTransmit()`으로 끝나고 받은 값은 RX FIFO에 들어간다. 다음 프레임은 SSE를 다시 켤 때 시작한다.
  - 영향: pico-sdk `spi_init()`은 SSE를 켠 뒤 전송하고 Reserved 비트를 쓰지 않는다. 그래서 SDK 기본 경로는 이전과 같다.

- 3b907b1: SSI를 통한 flash 쓰기·지우기를 처리한다(이슈 #21). 펌웨어의 파일 쓰기가 저장되지 않던 문제를 고친다.

  - 추가: SSI가 외장 SPI flash 모델에 프레임을 전달한다. 지원 명령은 WREN 0x06, WRDI 0x04, RDSR 0x05·0x35, WRSR 0x01, page program 0x02, erase 0x20·0x52·0xD8·0x60·0xC7이다. flash 배열은 XIP 읽기와 같다.
    - 쓰기·지우기는 즉시 끝나므로 RDSR의 WIP는 항상 0이다. 시뮬레이션 목적의 가정이다.
    - page program은 기존 값과 비트 AND로 쓰고 256바이트 페이지 안에서 감긴다. 명령은 CS가 올라갈 때 확정한다.
    - RDSR2의 QE는 켜진 채로 시작한다. 부트 2단계가 QE가 꺼져 있을 때만 상태 레지스터를 쓰기 때문이다. 가정이다.
  - 추가: IO_QSPI(`0x40018000`)를 구현한다. 핀별 CTRL(FUNCSEL·OUTOVER·OEOVER·INOVER·IRQOVER)을 저장하고 SS의 STATUS를 계산한다. 인터럽트 레지스터(INTR~DORMANT_WAKE_INTS)는 읽으면 0이고 쓰기는 버린다.
  - 추가: SS pad 레벨은 FUNCSEL이 0(`xip_ss_n`)이면 SSI가 정하고, 그 밖이면 pull-up(리셋 `0x5a`)으로 high다. OUTOVER·OEOVER를 적용한다. SIO 기능(FUNCSEL 5)은 모델링하지 않는다.
    - SSI가 정하는 CS는 `SER` 비트 0, `SSIENR`, 첫 프레임 쓰기로 내려가고 SR 읽기로 올라간다. 하드웨어는 송신 FIFO가 빌 때 CS를 올리므로 펌웨어가 SR로 유휴를 확인하면 올라간 것으로 본다. 가정이다.
  - 동작 변경: SSI DR0가 수신 FIFO(16단)를 거친다. SR의 RFNE와 RFF, RXFLR이 FIFO를 따른다. 이전에는 SR이 항상 RFNE였고 DR0 쓰기는 `0x05`만 반응했다.
    - RXFLR·TXFLR 쓰기는 무시한다(읽기 전용). TXFLR은 전송이 즉시 끝나므로 항상 0이다.
    - `SSIENR`을 끄면 수신 FIFO가 비고, 꺼진 동안 쓴 프레임은 버려진다.
  - 동작 변경: bootrom 없이 `0x10000000`부터 시작하는 펌웨어는 flash가 SSI 명령을 받으려면 IO_QSPI `GPIO_QSPI_SS_CTRL`(`0x4001800c`)에 FUNCSEL 0, SSI `SER`(`0x18000010`)에 1을 써야 한다. 리셋 상태의 SS는 구동되지 않아 high다. bootrom은 부트 2단계 전에 이 설정을 한다. 쓰지 않으면 부트 2단계의 상태 레지스터 확인이 `0xff`를 읽고 멈춘다.
    - `rp2040.core.PC = 0x10000000` 대신 `rp2040.bootFromFlash()`를 호출한다.
  - 추가: `RP2040.bootFromFlash()`. 위 두 레지스터를 쓰고 PC를 `0x10000000`에 둔다.

- 84066f3: SysTick이 `SYST_CSR.CLKSOURCE`를 따른다(데이터시트 §4.6.1.1). 이전에는 CLKSOURCE를 저장만 하고 카운터는 항상 clk_sys로 셌다. 그래서 리셋값 CLKSOURCE=0으로 1 µs tick 기준 RVR을 쓰는 펌웨어는 SysTick이 clk_sys/1 MHz배(125 MHz에서 125배) 빨리 울렸다.

  - 수정: CLKSOURCE=0이면 SysTick이 1 MHz(watchdog microsecond tick의 공칭값)로 센다. CLKSOURCE=1이면 이전처럼 clk_sys로 센다. CLKSOURCE를 바꾸면 그때의 CVR에서 새 클록으로 이어서 센다.
  - 재현: zeptoforth 1.17.2.2 `zeptoforth_full`은 RVR 99, CLKSOURCE=0으로 100 µs tick을 쓴다. 수정 전에는 SysTick 처리기만 실행해 출력이 없었고, 수정 후에는 배너와 REPL 응답을 낸다.
  - 남은 차이: watchdog `TICK.CYCLES` 분주와 tick 정지(`TICK.ENABLE`=0)는 SysTick에 반영하지 않는다.

- 4ab8f0b: watchdog과 SysTick(`CLKSOURCE=0`)이 박자 생성기를 따른다. 둘은 이전에 1 MHz를 상수로 썼다.

  - 수정: watchdog 카운터가 `TICK.CYCLES`와 clk_ref로 정해진 박자 주파수의 2배(errata RP2040-E1: 박자마다 두 번 줄어든다)로 준다. 박자가 바뀌면 그때의 카운터 값에서 이어서 준다.
  - 수정: `TICK.ENABLE=0`이면 watchdog 카운터가 선다. 다시 켜면 이어서 준다. 리셋 직후 `TICK`은 `ENABLE=1`, `CYCLES=0`(공칭 1 µs)이라 기본 동작은 같다.
  - 수정: SysTick이 `CLKSOURCE=0`일 때 박자 생성기의 정수 박자를 센다. `TICK.CYCLES`·clk_ref에 따라 느리거나 빠르게 줄고, `TICK.ENABLE=0`이면 선다. `CLKSOURCE=1`은 그대로 clk_sys를 센다.
  - 영향: clk_ref가 ROSC(6.5 MHz)인 동안 `TICK`에 `CYCLES=12`를 쓰는 펌웨어는 박자가 약 541.7 kHz라 TIMER·SysTick·watchdog이 하드웨어대로 1 µs보다 느리게 센다. 펌웨어가 clk_ref를 XOSC로 바꾸면 1 MHz가 된다.

- a4d32e0: TIMER가 `DBGPAUSE`를 따른다(데이터시트 §4.6.5). 리셋값 0x6에서는 어느 코어든 디버거로 멈춘 동안(`CoreScheduler.debugHalted`) 카운터와 알람이 멈춘다. 이전에는 `DBGPAUSE`를 구현하지 않았다.

  - 동작 변경: GDB `vCont;c:N`으로 한 코어만 실행하는 동안 TIMER가 멈춘다. 실행 중인 코어의 TIMER 대기(`sleep_ms` 등)는 멈춘 코어를 풀 때까지 끝나지 않는다. 실물과 같다. 막으려면 펌웨어가 `DBGPAUSE`에 0을 쓴다.
  - `DBGPAUSE`는 비트 1·2(DBG0·DBG1)만 쓸 수 있다. 비트 0은 예약이라 0으로 읽는다. 리셋값은 0x6이다. pico-sdk `TIMER_DBGPAUSE_RESET`(0x7)은 예약 비트를 포함해 따르지 않는다.
  - `PAUSE` 레지스터는 펌웨어가 쓴 값만 읽힌다. 디버거 정지로 멈춘 것은 보이지 않는다.
  - 수정: `Simulator.execute()` 실행 중 예외가 나면 멈춘 상태(`executing` false)로 남는다. 이전에는 다음 실행을 예약하지 않은 채 실행 중으로 남아 GDB 서버가 `execute()`를 다시 부르지 않았다.

- afbfa5f: TIMER가 박자 생성기의 정수 박자(1 µs)로 센다.

  - 수정: 알람이 박자 경계에서 울린다. 이전에는 시계 시각을 소수 µs로 쓰고 알람 지연의 소수 부분을 버렸다. 그래서 0.5 µs 시점에 `ALARM0`에 10을 쓰면 9500 ns에 울렸고 그때 `TIMERAWL`은 9였다. 이제 10000 ns에 울리고 `TIMERAWL`은 10이다.
  - 수정: `TIMELR`·`TIMEHR`·`TIMERAWL`·`TIMERAWH`가 1 µs 미만을 버린 정수 박자다.
  - 수정: WATCHDOG `TICK.ENABLE=0`이면 TIMER가 서고 대기 중인 알람도 울리지 않는다. 다시 켜면 선 자리에서 이어 세고 알람을 다시 잡는다(데이터시트 §4.6.4).
  - 수정: `TICK.CYCLES`와 clk_ref에 따라 박자가 1 µs보다 느리거나 빨라지면 TIMER도 같은 속도로 센다. 예: clk_ref가 ROSC(6.5 MHz)인 동안 `CYCLES=12`이면 박자는 약 541.7 kHz다.
  - 유지: `PAUSE`·`DBGPAUSE` 동작.

- 9627264: `Timer32PeriodicAlarm`이 알람 직후 카운터가 아직 target과 같으면 다음 알람을 한 주기 뒤로 잡는다. 이전에는 다음 알람을 0ns 뒤로 잡았다. 그래서 같은 시각의 알람이 끝없이 울려 `SimulationClock.tick()`이 끝나지 않고 Node 이벤트 루프가 멈췄다.

  - 재현: watchdog을 켜 두고 `onWatchdogTrigger`가 칩을 리셋하지 않으면 만료 시점에 멈췄다(이 수정 당시 기본 처리기는 경고만 남겼다). PicoMite 6.03.00 UF2가 이 경로로 멈췄다.
  - 같은 결함이 있던 경로: Decrement 모드 전체, TOP이 0xffffffff인 Increment 모드, 알람 콜백이 SysTick 카운터를 RVR 0으로 다시 싣는 경우.
  - 수정: 알람 직후 재예약에서 남은 사이클이 0이면 TOP+1 사이클 뒤로 잡는다.
  - 변경 없음: 알람을 켜거나 카운터·target을 바꾼 시점에 카운터가 target과 같으면 바로 울린다. SysTick은 CVR 0에서 켜면 바로 RVR을 다시 싣는다.

- dea6284: `Timer32`의 prescaler를 바꿔도 카운터의 enable 상태가 바뀌지 않는다. 이전에는 prescaler를 쓸 때마다 바꾸기 전 prescaler가 0이 아니면 카운터를 켰다. 그래서 `EN`이 꺼진 PWM 슬라이스나 에지·B 게이트 모드 슬라이스의 `CHn_DIV`를 쓰면 카운터가 시간에 따라 흐르기 시작했다.

  - 수정: prescaler setter가 enable을 건드리지 않는다. 켜고 끄는 일은 `enable` setter만 한다.

- cdf6376: UART RX DREQ를 내고 UARTDMACR(0x48)을 구현한다(이슈 #24). UART RX를 DMA로 받는 경로가 동작한다.

  - 수정 전: RX DREQ를 내지 않아 DMA 채널이 UARTDR에서 읽지 못했다. TX DREQ는 UARTEN만 보고 켜졌다. UARTDMACR은 읽기·쓰기 모두 무시됐다.
  - 수정 후: UARTDMACR의 RXDMAE(비트 0), TXDMAE(비트 1), DMAONERR(비트 2)를 저장하고 읽는다. 예약 비트는 0으로 읽힌다(데이터시트 §4.2.8 Table 460).
  - RX DREQ는 UARTEN·RXDMAE가 1이고 RX FIFO에 문자가 하나 이상 있을 때 켜진다(§4.2.5). 문자가 도착하면 켜지고, UARTDR을 읽어 FIFO가 비면 꺼진다.
  - TX DREQ는 UARTEN·TXDMAE가 1일 때 켜진다. TX FIFO는 항상 비어 있는 것으로 본다(FIFO 모델은 #22).
  - 동작 변경: TXDMAE를 켜지 않고 UARTEN만 켠 펌웨어의 TX DMA는 더 이상 진행하지 않는다. 하드웨어와 같다.
  - 가정: 에뮬레이터의 DREQ는 채널당 단일 요청이라 버스트 요청(UARTRXDMABREQ), UARTIFLS 워터마크, DMACLR은 다루지 않는다. DMAONERR는 오류 인터럽트(UARTEINTR)가 없어 저장만 한다.

- 671bdd5: UART에 TX FIFO, 프레임 전송 시간, BUSY, RX FIFO 오버런을 구현한다(데이터시트 §4.2.2.4, §4.2.2.5, §4.2.3.2.4, 표 447~449, 이슈 #22).

  - UARTDR에 쓴 문자는 TX FIFO를 거쳐 프레임 시간(IBRD·FBRD·LCR_H의 WLEN·PEN·STP2, clk_peri 기준)이 지난 뒤 `onByte`로 나간다. 이전에는 쓰는 즉시 나갔다. IBRD가 0이면 시간을 계산할 수 없어 예전처럼 즉시 나간다.
  - TX·RX FIFO는 32칸이고 FEN=0이면 1칸이다. TX FIFO가 가득 찬 뒤 쓴 문자는 버려진다. UARTFR의 TXFF, TXFE, BUSY가 FIFO와 시프트 레지스터 상태를 따른다. BUSY가 켜져 있으면 `uart_tx_wait_blocking`이 기다린다.
  - UARTEN 또는 TXE가 꺼져 있으면 전송하지 않고 문자가 FIFO에 남는다. 켜면 이어서 나간다.
  - TXINTR는 TX FIFO가 UARTIFLS.TXIFLSEL 기준(리셋값은 절반, 16칸) 이하로 내려가는 순간 켜지고 기준을 넘으면 꺼진다. FEN=0이면 쓴 문자가 holding register를 떠나 비는 순간 켜진다. 리셋 직후와 데이터를 쓰기 전에는 꺼져 있다(§4.2.6.3 Note, 표 457). 이전에는 항상 켜져 있었다.
  - UARTIFLS를 읽고 쓸 수 있다. TXIFLSEL은 TX 인터럽트 기준을 정한다. RXIFLSEL은 저장만 한다.
  - TX DREQ는 TX FIFO에 빈 칸이 있을 때만 켜진다. 가득 차면 꺼지고 문자가 나가 칸이 생기면 다시 켜진다.
  - RX FIFO가 가득 차면 새 문자를 버리고 UARTRSR.OE(UARTECR 쓰기로 해제)와 OEINTR(UARTICR로 해제)를 켠다. UARTDR.OE(비트 11)는 자리가 난 뒤 처음 들어온 문자에 붙는다.
  - `feedByte`는 UARTEN 또는 RXE가 꺼져 있으면 문자를 받지 않는다.
  - `RP2040.reset()`이 UART 레지스터, FIFO, 전송 중인 프레임, DMA 요청을 리셋한다. 호스트 콜백(`onByte`, `onBaudRateChange`)은 유지한다.
  - 데이터시트에 없어 정한 가정:
    - TXIFLSEL의 reserved 값(0b101~0b111)은 7/8(28칸)로 둔다.
    - RX 인터럽트 기준은 바꾸지 않았다. 수신 타임아웃(RTINTR)이 없어 문자가 하나 이상이면 RXINTR가 켜진다.
    - 프레임 시간은 프레임을 시작할 때 계산한다. 프레임 도중 분주기나 clk_peri가 바뀌어도 그 프레임은 바뀌지 않는다.
    - 문자가 FIFO에서 시프트 레지스터로 옮겨지는 시간은 0이다. 문자 하나를 쓰면 TXFE가 바로 켜지고 BUSY는 프레임이 끝날 때까지 켜져 있다.
    - FEN을 바꿔 FIFO 깊이가 달라지면 FIFO에 있던 문자는 버려진다.

- fe11a9e: `USBCDC`가 CDC 인터페이스를 여러 개 노출하는 장치에서 첫 CDC로 데이터를 주고받는다. 이전에는 설정 디스크립터의 마지막 CDC 데이터 인터페이스를 골랐다.

  - 재현: R2P2 PicoRuby(FemtoRuby 4.0.5)는 CDC를 3개 노출하고 셸을 첫 CDC에 낸다. 이전에는 셸 출력이 보이지 않았고 입력에도 응답하지 않았다.
  - `SET_CONTROL_LINE_STATE`(DTR·RTS)를 고른 CDC의 통신 인터페이스 번호로 보낸다. bmRequestType도 USB CDC PSTN 1.2 §6.3.12대로 0x21(클래스, 인터페이스 수신자)로 바꿨다. 이전에는 0x20(장치 수신자), wIndex 0이었다.

- c3219c2: `USBCDC.sendSerialByte`가 장치가 읽지 않는 동안 쌓인 바이트를 버리지 않는다. 이전에는 512바이트가 넘으면 오류 없이 버렸다.

  - 재현: 장치가 OUT 엔드포인트를 읽기 전에 `sendSerialByte`를 600번 부르면 앞 512바이트만 전달되고 나머지 88바이트가 사라졌다. 데모의 `stdin` 붙여넣기처럼 한 번에 많이 보내는 경우에 해당한다.
  - 수정 후: 내부 큐를 두 배씩 늘려 보낸 바이트를 모두 순서대로 전달한다. 실제 호스트의 쓰기도 바이트를 버리지 않고 장치가 받을 때까지 기다린다.
  - 공개 속성 `txFIFO`를 없앴다. README에 없는 속성이고 저장소 안에서도 쓰는 곳이 없다.

- 91078ab: VREG_AND_CHIP_RESET(`0x40064000`)을 구현한다(이슈 #32, 데이터시트 §2.10.6 표 189~192, §2.12.6·§2.12.7). 이전에는 미구현 주변장치라 읽기가 `0xffffffff`를 돌려줬다. 그래서 부트 ROM이 `CHIP_RESET.PSM_RESTART_FLAG`를 1로 읽고 safe mode의 WFI 루프(PC `0x30`)에 머물렀다.

  - 추가: `VREG`는 VSEL·HIZ·EN을, `BOD`는 VSEL·EN을 저장한다. 생성 직후 `VREG`는 0x10b1(1.10V, EN=1, ROK=1), `BOD`는 0x91(0.860V, EN=1)을 읽는다. 예약 비트와 ROK는 쓰기로 바뀌지 않는다.
  - 추가: `CHIP_RESET`은 생성 직후 `HAD_POR`(0x100)을 읽는다. `HAD_*`는 읽기 전용이다. `PSM_RESTART_FLAG`는 쓴 값의 1인 비트로 지운다.
  - 추가: `rp2040.vregAndChipReset.chipReset(source)`가 리셋 원인(`'power-on'`, `'run'`, `'debug-port'`)에 맞는 `HAD_*` 필드 하나를 세우고 VREG·BOD를 리셋값으로 되돌린다. `debug-port`는 `PSM_RESTART_FLAG`도 세운다. 코어와 다른 주변장치는 리셋하지 않는다. 리셋 원인 타입 `ChipResetSource`를 내보낸다.
  - 전압과 전류는 모델링하지 않는다. 레귤레이터 출력, brown-out 감지, VSEL을 올릴 때 ROK가 잠시 내려가는 동작은 없다.
  - 가정: `VREG.ROK`는 normal 모드(EN=1, HIZ=0)에서 1이다. §2.10.4는 high impedance 모드에서 ROK가 내려간다고 쓴다. shutdown 모드(EN=0)는 출력이 0V이므로 ROK를 0으로 둔다.
  - 가정: 표 190·192의 리셋 열은 ROK와 `HAD_POR`을 0으로 쓴다. 코어가 실행되는 시점에는 레귤레이터가 출력 중이고 칩이 전원 인가로 시작했으므로 둘 다 1로 읽는다(§2.10.4, §2.12.7).
  - 가정: 원자적 별칭이 WC 비트에 주는 효과는 데이터시트에 없다. 다른 주변장치와 같이 쓴 값의 1인 비트를 지운다.
  - `power-on`·`run` 리셋은 `PSM_RESTART_FLAG`를 지운다. §2.12.1은 전원 인가·brown-out·RUN 핀 리셋이 칩 전체를 기본 상태(표 192 리셋값 0)로 되돌린다고 쓴다.

- fec9cbe: SPI `SSPICR`와 PWM `INTR`의 원자적 쓰기(XOR·SET·CLR 별칭)가 쓰지 않은 비트까지 지우던 문제를 고친다(이슈 #10).

  - 수정: SPI `SSPICR`는 쓴 값의 1인 비트의 인터럽트만 지운다. 이전에는 원자적 쓰기가 `RTIC`만 써도 `SSPRORINTR`(수신 오버런)까지 지웠다.
  - 수정: PWM `INTR`는 쓴 값의 1인 비트의 인터럽트만 지운다. 이전에는 한 슬라이스의 비트를 원자적으로 쓰면 대기 중인 다른 슬라이스의 비트도 지워졌다.
  - 일반 쓰기의 동작은 그대로다.
  - 가정: 원자적 별칭이 WC 비트를 어떻게 다루는지는 데이터시트에 없다. UART·Timer·USB·PIO와 같은 방식(쓴 값의 1인 비트를 지움)을 따른다. SPI는 버스 interposer가 읽기-수정-쓰기로 바꾸지만 `SSPICR`의 읽기 값이 데이터시트에 없다.

- eadf550: SysTick, ICSR, NVIC `ISPR`로 pending된 예외가 WFI·WFE 대기를 풀도록 깨우기 경로를 한 곳으로 모으고 SCR을 구현한다(이슈 #37, 데이터시트 §2.4.2.8.2·§2.4.2.8.3, 표 109). 이전에는 새 IRQ 라인 상승만 대기를 풀었다. 그래서 SysTick으로 깨어나는 `__WFI()` 루프가 멈췄다.

  - 수정: 예외의 pending·enable·우선순위가 바뀌면 `CortexM0Core.exceptionStateChanged()`가 대기 해제를 판단한다. IRQ 라인(`setInterrupt`), SysTick 알람, ICSR `NMIPENDSET`·`PENDSVSET`·`PENDSTSET`, NVIC `ISPR`·`ISER`, 우선순위 레지스터(`IPR`·`SHPR2`·`SHPR3`) 쓰기가 이 메서드를 부른다.
  - 수정: WFI는 PRIMASK를 무시했을 때 현재 활성 예외를 선점할 우선순위의 pending 예외가 있으면 끝난다. 진입할 때 이미 pending이어도 잠들지 않는다. PRIMASK=1이면 깨어나기만 하고 예외는 받지 않는다. 이전에는 PRIMASK=1에서도 깨운 예외를 바로 받았다.
  - 수정: 핸들러 모드의 WFI는 활성 예외보다 높은 우선순위의 예외로만 풀린다. 이전에는 PRIMASK=0이면 같거나 낮은 우선순위의 IRQ도 대기를 풀고 중첩 진입했다.
  - 수정: NMI 처리 중 ICSR `NMIPENDSET`을 쓰면 NMI가 반환할 때까지 pending으로 남는다. 이전에는 다음 명령에서 NMI로 다시 들어갔다.
  - 수정: 깨운 예외는 다음 명령 경계에서 실행 우선순위대로 받는다. 이전에는 `setInterrupt()` 안에서 바로 예외로 진입했다.
  - 추가: SCR(`0xe000ed10`)은 `SEVONPEND`·`SLEEPDEEP`·`SLEEPONEXIT`를 저장한다. `SEVONPEND`가 켜져 있으면 비활성 IRQ를 포함해 새로 pending된 예외가 이벤트 레지스터를 세워 WFE 대기를 풀고, 대기 전이면 다음 WFE를 바로 끝낸다.
  - 수정: WFE 대기는 이벤트 레지스터나 지금 선점할 수 있는 pending 예외로 끝난다. `core.reset()`은 이벤트 레지스터와 SCR을 지운다.
  - 가정: WFE의 "선점하는 예외"는 PRIMASK를 포함해 판단한다. 데이터시트는 WFI에만 PRIMASK 조건을 붙인다.
  - 가정: WFE를 깨운 사건이 세운 이벤트 레지스터는 남는다. 그 사건으로 예외를 받지 않으면 다음 WFE가 바로 끝난다. 데이터시트는 wakeup event가 레지스터를 세우고 WFE 명령이 지운다고만 쓰며 깨어난 뒤의 값은 쓰지 않는다.
  - 변경 없음: `SLEEPDEEP`·`SLEEPONEXIT`는 저장만 한다. SEV는 이벤트를 만들지 않는다.

- ebe035b: 32비트 비정렬 읽기·쓰기를 오류 로그 후 4바이트 경계로 내림 정렬해 처리한다. 하드웨어는 비정렬 워드 접근에서 HardFault를 낸다(데이터시트 §2.4.8 표 110). 이 에뮬레이터는 폴트를 구현하지 않는다. 이전에는 창마다 결과가 달랐다. 부트 ROM은 `undefined`를 돌려줬고, flash·SRAM·USB DPRAM은 어긋난 4바이트를 읽고 썼고, 주변장치는 비정렬 offset을 받았다. 비정렬 쓰기는 로그도 남기지 않았다. 창 끝 3바이트 안의 비정렬 접근은 미매핑 주소로 처리됐다. XIP 미러(`0x11000000`~`0x13ffffff`) 쓰기 경고 끝에는 `(하드웨어에서는 버스 폴트(§2.6.3.6), issue #6)`을 붙인다.
- 2385c60: XIP_CTRL(`0x14000000`)의 `CTRL`·`FLUSH`·`STAT`·`CTR_HIT`·`CTR_ACC`를 구현한다(이슈 #36, 데이터시트 §2.6.3.6 표 155~160, §2.1.2). 이전에는 모델이 없는 창이라 `0x14003000` 같은 원자적 별칭 쓰기가 "Write to undefined address" 경고만 남기고 무시됐다.

  - 추가: `CTRL`은 `POWER_DOWN`·`ERR_BADWRITE`·`EN`을 저장한다. 리셋값은 0x3이다. `POWER_DOWN`에 1을 쓰면 `EN`이 0이 된다. SET·CLR·XOR 별칭 쓰기는 다른 주변장치와 같이 쓴 비트만 바꾼다.
  - 추가: `FLUSH` 쓰기는 바로 끝나고 `FLUSH`는 0을 읽는다. `STAT`은 flush 완료와 빈 스트리밍 FIFO(0x3)를 읽는다. `CTR_HIT`은 캐시가 없어 0을 읽는다. `CTR_ACC`는 XIP 접근을 세지 않아 0을 읽는다. 하드웨어는 XIP 접근마다 올린다(표 160).
  - 변경: XIP 미러(`0x11000000`~`0x13ffffff`) 쓰기는 `CTRL.ERR_BADWRITE`가 1(리셋값)일 때만 버스 폴트다. 0이면 경고와 폴트 없이 무시한다(표 156).
  - 변경 없음: 별칭 주소 읽기 값은 `0xffffffff`다. 경고는 버스 경고 대신 주변장치 경고(`Unimplemented peripheral read`)로 남는다. `EN`·`POWER_DOWN`은 저장만 하고 flash 읽기에 영향이 없다.
  - 지원하지 않는 것: 캐시, 스트리밍 FIFO, XIP_AUX. `STREAM_ADDR`·`STREAM_CTR`·`STREAM_FIFO` 읽기는 경고와 `0xffffffff`다.
  - 단순화: 리셋 직후 `STAT.FLUSH_READY`는 1이다. 표 158 리셋 열은 0이고, 같은 표와 §2.6.3.2는 XIP 블록 리셋 때 flush(약 1024 사이클)가 일어난다고 쓴다. 이 모델은 flush를 바로 끝내므로 "진행 중이 아니면 1" 정의를 따른다.

- c29d0cb: XIP 캐시 SRAM 창(`0x15000000`)을 구현한다(데이터시트 §2.6.3.1, 표 156·157). 이전에는 모델 없는 슬레이브로 두어 접근마다 경고만 남기고 읽기는 `0xffffffff`, 쓰기는 무시했다.

  - 추가: `XIP_CTRL.CTRL.EN`과 `POWER_DOWN`이 모두 0이면 이 창이 16KB SRAM이다. `0x15000000`~`0x15ffffff` 세그먼트 전체에 `주소 & 0x3fff`로 미러된다. 8·16·32비트 읽기·쓰기와 명령 실행이 가능하다.
  - 변경: `EN`이 1이거나 `POWER_DOWN`이 1이면 접근할 수 없다. 경고를 남기고 `busFaults`를 올린다. 코어 명령이 접근하면 HardFault로 진입한다. 읽기는 `0xffffffff`, 쓰기는 무시한다. `EN`의 리셋값은 1이므로 기본 상태의 접근이 "경고 후 `0xffffffff`"에서 HardFault로 바뀐다. 펌웨어는 먼저 `CTRL.EN`을 0으로 써야 한다.
  - 변경: 처음 16KB 밖의 `0x15` 주소는 미매핑 폴트였다. 이제 같은 SRAM의 미러다.
  - 내용 보존: `FLUSH`, XIP_CTRL 레지스터 리셋, 칩 리셋(`RP2040.reset()`, watchdog 리셋)은 내용을 지우지 않는다(표 157, 에라타 RP2040-E9). 리셋 뒤 `CTRL.EN`은 1이므로 다시 0으로 써야 접근할 수 있다. `POWER_DOWN`도 내용을 지우지 않는다(표 156).
  - 가정(데이터시트에 없음): 처음 내용은 0이다.
  - 단순화: `EN` 전환은 내용을 지우지 않는다. 하드웨어는 `EN`이 1인 동안 캐시가 같은 데이터 메모리를 채우므로 내용이 바뀔 수 있다(표 156·157의 해석).
  - 지원하지 않는 것: 캐시 동작(`CTR_ACC`·`CTR_HIT`은 0), 스트리밍, XIP_AUX, 에라타 RP2040-E8. SSI 직렬 모드 중 XIP 읽기는 flash 값을 돌려준다. `bootFromFlash()`는 bootrom을 건너뛰는 단축 경로다.

- 5ab1ad9: - 동작 변경: XIP flash 창(`0x10000000`~`0x10ffffff`)에 쓰면 `rp2040.flash`가 바뀌지 않는다. 코어와 DMA의 8·16·32비트 쓰기가 모두 경고와 `busFaults` 없이 버려진다. 32비트 비정렬 쓰기의 정렬 오류 로그와 `busFaults`는 전과 같다. 데이터시트(§2.6.3.2, §2.6.3.6 표 156)는 이 쓰기를 캐시 항목 삭제로만 설명한다. flash가 바뀌지 않는다는 점은 이 설명에서 끌어낸 해석이다. 폭과 `CTRL.EN`에 관계없이 같다는 점은 가정이다.
  - 버스로 flash 내용을 준비하던 코드는 `rp2040.flash.set(...)` 또는 `rp2040.flashView`로 쓴다.
  - XIP 미러(`0x11000000`~`0x13ffffff`) 쓰기는 전과 같다. `CTRL.ERR_BADWRITE`가 1이면 버스 폴트이고 0이면 무시한다.
  - 동작 변경: GDB `M` 패킷의 flash 범위 쓰기는 버스를 거치지 않고 `rp2040.flash`를 직접 바꾼다. 하드웨어와 다른 디버거 전용 동작이다. 다음 명령 페치가 새 값을 읽는다.
- 466ea9c: XOSC `STATUS.BADWRITE`의 원자적 쓰기(XOR·SET·CLR 별칭)가 쓰지 않은 상태로 `BADWRITE`를 지우던 문제를 고친다(이슈 #11).

  - 수정: `STATUS`는 쓴 값의 bit 24가 1일 때만 `BADWRITE`를 지운다. 이전에는 `BADWRITE`가 켜져 있으면 원자적 쓰기가 bit 24를 쓰지 않아도 지웠고, XOR로 bit 24에 1을 쓰면 오히려 남았다.
  - 변경: CLR 별칭으로 bit 24에 1을 쓰면 이제 `BADWRITE`를 지운다. 이전에는 남았다. 이 동작은 데이터시트에 근거가 없는 가정이다.
  - 일반 쓰기의 동작은 그대로다.
  - 가정: 원자적 별칭이 WC 비트를 어떻게 다루는지는 데이터시트에 없다. UART·Timer·USB·PIO·ADC·SPI·PWM과 같은 방식(쓴 값의 1인 비트를 지움)을 따른다. CLR 별칭으로 bit 24를 쓸 때의 동작은 근거가 없어 테스트로 고정하지 않는다.

- a370ab3: XOSC가 `CTRL.FREQ_RANGE`와 `DORMANT`의 잘못된 값 쓰기에서도 `STATUS.BADWRITE`를 켜도록 고친다(이슈 #12).

  - 수정: `FREQ_RANGE`가 0xAA0~0xAA3이 아닌 값이면 `BADWRITE`를 켠다(0 포함). `DORMANT`는 0x636f6d61("coma")과 0x77616b65("wake") 외의 값이면 켠다. 데이터시트 표 261은 `CTRL_ENABLE`·`CTRL_FREQ_RANGE`·`COMA`의 잘못된 값에서 켠다고 쓴다.
  - 판정 값: 원자적 쓰기(XOR·SET·CLR 별칭)는 읽은 값과 쓴 값을 합친 결과로 판정한다. 기존 `ENABLE` 검사와 같다.
  - 가정: 표 261의 "COMA"를 `DORMANT` 레지스터의 잘못된 쓰기로 해석한다. 원문에 명시는 없다.

- ec01899: XOSC `CTRL`·`DORMANT`의 잘못된 값 처리와 `DORMANT` 리셋값을 데이터시트 표 260·262에 맞춘다(이슈 #13). 열거된 유효값이 아닌 값은 0을 포함해 모두 잘못된 값으로 본다.

  - `CTRL.ENABLE`: 0xd1e(DISABLE)·0xfab(ENABLE)이 아닌 값을 쓰면 `STATUS.BADWRITE`를 켜고 발진기를 켠다(표 260). 이전에는 BADWRITE만 켜고 발진기 상태는 그대로였다. dormant 중에는 `STABLE`을 켜지 않는다(`ENABLED` 처리는 이슈 #14 changeset 참고). `ENABLE`이 0인 경우는 SDK 부팅마다 나오므로 경고 대신 debug 로그만 남긴다.
  - `CTRL.FREQ_RANGE`: 0xAA0~0xAA3이 아닌 값을 쓰면 BADWRITE를 켜고 `CTRL[11:0]`은 이전 값을 유지한다(표 260). 이전에는 쓴 값을 그대로 저장했다. 그래서 BADWRITE를 지운 뒤 `ENABLE`을 SET 별칭으로만 써도 잘못된 FREQ_RANGE 때문에 BADWRITE가 다시 켜졌고, 이 경로가 사라진다.
  - `DORMANT`: 리셋값이 0에서 WAKE(0x77616b65)로 바뀐다(표 262). coma(0x636f6d61)·wake가 아닌 값을 쓰면 BADWRITE를 켜고 WAKE를 쓴 것과 같게 처리한다. dormant가 풀리고 `ENABLED` 상태면 `STABLE`이 켜지며 읽기 값은 WAKE다.
  - Pico SDK 초기화 순서(`ctrl = FREQ_RANGE` 뒤 `ENABLE`을 SET 별칭으로 쓰기)는 첫 쓰기의 `ENABLE` 0이 잘못된 값이라 BADWRITE를 켜고 발진기를 먼저 켠다. 순서를 마친 상태(`ENABLED`, `STABLE`, FREQ_RANGE 0xAA0)는 이전과 같다.
  - 변경 없음: 유효한 ENABLE·DISABLE·coma·wake 쓰기, 원자적 쓰기를 읽은 값과 쓴 값을 합친 값으로 판정하는 규칙.
  - 영향: 리셋 직후 `DORMANT`가 WAKE라서 이 상태에서 coma를 SET 별칭으로 쓰면 WAKE와 합친 값이 잘못돼 BADWRITE가 켜지고 WAKE가 선택된다. FREQ_RANGE를 쓰지 않고 `ENABLE`만 SET 별칭으로 쓰면 FREQ_RANGE가 0(잘못된 값)이라 BADWRITE가 켜진다.
  - 가정:
    - 잘못된 ENABLE의 `CTRL` 저장 값은 쓴 값 그대로다. 표 260에 "유지"가 없다.
    - 잘못된 ENABLE이 켜는 방식은 0xfab 쓰기와 같다.
    - FREQ_RANGE 이전 값 유지는 `CTRL` 읽기 값에도 적용한다. 표는 실제 값을 `STATUS.FREQ_RANGE`로 읽는다고 쓰지만 그 필드는 "항상 0"이라 읽기 값 해석이 모호하다.
    - FREQ_RANGE 리셋값은 표에 없어 0을 유지한다.
    - 잘못된 DORMANT 쓰기 뒤 읽기 값은 WAKE다.
    - 표 261의 "COMA"는 DORMANT 레지스터의 잘못된 쓰기로 해석한다.
    - SDK 순서의 첫 쓰기가 실물에서 BADWRITE를 켜는지는 확인하지 못했다.
  - 남는 동작: `ENABLE` 필드는 잘못된 값이어도 쓴 값 그대로 저장된다. BADWRITE를 지운 뒤 `ENABLE`을 SET 별칭으로 쓰면 합친 값이 잘못돼 BADWRITE가 다시 켜질 수 있다. 이 경로는 테스트로 고정하지 않았다.

- 970b52e: XOSC가 dormant 중 `CTRL`로 발진기를 켜는 쓰기를 `STATUS.ENABLED`에 반영하도록 고친다(이슈 #14).

  - 수정: dormant 중 `ENABLE`(0xfab)이나 발진기를 켜는 잘못된 `ENABLE` 값(이슈 #13)을 쓰면 `ENABLED`가 켜진다. `STABLE`은 켜지지 않고, 이후 `DORMANT`에 WAKE(또는 잘못된 값)를 쓰면 `STABLE`이 켜진다. 이전에는 `ENABLED`가 켜지지 않아 WAKE 뒤에도 다음 `ENABLE` 쓰기 전까지 `STABLE`이 꺼져 있었다.
  - 변경 없음: `DISABLE`은 dormant 중에도 `ENABLED`와 `STABLE`을 끈다. dormant가 아닐 때의 동작과 `DORMANT` 쓰기는 그대로다.
  - 가정: dormant 중 `STATUS.ENABLED`는 enabled 그대로 읽는다. 표 261의 `ENABLED`는 "enabled but not necessarily running and stable"이고, dormant 중 0이 된다는 문장은 표 260·261·262에 없다. 표 262와 §2.16.5는 발진을 멈춘다고만 쓰고 `ENABLED` 값은 말하지 않는다.
