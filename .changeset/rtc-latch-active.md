---
'@cp949/rp2040js': patch
---

RTC가 clk_rtc를 따르고, RTC_0 읽기가 RTC_1을 래치하며, RTC_ACTIVE가 늦게 서게 한다(§4.8.4·§4.8.5.3).

- 동작 변경: RTC 틱이 클록 트리의 clk_rtc를 따른다. 틱 도중 clk_rtc가 바뀌면 이미 센 틱은 이전 값으로 합친다.
- 동작 변경: RTC_0을 읽으면 RTC_1이 래치된다. 다음 RTC_0 읽기까지 RTC_1은 그 값을 낸다. 이전에는 RTC_1이 항상 현재 날짜였다.
- 동작 변경: RTC_ACTIVE는 RTC_ENABLE이 바뀐 뒤 clk_rtc 2주기(§4.8.4 "2 clk_rtc clock periods") 뒤에 따른다. 이전에는 바로 따랐다.
- 가정: RTC_0을 읽은 적이 없으면 RTC_1은 현재 날짜를 낸다(리셋값 undef). RTC_ACTIVE만 늦추고 시각 세기와 알람은 쓴 시각부터 시작한다. MATCH_ACTIVE는 지연 없이 따른다.
