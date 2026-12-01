import { Bitmap } from './pixels.mjs';

export const tileItems = {
  floor_wood: [0, 0, 16, 16],
  carpet: [16, 0, 16, 16],
  wall: [32, 0, 16, 16],
  window_day: [48, 0, 32, 16],
  window_night: [80, 0, 32, 16],
  door: [112, 0, 16, 32],
  monitor_on: [0, 16, 16, 16],
  monitor_off: [16, 16, 16, 16],
  keyboard: [32, 16, 16, 16],
  office_chair: [48, 16, 16, 16],
  plant: [64, 16, 16, 16],
  coffee_machine: [80, 16, 16, 16],
  cat_bed: [96, 16, 16, 16],
  desk: [0, 32, 32, 16],
  meeting_table: [32, 32, 32, 32],
  whiteboard: [64, 32, 32, 16],
  sofa: [96, 32, 32, 16],
  bookshelf: [0, 48, 32, 32],
  qa_lab_bench: [64, 48, 32, 32],
  design_easel: [96, 48, 16, 32],
  cat_tree: [112, 48, 16, 32],
  rug: [32, 64, 32, 16],
};

function tabletop(b, x, y, w, depth, color, highlight) {
  b.poly([[x + 3, y], [x + w - 3, y], [x + w, y + depth - 2],
    [x + w, y + depth], [x, y + depth], [x, y + depth - 2]], color, 'ink');
  b.line(x + 4, y + 1, x + w - 5, y + 1, highlight);
  b.line(x + 1, y + depth - 2, x + w - 2, y + depth - 2, 'walnut');
}

function windowTile(b, night) {
  b.rect(0, 0, 32, 16, 'silver');
  b.box(2, 1, 28, 13, night ? 'deepBlue' : 'sky', 'walnut');
  if (night) {
    b.oval(19, 3, 6, 6, 'gold');
    b.oval(21, 2, 5, 5, 'deepBlue');
    for (const [x, y] of [[5, 4], [11, 7], [18, 6], [26, 9]]) b.dot(x, y, 'white');
    b.rect(3, 11, 26, 2, 'blue');
  } else {
    b.line(4, 7, 10, 7, 'white');
    b.line(7, 6, 11, 6, 'white');
    b.line(18, 9, 23, 9, 'white');
    b.line(21, 8, 27, 8, 'white');
    b.rect(3, 11, 26, 2, 'blue');
  }
  b.line(15, 2, 15, 12, 'walnut');
  b.line(16, 2, 16, 12, 'wood');
  b.rect(0, 13, 32, 2, 'wood');
  b.line(0, 14, 31, 14, 'walnut');
}

function monitor(b, x, y, on) {
  b.box(x + 1, y + 1, 14, 11, on ? 'blue' : 'deepBlue');
  if (on) {
    b.line(x + 3, y + 4, x + 9, y + 4, 'sky');
    b.line(x + 4, y + 6, x + 11, y + 6, 'mint');
    b.line(x + 6, y + 8, x + 10, y + 8, 'sky');
  } else {
    b.line(x + 3, y + 7, x + 7, y + 3, 'graphite');
    b.line(x + 5, y + 8, x + 10, y + 3, 'graphite');
  }
  b.dot(x + 12, y + 10, on ? 'mint' : 'red');
  b.rect(x + 7, y + 12, 2, 2, 'graphite');
  b.line(x + 4, y + 14, x + 11, y + 14, 'ink');
}

const tiles = {
  floor_wood(b) {
    b.rect(0, 0, 16, 16, 'wood');
    for (const [row, join] of [[0, 5], [4, 12], [8, 3], [12, 10]]) {
      b.line(0, row, 15, row, 'walnut');
      b.line(join, row + 1, join, row + 3, 'walnut');
      b.line((join + 4) % 16, row + 2, (join + 7) % 16, row + 2, 'orangeShadow');
    }
  },
  carpet(b) {
    b.rect(0, 0, 16, 16, 'deepBlue');
    for (let y = 1; y < 16; y += 2) {
      for (let x = y % 4; x < 16; x += 4) b.dot(x, y, 'blue');
    }
    for (const [x, y] of [[4, 4], [12, 12]]) {
      b.dot(x, y, 'sky');
      b.dot(x + 1, y + 1, 'blue');
      b.dot(x - 1, y - 1, 'blue');
    }
  },
  wall(b) {
    b.rect(0, 0, 16, 16, 'silver');
    b.rect(0, 0, 16, 2, 'grayLight');
    b.rect(0, 12, 16, 4, 'gray');
    b.line(0, 12, 15, 12, 'white');
    b.line(0, 15, 15, 15, 'grayShadow');
  },
  window_day(b) { windowTile(b, false); },
  window_night(b) { windowTile(b, true); },
  door(b) {
    b.box(1, 1, 14, 31, 'walnut');
    b.box(3, 3, 10, 28, 'wood', 'walnut');
    b.box(5, 5, 6, 10, 'apricot', 'orangeShadow');
    b.box(5, 18, 6, 10, 'wood', 'walnut');
    b.rect(10, 16, 2, 2, 'gold');
  },
  desk(b) {
    b.box(3, 7, 3, 9, 'walnut');
    b.box(26, 7, 3, 9, 'walnut');
    tabletop(b, 0, 2, 32, 9, 'wood', 'apricot');
    b.line(1, 10, 30, 10, 'ink');
    b.line(10, 5, 20, 5, 'orangeShadow');
  },
  monitor_on(b) { monitor(b, 0, 0, true); },
  monitor_off(b) { monitor(b, 0, 0, false); },
  keyboard(b) {
    b.poly([[3, 4], [13, 4], [16, 10], [16, 12], [0, 12], [0, 10]], 'graphite', 'ink');
    for (let x = 3; x <= 12; x += 2) {
      b.dot(x, 7, 'silver');
      b.dot(x, 9, 'grayLight');
    }
    b.line(5, 10, 10, 10, 'sky');
  },
  office_chair(b) {
    b.line(3, 15, 12, 15, 'ink');
    b.rect(7, 10, 2, 6, 'graphite');
    b.oval(2, 7, 12, 7, 'blue', 'ink');
    b.box(2, 8, 2, 4, 'deepBlue');
    b.box(12, 8, 2, 4, 'deepBlue');
    b.oval(3, 1, 10, 10, 'deepBlue', 'ink');
    b.line(5, 3, 10, 3, 'blue');
  },
  meeting_table(b) {
    for (const x of [4, 25]) b.box(x, 20, 3, 8, 'walnut');
    b.oval(0, 3, 32, 23, 'walnut', 'ink');
    b.oval(0, 2, 32, 21, 'wood', 'ink');
    b.line(8, 4, 23, 4, 'apricot');
    b.line(5, 15, 25, 15, 'orangeShadow');
    b.box(7, 9, 6, 5, 'cream', 'walnut');
    b.dot(9, 11, 'wood');
    b.oval(21, 10, 5, 5, 'silver', 'walnut');
    b.dot(23, 12, 'rust');
  },
  whiteboard(b) {
    b.rect(3, 9, 2, 7, 'graphite');
    b.rect(27, 9, 2, 7, 'graphite');
    b.box(1, 0, 30, 13, 'white', 'blue');
    b.line(4, 9, 12, 9, 'silver');
    b.line(5, 7, 9, 4, 'blue');
    b.line(9, 4, 12, 6, 'blue');
    b.line(20, 4, 25, 4, 'rose');
    b.line(17, 7, 24, 7, 'pine');
    b.rect(9, 12, 14, 2, 'deepBlue');
    b.rect(17, 12, 3, 1, 'red');
  },
  sofa(b) {
    b.rect(3, 11, 3, 5, 'ink');
    b.rect(26, 11, 3, 5, 'ink');
    b.box(1, 6, 30, 9, 'pine');
    b.box(2, 1, 28, 9, 'pine');
    b.line(4, 2, 27, 2, 'mint');
    b.box(4, 8, 12, 6, 'pine');
    b.box(15, 8, 13, 6, 'pine');
    b.line(5, 9, 14, 9, 'mint');
    b.line(16, 9, 26, 9, 'mint');
    b.oval(0, 6, 6, 8, 'pine', 'ink');
    b.oval(26, 6, 6, 8, 'pine', 'ink');
    b.dot(2, 7, 'mint');
    b.dot(29, 7, 'mint');
    b.poly([[22, 3], [28, 4], [27, 9], [21, 8]], 'gold', 'walnut');
  },
  plant(b) {
    b.poly([[3, 9], [13, 9], [11, 16], [5, 16]], 'wood', 'ink');
    b.box(3, 9, 10, 3, 'apricot');
    b.line(8, 10, 8, 3, 'pine');
    b.oval(6, 0, 5, 7, 'pine', 'ink');
    b.oval(1, 3, 7, 5, 'pine', 'ink');
    b.oval(9, 4, 7, 5, 'pine', 'ink');
    b.dot(8, 2, 'mint');
    b.line(3, 4, 5, 5, 'mint');
    b.line(11, 6, 13, 5, 'mint');
  },
  bookshelf(b) {
    b.box(1, 0, 30, 32, 'walnut');
    b.box(3, 2, 26, 27, 'graphite', 'wood');
    const colors = ['rose', 'gold', 'blue', 'mint', 'orangeShadow', 'pink'];
    for (const row of [3, 11, 19]) {
      for (let col = 0; col < 6; col++) {
        const x = 5 + col * 4;
        const y = row + (col + row) % 3;
        b.rect(x, y, 2, row + 7 - y, colors[(col + row) % colors.length]);
        b.dot(x, y + 1, 'cream');
      }
      b.line(4, row + 7, 27, row + 7, 'wood');
    }
    b.line(3, 1, 28, 1, 'apricot');
  },
  coffee_machine(b) {
    b.box(2, 1, 12, 15, 'graphite');
    b.rect(3, 3, 10, 3, 'silver');
    b.dot(11, 4, 'mint');
    b.rect(5, 7, 6, 5, 'ink');
    b.rect(6, 9, 4, 4, 'white');
    b.dot(10, 10, 'silver');
    b.line(4, 14, 11, 14, 'blue');
  },
  qa_lab_bench(b) {
    b.box(2, 18, 28, 12, 'grayShadow');
    b.box(4, 23, 7, 5, 'gray');
    b.box(21, 23, 7, 5, 'gray');
    tabletop(b, 0, 12, 32, 10, 'gray', 'silver');
    monitor(b, 13, 1, true);
    b.box(16, 16, 11, 3, 'deepBlue');
    b.line(18, 17, 24, 17, 'sky');
    b.line(6, 12, 11, 17, 'ink');
    b.line(7, 12, 12, 17, 'wood');
    b.oval(2, 5, 9, 9, 'blue', 'ink');
    b.oval(4, 7, 5, 5, 'sky');
    b.dot(5, 8, 'white');
  },
  design_easel(b) {
    b.line(8, 1, 12, 30, 'ink');
    b.line(8, 1, 4, 30, 'ink');
    b.line(7, 2, 5, 29, 'wood');
    b.line(9, 2, 11, 29, 'wood');
    b.box(1, 5, 14, 16, 'white', 'walnut');
    b.poly([[3, 17], [7, 10], [9, 14], [12, 11], [13, 18], [3, 18]], 'blue');
    b.oval(9, 8, 4, 4, 'pink');
    b.box(1, 21, 14, 3, 'wood');
    b.dot(4, 22, 'pink');
    b.dot(6, 22, 'mint');
  },
  cat_bed(b) {
    b.oval(0, 4, 16, 12, 'rose', 'ink');
    b.oval(1, 4, 14, 9, 'pink', 'ink');
    b.oval(3, 6, 10, 5, 'cream');
    b.line(4, 12, 11, 12, 'pink');
  },
  cat_tree(b) {
    b.oval(0, 25, 16, 7, 'wood', 'ink');
    b.box(6, 4, 4, 25, 'wood');
    for (const y of [9, 13, 23, 26]) b.line(7, y, 8, y, 'cream');
    b.box(1, 15, 14, 7, 'walnut');
    b.oval(5, 16, 6, 6, 'ink');
    b.oval(3, 2, 12, 6, 'pine', 'ink');
    b.line(6, 3, 11, 3, 'mint');
  },
  rug(b) {
    b.oval(0, 1, 32, 14, 'rose', 'walnut');
    b.oval(3, 3, 26, 10, 'pink');
    b.oval(6, 5, 20, 6, 'rose');
    b.poly([[11, 8], [16, 5], [21, 8], [16, 11]], 'gold');
  },
};

export function drawTiles() {
  const sheet = new Bitmap(128, 80);
  for (const [id, [x, y, w, h]] of Object.entries(tileItems)) {
    const b = new Bitmap(w, h);
    tiles[id](b);
    sheet.paste(b, x, y);
  }
  return sheet;
}
