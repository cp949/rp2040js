# SIO 나눗셈기와 보간기

SIO의 코어별 나눗셈기와 보간기가 따르는 레지스터 접근 계약, 연산 규칙, 데이터시트와 다르게 고른 모델이다. 구현은 `packages/rp2040js/src/hardware-divider.ts`의 `HardwareDivider`와 `packages/rp2040js/src/interpolator.ts`의 `Interpolator`다. 근거는 데이터시트 §2.3.1.5~2.3.1.9와 표 43~63이다. 코어별 분리와 현재 코어 규칙은 [멀티코어](06-multicore.md)가 소유한다.

## 구성

| 역할                                                                              | 담당                                    |
| --------------------------------------------------------------------------------- | --------------------------------------- |
| 나눗셈 연산, 0 나누기, CSR의 READY·DIRTY, 연산 사이클 요청                        | `HardwareDivider`                       |
| lane 연산, blend·clamp, POP·PEEK, 누산기 되돌림, FORCE_MSB, CTRL 인코딩           | `Interpolator`                          |
| 오프셋 범위 판정, 현재 코어의 인스턴스 고르기, 없는 레지스터의 경고, 8사이클 연결 | `RPSIO`(`packages/rp2040js/src/sio.ts`) |

- 인스턴스는 코어마다 나눗셈기 1개, 보간기 2개(INTERP0·INTERP1)다. `RPSIO`가 `rp2040.currentCore`로 고른다.
- 두 모듈은 칩 모델, 코어, 로거를 import하지 않는다. 나눗셈기는 생성자 인자 `consumeCycles(cycles)`로 사이클을 요청한다.
- 요청한 사이클을 코어의 `cycles`에 더하는 규칙은 [멀티코어](06-multicore.md)가 소유한다.

## 접근 계약

두 모듈은 블록 시작에서 잰 상대 오프셋을 받는 함수 둘만 낸다.

| 함수                   | 반환                                                  |
| ---------------------- | ----------------------------------------------------- |
| `read(offset)`         | 레지스터 값(u32). 읽을 수 없는 오프셋이면 `undefined` |
| `write(offset, value)` | 처리했으면 `true`. 쓸 수 없는 오프셋이면 `false`      |

- `RPSIO`가 넘기는 범위는 나눗셈기 0x60~0x78, INTERP0 0x80~0xbc, INTERP1 0xc0~0xfc다(§2.3.1.12). 범위 안에서 `undefined`·`false`가 나오면 `RPSIO`가 `Read from invalid SIO address`·`Write to invalid SIO address` 경고를 남긴다. 읽기는 0xffffffff를 돌려준다.
- `write`는 받은 값을 `u32`로 맞춘다. 테스트 드라이버가 넘기는 JS 음수도 레지스터에는 부호 없는 32비트로 저장된다.
- 읽을 수 없는 레지스터는 보간기의 `BASE_1AND0`(쓰기 전용)이다. 쓸 수 없는 레지스터는 보간기의 POP·PEEK과 나눗셈기의 `DIV_CSR`이다.

## 나눗셈기

- 오퍼랜드 레지스터를 쓸 때마다 새 계산이 시작된다. UDIVIDEND·UDIVISOR는 부호 없는, SDIVIDEND·SDIVISOR는 부호 있는 계산이다(§2.3.1.5). 쓰기마다 8사이클을 요청한다.
- 결과는 쓰는 즉시 나온다. CSR는 READY=1, DIRTY=1이 된다. QUOTIENT를 읽으면 DIRTY가 지워진다(표 47).
- QUOTIENT·REMAINDER를 쓰면 CSR가 READY=1, DIRTY=1이 되고 사이클을 요청하지 않는다.
- 몫은 크기의 정수 나눗셈으로 구하고 0 쪽으로 버린다. 부호 있는 계산은 두 수의 부호가 다르면 몫이 음수이고 나머지는 나뉘는 수의 부호를 따른다(표 45·46). 부호는 저장된 u32를 s32로 해석해 정한다.
- 결과는 u32로 저장한다. 읽는 값에 소수부나 JS 음수가 없다.

### 0 나누기

§2.3.1.5는 0 나누기 결과를 적지 않는다. 표 45의 부호 규칙(두 수의 부호가 다르면 몫이 음수)은 기존 실물 테스트값(3000 ÷ 0 = -1, -3000 ÷ 0 = 1)과 맞지 않아 0 나누기에 따르지 않는다. 실물 테스트값과 맞는 모델을 쓴다.

- 크기로 부호 없는 나눗셈을 하면 몫은 0xffffffff, 나머지는 나뉘는 수다.
- 부호 있는 계산은 두 수의 부호가 다르면 몫의 부호를 뒤집는다. 0은 양수로 본다. 나뉘는 수가 음수일 때만 몫이 1이다.
- 부호 있는 0 ÷ 0은 두 수가 모두 양수다. 몫은 0xffffffff(-1), 나머지는 0이다.

### 가정

- 부호 있는 0 ÷ 0 = -1은 실물 근거가 없는 모델 값이다.
- `0x80000000 ÷ -1`의 몫은 데이터시트에 없다. 몫이 u32로 감겨 0x80000000, 나머지 0이다.
- 0으로 나누기도 정상 계산과 같이 8사이클을 요청한다.

## 보간기

### 결과 두 벌

lane 결과를 두 벌로 둔다.

| 값              | 쓰이는 곳                                            | FORCE_MSB |
| --------------- | ---------------------------------------------------- | --------- |
| lane0·lane1     | POP이 누산기에 되돌리는 값(`CROSS_RESULT` 포함)      | 없다      |
| result0·result1 | PEEK·POP이 버스로 돌려주는 값                        | OR한다    |
| smresult0·1     | ACCUM0_ADD·ACCUM1_ADD 읽기(lane의 raw shift·mask 값) | 없다      |

- FORCE_MSB는 버스에 보이는 결과의 29:28비트에 OR한다. 내부 32비트 경로에는 영향이 없다(표 59·60).
- lane0의 FORCE_MSB는 `CTRL_LANE0`, lane1의 것은 `CTRL_LANE1`에서 읽는다.
- FULL 결과(PEEK2·POP2)에는 FORCE_MSB가 없다.

### blend 모드

- INTERP0의 `CTRL_LANE0.BLEND`일 때 lane0의 버스 결과는 alpha 8비트이며 FORCE_MSB를 넣지 않는다. 표 59의 일반 규칙과 §2.3.1.8의 "결과 31:24비트는 0"이 겹칠 때 후자를 따른 해석이다. 실물 칩과 대조하지 않았다.
- lane1의 보간 결과에는 `CTRL_LANE1.FORCE_MSB`를 OR한다.

### ACCUMx_ADD

- 쓰기는 값의 23:0비트만 `ACCUMx`에 더하고 결과를 u32로 감아 저장한다. 표 61·62의 쓰기 필드는 RW 23:0이고 31:24는 예약이다.
- 읽기는 lane의 raw shift·mask 값이다. BASEx를 더하지 않고, 부호 확장은 SIGNED를 따른다. 읽기는 32비트다.
- 가정: 쓰기는 23:0만 반영한다. 실물 칩으로 확인하지 않았고 필드 정의를 따른 해석이다.

### 저장 규칙

- 쓴 CTRL 값은 `Interpolator`가 INTERP 번호에 맞게 정규화해 저장한다. CLAMP는 INTERP1, BLEND는 INTERP0에만 남고, `CTRL_LANE1`의 BLEND·CLAMP·OVERF 비트는 0이다. OVERF0·OVERF1·OVERF는 `CTRL_LANE0`에 계산해 넣는다.
- 레지스터를 쓸 때마다 결과를 다시 계산한다. POP은 읽은 뒤 누산기를 갱신하고 다시 계산한다.

## 검증

- `hardware-divider.spec.ts`: 연산, CSR, 사이클, 0 나누기, 정수 몫, 넘침 경계. 버스 없이 오프셋으로 접근한다.
- `interpolator.spec.ts`: 데이터시트 §2.3.1.6~2.3.1.9 예제(9단 표, 마스크·부호 확장, 교차 결과, blend, clamp), FORCE_MSB, ACCUMx_ADD 감김.
- `sio.spec.ts`: 버스 경유 나눗셈. 실물 칩과 비교하는 값이라 유지한다.
- `multicore.spec.ts`와 `pnpm test:multicore`: 코어별 나눗셈기 분리와 8사이클.
