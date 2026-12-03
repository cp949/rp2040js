# DMA 전송 시퀀스

DMA 채널 하나의 전송 시퀀스(트리거부터 완료·중단까지)가 따르는 상태 전이, 완료 순서, 레지스터 읽기 값이다. 구현은 `packages/rp2040js/src/dma-sequence.ts`의 `DMASequence`이고, 채널(`RPDMAChannel`, `packages/rp2040js/src/peripherals/dma.ts`)마다 하나를 가진다. 근거는 데이터시트 §2.5.1.2, §2.5.2, §2.5.5.3과 표 149·150이다. 버스 오류 정지·신용·페이싱은 [DMA 페이싱](18-dma-pacing.md)이 맡는다.

## 구성

| 역할                                                      | 담당                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------- |
| 남은 전송 수, 전송 알람, BUSY, 시작·다시 예약·중단·리셋   | `DMASequence`                                              |
| 완료 순서(BUSY 해제, onComplete 호출)                     | `DMASequence`                                              |
| 레지스터 저장, CTRL에서 뽑은 값(TREQ, CHAIN_TO, 링, 크기) | `RPDMAChannel`                                             |
| 데이터 한 번 이동(주소 증가, 링, BSWAP, sniffer 입력)     | `RPDMAChannel.moveOne()`([DMA sniffer](24-dma-sniffer.md)) |
| 버스 오류 판정, 오류 비트, 오류 인터럽트                  | `RPDMAChannel.moveOne()`([DMA 페이싱](18-dma-pacing.md))   |
| 다음 전송까지의 시간(DREQ 레벨, 페이싱 타이머, Permanent) | `RPDMAChannel.nextDelay()`                                 |
| 완료 인터럽트와 CHAIN_TO 채널 시작                        | `RPDMAChannel.complete()`                                  |
| DREQ가 오를 때 기다리는 채널 깨우기                       | `RPDMA.wakeChannels()`가 `RPDMAChannel.wake()`를 부른다    |
| CTRL.BUSY와 TRANS_COUNT 읽기 값                           | `RPDMAChannel`이 `DMASequence.busy`와 `remaining`을 읽는다 |

`DMASequence`는 `RP2040`과 `RPDMA`를 import하지 않는다. 생성자 인자 `DMASequenceOptions`로 받는 것은 다음과 같다.

- `clock`: 전송 알람을 만드는 가상 시계.
- `enabled()`: CTRL.EN이 켜졌는지.
- `moveOne()`: 데이터를 한 번 옮기고 성공 여부를 돌려준다. true이면 남은 전송 수를 모듈이 줄인다. false는 채널이 버스 오류로 그 전송을 하지 못했다는 뜻이다.
- `nextDelay()`: 다음 전송까지 남은 시간(ns). 0은 바로 전송하고, `null`은 DREQ를 기다린다.
- `onComplete()`: 시퀀스가 끝났을 때 부른다. BUSY는 이미 꺼져 있다.

## 상태와 전이

CTRL의 BUSY 비트는 저장하지 않고 시퀀스 상태에서 읽는다. 상태는 셋이다.

- Idle: BUSY=0, 남은 전송 수 0, 알람 없음.
- Running: BUSY=1, EN=1. 알람을 걸었거나 DREQ를 기다린다.
- Paused: BUSY=1, EN=0. 알람 없음.

| 호출                      | 조건                                         | 결과                                                                                             |
| ------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `start(count)`            | Idle이고 EN=1                                | BUSY를 켜고 남은 전송 수를 `count`로 한다. 이어서 `reschedule()`와 같이 알람을 건다.             |
| `start(count)`            | BUSY이거나 EN=0                              | 무시한다. 남은 전송 수를 바꾸지 않는다.                                                          |
| `reschedule()`            | BUSY가 아니거나 EN=0                         | 알람을 지운다.                                                                                   |
| `reschedule()`            | BUSY, EN=1, 남은 전송 수 1 이상, 지연이 숫자 | 알람을 그 지연 뒤로 건다. 이미 건 알람은 같은 시각 알람의 맨 뒤로 간다.                          |
| `reschedule()`            | BUSY, EN=1, 남은 전송 수 1 이상, 지연이 null | 알람을 지우고 DREQ를 기다린다.                                                                   |
| `reschedule()`            | BUSY, EN=1, 남은 전송 수 0                   | 완료 알람을 0 ns 뒤로 건다.                                                                      |
| 알람, 남은 전송 수 1 이상 | `moveOne()`이 true                           | `moveOne()`을 부르고, 그사이 시퀀스가 바뀌지 않았으면 남은 전송 수를 1 줄인다.                   |
| 알람, 남은 전송 수 1 이상 | `moveOne()`이 false                          | 남은 전송 수를 줄이지 않고 알람을 지운 채 Idle(BUSY=0)로 멈춘다. `onComplete()`를 부르지 않는다. |
| 알람, 남은 전송 수 0      | -                                            | 전송 없이 완료한다.                                                                              |
| `abort()`                 | 어느 상태든                                  | Idle로 간다. 알람을 지우고 남은 전송 수를 0으로 한다. `onComplete()`를 부르지 않는다.            |
| `reset()`                 | 어느 상태든                                  | `abort()`와 같다.                                                                                |

- `reschedule()`은 CTRL을 쓸 때마다, DREQ가 오를 때, 전송 하나를 마친 뒤 남은 전송이 있을 때 부른다.
- 알람은 BUSY이고 EN=1이고 남은 전송 수가 1 이상일 때만 건다. 남은 전송 수가 0인 BUSY(길이 0 트리거) 하나만 예외다.
- 남은 전송 수는 `moveOne()` 뒤에만 줄어들어 음수가 되지 않는다.
- 세대 번호: `start()`·`abort()`·`reset()`마다 1씩 오른다. 알람은 `moveOne()` 앞뒤의 세대 번호를 비교해 시퀀스가 바뀌었는지 안다. 번호가 바뀌었으면 `moveOne()`이 false를 돌려줘도 새 시퀀스를 건드리지 않는다.
- `moveOne()`이 false이면 남은 전송 수는 실패한 전송을 포함한 값으로 남는다. 다음 `start()`가 새 시퀀스를 시작하고, `abort()`는 지금처럼 개수를 지운다. 시퀀스는 오류라는 개념을 모른다. 오류 비트와 인터럽트는 채널이 `moveOne()` 안에서 올린다.
- EN=0은 일시정지다. BUSY를 유지하고 알람만 지운다. EN이 다시 1이 되면 CTRL 쓰기가 `reschedule()`을 불러 이어서 전송한다.
- 길이 0으로 트리거하면 BUSY를 켜고 완료 알람을 0 ns 뒤로 건다. 같은 호출 안에서 끝내지 않는다.
- `moveOne()` 안에서 `abort()`나 `reset()`이 일어나면 남은 전송 수를 줄이지 않고 완료하지 않는다. 이어서 `start()`로 새 시퀀스가 시작돼도 같다. 그 전송은 옛 시퀀스의 것이라 새 시퀀스의 남은 전송 수를 줄이지 않는다. 새 시퀀스는 `start()`가 건 알람으로 진행한다.
- `moveOne()` 안에서 EN이 꺼지면 다음 전송을 예약하지 않고 Paused가 된다. 마지막 전송이면 EN과 관계없이 완료한다.
- 완료할 때 알람을 지운다. `moveOne()` 안에서 CTRL 쓰기나 DREQ 상승이 `reschedule()`을 불러 다시 건 알람이 Idle에서 울려 완료가 두 번 일어나지 않게 한다.

## 완료 순서

시퀀스가 끝나면 다음 순서로 일어난다.

1. BUSY를 끈다.
2. `onComplete()`가 CTRL.IRQ_QUIET가 꺼져 있으면 INTR의 채널 비트를 올린다.
3. `onComplete()`가 CHAIN_TO가 자기 자신이 아닌 채널을 `start()`한다.

- 인터럽트와 체인 시작이 일어날 때 이 채널의 BUSY는 이미 꺼져 있다. 체인 대상이 이 채널을 CHAIN_TO로 가리켜도 다시 시작할 수 있다.
- 중단은 인터럽트도 체인도 내지 않는다.
- 버스 오류 정지는 완료가 아니다. 인터럽트는 채널이 오류 때 따로 올리고, 체인은 시작하지 않는다.

## 레지스터 규칙

- CTRL.BUSY(비트 24)는 `DMASequence.busy`다. CTRL 쓰기로 바꿀 수 없다.
- TRANS_COUNT 읽기는 `DMASequence.remaining`이다. 시퀀스가 없을 때는 0이다.
- TRANS_COUNT 쓰기는 다음 시퀀스의 길이(`DBG_TCR`)만 바꾼다. 진행 중인 시퀀스의 남은 전송 수는 바꾸지 않는다.
- 트리거 레지스터(CTRL_TRIG, AL1_TRANS_COUNT_TRIG, AL2_WRITE_ADDR_TRIG, AL3_READ_ADDR_TRIG)에 0이 아닌 값을 쓰면 `start()`한다. 쓴 값이 반영된 뒤의 EN을 쓴다(§2.5.2.1).
- 트리거 레지스터에 0을 쓰면 시작하지 않는다(null trigger, §2.5.2.3). CTRL.IRQ_QUIET가 켜져 있으면 쓴 채널의 인터럽트를 올린다.
- `MULTI_CHAN_TRIGGER` 쓰기는 1인 비트의 채널마다 `start()`한다. `CHAN_ABORT` 쓰기는 1인 비트의 채널마다 `abort()`한다.
- `CHAN_ABORT`, `MULTI_CHAN_TRIGGER`, `FIFO_LEVELS` 읽기는 0이다. `FIFO_LEVELS`의 리셋값은 0이다(표 149).
- SET·XOR·CLR 별칭 쓰기는 읽은 값에 합친다. 위 세 레지스터는 읽기가 0이라 별칭이 0을 기준으로 계산한다. 규칙은 [버스](02-bus.md)의 `peekUint32` 설명을 따른다.

## 리셋

`RPDMAChannel.reset()`은 `DMASequence.reset()`을 먼저 부른다. 알람을 지우고 Idle로 돌린다. 이어서 CTRL·주소·TRANS_COUNT 레지스터를 리셋값으로 돌린다. 리셋 중에는 `onComplete()`를 부르지 않는다. DREQ 레벨은 [DREQ](07-dreq.md)가 소유하므로 건드리지 않는다.

## 가정

데이터시트가 정하지 않아 이 모델이 정한 동작이다.

- 길이 0 시퀀스: BUSY를 켜고 0 ns 뒤 전송 없이 일반 완료와 같은 순서로 끝낸다. §2.5.1.2는 길이 0 동작을 서술하지 않는다. 같은 호출 안에서 끝내지 않는 이유는 길이 0 채널끼리 체인하면 호출이 끝없이 쌓이기 때문이다.
- 완료 순서: BUSY 해제, 인터럽트, 체인 시작. 하드웨어의 순서는 데이터시트에 없다. 이 모델에서 인터럽트 설정은 NVIC의 pending·대기 플래그만 바꾸고 DMA 상태를 읽거나 알람을 걸지 않는다. 그래서 인터럽트와 체인 시작의 순서는 버스에서 구별되지 않는다.
- 전송 중 중단 뒤 다시 시작: 진행 중이던 전송은 옛 시퀀스에 속하고, 새 시퀀스는 `TRANS_COUNT`에 쓴 값부터 센다. §2.5.5.3은 옛 시퀀스의 전송이 끝나기 전에 새 시퀀스를 시작하면 동작을 예측할 수 없다고만 쓴다.
- 첫 TREQ 위상: 페이싱 타이머는 `TIMERn`을 쓴 순간부터 흐른다. 트리거 뒤 첫 TREQ 시각에 전송한다([DMA 페이싱](18-dma-pacing.md)). DREQ 레벨이 이미 높거나 신용이 있거나 TREQ가 Permanent이면 바로(0 ns 뒤) 전송한다.
- `CTRL_TRIG`에 0을 쓰는 경우: 쓰기로 CTRL이 먼저 0이 되므로 그 쓰기 자체는 IRQ_QUIET 인터럽트를 내지 않는다. 다른 트리거 레지스터에 0을 쓰면 CTRL이 그대로라 IRQ_QUIET가 켜져 있을 때 인터럽트를 낸다. SDK 제어 블록 체인이 후자를 쓴다.
- 중단: 즉시 Idle이 된다. 하드웨어는 전송 중이던 버스 접근이 끝날 때까지 BUSY와 `CHAN_ABORT` 비트를 유지한다(§2.5.5.3, 표 150). 이 모델의 전송은 알람 한 번에 끝나므로 진행 중인 접근이 없다. 그래서 `CHAN_ABORT`를 읽으면 항상 0이고 폴링이 바로 끝난다.
- EN=0 일시정지는 BUSY를 유지한다(표 125, EN·BUSY 설명). 길이 0 시퀀스도 같다. EN을 켜면 완료한다.

## 알려진 한계

- 시계가 나아가지 않는 연쇄: 전송 지연이 0 ns이면 같은 시각에 알람이 이어진다. 채널 둘이 서로를 CHAIN_TO로 가리키며 Permanent TREQ로 전송하거나 길이 0이면 가상 시계가 진행하지 못한다. 하드웨어도 끝나지 않지만 시간은 흐른다.
- RP2040-E13(진행 중인 채널을 중단하면 완료 인터럽트가 생길 수 있음, 부록 B.3.2)은 모델링하지 않는다. 읽기와 쓰기가 같은 순간에 끝나 읽기만 한 전송이 없고, 중단이 즉시 Idle이라 가짜 인터럽트가 나올 수 없다.
- 페이싱 누산기, DREQ 신용 카운터, AHB 오류는 [DMA 페이싱](18-dma-pacing.md)이 다룬다.
- `HIGH_PRIORITY`는 저장하지만 전송 순서에 영향을 주지 않는다. 같은 시각의 알람은 예약한 순서로 번갈아 전송한다.

## 검증

- `packages/rp2040js/src/dma-sequence.spec.ts`가 모듈 경계에서 전이를 확인한다. 시계는 `MockClock`이고 `moveOne`·`nextDelay`·`onComplete`·`enabled`는 가짜다.
- `moveOne()`이 false일 때 멈춤은 같은 파일의 "moveOne이 false를 돌려줄 때" 블록이 확인한다.
- `packages/rp2040js/src/peripherals/dma-transfer-sequence.spec.ts`가 `RP2040`의 버스 경계에서 길이 0, 가짜 전송, 중단, `CHAN_ABORT`·`MULTI_CHAN_TRIGGER`·`FIFO_LEVELS` 읽기와 별칭을 확인한다.
- `apps/demo`의 `pnpm test:micropython-spi`가 채널 0·1의 `AL1_CTRL`, `MULTI_CHAN_TRIGGER`, `AL1_CTRL` BUSY 폴링을 쓰는 흐름을 확인한다.
