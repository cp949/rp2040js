# 디버그 제어

디버거(GDB 서버)가 칩을 다루는 접점이다. 구현은 `packages/rp2040js/src/debug-control.ts`의 `DebugControl`이고, `RP2040.debug`가 하나를 소유한다. 서버는 `DebugControl`을 직접 알지 못하고 같은 파일의 `DebugPort` 인터페이스만 쓴다. 코어와 스레드의 대응, GDB 패킷별 응답 규칙은 `06-multicore.md`의 공개 API 절에 있다.

## 구성

| 역할                                         | 담당                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 프로토콜, 스레드 선택 상태                   | `GDBServer`. 패킷 파싱, 응답 만들기, 스레드 번호 ↔ 코어 번호, `Hg`·`Hc`·`qC` 선택, `target.stop()` 호출.        |
| GDB 레지스터 번호 배치                       | `gdb/gdb-registers.ts`. 번호별 이름·폭·코어 접근을 한 표로 갖고 서버가 이 module의 함수를 부른다.               |
| 코어 멈춤, 단계 실행, BKPT 알림, 메모리 접근 | `DebugControl`. `DebugPort`를 구현한다.                                                                         |
| 멈춤 표시와 단계 실행의 실제 처리            | `CoreScheduler`. `DebugControl`이 `setDebugHalted()`, `debugHalted`, `RP2040.step()`·`stepAlone()`을 통해 쓴다. |
| 실행 시작·정지                               | `IGDBTarget`의 `execute()`·`stop()`. `Simulator`가 구현한다. `DebugControl`은 실행 루프를 모른다.               |

`IGDBTarget`은 `debug`, `executing`, `execute()`, `stop()`만 가진다. `rp2040` 필드는 없다. 서버 시험은 호출을 기록하는 가짜 `DebugPort`를 쓴다.

## DebugPort

코어는 `CortexM0Core` 객체로 가리킨다. 번호는 `core.index`다.

| 멤버                         | 동작                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `cores`                      | `rp2040.cores`와 같은 배열이다.                                                                                       |
| `isHalted(core)`             | `scheduler.debugHalted[core.index]`다.                                                                                |
| `setHalted(core, halted)`    | `scheduler.setDebugHalted()`를 부른다. watchdog `PAUSE_DBG`와 TIMER `DBGPAUSE`가 이 표시를 따른다.                    |
| `step(core, alone)`          | `alone`이면 `rp2040.stepAlone(core)`, 아니면 `rp2040.step(core)`다. 다른 코어가 BKPT를 실행했으면 그 코어를 돌려준다. |
| `attach(listener)`           | BKPT 알림을 붙이고 해제 함수를 돌려준다.                                                                              |
| `readMemory(core, a, n)`     | `core`를 현재 코어로 바꾸고 읽는다.                                                                                   |
| `writeMemory(core, a, data)` | `core`를 현재 코어로 바꾸고 쓴다.                                                                                     |

## BKPT 알림

- `attach()`는 `rp2040.onBreak`를 자기 처리 함수로 바꾸고 원래 값을 기억한다. 해제 함수가 원래 값으로 되돌린다.
- 붙어 있는 동안 BKPT는 원래 `onBreak`로 가지 않는다. 처리 함수는 `rp2040.currentCore`(BKPT를 실행한 코어)의 PC를 `breakRewind`만큼 되돌리고 `listener(core)`를 부른다.
- 붙이지 않았으면 PC를 되돌리지 않고 원래 `onBreak`(`Simulator`는 `stop()`)로 간다.
- 이미 붙어 있을 때 다시 붙이면 예외를 던진다. 해제 함수는 붙이기마다 새로 만들어, 이미 뗀 해제 함수를 다시 불러도 그 뒤에 붙인 알림을 떼지 않는다.
- 서버는 첫 연결에서 붙이고 마지막 연결을 끊을 때 뗀다. listener가 `target.stop()`, 정지 스레드 갱신, 연결마다 `onBreakpoint(threadId)`를 한다.

## 단계 실행

- `step()` 동안은 listener를 부르지 않는다. 단계 실행한 코어가 실행한 BKPT는 PC만 되돌리고, 단계 응답 하나로 정지를 알린다. 따로 알리면 GDB가 정지 응답을 두 번 받는다.
- 단계 실행한 코어가 아닌 코어가 BKPT를 실행하면 마지막 것을 반환값으로 돌려준다. 서버는 단계 응답 대신 그 스레드의 정지(`T05thread:N;`)로 알린다.
- 예외가 나도 알림 막기를 푼다.
- 멈춤 표시를 풀지는 않는다. 앞선 `vCont;c:N`의 표시를 푸는 일은 서버가 `step()` 앞에 한다.

## 메모리 접근

SIO와 PPB는 코어마다 달라서 `rp2040.currentCore`를 접근하는 동안만 `core`로 바꾼다. 예외가 나도 되돌린다.

- 쓰기에서 정렬된 4바이트는 32비트 쓰기 하나로 보낸다. SIO·PPB는 워드 접근만 받고(§2.4.3.4), 주변장치는 바이트 쓰기를 32비트로 복제해 받기 때문이다(§2.1.4).
- 정렬되지 않은 앞뒤 바이트는 8비트로 쓴다.
- flash 범위(`0x10000000`~`0x10ffffff`)는 버스를 거치지 않고 `rp2040.flash`에 직접 쓴다. 버스의 `0x10` 창 쓰기는 flash를 바꾸지 않기 때문이다. 하드웨어와 다른 디버거 전용 동작이고 근거와 한계는 [버스](02-bus.md)에 있다. 범위를 걸친 쓰기는 flash 안쪽만 직접 쓰고 나머지는 위 규칙으로 버스에 보낸다.

## 경계와 한계

- 레지스터는 `DebugPort`에 없다. `gdb-registers.ts`가 코어의 `registers`, `SP`, `xPSR`, `readSpecialRegister()`, `writeSpecialRegister()`를 읽고 쓴다. GDB 레지스터 번호 배치가 프로토콜 쪽 지식이기 때문이다.
- `DebugControl`은 `rp2040.currentCore`와 `onBreak`를 직접 쓴다. 칩 객체에 대한 의존이 남아 있다.
- `attach()` 없이 `step()`을 부르면 BKPT 되감기와 반환값이 없다. 서버는 항상 붙인 뒤에 부른다.
- 서버 `m`·`M`의 디버그 로그(`Write ... to ...`)는 옮기면서 없어졌다.

## 가정

- 코어가 둘이므로 단계 실행한 코어가 아닌 코어는 하나뿐이다. 그 코어가 한 `step()` 안에서 BKPT를 여러 번 실행해도 반환값은 그 코어 하나다.
- GDB는 정지 상태에서만 단계 실행을 보낸다. 실행 중에 `s`가 오면 BKPT 때 `target.stop()`이 불리지 않는다. Ctrl-C는 `stop()`을 먼저 부른다.

## 레지스터 배치

`gdb/gdb-registers.ts`의 `REGISTERS` 표가 GDB 레지스터 번호 0~0x16의 배치를 한 곳에서 정한다. 서버는 번호를 직접 해석하지 않는다.

| 번호        | 레지스터           | 코어 접근                                                        |
| ----------- | ------------------ | ---------------------------------------------------------------- |
| 0~12, 14~15 | r0~r12, lr, pc     | `registers[번호]`                                                |
| 13          | sp                 | 읽기는 `registers[13]`, 쓰기는 하위 2비트를 버리는 `SP` 세터     |
| 0x10        | xPSR               | `xPSR`                                                           |
| 0x11~0x13   | msp, psp, primask  | SYSm으로 `readSpecialRegister()`·`writeSpecialRegister()`        |
| 0x14, 0x15  | basepri, faultmask | 구현하지 않았다. 읽으면 0이고 쓰기는 버리며 둘 다 경고를 남긴다. |
| 0x16        | control            | SYSm으로 특수 레지스터 접근                                      |

- 같은 표에서 `g`·`p`·`P` 응답, T05 정지 응답의 레지스터 목록, target XML(`GDB_TARGET_XML`), lldb `qRegisterInfo`가 나온다.
- 외부에 드러나는 함수는 `readAllRegisters()`, `readRegister()`, `writeRegister()`, `stopReplyRegisters()`, `lldbRegisterInfo()`와 상수 `GDB_TARGET_XML`이다.
- `writeRegister()`는 값의 바이트 수가 레지스터 폭(비트 폭을 올림한 바이트)과 다르거나 번호가 없으면 false를 돌려준다. 서버는 이때 `E00`으로 답한다.
- `readRegister()`는 번호가 없으면 undefined를 돌려준다. 서버는 이때 `E00`으로 답한다. 빈 응답은 미지원 패킷이라는 뜻이라 GDB가 그 세션에서 `p`를 다시 쓰지 않는다.
- BASEPRI·faultmask 경고는 module이 직접 남기지 않고 서버가 넘기는 `warn` 함수로 남긴다.
- `p` 응답의 바이트 수와 `P`가 받는 바이트 수는 target XML 비트 폭을 올림한 값이다. 번호 0x12 이하는 4바이트, 0x13~0x16(primask 1비트, basepri 8비트, faultmask 1비트, control 2비트)은 1바이트다.
- `g`는 번호 0x10까지만 4바이트 워드로 잇는다.
- 1바이트 응답은 값의 낮은 바이트다.

## 검증

- `debug-control.spec.ts`: 실제 칩 위의 `DebugControl` 시험(멈춤, 혼자·함께 단계 실행, 되감기, 반환값, 붙이기·떼기, 메모리 쓰기 쪼개기, 코어 관점).
- `gdb/gdb-server-port.spec.ts`: 가짜 `DebugPort` 위의 서버 시험. 패킷이 어떤 호출로 번역되는지 본다.
- `gdb/gdb-server.spec.ts`: 실제 칩과 `Simulator` 위의 통합 시험. 옮기기 전과 같은 시험이다.
- `gdb/gdb-server-registers.spec.ts`: 실제 코어 위에서 `g`·`p`·`P`·T05, target XML, `qRegisterInfo`의 배치를 번호별 표로 고정한다.
- `gdb/gdb-registers.spec.ts`: 코어 대역만 쓰는 `gdb-registers.ts` 단독 시험. 실패 시 상태 불변, 경고 함수 생략, 낮은 바이트, 정수가 아닌 번호만 확인한다.
