---
'@cp949/rp2040js': patch
---

I2C의 데이터시트 위반 네 건을 고친다.

- 동작 변경: IC_DATA_CMD를 읽을 때 FIRST_DATA_BYTE가 비트 11에 선다(표 477, 453쪽). 이전에는 비트 10에 서서 RESTART와 같은 위치였다.
- 동작 변경: 마스터가 방향이 바뀌는 명령 앞에서 RESTART를 보낸다. IC_DATA_CMD의 RESTART 비트(비트 10)가 1이면 방향이 같아도 RESTART를 보낸다(표 477, 454쪽). `onStart(true)`가 이때 불린다. 이전에는 RESTART 비트가 있을 때만 보냈고 방향이 바뀌어도 같은 전송에서 읽기와 쓰기를 이어 갔다.
- 동작 변경: IC_CON.IC_RESTART_EN이 0이면 RESTART 자리에 STOP과 START를 보낸다(표 477, 454쪽). 중간 STOP에서 STOP_DET가 선다. START BYTE는 ABRT_SBYTE_NORSTRT, 10비트 주소 읽기는 ABRT_10B_RD_NORSTRT로 abort한다(표 474 451쪽, 표 503 470쪽). ABRT_SBYTE_NORSTRT는 IC_CLR_TX_ABRT를 읽어도 원인이 남아 있으면 지워지지 않는다.
- 동작 변경: 첫 명령의 RESTART 비트는 `onStart(false)` 한 번이다. 이전에는 `onStart(true)`를 불렀다.
- 동작 변경: IC_CON.RX_FIFO_FULL_HLD_CTRL(비트 9)이 1이면 RX FIFO가 가득 찼을 때 RX_OVER로 버리지 않고 읽기를 멈춘다. CPU가 IC_DATA_CMD를 읽어 자리가 나면 멈춘 바이트를 넣고 전송을 이어 간다(표 474, 451쪽).
- 가정: RX_FIFO_FULL_HLD_CTRL로 읽기를 붙잡은 채 IC_ENABLE.ENABLE을 0으로 쓰거나 ABORT를 쓰면, 붙잡은 바이트를 버리고 전송을 STOP으로 끝낸다. CPU가 읽어야 끝나는 바이트라 그대로 두면 컨트롤러가 멈춘다. 원문은 이 경우를 정하지 않는다.
- 가정: RESTART 비트가 0이고 방향이 같을 때는 IC_RESTART_EN과 상관없이 같은 전송을 잇는다. 표 477은 방향이 바뀔 때만 RESTART 또는 STOP과 START를 요구한다.
- 가정: 고속 모드는 IC_RESTART_EN=0일 때 금지 동작이지만 고속 모드를 모델링하지 않아 abort하지 않는다.
- 내부 변경: 리셋값을 필드 초기화와 `reset()`이 같은 상수로 쓴다.
