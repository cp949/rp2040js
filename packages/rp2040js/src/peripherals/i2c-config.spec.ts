// I2C 설정 레지스터의 쓰기 보호, 최솟값, 비트 폭, 속도 보정을 RP2040 버스로 확인한다.
// 근거: 데이터시트 표 474~481, 502·504·508, 511.
import { describe, expect, it, vi } from 'vitest';
import {
  IC_RAW_INTR_STAT,
  IC_DATA_CMD,
  IC_ENABLE,
  IC_CON,
  IC_STATUS,
  IC_CON_RESET,
  IC_CON_10BITADDR_MASTER,
  IC_ENABLE_TX_CMD_BLOCK,
  IC_TAR,
  IC_SAR,
  IC_SS_SCL_HCNT,
  IC_SS_SCL_LCNT,
  IC_FS_SCL_HCNT,
  IC_FS_SCL_LCNT,
  IC_FS_SPKLEN,
  SPEED_SHIFT,
  SPEED_MASK,
  IC_TX_ABRT_SOURCE,
  ABRT_7B_ADDR_NOACK,
  IC_SDA_HOLD,
  IC_SLV_DATA_NACK_ONLY,
  IC_SDA_SETUP,
  ABRT_GCALL_NOACK,
} from '../../test-utils/i2c-test-utils.js';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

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
