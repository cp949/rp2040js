---
'@cp949/rp2040js': patch
---

USB 호스트 모드에서 `SIE_CTRL.SOF_EN`을 끈 뒤에도 이미 예약된 SOF가 하나 더 나가 `SOF_RD`가 한 번 더 오르고 `INTR.HOST_SOF`가 서던 문제를 고친다. 끄면 예약된 SOF를 취소한다.
