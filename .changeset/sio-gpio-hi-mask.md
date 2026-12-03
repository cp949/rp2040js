---
'@cp949/rp2040js': patch
---

SIO의 GPIO_HI_OUT·GPIO_HI_OE가 QSPI 핀 6개만 저장하게 고친다.

- 동작 변경: GPIO_HI_OUT, GPIO_HI_OE와 SET·CLR·XOR 별칭이 비트 5:0만 저장하고 읽는다(표 29~36 50~51쪽). 이전에는 비트 29:0을 저장해 읽을 때 예약 비트가 보였다.
