# 외부 펌웨어 호환성

공개 배포된 RP2040 펌웨어를 에뮬레이터에서 실행한 결과다. 새 통합 테스트 후보를 고르거나 에뮬레이터 결함을 찾을 때 참고한다.

- 확인 기준: 2026-12-02. 기본 `onWatchdogTrigger`가 칩을 리셋하는 `dev` 6bf413d를 기준으로 한다. PicoMite와 mcujs는 이 기준에서 다시 실행했다. PicoRuby는 USB CDC 수정(아래 PicoRuby 절)이 들어간 `dev` 36d9951에서 `pnpm test:picoruby`로 다시 실행했다. 나머지는 그 전 커밋(881fdf6·2130727)에서 실행했다. core1을 쓰는 PicoMite·debugprobe·GP2040-CE·PicoBB는 멀티코어 구현(`feat/multicore` 5eb8abf)에서 bootrom부터 다시 실행했다.
- 이미지: 각 프로젝트가 배포한 RP2040 Pico용 UF2. 직접 빌드한 이미지는 없다.
- 콘솔: 펌웨어가 쓰는 USB CDC 또는 UART0의 출력을 기록했다.
- 에뮬레이터를 고치면 결과가 바뀔 수 있다. 표를 인용하기 전에 해당 펌웨어를 다시 실행한다.

## 결과 요약

| 펌웨어                        | 콘솔    | 결과      | 확인 방법                                   |
| ----------------------------- | ------- | --------- | ------------------------------------------- |
| MicroPython                   | USB CDC | 통과      | `ci-micropython.yml`                        |
| Kaluma 1.2.1                  | USB CDC | 통과      | `pnpm test:kaluma`, `ci-kaluma.yml`         |
| zeptoforth 1.17.2.2 `kernel`  | UART0   | 통과      | `pnpm test:zeptoforth`, `ci-zeptoforth.yml` |
| zeptoforth 1.17.2.2 `full`    | UART0   | 통과      | 수동 실행                                   |
| AtomVM 0.6.6                  | USB CDC | 부팅 통과 | 수동 실행                                   |
| PicoRuby R2P2-FEMTORUBY 4.0.5 | USB CDC | 통과      | `pnpm test:picoruby`, `ci-picoruby.yml`     |
| PicoMite 6.03.00              | USB CDC | 통과      | 수동 실행                                   |
| PicoMite 6.03.00 USB          | UART1   | 통과      | 수동 실행                                   |
| mcujs 0.1.0                   | USB CDC | 통과      | `pnpm test:mcujs`, `ci-mcujs.yml`           |
| Pimoroni MicroPython 1.29.0-2 | USB CDC | 통과      | 수동 실행                                   |
| CPICOM 0.1c                   | USB CDC | 통과      | 수동 실행                                   |
| GP2040-CE 0.7.12              | USB HID | 열거 통과 | 수동 실행                                   |
| PicoBB v26_06 console Pico W  | USB CDC | 통과      | 수동 실행                                   |
| debugprobe 2.3.1 on Pico      | USB CDC | 통과      | 수동 실행                                   |
| PiccoloBASIC 0.0.1            | USB CDC | 판정 못함 | 수동 실행                                   |
| DeviceScript 2.16.1           | USB CDC | 판정 못함 | 수동 실행                                   |

## 통과

### MicroPython

- 통합 테스트 절차는 [테스트 지침](agents/testing.md#micropython-통합-테스트)에 있다.
- 확인 기준에서 실행하지 않았다. 판정은 `ci-micropython.yml`의 결과를 따른다.
- `os.urandom`은 ROSC `RANDOMBIT`을 읽는다. 에뮬레이터는 의사난수 비트를 내서 바이트가 서로 다르다. 같은 칩 상태에서 시작하면 순서가 같다. 같은 빌드의 REPL에서 `os.urandom(8).hex()`를 두 번 불러 서로 다른 값을 확인했다. 비트열은 암호용 난수가 아니다.

### Kaluma

- REPL의 JavaScript 평가, 타이머, LittleFS 쓰기·읽기를 확인한다. 절차는 [테스트 지침](agents/testing.md#kaluma-통합-테스트)에 있다.
- 확인 기준에서 `pnpm test:kaluma`가 종료 코드 0으로 끝났다.
- 프로젝트는 더 이상 관리되지 않는다. RP2040용 UF2는 1.2.x가 마지막이다.

### zeptoforth `kernel`

- UART0 REPL 평가, RAM·flash 컴파일, watchdog 리셋 뒤 flash 정의를 확인한다. 절차는 [테스트 지침](agents/testing.md#zeptoforth-통합-테스트)에 있다.
- 확인 기준에서 `pnpm test:zeptoforth`가 종료 코드 0으로 끝났다.
- UART 입력은 에코를 받은 뒤 한 바이트씩 넣는다. `UART.feedByte`는 전송 속도를 흉내 내지 않아 32바이트 RX FIFO가 넘친다.

### zeptoforth `full`

- 배너와 ` ok`를 출력한다. `6 7 * .`에 ` 42  ok`로 응답한다.
- 이 이미지는 SysTick을 `CLKSOURCE=0`(박자 생성기의 박자, 리셋 직후 1 µs)으로 쓴다. 이 경로의 회귀는 `clocks-consumers.spec.ts`의 SysTick 테스트가 막는다.
- 통합 테스트는 `kernel` 이미지로만 둔다.

### AtomVM

- 배너와 `Starting AtomVM revision 0.6.6`을 USB CDC로 출력한다.
- 이어서 `Fatal error: invalid main.avm packbeam`을 출력하고 대기한다. flash에 Erlang 앱(`main.avm`)이 없을 때의 정상 반응이다.
- 앱 실행은 확인하지 않았다. `main.avm` 이미지를 만들어 flash에 적재하면 확인할 수 있다.

### mcujs

- JerryScript 기반 JavaScript 런타임이다.
- 파일시스템을 포맷하고 `No index.js found. Starting REPL...`과 배너를 출력한다.
- REPL 평가, 타이머, GPIO 출력, FAT 쓰기·읽기, watchdog 재부팅 뒤 `index.js` 자동 실행을 확인한다. 절차는 [테스트 지침](agents/testing.md#mcujs-통합-테스트)에 있다.
- 확인 기준에서 `pnpm test:mcujs`가 종료 코드 0으로 끝났다.
- 입력을 기다리는 동안에도 코어가 잠들지 않는다(`waiting=false`). 30초(wall) 동안 약 20억 사이클을 실행했다.

### PicoRuby R2P2-FEMTORUBY

- 첫 부팅에 LittleFS를 포맷하고 `/bin` 명령 파일을 설치한다. 이어서 `Starting shell...`과 `$>` 프롬프트를 출력한다.
- `ls /bin`에 명령 목록으로 응답한다. `irb`에 들어가 `puts 6*7`에 `42`로 응답한다.
- 셸·irb 평가, `sleep_ms`, GPIO 출력, LittleFS 쓰기·읽기, watchdog 재부팅 뒤 파일과 리셋 원인을 확인한다. 절차와 입력 시점 주의사항은 [테스트 지침](agents/testing.md#picoruby-통합-테스트)에 있다.
- 이 이미지는 USB CDC를 3개(인터페이스 0/1, 2/3, 4/5) 노출하고 REPL을 첫 CDC에 낸다.
- 이전 실패 원인: `USBCDC`가 마지막 CDC(엔드포인트 6)로 데이터를 주고받았다. 그래서 Ruby 쪽 출력이 보이지 않았고 입력에도 응답하지 않았다. 코어는 `0x10000e84`의 `wfi`·`bx lr` idle 함수를 1 ms tick마다 오가며 정상 대기 중이었다.
- 수정 뒤 `USBCDC`는 첫 CDC를 고르고 DTR·RTS를 그 CDC의 통신 인터페이스로 보낸다. 회귀는 `cdc.spec.ts`의 PicoRuby 디스크립터 테스트가 막는다.

### Pimoroni MicroPython

- Pimoroni 드라이버를 더한 MicroPython 빌드다.
- 배너를 출력하고 `print(6*7)`에 `42`로 응답한다.
- 공식 MicroPython과 콘솔 경로가 같아 통합 테스트로 더할 이유는 적다.

### CPICOM

- Z80을 흉내 내는 CP/M 2.2 에뮬레이터다.
- `A>` 프롬프트를 출력한다. `stat`에 드라이브 A·B의 용량을 출력한다.
- 배너는 받지 못했다. CDC가 연결되기 전에 출력한 것으로 보인다.
- 프로젝트의 마지막 push는 2023-05다.

### core1을 쓰는 펌웨어

아래 펌웨어는 core1을 띄운다. 멀티코어 구현 전에는 SIO FIFO가 없어 core1 기동 단계에서 FIFO를 계속 읽으며 멈췄다. 지금은 두 코어가 모두 실행한다. 동작 계약은 [멀티코어 설계](design/06-multicore.md)에 있다.

| 펌웨어     | 결과                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| PicoMite   | 배너와 `>` 프롬프트를 출력한다. `PRINT 6*7`에 `42`로 응답한다.                                                      |
| debugprobe | USB 열거를 마치고 CDC가 연결된다. CDC로 보낸 바이트가 UART1 TX로, UART1 RX에 넣은 바이트가 CDC로 나온다.            |
| GP2040-CE  | USB 열거를 마치고 두 코어가 flash 코드를 실행한다. HID 장치라 콘솔 판정 대상이 아니다. 입력 처리는 확인하지 않았다. |
| PicoBB     | 배너와 `>` 프롬프트를 출력한다. 터미널이 커서 위치 질의에 답하면 `PRINT 6*7`에 `42`로 응답한다.                     |

- PicoMite 이미지는 두 가지를 확인했다. `PicoMiteRP2040V6.03.00.uf2`는 콘솔이 USB CDC다. `PicoMiteRP2040USBV6.03.00.uf2`는 USB를 키보드용 호스트로 쓰고 콘솔을 UART1(GP8·GP9)에 낸다. 이전 기록은 USB 판을 USB CDC로 실행했다.
- PicoMite는 부팅 중 watchdog으로 칩을 한 번 리셋한다. 기본 `onWatchdogTrigger`가 `RP2040.reset()`을 부른다.
- PicoBB는 문자를 쓸 때마다 커서 위치 질의(`ESC[6n`)를 보낸다. 응답(`ESC[<행>;<열>R`)이 없으면 입력을 처리하지 않는다. Pico W용 이미지만 있다. CYW43 칩은 흉내 내지 않는다. 출력에 `[CYW43] Failed to start CYW43`과 `cyw43 initialisation succeded`가 함께 나온다. 무선 기능은 확인하지 않았다.
- 판정 명령은 프롬프트를 받은 뒤 출력을 한 바이트 받을 때마다 다음 바이트를 보냈다.

## 판정하지 못함

### PiccoloBASIC

- CDC는 연결되지만 아무것도 출력하지 않는다. `print 6*7`에도 응답하지 않는다.
- `0x100079ca`의 `wfe`와 비교 분기로 이루어진 대기 루프에 머문다.
- 이미지에 `main.bas`와 `+OK PiccoloBASIC CMD Mode` 문자열이 있다. LittleFS의 `main.bas`를 실행하거나 별도 명령 모드로 들어가는 구조로 보인다. 정상 동작인지 확인하지 않았다.
- 프로젝트의 마지막 push는 2023-06이다.

### DeviceScript

- CDC는 연결되지만 텍스트를 출력하지 않는다. `0x100008ea`에 머문다.
- 콘솔이 Jacdac 바이너리 프로토콜이라 텍스트로 판정할 수 없다.
- 저장소(`microsoft/devicescript-pico`)는 보관됐다.

## 시도하지 않은 후보

| 후보                                                            | 이유                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| TinyGo, NuttX, arduino-pico, Moddable, uLisp, MicroLua, picolua | 배포 UF2가 없다. `ci-pico-sdk.yml`처럼 CI에서 빌드해야 한다.       |
| MicroBlocks                                                     | 콘솔이 바이너리 프로토콜이다. 검사 스크립트가 더 복잡하다.         |
| Mecrisp-Stellaris                                               | 시간 관계로 실행하지 않았다.                                       |
| FUZIX, snek                                                     | FUZIX는 저장소가 보관됐다. snek은 마지막 릴리스가 2024-11이다.     |
| Espruino                                                        | RP2040 포트를 찾지 못했다.                                         |
| rp2040-doom                                                     | 배포 UF2(`doom1_v1.uf2`)가 RP2350용이다.                           |
| pico-universal-flash-nuke                                       | RAM에 적재하는 UF2다. 데모의 `loadUF2`는 flash 주소만 적재한다.    |
| pico-serprog, RunCPM, RIOT, nanoFramework                       | GitHub 릴리스에 RP2040 UF2가 없다.                                 |
| BBC BASIC(bbcbasic.co.uk) Pico 판                               | 이번에 받지 않았다. PicoBB와 달리 Pico(무선 없음)용 이미지가 있다. |

## 이미지 출처

| 펌웨어       | 출처                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| Kaluma       | `ci-kaluma.yml`의 `env`                                                                                 |
| zeptoforth   | `ci-zeptoforth.yml`의 `env`. `full`은 같은 tarball의 `bin/1.17.2.2/rp2040/zeptoforth_full-1.17.2.2.uf2` |
| AtomVM       | `atomvm/AtomVM` GitHub 릴리스 v0.6.6의 `AtomVM-pico-v0.6.6.uf2`                                         |
| PicoRuby     | `picoruby/picoruby` GitHub 릴리스 4.0.5의 `R2P2-FEMTORUBY-4.0.5-PICO-20260929-604666ec.uf2.gz`          |
| PicoMite     | `https://geoffg.net/Downloads/picomite/PicoMite_Firmware.zip`                                           |
| mcujs        | `mcu-js/mcujs` GitHub 릴리스 v0.1.0의 `mcujs-0.1.0-pico.uf2`                                            |
| Pimoroni     | `pimoroni/pimoroni-pico` GitHub 릴리스 v1.29.0-2의 `pico-v1.29.0-2-pimoroni-micropython.uf2`            |
| CPICOM       | `kevinboone/cpicom` GitHub 릴리스 0.1c의 `cpicom.uf2`                                                   |
| GP2040-CE    | `OpenStickCommunity/GP2040-CE` GitHub 릴리스 v0.7.12의 `GP2040-CE_0.7.12_Pico.uf2`                      |
| PicoBB       | `Memotech-Bill/PicoBB` GitHub 릴리스 v26_06의 `bbcbasic_console_pico_w.uf2`                             |
| debugprobe   | `raspberrypi/debugprobe` GitHub 릴리스 debugprobe-v2.3.1의 `debugprobe_on_pico.uf2`                     |
| Piccolo      | `garyexplains/PiccoloBASIC` GitHub 릴리스 piccoloBASIC_v0.0.1_0623의 `piccoloBASIC.uf2`                 |
| DeviceScript | `microsoft/devicescript-pico` GitHub 릴리스 v2.16.1의 `devicescript-rp2040-pico.uf2`                    |

## 다시 실행하기

`apps/demo`에서 실행한다. `pnpm build`를 먼저 실행한다.

- UART0 콘솔: `pnpm start --image <uf2>`가 UART0 출력을 콘솔에 쓴다.
- USB CDC 콘솔: `pnpm start:micropython --image <uf2>`가 CDC를 연결하고 출력을 쓴다.
- 판정: 배너, 프롬프트, 명령 응답이 나오는지 본다. 출력이 없으면 `--expect-text`를 쓰지 않은 채 `timeout`으로 끝내고 PC와 인터럽트 진입을 조사한다.
