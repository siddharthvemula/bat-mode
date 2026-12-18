import { describe, expect, it } from 'vitest';
import { ACTION_MAP, ActionDispatcher, describeMapping, resolveAction } from '../src/actions';

describe('gesture -> action mapping', () => {
  it('recipe: push scrolls forward, pull scrolls back, double tap toggles the timer', () => {
    expect(resolveAction('push', 'recipe')).toBe('nextStep');
    expect(resolveAction('pull', 'recipe')).toBe('prevStep');
    expect(resolveAction('double_tap', 'recipe')).toBe('playPause');
  });

  it('slides: swipe left = next (touchscreen convention), swipe right = previous', () => {
    expect(resolveAction('swipe_left', 'slides')).toBe('nextSlide');
    expect(resolveAction('swipe_right', 'slides')).toBe('prevSlide');
  });

  it('"nothing" never maps to an action', () => {
    for (const t of Object.keys(ACTION_MAP) as (keyof typeof ACTION_MAP)[]) expect(resolveAction('nothing', t)).toBeNull();
  });

  it('dispatcher runs the handler for the current target only', () => {
    const d = new ActionDispatcher();
    const ran: string[] = [];
    d.on('nextSlide', () => ran.push('next'));
    d.on('nextStep', () => ran.push('step'));
    d.target = 'slides';
    expect(d.dispatch('push')).toBe('nextSlide');
    d.target = 'recipe';
    expect(d.dispatch('push')).toBe('nextStep');
    expect(d.dispatch('nothing')).toBeNull();
    expect(ran).toEqual(['next', 'step']);
  });

  it('describeMapping produces readable rows', () => {
    const rows = describeMapping('timer');
    expect(rows.find((r) => r.gesture === 'double_tap')?.text).toMatch(/Double tap → Play/);
  });
});
