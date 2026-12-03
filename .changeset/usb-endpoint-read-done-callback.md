---
'@cp949/rp2040js': minor
---

USB 컨트롤러에 OUT 데이터 전달을 알리는 콜백을 추가한다.

- 추가: `RPUSBController.onEndpointReadDone(endpoint)` 콜백. `endpointReadDone`으로 예약한 데이터가 장치 엔드포인트에 전달된 직후에 불린다. 전달된 데이터는 이미 버퍼에 채워지고 BUFF_STATUS가 올라간 상태다. 콜백을 설정하지 않으면 동작이 바뀌지 않는다. `USBCDC`는 이 콜백으로 컨트롤 읽기의 상태 단계가 끝난 뒤에 다음 SETUP을 보낸다.
