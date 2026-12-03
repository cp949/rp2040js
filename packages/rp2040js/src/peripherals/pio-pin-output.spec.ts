// PioPinOutput의 핀 래치, OUT_STICKY 창, 번호 순서 우선순위, 변경 핀 알림을 칩 없이 확인한다.
// 근거: 데이터시트 §3.5.6.1(핀 번호 이어짐, OUT_STICKY), 표 391(EXECCTRL.OUT_STICKY).
import { describe, expect, it } from 'vitest';
import { PioPinOutput } from './pio-pin-output.js';

function create() {
  const changes: number[] = [];
  const pins = new PioPinOutput((changedPins) => changes.push(changedPins));
  return { pins, changes };
}

describe('PioPinOutput: 래치', () => {
  it('핀 창에 쓴 값만 래치에 반영하고 다른 핀은 그대로 둔다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0b1111, 0, 4, false);
    pins.drive(0, 'values', 0b01, 1, 2, false);
    expect(pins.pinValues).toBe(0b1011);
    expect(pins.outputValues).toBe(0b1011);
  });

  it('레벨과 방향 래치는 따로 쓴다', () => {
    const { pins } = create();
    pins.drive(0, 'directions', 0b11, 2, 2, false);
    expect(pins.pinDirections).toBe(0b1100);
    expect(pins.pinValues).toBe(0);
  });

  it('핀 번호는 GPIO31 다음 GPIO0으로 이어지고 GPIO30·31은 래치에서 잘린다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0b1111, 28, 4, false);
    // GPIO28·29만 남는다. GPIO30·31은 없는 핀이다.
    expect(pins.pinValues).toBe(0b11 << 28);
    pins.drive(0, 'values', 0b1111, 30, 4, false);
    // GPIO30·31은 잘리고 GPIO0·1이 켜진다
    expect(pins.pinValues).toBe(((0b11 << 28) | 0b11) >>> 0);
  });

  it('핀 수가 32 이상이면 32핀 전체를 쓰고 첫 핀만큼 값을 돌린다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0x1, 4, 32, false);
    expect(pins.pinValues).toBe(1 << 4);
    pins.drive(0, 'values', 0x80000000, 1, 32, false);
    expect(pins.pinValues).toBe(1 << 0);
  });
});

describe('PioPinOutput: OUT_STICKY', () => {
  it('sticky 쓰기는 낮은 번호 상태 머신의 이후 쓰기에 가려지지 않는다', () => {
    const { pins } = create();
    pins.drive(1, 'values', 0b1111, 0, 4, true);
    pins.drive(0, 'values', 0, 0, 4, false);
    expect(pins.pinValues).toBe(0);
    expect(pins.outputValues).toBe(0b1111);
  });

  it('sticky 둘이 같은 핀을 쓰면 번호가 높은 쪽이 이긴다', () => {
    const { pins } = create();
    pins.drive(3, 'values', 0b0101, 0, 4, true);
    pins.drive(1, 'values', 0b1111, 0, 4, true);
    expect(pins.outputValues).toBe(0b0101);
  });

  it('sticky가 아닌 쓰기는 번호와 관계없이 마지막 쓰기가 래치에 남는다', () => {
    const { pins } = create();
    pins.drive(3, 'values', 0b1111, 0, 4, false);
    pins.drive(0, 'values', 0b0001, 0, 4, false);
    expect(pins.outputValues).toBe(0b0001);
  });

  it('레벨 sticky와 방향 sticky는 따로 기억한다', () => {
    const { pins } = create();
    pins.drive(1, 'values', 0b11, 0, 2, true);
    pins.drive(1, 'directions', 0b01, 0, 2, true);
    pins.release(1, 'directions');
    expect(pins.outputValues).toBe(0b11);
    pins.drive(0, 'directions', 0, 0, 2, false);
    expect(pins.outputDirections).toBe(0);
  });

  it('거두면 마지막 sticky 값이 래치에 남고 sticky가 가렸던 값은 드러나지 않는다', () => {
    const { pins } = create();
    pins.drive(1, 'values', 0b1111, 0, 4, true);
    pins.drive(0, 'values', 0, 0, 4, false);
    expect(pins.release(1)).toBe(true);
    expect(pins.pinValues).toBe(0b1111);
    expect(pins.outputValues).toBe(0b1111);
  });

  it('거둘 sticky가 없으면 false를 돌려주고 래치를 바꾸지 않는다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0b11, 0, 2, false);
    expect(pins.release(0)).toBe(false);
    expect(pins.release(2, 'values')).toBe(false);
    expect(pins.pinValues).toBe(0b11);
  });

  it('거두면 낮은 번호 sticky가 드러난다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0b1111, 0, 4, true);
    pins.drive(2, 'values', 0b0101, 0, 4, true);
    expect(pins.outputValues).toBe(0b0101);
    pins.release(2);
    // 높은 번호가 마지막 값을 래치에 남기지만 낮은 번호 sticky가 다시 얹힌다
    expect(pins.outputValues).toBe(0b1111);
  });
});

describe('PioPinOutput: 변경 핀 알림', () => {
  it('바뀐 핀 비트만 알리고 같은 상태에서는 다시 알리지 않는다', () => {
    const { pins, changes } = create();
    pins.drive(0, 'values', 0b11, 0, 2, false);
    pins.checkChanged();
    pins.checkChanged();
    expect(changes).toEqual([0b11]);
    pins.drive(0, 'directions', 0b100, 2, 3, false);
    pins.checkChanged();
    expect(changes).toEqual([0b11, 0b10000]);
  });

  it('sticky가 가린 쓰기는 알리지 않고 거둬서 드러난 핀은 알린다', () => {
    const { pins, changes } = create();
    pins.drive(0, 'values', 0b1111, 0, 4, true);
    pins.drive(2, 'values', 0b0101, 0, 4, true);
    pins.checkChanged();
    expect(changes).toEqual([0b0101]);
    pins.release(2);
    pins.checkChanged();
    expect(changes).toEqual([0b0101, 0b1010]);
  });

  it('reset은 래치와 sticky를 지우되 알리지 않는다', () => {
    const { pins, changes } = create();
    pins.drive(1, 'values', 0b11, 0, 2, true);
    pins.drive(1, 'directions', 0b11, 0, 2, true);
    pins.checkChanged();
    pins.reset();
    expect(pins.outputValues).toBe(0);
    expect(pins.outputDirections).toBe(0);
    expect(changes).toEqual([0b11]);
    pins.checkChanged();
    expect(changes).toEqual([0b11]);
  });
});
