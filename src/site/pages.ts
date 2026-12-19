/**
 * The site map: every page, the main navigation, and the Lab (research) pages in
 * their working order. Pure data, used by the shared header and tested.
 *
 * Old URLs keep working: index.html (now Home), test.html, collect.html, train.html
 * and eval.html are all still real pages.
 */

export type PageId = 'home' | 'try' | 'mac' | 'how' | 'test' | 'collect' | 'train' | 'eval';

export interface SitePage {
  id: PageId;
  href: string;
  /** Label in the navigation. */
  label: string;
  section: 'main' | 'lab';
  /** Lab pages only: position in Setup -> Collect -> Train -> Evaluate. */
  labStep?: 1 | 2 | 3 | 4;
  /** Short name in the Lab step indicator. */
  stepLabel?: string;
  /** Lab pages only: one sentence saying what the page is for. */
  purpose?: string;
}

export const GITHUB_URL = 'https://github.com/siddharthvemula/bat-mode';

export const SITE_PAGES: SitePage[] = [
  { id: 'home', href: './index.html', label: 'Home', section: 'main' },
  { id: 'try', href: './try.html', label: 'Try it', section: 'main' },
  { id: 'mac', href: './mac.html', label: 'Control your Mac', section: 'main' },
  { id: 'how', href: './how.html', label: 'How it works', section: 'main' },
  {
    id: 'test', href: './test.html', label: 'Setup / Hardware test', section: 'lab', labStep: 1, stepLabel: 'Setup',
    purpose: "Check that this laptop's speaker and microphone can do sonar, and save the best tone for it (about 30 seconds).",
  },
  {
    id: 'collect', href: './collect.html', label: 'Collect data', section: 'lab', labStep: 2, stepLabel: 'Collect',
    purpose: 'Record labelled gesture samples from real people, rooms and laptops, so a model can learn from them.',
  },
  {
    id: 'train', href: './train.html', label: 'Train', section: 'lab', labStep: 3, stepLabel: 'Train',
    purpose: 'Train the gesture model in your browser and compare it with the rule baseline on held-out sessions.',
  },
  {
    id: 'eval', href: './eval.html', label: 'Evaluate', section: 'lab', labStep: 4, stepLabel: 'Evaluate',
    purpose: 'Measure false triggers, latency, working range and the typing guard live on a laptop.',
  },
];

export const MAIN_NAV = SITE_PAGES.filter((p) => p.section === 'main');
export const LAB_PAGES = SITE_PAGES.filter((p) => p.section === 'lab').sort((a, b) => a.labStep! - b.labStep!);
export const SETUP_HREF = './test.html';

export function pageById(id: PageId): SitePage {
  const p = SITE_PAGES.find((x) => x.id === id);
  if (!p) throw new Error(`unknown page ${id}`);
  return p;
}

export function isLabPage(id: PageId): boolean {
  return pageById(id).section === 'lab';
}

/** HTML files that existed before the reorganisation; each must still be a page. */
export const LEGACY_FILES = ['index.html', 'test.html', 'collect.html', 'train.html', 'eval.html'];
