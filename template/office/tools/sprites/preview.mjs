import { Bitmap } from './pixels.mjs';

// 3×5 lettering stays crisp alongside the nearest-neighbor 4× sprite samples.
const font = {
  A: [2, 5, 7, 5, 5], B: [6, 5, 6, 5, 6], C: [3, 4, 4, 4, 3],
  D: [6, 5, 5, 5, 6], E: [7, 4, 6, 4, 7], F: [7, 4, 6, 4, 4],
  G: [3, 4, 5, 5, 3], H: [5, 5, 7, 5, 5], I: [7, 2, 2, 2, 7],
  J: [1, 1, 1, 5, 2], K: [5, 5, 6, 5, 5], L: [4, 4, 4, 4, 7],
  M: [5, 7, 7, 5, 5], N: [5, 7, 7, 7, 5], O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4], Q: [2, 5, 5, 7, 3], R: [6, 5, 6, 5, 5],
  S: [3, 4, 2, 1, 6], T: [7, 2, 2, 2, 2], U: [5, 5, 5, 5, 7],
  V: [5, 5, 5, 5, 2], W: [5, 5, 7, 7, 5], X: [5, 5, 2, 5, 5],
  Y: [5, 5, 2, 2, 2], Z: [7, 1, 2, 4, 7], '4': [5, 5, 7, 1, 1],
  '-': [0, 0, 7, 0, 0], ' ': [0, 0, 0, 0, 0],
};

function label(b, words, x, y, color, scale = 2) {
  for (const letter of words.replaceAll('_', ' ').toUpperCase()) {
    font[letter].forEach((bits, row) => {
      for (let col = 0; col < 3; col++)
        if (bits & (4 >> col)) b.rect(x + col * scale, y + row * scale, scale, scale, color);
    });
    x += 4 * scale;
  }
}

export function makePreview(characters, effects, tiles, items) {
  const pad = 24;
  const catW = 800;
  const catStart = 110;
  const rowHeight = 148;
  const catEnd = catStart + characters[0][1].length * rowHeight;
  const fxStart = catEnd + 52;
  const tileStart = fxStart + 162;
  const w = pad * 2 + catW * characters.length;
  const h = tileStart + 196;
  const b = new Bitmap(w, h);
  b.rect(0, 0, w, h, 'deepBlue');
  b.rect(pad, 22, w - pad * 2, 46, 'ink');
  label(b, 'Agent Office', pad + 12, 33, 'white', 4);
  label(b, '4x sprite contact sheet', pad + 241, 36, 'sky', 3);

  characters.forEach(([id, animations], col) => {
    const x = pad + col * catW;
    b.rect(x, 76, catW - 8, 32, 'ink');
    label(b, id, x + 8, 83, 'gold', 4);
    animations.forEach(([name, frames], row) => {
      const y = catStart + row * rowHeight;
      b.rect(x, y, catW - 8, rowHeight - 4, row % 2 ? 'blue' : 'graphite');
      label(b, name, x + 8, y + 5, 'white');
      frames.forEach((sample, i) => {
        b.paste(sample, x + i * 132, y + 15, 4);
      });
    });
  });

  label(b, 'Effects', pad, catEnd + 14, 'gold', 4);
  effects.forEach(([name, frames], i) => {
    const x = pad + i * 290;
    b.rect(x, fxStart, 282, 90, 'graphite');
    label(b, name, x + 8, fxStart + 8, 'white');
    frames.forEach((sample, col) => b.paste(sample, x + 5 + col * 68, fxStart + 24, 4));
  });

  label(b, 'Office tiles', pad, tileStart - 36, 'gold', 4);
  Object.entries(items).forEach(([name, [sx, sy, tw, th]], i) => {
    const x = pad + i * 182;
    const tile = new Bitmap(tw, th);
    for (let y = 0; y < th; y++) {
      tile.data.set(tiles.data.subarray((sy + y) * tiles.w + sx, (sy + y) * tiles.w + sx + tw), y * tw);
    }
    b.rect(x, tileStart, 174, 163, 'graphite');
    label(b, name, x + 8, tileStart + 8, 'white');
    b.paste(tile, x + Math.floor((174 - tw * 4) / 2), tileStart + 24, 4);
  });
  return b;
}
