// bus 시험이 함께 쓰는 값 상수, 칩 모델·경고 목록 도우미, 접근을 기록하는 주변장치와 경고 문구.
// 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { vi } from 'vitest';
import { BasePeripheral } from '../src/peripherals/peripheral.js';
import { RP2040 } from '../src/rp2040.js';

/** 창마다 미리 넣어 두는 워드. 바이트 0~3은 0x11, 0x22, 0x33, 0x34다. */
export const WORD = 0x34332211;
/** 32비트 쓰기 값 */
export const VALUE32 = 0x15263748;
/**
 * 워드의 +2 주소에 쓰는 16비트 값. CPU는 레지스터 32비트를 그대로 넘기므로 상위 비트를 채운다.
 * 버스는 하위 16비트 0x1a2b만 써야 한다.
 */
export const VALUE16 = 0xa5a51a2b;
/** 워드의 +1 주소에 쓰는 8비트 값. 상위 비트를 채운다. 버스는 하위 8비트 0x3c만 써야 한다. */
export const VALUE8 = 0xa5a5a53c;

/** 경고·오류 로그를 기록만 하는 칩 모델을 만든다. */
export function createRP2040() {
  const rp2040 = new RP2040();
  rp2040.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return rp2040;
}

/** 칩 모델 로거의 `RP2040` 이름 경고 목록 */
export function busWarnings(rp2040: RP2040) {
  return vi.mocked(rp2040.logger.warn).mock.calls.filter(([name]) => name === 'RP2040');
}

/** 마지막으로 쓴 값을 그대로 돌려주고 받은 offset을 기록하는 주변장치 */
export class RecordingPeripheral extends BasePeripheral {
  value = 0;
  reads: number[] = [];
  writes: Array<[number, number]> = [];

  readUint32(offset: number) {
    this.reads.push(offset);
    return this.value;
  }

  writeUint32(offset: number, value: number) {
    this.writes.push([offset, value]);
    this.value = value;
  }
}

/**
 * peripherals 맵의 `key`에 기록 주변장치를 넣는다.
 * 기본 키 0x10은 주소 0x10000~0x13fff다. 이 범위에는 고정 창도 기본 주변장치도 없다.
 */
export function injectPeripheral(rp2040: RP2040, key = 0x10) {
  const peripheral = new RecordingPeripheral(rp2040, 'Recording');
  rp2040.peripherals[key] = peripheral;
  return peripheral;
}

/** XIP 미러 쓰기를 무시할 때 남는 경고 */
export function xipMirrorWriteWarning(address: number) {
  return [
    'RP2040',
    `Write to undefined address: ${address.toString(16)} (XIP 미러 쓰기는 버스 폴트(§2.6.3.6))`,
  ];
}

/** SIO·PPB 범위의 8·16비트 쓰기를 무시할 때 남는 경고 */
export function narrowWriteWarning(width: 8 | 16, address: number) {
  return [
    'RP2040',
    `Ignored ${width}-bit write to ${address.toString(16)}: only 32-bit accesses are supported in d0000000-efffffff`,
  ];
}
