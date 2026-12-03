// pwm 시험이 함께 쓰는 PWM 레지스터 주소, 원자적 별칭 오프셋, CSR 비트.
// 값은 RP2040 데이터시트 PWM 장의 레지스터 표를 따른다. 원자적 별칭 오프셋은 §2.1.2를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.

export const PWM_BASE = 0x40050000;
export const CH0_CSR = PWM_BASE + 0x00;
export const CH0_DIV = PWM_BASE + 0x04;
export const CH0_CTR = PWM_BASE + 0x08;
export const CH0_CC = PWM_BASE + 0x0c;
export const CH0_TOP = PWM_BASE + 0x10;
export const CH1_CSR = PWM_BASE + 0x14;
export const CH1_TOP = PWM_BASE + 0x24;
export const PWM_EN = PWM_BASE + 0xa0;
export const PWM_INTR = PWM_BASE + 0xa4;
export const PWM_INTE = PWM_BASE + 0xa8;
export const PWM_INTF = PWM_BASE + 0xac;
export const PWM_INTS = PWM_BASE + 0xb0;

export const ATOMIC_XOR = 0x1000;
export const ATOMIC_SET = 0x2000;
export const ATOMIC_CLEAR = 0x3000;

/* CH0_CSR bits */
export const CSR_PH_ADV = 1 << 7;
export const CSR_PH_RET = 1 << 6;
export const CSR_EN = 1 << 0;
export const CSR_PH_CORRECT = 1 << 1;
export const CSR_A_INV = 1 << 2;
export const CSR_B_INV = 1 << 3;
