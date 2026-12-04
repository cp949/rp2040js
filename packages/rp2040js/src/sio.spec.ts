import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDriver } from '../test-utils/create-test-driver.js';
import { ICortexTestDriver } from '../test-utils/test-driver.js';
import { MockClock } from './clock/mock-clock.js';
import { RP2040, SIO_START_ADDRESS } from './rp2040.js';
import { opcodeLDRimm } from './utils/assembler.js';

//Hardware Divider registers absolute address
const SIO_DIV_UDIVIDEND = SIO_START_ADDRESS + 0x060; //  Divider unsigned dividend
const SIO_DIV_UDIVISOR = SIO_START_ADDRESS + 0x064; //  Divider unsigned divisor
const SIO_DIV_SDIVIDEND = SIO_START_ADDRESS + 0x068; //  Divider signed dividend
const SIO_DIV_SDIVISOR = SIO_START_ADDRESS + 0x06c; //  Divider signed divisor
const SIO_DIV_QUOTIENT = SIO_START_ADDRESS + 0x070; //  Divider result quotient
const SIO_DIV_REMAINDER = SIO_START_ADDRESS + 0x074; //Divider result remainder
const SIO_DIV_CSR = SIO_START_ADDRESS + 0x078;

//SPINLOCK
const SIO_SPINLOCK10 = SIO_START_ADDRESS + 0x128;
const SIO_SPINLOCKST = SIO_START_ADDRESS + 0x5c;

describe('RPSIO', () => {
  let cpu: ICortexTestDriver;

  beforeEach(async () => {
    cpu = await createTestDriver();
  });

  afterEach(async () => {
    await cpu.tearDown();
  });

  describe('Hardware Divider', () => {
    it('should perform a signed hardware divider 123456 / -321 = -384 REM 192', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, 123456);
      expect(await cpu.readInt32(SIO_DIV_SDIVIDEND)).toEqual(123456);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, -321);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(3);
      expect(await cpu.readInt32(SIO_DIV_SDIVISOR)).toEqual(-321);
      expect(await cpu.readInt32(SIO_DIV_REMAINDER)).toEqual(192);
      expect(await cpu.readInt32(SIO_DIV_QUOTIENT)).toEqual(-384);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(1);
    });

    it('should perform a signed hardware divider -3000 / 2 = -1500 REM 0', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, -3000);
      expect(await cpu.readInt32(SIO_DIV_SDIVIDEND)).toEqual(-3000);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, 2);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(3);
      expect(await cpu.readInt32(SIO_DIV_SDIVISOR)).toEqual(2);
      expect(await cpu.readInt32(SIO_DIV_REMAINDER)).toEqual(0);
      expect(await cpu.readInt32(SIO_DIV_QUOTIENT)).toEqual(-1500);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(1);
    });

    it('should perform an unsigned hardware divider 123456 / 321 = 384 REM 192', async () => {
      await cpu.writeUint32(SIO_DIV_UDIVIDEND, 123456);
      await cpu.writeUint32(SIO_DIV_UDIVISOR, 321);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(3);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(192);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(384);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(1);
    });

    it('should perform a division, store the result, do another division then restore the previously stored result ', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, 123456);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, -321);
      const remainder = await cpu.readInt32(SIO_DIV_REMAINDER);
      const quotient = await cpu.readInt32(SIO_DIV_QUOTIENT);
      expect(remainder).toEqual(192);
      expect(quotient).toEqual(-384);
      await cpu.writeUint32(SIO_DIV_UDIVIDEND, 123);
      await cpu.writeUint32(SIO_DIV_UDIVISOR, 7);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(4);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(17);
      await cpu.writeUint32(SIO_DIV_REMAINDER, remainder);
      await cpu.writeUint32(SIO_DIV_QUOTIENT, quotient);
      expect(await cpu.readUint32(SIO_DIV_CSR)).toEqual(3);
      expect(await cpu.readInt32(SIO_DIV_REMAINDER)).toEqual(192);
      expect(await cpu.readInt32(SIO_DIV_QUOTIENT)).toEqual(-384);
    });

    it('should perform an unsigned division by zero 123456 / 0 = 0xffffffff REM 123456', async () => {
      await cpu.writeUint32(SIO_DIV_UDIVIDEND, 123456);
      await cpu.writeUint32(SIO_DIV_UDIVISOR, 0);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(123456);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(0xffffffff);
    });

    it('should perform an unsigned division by zero 0x80000000 / 0 = 0xffffffff REM 0x80000000', async () => {
      await cpu.writeUint32(SIO_DIV_UDIVIDEND, 0x80000000);
      await cpu.writeUint32(SIO_DIV_UDIVISOR, 0);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(0x80000000);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(0xffffffff);
    });

    it('should perform a signed division by zero 3000 / 0 = -1 REM 3000', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, 3000);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, 0);
      expect(await cpu.readInt32(SIO_DIV_REMAINDER)).toEqual(3000);
      expect(await cpu.readInt32(SIO_DIV_QUOTIENT)).toEqual(-1);
    });

    it('should perform a signed division by zero -3000 / 0 = 1 REM -3000', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, -3000);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, 0);
      expect(await cpu.readInt32(SIO_DIV_REMAINDER)).toEqual(-3000);
      expect(await cpu.readInt32(SIO_DIV_QUOTIENT)).toEqual(1);
    });

    it('should perform a signed division 0x80000000 / 2 = 0xc0000000 REM 0', async () => {
      await cpu.writeUint32(SIO_DIV_SDIVIDEND, 0x80000000);
      await cpu.writeUint32(SIO_DIV_SDIVISOR, 2);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(0);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(0xc0000000);
    });

    it('should perform an unsigned division 0x80000000 / 2 = 0x40000000 REM 0', async () => {
      await cpu.writeUint32(SIO_DIV_UDIVIDEND, 0x80000000);
      await cpu.writeUint32(SIO_DIV_UDIVISOR, 2);
      expect(await cpu.readUint32(SIO_DIV_REMAINDER)).toEqual(0);
      expect(await cpu.readUint32(SIO_DIV_QUOTIENT)).toEqual(0x40000000);
    });
  });

  it('should unlock, lock and check lock status of spinlock10', async () => {
    await cpu.writeUint32(SIO_SPINLOCK10, 0x00000001); //ensure the spinlock is released
    expect(await cpu.readUint32(SIO_SPINLOCK10)).toEqual(1024); // lock spinlock, return 1<<spinlock num if previously unlocked
    expect(await cpu.readUint32(SIO_SPINLOCKST)).toEqual(1024); //bit mask of all spinlocks, locked=1<<spinlock
    expect(await cpu.readUint32(SIO_SPINLOCK10)).toEqual(0); //0=already locked
    expect(await cpu.readUint32(SIO_SPINLOCKST)).toEqual(1024);
    await cpu.writeUint32(SIO_SPINLOCK10, 0x00000001); //release the spinlock
    expect(await cpu.readUint32(SIO_SPINLOCKST)).toEqual(0);
  });
});

// bootrom은 GPIO_HI_IN의 QSPI SS 비트로 BOOTSEL 버튼을 판정한다(§2.8.1).
// SS pad는 리셋 때 pull-up이라 외부 구동이 없으면 1로 읽혀야 flash 부팅을 한다(표 356 PUE 리셋값 1).
describe('SIO GPIO_HI_IN', () => {
  const GPIO_HI_IN = SIO_START_ADDRESS + 0x008;
  const QSPI_SS = 1 << 1;

  it('QSPI SS는 외부 구동이 없으면 pad pull-up으로 1을 읽고 외부에서 low로 구동하면 0을 읽는다', () => {
    const rp2040 = new RP2040();
    expect(rp2040.readUint32(GPIO_HI_IN) & QSPI_SS).toBe(QSPI_SS);
    rp2040.qspi[1].setInputValue(false);
    expect(rp2040.readUint32(GPIO_HI_IN) & QSPI_SS).toBe(0);
  });
});

// 표 29~36(50~51쪽): GPIO_HI_OUT·GPIO_HI_OE와 SET·CLR·XOR 별칭은 QSPI IO0..5, 비트 5:0만 쓴다.
describe('SIO GPIO_HI_OUT·GPIO_HI_OE', () => {
  const HI_OUT = SIO_START_ADDRESS + 0x030;
  const HI_OUT_SET = SIO_START_ADDRESS + 0x034;
  const HI_OUT_CLR = SIO_START_ADDRESS + 0x038;
  const HI_OUT_XOR = SIO_START_ADDRESS + 0x03c;
  const HI_OE = SIO_START_ADDRESS + 0x040;
  const HI_OE_SET = SIO_START_ADDRESS + 0x044;
  const HI_OE_CLR = SIO_START_ADDRESS + 0x048;
  const HI_OE_XOR = SIO_START_ADDRESS + 0x04c;

  it.each([
    ['GPIO_HI_OUT', HI_OUT, HI_OUT_SET, HI_OUT_CLR, HI_OUT_XOR],
    ['GPIO_HI_OE', HI_OE, HI_OE_SET, HI_OE_CLR, HI_OE_XOR],
  ])('%s는 비트 5:0만 저장한다', (_name, reg, set, clr, xor) => {
    const rp2040 = new RP2040();
    rp2040.writeUint32(reg, 0xffffffff);
    expect(rp2040.readUint32(reg)).toBe(0x3f);

    rp2040.writeUint32(reg, 0);
    rp2040.writeUint32(set, 0xffffff0f);
    expect(rp2040.readUint32(reg)).toBe(0x0f);

    rp2040.writeUint32(clr, 0xffffffff);
    expect(rp2040.readUint32(reg)).toBe(0);

    rp2040.writeUint32(xor, 0xffffffc5);
    expect(rp2040.readUint32(reg)).toBe(0x05);
  });
});

// 경고를 console로 바로 쓰면 rp2040.logger 설정으로 끌 수 없어 출력이 쌓인다.
describe('구현하지 않은 SIO 주소', () => {
  // SPINLOCK31(0x17c) 다음 주소. SIO 레지스터 목록(§2.3.1.12)에 없다.
  const UNMAPPED = SIO_START_ADDRESS + 0x180;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('읽기·쓰기 경고를 console 대신 rp2040.logger로 보낸다', () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rp2040 = new RP2040();
    const warnings: string[] = [];
    rp2040.logger = {
      debug() {},
      info() {},
      error() {},
      warn(component, message) {
        warnings.push(`${component}: ${message}`);
      },
    };

    expect(rp2040.readUint32(UNMAPPED)).toBe(0xffffffff);
    rp2040.writeUint32(UNMAPPED, 0x1234);

    expect(consoleWarn).not.toHaveBeenCalled();
    expect(warnings).toEqual([
      'SIO: Read from invalid SIO address: 180',
      'SIO: Write to invalid SIO address: 180, value=1234',
    ]);
  });
});

describe('RPSIO: 스핀락 31이 비트 31을 켜도 부호 없는 값으로 읽는다', () => {
  const SIO_SPINLOCK31 = SIO_START_ADDRESS + 0x17c;

  it('SPINLOCK31을 읽어 잠그면 비트 31을 부호 없는 값으로 돌려준다', () => {
    const rp2040 = new RP2040();
    expect(rp2040.readUint32(SIO_SPINLOCK31)).toBe(0x80000000);
  });

  it('SPINLOCK31이 잠기면 SPINLOCK_ST의 비트 31을 부호 없이 읽는다', () => {
    const rp2040 = new RP2040();
    rp2040.readUint32(SIO_SPINLOCK31);
    expect(rp2040.readUint32(SIO_SPINLOCKST)).toBe(0x80000000);
  });
});

// GPIO_IN·GPIO_HI_IN은 레지스터 하나로 핀 전체를 읽는다. 읽기 알림도 레지스터 단위이며 핀을 구분하지 않는다.
describe('SIO GPIO_IN 읽기 알림', () => {
  const GPIO_IN = SIO_START_ADDRESS + 0x004;
  const GPIO_HI_IN = SIO_START_ADDRESS + 0x008;
  const GPIO_OUT = SIO_START_ADDRESS + 0x010;

  it('GPIO_IN을 읽을 때마다 리스너를 부른다', () => {
    const rp2040 = new RP2040();
    const reads: string[] = [];
    rp2040.sio.addGpioInReadListener((register) => reads.push(register));
    rp2040.readUint32(GPIO_IN);
    rp2040.readUint32(GPIO_IN);
    expect(reads).toEqual(['GPIO_IN', 'GPIO_IN']);
  });

  it('GPIO_HI_IN을 읽으면 레지스터 이름을 GPIO_HI_IN으로 알린다', () => {
    const rp2040 = new RP2040();
    const reads: string[] = [];
    rp2040.sio.addGpioInReadListener((register) => reads.push(register));
    rp2040.readUint32(GPIO_HI_IN);
    expect(reads).toEqual(['GPIO_HI_IN']);
  });

  it('입력 레지스터가 아닌 SIO 레지스터를 읽으면 알리지 않는다', () => {
    const rp2040 = new RP2040();
    const listener = vi.fn();
    rp2040.sio.addGpioInReadListener(listener);
    rp2040.readUint32(GPIO_OUT);
    rp2040.readUint32(SIO_START_ADDRESS); // CPUID
    expect(listener).not.toHaveBeenCalled();
  });

  it('해제 함수를 부르면 이후 읽기를 알리지 않는다', () => {
    const rp2040 = new RP2040();
    const listener = vi.fn();
    const remove = rp2040.sio.addGpioInReadListener(listener);
    rp2040.readUint32(GPIO_IN);
    expect(remove()).toBe(true);
    rp2040.readUint32(GPIO_IN);
    rp2040.readUint32(GPIO_HI_IN);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('리스너가 여럿이면 모두 부르고 하나만 해제할 수 있다', () => {
    const rp2040 = new RP2040();
    const first = vi.fn();
    const second = vi.fn();
    const removeFirst = rp2040.sio.addGpioInReadListener(first);
    rp2040.sio.addGpioInReadListener(second);
    rp2040.readUint32(GPIO_IN);
    removeFirst();
    rp2040.readUint32(GPIO_IN);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('리스너가 있어도 없어도 같은 값을 읽는다', () => {
    const rp2040 = new RP2040();
    rp2040.gpio[3].setInputValue(true);
    rp2040.gpio[17].setInputValue(true);
    rp2040.qspi[1].setInputValue(false);
    const gpioWithout = rp2040.readUint32(GPIO_IN);
    const hiWithout = rp2040.readUint32(GPIO_HI_IN);
    expect(gpioWithout).toBe((1 << 3) | (1 << 17));

    const remove = rp2040.sio.addGpioInReadListener(() => {});
    expect(rp2040.readUint32(GPIO_IN)).toBe(gpioWithout);
    expect(rp2040.readUint32(GPIO_HI_IN)).toBe(hiWithout);
    remove();
    expect(rp2040.readUint32(GPIO_IN)).toBe(gpioWithout);
  });

  it('리스너 안에서 읽은 코어 번호와 시각이 읽은 명령의 것이다', () => {
    const clock = new MockClock();
    const rp2040 = new RP2040(clock);
    const seen: { core: number; nanos: number }[] = [];
    rp2040.sio.addGpioInReadListener(() => {
      seen.push({ core: rp2040.currentCore.index, nanos: clock.nanos });
    });
    clock.advance(5); // 5 µs
    // core1이 LDR로 GPIO_IN을 읽는다. 명령은 RAM에 쓴다.
    const core1 = rp2040.cores[1];
    core1.registers[1] = SIO_START_ADDRESS;
    rp2040.writeUint16(0x20000000, opcodeLDRimm(0, 1, 0x004));
    core1.PC = 0x20000000;
    core1.executeInstruction();
    rp2040.readUint32(GPIO_IN); // 명령 밖 호스트 읽기는 core0이다
    expect(seen).toEqual([
      { core: 1, nanos: 5000 },
      { core: 0, nanos: 5000 },
    ]);
  });
});
