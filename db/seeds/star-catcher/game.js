(() => {
  const lanes = [0.69, 0.29, 0.75, 0.41, 0.62, 0.21, 0.52];
  const trayWidth = 104;

  defineGame({
    init({ width, height, seed }) {
      const background = Array.from({ length: 68 }, (_, index) => ({
        x: (index * 197 + seed) % width,
        y: (index * index * 71 + 114) % height,
        radius: index % 7 === 0 ? 2 : 1,
      }));
      return {
        width, height, background,
        trayX: width / 2,
        star: { x: width * lanes[0], y: 66 },
        round: 0, caught: 0, missed: 0, elapsed: 0,
      };
    },
    update(state, dtMs, input) {
      const seconds = dtMs / 1000;
      const left = input.keys.includes('ArrowLeft') || input.keys.includes('a');
      const right = input.keys.includes('ArrowRight') || input.keys.includes('d');
      const nextX = input.pointer.down
        ? input.pointer.x
        : state.trayX + (Number(right) - Number(left)) * 380 * seconds;
      state.trayX = Math.min(state.width - trayWidth / 2, Math.max(trayWidth / 2, nextX));
      state.elapsed += dtMs;
      state.star.y += (155 + state.caught * 9) * seconds;

      const trayY = state.height - 48;
      if (state.star.y >= trayY - 10 && state.star.y <= trayY + 10 &&
          Math.abs(state.star.x - state.trayX) <= trayWidth / 2) {
        state.caught += 1;
        if (state.caught === 5) return { outcome: 'win', score: state.caught, reason: '已接住五颗星星。' };
        nextStar(state);
      } else if (state.star.y > state.height + 14) {
        state.missed += 1;
        if (state.missed === 3) return { outcome: 'lose', score: state.caught, reason: '已经漏掉三颗星星。' };
        nextStar(state);
      }
    },
    render(state, draw) {
      draw.clear('#11152e');
      for (const point of state.background) draw.circle(point.x, point.y, point.radius, '#45517a');
      draw.circle(581, 182, 118, '#1b2150');
      draw.circle(581, 182, 95, '#222858');
      draw.line(0, 355, state.width, 355, '#2c365d');
      for (let x = 0; x < state.width; x += 48) draw.line(x, 450, 360 + (x - 360) * 0.65, 355, '#252e52');
      for (const y of [377, 410, 449]) draw.line(0, y, state.width, y, '#252e52');

      draw.rect(0, 0, state.width, 56, '#171c38');
      draw.text(`已收集  ${state.caught} / 5`, 24, 36, '#ffe1a7', 17);
      draw.text(`漏接  ${state.missed} / 3`, 598, 36, '#e0ddff', 17);
      const { x, y } = state.star;
      const pulse = Math.sin(state.elapsed / 120) * 2;
      draw.circle(x, y, 20 + pulse, '#3f3650');
      draw.line(x - 13, y, x + 13, y, '#ffd787', 3);
      draw.line(x, y - 13, x, y + 13, '#ffd787', 3);
      draw.circle(x, y, 5, '#fff1c6');
      draw.rect(state.trayX - trayWidth / 2, state.height - 47, trayWidth, 6, '#d9caff');
      draw.rect(state.trayX - 40, state.height - 41, 80, 10, '#a994ff');
      draw.rect(state.trayX - 25, state.height - 31, 50, 5, '#5c56a4');
    },
  });

  function nextStar(state) {
    state.round += 1;
    state.star = { x: state.width * lanes[state.round % lanes.length], y: 66 };
  }
})();
