import { describe, expect, it } from 'vitest';
import { manifestSchema, objectContentType, packagePathSchema, runtimeMessageSchema, versionPrefix } from '../packages/contracts/src/play.js';

const gameId = '10000000-0000-4000-8000-000000000001';
const versionId = '20000000-0000-4000-8000-000000000001';
const session = '30000000-0000-4000-8000-000000000001';

describe('published game contracts', () => {
  it('uses a stable package prefix and serves known asset types', () => {
    expect(versionPrefix(gameId, versionId)).toBe(`games/${gameId}/versions/${versionId}/`);
    expect(packagePathSchema.parse('assets/star.webp')).toBe('assets/star.webp');
    expect(packagePathSchema.safeParse('https://example.invalid/star.webp').success).toBe(false);
    expect(objectContentType('game.js')).toBe('text/javascript; charset=utf-8');
    expect(objectContentType('notes.txt')).toBeUndefined();
  });

  it('requires the supported protocol, entry and package-local assets', () => {
    const manifest = { protocolVersion: 1, gameId, versionId, entry: 'index.html',
      title: '样例', instructions: '接住星星', cover: 'cover.png', assets: {} };
    expect(manifestSchema.parse(manifest)).toEqual(manifest);
    expect(manifestSchema.safeParse({ ...manifest, protocolVersion: 2 }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...manifest, entry: 'game.js' }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...manifest, cover: '/cover.png' }).success).toBe(false);
  });

  it('accepts structured terminal messages with finite scores', () => {
    const message = { type: 'game-over', session, outcome: 'lose', score: 1 };
    expect(runtimeMessageSchema.parse(message)).toEqual(message);
    expect(runtimeMessageSchema.safeParse({ ...message, score: Infinity }).success).toBe(false);
    expect(runtimeMessageSchema.safeParse({ ...message, session: 'wrong-session' }).success).toBe(false);
  });
});
