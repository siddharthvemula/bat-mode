# Bat Mode

**Turn your laptop's own speakers and microphone into sonar, and control the computer with hand gestures in the air.** No camera, no extra hardware, nothing to install: it runs in the browser.

> Status: the software is complete and its signal processing is verified with **synthetic** unit tests. Real-world accuracy, false-trigger rate, latency and range are **pending real data**. The targets were committed in [EVAL_PLAN.md](EVAL_PLAN.md) before any data was collected.

## The problem

Touchless control helps when your hands are busy or messy: stepping through a recipe with flour on your fingers, or pausing a lecture video while you eat. It also helps people with limited fine motor control, for whom big arm movements in the air can be easier than precise trackpad gestures. Cameras can do this, but they raise privacy concerns and need light. Every laptop already has a speaker and a microphone.

## Privacy and safety

- **Audio never leaves your device.** All processing happens inside the browser tab. There is no server, account or upload. Training data stores only a small spectrogram of the echo around the tone, not sound, so speech can't be recovered from it. The optional [desktop helper](#control-your-mac) runs on your own laptop and receives only gesture names (like `push`), never audio.
- **Hearing:** the tone is near-ultrasonic (17-21 kHz, chosen per laptop, preferring ≥ 19 kHz). Most adults can't hear it, but some children, teenagers and pets can faintly hear these frequencies. The volume starts low (gain 0.1), and the Stop button and the Esc key always silence it immediately.

## How it works

1. **A steady tone.** The speaker plays a sine wave at f₀ ≈ 19-20 kHz.
2. **Doppler echoes.** The tone reflects off your hand back into the mic. A hand moving toward the laptop raises the echo's frequency, and moving away lowers it. Because the sound travels to the hand *and back*, the shift is doubled:

   Δf ≈ 2 · v · f₀ / c, with c = 343 m/s

   At f₀ = 20,000 Hz and v = 0.5 m/s, Δf ≈ **58 Hz**. Normal gestures (0.3-1.5 m/s) give about **35-175 Hz**.
3. **Seeing the shift.** At a 48 kHz sample rate, a 4096-point FFT has bins 48000 / 4096 ≈ **11.7 Hz** wide, so a 58 Hz shift is about **5 bins**. A Hann window and 75% overlap (hop 1024 samples ≈ **21 ms**) give a new spectrum about 47 times a second.
4. **Shoulders.** The direct speaker-to-mic path makes a huge peak at f₀. Motion adds energy in "shoulders" next to it: the right shoulder (higher frequency) means approaching, the left (lower) means receding. Bat Mode keeps a per-bin "still room" reference spectrum and treats anything ≥ 10 dB above it as motion, which cancels window leakage and static reflections.
5. **Direction across the keyboard (stereo two-tone).** One speaker and one mic only sense motion toward or away from the laptop. In stereo mode the left speaker plays a lower tone (e.g. 18.5 kHz) and the right a higher one (e.g. 20 kHz). A left-to-right swipe disturbs the left tone's echo before the right tone's echo, and that order gives the direction.
6. **Gestures.** Motion frames are grouped into *episodes* (an episode ends after 100 ms of stillness). Each episode is classified either by hand-written **rules** (the baseline) or by a small **1D CNN** trained in the browser with TensorFlow.js. A refractory period stops the hand's return movement from firing a second gesture.

Supported gestures: **push**, **pull**, **double tap** (mono), plus **swipe left** and **swipe right** (stereo), with an explicit "nothing" class.

## Architecture

```mermaid
flowchart LR
  subgraph tab["Browser tab (nothing leaves it)"]
    OSC["OscillatorNode(s)<br/>19-20 kHz, mono or L/R"] --> SPK[("Speakers")]
    MIC[("Microphone<br/>EC / NS / AGC off")] --> WK["AudioWorklet<br/>capture"]
    WK --> FR["Framer<br/>4096 / hop 1024"] --> FFT["Hann window +<br/>radix-2 FFT"]
    FFT --> FX["Features: excess over<br/>room reference per carrier"]
    FX --> SEG["Episode segmenter<br/>(debounce)"]
    SEG --> RULES["Rule baseline"]
    SEG --> CNN["TF.js 1D CNN<br/>+ 'nothing' threshold"]
    RULES --> GATE["Refractory gate"]
    CNN --> GATE
    GATE --> ACT["Actions: recipe steps,<br/>slides, play/pause"]
    FX --> VIZ["Spectrogram +<br/>velocity trace"]
  end
  SPK -. "echo off your hand" .-> MIC
```

| Path | What it does |
|---|---|
| `src/audio/engine.ts` | AudioContext, tone generation (mono / stereo two-tone via `ChannelMergerNode`), mic capture with echo cancellation, noise suppression and auto gain off |
| `src/dsp/fft.ts` | Hann window, radix-2 FFT, power spectrum, overlapping framer |
| `src/dsp/features.ts` | Band around each carrier, noise floor, room reference, shoulder energies, extents, signed velocity |
| `src/dsp/synth.ts` | Seeded synthetic carriers + Doppler echoes + noise (tests only) |
| `src/gestures/rules.ts` | Episode segmenter, rule classifier, refractory gate |
| `src/gestures/model.ts`, `model-data.ts`, `tf-loader.ts` | CNN definition, training with early stopping, save/load, inference; TF.js 4.22.0 from the jsDelivr CDN |
| `src/gestures/windows.ts` | Cuts spectrogram windows identically at collection and inference time; rule baseline on stored windows |
| `src/calibration.ts` | 17-21 kHz sweep, carrier choice by SNR, wave test, unsupported-hardware reasons |
| `src/live.ts` | The single live pipeline shared by every page |
| `src/actions.ts` | Gesture → action mapping |
| `src/data/*` | Dataset format, IndexedDB store, JSON import/export, group-based splits |
| `src/eval/*` | Metrics (confusion matrix, macro accuracy/F1, bootstrap CIs, Poisson CIs, latency, range) and reports |
| `src/viz/*` | Live spectrogram, velocity trace, spectrum plot |
| `src/desktop/*` | Desktop control: protocol shared with the helper, typing guard + cooldown, helper client, event log |
| `src/ui/desktop-panel.ts` | The Desktop control panel on the Control your Mac page |
| `src/site/*` | Site map (nav, Lab steps), phone and first-run checks, the small Markdown renderer for How it works |
| `src/ui/shell.ts` | Shared header/nav, Lab step indicator, footer, Start/Stop control, "tone playing" indicator |
| `helper/` | Local Mac helper (Node built-ins only): `server.ts` (HTTP on 127.0.0.1), `system.ts` (the only module that runs osascript/ioreg/pgrep), `lib/*` (pure, tested logic) |
| `scripts/start.ts` | `npm run start`: Vite + helper together |
| `index.html`, `try.html`, `mac.html`, `how.html`, `test.html`, `collect.html`, `train.html`, `eval.html` | The eight pages (see [Site map](#site-map)) |

Design choices and the reasons for them are logged in [DECISIONS.md](DECISIONS.md).

## Run it locally

You need [Node.js](https://nodejs.org) 22.18 or newer (`node -v` to check). The desktop helper runs TypeScript directly with Node's built-in type stripping, which needs 22.18+.

```bash
git clone https://github.com/siddharthvemula/bat-mode.git
cd bat-mode
npm install        # installs Vite, TypeScript and Vitest (~75 MB)
npm run dev        # starts a local server; open the URL it prints (http://localhost:5173)
```

Click **Try it**, then **Start**, allow the microphone, and keep still for a few seconds while it calibrates (first time: the "30-second setup" banner links to the hardware test, which saves the best tone for your laptop). On a Mac, if the browser never asks for the mic, enable your browser in **System Settings → Privacy & Security → Microphone**. In Control Center, set **Mic Mode** to *Standard* (Voice Isolation erases the tone).

Other commands: `npm run start` (web app + [desktop helper](#control-your-mac) together), `npm run helper` (helper only), `npm test` (unit tests), `npm run build` (type-check + production build into `dist/`), `npm run preview` (serve the build).

## Site map

| Page | File | What it's for |
|---|---|---|
| **Home** | `index.html` | The pitch: what Bat Mode is, a 3-step picture of how it works, and a Try it button. No controls. |
| **Try it** | `try.html` | The live demo: big Start/Stop, the detected gesture, one demo at a time (Recipe / Slides / Timer) and a gesture cheat sheet. Volume, mono/stereo, recalibrate, rules vs learned model, model files, the spectrogram and velocity chart are under **Advanced**. |
| **Control your Mac** | `mac.html` | Numbered setup for the [desktop helper](#control-your-mac): start it, paste the token, test an action, turn it on. Then the gesture → action mapping, Advanced settings (typing guard, cooldown) and the event log. |
| **How it works** | `how.html` | Plain-language physics, hardware test results, limitations and prior art. It renders those sections of this README, so the two always match. |
| **Lab → Setup / Hardware test** (step 1 of 4) | `test.html` | 17-21 kHz sweep, PASS/WEAK/FAIL table, wave test, stereo check; saves the best tone. |
| **Lab → Collect data** (step 2) | `collect.html` | Guided, labelled gesture recordings for research. |
| **Lab → Train** (step 3) | `train.html` | Train the CNN in the browser and compare it with the rules on held-out sessions. |
| **Lab → Evaluate** (step 4) | `eval.html` | False triggers, latency, range and the typing-guard test. |

Every page shares the same header, footer (privacy, hearing note, GitHub link) and, whenever audio is running, a floating **Tone playing · Stop** indicator. **Esc** stops audio on every page. Old links to `index.html`, `test.html`, `collect.html`, `train.html` and `eval.html` still work.

## The Lab workflow (research)

These four pages are under the **Lab** menu, numbered in the order you use them.

1. **Setup / Hardware test** (`test.html`): sweeps 17-21 kHz in 500 Hz steps and gives a PASS/WEAK/FAIL table and a verdict ("supported at X Hz"). Then a wave test checks that your hand's echo shows up, and an optional per-speaker stereo check.
2. **Collect data** (`collect.html`): guided trials (gesture name → 3-2-1 → 1.6 s recording) in a shuffled, balanced order, plus long "nothing" recordings during normal activity (typing, talking, music, someone walking past). Each sample is a 40-frame × 41-bin excess-dB window per carrier, quantised to 0.2 dB (≈ 2.2 KB mono), with session metadata (person ID, laptop, room, distance). Data stays in IndexedDB until you export JSON.
3. **Train** (`train.html`): import one or more JSON files. Data is split **by group (person + laptop + room), never by window**, with an independent leakage check. Standardisation uses training statistics only, early stopping and the "nothing" threshold use validation only, and rule thresholds can be tuned on training groups only so the baseline gets a fair fight. Results show both detectors on the **same** test set: per-class recall and precision, macro accuracy and macro-F1, side-by-side confusion matrices, bootstrap CIs and a paired CI of the difference. Leave-one-group-out cross-validation is also available. The model saves to the browser (for Try it → Advanced → Learned model) or as downloadable files.
4. **Evaluate** (`eval.html`): live false-trigger test, latency test, 10/25/50 cm range test and the desktop-control typing test (guard OFF vs ON), exported as JSON and as a Markdown table for this README.

### Data collection plan (see [EVAL_PLAN.md](EVAL_PLAN.md) §3)

At least 3 people × 2 rooms × 2 laptops, 6+ sessions. Each session: 60 samples per gesture (mono ≈ 22 minutes, stereo ≈ 34 minutes at ~5.4 s per trial) plus ≥ 5 minutes of "nothing" activity.

## Control your Mac

Gestures can control the Mac itself, not just the demos in the page: volume, Spotify / Apple Music, scrolling and
slides. A small **local helper** (`helper/`, Node built-ins only, no install beyond `npm install`) receives gesture
names from the page and performs the action with macOS's `osascript`. It's designed for **typing distance** (laptop
within 1-2 feet). macOS only.

| Gesture | Default Mac action |
|---|---|
| Push | Volume up 10% |
| Pull | Volume down 10% |
| Double tap | Play / pause (Spotify if it's running, otherwise Apple Music; if neither is running, nothing happens) |
| Swipe right *(stereo mode)* | Next track |
| Swipe left *(stereo mode)* | Previous track |

Every gesture can be set to any of: volume up / down, mute toggle, play / pause, next / previous track, scroll down / up (Page Down / Page Up in the frontmost app), next / previous slide (→ / ← key), or do nothing. The mapping is saved in `helper/config.json`. Each fired action shows a macOS
notification (toggle on the page).

**Start it**
1. `npm run start` (Vite and the helper together). Or keep `npm run dev` running and run `npm run helper` in a second terminal.
2. The helper prints a **token** (64 letters/digits) in the terminal, inside a box. A new one is made every start.
3. Open http://localhost:5173/mac.html (**Control your Mac** in the menu). In step 2, paste the token and click **Connect**: the status at the top turns to "connected".
4. Step 3: click **Test** on one action (try Volume up). Step 4: click **Start listening** (sonar on), then switch on **Send gestures to my Mac**. It always starts OFF.
5. Keep the tab open (you can switch to other apps). macOS will ask for permissions the first time; see [HUMAN_TODO.md](HUMAN_TODO.md).

**Typing guard.** Before firing anything, the helper asks macOS how long it has been since the last keyboard or
trackpad input (`ioreg -c IOHIDSystem`, `HIDIdleTime`). If that was less than **1200 ms** ago, the gesture is ignored and
logged as `suppressed: typing`: your hands moving over the keyboard can look like a gesture to sonar, but they also
press keys. If the idle time can't be read, gestures are ignored rather than risked. Actions are also at least
**800 ms** apart (cooldown). Both numbers are adjustable on the page. The helper ignores its own Page Down / arrow presses
when judging "typing". The eval page's typing test measures how many would-be triggers the guard removes.

**Security model.**
- **This Mac only:** the helper listens on `127.0.0.1:47651`, so other devices on your network can't connect.
- **Token:** every request must carry the per-run random token (compared in constant time). It's printed in the terminal and saved to `helper/.token` (owner-only permissions, git-ignored), and it's never put in a URL.
- **Origin allowlist:** only pages served from exactly `http://localhost:5173` are accepted. Add your Vercel URL to `allowedOrigins` in `helper/config.json`, or set `BAT_MODE_ORIGINS=https://your-app.vercel.app`. The web page can't change this list.
- **Host header check:** blocks DNS-rebinding tricks.
- **Fixed action list:** requests name an action from a fixed list. Every AppleScript is a constant in the code, run via `execFile` with absolute paths (no shell). Bodies over 4 KB are rejected.
- **Starts OFF:** the page's switch is OFF on every load.

## Results

Gesture metrics below are **pending real data**. The only real-hardware measurement so far is one hardware test (see [Hardware test results](#hardware-test-results)).

| Metric (held-out groups / live) | Target | Learned model | Rule baseline |
|---|---|---|---|
| Macro accuracy, mono | ≥ 90% | pending real data | pending real data |
| Macro accuracy, stereo | ≥ 90% | pending real data | pending real data |
| Macro-F1, mono / stereo | (reported) | pending real data | pending real data |
| False triggers per 10 min of normal activity | < 1 | pending real data | pending real data |
| Median latency, motion end → action | < 150 ms | pending real data | pending real data |
| Detection rate at 10 / 25 / 50 cm | ≥ 80% each | pending real data | pending real data |

**Laptops tested** (every one is reported, including failures):

| Laptop | Browser | Sample rate | Carrier(s) | Tone SNR | Hardware test | Wave test |
|---|---|---|---|---|---|---|
| MacBook Air (1 room) | Chrome 157 | 48 kHz | mono 20.5 kHz; stereo 18.5 / 20.5 kHz | 74–88 dB | PASS (9/9 tones) | PASS |

### Hardware test results

**One MacBook Air, one room, one run (18 Dec 2026)**, so this is not a general claim about MacBooks. The raw report is in [results/hardware/](results/hardware/), with the browser's `deviceId` / `groupId` removed. Chrome 157 gave a 48 kHz mic (96 kHz was requested) with echo cancellation, noise suppression and auto-gain all confirmed off. Capture used AudioWorklet.

| Measurement | Result |
|---|---|
| Tone strength, 17–21 kHz (9 tones, 500 Hz steps) | **74.4–88.4 dB** SNR, all PASS (≥ 30 dB). Strongest at 17.5 kHz, weakest at 21 kHz. 19–21 kHz: 74.4–78.3 dB |
| Frequency accuracy | Every tone within ±0.33 FFT bins of where it should be |
| Chosen mono carrier | **20,500 Hz** (78.3 dB) |
| Chosen stereo pair | **18,500 Hz left** (81.9 dB) / **20,500 Hz right** (78.3 dB) |
| Wave test: frames flagged as motion | **66%** while waving vs **12%** while still (mean motion score 90.1 vs 2.7). PASS |
| Left / right speaker check | Left **65.8 dB**, right **77.2 dB**, both OK. Left is about 11 dB weaker |

What this does and doesn't show:
- SNR here means "tone vs. background in the neighbouring frequencies, while the room is still". It shows the speaker and mic handle near-ultrasound well on this laptop. It says nothing about gesture accuracy.
- 12% of frames counted as "moving" while still. That is motion frames, not gestures (gestures also need a full episode shape), but the false-trigger test should watch for it.
- The weaker left speaker may make swipe detection lopsided. Check this when collecting stereo data.
- The report doesn't record the laptop model (Chrome reports every Mac as "Intel Mac OS X"); "MacBook Air" comes from the person who ran the test.

### What the unit tests verify (synthetic signals only)

222 Vitest tests run on **synthetic** 48 kHz signals (carrier + weaker Doppler-shifted echo + noise) and pure functions. They show the maths and logic are correct. They do **not** show real-world accuracy.

- FFT matches a naive DFT and satisfies Parseval's theorem. Hann-window leakage is more than 60 dB down 10 bins from an off-bin tone.
- Echo shifts of ±47, ±58, ±100 and ±175 Hz are estimated within ±1 bin with the correct sign, at FFT 4096 and 2048. Velocity matches v = Δf·c/(2f₀) within one bin (~0.1 m/s). Carrier + noise only gives no detections. Echoes 40 dB below the carrier are still detected, and long gestures aren't absorbed into the reference.
- The rule detector classifies synthetic push, pull and double tap correctly, rejects continuous movement, and respects debounce and refractory timing. In stereo, left-tone-then-right-tone gives swipe right (and the reverse gives swipe left) across 3 carrier pairs and 3 speeds.
- Desktop helper: origin/token/Host checks, every AppleScript, the typing guard and cooldown, Spotify-then-Music choice, config validation, and a real HTTP server on a random port with fake macOS calls. Real macOS actions and permission prompts are **not** exercised by tests.
- Group splits never leak across 50 seeds, standardisation stats depend only on training data, and the "nothing" threshold is picked on validation. Metrics are checked against hand-computed confusion matrices, known Poisson intervals and bootstrap behaviour.

## Limitations

- **Single mic, radial sensing:** mono mode only senses motion toward or away from the laptop. Stereo swipes need two physically separated speakers, which calibration can't verify.
- **Speed floor:** the ±2-bin guard around the carrier hides motion slower than ~0.3 m/s at FFT 4096 (~0.55 m/s at FFT 2048). Very slow movements are invisible, and FFT 2048 splits slow swipes.
- **Push vs. pull is physically ambiguous** (a push usually comes back out). The rules use which phase is faster, and the learned model may do better.
- **Hardware varies:** some laptops filter frequencies above 17-18 kHz, and headphones or voice-isolation mic modes break it. The hardware test reports this.
- **Browsers:** built for Chrome and Edge. Firefox can't mix sample rates between mic and audio engine (worked around by trying several rates). Safari hasn't implemented turning off auto gain, and a WebKit bug report describes a mic low-pass filter that can't be disabled. Neither has been verified on real hardware yet.
- **Latency measurement** excludes OS audio input latency, which JavaScript can't observe.
- **Pets and young people** may hear the tone.
- **Desktop control** is macOS-only. It needs the tab to stay open with the tone playing (Chrome doesn't throttle audible tabs; not yet verified on real hardware). The typing guard only looks backwards in time, so a gesture detected just *before* you start typing can still fire.
- Synthetic test results say nothing about real-world performance. Real results are pending.

## Prior art

Bat Mode builds directly on **SoundWave**:

> Sidhant Gupta, Daniel Morris, Shwetak N. Patel, Desney Tan. *SoundWave: Using the Doppler Effect to Sense Gestures.* Proceedings of the ACM SIGCHI Conference on Human Factors in Computing Systems (CHI 2012). Microsoft Research.

SoundWave showed that a laptop's own speaker and microphone can sense gestures from Doppler shifts of an inaudible tone, including the "shoulder" bandwidth idea used here. This project's contributions are:

- it runs in any modern browser with no install;
- per-laptop auto-calibration of the carrier frequency;
- stereo two-tone direction sensing for left/right swipes;
- a learned classifier with an explicit "nothing" class, compared against a rule-based baseline on held-out sessions with pre-registered targets;
- a real hands-free use case (recipe, slides, timer).

## Future work

- Desktop control beyond macOS (a Windows/Linux helper or a Chrome extension); the macOS helper now exists ([Control your Mac](#control-your-mac)).
- Frequency-modulated or chirped carriers for distance (not only velocity) estimation.
- User-specific fine-tuning from a few examples; more gestures (circle, hold).
- High-speed-camera measurement of true end-to-end latency.
- A Subresource Integrity hash on the TF.js CDN script.

## License

[MIT](LICENSE) © 2026 Siddharth Vemula
