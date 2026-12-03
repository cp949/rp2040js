// UART 수신 시간 초과(RTINTR)의 상태와 알람을 가진다.
// 마지막 문자를 받은 시각, 알람이 걸려 있는지, 알람이 울린 뒤의 처리를 소유한다.
// 시간 초과 길이, 켤 수 있는 조건, RTINTR 세우기·내리기는 주입받은 함수로 처리한다. `RP2040`과 `RPUART`를 가져오지 않는다.
import type { IAlarm, IClock } from '../clock/clock.js';

/** `UartRxTimeout`가 UART 대신 받는 시계와 콜백 */
export interface UartRxTimeoutOptions {
  /** 알람을 만들고 현재 시각을 알려 주는 가상 시계 */
  clock: IClock;

  /** 32비트 시간(ns). 분주기를 반영하지 않아 시간을 계산할 수 없으면 0이다. */
  periodNanos: () => number;

  /** 시간이 지났을 때 RTINTR를 켤 수 있는지. UARTEN이 켜져 있고 RX FIFO가 비어 있지 않아야 한다. */
  canRaise: () => boolean;

  /** RTINTR 원시 비트를 켜거나(true) 내린다(false). */
  setInterrupt: (raised: boolean) => void;
}

/** 마지막 문자를 받은 뒤 32비트 시간이 지나면 RTINTR를 켜는 알람과 그 상태 */
export class UartRxTimeout {
  private readonly options: UartRxTimeoutOptions;
  private readonly alarm: IAlarm;
  // 시간 초과 알람이 예약돼 있으면 true. 울렸거나 취소됐으면 false다.
  private armed = false;
  // 마지막으로 문자를 받은 시각(ns). 보율이 바뀌면 이 시각을 기준으로 남은 시간을 다시 계산한다.
  private lastRxNanos = 0;

  constructor(options: UartRxTimeoutOptions) {
    this.options = options;
    this.alarm = options.clock.createAlarm(() => this.fire());
  }

  /** 문자를 받았다. 지금을 마지막 수신 시각으로 삼고 시간을 처음부터 다시 센다. */
  restart() {
    this.lastRxNanos = this.options.clock.nanos;
    this.schedule();
  }

  /** 알람을 걸어 둔 동안 보율이 바뀌었다. 같은 기준 시각으로 남은 시간을 다시 맞춘다. */
  reschedule() {
    if (this.armed) {
      this.schedule();
    }
  }

  /** 대기 중인 시간 초과를 취소하고 RTINTR를 내린다. 칩 리셋과 FIFO를 모두 비우는 경우에 쓴다. */
  cancel() {
    this.alarm.cancel();
    this.armed = false;
    this.options.setInterrupt(false);
  }

  /**
   * 마지막 문자를 받은 시각에서 32비트 시간 뒤로 알람을 맞춘다.
   * 분주기가 없으면 시간 초과를 세지 않는다(가정). 이미 시간이 지났으면 바로 처리한다.
   */
  private schedule() {
    const period = this.options.periodNanos();
    if (!period) {
      this.cancel();
      return;
    }
    const remaining = this.lastRxNanos + period - this.options.clock.nanos;
    if (remaining <= 0) {
      this.alarm.cancel();
      this.fire();
      return;
    }
    this.armed = true;
    this.alarm.schedule(remaining);
  }

  /**
   * RTINTR는 RX FIFO가 비어 있지 않은 채 새 문자가 32비트 시간 동안 없을 때 켜진다(§4.2.6.4, 412쪽).
   * FIFO를 읽어 모두 비우거나 UARTICR로 지우면 내려간다. 켜진 뒤에는 새 문자를 받을 때까지 다시 켜지지 않는다.
   * 가정:
   * - FIFO를 읽어도 시간을 다시 세지 않는다. 원문은 문자를 받는 경우만 적는다.
   * - FIFO를 꺼도(한 칸) 같은 조건을 쓴다. 원문은 FIFO 사용 여부로 나누지 않고 "holding register"를 읽는 경우도 적는다.
   * - UARTEN이 꺼져 있으면 켜지 않는다.
   */
  private fire() {
    this.armed = false;
    if (this.options.canRaise()) {
      this.options.setInterrupt(true);
    }
  }
}
