import { describe, expect, it } from 'vitest';
import { emptyResults, evalMarkdown, type DeviceInfo } from '../src/eval/report';
import { NO_INPUT_IDLE_MS, runTriggers, simulateTriggers, typingGuardSummary, type TypingGuardRun } from '../src/eval/typing-guard';

const device: DeviceInfo = { laptop: 'Test', personId: 'P01', room: 'R1', browser: 'Chrome', sampleRate: 48000, mode: 'mono', carriers: [20000], medianSnrDb: 40, detector: 'rules' };

// Synthetic events (not real data): idle 100 ms = mid-typing, 5000 ms = a pause.
const run = (events: [number, number | null][], minutes = 10): TypingGuardRun => ({
  startedAt: '2026-12-18T00:00:00Z', minutes, source: 'helper', typingGuardMs: 1200, cooldownMs: 800,
  events: events.map(([atMs, idleMs]) => ({ atMs, label: 'push', idleMs })),
});

describe('typing false-trigger replay', () => {
  it('guard OFF counts every gesture (minus cooldown); guard ON drops the ones during typing', () => {
    const r = run([[1000, 100], [20000, 5000], [40000, 300], [60000, 2000]]);
    expect(runTriggers(r)).toEqual({ detected: 4, guardOff: 4, guardOn: 2 });
  });

  it('applies the cooldown in both conditions', () => {
    const events = [[1000, 5000], [1500, 5000], [2500, 5000]].map(([atMs, idleMs]) => ({ atMs, label: 'pull', idleMs }));
    expect(simulateTriggers(events, { guardOn: false, typingGuardMs: 1200, cooldownMs: 800 })).toBe(2);
    expect(simulateTriggers(events, { guardOn: true, typingGuardMs: 1200, cooldownMs: 800 })).toBe(2);
  });

  it('unknown idle time is suppressed only with the guard on (same as the helper)', () => {
    const r = run([[1000, null]]);
    expect(runTriggers(r)).toMatchObject({ guardOff: 1, guardOn: 0 });
    expect(runTriggers(run([[1000, NO_INPUT_IDLE_MS]]))).toMatchObject({ guardOff: 1, guardOn: 1 });
  });

  it('order of events does not matter', () => {
    const a = run([[40000, 300], [1000, 100], [20000, 5000]]);
    expect(runTriggers(a)).toMatchObject({ guardOff: 3, guardOn: 1 });
  });

  it('pools runs into per-10-minute rates with Poisson intervals', () => {
    const s = typingGuardSummary([run([[1000, 100], [20000, 5000]], 10), run([[1000, 200]], 20)])!;
    expect(s.minutes).toBe(30);
    expect(s.guardOff.triggers).toBe(3);
    expect(s.guardOn.triggers).toBe(1);
    expect(s.guardOn.per10Min).toBeCloseTo(1 / 3, 6);
    expect(s.guardOn.pass).toBe(true);
    expect(typingGuardSummary([])).toBeNull();
  });
});

describe('typing test in the Markdown report', () => {
  it('reports both numbers and flags short runs', () => {
    const r = emptyResults(device);
    r.typingGuard = [run([[1000, 100], [20000, 5000], [40000, 300]], 12)];
    const md = evalMarkdown(r);
    expect(md).toMatch(/Typing: would-be triggers \/ 10 min, guard OFF \| \(baseline\) \| 2\.50 .*3 in 12\.0 min/);
    expect(md).toMatch(/Typing: would-be triggers \/ 10 min, guard ON \| < 1 \| 0\.83 .*\| PASS \(needs >= 30 min/);
    expect(md).toContain('| 1 | macOS (helper) | 12.0 | 1200 / 800 | 3 | 3 | 1 |');
  });

  it('handles results saved before the typing test existed', () => {
    const r = emptyResults(device);
    delete r.typingGuard;
    expect(evalMarkdown(r)).toContain('guard ON | < 1 | pending real data');
  });
});
