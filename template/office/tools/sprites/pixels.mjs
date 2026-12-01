import { readFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

export const palette = JSON.parse(readFileSync(new URL('./palette.json', import.meta.url), 'utf8'));
const swatches = ['000000', ...Object.values(palette)];
const indexes = new Map(Object.keys(palette).map((key, index) => [key, index + 1]));
// Keep the original PNG palette byte-for-byte for bitmaps using only its colors.
const originalPaletteEnd = indexes.get('wood') + 1;

export class Bitmap {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.data = new Uint8Array(w * h);
  }

  dot(x, y, color) {
    const ink = color === null ? 0 : indexes.get(color);
    if (ink === undefined) throw new Error(`Unknown color: ${color}`);
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.data[y * this.w + x] = ink;
  }

  rect(x, y, w, h, color) {
    for (let row = y; row < y + h; row++)
      for (let col = x; col < x + w; col++) this.dot(col, row, color);
  }

  box(x, y, w, h, color, edge = 'ink') {
    this.rect(x, y, w, h, edge);
    this.rect(x + 1, y + 1, w - 2, h - 2, color);
  }

  line(x, y, endX, endY, color) {
    const dx = Math.abs(endX - x);
    const dy = -Math.abs(endY - y);
    const sx = x < endX ? 1 : -1;
    const sy = y < endY ? 1 : -1;
    let err = dx + dy;
    while (true) {
      this.dot(x, y, color);
      if (x === endX && y === endY) break;
      const twice = err * 2;
      if (twice >= dy) { err += dy; x += sx; }
      if (twice <= dx) { err += dx; y += sy; }
    }
  }

  art(x, y, rows, legend) {
    rows.forEach((row, dy) => {
      [...row].forEach((key, dx) => {
        if (key !== '.') this.dot(x + dx, y + dy, legend[key]);
      });
    });
  }

  oval(x, y, w, h, fill, edge) {
    const inside = (col, row) => ((col + 0.5 - w / 2) / (w / 2)) ** 2
      + ((row + 0.5 - h / 2) / (h / 2)) ** 2 <= 1;
    this.mask(x, y, w, h, inside, fill, edge);
  }

  poly(points, fill, edge = null) {
    const left = Math.min(...points.map(([x]) => x));
    const right = Math.max(...points.map(([x]) => x));
    const top = Math.min(...points.map(([, y]) => y));
    const bottom = Math.max(...points.map(([, y]) => y));
    const inside = (x, y) => {
      const px = x + left + 0.5;
      const py = y + top + 0.5;
      let hit = false;
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % points.length];
        if ((ay > py) !== (by > py) && px < ax + (bx - ax) * (py - ay) / (by - ay)) hit = !hit;
      }
      return hit;
    };
    this.mask(left, top, right - left, bottom - top, inside, fill, edge);
  }

  mask(x, y, w, h, inside, fill, edge) {
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        if (!inside(col, row)) continue;
        const border = edge && (!inside(col - 1, row) || !inside(col + 1, row)
          || !inside(col, row - 1) || !inside(col, row + 1));
        this.dot(x + col, y + row, border ? edge : fill);
      }
    }
  }

  paste(source, x, y, scale = 1) {
    for (let row = 0; row < source.h; row++) {
      for (let col = 0; col < source.w; col++) {
        const pixel = source.data[row * source.w + col];
        if (!pixel) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const destX = x + col * scale + dx;
            const destY = y + row * scale + dy;
            if (destX >= 0 && destY >= 0 && destX < this.w && destY < this.h)
              this.data[destY * this.w + destX] = pixel;
          }
        }
      }
    }
  }

  png() {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(this.w, 0);
    header.writeUInt32BE(this.h, 4);
    header[8] = 8;
    header[9] = 3;
    const colors = this.data.some(pixel => pixel >= originalPaletteEnd)
      ? swatches : swatches.slice(0, originalPaletteEnd);
    const rows = Buffer.alloc((this.w + 1) * this.h);
    for (let y = 0; y < this.h; y++) {
      rows.set(this.data.subarray(y * this.w, (y + 1) * this.w), y * (this.w + 1) + 1);
    }
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('PLTE', Buffer.from(colors.join('').replaceAll('#', ''), 'hex')),
      chunk('tRNS', Buffer.from([0])),
      chunk('IDAT', deflateSync(rows, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
