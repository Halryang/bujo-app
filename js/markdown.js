// XSS-safe Markdown, BuJo inline/block rendering, YAML frontmatter, and Callout UI builders.

import { CONTEXT_DEFS, CONTEXT_MAP, escapeAttr, escapeHtml, resolveRelativePath } from './bujo-core.js';

export function findHtmlCommentEndLine(lines, startIdx) {
  const first = String(lines[startIdx] || '').trim();
  if (!first.startsWith('<!--')) return -1;
  if (first.includes('-->')) return startIdx;
  for (let j = startIdx + 1; j < lines.length; j++) {
    if (String(lines[j] || '').includes('-->')) return j;
  }
  return lines.length - 1;
}

export function formatAtLabelHtml(name, cls = '') {
  const toneCls = cls ? ` ctx-tone ${cls}` : '';
  return `<span class="at-label${toneCls}"><span class="at-sigil">@</span>${escapeHtml(name)}</span>`;
}

export function buildContextChipHtml(ctx, lineIdx, _suggested, taskPath) {
  const def = ctx ? CONTEXT_MAP[ctx] : null;
  const chipCls = def ? def.cls : 'ctx-none';
  const chipLabel = def ? `<span class="at-sigil">@</span>${escapeHtml(def.key)}` : '+ 영역';
  const tip = def ? '클릭해 영역 변경' : '클릭해 영역 지정';
  const pathAttr = taskPath ? ` data-ctx-path="${escapeAttr(taskPath)}"` : '';
  const opts = CONTEXT_DEFS.map(c => {
    const sel = c.key === ctx ? ' selected' : '';
    return `<button type="button" class="ctx-opt${sel}" data-set-ctx="${c.key}"><span class="nav-ctx-dot" style="background:${c.dot};margin-right:0"></span>${formatAtLabelHtml(c.key, c.cls)}</button>`;
  }).join('');
  const clearBtn = ctx ? `<button type="button" class="ctx-opt clear" data-set-ctx="">영역 해제</button>` : '';
  return (
    `<span class="ctx-chip-wrap" data-ctx-line="${lineIdx}"${pathAttr}>` +
      `<button type="button" class="ctx-chip ${chipCls}" data-open-ctx="1" title="${escapeAttr(tip)}">${chipLabel}</button>` +
      `<span class="ctx-pop">${opts}${clearBtn}</span>` +
    `</span>`
  );
}

const TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function trimTrailingUrlPunct(url) {
  let clean = String(url || '');
  let tail = '';
  while (clean.length > 0) {
    const last = clean[clean.length - 1];
    if (/[.,;:!?]/.test(last)) {
      tail = last + tail;
      clean = clean.slice(0, -1);
    } else if (last === ')') {
      const opens = (clean.match(/\(/g) || []).length;
      const closes = (clean.match(/\)/g) || []).length;
      if (closes > opens) {
        tail = last + tail;
        clean = clean.slice(0, -1);
      } else break;
    } else break;
  }
  return { clean, tail };
}

export function renderInline(text, { currentPath = '', isGithubMode = false } = {}) {
  const tokens = [];
  const stash = html => `\u0000T${tokens.push(html) - 1}\u0000`;
  let s = String(text || '');

  const resolveImg = (href) => {
    const h = String(href || '').trim();
    if (/^https?:\/\//i.test(h)) return { src: h, gha: '', refPolicy: ' referrerpolicy="no-referrer"' };
    const rel = resolveRelativePath(currentPath, h);
    if (isGithubMode) return { src: TRANSPARENT_PX, gha: ` data-gh-asset="${escapeAttr(rel)}"`, refPolicy: '' };
    return { src: '/api/asset?path=' + encodeURIComponent(rel), gha: '', refPolicy: '' };
  };

  // 1. Linked Markdown image: [![alt](img)](href)
  s = s.replace(/\[!\[([^\]]*)\]\(([^)\s]+)\)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/g, (_, alt, imgHref, linkHref) => {
    const { src, gha, refPolicy } = resolveImg(imgHref);
    const altEsc = escapeAttr(alt);
    if (/^https?:\/\//i.test(linkHref)) {
      return stash(`<a class="md-img-link" href="${escapeAttr(linkHref)}" target="_blank" rel="noopener noreferrer"><img src="${escapeAttr(src)}"${gha}${refPolicy} alt="${altEsc}" loading="lazy" /></a>`);
    }
    return stash(`<a class="md-img-link" data-nav-rel="${escapeAttr(linkHref)}"><img src="${escapeAttr(src)}"${gha}${refPolicy} alt="${altEsc}" loading="lazy" /></a>`);
  });

  // 2. Standard Markdown image: ![alt](img)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, imgHref) => {
    const { src, gha, refPolicy } = resolveImg(imgHref);
    const altEsc = escapeAttr(alt);
    const cap = alt ? `<span class="md-img-cap">${escapeHtml(alt)}</span>` : '';
    return stash(`<span class="md-img-wrap"><img src="${escapeAttr(src)}"${gha}${refPolicy} alt="${altEsc}" loading="lazy" data-lightbox-src="${escapeAttr(src)}" data-lightbox-alt="${altEsc}" />${cap}</span>`);
  });

  // 3. Markdown links: [label](href) (supports balanced parens in URLs)
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/g, (_, label, href) => {
    if (/^https?:\/\//i.test(href)) {
      return stash(`<a class="md-link" href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`);
    }
    return stash(`<a class="md-link" data-nav-rel="${escapeAttr(href)}">${escapeHtml(label)}</a>`);
  });

  // 4. Bare URLs (preserves balanced parentheses like Wikipedia links)
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>]+)/g, (_, pre, url) => {
    const { clean, tail } = trimTrailingUrlPunct(url);
    return pre + stash(`<a class="md-link" href="${escapeAttr(clean)}" target="_blank" rel="noopener noreferrer">${escapeHtml(clean)}</a>`) + escapeHtml(tail);
  });

  // 5. Inline code, bold, strikethrough, @context tags
  s = s.replace(/`([^`]+)`/g, (_, code) => stash(`<code class="ic">${escapeHtml(code)}</code>`));
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[\s(\[「『])@([가-힣A-Za-z0-9_/-]+)/g, (_, pre, name) => {
    const def = CONTEXT_MAP[name];
    const cls = def ? def.cls : 'ctx-custom';
    return `${pre}<span class="at-tag ${cls}"><span class="at-sigil">@</span>${name}</span>`;
  });

  return s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

export function extractPreviewUrls(rawText) {
  let s = String(rawText || '');
  s = s.replace(/\[!\[[^\]]*\]\([^)\s]+\)\]\((?:[^()\s]+|\([^()\s]*\))+\)/g, ' ');
  s = s.replace(/!\[[^\]]*\]\([^)\s]+\)/g, ' ');
  const urls = [];
  const seen = new Set();
  const push = u => {
    const { clean } = trimTrailingUrlPunct(String(u || '').trim());
    if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    urls.push(clean);
  };
  s = s.replace(/\[[^\]]+\]\((https?:\/\/(?:[^()\s]+|\([^()\s]*\))+)\)/g, (_, u) => { push(u); return ' '; });
  const bareRe = /https?:\/\/[^\s<>]+/g;
  let m;
  while ((m = bareRe.exec(s)) !== null) push(m[0]);
  return urls.slice(0, 2);
}

export function buildPreviewListHtml(rawText, isPara) {
  const urls = extractPreviewUrls(rawText);
  if (!urls.length) return '';
  const slots = urls.map(u => `<div class="preview-slot" data-preview-url="${escapeAttr(u)}"></div>`).join('');
  return `<div class="preview-list${isPara ? ' para' : ''}">${slots}</div>`;
}

function getFmIconSvg(key) {
  const k = key.toLowerCase();
  if (k === 'date') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`;
  if (k === 'tags' || k === 'tag') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;
  if (k === 'passage' || k === 'scripture') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`;
  if (k === 'source') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="16" y2="12"/><line x1="4" y1="18" x2="12" y2="18"/></svg>`;
}

export function renderFrontmatterHtml(fm, { open = true, showQt = false } = {}) {
  const isQt = fm.entries.some(e => {
    const k = e.key.toLowerCase();
    if (k === 'passage' || k === 'scripture') return true;
    if (k === 'tags' || k === 'tag') {
      return Array.isArray(e.items) && e.items.some(t => String(t).trim().toLowerCase() === 'qt');
    }
    return false;
  });
  if (isQt && !showQt) return '';
  const chev = `<svg class="fm-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
  const rows = fm.entries.map(e => {
    const valHtml = e.items
      ? `<div class="fm-tags">${e.items.map(t => `<span class="fm-tag">${escapeHtml(t)}</span>`).join('')}</div>`
      : `<div class="fm-val">${escapeHtml(e.value)}</div>`;
    return `<div class="fm-row"><div class="fm-key">${getFmIconSvg(e.key)}<span>${escapeHtml(e.key)}</span></div>${valHtml}</div>`;
  }).join('');
  return `<details class="fm-card"${open ? ' open' : ''}><summary class="fm-summary"><span>속성</span>${chev}</summary><div class="fm-rows">${rows}</div></details>`;
}

function getCalloutMeta(rawType) {
  const t = String(rawType || 'note').toLowerCase();
  if (t === 'quote' || t === 'cite') {
    return { cls: 'co-quote', fallbackTitle: '인용', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/></svg>` };
  }
  if (t === 'question' || t === 'help' || t === 'faq') {
    return { cls: 'co-question', fallbackTitle: '질문', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>` };
  }
  if (t === 'tip' || t === 'hint' || t === 'success' || t === 'check' || t === 'done') {
    return { cls: 'co-tip', fallbackTitle: '팁', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>` };
  }
  if (t === 'warning' || t === 'caution' || t === 'attention' || t === 'danger' || t === 'important') {
    return { cls: 'co-warning', fallbackTitle: '주의', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>` };
  }
  return { cls: 'co-info', fallbackTitle: '안내', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>` };
}

export function renderCalloutHtml(type, fold, title, bodyLines, { readonly = false, inlineOpts = {} } = {}) {
  const meta = getCalloutMeta(type);
  const isCollapsible = fold === '+' || fold === '-';
  const isCollapsed = fold === '-';
  const chev = isCollapsible
    ? `<svg class="co-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`
    : '';
  const editAttr = (idx) => !readonly ? ` data-edit-quote="${idx}" title="더블클릭해 인라인 수정" style="cursor:text"` : '';

  let bodyHtml = '';
  let j = 0;
  while (j < bodyLines.length) {
    const item = bodyLines[j];
    const txt = item.text.trim();
    if (!txt) { j++; continue; }

    if (/^\d+\.\s+/.test(txt)) {
      let ol = '<ol class="co-ol">';
      while (j < bodyLines.length && /^\d+\.\s+/.test(bodyLines[j].text.trim())) {
        const cur = bodyLines[j];
        ol += `<li${editAttr(cur.idx)}>${renderInline(cur.text.trim().replace(/^\d+\.\s+/, ''), inlineOpts)}</li>`;
        j++;
      }
      ol += '</ol>';
      bodyHtml += ol;
      continue;
    }

    if (/^-\s+/.test(txt)) {
      let ul = '<ul class="co-ul">';
      while (j < bodyLines.length && /^-\s+/.test(bodyLines[j].text.trim())) {
        const cur = bodyLines[j];
        ul += `<li${editAttr(cur.idx)}>${renderInline(cur.text.trim().replace(/^-\s+/, ''), inlineOpts)}</li>`;
        j++;
      }
      ul += '</ul>';
      bodyHtml += ul;
      continue;
    }

    const subM = txt.match(/^\*\*([^*]+)\*\*$/);
    if (subM) {
      bodyHtml += `<div class="co-subhead"${editAttr(item.idx)}>${escapeHtml(subM[1])}</div>`;
      j++; continue;
    }

    const verseM = txt.match(/^\*\*(\d+(?:[-~]\d+)?)\*\*\s+(.+)$/);
    if (verseM) {
      bodyHtml += `<p class="co-verse"${editAttr(item.idx)}><span class="verse-num">${escapeHtml(verseM[1])}</span><span class="verse-text">${renderInline(verseM[2], inlineOpts)}</span></p>`;
      j++; continue;
    }

    bodyHtml += `<p class="co-p"${editAttr(item.idx)}>${renderInline(txt, inlineOpts)}</p>`;
    j++;
  }

  const cls = `callout ${meta.cls}${isCollapsible ? ' collapsible' : ''}${isCollapsed ? ' collapsed' : ''}`;
  const headText = title && title.trim() ? title.trim() : meta.fallbackTitle;
  return (
    `<div class="${cls}">` +
      `<div class="callout-head"${isCollapsible ? ' data-toggle-callout="1"' : ''}>` +
        `<span class="co-icon">${meta.icon}</span>` +
        `<span>${renderInline(headText, inlineOpts)}</span>` +
        chev +
      `</div>` +
      `<div class="callout-body">${bodyHtml}</div>` +
    `</div>`
  );
}
