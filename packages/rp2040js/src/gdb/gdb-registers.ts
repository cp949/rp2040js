/**
 * GDB 레지스터 번호 배치.
 * 레지스터 번호, 폭, 이름, 코어 접근 방법을 한 표(`REGISTERS`)가 갖고 `g`·`p`·`P` 패킷,
 * T05 정지 응답, target XML, lldb `qRegisterInfo`가 모두 이 표에서 나온다.
 * 코어는 `DebugPort`가 돌려주는 `CortexM0Core`의 공개 멤버만 쓴다. 규칙은 `docs/design/10-debug.md`의 "레지스터 배치" 절에 있다.
 */
import { SYSM_CONTROL, SYSM_MSP, SYSM_PRIMASK, SYSM_PSP } from '../cortex-m0-core.js';
import type { CortexM0Core } from '../cortex-m0-core.js';
import { encodeHexByte, encodeHexUint32 } from './gdb-utils.js';

/** 레지스터 배치가 읽고 쓰는 코어 멤버 */
export type GDBRegisterCore = Pick<
  CortexM0Core,
  'registers' | 'SP' | 'xPSR' | 'readSpecialRegister' | 'writeSpecialRegister'
>;

/** 지원하지 않는 레지스터에 접근했을 때 경고를 받는 함수 */
export type GDBRegisterWarn = (message: string) => void;

interface RegisterLayout {
  /** target XML의 레지스터 이름 */
  name: string;

  /** target XML의 비트 폭 */
  bitsize: number;

  /** target XML의 type 속성 */
  type: string;

  /** target XML의 group 속성. feature도 이 값으로 나뉜다. */
  group: 'general' | 'system';

  /** `MRS`·`MSR`의 SYSm 번호. 있으면 특수 레지스터 접근으로 읽고 쓴다. */
  sysm?: number;

  /** 구현하지 않은 레지스터. 읽으면 0이고 쓰면 버리며, 접근할 때마다 이 경고를 남긴다. */
  unsupported?: string;

  /** lldb `qRegisterInfo` 항목. 번호 0~16만 있다. */
  lldb?: { name: string; generic?: string; altName?: string };
}

const REG_SP = 13;
const REG_XPSR = 16;
const GENERAL_REGISTER_COUNT = 17;

/** r0~r15 항목을 만든다. 이름은 sp(13)·lr(14)·pc(15)를 빼면 `r<번호>`다. */
function general(
  index: number,
  type: string,
  lldb: { generic?: string; altName?: string } = {},
): RegisterLayout {
  const name = index === REG_SP ? 'sp' : index === 14 ? 'lr' : index === 15 ? 'pc' : `r${index}`;
  return { name, bitsize: 32, type, group: 'general', lldb: { name, ...lldb } };
}

const REGISTERS: readonly RegisterLayout[] = [
  general(0, 'int', { generic: 'arg1' }),
  general(1, 'int', { generic: 'arg2' }),
  general(2, 'int', { generic: 'arg3' }),
  general(3, 'int', { generic: 'arg4' }),
  general(4, 'int'),
  general(5, 'int'),
  general(6, 'int'),
  general(7, 'int'),
  general(8, 'int'),
  general(9, 'int'),
  general(10, 'int'),
  general(11, 'int', { generic: 'fp' }),
  general(12, 'int'),
  general(13, 'data_ptr', { generic: 'sp', altName: 'r13' }),
  general(14, 'int', { generic: 'ra', altName: 'r14' }),
  general(15, 'code_ptr', { generic: 'pc', altName: 'r15' }),
  {
    name: 'xPSR',
    bitsize: 32,
    type: 'int',
    group: 'general',
    lldb: { name: 'cpsr', generic: 'flags', altName: 'psr' },
  },
  { name: 'msp', bitsize: 32, type: 'data_ptr', group: 'system', sysm: SYSM_MSP },
  { name: 'psp', bitsize: 32, type: 'data_ptr', group: 'system', sysm: SYSM_PSP },
  { name: 'primask', bitsize: 1, type: 'int8', group: 'system', sysm: SYSM_PRIMASK },
  { name: 'basepri', bitsize: 8, type: 'int8', group: 'system', unsupported: 'TODO BASEPRI' },
  { name: 'faultmask', bitsize: 1, type: 'int8', group: 'system', unsupported: 'TODO faultmask' },
  { name: 'control', bitsize: 2, type: 'int8', group: 'system', sysm: SYSM_CONTROL },
];

const FEATURE_NAMES = {
  general: 'org.gnu.gdb.arm.m-profile',
  system: 'org.gnu.gdb.arm.m-system',
} as const;

/** `qXfer:features:read:target.xml`이 돌려주는 target 설명 */
export const GDB_TARGET_XML = buildTargetXml();

function buildTargetXml() {
  const lines = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE target SYSTEM "gdb-target.dtd">',
    '<target version="1.0">',
    '<architecture>arm</architecture>',
  ];
  for (const group of ['general', 'system'] as const) {
    lines.push(`<feature name="${FEATURE_NAMES[group]}">`);
    REGISTERS.forEach((register, regnum) => {
      if (register.group === group) {
        lines.push(
          `<reg name="${register.name}" bitsize="${register.bitsize}" regnum="${regnum}" ` +
            `save-restore="yes" type="${register.type}" group="${group}"/>`,
        );
      }
    });
    lines.push('</feature>');
  }
  lines.push('</target>');
  return lines.join('\n');
}

/** lldb `qRegisterInfo<index>`의 응답을 돌려준다. 정보가 없는 번호면 undefined다. */
export function lldbRegisterInfo(index: number) {
  const lldb = REGISTERS[index]?.lldb;
  if (!lldb) {
    return undefined;
  }
  return (
    `name:${lldb.name};bitsize:32;offset:${index * 4};encoding:int;format:hex;` +
    'set:General Purpose Registers;' +
    (lldb.generic ? `generic:${lldb.generic};` : '') +
    (lldb.altName ? `alt-name:${lldb.altName};` : '') +
    `gcc:${index};dwarf:${index};`
  );
}

/** `g` 응답의 본문. r0~r15와 xPSR을 리틀 엔디언 워드 17개로 잇는다. */
export function readAllRegisters(core: GDBRegisterCore) {
  let hex = '';
  for (let regnum = 0; regnum < GENERAL_REGISTER_COUNT; regnum++) {
    hex += encodeHexUint32(readValue(core, regnum));
  }
  return hex;
}

/**
 * `p` 응답의 본문. 없는 번호면 undefined다.
 * 응답은 target XML의 비트 폭을 바이트로 올린 만큼이다. GDB 원격 프로토콜은 레지스터 크기만큼 보내라고 한다.
 */
export function readRegister(core: GDBRegisterCore, regnum: number, warn?: GDBRegisterWarn) {
  const register = REGISTERS[regnum];
  if (!register) {
    return undefined;
  }
  // 리틀 엔디언이라 앞 바이트가 낮은 바이트다. 폭이 4바이트보다 좁으면 낮은 바이트만 남긴다.
  return encodeHexUint32(readValue(core, regnum, warn)).slice(0, byteWidth(register) * 2);
}

/**
 * `P` 패킷의 값을 레지스터에 쓴다. 없는 번호이거나 바이트 수가 레지스터 폭과 다르면 false다.
 * 값은 리틀 엔디언이다.
 */
export function writeRegister(
  core: GDBRegisterCore,
  regnum: number,
  bytes: Uint8Array,
  warn?: GDBRegisterWarn,
) {
  const register = REGISTERS[regnum];
  if (!register || bytes.length !== byteWidth(register)) {
    return false;
  }
  const valueBuffer = new Uint8Array(4);
  valueBuffer.set(bytes.slice(0, 4));
  const value = new DataView(valueBuffer.buffer).getUint32(0, true);
  if (register.unsupported !== undefined) {
    warn?.(register.unsupported);
  } else if (register.sysm !== undefined) {
    core.writeSpecialRegister(register.sysm, value);
  } else if (regnum === REG_XPSR) {
    core.xPSR = value;
  } else if (regnum === REG_SP) {
    // SP의 비트 1:0은 RES0이다. 다른 경로와 같이 SP 세터로 정렬한다.
    core.SP = value;
  } else {
    core.registers[regnum] = value;
  }
  return true;
}

/** T05 정지 응답에 싣는 `번호:값` 목록. r0~r15와 xPSR이 번호 순서로 `;`로 이어진다. */
export function stopReplyRegisters(core: GDBRegisterCore) {
  const pairs = [];
  for (let regnum = 0; regnum < GENERAL_REGISTER_COUNT; regnum++) {
    pairs.push(`${encodeHexByte(regnum)}:${encodeHexUint32(readValue(core, regnum))}`);
  }
  return pairs.join(';');
}

/** target XML의 비트 폭을 바이트로 올린 값. `p`가 보내는 바이트 수이고 `P`가 받는 바이트 수다. */
function byteWidth(register: RegisterLayout) {
  return Math.ceil(register.bitsize / 8);
}

function readValue(core: GDBRegisterCore, regnum: number, warn?: GDBRegisterWarn) {
  const register = REGISTERS[regnum];
  if (register.unsupported !== undefined) {
    warn?.(register.unsupported);
    return 0;
  }
  if (register.sysm !== undefined) {
    return core.readSpecialRegister(register.sysm);
  }
  return regnum === REG_XPSR ? core.xPSR : core.registers[regnum];
}
