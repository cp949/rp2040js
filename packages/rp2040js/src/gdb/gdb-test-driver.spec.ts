/**
 * `GDBTestDriver`가 GDB 서버와 주고받는 레지스터 폭을 고정하는 시험.
 * 실물 장치 없이 같은 코어를 가리키는 `GDBServer`를 소켓 대신 함수 호출로 잇는다.
 * `RP2040TestDriver`가 읽는 값과 같은지 본다. Vitest의 Node 환경에서 실행한다.
 */
import { describe, expect, it } from 'vitest';
import { GDBClient } from '../../test-utils/gdbclient.js';
import { GDBTestDriver } from '../../test-utils/test-driver-gdb.js';
import { RP2040TestDriver } from '../../test-utils/test-driver-rp2040.js';
import { RP2040 } from '../rp2040.js';
import { GDBServer } from './gdb-server.js';

/** 소켓 대신 서버의 `processGDBMessage()`를 부르는 클라이언트로 만든 GDB 드라이버 */
function createGdbDriver() {
  const rp2040 = new RP2040();
  const server = new GDBServer({
    executing: false,
    debug: rp2040.debug,
    execute() {},
    stop() {},
  });
  const client = Object.assign(new GDBClient(), {
    // 서버의 응답 `$본문#체크섬`에서 본문만 돌려준다.
    sendCommand: async (command: string) => {
      const reply = server.processGDBMessage(command) ?? '';
      return reply.substring(1, reply.indexOf('#'));
    },
  });
  return new GDBTestDriver(client);
}

describe('GDBTestDriver 레지스터 쓰기 폭', () => {
  it('PRIMASK와 CONTROL은 1바이트로 써서 RP2040TestDriver와 같은 값을 읽는다', async () => {
    const gdbDriver = createGdbDriver();
    const rp2040Driver = new RP2040TestDriver(new RP2040());
    const registers = { PRIMASK: 1, CONTROL: 1 };
    await gdbDriver.setRegisters(registers);
    await rp2040Driver.setRegisters(registers);
    const gdbRegisters = await gdbDriver.readRegisters();
    const rp2040Registers = await rp2040Driver.readRegisters();
    expect([gdbRegisters.PRIMASK, gdbRegisters.CONTROL]).toEqual([1, 1]);
    expect([gdbRegisters.PRIMASK, gdbRegisters.CONTROL]).toEqual([
      rp2040Registers.PRIMASK,
      rp2040Registers.CONTROL,
    ]);
  });

  it('4바이트 레지스터는 그대로 4바이트로 쓴다', async () => {
    const gdbDriver = createGdbDriver();
    await gdbDriver.setRegisters({ MSP: 0x20004000, PSP: 0x20005000, r0: 0x12345678 });
    const registers = await gdbDriver.readRegisters();
    expect([registers.MSP, registers.PSP, registers.r0]).toEqual([
      0x20004000, 0x20005000, 0x12345678,
    ]);
  });
});
