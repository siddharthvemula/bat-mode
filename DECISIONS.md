# Design decisions

A running log of choices made while building Bat Mode, and why. Newest at the bottom of each section.

## Phase 0: setup
- **Toolchain:** Vite 8 + TypeScript 7 (strict) + Vitest 5, nothing else. `node_modules` is about 75 MB after install.
  TypeScript 7 is the latest release on npm; it is used only for type-checking (`tsc --noEmit`),
  and Vite does the actual compiling.
- **`vite.config.ts` is not type-checked by `tsc`.** Type-checking it would need `@types/node`, an
  extra dependency. Vite loads the config itself, so this costs nothing.
- **Multi-page app:** each page (`index`, `test`, `collect`, `train`, `eval`) is a separate HTML
  entry in `vite.config.ts`, so the production build is a plain static folder (`dist/`) that
  Vercel or any static host can serve.
- **GitHub repo created in Phase 0** (at Sid's request) and pushed after every phase.

## Phase 1: hardware test
- **Own FFT instead of AnalyserNode.** A ~100-line radix-2 FFT (`src/dsp/fft.ts`) is a pure function we can test
  against a naive DFT and Parseval's theorem. AnalyserNode applies its own smoothing and dB scaling that we
  can't fully control, and it can't be run in Node tests.
- **Capture with an AudioWorklet, analyse on the main thread.** The worklet (inlined as a Blob URL so Vite
  needs no special config) only batches 1024 samples and posts them to the page. The FFT runs in the
  page's message handler. Reason: a 4096-point FFT every ~21 ms is a tiny amount of work for the main thread,
  and keeping DSP in ordinary modules keeps it testable and shared with the tests. If the worklet API is
  missing, we fall back to the deprecated but universal `ScriptProcessorNode`. Drawing uses
  `requestAnimationFrame` and never blocks audio capture.
- **AudioContext runs at the microphone's own sample rate.** We ask getUserMedia for `sampleRate: {ideal: 96000}`
  (the browser picks the closest rate it supports, normally 48 kHz), read the track's actual rate and create the
  AudioContext at that rate. Firefox refuses to connect a mic stream to a context with a different rate, and
  resampling would only add filtering near the top of the band. The actual rate is logged to the console and shown on the test page.
- **Echo cancellation, noise suppression and auto gain control are all off**, plus `voiceIsolation: false`
  (a newer Chrome constraint, ignored elsewhere). The test page shows what the browser *actually* applied
  (from `track.getSettings()`) and warns if any are still on.
- **Mono mode plays one oscillator on both speakers**, so the speakers are in phase. Stereo mode uses two
  oscillators into a `ChannelMergerNode` (left = lower tone, right = higher tone).
- **Gain ramps (~40 ms) on every start, stop and volume change**, because an abrupt start makes a broadband
  click that is clearly audible even when the tone itself is not. Frequency changes during the sweep glide
  instead of jumping.
- **SNR thresholds:** PASS >= 30 dB, WEAK 15-30 dB, FAIL < 15 dB (tone peak vs. the median power 30-60 bins
  away). These are starting guesses that real hardware should confirm. A tone found more than 2 bins from where it
  should be counts as FAIL. Tones above 95% of Nyquist are skipped (e.g. 21 kHz at a 44.1 kHz rate).
- **"Echo SNR" proxy:** with one speaker and one mic, the static echo and the direct speaker-to-mic path sit at the
  same frequency and can't be separated, so calibration ranks carriers by received-tone SNR. The
  separate wave test checks that real hand echoes show up.
- **Carrier preference:** PASS frequencies >= 19 kHz first (inaudible to most adults), then 18-19 kHz with a
  warning, then anything that passes. Within a tier, highest SNR wins.
- **Stereo pair:** two passing tones >= 1 kHz apart, maximising the weaker tone's SNR; then each speaker is
  played alone to confirm it works. This can't tell whether the two speakers are physically far apart
  (a laptop with one speaker would pass both channels); this is documented as a limitation.
- **Default volume 20% of the slider = gain 0.1 (slider max = gain 0.5)**, so even at 100% we stay 6 dB below
  digital full scale. Esc and leaving the page always stop the tone.

## Phase 2: DSP core
- **Motion = energy above a learned "still room" reference, not above a fixed threshold.** The direct-path tone
  is 50-90 dB above the noise floor, so even with a Hann window its leakage dominates the bins next to it. A
  per-bin reference spectrum (learned during the first ~12 frames, then tracked) cancels leakage and static
  reflections; whatever sticks out above it is motion. A bin counts when it is >= 10 dB above the reference
  (for noise-only bins that's a ~0.005% chance per bin per frame), and a frame counts as moving when the summed
  excess over threshold reaches 6 dB-bins, which a single noisy bin almost never does.
- **Per-bin gated reference update.** Normal bins update quickly (linear EMA, alpha 0.05). Bins above threshold
  (probably a hand) update with alpha 0.002 in the log domain. A linear EMA would let a strong 20 dB echo drag the
  reference up ~15 dB within one second and erase a slow gesture. A permanent change (laptop moved) still fades into the reference within a
  couple of seconds, and the engine resets the reference on volume or carrier changes.
- **Guard band of +-2 bins** around the carrier is ignored (Hann main lobe). Smallest detectable shift is
  therefore ~3 bins = 35 Hz = 0.3 m/s at 20 kHz with FFT 4096 (0.6 m/s with FFT 2048), which matches the bottom of
  the expected gesture speed range.
- **One feature function for live audio and stored windows.** `featuresFromExcess()` only needs the excess-dB band.
  Training windows store exactly that, so the rule baseline and the CNN are evaluated on identical inputs.
- **Shift estimate = strongest excess bin + parabolic interpolation**, signed (+ = approaching). Velocity =
  shift * c / (2 f0). Synthetic tests: within +-1 bin for +-47..175 Hz shifts, at FFT 4096 and 2048.
- **Rule detector = episode segmentation + classification + gate.** An episode closes after 100 ms of quiet, so
  algorithmic latency is about 100-120 ms; this is the debounce. Classification:
  stereo lag between the two carriers' energy centroids (>= 60 ms) -> swipe; >= 2 approach segments in
  an alternating pattern -> double tap; approach/recede energy ratio >= 1.8 -> push/pull; otherwise "nothing".
  Episodes shorter than 3 active frames or longer than 1.5 s are "nothing". 400 ms refractory period after
  each gesture, measured from firing to the next episode's start, so the hand coming back after a push doesn't fire a pull.
- **Push vs. pull ambiguity is physical:** a real push usually comes back out. The rules decide by which phase has
  more energy (faster motion gives a stronger, wider shoulder), so users are told "push quickly, return slowly".
  A balanced in-out is reported as "nothing" rather than guessed. This is where a learned model may help.
- **Double tap does not add waiting time.** Taps less than 100 ms apart merge into one episode, so push is not
  delayed waiting for a possible second tap.

## Phase 3: live demo
- **`LiveSession` (src/live.ts) is the one pipeline every page uses**: engine -> features -> episode segmenter ->
  classifier (rules by default; a learned model plugs in via `classifier`) -> refractory gate. Demo, collection and
  evaluation therefore behave identically.
- **Demo gestures go to one selected widget** (Recipe / Slides / Timer) rather than all at once, so a push means
  one thing at a time. Double tap is play/pause everywhere.
- **Swipe direction uses the touchscreen convention:** moving the hand right-to-left ("swipe left") = next.
- **Recipe "scroll" moves one step at a time and highlights it**, which is more useful hands-free than scrolling a fixed number of pixels.
- **Spectrogram shows the raw band relative to the carrier peak** by default (it shows the physics: the carrier
  line and Doppler plumes), with a "Motion only" toggle that shows the excess over the room reference, which is what the detector uses.
- **Keyboard simulation (keys 1-5)** triggers gestures without sonar, so the UI can be demoed and debugged with no mic.
- **Latency shown per gesture** = performance.now() when the action ran minus the estimated capture time of the last
  motion frame. It includes the 100 ms end-of-gesture wait, buffering and processing, but not the operating
  system's input latency before audio reaches the browser (that can't be observed from JavaScript).
- Visual check of the pages in a real browser could not be done during the build (no browser automation available),
  so it is listed in HUMAN_TODO.md.

## Phase 4: stereo two-tone mode
- **Already wired by design:** the engine plays carriers[0] on the left and carriers[1] on the right through a
  ChannelMergerNode, `FeatureExtractor` keeps one reference and one feature set per carrier, and
  `classifyEpisode` compares the energy-weighted time centroids of the two carriers' motion.
  Phase 4 adds synthetic tests across 3 carrier pairs x 3 crossing speeds, weak one-sided echoes, single-speaker
  motion (not a swipe), noise only, and a stereo double tap.
- **Energy centroid rather than onset time** for "which speaker first": onsets are fragile with noisy frames, while the
  centroid uses the whole episode. Minimum lag 60 ms (about 3 frames); each carrier must carry at least 15% of the episode energy.
- **FFT 2048 limitation (found by a failing test):** with 23.4 Hz bins the +-2-bin guard hides shifts below about
  60 Hz (about 0.55 m/s). A slow swipe passes through zero radial velocity at each speaker, spends more than 100 ms in that dead zone,
  and gets split into two episodes. 4096 stays the default; 2048 is supported for users who prefer faster updates and
  make fast gestures.

## Phase 5: auto-calibration
- **First Start runs a quick sweep** (17.5-20.5 kHz in 500 Hz steps, 0.6 s each, then 0.6 s per speaker for the stereo
  pair, about 6 s total) using the same `runSweep` / `chooseCarriers` code as the hardware test page. The full test page
  sweep (17-21 kHz, 1 s per step) also saves a calibration, so either one works.
- **A saved calibration is reused only if** it was made at the same sample rate, it found a working carrier, and it is
  less than 60 days old. An "unsupported" result is never cached, so the next Start retries (the volume might have been muted).
- **Unsupported hardware** shows the reasons (no tone reached the mic / only faint tones / low sample rate / mic
  processing) plus a "try anyway with default tones" escape hatch, because the thresholds are untested guesses.
- **Detection is paused during the sweep** (the sweep tones would otherwise look like huge motion), and the reference
  spectrum is relearned when sensing starts.
- A "Recalibrate" button forces a new sweep (e.g. after moving to a different room or plugging in speakers).

## Phase 6: data collection
- **What a sample stores:** 40 frames x 41 bins x (1 or 2 carriers) of *excess dB over the room reference*, which is
  exactly what both detectors see live. Quantised to 0.2 dB steps (0-51 dB) as bytes, base64 in JSON, so a mono sample
  is about 2.2 KB. Raw audio is never stored, so speech can't be recovered from the dataset.
- **40 frames (~853 ms), not 32 (~683 ms):** a double tap (~600 ms) plus the 100 ms end-of-episode wait didn't fit in 32 frames.
- **Window alignment = the live decision point.** At collection time the shared `EpisodeSegmenter` runs over each
  trial (pre-roll + 1.6 s recording); the window is the 40 frames *ending where the most energetic episode closed*.
  Live, the model is called exactly when an episode closes, on the 40 frames ending at that frame. Same function,
  same alignment, so there is no train/serve mismatch.
- **Missed gestures are kept, not redone.** If a gesture trial produced no episode, it's saved with
  `source: "no_episode"`. Evaluation counts it as "nothing" for both detectors, because the shared segmenter never
  triggered. Letting users redo misses would quietly drop the hardest examples and inflate recall.
- **"Discard last"** exists for genuine mistakes (wrong gesture). Discards are counted in the session metadata for transparency.
- **Interleaved, shuffled schedule:** each block has every class once in random order and no class repeats back-to-back.
  Recording all pushes first would let a model learn time-in-session (fatigue, drift) instead of gestures.
- **Long "nothing" mode** saves every episode the segmenter closes during normal activity (typing, talking, music,
  someone walking past) as a hard negative, tagged with the activity, and logs minutes recorded per activity.
  Quiet stretches aren't saved: the model is never asked about frames without an episode.
- **No rule-detector feedback during collection** (only "saved" / "no motion detected"), so the person isn't nudged
  toward gestures the baseline happens to recognise, which would bias the comparison.
- **Session key for splitting = person + laptop + room** (case and whitespace normalised). Repeat sessions in the same
  setup collapse into one group, so they can never straddle train and test.
- **Storage:** IndexedDB (localStorage's ~5 MB is too small), every call in try/catch, automatic memory fallback with a
  visible "export before leaving" warning. Exported `bat-mode-*.json` files are git-ignored.
