---
'@cp949/rp2040js': patch
---

USB 장치 엔드포인트의 버퍼 처리가 데이터시트를 따르도록 고친다.

- 동작 변경: IN은 선택된 버퍼의 AVAILABLE과 FULL이 모두 켜졌을 때만 보낸다(§4.1.2.8.2). 이전에는 FULL을 보지 않았다. 보낸 절반은 길이, PID, LAST_BUFF만 남기고 나머지를 0으로 쓴다.
- 동작 변경: 이중 버퍼는 buf0에서 시작해 전송이 끝날 때마다 buf0과 buf1을 번갈아 쓴다. 이전에는 IN이 buf1을 먼저 보냈고 OUT은 buf0만 채웠다. OUT은 선택된 절반의 버퍼에 데이터를 채우고 그 절반에 FULL과 길이를 쓴다.
- 동작 변경: OUT의 AVAILABLE은 호스트 데이터로 버퍼를 채운 뒤에 지워진다. 이전에는 요청을 알릴 때 지웠다. 준비되지 않은 절반에 도착한 데이터는 버린다.
- 동작 변경: 버퍼 제어 레지스터의 RESET_SEL(12번 비트)이 버퍼 선택을 buf0으로 되돌리고 비트가 지워진다.
- 동작 변경: BUFF_CPU_SHOULD_HANDLE이 끝난 버퍼 번호를 돌려준다. 이전에는 항상 0이었다. 이중 버퍼에서 두 버퍼가 모두 끝나면 CPU가 BUFF_STATUS 비트를 지울 때 비트가 다시 켜진다.
- 동작 변경: BUFF_STATUS를 올리는 빈도가 엔드포인트 제어의 INTERRUPT_PER_BUFF(29번 비트)와 INTERRUPT_PER_DOUBLE_BUFF(28번 비트)를 따른다. 둘 다 꺼져 있으면 올리지 않는다. EP0은 SIE_CTRL의 EP0_INT_1BUF·EP0_INT_2BUF를 따르고, EP0_DOUBLE_BUF이면 0x100과 0x140을 이중 버퍼로 쓴다. 이전에는 이중 버퍼 IN의 buf0을 빼고 항상 올렸다.
- 동작 변경: LAST_BUFF가 켜진 버퍼를 보내거나 받으면 SIE_STATUS.TRANS_COMPLETE가 올라가고 INTR.TRANS_COMPLETE가 따라 켜진다.
- 동작 변경: `USBCDC`가 컨트롤 읽기 전송(설정 디스크립터 요청)의 상태 단계를 끝낸다. 장치가 EP0 OUT(길이 0)을 요청하면 길이 0 패킷으로 답하고, 그 패킷이 전달된 뒤에 다음 SETUP을 보낸다. 이전에는 상태 단계를 끝내지 않고 데이터를 받자마자 다음 SETUP을 보냈다. 상태 단계의 EP0 OUT을 준비하지 않는 펌웨어는 열거가 멈춘다.
- 추가: `RPUSBController.onEndpointReadDone(endpoint)` 콜백. `endpointReadDone`으로 예약한 데이터가 장치 엔드포인트에 전달된 뒤에 불린다.
- 가정: 인터럽트 빈도 비트가 둘 다 켜졌을 때는 버퍼마다 올린다. 2버퍼마다 인터럽트는 buf1이 끝났을 때 올린다. OUT에서도 LAST_BUFF가 TRANS_COMPLETE를 올린다. 모두 데이터시트 문장에서 고른 해석이고 실물 칩으로 확인하지 않았다.
- 가정: 에뮬레이터는 호스트 토큰을 만들지 않아 IN을 버퍼 제어 레지스터를 쓰는 시점에 보낸 것으로 처리한다. BUFF_STATUS도 이 시점에 올린다.
- 내부 변경: 엔드포인트의 버퍼 처리가 `RPUSBController` 밖의 `UsbDeviceEndpoint` 모듈로 나뉘었다.
