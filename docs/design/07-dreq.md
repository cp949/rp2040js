# DREQ

주변장치가 DMA에 내는 요청(DREQ) 신호의 레벨 저장소와 갱신 규칙이다. 구현은 `packages/rp2040js/src/dreq.ts`의 `DREQLines`이고, `RP2040.dreq`가 소유한다.

## 구성

| 역할                  | 담당                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| 요청 조건 계산        | 주변장치. 조건이 주변장치마다 달라 `DREQLines`는 계산하지 않는다.                                             |
| 레벨 저장·깨우기      | `DREQLines`. 채널(`DREQChannel`)마다 레벨 하나를 둔다.                                                        |
| 대기 채널 예약        | `RPDMA.wakeChannels()`. `RP2040`이 `DREQLines` 생성자 첫 콜백으로 연결한다.                                   |
| 펄스 신용             | `RPDMA.pulseChannels()`. 생성자 둘째 콜백이다. 카운터는 `RPDMAChannel` 안에 있다.                             |
| 레벨 읽기와 전송 판단 | `RPDMAChannel.nextDelay()`. `isHigh(treq)`가 참이거나 신용이 있거나 TREQ가 Permanent(0x3f)이면 바로 전송한다. |

## 호출 계약

- `set(channel, level)`: 주변장치가 자기 조건의 결과를 알린다. 조건이 바뀔 수 있는 곳에서 매번 부른다.
- 레벨이 낮음에서 높음으로 바뀔 때만 깨우기 콜백을 부른다. 이미 높은 레벨을 다시 올려도 부르지 않는다.
- 레벨을 내릴 때는 깨우지 않는다.
- `pulse(channel)`: 한 사이클짜리 요청이다. 레벨을 건드리지 않고 펄스 처리기(`RPDMA.pulseChannels()`)를 부른다. `TREQ_SEL`이 그 신호인 DMA 채널은 신용 카운터가 1 오르고 기다리던 전송을 다시 예약한다.
- 채널이 Idle이거나 EN=0이어도 `TREQ_SEL`이 그 신호이면 신용이 쌓인다. `TREQ_SEL`이 다른 신호인 채널에는 쌓이지 않고, 아무 채널도 고르지 않은 펄스는 사라진다. 신용 규칙은 [DMA 페이싱](18-dma-pacing.md)이다.
- `isHigh(channel)`: 지금 레벨을 읽는다.

## 대기 채널 깨우기

- `RPDMA.wakeChannels(channel)`은 `treq`가 그 채널인 DMA 채널의 `wake()`를 부른다. 채널은 BUSY이고 EN=1일 때만 전송을 예약한다([DMA 전송 시퀀스](16-dma-sequence.md)).
- 전송 시퀀스는 전송 하나를 끝낸 뒤 `nextDelay()`로 레벨을 다시 읽는다. 레벨이 높은 동안은 계속 전송하고, 낮아지면 멈춘다.
- 채널을 시작할 때 레벨이 이미 높으면 깨우기 없이 바로 전송한다.
- TREQ 0x3b~0x3e은 페이싱 타이머이고 DREQ 레벨과 무관하다. `RPDMA.pacingDelay()`가 다음 TREQ까지의 시간을 정한다. X나 Y가 0이면 `nextDelay()`가 `null`을 돌려주고 전송하지 않는다. `TIMERn`을 쓰면 그 타이머를 고른 대기 채널을 깨운다([DMA 페이싱](18-dma-pacing.md)).

## 주변장치별 조건

| 주변장치 | 채널                 | 레벨 조건                                                                                                                 |
| -------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| SPI      | TX, RX               | `SSE`와 `TXDMAE`가 켜지고 TX FIFO가 차지 않음. `SSE`와 `RXDMAE`가 켜지고 RX FIFO가 비지 않음.                             |
| UART     | TX, RX               | UART가 켜지고 `TXDMAE`가 켜지고 TX FIFO가 차지 않음. UART가 켜지고 `RXDMAE`가 켜지고 RX FIFO가 비지 않음.                 |
| PIO      | 상태 머신마다 TX, RX | TX FIFO가 차지 않음. RX FIFO가 비지 않음. enable 비트는 보지 않는다. 갱신은 `PioFifoPair`가 맡는다([22](22-pio-fifo.md)). |
| I2C      | TX, RX               | `TDMAE`가 켜지고 TX FIFO 수준이 `IC_DMA_TDLR` 이하. `RDMAE`가 켜지고 RX FIFO 수준이 `IC_DMA_RDLR`보다 큼.                 |
| ADC      | DREQ_ADC             | `FCS.DREQ_EN`이 켜지고 FIFO 수준이 `FCS.THRESH` 이상(§4.9.6).                                                             |
| PWM      | 슬라이스마다 WRAP    | 레벨 없음. wrap마다 `pulse()`(§4.5.2.7).                                                                                  |

- `DREQ_XIP_STREAM`, `DREQ_XIP_SSITX`, `DREQ_XIP_SSIRX`는 모델에 내는 주변장치가 없다.
- SPI와 UART의 버스트 요청(BREQ)과 DMACLR은 모델링하지 않는다.

## 리셋

- 칩 리셋(`RP2040.reset()`)은 `dreq.reset()`으로 모든 레벨을 내린다. DMA 리셋보다 먼저 한다.
- `reset()`은 깨우기 콜백을 부르지 않는다.
- 이어서 리셋되는 주변장치는 `reset()` 안에서 자기 레벨을 다시 정한다.
- RESETS 블록 리셋(`ResetSequence.resetBlocks(mask)`)이 DMA만 리셋하면 `dreq`는 그대로다. 다른 주변장치가 낸 레벨이 남는다. 표의 규칙은 `08-reset-sequence.md`다.

## 가정

- 레벨 기반 요청의 전송 단위는 단일 전송 하나다. 레벨이 높은 동안 전송마다 `nextDelay()`가 다시 판단한다.
- 하드웨어의 DMA 요청 신호 타이밍(주변장치 클록 도메인 동기화)은 모델링하지 않는다.
