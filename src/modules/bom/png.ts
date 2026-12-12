// A small PNG decoder, enough for BOM's radar images (non-interlaced, palette or
// 8-bit RGB/RGBA). Returns RGBA pixels.

import { inflateSync } from 'node:zlib';

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row by row. */
  rgba: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PALETTE = 3;
const RGB = 2;
const RGBA = 6;

export function decodePng(png: Buffer): DecodedPng {
  if (png.length < 8 || !png.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const data: Buffer[] = [];
  for (let o = 8; o + 8 <= png.length; ) {
    const length = png.readUInt32BE(o);
    const type = png.toString('latin1', o + 4, o + 8);
    const chunk = png.subarray(o + 8, o + 8 + length);
    o += 12 + length;
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
      if (chunk[12] !== 0) throw new Error('Interlaced PNGs are not supported');
    } else if (type === 'PLTE') palette = chunk;
    else if (type === 'tRNS') transparency = chunk;
    else if (type === 'IDAT') data.push(chunk);
    else if (type === 'IEND') break;
  }

  const channels = colorType === PALETTE ? 1 : colorType === RGB ? 3 : colorType === RGBA ? 4 : 0;
  if (!channels || (colorType !== PALETTE && bitDepth !== 8) || ![1, 2, 4, 8].includes(bitDepth)) {
    throw new Error(`Unsupported PNG format (colour type ${colorType}, ${bitDepth}-bit)`);
  }
  if (colorType === PALETTE && !palette) throw new Error('PNG has no palette');

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel / 8); // bytes per pixel for filtering
  const raw = inflateSync(Buffer.concat(data));
  if (raw.length < height * (stride + 1)) throw new Error('PNG data is truncated');

  const rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    unfilter(filter, line, prev, bpp);
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      if (colorType === PALETTE) {
        const perByte = 8 / bitDepth;
        const shift = 8 - bitDepth * ((x % perByte) + 1);
        const index = (line[Math.floor(x / perByte)]! >> shift) & ((1 << bitDepth) - 1);
        rgba[out] = palette![index * 3] ?? 0;
        rgba[out + 1] = palette![index * 3 + 1] ?? 0;
        rgba[out + 2] = palette![index * 3 + 2] ?? 0;
        rgba[out + 3] = transparency && index < transparency.length ? transparency[index]! : 255;
      } else {
        const i = x * channels;
        rgba[out] = line[i]!;
        rgba[out + 1] = line[i + 1]!;
        rgba[out + 2] = line[i + 2]!;
        rgba[out + 3] = channels === 4 ? line[i + 3]! : 255;
      }
    }
    prev = line;
  }
  return { width, height, rgba };
}

function unfilter(filter: number, line: Uint8Array, prev: Uint8Array, bpp: number): void {
  for (let i = 0; i < line.length; i++) {
    const a = i >= bpp ? line[i - bpp]! : 0;
    const b = prev[i]!;
    const c = i >= bpp ? prev[i - bpp]! : 0;
    let add: number;
    switch (filter) {
      case 0:
        return;
      case 1:
        add = a;
        break;
      case 2:
        add = b;
        break;
      case 3:
        add = (a + b) >> 1;
        break;
      case 4: {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        break;
      }
      default:
        throw new Error(`Bad PNG filter ${filter}`);
    }
    line[i] = (line[i]! + add) & 0xff;
  }
}
