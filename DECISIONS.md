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

## Phase 7: training
- **Bug found and fixed:** the `.gitignore` pattern `data/` also matched `src/data/`, so the dataset, store, safe-storage
  and split modules were missing from the first commits on GitHub (the local build was fine). Changed to `/data/`
  (root folder only) and committed the files. A fresh-clone build check was added to the final verification.
- **EVAL_PLAN.md was committed before Phase 7** (earlier than the Phase 8 slot), so the targets demonstrably predate
  the training code as well as the data.
- **Model:** 1D CNN over time with frequency bins as channels (Conv1D 16-k5 -> pool -> Conv1D 32-k3 -> pool ->
  Conv1D 32-k3 -> flatten -> dropout 0.3 -> dense 32 -> softmax). 18,372 parameters in mono (measured), about 21.7k in stereo.
  Time-convolutions fit the task: Doppler offsets (speeds) are channels and their evolution over time (toward then away,
  left tone then right tone) is what distinguishes gestures.
- **Leakage controls, all enforced in code:** split by group (person + laptop + room), never by window; an independent
  `findLeakage` check runs before every training and aborts on any overlap; standardisation statistics come from
  training windows only (with a 1 dB std floor so bins silent in training can't explode at test time); early stopping
  and the "nothing" threshold use validation only; augmentation (random +-2 frame shifts) is train-only; optional rule
  tuning (grid of 20 or 60 settings) uses training groups only, so the baseline gets the same data access as the model.
- **Training sees only episode windows.** Live, the model is only called when an episode closes, so training on quiet
  windows would only teach it something it is never asked. Evaluation is pipeline-level: `no_episode` samples are
  "nothing" for both detectors.
- **Fair comparison:** both detectors are scored on the identical test samples with the same metrics, plus a paired bootstrap
  CI of the difference. "Beats the baseline" is only claimed when that CI excludes zero (EVAL_PLAN §4.1).
- **Class weights** (inverse frequency) so the usually-large "nothing" class doesn't dominate.
- **"Nothing" threshold:** if the top class is a gesture with probability below the threshold, output "nothing".
  Chosen on validation to maximise macro accuracy; ties go to the higher threshold (fewer phantom triggers).
- **Leave-one-group-out cross-validation** is available for small datasets (each group tested once, pooled confusion matrix).
- **Persistence:** network in IndexedDB via TF.js (`indexeddb://bat-mode-<mode>`), settings (labels, normalisation,
  threshold, audio config, splits) in localStorage, plus downloadable `model.json` + `weights.bin` + `meta.json`.
  The demo refuses a model whose mode, carrier count, FFT/hop or sample rate don't match the live settings.
- **TF.js was verified once, outside the project:** it was temporarily installed (pinned 4.22.0) in the session's scratch
  folder, a throwaway test trained the CNN on synthetic windows (loss 1.26 -> 0.02 in 25 epochs; the live
  classifier path returned "nothing" on a quiet window), and the 292 MB scratch install was deleted. That synthetic
  accuracy is not a performance claim. The project itself still loads TF.js only from the CDN.
- **No Subresource Integrity hash on the CDN script yet:** computing it means downloading the file. Listed as optional
  hardening in HUMAN_TODO.md.

## Phase 8: evaluation
- **False-trigger test** runs the full live pipeline (same segmenter, gate and detector as the demo) and logs triggers by
  activity. Changing the activity mid-run starts a new segment, so per-activity rates are available. Results report
  the 95% Poisson interval and flag runs under 30 minutes as too short to support "< 1 per 10 min".
- **Latency** = `performance.now()` inside the action handler minus the estimated capture time of the last motion
  frame. The audio-clock part (end-of-gesture wait + frame timing) is reported separately. OS input latency is out
  of reach from JavaScript and stated as excluded.
- **Range test** prompts N trials at 10, 25 and 50 cm. Success = the expected gesture is the first one fired within a
  2.2 s window after "Go". A wrong gesture and a miss are counted separately.
- **Results accumulate in localStorage** (try/catch) across runs and export as JSON plus a Markdown table with PASS/FAIL per
  EVAL_PLAN target; untested rows say "pending real data". Unsupported hardware is shown prominently so it gets
  reported as a failure rather than dropped.

## Phase 9: polish, docs, deploy prep
- **Browser notes are grounded in bug trackers, not guesses:** Firefox can't connect a mic stream to an AudioContext at a
  different sample rate (Mozilla bug 1674892) and may ignore the requested rate, so the engine now tries the mic's
  reported rate, the browser default, 48 kHz and 44.1 kHz until a connection succeeds. Safari hasn't implemented
  disabling auto gain control (WebKit bug 204444), and a WebKit bug report (192932) describes a mic low-pass filter that
  can't be disabled. Both are stated on the landing page and in the README as unverified on real hardware.
- **Mic channel:** the capture worklet reads the mic's first channel instead of letting the browser average a stereo mic
  down to mono. At 20 kHz the wavelength is ~1.7 cm, so averaging two capsules can partly cancel the tone.
- **README results table is all "pending real data"**; synthetic test coverage is listed separately and labelled synthetic.
- **No deploy from here:** Vercel needs Sid's login. `vercel.json` is ready (Vite preset, `npm run build`, `dist`), and the
  steps are in HUMAN_TODO.md.
- **MIT license** added (package.json already declared MIT).

## Desktop control (local helper)

Added after Phase 9: gestures can control the Mac itself (volume, media, scroll, slides) through a small
local helper. The browser sonar and gesture detection are unchanged; only what happens after a gesture is new.

- **Helper runs TypeScript directly with Node's built-in type stripping** (`node helper/server.ts`, Node ≥ 22.18;
  this machine has Node 26). No build step, no tsx/ts-node, no new dependencies. Consequences: the helper and the
  two shared files it imports (`src/desktop/protocol.ts`, `src/desktop/guard.ts`) use only erasable syntax and
  explicit `.ts` import paths (`allowImportingTsExtensions` in tsconfig). A test spawns real Node and imports the
  helper to prove this keeps working.
- **No `@types/node`** (devDependencies stay vite/typescript/vitest): `helper/node-shim.d.ts` declares only the
  handful of Node APIs the helper and `scripts/start.ts` use, so `tsc --noEmit` still type-checks them in strict mode.
- **Pure core, thin shell.** `helper/lib/*` (security checks, AppleScript builders, idle parser, config, action
  runner, request handler) has no Node imports and is unit tested with plain objects. `helper/system.ts` is the only
  module that runs programs; `helper/server.ts` only does sockets, files and startup. Tests run the handler with a
  fake clock and fake system calls, plus a real HTTP server on a random port with fake system calls.
- **Security model.** (1) bind `127.0.0.1` only (verified: `lsof` shows `127.0.0.1:47651`, the LAN address is
  unreachable); (2) Host header must be `127.0.0.1:<port>` or `localhost:<port>`, which blocks DNS-rebinding pages;
  (3) exact Origin allowlist, default only `http://localhost:5173`, extendable via `helper/config.json`
  `allowedOrigins` or the `BAT_MODE_ORIGINS` env var. The web page can **not** change origins or the port;
  (4) a fresh 32-byte random token every start, compared in constant time, saved to `helper/.token` with mode 600
  (gitignored), `BAT_MODE_KEEP_TOKEN=1` to reuse; (5) requests name an action from a fixed list, every AppleScript
  is a constant, and programs run via `execFile` with absolute paths (no shell, no PATH lookup); (6) 4 KB body limit.
  Requests without an Origin header (e.g. plain curl) are rejected too, as specified ("reject everything else").
- **Token location:** accepted in the `X-Bat-Mode-Token` header (used for GET /status) or the JSON body's `token`
  field (as specified for POST). Never in the URL, so it can't end up in logs or history.
- **Added `POST /config`** (not in the original endpoint list) because the page's dropdowns and guard/cooldown inputs
  need to change the helper's settings. It validates against the action list and saves `helper/config.json`
  atomically. `helper/config.json` is gitignored (personal settings; created from defaults on first run).
- **`dryRun` on POST /gesture** returns the macOS idle time without firing anything; the eval page's typing test uses it.
- **Typing guard fails closed:** if `ioreg` can't be read, gestures are suppressed ("idle time unavailable"), so a
  broken reading can only stop actions, never fire them while typing. Guard = 0 turns it off.
- **The helper's own key presses don't count as typing.** Synthetic Page Down/arrow presses from System Events may
  reset HIDIdleTime (unverified on real hardware). The helper remembers when it last pressed a key and treats an
  idle time consistent with that moment (±250 ms) as its own input. Without this, two scroll gestures 1 s apart
  would block each other.
- **Test buttons skip the typing guard and cooldown:** they're clicked with the mouse, so the guard would always block them.
- **Gestures are handled one at a time** (a small promise queue), so two simultaneous requests can't both pass the cooldown.
- **Media target:** `pgrep -x Spotify`, else `pgrep -x Music`, else log and do nothing. Checking with pgrep instead of
  AppleScript avoids launching a player or needing an Automation permission just to check.
- **Fixed Vite port** (`server.port 5173, strictPort: true`) so the page's origin always matches the allowlist. If
  5173 is busy, Vite now fails with a message instead of silently moving to 5174 (which the helper would reject).
- **`npm run start`** starts Vite, then the helper once Vite is ready, so the token banner is printed last. Ctrl+C or
  either process exiting stops both. Extra args go to Vite.
- **Fetch URL `http://127.0.0.1:47651`, not `localhost`:** the helper listens on IPv4 only, and `localhost` can resolve to `::1` first.
- **Background tab: what detection relies on.** Audio frames reach the detector through the AudioWorklet's
  `port.onmessage`, handled synchronously on the main thread. Detection uses no `setTimeout`, `setInterval` or
  `requestAnimationFrame` (only the spectrogram drawing uses rAF, and it simply pauses while hidden). Chrome
  throttles timers and stops rAF in background tabs, but it **does not throttle or freeze tabs that are playing
  audio**, and the continuous tone makes the tab audible to Chrome. So nothing extra (no silent-audio hacks, no Web
  Locks, no Service Worker) was added. Consequences: the tone volume must stay above 0, and the tab must stay open
  (it can be behind other apps or windows). This is **not verified on real hardware**. The panel measures it: when
  the tab comes back to the foreground after more than 3 s, it logs how many audio frames were processed while
  hidden versus how many the elapsed time implies (≥ 90% = "kept running"). Status polling uses `setInterval`
  (throttled in the background); that only affects the status line, never gesture sending.
- **The ON/OFF switch always starts OFF** on page load (not remembered), so reopening the page never starts
  controlling the Mac by surprise. The token *is* remembered (localStorage via safe-storage).
- **Keyboard-simulated gestures (keys 1-5) are never sent to the Mac;** only sonar gestures are.
- **Token field** is a text input masked with `-webkit-text-security`, not `type=password`, so Chrome doesn't offer to save it as a site password.
- **Typing false-trigger test is paired:** one typing recording per run, replayed with the guard OFF and ON through
  the same `decideGesture` the helper uses, instead of two separate recordings. Same typing, same detector
  behaviour, so the difference is due to the guard alone. Idle time comes from the helper's `dryRun` (macOS
  HIDIdleTime, never fires an action) when connected, else from in-page key/mouse events (labelled in the report).
  Results saved before this test existed load fine (`typingGuard` is optional).

## Site reorganisation (layout and UI only)

- **New structure:** Home (`index.html`, pitch only), Try it (`try.html`), Control your Mac (`mac.html`),
  How it works (`how.html`), plus a secondary **Lab** menu: Setup / Hardware test (`test.html`, step 1), Collect
  data (2), Train (3), Evaluate (4). The site map lives in one place, `src/site/pages.ts`, which drives the nav,
  the Lab menu and the "Step X of 4" indicator.
- **Old URLs:** all five old files are still real pages. `index.html` became Home (it used to be the live demo), so an
  old link to `index.html` lands on Home, one click from Try it. That's preferable to a redirect because the root
  URL should be the pitch. The other four keep their file names and content.
- **No detection/model/helper/eval logic changed.** Page scripts were rearranged, not rewritten:
  `src/pages/demo.ts` was `git mv`'d to `src/pages/try.ts`, and the only changes are where its controls are mounted,
  plus the first-run banner. The Desktop control panel (`src/ui/desktop-panel.ts`) now binds to elements in
  `mac.html` instead of generating one block; its logic is unchanged. The only helper change is one printed sentence
  in the startup banner (it named the old "Live demo page"). All 222 earlier tests pass unchanged.
- **Mac control runs on its own page.** The Control your Mac page has its own Start listening button and sonar
  session (same `LiveSession`), so the numbered setup works top to bottom on one page. Gestures on Try it drive only
  the in-page demos, which keeps Try it simple. Previously, the panel lived on the demo page and both happened at once.
- **One control component, two layouts.** `createControlBar` gained a `hero` layout (one large Start/Stop button
  and a status line, with the volume slider and extra controls mounted elsewhere, e.g. inside Advanced). Lab pages
  keep the sticky bar. In both layouts, only one of Start/Stop is visible at a time (one primary action). While audio
  runs, a floating "Tone playing · Stop" pill appears (every page that can play audio). Esc and leaving the page
  still stop audio. Home and How it works never start audio, so they don't need it.
- **First-run check** (`setupState` in `src/site/checks.ts`): if no saved calibration exists, the last one was
  unsupported, or it's over 60 days old, Try it shows "First, run the 30-second setup" linking to the Setup page.
  Start still works without it (it falls back to the existing 6-second quick calibration).
- **How it works renders README.md itself** (Vite `?raw` import + a ~100-line tested Markdown renderer in
  `src/site/markdown.ts`, no dependency). Sections: The problem, How it works, Hardware test results, Limitations,
  Prior art. Editing the README updates the page; a test fails if those headings disappear.
- **Phone note:** shown when the user agent is a phone, or when the screen is touch-only (coarse pointer, no hover)
  and narrower than 900 px. Narrow laptop windows and touchscreen laptops don't trigger it.
- **No browser was available to check the layout by eye** (the Chrome extension wasn't connected). Instead,
  `tests/site-wiring.test.ts` statically checks that every element ID each page script looks up exists in that page,
  that each page loads its own script and mounts the right header, and that the Advanced panels contain the
  technical controls. Visual checks are in HUMAN_TODO.
