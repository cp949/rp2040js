# 설계 근거 색인

현재 저장소에 있는 설계 근거 문서의 목록이다. 작성 규칙은 `docs/agents/writing-styles.md`의 "문서" 절을 따른다.

| 문서                                                                | 내용                                                                                                                                                |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0001](docs/adr/0001-library-and-demo-workspaces.md)            | 라이브러리와 데모의 워크스페이스 분리. 데모가 패키지 진입점으로 빌드 산출물을 소비한다.                                                             |
| [ADR-0002](docs/adr/0002-scoped-package-name.md)                    | npm 패키지 이름 `@cp949/rp2040js`와 게시 설정.                                                                                                      |
| [ADR-0003](docs/adr/0003-dual-core-execution.md)                    | 두 번째 코어, bootrom 기반 core1 기동, 명령 단위 교대 실행.                                                                                         |
| [하드웨어 정확도 검토](docs/rp2040-hardware-audit.md)               | 데이터시트와 대조한 레지스터·메모리·타이밍 차이, 수정 결과, 미검증 범위.                                                                            |
| [외부 펌웨어 호환성](docs/firmware-compatibility.md)                | 배포 UF2를 실행한 결과, 실패 원인, 시도하지 않은 후보와 이유.                                                                                       |
| [클록 트리](docs/design/01-clock-tree.md)                           | `RPClocks`의 기본값, 0 Hz 규칙(모델 없음·생성기 정지·꺼진 소스), 재계산 시점, 알림 순서, 구독 계약.                                                 |
| [버스](docs/design/02-bus.md)                                       | `RPBus`의 주소 창 표, 창별 8·16비트 정책, XIP 캐시 SRAM(`0x15`) 창, 빠른 경로 순서, 정렬 처리, 데이터시트와 다르게 둔 동작.                         |
| [SSI와 flash 쓰기](docs/design/03-ssi-flash.md)                     | SS 레벨 결정 규칙, CS가 올라가는 시점의 가정, flash 명령 확정 시점, bootrom을 건너뛸 때 필요한 설정.                                                |
| [PIO 타이밍](docs/design/04-pio-timing.md)                          | PIO 분주기와 가상 시계 알람, 명령 사이클 규칙(delay·stall·EXEC), 가정.                                                                              |
| [HardFault와 lockup](docs/design/05-hardfault.md)                   | HardFault 진입 조건(SVC 승격 포함), 스택 프레임의 ReturnAddress, lockup 규칙, 버스 폴트 카운터, PUSH·POP·예외 진입 사이클, 가정과 한계.             |
| [멀티코어](docs/design/06-multicore.md)                             | 코어별·공유 상태, 현재 코어 규칙, 실행 순서, SIO FIFO, SEV, 인터럽트 배선, PSM core1 리셋, 검증.                                                    |
| [DREQ](docs/design/07-dreq.md)                                      | `DREQLines`의 레벨 갱신·깨우기 계약, 펄스, 주변장치별 요청 조건, 리셋 소유권, 가정.                                                                 |
| [리셋 순서표](docs/design/08-reset-sequence.md)                     | 칩 리셋과 블록 리셋이 함께 쓰는 표, 비트 이름, pad·IO 짝지우기, 후처리, 오류 처리.                                                                  |
| [NVIC](docs/design/09-nvic.md)                                      | `Nvic`의 예외 선택 순서, 코어와 주고받는 `take`·`activate`·`deactivate`, pending 래치, NMI, 리셋.                                                   |
| [디버그 제어](docs/design/10-debug.md)                              | `DebugPort`·`DebugControl`의 코어 멈춤, 단계 실행 반환값, BKPT 알림 붙이기·떼기, 코어 관점 메모리 접근.                                             |
| [인터럽트 레지스터 묶음](docs/design/11-interrupt-registers.md)     | `InterruptRegisters`의 설정, raw·enable·force·status 규칙, INTR 지우기와 별칭, IRQ 라인 전송 규칙, `BasePeripheral` 연결.                           |
| [GPIO 핀](docs/design/12-gpio-pin.md)                               | `GPIOPin`의 FUNCSEL별 출력 소스 등록, pad 레벨 해석 순서, 출력 변경 알림, pad·CTRL 쓰기 순서, QSPI SS pad 공유.                                     |
| [SysTick](docs/design/13-systick.md)                                | `SysTick`의 레지스터, 카운터·만료 규칙, 클록 선택, 알람, 리셋, 가정.                                                                                |
| [박자 생성기](docs/design/14-tick-generator.md)                     | `TickGenerator`의 `TICK` 레지스터, 박자 주파수, 박자 수 계산, 속도 변경 규칙, TIMER·watchdog·SysTick 연결, 가정.                                    |
| [클록 소스](docs/design/15-clock-sources.md)                        | `ClockSource` 인터페이스, XOSC·ROSC·PLL의 `running`·`frequency`, PLL 꺼짐·LOCK, ROSC DIV·RANDOMBIT, 주파수 카운터 FC0, 가정과 한계.                 |
| [DMA 전송 시퀀스](docs/design/16-dma-sequence.md)                   | `DMASequence`의 상태 전이, 길이 0 완료, 완료 순서, 중단, `CHAN_ABORT`·`MULTI_CHAN_TRIGGER`·`FIFO_LEVELS` 읽기 값, 가정, 알려진 한계.                |
| [클록 복구](docs/design/17-clock-resus.md)                          | `ClockResus`의 상태 전이와 윈도우, clk_sys 멈춤 판정, 강제 전환, CLOCKS 인터럽트, WAKE_EN·SLEEP_EN·ENABLED, 가정과 한계.                            |
| [DMA 페이싱](docs/design/18-dma-pacing.md)                          | 페이싱 누산기(`PacingTimer`)와 타이머 공유·위상, DREQ 신용과 `DBG_CTDREQ`, 버스 오류 정지(`READ_ERROR`·`WRITE_ERROR`·`AHB_ERROR`), 가정, 한계.      |
| [레지스터 선언 표](docs/design/19-register-table.md)                | `RegisterTable`의 선언 항목, 처리 계약, 쓰기 마스크 규칙, PPB AIRCR·CCR·SHCSR·MPU, 가정과 한계.                                                     |
| [SIO 나눗셈기와 보간기](docs/design/20-sio-divider-interpolator.md) | `HardwareDivider`·`Interpolator`의 오프셋 접근 계약, 나눗셈 규칙과 0 나누기 모델, 보간기 결과 두 벌(FORCE_MSB), blend lane0 해석, ACCUMx_ADD, 검증. |
