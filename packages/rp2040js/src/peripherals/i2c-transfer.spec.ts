// I2C 마스터 전송 흐름을 확인한다: IC_ENABLE=0일 때 IC_DATA_CMD 쓰기, IC_TAR 상위 비트(SPECIAL·GC_OR_START)의 저장과 주소 선택, 주소 단계(7-bit 마스크·General Call·START BYTE), RESTART와 FIRST_DATA_BYTE.
// 근거: 데이터시트 §4.3.6, §4.3.10.2.1, 표 475·477·503.
import { describe, expect, it, vi } from 'vitest';
import {
  I2C0_BASE,
  IC_RAW_INTR_STAT,
  IC_DATA_CMD,
  IC_ENABLE,
  R_STOP_DET,
  IC_CON,
  R_RX_OVER,
  CMD_READ,
  CMD_STOP,
  IC_STATUS,
  IC_STATUS_ACTIVITY,
  IC_CON_10BITADDR_MASTER,
  IC_ENABLE_TX_CMD_BLOCK,
  IC_TAR,
  IC_TX_ABRT_SOURCE,
  IC_TXFLR,
  R_TX_ABRT,
  ABRT_7B_ADDR_NOACK,
  TX_FLUSH_CNT_SHIFT,
  IC_CLR_TX_ABRT,
  IC_RXFLR,
  CMD_RESTART,
  IC_STATUS_TFNF,
  IC_STATUS_TFE,
  IC_TAR_SPECIAL,
  IC_TAR_GC_OR_START,
  ABRT_GCALL_NOACK,
  ABRT_GCALL_READ,
} from '../../test-utils/i2c-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

// §4.3.10.2.1 IC_DATA_CMD 쓰기 단계: 꺼진 동안 버퍼를 비운 채 유지한다. 켜기 전에 쓴 데이터와 명령은 잃는다.
describe('RPI2C: IC_ENABLE=0일 때 IC_DATA_CMD 쓰기', () => {
  // 쓰기 바이트를 기록하고 주소·쓰기에 ACK하는 I2C0을 만든다
  function createWriter() {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const writes: number[] = [];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = (value) => {
      writes.push(value);
      i2c.completeWrite(true);
    };
    return { rp2040, writes };
  }

  it('꺼진 동안 쓴 값은 TX FIFO에 쌓이지 않고 켠 뒤에도 전송되지 않는다', () => {
    const { rp2040, writes } = createWriter();
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(writes).toEqual([]);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_STOP);
    expect(writes).toEqual([0x22]);
  });

  it('TX_CMD_BLOCK만 켜고 ENABLE이 0이면 꺼진 상태라 쓰기를 버린다', () => {
    const { rp2040 } = createWriter();
    rp2040.writeUint32(IC_ENABLE, IC_ENABLE_TX_CMD_BLOCK);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
  });

  it('꺼진 동안 버린 쓰기는 오류 비트를 세우지 않는다', () => {
    const { rp2040 } = createWriter();
    const before = rp2040.readUint32(IC_RAW_INTR_STAT);
    // TX FIFO 깊이(16)를 넘겨 써도 TX_OVER가 서지 않아야 한다
    for (let i = 0; i < 17; i++) rp2040.writeUint32(IC_DATA_CMD, i);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT)).toBe(before);
  });

  it('꺼진 동안 쓴 읽기·RESTART·STOP 명령도 버려 켠 뒤 START와 읽기를 하지 않는다', () => {
    const { rp2040 } = createWriter();
    const i2c = rp2040.i2c[0];
    const onStart = vi.fn(() => i2c.completeStart());
    const onReadByte = vi.fn(() => i2c.completeRead(0x42));
    i2c.onStart = onStart;
    i2c.onReadByte = onReadByte;
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, CMD_RESTART | CMD_READ | CMD_STOP);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(onStart).not.toHaveBeenCalled();
    expect(onReadByte).not.toHaveBeenCalled();
    expect(rp2040.readUint32(IC_RXFLR)).toBe(0);
  });

  it('꺼진 동안 여러 번 써도 TX FIFO는 빈 상태이고 켠 직후 쓴 명령만 순서대로 전송된다', () => {
    const { rp2040, writes } = createWriter();
    for (const value of [0x11, 0x12, 0x13 | CMD_STOP]) rp2040.writeUint32(IC_DATA_CMD, value);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(rp2040.readUint32(IC_STATUS) & (IC_STATUS_TFE | IC_STATUS_TFNF)).toBe(
      IC_STATUS_TFE | IC_STATUS_TFNF,
    );
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x21);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_STOP);
    expect(writes).toEqual([0x21, 0x22]);
  });

  // 표 484 TX_EMPTY: IC_ENABLE[0]=0을 쓰면 상태 머신 활동이 남아도(IC_EN=1) TX FIFO는 리셋 상태로 묶인다
  it('전송 중에 IC_ENABLE[0]=0을 쓴 뒤 쓴 값은 남은 전송이 끝나고 다시 켜도 전송되지 않는다', () => {
    const { rp2040, writes } = createWriter();
    const i2c = rp2040.i2c[0];
    i2c.onReadByte = () => {}; // 읽기 전송을 끝내지 않는다
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_ENABLE, 0);
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(IC_STATUS_ACTIVITY);
    rp2040.writeUint32(IC_DATA_CMD, 0x33 | CMD_STOP);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    i2c.completeRead(0x42);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(writes).toEqual([]);
  });
});

// 표 475: IC_TAR는 bit 11:0이다. bit 11 SPECIAL, bit 10 GC_OR_START, bit 9:0 주소.
describe('RPI2C: IC_TAR bit 11:10', () => {
  it('IC_TAR는 bit 11:0을 저장한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_TAR, 0xffffffff);
    expect(rp2040.readUint32(IC_TAR)).toBe(0xfff);
  });

  // SPECIAL=0이면 GC_OR_START를 무시하고 IC_TAR를 그대로 쓴다(표 475)
  it('SPECIAL=0이면 GC_OR_START를 켜도 연결 주소는 IC_TAR 주소에서 온다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const addresses: number[] = [];
    i2c.onConnect = (address) => {
      addresses.push(address);
      i2c.completeConnect(true);
    };
    i2c.onWriteByte = () => i2c.completeWrite(true);
    rp2040.writeUint32(IC_TAR, 0x400 | 0x42);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x200 | 0x11); // STOP을 붙인 쓰기
    expect(addresses).toEqual([0x42]);
  });

  // 표 475 SPECIAL=0: GC_OR_START를 무시하고 IC_TAR를 그대로 쓴다. 주소 0도 일반 7-bit 주소다.
  it('SPECIAL=0이면 bit 9:0이 0이어도 일반 주소로 보고 NACK에 ABRT_7B_ADDR_NOACK를 세운다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_TAR, 0x400); // 주소 0, GC_OR_START=1, SPECIAL=0
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x11); // 기본 onConnect는 NACK한다
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_7B_ADDR_NOACK).toBe(ABRT_7B_ADDR_NOACK);
    expect(source & ABRT_GCALL_NOACK).toBe(0);
  });
});

// 표 475 IC_TAR, 표 503 ABRT_GCALL_NOACK·ABRT_GCALL_READ
describe('RPI2C: 주소 단계(7-bit 마스크·General Call·START BYTE)', () => {
  // 주소·바이트를 기록하는 I2C0을 만든다. ack로 주소 응답을 정한다.
  function createBus(ack = true) {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const events: string[] = [];
    i2c.onConnect = (address, mode) => {
      events.push(`connect ${address.toString(16)} ${mode === 0 ? 'w' : 'r'}`);
      i2c.completeConnect(ack);
    };
    i2c.onWriteByte = (value) => {
      events.push(`write ${value.toString(16)}`);
      i2c.completeWrite(true);
    };
    i2c.onReadByte = () => {
      events.push('read');
      i2c.completeRead(0x42);
    };
    i2c.onStop = () => {
      events.push('stop');
      i2c.completeStop();
    };
    return { rp2040, i2c, events };
  }

  it('7-bit 모드는 IC_TAR bit 6:0만 주소로 내보낸다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, 0xd5);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events[0]).toBe('connect 55 w');
  });

  it('10-bit 모드는 IC_TAR bit 9:0을 주소로 내보낸다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | IC_CON_10BITADDR_MASTER);
    rp2040.writeUint32(IC_TAR, 0x2aa);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events[0]).toBe('connect 2aa w');
  });

  it('General Call(SPECIAL=1, GC_OR_START=0)은 bit 9:0을 무시하고 주소 0x00 쓰기로 연결한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | 0x55);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'write 12', 'stop']);
    expect(rp2040.readUint32(IC_TAR)).toBe(IC_TAR_SPECIAL | 0x55);
  });

  it('General Call에 아무도 ACK하지 않으면 ABRT_GCALL_NOACK를 세운다', () => {
    const { rp2040 } = createBus(false);
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | 0x55);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_GCALL_NOACK).toBe(ABRT_GCALL_NOACK);
    expect(source & ABRT_7B_ADDR_NOACK).toBe(0);
  });

  // 읽기 전송의 방향이 General Call 쓰기로 넘어오면 RESTART 없이 이어 써야 한다
  it('읽기 전송 뒤 General Call 쓰기 2바이트에 RESTART를 보내지 않는다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    rp2040.writeUint32(IC_ENABLE, 0);
    events.length = 0;
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12);
    rp2040.writeUint32(IC_DATA_CMD, 0x34 | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'write 12', 'write 34', 'stop']);
  });

  // 표 503 ABRT_GCALL_READ: General Call을 보낸 뒤 이어지는 바이트를 읽기로 프로그램하면 abort한다
  it('General Call 뒤 읽기 명령은 읽지 않고 ABRT_GCALL_READ로 abort하며 STOP을 낸다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'write 12', 'stop']);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_GCALL_READ).toBe(ABRT_GCALL_READ);
    expect(source & (ABRT_GCALL_NOACK | ABRT_7B_ADDR_NOACK)).toBe(0);
  });

  it('General Call 뒤 RESTART가 붙은 읽기 명령은 General Call 주소를 다시 보내지 않고 abort한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_RESTART | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'write 12', 'stop']);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_GCALL_READ).toBe(ABRT_GCALL_READ);
  });

  it('10-bit 모드의 General Call NACK도 ABRT_GCALL_NOACK만 세운다', () => {
    const { rp2040, events } = createBus(false);
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | IC_CON_10BITADDR_MASTER);
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | 0x2aa);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events[0]).toBe('connect 0 w');
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & 0x1f).toBe(ABRT_GCALL_NOACK); // bit 4:0 중 GCALL_NOACK만
  });

  it('10-bit 모드의 START BYTE는 IC_TAR bit 9:0 주소로 연결한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | IC_CON_10BITADDR_MASTER);
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | IC_TAR_GC_OR_START | 0x2aa);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events[0]).toBe('connect 2aa w');
  });

  it('General Call의 첫 명령이 읽기여도 주소 0x00 쓰기를 보낸 뒤 ABRT_GCALL_READ로 abort한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'stop']);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_GCALL_READ).toBe(ABRT_GCALL_READ);
    // 표 484: TX_ABRT를 지우기 전에는 새 명령을 받지 않는다
    rp2040.writeUint32(IC_DATA_CMD, 0x34 | CMD_STOP);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
  });

  // 표 503 TX_FLUSH_CNT: 실행하지 않은 읽기 명령과 그 뒤 명령을 비운 수로 센다(해석, 주소 NACK와 같은 기준)
  it('General Call 뒤 읽기 abort는 읽기 명령과 뒤 명령을 비우고 TX_FLUSH_CNT에 센다', () => {
    const { rp2040, i2c, events } = createBus();
    i2c.onWriteByte = (value) => events.push(`write ${value.toString(16)}`); // 쓰기 완료는 테스트가 부른다
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, 0x34 | CMD_STOP);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(2);
    i2c.completeWrite(true);
    expect(events).toEqual(['connect 0 w', 'write 12', 'stop']);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(rp2040.readUint32(IC_RXFLR)).toBe(0);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_GCALL_READ).toBe(ABRT_GCALL_READ);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(2); // 읽기 명령, 0x34
  });

  // 표 484·503: IC_CLR_TX_ABRT로 TX_ABRT를 지우면 다시 명령을 받고, SPECIAL이 그대로라 General Call 모드다
  it('ABRT_GCALL_READ를 IC_CLR_TX_ABRT로 지우면 다음 쓰기는 START부터 General Call 주소로 나간다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | 0x55);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE)).toBe(0);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x34 | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'write 34', 'stop']);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
  });

  // 첫 명령이 읽기여도 General Call 주소를 먼저 보내므로, 주소 NACK가 읽기 판정보다 먼저다(해석)
  it('General Call의 첫 명령이 읽기이고 아무도 ACK하지 않으면 ABRT_GCALL_NOACK만 세운다', () => {
    const { rp2040, events } = createBus(false);
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual(['connect 0 w', 'stop']);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & (ABRT_GCALL_NOACK | ABRT_GCALL_READ)).toBe(ABRT_GCALL_NOACK);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(1); // 읽기 명령
  });

  it('SPECIAL을 지우면 General Call 모드를 벗어나 IC_TAR 주소로 연결한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | 0x55);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_TAR, 0x55);
    rp2040.writeUint32(IC_ENABLE, 1);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x34 | CMD_STOP);
    expect(events[0]).toBe('connect 55 w');
  });

  // START BYTE(SPECIAL=1, GC_OR_START=1)는 START BYTE와 반복 START를 모델링하지 않는다.
  // §4.3.6.4와 표 484 RESTART_DET Note: START BYTE 뒤 RESTART에 이어 주소 필드가 온다. IC_TAR 주소 연결로 근사한다.
  it('START BYTE는 IC_TAR 7-bit 주소로 연결한다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR, IC_TAR_SPECIAL | IC_TAR_GC_OR_START | 0xc2);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x12 | CMD_STOP);
    expect(events[0]).toBe('connect 42 w');
  });
});

// 표 477 IC_DATA_CMD: FIRST_DATA_BYTE(비트 11), RESTART(비트 10), IC_CON.IC_RESTART_EN(표 474)
describe('RPI2C: RESTART와 FIRST_DATA_BYTE', () => {
  const CON_RESTART_EN = 1 << 5;
  const CON_10BIT_MASTER = 1 << 4;
  const CON_RX_FIFO_FULL_HLD_CTRL = 1 << 9;
  const TAR_SPECIAL = 1 << 11;
  const TAR_GC_OR_START = 1 << 10;
  const ABRT_10B_RD_NORSTRT = 1 << 10;
  const ABRT_SBYTE_NORSTRT = 1 << 9;
  const FIRST_DATA_BYTE = 1 << 11;
  const IC_TAR_ADDRESS = I2C0_BASE + 0x04;
  const IC_TX_ABRT_SOURCE_ADDRESS = I2C0_BASE + 0x80;
  const IC_CLR_TX_ABRT_ADDRESS = I2C0_BASE + 0x54;
  const IC_RXFLR_ADDRESS = I2C0_BASE + 0x78;
  const R_TX_ABRT = 1 << 6;

  /** 버스 사건을 순서대로 기록하는 I2C0. 주소와 쓰기에 ACK하고 읽기마다 0x42를 돌려준다. */
  function createBus() {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const events: string[] = [];
    i2c.onStart = (repeated) => {
      events.push(repeated ? 'RESTART' : 'START');
      i2c.completeStart();
    };
    i2c.onConnect = (address, mode) => {
      events.push(`connect ${address} ${mode === 0 ? 'W' : 'R'}`);
      i2c.completeConnect(true);
    };
    i2c.onWriteByte = (value) => {
      events.push(`write ${value}`);
      i2c.completeWrite(true);
    };
    i2c.onReadByte = () => {
      events.push('read');
      i2c.completeRead(0x42);
    };
    i2c.onStop = () => {
      events.push('STOP');
      i2c.completeStop();
    };
    return { rp2040, events };
  }

  function enable(rp2040: RP2040, control = 0x65) {
    rp2040.writeUint32(IC_CON, control);
    rp2040.writeUint32(IC_ENABLE, 1);
  }

  it('읽기의 첫 바이트에만 FIRST_DATA_BYTE(비트 11)가 서고 비트 10은 서지 않는다', () => {
    const { rp2040 } = createBus();
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(rp2040.readUint32(IC_DATA_CMD)).toBe(0x42 | FIRST_DATA_BYTE);
    expect(rp2040.readUint32(IC_DATA_CMD)).toBe(0x42);
  });

  it('방향이 바뀌면 RESTART 비트가 없어도 RESTART를 보내고 연결을 새로 한다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual([
      'START',
      'connect 85 W',
      'write 17',
      'RESTART',
      'connect 85 R',
      'read',
      'STOP',
    ]);
  });

  it('방향이 같아도 RESTART 비트가 켜져 있으면 RESTART를 보낸다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_RESTART | CMD_STOP);
    expect(events).toEqual([
      'START',
      'connect 85 W',
      'write 17',
      'RESTART',
      'connect 85 W',
      'write 34',
      'STOP',
    ]);
  });

  it('방향이 같고 RESTART 비트가 없으면 같은 전송을 이어 간다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_STOP);
    expect(events).toEqual(['START', 'connect 85 W', 'write 17', 'write 34', 'STOP']);
  });

  it('첫 명령의 RESTART 비트는 반복 시작이 아니라 START 한 번이다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_RESTART | CMD_STOP);
    expect(events).toEqual(['START', 'connect 85 W', 'write 17', 'STOP']);
  });

  it('IC_RESTART_EN=0이면 방향이 바뀔 때 RESTART 대신 STOP과 START를 보낸다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040, 0x65 & ~CON_RESTART_EN);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual([
      'START',
      'connect 85 W',
      'write 17',
      'STOP',
      'START',
      'connect 85 R',
      'read',
      'STOP',
    ]);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_STOP_DET).toBe(R_STOP_DET);
  });

  it('IC_RESTART_EN=0이면 RESTART 비트가 켜진 명령 앞에서도 STOP과 START를 보낸다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040, 0x65 & ~CON_RESTART_EN);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_RESTART | CMD_STOP);
    expect(events).toEqual([
      'START',
      'connect 85 W',
      'write 17',
      'STOP',
      'START',
      'connect 85 W',
      'write 34',
      'STOP',
    ]);
  });

  it('IC_RESTART_EN=0이면 START BYTE는 ABRT_SBYTE_NORSTRT로 abort하고 원인을 고치기 전에는 지워지지 않는다', () => {
    const { rp2040, events } = createBus();
    rp2040.writeUint32(IC_TAR_ADDRESS, TAR_SPECIAL | TAR_GC_OR_START | 0x20);
    enable(rp2040, 0x65 & ~CON_RESTART_EN);
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
    expect(events).toEqual(['START', 'STOP']);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE_ADDRESS) & ABRT_SBYTE_NORSTRT).toBe(
      ABRT_SBYTE_NORSTRT,
    );
    rp2040.readUint32(IC_CLR_TX_ABRT_ADDRESS);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE_ADDRESS) & ABRT_SBYTE_NORSTRT).toBe(
      ABRT_SBYTE_NORSTRT,
    );
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_CON, 0x65); // IC_RESTART_EN=1로 원인을 고친다
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.readUint32(IC_CLR_TX_ABRT_ADDRESS);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE_ADDRESS) & ABRT_SBYTE_NORSTRT).toBe(0);
  });

  it('IC_RESTART_EN=1이면 START BYTE를 abort하지 않는다', () => {
    const { rp2040 } = createBus();
    rp2040.writeUint32(IC_TAR_ADDRESS, TAR_SPECIAL | TAR_GC_OR_START | 0x20);
    enable(rp2040);
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
  });

  it('IC_RESTART_EN=0이면 10비트 주소 읽기는 ABRT_10B_RD_NORSTRT로 abort한다', () => {
    const { rp2040, events } = createBus();
    enable(rp2040, (0x65 & ~CON_RESTART_EN) | CON_10BIT_MASTER);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(events).toEqual(['START', 'STOP']);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE_ADDRESS) & ABRT_10B_RD_NORSTRT).toBe(
      ABRT_10B_RD_NORSTRT,
    );
  });

  it('IC_RESTART_EN=0이어도 10비트 주소 쓰기는 abort하지 않는다', () => {
    const { rp2040 } = createBus();
    enable(rp2040, (0x65 & ~CON_RESTART_EN) | CON_10BIT_MASTER);
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
  });

  // 표 474 RX_FIFO_FULL_HLD_CTRL: 1이면 RX FIFO가 가득 찼을 때 버스를 붙잡고 넘치지 않는다
  describe('RX_FIFO_FULL_HLD_CTRL', () => {
    function fill(rp2040: RP2040, count: number) {
      for (let i = 0; i < count; i++) {
        rp2040.writeUint32(IC_DATA_CMD, CMD_READ | (i === count - 1 ? CMD_STOP : 0));
      }
    }

    it('0이면 RX FIFO가 가득 찬 뒤 받은 바이트는 RX_OVER로 버린다', () => {
      const { rp2040 } = createBus();
      enable(rp2040);
      fill(rp2040, 17);
      expect(rp2040.readUint32(IC_RXFLR_ADDRESS)).toBe(16);
      expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_OVER).toBe(R_RX_OVER);
    });

    it('1이면 RX FIFO가 가득 차면 읽기를 멈추고 RX_OVER를 세우지 않는다', () => {
      const { rp2040, events } = createBus();
      enable(rp2040, 0x65 | CON_RX_FIFO_FULL_HLD_CTRL);
      fill(rp2040, 17);
      expect(rp2040.readUint32(IC_RXFLR_ADDRESS)).toBe(16);
      expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_OVER).toBe(0);
      expect(events).not.toContain('STOP');
    });

    it('1이면 CPU가 RX FIFO를 읽을 때 멈춘 바이트가 들어가고 전송을 마친다', () => {
      const { rp2040, events } = createBus();
      enable(rp2040, 0x65 | CON_RX_FIFO_FULL_HLD_CTRL);
      fill(rp2040, 17);
      expect(rp2040.readUint32(IC_DATA_CMD)).toBe(0x42 | FIRST_DATA_BYTE);
      expect(rp2040.readUint32(IC_RXFLR_ADDRESS)).toBe(16);
      expect(events).toContain('STOP');
      expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_OVER).toBe(0);
      for (let i = 0; i < 16; i++) {
        expect(rp2040.readUint32(IC_DATA_CMD)).toBe(0x42);
      }
      expect(rp2040.readUint32(IC_RXFLR_ADDRESS)).toBe(0);
    });

    // 붙잡은 바이트가 CPU가 읽기를 기다리므로, 읽기 없이 끝내는 두 경로가 컨트롤러를 멈추면 안 된다
    it('붙잡은 채 IC_ENABLE=0으로 끄면 전송을 STOP으로 끝내고 다시 켠 뒤 새 전송을 보낸다', () => {
      const { rp2040, events } = createBus();
      enable(rp2040, 0x65 | CON_RX_FIFO_FULL_HLD_CTRL);
      fill(rp2040, 17);
      expect(events).not.toContain('STOP');
      rp2040.writeUint32(IC_ENABLE, 0);
      expect(events.filter((event) => event === 'STOP')).toHaveLength(1);
      events.length = 0;
      rp2040.writeUint32(IC_ENABLE, 1);
      rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
      expect(events).toEqual(['START', 'connect 85 W', 'write 17', 'STOP']);
    });

    it('붙잡은 채 IC_ENABLE=3(ABORT)을 쓰면 붙잡은 바이트를 버리고 STOP을 내며 ABORT가 0이 된다', () => {
      const { rp2040, events } = createBus();
      enable(rp2040, 0x65 | CON_RX_FIFO_FULL_HLD_CTRL);
      fill(rp2040, 17);
      rp2040.writeUint32(IC_ENABLE, 3);
      expect(events.filter((event) => event === 'STOP')).toHaveLength(1);
      expect(rp2040.readUint32(IC_ENABLE) & 2).toBe(0);
      expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
      expect(rp2040.readUint32(IC_TX_ABRT_SOURCE_ADDRESS) & (1 << 16)).toBe(1 << 16);
      // 붙잡은 바이트는 RX FIFO에 들어가지 않는다. ABORT가 FIFO를 비운다
      expect(rp2040.readUint32(IC_RXFLR_ADDRESS)).toBe(0);
    });
  });
});
