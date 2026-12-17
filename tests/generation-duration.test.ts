import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generationDuration, stageDuration } from '../apps/web/src/generation-duration.js';
import { jobResponse } from '../packages/contracts/src/create.js';

const evidence: unknown = JSON.parse(readFileSync(new URL('../docs/evidence/p3/real-dodge.json', import.meta.url), 'utf8'));
const { events } = jobResponse.pick({ events: true }).parse(evidence);

describe('generation duration', () => {
  it('counts the completed total once and only shows step durations on execution stages', () => {
    expect(generationDuration({ status: 'succeeded', events })).toBe('44.8s');
    expect(stageDuration(events, ['checking_input', 'planning'])).toBe('12.8s');
    expect(stageDuration(events, ['coding'])).toBe('31.8s');
    expect(stageDuration(events, ['completed'])).toBeUndefined();
  });

  it('uses measured failure totals without adding them to a stage', () => {
    const previous = events.slice(0, -1);
    const failure = { ...previous.at(-1)!, type: 'failed', durationMs: 47_052 };
    const failed = [...previous, failure];
    expect(generationDuration({ status: 'failed', events: failed })).toBe('47.1s');
    expect(stageDuration(failed, ['uploading'])).toBeUndefined();
  });

  it('estimates from timed steps during generation or when the terminal event has no duration', () => {
    const previous = events.slice(0, -1);
    const failure = { ...previous.at(-1)!, type: 'failed', durationMs: null };
    expect(generationDuration({ status: 'running', events: previous })).toBe('44.7s');
    expect(generationDuration({ status: 'failed', events: [...previous, failure] })).toBe('44.7s');
  });
});
