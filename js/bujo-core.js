// Single source of truth for Bullet Journal parsing, formatting, templates,
// context tagging, migration logic, and vault search.

import { carryHabitsForNewMonth } from './habits.js';

export const CONTEXT_DEFS = [
  { key: '직장', label: '@직장', title: '직장', desc: '사무실 · 업무', cls: 'ctx-work', dot: 'var(--bw-accent)' },
  { key: '집', label: '@집', title: '집', desc: '집 · 개인 · 가족', cls: 'ctx-home', dot: 'var(--bw-green)' },
  { key: '외출', label: '@외출', title: '외출', desc: '방문 · 병원 · 은행 · 장보기', cls: 'ctx-out', dot: 'var(--bw-amber)' },
  { key: '어디서나', label: '@어디서나', title: '어디서나', desc: '조사 · 정리 · 온라인 · 모바일', cls: 'ctx-any', dot: 'var(--bw-purple)' }
];

export const CONTEXT_MAP = Object.assign(Object.create(null), Object.fromEntries(CONTEXT_DEFS.map(c => [c.key, c])));

export const DEFAULT_WEEK_STARTS_ON = 0; // 0 = Sunday (matches Sunday-start Habit Tracker), 1 = Monday

export function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayStr() {
  return fmtDate(new Date());
}

export function addDaysStr(baseStr, days) {
  const [y, m, d] = baseStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return fmtDate(dt);
}

export function addMonthsStr(baseStr, months) {
  const [y, m, d] = baseStr.split('-').map(Number);
  const targetMonth = new Date(y, m - 1 + months, 1);
  const lastDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate();
  const clampedDay = Math.min(d, lastDay);
  return fmtDate(new Date(targetMonth.getFullYear(), targetMonth.getMonth(), clampedDay));
}

export function parseRepeatTag(text) {
  const m = String(text || '').match(/#(매일|매주|격주|매달|매년)(?=\s|$)/);
  return m ? m[1] : '';
}

export function isValidDateStr(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() + 1 === m && dt.getDate() === d;
}

export function detectNaturalDate(text, baseToday, { weekStartsOn = DEFAULT_WEEK_STARTS_ON } = {}) {
  const s = String(text || '').trim();
  if (!s || !isValidDateStr(baseToday)) return null;

  const koEnd = '(?=\\s|$|[,.!?~)]|까지|부터|은|는|이|가|에|도|의|로|전|오전|오후|아침|점심|저녁|밤)';
  if (new RegExp(`(?:^|\\s)오늘${koEnd}`).test(s)) return { date: baseToday, label: '오늘' };
  if (new RegExp(`(?:^|\\s)내일${koEnd}`).test(s)) return { date: addDaysStr(baseToday, 1), label: '내일' };
  if (new RegExp(`(?:^|\\s)모레${koEnd}`).test(s)) return { date: addDaysStr(baseToday, 2), label: '모레' };
  if (new RegExp(`(?:^|\\s)글피${koEnd}`).test(s)) return { date: addDaysStr(baseToday, 3), label: '글피' };

  const daysLater = s.match(/(\d{1,3})\s*일\s*(?:후|뒤)/);
  if (daysLater) {
    const n = Number(daysLater[1]);
    if (n >= 1 && n <= 365) return { date: addDaysStr(baseToday, n), label: `${n}일 후` };
  }

  const wkMap = { '일': 0, '월': 1, '화': 2, '수': 3, '목': 4, '금': 5, '토': 6 };
  const wkMatch = s.match(/(이번\s*주|다음\s*주)\s*([월화수목금토일])(?:요일)?/);
  if (wkMatch) {
    const startDow = ((Number(weekStartsOn) || 0) % 7 + 7) % 7;
    const [y, m, d] = baseToday.split('-').map(Number);
    const curDow = new Date(y, m - 1, d).getDay();
    const curIdx = (curDow - startDow + 7) % 7;
    const targetIdx = (wkMap[wkMatch[2]] - startDow + 7) % 7;
    let diff = wkMatch[1].startsWith('다음')
      ? (7 - curIdx) + targetIdx
      : targetIdx - curIdx;
    if (diff < 0) diff += 7;
    return { date: addDaysStr(baseToday, diff), label: wkMatch[0] };
  }

  const isoMatch = s.match(/(?:^|\s)(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?=\s|$|[,.!?~)까지부터은는이가에도의로])/);
  if (isoMatch) {
    const cand = `${isoMatch[1]}-${String(Number(isoMatch[2])).padStart(2, '0')}-${String(Number(isoMatch[3])).padStart(2, '0')}`;
    if (isValidDateStr(cand)) return { date: cand, label: cand };
  }

  const mdMatch = s.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/) ||
    s.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?=\s|$|[,.!?~)까지부터은는이가에도의로])/);
  if (mdMatch) {
    const mo = Number(mdMatch[1]);
    const dy = Number(mdMatch[2]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      const baseYr = Number(baseToday.slice(0, 4));
      for (const yr of [baseYr, baseYr + 1]) {
        const dt = new Date(yr, mo - 1, dy);
        if (dt.getFullYear() === yr && dt.getMonth() + 1 === mo && dt.getDate() === dy) {
          const cand = fmtDate(dt);
          if (cand >= baseToday) return { date: cand, label: `${mo}월 ${dy}일` };
        }
      }
    }
  }

  const bareWk = s.match(/(?:^|\s)([월화수목금토일])요일(?=\s|$|[,.!?~)까지부터은는이가에도의로])/);
  if (bareWk) {
    const [y, m, d] = baseToday.split('-').map(Number);
    const curDow = new Date(y, m - 1, d).getDay();
    let diff = (wkMap[bareWk[1]] - curDow + 7) % 7;
    if (diff === 0) diff = 7;
    return { date: addDaysStr(baseToday, diff), label: `${bareWk[1]}요일` };
  }
  return null;
}

export function nextMondayStr(baseStr) {
  const [y, m, d] = baseStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const diff = ((8 - dt.getDay()) % 7) || 7;
  dt.setDate(dt.getDate() + diff);
  return fmtDate(dt);
}

export function baseName(relPath) {
  const fn = String(relPath || '').split('/').pop() || relPath;
  return fn.replace(/\.md$/i, '');
}

export function resolveRelativePath(fromPath, relHref) {
  const baseParts = String(fromPath || '').split('/').slice(0, -1);
  for (const seg of String(relHref || '').split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

export function relativeAssetHref(fromMdPath, assetRepoPath) {
  const fromParts = String(fromMdPath || '').split('/').slice(0, -1);
  const toParts = String(assetRepoPath || '').split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = fromParts.length - common;
  const prefix = ups > 0 ? '../'.repeat(ups) : './';
  return prefix + toParts.slice(common).join('/');
}

export function slugifyFilename(title, fallbackPrefix = 'note') {
  const raw = String(title || '').trim();
  // Keep lowercase ASCII, digits, Korean syllables, and hyphens
  let slug = raw
    .toLowerCase()
    .replace(/[\\/:*?"<>|.#\[\]()]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!slug || slug.length > 60) {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    slug = slug ? slug.slice(0, 48).replace(/-$/, '') : `${fallbackPrefix}-${stamp}`;
  }
  if (slug === 'readme') slug = `${fallbackPrefix}-readme`;
  return slug;
}

// ============================================================
// Context Tags (@직장, @집, @외출, @어디서나)
// ============================================================
export function extractContextTag(text) {
  const m = String(text || '').match(/(?:^|\s)@(직장|집|외출|어디서나)(?=\s|$)/);
  return m ? m[1] : '';
}

export function stripContextTag(text) {
  return String(text || '').replace(/(?:^|\s)@(직장|집|외출|어디서나)(?=\s|$)/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export function setLineContextTag(line, ctx) {
  // Remove only the tag itself: leading indentation (nesting) and inner spacing must survive untouched
  const base = String(line || '')
    .replace(/(?:\s+@(?:직장|집|외출|어디서나))+(?=\s*$)/g, '')
    .replace(/(?<=\s)@(?:직장|집|외출|어디서나)\s+/g, '')
    .trimEnd();
  return ctx && CONTEXT_MAP[ctx] ? `${base} @${ctx}` : base;
}

// Same as setLineContextTag for bare item text, where the tag may also be the very first word
export function setTextContextTag(text, ctx) {
  return setLineContextTag(` ${text || ''}`, ctx).slice(1);
}

export function guessContextTag(text, sourceTitle = '') {
  const t = String(text || '');
  const st = String(sourceTitle || '');
  if (/병원|약국|은행|환전|ATM|마트|장보기|장\s*보|주유|세차|미용|이발|우체국|주민센터|동사무소|주차|방문|수령|픽업|외출|출장|거래처|미팅|식당|카페|공항|정비|검진|치과|안과|한의원|백화점|다이소|편의점|택배\s*보내/i.test(t)) return '외출';
  if (/직장|회사|사무실|출근|퇴근|업무|회의|보고|결재|부서|팀원|사내|오피스|워크/i.test(t)) return '직장';
  if (/(?:^|\s)집(?:\s|$|에서|에|으로|PC)|집PC|아이패드|iPad|가족|아이\s*교육|세탁|청소|빨래|요리|방한|의류|옷장|짐\s*싸|캐리어|거실|안방|서재|침실|화분|가전|냉장고|분리수거/i.test(t)) return '집';
  if (/직장|WORK/i.test(st)) return '직장';
  if (/집|HOME|가족|아이/i.test(st)) return '집';
  return '어디서나';
}

export function getOrderedContextKeys(defaultContext = '', includeUnassigned = true) {
  const base = ['직장', '집', '외출', '어디서나'];
  const ordered = defaultContext && base.includes(defaultContext)
    ? [defaultContext, ...base.filter(k => k !== defaultContext)]
    : base;
  return includeUnassigned ? [...ordered, '미분류'] : ordered;
}

// ============================================================
// Frontmatter & Title Extraction (Frontmatter-aware!)
// ============================================================
export function parseFrontmatter(lines) {
  if (!lines.length || lines[0].trim() !== '---') return null;
  let endIdx = -1;
  const limit = Math.min(lines.length, 45);
  for (let k = 1; k < limit; k++) {
    if (lines[k].trim() === '---') { endIdx = k; break; }
  }
  if (endIdx < 1) return null;
  const entries = [];
  let k = 1;
  while (k < endIdx) {
    const raw = lines[k];
    if (!raw.trim()) { k++; continue; }
    const m = raw.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) { k++; continue; }
    const key = m[1].trim();
    const val = m[2].trim();
    if (!val) {
      const items = [];
      k++;
      while (k < endIdx && /^\s*-\s+/.test(lines[k])) {
        items.push(lines[k].replace(/^\s*-\s+/, '').trim().replace(/^["']|["']$/g, ''));
        k++;
      }
      entries.push({ key, items });
    } else if (/^\[.*\]$/.test(val)) {
      const items = val.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      entries.push({ key, items });
      k++;
    } else {
      entries.push({ key, value: val.replace(/^["']|["']$/g, '') });
      k++;
    }
  }
  if (!entries.length) return null;
  return { endIdx, entries };
}

export function extractTitleFromContent(content, fallback) {
  const lines = String(content || '').split(/\r?\n/);
  const fm = parseFrontmatter(lines);
  const startIdx = fm ? fm.endIdx + 1 : 0;
  const scanLimit = Math.min(lines.length, startIdx + 20);
  for (let i = startIdx; i < scanLimit; i++) {
    const m = lines[i].match(/^#\s+(.+)/);
    if (m) return m[1].trim();
  }
  if (fm) {
    const titleEntry = fm.entries.find(e => e.key.toLowerCase() === 'title' && e.value);
    if (titleEntry) return titleEntry.value;
  }
  return fallback;
}

// ============================================================
// Bullet Parsing, Formatting, Status Transitions & Section Ops
// ============================================================
export function parseBulletLine(line) {
  let m;
  if ((m = line.match(/^(\s*)- \[habit\]\s+(.*)$/i)))    return { kind: 'habit', priority: false, glyph: '•', cls: 'note', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[x\]\s*\*\s+(.*)$/i))) return { kind: 'done', priority: true, glyph: '×', cls: 'done', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[x\]\s*(.*)$/i)))       return { kind: 'done', priority: false, glyph: '×', cls: 'done', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[~\]\s*\*\s+(.*)$/)))   return { kind: 'canceled', priority: true, glyph: '~', cls: 'canceled', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[~\]\s*(.*)$/)))        return { kind: 'canceled', priority: false, glyph: '~', cls: 'canceled', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[ \]\s*>\s*(.*)$/)))    return { kind: 'migrated', priority: false, glyph: '>', cls: 'migrated', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[ \]\s*<\s*(.*)$/)))    return { kind: 'scheduled', priority: false, glyph: '<', cls: 'migrated', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[ \]\s*\*\s+(.*)$/)))   return { kind: 'priority', priority: true, glyph: '*', cls: 'priority', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- \[ \]\s*(?:•\s*)?(.*)$/))) return { kind: 'todo', priority: false, glyph: '•', cls: '', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- `○`\s*(.*)$/)) || (m = line.match(/^(\s*)- ○\s*(.*)$/))) return { kind: 'event', priority: false, glyph: '○', cls: 'event', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- `–`\s*(.*)$/)) || (m = line.match(/^(\s*)- [–-]\s+(.*)$/))) return { kind: 'note', priority: false, glyph: '–', cls: 'note', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- `\*`\s*(.*)$/))) return { kind: 'priority', priority: true, glyph: '*', cls: 'priority', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- `>`\s*(.*)$/)))  return { kind: 'migrated', priority: false, glyph: '>', cls: 'migrated', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- `<`\s*(.*)$/)))  return { kind: 'scheduled', priority: false, glyph: '<', cls: 'migrated', indent: m[1], text: m[2] };
  if ((m = line.match(/^(\s*)- (.*)$/)))        return { kind: 'plain', priority: false, glyph: '•', cls: 'note', indent: m[1], text: m[2] };
  return null;
}

export function formatBulletLine(b, overrides = {}) {
  const kind = overrides.kind ?? b.kind;
  const priority = overrides.priority ?? Boolean(b.priority);
  const indent = overrides.indent ?? b.indent ?? '';
  const text = overrides.text ?? b.text ?? '';
  switch (kind) {
    case 'done':      return `${indent}- [x] ${priority ? '* ' : ''}${text}`;
    case 'canceled':  return `${indent}- [~] ${priority ? '* ' : ''}${text}`;
    case 'migrated':  return `${indent}- [ ] > ${text}`;
    case 'scheduled': return `${indent}- [ ] < ${text}`;
    case 'priority':  return `${indent}- [ ] * ${text}`;
    case 'todo':      return `${indent}- [ ] ${text}`;
    case 'event':     return `${indent}- \`○\` ${text}`;
    case 'note':      return `${indent}- \`–\` ${text}`;
    case 'plain':     return `${indent}- ${text}`;
    default:          return `${indent}- [ ] ${text}`;
  }
}

export function stripLeadingListMarker(text) {
  let s = String(text || '').trim();
  if (!s) return '';
  // BuJo / Markdown checkbox or symbol bullets
  s = s.replace(/^-\s*\[[ xX~]\](?:\s+(?:[*•><](?:\s+|$))?|$)/, '');
  s = s.replace(/^-\s*`[○–*><]`(?:\s+|$)/, '');
  s = s.replace(/^-\s*[○–](?:\s+|$)/, '');
  // Generic pasted bullets, checkboxes, or numbered lists (requires whitespace or end-of-line so dates like 2027.03.01 stay intact)
  s = s.replace(/^(?:[-•·▪▫–—☐□○✓✔*]|\d+[.)])(?:\s+|$)/, '');
  return s.trim();
}

export function parseMultilineQuickItems(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const rawItems = [];
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const m = raw.match(/^([ \t]*)(.*)$/);
    const indentLen = m[1].replace(/\t/g, '  ').length;
    const text = stripLeadingListMarker(m[2]);
    if (!text) continue;
    rawItems.push({ indentLen, text });
  }
  if (!rawItems.length) return [];

  const minIndent = Math.min(...rawItems.map((it) => it.indentLen));
  let prevLevel = 0;
  return rawItems.map((it, idx) => {
    const relLen = Math.max(0, it.indentLen - minIndent);
    const rawLevel = Math.floor(relLen / 2);
    const level = idx === 0 ? 0 : Math.min(rawLevel, prevLevel + 1, 3);
    prevLevel = level;
    return { indent: '  '.repeat(level), text: it.text };
  });
}

export function formatMultilineQuickEntries(itemsOrText, { sym = 'todo', ctx = 'none', repeat = '' } = {}) {
  const items = typeof itemsOrText === 'string'
    ? parseMultilineQuickItems(itemsOrText)
    : (Array.isArray(itemsOrText) ? itemsOrText : []);
  const prefixMap = {
    todo: '- [ ] ',
    priority: '- [ ] * ',
    event: '- `○` ',
    note: '- `–` '
  };

  const out = [];
  for (const item of items) {
    const text = String(item?.text || '').trim();
    if (!text) continue;
    const indent = String(item?.indent || '');
    const isChild = indent.length > 0;
    const effSym = isChild ? ((sym === 'event' || sym === 'note') ? 'note' : 'todo') : sym;
    const prefix = prefixMap[effSym] || '- [ ] ';
    let line = text;
    if (!isChild && (effSym === 'todo' || effSym === 'priority')) {
      if (ctx && ctx !== 'none' && CONTEXT_MAP[ctx] && !extractContextTag(line)) {
        line = `${line} @${ctx}`;
      }
      if (repeat && !parseRepeatTag(line)) {
        line = `${line} #${repeat}`;
      }
    }
    out.push(`${indent}${prefix}${line}`);
  }
  return out;
}

export function cycleBulletLine(line) {
  const b = parseBulletLine(line);
  if (!b) return line;
  // Clean 2-way toggle preserving priority (*), while reopening canceled/migrated/scheduled
  if (b.kind === 'todo' || b.kind === 'priority' || b.kind === 'plain') {
    return formatBulletLine(b, { kind: 'done', priority: b.kind === 'priority' });
  }
  if (b.kind === 'done') {
    return formatBulletLine(b, { kind: b.priority ? 'priority' : 'todo' });
  }
  if (b.kind === 'canceled' || b.kind === 'migrated' || b.kind === 'scheduled') {
    return formatBulletLine(b, { kind: b.priority ? 'priority' : 'todo' });
  }
  return line;
}

export function togglePriorityLine(line) {
  const b = parseBulletLine(line);
  if (!b) return null;
  if (b.kind === 'todo') {
    return formatBulletLine(b, { kind: 'priority', priority: true });
  }
  if (b.kind === 'priority') {
    return formatBulletLine(b, { kind: 'todo', priority: false });
  }
  return null;
}

export function sortPriorityFirst(items, isPriorityFn = (x) => Boolean(x?.priority)) {
  return items.slice().sort((a, b) => Number(Boolean(isPriorityFn(b))) - Number(Boolean(isPriorityFn(a))));
}

export function findEnclosingH2(arr, lineIdx) {
  for (let i = lineIdx - 1; i >= 0; i--) {
    if (/^#\s+/.test(arr[i])) return null;
    const m = arr[i].match(/^##\s+(.+)$/);
    if (m) return m[1].trim();
  }
  return null;
}

export function findH2Range(arr, titleRe) {
  for (let i = 0; i < arr.length; i++) {
    const m = arr[i].match(/^##\s+(.+)$/);
    if (m && titleRe.test(m[1].trim())) {
      let endIdx = arr.length;
      for (let j = i + 1; j < arr.length; j++) {
        if (/^#{1,2}\s+/.test(arr[j])) { endIdx = j; break; }
      }
      return { headingIdx: i, endIdx };
    }
  }
  return null;
}

export function extractBulletBlock(arr, lineIdx) {
  const first = arr[lineIdx];
  const leadLen = (first.match(/^(\s*)/)?.[1] || '').length;
  const block = [first];
  let k = lineIdx + 1;
  while (k < arr.length && arr[k].trim() !== '') {
    const cl = (arr[k].match(/^(\s*)/)?.[1] || '').length;
    if (cl > leadLen) { block.push(arr[k]); k++; }
    else break;
  }
  return block;
}

export function insertBlockIntoSection(arr, secRegex, blockLines, fallbackHeading) {
  const range = findH2Range(arr, secRegex);
  if (!range) {
    if (arr.length && arr[arr.length - 1].trim() !== '') arr.push('');
    arr.push(fallbackHeading, '', ...blockLines);
    return;
  }
  const nonBlank = [];
  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    if (arr[i].trim() !== '') nonBlank.push(i);
  }
  // Replace single empty placeholder line (like "- [ ] " or "- `–` ")
  if (nonBlank.length === 1 && /^\s*-\s*(?:\[[ xX~]\]\s*(?:•\s*)?|`?(?:–|○|\*)`?\s*)?$/.test(arr[nonBlank[0]])) {
    arr.splice(nonBlank[0], 1, ...blockLines);
    return;
  }
  let insertAt = range.endIdx;
  while (insertAt > range.headingIdx + 1 && arr[insertAt - 1].trim() === '') insertAt--;
  const toInsert = [...blockLines];
  if (insertAt === range.headingIdx + 1) toInsert.unshift('');
  if (insertAt < arr.length && arr[insertAt].trim() !== '') toInsert.push('');
  arr.splice(insertAt, 0, ...toInsert);
}

export function setBulletStatusAndMove(arr, idx, targetKind = null) {
  const before = parseBulletLine(arr[idx]);
  if (!before) return null;
  const updated = targetKind
    ? formatBulletLine(before, { kind: targetKind, priority: targetKind === 'priority' ? true : before.priority })
    : cycleBulletLine(arr[idx]);
  if (updated === arr[idx]) return null;
  const after = parseBulletLine(updated);
  const sec = findEnclosingH2(arr, idx);

  let targetRe = null;
  if (!before.indent || before.indent.length === 0) {
    if (sec && /^(?:할\s*일|일정\s*·\s*핵심)$/.test(sec) && before.kind !== 'done' && after && after.kind === 'done') {
      targetRe = /^완료$/;
    } else if (sec && /^완료$/.test(sec) && before.kind === 'done' && after && (after.kind === 'todo' || after.kind === 'priority')) {
      targetRe = /^할\s*일$/;
    }
  }

  const next = arr.slice();
  if (!targetRe || !findH2Range(next, targetRe)) {
    next[idx] = updated;
    return next;
  }

  const block = extractBulletBlock(next, idx);
  block[0] = updated;
  next.splice(idx, block.length);
  if (idx > 0 && idx < next.length && next[idx - 1].trim() === '' && next[idx].trim() === '') {
    next.splice(idx, 1);
  }
  insertBlockIntoSection(next, targetRe, block, targetRe.source.includes('완료') ? '## 완료' : '## 할 일');
  return next;
}

export function getDailyTargetSectionForBullet(parsed) {
  if (!parsed) return { secRegex: /^할\s*일$/, fallbackHeading: '## 할 일' };
  if (parsed.kind === 'done') return { secRegex: /^완료$/, fallbackHeading: '## 완료' };
  if (parsed.kind === 'event') return { secRegex: /^일정\s*·\s*핵심$/, fallbackHeading: '## 일정 · 핵심' };
  if (parsed.kind === 'note') return { secRegex: /^메모(?:\s*·\s*회고)?$/, fallbackHeading: '## 메모 · 회고' };
  return { secRegex: /^할\s*일$/, fallbackHeading: '## 할 일' };
}

export function removeBulletBlockFromLines(arr, lineIndex, blockLength) {
  const next = arr.slice();
  next.splice(lineIndex, blockLength);
  if (lineIndex > 0 && lineIndex < next.length && next[lineIndex - 1].trim() === '' && next[lineIndex].trim() === '') {
    next.splice(lineIndex, 1);
  }
  return next;
}

const NON_TODO_SECTION_RE = /^(?:메모(?:\s*·\s*회고)?|일정(?:\s*·\s*핵심)?)$/;
const TODO_SECTION_RE = /^(?:이달의\s+)?할\s*일$/;

// Notes/events pick up an @context only while grouped under 할 일, so it is dropped again on the way out
function shouldDropContextTag(lines, srcIdx, parsed, targetTitle) {
  return (parsed.kind === 'note' || parsed.kind === 'event' || parsed.kind === 'plain') &&
    TODO_SECTION_RE.test(findEnclosingH2(lines, srcIdx) || '') &&
    NON_TODO_SECTION_RE.test(targetTitle || '');
}

export function moveBulletBlockToTarget(lines, srcIdx, targetIdx, placement = 'after', { targetContext } = {}) {
  if (!Array.isArray(lines)) return { ok: false, reason: 'invalid-lines' };
  if (srcIdx < 0 || srcIdx >= lines.length || targetIdx < 0 || targetIdx >= lines.length) {
    return { ok: false, reason: 'out-of-range' };
  }
  if (placement !== 'before' && placement !== 'after' && placement !== 'child') {
    return { ok: false, reason: 'invalid-placement' };
  }
  if (!parseBulletLine(lines[srcIdx]) || !parseBulletLine(lines[targetIdx])) {
    return { ok: false, reason: 'not-bullet' };
  }

  const srcBlock = extractBulletBlock(lines, srcIdx);
  const srcEnd = srcIdx + srcBlock.length;
  if (targetIdx >= srcIdx && targetIdx < srcEnd) {
    return { ok: false, reason: 'self-or-descendant' };
  }

  const targetBlock = extractBulletBlock(lines, targetIdx);
  const targetEnd = targetIdx + targetBlock.length;

  const getIndentLevel = (ln) => {
    const raw = (ln.match(/^(\s*)/)?.[1] || '').replace(/\t/g, '  ');
    return Math.ceil(raw.length / 2);
  };

  const dropTag = shouldDropContextTag(lines, srcIdx, parseBulletLine(lines[srcIdx]), findEnclosingH2(lines, targetIdx));
  const srcBaseLevel = getIndentLevel(srcBlock[0]);
  const targetLevel = getIndentLevel(lines[targetIdx]);
  const desiredHeadLevel = placement === 'child'
    ? Math.min(3, targetLevel + 1)
    : Math.min(3, targetLevel);

  const movedBlock = srcBlock.map((ln, idx) => {
    const relLevel = Math.max(0, getIndentLevel(ln) - srcBaseLevel);
    const nextLevel = Math.min(3, desiredHeadLevel + relLevel);
    let outLine = `${'  '.repeat(nextLevel)}${ln.replace(/^\s*/, '')}`;
    if (idx === 0 && placement !== 'child' && desiredHeadLevel === 0 && typeof targetContext === 'string') {
      outLine = setLineContextTag(outLine, targetContext);
    } else if (idx === 0 && dropTag) {
      outLine = setLineContextTag(outLine, '');
    }
    return outLine;
  });

  let insertIdx = placement === 'before' ? targetIdx : targetEnd;
  const next = lines.slice();
  next.splice(srcIdx, srcBlock.length);
  if (srcIdx < insertIdx) insertIdx -= srcBlock.length;

  if (srcIdx > 0 && srcIdx < next.length && next[srcIdx - 1].trim() === '' && next[srcIdx].trim() === '') {
    next.splice(srcIdx, 1);
    if (srcIdx < insertIdx) insertIdx -= 1;
  }

  next.splice(insertIdx, 0, ...movedBlock);

  const changed = next.length !== lines.length || next.some((ln, idx) => ln !== lines[idx]);
  return { ok: true, changed, lines: next, newIndex: insertIdx, blockLength: movedBlock.length };
}

export function moveBulletBlockToSection(lines, srcIdx, h2LineIdx, { targetContext } = {}) {
  if (!Array.isArray(lines)) return { ok: false, reason: 'invalid-lines' };
  if (srcIdx < 0 || srcIdx >= lines.length || h2LineIdx < 0 || h2LineIdx >= lines.length) {
    return { ok: false, reason: 'out-of-range' };
  }
  const srcParsed = parseBulletLine(lines[srcIdx]);
  if (!srcParsed) return { ok: false, reason: 'not-bullet' };
  const h2Match = lines[h2LineIdx].match(/^##\s+(.+)$/);
  if (!h2Match) return { ok: false, reason: 'not-h2' };
  const dropTag = shouldDropContextTag(lines, srcIdx, srcParsed, h2Match[1].trim());

  const srcBlock = extractBulletBlock(lines, srcIdx);
  const getIndentLevel = (ln) => {
    const raw = (ln.match(/^(\s*)/)?.[1] || '').replace(/\t/g, '  ');
    return Math.ceil(raw.length / 2);
  };
  const srcBaseLevel = getIndentLevel(srcBlock[0]);
  const movedBlock = srcBlock.map((ln, idx) => {
    const relLevel = Math.max(0, getIndentLevel(ln) - srcBaseLevel);
    const nextLevel = Math.min(3, relLevel);
    let outLine = `${'  '.repeat(nextLevel)}${ln.replace(/^\s*/, '')}`;
    if (idx === 0) {
      if (typeof targetContext === 'string') {
        outLine = setLineContextTag(outLine, targetContext);
      } else if (dropTag) {
        outLine = setLineContextTag(outLine, '');
      }
    }
    return outLine;
  });

  const next = lines.slice();
  let targetH2 = h2LineIdx;
  next.splice(srcIdx, srcBlock.length);
  if (srcIdx < targetH2) targetH2 -= srcBlock.length;

  if (srcIdx > 0 && srcIdx < next.length && next[srcIdx - 1].trim() === '' && next[srcIdx].trim() === '') {
    next.splice(srcIdx, 1);
    if (srcIdx < targetH2) targetH2 -= 1;
  }

  let endIdx = next.length;
  for (let j = targetH2 + 1; j < next.length; j++) {
    if (/^#{1,2}\s+/.test(next[j])) { endIdx = j; break; }
  }

  const nonBlank = [];
  for (let i = targetH2 + 1; i < endIdx; i++) {
    if (next[i].trim() !== '') nonBlank.push(i);
  }

  let newIndex = endIdx;
  if (nonBlank.length === 1 && /^\s*-\s*(?:\[[ xX~]\]\s*(?:•\s*)?|`?(?:–|○|\*)`?\s*)?$/.test(next[nonBlank[0]])) {
    newIndex = nonBlank[0];
    next.splice(nonBlank[0], 1, ...movedBlock);
  } else {
    let insertAt = endIdx;
    while (insertAt > targetH2 + 1 && next[insertAt - 1].trim() === '') insertAt--;
    const toInsert = [...movedBlock];
    if (insertAt === targetH2 + 1) toInsert.unshift('');
    if (insertAt < next.length && next[insertAt].trim() !== '') toInsert.push('');
    newIndex = insertAt + (insertAt === targetH2 + 1 ? 1 : 0);
    next.splice(insertAt, 0, ...toInsert);
  }

  const changed = next.length !== lines.length || next.some((ln, idx) => ln !== lines[idx]);
  return { ok: true, changed, lines: next, newIndex, blockLength: movedBlock.length };
}

// Maps a line index taken from the rendered screen onto the latest content, which may have shifted
// while an earlier save was still in flight. Returns -1 when the line is gone or ambiguous.
export function resolveLineIndex(lines, lineIndex, renderedContent) {
  if (!Array.isArray(lines) || !Number.isInteger(lineIndex) || lineIndex < 0) return -1;
  if (typeof renderedContent !== 'string') return lineIndex < lines.length ? lineIndex : -1;
  const rendered = renderedContent.split(/\r?\n/);
  if (lineIndex >= rendered.length) return -1;
  if (rendered.length === lines.length && rendered.every((ln, i) => ln === lines[i])) return lineIndex;
  const original = rendered[lineIndex];
  const found = lines.indexOf(original);
  if (found < 0 || lines.indexOf(original, found + 1) >= 0) return -1;
  return rendered.indexOf(original) === rendered.lastIndexOf(original) ? found : -1;
}

// Changes an item's @context. Only an explicit drop onto a context group (ensureTodoSection) may
// relocate the block; otherwise the tag is edited in place so sub-bullets stay under their parent.
export function changeBulletContext(lines, lineIndex, targetContext = '', { ensureTodoSection = false } = {}) {
  const parsed = parseBulletLine(lines[lineIndex] || '');
  if (!parsed) return { ok: false, reason: 'not-bullet' };
  if (ensureTodoSection) {
    const todoRange = findH2Range(lines, TODO_SECTION_RE);
    const inTodoSection = TODO_SECTION_RE.test(findEnclosingH2(lines, lineIndex) || '');
    if (todoRange && (!inTodoSection || parsed.indent.length > 0)) {
      return moveBulletBlockToSection(lines, lineIndex, todoRange.headingIdx, { targetContext });
    }
  }
  const next = lines.slice();
  next[lineIndex] = setLineContextTag(lines[lineIndex], targetContext);
  return { ok: true, changed: next[lineIndex] !== lines[lineIndex], lines: next };
}

// Text/kind edit within the same document. Reopening a finished item moves it out of ## 완료,
// exactly like tapping its bullet does.
export function applyInlineEdit(lines, lineIndex, { text = null, kind = null } = {}) {
  const parsed = parseBulletLine(lines[lineIndex] || '');
  if (!parsed) return null;
  const next = lines.slice();
  next[lineIndex] = formatBulletLine(parsed, text === null ? {} : { text });
  if (!kind) return next;
  if (kind === 'todo' || kind === 'priority') return setBulletStatusAndMove(next, lineIndex, kind) || next;
  next[lineIndex] = formatBulletLine(parseBulletLine(next[lineIndex]), { kind, priority: false });
  return next;
}

// Plans a migration of open tasks out of one document. Selected sub-tasks already travel inside their
// selected parent, so each line is copied once and every open line that left is marked in the source.
export function prepareMigration(lines, lineIndices, targetKind = 'migrated') {
  const isOpen = (b) => Boolean(b) && (b.kind === 'todo' || b.kind === 'priority');
  const next = lines.slice();
  const movedLines = [];
  let count = 0;
  let coveredEnd = 0;
  for (const idx of [...new Set(lineIndices)].sort((a, b) => a - b)) {
    const head = parseBulletLine(lines[idx] || '');
    if (!isOpen(head)) continue;
    count++;
    if (idx < coveredEnd) continue;
    const block = extractBulletBlock(lines, idx);
    coveredEnd = idx + block.length;
    block.forEach((ln, i) => {
      movedLines.push(i === 0
        ? formatBulletLine(head, { indent: '', text: head.text.trim() })
        : ln.slice(head.indent.length));
      const b = parseBulletLine(ln);
      if (isOpen(b) && b.text.trim()) next[idx + i] = formatBulletLine(b, { kind: targetKind });
    });
  }
  return { count, movedLines, lines: next };
}

export function prepareDailyReschedule({
  srcContent,
  lineIndex,
  editedText = null,
  editedKind = null,
  keepTrace = false
}) {
  const srcLines = String(srcContent || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= srcLines.length) return { ok: false, error: '이동할 항목을 찾을 수 없습니다.' };
  const parsed = parseBulletLine(srcLines[lineIndex]);
  if (!parsed) return { ok: false, error: '불렛 항목만 이동할 수 있습니다.' };

  const effectiveKind = editedKind || parsed.kind;
  const effectivePriority = editedKind ? (editedKind === 'priority') : parsed.priority;
  const effectiveParsed = { ...parsed, kind: effectiveKind, priority: effectivePriority };

  const block = extractBulletBlock(srcLines, lineIndex);
  const origIndentLen = (parsed.indent || '').length;
  const nextText = editedText !== null && editedText !== undefined ? String(editedText) : parsed.text;
  const movedHead = formatBulletLine(effectiveParsed, { indent: '', text: nextText });
  const movedBlock = block.map((ln, idx) => {
    if (idx === 0) return movedHead;
    if (origIndentLen > 0) {
      const stripRe = new RegExp(`^\\s{1,${origIndentLen}}`);
      return ln.replace(stripRe, '');
    }
    return ln;
  });

  let nextSrcLines;
  const isOpenTask = (kind) => kind === 'todo' || kind === 'priority';
  if (keepTrace && isOpenTask(parsed.kind) && isOpenTask(effectiveKind)) {
    const withText = srcLines.slice();
    // Open sub-tasks travel with the parent, so their originals become traces too (not duplicates)
    for (let i = lineIndex + 1; i < lineIndex + block.length; i++) {
      const child = parseBulletLine(withText[i]);
      if (child && isOpenTask(child.kind)) withText[i] = formatBulletLine(child, { kind: 'migrated' });
    }
    withText[lineIndex] = formatBulletLine(parsed, { text: nextText });
    nextSrcLines = setBulletStatusAndMove(withText, lineIndex, 'migrated') || withText;
  } else {
    nextSrcLines = removeBulletBlockFromLines(srcLines, lineIndex, block.length);
  }

  const section = getDailyTargetSectionForBullet(effectiveParsed);
  return {
    ok: true,
    originalLine: srcLines[lineIndex],
    blockLength: block.length,
    movedBlock,
    nextSrcContent: nextSrcLines.join('\n'),
    secRegex: section.secRegex,
    fallbackHeading: section.fallbackHeading
  };
}

// ============================================================
// Templates (New Daily Order + Monthly Future Pull + Index Link)
// ============================================================
export function newDailyTemplate(dateStr) {
  const ym = dateStr.slice(0, 7);
  const [y, m] = ym.split('-');
  return (
    `# ${dateStr} 데일리 로그\n\n` +
    `> ← [목차](../index.md) | [${y}년 ${Number(m)}월 월간 로그](../${ym}.md)\n\n` +
    `## 일정 · 핵심\n\n` +
    `- \`○\` \n\n` +
    `## 할 일\n\n` +
    `- [ ] \n\n` +
    `## 메모 · 회고\n\n` +
    `- \`–\` \n\n` +
    `## 완료\n`
  );
}

export function extractFutureItemsForMonth(futureContent, ym) {
  if (!futureContent || !/^\d{4}-\d{2}$/.test(ym)) return [];
  const [y, m] = ym.split('-');
  const headingRe = new RegExp(`^##\\s+${y}년\\s*0?${Number(m)}월(?:\\s|$)`);
  const lines = String(futureContent).split(/\r?\n/);
  const items = [];
  let inMonth = false;
  for (const ln of lines) {
    if (/^##\s+/.test(ln)) {
      inMonth = headingRe.test(ln.trim());
      continue;
    }
    if (!inMonth) continue;
    const t = ln.trim();
    if (!t || /^-\s*$/.test(t)) continue;
    if (/^-\s+/.test(t)) items.push(t);
  }
  return items;
}

export function newMonthlyTemplate(ym, futureContent = '', prevMonthlyContent = '') {
  const [y, m] = ym.split('-');
  const pulled = extractFutureItemsForMonth(futureContent, ym);
  const scheduleBlock = pulled.length ? pulled.join('\n') : '- `○` ';
  const habitLines = carryHabitsForNewMonth(prevMonthlyContent);
  return (
    `# ${y}년 ${Number(m)}월 월간 로그\n\n` +
    `> ← [목차](index.md) | [퓨처 로그](future.md)\n\n` +
    `## 이달의 원씽 (핵심 목표 1개)\n\n` +
    `- \`*\` \n\n` +
    `## 이달의 일정\n\n` +
    `${scheduleBlock}\n\n` +
    `## 이달의 할 일\n\n` +
    `- [ ] \n\n` +
    `## 이달의 습관\n\n` +
    `${habitLines.join('\n')}\n\n` +
    `## 월말 회고\n\n` +
    `- \`–\` \n`
  );
}

export function newQtTemplate(dateStr) {
  return (
    `# ${dateStr} 말씀 묵상 (QT)\n\n` +
    `> ← [목차](../index.md) | [QT 안내](./README.md)\n\n` +
    `## 오늘의 말씀\n\n> \n\n` +
    `## 묵상\n\n- \`–\` \n\n` +
    `## 적용 · 기도\n\n- \`–\` \n`
  );
}

export function newInboxTemplate(title, dateStr = todayStr(), body = '') {
  const bodyPart = body && body.trim() ? body.trim() : '- [ ] ';
  return `# ${title}\n\n- 작성일: ${dateStr}\n\n## 항목\n\n${bodyPart}\n`;
}

export function newCollectionTemplate(title, body = '') {
  const bodyPart = body && body.trim() ? body.trim() : '- [ ] ';
  return (
    `# ${title}\n\n` +
    `> ← [목차](../index.md) | [컬렉션 안내](./README.md)\n\n` +
    `## 항목\n\n` +
    `${bodyPart}\n\n` +
    `## 메모\n\n` +
    `- \`–\` \n`
  );
}

export function addCollectionLinkToIndex(indexContent, title, relFileName) {
  const href = `./collections/${relFileName}`;
  if (indexContent.includes(href) || indexContent.includes(`collections/${relFileName}`)) {
    return null;
  }
  const lines = String(indexContent).split(/\r?\n/);
  const linkLine = `  - [${title}](${href})`;
  let insertAt = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('./collections/')) insertAt = i + 1;
  }
  if (insertAt < 0) {
    for (let i = 0; i < lines.length; i++) {
      if (/^##\s+목차/.test(lines[i])) { insertAt = i + 2; break; }
    }
  }
  if (insertAt < 0) lines.push(linkLine);
  else lines.splice(insertAt, 0, linkLine);
  return lines.join('\n');
}

// ============================================================
// Incremental Per-File Metadata & Vault Aggregation
// ============================================================
export function computeFileMeta(relPath, content) {
  const name = baseName(relPath);
  const title = extractTitleFromContent(content, name);
  const lines = String(content || '').split(/\r?\n/);
  const isInbox = /^bujo\/inbox\/.+\.md$/i.test(relPath) && !/README\.md$/i.test(relPath);
  const isDaily = /^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(relPath);
  const isMonthly = /^bujo\/\d{4}-\d{2}\.md$/i.test(relPath);
  const isCollection = /^bujo\/collections\/.+\.md$/i.test(relPath) && !/README\.md$/i.test(relPath);

  let openCount = 0;
  const tasks = [];
  let inDone = false;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const hm = ln.match(/^##\s+(.+)$/);
    if (hm) {
      inDone = /^완료$/.test(hm[1].trim());
      continue;
    }
    if (inDone) continue;

    const b = parseBulletLine(ln);
    if (!b) continue;
    const rawText = b.text.trim();
    if (!rawText || rawText === '•') continue;

    // Inbox badge counts open checkboxes AND unprocessed plain bullets (excluding metadata like 작성일:)
    if (isInbox) {
      if (b.kind === 'todo' || b.kind === 'priority' || (b.kind === 'plain' && !/^작성일\s*:/.test(rawText))) {
        openCount++;
      }
    }

    if (b.kind !== 'todo' && b.kind !== 'priority') continue;
    if (!isInbox && !isDaily && !isMonthly && !isCollection) continue;

    const ctx = extractContextTag(rawText);
    if (isCollection && !ctx) continue;
    const cleanText = ctx ? stripContextTag(rawText) : rawText;
    if (!cleanText) continue;

    tasks.push({
      path: relPath,
      sourceGroup: isDaily ? 'daily' : (isInbox ? 'inbox' : (isMonthly ? 'monthly' : 'collections')),
      sourceName: name,
      sourceTitle: title,
      lineIndex: i,
      priority: b.kind === 'priority',
      text: rawText,
      cleanText,
      context: ctx,
      suggested: ctx ? '' : guessContextTag(cleanText, title)
    });
  }

  return { path: relPath, name, title, openCount, tasks };
}

export function buildVaultSummary(filesMap, metaMap, today = todayStr()) {
  const allPaths = Array.from(filesMap.keys()).filter(p => p.endsWith('.md'));

  const inbox = [];
  const daily = [];
  const qt = [];
  const monthly = [];
  const core = [];
  const collections = [];
  const weekly = [];

  for (const rel of allPaths) {
    const meta = metaMap.get(rel) || computeFileMeta(rel, filesMap.get(rel) || '');
    const entry = { path: rel, name: meta.name, title: meta.title, openCount: meta.openCount };
    if (/^bujo\/inbox\/.+\.md$/i.test(rel)) {
      if (/README\.md$/i.test(rel)) continue;
      inbox.push(entry);
    } else if (/^bujo\/daily\/.+\.md$/i.test(rel)) {
      daily.push(entry);
    } else if (/^bujo\/qt\/.+\.md$/i.test(rel)) {
      if (/README\.md$/i.test(rel)) continue;
      qt.push(entry);
    } else if (/^bujo\/collections\/.+\.md$/i.test(rel)) {
      if (/README\.md$/i.test(rel)) continue;
      collections.push(entry);
    } else if (/^bujo\/[^/]+\.md$/i.test(rel)) {
      if (/^\d{4}-\d{2}$/.test(meta.name)) monthly.push(entry);
      else core.push(entry);
    } else if (/^weekly\/.+\.md$/i.test(rel)) {
      weekly.push(entry);
    }
  }

  inbox.sort((a, b) => b.name.localeCompare(a.name));
  daily.sort((a, b) => b.name.localeCompare(a.name));
  qt.sort((a, b) => b.name.localeCompare(a.name));
  monthly.sort((a, b) => b.name.localeCompare(a.name));
  core.sort((a, b) => a.name.localeCompare(b.name));
  collections.sort((a, b) => a.name.localeCompare(b.name));
  weekly.sort((a, b) => b.name.localeCompare(a.name));

  // Aggregate contexts across inbox, recent 30 dailies, recent 3 monthlies, and tagged collections
  const counts = { '직장': 0, '집': 0, '외출': 0, '어디서나': 0, '미분류': 0, total: 0 };
  const priorityCounts = { '직장': 0, '집': 0, '외출': 0, '어디서나': 0, '미분류': 0, total: 0 };
  const contextTasks = [];
  const contextPaths = [
    ...inbox.map(x => x.path),
    ...daily.slice(0, 30).map(x => x.path),
    ...monthly.slice(0, 3).map(x => x.path),
    ...collections.map(x => x.path)
  ];
  for (const p of contextPaths) {
    const meta = metaMap.get(p);
    if (!meta) continue;
    for (const t of meta.tasks) {
      const bucket = t.context || '미분류';
      counts[bucket] = (counts[bucket] || 0) + 1;
      counts.total++;
      if (t.priority) {
        priorityCounts[bucket] = (priorityCounts[bucket] || 0) + 1;
        priorityCounts.total++;
      }
      contextTasks.push(t);
    }
  }

  // Pending migration tasks: open tasks from previous daily logs (< today, last 30 days)
  const migrationTasks = [];
  for (const d of daily.slice(0, 30)) {
    if (d.name >= today) continue;
    const meta = metaMap.get(d.path);
    if (!meta) continue;
    for (const t of meta.tasks) {
      migrationTasks.push(t);
    }
  }

  return {
    inbox,
    daily,
    qt,
    monthly,
    core,
    collections,
    weekly,
    contextCounts: counts,
    contextPriorityCounts: priorityCounts,
    contextTasks,
    migrationTasks
  };
}

// ============================================================
// Full-text & Metadata Search (for Mobile/Desktop Global Search)
// ============================================================
export function getDocCategory(relPath) {
  if (/^bujo\/daily\//.test(relPath)) return 'daily';
  if (/^bujo\/qt\//.test(relPath)) return 'qt';
  if (/^bujo\/collections\//.test(relPath)) return 'collections';
  if (/^bujo\/inbox\//.test(relPath)) return 'inbox';
  if (/^weekly\//.test(relPath)) return 'weekly';
  return 'core';
}

export function searchVault(filesMap, metaMap, query, filter = 'all') {
  const q = String(query || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const results = [];

  for (const [relPath, content] of filesMap.entries()) {
    if (!relPath.endsWith('.md')) continue;
    if (/README\.md$/i.test(relPath) && !q) continue;
    const cat = getDocCategory(relPath);
    if (filter !== 'all' && cat !== filter) continue;

    const meta = metaMap.get(relPath) || computeFileMeta(relPath, content);
    const titleLow = meta.title.toLowerCase();
    const pathLow = relPath.toLowerCase();

    if (!tokens.length) {
      results.push({ path: relPath, title: meta.title, category: cat, score: 1, snippet: '', lineIndex: -1 });
      continue;
    }

    const contentLow = String(content || '').toLowerCase();
    const allMatch = tokens.every(tok => titleLow.includes(tok) || pathLow.includes(tok) || contentLow.includes(tok));
    if (!allMatch) continue;

    let score = 10;
    if (tokens.every(tok => titleLow.includes(tok))) score += 50;
    if (titleLow.startsWith(tokens[0])) score += 20;

    let snippet = '';
    let lineIndex = -1;
    const lines = String(content || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].toLowerCase();
      if (tokens.some(tok => low.includes(tok))) {
        lineIndex = i;
        snippet = lines[i].trim().slice(0, 120);
        if (!/^#\s+/.test(snippet)) break;
      }
    }
    results.push({ path: relPath, title: meta.title, category: cat, score, snippet, lineIndex });
  }

  results.sort((a, b) => (b.score - a.score) || b.path.localeCompare(a.path));
  return results.slice(0, 60);
}
