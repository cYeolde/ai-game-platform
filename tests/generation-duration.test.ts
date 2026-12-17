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

  it('uses the clock while active and estimates from recorded steps for older terminal responses', () => {
    const previous = events.slice(0, -1);
    const failure = { ...previous.at(-1)!, type: 'failed', durationMs: null };
    const start = Date.parse(previous[0]!.at);
    expect(generationDuration({ status: 'running', events: previous }, start + 45_000)).toBe('45.0s');
    expect(generationDuration({ status: 'running', events: previous }, start + 46_000)).toBe('46.0s');
    expect(generationDuration({ status: 'failed', events: [...previous, failure] })).toBe('44.7s');
  });

  it('uses server timing before any event and keeps failure total separate from a request duration', () => {
    const timing = { startedAt: '2026-12-18T00:00:00Z', totalDurationMs: null };
    const start = Date.parse(timing.startedAt);
    expect(generationDuration({ status: 'pending', events: [], timing }, start + 2_000)).toBe('2.0s');
    const failure = { ...events.at(-1)!, step: 'repairing', type: 'failed', durationMs: 150_016 };
    expect(generationDuration({ status: 'failed', events: [failure], timing: { ...timing, totalDurationMs: 241_713 } },
      start + 999_000)).toBe('241.7s');
  });
});
