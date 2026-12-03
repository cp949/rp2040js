---
'@cp949/rp2040js': minor
---

PIO의 EXECCTRL.OUT_STICKY·INLINE_OUT_EN·OUT_EN_SEL을 구현한다.

- 추가: OUT_STICKY(비트 17)를 켠 상태 머신은 가장 최근의 OUT/SET 쓰기를 계속 내보낸다(표 391). 핀 값은 번호가 높은 상태 머신의 쓰기가 우선한다(§3.5.6.1). `DBG_PADOUT`·`DBG_PADOE`와 GPIO 출력이 이 값을 따른다. SM_RESTART(표 390), OUT_STICKY를 끄는 쓰기, enable 0인 OUT은 내보내던 쓰기를 거두고, 그 쓰기가 마지막으로 적용된 값으로 핀에 남는다. 아무도 쓰지 않으면 핀 값이 바뀌지 않기 때문이다(§3.5.6.1). sticky에 가려졌던 다른 상태 머신의 값이 드러나지 않는다. 이전에는 이 비트를 저장만 했다.
- 추가: INLINE_OUT_EN(비트 18)을 켜면 OUT 데이터의 OUT_EN_SEL(비트 23:19)번 비트가 `OUT PINS`·`OUT PINDIRS`의 쓰기 enable이다. 0이면 핀을 쓰지 않고 OSR만 민다. OUT_STICKY와 같이 쓰면 enable 0인 쓰기가 내보내던 쓰기를 거둔다. 이전에는 이 비트를 저장만 했다.
- 가정: 원문은 OUT_STICKY가 따라가는 쓰기를 "OUT/SET"이라고만 적는다. MOV PINS(OUT 핀 매핑 사용)를 포함하고 side-set은 제외한다. 레벨과 방향은 따로 기억한다.
- 가정: INLINE_OUT_EN은 OUT PINS·OUT PINDIRS에만 적용한다. SET·side-set·MOV PINS에는 적용하지 않는다. enable 비트도 데이터 비트이므로 OUT_COUNT 안이면 핀에 그대로 간다. 비트 수보다 위의 비트를 고르면 enable은 0이다.
- 가정: 다른 상태 머신의 한 번 쓰기가 사이클 하나 동안 보이는 것은 모델링하지 않는다. OUT_STICKY 쓰기는 항상 얹힌다. SM_ENABLE이 꺼져도 내보낸다.
