// uart 시험이 함께 쓰는 UART0 레지스터 오프셋, UARTCR·UARTDMACR 비트와 DMA 채널 0 레지스터 주소.
// 값은 RP2040 데이터시트 UART 장과 DMA 장의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.

export const UARTIBRD = 0x24;
export const UARTFBRD = 0x28;
export const OFFSET_UARTLCR_H = 0x2c;
export const UARTCR = 0x30;
export const UARTDMACR = 0x48;

// UARTCR·UARTDMACR 비트
export const UARTEN = 1 << 0;
export const TXE = 1 << 8;
export const RXE = 1 << 9;
export const RXDMAE = 1 << 0;
export const TXDMAE = 1 << 1;
export const DMAONERR = 1 << 2;

export const UART0_DR = 0x40034000;
export const DMA_CH0_READ_ADDR = 0x50000000;
export const DMA_CH0_WRITE_ADDR = 0x50000004;
export const DMA_CH0_TRANS_COUNT = 0x50000008;
export const DMA_CH0_CTRL_TRIG = 0x5000000c;
export const DMA_EN = 1 << 0;
export const DMA_INCR_READ = 1 << 4;
export const DMA_INCR_WRITE = 1 << 5;
export const DMA_TREQ_SEL_SHIFT = 15;
export const DMA_BUSY = 1 << 24;
export const DEST_ADDR = 0x20001000;
