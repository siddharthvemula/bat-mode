import { describe, expect, it } from 'vitest';
import { ZERO_FEATURES, type FrameFeatures } from '../src/dsp/features';
import { bump, synthesize } from '../src/dsp/synth';
import { analyzeSignal } from '../src/gestures/offline';
import {
  DEFAULT_RULE_CONFIG, EpisodeSegmenter, RuleDetector, classifyEpisode, directionSegments,
  type DetectorFrame, type Episode,
} from '../src/gestures/rules';

const HOP_MS = DEFAULT_RULE_CONFIG.hopMs; // ~21.3 ms

/** Hand-made per-frame features: + = approaching (right shoulder), - = receding. */
function feat(right: number, left: number): FrameFeatures {
  const score = right + left;
  return { ...ZERO_FEATURES, rightScore: right, leftScore: left, score, moving: score >= 6 };
}
function framesFrom(seq: [number, number][][], t0 = 1000): DetectorFrame[] {
  return seq.map((carriers, i) => ({ tMs: t0 + i * HOP_MS, carriers: carriers.map(([r, l]) => feat(r, l)) }));
}
function episodeOf(frames: DetectorFrame[]): Episode {
  return {
    frames, startMs: frames[0].tMs, energyEndMs: frames[frames.length - 1].tMs,
    closedAtMs: frames[frames.length - 1].tMs + 100, activeFrames: frames.length, overlong: false,
  };
}
const rep = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

describe('classifyEpisode (hand-made features)', () => {
  it('mostly-approaching motion is a push', () => {
    const ep = episodeOf(framesFrom([...rep(6, [[30, 2]] as [number, number][]), ...rep(2, [[5, 8]] as [number, number][])]));
    expect(classifyEpisode(ep).label).toBe('push');
  });
  it('mostly-receding motion is a pull', () => {
    expect(classifyEpisode(episodeOf(framesFrom(rep(6, [[1, 25]])))).label).toBe('pull');
  });
  it('toward, away, toward, away is a double tap', () => {
    const seq = [...rep(3, [[30, 0]]), ...rep(3, [[0, 30]]), ...rep(3, [[30, 0]]), ...rep(3, [[0, 30]])] as [number, number][][];
    expect(classifyEpisode(episodeOf(framesFrom(seq))).label).toBe('double_tap');
  });
  it('a balanced single in-out is ambiguous -> nothing', () => {
    const seq = [...rep(4, [[30, 0]]), ...rep(4, [[0, 30]])] as [number, number][][];
    expect(classifyEpisode(episodeOf(framesFrom(seq))).label).toBe('nothing');
  });
  it('debounce: a 2-frame blip is nothing', () => {
    expect(classifyEpisode(episodeOf(framesFrom(rep(2, [[40, 0]])))).label).toBe('nothing');
  });
  it('very long episodes (walking past) are nothing', () => {
    expect(classifyEpisode(episodeOf(framesFrom(rep(90, [[20, 0]])))).label).toBe('nothing');
  });
  it('stereo: left carrier first, then right -> swipe right; reversed -> swipe left', () => {
    const L: [number, number][] = [[20, 20], [0, 0]];
    const R: [number, number][] = [[0, 0], [20, 20]];
    const B: [number, number][] = [[10, 10], [10, 10]];
    const lr = [...rep(4, L), ...rep(2, B), ...rep(4, R)];
    expect(classifyEpisode(episodeOf(framesFrom(lr))).label).toBe('swipe_right');
    expect(classifyEpisode(episodeOf(framesFrom([...lr].reverse()))).label).toBe('swipe_left');
  });
  it('stereo: both carriers at once is not a swipe (falls through to push/pull)', () => {
    const both: [number, number][] = [[30, 1], [30, 1]];
    expect(classifyEpisode(episodeOf(framesFrom(rep(6, both)))).label).toBe('push');
  });
  it('direction segments ignore short and weak runs', () => {
    const seq = [...rep(5, [[30, 0]]), [[0, 30]], ...rep(5, [[30, 0]])] as [number, number][][];
    const segs = directionSegments(framesFrom(seq), DEFAULT_RULE_CONFIG);
    expect(segs).toHaveLength(1); // the single receding frame is dropped and the two toward runs merge
    expect(segs[0].sign).toBe(1);
  });
});

describe('EpisodeSegmenter + refractory (hand-made features)', () => {
  it('closes an episode after endQuietMs of quiet and reports when energy ended', () => {
    const seg = new EpisodeSegmenter({ endQuietMs: 100 });
    const frames = framesFrom([...rep(5, [[30, 0]]), ...rep(10, [[0, 0]])] as [number, number][][]);
    const closed = frames.map((f) => seg.push(f)).filter((e): e is Episode => e !== null);
    expect(closed).toHaveLength(1);
    expect(closed[0].activeFrames).toBe(5);
    expect(closed[0].energyEndMs).toBeCloseTo(frames[4].tMs);
    // Closed on the first frame at least 100 ms after the last active one (5 frames of ~21 ms later).
    expect(closed[0].closedAtMs - closed[0].energyEndMs).toBeGreaterThanOrEqual(100);
    expect(closed[0].closedAtMs - closed[0].energyEndMs).toBeLessThan(100 + HOP_MS + 1e-6);
  });
  it('a short pause inside a double tap does not split the episode', () => {
    const seg = new EpisodeSegmenter({ endQuietMs: 100 });
    const seq = [...rep(3, [[30, 0]]), ...rep(3, [[0, 0]]), ...rep(3, [[30, 0]]), ...rep(10, [[0, 0]])] as [number, number][][];
    const closed = framesFrom(seq).map((f) => seg.push(f)).filter(Boolean);
    expect(closed).toHaveLength(1);
  });
  it('refractory: the hand returning right after a push does not fire a pull', () => {
    const det = new RuleDetector({ refractoryMs: 400 });
    const seq = [
      ...rep(5, [[30, 0]]), ...rep(6, [[0, 0]]), // push, then ~130 ms quiet -> push fires
      ...rep(5, [[0, 25]]), ...rep(8, [[0, 0]]), // return motion starts within 400 ms -> suppressed
    ] as [number, number][][];
    const events = framesFrom(seq).map((f) => det.push(f)).filter((e) => e !== null);
    expect(events.map((e) => e!.label)).toEqual(['push']);
  });
  it('after the refractory period a new gesture fires', () => {
    const det = new RuleDetector({ refractoryMs: 400 });
    const seq = [...rep(5, [[30, 0]]), ...rep(30, [[0, 0]]), ...rep(5, [[0, 30]]), ...rep(8, [[0, 0]])] as [number, number][][];
    const events = framesFrom(seq).map((f) => det.push(f)).filter((e) => e !== null);
    expect(events.map((e) => e!.label)).toEqual(['push', 'pull']);
  });
});

// ---------------------------------------------------------------------------
// End-to-end on SYNTHETIC audio: time-domain signal -> FFT -> features -> rules
// ---------------------------------------------------------------------------
const SR = 48000;
const FFT = { sampleRate: SR, fftSize: 4096, hop: 1024 };
const ECHO = 0.025; // about -26 dB below a 0.5 carrier

/** A hand moving with a smooth velocity profile: speed peaks mid-gesture. */
function motion(t0: number, t1: number, peakHz: number) {
  const env = bump(t0, t1);
  return { shiftHz: (t: number) => (t <= t0 || t >= t1 ? 0 : peakHz * Math.sin((Math.PI * (t - t0)) / (t1 - t0))), envelope: (t: number) => Math.sqrt(env(t)) };
}

describe('mono pipeline on synthetic gestures', () => {
  const F0 = 20000;
  const run = (echoes: Parameters<typeof synthesize>[0]['echoes'], seconds = 2.5) =>
    analyzeSignal(
      synthesize({ sampleRate: SR, length: Math.round(seconds * SR), noiseStd: 0.002, seed: 5, tones: [{ freq: F0, amp: 0.5 }], echoes }),
      { ...FFT, carriers: [F0] },
    );

  it('approaching hand -> push', () => {
    const r = run([{ f0: F0, amp: ECHO, ...motion(1.0, 1.35, 100) }]);
    expect(r.events.map((e) => e.label)).toEqual(['push']);
  });
  it('receding hand -> pull', () => {
    const r = run([{ f0: F0, amp: ECHO, ...motion(1.0, 1.35, -100) }]);
    expect(r.events.map((e) => e.label)).toEqual(['pull']);
  });
  it('in-out-in-out quickly -> double tap', () => {
    const t0 = 1.0;
    const D = 0.6;
    const r = run([{
      f0: F0, amp: ECHO,
      shiftHz: (t) => (t <= t0 || t >= t0 + D ? 0 : 110 * Math.sin((2 * Math.PI * 2 * (t - t0)) / D)),
      envelope: (t) => (t <= t0 || t >= t0 + D ? 0 : 1),
    }]);
    expect(r.events.map((e) => e.label)).toEqual(['double_tap']);
  });
  it('carrier and noise only -> no gestures', () => {
    expect(run([], 3).events).toHaveLength(0);
  });
  it('slow continuous movement for 2.5 s (someone walking past) -> no gesture', () => {
    const r = run([{ f0: F0, amp: ECHO, shiftHz: (t) => (t > 0.8 ? 60 : 0), envelope: (t) => (t > 0.8 ? 1 : 0) }], 3.5);
    expect(r.events).toHaveLength(0);
  });
  it('the decision fires about endQuietMs after the motion energy ends', () => {
    const r = run([{ f0: F0, amp: ECHO, ...motion(1.0, 1.35, 100) }]);
    const ev = r.events[0];
    const delay = ev.firedAtMs - ev.episode.energyEndMs;
    expect(delay).toBeGreaterThanOrEqual(DEFAULT_RULE_CONFIG.endQuietMs);
    expect(delay).toBeLessThan(DEFAULT_RULE_CONFIG.endQuietMs + 2 * HOP_MS);
  });
});

describe('stereo two-tone pipeline on synthetic swipes', () => {
  const FL = 18500; // left speaker, lower tone
  const FR = 20000; // right speaker, higher tone
  /** A hand passing a speaker: approaches it, then recedes (shift goes + then -). */
  const pass = (f0: number, t0: number, t1: number) => ({
    f0, amp: ECHO,
    shiftHz: (t: number) => (t <= t0 || t >= t1 ? 0 : 90 * Math.cos((Math.PI * (t - t0)) / (t1 - t0))),
    envelope: (t: number) => (t <= t0 || t >= t1 ? 0 : 1),
  });
  const run = (echoes: Parameters<typeof synthesize>[0]['echoes']) =>
    analyzeSignal(
      synthesize({ sampleRate: SR, length: Math.round(2.5 * SR), noiseStd: 0.002, seed: 9, tones: [{ freq: FL, amp: 0.35 }, { freq: FR, amp: 0.35 }], echoes }),
      { ...FFT, carriers: [FL, FR] },
    );

  it('echo on the left tone first, then the right tone -> swipe right', () => {
    const r = run([pass(FL, 1.0, 1.3), pass(FR, 1.2, 1.5)]);
    expect(r.events.map((e) => e.label)).toEqual(['swipe_right']);
  });
  it('echo on the right tone first, then the left tone -> swipe left', () => {
    const r = run([pass(FR, 1.0, 1.3), pass(FL, 1.2, 1.5)]);
    expect(r.events.map((e) => e.label)).toEqual(['swipe_left']);
  });
  it('both tones disturbed at the same time by an approaching hand -> push, not a swipe', () => {
    const m = motion(1.0, 1.35, 100);
    const r = run([{ f0: FL, amp: ECHO, ...m }, { f0: FR, amp: ECHO, ...m }]);
    expect(r.events.map((e) => e.label)).toEqual(['push']);
  });
  it('per-carrier features stay separate: motion on the left tone only shows up on carrier 0', () => {
    const r = run([{ f0: FL, amp: ECHO, ...motion(1.0, 1.35, 100) }]);
    const moving = r.frames.filter((f) => f[0].features.moving);
    expect(moving.length).toBeGreaterThan(3);
    expect(r.frames.every((f) => !f[1].features.moving)).toBe(true);
  });
});
