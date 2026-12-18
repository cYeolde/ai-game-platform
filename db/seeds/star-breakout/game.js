function game_dock(state) {
  state.ballX = state.paddleX;
  state.ballY = state.paddleY - 10;
  state.vx = 0;
  state.vy = 0;
  state.delay = 650;
}

function game_reset(state) {
  state.score = 0;
  state.remaining = 12;
  state.lives = 3;
  state.phase = 0;
  state.paddleX = state.width / 2;
  state.dragging = false;
  state.direction = 1;
  for (let i = 0; i < 12; i++) {
    state.bricks[i].alive = true;
  }
  game_dock(state);
}

function game_step(state, seconds) {
  const r = 6;
  const oldX = state.ballX;
  const oldY = state.ballY;
  let x = oldX + state.vx * seconds;
  let y = oldY + state.vy * seconds;

  if (x < r) {
    x = r;
    state.vx = Math.abs(state.vx);
  }
  if (x > state.width - r) {
    x = state.width - r;
    state.vx = -Math.abs(state.vx);
  }
  if (y < r) {
    y = r;
    state.vy = Math.abs(state.vy);
  }

  const contactY = state.paddleY - r;
  if (state.vy > 0 && oldY <= contactY && y >= contactY && y > oldY) {
    const hitX = oldX + (x - oldX) * (contactY - oldY) / (y - oldY);
    const offset = hitX - state.paddleX;
    if (Math.abs(offset) <= state.paddleHalf + r) {
      const angle = Math.max(-1, Math.min(1, offset / state.paddleHalf)) * 1.02;
      const speed = Math.min(450, Math.hypot(state.vx, state.vy) + 12);
      state.vx = Math.sin(angle) * speed;
      state.vy = -Math.max(150, Math.cos(angle) * speed);
      y = contactY - 0.1;
    }
  }

  let hit = false;
  for (let i = 0; i < 12; i++) {
    const brick = state.bricks[i];
    if (brick.alive && !hit) {
      const right = brick.x + state.brickWidth;
      const bottom = brick.y + 26;
      const dx = x - Math.max(brick.x, Math.min(right, x));
      const dy = y - Math.max(brick.y, Math.min(bottom, y));
      if (dx * dx + dy * dy <= r * r) {
        const left = Math.abs(x - (brick.x - r));
        const rightEdge = Math.abs(right + r - x);
        const top = Math.abs(y - (brick.y - r));
        const bottomEdge = Math.abs(bottom + r - y);
        const side = Math.min(left, rightEdge);
        const cap = Math.min(top, bottomEdge);
        if (side < cap || (side === cap && Math.abs(state.vx) > Math.abs(state.vy))) {
          if (left < rightEdge) {
            x = brick.x - r - 0.1;
            state.vx = -Math.abs(state.vx);
          } else {
            x = right + r + 0.1;
            state.vx = Math.abs(state.vx);
          }
        } else {
          if (top < bottomEdge) {
            y = brick.y - r - 0.1;
            state.vy = -Math.abs(state.vy);
          } else {
            y = bottom + r + 0.1;
            state.vy = Math.abs(state.vy);
          }
        }
        brick.alive = false;
        hit = true;
        state.score += 100;
        state.remaining -= 1;
        if (state.remaining === 0) {
          state.phase = 1;
          state.vx = 0;
          state.vy = 0;
        }
      }
    }
  }

  state.ballX = x;
  state.ballY = y;
  if (state.phase === 0 && y - r > state.height) {
    state.lives -= 1;
    if (state.lives > 0) {
      state.direction = -state.direction;
      game_dock(state);
    } else {
      state.phase = 2;
      state.vx = 0;
      state.vy = 0;
    }
  }
}

defineGame({
  init(config) {
    const width = config.width;
    const height = config.height;
    const state = {
      width: width,
      height: height,
      paddleY: height - 48,
      paddleHalf: 55,
      brickWidth: (width - 158) / 6,
      badgeWidth: 87,
      badgeHeight: 87,
      stars: [],
      bricks: []
    };
    const assets = config.assets;
    if (assets && assets[0] && assets[0].width > 0 && assets[0].height > 0) {
      const scale = Math.min(156 / assets[0].width, 87 / assets[0].height);
      state.badgeWidth = assets[0].width * scale;
      state.badgeHeight = assets[0].height * scale;
    }
    let seed = Math.abs(Math.floor(Number(config.seed) || 37)) % 65521;
    for (let i = 0; i < 22; i++) {
      seed = (seed * 25173 + 13849) % 65521;
      const x = 12 + seed / 65521 * (width - 24);
      seed = (seed * 25173 + 13849) % 65521;
      state.stars[i] = {
        x: x,
        y: 12 + seed / 65521 * (height - 24),
        size: i % 7 === 0 ? 1.55 : 0.75
      };
    }
    for (let i = 0; i < 12; i++) {
      state.bricks[i] = {
        x: 54 + (i % 6) * (state.brickWidth + 10),
        y: i < 6 ? 124 : 163,
        alive: true
      };
    }
    game_reset(state);
    return state;
  },

  update(state, dtMs, input) {
    const p = input.pointer;
    const center = state.width / 2;
    if (state.phase !== 0) {
      if (input.justPressed.includes(" ") ||
          (p && p.justPressed && p.x >= center - 76 && p.x <= center + 76 && p.y >= 326 && p.y <= 362)) {
        game_reset(state);
      }
      return;
    }

    const ms = Math.max(0, Math.min(50, dtMs));
    let move = 0;
    if (input.keys.includes("ArrowLeft") || input.keys.includes("a")) {
      move -= 1;
    }
    if (input.keys.includes("ArrowRight") || input.keys.includes("d")) {
      move += 1;
    }

    if (!p || !p.down) {
      state.dragging = false;
    } else if (p.x >= 0 && p.x <= state.width && p.y >= 0 && p.y <= state.height) {
      state.dragging = true;
    }
    let target = state.paddleX + move * ms * 0.51;
    if (state.dragging && p) {
      target = p.x;
    }
    state.paddleX = Math.max(state.paddleHalf, Math.min(state.width - state.paddleHalf, target));

    if (state.delay > 0) {
      state.ballX = state.paddleX;
      state.delay = Math.max(0, state.delay - ms);
      if (state.delay === 0) {
        state.vx = 145 * state.direction;
        state.vy = -253;
      }
    } else {
      for (let i = 0; i < 8; i++) {
        if (state.phase === 0 && state.delay === 0 && ms > 0) {
          game_step(state, ms / 8000);
        }
      }
    }

    if (state.phase === 1) {
      return {outcome: "win", score: state.score, reason: "星辉通关！"};
    }
    if (state.phase === 2) {
      return {outcome: "lose", score: state.score, reason: "游戏结束"};
    }
  },

  render(state, draw) {
    const w = state.width;
    const h = state.height;
    const cx = w / 2;
    draw.clear("#0B1230");
    draw.rect(0, 94, w, 109, "#0D1536");
    draw.rect(0, h - 26, w, 26, "#090F27");
    for (let i = 0; i < 22; i++) {
      const star = state.stars[i];
      draw.circle(star.x, star.y, star.size, i % 7 === 0 ? "#8EA7E5" : "#394C7D");
    }
    draw.line(1, 0, 1, h - 26, "#253966", 2);
    draw.line(w - 1, 0, w - 1, h - 26, "#253966", 2);
    draw.line(0, 1, w, 1, "#253966", 2);
    draw.line(28, 103, w - 28, 103, "#26365F", 1);
    draw.line(28, h - 26, w - 28, h - 26, "#25365D", 1);

    draw.rect(34, 23, 114, 60, "#111D40");
    draw.rect(157, 23, 116, 60, "#111D40");
    draw.rect(w - 184, 23, 150, 60, "#111D40");
    draw.line(34, 23, 148, 23, "#7653A9", 1);
    draw.line(157, 23, 273, 23, "#3A789C", 1);
    draw.line(w - 184, 23, w - 34, 23, "#7653A9", 1);
    draw.text("分数", 46, 43, "#A7B5DE", 12);
    draw.text(`${state.score}`, 46, 69, "#F7EEFF", 23);
    draw.text("剩余砖块", 169, 43, "#A7B5DE", 12);
    draw.text(`${state.remaining} / 12`, 169, 69, "#A3F6FF", 20);
    draw.text("生命", w - 171, 43, "#A7B5DE", 12);
    for (let i = 0; i < 3; i++) {
      draw.text("♥", w - 170 + 33 * i, 71, i < state.lives ? "#FF71AA" : "#3D3C60", 25);
    }

    draw.circle(cx, 52, 45, "#16204A");
    draw.circle(cx, 52, 37, "#1E2856");
    draw.image("3459f1c1-8710-4bb1-b920-ee9ac51ecc0e", cx - state.badgeWidth / 2, 52 - state.badgeHeight / 2, state.badgeWidth, state.badgeHeight);

    for (let i = 0; i < 12; i++) {
      const b = state.bricks[i];
      if (b.alive) {
        const bw = state.brickWidth;
        const pink = i < 6;
        draw.rect(b.x - 2, b.y - 2, bw + 4, 30, pink ? "#4E1A60" : "#123C62");
        draw.rect(b.x, b.y, bw, 26, pink ? "#DF4CCF" : "#36D6F4");
        draw.rect(b.x + 1, b.y + 1, bw - 2, 24, pink ? "#812681" : "#096381");
        draw.rect(b.x + 4, b.y + 4, bw - 8, 8, pink ? "#AC319F" : "#1085A4");
        draw.line(b.x + 3, b.y + 2, b.x + bw - 3, b.y + 2, pink ? "#FFB9F8" : "#B9F8FF", 2);
        draw.line(b.x + 5, b.y + 21, b.x + bw - 5, b.y + 21, pink ? "#C640AB" : "#20B1CD", 1);
        draw.line(b.x + bw - 17, b.y + 5, b.x + bw - 26, b.y + 17, pink ? "#EA7BDB" : "#61D3ED", 2);
      }
    }

    const px = state.paddleX - state.paddleHalf;
    const py = state.paddleY;
    const pw = state.paddleHalf * 2;
    draw.rect(px, py - 2, pw, 16, "#164569");
    draw.rect(px, py, pw, 11, "#48D5F2");
    draw.rect(px + 4, py + 2, pw - 8, 6, "#217EB8");
    draw.line(px + 4, py + 1, px + pw - 4, py + 1, "#D9FBFF", 2);
    draw.rect(px + 5, py + 5, 9, 4, "#E975F1");
    draw.rect(px + pw - 14, py + 5, 9, 4, "#E975F1");

    if (state.phase !== 2) {
      if (state.delay > 0) {
        draw.circle(state.ballX, state.ballY, 10 + 3 * state.delay / 650, "#1B4B72");
      } else {
        draw.circle(state.ballX - state.vx * 0.026, state.ballY - state.vy * 0.026, 3, "#235275");
        draw.circle(state.ballX - state.vx * 0.014, state.ballY - state.vy * 0.014, 5, "#337F9D");
        draw.circle(state.ballX, state.ballY, 9, "#245A81");
      }
      draw.circle(state.ballX, state.ballY, 6, "#A1F3FF");
      draw.circle(state.ballX - 1, state.ballY - 1, 3, "#F4FFFF");
    }
    draw.text("星辉打砖块", 28, h - 9, "#A9B9E2", 12);
    draw.text("← / →  或  A / D     ·     按住鼠标拖动", w - 285, h - 9, "#A9B9E2", 12);

    if (state.phase !== 0) {
      draw.rect(2, 105, w - 4, h - 132, "rgba(5, 9, 26, 0.72)");
      draw.rect(cx - 151, 207, 302, 176, state.phase === 1 ? "#4DD9F2" : "#DA66C3");
      draw.rect(cx - 149, 209, 298, 172, "#111B3B");
      draw.text(state.phase === 1 ? "星辉通关！" : "游戏结束", cx - 110, 249, "#F1F6FF", 28);
      draw.text(`最终得分  ${state.score}`, cx - 110, 282, "#A9F1FF", 18);
      if (state.phase === 2) {
        draw.text(`剩余砖块  ${state.remaining} / 12`, cx - 110, 306, "#B3C2EA", 14);
      }
      draw.rect(cx - 76, 326, 152, 36, "#69E7FC");
      draw.rect(cx - 74, 328, 148, 32, "#205278");
      draw.text("再玩一次", cx - 34, 350, "#E9FCFF", 17);
    }
  }
});