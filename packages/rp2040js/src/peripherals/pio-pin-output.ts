// PIO 블록 하나의 핀 출력 래치와 OUT_STICKY 창. 핀 레벨·방향 래치, 상태 머신 번호 순서 우선순위, 변경 핀 검출을 가진다.
// 규칙은 docs/design/04-pio-timing.md의 "핀 출력"에 있다.
// 칩 모델과 상태 머신을 import하지 않고 변경 알림 콜백 하나만 받는다. 상태 머신은 번호와 쓰기 창만 넘기고 sticky 창은 모른다.

/** 핀 레벨(`values`)과 방향(`directions`)은 래치와 sticky 창을 따로 가진다. */
export type PioPinTarget = 'values' | 'directions';

/** 핀 쓰기 하나가 덮는 핀(`mask`)과 그 핀에 쓴 값(`shifted`) */
interface PinWindow {
  mask: number;
  shifted: number;
}

/** 칩에 있는 핀은 GPIO0~GPIO29 30개다. 래치는 이 위 비트를 버린다. */
const PIN_MASK = 0x3fffffff;

/** 한 PIO 블록의 상태 머신 수 */
const MACHINE_COUNT = 4;

/**
 * `firstPin`에서 시작해 `count`개 핀에 쓰는 마스크와, 그 위치로 돌린 `value`를 만든다.
 * 핀 번호는 GPIO31 다음에 GPIO0으로 이어진다(§3.5.6.1). `count`가 32 이상이면 32핀 전체다.
 */
function pinWindow(value: number, firstPin: number, count: number): PinWindow {
  const base = count >= 32 ? 0xffffffff : (1 << count) - 1;
  const rotate = (x: number) => (firstPin ? (x << firstPin) | (x >>> (32 - firstPin)) : x);
  const mask = rotate(base);
  return { mask, shifted: rotate(value) & mask };
}

/** 핀 출력 래치와 OUT_STICKY 창 */
export class PioPinOutput {
  /** 마지막으로 적용된 핀 레벨 래치. OUT_STICKY 쓰기는 얹기 전의 값이다. */
  pinValues = 0;

  /** 마지막으로 적용된 핀 방향 래치(Hi/Lo-Z) */
  pinDirections = 0;

  private oldValues = 0;
  private oldDirections = 0;

  /**
   * OUT_STICKY가 계속 내보내는 상태 머신별 가장 최근의 OUT·SET·MOV PINS 쓰기(§3.5.6.1 표 391).
   * 레벨과 방향은 따로 기억한다(가정). 없으면 내보낼 쓰기가 없다.
   */
  private readonly stickyValues: (PinWindow | null)[] = Array(MACHINE_COUNT).fill(null);
  private readonly stickyDirections: (PinWindow | null)[] = Array(MACHINE_COUNT).fill(null);

  /** @param onChanged 핀 레벨이나 방향이 바뀐 핀 비트를 받는다. */
  constructor(private readonly onChanged: (changedPins: number) => void) {}

  /**
   * 핀에 나가는 레벨. 래치(`pinValues`) 위에 OUT_STICKY 상태 머신이 계속 내보내는 쓰기를 번호 순서로 얹는다.
   * 높은 번호가 우선한다(§3.5.6.1). 가정: 다른 상태 머신의 한 번 쓰기가 사이클 하나 동안 보이는 것은 모델링하지 않는다.
   */
  get outputValues() {
    return this.overlay(this.pinValues, this.stickyValues);
  }

  /** 핀 방향. `outputValues`와 같은 규칙으로 OUT_STICKY 쓰기를 얹는다. */
  get outputDirections() {
    return this.overlay(this.pinDirections, this.stickyDirections);
  }

  /**
   * 상태 머신 `machine`의 OUT·SET·MOV PINS·사이드셋이 `firstPin`부터 `count`개 핀에 `value`를 쓴다.
   * `sticky`면 이 쓰기를 기억해 `release()` 전까지 계속 내보낸다.
   */
  drive(
    machine: number,
    target: PioPinTarget,
    value: number,
    firstPin: number,
    count: number,
    sticky: boolean,
  ) {
    const window = pinWindow(value, firstPin, count);
    this.commit(window, target);
    if (sticky) {
      this.stickyOf(target)[machine] = window;
    }
  }

  /**
   * 상태 머신 `machine`이 내보내던 OUT_STICKY 쓰기를 거둔다. `target`을 생략하면 레벨과 방향을 모두 거둔다.
   * 핀 레벨·방향은 사이클마다 우선순위로 정해진 쓰기만 반영하는 래치라, 아무도 쓰지 않으면 값이 바뀌지 않는다(§3.5.6.1).
   * sticky가 가린 다른 상태 머신의 값이 드러나지 않도록 거두는 창을 래치에 접어 넣는다.
   * 거둔 쓰기가 있었으면 true를 돌려준다. 그때는 다른 sticky가 드러나 핀이 바뀔 수 있다.
   */
  release(machine: number, target?: PioPinTarget) {
    // 호출마다 배열을 만들지 않는다. enable 0인 OUT이 명령마다 이 경로를 지난다.
    const values = target !== 'directions' && this.releaseWindow(machine, 'values');
    const directions = target !== 'values' && this.releaseWindow(machine, 'directions');
    return values || directions;
  }

  /** 지난 확인 뒤 바뀐 핀이 있으면 `onChanged`로 알린다. */
  checkChanged() {
    const directions = this.outputDirections;
    const values = this.outputValues;
    const changedPins = (this.oldDirections ^ directions) | (this.oldValues ^ values);
    if (changedPins) {
      this.oldDirections = directions;
      this.oldValues = values;
      this.onChanged(changedPins);
    }
  }

  /** 래치와 sticky 창을 모두 0으로 돌린다. 알리지 않는다. */
  reset() {
    this.pinValues = 0;
    this.pinDirections = 0;
    this.oldValues = 0;
    this.oldDirections = 0;
    this.stickyValues.fill(null);
    this.stickyDirections.fill(null);
  }

  /** 상태 머신 하나의 sticky 창을 래치에 접어 넣고 지운다. 거둔 창이 있었으면 true다. */
  private releaseWindow(machine: number, target: PioPinTarget) {
    const windows = this.stickyOf(target);
    const window = windows[machine];
    if (!window) {
      return false;
    }
    this.commit(window, target);
    windows[machine] = null;
    return true;
  }

  private stickyOf(target: PioPinTarget) {
    return target === 'values' ? this.stickyValues : this.stickyDirections;
  }

  /** 창의 값을 래치에 접어 넣는다. */
  private commit(window: PinWindow, target: PioPinTarget) {
    if (target === 'values') {
      this.pinValues = ((this.pinValues & ~window.mask) | window.shifted) & PIN_MASK;
    } else {
      this.pinDirections = ((this.pinDirections & ~window.mask) | window.shifted) & PIN_MASK;
    }
  }

  private overlay(latch: number, windows: (PinWindow | null)[]) {
    let value = latch;
    for (const window of windows) {
      if (window) {
        value = (value & ~window.mask) | window.shifted;
      }
    }
    return (value & PIN_MASK) >>> 0;
  }
}
