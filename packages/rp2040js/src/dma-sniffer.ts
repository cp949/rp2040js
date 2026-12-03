// DMA sniffer(SNIFF_CTRL 0x434, SNIFF_DATA 0x438)의 레지스터와 CRC·SUM·EVEN 계산을 가진다.
// 채널·버스·칩 모델을 가져오지 않는다. 채널이 전송한 데이터를 `feed()`로 받는다.
// 규칙은 docs/design/24-dma-sniffer.md에 있다.
import { atomicUpdate } from './peripherals/peripheral.js';
import { bitReverse, swap16, swap32 } from './utils/bit.js';

const SNIFF_CTRL = 0x434; // Sniffer Control
const SNIFF_DATA = 0x438; // Data accumulator for sniff hardware

// SNIFF_CTRL 필드 (표 147). 비트 31:12는 예약이라 저장하지 않는다.
const SNIFF_CTRL_MASK = 0xfff;
const SNIFF_CTRL_EN = 1 << 0;
const SNIFF_CTRL_DMACH_SHIFT = 1;
const SNIFF_CTRL_DMACH_MASK = 0xf;
const SNIFF_CTRL_CALC_SHIFT = 5;
const SNIFF_CTRL_CALC_MASK = 0xf;
const SNIFF_CTRL_BSWAP = 1 << 9;
const SNIFF_CTRL_OUT_REV = 1 << 10;
const SNIFF_CTRL_OUT_INV = 1 << 11;

enum SniffCalc {
  CRC32 = 0,
  CRC32R = 1,
  CRC16 = 2,
  CRC16R = 3,
  Even = 14,
  Sum = 15,
}

const CRC32_POLY = 0x04c11db7; // IEEE 802.3
const CRC16_POLY = 0x1021; // CCITT

/** `bits`비트 폭 값의 비트 순서를 뒤집는다. */
function reverseBits(value: number, bits: number) {
  return bitReverse(value) >>> (32 - bits);
}

/** 상위 비트부터 `bits`비트를 CRC 레지스터(`width`비트)에 넣는다. */
function crcFeed(register: number, data: number, bits: number, width: number, poly: number) {
  const mask = width === 32 ? 0xffffffff : (1 << width) - 1;
  for (let i = bits - 1; i >= 0; i--) {
    const feedback = ((register >>> (width - 1)) ^ (data >>> i)) & 1;
    register = (register << 1) & mask;
    if (feedback) {
      register ^= poly;
    }
  }
  return register >>> 0;
}

function parity(value: number) {
  value ^= value >>> 16;
  value ^= value >>> 8;
  value ^= value >>> 4;
  value ^= value >>> 2;
  value ^= value >>> 1;
  return value & 1;
}

/** DMA sniffer의 SNIFF_CTRL·SNIFF_DATA 레지스터와 누산 계산. 채널이 옮긴 데이터를 `feed()`로 받는다. */
export class DMASniffer {
  private ctrl = 0;
  private data = 0;

  /** `offset`이 SNIFF_CTRL 또는 SNIFF_DATA인지(DMA 블록 안의 오프셋) */
  contains(offset: number) {
    return offset === SNIFF_CTRL || offset === SNIFF_DATA;
  }

  /** 두 레지스터를 리셋값(0)으로 되돌린다. */
  reset() {
    this.ctrl = 0;
    this.data = 0;
  }

  /** SNIFF_CTRL·SNIFF_DATA를 읽는다. `contains(offset)`이 참일 때만 부른다. */
  read(offset: number) {
    if (offset === SNIFF_CTRL) {
      return this.ctrl;
    }
    if (offset !== SNIFF_DATA) {
      return 0;
    }
    // OUT_REV·OUT_INV는 읽는 값만 바꾼다. 내부 누산값은 그대로 둔다(표 147).
    let value = this.data;
    if (this.ctrl & SNIFF_CTRL_OUT_REV) {
      value = bitReverse(value);
    }
    if (this.ctrl & SNIFF_CTRL_OUT_INV) {
      value = ~value >>> 0;
    }
    return value;
  }

  /** SNIFF_CTRL·SNIFF_DATA를 쓴다. `contains(offset)`이 참일 때만 부른다. */
  write(offset: number, value: number) {
    if (offset === SNIFF_CTRL) {
      this.ctrl = value & SNIFF_CTRL_MASK;
    } else if (offset === SNIFF_DATA) {
      this.data = value >>> 0;
    }
  }

  /**
   * SNIFF_DATA의 원자적 SET·CLR·XOR을 누산값에 바로 적용한다(데이터시트 §2.1.2).
   * 읽은 값으로 계산하면 OUT_REV·OUT_INV가 켜져 있을 때 변환된 값이 저장된다.
   * @returns SNIFF_DATA이면 처리하고 true, 아니면 아무것도 하지 않고 false
   */
  writeAtomic(offset: number, atomicType: number, value: number) {
    if (offset !== SNIFF_DATA) {
      return false;
    }
    this.data = atomicUpdate(this.data, atomicType, value) >>> 0;
    return true;
  }

  /**
   * 채널이 전송한 데이터를 누산한다(데이터시트 §2.5.5.2, 표 147·148).
   * 호출하는 쪽이 채널 CTRL.SNIFF_EN을 확인한다. 여기서는 sniffer 켜짐과 관찰 채널을 확인한다.
   *
   * 데이터시트에 없어 정한 가정:
   * - 8·16비트 전송은 전송한 크기(`bits`) 그대로 계산한다. 32비트로 넓히지 않는다.
   * - CRC32·CRC16은 상위 비트부터 넣는다. "R"은 전송 크기 안에서 비트를 뒤집어 넣는다.
   *   리틀 엔디언 바이트열을 전송 크기와 무관하게 같은 결과로 처리한다.
   * - CRC16은 SNIFF_DATA 하위 16비트를 레지스터로 쓰고 결과 상위 16비트를 0으로 둔다.
   * - EVEN은 시드의 비트 0에 데이터의 패리티를 더한다. 나머지 시드 비트는 버린다.
   * - 정의되지 않은 CALC 값(4~13)은 누산값을 바꾸지 않는다.
   * - BSWAP은 입력에 적용한다. §2.5.5.2는 byte swap을 결과 표시 변환으로 나열하지만 표 147 설명을 따른다.
   */
  feed(channelIndex: number, data: number, bits: number) {
    const ctrl = this.ctrl;
    if (
      !(ctrl & SNIFF_CTRL_EN) ||
      ((ctrl >>> SNIFF_CTRL_DMACH_SHIFT) & SNIFF_CTRL_DMACH_MASK) !== channelIndex
    ) {
      return;
    }
    if (ctrl & SNIFF_CTRL_BSWAP) {
      // 채널 BSWAP은 이미 적용된 뒤의 데이터다. 둘을 함께 켜면 원래 순서로 돌아간다.
      data = bits === 32 ? swap32(data) : bits === 16 ? swap16(data) : data;
    }
    const acc = this.data;
    switch ((ctrl >>> SNIFF_CTRL_CALC_SHIFT) & SNIFF_CTRL_CALC_MASK) {
      case SniffCalc.CRC32:
        this.data = crcFeed(acc, data, bits, 32, CRC32_POLY);
        break;
      case SniffCalc.CRC32R:
        this.data = crcFeed(acc, reverseBits(data, bits), bits, 32, CRC32_POLY);
        break;
      case SniffCalc.CRC16:
        this.data = crcFeed(acc & 0xffff, data, bits, 16, CRC16_POLY);
        break;
      case SniffCalc.CRC16R:
        this.data = crcFeed(acc & 0xffff, reverseBits(data, bits), bits, 16, CRC16_POLY);
        break;
      case SniffCalc.Even:
        this.data = (acc & 1) ^ parity(data);
        break;
      case SniffCalc.Sum:
        this.data = (acc + data) >>> 0;
        break;
    }
  }
}
