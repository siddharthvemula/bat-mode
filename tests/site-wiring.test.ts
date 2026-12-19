/**
 * Static wiring checks for the multi-page site (no browser needed): every element ID a
 * page script looks up exists in that page's HTML (or in markup the scripts create), every
 * page loads its own script, and each script mounts the header for the right page.
 * This guards the layout reorganisation against "moved an element, broke a feature".
 */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SITE_PAGES } from '../src/site/pages';

/** Page file -> its entry script plus any shared UI module that queries the page's DOM by ID. */
const SCRIPTS: Record<string, string[]> = {
  'index.html': ['src/pages/home.ts'],
  'try.html': ['src/pages/try.ts'],
  'mac.html': ['src/pages/mac.ts', 'src/ui/desktop-panel.ts'],
  'how.html': ['src/pages/how.ts'],
  'test.html': ['src/pages/test.ts'],
  'collect.html': ['src/pages/collect.ts'],
  'train.html': ['src/pages/train.ts'],
  'eval.html': ['src/pages/eval.ts'],
};

const read = (f: string) => readFileSync(f, 'utf8');
const all = (re: RegExp, s: string) => [...s.matchAll(re)].map((m) => m[1]);

describe('site wiring', () => {
  it('covers every page in the site map', () => {
    expect(Object.keys(SCRIPTS).sort()).toEqual(SITE_PAGES.map((p) => p.href.replace('./', '')).sort());
  });

  for (const [html, scripts] of Object.entries(SCRIPTS)) {
    it(`${html}: loads its script, mounts the right header, and has every element its script needs`, () => {
      const page = read(html);
      const entry = scripts[0];
      expect(page).toContain(`<script type="module" src="/${entry}"></script>`);
      expect(existsSync(entry)).toBe(true);
      const id = SITE_PAGES.find((p) => p.href === `./${html}`)!.id;
      expect(read(entry)).toContain(`mountHeader('${id}')`);

      const code = scripts.map(read).join('\n');
      const queried = new Set([
        ...all(/\$\(\s*'#([\w-]+)'/g, code),
        ...all(/getElementById\(\s*'([\w-]+)'/g, code),
        ...all(/querySelector(?:All)?(?:<[^>]+>)?\(\s*'#([\w-]+)'/g, code),
      ]);
      // IDs can come from the page HTML or from markup a script builds itself.
      const defined = new Set([...all(/id="([\w-]+)"/g, page), ...all(/id="([\w-]+)"/g, code)]);
      const missing = [...queried].filter((q) => !defined.has(q));
      expect(missing, `${html} is missing elements`).toEqual([]);
    });
  }

  it('the Try it page keeps every technical control (inside Advanced) and the demos', () => {
    const page = read('try.html');
    const advanced = page.slice(page.indexOf('<details class="card advanced"'), page.indexOf('</details>'));
    for (const id of ['adv-controls', 'spectrogram', 'velocity', 'display-seg', 'conf-bar', 'gesture-reason', 'carrier-info']) {
      expect(advanced, id).toContain(`id="${id}"`);
    }
    for (const id of ['try-start', 'gesture-label', 'first-run', 'recipe', 'slides', 'timer', 'target-seg']) {
      expect(page.slice(0, page.indexOf('<details class="card advanced"')), id).toContain(`id="${id}"`);
    }
    const code = read('src/pages/try.ts');
    for (const control of ['Recalibrate', 'Learned model', 'Load model files', 'Stereo two-tone', 'volumeMount']) expect(code).toContain(control);
  });

  it('the Control your Mac page has the 4 numbered steps, mapping, Advanced settings and log', () => {
    const page = read('mac.html');
    for (const n of [1, 2, 3, 4]) expect(page).toContain(`<div class="step-num">${n}</div>`);
    expect(page).toContain('npm run start');
    expect(page).toContain('Keep this tab open; you can switch to other apps.');
    const advanced = page.slice(page.indexOf('<details class="card advanced"'), page.indexOf('</details>'));
    for (const id of ['dc-guard', 'dc-cooldown', 'dc-notify']) expect(advanced).toContain(`id="${id}"`);
  });

  it('Home has no controls and one primary action', () => {
    const page = read('index.html');
    expect(page).not.toMatch(/<button|<input|<select/);
    expect(page.match(/class="btn primary/g)).toHaveLength(1);
    expect(page).toContain('href="./try.html"');
  });
});
