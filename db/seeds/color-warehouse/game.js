defineGame({
  init(config) {
    return {
      width: config.width,
      height: config.height,
      stripeOffset: Math.abs(Math.floor(Number(config.seed) || 0)) % 24,
      hasAssets: config.assets ? true : false,
      remaining: 20000,
      score: 0,
      target: "青圆一号",
      pointerDown: false,
      outcome: ""
    };
  },

  update(state, dtMs, input) {
    if (state.outcome === "win") {
      return { outcome: "win", score: state.score, reason: "收齐货物" };
    }
    if (state.outcome === "lose") {
      return { outcome: "lose", score: state.score, reason: "时间到" };
    }

    state.remaining = Math.max(0, state.remaining - Math.max(0, dtMs));
    if (state.remaining === 0) {
      state.target = "时间到";
      state.outcome = "lose";
      return { outcome: "lose", score: state.score, reason: "时间到" };
    }

    const pointer = input.pointer;
    const down = pointer ? pointer.down : false;
    const pressed = down && !state.pointerDown;
    state.pointerDown = down;

    if (pressed) {
      const x = pointer.x * 720 / state.width;
      const y = pointer.y * 450 / state.height;
      const dx = x - (180 + state.score * 180);
      const dy = y - 225;
      if (dx * dx + dy * dy <= 55 * 55) {
        state.score += 1;
        if (state.score === 3) {
          state.target = "已收齐";
          state.outcome = "win";
          return { outcome: "win", score: state.score, reason: "收齐货物" };
        }
        state.target = state.score === 1 ? "青圆二号" : "青圆三号";
      }
    }
  },

  render(state, draw) {
    draw.clear("#130F21");
    draw.rect(0, 0, 720, 5, "#FF00BD");

    draw.text("彩色货仓", 24, 44, "#FFFFFF", 25);
    draw.text(`得分 ${state.score}/3`, 224, 43, "#F2EAFB", 18);
    const timerColor = state.remaining <= 5000 ? "#FF8BC9" : "#00F5FF";
    draw.text(`剩余 ${Math.ceil(state.remaining / 1000)} 秒`, 350, 43, timerColor, 18);
    draw.text(`目标：${state.target}`, 496, 43, "#F2EAFB", 18);
    draw.rect(24, 62, 672, 6, "#40324F");
    if (state.remaining > 0) {
      draw.rect(24, 62, 672 * state.remaining / 20000, 6, timerColor);
    }

    draw.rect(24, 86, 672, 258, "#20182F");
    draw.line(24, 120, 696, 120, "#302641", 1);
    draw.line(24, 309, 696, 309, "#302641", 1);
    for (let i = 0; i < 27; i++) {
      const x = 25 + state.stripeOffset + 24 * i;
      draw.line(x, 335, x + 7, 342, "#433454", 2);
    }

    if (state.outcome === "") {
      for (let i = 0; i < 3; i++) {
        const x = 180 + i * 180;
        const active = i === state.score;
        const collected = i < state.score;
        const slotColor = active ? "#00F5FF" : collected ? "#6BD4C5" : "#A599BA";
        draw.text(`0${i + 1}`, x - 10, 110, slotColor, 14);
        if (!active) {
          draw.line(x - 31, 225, x + 31, 225, "#40324F", 2);
        }
        const label = active ? "待收集" : collected ? "已收集" : "未解锁";
        draw.text(label, x - 24, 298, slotColor, 16);
      }

      const x = 180 + state.score * 180;
      draw.rect(x - 77, 175, 160, 110, "#100D18");
      draw.rect(x - 80, 170, 160, 110, "#FF00BD");
      draw.circle(x, 225, 55, "#00F5FF");
      draw.text(`0${state.score + 1}`, x - 15, 234, "#152238", 24);
    } else {
      const win = state.outcome === "win";
      const accent = win ? "#00F5FF" : "#FF8BC9";
      draw.rect(196, 146, 328, 158, "#302441");
      draw.rect(196, 146, 328, 4, accent);
      draw.text(win ? "收齐货物" : "时间到", win ? 288 : 306, 219, accent, 36);
      draw.text(`最终得分 ${state.score}/3`, 297, 264, "#FFFFFF", 20);
    }

    draw.rect(24, 362, 672, 64, "#20182F");
    draw.text(
      state.outcome === "" ? "点击或轻触亮青色圆形，按顺序收齐货物" : "本轮收集已结束",
      42, 401, "#E0D5ED", 18
    );
    draw.text("货签样式", 545, 399, "#BCAFCD", 15);
    draw.rect(619, 373, 61, 42, state.hasAssets ? "#40324F" : "#302641");
    draw.image("060bcb9b-c12f-4ba8-a14a-f2e6e648b5a5", 623, 377, 53, 34);
  }
});