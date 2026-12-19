import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredCalibration } from '../src/calibration';
import { isLikelyPhone, setupState } from '../src/site/checks';
import { extractSection, readmeLinkResolver, renderInline, renderMarkdown } from '../src/site/markdown';
import { LAB_PAGES, LEGACY_FILES, MAIN_NAV, SITE_PAGES, isLabPage, pageById } from '../src/site/pages';

describe('site map', () => {
  it('has 4 main pages and 4 Lab pages in Setup -> Collect -> Train -> Evaluate order', () => {
    expect(MAIN_NAV.map((p) => p.label)).toEqual(['Home', 'Try it', 'Control your Mac', 'How it works']);
    expect(LAB_PAGES.map((p) => p.stepLabel)).toEqual(['Setup', 'Collect', 'Train', 'Evaluate']);
    expect(LAB_PAGES.map((p) => p.labStep)).toEqual([1, 2, 3, 4]);
    for (const p of LAB_PAGES) expect(p.purpose).toMatch(/\.$/);
    expect(isLabPage('collect')).toBe(true);
    expect(isLabPage('try')).toBe(false);
    expect(() => pageById('nope' as never)).toThrow();
  });

  it('every page is a real HTML file and a Vite build entry; old URLs still exist', () => {
    const viteConfig = readFileSync('vite.config.ts', 'utf8');
    for (const p of SITE_PAGES) {
      const file = p.href.replace('./', '');
      expect(existsSync(file), file).toBe(true);
      expect(viteConfig, `${file} missing from vite.config.ts`).toContain(`'${file}'`);
    }
    for (const f of LEGACY_FILES) expect(existsSync(f), f).toBe(true);
  });
});

describe('device and first-run checks', () => {
  const laptop = { widthPx: 1440, coarsePointer: false, canHover: true, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/157' };
  it('detects phones, not laptops (even narrow windows or touch laptops)', () => {
    expect(isLikelyPhone(laptop)).toBe(false);
    expect(isLikelyPhone({ ...laptop, widthPx: 500 })).toBe(false);
    expect(isLikelyPhone({ ...laptop, coarsePointer: true })).toBe(false);
    expect(isLikelyPhone({ ...laptop, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe(true);
    expect(isLikelyPhone({ ...laptop, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari' })).toBe(true);
    expect(isLikelyPhone({ widthPx: 390, coarsePointer: true, canHover: false, userAgent: 'Mozilla/5.0 (Macintosh)' })).toBe(true); // iPadOS-style UA on a phone-sized touch screen
  });

  const cal = (over: Partial<StoredCalibration> & { supported?: boolean } = {}): StoredCalibration => ({
    version: 1, date: '2026-12-18T22:24:56.829Z', sampleRate: 48000, fftSize: 4096,
    verdict: { supported: over.supported ?? true, mono: { freq: 20500, snrDb: 78 }, stereo: null, warnings: [], reasons: [], steps: [] },
    ...over,
  } as StoredCalibration);
  const now = Date.parse('2026-12-19T12:00:00Z');

  it('asks for setup until a supported, recent calibration is saved', () => {
    expect(setupState(null, now)).toBe('none');
    expect(setupState(cal(), now)).toBe('ok');
    expect(setupState(cal({ supported: false }), now)).toBe('unsupported');
    expect(setupState(cal({ date: '2026-09-01T00:00:00Z' }), now)).toBe('stale');
    expect(setupState(cal({ date: 'garbage' }), now)).toBe('stale');
    expect(setupState({ version: 2 } as never, now)).toBe('none');
  });
});

describe('markdown renderer', () => {
  it('renders inline formatting and escapes HTML', () => {
    expect(renderInline('**bold** and *it* and `a<b>`')).toBe('<strong>bold</strong> and <em>it</em> and <code>a&lt;b&gt;</code>');
    expect(renderInline('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(renderInline('[x](javascript:void)')).toBe('<a href="#">x</a>');
    expect(renderInline('[gh](https://github.com)')).toBe('<a href="https://github.com" target="_blank" rel="noopener">gh</a>');
  });

  it('keeps one ordered list across indented continuation paragraphs', () => {
    const md = '1. **One.** first\n2. Two:\n\n   Δf ≈ 2 · v · f₀ / c\n\n   More.\n3. Three';
    const html = renderMarkdown(md);
    expect(html.match(/<ol>/g)).toHaveLength(1);
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).toContain('<li>Two:<p>Δf ≈ 2 · v · f₀ / c</p><p>More.</p></li>');
  });

  it('renders tables, blockquotes, bullet lists and headings', () => {
    const html = renderMarkdown('### Sub\n\n> quote *here*\n\n| A | B |\n|---|---|\n| **1** | 2 |\n\n- x;\n- y');
    expect(html).toContain('<h4>Sub</h4>');
    expect(html).toContain('<blockquote><p>quote <em>here</em></p></blockquote>');
    expect(html).toContain('<th>A</th><th>B</th>');
    expect(html).toContain('<td><strong>1</strong></td><td>2</td>');
    expect(html).toContain('<ul><li>x;</li><li>y</li></ul>');
  });

  it('extracts a section up to the next heading of the same level', () => {
    const md = '# T\n## A\na\n### A1\nsub\n## B\nb';
    expect(extractSection(md, 'A')).toBe('a\n### A1\nsub');
    expect(extractSection(md, 'A1')).toBe('sub');
    expect(extractSection(md, 'B')).toBe('b');
    expect(extractSection(md, 'Z')).toBeNull();
  });

  it('resolves README links to site pages or GitHub', () => {
    const r = readmeLinkResolver('https://github.com/u/r', { '#control-your-mac': './mac.html' });
    expect(r('EVAL_PLAN.md')).toBe('https://github.com/u/r/blob/main/EVAL_PLAN.md');
    expect(r('#control-your-mac')).toBe('./mac.html');
    expect(r('#results')).toBe('https://github.com/u/r#results');
    expect(r('https://x.org')).toBe('https://x.org');
  });

  it('the README sections the How it works page shows exist and render', () => {
    const readme = readFileSync('README.md', 'utf8');
    for (const h of ['The problem', 'How it works', 'Hardware test results', 'Limitations', 'Prior art']) {
      const sec = extractSection(readme, h);
      expect(sec, h).toBeTruthy();
      expect(renderMarkdown(sec!).length).toBeGreaterThan(100);
    }
    const how = renderMarkdown(extractSection(readme, 'How it works')!);
    expect(how).toContain('58 Hz');
    expect(how.match(/<ol>/g)).toHaveLength(1);
  });
});
