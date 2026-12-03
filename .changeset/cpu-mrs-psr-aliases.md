---
'@cp949/rp2040js': patch
---

`MRS`가 IAPSR·EAPSR·EPSR·IEPSR(SYSm 1·2·6·7)를 읽게 한다.

- 동작 변경: 이전에는 경고를 남기고 0을 읽었다. 이제 IAPSR은 APSR 플래그와 IPSR, EAPSR은 APSR 플래그, EPSR은 0, IEPSR은 IPSR을 읽는다.
- 가정: ARMv6-M Architecture Reference Manual 원문이 로컬에 없어 의사코드를 기억으로 따랐다(SYSm 비트 0은 IPSR, 비트 1은 EPSR로 읽으면 0, 비트 2가 0이면 APSR 플래그).
