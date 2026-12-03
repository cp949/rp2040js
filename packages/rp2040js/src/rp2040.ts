import { FLASH_START_ADDRESS, RPBus } from './bus.js';
import { IClock } from './clock/clock.js';
import { SimulationClock } from './clock/simulation-clock.js';
import { CoreScheduler } from './core-scheduler.js';
import { CortexM0Core } from './cortex-m0-core.js';
import { DebugControl } from './debug-control.js';
import { DREQLines } from './dreq.js';
import { ALL_GPIO_PINS, GpioOutputSources } from './gpio-output-sources.js';
import { GPIOPin } from './gpio-pin.js';
import { IRQ } from './irq.js';
import { RPADC } from './peripherals/adc.js';
import { RPBUSCTRL } from './peripherals/busctrl.js';
import { type ClockListener, RPClocks } from './peripherals/clocks.js';
import { DREQChannel, RPDMA } from './peripherals/dma.js';
import { RPI2C } from './peripherals/i2c.js';
import { RPIOQSPI } from './peripherals/io-qspi.js';
import { RPIO } from './peripherals/io.js';
import { RPPADS } from './peripherals/pads.js';
import { Peripheral } from './peripherals/peripheral.js';
import { RPPIO } from './peripherals/pio.js';
import { RPPLL } from './peripherals/pll.js';
import { RPPPB } from './peripherals/ppb.js';
import { RPPSM } from './peripherals/psm.js';
import { RPPWM } from './peripherals/pwm.js';
import { RPReset } from './peripherals/reset.js';
import { RPROSC } from './peripherals/rosc.js';
import { RP2040RTC } from './peripherals/rtc.js';
import { RPSPI } from './peripherals/spi.js';
import { RPSSI } from './peripherals/ssi.js';
import { RP2040SysCfg } from './peripherals/syscfg.js';
import { RP2040SysInfo } from './peripherals/sysinfo.js';
import { RPTBMAN } from './peripherals/tbman.js';
import { RPTimer } from './peripherals/timer.js';
import { RPUART } from './peripherals/uart.js';
import { RPUSBController } from './peripherals/usb.js';
import { RPVregAndChipReset } from './peripherals/vreg-and-chip-reset.js';
import { RPWatchdog } from './peripherals/watchdog.js';
import { RPXIPCtrl } from './peripherals/xip-ctrl.js';
import { RPXOSC } from './peripherals/xosc.js';
import { ResetBlock, ResetSequence } from './reset-sequence.js';
import { RPSIO } from './sio.js';
import { TickGenerator } from './tick-generator.js';
import { ConsoleLogger, LogLevel, Logger } from './utils/logging.js';

// 주소 상수는 bus.ts에 있다. 기존 import 경로를 유지하려고 다시 내보낸다.
export {
  APB_START_ADDRESS,
  DPRAM_START_ADDRESS,
  FLASH_END_ADDRESS,
  FLASH_START_ADDRESS,
  RAM_START_ADDRESS,
  SIO_START_ADDRESS,
  SRAM_NONSTRIPED_END_ADDRESS,
  SRAM_NONSTRIPED_START_ADDRESS,
} from './bus.js';

export type { ClockListener } from './peripherals/clocks.js';

// bootFromFlash가 쓰는 레지스터 오프셋. IO_QSPI GPIO_QSPI_SS_CTRL(표 327)과 SSI SER(표 603)이다.
const IO_QSPI_SS_CTRL = 0x0c;
const SSI_SER = 0x10;
// RESETS RESET 오프셋과 bootrom B1이 flash 부팅에서 리셋을 푸는 블록(TIMER, IO_QSPI, PADS_QSPI).
// bootrom 실행 기록에서 얻은 값이다. test:bootrom-boot가 부트 2단계 진입 때 RESET 값으로 확인한다.
const RESETS_RESET = 0x0;
const BOOTROM_UNRESET_BLOCKS =
  (1 << ResetBlock.TIMER) | (1 << ResetBlock.PADS_QSPI) | (1 << ResetBlock.IO_QSPI);

/** `mask`에 `block` 비트가 켜져 있다. */
const has = (mask: number, block: number) => (mask & (1 << block)) !== 0;

const KB = 1024;
const MB = 1024 * KB;

export class RP2040 {
  readonly bootrom = new Uint32Array(4 * KB);
  readonly sram = new Uint8Array(264 * KB);
  readonly sramView = new DataView(this.sram.buffer);
  // flash는 비휘발이다. 지운 상태(0xff)로 만들고 reset()은 데이터를 바꾸지 않는다.
  readonly flash = new Uint8Array(16 * MB).fill(0xff);
  readonly flash16 = new Uint16Array(this.flash.buffer);
  readonly flashView = new DataView(this.flash.buffer);
  readonly usbDPRAM = new Uint8Array(4 * KB);
  readonly usbDPRAMView = new DataView(this.usbDPRAM.buffer);

  /** 두 코어. `cores[0]`이 core0이다. 계약은 `docs/design/06-multicore.md`. */
  readonly cores: readonly [CortexM0Core, CortexM0Core] = [
    new CortexM0Core(this, 0),
    new CortexM0Core(this, 1),
  ];
  /** core0. `cores[0]`과 같다. */
  readonly core = this.cores[0];
  /**
   * 지금 버스에 접근하는 코어. SIO·PPB의 코어별 레지스터를 고를 때 쓴다.
   * 코어가 명령을 실행하는 동안은 그 코어이고, 그 밖(호스트 코드, 시계 알람, GDB)에서는 core0이다.
   */
  currentCore: CortexM0Core = this.core;
  /** 두 코어의 실행 순서. `Simulator.execute()`와 `step()`이 쓴다. */
  readonly scheduler = new CoreScheduler(this);
  /** 디버거(GDB 서버)가 칩을 다루는 접점. 계약은 `docs/design/10-debug.md`. */
  readonly debug = new DebugControl(this);

  readonly pllSys = new RPPLL(this, 'PLL_SYS_BASE');
  readonly pllUsb = new RPPLL(this, 'PLL_USB_BASE');
  readonly clocks = new RPClocks(this, 'CLOCKS_BASE');
  /** TIMER·watchdog·SysTick(CLKSOURCE=0)에 박자를 주는 박자 생성기. 레지스터는 WATCHDOG `TICK`이다. 계약은 `docs/design/14-tick-generator.md`. */
  readonly tickGenerator = new TickGenerator(this.clock, this.clocks);

  /** clk_sys 주파수(Hz). `clocks.frequency('sys')`와 같다. */
  get clkSys() {
    return this.clocks.frequency('sys');
  }

  /** clk_peri 주파수(Hz). `clocks.frequency('peri')`와 같다. */
  get clkPeri() {
    return this.clocks.frequency('peri');
  }

  /** Crystal oscillator frequency. 12 MHz on the Raspberry Pi Pico and most other boards. */
  get xoscFreq() {
    return this.xosc.frequency;
  }

  /** 값이 바뀌면 클록을 다시 계산한다. 펌웨어가 클록 레지스터를 쓰기 전에는 값만 저장한다. */
  set xoscFreq(value: number) {
    this.xosc.frequency = value;
  }

  /**
   * Ring oscillator frequency. Varies with voltage/temperature on real silicon.
   * `ROSC.DIV`가 리셋값(div=16)일 때의 주파수다. DIV를 반영한 실효값은 ROSC 소스의 `frequency`다.
   */
  get roscFreq() {
    return this.rosc.baseFrequency;
  }

  /** 값이 바뀌면 클록을 다시 계산한다. 펌웨어가 클록 레지스터를 쓰기 전에는 값만 저장한다. */
  set roscFreq(value: number) {
    this.rosc.baseFrequency = value;
  }

  /** core0의 PPB(NVIC·SCB·SysTick). core1 것은 `ppbFor(cores[1])`로 얻는다. */
  readonly ppb = new RPPPB(this, 'PPB', this.cores[0]);
  private readonly ppb1 = new RPPPB(this, 'PPB1', this.cores[1]);
  /** FUNCSEL별 GPIO 출력 소스 등록부. sio, pwm, pio가 생성자에서 등록하므로 이들보다 먼저 만든다. */
  readonly gpioOutputSources = new GpioOutputSources((pin) => this.gpio[pin].checkForUpdates());
  readonly sio = new RPSIO(this);

  readonly uart = [
    new RPUART(this, 'UART0', IRQ.UART0, {
      rx: DREQChannel.DREQ_UART0_RX,
      tx: DREQChannel.DREQ_UART0_TX,
    }),
    new RPUART(this, 'UART1', IRQ.UART1, {
      rx: DREQChannel.DREQ_UART1_RX,
      tx: DREQChannel.DREQ_UART1_TX,
    }),
  ];
  readonly i2c = [
    new RPI2C(this, 'I2C0', IRQ.I2C0, {
      rx: DREQChannel.DREQ_I2C0_RX,
      tx: DREQChannel.DREQ_I2C0_TX,
    }),
    new RPI2C(this, 'I2C1', IRQ.I2C1, {
      rx: DREQChannel.DREQ_I2C1_RX,
      tx: DREQChannel.DREQ_I2C1_TX,
    }),
  ];
  readonly pwm = new RPPWM(this, 'PWM_BASE');
  readonly adc = new RPADC(this, 'ADC');

  readonly gpio = [
    new GPIOPin(this, 0),
    new GPIOPin(this, 1),
    new GPIOPin(this, 2),
    new GPIOPin(this, 3),
    new GPIOPin(this, 4),
    new GPIOPin(this, 5),
    new GPIOPin(this, 6),
    new GPIOPin(this, 7),
    new GPIOPin(this, 8),
    new GPIOPin(this, 9),
    new GPIOPin(this, 10),
    new GPIOPin(this, 11),
    new GPIOPin(this, 12),
    new GPIOPin(this, 13),
    new GPIOPin(this, 14),
    new GPIOPin(this, 15),
    new GPIOPin(this, 16),
    new GPIOPin(this, 17),
    new GPIOPin(this, 18),
    new GPIOPin(this, 19),
    new GPIOPin(this, 20),
    new GPIOPin(this, 21),
    new GPIOPin(this, 22),
    new GPIOPin(this, 23),
    new GPIOPin(this, 24),
    new GPIOPin(this, 25),
    new GPIOPin(this, 26),
    new GPIOPin(this, 27),
    new GPIOPin(this, 28),
    new GPIOPin(this, 29),
  ];

  readonly qspi = [
    new GPIOPin(this, 0, 'SCLK'),
    new GPIOPin(this, 1, 'SS'),
    new GPIOPin(this, 2, 'SD0'),
    new GPIOPin(this, 3, 'SD1'),
    new GPIOPin(this, 4, 'SD2'),
    new GPIOPin(this, 5, 'SD3'),
  ];

  /** 주변장치가 DMA에 내는 요청(DREQ) 신호의 레벨 저장소. */
  readonly dreq = new DREQLines(
    (channel) => this.dma.wakeChannels(channel),
    (channel) => this.dma.pulseChannels(channel),
  );
  readonly dma = new RPDMA(this, 'DMA');
  readonly pio = [
    new RPPIO(this, 'PIO0', IRQ.PIO0_IRQ0, 0),
    new RPPIO(this, 'PIO1', IRQ.PIO1_IRQ0, 1),
  ];
  readonly usbCtrl = new RPUSBController(this, 'USB');
  readonly spi = [
    new RPSPI(this, 'SPI0', IRQ.SPI0, {
      rx: DREQChannel.DREQ_SPI0_RX,
      tx: DREQChannel.DREQ_SPI0_TX,
    }),
    new RPSPI(this, 'SPI1', IRQ.SPI1, {
      rx: DREQChannel.DREQ_SPI1_RX,
      tx: DREQChannel.DREQ_SPI1_TX,
    }),
  ];

  public logger: Logger = new ConsoleLogger(LogLevel.Debug, true);

  readonly ssi = new RPSSI(this, 'SSI');
  readonly ioQspi = new RPIOQSPI(this, 'IO_QSPI_BASE');
  private readonly padsQspi = new RPPADS(this, 'PADS_QSPI_BASE', 'qspi');
  /** XIP 캐시 컨트롤러 레지스터. 버스가 `ERR_BADWRITE`로 XIP 미러 쓰기의 폴트 여부를 정한다. */
  readonly xipCtrl = new RPXIPCtrl(this, 'XIP_CTRL_BASE');
  /** 전압 레귤레이터와 칩 수준 리셋 블록. `chipReset()`으로 리셋 원인을 CHIP_RESET에 남긴다. */
  readonly vregAndChipReset = new RPVregAndChipReset(this, 'VREG_AND_CHIP_RESET_BASE');
  /** watchdog 타이머. 만료하거나 `CTRL.TRIGGER`를 쓰면 `onWatchdogTrigger`를 부른다. 기본 처리기는 `reset()`이다. */
  readonly watchdog = new RPWatchdog(this, 'WATCHDOG_BASE');
  // reset()이 부르는 주변장치. 공개 필드가 아닌 것만 여기 둔다.
  private readonly sysCfg = new RP2040SysCfg(this, 'SYSCFG');
  private readonly resets = new RPReset(this, 'RESETS_BASE');
  private readonly psm = new RPPSM(this, 'PSM_BASE');
  readonly ioBank0 = new RPIO(this, 'IO_BANK0_BASE');
  private readonly padsBank0 = new RPPADS(this, 'PADS_BANK0_BASE', 'bank0');
  private readonly xosc = new RPXOSC(this, 'XOSC_BASE');
  private readonly busCtrl = new RPBUSCTRL(this, 'BUSCTRL_BASE');
  private readonly timer = new RPTimer(this, 'TIMER_BASE');
  private readonly rtc = new RP2040RTC(this, 'RTC_BASE');
  private readonly rosc = new RPROSC(this, 'ROSC_BASE');

  readonly peripherals: { [index: number]: Peripheral } = {
    0x14000: this.xipCtrl,
    0x18000: this.ssi,
    0x40000: new RP2040SysInfo(this, 'SYSINFO_BASE'),
    0x40004: this.sysCfg,
    0x40008: this.clocks,
    0x4000c: this.resets,
    0x40010: this.psm,
    0x40014: this.ioBank0,
    0x40018: this.ioQspi,
    0x4001c: this.padsBank0,
    0x40020: this.padsQspi,
    0x40024: this.xosc,
    0x40028: this.pllSys,
    0x4002c: this.pllUsb,
    0x40030: this.busCtrl,
    0x40034: this.uart[0],
    0x40038: this.uart[1],
    0x4003c: this.spi[0],
    0x40040: this.spi[1],
    0x40044: this.i2c[0],
    0x40048: this.i2c[1],
    0x4004c: this.adc,
    0x40050: this.pwm,
    0x40054: this.timer,
    0x40058: this.watchdog,
    0x4005c: this.rtc,
    0x40060: this.rosc,
    0x40064: this.vregAndChipReset,
    0x4006c: new RPTBMAN(this, 'TBMAN_BASE'),
    0x50000: this.dma,
    0x50110: this.usbCtrl,
    0x50200: this.pio[0],
    0x50300: this.pio[1],
  };

  // 메모리 배열 필드보다 뒤에 만들어야 RPBus가 배열을 받는다
  private readonly bus = new RPBus(this);

  /**
   * 내부용. 칩 리셋(`reset()`)과 RESETS 블록 리셋(RESETS.RESET 쓰기)이 함께 쓰는 순서표다. 계약은 `docs/design/08-reset-sequence.md`.
   * 행 순서가 리셋 순서다. 시계 알람을 쓰는 블록부터 멈춘다. `block`이 없는 행은 칩 리셋에서만 돈다.
   */
  readonly resetSequence = new ResetSequence(
    [
      { block: ResetBlock.TIMER, reset: () => this.timer.reset() },
      // TICK은 watchdog 레지스터다. TIMER가 알람을 지운 뒤, watchdog을 리셋하기 전에 박자를 리셋값으로 돌린다
      { reset: () => this.tickGenerator.reset() },
      { reset: () => this.watchdog.reset() },
      { block: ResetBlock.RTC, reset: () => this.rtc.reset() },
      // DREQ는 주변장치가 내는 신호다. DMA 블록을 리셋해도 레벨은 그대로이고 칩 리셋만 내린다.
      { reset: () => this.dreq.reset() },
      { block: ResetBlock.DMA, reset: () => this.dma.reset() },
      { block: ResetBlock.PIO0, reset: () => this.pio[0].reset() },
      { block: ResetBlock.PIO1, reset: () => this.pio[1].reset() },
      { block: ResetBlock.USBCTRL, reset: () => this.usbCtrl.reset() },
      { block: ResetBlock.ADC, reset: () => this.adc.reset() },
      { block: ResetBlock.PWM, reset: () => this.pwm.reset() },
      { block: ResetBlock.UART0, reset: () => this.uart[0].reset() },
      { block: ResetBlock.UART1, reset: () => this.uart[1].reset() },
      { block: ResetBlock.SPI0, reset: () => this.spi[0].reset() },
      { block: ResetBlock.SPI1, reset: () => this.spi[1].reset() },
      { block: ResetBlock.I2C0, reset: () => this.i2c[0].reset() },
      { block: ResetBlock.I2C1, reset: () => this.i2c[1].reset() },
      { reset: () => this.sio.reset() },
      // 발진기·PLL을 먼저 돌리고 CLOCKS가 주파수를 다시 정해 리스너에 알린다. 칩 dormant도 여기서 풀린다.
      // PLL 블록만 리셋하면 클록은 다시 계산하지 않는다. 리셋한 PLL은 0 Hz라 RPClocks가 마지막 값을 유지하고,
      // 펌웨어가 PLL 레지스터를 다시 쓰면 그때 계산한다.
      { reset: () => this.xosc.reset() },
      { reset: () => this.rosc.reset() },
      { block: ResetBlock.PLL_SYS, reset: () => this.pllSys.reset() },
      { block: ResetBlock.PLL_USB, reset: () => this.pllUsb.reset() },
      { reset: () => this.clocks.reset() },
      { reset: () => this.resets.reset() },
      { reset: () => this.psm.reset() },
      { block: ResetBlock.BUSCTRL, reset: () => this.busCtrl.reset() },
      { block: ResetBlock.SYSCFG, reset: () => this.sysCfg.reset() },
      // QSPI·XIP 경로는 bootrom과 부트 2단계가 리셋 상태를 전제로 설정한다.
      { reset: () => this.xipCtrl.reset() },
      { reset: () => this.ssi.reset() },
      { block: ResetBlock.IO_QSPI, reset: () => this.ioQspi.reset() },
      { block: ResetBlock.PADS_QSPI, reset: () => this.padsQspi.reset() },
      // PADS_BANK0와 IO_BANK0는 짝이다. GPIO pad 레지스터는 PADS_BANK0 블록이다.
      // - IO_BANK0만 리셋하면 pad는 그대로다.
      // - PADS_BANK0만 리셋하면 pad 레지스터에 리셋값을 쓴 것처럼 돌아간다.
      // - 둘을 함께 리셋하면 RPIO.reset()이 pad와 CTRL·인터럽트를 함께 맞춘다.
      {
        block: ResetBlock.PADS_BANK0,
        reset: (mask) => {
          this.padsBank0.reset();
          if (!has(mask, ResetBlock.IO_BANK0)) {
            this.padsBank0.resetGpioPads();
          }
        },
      },
      {
        block: ResetBlock.IO_BANK0,
        reset: (mask) => this.ioBank0.reset(has(mask, ResetBlock.PADS_BANK0)),
      },
      {
        reset: () => {
          this.currentCore = this.core;
        },
      },
      { reset: () => this.cores[0].reset() },
      { reset: () => this.cores[1].reset() },
      // 모델에 바뀌는 상태가 없어 아무것도 하지 않는다
      { block: ResetBlock.JTAG, reset: () => {} },
      { block: ResetBlock.SYSINFO, reset: () => {} },
      { block: ResetBlock.TBMAN, reset: () => {} },
    ],
    [
      // 리셋한 SSI·IO_QSPI·pad로 CS 레벨을 다시 계산해 flash에 알린다
      (mask) => {
        if (has(mask, ResetBlock.IO_QSPI) || has(mask, ResetBlock.PADS_QSPI)) {
          this.ssi.updateChipSelect();
        }
      },
      // 리셋한 PLL이 clk_sys의 소스였으면 클록 복구가 멈춤을 판정해야 한다. PLL은 리셋 중에 알리지 않는다.
      (mask) => {
        if (has(mask, ResetBlock.PLL_SYS) || has(mask, ResetBlock.PLL_USB)) {
          this.clocks.pllReset();
        }
      },
      // 블록 리셋으로 주변장치의 핀 출력이 바뀌었을 수 있다. 모든 핀을 다시 평가해 바뀐 핀의 리스너와 입력에 알린다.
      // IO_BANK0 리셋이 이미 맞춘 핀은 값이 같아 아무 일도 하지 않는다.
      () => this.gpioOutputSources.outputChanged(ALL_GPIO_PINS),
    ],
  );

  /**
   * 폴트 접근 수. 버스는 미매핑 주소 접근, 32비트 비정렬 접근, XIP 미러 쓰기마다 1씩 올린다.
   * 코어의 LDRH·LDRSH·STRH는 홀수 주소에서 1 올린다.
   * 버스는 접근한 쪽(코어, DMA, GDB)을 가리지 않고 센다. 코어는 명령 하나 전후의 값을 비교해
   * 자기 접근의 폴트만 HardFault로 처리한다.
   */
  busFaults = 0;

  // BKPT 명령이 부른다. UDF와 정의되지 않은 명령은 HardFault로 진입하며 이 훅을 부르지 않는다.
  // oxlint-disable-next-line eslint/no-unused-vars
  public onBreak = (code: number) => {};

  constructor(readonly clock: IClock = new SimulationClock()) {
    this.reset();
  }

  // loadBootrom()을 부른 적이 있다. bootrom이 없으면 core1은 0번지의 빈 벡터로 시작하므로 실행하지 않는다.
  private bootromLoaded = false;

  loadBootrom(bootromData: Uint32Array) {
    this.bootrom.set(bootromData);
    this.bootromLoaded = true;
    this.reset();
  }

  /** core1이 실행 대상에서 빠져 있다. bootrom을 싣지 않았거나 PSM `FRCE_OFF.PROC1`이 잡고 있다. */
  get core1Held() {
    return !this.bootromLoaded || this.psm.core1Held;
  }

  /**
   * bootrom을 건너뛰고 flash 시작 주소(`0x10000000`)의 부트 2단계부터 실행하도록 준비한다.
   * bootrom이 부트 2단계로 넘어가기 전에 하는 설정 중 아래 세 가지를 대신 한다.
   * - RESETS `RESET`에서 TIMER·IO_QSPI·PADS_QSPI의 리셋을 푼다. 다른 블록은 리셋 상태(표 203 리셋값)로 둔다.
   * - IO_QSPI `GPIO_QSPI_SS_CTRL`의 FUNCSEL을 0(`xip_ss_n`)으로 써서 SS를 SSI에 연결한다.
   * - SSI `SER`에 1을 써서 슬레이브 0을 선택한다.
   *
   * 리셋 상태(FUNCSEL 0x1f, `SER` 0)에서는 SS가 high로 남아 flash가 SSI 명령을 받지 못한다.
   * 근거는 `docs/design/03-ssi-flash.md`의 "bootrom을 건너뛰는 경우"에 있다.
   *
   * LR은 0으로 둔다. bootrom은 LR 0으로 부트 2단계에 들어가고, 부트 2단계는 LR이 0이면 flash의 벡터 테이블로
   * 넘어간다. 0이 아니면 그 주소로 돌아간다(pico-sdk `exit_from_boot2`).
   */
  bootFromFlash() {
    // 1→0 쓰기라 블록을 리셋하지 않는다
    this.resets.writeUint32(
      RESETS_RESET,
      this.resets.readUint32(RESETS_RESET) & ~BOOTROM_UNRESET_BLOCKS,
    );
    this.ioQspi.writeUint32(IO_QSPI_SS_CTRL, 0);
    this.ssi.writeUint32(SSI_SER, 1);
    this.core.LR = 0;
    this.core.PC = FLASH_START_ADDRESS;
  }

  /**
   * 칩을 전원 인가 리셋(POR) 상태로 돌린다. 리셋 종류(RUN·watchdog)별 범위 차이는 모델링하지 않는다.
   * - 메모리(SRAM, USB DPRAM)와 flash 데이터는 그대로다. flash 칩은 휘발성 상태만 지운다.
   * - VREG_AND_CHIP_RESET은 바꾸지 않는다. 리셋 원인은 `vregAndChipReset.chipReset()`이 정한다.
   * - 주변장치가 예약한 시계 알람은 취소한다. 외부 입력(GPIO 외부 구동, ADC 채널 값, 콜백)은 그대로다.
   */
  reset() {
    this.resetSequence.resetChip();
  }

  /** 내부용. `CoreScheduler.setDebugHalted()`가 부른다. 디버그 모드를 따르는 watchdog·TIMER에 알린다. */
  debugHaltChanged() {
    this.watchdog.updateRunning();
    this.timer.updateDebugPause();
  }

  /** `core`의 PPB. PPB는 코어마다 하나다. */
  ppbFor(core: CortexM0Core) {
    return core.index === 0 ? this.ppb : this.ppb1;
  }

  readUint32(address: number) {
    return this.bus.readUint32(address);
  }

  /** @deprecated `clocks.update()`를 쓴다. */
  updateClocks() {
    this.clocks.update();
  }

  /** @deprecated `clocks.onChange('sys', listener)`를 쓴다. 해제 함수를 돌려준다. */
  addClockListener(listener: ClockListener) {
    return this.clocks.onChange('sys', listener);
  }

  findPeripheral(address: number) {
    return this.bus.findPeripheral(address);
  }

  readUint16(address: number) {
    return this.bus.readUint16(address);
  }

  readUint8(address: number) {
    return this.bus.readUint8(address);
  }

  writeUint32(address: number, value: number) {
    this.bus.writeUint32(address, value);
  }

  writeUint8(address: number, value: number) {
    this.bus.writeUint8(address, value);
  }

  writeUint16(address: number, value: number) {
    this.bus.writeUint16(address, value);
  }

  get gpioValues() {
    const { gpio } = this;
    let result = 0;
    for (let gpioIndex = 0; gpioIndex < gpio.length; gpioIndex++) {
      if (gpio[gpioIndex].inputValue) {
        result |= 1 << gpioIndex;
      }
    }
    return result;
  }

  /** 주변장치 IRQ 라인. 두 코어의 NVIC에 같은 라인으로 들어간다(§2.3.2). */
  setInterrupt(irq: number, value: boolean) {
    this.cores[0].nvic.setLine(irq, value);
    this.cores[1].nvic.setLine(irq, value);
  }

  /**
   * `core`가 명령 하나를 실행할 때까지 실행 순서를 진행한다. 그 사이 다른 코어의 차례가 오면 그 코어도 실행한다.
   * 시계는 진행하지 않는다. GDB 단일 단계 실행이 한 번에 고른 코어의 PC가 한 명령 진행한다고 가정한다.
   * `core`가 실행 대상이 아니면(WFI·WFE·lockup) 그 코어의 `executeInstruction()`을 한 번 부른다.
   * 리셋으로 잡혀 있는 core1과 디버거가 멈춘 코어(`scheduler.debugHalted`)는 실행하지 않는다.
   */
  step(core: CortexM0Core = this.core) {
    this.scheduler.step(core);
  }

  /**
   * `core`만 명령 하나를 실행한다. 다른 코어는 멈춰 있다. 시계는 진행하지 않는다.
   * GDB가 한 스레드만 단계 실행할 때(`vCont;s:N`) 쓴다. 실행한 코어는 그만큼 다른 코어보다 앞선다.
   * `core`가 실행 대상이 아니면(WFI·WFE·lockup) 그 코어의 `executeInstruction()`을 한 번 부른다.
   * 리셋으로 잡혀 있는 core1과 디버거가 멈춘 코어(`scheduler.debugHalted`)는 실행하지 않는다.
   */
  stepAlone(core: CortexM0Core) {
    this.scheduler.stepAlone(core);
  }
}
