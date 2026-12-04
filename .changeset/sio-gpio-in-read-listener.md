---
'@cp949/rp2040js': minor
---

SIO `GPIO_IN`·`GPIO_HI_IN` 읽기 알림을 더한다.

- 공개 멤버를 더했다.
  - `RPSIO.addGpioInReadListener(callback)`: 두 레지스터를 읽을 때마다 읽은 레지스터 이름으로 `callback`을 부르고 해제 함수를 돌려준다.
  - `SIOGpioInReadListener`: 콜백 타입
- 읽은 값과 리스너가 없을 때의 읽기 경로는 그대로다.
