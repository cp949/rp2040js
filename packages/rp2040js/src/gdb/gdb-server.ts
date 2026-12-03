/**
 * RP2040 GDB Server
 *
 * Copyright (C) 2021, Uri Shaked
 */

import type { CortexM0Core } from '../cortex-m0-core.js';
import { ConsoleLogger, LogLevel, Logger } from '../utils/logging.js';
import { GDBConnection } from './gdb-connection.js';
import {
  GDB_TARGET_XML,
  lldbRegisterInfo,
  readAllRegisters,
  readRegister,
  stopReplyRegisters,
  writeRegister,
} from './gdb-registers.js';
import { IGDBTarget } from './gdb-target.js';
import { decodeHexBuf, encodeHexByte, gdbMessage } from './gdb-utils.js';

/** GDB 스레드 번호. core0이 1, core1이 2다. OpenOCD의 RP2040 설정도 코어를 이 번호로 보인다. */
const THREAD_IDS = [1, 2] as const;

/* string value: armv6m-none-unknown-eabi */
const lldbTriple = '61726d76366d2d6e6f6e652d756e6b6e6f776e2d65616269';

const LOG_NAME = 'GDBServer';

export class GDBServer {
  public logger: Logger = new ConsoleLogger(LogLevel.Warn, true);

  private readonly connections = new Set<GDBConnection>();
  /** 첫 연결에서 붙인 BKPT 알림을 떼는 함수. 마지막 연결을 끊을 때 부른다. */
  private detachBreakpoint: (() => void) | undefined;
  // 마지막으로 정지한 스레드. 정지 응답과 qC가 알린다.
  private stopThread = 1;
  // Hg로 고른 스레드. 0이면 정지한 스레드다. 레지스터와 메모리 접근이 이 코어를 쓴다.
  private registerThread = 0;
  // Hc로 고른 c·s 패킷 대상. 0이면 모든 스레드다(-1·0).
  private continueThread = 0;

  constructor(readonly target: IGDBTarget) {}

  processGDBMessage(cmd: string) {
    const core = this.registerCore;

    switch (cmd[0]) {
      case '?':
        return gdbMessage(this.stopReply());

      case 'H': {
        // Hg는 레지스터·메모리 접근 대상을 고른다. -1(전체)과 0(아무거나)은 정지한 스레드다.
        // Hc는 c·s 패킷 대상을 고른다. -1과 0은 모든 스레드다. vCont를 쓰지 않는 GDB는 한 스레드만 실행할 때 Hc N을 보낸다.
        const threadId = this.parseThreadId(cmd.substring(2));
        if (threadId === null) {
          return gdbMessage('E01');
        }
        if (cmd[1] === 'g') {
          this.registerThread = threadId;
        } else if (cmd[1] === 'c') {
          this.continueThread = threadId;
        }
        return gdbMessage('OK');
      }

      case 'T':
        return gdbMessage(this.coreOf(parseInt(cmd.substring(1), 16)) ? 'OK' : 'E01');

      case 'q':
        // Query things
        if (cmd.startsWith('qSupported:')) {
          return gdbMessage('PacketSize=4000;vContSupported+;qXfer:features:read+');
        }
        if (cmd === 'qAttached') {
          return gdbMessage('1');
        }
        if (cmd === 'qfThreadInfo') {
          return gdbMessage('m' + THREAD_IDS.join(','));
        }
        if (cmd === 'qsThreadInfo') {
          return gdbMessage('l');
        }
        if (cmd === 'qC') {
          return gdbMessage(`QC${this.stopThread.toString(16)}`);
        }
        if (cmd.startsWith('qXfer:features:read:target.xml')) {
          return gdbMessage('l' + GDB_TARGET_XML);
        }
        if (cmd.startsWith('qRegisterInfo')) {
          const index = parseInt(cmd.substring(13), 16);
          const register = lldbRegisterInfo(index);
          if (register) {
            return gdbMessage(register);
          } else {
            return gdbMessage(`E45`);
          }
        }
        if (cmd === 'qHostInfo') {
          return gdbMessage(`triple:${lldbTriple};endian:little;ptrsize:4;`);
        }
        if (cmd === 'qProcessInfo') {
          return gdbMessage('pid:1;endian:little;ptrsize:4;');
        }
        return gdbMessage('');

      case 'v':
        if (cmd === 'vCont?') {
          return gdbMessage('vCont;c;C;s;S');
        }
        if (cmd.startsWith('vCont;')) {
          // 예: vCont;s:2;c 는 스레드 2를 단계 실행하고 나머지는 계속한다.
          // 나머지 스레드의 계속(c)이 있는 단계 실행에서는 다른 코어도 실행 순서대로 함께 진행한다.
          // 신호를 실은 S·C 액션은 신호를 무시하고 s·c로 처리한다.
          const actions = cmd.substring(6).split(';');
          const stepAction = actions.find((action) => action[0].toLowerCase() === 's');
          if (stepAction) {
            const target = stepAction.split(':')[1];
            // 나머지 스레드의 계속: 스레드를 적지 않은 c, 또는 단계 실행 대상이 아닌 스레드를 적은 c:N.
            // LLDB는 계속할 스레드를 번호로 적는다(vCont;c:2;s:1).
            const othersContinue = actions.some((action) => {
              if (action[0].toLowerCase() !== 'c') {
                return false;
              }
              const continueTarget = action.split(':')[1];
              return (
                continueTarget === undefined ||
                parseInt(continueTarget, 16) !== parseInt(target, 16)
              );
            });
            const threadId = this.parseThreadId(target ?? '0');
            if (threadId === null) {
              return gdbMessage('E01');
            }
            // 스레드를 적은 단계 실행에 나머지 스레드의 계속(c)이 없으면 다른 코어는 멈춰 있어야 한다.
            // GDB는 중단점을 건너뛸 때 이렇게 보내고, 그 사이 다른 스레드의 정지를 받으면 내부 오류를 낸다.
            const alone = target !== undefined && !othersContinue;
            return gdbMessage(this.stepThreadOnce(threadId || this.stopThread, alone));
          }
          const continueActions = actions.filter((action) => action[0].toLowerCase() === 'c');
          if (continueActions.length) {
            // 계속 실행할 스레드만 실행하고 나머지 코어는 멈춰 둔다. GDB의 scheduler-locking on은 vCont;c:N을 보낸다.
            // 스레드를 적지 않은 c와 c:-1·c:0은 모든 스레드다.
            const halted = THREAD_IDS.map(() => true);
            for (const action of continueActions) {
              const target = action.split(':')[1];
              const threadId = this.parseThreadId(target ?? '0');
              if (threadId === null) {
                return gdbMessage('E01');
              }
              if (threadId === 0) {
                halted.fill(false);
              } else {
                halted[THREAD_IDS.indexOf(threadId as (typeof THREAD_IDS)[number])] = false;
              }
            }
            this.resume(halted);
            return;
          }
        }
        break;

      case 'c':
        // GDB 원격 프로토콜에서 c의 응답은 정지할 때 보내는 정지 응답이다. 바로 OK를 보내면 안 된다.
        // Hc로 스레드를 골랐으면 그 스레드만 실행한다. 주소를 붙이면(c addr) 그 스레드(아니면 정지한 스레드)를 그 주소에서 이어 실행한다.
        if (cmd.length > 1) {
          this.coreOf(this.continueThread || this.stopThread)!.PC = parseInt(cmd.substring(1), 16);
        }
        this.resume(
          THREAD_IDS.map((id) => this.continueThread !== 0 && id !== this.continueThread),
        );
        return;

      case 's':
        // Hc로 고른 스레드만 단계 실행한다. 고르지 않았으면 정지한 스레드를 단계 실행하고 다른 코어도 함께 진행한다.
        return gdbMessage(
          this.stepThreadOnce(this.continueThread || this.stopThread, this.continueThread !== 0),
        );

      case 'g':
        // Read registers
        return gdbMessage(readAllRegisters(core));

      case 'p': {
        // Read register
        const registerIndex = parseInt(cmd.substr(1), 16);
        const value = readRegister(core, registerIndex, (message) =>
          this.logger.warn(LOG_NAME, message),
        );
        // 빈 응답은 미지원 패킷이라는 뜻이라 GDB가 p를 다시 쓰지 않는다. 없는 번호는 오류로 답한다.
        return gdbMessage(value ?? 'E00');
      }

      case 'P': {
        // Write register
        const params = cmd.substring(1).split('=');
        const registerIndex = parseInt(params[0], 16);
        const registerValue = params[1].trim();
        const written = writeRegister(core, registerIndex, decodeHexBuf(registerValue), (message) =>
          this.logger.warn(LOG_NAME, message),
        );
        return gdbMessage(written ? 'OK' : 'E00');
      }

      case 'm': {
        // Read memory
        const params = cmd.substr(1).split(',');
        const address = parseInt(params[0], 16);
        const length = parseInt(params[1], 16);
        const bytes = this.target.debug.readMemory(core, address, length);
        return gdbMessage(Array.from(bytes, encodeHexByte).join(''));
      }

      case 'M': {
        // Write memory
        const params = cmd.substr(1).split(/[,:]/);
        const address = parseInt(params[0], 16);
        const length = parseInt(params[1], 16);
        const data = decodeHexBuf(params[2].substr(0, length * 2));
        this.target.debug.writeMemory(core, address, data);
        return gdbMessage('OK');
      }
    }

    return gdbMessage('');
  }

  addConnection(connection: GDBConnection) {
    if (!this.connections.size) {
      // 마지막 연결을 끊을 때 뗀다. BKPT를 실행한 코어의 PC는 DebugControl이 되돌린다.
      this.detachBreakpoint = this.target.debug.attach((core) => {
        this.target.stop();
        const threadId = THREAD_IDS[core.index];
        this.setStopThread(threadId);
        for (const connection of this.connections) {
          connection.onBreakpoint(threadId);
        }
      });
    }
    this.connections.add(connection);
  }

  /** 멈춤 표시를 `halted`로 바꾸고 실행을 시작한다. 인덱스는 코어 번호다. */
  private resume(halted: boolean[]) {
    const { debug } = this.target;
    debug.cores.forEach((core, index) => debug.setHalted(core, halted[index]));
    if (!this.target.executing) {
      this.target.execute();
    }
  }

  /** 모든 코어의 디버거 정지를 푼다. */
  private releaseCores() {
    const { debug } = this.target;
    for (const core of debug.cores) {
      debug.setHalted(core, false);
    }
  }

  /**
   * Ctrl-C로 멈췄다. 정지 응답을 돌려준다. 정지 스레드는 마지막으로 정지한 스레드다.
   * 그 스레드를 디버거가 멈춰 두었으면(vCont;c:N) 실행 중이던 스레드로 알린다.
   * GDB는 정지 응답의 스레드로 전환하고, scheduler-locking on이면 다음 continue가 그 스레드만 실행하기 때문이다.
   */
  interruptStopReply() {
    const { debug } = this.target;
    let threadId = this.stopThread;
    if (debug.isHalted(this.coreOf(threadId)!)) {
      threadId = THREAD_IDS.find((id) => !debug.isHalted(this.coreOf(id)!)) ?? threadId;
    }
    this.setStopThread(threadId);
    return `T02thread:${this.stopThread.toString(16)};`;
  }

  /**
   * all-stop 모드의 GDB는 thread:N 정지 응답을 받으면 서버의 현재 스레드(Hg)도 N이 됐다고 보고
   * Hg를 다시 보내지 않는다(gdb remote.c record_currthread). 그래서 정지를 알릴 때마다 Hg 선택도 맞춘다.
   */
  private setStopThread(threadId: number) {
    this.stopThread = threadId;
    this.registerThread = threadId;
  }

  /** 스레드 하나를 한 명령 진행하고 정지 응답을 돌려준다. `alone`이면 다른 코어는 실행하지 않는다. */
  private stepThreadOnce(threadId: number, alone: boolean) {
    const core = this.coreOf(threadId)!;
    // 앞선 vCont;c:N의 멈춤 표시를 푼다. 단계 실행에서 다른 코어를 멈출지는 `alone`이 정한다.
    this.releaseCores();
    // 단계 실행 중의 BKPT는 이 응답이 정지를 알린다. DebugControl이 그동안 알림을 막아 GDB가 정지 응답을 두 번 받지 않는다.
    const otherBreakCore = this.target.debug.step(core, alone);
    if (otherBreakCore) {
      this.setStopThread(THREAD_IDS[otherBreakCore.index]);
      return this.stopReply();
    }
    this.setStopThread(threadId);
    return `T05${stopReplyRegisters(core)};thread:${threadId.toString(16)};reason:trace;`;
  }

  private stopReply() {
    return `T05thread:${this.stopThread.toString(16)};`;
  }

  private coreOf(threadId: number): CortexM0Core | undefined {
    const index = THREAD_IDS.indexOf(threadId as (typeof THREAD_IDS)[number]);
    return index < 0 ? undefined : this.target.debug.cores[index];
  }

  /** Hg로 고른 코어. 고르지 않았으면(0) 마지막으로 정지한 코어다. */
  private get registerCore() {
    return this.coreOf(this.registerThread || this.stopThread)!;
  }

  /** -1과 0은 0으로 돌려준다. 없는 스레드면 null이다. */
  private parseThreadId(text: string) {
    if (text === '-1' || text === '0') {
      return 0;
    }
    const threadId = parseInt(text, 16);
    return this.coreOf(threadId) ? threadId : null;
  }

  removeConnection(connection: GDBConnection) {
    this.connections.delete(connection);
    // 디버거가 떠난 뒤에도 코어가 멈춰 있지 않게 한다
    if (!this.connections.size) {
      this.continueThread = 0;
      this.releaseCores();
      this.detachBreakpoint?.();
      this.detachBreakpoint = undefined;
    }
  }

  debug(msg: string) {
    this.logger.debug(LOG_NAME, msg);
  }

  info(msg: string) {
    this.logger.info(LOG_NAME, msg);
  }

  warn(msg: string) {
    this.logger.warn(LOG_NAME, msg);
  }

  error(msg: string) {
    this.logger.error(LOG_NAME, msg);
  }
}
