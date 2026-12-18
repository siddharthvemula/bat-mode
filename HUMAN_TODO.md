# Things only a human can do

Everything else is built, tested (with synthetic signals) and pushed to GitHub. These steps need your hands, ears, eyes or logins.

## 1. First run (10 minutes)
- [ ] In VS Code: **Terminal → New Terminal**, then run `npm install` (only once), then `npm run dev`.
- [ ] Open the address it prints (normally http://localhost:5173) in **Chrome**.
- [ ] **Look at every page** (Live demo incl. the new Desktop control panel, Hardware test, Collect, Train, Evaluate). Claude couldn't open a browser while building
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

## 8. Desktop control: let gestures control your Mac (~20 minutes)
Claude built and unit-tested this but **never fired a real Mac action** (no volume change, key press or music command
was run while building, so no permission prompts were triggered). Everything below is untested on real hardware.

**Start it**
- [ ] `node -v` must say 22.18 or newer (this Mac has 26.11).
- [ ] If `npm run dev` is running, stop it (click its terminal, **Ctrl+C**), then run `npm run start`.
      (Or keep `npm run dev` and open a second terminal with **Terminal → New Terminal** and run `npm run helper`.)
- [ ] Find the box in the terminal that says **Your token**, select the 64-character line with the mouse and press **Cmd+C**.
- [ ] Open http://localhost:5173 (exactly this address; `127.0.0.1:5173` is rejected), scroll to **Desktop control**,
      paste the token and click **Connect**. The status should say **Helper: connected**.
- [ ] Every time the helper restarts it makes a new token, so paste again (the panel says "token rejected" when you need to).

**macOS permission pop-ups (what to click)**
macOS gives these permissions to the app the helper runs inside: **Visual Studio Code** if you use VS Code's terminal
(or **Terminal** / **iTerm** if you use those).
- [ ] **Accessibility** (needed for scroll and slide actions, which press keys): the first time you click a Scroll/Slide
      Test button, macOS either shows *"Visual Studio Code" would like to control this computer using accessibility
      features* or the log says the key press was blocked. Click **Open System Settings** (or go to **System Settings →
      Privacy & Security → Accessibility**), turn on **Visual Studio Code**, and confirm with your password/Touch ID.
      Then **quit and reopen VS Code** and start the helper again (the permission only applies to newly started programs).
- [ ] **Automation**: *"Visual Studio Code" wants access to control "System Events"* (first scroll/slide action) and
      *... "Spotify"* or *... "Music"* (first play/pause/next/previous). Click **OK** (or **Allow**). If you clicked
      **Don't Allow** by mistake: **System Settings → Privacy & Security → Automation → Visual Studio Code**, and turn on
      the app.
- [ ] **Notifications**: notifications from AppleScript usually appear as coming from **Script Editor**. If none
      appear, check **System Settings → Notifications → Script Editor → Allow notifications**.
- Volume and mute need no permission.
- [ ] (Later, for the Vercel site) add your URL to `"allowedOrigins"` in `helper/config.json` (e.g.
      `"https://bat-mode-xxxx.vercel.app"`, no trailing path) and restart the helper. Chrome may ask the site for
      permission to access apps/devices on your local network: click **Allow**. Not tested.

**Test it (please note anything that doesn't match)**
- [ ] Click each **Test** button: Volume up/down (menu-bar volume moves 10%), Mute, Play/pause and Next/Previous with
      **Spotify** open, then with only **Music** open, then with neither (log: "did nothing (neither Spotify nor Music
      is running)"). Scroll and Slide buttons press keys in the front window, which is this page right after you click.
- [ ] Click **Start** (top bar), flip **Send gestures to my Mac** ON, and push: the volume should go up and a notification
      should appear. Swipes need **Stereo two-tone** mode.
- [ ] **Typing guard:** type in another app and do a push while typing: the log should say **suppressed: typing**.
      Stop typing, wait 2 s, push again: **fired**.
- [ ] **Own key presses:** map Push to *Scroll down*, then push twice about 1.5 s apart without touching the keyboard.
      Both should fire. If the second says *suppressed: typing*, the helper's "ignore my own key press" logic doesn't
      work on this Mac: please note it.
- [ ] **Background tab:** with the switch ON, switch to another app (e.g. Spotify) for a minute and use gestures there.
      Then come back: the log should say *"Tab was in the background for N s: sonar kept running"*. Also try with
      another Chrome tab in front of it, and with the Chrome window minimised. If the log says "throttled", report it.
- [ ] Look at the new panel and eval test (d) by eye (they haven't been seen in a browser either).
- [ ] On **Evaluate → (d) Typing false-trigger test**, with the helper connected, run 30+ minutes in total of normal
      typing (any app) and paste the Markdown into the README.

## 9. Optional
- [ ] **Commit email privacy:** your commits on the public repo show your git email (`git config user.email`). To hide it, turn on
      GitHub **Settings → Emails → Keep my email addresses private** and run `git config --global user.email "<id>+siddharthvemula@users.noreply.github.com"`
      (GitHub shows your exact noreply address on that page). This only affects future commits.
- [ ] Try Firefox and Safari and note the results (the hardware test page shows which mic settings each browser actually applied).
- [ ] Add a Subresource Integrity hash for the TF.js CDN script (`src/gestures/tf-loader.ts`).
- [ ] Record the demo video: the live spectrogram on the landing page shows the Doppler "plumes" well, especially in "Raw spectrum" mode.
