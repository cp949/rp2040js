---
'@cp949/rp2040js': patch
---

UART의 데이터시트 위반 세 건을 고치고 수신 시간 초과 인터럽트를 추가한다.

- 동작 변경: RXINTR가 UARTIFLS.RXIFLSEL 기준을 따른다(표 455 420쪽, §4.2.6.2 412쪽). FIFO를 켜면 RX FIFO가 1/8, 1/4, 1/2, 3/4, 7/8(4, 8, 16, 24, 28단) 이상이 될 때 켜지고 기준보다 적어지면 꺼진다. UARTICR로 지우면 기준을 다시 가로지를 때까지 꺼져 있다. FIFO를 끄면 문자 하나로 켜지고 한 번 읽으면 꺼진다. 이전에는 문자를 받을 때마다 켰다.
- 추가: 수신 시간 초과 인터럽트(RTINTR, UARTRIS·UARTMIS·UARTIMSC·UARTICR의 비트 6, 표 456~459 420~422쪽). RX FIFO가 비어 있지 않은 채 마지막 문자를 받은 뒤 32비트 시간(32 x 16 x 분주기 clk_peri 주기, §4.2.6.4 412쪽) 동안 새 문자가 없으면 켜진다. RX FIFO를 모두 읽어 비우거나 UARTICR의 RTIC로 쓰면 내려간다. RXIFLSEL=0(4문자) 같은 기준에 못 미치는 문자도 인터럽트로 읽을 수 있다(pico-sdk `uart_set_irq_enables`). `onBaudRateChange`로 알려지는 보율 변경과 clk_peri 변경은 대기 중인 시간 초과의 남은 시간에 반영된다.
- 동작 변경: UARTIBRD·UARTFBRD 값이 UARTLCR_H를 쓸 때 반영된다(§4.2.3.2 407쪽, pico-sdk 목록 414쪽). 두 레지스터 읽기는 쓴 값을 바로 돌려주고, `baudRate`·`baudDivider`·프레임 시간·`onBaudRateChange`는 LCR_H를 쓴 뒤의 값을 쓴다. 반영한 분주기가 바뀐 LCR_H 쓰기에서만 `onBaudRateChange`가 불린다. 이전에는 IBRD·FBRD를 쓸 때마다 불렀다.
- 추가: UARTCR.LBE(비트 7) 루프백(§4.2.3.2.6 409쪽, 표 454 419쪽). LBE=1이면 보낸 문자가 프레임 시간 뒤 RX FIFO로 돌아오고 `onByte`로 나가지 않는다. 받는 쪽은 단어 길이 밖의 비트를 버리고 UARTEN·RXE가 켜져 있어야 받는다.
- 가정: 루프백한 문자를 외부로 내보내지 않는다. 데이터시트는 UARTTXD 경로가 UARTRXD로 연결된다고만 적는다. SPI의 LBM과 같다.
- 가정: reserved인 RXIFLSEL 0b101~0b111은 7/8로 둔다. TXIFLSEL과 같다.
- 가정: 시간 초과는 새 문자를 받을 때만 시간을 다시 센다. FIFO를 읽어도 다시 세지 않는다. 원문 §4.2.6.4는 "no more data is received during a 32-bit period"만 적는다. 켜진 뒤에는 UARTICR로 지워도 FIFO에 문자가 남아 있는 한 다시 켜지지 않고, 다음 문자를 받으면 다시 센다.
- 가정: 시간 초과는 FIFO를 껐을 때(한 칸)도 같은 조건을 쓴다. 원문은 FIFO 사용 여부로 나누지 않는다. FIFO를 끄면 문자마다 RXINTR도 오른다.
- 가정: 분주기를 반영하지 않았으면(IBRD=0) 시간을 계산할 수 없어 시간 초과를 세지 않는다. UARTEN이 꺼져 있으면 켜지 않는다. 가득 차서 버려지는 문자도 시간을 다시 센다.
- 가정: RXINTR는 TXINTR와 같이 기준을 가로지를 때 켜진다. UARTICR로 지운 뒤 FIFO가 기준 이상인 채 문자가 더 와도 RXRIS는 다시 서지 않는다. RTIM을 켠 경우 RTRIS가 대신 알린다.
