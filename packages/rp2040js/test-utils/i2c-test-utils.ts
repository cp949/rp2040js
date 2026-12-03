// i2c 시험이 함께 쓰는 레지스터 주소, 비트 마스크와 I2C0 구성 보조 함수.
// 값은 RP2040 데이터시트 I2C 장의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { MockClock } from '../src/clock/mock-clock.js';
import { IRQ } from '../src/irq.js';
import { RP2040 } from '../src/rp2040.js';

export const I2C0_BASE = 0x40044000;
export const IC_INTR_STAT = I2C0_BASE + 0x2c;
export const IC_INTR_MASK = I2C0_BASE + 0x30;
export const IC_RAW_INTR_STAT = I2C0_BASE + 0x34;
export const IC_DATA_CMD = I2C0_BASE + 0x10;
// M_GEN_CALL(11)과 M_RX_DONE..M_RX_UNDER(7..0)가 켜져 있다
export const INTR_MASK_RESET = 0x8ff;
export const R_RX_UNDER = 1 << 0;
export const NVIC_ISPR = 0xe000e200;
export const NVIC_ICPR = 0xe000e280;
export const IC_ENABLE = I2C0_BASE + 0x6c;
export const R_STOP_DET = 1 << 9;
export const I2C0_IRQ = IRQ.I2C0;
export const IC_CON = I2C0_BASE + 0x00;
export const IC_RX_TL = I2C0_BASE + 0x38;
export const IC_TX_TL = I2C0_BASE + 0x3c;
export const R_TX_EMPTY = 1 << 4;
export const R_RX_FULL = 1 << 2;
export const R_START_DET = 1 << 10;
export const R_RX_OVER = 1 << 1;
export const R_TX_OVER = 1 << 3;
export const R_ACTIVITY = 1 << 8;
export const R_GEN_CALL = 1 << 11;
export const CMD_READ = 1 << 8;
export const CMD_STOP = 1 << 9;
export const TX_EMPTY_CTRL = 1 << 8;

/** 주소에 ACK하고 읽기마다 0x42를 돌려주는 I2C0을 만든다. */
export function createReader() {
  const rp2040 = new RP2040(new MockClock());
  const i2c = rp2040.i2c[0];
  i2c.onConnect = () => i2c.completeConnect(true);
  i2c.onReadByte = () => i2c.completeRead(0x42);
  return rp2040;
}

/** NVIC pending은 래치다. ICPR로 지운 뒤에도 pending이면 I2C0_IRQ 라인이 high다. */
export function irqLineHigh(rp2040: RP2040) {
  rp2040.writeUint32(NVIC_ICPR, 1 << I2C0_IRQ);
  return (rp2040.readUint32(NVIC_ISPR) & (1 << I2C0_IRQ)) !== 0;
}

export const IC_CLR_INTR = I2C0_BASE + 0x40;
export const IC_CLR_ACTIVITY = I2C0_BASE + 0x5c;
export const IC_STATUS = I2C0_BASE + 0x70;
export const IC_STATUS_ACTIVITY = 1 << 0;
export const IC_CON_RESET = 0x65; // 표 474 리셋값
export const IC_CON_10BITADDR_MASTER = 1 << 4;
export const IC_ENABLE_TX_CMD_BLOCK = 1 << 2;
export const IC_TAR = I2C0_BASE + 0x04;
export const IC_SAR = I2C0_BASE + 0x08;
export const IC_SS_SCL_HCNT = I2C0_BASE + 0x14;
export const IC_SS_SCL_LCNT = I2C0_BASE + 0x18;
export const IC_FS_SCL_HCNT = I2C0_BASE + 0x1c;
export const IC_FS_SCL_LCNT = I2C0_BASE + 0x20;
export const IC_FS_SPKLEN = I2C0_BASE + 0xa0;
export const SPEED_SHIFT = 1;
export const SPEED_MASK = 0x3 << SPEED_SHIFT;
export const IC_TX_ABRT_SOURCE = I2C0_BASE + 0x80;
export const IC_TXFLR = I2C0_BASE + 0x74;
export const IC_ENABLE_ABORT = 1 << 1;
export const ATOMIC_CLEAR = 0x3000; // 원자적 비트 지우기 별칭(§2.1.2)
export const R_TX_ABRT = 1 << 6;
export const ABRT_USER_ABRT = 1 << 16;
export const ABRT_7B_ADDR_NOACK = 1 << 0;
export const TX_FLUSH_CNT_SHIFT = 23;
export const IC_SDA_HOLD = I2C0_BASE + 0x7c;
export const IC_SLV_DATA_NACK_ONLY = I2C0_BASE + 0x84;
export const IC_SDA_SETUP = I2C0_BASE + 0x94;
export const IC_CLR_TX_ABRT = I2C0_BASE + 0x54;
export const IC_RXFLR = I2C0_BASE + 0x78;
export const CMD_RESTART = 1 << 10;
export const IC_STATUS_TFNF = 1 << 1;
export const IC_STATUS_TFE = 1 << 2;
export const IC_TAR_SPECIAL = 1 << 11;
export const IC_TAR_GC_OR_START = 1 << 10;
export const ABRT_GCALL_NOACK = 1 << 4;
export const ABRT_GCALL_READ = 1 << 5;
