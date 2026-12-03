---
'@cp949/rp2040js': patch
---

PIO의 FIFO 구현을 `StateMachine.fifos`로 모으면서 공개 멤버를 정리한다.

- 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
  - `StateMachine.rxFIFO`, `StateMachine.txFIFO`: `StateMachine.fifos`(TX·RX FIFO 한 쌍)로 옮겼다.
  - `StateMachine.outPinValues`, `StateMachine.outPinDirection`: 읽는 곳이 없는 값이었다.
  - `RPPIO.txStall`, `RPPIO.rxStall`: 멈춤 래치는 `StateMachine.fifos`가 상태 머신마다 가진다.
  - `RP2040.gpioIrqStatusChanged`, `RP2040.updateIOInterrupt`: IO_BANK0 인터럽트 라인 계산을 `RPIO`가 맡는다.
- `RPPIO.fdebug`를 필드에서 private getter로 바꿨다. FDEBUG는 PIO 레지스터(`0x50200008`)로 읽는다.
- 공개 멤버를 더했다.
  - `StateMachine.fifos`
  - `RP2040.ioBank0`: private에서 public으로 바꿨다. `pwm`·`clocks` 같은 다른 주변장치 필드와 같은 방식이다.
