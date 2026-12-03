// I2C 인터럽트 마스크와 raw 인터럽트를 RP2040 버스로 확인한다.
// 근거: 데이터시트 표 483(IC_INTR_MASK, 리셋값 0x8ff), 표 484(IC_RAW_INTR_STAT).
import { describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { IRQ } from '../irq.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

const I2C0_BASE = 0x40044000;
const IC_INTR_STAT = I2C0_BASE + 0x2c;
const IC_INTR_MASK = I2C0_BASE + 0x30;
const IC_RAW_INTR_STAT = I2C0_BASE + 0x34;
const IC_DATA_CMD = I2C0_BASE + 0x10;
// M_GEN_CALL(11)과 M_RX_DONE..M_RX_UNDER(7..0)가 켜져 있다
const INTR_MASK_RESET = 0x8ff;
const R_RX_UNDER = 1 << 0;
const NVIC_ISPR = 0xe000e200;
const NVIC_ICPR = 0xe000e280;
const IC_ENABLE = I2C0_BASE + 0x6c;
const R_STOP_DET = 1 << 9;
const I2C0_IRQ = IRQ.I2C0;

describe('RPI2C: IC_INTR_MASK 리셋값', () => {
  it('생성 직후와 reset() 뒤 IC_INTR_MASK는 0x8ff다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(INTR_MASK_RESET);
    rp2040.writeUint32(IC_INTR_MASK, 0);
    rp2040.reset();
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(INTR_MASK_RESET);
  });

  it('마스크를 쓰지 않아도 RX_UNDER가 IC_INTR_STAT에 보이고 I2C0_IRQ가 pending이 된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.readUint32(IC_DATA_CMD); // 빈 RX FIFO 읽기는 R_RX_UNDER를 세운다
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_UNDER).toBe(R_RX_UNDER);
    expect(rp2040.readUint32(IC_INTR_STAT) & R_RX_UNDER).toBe(R_RX_UNDER);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << I2C0_IRQ)).toBe(1 << I2C0_IRQ);
  });

  it('IC_INTR_MASK 쓰기는 마스크를 바꾸고 0을 쓰면 IC_INTR_STAT과 IRQ 라인이 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.readUint32(IC_DATA_CMD); // R_RX_UNDER
    rp2040.writeUint32(IC_INTR_MASK, 0);
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(0);
    expect(rp2040.readUint32(IC_INTR_STAT)).toBe(0);
    // NVIC pending은 래치라 ICPR로 지운 뒤 다시 pending이 되지 않으면 라인이 low다
    rp2040.writeUint32(NVIC_ICPR, 1 << I2C0_IRQ);
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << I2C0_IRQ)).toBe(0);
    rp2040.writeUint32(IC_INTR_MASK, 0xffffffff);
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(0x1fff);
  });

  it('리셋값으로 마스크된 STOP_DET는 raw에만 나타나고 IC_INTR_STAT에는 나타나지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = () => i2c.completeWrite(true);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x200); // STOP을 붙인 1바이트 쓰기
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_STOP_DET).toBe(R_STOP_DET);
    expect(rp2040.readUint32(IC_INTR_STAT) & R_STOP_DET).toBe(0);
  });
});

const IC_CON = I2C0_BASE + 0x00;
const IC_RX_TL = I2C0_BASE + 0x38;
const IC_TX_TL = I2C0_BASE + 0x3c;
const R_TX_EMPTY = 1 << 4;
const R_RX_FULL = 1 << 2;
const R_START_DET = 1 << 10;
const R_RX_OVER = 1 << 1;
const R_TX_OVER = 1 << 3;
const R_ACTIVITY = 1 << 8;
const R_GEN_CALL = 1 << 11;
const CMD_READ = 1 << 8;
const CMD_STOP = 1 << 9;
const TX_EMPTY_CTRL = 1 << 8;

/** 주소에 ACK하고 읽기마다 0x42를 돌려주는 I2C0을 만든다. */
function createReader() {
  const rp2040 = new RP2040(new MockClock());
  const i2c = rp2040.i2c[0];
  i2c.onConnect = () => i2c.completeConnect(true);
  i2c.onReadByte = () => i2c.completeRead(0x42);
  return rp2040;
}

/** NVIC pending은 래치다. ICPR로 지운 뒤에도 pending이면 I2C0_IRQ 라인이 high다. */
function irqLineHigh(rp2040: RP2040) {
  rp2040.writeUint32(NVIC_ICPR, 1 << I2C0_IRQ);
  return (rp2040.readUint32(NVIC_ISPR) & (1 << I2C0_IRQ)) !== 0;
}

// TX_EMPTY와 RX_FULL은 FIFO 수준을 따르는 레벨 신호다. IC_ENABLE=0은 상태 비트를 지운다(표 484).
// IRQ 라인 단언은 마스크를 한 비트로 좁혀 다른 레벨 비트가 라인을 붙잡지 않게 한다.
describe('RPI2C: IC_RAW_INTR_STAT 자동 갱신', () => {
  it('IC_ENABLE=1이면 빈 TX FIFO로 TX_EMPTY가 서고 IC_ENABLE=0이면 내려가 IRQ 라인도 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.writeUint32(IC_ENABLE, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('RX_FULL은 RX FIFO 수준이 IC_RX_TL보다 큰 동안 유지되고 IC_RX_TL 이하가 되면 꺼져 IRQ 라인도 따른다', () => {
    const rp2040 = createReader();
    rp2040.writeUint32(IC_INTR_MASK, R_RX_FULL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    // IC_RX_TL 0: 두 바이트 중 하나를 읽어도 수준 1이 0보다 커서 RX_FULL이 남는다
    rp2040.readUint32(IC_DATA_CMD);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_FULL).toBe(R_RX_FULL);
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.readUint32(IC_DATA_CMD);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_FULL).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('IC_RX_TL을 올리면 수준이 임계값 이하가 되어 RX_FULL과 IRQ 라인이 내려간다', () => {
    const rp2040 = createReader();
    rp2040.writeUint32(IC_INTR_MASK, R_RX_FULL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.writeUint32(IC_RX_TL, 1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_FULL).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('TX FIFO 수준이 IC_TX_TL을 넘으면 TX_EMPTY가 꺼지고 IC_TX_TL을 올리면 다시 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onStart = () => {}; // START를 끝내지 않아 TX FIFO가 남는다
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
    rp2040.writeUint32(IC_TX_TL, 1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
    // 전송 중이라 명령을 꺼내지 않는다. 쓰기만으로 수준 2가 IC_TX_TL 1을 넘는다.
    rp2040.writeUint32(IC_DATA_CMD, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('TX_EMPTY_CTRL이 꺼져 있으면 전송이 끝나기 전에도 명령을 꺼내 TX FIFO가 비면 TX_EMPTY와 IRQ 라인이 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = () => {}; // 쓰기 전송을 끝내지 않는다
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x55);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
  });

  it('TX_EMPTY_CTRL이 켜져 있으면 꺼낸 명령의 전송이 끝나야 TX_EMPTY가 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = () => {}; // 쓰기 전송을 끝내지 않는다
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | TX_EMPTY_CTRL);
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x55);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
    i2c.completeWrite(true);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
  });

  it('TX_EMPTY_CTRL이 켜져 있으면 읽기 명령도 바이트를 받아야 TX_EMPTY와 IRQ 라인이 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onReadByte = () => {}; // 읽기 전송을 끝내지 않는다
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | TX_EMPTY_CTRL);
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    expect(irqLineHigh(rp2040)).toBe(false);
    i2c.completeRead(0x42);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
  });

  it('TX_EMPTY_CTRL이 켜져 있으면 TX FIFO 수준이 IC_TX_TL 이하여도 전송을 시작하면 TX_EMPTY와 IRQ 라인이 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onStart = () => {}; // START를 끝내지 않는다
    rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | TX_EMPTY_CTRL);
    rp2040.writeUint32(IC_TX_TL, 1);
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(irqLineHigh(rp2040)).toBe(true);
    // 수준 1은 IC_TX_TL 1 이하다. 전송 중이라 TX_EMPTY가 내려간다.
    rp2040.writeUint32(IC_DATA_CMD, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('STOP을 끝내기 전에도 마지막 읽기 바이트로 RX_FULL과 IRQ 라인이 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onReadByte = () => {}; // 장치가 나중에 바이트를 돌려준다
    i2c.onStop = () => {}; // STOP을 끝내지 않는다
    rp2040.writeUint32(IC_INTR_MASK, R_RX_FULL);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    expect(irqLineHigh(rp2040)).toBe(false);
    i2c.completeRead(0x42);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RX_FULL).toBe(R_RX_FULL);
    expect(irqLineHigh(rp2040)).toBe(true);
  });

  // pico-sdk i2c_init()은 TX_EMPTY_CTRL을 켜고, 장치가 없으면 주소 NACK가 난다
  it.each([
    ['꺼져', 0],
    ['켜져', TX_EMPTY_CTRL],
  ])(
    'TX_EMPTY_CTRL이 %s 있을 때 주소 NACK로 TX FIFO가 비면 TX_EMPTY가 서고 IRQ 라인도 오른다',
    (_, ctrl) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(IC_CON, rp2040.readUint32(IC_CON) | ctrl);
      rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
      rp2040.writeUint32(IC_ENABLE, 1);
      rp2040.writeUint32(IC_DATA_CMD, 0); // 기본 onConnect는 주소에 NACK한다
      expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
      expect(irqLineHigh(rp2040)).toBe(true);
    },
  );

  // TX_ABRT가 서 있으면 TX FIFO가 새 명령을 받지 않는다(표 484). 그래서 TX_ABRT가 없는 상태에서 abort를 낸다.
  it('abort가 TX FIFO를 비우면 STOP을 끝내기 전에도 TX_EMPTY와 IRQ 라인이 선다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1);
    i2c.onStart = () => {}; // START를 끝내지 않아 TX FIFO가 남는다
    i2c.onStop = () => {}; // abort 뒤 STOP을 끝내지 않는다
    rp2040.writeUint32(IC_DATA_CMD, 0);
    rp2040.writeUint32(IC_DATA_CMD, 0);
    expect(irqLineHigh(rp2040)).toBe(false);
    i2c.completeStart(); // 기본 onConnect가 NACK한다
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_TX_EMPTY).toBe(R_TX_EMPTY);
    expect(irqLineHigh(rp2040)).toBe(true);
  });

  it('IC_ENABLE=0은 TX_OVER·RX_OVER·ACTIVITY·GEN_CALL을 지우고 IRQ 라인을 내린다', () => {
    const rp2040 = createReader();
    const i2c = rp2040.i2c[0];
    rp2040.writeUint32(IC_ENABLE, 1);
    // RX FIFO 16칸을 넘겨 17번째 바이트에서 RX_OVER. STOP으로 버스를 유휴로 돌린다.
    for (let i = 0; i < 16; i++) rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ | CMD_STOP);
    // START를 끝내지 않아 TX FIFO 16칸을 채우고 17번째 쓰기에서 TX_OVER
    i2c.onStart = () => {};
    for (let i = 0; i < 17; i++) rp2040.writeUint32(IC_DATA_CMD, 0);
    // ACTIVITY는 위 START로 섰다. 에뮬레이터는 GEN_CALL을 세우지 않아 지우는 동작만 보려고 직접 세운다.
    i2c.interrupts.set(R_GEN_CALL);
    const cleared = R_TX_OVER | R_RX_OVER | R_ACTIVITY | R_GEN_CALL;
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & cleared).toBe(cleared);
    rp2040.writeUint32(IC_ENABLE, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & cleared).toBe(0);
    // 리셋 마스크 0x8ff는 START_DET를 가린다. 남은 비트가 라인을 붙잡지 않는다.
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('IC_ENABLE=0은 RX_FULL과 RX_UNDER를 지우고 START_DET는 남기며 IRQ 라인을 내린다', () => {
    const rp2040 = createReader();
    rp2040.writeUint32(IC_INTR_MASK, R_RX_FULL | R_RX_UNDER);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ);
    rp2040.readUint32(IC_DATA_CMD);
    rp2040.readUint32(IC_DATA_CMD); // 빈 FIFO 읽기로 RX_UNDER
    rp2040.writeUint32(IC_DATA_CMD, CMD_READ); // RX_FULL
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_RX_FULL | R_RX_UNDER)).toBe(
      R_RX_FULL | R_RX_UNDER,
    );
    rp2040.writeUint32(IC_ENABLE, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & (R_RX_FULL | R_RX_UNDER)).toBe(0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_START_DET).toBe(R_START_DET);
    expect(irqLineHigh(rp2040)).toBe(false);
  });
});

const IC_CLR_INTR = I2C0_BASE + 0x40;
const IC_CLR_ACTIVITY = I2C0_BASE + 0x5c;
const IC_STATUS = I2C0_BASE + 0x70;
const IC_STATUS_ACTIVITY = 1 << 0;
const IC_CON_RESET = 0x65; // 표 474 리셋값
const IC_CON_10BITADDR_MASTER = 1 << 4;
const IC_ENABLE_TX_CMD_BLOCK = 1 << 2;

// 표 474: IC_CON은 IC_ENABLE[0]=0일 때만 쓸 수 있고 다른 때 쓰기는 효과가 없다.
describe('RPI2C: IC_CON 쓰기 보호', () => {
  it('IC_ENABLE=1이면 IC_CON 쓰기를 무시하고 IC_ENABLE=0이면 반영한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_CON, IC_CON_RESET | IC_CON_10BITADDR_MASTER);
    expect(rp2040.readUint32(IC_CON)).toBe(IC_CON_RESET);
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_CON, IC_CON_RESET | IC_CON_10BITADDR_MASTER);
    expect(rp2040.readUint32(IC_CON)).toBe(IC_CON_RESET | IC_CON_10BITADDR_MASTER);
  });

  it('IC_ENABLE에 TX_CMD_BLOCK만 켜져 있으면 IC_CON 쓰기를 반영한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, IC_ENABLE_TX_CMD_BLOCK);
    rp2040.writeUint32(IC_CON, IC_CON_RESET | IC_CON_10BITADDR_MASTER);
    expect(rp2040.readUint32(IC_CON)).toBe(IC_CON_RESET | IC_CON_10BITADDR_MASTER);
  });

  it('IC_CON은 bit 9:0만 저장한다', () => {
    const rp2040 = new RP2040(new MockClock());
    // bit 10은 RO(리셋값 0), bit 31:11은 Reserved다. SPEED는 2(Fast)로 두어 속도 보정과 분리한다.
    rp2040.writeUint32(IC_CON, 0xfffffffd);
    expect(rp2040.readUint32(IC_CON)).toBe(0x3fd);
  });
});

// 표 484 ACTIVITY: 버스 활동을 잡아 지울 때까지 유지한다. 유휴가 되어도 남는다.
// 표 494 IC_CLR_ACTIVITY: 아직 버스에서 활동 중이면 ACTIVITY를 지우지 않는다.
describe('RPI2C: raw ACTIVITY', () => {
  // START를 끝내지 않아 버스가 활동 중인 채로 남는 I2C0을 만든다
  function createActiveBus() {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onStart = () => {};
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0);
    return { rp2040, i2c };
  }

  it('전송을 시작하면 ACTIVITY가 서고 리셋하면 0이 된다', () => {
    const { rp2040 } = createActiveBus();
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
    rp2040.reset();
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(0);
  });

  it.each([
    ['IC_CLR_ACTIVITY', IC_CLR_ACTIVITY],
    ['IC_CLR_INTR', IC_CLR_INTR],
  ])('%s 읽기는 버스가 활동 중이면 ACTIVITY를 지우지 않고 유휴가 된 뒤에 지운다', (_, clr) => {
    const { rp2040, i2c } = createActiveBus();
    rp2040.readUint32(clr);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
    // 주소 NACK로 STOP까지 끝나 유휴가 된다. ACTIVITY는 남는다.
    i2c.completeStart();
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
    rp2040.readUint32(clr);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(0);
  });

  it('IC_CLR_ACTIVITY 읽기 값은 읽기 전 ACTIVITY 상태다', () => {
    const { rp2040, i2c } = createActiveBus();
    expect(rp2040.readUint32(IC_CLR_ACTIVITY)).toBe(1);
    i2c.completeStart();
    expect(rp2040.readUint32(IC_CLR_ACTIVITY)).toBe(1);
    expect(rp2040.readUint32(IC_CLR_ACTIVITY)).toBe(0);
  });

  it('STOP 없이 쓰기를 마쳐 TX FIFO가 비어도 버스를 잡고 있으면 IC_CLR_ACTIVITY가 ACTIVITY를 지우지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = () => i2c.completeWrite(true);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x55); // STOP 비트 없음
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
  });

  it('STOP 완료를 기다리는 동안 IC_CLR_ACTIVITY는 ACTIVITY를 지우지 않고 STOP이 끝난 뒤에 지운다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    i2c.onWriteByte = () => i2c.completeWrite(true);
    i2c.onStop = () => {};
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0x55 | CMD_STOP);
    // STOP 조건을 내는 중이라 IC_STATUS.ACTIVITY도 1이다
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(IC_STATUS_ACTIVITY);
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(R_ACTIVITY);
    i2c.completeStop();
    expect(rp2040.readUint32(IC_STATUS) & IC_STATUS_ACTIVITY).toBe(0);
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(0);
  });

  it('M_ACTIVITY를 켜면 START 직후 IRQ 라인이 서고 유휴가 된 뒤 IC_CLR_ACTIVITY 읽기로 내려간다', () => {
    const rp2040 = new RP2040(new MockClock());
    const i2c = rp2040.i2c[0];
    // START 완료 콜백을 미뤄 START 시점의 IRQ 갱신만 본다
    i2c.onStart = () => {};
    rp2040.writeUint32(IC_INTR_MASK, R_ACTIVITY);
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.writeUint32(IC_DATA_CMD, 0);
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(irqLineHigh(rp2040)).toBe(true);
    // 주소 NACK로 STOP까지 끝나 유휴가 된다
    i2c.completeStart();
    expect(irqLineHigh(rp2040)).toBe(true);
    rp2040.readUint32(IC_CLR_ACTIVITY);
    expect(rp2040.readUint32(IC_INTR_STAT) & R_ACTIVITY).toBe(0);
    expect(irqLineHigh(rp2040)).toBe(false);
  });

  it('IC_ENABLE=0은 버스 활동으로 선 ACTIVITY를 지운다', () => {
    const { rp2040 } = createActiveBus();
    rp2040.writeUint32(IC_ENABLE, 0);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_ACTIVITY).toBe(0);
  });
});

const IC_TAR = I2C0_BASE + 0x04;
const IC_SAR = I2C0_BASE + 0x08;
const IC_SS_SCL_HCNT = I2C0_BASE + 0x14;
const IC_SS_SCL_LCNT = I2C0_BASE + 0x18;
const IC_FS_SCL_HCNT = I2C0_BASE + 0x1c;
const IC_FS_SCL_LCNT = I2C0_BASE + 0x20;
const IC_FS_SPKLEN = I2C0_BASE + 0xa0;
const SPEED_SHIFT = 1;
const SPEED_MASK = 0x3 << SPEED_SHIFT;

// 표 475·476·478~481·511: IC_ENABLE[0]=0일 때만 쓸 수 있다.
// IC_TAR는 표 475 설명과 §4.3.6.3 Note를 따른다. 켜진 동안 쓰기를 무시하는 것은 가정이다.
describe('RPI2C: 설정 레지스터 쓰기 보호', () => {
  it.each([
    { name: 'IC_TAR', address: IC_TAR, reset: 0x55 },
    { name: 'IC_SAR', address: IC_SAR, reset: 0x55 },
    { name: 'IC_SS_SCL_HCNT', address: IC_SS_SCL_HCNT, reset: 0x28 },
    { name: 'IC_SS_SCL_LCNT', address: IC_SS_SCL_LCNT, reset: 0x2f },
    { name: 'IC_FS_SCL_HCNT', address: IC_FS_SCL_HCNT, reset: 0x06 },
    { name: 'IC_FS_SCL_LCNT', address: IC_FS_SCL_LCNT, reset: 0x0d },
    { name: 'IC_FS_SPKLEN', address: IC_FS_SPKLEN, reset: 0x07 },
  ])(
    '$name 레지스터는 IC_ENABLE=1이면 쓰기를 무시하고 IC_ENABLE=0이면 반영한다',
    ({ address, reset }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(IC_ENABLE, 1);
      rp2040.writeUint32(address, 0x21);
      expect(rp2040.readUint32(address)).toBe(reset);
      // TX_CMD_BLOCK만 켜져 있으면 IC_ENABLE[0]=0이라 쓸 수 있다
      rp2040.writeUint32(IC_ENABLE, IC_ENABLE_TX_CMD_BLOCK);
      rp2040.writeUint32(address, 0x21);
      expect(rp2040.readUint32(address)).toBe(0x21);
    },
  );

  // 무시한 쓰기를 보관했다가 끌 때 반영하거나, 다른 레지스터·인터럽트 상태를 건드리면 안 된다
  it.each([
    { name: 'IC_CON', address: IC_CON, reset: IC_CON_RESET },
    { name: 'IC_TAR', address: IC_TAR, reset: 0x55 },
    { name: 'IC_SAR', address: IC_SAR, reset: 0x55 },
    { name: 'IC_SS_SCL_HCNT', address: IC_SS_SCL_HCNT, reset: 0x28 },
    { name: 'IC_SS_SCL_LCNT', address: IC_SS_SCL_LCNT, reset: 0x2f },
    { name: 'IC_FS_SCL_HCNT', address: IC_FS_SCL_HCNT, reset: 0x06 },
    { name: 'IC_FS_SCL_LCNT', address: IC_FS_SCL_LCNT, reset: 0x0d },
    { name: 'IC_FS_SPKLEN', address: IC_FS_SPKLEN, reset: 0x07 },
  ])(
    '$name 레지스터에 IC_ENABLE=1일 때 쓴 값은 다른 상태를 바꾸지 않고 IC_ENABLE=0으로 꺼도 반영되지 않는다',
    ({ address, reset }) => {
      const rp2040 = new RP2040(new MockClock());
      const watched = [
        IC_CON,
        IC_TAR,
        IC_SAR,
        IC_SS_SCL_HCNT,
        IC_SS_SCL_LCNT,
        IC_FS_SCL_HCNT,
        IC_FS_SCL_LCNT,
        IC_FS_SPKLEN,
        IC_RAW_INTR_STAT,
        IC_STATUS,
        IC_ENABLE,
      ];
      rp2040.writeUint32(IC_ENABLE, 1);
      const before = watched.map((a) => rp2040.readUint32(a));
      rp2040.writeUint32(address, 0x21);
      expect(watched.map((a) => rp2040.readUint32(a))).toEqual(before);
      rp2040.writeUint32(IC_ENABLE, 0);
      expect(rp2040.readUint32(address)).toBe(reset);
    },
  );
});

// 표 478~481, 511: 최솟값보다 작은 값을 쓰면 하드웨어가 최솟값으로 바꾼다
describe('RPI2C: 설정 레지스터 최솟값과 비트 폭', () => {
  it.each([
    { name: 'IC_SS_SCL_HCNT', address: IC_SS_SCL_HCNT, min: 6, bits: 0xffff },
    { name: 'IC_SS_SCL_LCNT', address: IC_SS_SCL_LCNT, min: 8, bits: 0xffff },
    { name: 'IC_FS_SCL_HCNT', address: IC_FS_SCL_HCNT, min: 6, bits: 0xffff },
    { name: 'IC_FS_SCL_LCNT', address: IC_FS_SCL_LCNT, min: 8, bits: 0xffff },
    { name: 'IC_FS_SPKLEN', address: IC_FS_SPKLEN, min: 1, bits: 0xff },
  ])(
    '$name 레지스터는 최솟값 미만을 최솟값으로 저장하고 정의된 비트만 저장한다',
    ({ address, min, bits }) => {
      const rp2040 = new RP2040(new MockClock());
      rp2040.writeUint32(address, 0);
      expect(rp2040.readUint32(address)).toBe(min);
      rp2040.writeUint32(address, min - 1);
      expect(rp2040.readUint32(address)).toBe(min);
      rp2040.writeUint32(address, min);
      expect(rp2040.readUint32(address)).toBe(min);
      rp2040.writeUint32(address, min + 1);
      expect(rp2040.readUint32(address)).toBe(min + 1);
      rp2040.writeUint32(address, 0xffffffff);
      expect(rp2040.readUint32(address)).toBe(bits);
      // 필드 밖 비트를 먼저 버리고 최솟값을 적용한다
      rp2040.writeUint32(address, bits + 1);
      expect(rp2040.readUint32(address)).toBe(min);
    },
  );

  it('IC_FS_SPKLEN은 홀수 값도 저장한다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_FS_SPKLEN, 11);
    expect(rp2040.readUint32(IC_FS_SPKLEN)).toBe(11);
  });

  // pico-sdk i2c_init()·i2c_set_baudrate() 순서. 125 MHz, 400 kHz면 period 313, lcnt 187, hcnt 126, spklen 11이다.
  it('pico-sdk i2c_set_baudrate 순서로 쓴 FS 타이밍 값이 그대로 저장된다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 0);
    rp2040.writeUint32(IC_CON, 0x165); // FAST, MASTER, SLAVE_DISABLE, RESTART_EN, TX_EMPTY_CTRL
    rp2040.writeUint32(IC_FS_SCL_HCNT, 126);
    rp2040.writeUint32(IC_FS_SCL_LCNT, 187);
    rp2040.writeUint32(IC_FS_SPKLEN, 11);
    rp2040.writeUint32(IC_ENABLE, 1);
    expect(rp2040.readUint32(IC_CON)).toBe(0x165);
    expect(rp2040.readUint32(IC_FS_SCL_HCNT)).toBe(126);
    expect(rp2040.readUint32(IC_FS_SCL_LCNT)).toBe(187);
    expect(rp2040.readUint32(IC_FS_SPKLEN)).toBe(11);
  });
});

// 표 474 SPEED: 1~IC_MAX_SPEED_MODE 밖의 값은 IC_MAX_SPEED_MODE가 된다. 표 513: MAX_SPEED_MODE는 FAST(2)다.
describe('RPI2C: IC_CON.SPEED 보정', () => {
  it.each([
    { speed: 0, expected: 2 },
    { speed: 1, expected: 1 },
    { speed: 2, expected: 2 },
    { speed: 3, expected: 2 },
  ])('SPEED 값 $speed 쓰기는 $expected 값으로 저장한다', ({ speed, expected }) => {
    const rp2040 = new RP2040(new MockClock());
    const base = rp2040.readUint32(IC_CON) & ~SPEED_MASK;
    rp2040.writeUint32(IC_CON, base | (speed << SPEED_SHIFT));
    expect((rp2040.readUint32(IC_CON) & SPEED_MASK) >> SPEED_SHIFT).toBe(expected);
    expect(rp2040.i2c[0].speed).toBe(expected);
  });
});

const IC_TX_ABRT_SOURCE = I2C0_BASE + 0x80;
const IC_TXFLR = I2C0_BASE + 0x74;
const IC_ENABLE_ABORT = 1 << 1;
const ATOMIC_CLEAR = 0x3000; // 원자적 비트 지우기 별칭(§2.1.2)
const R_TX_ABRT = 1 << 6;
const ABRT_USER_ABRT = 1 << 16;
const ABRT_7B_ADDR_NOACK = 1 << 0;
const TX_FLUSH_CNT_SHIFT = 23;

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

const IC_SDA_HOLD = I2C0_BASE + 0x7c;
const IC_SLV_DATA_NACK_ONLY = I2C0_BASE + 0x84;
const IC_SDA_SETUP = I2C0_BASE + 0x94;

// 표 502·504·508: 리셋값, 쓰기 비트, IC_ENABLE[0]=0일 때만 쓰기
describe('RPI2C: IC_SDA_HOLD·IC_SDA_SETUP·IC_SLV_DATA_NACK_ONLY', () => {
  it.each([
    {
      name: 'IC_SDA_HOLD',
      address: IC_SDA_HOLD,
      reset: 0x00000001,
      bits: 0x00ffffff,
      value: 0x00030026,
    },
    { name: 'IC_SDA_SETUP', address: IC_SDA_SETUP, reset: 0x64, bits: 0xff, value: 0x0b },
    {
      name: 'IC_SLV_DATA_NACK_ONLY',
      address: IC_SLV_DATA_NACK_ONLY,
      reset: 0,
      bits: 0x1,
      value: 1,
    },
  ])(
    '$name 레지스터는 리셋값을 갖고 꺼져 있을 때 정의된 비트만 저장하며 켜져 있으면 쓰기를 무시한다',
    ({ address, reset, bits, value }) => {
      const rp2040 = new RP2040(new MockClock());
      const warn = vi.spyOn(rp2040.logger, 'warn');
      expect(rp2040.readUint32(address)).toBe(reset);
      rp2040.writeUint32(address, value);
      expect(rp2040.readUint32(address)).toBe(value);
      rp2040.writeUint32(address, 0xffffffff);
      expect(rp2040.readUint32(address)).toBe(bits);
      rp2040.writeUint32(address, value);
      rp2040.writeUint32(IC_ENABLE, 1);
      rp2040.writeUint32(address, reset);
      expect(rp2040.readUint32(address)).toBe(value);
      expect(warn).not.toHaveBeenCalled();
      rp2040.reset();
      expect(rp2040.readUint32(address)).toBe(reset);
    },
  );

  // 표 508은 SDA_SETUP 최솟값 2를, 표 502 설명은 TX_HOLD 최소 hold time을 "must be"로만 쓴다.
  // HCNT·LCNT·SPKLEN(표 478~481, 511)과 달리 하드웨어 보정 문구가 없어 쓴 값을 그대로 돌려준다고 해석한다.
  it('IC_SDA_SETUP 최솟값 2 미만과 IC_SDA_TX_HOLD 0은 보정하지 않고 쓴 값 그대로 저장한다', () => {
    const rp2040 = new RP2040(new MockClock());
    for (const value of [0, 1, 2]) {
      rp2040.writeUint32(IC_SDA_SETUP, value);
      expect(rp2040.readUint32(IC_SDA_SETUP)).toBe(value);
    }
    rp2040.writeUint32(IC_SDA_HOLD, 0x00050000);
    expect(rp2040.readUint32(IC_SDA_HOLD)).toBe(0x00050000);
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

// pico-sdk i2c_set_baudrate()는 hw_write_masked로 IC_SDA_HOLD의 TX_HOLD(bit 15:0)만 바꾼다
describe('RPI2C: IC_SDA_HOLD 원자적 별칭 쓰기', () => {
  it('XOR 별칭으로 TX_HOLD만 바꾸면 RX_HOLD(bit 23:16)가 남는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_SDA_HOLD, 0x00030001);
    const current = rp2040.readUint32(IC_SDA_HOLD);
    rp2040.writeUint32(IC_SDA_HOLD | 0x1000, (current ^ 38) & 0xffff);
    expect(rp2040.readUint32(IC_SDA_HOLD)).toBe(0x00030026);
  });
});

const IC_CLR_TX_ABRT = I2C0_BASE + 0x54;
const IC_RXFLR = I2C0_BASE + 0x78;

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

const CMD_RESTART = 1 << 10;
const IC_STATUS_TFNF = 1 << 1;
const IC_STATUS_TFE = 1 << 2;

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

const IC_TAR_SPECIAL = 1 << 11;
const IC_TAR_GC_OR_START = 1 << 10;
const ABRT_GCALL_NOACK = 1 << 4;
const ABRT_GCALL_READ = 1 << 5;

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

describe('RPI2C: IC_DMA_CR·IC_DMA_TDLR·IC_DMA_RDLR와 DMA 요청(DREQ)', () => {
  const IC_DMA_CR = I2C0_BASE + 0x88;
  const IC_DMA_TDLR = I2C0_BASE + 0x8c;
  const IC_DMA_RDLR = I2C0_BASE + 0x90;
  const RDMAE = 1 << 0;
  const TDMAE = 1 << 1;
  const TX_CMD_BLOCK = 1 << 2;
  const CMD_READ_STOP = (1 << 8) | (1 << 9);
  const txDreq = (rp2040: RP2040) => rp2040.dreq.isHigh(DREQChannel.DREQ_I2C0_TX);
  const rxDreq = (rp2040: RP2040) => rp2040.dreq.isHigh(DREQChannel.DREQ_I2C0_RX);

  // RX FIFO에 바이트를 채운다. 대상은 항상 ACK하고 읽기 값은 0xff다.
  function readBytes(rp2040: RP2040, count: number) {
    const i2c = rp2040.i2c[0];
    i2c.onConnect = () => i2c.completeConnect(true);
    rp2040.writeUint32(IC_ENABLE, 1);
    for (let i = 0; i < count; i++) {
      rp2040.writeUint32(IC_DATA_CMD, CMD_READ_STOP);
    }
  }

  // 데이터시트 §4.3.17 IC_DMA_CR: 리셋값 0, TDMAE(bit 1)·RDMAE(bit 0). IC_DMA_TDLR·IC_DMA_RDLR: 리셋값 0, 4비트
  it('리셋값은 0이고 쓴 값은 각 필드 폭으로 읽힌다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(rp2040.readUint32(IC_DMA_CR)).toBe(0);
    expect(rp2040.readUint32(IC_DMA_TDLR)).toBe(0);
    expect(rp2040.readUint32(IC_DMA_RDLR)).toBe(0);
    rp2040.writeUint32(IC_DMA_CR, 0xff);
    rp2040.writeUint32(IC_DMA_TDLR, 0xff);
    rp2040.writeUint32(IC_DMA_RDLR, 0xff);
    expect(rp2040.readUint32(IC_DMA_CR)).toBe(0b11);
    expect(rp2040.readUint32(IC_DMA_TDLR)).toBe(0xf);
    expect(rp2040.readUint32(IC_DMA_RDLR)).toBe(0xf);
    rp2040.reset();
    expect(rp2040.readUint32(IC_DMA_CR)).toBe(0);
    expect(rp2040.readUint32(IC_DMA_TDLR)).toBe(0);
    expect(rp2040.readUint32(IC_DMA_RDLR)).toBe(0);
  });

  it('TDMAE가 꺼져 있으면 TX FIFO가 비어 있어도 TX DMA 요청을 내지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    expect(txDreq(rp2040)).toBe(false);
    rp2040.writeUint32(IC_DMA_CR, TDMAE);
    expect(txDreq(rp2040)).toBe(true);
    rp2040.writeUint32(IC_DMA_CR, 0);
    expect(txDreq(rp2040)).toBe(false);
  });

  it('TX DMA 요청은 TX FIFO 수준이 DMATDL 이하인 동안 켜져 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    // 명령을 FIFO에 쌓아 두려고 TX_CMD_BLOCK을 켠다
    rp2040.writeUint32(IC_ENABLE, 1 | TX_CMD_BLOCK);
    rp2040.writeUint32(IC_DMA_CR, TDMAE);
    rp2040.writeUint32(IC_DMA_TDLR, 1);
    expect(txDreq(rp2040)).toBe(true); // 수준 0
    rp2040.writeUint32(IC_DATA_CMD, 0x01);
    expect(txDreq(rp2040)).toBe(true); // 수준 1: 마지막 유효값
    rp2040.writeUint32(IC_DATA_CMD, 0x02);
    expect(txDreq(rp2040)).toBe(false); // 수준 2: 첫 무효값
    rp2040.writeUint32(IC_DMA_TDLR, 2);
    expect(txDreq(rp2040)).toBe(true);
  });

  it('RX DMA 요청은 RX FIFO 수준이 DMARDL+1 이상인 동안 켜져 있다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_DMA_CR, RDMAE);
    rp2040.writeUint32(IC_DMA_RDLR, 1);
    readBytes(rp2040, 1);
    expect(rp2040.readUint32(I2C0_BASE + 0x78)).toBe(1); // IC_RXFLR
    expect(rxDreq(rp2040)).toBe(false); // 수준 1: 첫 무효값
    readBytes(rp2040, 1);
    expect(rp2040.readUint32(I2C0_BASE + 0x78)).toBe(2);
    expect(rxDreq(rp2040)).toBe(true); // 수준 2: 첫 유효값
    rp2040.readUint32(IC_DATA_CMD);
    expect(rxDreq(rp2040)).toBe(false);
  });

  it('RDMAE가 꺼져 있으면 RX FIFO에 데이터가 있어도 RX DMA 요청을 내지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    readBytes(rp2040, 1);
    expect(rxDreq(rp2040)).toBe(false);
    rp2040.writeUint32(IC_DMA_CR, RDMAE);
    expect(rxDreq(rp2040)).toBe(true);
  });
});

describe('RPI2C: 인터럽트 레지스터 쓰기 규칙', () => {
  const ATOMIC_XOR = 0x1000;
  const ATOMIC_SET = 0x2000;
  const ATOMIC_CLEAR = 0x3000;

  it('IC_INTR_MASK의 XOR·SET·CLR 별칭은 현재 값에 적용되고 13비트로 잘린다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_INTR_MASK, 0x00f);
    rp2040.writeUint32(IC_INTR_MASK + ATOMIC_SET, 0x1ff0);
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(0x1fff);
    rp2040.writeUint32(IC_INTR_MASK + ATOMIC_CLEAR, 0x0f0);
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(0x1f0f);
    rp2040.writeUint32(IC_INTR_MASK + ATOMIC_XOR, 0xffff_ffff);
    expect(rp2040.readUint32(IC_INTR_MASK)).toBe(0x00f0);
  });

  it('IC_RAW_INTR_STAT과 IC_INTR_STAT 쓰기는 값을 바꾸지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ENABLE, 1);
    rp2040.readUint32(IC_DATA_CMD); // R_RX_UNDER
    const raw = rp2040.readUint32(IC_RAW_INTR_STAT);
    expect(raw & R_RX_UNDER).toBe(R_RX_UNDER);
    rp2040.writeUint32(IC_RAW_INTR_STAT, 0xffffffff);
    rp2040.writeUint32(IC_INTR_STAT, 0xffffffff);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT)).toBe(raw);
    expect(rp2040.readUint32(IC_INTR_STAT) & R_RX_UNDER).toBe(R_RX_UNDER);
  });

  it('IC_ENABLE=0을 쓰는 동안 TX_EMPTY로 IRQ 라인이 잠시 올라 pending을 남기지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_INTR_MASK, R_TX_EMPTY);
    rp2040.writeUint32(IC_ENABLE, 1 | (1 << 2)); // TX_CMD_BLOCK으로 TX FIFO를 멈춰 둔다
    rp2040.writeUint32(IC_DATA_CMD, 0); // TX FIFO가 차서 TX_EMPTY가 내려간다
    rp2040.writeUint32(NVIC_ICPR, 1 << I2C0_IRQ);
    rp2040.writeUint32(IC_ENABLE, 0);
    // 지우기는 FIFO를 비운 직후에 일어난다. enable을 먼저 반영하지 않으면 TX_EMPTY가 잠시 서서 pending이 생긴다.
    expect(rp2040.readUint32(NVIC_ISPR) & (1 << I2C0_IRQ)).toBe(0);
  });

  it('지울 비트가 없는 IC_CLR_* 읽기는 IRQ 라인을 다시 보내지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    let calls = 0;
    const setInterrupt = rp2040.setInterrupt.bind(rp2040);
    rp2040.setInterrupt = (irq, value) => {
      calls++;
      setInterrupt(irq, value);
    };
    for (const offset of [0x44, 0x48, 0x60, 0x64]) {
      rp2040.readUint32(I2C0_BASE + offset);
    }
    expect(calls).toBe(0);
  });
});

describe('RPI2C: IC_ACK_GENERAL_CALL·IC_CLR_RESTART_DET (표 497·511)', () => {
  const IC_ACK_GENERAL_CALL = I2C0_BASE + 0x98;
  const IC_CLR_RESTART_DET = I2C0_BASE + 0xa8;
  const R_RESTART_DET = 1 << 12;

  it('IC_ACK_GENERAL_CALL은 0을 쓰면 0으로 읽고 칩 리셋 뒤 리셋값 1로 돌아간다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.writeUint32(IC_ACK_GENERAL_CALL, 0);
    expect(rp2040.readUint32(IC_ACK_GENERAL_CALL)).toBe(0);
    rp2040.reset();
    expect(rp2040.readUint32(IC_ACK_GENERAL_CALL)).toBe(1);
  });

  it('IC_CLR_RESTART_DET를 읽으면 RESTART_DET raw 비트를 지운다. 값은 다른 IC_CLR_* 읽기처럼 지우기 전 비트다', () => {
    const rp2040 = new RP2040(new MockClock());
    // 모델은 slave 모드를 모델링하지 않아 RESTART_DET를 스스로 세우지 않는다. raw 비트를 직접 세운다.
    rp2040.i2c[0].interrupts.set(R_RESTART_DET);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RESTART_DET).toBe(R_RESTART_DET);
    expect(rp2040.readUint32(IC_CLR_RESTART_DET)).toBe(1);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RESTART_DET).toBe(0);
    expect(rp2040.readUint32(IC_CLR_RESTART_DET)).toBe(0);
  });

  it('IC_CLR_RESTART_DET 쓰기는 raw 비트를 지우지 않는다', () => {
    const rp2040 = new RP2040(new MockClock());
    rp2040.i2c[0].interrupts.set(R_RESTART_DET);
    rp2040.writeUint32(IC_CLR_RESTART_DET, 0xffffffff);
    expect(rp2040.readUint32(IC_RAW_INTR_STAT) & R_RESTART_DET).toBe(R_RESTART_DET);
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
