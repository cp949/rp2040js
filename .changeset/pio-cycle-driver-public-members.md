---
'@cp949/rp2040js': patch
---

PIO의 분주기를 `StateMachine.divider`로 모으면서 공개 멤버를 정리한다.

- 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
  - `StateMachine.clockDivInt`, `StateMachine.clockDivFrac`, `StateMachine.divisor`: CLKDIV 값은 `StateMachine.divider`가 가진다. 레지스터(`SMx_CLKDIV`)로 읽고 쓰는 값은 같다.
  - `StateMachine.clkDivRestart()`, `StateMachine.advanceDivider()`: `StateMachine.divider`의 `restart()`·`advance()`로 옮겼다.
- 공개 멤버를 더했다.
  - `StateMachine.divider`: CLKDIV와 분주기 누산값을 가진 `PioClockDivider`
