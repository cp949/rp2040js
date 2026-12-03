# USB 호스트 엔진

RP2040이 USB 호스트일 때 붙은 장치(`USBDevice`)로 보내는 트랜잭션을 만드는 규칙이다. 구현은 `packages/rp2040js/src/peripherals/usb-host-engine.ts`의 `UsbHostEngine`이다. 호스트 모드에서 에뮬레이터가 단순화한 부분을 기록한다. 레지스터와 DPRAM 배치는 데이터시트 표 416·419·420·424·425·431로 확인했다. 트랜잭션 처리 자체는 데이터시트가 절차를 정하지 않아 firmware가 쓰는 레지스터 순서에 맞춘 모델이고, 정하지 않은 부분은 가정으로 표시했다. 장치 모드 엔드포인트는 [21-usb-device-endpoint.md](21-usb-device-endpoint.md)가 다룬다.

## 구성

| 역할                                                                                                                         | 담당              |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| SETUP·IN·OUT 처리, 컨트롤 전송 상태(대기 응답, 상태 단계, 데이터 토글), SOF, 인터럽트 엔드포인트 폴링, 붙은 장치와 완료 알람 | `UsbHostEngine`   |
| 레지스터 맵, 호스트 모드 판정, SIE_STATUS·BUFF_STATUS·SIE_CTRL·INTR 반영, 연결·분리 표시(속도 비트와 HOST_CONN_DIS)          | `RPUSBController` |

- 모듈은 칩 모델과 레지스터 객체를 import하지 않는다. 클록(`IClock`)과 포트(`UsbHostPort`)를 생성자로 받는다. 단독 시험(`usb-host-engine.spec.ts`)은 4KB 배열과 이벤트 기록기만으로 돌린다.
- 장치를 붙이고 떼는 일(`connectDevice`·`disconnectDevice`)은 컨트롤러가 한다. 엔진은 `device` 필드만 둔다. 리셋은 장치를 떼지 않는다.

## 호출 계약

| 호출                | 시점                                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `start()`           | SIE_CTRL에 START_TRANS를 새로 썼고 호스트 모드이다. 레지스터는 포트로 읽으므로 컨트롤러가 새 SIE_CTRL 값을 저장한 뒤에 불러야 한다.           |
| `stop()`            | SIE_CTRL에 STOP_TRANS를 썼다. 완료 알람을 취소한다.                                                                                           |
| `setSofEnabled(on)` | SIE_CTRL을 쓸 때마다 SOF_EN 값을 알린다. 바뀐 때만 동작한다.                                                                                  |
| `busReset()`        | SIE_CTRL.RESET_BUS를 썼다.                                                                                                                    |
| `sofFrame`          | SOF_WR이 쓰고 SOF_RD가 읽는다. SOF_WR·SOF_RD의 11비트 마스크는 컨트롤러가 적용하고, SOF가 올릴 때 0x7ff 다음에 0으로 감기는 것은 엔진이 한다. |
| `reset()`           | 컨트롤러 리셋. 알람, 프레임 번호, 전송 상태를 버린다.                                                                                         |

컨트롤러는 SIE_CTRL 쓰기 한 번 안에서 `setSofEnabled` → `busReset` → `stop` 또는 `start` 순서로 부른다. RESET_BUS와 START_TRANS를 함께 쓰면 데이터 토글을 DATA1로 되돌린 뒤에 트랜잭션을 시작한다. STOP_TRANS와 START_TRANS를 함께 쓰면 STOP_TRANS가 우선한다(가정).

엔진이 컨트롤러에 알리는 일(`UsbHostEvent`)과 컨트롤러의 반영은 다음과 같다.

| 알림                | 반영                                                                         |
| ------------------- | ---------------------------------------------------------------------------- |
| `ack`·`nak`·`stall` | SIE_STATUS의 ACK_REC·NAK_REC·STALL_REC를 올린다. 인터럽트는 갱신하지 않는다. |
| `timeout`           | RX_TIMEOUT을 올리고 바로 인터럽트를 갱신한다.                                |
| `started`·`stopped` | SIE_CTRL.START_TRANS를 올리고 내린다.                                        |
| `completed`         | START_TRANS를 내리고 TRANS_COMPLETE를 올리며 인터럽트를 갱신한다.            |
| `sof`               | INTR.HOST_SOF를 올린다.                                                      |
| `buffer`            | BUFF_STATUS의 비트를 올리고 인터럽트를 갱신한다.                             |

STALL 인터럽트(`SIE_STATUS.STALL_REC` → `INTR.STALL`)는 `ack`·`nak`·`stall`이 인터럽트를 갱신하지 않으므로 `completed`에서 올라온다. 트랜잭션 시간(`hostTransactionDelayMicroseconds`, 기본 5µs)만큼 늦다. `stop()`으로 멈춘 트랜잭션은 `completed`가 오지 않아 STALL 인터럽트를 올리지 않는다. 다음에 SIE_STATUS를 갱신하는 일이 생길 때 올라온다. 시험이 이 시점을 고정한다.

## 트랜잭션 규칙

- 시작: 장치가 없으면 `timeout`으로 끝나고 START_TRANS를 남기지 않는다. SEND_SETUP·RECEIVE_DATA·SEND_DATA 비트가 하나도 없으면 아무것도 하지 않는다(가정). 비트가 여럿이면 SETUP, IN, OUT 순으로 하나만 처리한다.
- 완료: 처리기가 완료 알람을 예약하고 알람이 끝나면 `completed`를 알린다. `stop()`은 알람을 취소해 TRANS_COMPLETE를 올리지 않는다.
- SETUP: DPRAM 0x00의 8바이트를 장치에 넘기고 `ack`를 알린다. 표준 SET_ADDRESS이면 주소(7비트)를 장치에 쓰고 `onAddressAssigned`를 부른다. 방향이 IN이고 응답 데이터가 있으면 대기 응답으로 두고, 아니면 다음 IN을 상태 단계로 본다. 데이터 토글은 DATA1로 되돌린다.
- IN: 엔드포인트 0에서 상태 단계이면 길이 0 ACK를 돌려준다. 대기 응답이 있으면 EPX 버퍼 제어(0x80)의 길이만큼 잘라 보내고 나머지를 다음 IN에 남긴다. 그 밖에는 장치의 IN 처리기(`0x80 | 번호`)에 묻는다. ACK이면 데이터를 0x180에 쓰고 FULL·길이·PID를 버퍼 제어에 반영하며 `buffer`(비트 0)와 `ack`를 알린다. NAK·STALL이면 `nak`·`stall`만 알린다. ACK인데 데이터가 없으면 `ack`와 `buffer` 없이 `completed`만 온다(STALL_REC·NAK_REC도 올리지 않는다).
- OUT: 0x180의 데이터를 장치의 OUT 처리기에 넘긴다. 엔드포인트 0의 길이 0은 장치를 부르지 않고 ACK이다. 결과와 상관없이 버퍼 제어의 AVAILABLE을 지우고 PID를 갱신한다. ACK이면 `ack`와 `buffer`(비트 0)를 알린다.
- 데이터 토글: IN 데이터·OUT이 하나의 토글을 번갈아 쓴다. 첫 패킷은 DATA1이다. SETUP과 버스 리셋이 DATA1로 되돌린다. 엔드포인트별 토글은 모델링하지 않는다(가정).

## SOF와 인터럽트 엔드포인트

- `setSofEnabled(true)`는 1ms 뒤 SOF를 예약한다. SOF마다 프레임 번호(11비트)를 올리고 `sof`를 알리며 인터럽트 엔드포인트를 폴링한 뒤 다음 SOF를 예약한다.
- `setSofEnabled(false)`는 예약된 SOF를 취소한다. 끈 뒤에는 프레임 번호가 더 오르지 않는다. 껐다 켜면 켠 시점부터 1ms 뒤에 다시 시작하고 SOF 알람은 하나뿐이다. 시험(`usb-host.spec.ts`)이 이를 고정한다.
- 폴링 대상: INT_EP_CTRL의 비트 i+1이 켜져 있고, ADDR_ENDP(i+1)의 장치 주소가 붙은 장치의 주소와 같으며, 방향이 IN이고, 프레임 번호가 주기(엔드포인트 제어의 주기 필드 + 1)의 배수이며, 버퍼 제어에 AVAILABLE이 있는 엔드포인트이다. 주기는 SOF 프레임 단위이고 엔드포인트별 카운터는 없다(단순화).
- ACK에 데이터가 있으면 엔드포인트 제어의 15:6 비트 주소에 쓰고 버퍼 제어에 FULL·길이를 반영하며 `buffer`(비트 (i+1)*2)를 알린다. NAK·STALL·데이터 없는 ACK이면 아무것도 바꾸지 않고 다음 SOF에 다시 묻는다. STALL_REC도 올리지 않는다. OUT 방향 인터럽트 엔드포인트는 폴링하지 않는다.

## 가정과 한계

- 데이터시트가 정하지 않은 부분은 코드 주석에 가정으로 표시했다. 이 문서의 "가정"도 같다. 코드 표시: 공유 데이터 토글(`controlDataPid`), SOF 프레임 단위 폴링 주기(`pollInterruptEndpoints`), 항상 풀스피드(`usb.ts`의 `onDeviceConnected`).
- 호스트 모드 검사는 `start()` 호출 앞(컨트롤러)에만 있다. SOF 생성과 인터럽트 엔드포인트 폴링, `stop()`·`busReset()`은 호스트 모드를 보지 않는다. 컨트롤러 변경 전과 같은 동작이다.
- 장치는 항상 풀스피드이고 프리앰블·저속 장치는 모델링하지 않는다. CRC·비트 스터핑·데이터 시퀀스 오류는 일으키지 않는다.
- 트랜잭션 시간은 방향과 길이에 상관없이 일정하다. 폴링 주기는 SOF 단위이다.

## 검증

- `usb-host.spec.ts`: 컨트롤러를 거쳐 SETUP·IN·OUT·SOF·인터럽트 엔드포인트의 관측 가능한 동작을 고정한다.
- `usb-host-engine.spec.ts`: 가짜 포트로 알림 순서와 알람 취소를 확인한다.
- `usb-host-control.spec.ts`: 호스트 모드의 ADDR_ENDP 예약 비트, SIE_CTRL SC 비트, 컨트롤 IN 데이터 경로를 확인한다.
