# CLAUDE.md: how to work on Bat Mode

Bat Mode is a vanilla TypeScript + Vite static site (no frameworks). Audio never
leaves the browser.

## Workflow (every step, no exceptions)
1. Make a small, focused change.
2. `npm test` must pass (Vitest unit tests in `tests/`).
3. `npm run build` must pass (runs `tsc --noEmit` in strict mode, then `vite build`).
4. `git commit` with a clear message, then `git push` to `origin main`. Never force-push.

## Rules
- Storage budget: whole folder incl. `node_modules` < 200 MB. devDependencies are
  only `vite`, `typescript`, `vitest`. TensorFlow.js is loaded at runtime from the
  jsDelivr CDN with a pinned version (see `src/gestures/tf-loader.ts`), never npm-installed.
- All DSP, feature, rule, split and metric code is pure (no browser APIs) and unit tested.
  Browser glue lives in `src/audio`, `src/ui`, `src/viz` and the `src/pages/*` entry files.
- Any `localStorage` / IndexedDB access goes through `src/data/safe-storage.ts` or `src/data/store.ts`
  (try/catch everywhere); JSON export/import is the durable backup.
- Never claim performance numbers that were not measured. Synthetic results are labelled synthetic.
- Record non-obvious design choices in `DECISIONS.md`; anything needing a human goes in `HUMAN_TODO.md`.
- Do not change the pass/fail targets in `EVAL_PLAN.md` after real data has been collected
  without writing down why (in `EVAL_PLAN.md` itself, in a dated changelog section).

## Layout
- `*.html` (root): pages. `src/pages/*.ts`: one entry script per page.
- `src/dsp`: FFT, framing, features, synthetic signal generator. `src/gestures`: rule detector, TF.js model.
- `src/calibration.ts`, `src/actions.ts`, `src/data`, `src/eval`, `src/viz`, `src/audio`, `src/ui`.
