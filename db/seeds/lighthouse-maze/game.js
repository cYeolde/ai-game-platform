const maze = [
  '.......',
  '######.',
  '.......',
  '.######',
  '.......',
];

defineGame({
  init() {
    return { column: 0, row: 0, leftMs: 45000, moveMs: 0 };
  },
  update(state, dtMs, input) {
    state.leftMs -= dtMs;
    if (state.leftMs <= 0) return { outcome: 'lose', reason: '潮水已上涨' };

    state.moveMs = Math.max(0, state.moveMs - dtMs);
    if (state.moveMs > 0) return;
    let column = state.column;
    let row = state.row;
    if (input.keys.includes('ArrowLeft')) column--;
    else if (input.keys.includes('ArrowRight')) column++;
    else if (input.keys.includes('ArrowUp')) row--;
    else if (input.keys.includes('ArrowDown')) row++;
    else return;
    if (maze[row]?.[column] !== '.') return;
    state.column = column;
    state.row = row;
    state.moveMs = 115;
    if (column === 6 && row === 4) {
      return { outcome: 'win', score: Math.ceil(state.leftMs / 1000), reason: '已抵达灯塔' };
    }
  },
  render(state, draw) {
    draw.clear('#10252d');
    draw.text('礁岸灯塔', 68, 37, '#eef9f1', 23);
    draw.text('剩余 ' + Math.ceil(state.leftMs / 1000) + ' 秒', 524, 37, '#f5d384', 21);
    for (let row = 0; row < maze.length; row++) {
      for (let column = 0; column < maze[row].length; column++) {
        const x = 64 + column * 85;
        const y = 65 + row * 69;
        if (maze[row][column] === '#') {
          draw.rect(x, y, 81, 65, '#345a60');
          draw.line(x + 12, y + 47, x + 38, y + 17, '#588086', 4);
          draw.line(x + 38, y + 17, x + 65, y + 48, '#588086', 4);
        } else {
          draw.rect(x, y, 81, 65, '#18444d');
        }
      }
    }
    draw.circle(614, 373, 22, '#8d7945');
    draw.circle(614, 373, 12, '#f5d384');
    draw.circle(104 + state.column * 85, 97 + state.row * 69, 15, '#90e2c0');
  },
});
