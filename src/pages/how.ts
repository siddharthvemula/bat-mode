/**
 * How it works: sections of README.md rendered in the page, so the site and the
 * README stay word-for-word consistent (edit the README, the page follows).
 */

import readme from '../../README.md?raw';
import { extractSection, readmeLinkResolver, renderMarkdown } from '../site/markdown';
import { GITHUB_URL } from '../site/pages';
import { $, mountFooter, mountHeader } from '../ui/shell';

mountHeader('how');
mountFooter();

const links = readmeLinkResolver(GITHUB_URL, { '#control-your-mac': './mac.html' });

const SECTIONS: { id: string; heading: string; title: string }[] = [
  { id: '#how-problem', heading: 'The problem', title: 'Why touchless control?' },
  { id: '#how-physics', heading: 'How it works', title: 'The physics, step by step' },
  { id: '#how-hardware', heading: 'Hardware test results', title: 'Hardware test results (measured)' },
  { id: '#how-limitations', heading: 'Limitations', title: 'Limitations' },
  { id: '#how-prior', heading: 'Prior art', title: 'Prior art' },
];

for (const s of SECTIONS) {
  const md = extractSection(readme, s.heading);
  $(s.id).innerHTML = `<h2>${s.title}</h2>${md ? renderMarkdown(md, links) : `<p class="muted">See the <a href="${GITHUB_URL}">README on GitHub</a>.</p>`}`;
}
