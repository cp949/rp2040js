---
'@cp949/rp2040js': patch
---

PIO의 핀 출력 래치와 OUT_STICKY 창을 `RPPIO.pins`로 모으면서 공개 멤버를 정리한다.

- 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
  - `RPPIO.outputValues`, `RPPIO.outputDirections`: `RPPIO.pins`의 같은 이름 멤버로 옮겼다. 핀 출력 값은 `DBG_PADOUT`·`DBG_PADOE` 레지스터로도 읽는다.
  - `RPPIO.pinValuesChanged()`, `RPPIO.pinDirectionsChanged()`, `RPPIO.commitPinWindow()`, `RPPIO.checkChangedPins()`: `RPPIO.pins`의 `drive()`·`release()`·`checkChanged()`로 옮겼다.
  - `RPPIO.oldPinValues`, `RPPIO.oldPinDirections`: `RPPIO.pins` 안으로 옮겼다.
  - `StateMachine.stickyPins`, `StateMachine.stickyDirs`, `StateMachine.releaseSticky()`: sticky 창은 `RPPIO.pins`가 상태 머신 번호별로 가진다.
- 공개 멤버를 더했다.
  - `RPPIO.pins`: 핀 레벨·방향 래치, OUT_STICKY 창, 변경 핀 알림을 가진 `PioPinOutput`
- `RPPIO.pinValues`, `RPPIO.pinDirections`는 `RPPIO.pins`의 래치를 읽고 쓰는 접근자로 남는다. 읽고 쓰는 값은 같다.
- `StateMachine.reset()`은 sticky 창을 지우지 않는다. 블록 리셋(`RPPIO.reset()`)이 지운다.
