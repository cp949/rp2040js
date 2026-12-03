---
'@cp949/rp2040js': patch
---

USB 호스트 모드 레지스터의 데이터시트 위반을 고친다.

- 동작 변경: ADDR_ENDP1..15가 예약 비트를 저장하지 않는다(표 420 389쪽). 쓰기 가능 비트는 INTEP_PREAMBLE(26), INTEP_DIR(25), ENDPOINT(19:16), ADDRESS(6:0)다. 이전에는 쓴 값을 그대로 읽었다.
- 동작 변경: ADDR_ENDP는 호스트·장치 모드 모두 ENDPOINT(19:16)와 ADDRESS(6:0)만 저장한다(표 419 389쪽). 이전에는 호스트 모드 읽기에 마스크가 없었다. 장치 모드 읽기 마스크는 비트 18:15와 6:0이라 ENDPOINT와 어긋났다.
- 동작 변경: SIE_CTRL의 SC 비트(RESET_BUS 13, RESUME 12, STOP_TRANS 4, START_TRANS 0)가 쓰면 동작하고 스스로 지워진다(표 424 390~391쪽). RESET_BUS·RESUME·STOP_TRANS는 0으로 읽는다. START_TRANS는 트랜잭션이 진행 중일 때만 1로 읽고 끝나면 0이 된다. 이전에는 쓴 값이 남아, 별칭 SET 쓰기가 진행 중인 트랜잭션을 다시 시작하거나 RESET_BUS를 반복했다.
- 동작 변경: 진행 중인 트랜잭션은 START_TRANS에 0을 쓰거나 CLR 별칭으로 지워도 멈추지 않는다. STOP_TRANS가 멈춘다. 완료 알람을 취소해 TRANS_COMPLETE를 올리지 않고 START_TRANS를 지운다.
- 동작 변경: 장치가 없어 RX_TIMEOUT이 나거나, 장치 모드이거나, 전송 종류 비트(SEND_SETUP·RECEIVE_DATA·SEND_DATA)가 없으면 START_TRANS가 남지 않는다. 이전에는 1로 남아 이후 시작을 막을 수 있었다.
- 동작 변경: SIE_CTRL이 예약 비트(23:19, 14, 7, 5)를 저장하지 않는다.
- 가정: 같은 쓰기에 STOP_TRANS와 START_TRANS가 함께 오면 STOP_TRANS를 우선한다. 진행 중에 START_TRANS=1을 다시 쓰면 새 트랜잭션 없이 무시한다. 데이터시트에 순서와 중복 쓰기 동작이 없다.
- 가정: STOP_TRANS는 DPRAM 반영과 BUFF_STATUS를 되돌리지 않는다. 시뮬레이터는 이 둘을 트랜잭션 시작 때 처리한다. RESUME은 원격 깨우기를 모델링하지 않아 쓴 뒤 동작 없이 지운다.
