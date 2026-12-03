// PioPinOutput의 module 계약을 칩 없이 확인한다: 핀 창 계산, release의 대상 선택과 반환값, 변경 핀 알림의 중복 억제, reset.
// 근거: 데이터시트 §3.5.6.1(핀 번호 이어짐). 상태 머신 번호 순서 우선순위와 sticky 거두기 규칙은 pio-pins.spec.ts가 본다.
import { describe, expect, it } from 'vitest';
import { PioPinOutput } from './pio-pin-output.js';

function create() {
  const changes: number[] = [];
  const pins = new PioPinOutput((changedPins) => changes.push(changedPins));
  return { pins, changes };
}

describe('PioPinOutput: 핀 창 계산', () => {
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

describe('PioPinOutput: release', () => {
  it('target을 고르면 그 쪽 sticky만 거두고 다른 쪽은 남긴다', () => {
    const { pins } = create();
    pins.drive(1, 'values', 0b11, 0, 2, true);
    pins.drive(1, 'directions', 0b01, 0, 2, true);
    expect(pins.release(1, 'directions')).toBe(true);
    // 레벨 sticky가 남아 있어 낮은 번호 상태 머신의 이후 쓰기에 가려지지 않는다
    pins.drive(0, 'values', 0, 0, 2, false);
    expect(pins.outputValues).toBe(0b11);
    // 방향 sticky는 거둬져 이후 쓰기가 보인다
    pins.drive(0, 'directions', 0, 0, 2, false);
    expect(pins.outputDirections).toBe(0);
  });

  it('target을 생략하면 레벨과 방향을 모두 거둔다', () => {
    const { pins } = create();
    pins.drive(1, 'values', 0b11, 0, 2, true);
    pins.drive(1, 'directions', 0b11, 0, 2, true);
    expect(pins.release(1)).toBe(true);
    pins.drive(0, 'values', 0, 0, 2, false);
    pins.drive(0, 'directions', 0, 0, 2, false);
    // 거둔 창은 마지막 값으로 래치에 남는다. 그 위에 낮은 번호 쓰기가 덮는다.
    expect(pins.outputValues).toBe(0);
    expect(pins.outputDirections).toBe(0);
  });

  it('거둘 sticky가 없으면 false를 돌려주고 래치를 바꾸지 않는다', () => {
    const { pins } = create();
    pins.drive(0, 'values', 0b11, 0, 2, false);
    expect(pins.release(0)).toBe(false);
    expect(pins.release(2, 'values')).toBe(false);
    expect(pins.pinValues).toBe(0b11);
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
