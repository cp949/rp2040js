// usb 시험이 함께 쓰는 USBCTRL 레지스터 주소, MAIN_CTRL·SIE_CTRL 비트, 원자적 별칭 오프셋과 NAK 장치.
// 값은 RP2040 데이터시트 §4.1(USB)의 레지스터 표를 따른다. 시험 전용이라 `src`의 공개 진입점에서 내보내지 않는다.
import { USBDevice } from '../src/usb/usb-device.js';

export const USBCTRL_REGS = 0x50110000;
export const MAIN_CTRL = USBCTRL_REGS + 0x40;
export const SIE_CTRL = USBCTRL_REGS + 0x4c;
export const SIE_STATUS = USBCTRL_REGS + 0x50;
export const BUFF_STATUS = USBCTRL_REGS + 0x58;
export const INTR = USBCTRL_REGS + 0x8c;

export const ATOMIC_SET = 0x2000;
export const ATOMIC_CLEAR = 0x3000;

export const MAIN_CTRL_CONTROLLER_EN = 1 << 0;
export const MAIN_CTRL_HOST_NDEVICE = 1 << 1;

/** 모든 요청에 NAK로 응답하는 최소 장치 */
export function nakDevice(): USBDevice {
  const nak = () => ({ status: 'nak' as const });
  return {
    address: 0,
    handleSetupPacket: nak,
    handleDataOut: nak,
    handleDataIn: nak,
    onReset: () => {},
  };
}
