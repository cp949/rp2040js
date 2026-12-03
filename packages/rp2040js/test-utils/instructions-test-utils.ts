// 명령어 시험이 함께 쓰는 레지스터 번호, 예외 번호, 명령 하나를 실행하는 보조 함수.
// 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { ICortexRegisters, ICortexTestDriver } from './test-driver.js';

export const r0 = 0;
export const r1 = 1;
export const r2 = 2;
export const r3 = 3;
export const r4 = 4;
export const r5 = 5;
export const r6 = 6;
export const r7 = 7;
export const r8 = 8;
export const r11 = 11;
export const r12 = 12;
export const ip = 12;
export const sp = 13;
export const lr = 14;
export const pc = 15;

export const VTOR = 0xe000ed08;
export const EXC_SVCALL = 11;

// PC를 0x20000000에 맞추고 그 RAM에 명령 하나를 쓴 뒤, 초기 레지스터를 넣고 한 단계 실행해 레지스터를 돌려준다.
// 16비트를 넘는 값은 32비트 Thumb-2 명령으로 보고 워드로 쓴다. 32비트 명령은 두 번째 하프워드가 0이 아니다.
export async function runSingleInstruction(
  cpu: ICortexTestDriver,
  opcode: number,
  initial: Partial<ICortexRegisters> = {},
) {
  await cpu.setPC(0x20000000);
  if (opcode > 0xffff) {
    await cpu.writeUint32(0x20000000, opcode);
  } else {
    await cpu.writeUint16(0x20000000, opcode);
  }
  if (Object.keys(initial).length > 0) {
    await cpu.setRegisters(initial);
  }
  await cpu.singleStep();
  return cpu.readRegisters();
}
