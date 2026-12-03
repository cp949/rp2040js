# USB 장치 엔드포인트 버퍼

USB 장치 모드에서 엔드포인트 하나(번호 + 방향)가 DPRAM의 버퍼 제어 레지스터를 읽고 쓰는 규칙이다. 구현은 `packages/rp2040js/src/peripherals/usb-device-endpoint.ts`의 `UsbDeviceEndpoint`다. 근거는 데이터시트 §4.1.2.7.3~4.1.2.7.4, §4.1.2.8.2~4.1.2.8.3, 표 416·417·424·425·427·428이다. 레지스터 맵, 호스트 모드, 호스트 쪽 이벤트 전달은 `RPUSBController`(`packages/rp2040js/src/peripherals/usb.ts`)가 맡는다. 호스트 모드는 이 문서의 범위가 아니다. 호스트 트랜잭션은 [23-usb-host-engine.md](23-usb-host-engine.md)가 다룬다.

## 구성

| 역할                                                                                                       | 담당                |
| ---------------------------------------------------------------------------------------------------------- | ------------------- |
| 버퍼 선택, IN·OUT 전송 규칙, 버퍼 제어 레지스터 되쓰기, 끝난 버퍼 통지, LAST_BUFF, 인터럽트 빈도 판정      | `UsbDeviceEndpoint` |
| 레지스터(BUFF_STATUS·BUFF_CPU_SHOULD_HANDLE·SIE_STATUS), DPRAM 창, 알람, 엔드포인트 소유, 호스트 쪽 이벤트 | `RPUSBController`   |

- 엔드포인트는 0~15번의 IN·OUT 32개다. `RPUSBController`가 `번호 * 2 + (OUT이면 1)` 순서로 모두 만들어 둔다. 이 값이 BUFF_STATUS의 비트 번호와 같다(표 427).
- 모듈은 칩 모델과 레지스터 객체를 import하지 않는다. DPRAM 접근기(`UsbEndpointDpram`)와 호스트 동작(`UsbEndpointHost`)을 생성자로 받는다. 테스트는 4KB 배열과 이벤트 기록기만으로 모듈을 돌린다.

## 호출 계약

| 호출                     | 시점                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `bufferControlWritten()` | 버스가 DPRAM의 버퍼 제어 레지스터 워드를 쓴 직후. 값은 이미 DPRAM에 들어 있다.       |
| `readDone(buffer)`       | 호스트 쪽이 OUT 데이터를 보냈다(`endpointReadDone` 뒤 알람이 지난 때).               |
| `statusCleared()`        | CPU가 BUFF_STATUS에서 이 엔드포인트의 비트를 지웠다.                                 |
| `reset()`                | 컨트롤러 리셋. 버퍼 선택, 읽기 대기, 처리 대기 버퍼를 버린다. DPRAM 내용은 그대로다. |

호스트 동작은 `startRead`(OUT 길이 요청), `scheduleWrite`(IN 데이터 전달 예약), `bufferDone`(BUFF_STATUS와 BUFF_CPU_SHOULD_HANDLE 반영), `transferComplete`(SIE_STATUS.TRANS_COMPLETE), `sieControl`(EP0 제어 비트), `debug`다.

`RPUSBController.DPRAMUpdated`는 호스트 모드이면 무시하고, 오프셋 0x80~0xfc의 쓰기를 해당 엔드포인트의 `bufferControlWritten()`으로 넘긴다. 그 밖의 외부 메서드(`endpointReadDone`, `sendSetupPacket`, `resetDevice`, `onEndpointRead`, `onEndpointWrite`)는 그대로다.

## 버퍼 구성과 선택

- EP1~15는 엔드포인트 제어 레지스터(DPRAM 0x08 + 8(n-1), OUT은 +4)의 30번 비트가 이중 버퍼다. 데이터 버퍼 기준 주소는 15:6비트다(표 416).
- EP0은 엔드포인트 제어 레지스터가 없다. 버퍼는 0x100이고 구성과 인터럽트 빈도는 `SIE_CTRL`의 30·29·28번 비트(EP0_DOUBLE_BUF, EP0_INT_1BUF, EP0_INT_2BUF)가 정한다(표 424). 세 비트의 위치는 엔드포인트 제어 레지스터와 같다.
- buf1의 데이터는 buf0 기준 주소 + 64바이트다.
- 버퍼 제어 레지스터의 하위 16비트가 buf0, 상위 16비트가 buf1이다(표 417). 단일 버퍼는 하위 16비트만 쓴다.
- 이중 버퍼의 버퍼 선택은 buf0에서 시작하고 전송이 하나 끝날 때마다 다른 쪽으로 넘어간다. 값은 모듈 안에만 있고 CPU가 읽을 수 없다(§4.1.2.7.4). 단일 버퍼의 선택은 buf0에서 움직이지 않는다.
- RESET_SEL(12번 비트, 장치 전용)을 쓰면 선택이 buf0으로 돌아가고 비트가 지워진다. 컨트롤러 리셋도 선택을 buf0으로 돌린다.

## IN 전송

IN은 장치가 호스트로 데이터를 보내는 방향이다(§4.1.2.8.2, 380쪽).

- 선택된 절반의 AVAILABLE과 FULL이 모두 켜져 있을 때만 보낸다. 하나라도 꺼져 있으면 아무것도 하지 않고 DPRAM 값을 그대로 둔다.
- 보낸 절반에는 길이, DATA PID, LAST_BUFF만 남기고 나머지(AVAILABLE, FULL, STALL 포함)를 0으로 쓴다. 다른 절반은 건드리지 않는다.
- 이중 버퍼는 보낸 뒤 선택을 넘기고, 넘어간 쪽도 준비돼 있으면 이어서 보낸다. 선택된 쪽이 준비되지 않았으면 다른 쪽이 준비돼 있어도 기다린다.

## OUT 전송

OUT은 호스트가 장치로 데이터를 보내는 방향이다(§4.1.2.8.3, 380쪽).

- 선택된 절반의 AVAILABLE이 켜져 있고 FULL이 꺼져 있으면 `startRead(endpoint, 요청 길이)`로 호스트 쪽에 데이터를 청한다. 응답이 올 때까지 같은 요청을 되풀이하지 않는다.
- `readDone(buffer)`가 오면 선택된 절반의 버퍼에 `min(받은 길이, 요청 길이)`바이트를 채운다. 그 절반에는 FULL, 길이, DATA PID, LAST_BUFF만 쓰고 나머지(AVAILABLE 포함)는 0이다.
- 채운 뒤 이중 버퍼는 선택을 넘기고, 넘어간 쪽이 준비돼 있으면 이어서 `startRead`를 부른다.
- 응답이 왔을 때 선택된 절반이 준비돼 있지 않으면 데이터를 버린다.

### 컨트롤 읽기의 상태 단계

IN 데이터 단계가 있는 컨트롤 전송은 호스트가 길이 0 OUT 패킷으로 상태 단계를 끝낸다. 장치 펌웨어는 EP0 OUT 버퍼를 준비해 이 패킷을 기다린다.

- `USBCDC`는 설정 디스크립터 데이터를 다 받으면 다음 SETUP을 바로 보내지 않는다. 장치가 EP0 OUT을 요청하면 `endpointReadDone(0, 길이 0)`으로 답한다. 요청이 데이터보다 먼저 오면 데이터를 받은 뒤에 답한다.
- 다음 SETUP은 길이 0 패킷이 장치 엔드포인트에 전달된 뒤에 보낸다. 컨트롤러는 전달 직후 `onEndpointReadDone(endpoint)`를 부른다.
- 길이 0 패킷이 전달되면 EP0 OUT의 AVAILABLE이 지워지고 FULL이 켜지며 BUFF_STATUS가 오른다. 다른 OUT 엔드포인트와 같은 규칙이다.
- 길이 0 패킷이 전달된 시점에 다음 SETUP이 이어서 와 SETUP_REC도 켜진다. 그래서 펌웨어의 인터럽트 처리기는 BUFF_STATUS와 SETUP_REC를 한 번에 본다. MicroPython, Kaluma, mcujs, PicoRuby(모두 TinyUSB)의 열거가 통과했다. 이 처리 순서에 의존하는 다른 펌웨어는 확인하지 않았다.

## 끝난 버퍼 통지

버퍼 하나가 끝나면(IN을 보냈을 때, OUT을 채웠을 때) 아래 순서로 통지한다.

1. 인터럽트 빈도 판정(아래)을 통과하면 처리 대기 목록에 끝난 버퍼 번호를 넣는다. 통과하지 못하면 BUFF_STATUS를 올리지 않는다.
2. 목록이 비어 있었으면 `bufferDone(endpoint, out, 버퍼 번호)`를 불러 BUFF_STATUS 비트를 켜고 BUFF_CPU_SHOULD_HANDLE 비트에 번호(buf0은 0, buf1은 1)를 쓴다(표 428).
3. CPU가 BUFF_STATUS 비트를 지우면 `statusCleared()`가 목록의 맨 앞을 빼고, 남은 항목이 있으면 비트를 다시 켜고 BUFF_CPU_SHOULD_HANDLE을 그 번호로 바꾼다(§4.1.2.8.2 상태 단계, 표 427 설명).
4. 목록 길이는 단일 버퍼 1, 이중 버퍼 2가 상한이다. 가득 찬 상태에서 또 끝나면 가장 오래된 항목을 버린다.

### 인터럽트 빈도

| 조건                                                                  | BUFF_STATUS를 올리는 때                     |
| --------------------------------------------------------------------- | ------------------------------------------- |
| 29번 비트(INTERRUPT_PER_BUFF, EP0은 EP0_INT_1BUF)                     | 버퍼가 하나 끝날 때마다                     |
| 28번 비트(INTERRUPT_PER_DOUBLE_BUFF, EP0은 EP0_INT_2BUF)만, 이중 버퍼 | 두 번째 버퍼(buf1)가 끝났을 때              |
| 28번 비트만, 단일 버퍼                                                | 올리지 않는다(표 416: 이중 버퍼에서만 유효) |
| 둘 다 꺼짐                                                            | 올리지 않는다                               |
| 둘 다 켜짐                                                            | 29번 비트를 따라 버퍼가 끝날 때마다         |

### LAST_BUFF와 TRANS_COMPLETE

끝난 절반의 LAST_BUFF(buf0은 14번, buf1은 30번 비트)가 켜져 있으면 `transferComplete()`로 `SIE_STATUS.TRANS_COMPLETE`(18번 비트)를 올린다(표 425, 391쪽). BUFF_STATUS 인터럽트 빈도와 무관하다. 장치 모드의 INTR 매핑에 TRANS_COMPLETE(3번 비트)가 있어 INTR도 따라 켜진다. SIE_STATUS에 써서 지운다.

## 시간 모델

에뮬레이터는 호스트의 IN·OUT 토큰을 만들지 않는다. CPU의 쓰기와 호스트 쪽 콜백이 전송을 움직인다.

- IN: 버퍼 제어 레지스터를 쓰는 시점에 전송을 끝낸 것으로 처리한다. BUFF_STATUS, TRANS_COMPLETE, 되쓰기가 이 시점에 일어난다. 호스트 쪽 `onEndpointWrite`는 `writeDelayMicroseconds`(10µs) 뒤 알람에서 불린다. 실제 칩은 호스트의 ACK를 받은 뒤 상태 단계에서 처리한다.
- OUT: 쓰기 시점에 `onEndpointRead`가 불린다. 호스트 쪽이 `endpointReadDone`으로 데이터를 주면 `readDelayMicroseconds`(10µs) 뒤 알람에서 `readDone`이 불린다.

## 가정과 한계

- IN의 BUFF_STATUS를 쓰기 시점에 올리는 것은 기존 동작을 유지한 선택이다. 호스트 전달 시점에 올리도록 바꾸는 시도는 하지 않았고, 실제 칩과 시점이 다르다.
- 이중 버퍼 IN은 한 번의 쓰기에서 준비된 버퍼를 모두 보낸다. 토큰 간격을 모델링하지 않는다.
- OUT 데이터가 준비되지 않은 절반에 도착하면 버린다. 실제 컨트롤러는 NAK로 응답하고 호스트가 다시 보낸다. `USBCDC`에는 재시도가 없다.
- OUT 절반에 쓰는 DATA PID는 CPU가 쓴 값을 유지한다. 호스트가 보낸 PID를 모델링하지 않는다.
- RESET_SEL은 쓰는 즉시 반영하고 비트를 지운다. 데이터시트는 전송이 끝날 때 지운다고 적는다.
- 인터럽트 빈도 비트가 둘 다 켜졌을 때와 28번 비트의 "2개마다" 기준(buf1이 끝났을 때)은 표 416·424의 문장에서 고른 해석이다. 실물 칩과 대조하지 않았다. RESET_SEL을 매번 쓰는 펌웨어는 buf0만 계속 끝나므로 2버퍼마다 인터럽트가 한 번도 오르지 않는다.
- 버스 리셋(`resetDevice`가 예약하는 `BUS_RESET`)은 엔드포인트의 버퍼 선택, 대기 중인 OUT 요청, 처리 대기 버퍼를 초기화하지 않는다. 데이터시트에서 버스 리셋이 버퍼 선택을 되돌린다는 서술을 찾지 못했다(§4.1.2.7.4는 RESET_SEL이 설정되지 않으면 선택이 buffer 0과 1을 번갈아 간다고 적는다). 컨트롤러 리셋(`reset()`)만 초기화한다.
- BUFF_CPU_SHOULD_HANDLE은 표 428이 값을 유지하는 시점을 적지 않는다. BUFF_STATUS 비트를 지워도 마지막 값을 유지한다. 2버퍼마다 인터럽트일 때는 "유효하지 않다"고 적혀 있으며 buf1의 번호 1이 들어간다.
- OUT에서도 LAST_BUFF가 켜진 버퍼를 받으면 TRANS_COMPLETE를 올린다. 표 425는 "IN or OUT packet is sent"라고 적었다.
- 준비를 거둔 뒤 다시 준비해도 이전 요청이 새 준비를 채운다. EP0 OUT에서 AVAILABLE|64를 쓰고, AVAILABLE을 뺀 값을 쓰고, 다시 AVAILABLE|0을 쓰면 `startRead`는 64로 한 번만 나간다. 호스트 응답은 새 준비에 들어간다. 길이와 PID를 먼저 쓰고 AVAILABLE을 나중에 켜는 2단계 쓰기에서 요청을 되풀이하지 않으려는 선택이다.
- 상태 단계를 다루는 `USBCDC`는 wTotalLength보다 짧게 응답하는 장치를 열거하지 못한다. 받은 길이가 wTotalLength에 닿을 때까지 다음 단계로 가지 않아 열거가 멈춘다.
- `USBCDC`는 EP0 IN의 길이 0 패킷을 상태 단계 ACK로 해석한다. 컨트롤 읽기의 데이터 단계가 길이 0 패킷으로 끝나는 경우와 구분하지 않는다. `USBCDC`는 정확히 wTotalLength를 요청해 영향이 없다.
- 풀업만 껐다 켜는 재연결은 `onUSBEnabled`가 불리지 않는다. 이때 `setupAfterStatus`, `statusRequested`, `descriptorsSize`가 이전 열거의 값으로 남는다. `onUSBEnabled`는 MAIN_CTRL.CONTROLLER_EN을 쓸 때만 불린다.
- 길이 0 패킷이 전달될 때 SETUP_REC와 EP0 OUT BUFF_STATUS가 같은 시각에 선다. 최신 TinyUSB(`dcd_rp2040_irq`)는 BUFF_STATUS를 SETUP_REQ보다 먼저 처리해 안전하다. SETUP을 먼저 처리하는 펌웨어는 방금 끝난 상태 단계를 새 SETUP의 일부로 오해할 수 있다(해석이며 확인하지 않았다). 실제 호스트는 두 사건 사이에 시간이 있으나, SETUP을 늦추는 모델은 넣지 않았다. 호스트 에뮬레이션의 단순화로 결정했다.

### 이 문서의 범위 밖 위반

아래는 데이터시트와 다르지만 이번 변경에서 고치지 않았다.

- 버퍼 제어 레지스터의 STALL 비트(11번)와 EP_STALL_ARM에 따른 STALL 응답이 없다.
- OUT의 DATA PID 검사와 `SIE_STATUS.DATA_SEQ_ERROR`가 없다.
- EP_ABORT가 설정돼도 NAK 응답을 하지 않는다. 컨트롤러는 EP_ABORT_DONE만 즉시 올린다.
- 이중 버퍼의 buf1 위치는 항상 +64바이트다. 등시성 엔드포인트의 오프셋(표 417의 28:27비트, 128~1024)을 쓰지 않는다.
- `EP0_INT_STALL`·`EP0_INT_NAK`와 `EP_STATUS_STALL_NAK` 설정이 없다.

## 검증

- `usb-device-endpoint.spec.ts`: DPRAM 배열과 이벤트 기록기만으로 IN·OUT 규칙, 버퍼 선택(buf0 → buf1 → buf0, RESET_SEL, 단일 버퍼), 끝난 버퍼 통지와 재통지, 인터럽트 빈도(EP0 포함), LAST_BUFF를 확인한다.
- `usb-device-buffer.spec.ts`: 버스 경유 DPRAM 쓰기부터 BUFF_STATUS·BUFF_CPU_SHOULD_HANDLE·SIE_STATUS·INTR까지의 컨트롤러 동작을 확인한다.
- `usb/cdc.spec.ts`와 `pnpm test:kaluma`·`test:mcujs`·`test:picoruby`: 실제 펌웨어(TinyUSB)가 이 규칙으로 열거되고 USB CDC REPL이 동작하는지 확인한다.
