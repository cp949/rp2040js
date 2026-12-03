---
'@cp949/rp2040js': patch
---

DMA sniffer를 `DMASniffer` module로 모으면서 `RPDMA`의 공개 멤버를 정리한다.

- 공개 멤버를 없앴다. README에 없는 멤버이고 저장소 안에서도 쓰는 곳이 없다.
  - `RPDMA.sniff()`: `RPDMA.sniffer`의 `feed()`로 옮겼다. 계산 규칙은 같다.
- 공개 멤버를 더했다.
  - `RPDMA.sniffer`: SNIFF_CTRL·SNIFF_DATA 레지스터와 누산 계산을 가진 `DMASniffer`
