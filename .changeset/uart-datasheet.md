---
'@cp949/rp2040js': patch
---

UART의 데이터시트 위반 세 건을 고친다.

- 동작 변경: RXINTR가 UARTIFLS.RXIFLSEL 기준을 따른다(표 455 420쪽, §4.2.6.2 412쪽). FIFO를 켜면 RX FIFO가 1/8, 1/4, 1/2, 3/4, 7/8(4, 8, 16, 24, 28단) 이상이 될 때 켜지고 기준보다 적어지면 꺼진다. UARTICR로 지우면 기준을 다시 가로지를 때까지 꺼져 있다. FIFO를 끄면 문자 하나로 켜지고 한 번 읽으면 꺼진다. 이전에는 문자를 받을 때마다 켰다.
- 동작 변경: 수신 타임아웃(RTINTR)을 모델링하지 않는다. FIFO를 켠 UART는 문자가 기준보다 적게 쌓이면 RX 인터럽트가 오지 않는다. 펌웨어가 폴링으로 읽어야 한다.
- 동작 변경: UARTIBRD·UARTFBRD 값이 UARTLCR_H를 쓸 때 반영된다(§4.2.3.2 407쪽, pico-sdk 목록 414쪽). 두 레지스터 읽기는 쓴 값을 바로 돌려주고, `baudRate`·`baudDivider`·프레임 시간·`onBaudRateChange`는 LCR_H를 쓴 뒤의 값을 쓴다. 반영한 분주기가 바뀐 LCR_H 쓰기에서만 `onBaudRateChange`가 불린다. 이전에는 IBRD·FBRD를 쓸 때마다 불렀다.
- 추가: UARTCR.LBE(비트 7) 루프백(§4.2.3.2.6 409쪽, 표 454 419쪽). LBE=1이면 보낸 문자가 프레임 시간 뒤 RX FIFO로 돌아오고 `onByte`로 나가지 않는다. 받는 쪽은 단어 길이 밖의 비트를 버리고 UARTEN·RXE가 켜져 있어야 받는다.
- 가정: 루프백한 문자를 외부로 내보내지 않는다. 데이터시트는 UARTTXD 경로가 UARTRXD로 연결된다고만 적는다. SPI의 LBM과 같다.
- 가정: reserved인 RXIFLSEL 0b101~0b111은 7/8로 둔다. TXIFLSEL과 같다.
- 가정: RXINTR는 TXINTR와 같이 기준을 가로지를 때 켜진다. UARTICR로 지운 뒤 FIFO가 기준 이상인 채 문자가 더 와도 다시 켜지지 않는다.
