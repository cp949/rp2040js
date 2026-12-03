---
'@cp949/rp2040js': minor
---

클록 트리에 clk_rtc를 추가한다.

- 기능 추가: `ClockName`에 `'rtc'`가 생긴다. `clocks.frequency('rtc')`·`onChange('rtc', ...)`로 읽고, `CLK_RTC_CTRL`·`CLK_RTC_DIV`(INT[31:8]·FRAC[7:0])를 쓰면 다시 계산한다. FC0_SRC 13(clk_rtc)을 잰다.
- 기본값은 46875 Hz다. pico-sdk `clocks_init()`가 clk_rtc를 PLL_USB 48 MHz ÷ 1024로 맞추는 값이다.
- 동작 변경: 이전에는 `CLK_RTC_CTRL`·`CLK_RTC_DIV`를 저장만 하고 주파수를 계산하지 않았다. FC0_SRC 13은 DIED였다.
