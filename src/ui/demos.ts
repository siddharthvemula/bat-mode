/**
 * The three hands-free demo widgets on the landing page. All content is
 * original (no copyrighted media).
 *   1. Recipe: steps you move through with push / pull while your hands are messy.
 *   2. Slides: a short deck about how Bat Mode works, next / previous.
 *   3. Timer: a kitchen timer with a sonar animation, play / pause.
 */

import { escapeHtml } from './shell';

// ---------------------------------------------------------------------------
// 1. Recipe
// ---------------------------------------------------------------------------

const RECIPE = {
  title: 'Weeknight Lemon-Garlic Chickpea Pasta',
  meta: 'Serves 2 · 25 minutes · one pot',
  ingredients: [
    '180 g short pasta (penne or fusilli)',
    '1 can (400 g) chickpeas, drained and rinsed',
    '3 tbsp olive oil',
    '4 garlic cloves, thinly sliced',
    '1/2 tsp chili flakes',
    '1 lemon (zest and juice)',
    '2 big handfuls of baby spinach',
    '40 g grated hard cheese (or 2 tbsp nutritional yeast)',
    'Salt and black pepper',
  ],
  steps: [
    'Bring a large pot of well-salted water to a boil. Set the timer for the pasta once it goes in.',
    'Pat the chickpeas dry with a towel. Drier chickpeas get crispier in the next step.',
    'Warm the olive oil in a wide pan over medium heat. Add the chickpeas and fry for 6-8 minutes, shaking the pan now and then, until golden and crackly.',
    'Add the pasta to the boiling water and cook 1 minute less than the packet says.',
    'Push the chickpeas to the side, add the garlic and chili flakes to the oil and cook for 1 minute, until the garlic smells sweet but is not brown.',
    'Scoop out a mug of pasta water, then drain the pasta and tip it into the pan.',
    'Add the spinach, lemon zest, half the lemon juice and a splash of pasta water. Toss until the spinach wilts and a glossy sauce forms.',
    'Take off the heat, stir in the cheese, then taste: add more lemon, salt, pepper or pasta water until it tastes bright and loose.',
    'Serve straight away, with extra lemon wedges on the side. Done, and you never had to touch your screen with oily hands.',
  ],
};

export class RecipeDemo {
  private readonly scroller: HTMLElement;
  private readonly stepEls: HTMLElement[];
  private current = 0;

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <div class="recipe-scroll" style="height:340px;overflow:auto;scroll-behavior:smooth;padding-right:0.5rem">
        <h3 style="margin-bottom:0.2rem">${escapeHtml(RECIPE.title)}</h3>
        <p class="muted">${escapeHtml(RECIPE.meta)}</p>
        <h4>Ingredients</h4>
        <ul>${RECIPE.ingredients.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>
        <h4>Method</h4>
        <ol class="recipe-steps" style="padding-left:1.2rem">${RECIPE.steps
          .map((s) => `<li class="recipe-step" style="padding:0.55rem 0.7rem;border-radius:10px;margin-bottom:0.4rem;transition:background 0.2s">${escapeHtml(s)}</li>`)
          .join('')}</ol>
      </div>`;
    this.scroller = root.querySelector('.recipe-scroll')!;
    this.stepEls = Array.from(root.querySelectorAll<HTMLElement>('.recipe-step'));
    this.highlight();
  }

  next(): void {
    this.current = Math.min(this.stepEls.length - 1, this.current + 1);
    this.highlight();
  }

  prev(): void {
    this.current = Math.max(0, this.current - 1);
    this.highlight();
  }

  private highlight(): void {
    this.stepEls.forEach((el, i) => {
      el.style.background = i === this.current ? 'rgba(94,234,212,0.14)' : 'transparent';
      el.style.outline = i === this.current ? '1px solid rgba(94,234,212,0.5)' : 'none';
    });
    const el = this.stepEls[this.current];
    // Keep the highlighted step near the top of the scroll box.
    this.scroller.scrollTop = el.offsetTop - this.scroller.offsetTop - 40;
  }
}

// ---------------------------------------------------------------------------
// 2. Slides
// ---------------------------------------------------------------------------

const SLIDES: { title: string; body: string }[] = [
  {
    title: 'Bat Mode: sonar from your laptop',
    body: 'Your laptop already has a speaker and a microphone. Bat Mode uses them like a bat uses its voice and ears: send out a sound, listen to the echo, and work out how your hand is moving.',
  },
  {
    title: '1 · A tone you (probably) cannot hear',
    body: 'The speaker plays a steady tone at about 19,000-20,000 Hz. Most adults stop hearing around 15,000-17,000 Hz, so the room stays quiet. Some children and pets can faintly hear it, so the volume starts low.',
  },
  {
    title: '2 · Moving hands change the pitch',
    body: 'The tone bounces off your hand. A hand moving toward the laptop squeezes the sound waves and the echo comes back slightly higher; moving away makes it lower. This is the Doppler effect, the same one that makes a passing siren drop in pitch. <br/><br/><code>Δf ≈ 2 · v · f₀ / c</code>: at 20 kHz and 0.5 m/s that is about 58 Hz.',
  },
  {
    title: '3 · Reading the shoulders',
    body: 'Thousands of times a second the mic records sound; every ~21 ms an FFT turns the last 4096 samples into a spectrum with 11.7 Hz resolution. The carrier is a tall spike; motion shows up as "shoulders" next to it: right shoulder = approaching, left shoulder = moving away.',
  },
  {
    title: '4 · Two tones for left and right',
    body: 'One speaker can only sense toward/away. In stereo two-tone mode, the left speaker plays a lower tone and the right a higher one. A left-to-right swipe disturbs the left tone\'s echo first, then the right one, and that order gives the direction.',
  },
  {
    title: '5 · Private by design',
    body: 'Everything runs inside this browser tab: no server, no account, no uploads. The audio is analysed and thrown away frame by frame.',
  },
];

export class SlidesDemo {
  private readonly root: HTMLElement;
  private index = 0;

  constructor(root: HTMLElement) {
    this.root = root;
    this.render();
  }

  next(): void {
    this.index = Math.min(SLIDES.length - 1, this.index + 1);
    this.render();
  }

  prev(): void {
    this.index = Math.max(0, this.index - 1);
    this.render();
  }

  private render(): void {
    const s = SLIDES[this.index];
    this.root.innerHTML = `
      <div style="min-height:300px;display:flex;flex-direction:column;justify-content:center;padding:1.5rem;border-radius:12px;background:linear-gradient(135deg,#17203a,#221a3d);border:1px solid var(--line)">
        <div class="muted" style="font-size:0.85rem">Slide ${this.index + 1} / ${SLIDES.length}</div>
        <h3 style="font-size:1.5rem;margin:0.4rem 0 0.8rem">${s.title}</h3>
        <p style="font-size:1.05rem;max-width:44rem">${s.body}</p>
      </div>
      <div class="row" style="justify-content:center;margin-top:0.6rem;gap:0.4rem">${SLIDES.map(
        (_, i) => `<span style="width:9px;height:9px;border-radius:50%;background:${i === this.index ? 'var(--accent)' : 'var(--line)'}"></span>`,
      ).join('')}</div>`;
  }
}

// ---------------------------------------------------------------------------
// 3. Timer with a sonar animation
// ---------------------------------------------------------------------------

export class TimerDemo {
  private readonly display: HTMLElement;
  private readonly state: HTMLElement;
  private readonly rings: HTMLElement;
  private elapsedMs = 0;
  private startedAt: number | null = null;
  private raf = 0;

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <style>
        @keyframes bat-ring { from { transform: scale(0.4); opacity: 0.9 } to { transform: scale(1.6); opacity: 0 } }
        .bat-rings span { position:absolute; inset:0; border:2px solid var(--accent); border-radius:50%; animation: bat-ring 2.4s linear infinite; animation-play-state: paused; }
        .bat-rings span:nth-child(2) { animation-delay: -0.8s } .bat-rings span:nth-child(3) { animation-delay: -1.6s }
        .bat-rings.on span { animation-play-state: running; }
      </style>
      <div style="display:flex;align-items:center;gap:2rem;flex-wrap:wrap;min-height:300px;justify-content:center">
        <div class="bat-rings" style="position:relative;width:160px;height:160px"><span></span><span></span><span></span>
          <div style="position:absolute;inset:58px;border-radius:50%;background:var(--accent2)"></div></div>
        <div>
          <div class="timer-display" style="font-size:3.4rem;font-weight:800;font-variant-numeric:tabular-nums">00:00.0</div>
          <div class="timer-state muted">Paused: double tap (or push) to start</div>
        </div>
      </div>`;
    this.display = root.querySelector('.timer-display')!;
    this.state = root.querySelector('.timer-state')!;
    this.rings = root.querySelector('.bat-rings')!;
  }

  get playing(): boolean {
    return this.startedAt !== null;
  }

  toggle(): void {
    if (this.startedAt === null) {
      this.startedAt = performance.now();
      this.tick();
    } else {
      this.elapsedMs += performance.now() - this.startedAt;
      this.startedAt = null;
      cancelAnimationFrame(this.raf);
    }
    this.renderState();
  }

  reset(): void {
    this.elapsedMs = 0;
    if (this.startedAt !== null) this.startedAt = performance.now();
    this.renderTime();
  }

  private tick = (): void => {
    this.renderTime();
    if (this.startedAt !== null) this.raf = requestAnimationFrame(this.tick);
  };

  private renderTime(): void {
    const ms = this.elapsedMs + (this.startedAt !== null ? performance.now() - this.startedAt : 0);
    const m = Math.floor(ms / 60000);
    const s = (ms % 60000) / 1000;
    this.display.textContent = `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
  }

  private renderState(): void {
    this.rings.classList.toggle('on', this.playing);
    this.state.textContent = this.playing ? 'Running: double tap (or push) to pause' : 'Paused: double tap (or push) to start';
  }
}
