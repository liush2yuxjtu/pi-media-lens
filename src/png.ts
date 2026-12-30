import { deflateSync } from "node:zlib";
import type { AudioEvent, VisualChangeEvent } from "./types.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Encodes an RGB24 pixel buffer (width * height * 3 bytes) into a valid PNG buffer.
 */
export function encodeRgbPng(rgb: Uint8Array, width: number, height: number): Buffer {
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expectedBytes = width * height * 3;
  if (rgb.length < expectedBytes) {
    throw new Error(`RGB buffer too small: got ${rgb.length}, expected ${expectedBytes}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // default filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    const srcStart = y * stride;
    raw.set(rgb.subarray(srcStart, srcStart + stride), rowStart + 1);
  }

  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface PngHeaderInfo {
  valid: boolean;
  width: number;
  height: number;
}

/**
 * Validates PNG signature, IHDR dimensions, and trailing IEND marker.
 */
export function inspectPngBuffer(buf: Buffer): PngHeaderInfo {
  if (buf.length < 33) {
    return { valid: false, width: 0, height: 0 };
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { valid: false, width: 0, height: 0 };
  }
  const ihdrType = buf.subarray(12, 16).toString("ascii");
  if (ihdrType !== "IHDR") {
    return { valid: false, width: 0, height: 0 };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const iendMarker = Buffer.from("IEND", "ascii");
  const hasIend = buf.lastIndexOf(iendMarker) >= 24;
  return {
    valid: width > 0 && height > 0 && hasIend,
    width,
    height,
  };
}

/**
 * Minimal 5x7 bitmap font for crisp timestamp and badge annotations without libfreetype/drawtext.
 */
const FONT_5X7: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  s: ["00000", "00000", "01110", "10000", "01110", "00001", "11110"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "#": ["01010", "11111", "01010", "01010", "11111", "01010", "00000"],
  "[": ["01110", "01000", "01000", "01000", "01000", "01000", "01110"],
  "]": ["01110", "00010", "00010", "00010", "00010", "00010", "01110"],
  "/": ["00001", "00010", "00100", "00100", "01000", "10000", "00000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

type RgbColor = readonly [number, number, number];

class RgbCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, bg: RgbColor) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    this.fillRect(0, 0, width, height, bg);
  }

  setPixel(x: number, y: number, color: RgbColor): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const idx = (y * this.width + x) * 3;
    this.data[idx] = color[0];
    this.data[idx + 1] = color[1];
    this.data[idx + 2] = color[2];
  }

  fillRect(x: number, y: number, w: number, h: number, color: RgbColor): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      let idx = (py * this.width + x0) * 3;
      for (let px = x0; px < x1; px++) {
        this.data[idx] = color[0];
        this.data[idx + 1] = color[1];
        this.data[idx + 2] = color[2];
        idx += 3;
      }
    }
  }

  blitRgb(src: Uint8Array, srcW: number, srcH: number, dstX: number, dstY: number): void {
    for (let y = 0; y < srcH; y++) {
      const py = dstY + y;
      if (py < 0 || py >= this.height) continue;
      const srcRow = y * srcW * 3;
      const dstRow = (py * this.width + dstX) * 3;
      const copyW = Math.min(srcW, this.width - dstX);
      if (copyW <= 0) continue;
      this.data.set(src.subarray(srcRow, srcRow + copyW * 3), dstRow);
    }
  }

  drawText(text: string, x: number, y: number, color: RgbColor, scale = 2): void {
    let cursorX = x;
    for (let i = 0; i < text.length; i++) {
      const raw = text[i];
      const glyph = FONT_5X7[raw] ?? FONT_5X7[raw.toUpperCase()] ?? FONT_5X7[" "];
      for (let gy = 0; gy < 7; gy++) {
        const row = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if (row[gx] === "1") {
            this.fillRect(cursorX + gx * scale, y + gy * scale, scale, scale, color);
          }
        }
      }
      cursorX += 6 * scale;
    }
  }
}

export interface ContactSheetFrameInput {
  index: number;
  timestampSec: number;
  rgb: Uint8Array;
  audioActive: boolean;
  hasVisualChange: boolean;
}

export interface BuildContactSheetOptions {
  frames: ContactSheetFrameInput[];
  tileWidth: number;
  tileHeight: number;
  windowStartSec: number;
  windowEndSec: number;
  audioEvents: AudioEvent[];
  visualChanges: VisualChangeEvent[];
}

export interface BuiltContactSheet {
  png: Buffer;
  width: number;
  height: number;
  cols: number;
  rows: number;
}

/**
 * Builds a timestamp-labeled contact sheet PNG with optional audio/visual timeline strip.
 * Runs purely in TypeScript + node:zlib so it works reliably even when ffmpeg lacks drawtext.
 */
export function buildContactSheetPng(opts: BuildContactSheetOptions): BuiltContactSheet {
  const { frames, tileWidth, tileHeight, windowStartSec, windowEndSec, audioEvents, visualChanges } = opts;
  const count = frames.length;
  if (count === 0) {
    throw new Error("Cannot build contact sheet with zero frames");
  }

  const cols = count === 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const pad = 10;
  const headerH = 24;
  const cellW = tileWidth;
  const cellH = tileHeight + headerH;
  const timelineH = audioEvents.length > 0 || visualChanges.length > 0 ? 44 : 0;

  const canvasW = pad + cols * (cellW + pad);
  const canvasH = pad + rows * (cellH + pad) + (timelineH > 0 ? timelineH + pad : 0);

  const bg: RgbColor = [20, 22, 27];
  const headerBg: RgbColor = [34, 38, 46];
  const headerAudioBg: RgbColor = [78, 48, 18];
  const borderCol: RgbColor = [62, 68, 82];
  const textWhite: RgbColor = [242, 245, 250];
  const badgeAudio: RgbColor = [255, 196, 61];
  const badgeVisual: RgbColor = [76, 217, 255];

  const canvas = new RgbCanvas(canvasW, canvasH, bg);

  for (let i = 0; i < count; i++) {
    const frame = frames[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + pad);

    canvas.fillRect(x - 1, y - 1, cellW + 2, cellH + 2, borderCol);
    canvas.fillRect(x, y, cellW, headerH, frame.audioActive ? headerAudioBg : headerBg);

    const label = `#${frame.index} ${frame.timestampSec.toFixed(2)}s`;
    canvas.drawText(label, x + 6, y + 5, textWhite, 2);

    let badgeX = x + 6 + (label.length + 1) * 12;
    if (frame.audioActive && badgeX + 60 <= x + cellW - 4) {
      canvas.drawText("[SND]", badgeX, y + 5, badgeAudio, 2);
      badgeX += 6 * 12;
    }
    if (frame.hasVisualChange && badgeX + 60 <= x + cellW - 4) {
      canvas.drawText("[CHG]", badgeX, y + 5, badgeVisual, 2);
    }

    canvas.blitRgb(frame.rgb, tileWidth, tileHeight, x, y + headerH);
  }

  if (timelineH > 0) {
    const barX = pad;
    const barY = pad + rows * (cellH + pad);
    const barW = canvasW - pad * 2;
    const span = Math.max(0.001, windowEndSec - windowStartSec);

    canvas.fillRect(barX, barY, barW, timelineH, [28, 31, 38]);
    canvas.drawText(`TIMELINE ${windowStartSec.toFixed(2)}s-${windowEndSec.toFixed(2)}s`, barX + 6, barY + 5, [190, 198, 212], 1);
    canvas.drawText("AUDIO", barX + barW - 96, barY + 5, badgeAudio, 1);
    canvas.drawText("CHG", barX + barW - 42, barY + 5, badgeVisual, 1);

    const trackX = barX + 8;
    const trackY = barY + 20;
    const trackW = Math.max(20, barW - 16);
    const trackH = 14;
    canvas.fillRect(trackX, trackY, trackW, trackH, [48, 52, 64]);

    const toPx = (t: number) =>
      trackX + Math.round(Math.max(0, Math.min(1, (t - windowStartSec) / span)) * (trackW - 1));

    for (const ev of audioEvents) {
      const sx = toPx(ev.startSec);
      const ex = Math.max(sx + 3, toPx(ev.endSec));
      canvas.fillRect(sx, trackY + 2, ex - sx, trackH - 4, badgeAudio);
    }

    for (const vc of visualChanges) {
      const vx = toPx(vc.timestampSec);
      canvas.fillRect(vx - 1, trackY - 2, 3, trackH + 4, badgeVisual);
    }

    for (const f of frames) {
      const fx = toPx(f.timestampSec);
      canvas.fillRect(fx, trackY + trackH + 1, 2, 4, textWhite);
    }
  }

  return {
    png: encodeRgbPng(canvas.data, canvasW, canvasH),
    width: canvasW,
    height: canvasH,
    cols,
    rows,
  };
}
