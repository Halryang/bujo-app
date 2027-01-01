// Date Jump: daily/monthly title with ‹ › arrows and a calendar popover for moving between logs.

import { escapeAttr, isValidDateStr } from './bujo-core.js';
import { buildMonthWeeks } from './habits.js';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const pad2 = (n) => String(n).padStart(2, '0');

const MODES = {
  daily: {
    pathRe: /^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i,
    isValid: isValidDateStr,
    todayLabel: '오늘',
    toPage: (key) => key.slice(0, 7),
    shiftPage: shiftYm,
    pageLabel: formatYm,
    keyLabel: formatDay,
    gridHtml: dayGridHtml
  },
  monthly: {
    pathRe: /^bujo\/(\d{4}-\d{2})\.md$/i,
    isValid: (key) => YM_RE.test(key),
    todayLabel: '이번 달',
    toPage: (key) => key.slice(0, 4),
    shiftPage: (year, delta) => String(Number(year) + delta).padStart(4, '0'),
    pageLabel: (year) => `${year}년`,
    keyLabel: formatYm,
    gridHtml: monthGridHtml
  }
};

export function shiftYm(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${pad2((idx % 12) + 1)}`;
}

function formatYm(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${y}년 ${m}월`;
}

function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()];
}

function formatDay(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${m}월 ${d}일(${weekdayOf(dateStr)})`;
}

// Sorted dates (daily) or months (monthly) that already have a log file
export function listLogKeys(paths, mode) {
  const { pathRe, isValid } = MODES[mode];
  const keys = [];
  for (const p of paths) {
    const key = String(p).match(pathRe)?.[1];
    if (key && isValid(key)) keys.push(key);
  }
  return keys.sort();
}

// Nearest existing log before/after `current`, skipping gaps
export function findAdjacentKeys(sortedKeys, current) {
  return {
    prev: sortedKeys.filter((k) => k < current).pop() || '',
    next: sortedKeys.find((k) => k > current) || ''
  };
}

function cellHtml(key, text, fullLabel, { current, today, existing }, extraCls = '') {
  const has = existing.has(key);
  const cls = ['dj-cell', extraCls, has ? 'has-log' : '', key === current ? 'is-current' : '', key === today ? 'is-today' : '']
    .filter(Boolean).join(' ');
  return `<button type="button" class="${cls}" data-dj-key="${key}"${key === current ? ' aria-current="true"' : ''}` +
    ` aria-label="${fullLabel} ${has ? '기록 있음' : '기록 없음'}">${text}</button>`;
}

function dayGridHtml(ym, ctx) {
  const head = WEEKDAYS.map((w, i) => `<span class="dj-dow${i === 0 ? ' is-sun' : ''}">${w}</span>`).join('');
  const cells = buildMonthWeeks(ym).flatMap((week) => week.days).map((d, i) => {
    if (d === null) return '<span></span>';
    const key = `${ym}-${pad2(d)}`;
    return cellHtml(key, d, formatDay(key), ctx, i % 7 === 0 ? 'is-sun' : '');
  }).join('');
  return `<div class="dj-grid dj-days">${head}${cells}</div>`;
}

function monthGridHtml(year, ctx) {
  const cells = Array.from({ length: 12 }, (_, i) => {
    const key = `${year}-${pad2(i + 1)}`;
    return cellHtml(key, `${i + 1}월`, formatYm(key), ctx);
  }).join('');
  return `<div class="dj-grid dj-months">${cells}</div>`;
}

// `pending`: an empty date/month the user picked and has yet to confirm creating
export function buildDateJumpPopHtml({ mode, page, current, today, existing, pending = '' }) {
  const m = MODES[mode];
  const unit = mode === 'daily' ? '달' : '해';
  const foot = pending
    ? `<div class="dj-foot dj-confirm"><span role="status">${m.keyLabel(pending)} 기록이 없어요</span>` +
        `<button type="button" class="dj-btn" data-dj-cancel="1">취소</button>` +
        `<button type="button" class="dj-btn primary" data-dj-create="${pending}">만들기</button></div>`
    : `<div class="dj-foot"><button type="button" class="dj-btn" data-dj-key="${today}">${m.todayLabel}</button>` +
        `<span class="dj-legend">기록 있음</span></div>`;
  return (
    `<div class="dj-head">` +
      `<button type="button" class="dj-arrow" data-dj-page="-1" aria-label="이전 ${unit}">‹</button>` +
      `<strong aria-live="polite">${m.pageLabel(page)}</strong>` +
      `<button type="button" class="dj-arrow" data-dj-page="1" aria-label="다음 ${unit}">›</button>` +
    `</div>` +
    m.gridHtml(page, { current, today, existing }) +
    foot
  );
}

// `titleHtml` is already-rendered inline HTML of the document's own H1
export function buildDateJumpHeaderHtml({ mode, current, titleHtml, paths }) {
  const m = MODES[mode];
  const { prev, next } = findAdjacentKeys(listLogKeys(paths, mode), current);
  const arrow = (key, glyph, word) =>
    `<button type="button" class="dj-arrow" data-dj-open="${escapeAttr(key)}"${key ? '' : ' disabled'}` +
    ` aria-label="${word} 기록" title="${key ? m.keyLabel(key) : `${word} 기록 없음`}">${glyph}</button>`;
  const weekday = mode === 'daily' ? ` <span class="dj-wk">(${weekdayOf(current)})</span>` : '';
  return (
    `<div class="date-jump" data-dj-mode="${mode}" data-dj-current="${current}">` +
      arrow(prev, '‹', '이전') +
      `<h1 class="h1"><button type="button" class="dj-title" data-dj-toggle="1" aria-haspopup="dialog" title="달력에서 이동">` +
        `<span>${titleHtml}${weekday}</span><span class="dj-caret" aria-hidden="true">▾</span></button></h1>` +
      arrow(next, '›', '다음') +
      `<div class="dj-pop" role="dialog" aria-label="${mode === 'daily' ? '날짜' : '월'} 이동"></div>` +
    `</div>`
  );
}

export function bindDateJump(root, { getPaths, getToday, openLog, createLog, closeOtherPopovers, clampPopover }) {
  const wrap = root.querySelector('.date-jump');
  if (!wrap) return;
  const pop = wrap.querySelector('.dj-pop');
  const mode = wrap.dataset.djMode;
  const current = wrap.dataset.djCurrent;
  const m = MODES[mode];
  let page = m.toPage(current);
  let pending = '';
  let busy = false;

  const render = () => {
    const today = mode === 'daily' ? getToday() : getToday().slice(0, 7);
    pop.innerHTML = buildDateJumpPopHtml({
      mode, page, current, today, pending, existing: new Set(listLogKeys(getPaths(), mode))
    });
  };
  const close = () => wrap.classList.remove('open');

  const run = async (action) => {
    if (busy) return;
    busy = true;
    try { await action(); } finally { busy = false; }
  };

  wrap.addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const d = btn.dataset;

    if (d.djToggle) {
      const willOpen = !wrap.classList.contains('open');
      closeOtherPopovers();
      close();
      if (!willOpen) return;
      page = m.toPage(current);
      pending = '';
      render();
      wrap.classList.add('open');
      clampPopover(pop);
    } else if (d.djOpen) {
      void run(() => openLog(mode, d.djOpen));
    } else if (d.djPage) {
      page = m.shiftPage(page, Number(d.djPage));
      pending = '';
      render();
      pop.querySelector(`[data-dj-page="${d.djPage}"]`)?.focus();
    } else if (d.djCancel) {
      const key = pending;
      pending = '';
      render();
      pop.querySelector(`.dj-cell[data-dj-key="${key}"]`)?.focus();
    } else if (d.djCreate) {
      btn.disabled = true;
      void run(async () => {
        if (await createLog(mode, d.djCreate)) close();
        else render();
      });
    } else if (d.djKey) {
      if (d.djKey === current) {
        close();
      } else if (listLogKeys(getPaths(), mode).includes(d.djKey)) {
        close();
        void run(() => openLog(mode, d.djKey));
      } else {
        pending = d.djKey;
        page = m.toPage(pending);
        render();
        pop.querySelector('[data-dj-create]')?.focus();
      }
    }
  });
}
