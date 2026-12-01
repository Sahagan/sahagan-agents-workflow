import { Bitmap } from './pixels.mjs';

export const fxAnimations = [
  ['speech_bubble', 1, 1, false],
  ['thinking_dots', 3, 5, true],
  ['alert', 2, 4, true],
  ['question', 2, 4, true],
  ['lightbulb', 4, 8, false],
  ['checkmark', 4, 8, false],
  ['zz', 3, 4, true],
  ['envelope', 2, 4, true],
  ['paper_plane', 4, 9, false],
  ['error', 2, 5, true],
  ['low_battery', 2, 3, true],
  ['handoff_swap', 4, 8, false],
  ['keyboard_glow', 2, 6, true],
];

function spark(b, x, y, color) {
  b.line(x - 1, y, x + 1, y, color);
  b.line(x, y - 1, x, y + 1, color);
  b.dot(x, y, 'white');
}

const sign = { o: 'ink', w: 'white', p: 'pink', r: 'red', g: 'gold', s: 'sky' };

const effects = {
  speech_bubble(b) {
    // The tail sits inside the fixed left and bottom borders of the nine-slice.
    b.art(0, 0, [
      '..oooooooooooo..', '.owwwwwwwwwwwwo.', 'owwwwwwwwwwwwwwo',
      'owwwwwwwwwwwwwwo', 'owwwwwwwwwwwwwwo', 'owwwwwwwwwwwwwwo',
      'owwwwwwwwwwwwwwo', 'owwwwwwwwwwwwwwo', 'owwwwwwwwwwwwwwo',
      'owwwwwwwwwwwwwwo', '.owwwwwwwwwwwwo.', '..owwooooooooo..',
      '..owo...........', '..oo............', '..o.............',
    ], sign);
  },
  thinking_dots(b, frame) {
    b.oval(0, 3, 16, 11, 'white', 'ink');
    for (let i = 0; i < 3; i++) {
      b.rect(3 + i * 4, i === frame ? 7 : 8, 2, 2, i === frame ? 'deepBlue' : 'grayShadow');
    }
  },
  alert(b, frame) {
    b.poly([[8, 1], [16, 14], [0, 14]], frame ? 'apricot' : 'gold', 'ink');
    b.rect(7, 5, 2, 4, 'ink');
    b.rect(7, 10, 2, 2, 'ink');
  },
  question(b, frame) {
    b.oval(2, frame ? 2 : 1, 12, 13, frame ? 'blue' : 'deepBlue', 'ink');
    b.art(5, frame ? 5 : 4, ['.ww.', 'w..w', '..w.', '.w..', '....', '.w..'], sign);
  },
  lightbulb(b, frame) {
    const y = [2, 1, 1, 2][frame];
    b.oval(4, 3 + y, 8, 8, frame ? 'gold' : 'amber', 'ink');
    b.dot(6, 5 + y, 'white');
    b.box(6, 10 + y, 4, 4, 'silver');
    if (frame) spark(b, frame === 2 ? 13 : 2, frame === 3 ? 7 : 3, 'gold');
    if (frame === 2) spark(b, 2, 7, 'gold');
  },
  checkmark(b, frame) {
    b.oval(1, 1, 14, 14, frame > 1 ? 'mint' : 'pine', 'ink');
    b.line(4, 8, 7, 11, frame ? 'white' : 'mint');
    if (frame) b.line(7, 11, frame === 1 ? 10 : 12, frame === 1 ? 8 : 5, 'white');
    if (frame === 2) spark(b, 13, 3, 'gold');
  },
  zz(b, frame) {
    b.art(2, 8 - frame, ['ooo', '..o', '.o.', 'ooo'], { o: 'blue' });
    b.art(7 + frame, 4 - frame, ['ssss', '...s', '..s.', '.s..', 'ssss'], sign);
  },
  envelope(b, frame) {
    const y = frame ? 3 : 4;
    b.box(1, y + 1, 14, 9, 'white');
    b.line(2, y + 2, 7, y + 6, 'wood');
    b.line(13, y + 2, 8, y + 6, 'wood');
    b.rect(7, y + 5, 2, 2, frame ? 'pink' : 'red');
  },
  paper_plane(b, frame) {
    const x = [0, 1, 2, 3][frame];
    const y = [3, 2, 1, 0][frame];
    if (frame) b.line(x - 1, y + 11, x + 2, y + 9, 'sky');
    b.poly([[x, y + 5], [x + 13, y + 1], [x + 8, y + 12], [x + 5, y + 8]],
      'white', 'ink');
    b.line(x + 5, y + 8, x + 11, y + 3, 'blue');
  },
  error(b, frame) {
    b.oval(1, 1, 14, 14, frame ? 'pink' : 'white', 'rose');
    for (const offset of [0, 1]) {
      b.line(5 + offset, 5, 10 + offset, 10, 'red');
      b.line(10 + offset, 5, 5 + offset, 10, 'red');
    }
  },
  low_battery(b, frame) {
    b.rect(13, 6, 2, 4, 'ink');
    b.box(1, 4, 13, 8, 'graphite');
    b.line(2, 5, 12, 5, 'silver');
    b.rect(3, 6, 2, 4, frame ? 'pink' : 'red');
  },
  handoff_swap(b, frame) {
    const top = frame === 1 ? 'gold' : 'sky';
    const bottom = frame === 2 ? 'gold' : 'mint';
    b.line(2, 5, 12, 5, top);
    b.line(12, 5, 9, 2, top);
    b.line(12, 5, 9, 8, top);
    b.line(3, 10, 13, 10, bottom);
    b.line(3, 10, 6, 7, bottom);
    b.line(3, 10, 6, 13, bottom);
    spark(b, [2, 12, 3, 13][frame], [2, 3, 12, 13][frame], 'gold');
  },
  keyboard_glow(b, frame) {
    b.box(1, 6, 14, 7, 'deepBlue');
    for (let i = 0; i < 6; i++) b.dot(3 + i * 2, 8, i % 2 === frame ? 'white' : 'blue');
    b.line(5, 10, 10, 10, 'sky');
    spark(b, frame ? 11 : 4, 3, 'sky');
  },
};

export function drawEffect(id, frame) {
  const b = new Bitmap(16, 16);
  effects[id](b, frame);
  return b;
}
