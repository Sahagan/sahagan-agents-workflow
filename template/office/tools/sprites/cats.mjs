import { Bitmap } from './pixels.mjs';
import {
  poolCats, poolEar, poolTail, poolBodyMarkings, poolBib, poolForehead, poolProfile, poolRestFace,
} from './pool-cats.mjs';

export { poolCats };

const gray = {
  base: 'gray', dark: 'grayShadow', light: 'grayLight', muzzle: 'silver', eye: 'gold',
};
const orange = {
  base: 'orange', dark: 'orangeShadow', light: 'apricot', muzzle: 'cream', eye: 'amber',
};

export const cats = {
  angpao: { ...gray, radius: 11, headY: 4, width: 23, fluff: 3 },
  taifoon: { ...gray, radius: 9, headY: 6, width: 19, fluff: 2, patch: true },
  timsum: { ...gray, radius: 8, headY: 8, width: 15, fluff: 1, patch: true, kitten: true },
  phayu: { ...orange, radius: 10, headY: 5, width: 21, fluff: 3, tabby: true },
  bonus: { ...orange, eye: 'mint', radius: 8, headY: 7, width: 16, fluff: 0, tabby: true },
};

export const catAnimations = [
  ['idle', 4, 4, true],
  ['type', 4, 9, true],
  ['think', 4, 3, true],
  ['eureka', 4, 8, false],
  ['talk', 4, 8, true],
  ['walk_down', 4, 8, true],
  ['walk_up', 4, 8, true],
  ['walk_side', 4, 8, true],
  ['carry_side', 4, 8, true],
  ['raise_paw', 2, 3, true],
  ['sleep', 4, 3, true],
  ['celebrate', 6, 9, false],
  ['exhausted', 4, 3, false],
  ['error', 2, 7, false],
  ['sit_sofa', 2, 2, true],
];

function paw(b, x, y, fur, raised = false, width = 5) {
  b.oval(x, y, width, raised ? 7 : 5, fur.socks ?? fur.light, 'ink');
  b.dot(x + 1, y + (raised ? 2 : 3), fur.socks ?? fur.base);
  if (raised) b.dot(x + width - 2, y + 2, 'pink');
}

function tail(b, x, y, fur, flick, left = false) {
  if (fur.coat) {
    poolTail(b, x, y, fur, flick, left);
    return;
  }
  const direction = left ? -1 : 1;
  const height = fur.fluff * 2 + 5;
  const tip = y - height + flick;
  const at = (offset, row) => [x + offset * direction, row];
  const tuft = fur.fluff >= 2;
  const path = [
    at(-1, y - 1), at(3, y - 2), at(5, tip + 4), at(5, tip + 2),
    at(6, tip), at(tuft ? 8 : 7, tip), at(9, tip + 2), at(9, tip + 5),
    at(7, y + 1), at(4, y + 3), at(-1, y + 3),
  ];
  b.poly(path, fur.dark, 'ink');
  b.line(...at(3, y + 1), ...at(7, tip + 3), fur.base);
  if (tuft) b.line(...at(7, tip + 1), ...at(7, tip + 3), fur.light);
  if (fur.tabby) b.line(...at(7, tip + 4), ...at(8, tip + 4), 'rust');
}

function shoulders(b, id, cx, foot, fur, back) {
  const w = fur.width;
  const x = cx - Math.floor(w / 2);
  const y = foot - (fur.kitten ? 11 : 14);
  const h = fur.kitten ? 12 : 15;
  b.oval(x, y, w, h, fur.dark, 'ink');
  b.oval(x + 3, foot - 11, w - 6, 11, fur.base);
  if (fur.coat) poolBodyMarkings(b, fur, x, y, w, h, back ? 'back' : 'front');
  if (back) {
    if (!fur.coat) {
      b.line(cx - 3, foot - 6, cx + 3, foot - 6, fur.dark);
      b.line(cx - 2, foot - 4, cx + 2, foot - 4, fur.dark);
    }
    return;
  }
  if (id === 'angpao' || fur.tufts) {
    b.poly([
      [cx - 9, foot - 16], [cx + 9, foot - 16], [cx + 12, foot - 9],
      [cx + 10, foot - 9], [cx + 12, foot - 6], [cx + 8, foot - 6],
      [cx + 5, foot - 3], [cx + 3, foot - 5], [cx, foot - 1],
      [cx - 3, foot - 4], [cx - 5, foot - 3], [cx - 8, foot - 6],
      [cx - 11, foot - 5], [cx - 10, foot - 8], [cx - 12, foot - 8],
    ], fur.dark, 'ink');
    b.line(cx - 9, foot - 9, cx - 5, foot - 6, fur.light);
    b.line(cx - 5, foot - 8, cx, foot - 4, fur.muzzle);
    b.line(cx + 1, foot - 5, cx + 7, foot - 9, fur.light);
    return;
  }
  if (fur.bib) {
    poolBib(b, cx, foot, fur);
    return;
  }
  if (fur.coat && !fur.fluff) return;
  const ruff = Math.floor(w / 3);
  b.poly([
    [cx - ruff, foot - 12], [cx + ruff + 1, foot - 12],
    [cx + ruff, foot - 7], [cx + ruff - 3, foot - 8],
    [cx + 4, foot - 4], [cx + 2, foot - 6], [cx, foot - 3],
    [cx - 3, foot - 7], [cx - 5, foot - 5], [cx - ruff, foot - 8],
  ], fur.light, fur.dark);
  b.line(cx - 3, foot - 9, cx, foot - 5, fur.muzzle);
}

function collar(b, id, cx, y) {
  if (id === 'angpao') {
    b.art(cx - 2, y, ['.rrr.', 'orGro', 'orgro', '.ooo.'],
      { o: 'ink', r: 'red', G: 'gold', g: 'amber' });
  }
  if (id === 'bonus') {
    b.art(cx - 3, y, ['oo...oo', 'omogomo', '.oo.oo.'],
      { o: 'ink', m: 'pine', g: 'mint' });
  }
}

function ears(b, cx, y, radius, fur, lift, back) {
  for (const side of [-1, 1]) {
    const x = cx + side * (radius - 2);
    const peak = y - lift;
    b.poly([
      [x - 3 * side, y + 8], [x + 2 * side, y + 8],
      [x + 1 * side, peak + 2], [x - side, peak], [x - 5 * side, y + 6],
    ], fur.coat ? poolEar(fur, side) : fur.base, 'ink');
    b.line(x - side, peak + 3, x - 2 * side, y + 6, back ? fur.dark : 'rose');
    b.dot(x - side, y + 5, back ? fur.light : 'pink');
    if (fur.tufts && peak > 0) {
      b.line(x + side, Math.max(0, peak - 2), x, peak + 2, 'ink');
    }
  }
}

function frontHead(b, id, fur, cx, y, expression, back = false) {
  const r = fur.radius;
  const cheeks = fur.fluff > 0;
  const lift = expression === 'surprise' || expression === 'bright' ? 2 : 0;
  ears(b, cx, y, r, fur, lift, back);
  if (cheeks) {
    b.poly([
      [cx - 5, y + 3], [cx + 5, y + 3], [cx + r - 2, y + 5],
      [cx + r - 1, y + 8], [cx + r + 2, y + 11], [cx + r, y + 12],
      [cx + r + 1, y + 14], [cx + r - 2, y + 14], [cx + r - 3, y + 16],
      [cx + 4, y + 16], [cx, y + 18], [cx - 4, y + 17], [cx - r + 2, y + 16],
      [cx - r + 2, y + 14], [cx - r - 1, y + 14], [cx - r, y + 12],
      [cx - r - 1, y + 11], [cx - r + 1, y + 8], [cx - r + 2, y + 5],
    ], fur.base, 'ink');
    b.line(cx - r + 2, y + 10, cx - r + 1, y + 12, fur.light);
    b.line(cx + r - 2, y + 10, cx + r - 1, y + 12, fur.light);
    b.line(cx - r + 3, y + 13, cx - r + 5, y + 14, fur.dark);
    b.line(cx + r - 3, y + 13, cx + r - 5, y + 14, fur.dark);
  } else {
    b.oval(cx - r, y + 3, r * 2 + 1, 14, fur.base, 'ink');
    b.line(cx - 4, y + 5, cx + 4, y + 5, fur.light);
  }
  b.oval(cx - r + 4, y + 5, r * 2 - 7, back ? 8 : 5, fur.light);
  if (!fur.coat) b.line(cx - 2, y + 5, cx + 2, y + 5, fur.muzzle);

  if (fur.coat) poolForehead(b, cx, y, fur, back);
  if (fur.tabby || (back && !fur.coat)) {
    b.line(cx, y + 5, cx, y + 7, fur.dark);
    b.dot(cx - 3, y + 6, fur.dark);
    b.dot(cx + 3, y + 6, fur.dark);
    if (fur.tabby) {
      b.line(cx - r + 2, y + 11, cx - r + 3, y + 11, 'rust');
      b.line(cx + r - 3, y + 11, cx + r - 2, y + 11, 'rust');
    }
  }

  if (!back) {
    b.oval(cx - 5, y + 11, 11, 5, fur.muzzle);
    // The cat's left mouth corner is on the viewer's right.
    if (fur.patch) b.art(cx + 1, y + 12, ['ww.', 'www', '.ww'], { w: 'white' });
    const gap = fur.kitten ? 4 : Math.floor(r * 0.55);
    const eyeY = y + (fur.kitten ? 8 : 9);
    for (const side of [-1, 1]) {
      const x = cx + side * gap;
      if (expression === 'grin') {
        b.art(x - 2, eyeY - 1, ['..o..', '.o.o.', 'o...o'], { o: 'ink' });
      } else if (expression === 'blink' || expression === 'smile') {
        b.art(x - 1, eyeY + 1, expression === 'smile' ? ['.o.', 'o.o'] : ['o.o', '.o.'], { o: 'ink' });
      } else {
        const tall = fur.kitten || expression === 'surprise' || expression === 'bright';
        const iris = side === 1 ? (fur.otherEye ?? fur.eye) : fur.eye;
        b.oval(x - 2, eyeY - Number(tall), 5, tall ? 6 : 4, iris, 'ink');
        b.dot(x, eyeY + 1, 'ink');
        b.dot(x - 1, eyeY, 'white');
      }
    }
    b.dot(cx, y + 12, fur.nose ?? 'rose');
    b.dot(cx, y + 13, 'ink');
    if (expression === 'open' || expression === 'surprise' || expression === 'bright') {
      b.art(cx - 1, y + 14, ['ooo', '.r.'], { o: 'ink', r: 'rose' });
    } else {
      b.dot(cx - 1, y + 14, 'graphite');
      b.dot(cx + 1, y + 14, 'graphite');
    }
  }

  if (id === 'timsum') beret(b, cx - 6, y + 1);
  if (id === 'phayu') {
    const bandY = y + 3;
    b.line(cx - 5, bandY, cx + 5, bandY, 'ink');
    b.line(cx - 8, bandY + 2, cx - 5, bandY, 'ink');
    b.line(cx + 5, bandY, cx + 8, bandY + 2, 'ink');
    b.line(cx - 3, bandY, cx + 3, bandY, 'blue');
    headphones(b, cx - r, y + 7);
    headphones(b, cx + r - 2, y + 7);
  }
}

function beret(b, x, y) {
  b.art(x, y, ['....o....', '...oro...', '.oorpoo..', 'oppppppo.', 'orppppro.', '.oorrroo.'],
    { o: 'ink', r: 'rose', p: 'pink' });
}

function headphones(b, x, y) {
  b.art(x, y, ['.o..', 'oboo', 'osbo', 'obbo', '.oo.'],
    { o: 'ink', b: 'blue', s: 'sky' });
}

function envelope(b, x, y) {
  b.art(x, y, ['.oooooo.', 'owwwwwwo', 'owcwcwwo', 'owwrwwwo', '.oooooo.'],
    { o: 'ink', c: 'cream', w: 'white', r: 'red' });
}

function clipboard(b, x, y) {
  b.box(x, y, 7, 9, 'wood');
  b.rect(x + 1, y + 2, 5, 6, 'cream');
  b.rect(x + 2, y, 3, 2, 'sky');
  b.line(x + 2, y + 4, x + 4, y + 4, 'pine');
  b.line(x + 2, y + 6, x + 4, y + 6, 'wood');
}

function brush(b, x, y) {
  b.line(x, y + 7, x + 5, y + 2, 'ink');
  b.line(x + 1, y + 7, x + 5, y + 3, 'wood');
  b.art(x + 4, y, ['.o.', 'opo', 'opo', '.o.'], { o: 'ink', p: 'pink' });
}

function profile(b, id, fur, y, blink) {
  const x = fur.kitten ? 18 : 17;
  const rear = -6 - fur.fluff;
  const cheek = fur.fluff ? [
    [x - 3, y + 17], [x + rear + 1, y + 15], [x + rear + 2, y + 14],
    [x + rear, y + 13], [x + rear + 1, y + 11],
  ] : [[x - 3, y + 16], [x - 6, y + 13]];
  b.poly([
    [x + rear + 1, y + 8], [x - 6, y + 6], [x - 5, y],
    [x - 4, y], [x, y + 4], [x + 2, y + 4], [x + 5, y + 1],
    [x + 6, y + 1], [x + 6, y + 5], [x + 8, y + 7],
    [x + 9, y + 10], [x + 9, y + 13], [x + 8, y + 15],
    [x + 5, y + 17], [x, y + 18], ...cheek,
  ], fur.base, 'ink');
  b.line(x - 4, y + 3, x - 2, y + 6, 'rose');
  b.dot(x - 4, y + 5, 'pink');
  b.dot(x + 5, y + 4, 'rose');
  b.line(x - 1, y + 6, x + 5, y + 6, fur.light);
  b.oval(x + 2, y + 11, 6, 5, fur.muzzle);
  if (blink) {
    b.line(x + 2, y + 10, x + 5, y + 10, 'ink');
  } else {
    b.oval(x + 2, y + 7, 4, 5, fur.eye, 'ink');
    b.dot(x + 4, y + 9, 'ink');
    b.dot(x + 3, y + 8, 'white');
  }
  b.dot(x + 7, y + 11, 'pink');
  b.dot(x + 7, y + 13, 'graphite');
  if (fur.fluff) {
    b.line(x + rear + 2, y + 11, x - 3, y + 13, fur.light);
    b.line(x + rear + 3, y + 14, x - 2, y + 15, fur.dark);
  }
  if (fur.tabby) b.line(x - 1, y + 8, x - 2, y + 10, 'rust');
  if (id === 'timsum') beret(b, x - 6, y + 1);
  if (id === 'phayu') {
    b.line(x - 4, y + 7, x + 1, y + 4, 'ink');
    b.line(x + 1, y + 4, x + 4, y + 4, 'ink');
    b.dot(x, y + 5, 'blue');
    headphones(b, x - 5, y + 7);
  }
}


function sideWalk(b, id, fur, frame, carrying) {
  const stride = [2, 0, -2, 0][frame];
  const bounce = frame % 2;
  const y = fur.headY + 1 - bounce;
  tail(b, 11, 21, fur, [0, 1, 0, -1][frame], true);

  // Far pair, torso, then near pair. The strides cross between contacts.
  paw(b, 8 + stride, 23 - bounce, fur, false, 4);
  paw(b, 18 - stride, 23 - bounce, fur, false, 4);
  const bodyW = Math.min(fur.width + 2, 23);
  const bodyX = 15 - Math.floor(bodyW / 2);
  const bodyH = fur.kitten || fur.points ? 11 : 13;
  const bodyY = 28 - bodyH - bounce;
  b.oval(bodyX, bodyY, bodyW, bodyH, fur.dark, 'ink');
  b.oval(bodyX + 2, 21 - bounce - Math.floor(bodyH / 3), bodyW - 5, bodyH - 5, fur.base);
  b.line(9, 18 - bounce, 15, 18 - bounce, fur.light);
  if (fur.coat) poolBodyMarkings(b, fur, bodyX, bodyY, bodyW, bodyH, 'side');
  if (fur.bib) b.oval(18, 20 - bounce, 7, 7, 'white');
  if (fur.tufts) {
    b.poly([[13, 18 - bounce], [22, 17 - bounce], [25, 22 - bounce], [23, 24 - bounce],
      [23, 26 - bounce], [20, 25 - bounce], [18, 28 - bounce], [16, 25 - bounce],
      [14, 26 - bounce], [14, 23 - bounce], [12, 24 - bounce]], fur.light, 'ink');
    b.line(15, 23 - bounce, 18, 25 - bounce, fur.dark);
    b.dot(21, 23 - bounce, fur.muzzle);
  }
  paw(b, 9 - stride, 25 - Number(frame === 1), fur);
  if (!carrying) paw(b, 19 + stride, 25 - Number(frame === 3), fur);
  const blink = frame === 3 && !carrying;
  if (fur.coat) poolProfile(b, fur, y, blink);
  else profile(b, id, fur, y, blink);
  if (id === 'angpao') b.art(21, y + 16, ['.o.', 'ogo', 'oro', '.o.'],
    { o: 'ink', g: 'gold', r: 'red' });
  if (id === 'bonus') b.art(23, y + 15, ['.oo', 'omo', '.oo'], { o: 'ink', m: 'mint' });
  if (carrying) {
    envelope(b, 24, y + 15);
    paw(b, 22, y + 18, fur, false, 4);
  }
}

function resting(b, id, fur, frame, asleep) {
  const lift = [0, 1, 2, 1][frame];
  const w = fur.kitten ? 20 : fur.width + 4;
  const x = 32 - w - 1;
  const y = asleep ? 16 - lift : [18, 19, 20, 20][frame];
  b.oval(x, y, w, asleep ? 14 + lift : 11, fur.dark, 'ink');
  b.oval(x + 2, y + 1, w - 5, asleep ? 11 : 6, fur.base);
  b.line(x + 13, y + 2, x + w - 5, y + 4, fur.light);
  if (fur.coat) poolBodyMarkings(b, fur, x, y, w, asleep ? 14 + lift : 11, 'side');
  const faceY = asleep ? 19 - Number(frame === 2) : y + 1;
  const faceX = x + 2;
  const faceW = fur.kitten ? 14 : 16;
  const earY = asleep ? faceY - 4 : faceY - 2;
  const ear = fur.coat ? poolEar(fur, 1) : fur.base;
  b.poly([[faceX, faceY + 3], [faceX + 1, earY], [faceX + 7, faceY + 1],
    [faceX + 10, faceY + 1], [faceX + faceW - 1, earY + 1], [faceX + faceW - 1, faceY + 5]],
  ear, 'ink');
  if (fur.coat === 'cow') {
    b.poly([[faceX, faceY + 3], [faceX + 1, earY], [faceX + 7, faceY + 1]],
      poolEar(fur, -1), 'ink');
  }
  if (fur.tufts) {
    b.line(faceX, earY - 2, faceX + 2, earY + 2, 'ink');
    b.line(faceX + faceW, earY - 1, faceX + faceW - 2, earY + 3, 'ink');
  }
  b.dot(faceX + 2, earY + 2, 'pink');
  b.oval(faceX, faceY, faceW, 10, fur.base, 'ink');
  if (fur.coat) poolRestFace(b, faceX, faceY, faceW, fur);
  b.oval(faceX + 3, faceY + 5, 9, 4, fur.muzzle);
  if (fur.patch) b.rect(faceX + 9, faceY + 6, 2, 2, 'white');
  for (const eye of [faceX + 4, faceX + 10]) {
    b.line(eye, faceY + 4, eye + 2, faceY + 4, 'ink');
    if (!asleep && frame < 2) {
      const iris = eye === faceX + 10 ? (fur.otherEye ?? fur.eye) : fur.eye;
      b.dot(eye + 1, faceY + 4, iris);
    }
  }
  b.dot(faceX + 8, faceY + 6, fur.nose ?? 'rose');
  b.dot(faceX + 8, faceY + 7, 'ink');
  if (id === 'timsum') beret(b, faceX + 1, faceY - 5);
  if (id === 'phayu') headphones(b, faceX + 1, faceY + 2);
  if (id === 'angpao') b.dot(faceX + 9, faceY + 9, 'red');
  if (id === 'bonus') b.dot(faceX + 10, faceY + 9, 'mint');

  if (asleep) {
    // Fold the tail around the body, leaving the area above the cat free for zZ.
    b.poly([[x + w - 3, y + 5], [x + w, y + 9], [x + w - 2, 29],
      [x + w - 7, 31], [x + 6, 31], [x + 4, 30], [x + 9, 28], [x + w - 7, 27]],
    fur.points ?? fur.base, 'ink');
    b.line(x + 9 + Number(frame === 3), 29, x + w - 7, 29, fur.points ?? fur.light);
    if (fur.tabby) b.line(x + w - 5, 28, x + w - 4, 29, 'rust');
    if (fur.stripe || fur.coat === 'cow') {
      const mark = fur.stripe ?? 'blackFur';
      for (const offset of [6, 10, 14]) b.line(x + w - offset, 28, x + w - offset - 1, 29, mark);
    }
  } else {
    paw(b, faceX - 4 - Number(frame > 1), 26, fur);
    paw(b, Math.min(27, faceX + faceW - Number(frame < 3)), 26 + Number(frame === 3), fur);
    b.line(faceX + 7, faceY + 8, faceX + 9, faceY + 8, 'ink');
  }
}

const poses = {
  idle: {
    dy: [0, -1, -1, 0], face: ['calm', 'calm', 'calm', 'blink'],
  },
  type: {
    dy: [1, 1, 0, 0], face: ['calm', 'calm', 'blink', 'calm'],
  },
  think: {
    dy: [0, 0, 1, 0], dx: [0, 1, 1, 0], face: ['calm', 'calm', 'blink', 'calm'],
  },
  eureka: {
    dy: [1, -2, -2, -1], face: ['grin', 'surprise', 'bright', 'smile'],
  },
  talk: {
    dy: [0, -1, 0, 0], face: ['open', 'smile', 'open', 'calm'],
  },
  walk_down: { dy: [0, -1, 0, -1] },
  walk_up: { dy: [0, -1, 0, -1] },
  raise_paw: { dy: [0, -1] },
  celebrate: {
    dy: [1, -2, -4, -5, -3, 0], dx: [0, 0, -1, 0, 1, 0],
    face: ['grin', 'smile', 'smile', 'bright', 'smile', 'smile'],
  },
  error: { dy: [-2, 1], dx: [0, 1], face: ['surprise', 'open'] },
  sit_sofa: { dy: [1, 2], dx: [0, 1], face: ['smile', 'blink'] },
};

function typeDesk(b, id, fur, cx, frame) {
  b.box(cx - 12, 24, 25, 7, 'wood');
  b.line(cx - 11, 25, cx + 11, 25, 'apricot');
  b.line(cx - 10, 29, cx + 10, 29, 'walnut');
  b.box(cx - 6, 25, 13, 5, 'deepBlue');
  for (let key = -4; key <= 4; key += 2) b.dot(cx + key, 27, 'sky');
  paw(b, cx - 7, 22 + frame % 2, fur);
  paw(b, cx + 2, 23 - frame % 2, fur);
  if (id === 'taifoon') clipboard(b, 24, 21);
  if (id === 'timsum') brush(b, 24, 22);
}

export function drawCat(id, action, frame) {
  const b = new Bitmap(32, 32);
  const fur = cats[id] ?? poolCats[id];
  if (action === 'walk_side' || action === 'carry_side') {
    sideWalk(b, id, fur, frame, action === 'carry_side');
    return b;
  }
  if (action === 'sleep' || action === 'exhausted') {
    resting(b, id, fur, frame, action === 'sleep');
    return b;
  }

  const pose = poses[action];
  const dy = pose.dy[frame];
  const cx = 14 + (pose.dx?.[frame] ?? 0);
  const foot = 29 + Math.min(dy, 0);
  const y = Math.max(2, fur.headY + dy);
  const walk = action.startsWith('walk_');
  const back = action === 'walk_up';
  const flick = [0, -1, 1, 2, 0, -1][frame];
  const sofa = action === 'sit_sofa';
  const tailOffset = Math.floor(fur.width / 2) - 2;
  const tailX = back ? Math.max(fur.coat ? 10 : 9, cx - tailOffset)
    : Math.min(fur.coat ? 22 : 23, cx + tailOffset);
  tail(b, tailX, foot - (sofa ? 4 : 6), fur, flick, back);
  shoulders(b, id, cx, foot, fur, back);
  const step = walk ? [1, 0, -1, 0][frame] : 0;
  const spread = sofa || action === 'error' ? 2 : 0;
  const stance = fur.points ? 1 : 0;
  paw(b, cx - 7 - spread + stance, foot - 4 + step, fur);
  paw(b, cx + 3 + spread - stance, foot - 4 - step, fur);
  frontHead(b, id, fur, cx, y + Number(sofa), pose.face?.[frame] ?? 'calm', back);

  if (!back) collar(b, id, cx, Math.min(foot - 4, y + (id === 'angpao' ? 17 : 16)));
  if (action === 'type') typeDesk(b, id, fur, cx, frame);
  if (action === 'think') {
    paw(b, cx + 2 + frame % 2, y + 13, fur, true);
    if (id === 'taifoon') clipboard(b, 23, 20);
    if (id === 'timsum') brush(b, 22, 19);
  }
  if (action === 'raise_paw' || (action === 'eureka' && frame > 0))
    paw(b, cx + fur.radius - 1 + frame % 2, y + 8 + frame % 2, fur, true);
  if (action === 'talk' && frame < 3)
    paw(b, cx + fur.radius - 1, y + 11 + frame % 2, fur, true);
  if (action === 'celebrate' && frame > 0 && frame < 5) {
    paw(b, cx - fur.radius - 1, y + 11, fur, true);
    paw(b, cx + fur.radius - 2, y + 10, fur, true);
  }
  if (action === 'error') {
    paw(b, cx - fur.radius, y + 14, fur, true);
    paw(b, cx + fur.radius - 2, y + 14, fur, true);
  }
  return b;
}
