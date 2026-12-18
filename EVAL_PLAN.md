# Bat Mode evaluation plan

**Status:** written on 2026-12-18, **before any real data was collected and before the training code existed.**
The targets below are proposals for Sid to review. Once real data exists, any change to a target, metric
definition or split rule must be added to the changelog at the bottom with the date and the reason. Results
are reported against these targets whether they pass or fail.

## 1. Questions this evaluation answers

1. Does Bat Mode recognise gestures reliably for **people, laptops and rooms it was not trained on**?
2. Does the learned model beat the rule-based baseline **on the same test set**?
3. Does it stay quiet during normal activity (few false triggers)?
4. Is it fast enough to feel responsive?
5. Over what hand distances does it work?
6. On which laptops does it work at all? (Failures are results too.)

## 2. Definitions

- **Session:** one person, one laptop, one room, one nominal hand distance, recorded in one sitting.
- **Group:** all sessions sharing the same *person + laptop + room*. Groups are the unit of splitting.
- **Held-out:** the group was not used for training, early stopping, threshold tuning or rule tuning.
- **Pipeline-level prediction:** what the full system would do. If the shared episode segmenter never triggered on a
  sample (`source: "no_episode"`), both detectors predict "nothing" for it. Missed gestures therefore count as errors.
- **Macro accuracy:** mean over classes of per-class recall (correct / true count). This is the "≥ 90% macro accuracy"
  target. It weights every class equally, so a large "nothing" class can't hide bad gesture recall.
- **Macro-F1:** mean over classes of per-class F1. Reported alongside macro accuracy.
- **False trigger:** any gesture fired while the user is told not to gesture.
- **Latency:** time from the capture of the last audio frame containing motion energy ("gesture energy end") to the
  moment the action handler runs, measured as `performance.now()` at action time minus the estimated capture time of
  that frame. This includes the 100 ms end-of-gesture wait, buffering and processing. It does **not** include
  operating-system audio input latency before samples reach the browser (not observable from JavaScript); the
  browser-reported `baseLatency` is recorded for context.
- **Working distance:** a distance where push detection rate ≥ 80% (see §4.4).

## 3. Data plan (minimum for a credible result)

| Item | Minimum | Better |
|---|---|---|
| People | 3 | 5+ |
| Laptops | 2 | 3+ (include a non-Apple laptop if possible) |
| Rooms | 2 | 3 (quiet bedroom, kitchen, library or common room) |
| Gesture samples per class per session | 60 | 60 |
| "Nothing" recording per session | 5 min across ≥ 3 activities | 10 min |
| Sessions | 6 | 10+ |

Mono classes: push, pull, double_tap, nothing. Stereo classes: + swipe_left, swipe_right. Mono and stereo are trained
and evaluated as separate models.

## 4. Metrics and proposed pass/fail targets

### 4.1 Classification on held-out sessions (primary)

- **Split rule:** by group, never by window. Test groups are chosen **before** training (seeded auto-split or chosen by
  hand) and listed in the results. With few groups, also report leave-one-group-out cross-validation.
- **No test peeking:** input standardisation statistics come from the training set only; early stopping and the
  "nothing" confidence threshold use the validation set only; optional rule-threshold tuning uses training groups only.
- **Target:** macro accuracy **≥ 90%** for the learned model on held-out groups (mono and stereo reported separately).
- **Also reported, no target:** macro-F1, per-class recall and precision, confusion matrices for the model and the
  rules side by side, number of test samples per class, and a 95% bootstrap confidence interval for macro accuracy
  (1000 resamples of test samples).
- **Baseline comparison:** the rule-based detector runs on exactly the same test samples through the same segmenter.
  The model is said to "beat" the baseline only if its macro accuracy is higher **and** the 95% bootstrap interval of
  the paired difference (model minus rules) excludes zero.

### 4.2 False triggers during normal activity

- **Procedure (eval.html, false-trigger mode):** run the live detector while the user does normal activities without
  gesturing: typing, talking, music playing, eating, someone walking past. Log every trigger with a timestamp and activity.
- **Target:** **< 1 false trigger per 10 minutes**, pooled per laptop over ≥ 30 minutes of activity.
- **Statistical note:** 30 minutes with 0 triggers gives a 95% upper bound of about 1.0 per 10 min (Poisson,
  3.0 / 30 min), the minimum needed to support the claim. Report the count, minutes, rate and the 95% Poisson interval.

### 4.3 Latency

- **Procedure (eval.html, latency mode):** perform ≥ 30 gestures (mix of push, pull and, in stereo, swipes); log latency per gesture.
- **Target:** **median < 150 ms**. Also report p90 and max, and the browser's `baseLatency`.
- Note: 100 ms of this is the deliberate end-of-gesture wait (debounce). The detector can't know a gesture is over
  until motion stops.

### 4.4 Working range

- **Procedure (eval.html, range mode):** at 10, 25 and 50 cm (measured with a ruler from the screen), 20 prompted push
  trials each. A trial succeeds if a push fires within the trial window; any other gesture firing counts as a failure.
- **Target:** detection rate **≥ 80% at each of 10, 25 and 50 cm**. Report rate per distance plus wrong-gesture count.

### 4.5 Hardware coverage

- Every laptop tried is reported, including ones where the hardware test fails: model, browser, sample rate, chosen
  carrier(s), tone SNR, wave-test result. No silent dropping.

### 4.6 Typing false triggers with desktop control (added 2026-12-18, see changelog)

- **Question:** when gestures control the Mac, does the typing guard stop normal typing from firing actions?
- **Procedure (eval.html, test d):** the user types normally for N minutes without gesturing. Every detected gesture
  is logged with the keyboard/mouse idle time at that moment: from macOS `HIDIdleTime` via the helper (typing in any
  app), or, if the helper isn't connected, from key/mouse events inside the eval page (labelled "this page only").
  The **same recording** is replayed through the helper's guard logic twice: guard OFF and guard ON (default 1200 ms),
  with the 800 ms cooldown in both. This is a paired comparison: both numbers come from identical typing, so
  session-to-session differences can't explain the gap.
- **Metrics:** would-be triggers per 10 minutes of typing, guard OFF and guard ON, each with a 95% Poisson interval;
  number of detected gestures.
- **Target:** guard ON **< 1 would-be trigger per 10 minutes of typing**, pooled per laptop over ≥ 30 minutes (the
  same bar as 4.2). Guard OFF has no target; it is the baseline that shows how much the guard matters.
- **Caveats:** only gestures the sonar detected are counted, so this measures the guard *given* the detector's false
  detections during typing. Gestures detected just *before* a key press can't be caught by any guard that only looks
  backwards in time; they count against guard ON. "This page only" runs don't see typing in other apps.

## 5. Reporting

Results go into the README results table (generated by eval.html / train.html as Markdown). Every number states:
data size, which groups were in test, mono or stereo, and whether it is **synthetic** (unit tests only) or **real**.
Synthetic test results are never presented as real-world performance.

## 6. Known limitations of this plan

- One mic per laptop and small participant counts mean wide confidence intervals; they are reported, not hidden.
- Latency excludes OS input latency; true end-to-end latency would need a high-speed camera (future work).
- Distances are nominal (the user's hand position varies within a trial).

## Changelog

- 2026-12-18: initial version, before any data.
- 2026-12-18 (later the same day, still before any real data for this metric): added §4.6, the typing
  false-trigger comparison (guard OFF vs ON) for the new desktop-control feature. No existing target was changed.
  No real data existed for this metric when it was written.
