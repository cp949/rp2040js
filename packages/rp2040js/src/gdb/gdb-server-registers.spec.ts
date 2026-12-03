/**
 * GDB 서버의 레지스터 응답 배치를 고정하는 시험.
 * 대상은 `g`·`p`·`P`·`s`(T05) 패킷, target XML, `qRegisterInfo`다.
 * Vitest의 Node 환경에서 실제 `RP2040` 코어 위에서 돈다. 규칙은 `docs/design/10-debug.md`에 있다.
 */
import { describe, expect, it, vi } from 'vitest';
import { RP2040 } from '../rp2040.js';
import { GDBServer } from './gdb-server.js';
import { gdbMessage } from './gdb-utils.js';

const NOP = 0xbf00;
const RAM = 0x20000000;

function createServer() {
  const rp2040 = new RP2040();
  const server = new GDBServer({
    executing: false,
    debug: rp2040.debug,
    execute() {},
    stop() {},
  });
  return { rp2040, server };
}

/** 32비트 값을 GDB가 보내는 리틀 엔디언 16진수 8자로 바꾼다. 서버의 인코더에 기대지 않으려고 따로 쓴다. */
function le32(value: number) {
  return [0, 8, 16, 24]
    .map((shift) => ((value >>> shift) & 0xff).toString(16).padStart(2, '0'))
    .join('');
}

/** 레지스터 번호를 패킷에 쓰는 16진수 문자열로 바꾼다. 시험 제목에도 쓴다. */
function hexLabel(regnum: number) {
  return regnum.toString(16);
}

/** 레지스터마다 다른 값을 넣은 코어를 만든다. r0~r12·lr·pc는 `0x10203040 + 번호`, sp는 정렬된 값이다. */
function createServerWithRegisters() {
  const { rp2040, server } = createServer();
  const core = rp2040.core;
  core.SP = 0x20001000;
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15]) {
    core.registers[index] = 0x10203040 + index;
  }
  // N 플래그와 Thumb 비트(비트 24)가 선 xPSR이다.
  core.N = true;
  core.writeSpecialRegister(8, 0x20002000); // MSP
  core.writeSpecialRegister(9, 0x20003000); // PSP
  core.writeSpecialRegister(16, 1); // PRIMASK
  core.writeSpecialRegister(20, 1); // CONTROL.nPRIV
  return { rp2040, server, core };
}

// 레지스터 번호 0~15는 r0~r15, 16은 xPSR, 17~22는 msp·psp·primask·basepri·faultmask·control이다.
// p 응답의 폭은 target XML의 비트 폭을 바이트로 올린 값이다. 0x13~0x16은 1바이트다.
const READ_TABLE: [number, string][] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n): [number, string] => [
    n,
    le32(0x10203040 + n),
  ]),
  [13, le32(0x20002000)],
  [14, le32(0x1020304e)],
  [15, le32(0x1020304f)],
  [0x10, le32(0x81000000)],
  [0x11, le32(0x20002000)],
  [0x12, le32(0x20003000)],
  [0x13, '01'],
  [0x14, '00'],
  [0x15, '00'],
  [0x16, '01'],
];

describe('GDBServer 레지스터 읽기(g, p)', () => {
  it('g는 r0~r15와 xPSR을 리틀 엔디언 워드 17개로 돌려준다', () => {
    const { server } = createServerWithRegisters();
    const expected = READ_TABLE.filter(([n]) => n <= 0x10)
      .map(([, hex]) => hex)
      .join('');
    expect(server.processGDBMessage('g')).toBe(gdbMessage(expected));
  });

  it.each(READ_TABLE.map(([n, hex]) => [hexLabel(n), n, hex] as const))(
    'p%s는 레지스터 폭만큼 돌려준다',
    (_label, regnum, hex) => {
      const { server } = createServerWithRegisters();
      expect(server.processGDBMessage(`p${regnum.toString(16)}`)).toBe(gdbMessage(hex));
    },
  );

  // 빈 응답은 "지원하지 않는 패킷"이라는 뜻이라 GDB가 그 세션에서 p를 다시 쓰지 않는다. 없는 번호는 오류 응답으로 답한다.
  it.each(['p17', 'p-1', 'pzz'])('%s처럼 없는 레지스터는 E00으로 답한다', (packet) => {
    const { server } = createServerWithRegisters();
    expect(server.processGDBMessage(packet)).toBe(gdbMessage('E00'));
  });

  it('BASEPRI(0x14)와 faultmask(0x15)를 읽으면 경고를 남기고 0을 돌려준다', () => {
    const { server } = createServerWithRegisters();
    const warn = vi.spyOn(server.logger, 'warn').mockImplementation(() => {});
    server.processGDBMessage('p14');
    server.processGDBMessage('p15');
    expect(warn.mock.calls).toEqual([
      ['GDBServer', 'TODO BASEPRI'],
      ['GDBServer', 'TODO faultmask'],
    ]);
  });
});

describe('GDBServer 레지스터 쓰기(P) 배치', () => {
  // 번호 0x12 이하는 4바이트, 0x13 이상은 1바이트만 받는다.
  const WIDE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0x10, 0x11, 0x12];
  const NARROW = [0x13, 0x14, 0x15, 0x16];

  it.each(WIDE.map((n) => [hexLabel(n), n] as const))(
    'P%s는 4바이트만 받는다',
    (_label, regnum) => {
      const { server } = createServerWithRegisters();
      const hex = regnum.toString(16);
      expect(server.processGDBMessage(`P${hex}=01`)).toBe(gdbMessage('E00'));
      expect(server.processGDBMessage(`P${hex}=0000000000`)).toBe(gdbMessage('E00'));
      expect(server.processGDBMessage(`P${hex}=00100020`)).toBe(gdbMessage('OK'));
    },
  );

  it.each(NARROW.map((n) => [hexLabel(n), n] as const))(
    'P%s는 1바이트만 받는다',
    (_label, regnum) => {
      const { server } = createServerWithRegisters();
      const hex = regnum.toString(16);
      expect(server.processGDBMessage(`P${hex}=00000000`)).toBe(gdbMessage('E00'));
      expect(server.processGDBMessage(`P${hex}=0000`)).toBe(gdbMessage('E00'));
      expect(server.processGDBMessage(`P${hex}=00`)).toBe(gdbMessage('OK'));
    },
  );

  it('번호가 0x16을 넘으면 폭과 상관없이 오류다', () => {
    const { server } = createServerWithRegisters();
    expect(server.processGDBMessage('P17=00')).toBe(gdbMessage('E00'));
    expect(server.processGDBMessage('P17=00000000')).toBe(gdbMessage('E00'));
    expect(server.processGDBMessage('Pzz=00')).toBe(gdbMessage('E00'));
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14].map((n) => [hexLabel(n), n] as const))(
    'P%s는 같은 번호의 r 레지스터를 바꾼다',
    (_label, regnum) => {
      const { server, core } = createServerWithRegisters();
      expect(server.processGDBMessage(`P${regnum.toString(16)}=78563412`)).toBe(gdbMessage('OK'));
      expect(core.registers[regnum]).toBe(0x12345678);
    },
  );

  it('P0f는 r15 레지스터 배열을 그대로 쓴다', () => {
    const { server, core } = createServerWithRegisters();
    expect(server.processGDBMessage('Pf=78563412')).toBe(gdbMessage('OK'));
    expect(core.registers[15]).toBe(0x12345678);
  });

  it('Pd는 SP 세터로 하위 2비트를 정렬한다', () => {
    const { server, core } = createServerWithRegisters();
    server.processGDBMessage('Pd=03100020');
    expect(core.registers[13]).toBe(0x20001000);
  });

  it('P10은 xPSR의 플래그와 IPSR을 바꾼다', () => {
    const { server, core } = createServerWithRegisters();
    // 0xa000_0005: N·C가 서고 IPSR이 5다.
    server.processGDBMessage('P10=050000a0');
    expect([core.N, core.Z, core.C, core.V]).toEqual([true, false, true, false]);
    expect(core.IPSR).toBe(5);
  });

  it('P11·P12는 MSP·PSP를 바꾼다', () => {
    const { server, core } = createServerWithRegisters();
    server.processGDBMessage('P11=00400020');
    server.processGDBMessage('P12=00500020');
    expect(core.readSpecialRegister(8)).toBe(0x20004000);
    expect(core.readSpecialRegister(9)).toBe(0x20005000);
  });

  it('P13(primask)과 P16(control)은 1바이트 값을 특수 레지스터에 쓴다', () => {
    const { server, core } = createServerWithRegisters();
    server.processGDBMessage('P13=00');
    server.processGDBMessage('P16=00');
    expect(core.readSpecialRegister(16)).toBe(0);
    expect(core.readSpecialRegister(20)).toBe(0);
    server.processGDBMessage('P13=01');
    server.processGDBMessage('P16=01');
    expect(core.readSpecialRegister(16)).toBe(1);
    expect(core.readSpecialRegister(20)).toBe(1);
  });

  it('BASEPRI(0x14)와 faultmask(0x15) 쓰기는 경고만 남기고 OK로 답한다', () => {
    const { server } = createServerWithRegisters();
    const warn = vi.spyOn(server.logger, 'warn').mockImplementation(() => {});
    expect(server.processGDBMessage('P14=ff')).toBe(gdbMessage('OK'));
    expect(server.processGDBMessage('P15=01')).toBe(gdbMessage('OK'));
    expect(warn.mock.calls).toEqual([
      ['GDBServer', 'TODO BASEPRI'],
      ['GDBServer', 'TODO faultmask'],
    ]);
    expect(server.processGDBMessage('p14')).toBe(gdbMessage('00'));
  });
});

describe('GDBServer 단계 실행 응답(T05)의 레지스터', () => {
  it('s의 정지 응답은 r0~r15와 xPSR을 번호:값으로 나열한다', () => {
    const { rp2040, server, core } = createServerWithRegisters();
    rp2040.writeUint16(RAM, NOP);
    core.PC = RAM;
    const reply = server.processGDBMessage('s');
    const values = [
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => le32(0x10203040 + n)),
      le32(0x20002000),
      le32(0x1020304e),
      le32(RAM + 2),
      le32(0x81000000),
    ];
    const pairs = values.map((hex, index) => `${index.toString(16).padStart(2, '0')}:${hex}`);
    expect(reply).toBe(gdbMessage(`T05${pairs.join(';')};thread:1;reason:trace;`));
  });
});

describe('GDBServer target XML과 lldb 레지스터 정보', () => {
  const LLDB_INFO = [
    'name:r0;bitsize:32;offset:0;encoding:int;format:hex;set:General Purpose Registers;generic:arg1;gcc:0;dwarf:0;',
    'name:r1;bitsize:32;offset:4;encoding:int;format:hex;set:General Purpose Registers;generic:arg2;gcc:1;dwarf:1;',
    'name:r2;bitsize:32;offset:8;encoding:int;format:hex;set:General Purpose Registers;generic:arg3;gcc:2;dwarf:2;',
    'name:r3;bitsize:32;offset:12;encoding:int;format:hex;set:General Purpose Registers;generic:arg4;gcc:3;dwarf:3;',
    'name:r4;bitsize:32;offset:16;encoding:int;format:hex;set:General Purpose Registers;gcc:4;dwarf:4;',
    'name:r5;bitsize:32;offset:20;encoding:int;format:hex;set:General Purpose Registers;gcc:5;dwarf:5;',
    'name:r6;bitsize:32;offset:24;encoding:int;format:hex;set:General Purpose Registers;gcc:6;dwarf:6;',
    'name:r7;bitsize:32;offset:28;encoding:int;format:hex;set:General Purpose Registers;gcc:7;dwarf:7;',
    'name:r8;bitsize:32;offset:32;encoding:int;format:hex;set:General Purpose Registers;gcc:8;dwarf:8;',
    'name:r9;bitsize:32;offset:36;encoding:int;format:hex;set:General Purpose Registers;gcc:9;dwarf:9;',
    'name:r10;bitsize:32;offset:40;encoding:int;format:hex;set:General Purpose Registers;gcc:10;dwarf:10;',
    'name:r11;bitsize:32;offset:44;encoding:int;format:hex;set:General Purpose Registers;generic:fp;gcc:11;dwarf:11;',
    'name:r12;bitsize:32;offset:48;encoding:int;format:hex;set:General Purpose Registers;gcc:12;dwarf:12;',
    'name:sp;bitsize:32;offset:52;encoding:int;format:hex;set:General Purpose Registers;generic:sp;alt-name:r13;gcc:13;dwarf:13;',
    'name:lr;bitsize:32;offset:56;encoding:int;format:hex;set:General Purpose Registers;generic:ra;alt-name:r14;gcc:14;dwarf:14;',
    'name:pc;bitsize:32;offset:60;encoding:int;format:hex;set:General Purpose Registers;generic:pc;alt-name:r15;gcc:15;dwarf:15;',
    'name:cpsr;bitsize:32;offset:64;encoding:int;format:hex;set:General Purpose Registers;generic:flags;alt-name:psr;gcc:16;dwarf:16;',
  ];

  const TARGET_XML = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE target SYSTEM "gdb-target.dtd">',
    '<target version="1.0">',
    '<architecture>arm</architecture>',
    '<feature name="org.gnu.gdb.arm.m-profile">',
    '<reg name="r0" bitsize="32" regnum="0" save-restore="yes" type="int" group="general"/>',
    '<reg name="r1" bitsize="32" regnum="1" save-restore="yes" type="int" group="general"/>',
    '<reg name="r2" bitsize="32" regnum="2" save-restore="yes" type="int" group="general"/>',
    '<reg name="r3" bitsize="32" regnum="3" save-restore="yes" type="int" group="general"/>',
    '<reg name="r4" bitsize="32" regnum="4" save-restore="yes" type="int" group="general"/>',
    '<reg name="r5" bitsize="32" regnum="5" save-restore="yes" type="int" group="general"/>',
    '<reg name="r6" bitsize="32" regnum="6" save-restore="yes" type="int" group="general"/>',
    '<reg name="r7" bitsize="32" regnum="7" save-restore="yes" type="int" group="general"/>',
    '<reg name="r8" bitsize="32" regnum="8" save-restore="yes" type="int" group="general"/>',
    '<reg name="r9" bitsize="32" regnum="9" save-restore="yes" type="int" group="general"/>',
    '<reg name="r10" bitsize="32" regnum="10" save-restore="yes" type="int" group="general"/>',
    '<reg name="r11" bitsize="32" regnum="11" save-restore="yes" type="int" group="general"/>',
    '<reg name="r12" bitsize="32" regnum="12" save-restore="yes" type="int" group="general"/>',
    '<reg name="sp" bitsize="32" regnum="13" save-restore="yes" type="data_ptr" group="general"/>',
    '<reg name="lr" bitsize="32" regnum="14" save-restore="yes" type="int" group="general"/>',
    '<reg name="pc" bitsize="32" regnum="15" save-restore="yes" type="code_ptr" group="general"/>',
    '<reg name="xPSR" bitsize="32" regnum="16" save-restore="yes" type="int" group="general"/>',
    '</feature>',
    '<feature name="org.gnu.gdb.arm.m-system">',
    '<reg name="msp" bitsize="32" regnum="17" save-restore="yes" type="data_ptr" group="system"/>',
    '<reg name="psp" bitsize="32" regnum="18" save-restore="yes" type="data_ptr" group="system"/>',
    '<reg name="primask" bitsize="1" regnum="19" save-restore="yes" type="int8" group="system"/>',
    '<reg name="basepri" bitsize="8" regnum="20" save-restore="yes" type="int8" group="system"/>',
    '<reg name="faultmask" bitsize="1" regnum="21" save-restore="yes" type="int8" group="system"/>',
    '<reg name="control" bitsize="2" regnum="22" save-restore="yes" type="int8" group="system"/>',
    '</feature>',
    '</target>',
  ].join('\n');

  it.each(LLDB_INFO.map((info, index) => [hexLabel(index), index, info] as const))(
    'qRegisterInfo%s는 레지스터 정보를 돌려준다',
    (_label, index, info) => {
      const { server } = createServer();
      expect(server.processGDBMessage(`qRegisterInfo${index.toString(16)}`)).toBe(gdbMessage(info));
    },
  );

  it('qRegisterInfo11은 더 없다는 뜻의 E45로 답한다', () => {
    const { server } = createServer();
    expect(server.processGDBMessage('qRegisterInfo11')).toBe(gdbMessage('E45'));
  });

  it('qXfer:features:read는 target XML 전체를 돌려준다', () => {
    const { server } = createServer();
    expect(server.processGDBMessage('qXfer:features:read:target.xml:0,fff')).toBe(
      gdbMessage(`l${TARGET_XML}`),
    );
  });
});
