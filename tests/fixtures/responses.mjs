import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import sharp from 'sharp';

/** @param {{ prompt: string, asset: { id: string } | null }} input */
function plan(input) {
  const mode = ['exhaust', 'repair', 'smoke', 'mixed'].find((name) => input.prompt.includes('[' + name + ']')) ?? 'direct';
  return {
    title: '彩色竞速 · ' + mode, description: '移动角色到终点。', tags: ['竞速'], instructions: '按右方向键到达终点。',
    themeColor: '#123456', mechanic: mode, controls: '右方向键', objective: '到达终点', scoring: '到达得一分',
    win: '到达终点', lose: '超时', asset: input.asset ? { id: input.asset.id, use: '图片作为玩家角色' } : null,
  };
}

/** @param {string | undefined} assetId */
function script(assetId) {
  const draw = assetId ? 'draw.image("' + assetId + '", state.x, 60, 200, 200);' :
    'draw.rect(state.x, 60, 200, 200, "#0F0");';
  return [
    'defineGame({',
    'init(config) { return {x: 10, elapsed: 0}; },',
    'update(state, dtMs, input) { state.elapsed += dtMs;',
    'if (input.keys.includes("ArrowRight")) state.x += 550 * dtMs / 1000;',
    'if (state.x >= 70) return {outcome: "win", score: 1};',
    'if (state.elapsed >= 20000) return {outcome: "lose", score: 0}; },',
    'render(state, draw) { draw.clear("#123456"); ' + draw + ' }',
    '});',
  ].join('\n');
}

createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/responses');
    assert.equal(request.method, 'POST');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(payload.store, false);
    const parts = payload.input[0].content;
    const input = JSON.parse(parts[0].text);
    let text;
    if ('prompt' in input) {
      assert.match(payload.instructions, /Planner/);
      if (input.prompt.includes('[timeout]')) return;
      assert.equal(parts.length, input.asset ? 2 : 1);
      if (input.asset) {
        assert.equal(parts[1].type, 'input_image');
        const prefix = 'data:image/webp;base64,';
        assert.ok(parts[1].image_url.startsWith(prefix));
        const bytes = Buffer.from(parts[1].image_url.slice(prefix.length), 'base64');
        const { format, width, height } = await sharp(bytes).metadata();
        assert.equal(format, 'webp');
        assert.ok(width > 0 && height > 0 && width <= 768 && height <= 768);
      }
      const design = plan(input);
      text = JSON.stringify(input.base
        ? { decision: 'allow', design, preservedRules: ['方向键移动'], changes: ['更新目标'] }
        : { decision: 'allow', design });
    } else if (input.plan) {
      assert.match(payload.instructions, /Patcher/);
      assert.match(input.base.source, /defineGame/);
      text = JSON.stringify({ source: script(input.plan.design.asset?.id), changeSummary: '已更新目标' });
    } else {
      assert.match(payload.instructions, /Coder/);
      assert.equal(parts.length, 1);
      if (input.repair) {
        const { mechanic } = input.design;
        const expected = mechanic === 'smoke' || (mechanic === 'mixed' && input.repair.source.includes('defineGame'))
          ? 'SMOKE_UPDATE_EXCEPTION' : 'INVALID_SYNTAX';
        assert.deepEqual(input.repair.diagnostics.map((/** @type {{code: string}} */ item) => item.code), [expected]);
        if (expected === 'SMOKE_UPDATE_EXCEPTION') assert.equal(input.repair.diagnostics[0].scenario, 'ArrowRight');
      }
      const { mechanic, asset } = input.design;
      const broken = script(asset?.id).replace('state.x += 550 * dtMs / 1000', 'state.x = state.absent.x');
      text = mechanic === 'exhaust' || (mechanic === 'repair' && !input.repair) ||
        (mechanic === 'mixed' && (!input.repair || input.repair.source.includes('defineGame'))) ? 'let x = ;'
        : (mechanic === 'smoke' && !input.repair) || mechanic === 'mixed' ? broken : script(asset?.id);
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 11, output_tokens: 17 },
    }));
  } catch (error) {
    console.error('Fixture request failed', error instanceof Error ? error.name : 'Unknown');
    response.writeHead(400).end();
  }
}).listen(8087, '0.0.0.0');
