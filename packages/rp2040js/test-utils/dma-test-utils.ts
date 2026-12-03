// dma 시험이 함께 쓰는 DMA 레지스터 주소, CTRL 필드 값과 전송 주소 상수.
// 값은 RP2040 데이터시트 §2.5(DMA)의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { bit } from '../src/utils/bit.js';

export const INTR = 0x50000400;

export const DMA_BASE = 0x50000000;

export const EN = bit(0);
export const DATA_SIZE_SHIFT = 2;
export const INCR_WRITE = bit(5);
export const INCR_READ = bit(4);
export const CHAIN_TO_SHIFT = 11;
export const TREQ_SEL_SHIFT = 15;
export const BUSY = bit(24);

export const TREQ_PERMANENT = 0x3f;

// 전송 원본·대상 RAM 주소
export const SRC = 0x20001000;
export const DST = 0x20002000;
export const TREQ_TIMER0 = 0x3b;
// 원자적 별칭 오프셋(데이터시트 §2.1.2)
export const ATOMIC_XOR = 0x1000;
export const ATOMIC_SET = 0x2000;
