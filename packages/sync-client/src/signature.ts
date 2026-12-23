export interface Point {
  x: number;
  y: number;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const adler32 = (bytes: Uint8Array) => {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};
const uint32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/**
 * Draws a signature as a black and white PNG. It runs in plain JavaScript, so it gives the same picture on every phone
 * and needs no native code. The pixels are stored without compression: a signature is about 15 KB.
 */
export function signaturePng(strokes: Point[][], width: number, height: number, pen = 1.6): Uint8Array {
  const stride = Math.ceil(width / 8) + 1;
  const raw = new Uint8Array(stride * height).fill(255);
  for (let y = 0; y < height; y++) raw[y * stride] = 0;
  const dot = (cx: number, cy: number) => {
    for (let y = Math.max(0, Math.floor(cy - pen)); y <= Math.min(height - 1, Math.ceil(cy + pen)); y++)
      for (let x = Math.max(0, Math.floor(cx - pen)); x <= Math.min(width - 1, Math.ceil(cx + pen)); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= pen * pen) raw[y * stride + 1 + (x >> 3)]! &= ~(128 >> (x & 7));
  };
  for (const stroke of strokes)
    stroke.forEach((point, i) => {
      const from = stroke[i - 1] ?? point;
      const steps = Math.max(1, Math.ceil(Math.hypot(point.x - from.x, point.y - from.y)));
      for (let s = 0; s <= steps; s++)
        dot(from.x + ((point.x - from.x) * s) / steps, from.y + ((point.y - from.y) * s) / steps);
    });

  const zlib: number[] = [0x78, 0x01];
  for (let at = 0; at < raw.length; at += 65535) {
    const block = raw.subarray(at, at + 65535);
    zlib.push(
      at + 65535 >= raw.length ? 1 : 0,
      block.length & 255,
      block.length >> 8,
      ~block.length & 255,
      (~block.length >> 8) & 255,
    );
    for (const byte of block) zlib.push(byte);
  }
  zlib.push(...uint32(adler32(raw)));
  const chunk = (name: string, data: number[]) => {
    const body = Uint8Array.from([...Array.from(name, (c) => c.charCodeAt(0)), ...data]);
    return [...uint32(data.length), ...body, ...uint32(crc32(body))];
  };
  return Uint8Array.from([
    137,
    80,
    78,
    71,
    13,
    10,
    26,
    10,
    ...chunk('IHDR', [...uint32(width), ...uint32(height), 1, 0, 0, 0, 0]),
    ...chunk('IDAT', zlib),
    ...chunk('IEND', []),
  ]);
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Reads the base64 text the camera returns. */
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/^data:[^,]*,/, '').replaceAll(/[^A-Za-z0-9+/]/g, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let at = 0;
  for (const char of clean) {
    buffer = ((buffer << 6) | BASE64.indexOf(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) bytes[at++] = (buffer >> (bits -= 8)) & 255;
  }
  return bytes;
}
