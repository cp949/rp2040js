// I2C 전송 중단을 확인한다: IC_ENABLE.ABORT, TX abort의 FIFO 비우기, IC_TX_ABRT_SOURCE.
// 근거: 데이터시트 §4.3.10.4, 표 484·503.
import { describe, expect, it } from 'vitest';
import {
  IC_INTR_MASK,
  IC_RAW_INTR_STAT,
  IC_DATA_CMD,
  IC_ENABLE,
  R_STOP_DET,
  R_TX_EMPTY,
  R_TX_OVER,
  R_ACTIVITY,
  CMD_READ,
  CMD_STOP,
  irqLineHigh,
  IC_CLR_INTR,
  IC_CLR_ACTIVITY,
  IC_STATUS,
  IC_STATUS_ACTIVITY,
  IC_ENABLE_TX_CMD_BLOCK,
  IC_TAR,
  IC_TX_ABRT_SOURCE,
  IC_TXFLR,
  IC_ENABLE_ABORT,
  ATOMIC_CLEAR,
  R_TX_ABRT,
  ABRT_USER_ABRT,
  ABRT_7B_ADDR_NOACK,
  TX_FLUSH_CNT_SHIFT,
  IC_CLR_TX_ABRT,
  IC_RXFLR,
} from '../../test-utils/i2c-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import {} from '../irq.js';
import { RP2040 } from '../rp2040.js';

// §4.3.10.4, IC_ENABLE ABORT: 현재 전송을 마친 뒤 STOP을 내고 TX FIFO를 비운다.
// 그다음 TX_ABRT를 세우고 ABORT 비트는 저절로 0이 된다.
describe('RPI2C: IC_ENABLE.ABORT', () => {
  // 주소·쓰기에 ACK하고 STOP을 기록하는 I2C0을 만든다
  function createMaster() {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const events: string[] = [];
    i2c.onStart = () => {
      events.push('start');
      i2c.completeStart();
    };
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = (value) => {
      events.push(`write ${value}`);
      i2c.completeWrite(true);
    };
    i2c.onStop = () => {
      events.push('stop');
      i2c.completeStop();
    };
    rp2040.writeUint32(IC_ENABLE, 1);
    return { rp2040, i2c, events };
  }

  it('STOP 없이 쓰기를 마쳐 버스를 잡은 상태에서 ABORT를 쓰면 STOP을 내고 유휴로 돌아간다', () => {
    const { rp2040, events } = createMaster();
    rp2040.writeUint32(IC_DATA_CMD, 0x55); // STOP 비트 없음
    expect(events).toEqual(['start', 'write 85']);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(events).toEqual(['start', 'write 85', 'stop']);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_TX_ABRT | R_STOP_DET)).toBe(
      R_TX_ABRT | R_STOP_DET,
    );
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
  });

  it('ABORT로 유휴가 된 뒤 다음 IC_DATA_CMD는 START부터 시작한다', () => {
    const { rp2040, events } = createMaster();
    rp2040.writeUint32(IC_DATA_CMD, 0x55);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    rp2040.readUint32(IC_CLR_INTR); // TX_ABRT를 지운다
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x66);
    expect(events).toEqual(['start', 'write 102']);
  });

  it('전송 중 ABORT는 현재 바이트를 마치고 STOP 뒤에 TX FIFO를 비우고 TX_ABRT를 세운다', () => {
    const { rp2040, i2c, events } = createMaster();
    i2c.onWriteByte = (value) => events.push(`write ${value}`); // 쓰기 완료는 테스트가 부른다
    // STOP을 낼 때는 아직 TX FIFO를 비우지 않고 TX_ABRT도 세우지 않는다
    i2c.onStop = () => {
      const raw = rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT;
      events.push(`stop raw=${raw} txflr=${rp2040.readUint32(IC_TXFLR)}`);
      i2c.completeStop();
    };
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    rp2040.writeUint32(IC_DATA_CMD, 0x33);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    // 아직 abort가 끝나지 않았다
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
    i2c.completeWrite(true);
    expect(events).toEqual(['start', 'write 17', 'stop raw=0 txflr=2']);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(2); // 0x22, 0x33을 비웠다
  });

  // §4.3.10.4.1 4단계의 M_TX_ABRT 대기가 끝나도록 Idle ABORT도 TX_ABRT를 세운다(가정)
  it('ENABLE=1이고 진행 중인 전송이 없으면 ABORT는 STOP 없이 TX_ABRT(ABRT_USER_ABRT)를 세우고 바로 0이 된다', () => {
    const { rp2040, events } = createMaster();
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_TX_ABRT | R_STOP_DET)).toBe(R_TX_ABRT);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    expect(events).toEqual([]);
  });

  it('전송 중 IC_ENABLE=0으로 끈 뒤 ABORT를 쓰면 ENABLE이 0이었으므로 무시한다', () => {
    const { rp2040, events } = createMaster();
    rp2040.writeUint32(IC_DATA_CMD, 0x55); // STOP 없이 버스를 잡는다
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(events).toEqual(['start', 'write 85']);
  });

  it('ABORT가 진행 중이면 소프트웨어가 ABORT를 지울 수 없다', () => {
    const { rp2040, i2c } = createMaster();
    i2c.onWriteByte = () => {}; // 쓰기 완료를 미룬다
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_ABORT);
    rp2040.writeUint32(IC_ENABLE | ATOMIC_CLEAR, IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_ABORT);
  });

  it('ABORT 대기 중 중재를 잃으면 ABORT가 끝나고 다음 전송은 START부터 시작한다', () => {
    const { rp2040, i2c, events } = createMaster();
    i2c.onWriteByte = (value) => events.push(`write ${value}`);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    i2c.arbitrationLost();
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    rp2040.readUint32(IC_CLR_INTR);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    expect(events).toEqual(['start', 'write 34']);
  });

  it('ENABLE이 이미 1이 아니면 ABORT 쓰기를 무시한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
  });

  it('ABORT 중 주소 NACK가 나면 두 abort 원인 비트가 모두 남는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => {}; // 주소 응답은 테스트가 부른다
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    i2c.completeConnect(false);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & (ABRT_USER_ABRT | ABRT_7B_ADDR_NOACK)).toBe(
      ABRT_USER_ABRT | ABRT_7B_ADDR_NOACK,
    );
    // NACK가 비운 1개를 STOP 뒤의 ABORT가 0으로 덮지 않는다
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(1);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
  });

  it('주소 NACK abort는 TX_FLUSH_CNT를 bit 31:23에 쓰고 원인 비트를 남긴다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.i2c[0].onStart = () => {}; // START를 멈춰 TX FIFO를 채운다
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    rp2040.i2c[0].completeStart(); // 기본 onConnect는 주소에 NACK한다
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_7B_ADDR_NOACK).toBe(ABRT_7B_ADDR_NOACK);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(2);
  });

  it('STOP을 비동기로 끝내면 completeStop 전까지 ABORT·ACTIVITY가 남고 TX FIFO 비우기·TX_ABRT·IRQ는 STOP 뒤에 일어난다', () => {
    const { rp2040, i2c, events } = createMaster();
    i2c.onStop = () => events.push('stop'); // STOP 완료는 테스트가 부른다
    rp2040.writeUint32(IC_INTR_MASK, R_TX_ABRT); // TX_ABRT만 IRQ 라인에 보이게 한다
    rp2040.writeUint32(IC_DATA_CMD, 0x55); // STOP 없이 버스를 잡는다
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(events).toEqual(['start', 'write 85', 'stop']);
    // STOP을 내는 중이다. 이때 넣은 명령은 START 없이 나가지 않고 STOP 뒤에 비워진다
    rp2040.writeUint32(IC_DATA_CMD, 0x66);
    expect(events).toEqual(['start', 'write 85', 'stop']);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(IC_STATUS_ACTIVITY);
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_TX_ABRT | R_STOP_DET)).toBe(0);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(1);
    expect(irqLineHigh(rp2040)).toBe(false);

    i2c.completeStop();
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_TX_ABRT | R_STOP_DET)).toBe(
      R_TX_ABRT | R_STOP_DET,
    );
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(true);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(1); // STOP 대기 중 넣은 0x66
    // 버스가 유휴가 되어 IC_CLR_ACTIVITY로 ACTIVITY를 지울 수 있다
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(0);
    rp2040.readUint32(IC_CLR_INTR);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x77);
    expect(events).toEqual(['start', 'write 119']);
  });

  it('쓰기 중 ABORT로 STOP을 낸 뒤 다음 IC_DATA_CMD는 START부터 시작한다', () => {
    const { rp2040, i2c, events } = createMaster();
    i2c.onWriteByte = (value) => events.push(`write ${value}`); // 쓰기 완료는 테스트가 부른다
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    i2c.completeWrite(true);
    expect(events).toEqual(['start', 'write 17', 'stop']);
    rp2040.readUint32(IC_CLR_INTR);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    expect(events).toEqual(['start', 'write 34']);
  });

  it('읽기 중 ABORT는 읽던 바이트를 받은 뒤 STOP을 내고 TX FIFO를 비우며 다음 명령은 START부터 시작한다', () => {
    const { rp2040, i2c, events } = createMaster();
    // 읽기 완료는 테스트가 부른다. ABORT 전에 정한 ACK 값은 데이터시트에 없어 단언하지 않는다
    i2c.onReadByte = () => events.push('read');
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
    i2c.completeRead(0x42);
    expect(events).toEqual(['start', 'read', 'stop']);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1);
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(0);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(1); // 두 번째 읽기 명령
    // 표 484: ABORT로 인한 TX abort도 RX FIFO를 비운다. 읽던 바이트 0x42도 지워진다.
    expect(rp2040.readUint32(IC_RXFLR)).toBe(0);
    rp2040.readUint32(IC_CLR_INTR);
    events.length = 0;
    rp2040.writeUint32(IC_DATA_CMD, 0x66);
    expect(events).toEqual(['start', 'write 102']);
  });

  // 표 484: TX_ABRT를 지우기 전에는 TX FIFO가 flushed 상태라 새 명령을 받지 않는다
  it('TX_ABRT가 서 있는 동안에는 새 명령을 받지 않아 다음 ABORT가 TX_FLUSH_CNT를 앞의 수로 남긴다', () => {
    const { rp2040, i2c, events } = createMaster();
    // 첫 전송: START를 멈춰 TX FIFO 16개를 채운 뒤 주소 NACK로 16개를 비운다(TX_FLUSH_CNT bit 27)
    i2c.onStart = () => {};
    i2c.onConnect = () => i2c.completeConnect(false);
    for (let i = 0; i < 16; i++) {
      rp2040.writeUint32(IC_DATA_CMD, i);
    }
    i2c.completeStart();
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    events.length = 0;
    // TX_ABRT를 지우지 않고 명령을 쓰면 버려진다
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(events).toEqual([]);
    // 유휴 상태 ABORT는 비울 항목이 없어 앞의 16을 남긴다
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & (ABRT_USER_ABRT | ABRT_7B_ADDR_NOACK)).toBe(
      ABRT_USER_ABRT | ABRT_7B_ADDR_NOACK,
    );
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(16);
  });
});

// 표 484 TX_ABRT Note: TX abort는 TX·RX FIFO를 비우고 IC_CLR_TX_ABRT를 읽을 때까지 그 상태를 유지한다.
// 표 503: IC_TX_ABRT_SOURCE는 IC_CLR_TX_ABRT·IC_CLR_INTR를 읽을 때 지워지고, TX_FLUSH_CNT는 비활성화 때 0이 된다.
describe('RPI2C: TX abort의 FIFO와 IC_TX_ABRT_SOURCE', () => {
  // 읽기에 0x42를 돌려주고, 주소 응답은 nack 값을 따르는 I2C0을 만든다
  function createDevice() {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    const device = { ack: true, writes: [] as number[] };
    i2c.onConnect = () => i2c.completeConnect(device.ack);
    i2c.onWriteByte = (value) => {
      device.writes.push(value);
      i2c.completeWrite(true);
    };
    i2c.onReadByte = () => i2c.completeRead(0x42);
    rp2040.writeUint32(IC_ENABLE, 1);
    return { rp2040, i2c, device };
  }

  it('TX abort는 RX FIFO도 비운다', () => {
    const { rp2040, device } = createDevice();
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(rp2040.readUint32(IC_RXFLR)).toBe(1);
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11); // 주소 NACK로 abort
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    expect(rp2040.readUint32(IC_RXFLR)).toBe(0);
  });

  it('TX_ABRT를 지우기 전에는 IC_DATA_CMD 쓰기가 TX FIFO에 들어가지 않고 IC_CLR_TX_ABRT 뒤에는 들어간다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    device.ack = true;
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_STOP);
    expect(device.writes).toEqual([]);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    rp2040.writeUint32(IC_DATA_CMD, 0x33 | CMD_STOP);
    expect(device.writes).toEqual([0x33]);
  });

  it('IC_CLR_INTR 읽기도 TX FIFO의 flushed 상태를 푼다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    device.ack = true;
    rp2040.readUint32(IC_CLR_INTR);
    rp2040.writeUint32(IC_DATA_CMD, 0x33 | CMD_STOP);
    expect(device.writes).toEqual([0x33]);
  });

  it('IC_ENABLE을 껐다 켜도 TX_ABRT를 지우기 전에는 IC_DATA_CMD 쓰기를 받지 않는다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    device.ack = true;
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x22 | CMD_STOP);
    expect(device.writes).toEqual([]);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
  });

  it('IC_ENABLE을 끄는 쓰기에 ABORT를 함께 쓰면 Idle ABORT를 무시한다', () => {
    const { rp2040 } = createDevice();
    rp2040.writeUint32(IC_ENABLE, IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(0);
  });

  it('IC_TX_ABRT_SOURCE를 직접 읽어도 값이 바뀌지 않고 IC_CLR_TX_ABRT 읽기가 지운다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_7B_ADDR_NOACK).toBe(ABRT_7B_ADDR_NOACK);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE)).toBe(source);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE)).toBe(0);
  });

  it('IC_ENABLE=0이면 TX_FLUSH_CNT가 0이 되고 원인 비트는 남는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.i2c[0].onStart = () => {}; // START를 멈춰 TX FIFO를 채운다
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    rp2040.i2c[0].completeStart(); // 기본 onConnect는 NACK한다
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) >>> TX_FLUSH_CNT_SHIFT).toBe(2);
    rp2040.writeUint32(IC_ENABLE, 0);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(0);
    expect(source & ABRT_7B_ADDR_NOACK).toBe(ABRT_7B_ADDR_NOACK);
  });

  it('TX_CMD_BLOCK으로 멈춘 TX FIFO가 있을 때 ABORT를 쓰면 FIFO를 비우고 비운 수를 TX_FLUSH_CNT에 쓴다', () => {
    const { rp2040, device } = createDevice();
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_TX_CMD_BLOCK);
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    rp2040.writeUint32(IC_DATA_CMD, 0x22);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_TX_CMD_BLOCK | IC_ENABLE_ABORT);
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(rp2040.readUint32(IC_ENABLE)).toBe(1 | IC_ENABLE_TX_CMD_BLOCK);
    const source = rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(source & ABRT_USER_ABRT).toBe(ABRT_USER_ABRT);
    expect(source >>> TX_FLUSH_CNT_SHIFT).toBe(2);
    expect(device.writes).toEqual([]);
  });

  // pico-sdk i2c_write_blocking_internal(): 주소 NACK 뒤 tx_abrt_source를 읽고 clr_tx_abrt를 읽은 다음 STOP_DET를 기다린다.
  // 다음 호출은 enable=0 → tar → enable=1 뒤 data_cmd를 쓴다.
  it('pico-sdk 쓰기 abort 처리 순서 뒤 다음 전송이 정상으로 나간다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11 | CMD_STOP);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(rp2040.readUint32(IC_TX_ABRT_SOURCE) & ABRT_7B_ADDR_NOACK).toBe(ABRT_7B_ADDR_NOACK);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_STOP_DET).toBe(R_STOP_DET);
    device.ack = true;
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_TAR, 0x42);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x33 | CMD_STOP);
    expect(device.writes).toEqual([0x33]);
  });

  // pico-sdk i2c_read_blocking_internal(): 폴링마다 tx_abrt_source를 읽고, raw TX_ABRT가 서면 clr_tx_abrt를 읽고 빠져나온다.
  // STOP_DET는 기다리지 않는다. 다음 호출은 enable=0 → tar → enable=1 뒤 읽기 명령을 쓴다.
  it('pico-sdk 읽기 abort 처리 순서 뒤 다음 읽기가 정상으로 값을 받는다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    rp2040.readUint32(IC_TX_ABRT_SOURCE);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_ABRT).toBe(R_TX_ABRT);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    device.ack = true;
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_TAR, 0x42);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(rp2040.readUint32(IC_RXFLR)).toBe(1);
    expect(rp2040.readUint32(IC_DATA_CMD)).toBe(0x42 | (1 << 11)); // 읽기의 첫 바이트는 FIRST_DATA_BYTE(비트 11)가 선다
  });

  // 표 492는 읽기값을 쓰지 않는다. pico-sdk 2.0 이전 i2c_read_blocking_internal()은
  // `abort = (bool) i2c->hw->clr_tx_abrt;` 루프로 abort를 감지했고, 실물에서 이 루프가 abort로 끝났다
  // (pico-sdk 이슈 2025). 그래서 읽기 전 TX_ABRT 상태를 돌려준다고 본다(해석).
  it('IC_CLR_TX_ABRT 읽기값은 읽기 전 TX_ABRT 상태다', () => {
    const { rp2040, device } = createDevice();
    expect(rp2040.readUint32(IC_CLR_TX_ABRT)).toBe(0);
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(rp2040.readUint32(IC_CLR_TX_ABRT)).toBe(1);
    expect(rp2040.readUint32(IC_CLR_TX_ABRT)).toBe(0);
  });

  // flushed 상태의 TX FIFO는 차지 않으므로 TX_OVER(가득 찬 FIFO에 쓰기, 표 484) 조건이 생기지 않는다(해석)
  it('TX_ABRT가 서 있는 동안 TX FIFO 깊이보다 많이 써도 TX_OVER가 서지 않는다', () => {
    const { rp2040, device } = createDevice();
    device.ack = false;
    rp2040.writeUint32(IC_DATA_CMD, 0x11);
    for (let i = 0; i < 17; i++) {
      rp2040.writeUint32(IC_DATA_CMD, i);
    }
    expect(rp2040.readUint32(IC_TXFLR)).toBe(0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_OVER).toBe(0);
  });

  it('Idle ABORT는 M_TX_ABRT만 켠 마스크에서 IRQ 라인을 올린다', () => {
    const { rp2040 } = createDevice();
    rp2040.writeUint32(IC_INTR_MASK, R_TX_ABRT);
    expect(irqLineHigh(rp2040)).toBe(false);
    rp2040.writeUint32(IC_ENABLE, 1 | IC_ENABLE_ABORT);
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.readUint32(IC_CLR_TX_ABRT);
    expect(irqLineHigh(rp2040)).toBe(false);
  });
});
