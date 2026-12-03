# PIO FIFO 쌍

PIO 상태 머신 하나의 TX·RX FIFO와 그 FIFO가 바뀔 때 따라오는 처리(DREQ 레벨, INTR 알림, FDEBUG 기록)의 규칙이다. 구현은 `packages/rp2040js/src/peripherals/pio-fifo.ts`의 `PioFifoPair`다. 근거는 데이터시트 §3.5.3(FIFO와 FJOIN), §3.4.6.2(PUSH), §3.4.7.2(PULL), §3.5.4.2(autopush·autopull)와 PIO_FDEBUG 레지스터다.

## 구성

| 역할                                                                        | 담당           |
| --------------------------------------------------------------------------- | -------------- |
| TX·RX 큐, FJOIN 깊이, DREQ 레벨, INTR 알림 시점, FDEBUG 비트와 멈춤 래치    | `PioFifoPair`  |
| PUSH·PULL·IN·OUT 해석, 멈춘 명령의 보관과 해제, SHIFTCTRL의 FJOIN 비트 해석 | `StateMachine` |
| INTR·FSTAT·FLEVEL·FDEBUG 레지스터 값 조립, IRQ 라인 전송                    | `RPPIO`        |

- 상태 머신마다 `PioFifoPair`가 하나다(`StateMachine.fifos`). FDEBUG는 네 상태 머신의 값을 `RPPIO`가 합쳐서 읽는다.
- 모듈은 칩 모델을 import하지 않는다. 생성자로 `PioFifoLines`(`txRequest`, `rxRequest`, `levelsChanged`)만 받는다. 테스트는 호출 기록만으로 모듈을 돌린다(`pio-fifo.spec.ts`).

## 호출 계약

| 호출                    | 시점과 규칙                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `write(value)`          | CPU가 TXFn을 썼다. 가득 차 있으면 값을 버리고 TXOVER를 세운다. 성공하면 TXSTALL 래치를 놓는다.                                               |
| `read()`                | CPU가 RXFn을 읽었다. 비어 있으면 0을 주고 RXUNDER를 세운다. 성공하면 RXSTALL 래치를 놓는다.                                                  |
| `pushRx(value, onFull)` | 상태 머신이 RX FIFO에 넣는다. 넣으면 `true`. 가득 차 있으면 `onFull`대로 기록하고 `false`다.                                                 |
| `pullTx(block)`         | 상태 머신이 TX FIFO에서 꺼낸다. 꺼낸 값 또는 비었을 때 `null`. 비었고 `block`이면 TXSTALL을 기록한다.                                        |
| `join(joinTx, joinRx)`  | SHIFTCTRL의 FJOIN 비트가 바뀌었다. 깊이를 바꾸고 두 FIFO를 비운다. DREQ를 맞추고 인터럽트 알림을 항상 보낸다.                                |
| `releaseStall()`        | 멈춘 명령이 풀리거나 취소됐다. 멈춤 동안 다시 서던 TXSTALL·RXSTALL을 놓는다.                                                                 |
| `clearFdebug(mask)`     | FDEBUG에 write-1-to-clear를 썼다. 멈춰 있는 동안의 STALL 비트는 지워도 다시 선다.                                                            |
| `reset()`               | 상태 머신 리셋. 깊이 4칸, 비움, FDEBUG 기록 지움. DREQ만 알리고 인터럽트는 알리지 않는다(`RPPIO.reset()`이 `interrupts.reset()`으로 보낸다). |

수준 읽기(`txEmpty`·`txFull`·`rxEmpty`·`rxFull`·`txCount`·`rxCount`)는 FSTAT·FLEVEL·INTR·STATUS와 `cyclesUntilAction()`이 쓴다.

`onFull`은 가득 찬 RX FIFO에 넣지 못했을 때 남기는 기록이다.

| 값      | 쓰는 곳                                | 기록                                                                 |
| ------- | -------------------------------------- | -------------------------------------------------------------------- |
| `block` | blocking PUSH, autopush                | RXSTALL을 세우고 멈춤 래치를 둔다. 상태 머신은 멈춘다.               |
| `drop`  | non-blocking PUSH                      | FDEBUG의 RXSTALL만 세운다. 데이터를 버린 한 번의 사건이다(§3.4.6.2). |
| `none`  | 멈춘 PUSH가 풀릴 때 다시 시도하는 경우 | 기록하지 않는다. 멈춤은 이미 기록돼 있다.                            |

`pullTx(true)`는 blocking PULL과 autopull OUT이 쓴다. non-blocking PULL은 멈추지 않으므로 `pullTx(false)`다.

## DREQ와 인터럽트 알림

- DREQ 레벨은 FIFO가 바뀔 때마다 알린다. TX는 "차지 않음", RX는 "비지 않음"이다([DREQ](07-dreq.md)).
- 인터럽트 알림(`levelsChanged`)은 INTR의 TXNFULL(TX가 가득 참과 아님 사이) 또는 RXNEMPTY(RX가 빔과 아님 사이)가 바뀔 때만 보낸다. 이때가 아니면 INTR 값이 그대로여서 알려도 같은 라인 레벨이 간다.
- `join()`은 두 FIFO를 비우고 깊이를 바꾸므로 조건을 보지 않고 알린다.
- CPU 경로와 상태 머신 경로는 같은 조건으로 알린다. INTR의 FIFO 비트가 같으면 알려도 같은 라인 레벨이 간다. `sendLines()`가 같은 레벨을 다시 보내고, `Nvic.setLine()`은 이미 high인 라인에서 pending을 새로 만들지 않기 때문이다(처리 중이면 활성 상태이고, 아니면 이미 pending이다).
- INTR의 IRQ 플래그 비트(11:8)는 FIFO가 바꾸지 않으므로 이 알림에 들지 않는다. 플래그를 바꾸는 쪽이 `interrupts.refresh()`를 부른다. IRQ 명령, IRQ·IRQ_FORCE 쓰기는 `RPPIO.irqUpdated()`가, WAIT 1 IRQ가 플래그를 소비하는 `checkWait()`가 부른다.

## FDEBUG

| 비트(상태 머신 0 기준) | 이름    | 세우는 때                                                 |
| ---------------------- | ------- | --------------------------------------------------------- |
| 0                      | RXSTALL | `pushRx`가 `block` 또는 `drop`으로 가득 찬 FIFO를 만났다. |
| 8                      | RXUNDER | `read()`가 빈 FIFO를 읽었다.                              |
| 16                     | TXOVER  | `write()`가 가득 찬 FIFO에 썼다.                          |
| 24                     | TXSTALL | `pullTx(true)`가 빈 FIFO를 만났다.                        |

- `fdebug`는 상태 머신 0 위치다. `RPPIO`가 상태 머신 n의 값을 n비트 왼쪽으로 옮겨 합친다. 쓰기는 반대로 `n`비트 오른쪽으로 옮겨 `clearFdebug()`에 준다.
- 멈춤 래치(`block`으로 기록한 TXSTALL·RXSTALL)는 상태 머신이 멈춰 있는 동안 FDEBUG에 다시 선다. 데이터시트의 "has stalled" 설명을 멈춤 상태가 이어지는 동안 유지되는 플래그로 해석한 것이다(가정).
- 래치는 CPU가 FIFO를 쓰거나 읽어 멈춤이 풀릴 때, 멈춘 명령이 풀리거나 취소될 때 놓는다. 이미 선 FDEBUG 비트는 write-1-to-clear로만 지워진다.

## 가정

- 위 래치 해석 외에 데이터시트에서 정하지 않은 동작은 없다.
- 상태 머신 리셋(`StateMachine.reset()`)은 `fifos.reset()`을 부르므로 FDEBUG의 자기 몫도 같이 지워진다.
