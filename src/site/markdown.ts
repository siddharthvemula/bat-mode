/**
 * A deliberately small Markdown renderer, so the "How it works" page can show
 * sections of README.md directly (one source of truth, no dependency).
 *
 * Supports what the README uses: headings, paragraphs, ordered/unordered lists
 * (with indented continuation paragraphs), blockquotes, pipe tables, fenced code,
 * and inline **bold**, *italic*, `code` and [links](url). All text is HTML-escaped.
 */

export type LinkResolver = (href: string) => string;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Lines of the section under `heading` (exact text, any level), up to the next heading of the same or higher level. */
export function extractSection(md: string, heading: string): string | null {
  const lines = md.split('\n');
  let start = -1;
  let level = 0;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i])) inFence = !inFence;
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.*?)\s*$/.exec(lines[i]);
    if (!m) continue;
    if (start < 0) {
      if (m[2] === heading) { start = i + 1; level = m[1].length; }
    } else if (m[1].length <= level) {
      return lines.slice(start, i).join('\n').trim();
    }
  }
  return start < 0 ? null : lines.slice(start).join('\n').trim();
}

export function renderInline(text: string, resolveLink: LinkResolver = (h) => h): string {
  const codes: string[] = [];
  let s = text.replace(/`([^`]+)`/g, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
    const url = resolveLink(href.replace(/&amp;/g, '&'));
    const safe = /^(https?:|\.\/|#|mailto:)/i.test(url) ? url : '#';
    const external = /^https?:/i.test(safe);
    return `<a href="${esc(safe)}"${external ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<code>${esc(codes[Number(i)])}</code>`);
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const listMarker = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

export function renderMarkdown(md: string, resolveLink?: LinkResolver): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const inline = (t: string) => renderInline(t, resolveLink);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (/^```/.test(line)) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const n = Math.min(6, h[1].length + 1); // page h1 is the title; README ## becomes h3
      out.push(`<h${n}>${inline(h[2])}</h${n}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${renderMarkdown(body.join('\n'), resolveLink)}</blockquote>`);
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push(cells(lines[i]));
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const lm = listMarker.exec(line);
    if (lm && lm[1].length === 0) {
      const ordered = /\d/.test(lm[2]);
      const items: string[][] = [];
      while (i < lines.length) {
        const m = listMarker.exec(lines[i]);
        if (m && m[1].length === 0 && /\d/.test(m[2]) === ordered) {
          items.push([m[3]]);
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          items[items.length - 1].push(lines[i].trim());
          i++;
        } else if (!lines[i].trim() && i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && items.length) {
          items[items.length - 1].push(''); // paragraph break inside an item
          i++;
        } else if (!lines[i].trim() && i + 1 < lines.length && items.length) {
          const next = listMarker.exec(lines[i + 1]);
          if (next && next[1].length === 0 && /\d/.test(next[2]) === ordered) i++; // loose list: blank line between items
          else break;
        } else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((parts) => {
        const paras = parts.join('\n').split(/\n\s*\n/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean);
        return `<li>${paras.map((p, k) => (k === 0 ? inline(p) : `<p>${inline(p)}</p>`)).join('')}</li>`;
      }).join('')}</${tag}>`);
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```|\|)/.test(lines[i]) && !(listMarker.exec(lines[i])?.[1] === ''); i++) para.push(lines[i].trim());
    if (!para.length) { para.push(lines[i].trim()); i++; }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

/** README links: anchors for sections that became site pages go there; other relative links go to GitHub. */
export function readmeLinkResolver(githubUrl: string, anchorPages: Record<string, string> = {}): LinkResolver {
  return (href) => {
    if (/^(https?:|mailto:)/i.test(href)) return href;
    if (href.startsWith('#')) return anchorPages[href] ?? `${githubUrl}${href}`;
    return `${githubUrl}/blob/main/${href.replace(/^\.\//, '')}`;
  };
}
