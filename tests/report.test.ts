import { describe, expect, it } from 'vitest';
import { emptyResults, evalMarkdown, type DeviceInfo } from '../src/eval/report';

const device: DeviceInfo = {
  laptop: 'MacBook Air M2', personId: 'P01', room: 'Dorm', browser: 'Chrome', sampleRate: 48000, mode: 'mono',
  carriers: [19500], medianSnrDb: 52, detector: 'rules',
};

describe('evaluation Markdown report', () => {
  it('shows "pending real data" for everything before any test is run', () => {
    const md = evalMarkdown(emptyResults(device));
    expect(md.match(/pending real data/g)).toHaveLength(7); // 5 original rows + 2 typing-guard rows
    expect(md).toContain('| Metric | Target | Result | Verdict |');
  });

  it('grades each target and flags too-short false-trigger tests', () => {
    const r = emptyResults(device);
    r.falseTriggers = [{ activity: 'typing', minutes: 12, events: [{ atSec: 30, label: 'push' }] }];
    r.latency = [120, 130, 125, 140, 135].map((totalMs) => ({ label: 'push', totalMs, algorithmicMs: 106 }));
    r.range = [
      ...Array.from({ length: 10 }, () => ({ distanceCm: 10, expected: 'push', detected: 'push' as string | null })).map((t, i) => (i === 0 ? { ...t, detected: null } : t)),
      ...Array.from({ length: 10 }, (_, i) => ({ distanceCm: 50, expected: 'push', detected: i < 4 ? 'push' : null })),
    ];
    const md = evalMarkdown(r);
    expect(md).toMatch(/False triggers \/ 10 min \| < 1 \| 0\.83 .*\| PASS \(needs >= 30 min/);
    expect(md).toMatch(/Latency.*\| 130 ms .*\| PASS/);
    expect(md).toMatch(/Detection rate at 10 cm \| >= 80% \| 90% \(9\/10; 0 wrong, 1 missed\) \| PASS/);
    expect(md).toMatch(/Detection rate at 25 cm \| >= 80% \| pending real data/);
    expect(md).toMatch(/Detection rate at 50 cm .*\| FAIL/);
    expect(md).toContain('| typing | 12.0 | 1 | 0.83 |');
  });
});
