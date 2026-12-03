---
'@cp949/rp2040js': patch
---

PIO의 ISR·OSR·카운트와 IN·OUT·PUSH·PULL 규칙을 `StateMachine.shifter`로 모으면서 공개 멤버를 정리한다.

- 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
  - `StateMachine.pushThreshold`, `StateMachine.pullThreshold`: 임계값은 `StateMachine.shifter`가 SHIFTCTRL에서 읽는다.
- 공개 멤버를 더했다.
  - `StateMachine.shifter`: ISR·OSR·두 카운트와 시프트 규칙을 가진 `PioShifter`
- `StateMachine.inputShiftReg`, `inputShiftCount`, `outputShiftReg`, `outputShiftCount`는 필드에서 접근자로 바꿨다. 읽고 쓰는 방식과 값은 같고 `StateMachine.shifter`의 `isr`·`isrCount`·`osr`·`osrCount`로 이어진다.
