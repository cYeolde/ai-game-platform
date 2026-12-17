import type { GenerationJob } from '../../../packages/contracts/src/create.js';

type Event = GenerationJob['events'][number];

export function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function stageDuration(events: Event[], steps: string[]) {
  const durations = events.filter((event) => event.step !== 'completed' && steps.includes(event.step) && event.type === 'completed')
    .map((event) => event.durationMs);
  return formatRecordedDuration(durations);
}

export function generationDuration({ status, events, timing }: Pick<GenerationJob, 'status' | 'events' | 'timing'>, now = Date.now()) {
  if (status === 'pending' || status === 'running') {
    const start = timing?.startedAt ?? events[0]?.at;
    if (start) return formatDuration(Math.max(0, now - Date.parse(start)));
  }
  if (timing?.totalDurationMs != null) return formatDuration(timing.totalDurationMs);
  const terminal = events.at(-1);
  if (terminal?.durationMs != null && (
    (status === 'succeeded' && terminal.step === 'completed' && terminal.type === 'completed') ||
    (status === 'failed' && terminal.type === 'failed')
  )) {
    return formatDuration(terminal.durationMs);
  }
  return formatRecordedDuration(events.filter((event) => event.step !== 'completed' && event.type === 'completed')
    .map((event) => event.durationMs));
}

function formatRecordedDuration(durations: (number | null)[]) {
  const recorded = durations.filter((duration) => duration !== null);
  return recorded.length ? formatDuration(recorded.reduce((total, duration) => total + duration, 0)) : undefined;
}
