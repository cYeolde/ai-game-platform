import { describe, expect, it, vi } from 'vitest';
import { validateGame } from '../apps/worker/src/validator.js';
import { responsesModel } from '../apps/worker/src/responses.js';
import { isPackageFile } from '../packages/contracts/src/play.js';
import { issuePreview, verifyPreview } from '../packages/platform/src/preview.js';

const gameId = '10000000-0000-4000-8000-000000000001';
const versionId = '20000000-0000-4000-8000-000000000002';
const assetId = '50000000-0000-4000-8000-000000000005';
const playable = [
  'function game_move(x) { return Math.max(0, x + 15); }',
  'defineGame({',
  'init(config) { return { x: 0, width: config.width }; },',
  'update(state, dtMs, input) { if (input.keys.includes("ArrowRight")) state.x = game_move(state.x);',
  'if (state.x >= 5) return {outcome: "win",score: 1}; },',
  'render(state, draw) { draw.clear("#234567");',
  'draw.image("' + assetId + '", state.x, 20, 32, 32); } });',
].join('\n');

describe('generated source', () => {
  it('accepts registered controls, rendering, helpers and outcome', () => {
    expect(validateGame(playable, assetId)).toEqual([]);
    expect(validateGame(playable, null)).toMatchObject([{ code: 'ASSET_UNKNOWN' }]);
  });

  it('guides the coder to move drawing calls from helpers back into render', () => {
    const withDrawHelper = 'function game_drawStar(paint, x) { paint.circle(x, 20, 9, "#FFC84E"); }\n' +
      playable.replace('draw.clear("#234567");', 'draw.clear("#234567"); game_drawStar(draw, state.x);');
    expect(validateGame(withDrawHelper, assetId)).toMatchObject([{
      code: 'DRAW_SCOPE', line: 1, column: 36,
      message: expect.stringContaining('Move the drawing calls into render'),
    }, { code: 'DRAW_SCOPE' }]);
    const withDrawArgument = playable.replace('draw.clear("#234567");', 'draw.clear("#234567"); game_move(draw);');
    expect(validateGame(withDrawArgument, assetId)).toMatchObject([{ code: 'DRAW_SCOPE' }]);
    const corrected = playable.replace('draw.clear("#234567");',
      'draw.clear("#234567"); draw.circle(game_move(state.x), 20, 9, "#FFC84E");');
    expect(validateGame(corrected, assetId)).toEqual([]);
  });

  it('collects independent findings while preserving lexical bindings and loop budgets', () => {
    const invalid = playable
      .replace('if (input.keys.includes("ArrowRight"))', 'if (input.keys.includes("Enter"))')
      .replace('if (state.x >= 5)', 'for (let i = 0; i < 128; i++) { break; }\n' +
        'for (let j = 0; j < 128; j++) { state.x += 1; }\nif (state.x >= 5)')
      .replace('draw.clear("#234567");', 'const shade = state["color"]; draw.clear(shade); draw.circle(10, 20);');
    expect(validateGame(invalid, assetId)).toMatchObject([
      { code: 'UNSUPPORTED_INPUT_KEY', line: 4 },
      { code: 'STATEMENT_FORBIDDEN', line: 5, message: expect.stringContaining('if guard') },
      { code: 'PROPERTY_FORBIDDEN', line: 8, message: expect.stringContaining('dot notation') },
      { code: 'CALL_ARITY', line: 8, message: expect.stringContaining('4 arguments') },
    ]);
  });

  it('caps AST diagnostics and reports a syntax failure before AST checks', () => {
    const invalid = playable.replace('draw.clear("#234567");', 'draw.circle(10, 20); '.repeat(20));
    expect(validateGame(invalid, assetId)).toHaveLength(12);
    expect(validateGame('const = ;\n' + invalid, assetId)).toMatchObject([{ code: 'INVALID_SYNTAX' }]);
  });

  it('allows a moderate weighted budget and rejects a much heavier callback', () => {
    const update = 'for (let i = 0; i < 24; i++) { for (let j = 0; j < 20; j++) { BODY } }';
    const source = (repetitions: number) => playable.replace('if (state.x >= 5)', update.replace('BODY',
      'state.x += Math.abs(state.width - state.x); '.repeat(repetitions)) + ' if (state.x >= 5)');
    expect(validateGame(source(6), assetId)).toEqual([]);
    expect(validateGame(source(18), assetId)).toMatchObject([{ code: 'EXECUTION_COMPLEXITY' }]);
    expect(validateGame(source(6).replace('j < 20', 'j < 24'), assetId)).toMatchObject([{ code: 'LOOP_BOUND' }]);
  });

  it('accepts lowercase WASD and explains why uppercase literals are rejected', () => {
    expect(validateGame(playable.replace('ArrowRight', 'd'), assetId)).toEqual([]);
    expect(validateGame(playable.replace('ArrowRight', 'D'), assetId)).toMatchObject([{
      code: 'UNSUPPORTED_INPUT_KEY', message: expect.stringContaining('WASD keys must be lowercase'),
    }]);
  });

  it.each([
    ['let x = ;', 'INVALID_SYNTAX'],
    ['defineGame({});', 'REGISTRATION'],
    [playable.replace('ArrowRight', 'Enter'), 'UNSUPPORTED_INPUT_KEY'],
    [playable.replace('game_move(state.x)', 'fetch(state.x)'), 'CALL_FORBIDDEN'],
    [playable.replace('state.x =', 'state["x"] ='), 'PROPERTY_FORBIDDEN'],
    [playable.replace('return Math.max(0, x + 15)', 'return game_move(x)'), 'CALL_FORBIDDEN'],
    [playable.replace('draw.clear("#234567");', 'for (let i = 0; i < 999; i++) draw.clear("#234567");'), 'LOOP_BOUND'],
    [playable.replace('draw.image("' + assetId + '", state.x, 20, 32, 32);', ''), 'ASSET_REQUIRED'],
    [playable.replace('state.x, 20, 32, 32', '720, 20, 32, 32'), 'ASSET_NOT_VISIBLE'],
    [playable.replace('state.x, 20, 32, 32', '0, 20, 32, 0'), 'ASSET_NOT_VISIBLE'],
  ])('reports invalid source with a stable code', (source, code) => {
    expect(validateGame(source, assetId)).toMatchObject([{ code, line: expect.any(Number), column: expect.any(Number) }]);
  });
});

describe('Responses integration', () => {
  const design = {
    title: '蓝色弹珠', description: '把蓝色弹珠移到终点', tags: ['移动'], instructions: '向右移动',
    themeColor: '#352850', mechanic: '横向移动', controls: '右方向键', objective: '到达终点', scoring: '终点得 1 分',
    win: '到达终点', lose: '超时', asset: { id: assetId, use: '作为玩家角色' },
  };

  it('sends the thumbnail only to Planner and passes the validated design and diagnostics to Coder', async () => {
    const inputs: { input: { content: { type: string; text?: string; image_url?: string }[] }[]; store: boolean }[] = [];
    const model = responsesModel({
      OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'http://localhost:12345/v1', OPENAI_MODEL: 'fixture',
    }, async (input, init) => {
      expect(String(input)).toBe('http://localhost:12345/v1/responses');
      expect(init?.redirect).toBe('error');
      inputs.push(JSON.parse(String(init?.body)));
      return Response.json({ object: 'response', status: 'completed', output: [{
        type: 'message', role: 'assistant', content: [{
          type: 'output_text', text: inputs.length === 1 ? JSON.stringify({ decision: 'allow', design }) : playable,
        }],
      }], usage: { input_tokens: 9, output_tokens: 10 } });
    });
    const signal = new AbortController().signal;
    const plan = await model.plan('图片里的物体当作玩家', {
      id: assetId, mediaType: 'image/png', width: 32, height: 32, thumbnail: Buffer.from('test-thumbnail'),
    }, signal);
    const invalid = playable.replace('ArrowRight', 'Enter').replace('draw.clear("#234567")', 'draw.circle(10, 20)');
    const diagnostics = validateGame(invalid, assetId);
    expect(diagnostics.map(({ code }) => code)).toEqual(['UNSUPPORTED_INPUT_KEY', 'CALL_ARITY']);
    expect(plan.value).toEqual({ decision: 'allow', design });
    if (plan.value.decision !== 'allow') throw new Error('Expected allowed plan');
    const code = await model.code(plan.value.design, signal, { source: invalid, diagnostics });
    expect(inputs[0]).not.toHaveProperty('reasoning');
    expect(inputs[0]).toMatchObject({ store: false, input: [{ content: [
      { type: 'input_text' }, { type: 'input_image', image_url: expect.stringMatching(/^data:image\/webp;base64,/) },
    ] }] });
    const coding = inputs[1]?.input[0]?.content;
    expect(coding).toHaveLength(1);
    expect(JSON.parse(coding?.[0]?.text ?? '')).toEqual({ design, repair: { source: invalid, diagnostics } });
    expect(code).toMatchObject({ value: playable, usage: { inputTokens: 9, outputTokens: 10 } });
  });

  it.each([
    [{ decision: 'block', reasonCode: 'prompt_injection' }, true, true],
    [{ decision: 'block', reasonCode: 'unsafe_content', design: {} }, false, false],
    [{ decision: 'allow' }, false, false],
    [{ decision: 'block', reasonCode: 'unknown' }, false, false],
    [{ decision: 'allow', design: { ...design, asset: null } }, true, false],
    [{ decision: 'allow', design: { ...design, asset: null }, preservedRules: [], changes: ['提高速度'] }, false, true],
  ])('validates planning decision %j', async (payload, first, iteration) => {
    const model = responsesModel({
      OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'http://localhost:12345/v1', OPENAI_MODEL: 'fixture',
    }, async () => Response.json({ object: 'response', status: 'completed', output: [{
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(payload) }],
    }] }));
    const signal = new AbortController().signal;
    const initial = model.plan('移动游戏', null, signal);
    const revised = model.iterate('提高速度', null, {
      title: design.title, description: design.description, instructions: design.instructions, design: null, source: playable,
    }, signal);
    await Promise.all([
      first ? expect(initial).resolves.toMatchObject({ value: payload }) : expect(initial).rejects.toMatchObject({ code: 'PLANNER_INVALID_OUTPUT' }),
      iteration ? expect(revised).resolves.toMatchObject({ value: payload }) : expect(revised).rejects.toMatchObject({ code: 'PLANNER_INVALID_OUTPUT' }),
    ]);
  });

  it('reports a stage deadline as a model timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      const model = responsesModel({
        OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'http://localhost:12345/v1', OPENAI_MODEL: 'fixture',
      }, async (_input, init) => {
        init?.signal?.throwIfAborted();
        throw new Error('Expected the stage deadline to have elapsed');
      });
      await expect(model.plan('移动游戏', null, new AbortController().signal)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    } finally {
      timeout.mockRestore();
    }
  });

  it('sends configured reasoning effort and gives both coding paths 150 seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    const model = responsesModel({
      OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'http://localhost:12345/v1', OPENAI_MODEL: 'fixture',
      OPENAI_REASONING_EFFORT: 'low',
    }, async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ reasoning: { effort: 'low' } });
      init?.signal?.throwIfAborted();
      throw new Error('Expected the deadline to have elapsed');
    });
    const signal = new AbortController().signal;
    try {
      await expect(model.code(design, signal)).rejects.toMatchObject({
        code: 'MODEL_TIMEOUT', modelResult: { durationMs: expect.any(Number) },
      });
      await expect(model.patch({ decision: 'allow', design }, { ...design, design, source: playable }, signal))
        .rejects.toMatchObject({ code: 'MODEL_TIMEOUT', modelResult: { durationMs: expect.any(Number) } });
      expect(timeout.mock.calls).toEqual([[150_000], [150_000]]);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('preview scope', () => {
  it('expires and binds each signature to a version, game and signing key', () => {
    const now = Date.UTC(2026, 11, 17);
    const key = Buffer.alloc(32, 1);
    const { manifestUrl } = issuePreview(key, 'http://127.0.0.1:8081', gameId, versionId, now);
    const token = new URL(manifestUrl).pathname.split('/')[2] ?? '';
    expect(issuePreview(key, 'http://127.0.0.1:8081', gameId, versionId, now).token).not.toBe(token);
    expect(verifyPreview(key, token, gameId, versionId, now + 599_999)).toBe(true);
    expect(verifyPreview(key, token, gameId, versionId, now + 600_000)).toBe(false);
    expect(verifyPreview(key, token, gameId, assetId, now)).toBe(false);
    expect(verifyPreview(Buffer.alloc(32, 2), token, gameId, versionId, now)).toBe(false);
    expect(isPackageFile('assets/player.webp')).toBe(true);
    expect(isPackageFile('assets/other.js')).toBe(false);
    expect(isPackageFile('assets/../game.js')).toBe(false);
  });
});
