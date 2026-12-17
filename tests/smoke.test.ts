import { describe, expect, it } from 'vitest';
import { smokeGame } from '../apps/worker/src/smoke-runner.js';
import { validateGame } from '../apps/worker/src/validator.js';

const script = (update: string, drawing = 'draw.rect(state.x, 20, 40, 40, "#fff");') => `
defineGame({
  init(config) { return { x: 30, item: null }; },
  update(state, dt, input) { ${update} },
  render(state, draw) { draw.clear("#000"); ${drawing} },
});`;

describe('Headless Smoke with statically valid candidates', () => {
  it('rejects the input-dependent candidate and accepts the repaired candidate following static revalidation', () => {
    const invalid = script('if (input.justPressed.includes("ArrowRight")) state.x = state.item.x;');
    const repaired = invalid.replace('state.item.x', 'state.x + 2');
    expect(validateGame(invalid, null)).toEqual([]);
    expect(smokeGame({ source: invalid, asset: null })).toEqual([
      expect.objectContaining({ code: 'SMOKE_UPDATE_EXCEPTION', phase: 'smoke', frame: 1, scenario: 'ArrowRight' }),
    ]);
    expect(validateGame(repaired, null)).toEqual([]);
    expect(smokeGame({ source: repaired, asset: null })).toEqual([]);
  });

  it.each([
    ['state.x = 0 / 0;', undefined, 'SMOKE_INVALID_STATE'],
    ['', 'draw.rect(10, 20, 10, 10, "black");', 'SMOKE_NO_DRAW'],
    ['', 'draw.rect(800, 20, 10, 10, "#fff");', 'SMOKE_NO_DRAW'],
    ['', 'draw.rect(10, 20, 10, 10, "transparent");', 'SMOKE_NO_DRAW'],
  ])('reports invalid state or no visible drawings (%s, %s)', (update, drawing, code) => {
    const source = script(update, drawing);
    expect(validateGame(source, null)).toEqual([]);
    expect(smokeGame({ source, asset: null })).toMatchObject([{ code }]);
  });

  it('requires a supplied asset to be visible within the scenarios', () => {
    const id = '060bcb9b-c12f-4ba8-a14a-f2e6e648b5a5';
    const asset = { id, width: 64, height: 64, mediaType: 'image/png' };
    const source = script(
      'state.x += 0;',
      'draw.rect(1, 1, 10, 10, "#fff"); draw.image("' + id + '", state.x + 900, 20, 40, 40);',
    );
    expect(validateGame(source, id)).toEqual([]);
    expect(smokeGame({ source, asset })).toMatchObject([{ code: 'SMOKE_ASSET_NOT_DRAWN' }]);
  });
});
