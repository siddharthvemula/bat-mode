/**
 * Map gestures to actions. Pure data plus a tiny dispatcher: the pages register
 * what each action actually does (scroll the recipe, change slide, ...).
 *
 * Swipe direction follows the touchscreen convention: moving your hand
 * right-to-left ("swipe left") goes to the NEXT item, like flicking a page.
 */

import type { GestureLabel } from './gestures/rules';

export type DemoTarget = 'recipe' | 'slides' | 'timer';
export type ActionName = 'nextStep' | 'prevStep' | 'nextSlide' | 'prevSlide' | 'playPause' | 'resetTimer';

export const ACTION_MAP: Record<DemoTarget, Partial<Record<GestureLabel, ActionName>>> = {
  recipe: { push: 'nextStep', pull: 'prevStep', swipe_left: 'nextStep', swipe_right: 'prevStep', double_tap: 'playPause' },
  slides: { push: 'nextSlide', pull: 'prevSlide', swipe_left: 'nextSlide', swipe_right: 'prevSlide', double_tap: 'playPause' },
  timer: { push: 'playPause', double_tap: 'playPause', pull: 'resetTimer' },
};

export const ACTION_LABELS: Record<ActionName, string> = {
  nextStep: 'Next recipe step (scroll down)',
  prevStep: 'Previous recipe step (scroll up)',
  nextSlide: 'Next slide',
  prevSlide: 'Previous slide',
  playPause: 'Play / pause the timer',
  resetTimer: 'Reset the timer',
};

export const GESTURE_LABELS: Record<GestureLabel, string> = {
  push: 'Push',
  pull: 'Pull',
  double_tap: 'Double tap',
  swipe_left: 'Swipe left',
  swipe_right: 'Swipe right',
  nothing: 'Nothing',
};

export function resolveAction(gesture: GestureLabel, target: DemoTarget): ActionName | null {
  return ACTION_MAP[target][gesture] ?? null;
}

/** Rows for an on-screen "gesture -> action" table. */
export function describeMapping(target: DemoTarget): { gesture: GestureLabel; action: ActionName; text: string }[] {
  return (Object.entries(ACTION_MAP[target]) as [GestureLabel, ActionName][]).map(([gesture, action]) => ({
    gesture, action, text: `${GESTURE_LABELS[gesture]} → ${ACTION_LABELS[action]}`,
  }));
}

export type ActionHandler = () => void;

/** Holds the handlers and runs the right one for a gesture; reports what ran (for latency logging). */
export class ActionDispatcher {
  private handlers = new Map<ActionName, ActionHandler>();
  target: DemoTarget = 'recipe';

  on(action: ActionName, fn: ActionHandler): void {
    this.handlers.set(action, fn);
  }

  /** Returns the action that ran, or null if the gesture maps to nothing for the current target. */
  dispatch(gesture: GestureLabel): ActionName | null {
    const action = resolveAction(gesture, this.target);
    if (!action) return null;
    const fn = this.handlers.get(action);
    if (!fn) return null;
    fn();
    return action;
  }
}
