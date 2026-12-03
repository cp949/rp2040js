---
'@cp949/rp2040js': patch
---

GDB 서버의 `p` 응답 폭을 target XML과 맞춘다.

- 동작 변경: `p13`~`p16`(primask, basepri, faultmask, control)이 1바이트를 돌려준다. target XML의 비트 폭이 1·8·1·2비트이기 때문이다. 이전에는 4바이트를 돌려줬다.
- `P`는 이미 이 번호에서 1바이트를 받았다. 이제 `p`와 `P`의 폭이 같다.
- `g`와 번호 0~0x12의 `p`는 그대로 4바이트다.
