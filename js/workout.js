// Pure, Node-testable Workout Sub-type Module for BuJo Habit Tracker.
// Supports multi-select workout codes (R=런닝, S=수영, Y=요가, H=등산),
// custom colors (persisted safely in localStorage), Sunday-start monthly calendar,
// and 12-month annual overview/heatmap rendering.

import { escapeAttr, escapeHtml } from './bujo-core.js';

export const WORKOUT_COLOR_STORAGE_KEY = 'bujo.workout.colors.v1';

export const WORKOUT_TYPES = [
  {
    code: 'R',
    name: '런닝',
    defaultColor: '#E05A47',
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="15.5" cy="4.5" r="1.75"/><path d="M5 17l3.5-3.5 2.5 2 3-4 2.5 2.5 3.5-1"/><path d="M9 10.5l3-2.5 3.5 1.5"/><path d="M11 15.5l-1 4.5"/></svg>'
  },
  {
    code: 'S',
    name: '수영',
    defaultColor: '#2B7FD9',
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="16.5" cy="7.5" r="1.75"/><path d="M6 12l4-3 3.5 2.5"/><path d="M3 16c1.5 0 1.5-1.2 3-1.2S7.5 16 9 16s1.5-1.2 3-1.2 1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2"/><path d="M3 19.5c1.5 0 1.5-1.2 3-1.2s1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2"/></svg>'
  },
  {
    code: 'Y',
    name: '요가',
    defaultColor: '#7B5CC4',
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5.5" r="1.75"/><path d="M7.5 12.5c1.5-1.8 3-2.5 4.5-2.5s3 .7 4.5 2.5"/><path d="M12 10v5"/><path d="M6 18.5c2-1.8 4-2.5 6-2.5s4 .7 6 2.5"/><path d="M8.5 18.5h7"/></svg>'
  },
  {
    code: 'H',
    name: '등산',
    defaultColor: '#2D8A56',
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19L10.5 6l5 8.5 2.5-4L21 19H3z"/><path d="M8.2 10l2.3 1.8 2-1.8"/></svg>'
  }
];

export const WORKOUT_CODES = WORKOUT_TYPES.map((w) => w.code);
export const WORKOUT_MAP = Object.fromEntries(WORKOUT_TYPES.map((w) => [w.code, w]));
export const WORKOUT_ORDER = Object.fromEntries(WORKOUT_CODES.map((c, i) => [c, i]));

export const DEFAULT_WORKOUT_COLORS = Object.freeze(
  Object.fromEntries(WORKOUT_TYPES.map((w) => [w.code, w.defaultColor]))
);

export const WORKOUT_SWATCH_PALETTE = [
  '#E05A47', '#D97B1E', '#2D8A56', '#1E7A7A',
  '#2B7FD9', '#7B5CC4', '#C45384', '#5A6270'
];

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

export function isWorkoutHabit(habit) {
  const name = String(habit?.name || '').trim();
  if (!name) return false;
  return /운동|workout|exercise/i.test(name);
}

export function isValidHexColor(hex) {
  return HEX_COLOR_RE.test(String(hex || '').trim());
}

export function normalizeWorkoutColors(input) {
  const out = { ...DEFAULT_WORKOUT_COLORS };
  if (!input || typeof input !== 'object') return out;
  for (const code of WORKOUT_CODES) {
    const raw = String(input[code] || '').trim();
    if (isValidHexColor(raw)) out[code] = raw.toUpperCase();
  }
  return out;
}

export function loadWorkoutColors() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_WORKOUT_COLORS };
    const raw = localStorage.getItem(WORKOUT_COLOR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORKOUT_COLORS };
    return normalizeWorkoutColors(JSON.parse(raw));
  } catch (err) {
    console.warn('[workout] failed to load colors:', err);
    return { ...DEFAULT_WORKOUT_COLORS };
  }
}

export function saveWorkoutColors(colors) {
  const normalized = normalizeWorkoutColors(colors);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WORKOUT_COLOR_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch (err) {
    console.warn('[workout] failed to save colors:', err);
  }
  return normalized;
}

export function resetWorkoutColors() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(WORKOUT_COLOR_STORAGE_KEY);
    }
  } catch (err) {
    console.warn('[workout] failed to reset colors:', err);
  }
  return { ...DEFAULT_WORKOUT_COLORS };
}

export function normalizeWorkoutCodes(codes) {
  const seen = new Set();
  for (const raw of codes || []) {
    const c = String(raw || '').trim().toUpperCase();
    if (WORKOUT_MAP[c]) seen.add(c);
  }
  return [...seen].sort((a, b) => WORKOUT_ORDER[a] - WORKOUT_ORDER[b]);
}

export function parseWorkoutCodes(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return [];
  const tokens = s.split(/[,+/|\s]+/).filter(Boolean);
  const found = [];
  for (const tok of tokens) {
    if (WORKOUT_MAP[tok]) {
      found.push(tok);
    } else if (/^[RSYH]+$/.test(tok)) {
      for (const ch of tok) found.push(ch);
    }
  }
  return normalizeWorkoutCodes(found);
}

export function formatWorkoutCodes(codes) {
  return normalizeWorkoutCodes(codes).join(',');
}

export function hexToRgba(hex, alpha = 0.14) {
  const clean = isValidHexColor(hex) ? String(hex).trim().slice(1) : '2D8A56';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function renderWorkoutSvg(code, color, size = 14) {
  const def = WORKOUT_MAP[String(code || '').toUpperCase()];
  if (!def) return '';
  const safeColor = isValidHexColor(color) ? color : def.defaultColor;
  const px = Math.max(10, Math.min(36, Number(size) || 14));
  const svg = def.svg.replace('<svg ', `<svg width="${px}" height="${px}" `);
  return `<span class="w-svg-ico" style="width:${px}px;height:${px}px;color:${escapeAttr(safeColor)};">${svg}</span>`;
}

export function getWorkoutMarkerBackground(codes, colors) {
  const norm = normalizeWorkoutCodes(codes);
  const cols = normalizeWorkoutColors(colors);
  if (norm.length === 0) return '';
  if (norm.length === 1) return cols[norm[0]];
  if (norm.length === 2) {
    return `linear-gradient(135deg, ${cols[norm[0]]} 50%, ${cols[norm[1]]} 50%)`;
  }
  const step = 100 / norm.length;
  const stops = norm.map((c, i) => `${cols[c]} ${i * step}% ${(i + 1) * step}%`);
  return `conic-gradient(${stops.join(', ')})`;
}

export function formatWorkoutDateKo(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(dateStr || '');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dow = new Date(y, mo - 1, d).getDay();
  return `${y}년 ${mo}월 ${d}일 (${WEEKDAYS_KO[dow]})`;
}

export function getWorkoutCounts(workoutsByDate, filterFn = null) {
  const counts = { R: 0, S: 0, Y: 0, H: 0 };
  let activeDays = 0;
  let genericDoneDays = 0;
  if (!workoutsByDate) return { counts, activeDays, genericDoneDays };

  const entries = workoutsByDate instanceof Map ? workoutsByDate.entries() : Object.entries(workoutsByDate);
  for (const [key, val] of entries) {
    if (filterFn && !filterFn(key)) continue;
    const codes = normalizeWorkoutCodes(val?.codes ?? val);
    const hasGeneric = Boolean(val?.done && codes.length === 0);
    if (codes.length > 0) {
      activeDays++;
      for (const c of codes) counts[c]++;
    } else if (hasGeneric) {
      activeDays++;
      genericDoneDays++;
    }
  }
  return { counts, activeDays, genericDoneDays };
}

export function renderWorkoutCalendarHtml({
  ym,
  habit,
  habitIndex = 0,
  colors,
  todayStrVal = '',
  filterCode = null,
  readonly = false
}) {
  const cols = normalizeWorkoutColors(colors);
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const firstDow = new Date(year, month - 1, 1).getDay(); // Sunday = 0
  const maxDay = new Date(year, month, 0).getDate();

  const counts = { R: 0, S: 0, Y: 0, H: 0 };
  let activeDays = 0;
  let genericDoneDays = 0;

  for (let d = 1; d <= maxDay; d++) {
    const det = normalizeWorkoutCodes(habit?.details?.get?.(d) || []);
    if (det.length > 0) {
      activeDays++;
      for (const c of det) counts[c]++;
    } else if (habit?.done?.has?.(d)) {
      activeDays++;
      genericDoneDays++;
    }
  }

  const summaryChips = WORKOUT_TYPES.map((w) => {
    const isAct = filterCode === w.code;
    const isDim = filterCode && !isAct;
    return (
      `<button type="button" class="w-sum-chip${isAct ? ' active' : ''}${isDim ? ' dimmed' : ''}" ` +
        `data-w-cal-filter="${w.code}" aria-pressed="${isAct ? 'true' : 'false'}" style="--w-chip-col:${escapeAttr(cols[w.code])}">` +
        `<span class="w-sum-dot" style="background:${escapeAttr(cols[w.code])}"></span>` +
        `<span>${escapeHtml(w.name)} ${counts[w.code]}</span>` +
      `</button>`
    );
  }).join('');

  let cellsHtml = '';
  for (let i = 0; i < firstDow; i++) {
    cellsHtml += `<div class="w-cal-cell blank" aria-hidden="true"></div>`;
  }

  for (let d = 1; d <= maxDay; d++) {
    const dow = (firstDow + d - 1) % 7;
    const dateKey = `${ym}-${String(d).padStart(2, '0')}`;
    const isToday = dateKey === todayStrVal;
    const isSun = dow === 0;
    const isSat = dow === 6;
    const isSkip = Boolean(habit?.skip?.has?.(d));
    const isDone = Boolean(habit?.done?.has?.(d));
    const rawCodes = normalizeWorkoutCodes(habit?.details?.get?.(d) || []);
    const visibleCodes = filterCode ? rawCodes.filter((c) => c === filterCode) : rawCodes;

    let innerHtml = '';
    if (visibleCodes.length > 0) {
      const icoSize = visibleCodes.length >= 3 ? 12 : (visibleCodes.length === 2 ? 13 : 15);
      innerHtml = visibleCodes.map((c) => (
        `<span class="w-cal-ico" style="background:${hexToRgba(cols[c], 0.14)}" title="${escapeAttr(WORKOUT_MAP[c].name)}">` +
          renderWorkoutSvg(c, cols[c], icoSize) +
        `</span>`
      )).join('');
    } else if (!filterCode && isDone) {
      innerHtml = `<span class="w-cal-generic" title="운동 완료 (세부 종목 미지정)">●</span>`;
    } else if (!filterCode && isSkip) {
      innerHtml = `<span class="w-cal-skip" title="면제">~</span>`;
    }

    const cls = [
      'w-cal-cell',
      isSun ? 'sun' : '',
      isSat ? 'sat' : '',
      isToday ? 'today' : '',
      isSkip && !rawCodes.length ? 'skip' : ''
    ].filter(Boolean).join(' ');

    const ariaDetail = rawCodes.length > 0
      ? rawCodes.map((c) => WORKOUT_MAP[c].name).join(', ')
      : (isDone ? '완료' : (isSkip ? '면제' : '기록 없음'));

    cellsHtml += (
      `<button type="button" class="${cls}" data-w-cal-day="${d}" data-w-cal-ym="${escapeAttr(ym)}" ` +
        `data-w-cal-idx="${habitIndex}" ${readonly ? 'disabled' : ''} aria-label="${month}월 ${d}일 운동 기록 (${escapeAttr(ariaDetail)})">` +
        `<span class="w-cal-num">${d}</span>` +
        `<span class="w-cal-icons count-${Math.min(visibleCodes.length, 4)}">${innerHtml}</span>` +
      `</button>`
    );
  }

  const totalCells = firstDow + maxDay;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let i = 0; i < trailing; i++) {
    cellsHtml += `<div class="w-cal-cell blank" aria-hidden="true"></div>`;
  }

  const metaNote = genericDoneDays > 0
    ? `총 ${activeDays}일 (세부 미지정 ${genericDoneDays}일 포함)`
    : `총 ${activeDays}일 운동`;

  return (
    `<div class="w-cal-wrap" id="workoutCalendarView">` +
      `<div class="w-cal-toolbar">` +
        `<div class="w-sum-row">${summaryChips}</div>` +
        `<div class="w-cal-toolbar-right">` +
          `<span class="w-cal-meta">${escapeHtml(metaNote)}</span>` +
          (!readonly ? `<button type="button" class="w-cal-color-btn" id="btnCalColorCfg" title="종목별 색상 설정">색상</button>` : '') +
        `</div>` +
      `</div>` +
      `<div class="w-cal-shell">` +
        `<div class="w-cal-weekdays">` +
          `<div class="w-cal-wd sun">일</div>` +
          `<div class="w-cal-wd">월</div>` +
          `<div class="w-cal-wd">화</div>` +
          `<div class="w-cal-wd">수</div>` +
          `<div class="w-cal-wd">목</div>` +
          `<div class="w-cal-wd">금</div>` +
          `<div class="w-cal-wd sat">토</div>` +
        `</div>` +
        `<div class="w-cal-grid">${cellsHtml}</div>` +
      `</div>` +
    `</div>`
  );
}

export function renderAnnualWorkoutHtml({
  year,
  workoutsByDate,
  availableMonths = [],
  colors,
  selectedDate = '',
  filterCode = null,
  readonly = false
}) {
  const cols = normalizeWorkoutColors(colors);
  const { counts, activeDays, genericDoneDays } = getWorkoutCounts(workoutsByDate);
  const availSet = new Set(availableMonths);

  const summaryChips = WORKOUT_TYPES.map((w) => {
    const isAct = filterCode === w.code;
    const isDim = filterCode && !isAct;
    return (
      `<button type="button" class="w-sum-chip${isAct ? ' active' : ''}${isDim ? ' dimmed' : ''}" ` +
        `data-w-yr-filter="${w.code}" aria-pressed="${isAct ? 'true' : 'false'}" style="--w-chip-col:${escapeAttr(cols[w.code])}">` +
        `<span class="w-sum-dot" style="background:${escapeAttr(cols[w.code])}"></span>` +
        `<span>${escapeHtml(w.name)} ${counts[w.code]}회</span>` +
      `</button>`
    );
  }).join('');

  // Selected date detail bar
  let detailHtml = `<span class="w-yr-detail-empty">날짜를 탭하면 해당 일자의 운동 기록을 확인·편집할 수 있습니다.</span>`;
  if (selectedDate) {
    const entry = workoutsByDate instanceof Map ? workoutsByDate.get(selectedDate) : workoutsByDate?.[selectedDate];
    const codes = normalizeWorkoutCodes(entry?.codes ?? entry);
    const isGeneric = Boolean(entry?.done && codes.length === 0);
    const isSkip = Boolean(entry?.skip && codes.length === 0 && !entry?.done);
    let badges = '';
    if (codes.length > 0) {
      badges = codes.map((c) => (
        `<span class="w-yr-badge" style="color:${escapeAttr(cols[c])};background:${hexToRgba(cols[c], 0.12)};border-color:${hexToRgba(cols[c], 0.34)}">` +
          renderWorkoutSvg(c, cols[c], 12) +
          `<span>${escapeHtml(WORKOUT_MAP[c].name)}</span>` +
        `</span>`
      )).join('');
    } else if (isGeneric) {
      badges = `<span class="w-yr-detail-empty">운동 완료 (세부 종목 미지정)</span>`;
    } else if (isSkip) {
      badges = `<span class="w-yr-detail-empty">면제(~)</span>`;
    } else {
      badges = `<span class="w-yr-detail-empty">기록 없음</span>`;
    }

    detailHtml = (
      `<div class="w-yr-detail-left">` +
        `<span class="w-yr-detail-date">${escapeHtml(formatWorkoutDateKo(selectedDate))}</span>` +
        badges +
      `</div>` +
      (!readonly
        ? `<button type="button" class="w-yr-edit-btn" data-w-yr-edit="${escapeAttr(selectedDate)}">편집</button>`
        : '')
    );
  }

  let monthsHtml = '';
  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${String(m).padStart(2, '0')}`;
    const hasFile = availSet.has(ym);
    const firstDow = new Date(year, m - 1, 1).getDay();
    const maxDay = new Date(year, m, 0).getDate();
    let monthCount = 0;
    let dotsHtml = '';

    for (let i = 0; i < firstDow; i++) {
      dotsHtml += `<span class="w-mini-dot blank" aria-hidden="true"></span>`;
    }

    for (let d = 1; d <= maxDay; d++) {
      const dateKey = `${ym}-${String(d).padStart(2, '0')}`;
      const entry = workoutsByDate instanceof Map ? workoutsByDate.get(dateKey) : workoutsByDate?.[dateKey];
      const codes = normalizeWorkoutCodes(entry?.codes ?? entry);
      const isGeneric = Boolean(entry?.done && codes.length === 0);
      const isSkip = Boolean(entry?.skip && codes.length === 0 && !entry?.done);
      const hasAny = codes.length > 0 || isGeneric;
      if (hasAny) monthCount++;

      const hasMatch = !filterCode || codes.includes(filterCode);
      const isDim = Boolean(filterCode && hasAny && !hasMatch);
      const isSel = dateKey === selectedDate;

      let bgStyle = '';
      if (codes.length > 0) {
        const displayCodes = filterCode && hasMatch ? [filterCode] : codes;
        bgStyle = `background:${getWorkoutMarkerBackground(displayCodes, cols)};`;
      } else if (isGeneric) {
        bgStyle = `background:var(--bw-green);`;
      } else if (isSkip) {
        bgStyle = `background:var(--bw-amber-bd);`;
      }

      const cls = [
        'w-mini-dot',
        hasAny ? 'has-workout' : '',
        isSel ? 'selected' : '',
        isDim ? 'dimmed' : ''
      ].filter(Boolean).join(' ');

      const label = codes.length > 0
        ? `${m}/${d} · ${codes.map((c) => WORKOUT_MAP[c].name).join(', ')}`
        : (isGeneric ? `${m}/${d} · 운동 완료` : (isSkip ? `${m}/${d} · 면제` : `${m}/${d} · 기록 없음`));

      dotsHtml += (
        `<button type="button" class="${cls}" data-w-yr-day="${escapeAttr(dateKey)}" ` +
          `style="${bgStyle}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"></button>`
      );
    }

    monthsHtml += (
      `<div class="w-mini-month${hasFile ? '' : ' no-file'}">` +
        `<div class="w-mini-head">` +
          `<button type="button" class="w-mini-title-btn" data-w-yr-open-ym="${escapeAttr(ym)}" ${hasFile ? '' : 'disabled'}>${m}월</button>` +
          `<span class="w-mini-cnt">${hasFile ? `${monthCount}일` : '기록 없음'}</span>` +
        `</div>` +
        `<div class="w-mini-wd-row">` +
          `<span class="w-mini-wd sun">일</span><span class="w-mini-wd">월</span><span class="w-mini-wd">화</span>` +
          `<span class="w-mini-wd">수</span><span class="w-mini-wd">목</span><span class="w-mini-wd">금</span><span class="w-mini-wd">토</span>` +
        `</div>` +
        `<div class="w-mini-days">${dotsHtml}</div>` +
      `</div>`
    );
  }

  const totalLabel = genericDoneDays > 0
    ? `${activeDays}일 (세부 미지정 ${genericDoneDays}일)`
    : `${activeDays}일 기록`;

  return (
    `<section class="w-annual-wrap" id="annualWorkoutView" aria-label="${year}년 연간 운동">` +
      `<div class="w-annual-head">` +
        `<div class="w-annual-title-row">` +
          `<h1 class="w-annual-h1">${year}년 연간 운동</h1>` +
          `<span class="w-annual-badge">${escapeHtml(totalLabel)}</span>` +
        `</div>` +
        `<div class="w-annual-nav">` +
          `<button type="button" class="w-yr-nav-btn" data-w-yr-shift="-1" aria-label="이전 연도">◀ ${year - 1}</button>` +
          `<button type="button" class="w-yr-nav-btn" data-w-yr-shift="1" aria-label="다음 연도">${year + 1} ▶</button>` +
          `<button type="button" class="w-yr-nav-btn" id="btnAnnualColorCfg">색상 설정</button>` +
        `</div>` +
      `</div>` +
      `<div class="w-sum-row w-annual-sums">${summaryChips}</div>` +
      `<div class="w-yr-detail-bar" id="annualDetailBar">${detailHtml}</div>` +
      `<div class="w-yr-grid">${monthsHtml}</div>` +
    `</section>`
  );
}
