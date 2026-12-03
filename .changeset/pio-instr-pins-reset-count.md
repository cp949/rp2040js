---
'@cp949/rp2040js': patch
---

PIO의 주입 명령 핀 알림과 OSR 카운터 리셋값을 데이터시트대로 고친다.

- 동작 변경: `SMx_INSTR`로 주입한 명령이 바꾼 핀이 다음 클록을 기다리지 않고 바로 GPIO 출력에 나간다(표 394 "execute an instruction immediately"). `OUT_STICKY`를 끄는 쓰기나 `CTRL.SM_RESTART`로 거둔 뒤 다른 `OUT_STICKY` 상태 머신의 쓰기가 드러나면 그 핀도 바로 바뀐다.
- 동작 변경: 리셋 직후 OSR 시프트 카운터가 32다(§3.5.4 "At reset, or upon CTRL_SM_RESTART assertion ... OSR to 32"). 이전에는 0이라 autopull을 켜도 첫 `OUT`이 TX FIFO를 가져오지 않았다. `SM_RESTART`는 이미 32였다.
- 같은 핀을 여러 상태 머신이 쓸 때 번호가 높은 쪽이 이기는 동작(§3.5.6.1)은 이미 맞았다. 같은 사이클에서 상태 머신을 번호순으로 실행하기 때문이다. 테스트로 고정한다.
