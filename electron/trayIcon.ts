import { nativeImage, NativeImage } from 'electron';
import zlib from 'zlib';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRGBAtoPNG(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < stride; x++) {
      raw[y * (stride + 1) + 1 + x] = rgba[y * stride + x];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function setPixel(
  rgba: Uint8Array,
  size: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number
): void {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const idx = (y * size + x) * 4;
  rgba[idx] = r;
  rgba[idx + 1] = g;
  rgba[idx + 2] = b;
  rgba[idx + 3] = a;
}

function drawRoundedBar(
  rgba: Uint8Array,
  size: number,
  cx: number,
  halfH: number,
  halfW: number,
  r: number,
  g: number,
  b: number
): void {
  const cy = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.abs(x + 0.5 - cx);
      const dy = Math.abs(y + 0.5 - cy);
      if (dx <= halfW && dy <= halfH) {
        // rounded end-caps
        const capY = Math.max(0, dy - (halfH - halfW));
        const dist = Math.hypot(dx, capY);
        if (dist <= halfW + 0.4) {
          const alpha = Math.round(Math.min(1, Math.max(0, halfW + 0.4 - dist)) * 255);
          if (alpha > 15) setPixel(rgba, size, x, y, r, g, b, alpha);
        }
      }
    }
  }
}

export function createTrayIcon(recording: boolean): NativeImage {
  // 36x36 @2x => 18x18 logical macOS menu bar icon
  const size = 36;
  const rgba = new Uint8Array(size * size * 4);

  // Minimal 3-bar audio wave emblem (template when idle; all red when recording, since a
  // non-template dark icon disappears on a dark menu bar)
  const bars: [number, number][] = [
    [10, 6.5],
    [18, 11.5],
    [26, 8.0],
  ];
  const [r, g, b] = recording ? [229, 72, 62] : [0, 0, 0];
  for (const [cx, halfH] of bars) {
    drawRoundedBar(rgba, size, cx, halfH, 2.2, r, g, b);
  }

  if (recording) {
    // Crisp crimson dot in bottom-right corner
    const dotCx = 28.5;
    const dotCy = 27.5;
    const dotR = 5.2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x + 0.5 - dotCx, y + 0.5 - dotCy);
        if (d > dotR && d <= dotR + 2) {
          setPixel(rgba, size, x, y, 0, 0, 0, 0);
        } else if (d <= dotR) {
          const alpha = Math.round(Math.min(1, Math.max(0, dotR - d + 0.5)) * 255);
          setPixel(rgba, size, x, y, r, g, b, alpha);
        }
      }
    }
  }

  const png = encodeRGBAtoPNG(size, size, rgba);
  const img = nativeImage.createFromBuffer(png, { scaleFactor: 2.0 });
  if (!recording) {
    img.setTemplateImage(true);
  }
  return img;
}
