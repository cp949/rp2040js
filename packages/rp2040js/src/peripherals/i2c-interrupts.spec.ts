// I2C 인터럽트와 상태 비트를 RP2040 버스로 확인한다: IC_INTR_MASK, raw 인터럽트 자동 갱신, ACTIVITY, DMA 요청(DREQ),
// 인터럽트 레지스터 쓰기 규칙, IC_ACK_GENERAL_CALL·IC_CLR_RESTART_DET.
// 근거: 데이터시트 표 483(IC_INTR_MASK, 리셋값 0x8ff), 표 484(IC_RAW_INTR_STAT), 표 497·511, §4.3.17의 DMA 표.
import { describe, expect, it } from 'vitest';
import {
  I2C0_BASE,
  IC_INTR_STAT,
  IC_INTR_MASK,
  IC_RAW_INTR_STAT,
  IC_DATA_CMD,
  INTR_MASK_RESET,
  R_RX_UNDER,
  NVIC_ISPR,
  NVIC_ICPR,
  IC_ENABLE,
  R_STOP_DET,
  I2C0_IRQ,
  IC_CON,
  IC_RX_TL,
  IC_TX_TL,
  R_TX_EMPTY,
  R_RX_FULL,
  R_START_DET,
  R_RX_OVER,
  R_TX_OVER,
  R_ACTIVITY,
  R_GEN_CALL,
  CMD_READ,
  CMD_STOP,
  TX_EMPTY_CTRL,
  irqLineHigh,
  IC_CLR_INTR,
  IC_CLR_ACTIVITY,
  IC_STATUS,
  IC_STATUS_ACTIVITY,
} from '../../test-utils/i2c-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';
import { DREQChannel } from './dma.js';

/** 주소에 ACK하고 읽기마다 0x42를 돌려주는 I2C0을 만든다. */
function createReader() {
  const rp2040 = new RP2040(new MockClock());
  const i2c = rp2040.i2c[0];
  i2c.onConnect = () => i2c.completeConnect(true);
  i2c.onReadByte = () => i2c.completeRead(0x42);
  return rp2040;
}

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
