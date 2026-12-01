const snow = { base: 'white', dark: 'snowShadow', light: 'white', muzzle: 'white', nose: 'pink' };

export const poolCats = {
  'pool-cow': {
    ...snow, coat: 'cow', eye: 'mint', radius: 8, headY: 7, width: 17, fluff: 0,
  },
  'pool-orange': {
    coat: 'orange', base: 'orange', dark: 'orangeShadow', light: 'apricot', muzzle: 'white',
    eye: 'amber', nose: 'rose', socks: 'white', bib: true, stripe: 'rust',
    radius: 7, headY: 8, width: 15, fluff: 0,
  },
  'pool-tuxedo': {
    coat: 'tuxedo', base: 'blackFur', dark: 'blackFur', light: 'graphite', muzzle: 'white',
    eye: 'mint', nose: 'rose', socks: 'white', bib: true,
    radius: 8, headY: 7, width: 17, fluff: 0,
  },
  'pool-khaomanee': {
    ...snow, coat: 'white', eye: 'sky', otherEye: 'gold', radius: 9, headY: 6, width: 19, fluff: 2,
  },
  'pool-siamese': {
    coat: 'siamese', base: 'cream', dark: 'ivory', light: 'white', muzzle: 'seal',
    eye: 'sky', nose: 'graphite', socks: 'seal', points: 'seal',
    radius: 7, headY: 6, width: 13, fluff: 0,
  },
  'pool-mainecoon': {
    coat: 'mainecoon', base: 'brown', dark: 'seal', light: 'brownLight', muzzle: 'cream',
    eye: 'amber', nose: 'rose', stripe: 'seal', tufts: true,
    radius: 11, headY: 4, width: 24, fluff: 4,
  },
};

export function poolEar(fur, side) {
  return fur.points ?? (fur.coat === 'cow' && side === -1 ? 'blackFur' : fur.base);
}

const shortTail = [
  '.......oo..',
  '......occo.',
  '.....ocmco.',
  '.....olbo..',
  '....obmbo..',
  '....olbo...',
  '...obmbo...',
  '...olco....',
  'oooobbbo...',
  'obbbbbo....',
  'obbbbo.....',
  '.oooo......',
];
const bushyTail = [
  '.......oo..',
  '......obbo.',
  '.....olbbo.',
  '....obmmbo.',
  '....olbbbo.',
  '...olbbbbo.',
  '...obmmbo..',
  '...olbbbo..',
  '..olbbbbbo.',
  '..obmmmbbo.',
  '..olbbbbo..',
  '.olbbbbbo..',
  '.obmmmbo...',
  '.olbbbbo...',
  'olbbbbo....',
  'obbooo.....',
  '.oo........',
];

export function poolTail(b, x, y, fur, flick, left) {
  const color = fur.points ?? fur.base;
  const rows = fur.tufts ? bushyTail : shortTail;
  const art = left ? rows.map(row => [...row].reverse().join('')) : rows;
  const mark = fur.stripe ?? (fur.coat === 'cow' ? 'blackFur' : color);
  b.art(x - (left ? 8 : 2), y + 4 - rows.length + flick, art,
    { o: 'ink', b: color, l: fur.points ?? fur.light, m: mark, c: fur.coat === 'cow' ? mark : color });
}

export function poolBodyMarkings(b, fur, x, y, w, h, view) {
  if (fur.coat === 'cow') {
    if (view === 'front') {
      b.art(x + 2, y + h - 7, ['..k.', '.kkk', '.kkk', '..k.'], { k: 'blackFur' });
      b.art(x + w - 6, y + h - 7, ['.kk.', 'kkkk', '.kk.', '..k.'], { k: 'blackFur' });
    } else {
      b.art(x + 2, y + 3, ['...kk..', '..kkkk.', '.kkkkk.', '.kkkk..', '..kkk..', '...k...'],
        { k: 'blackFur' });
      b.art(x + w - 8, y + (view === 'side' ? 4 : 5), ['.kk..', 'kkkk.', 'kkkkk', '.kkkk', '..kk.'],
        { k: 'blackFur' });
    }
  }
  if (fur.stripe) {
    const stripe = fur.stripe;
    if (view === 'front') {
      b.line(x + 1, y + h - 7, x + 3, y + h - 6, stripe);
      b.line(x + w - 2, y + h - 7, x + w - 4, y + h - 6, stripe);
    } else {
      for (const offset of [4, 8, 12]) {
        b.line(x + offset + 2, y + 2, x + offset, y + 6, stripe);
      }
    }
  }
}

export function poolBib(b, cx, foot, fur) {
  const width = fur.coat === 'tuxedo' ? 4 : 3;
  b.poly([
    [cx - width, foot - 12], [cx + width + 1, foot - 12], [cx + width, foot - 5],
    [cx + 2, foot - 5], [cx + 1, foot - 1], [cx - 2, foot - 2],
    [cx - 3, foot - 4], [cx - width, foot - 5],
  ], 'white');
}

export function poolForehead(b, cx, y, fur, back) {
  if (fur.coat === 'cow') {
    b.art(cx - 7, y + 5, [
      '..kkk...', '.kkkkk..', '.kkkkkk.', 'kkkkkkk.', 'kkkkkkkk',
      'kkkkkkkk', 'kkkkkkk.', '.kkkkk..', '.kkk....', '..k.....',
    ], { k: 'blackFur' });
    if (back) {
      b.art(cx + 2, y + 8, ['.kk.', 'kkkk', '.kkk', '.kk.'], { k: 'blackFur' });
    }
  }
  if (fur.points && !back) b.oval(cx - 5, y + 7, 11, 9, fur.points);
  if (fur.coat === 'tuxedo' && !back) {
    b.art(cx - 1, y + 10, ['.w.', '.w.', 'www', 'www'], { w: 'white' });
  }
  if (fur.stripe) {
    b.art(cx - 4, y + 5, ['s..s.s..s', '.sssssss.', '..s.s.s..', '....s....'], { s: fur.stripe });
    for (const side of [-1, 1]) {
      const start = cx + (fur.radius - 1) * side;
      b.line(start, y + 11, start - side * 2, y + 12, fur.stripe);
      b.line(start - side, y + 13, start - side * 2, y + 13, fur.stripe);
    }
  }
}

export function poolProfile(b, fur, y, blink) {
  const x = 17;
  const at = (dx, dy) => [x + dx, y + dy];
  const fluffy = fur.fluff > 0;
  const rear = fluffy ? -8 : -6;
  b.poly([at(1, 6), at(6, 1), at(7, 1), at(7, 7), at(5, 8)], poolEar(fur, 1), 'ink');
  b.dot(...at(5, 4), 'rose');
  const cheek = fluffy ? [at(-5, 18), at(-9, 16), at(-8, 15), at(-10, 14), at(-8, 12)]
    : [at(-4, 16), at(-6, 13)];
  b.poly([
    at(rear, 8), at(-6, 5), at(0, 4), at(4, 5), at(6, 7), at(7, 10), at(9, 11),
    at(9, 13), at(7, 15), at(4, 17), at(-1, 18), ...cheek,
  ], fur.base, 'ink');
  const nearEar = poolEar(fur, -1);
  b.poly([at(-6, 8), at(-7, 0), at(-6, 0), at(-1, 4), at(1, 6), at(-2, 9)],
    nearEar, 'ink');
  b.line(...at(-5, 3), ...at(-3, 6), 'rose');
  b.dot(...at(-5, 5), 'pink');
  if (fur.tufts) {
    b.line(...at(-7, -2), ...at(-6, 1), 'ink');
    b.line(...at(7, -1), ...at(6, 2), 'ink');
  }
  b.line(...at(0, 6), ...at(4, 6), fur.light);
  if (fur.coat === 'cow') {
    b.art(x - 5, y + 6, [
      'kkk........', 'kkkkk......', 'kkkkkkkk...', '.kkkkkkkk..',
      '..kkkkkkkk.', '...kkkkkkk.', '...kkkkkk..',
    ], { k: 'blackFur' });
  }
  if (fur.points) {
    b.poly([at(1, 7), at(5, 7), at(7, 11), at(8, 12), at(6, 14), at(4, 16), at(1, 15), at(0, 11)],
      fur.points);
  }
  if (fur.stripe) {
    b.line(...at(-5, 9), ...at(-3, 11), fur.stripe);
    b.line(...at(-5, 12), ...at(-2, 13), fur.stripe);
    b.line(...at(3, 6), ...at(5, 7), fur.stripe);
  }
  if (fur.coat === 'tuxedo') b.line(...at(-5, 10), ...at(-2, 12), fur.light);
  if (fluffy) b.line(...at(-6, 14), ...at(-3, 15), fur.dark);
  b.oval(x + 3, y + 11, 5, 4, fur.muzzle);
  if (blink) {
    b.line(...at(2, 10), ...at(5, 10), 'ink');
  } else {
    b.oval(x + 2, y + 7, 4, 5, fur.eye, 'ink');
    b.dot(...at(4, 9), 'ink');
    b.dot(...at(3, 8), 'white');
  }
  b.dot(...at(8, 11), fur.nose);
  b.dot(...at(6, 13), 'ink');
}

export function poolRestFace(b, x, y, w, fur) {
  if (fur.coat === 'cow') {
    b.art(x + 1, y + 1, ['..kkkk.', '.kkkkkk', 'kkkkkkk', 'kkkkkkk', '.kkkkk.', '..kkk..'],
      { k: 'blackFur' });
  }
  if (fur.points) b.oval(x + 3, y + 2, w - 6, 7, fur.points);
  if (fur.stripe) {
    b.art(x + Math.floor(w / 2) - 3, y + 1, ['s..s..s', '.sssss.', '...s...'], { s: fur.stripe });
  }
}
