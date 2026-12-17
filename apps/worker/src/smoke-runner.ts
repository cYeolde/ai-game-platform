import { createContext, Script } from 'node:vm';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';

type SmokeInput = {
  source: string;
  asset: { id: string; width: number; height: number; mediaType: string } | null;
};
export type { SmokeInput };
export const smokeVersion = 1;

export function smokeGame({ source, asset }: SmokeInput): Diagnostic[] {
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  try {
    new Script('(' + prepare.toString() + ')()').runInContext(context, { timeout: 100 });
    new Script(source, { filename: 'game.js' }).runInContext(context, { timeout: 200 });
    const result: string = new Script('runSmoke(' + JSON.stringify(asset) + ')').runInContext(context, { timeout: 700 });
    return JSON.parse(result);
  } catch (error) {
    const timeout = error && typeof error === 'object' && 'code' in error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    return [{ code: timeout ? 'SMOKE_TIMEOUT' : 'SMOKE_REGISTRATION', line: null, column: null,
      message: timeout ? 'Reduce per-frame computation.' : 'Register exactly one game before initialization.' }];
  }
}

function prepare() {
  type Asset = SmokeInput['asset'];
  type Game = {
    init(config: unknown): unknown;
    update(state: unknown, dt: number, input: unknown): { outcome?: string; score?: number } | undefined;
    render(state: unknown, draw: unknown): void;
  };
  let game: Game | undefined;
  Object.defineProperty(globalThis, 'defineGame', { value: (candidate: Game) => {
    if (game) throw Error('Already registered');
    game = candidate;
  } });
  Object.defineProperty(globalThis, 'runSmoke', { value: (asset: Asset) => {
    let frame = 0;
    let scenario = '';
    const fail = (code: string, message: string) => JSON.stringify([
      { code, message, line: null, column: null, phase: 'smoke', frame, scenario },
    ]);
    if (!game) return fail('SMOKE_REGISTRATION', 'Register a game with defineGame.');
    let paintedAsset = false;
    let painted = false;
    let visible = false;
    let calls = 0;
    let background = '';
    function checkState(state: unknown) {
      const pending = [state];
      const seen = new Set<object>();
      let textRemaining = 32_768;
      for (let remaining = 2048; pending.length; remaining--) {
        if (remaining <= 0) throw Error('State budget');
        const value = pending.pop();
        if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Non-finite state');
        if (typeof value === 'string' && (textRemaining -= value.length) < 0) throw Error('State budget');
        if (value && typeof value === 'object' && !seen.has(value)) {
          seen.add(value);
          if (Array.isArray(value) && value.length > 128) throw Error('Array budget');
          const values = Object.values(value);
          if (values.length + pending.length > remaining) throw Error('State budget');
          pending.push(...values);
        }
      }
    }
    function geometry(...values: number[]) {
      if (++calls > 2048 || values.some((value) => !Number.isFinite(value) || Math.abs(value) > 16384)) {
        throw Error('Drawing budget or geometry');
      }
    }
    function colorStyle(color: string) {
      if (typeof color !== 'string' || color.length > 120) throw Error('Invalid color');
      return color.trim().toLowerCase().replace(/\s/g, '').replace(/^(#)([0-9a-f])([0-9a-f])([0-9a-f])$/, '$1$2$2$3$3$4$4')
        .replace(/^(black|rgb\(0,0,0\))$/, '#000000');
    }
    function visibleRect(x: number, y: number, w: number, h: number, color?: string) {
      const style = color === undefined ? 'asset' : colorStyle(color);
      const transparent = /^(transparent|#[a-f0-9]{6}00|#[a-f0-9]{3}0|rgba\([^)]*,0(?:\.0+)?\))$/.test(style);
      return !transparent && style !== background && w > 0 && h > 0 && x < 720 && y < 450 && x + w > 0 && y + h > 0;
    }
    const draw = Object.freeze({
      clear(color: string) { geometry(); background = colorStyle(color); visible = false; },
      rect(x: number, y: number, w: number, h: number, color: string) {
        geometry(x, y, w, h); visible = visibleRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h), color) || visible;
      },
      circle(x: number, y: number, r: number, color: string) {
        geometry(x, y, r);
        if (r < 0) throw Error('Invalid radius');
        visible = visibleRect(x - r, y - r, r * 2, r * 2, color) || visible;
      },
      line(x1: number, y1: number, x2: number, y2: number, color: string, width = 1) {
        geometry(x1, y1, x2, y2, width);
        visible = visibleRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x1 - x2) + width, Math.abs(y1 - y2) + width, color) || visible;
      },
      text(text: string | number, x: number, y: number, color: string, size = 16) {
        geometry(x, y, size);
        if ((typeof text !== 'string' && typeof text !== 'number') || String(text).length > 512 || size < 1 || size > 256) {
          throw Error('Invalid text');
        }
        const value = String(text).trim();
        if (value) visible = visibleRect(x, y - size, size * value.length, size, color) || visible;
      },
      image(id: string, x: number, y: number, w: number, h: number) {
        geometry(x, y, w, h);
        if (!asset || id !== asset.id || w <= 0 || h <= 0) throw Error('Invalid image');
        if (visibleRect(x, y, w, h)) { paintedAsset = true; visible = true; }
      },
    });
    const scenarios = [
      { name: 'idle', keys: [] },
      ...['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', ' ', 'w', 'a', 's', 'd']
        .map((key) => ({ name: key, keys: [key] })),
      { name: 'pointer', keys: [] },
    ];
    for (const item of scenarios) {
      scenario = item.name;
      frame = 0;
      let state: unknown;
      try {
        state = game.init(Object.freeze({ width: 720, height: 450, seed: 42, assets: Object.freeze(asset ? [Object.freeze(asset)] : []) }));
      } catch {
        return fail('SMOKE_INIT_EXCEPTION', 'Initialization threw. Make sure referenced state and assets exist.');
      }
      for (frame = 0; frame <= 120; frame++) {
        let outcome: ReturnType<Game['update']> = undefined;
        const pressed = frame >= 1 && (frame - 1) % 30 < 20;
        const edge = frame >= 1 && (frame - 1) % 30 === 0;
        if (frame) {
          try {
            outcome = game.update(state, 1000 / 60, Object.freeze({
              keys: Object.freeze(pressed ? item.keys : []), justPressed: Object.freeze(edge ? item.keys : []),
              pointer: Object.freeze({ x: scenario === 'pointer' ? 60 + frame * 5 : 360, y: 225,
                down: scenario === 'pointer' && pressed, justPressed: scenario === 'pointer' && edge }),
            }));
          } catch {
            return fail('SMOKE_UPDATE_EXCEPTION', 'Update threw under simulated input. Initialize fields before reading them.');
          }
        }
        try {
          checkState(state);
          if (outcome !== undefined && (!outcome || !['win', 'lose'].includes(outcome.outcome ?? '') ||
              (outcome.score !== undefined && !Number.isFinite(outcome.score)))) throw Error('Invalid outcome');
        } catch {
          return fail('SMOKE_INVALID_STATE', 'Keep game state bounded, all numbers finite and outcomes valid.');
        }
        try {
          calls = 0;
          visible = false;
          game.render(state, draw);
          painted ||= visible;
        } catch {
          return fail('SMOKE_RENDER_EXCEPTION', 'Render threw. Use valid drawing arguments within the budgets.');
        }
        try { checkState(state); }
        catch { return fail('SMOKE_INVALID_STATE', 'Keep state bounded and finite after rendering.'); }
        if (outcome) break;
      }
    }
    if (!painted) return fail('SMOKE_NO_DRAW', 'Render visible game elements on the canvas besides clearing the background.');
    if (asset && !paintedAsset) return fail('SMOKE_ASSET_NOT_DRAWN', 'Draw a positive-area image inside the canvas during play.');
    return '[]';
  } });
}
