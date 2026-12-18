# Things only a human can do

Everything else is built, tested (with synthetic signals) and pushed to GitHub. These steps need your hands, ears, eyes or logins.

## 1. First run (10 minutes)
- [ ] In VS Code: **Terminal → New Terminal**, then run `npm install` (only once), then `npm run dev`.
- [ ] Open the address it prints (normally http://localhost:5173) in **Chrome**.
- [ ] **Look at every page** (Live demo, Hardware test, Collect, Train, Evaluate). Claude couldn't open a browser while building
      this (the browser extension wasn't connected), so layout and visuals have **not been checked by eye**. Note anything
      broken or ugly.
- [ ] Without the mic, press keys **1-5** on the demo page: the recipe, slides and timer should react.

## 2. Microphone permission (needs you to click)
- [ ] When Chrome asks "Use your microphone?", click **Allow**.
- [ ] If it never asks or the mic stays silent: **System Settings → Privacy & Security → Microphone** and turn on **Google Chrome**
      (or your browser). Quit and reopen the browser afterwards.
- [ ] In the Mac **Control Center → Mic Mode**, choose **Standard** (not Voice Isolation or Wide Spectrum).

## 3. Hardware test (needs your ears and hand, ~2 minutes)
- [ ] Unplug headphones and AirPods. Set the laptop volume to about half.
- [ ] Open **Hardware test**, click **Start hardware test**, keep still and quiet for ~10 s.
- [ ] **Listen:** can you hear the tone at the chosen frequency? If it bothers you, lower the volume slider or recalibrate.
      Ask someone younger, and watch any pets: if they react, keep the volume low.
- [ ] Run the **wave test** (wave 20-30 cm from the screen when told) and the optional **stereo check**.
- [ ] Click **Download report** and keep it. Every laptop goes in the README, including failures.

## 4. Review the evaluation targets (before collecting data)
- [ ] Read `EVAL_PLAN.md`. If you want different targets, change them **now** and note it in its changelog.
      After real data exists, changes must be dated and explained.

## 5. Collect data (needs people, rooms, laptops; a few hours total)
- [ ] Plan: at least **3 people × 2 rooms × 2 laptops**, 6+ sessions. Use IDs like P01 instead of names.
- [ ] Per session on **Collect**: 60 per gesture (mono ≈ 22 min; stereo ≈ 34 min) plus **5+ minutes of "nothing"** across typing,
      talking, music, and someone walking past. Take breaks with Space (pause).
- [ ] **Export JSON after every session** (browser storage can be wiped). Keep the files out of git (already git-ignored).
- [ ] Ask friends for consent before recording them, and tell them only an echo spectrogram (not sound) is stored.

## 6. Train and evaluate
- [ ] **Train:** import all JSON files, check the group split, click **Train model**, save it, download the results Markdown.
      With 3+ groups, also run leave-one-group-out cross-validation.
- [ ] **Evaluate** on each laptop: 30+ minutes of false-trigger tests (can be several runs), 30+ gestures of latency, and the range
      test at 10/25/50 cm with a ruler. Do it with both detectors if you can.
- [ ] Paste the Markdown results into the **Results** section of `README.md`, replacing "pending real data". Commit and push.

## 7. Deploy to Vercel (needs your login, ~5 minutes)
The app must be served over https for the mic to work, which Vercel provides.
1. Go to https://vercel.com and **Sign up / Log in with GitHub** (free Hobby plan).
2. Click **Add New… → Project**, find **siddharthvemula/bat-mode**, click **Import**.
3. Vercel reads `vercel.json` (framework Vite, build `npm run build`, output `dist`). Leave the defaults and click **Deploy**.
4. After ~1 minute you get a URL like `https://bat-mode-xxxx.vercel.app`. Open it in Chrome and run the hardware test there too.
5. Every later `git push` to `main` redeploys automatically.
(Command-line alternative: `npx vercel login`, then `npx vercel --prod` in the project folder. `npx` downloads the Vercel CLI temporarily.)

## 8. Optional
- [ ] **Commit email privacy:** your commits on the public repo show your git email (`git config user.email`). To hide it, turn on
      GitHub **Settings → Emails → Keep my email addresses private** and run `git config --global user.email "<id>+siddharthvemula@users.noreply.github.com"`
      (GitHub shows your exact noreply address on that page). This only affects future commits.
- [ ] Try Firefox and Safari and note the results (the hardware test page shows which mic settings each browser actually applied).
- [ ] Add a Subresource Integrity hash for the TF.js CDN script (`src/gestures/tf-loader.ts`).
- [ ] Record the demo video: the live spectrogram on the landing page shows the Doppler "plumes" well, especially in "Raw spectrum" mode.
