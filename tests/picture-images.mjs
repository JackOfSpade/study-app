// Tiny valid images built byte by byte, for the picture tests.
// ---- tiny valid images, built byte by byte
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) =>
  Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const png = (w, h) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    u32(13),
    Buffer.from("IHDR"),
    u32(w),
    u32(h),
    Buffer.from([8, 2, 0, 0, 0]),
    u32(0),
  ]);
export const jpeg = (w, h) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    // an APP0 segment first, so the parser must skip a segment
    Buffer.from([0xff, 0xe0]),
    u16(6),
    Buffer.from("JFI\0"),
    Buffer.from([0xff, 0xc0]),
    u16(11),
    Buffer.from([8]),
    u16(h),
    u16(w),
    Buffer.from([1, 1, 0x11, 0]),
    Buffer.from([0xff, 0xd9]),
  ]);
const riff = (kind, data) =>
  Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("WEBP"),
    Buffer.from(kind),
    Buffer.from([data.length & 255, data.length >> 8, 0, 0]),
    data,
  ]);
const le24 = (n) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255]);
export const webpLossy = (w, h) =>
  riff(
    "VP8 ",
    Buffer.concat([
      Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]),
      Buffer.from([w & 255, w >> 8, h & 255, h >> 8]),
      Buffer.alloc(8),
    ]),
  );
export const webpLossless = (w, h) => {
  const a = w - 1;
  const b = h - 1;
  return riff(
    "VP8L",
    Buffer.from([
      0x2f,
      a & 255,
      ((a >> 8) & 0x3f) | ((b & 3) << 6),
      (b >> 2) & 255,
      (b >> 10) & 15,
      0,
      0,
      0,
    ]),
  );
};
export const webpExtended = (w, h) =>
  riff(
    "VP8X",
    Buffer.concat([Buffer.alloc(4), le24(w - 1), le24(h - 1), Buffer.alloc(8)]),
  );
