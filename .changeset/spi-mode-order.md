---
'@cp949/rp2040js': patch
---

`RPSPI.spiMode`가 모드 2와 3을 서로 바꿔 돌려주던 오류를 고친다.

- 수정: SSPCR0의 SPO(CPOL)=1·SPH(CPHA)=0이면 모드 2, SPO=1·SPH=1이면 모드 3을 돌려준다. 전에는 반대였다. 모드 0과 1은 그대로다.
- 모드 번호는 Motorola SPI 관례(CPOL·CPHA = 0·0이 0, 0·1이 1, 1·0이 2, 1·1이 3)를 따른다. 데이터시트는 SPO·SPH 비트만 정의하므로 번호 매김은 가정이다.
