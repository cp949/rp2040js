import { describe, expect, it, vi } from 'vitest';
import { BasePeripheral } from './peripherals/peripheral.js';
import { RP2040 } from './rp2040.js';
import { opcodeBX, opcodeMOVS, opcodeNOP, opcodePOP, opcodePUSH } from './utils/assembler.js';

const r0 = 0;
const r4 = 4;
const lr = 14;

const VTOR = 0xe000ed08;
const NVIC_ISER = 0xe000e100;
const NVIC_ICER = 0xe000e180;
const NVIC_ISPR = 0xe000e200;
const NVIC_ICPR = 0xe000e280;

/**
 * 0x10 창 버스 쓰기는 flash를 바꾸지 않으므로(`docs/design/02-bus.md`) 벡터 테이블과 처리기 코드는 flash 배열에 직접 쓴다.
 */
function writeFlash32(rp2040: RP2040, address: number, value: number) {
  rp2040.flashView.setUint32(address - 0x10000000, value, true);
}

function writeFlash16(rp2040: RP2040, address: number, value: number) {
  rp2040.flashView.setUint16(address - 0x10000000, value, true);
}

describe('RP2040', () => {
  it(`should initialize PC and SP according to bootrom's vector table`, () => {
    const rp2040 = new RP2040();
    rp2040.loadBootrom(new Uint32Array([0x20041f00, 0xee]));
    expect(rp2040.core.SP).toEqual(0x20041f00);
    expect(rp2040.core.PC).toEqual(0xee);
  });

  describe('IO Register Writes', () => {
    it('should replicate 8-bit values four times', () => {
      const rp2040 = new RP2040();
      const testPeripheral = new BasePeripheral(rp2040, 'TestPeripheral');
      const writeUint32 = vi.spyOn(testPeripheral, 'writeUint32');
      rp2040.peripherals[0x10] = testPeripheral;
      rp2040.writeUint8(0x10123, 0x534);
      expect(writeUint32).toHaveBeenCalledWith(0x120, 0x34343434);
    });

    it('should replicate 16-bit values twice', () => {
      const rp2040 = new RP2040();
      const testPeripheral = new BasePeripheral(rp2040, 'TestPeripheral');
      const writeUint32 = vi.spyOn(testPeripheral, 'writeUint32');
      rp2040.peripherals[0x10] = testPeripheral;
      rp2040.writeUint16(0x10123, 0x12345678);
      expect(writeUint32).toHaveBeenCalledWith(0x120, 0x56785678);
    });

    it('should support atomic I/O register write addresses', () => {
      const rp2040 = new RP2040();
      const testPeripheral = new BasePeripheral(rp2040, 'TestAtomic');
      vi.spyOn(testPeripheral, 'readUint32').mockReturnValue(0xff);
      const writeUint32 = vi.spyOn(testPeripheral, 'writeUint32');
      rp2040.peripherals[0x10] = testPeripheral;
      rp2040.writeUint32(0x11120, 0x0f);
      expect(writeUint32).toHaveBeenCalledWith(0x120, 0xf0);
    });
  });

  describe('Memory access bounds', () => {
    const regions = [
      { name: 'SRAM', end: 0x20042000 },
      { name: 'flash', end: 0x11000000 },
      { name: 'USB DPRAM', end: 0x50101000 },
    ];

    function createRP2040() {
      const rp2040 = new RP2040();
      rp2040.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      return rp2040;
    }

    it('비정렬 하프워드 쓰기를 두 워드로 나눠도 0x10 창은 flash를 바꾸지 않는다', () => {
      const rp2040 = createRP2040();
      rp2040.writeUint16(0x10000003, 0xbeef);
      expect(rp2040.flash[3]).toEqual(0xff);
      expect(rp2040.flash[4]).toEqual(0xff);
      expect(rp2040.busFaults).toBe(0);
    });

    it.each(regions.filter(({ name }) => name !== 'flash'))(
      'should access the last word of $name',
      ({ end }) => {
        const rp2040 = createRP2040();
        rp2040.writeUint32(end - 4, 0x12345678);
        expect(rp2040.readUint32(end - 4)).toEqual(0x12345678);
        expect(rp2040.readUint16(end - 2)).toEqual(0x1234);
      },
    );

    it('flash 마지막 워드는 읽을 수 있고 0x10 창 쓰기는 바꾸지 않는다', () => {
      const rp2040 = createRP2040();
      rp2040.flashView.setUint32(0xfffffc, 0x12345678, true);
      rp2040.writeUint32(0x10fffffc, 0xdeadbeef);
      expect(rp2040.readUint32(0x10fffffc)).toEqual(0x12345678);
      expect(rp2040.readUint16(0x10fffffe)).toEqual(0x1234);
    });

    it.each(regions)('should not throw on accesses running past the end of $name', ({ end }) => {
      const rp2040 = createRP2040();
      for (let address = end - 3; address < end; address++) {
        expect(() => rp2040.readUint16(address)).not.toThrow();
        expect(() => rp2040.writeUint16(address, 0)).not.toThrow();
        expect(() => rp2040.readUint32(address)).not.toThrow();
        expect(() => rp2040.writeUint32(address, 0)).not.toThrow();
      }
    });
  });

  describe('부트 ROM 쓰기', () => {
    // 데이터시트 §2.6.1: ROM 쓰기는 효과가 없고 버스 폴트도 없다
    it('32비트 쓰기는 ROM 내용을 바꾸지 않는다', () => {
      const rp2040 = new RP2040();
      rp2040.loadBootrom(new Uint32Array([0x20041f00, 0xee, 0x11223344]));
      rp2040.writeUint32(0x8, 0xdeadbeef);
      expect(rp2040.readUint32(0x8)).toEqual(0x11223344);
    });

    it('8비트·16비트 쓰기는 ROM 내용을 바꾸지 않는다', () => {
      const rp2040 = new RP2040();
      rp2040.loadBootrom(new Uint32Array([0x20041f00, 0xee, 0x11223344]));
      rp2040.writeUint8(0x9, 0xaa);
      rp2040.writeUint16(0xa, 0xbbbb);
      expect(rp2040.readUint32(0x8)).toEqual(0x11223344);
    });
  });

  describe('SRAM 비스트라이프 미러', () => {
    // 0x20000000의 시스템 워드 n은 뱅크 n%4의 n/4번째 워드이고(표 154),
    // 0x21000000 + 뱅크*0x10000의 미러는 그 뱅크를 순서대로 본다(§2.6.2).
    function createRP2040() {
      const rp2040 = new RP2040();
      rp2040.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      return rp2040;
    }

    it('스트라이프 주소에 쓴 32비트 값을 뱅크 0 미러에서 읽는다', () => {
      const rp2040 = createRP2040();
      rp2040.writeUint32(0x20000010, 0x12345678);
      expect(rp2040.readUint32(0x21000004)).toEqual(0x12345678);
    });

    it('뱅크 1 미러에 쓴 32비트 값을 스트라이프 주소에서 읽는다', () => {
      const rp2040 = createRP2040();
      rp2040.writeUint32(0x21010000, 0xcafebabe);
      expect(rp2040.readUint32(0x20000004)).toEqual(0xcafebabe);
      expect(rp2040.readUint32(0x21000000)).toEqual(0);
    });

    it('미러에서 8비트 읽기·쓰기는 같은 바이트를 가리킨다', () => {
      const rp2040 = createRP2040();
      // 뱅크 2, 워드 0, 바이트 1 → 시스템 워드 2, 바이트 1
      rp2040.writeUint8(0x21020001, 0xab);
      expect(rp2040.readUint8(0x20000009)).toEqual(0xab);
      rp2040.writeUint8(0x20000008, 0xcd);
      expect(rp2040.readUint8(0x21020000)).toEqual(0xcd);
    });

    it('미러에서 16비트 읽기·쓰기는 같은 하프워드를 가리킨다', () => {
      const rp2040 = createRP2040();
      // 뱅크 3, 워드 1, 상위 하프워드 → 시스템 워드 7, 상위 하프워드
      rp2040.writeUint16(0x21030006, 0xbeef);
      expect(rp2040.readUint16(0x2000001e)).toEqual(0xbeef);
      rp2040.writeUint16(0x2000001c, 0x1234);
      expect(rp2040.readUint16(0x21030004)).toEqual(0x1234);
    });

    it('미러 주소에서 명령을 페치해 실행한다', () => {
      const rp2040 = createRP2040();
      // 시스템 워드 1은 뱅크 1의 워드 0 → 미러 0x21010000
      rp2040.writeUint16(0x20000004, opcodeMOVS(r0, 42));
      rp2040.core.PC = 0x21010000;
      rp2040.step();
      expect(rp2040.core.registers[r0]).toEqual(42);
      expect(rp2040.core.PC).toEqual(0x21010002);
    });

    it('0x21040000 이상은 SRAM에 매핑하지 않는다', () => {
      const rp2040 = createRP2040();
      rp2040.writeUint32(0x21040000, 0x12345678);
      expect(rp2040.readUint32(0x21040000)).toEqual(0xffffffff);
      expect(rp2040.sram.every((byte) => byte === 0)).toBe(true);
    });
  });

  describe('exceptionEntry and exceptionReturn', () => {
    it('should execute an exception handler and return from it correctly', () => {
      const INT1 = 1 << 1;
      const INT1_HANDLER = 0x10000100;
      const EXC_INT1 = 16 + 1;
      const rp2040 = new RP2040();
      rp2040.core.SP = 0x20004000;
      rp2040.core.PC = 0x10004001;
      rp2040.core.registers[r0] = 0x44;
      rp2040.core.nvic.setPending(INT1);
      rp2040.core.nvic.enable(INT1);
      rp2040.core.interruptsUpdated = true;
      rp2040.writeUint32(VTOR, 0x10000000);
      writeFlash32(rp2040, 0x10000000 + EXC_INT1 * 4, INT1_HANDLER);
      writeFlash16(rp2040, INT1_HANDLER, opcodeMOVS(r0, 0x55));
      writeFlash16(rp2040, INT1_HANDLER + 2, opcodeBX(lr));
      // Exception handler should start at this point.
      rp2040.step(); // MOVS r0, 0x55
      expect(rp2040.core.IPSR).toEqual(EXC_INT1);
      expect(rp2040.core.PC).toEqual(INT1_HANDLER + 2);
      expect(rp2040.core.registers[r0]).toEqual(0x55);
      rp2040.step(); // BX lr
      // Exception handler should return at this point.
      expect(rp2040.core.PC).toEqual(0x10004000);
      expect(rp2040.core.registers[r0]).toEqual(0x44);
      expect(rp2040.core.IPSR).toEqual(0);
    });

    it('should return correctly from exception with POP {lr}', () => {
      const INT1 = 1 << 1;
      const INT1_HANDLER = 0x10000100;
      const EXC_INT1 = 16 + 1;
      const rp2040 = new RP2040();
      rp2040.core.SP = 0x20004000;
      rp2040.core.PC = 0x10004001;
      rp2040.core.registers[r4] = 105;
      rp2040.core.nvic.setPending(INT1);
      rp2040.core.nvic.enable(INT1);
      rp2040.core.interruptsUpdated = true;
      rp2040.writeUint32(VTOR, 0x10000000);
      writeFlash32(rp2040, 0x10000000 + EXC_INT1 * 4, INT1_HANDLER);
      writeFlash16(rp2040, INT1_HANDLER, opcodePUSH(true, 0b01110000));
      writeFlash16(rp2040, INT1_HANDLER + 2, opcodeMOVS(r4, 42));
      writeFlash16(rp2040, INT1_HANDLER + 4, opcodePOP(true, 0b01110000));
      // Exception handler should start at this point.
      rp2040.step(); // push {r4, r5, r6, lr}
      expect(rp2040.core.IPSR).toEqual(EXC_INT1);
      expect(rp2040.core.PC).toEqual(INT1_HANDLER + 2);
      rp2040.step(); // mov r4, 42
      expect(rp2040.core.registers[r4]).toEqual(42);
      rp2040.step(); // pop {r4, r5, r6, pc}
      // Exception handler should return at this point.
      expect(rp2040.core.PC).toEqual(0x10004000);
      expect(rp2040.core.registers[r4]).toEqual(105);
      expect(rp2040.core.IPSR).toEqual(0);
    });

    it('ISPR로 세운 소프트웨어 IRQ 31은 진입할 때 pending이 지워진다', () => {
      const INT31 = 1 << 31;
      const INT31_HANDLER = 0x10003100;
      const EXC_INT31 = 16 + 31;
      const rp2040 = new RP2040();
      rp2040.core.SP = 0x20004000;
      rp2040.core.PC = 0x10004001;
      rp2040.writeUint32(NVIC_ISPR, INT31); // Set IRQ31 to pending
      rp2040.core.nvic.enable(INT31);
      rp2040.core.interruptsUpdated = true;
      rp2040.writeUint32(VTOR, 0x10000000);
      writeFlash32(rp2040, 0x10000000 + EXC_INT31 * 4, INT31_HANDLER);
      writeFlash16(rp2040, INT31_HANDLER, opcodeNOP());
      expect(rp2040.core.nvic.pending).toEqual(INT31);
      // Exception handler should start at this point.
      rp2040.step(); // nop
      expect(rp2040.core.nvic.pending).toEqual(0); // interrupt flag has been cleared
      expect(rp2040.readUint32(NVIC_ISPR)).toEqual(0);
    });
  });

  describe('NVIC registers', () => {
    it('writing to NVIC_ISPR should set the corresponding pending interrupt bits', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.setPending(0x1);
      rp2040.writeUint32(NVIC_ISPR, 0x10);
      expect(rp2040.core.nvic.pending).toBe(0x11);
    });

    it('NVIC_ICPR 쓰기는 쓴 비트의 pending을 지운다', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.setPending(0xff00000f);
      rp2040.writeUint32(NVIC_ICPR, 0x1000000f);
      // 하드웨어 IRQ 0~3도 라인이 low라 지워진다. 라인이 high인 경우는 nvic.spec.ts가 확인한다.
      expect(rp2040.readUint32(NVIC_ISPR)).toBe(0xef000000);
    });

    it('writing to NVIC_ISER should set the corresponding enabled interrupt bits', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.enable(0x1);
      rp2040.writeUint32(NVIC_ISER, 0x10);
      expect(rp2040.core.nvic.enabled).toBe(0x11);
    });

    it('writing to NVIC_ICER should clear corresponding enabled interrupt bits', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.enable(0xff);
      rp2040.writeUint32(NVIC_ICER, 0x10);
      expect(rp2040.core.nvic.enabled).toBe(0xef);
    });

    it('reading from NVIC_ISER/NVIC_ICER should return the current enabled interrupt bits', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.enable(0x1);
      expect(rp2040.readUint32(NVIC_ISER)).toEqual(0x1);
      expect(rp2040.readUint32(NVIC_ICER)).toEqual(0x1);
    });

    it('reading from NVIC_ISPR/NVIC_ICPR should return the current enabled interrupt bits', () => {
      const rp2040 = new RP2040();
      rp2040.core.nvic.setPending(0x2);
      expect(rp2040.readUint32(NVIC_ISPR)).toEqual(0x2);
      expect(rp2040.readUint32(NVIC_ICPR)).toEqual(0x2);
    });

    it('should update the interrupt levels correctly when writing to NVIC_IPR3', () => {
      const rp2040 = new RP2040();
      // Set the priority of interrupt number 14 to 2
      rp2040.writeUint32(0xe000e40c, 0x00800000);
      const { nvic } = rp2040.core;
      expect(nvic.exceptionPriority(16 + 14)).toBe(2);
      // 이웃 IRQ는 리셋값 0을 유지한다
      expect(nvic.exceptionPriority(16 + 13)).toBe(0);
      expect(nvic.exceptionPriority(16 + 15)).toBe(0);
      expect(rp2040.readUint32(0xe000e40c)).toEqual(0x00800000);
    });

    it('should return the correct interrupt priorities when reading from NVIC_IPR5', () => {
      const rp2040 = new RP2040();
      // IRQ 0~20은 우선순위 1, IRQ 21은 2, IRQ 22~31은 3으로 쓴다
      for (let reg = 0; reg < 5; reg++) {
        rp2040.writeUint32(0xe000e400 + reg * 4, 0x40404040);
      }
      rp2040.writeUint32(0xe000e414, 0xc0c08040 | 0);
      rp2040.writeUint32(0xe000e418, 0xc0c0c0c0 | 0);
      rp2040.writeUint32(0xe000e41c, 0xc0c0c0c0 | 0);
      // IPR5는 IRQ 20(우선순위 1), 21(2), 22·23(3)이다
      expect(rp2040.readUint32(0xe000e414)).toEqual(0xc0c08040);
    });
  });
});
