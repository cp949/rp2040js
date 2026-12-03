// 레지스터 선언 표를 쓰는 블록이 데이터시트 표와 같은 리셋값·쓰기 마스크·접근 종류를 갖는지 RP2040 버스에서 확인한다.
// 기대값은 데이터시트 레지스터 표(표 번호는 블록 이름 옆 주석)를 원문과 대조해 손으로 옮긴 값이다. 코드의 상수를 가져오지 않는다.
// 예약 비트는 정의되지 않았으므로 쓴 값이 남지 않고 리셋값(0)으로 읽힌다. 이 저장소의 규칙이며 데이터시트는 침묵한다(docs/design/19-register-table.md).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockClock } from '../clock/mock-clock.js';
import { RP2040 } from '../rp2040.js';

interface RegisterCase {
  name: string;
  /** 블록 안 오프셋 */
  offset: number;
  /** 'rw' 기본. 'ro'는 쓰기를 무시한다. */
  access?: 'rw' | 'ro';
  /** 데이터시트 Reset 열을 합친 값. 읽기 전용 필드의 값도 포함한다. */
  reset?: number;
  /** 'rw'에서 쓸 수 있는 비트(RW 필드의 합). 기본은 0 */
  mask?: number;
}

interface BlockCase {
  /** 표 번호 안내가 들어간 블록 이름 */
  block: string;
  base: number;
  registers: RegisterCase[];
}

/** PLL_SYS와 PLL_USB가 같은 레지스터 표를 갖는다. LOCK[31]은 RO, 나머지는 쓸 수 있는 필드다. */
function pllRegisters(): RegisterCase[] {
  return [
    // BYPASS[8], REFDIV[5:0]. 리셋 REFDIV=1
    { name: 'CS', offset: 0x00, reset: 0x1, mask: 0x13f },
    // VCOPD[5], POSTDIVPD[3], DSMPD[2], PD[0]. 리셋은 모두 1
    { name: 'PWR', offset: 0x04, reset: 0x2d, mask: 0x2d },
    { name: 'FBDIV_INT', offset: 0x08, mask: 0xfff },
    // POSTDIV1[18:16], POSTDIV2[14:12]. 리셋은 둘 다 7
    { name: 'PRIM', offset: 0x0c, reset: 0x77000, mask: 0x77000 },
  ];
}

const blocks: BlockCase[] = [
  {
    block: 'SYSCFG (표 364~368)',
    base: 0x40004000,
    registers: [
      // PROC1_DAP_INSTID[31:28]=0x1, PROC0_DAP_INSTID[27:24]=0x0, PROCn_HALTED[1:0]는 RO
      { name: 'PROC_CONFIG', offset: 0x08, reset: 0x10000000, mask: 0xff000000 },
      { name: 'PROC_IN_SYNC_BYPASS', offset: 0x0c, mask: 0x3fffffff },
      { name: 'PROC_IN_SYNC_BYPASS_HI', offset: 0x10, mask: 0x3f },
      // PROCn_SWCLK·SWDI 리셋 1(비트 6,5,2,1), SWDO는 RO(undef), ATTACH 리셋 0
      { name: 'DBGFORCE', offset: 0x14, reset: 0x66, mask: 0xee },
      { name: 'MEMPOWERDOWN', offset: 0x18, mask: 0xff },
    ],
  },
  {
    block: 'BUSCTRL (표 6·7)',
    base: 0x40030000,
    registers: [
      // DMA_W[12], DMA_R[8], PROC1[4], PROC0[0]
      { name: 'BUS_PRIORITY', offset: 0x00, mask: 0x1111 },
      { name: 'BUS_PRIORITY_ACK', offset: 0x04, access: 'ro' },
    ],
  },
  {
    block: 'XIP_CTRL (표 161~163)',
    base: 0x14000000,
    registers: [
      { name: 'STREAM_ADDR', offset: 0x14, mask: 0xfffffffc },
      { name: 'STREAM_CTR', offset: 0x18, mask: 0x003fffff },
      { name: 'STREAM_FIFO', offset: 0x1c, access: 'ro' },
    ],
  },
  {
    block: 'ROSC (표 271·274)',
    base: 0x40060000,
    registers: [
      // PASSWD[11:4] 0x00, ENABLE[3] 0x1, FLIP[2] 0x0, SHIFT[1:0] 0x0
      { name: 'PHASE', offset: 0x14, reset: 0x8, mask: 0xfff },
      { name: 'COUNT', offset: 0x20, mask: 0xff },
    ],
  },
  {
    block: 'USB (표 434·436~438)',
    base: 0x50110000,
    registers: [
      { name: 'USB_MUXING', offset: 0x74, mask: 0xf },
      // RW: TX_DIFFMODE~TX_DP_OE[15:8], DM_PULLDN_EN~DM_PULLUP_HISEL[6:4], DP_PULLDN_EN~DP_PULLUP_HISEL[2:0]. 22:16은 RO
      { name: 'USBPHY_DIRECT', offset: 0x7c, mask: 0xff77 },
      { name: 'USBPHY_DIRECT_OVERRIDE', offset: 0x80, mask: 0x9fff },
      { name: 'USBPHY_TRIM', offset: 0x84, reset: 0x1f1f, mask: 0x1f1f },
    ],
  },
  {
    block: 'SSI (표 607~625)',
    base: 0x18000000,
    registers: [
      { name: 'MWCR', offset: 0x0c, mask: 0x7 },
      { name: 'TXFTLR', offset: 0x18, mask: 0xff },
      { name: 'RXFTLR', offset: 0x1c, mask: 0xff },
      { name: 'IMR', offset: 0x2c, mask: 0x3f },
      { name: 'ISR', offset: 0x30, access: 'ro' },
      { name: 'RISR', offset: 0x34, access: 'ro' },
      { name: 'TXOICR', offset: 0x38, access: 'ro' },
      { name: 'RXOICR', offset: 0x3c, access: 'ro' },
      { name: 'RXUICR', offset: 0x40, access: 'ro' },
      { name: 'MSTICR', offset: 0x44, access: 'ro' },
      { name: 'ICR', offset: 0x48, access: 'ro' },
      { name: 'DMACR', offset: 0x4c, mask: 0x3 },
      { name: 'DMATDLR', offset: 0x50, mask: 0xff },
      { name: 'DMARDLR', offset: 0x54, mask: 0xff },
    ],
  },

  // ---- 쓰기 마스크만 정정한 블록 ----
  {
    block: 'PLL_SYS (표 276~279)',
    base: 0x40028000,
    registers: pllRegisters(),
  },
  {
    block: 'PLL_USB (표 276~279)',
    base: 0x4002c000,
    registers: pllRegisters(),
  },
  {
    block: 'IO_BANK0 GPIO CTRL (표 283)',
    base: 0x40014000,
    registers: [
      // IRQOVER[29:28], INOVER[17:16], OEOVER[13:12], OUTOVER[9:8], FUNCSEL[4:0]. 리셋 FUNCSEL=0x1f(null)
      { name: 'GPIO0_CTRL', offset: 0x004, reset: 0x1f, mask: 0x3003331f },
      { name: 'GPIO15_CTRL', offset: 0x7c, reset: 0x1f, mask: 0x3003331f },
      { name: 'GPIO29_CTRL', offset: 0xec, reset: 0x1f, mask: 0x3003331f },
    ],
  },
  {
    block: 'PADS_BANK0 (표 345~347)',
    base: 0x4001c000,
    registers: [
      { name: 'VOLTAGE_SELECT', offset: 0x00, mask: 0x1 },
      // OD[7], IE[6], DRIVE[5:4], PUE[3], PDE[2], SCHMITT[1], SLEWFAST[0]. GPIO 리셋은 IE·DRIVE 4 mA·PDE·SCHMITT
      { name: 'GPIO0', offset: 0x04, reset: 0x56, mask: 0xff },
      { name: 'GPIO15', offset: 0x40, reset: 0x56, mask: 0xff },
      { name: 'GPIO29', offset: 0x78, reset: 0x56, mask: 0xff },
      // SWCLK는 OD·IE·DRIVE·PUE·SCHMITT, SWD는 IE·DRIVE·PUE·SCHMITT
      { name: 'SWCLK', offset: 0x7c, reset: 0xda, mask: 0xff },
      { name: 'SWD', offset: 0x80, reset: 0x5a, mask: 0xff },
    ],
  },
  {
    block: 'PADS_QSPI (표 350~356)',
    base: 0x40020000,
    registers: [
      { name: 'VOLTAGE_SELECT', offset: 0x00, mask: 0x1 },
      { name: 'GPIO_QSPI_SCLK', offset: 0x04, reset: 0x56, mask: 0xff },
      { name: 'GPIO_QSPI_SD0', offset: 0x08, reset: 0x52, mask: 0xff },
      { name: 'GPIO_QSPI_SD3', offset: 0x14, reset: 0x52, mask: 0xff },
      { name: 'GPIO_QSPI_SS', offset: 0x18, reset: 0x5a, mask: 0xff },
    ],
  },
  {
    block: 'PWM (표 538·539)',
    base: 0x40050000,
    registers: [
      // CSR: DIVMODE[5:4], B_INV[3], A_INV[2], PH_CORRECT[1], EN[0]. PH_ADV[7]·PH_RET[6]은 SC라 읽으면 0이다
      { name: 'CH0_CSR', offset: 0x00, mask: 0x3f },
      // DIV: INT[11:4]·FRAC[3:0]. 리셋 INT=1
      { name: 'CH0_DIV', offset: 0x04, reset: 0x10, mask: 0xfff },
      { name: 'CH7_CSR', offset: 0x8c, mask: 0x3f },
      { name: 'CH7_DIV', offset: 0x90, reset: 0x10, mask: 0xfff },
    ],
  },
  {
    block: 'UART0 (표 417·421)',
    base: 0x40034000,
    registers: [
      { name: 'UARTILPR', offset: 0x20, mask: 0xff },
      // CTSEN~LBE[15:7], SIRLP·SIREN·UARTEN[2:0]. 리셋 TXE·RXE
      { name: 'UARTCR', offset: 0x30, reset: 0x300, mask: 0xff87 },
    ],
  },
  {
    block: 'I2C0 (표 482·497~513)',
    base: 0x40044000,
    registers: [
      // TX_CMD_BLOCK[2], ABORT[1], ENABLE[0]. ABORT는 ENABLE이 켜져 있을 때만 받는다(i2c-abort.spec.ts)
      { name: 'IC_ENABLE', offset: 0x6c, mask: 0x5 },
      { name: 'IC_ACK_GENERAL_CALL', offset: 0x98, reset: 0x1, mask: 0x1 },
      { name: 'IC_CLR_RESTART_DET', offset: 0xa8, access: 'ro' },
    ],
  },
  {
    block: 'ADC (표 526)',
    base: 0x4004c000,
    registers: [
      // INT[23:8], FRAC[7:0]
      { name: 'DIV', offset: 0x10, mask: 0x00ffffff },
    ],
  },
  {
    block: 'CLOCKS (표 252)',
    base: 0x40008000,
    registers: [
      // INT[9:8]. 리셋 INT=1
      { name: 'CLK_USB_DIV', offset: 0x58, reset: 0x100, mask: 0x300 },
    ],
  },
  {
    block: 'TIMER (표 DBGPAUSE)',
    base: 0x40054000,
    registers: [
      // DBG1[2], DBG0[1]. 비트 0은 예약이라 리셋값은 0x6이다
      { name: 'DBGPAUSE', offset: 0x2c, reset: 0x6, mask: 0x6 },
    ],
  },
  {
    block: 'RTC (표 573·574)',
    base: 0x4005c000,
    registers: [
      // YEAR[23:12], MONTH[11:8], DAY[4:0]
      { name: 'SETUP_0', offset: 0x04, mask: 0x00ffff1f },
      // DOTW[26:24], HOUR[20:16], MIN[13:8], SEC[5:0]
      { name: 'SETUP_1', offset: 0x08, mask: 0x071f3f3f },
    ],
  },
  {
    block: 'USB (표 428~435)',
    base: 0x50110000,
    registers: [
      // INT_EP_ACTIVE[15:1]
      { name: 'INT_EP_CTRL', offset: 0x54, mask: 0xfffe },
      { name: 'EP_STALL_ARM', offset: 0x68, mask: 0x3 },
      // DELAY_FS[25:16], DELAY_LS[9:0]. 리셋은 둘 다 0x010
      { name: 'NAK_POLL', offset: 0x6c, reset: 0x00100010, mask: 0x03ff03ff },
      { name: 'USB_PWR', offset: 0x78, mask: 0x3f },
    ],
  },
  {
    block: 'SSI (표 604~625, 627~629)',
    base: 0x18000000,
    registers: [
      // SSTE[24], SPI_FRF[22:21], DFS_32[20:16], CFS[15:12], SRL[11], SLV_OE[10], TMOD[9:8], SCPOL[7], SCPH[6], FRF[5:4], DFS[3:0]
      { name: 'CTRLR0', offset: 0x00, mask: 0x017fffff },
      { name: 'CTRLR1', offset: 0x04, mask: 0xffff },
      { name: 'SER', offset: 0x10, mask: 0x1 },
      { name: 'BAUDR', offset: 0x14, mask: 0xffff },
      { name: 'RX_SAMPLE_DLY', offset: 0xf0, mask: 0xff },
      // XIP_CMD[31:24], SPI_RXDS_EN~SPI_DDR_EN[18:16], WAIT_CYCLES[15:11], INST_L[9:8], ADDR_L[5:2], TRANS_TYPE[1:0]. 리셋 XIP_CMD=0x03
      { name: 'SPI_CTRLR0', offset: 0xf4, reset: 0x03000000, mask: 0xff07fb3f },
      { name: 'TXD_DRIVE_EDGE', offset: 0xf8, mask: 0xff },
    ],
  },
  {
    block: 'PIO0 상태 기계 0 (표 391·392)',
    base: 0x50200000,
    registers: [
      // EXECCTRL의 EXEC_STALLED[31]은 RO. 비트 6:5는 예약. 리셋 WRAP_TOP=0x1f
      { name: 'SM0_EXECCTRL', offset: 0xcc, reset: 0x0001f000, mask: 0x7fffff9f },
      // SHIFTCTRL의 [15:0]은 예약. 리셋 OUT_SHIFTDIR·IN_SHIFTDIR
      { name: 'SM0_SHIFTCTRL', offset: 0xd0, reset: 0x000c0000, mask: 0xffff0000 },
    ],
  },
];

let rp2040: RP2040;

beforeEach(() => {
  rp2040 = new RP2040(new MockClock());
  rp2040.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
});

describe.each(blocks)('$block', ({ base, registers }) => {
  describe.each(registers)('$name', (register) => {
    const { offset, access = 'rw', reset = 0, mask = 0 } = register;
    const address = base + offset;
    const keep = reset & ~mask;

    it('리셋 직후 데이터시트의 리셋값을 읽고 미구현 경고를 남기지 않는다', () => {
      expect(rp2040.readUint32(address)).toBe(reset);
      expect(rp2040.logger.warn).not.toHaveBeenCalled();
    });

    if (access === 'rw') {
      it('32비트를 모두 1로 쓰면 쓸 수 있는 비트만 저장한다', () => {
        rp2040.writeUint32(address, 0xffffffff);
        expect(rp2040.readUint32(address)).toBe((keep | mask) >>> 0);
        expect(rp2040.logger.warn).not.toHaveBeenCalled();
      });

      it('칩 리셋은 리셋값으로 되돌린다', () => {
        rp2040.writeUint32(address, 0xffffffff);
        rp2040.reset();
        expect(rp2040.readUint32(address)).toBe(reset);
      });

      it('0을 쓰면 쓸 수 있는 비트가 모두 지워진다', () => {
        rp2040.writeUint32(address, 0xffffffff);
        rp2040.writeUint32(address, 0);
        expect(rp2040.readUint32(address)).toBe(keep >>> 0);
      });
    } else {
      it('쓰기는 값을 바꾸지 않고 경고도 남기지 않는다', () => {
        rp2040.writeUint32(address, 0xffffffff);
        expect(rp2040.readUint32(address)).toBe(reset);
        expect(rp2040.logger.warn).not.toHaveBeenCalled();
      });
    }
  });
});
