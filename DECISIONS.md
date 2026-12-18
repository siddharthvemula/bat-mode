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
