---
'@cp949/rp2040js': patch
---

bit 31이 켜지면 음수로 읽히던 레지스터를 부호 없는 값으로 읽도록 고친다.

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
