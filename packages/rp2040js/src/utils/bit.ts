export function bit(n: number) {
  return 1 << n;
}

export function s32(n: number) {
  return n | 0;
}

export function u32(n: number) {
  return n >>> 0;
}

/** 32비트 값의 비트 순서를 뒤집는다. 결과는 부호 없는 수다. */
export function bitReverse(x: number) {
  x = ((x & 0x55555555) << 1) | ((x & 0xaaaaaaaa) >>> 1);
  x = ((x & 0x33333333) << 2) | ((x & 0xcccccccc) >>> 2);
  x = ((x & 0x0f0f0f0f) << 4) | ((x & 0xf0f0f0f0) >>> 4);
  x = ((x & 0x00ff00ff) << 8) | ((x & 0xff00ff00) >>> 8);
  x = ((x & 0x0000ffff) << 16) | ((x & 0xffff0000) >>> 16);
  return x >>> 0;
}

/** 16비트 값의 두 바이트를 맞바꾼다. */
export function swap16(value: number) {
  return ((value & 0xff) << 8) | ((value >>> 8) & 0xff);
}

/** 32비트 값의 네 바이트 순서를 뒤집는다. 결과는 부호 없는 수다. */
export function swap32(value: number) {
  return (
    (((value & 0x000000ff) << 24) |
      ((value & 0x0000ff00) << 8) |
      ((value & 0x00ff0000) >>> 8) |
      ((value >>> 24) & 0xff)) >>>
    0
  );
}
