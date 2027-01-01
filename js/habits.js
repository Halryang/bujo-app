// Pure, Node-testable Habit Tracker module (Approach A: stored inside bujo/YYYY-MM.md under "## 이달의 습관").
// Zero DOM / window globals; all user-supplied text is escaped before HTML output.

import { escapeAttr, escapeHtml, findH2Range } from './bujo-core.js';
import {
  WORKOUT_MAP, formatWorkoutCodes, getWorkoutMarkerBackground, hexToRgba,
  isWorkoutHabit, normalizeWorkoutCodes, normalizeWorkoutColors,
  parseWorkoutCodes, renderWorkoutCalendarHtml, renderWorkoutSvg
} from './workout.js';

export const HABIT_EMOJI_PRESETS = ['🙏', '📖', '💪', '📚', '✍️', '🏃', '💧', '🧘', '💊', '🎯'];

export const DEFAULT_HABITS = [
  { id: 'h-qt', emoji: '🙏', name: 'QT', rule: 'daily', weeklyTarget: null, auto: 'qt', done: new Set(), skip: new Set() },
  { id: 'h-bible', emoji: '📖', name: '통독', rule: 'mon-sat', weeklyTarget: null, auto: null, done: new Set(), skip: new Set() },
  { id: 'h-workout', emoji: '💪', name: '운동', rule: 'weekly', weeklyTarget: 3, auto: null, done: new Set(), skip: new Set() },
  { id: 'h-reading', emoji: '📚', name: '독서', rule: 'weekly', weeklyTarget: 3, auto: null, done: new Set(), skip: new Set() },
  { id: 'h-pm', emoji: '✍️', name: 'PM 회고', rule: 'daily', weeklyTarget: null, auto: 'pm', done: new Set(), skip: new Set() }
];

const DOW_LABELS = ['일', '월', '화', '수', '목', '금', '토'];
const HABIT_HEADING_RE = /^이달의\s*습관$/;
const HABIT_LINE_RE = /^(\s*)-\s*\[habit\]\s+(.*)$/i;
const OLD_HABIT_PLACEHOLDER_RE = /^\s*-\s*`?–`?\s*QT\s*·\s*운동\s*·\s*독서\s*·\s*PM\s*회고\s*$/;

// ============================================================
// Calendar Helpers (any YYYY-MM)
// ============================================================
export function daysInMonth(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return 31;
  return new Date(Number(m[1]), Number(m[2]), 0).getDate();
}

export function getDow(ym, day) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, day).getDay();
}

export function isRestDay(habit, ym, day) {
  if (!habit) return false;
  const dow = getDow(ym, day);
  if (habit.rule === 'mon-sat') return dow === 0;
  if (habit.rule === 'mon-fri') return dow === 0 || dow === 6;
  return false;
}

export function buildMonthWeeks(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  const monthNum = m ? Number(m[2]) : 1;
  const total = daysInMonth(ym);
  const weeks = [];
  let cur = [null, null, null, null, null, null, null];

  for (let d = 1; d <= total; d++) {
    const sunIdx = getDow(ym, d); // Sun=0 .. Sat=6
    if (d > 1 && sunIdx === 0) {
      weeks.push(cur);
      cur = [null, null, null, null, null, null, null];
    }
    cur[sunIdx] = d;
  }
  if (cur.some((x) => x !== null)) weeks.push(cur);

  // Label: if first week is partial (starts after Sunday), call it "첫 주"; otherwise numbered 1주차..
  let fullWeekNum = 0;
  return weeks.map((days, idx) => {
    const valid = days.filter((x) => x !== null);
    const first = valid[0];
    const last = valid[valid.length - 1];
    const range = first === last ? `${monthNum}/${first}` : `${monthNum}/${first}~${monthNum}/${last}`;
    let prefix;
    if (idx === 0 && days[0] === null) {
      prefix = `${monthNum}월 첫 주`;
    } else {
      fullWeekNum++;
      prefix = `${monthNum}월 ${fullWeekNum}주차`;
    }
    return { label: `${prefix} (${range})`, days };
  });
}

export function getWeekIndexForDay(weeks, day) {
  const idx = weeks.findIndex((w) => w.days.includes(day));
  return idx >= 0 ? idx : 0;
}

// ============================================================
// Emoji, Rule & Markdown Parsing / Formatting
// ============================================================
function sanitizeField(s) {
  return String(s || '').replace(/[\r\n|]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export function splitLeadingEmoji(rawTitle) {
  const s = String(rawTitle || '').trim();
  if (!s) return { emoji: '•', name: '' };

  let firstGrapheme = '';
  let rest = '';
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('ko', { granularity: 'grapheme' });
    const iter = seg.segment(s)[Symbol.iterator]();
    const first = iter.next();
    if (!first.done) {
      firstGrapheme = first.value.segment;
      rest = s.slice(firstGrapheme.length);
    }
  } else {
    const m = s.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*(.*)$/u);
    if (m) {
      firstGrapheme = m[1];
      rest = m[2];
    }
  }

  const isPictograph = firstGrapheme && /\p{Extended_Pictographic}/u.test(firstGrapheme);
  if (isPictograph) {
    const name = rest.trim();
    return { emoji: firstGrapheme, name: name || firstGrapheme };
  }

  // Fallback for text-only titles (no leading emoji)
  const fallback = s.slice(0, Math.min(2, s.length));
  return { emoji: fallback, name: s };
}

export function formatRuleLabel(rule, weeklyTarget) {
  switch (rule) {
    case 'mon-sat': return '월~토';
    case 'mon-fri': return '월~금';
    case 'weekly': return `주${Math.min(6, Math.max(1, Number(weeklyTarget) || 3))}회`;
    default: return '매일';
  }
}

export function parseHabitRule(raw) {
  const t = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!t || t === '매일' || t === 'daily') return { rule: 'daily', weeklyTarget: null };
  if (t === '월~토' || t === '월-토' || t === 'mon-sat' || t === 'monsat') return { rule: 'mon-sat', weeklyTarget: null };
  if (t === '월~금' || t === '월-금' || t === '평일' || t === 'mon-fri' || t === 'monfri') return { rule: 'mon-fri', weeklyTarget: null };
  const wk = t.match(/^주([1-6])회$/) || t.match(/^([1-6])\/w(?:eek)?$/);
  if (wk) return { rule: 'weekly', weeklyTarget: Number(wk[1]) };
  return { rule: 'daily', weeklyTarget: null };
}

export function parseHabitDays(rawDays, maxDay = 31) {
  const done = new Set();
  const skip = new Set();
  const details = new Map();
  const cap = Math.max(1, Math.min(31, Number(maxDay) || 31));
  const s = String(rawDays || '').trim();
  if (!s) return { done, skip, details };

  let lastDetailDay = null;
  for (const part of s.split(',')) {
    let tok = part.trim();
    if (!tok) continue;

    // Attach bare comma-separated subtype tokens (e.g. "1:R,Y" -> "1:R", "Y") to previous detail day
    if (/^[RSYH]+$/i.test(tok) && lastDetailDay !== null) {
      const existing = details.get(lastDetailDay) || [];
      const merged = normalizeWorkoutCodes([...existing, ...parseWorkoutCodes(tok)]);
      if (merged.length > 0) details.set(lastDetailDay, merged);
      continue;
    }

    let isSkip = false;
    if (tok.startsWith('~')) {
      isSkip = true;
      tok = tok.slice(1).trim();
    }
    const detailMatch = tok.match(/^(\d{1,2})\s*:\s*([RSYH+/\s|]+)$/i);
    if (detailMatch && !isSkip) {
      const d = Number(detailMatch[1]);
      if (d < 1 || d > cap) { lastDetailDay = null; continue; }
      skip.delete(d);
      done.add(d);
      const codes = parseWorkoutCodes(detailMatch[2]);
      if (codes.length > 0) details.set(d, codes);
      lastDetailDay = d;
      continue;
    }
    const rangeMatch = tok.match(/^(\d{1,2})\s*[-~]\s*(\d{1,2})$/);
    if (rangeMatch) {
      let a = Number(rangeMatch[1]);
      let b = Number(rangeMatch[2]);
      if (a > b) [a, b] = [b, a];
      for (let d = a; d <= b; d++) {
        if (d < 1 || d > cap) continue;
        if (isSkip) { done.delete(d); details.delete(d); skip.add(d); }
        else { skip.delete(d); done.add(d); }
      }
      lastDetailDay = null;
      continue;
    }
    const numMatch = tok.match(/^(\d{1,2})$/);
    if (numMatch) {
      const d = Number(numMatch[1]);
      if (d < 1 || d > cap) { lastDetailDay = null; continue; }
      if (isSkip) { done.delete(d); details.delete(d); skip.add(d); }
      else { skip.delete(d); done.add(d); }
      lastDetailDay = null;
      continue;
    }
    lastDetailDay = null;
  }
  return { done, skip, details };
}

export function cloneHabitDefs(list) {
  return (list || []).map((h, idx) => ({
    id: h.id || `h-${idx}`,
    emoji: h.emoji || '•',
    name: h.name || '',
    rule: h.rule || 'daily',
    weeklyTarget: h.rule === 'weekly' ? (Number(h.weeklyTarget) || 3) : null,
    auto: h.auto || null,
    done: new Set(),
    skip: new Set(),
    details: new Map()
  }));
}

export function parseHabitLine(line, maxDay = 31, idx = 0) {
  const m = String(line || '').match(HABIT_LINE_RE);
  if (!m) return null;
  const parts = m[2].split('|').map((p) => p.trim());
  const rawTitle = parts[0] || '';
  if (!rawTitle) return null;

  const { emoji, name } = splitLeadingEmoji(rawTitle);
  const { rule, weeklyTarget } = parseHabitRule(parts[1] || '매일');

  let auto = null;
  let daysStr = '';
  for (let i = 2; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const am = p.match(/^auto\s*:\s*(qt|pm)$/i);
    if (am) {
      auto = am[1].toLowerCase();
    } else if (!daysStr) {
      daysStr = p;
    } else {
      daysStr += ', ' + p;
    }
  }

  const { done, skip, details } = parseHabitDays(daysStr, maxDay);
  return {
    id: `h-${idx}`,
    emoji: sanitizeField(emoji) || '•',
    name: sanitizeField(name) || sanitizeField(rawTitle),
    rule,
    weeklyTarget,
    auto,
    done,
    skip,
    details
  };
}

export function formatHabitLine(habit) {
  const rawName = sanitizeField(habit?.name);
  const rawEmoji = sanitizeField(habit?.emoji);
  // Avoid duplicating leading emoji if name already begins with it or fallback matches name
  const hasRealEmoji = rawEmoji && /\p{Extended_Pictographic}/u.test(rawEmoji);
  const titlePart = hasRealEmoji && !rawName.startsWith(rawEmoji)
    ? `${rawEmoji} ${rawName}`
    : rawName;
  const ruleLabel = formatRuleLabel(habit?.rule, habit?.weeklyTarget);

  const dayTokens = [];
  for (let d = 1; d <= 31; d++) {
    if (habit?.done?.has(d)) {
      const codes = habit?.details?.get?.(d);
      const codeStr = codes && codes.length ? formatWorkoutCodes(codes) : '';
      dayTokens.push(codeStr ? `${d}:${codeStr}` : String(d));
    } else if (habit?.skip?.has(d)) {
      dayTokens.push(`~${d}`);
    }
  }

  const segs = [titlePart, ruleLabel];
  if (habit?.auto === 'qt' || habit?.auto === 'pm') segs.push(`auto:${habit.auto}`);
  segs.push(dayTokens.join(', '));
  return `- [habit] ${segs.join(' | ')}`;
}

export function parseHabitsFromMonthly(content, ym) {
  const lines = String(content || '').split(/\r?\n/);
  const range = findH2Range(lines, HABIT_HEADING_RE);
  if (!range) return [];
  const maxDay = ym ? daysInMonth(ym) : 31;
  const habits = [];
  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    const h = parseHabitLine(lines[i], maxDay, habits.length);
    if (h) habits.push(h);
  }
  return habits;
}

export function hasHabitSection(content) {
  const lines = String(content || '').split(/\r?\n/);
  return Boolean(findH2Range(lines, HABIT_HEADING_RE));
}

export function upsertHabitsInMonthly(content, habits) {
  const lines = String(content || '').split(/\r?\n/);
  const formatted = (habits || []).map((h) => formatHabitLine(h));
  const range = findH2Range(lines, HABIT_HEADING_RE);

  if (!range) {
    const reviewRange = findH2Range(lines, /^월말\s*회고$/);
    const block = ['## 이달의 습관', '', ...formatted, ''];
    if (reviewRange) {
      let at = reviewRange.headingIdx;
      while (at > 0 && lines[at - 1].trim() === '') at--;
      if (at > 0) block.unshift('');
      lines.splice(at, reviewRange.headingIdx - at, ...block);
    } else {
      while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
      if (lines.length) lines.push('');
      lines.push('## 이달의 습관', '', ...formatted);
    }
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  // Keep non-habit note lines in the section, dropping old placeholder & old [habit] lines
  const extras = [];
  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    const ln = lines[i];
    if (!ln.trim()) continue;
    if (HABIT_LINE_RE.test(ln)) continue;
    if (OLD_HABIT_PLACEHOLDER_RE.test(ln)) continue;
    extras.push(ln);
  }

  const sectionBody = [''];
  sectionBody.push(...formatted);
  if (extras.length) {
    if (formatted.length) sectionBody.push('');
    sectionBody.push(...extras);
  }
  if (range.endIdx < lines.length) sectionBody.push('');

  lines.splice(range.headingIdx + 1, range.endIdx - (range.headingIdx + 1), ...sectionBody);
  return lines.join('\n').replace(/\n+$/, '\n');
}

export function carryHabitsForNewMonth(prevMonthlyContent) {
  const carried = prevMonthlyContent ? parseHabitsFromMonthly(prevMonthlyContent) : [];
  if (carried.length > 0) {
    return carried.map((h) => formatHabitLine({ ...h, done: new Set(), skip: new Set(), details: new Map() }));
  }
  return DEFAULT_HABITS.map((h) => formatHabitLine({ ...h, done: new Set(), skip: new Set(), details: new Map() }));
}

// Extract planned event days from "## 이달의 일정" (e.g. "(1/21~1/28)" or "(1/15)")
export function extractScheduledEventDays(monthlyContent, monthNum) {
  const map = new Map();
  const lines = String(monthlyContent || '').split(/\r?\n/);
  const range = findH2Range(lines, /^이달의\s*일정$/);
  if (!range) return map;
  const targetM = Number(monthNum);
  const maxDay = 31;

  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    const ln = lines[i].trim();
    if (!/^-\s+/.test(ln)) continue;
    const cleanLabel = ln.replace(/^-\s+`?○`?\s*/, '').trim();
    if (!cleanLabel) continue;

    // Range like (1/21~1/28) or (1/21-28)
    const rangeRe = /\((\d{1,2})\/(\d{1,2})\s*[~-]\s*(?:(\d{1,2})\/)?(\d{1,2})\)/g;
    let m;
    let matched = false;
    while ((m = rangeRe.exec(cleanLabel))) {
      matched = true;
      const m1 = Number(m[1]);
      const d1 = Number(m[2]);
      const m2 = m[3] ? Number(m[3]) : m1;
      const d2 = Number(m[4]);
      if (m1 === targetM && m2 === targetM) {
        for (let d = Math.max(1, d1); d <= Math.min(maxDay, d2); d++) map.set(d, cleanLabel);
      } else if (m1 === targetM) {
        for (let d = Math.max(1, d1); d <= maxDay; d++) map.set(d, cleanLabel);
      } else if (m2 === targetM) {
        for (let d = 1; d <= Math.min(maxDay, d2); d++) map.set(d, cleanLabel);
      }
    }
    if (matched) continue;

    const singleRe = /\((\d{1,2})\/(\d{1,2})\)/g;
    while ((m = singleRe.exec(cleanLabel))) {
      if (Number(m[1]) === targetM) {
        const d = Number(m[2]);
        if (d >= 1 && d <= maxDay) map.set(d, cleanLabel);
      }
    }
  }
  return map;
}

// ============================================================
// Semi-Auto Completion Detection (Zero False Positives on Templates!)
// ============================================================
function hasMeaningfulText(s) {
  const cleaned = String(s || '')
    .replace(/[`*_~[\]<>]/g, '')
    .replace(/^[•○–—-]\s*/, '')
    .replace(/\s+/g, '');
  return cleaned.length >= 2;
}

export function detectQtCompleted(qtContent) {
  if (!qtContent) return false;
  const lines = String(qtContent).split(/\r?\n/);
  const secRe = /^(?:나의\s*기록|묵상|적용|기도)/;
  let inTarget = false;

  for (const raw of lines) {
    const hm = raw.match(/^##\s+(.+)$/);
    if (hm) {
      inTarget = secRe.test(hm[1].trim());
      continue;
    }
    if (!inTarget) continue;
    const t = raw.trim();
    if (!t || /^>/.test(t)) continue;

    // Strip known blank template prompt labels before checking text length
    const stripped = t
      .replace(/^-\s*\*\*깨달은\s*점\s*:?\*\*\s*:?\s*/, '')
      .replace(/^-\s*\*\*오늘의\s*한\s*가지\s*적용\s*:?\*\*\s*:?\s*/, '')
      .replace(/^-\s*\*\*기도\s*제목\s*:?\*\*\s*:?\s*/, '')
      .replace(/^-\s*\*\*(?:적용|기도|메모|묵상)\s*:?\*\*\s*:?\s*/, '')
      .replace(/^-\s*\[[ xX~]\]\s*/, '')
      .replace(/^-\s*`?–`?\s*/, '')
      .replace(/^-\s*/, '')
      .trim();
    if (hasMeaningfulText(stripped)) return true;
  }
  return false;
}

export function detectPmReflectionCompleted(dailyContent) {
  if (!dailyContent) return false;
  const lines = String(dailyContent).split(/\r?\n/);
  const range = findH2Range(lines, /^메모(?:\s*·\s*회고)?$/);
  if (!range) return false;

  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    const stripped = t
      .replace(/^-\s*\[[ xX~]\]\s*/, '')
      .replace(/^-\s*`?(?:–|○|\*)`?\s*/, '')
      .replace(/^-\s*/, '')
      .trim();
    if (hasMeaningfulText(stripped)) return true;
  }
  return false;
}

// ============================================================
// Statistics (Streak Protection + Flexible Weekly Targets)
// ============================================================
export function getHabitCellState(habit, ym, day) {
  if (isRestDay(habit, ym, day)) return 'rest';
  if (habit.done.has(day)) return 'done';
  if (habit.skip.has(day)) return 'skip';
  return 'empty';
}

export function computeHabitStats(habit, ym, refDay, weekObj) {
  const totalDays = daysInMonth(ym);
  const clampedRef = Math.min(totalDays, Math.max(0, Number(refDay) || 0));
  const weeks = buildMonthWeeks(ym);
  const targetWeek = weekObj || weeks[getWeekIndexForDay(weeks, Math.max(1, clampedRef || 1))];
  const weekDays = targetWeek.days.filter((x) => x !== null);
  const doneInWeek = weekDays.filter((d) => habit.done.has(d)).length;

  // Streak walking back from refDay (if refDay is empty/skip, start from refDay - 1 so morning doesn't show 0)
  let streak = 0;
  if (clampedRef >= 1) {
    const start = habit.done.has(clampedRef) ? clampedRef : clampedRef - 1;
    for (let d = start; d >= 1; d--) {
      const st = getHabitCellState(habit, ym, d);
      if (st === 'done') streak++;
      else if (st === 'skip' || st === 'rest') continue;
      else break;
    }
  }

  let doneUpToRef = 0;
  let skipTotal = 0;
  let denom = 0;
  for (let d = 1; d <= clampedRef; d++) {
    if (isRestDay(habit, ym, d)) continue;
    if (habit.skip.has(d)) { skipTotal++; continue; }
    denom++;
    if (habit.done.has(d)) doneUpToRef++;
  }
  let futureDone = 0;
  for (let d = clampedRef + 1; d <= totalDays; d++) {
    if (habit.done.has(d)) futureDone++;
  }
  const doneTotal = doneUpToRef + futureDone;
  const pct = denom > 0 ? Math.round((doneUpToRef / denom) * 100) : (doneTotal > 0 ? 100 : 0);

  let badgeText = '';
  let badgeTone = '';
  let subRate = '';

  if (habit.rule === 'weekly') {
    const tgt = Number(habit.weeklyTarget) || 3;
    const met = doneInWeek >= tgt;
    badgeText = met ? `주 ${doneInWeek}/${tgt} ✓` : `주 ${doneInWeek}/${tgt}`;
    badgeTone = met ? 'good' : (doneInWeek > 0 ? '' : 'warn');
    subRate = `이번 달 ${doneTotal}회`;
  } else if (habit.rule === 'mon-sat' || habit.rule === 'mon-fri') {
    const workAll = weekDays.filter((d) => !isRestDay(habit, ym, d) && !habit.skip.has(d)).length;
    const workElapsed = weekDays.filter((d) => d <= clampedRef && !isRestDay(habit, ym, d) && !habit.skip.has(d)).length;
    const denomW = Math.max(workAll, doneInWeek);
    const met = workElapsed > 0 && doneInWeek >= workElapsed;
    badgeText = `주 ${doneInWeek}/${denomW}`;
    badgeTone = met && doneInWeek > 0 ? 'good' : '';
    subRate = clampedRef > 0 ? `달성 ${pct}% (${doneUpToRef}/${denom})` : '시작 전';
  } else {
    badgeText = streak > 0 ? `🔥 ${streak}일` : '0일';
    badgeTone = streak >= 7 ? 'good' : '';
    subRate = clampedRef > 0
      ? (`달성 ${pct}%` + (skipTotal ? ` · ~${skipTotal}` : ''))
      : '시작 전';
  }

  return { doneInWeek, streak, doneTotal, doneUpToRef, skipTotal, denom, pct, badgeText, badgeTone, subRate };
}

// ============================================================
// XSS-Safe HTML Renderers (Approved v2 Design)
// ============================================================
export function renderDailyHabitStripHtml({
  habits,
  targetDateStr,
  dailyDateStr,
  todayStrVal,
  offset,
  skipMode,
  isMobile,
  autoStatusMap,
  toastMsg,
  toastTone,
  workoutColors = null,
  readonly = false
}) {
  const wColors = normalizeWorkoutColors(workoutColors);
  const ym = targetDateStr.slice(0, 7);
  const monthNum = Number(targetDateStr.slice(5, 7));
  const day = Number(targetDateStr.slice(8, 10));
  const dow = DOW_LABELS[getDow(ym, day)];
  const weeks = buildMonthWeeks(ym);
  const weekObj = weeks[getWeekIndexForDay(weeks, day)];

  const doneCnt = habits.filter((h) => h.done.has(day)).length;
  const skipCnt = habits.filter((h) => h.skip.has(day)).length;
  const targetCnt = habits.filter((h) => !isRestDay(h, ym, day)).length;

  const isCurrent = offset === 0;
  const isTodayDoc = dailyDateStr === todayStrVal;
  const prevLbl = isTodayDoc ? '어제' : '전날';
  const curLbl = isTodayDoc ? '오늘' : '당일';
  const stripTitle = isCurrent
    ? (isTodayDoc ? '오늘의 습관' : '당일 습관')
    : (isTodayDoc ? '어제의 습관' : '전날 습관');
  const leftDateLabel = isMobile ? `${stripTitle} · ${monthNum}/${day}` : `${monthNum}/${day} (${dow})`;
  const countCls = doneCnt > 0 ? 'strip-count' : 'strip-count zero';

  const detectedDoneNames = [];
  const detectedPending = [];

  const pillsHtml = habits.map((h, idx) => {
    const st = getHabitCellState(h, ym, day);
    const stats = computeHabitStats(h, ym, day, weekObj);
    const ruleLbl = formatRuleLabel(h.rule, h.weeklyTarget);
    const autoDetected = Boolean(h.auto && autoStatusMap && autoStatusMap[h.auto]);
    const isAutoDone = autoDetected && st === 'done';
    const isAutoPending = autoDetected && st === 'empty';
    const hasSub = h.rule === 'weekly';
    const tgt = Number(h.weeklyTarget) || 3;
    const met = hasSub && stats.doneInWeek >= tgt;

    if (isAutoDone) detectedDoneNames.push(`${h.emoji} ${h.name}`);
    if (isAutoPending) detectedPending.push({ idx, h });

    let badgeHtml = '';
    if (st === 'done') {
      badgeHtml = isAutoDone
        ? `<span class="e-badge auto" aria-hidden="true">✦</span>`
        : `<span class="e-badge done" aria-hidden="true">✓</span>`;
    } else if (st === 'skip') {
      badgeHtml = `<span class="e-badge skip" aria-hidden="true">~</span>`;
    } else if (st === 'rest') {
      badgeHtml = `<span class="e-badge rest" aria-hidden="true">휴</span>`;
    } else if (isAutoPending) {
      badgeHtml = `<span class="e-badge auto-pend" aria-hidden="true">✦</span>`;
    }

    const shortName = h.name.length > 5 ? h.name.slice(0, 5) : h.name;
    const lblText = hasSub ? `${stats.doneInWeek}/${tgt}` : shortName;
    const lblCls = `e-lbl${hasSub && met ? ' met' : ''}`;

    const stateTxt = st === 'done'
      ? (isAutoDone ? '완료 · 자동 감지' : '완료')
      : (st === 'skip' ? '면제(~)' : (st === 'rest' ? '자동 휴무' : (isAutoPending ? '미반영 · 기록 감지됨' : '미완료')));
    const aria = `${h.emoji} ${h.name} (${ruleLbl}${autoDetected ? ' · 자동 감지' : ''}) — ${stateTxt}`;
    const title = readonly
      ? aria
      : `${aria}\n탭: 완료 토글 · 길게 누르기/우클릭: 면제(~)`;

    const isWorkout = isWorkoutHabit(h);
    const wCodes = isWorkout ? normalizeWorkoutCodes(h.details?.get?.(day) || []) : [];

    if (isWorkout) {
      const wCount = wCodes.length;
      let wCircleStyle = '';
      let wGlyphHtml = '';
      let wLblText = lblText;
      let wLblStyle = '';

      if (wCount === 1) {
        const c = wCodes[0];
        const col = wColors[c];
        wCircleStyle = `background:${hexToRgba(col, 0.14)};box-shadow:inset 0 0 0 1.5px ${col};`;
        wGlyphHtml = renderWorkoutSvg(c, col, 17);
        wLblText = WORKOUT_MAP[c].name;
        wLblStyle = `color:${escapeAttr(col)};font-weight:700;`;
      } else if (wCount >= 2) {
        const c0 = wColors[wCodes[0]];
        const c1 = wColors[wCodes[1]];
        wCircleStyle = `background:linear-gradient(135deg, ${hexToRgba(c0, 0.14)}, ${hexToRgba(c1, 0.14)});box-shadow:inset 0 0 0 1.5px ${hexToRgba(c0, 0.72)};`;
        const iconSize = wCount === 2 ? 14 : 11;
        wGlyphHtml = wCodes.map((c) => renderWorkoutSvg(c, wColors[c], iconSize)).join('');
        wLblText = `${shortName} · ${wCount}`;
      } else {
        wGlyphHtml = `<span class="e-glyph">${escapeHtml(h.emoji)}</span>`;
      }

      const wNames = wCodes.map((c) => WORKOUT_MAP[c].name).join(', ');
      const wAria = `${h.emoji} ${h.name} (${ruleLbl}) — ${wNames ? `완료: ${wNames}` : stateTxt}`;
      const wTitle = readonly ? wAria : `${wAria}\n탭: 운동 종목 선택 · 길게 누르기/우클릭: 면제(~)`;
      const wPillCls = [
        'e-pill', st, 'workout-pill',
        wCount > 0 ? 'has-workout' : '',
        wCount >= 2 ? 'multi' : '',
        wCount >= 3 ? 'multi-grid' : '',
        hasSub ? 'has-sub' : ''
      ].filter(Boolean).join(' ');
      const caretHtml = !readonly ? `<span class="w-pill-caret" aria-hidden="true">▾</span>` : '';

      return (
        `<button type="button" class="${wPillCls}" data-habit-pill="1" data-workout-pill="1" data-habit-idx="${idx}" ` +
          `data-habit-ym="${escapeAttr(ym)}" data-habit-day="${day}" ${readonly ? 'disabled' : ''} ` +
          `aria-label="${escapeAttr(wAria)}" aria-haspopup="dialog" aria-pressed="${st === 'done' ? 'true' : 'false'}" ` +
          `title="${escapeAttr(wTitle)}">` +
          `<span class="e-circle" style="${wCircleStyle}" aria-hidden="true">` +
            wGlyphHtml +
            (st === 'skip' || st === 'rest' ? badgeHtml : caretHtml) +
          `</span>` +
          `<span class="${lblCls}" style="${wLblStyle}" aria-hidden="true">${escapeHtml(wLblText)}</span>` +
        `</button>`
      );
    }

    const pillCls = ['e-pill', st, hasSub ? 'has-sub' : '', isAutoPending ? 'auto-ready' : ''].filter(Boolean).join(' ');
    return (
      `<button type="button" class="${pillCls}" data-habit-pill="1" data-habit-idx="${idx}" ` +
        `data-habit-ym="${escapeAttr(ym)}" data-habit-day="${day}" ${readonly ? 'disabled' : ''} ` +
        `aria-label="${escapeAttr(aria)}" aria-pressed="${st === 'done' ? 'true' : 'false'}" ` +
        `title="${escapeAttr(title)}">` +
        `<span class="e-circle" aria-hidden="true">` +
          `<span class="e-glyph">${escapeHtml(h.emoji)}</span>` +
          badgeHtml +
        `</span>` +
        `<span class="${lblCls}" aria-hidden="true">${escapeHtml(lblText)}</span>` +
      `</button>`
    );
  }).join('');

  // Dynamic single-row count for custom habit counts (default 5 stays 5-wide)
  const colCount = Math.max(1, Math.min(7, habits.length || 1));
  const autoMetaHtml = (() => {
    if (skipMode) {
      return `<span class="skip-hint-pill">면제 모드: 이모지를 탭해 당직·여행 면제(~) 설정</span>`;
    }
    if (detectedPending.length > 0 && !readonly) {
      const names = detectedPending.map((p) => `${p.h.emoji} ${p.h.name}`).join(' · ');
      return `<button type="button" class="auto-pill auto-apply-btn" data-habit-apply-auto="1">✦ ${escapeHtml(names)} 감지됨 · 반영</button>`;
    }
    if (detectedDoneNames.length > 0) {
      return `<span class="auto-caption">✦ ${escapeHtml(detectedDoneNames.join(' · '))} 자동 체크됨</span><span class="hide-sm">· 길게/우클릭: 면제(~)</span>`;
    }
    return `<span class="hide-sm">탭: 완료 · 길게/우클릭: 면제(~)</span>`;
  })();

  const toastCls = ['bw-habit-toast', toastMsg ? 'show' : '', toastTone === 'amber' ? 'amber' : ''].filter(Boolean).join(' ');
  const toastPrefix = toastTone === 'amber' ? '~ ' : '✓ ';

  return (
    `<section class="habit-strip-wrap" id="dailyHabitStrip" aria-label="오늘의 습관">` +
      `<div class="habit-strip${skipMode ? ' skip-mode' : ''}">` +
        `<div class="strip-left">` +
          `<span class="strip-date">${escapeHtml(leftDateLabel)}</span>` +
          `<span class="${countCls}">${doneCnt}/${targetCnt}${skipCnt ? `·~${skipCnt}` : ''}</span>` +
        `</div>` +
        `<div class="emoji-row" style="--habit-cols:${colCount}">${pillsHtml}</div>` +
        `<div class="strip-right">` +
          (!readonly ? `<button type="button" class="skip-mode-btn${skipMode ? ' active' : ''}" id="btnHabitSkipMode" title="면제(~) 모드 켜기/끄기">~${isMobile ? '' : ' 면제'}</button>` : '') +
          `<div class="day-switch">` +
            `<button type="button" class="${!isCurrent ? 'active' : ''}" data-habit-offset="-1">${prevLbl}</button>` +
            `<button type="button" class="${isCurrent ? 'active' : ''}" data-habit-offset="0">${curLbl}</button>` +
          `</div>` +
          `<button type="button" class="link-jump-btn" id="btnHabitJumpMonthly" data-habit-jump-ym="${escapeAttr(ym)}" title="${escapeAttr(ym)} 월간 습관 표 열기">표→</button>` +
        `</div>` +
      `</div>` +
      `<div class="strip-meta">` +
        `<div class="strip-meta-left">${autoMetaHtml}</div>` +
        `<span class="${toastCls}" id="habitInlineToast">${toastMsg ? toastPrefix + escapeHtml(toastMsg) : ''}</span>` +
      `</div>` +
    `</section>`
  );
}

export function renderMonthlyHabitsDesktopHtml({
  habits,
  ym,
  todayStrVal,
  scheduledMap,
  workoutColors = null,
  readonly = false
}) {
  const wColors = normalizeWorkoutColors(workoutColors);
  const monthNum = Number(ym.slice(5, 7));
  const totalDays = daysInMonth(ym);
  const curYm = todayStrVal.slice(0, 7);
  const todayDay = ym === curYm ? Number(todayStrVal.slice(8, 10)) : (ym < curYm ? totalDays : 0);
  const refDay = ym === curYm ? todayDay : (ym < curYm ? totalDays : 0);
  const weeks = buildMonthWeeks(ym);
  const refWeek = weeks[getWeekIndexForDay(weeks, Math.max(1, refDay || 1))];

  const dayHeaders = [];
  for (let d = 1; d <= totalDays; d++) {
    const dowIdx = getDow(ym, d);
    const dowLbl = DOW_LABELS[dowIdx];
    const tripLabel = scheduledMap?.get(d) || '';
    const cls = [
      dowIdx === 0 ? 'is-sun' : '',
      d === todayDay ? 'is-today' : '',
      tripLabel ? 'is-trip' : ''
    ].filter(Boolean).join(' ');
    const thTitle = [tripLabel, d === todayDay ? '오늘' : ''].filter(Boolean).join(' · ');
    dayHeaders.push(
      `<th class="${cls}"${thTitle ? ` title="${escapeAttr(thTitle)}"` : ''}>` +
        `<span class="d-num">${d}</span><span class="d-dow">${dowLbl}</span>` +
      `</th>`
    );
  }

  const rows = habits.map((h, idx) => {
    const stats = computeHabitStats(h, ym, refDay, refWeek);
    const ruleLbl = formatRuleLabel(h.rule, h.weeklyTarget);
    const autoSub = h.auto === 'qt' ? ' · QT 자동' : (h.auto === 'pm' ? ' · 회고 자동' : '');
    const cells = [];

    const isWorkout = isWorkoutHabit(h);
    for (let d = 1; d <= totalDays; d++) {
      const dowIdx = getDow(ym, d);
      const st = getHabitCellState(h, ym, d);
      const isFuture = refDay > 0 ? d > refDay : ym > curYm;
      const tdCls = [dowIdx === 0 ? 'is-sun' : '', d === todayDay ? 'is-today' : ''].filter(Boolean).join(' ');
      const wCodes = isWorkout ? normalizeWorkoutCodes(h.details?.get?.(d) || []) : [];
      let inner = '';
      if (st === 'rest') inner = `<span class="h-dot rest" title="자동 휴무">휴</span>`;
      else if (st === 'done' && wCodes.length > 0) {
        const bg = getWorkoutMarkerBackground(wCodes, wColors);
        inner = `<span class="h-dot done workout-dot" style="background:${escapeAttr(bg)};border-color:transparent"></span>`;
      } else if (st === 'done') inner = `<span class="h-dot done"></span>`;
      else if (st === 'skip') inner = `<span class="h-dot skip">~</span>`;
      else inner = `<span class="h-dot${isFuture ? ' future' : ''}"></span>`;
      const wNames = wCodes.length > 0 ? ` · ${wCodes.map((c) => WORKOUT_MAP[c].name).join(', ')}` : '';
      const cellTitle = isWorkout
        ? `${h.emoji} ${h.name} ${monthNum}/${d} (${DOW_LABELS[dowIdx]})${wNames} · 클릭: 종목 선택 · 우클릭: 면제(~)`
        : `${h.emoji} ${h.name} ${monthNum}/${d} (${DOW_LABELS[dowIdx]}) · 클릭: 완료→면제→해제`;
      cells.push(
        `<td class="${tdCls}">` +
          `<button type="button" class="h-dot-btn" data-habit-cell="1"${isWorkout ? ' data-workout-cell="1"' : ''} data-habit-idx="${idx}" data-habit-day="${d}" ${readonly ? 'disabled' : ''} ` +
            `title="${escapeAttr(cellTitle)}">${inner}</button>` +
        `</td>`
      );
    }

    return (
      `<tr>` +
        `<td class="col-name">` +
          `<div class="h-name-row">` +
            `<span class="h-emoji-sm">${escapeHtml(h.emoji)}</span>` +
            `<span class="h-name-txt">${escapeHtml(h.name)}</span>` +
            (h.auto ? `<span class="h-auto-star" title="반자동 연동">✦</span>` : '') +
            (!readonly ? `<button type="button" class="h-edit-btn" data-habit-edit="${idx}" title="습관 수정·삭제">✎</button>` : '') +
          `</div>` +
          `<div class="h-sub">${escapeHtml(ruleLbl + autoSub)}</div>` +
        `</td>` +
        cells.join('') +
        `<td class="col-sum">` +
          `<span class="h-sum-pill ${stats.badgeTone}">${escapeHtml(stats.badgeText)}</span>` +
          `<span class="h-sum-rate">${escapeHtml(stats.subRate)}</span>` +
        `</td>` +
      `</tr>`
    );
  }).join('');

  const hasTrip = scheduledMap && scheduledMap.size > 0;
  return (
    `<div class="habit-month-section" id="habitSection">` +
      `<div class="habit-grid-shell">` +
        `<table class="h-grid">` +
          `<thead><tr>` +
            `<th class="col-name">습관 (이모지 범례)</th>` +
            dayHeaders.join('') +
            `<th class="col-sum">이번 주 · 달성</th>` +
          `</tr></thead>` +
          `<tbody>${rows}</tbody>` +
        `</table>` +
      `</div>` +
      `<div class="habit-grid-legend">` +
        `<div class="h-legend-items">` +
          `<span class="h-legend-it"><span class="h-dot done"></span> 완료</span>` +
          `<span class="h-legend-it"><span class="h-dot skip">~</span> 면제(당직·여행)</span>` +
          `<span class="h-legend-it"><span class="h-dot rest">휴</span> 자동 휴무</span>` +
          `<span class="h-legend-it"><span class="h-auto-star">✦</span> 자동 연동</span>` +
          (hasTrip ? `<span class="h-legend-it h-legend-trip">― 예정 일정</span>` : '') +
        `</div>` +
        (!readonly ? `<button type="button" class="h-add-btn" id="btnAddHabit">＋ 습관 추가</button>` : '') +
      `</div>` +
    `</div>`
  );
}

export function renderMonthlyHabitsMobileHtml({
  habits,
  ym,
  todayStrVal,
  weekIdx,
  workoutColors = null,
  readonly = false
}) {
  const wColors = normalizeWorkoutColors(workoutColors);
  const monthNum = Number(ym.slice(5, 7));
  const totalDays = daysInMonth(ym);
  const curYm = todayStrVal.slice(0, 7);
  const todayDay = ym === curYm ? Number(todayStrVal.slice(8, 10)) : (ym < curYm ? totalDays : 0);
  const refDay = ym === curYm ? todayDay : (ym < curYm ? totalDays : 0);
  const weeks = buildMonthWeeks(ym);
  const safeIdx = Math.min(weeks.length - 1, Math.max(0, Number(weekIdx) || 0));
  const wk = weeks[safeIdx];

  const cards = habits.map((h, idx) => {
    const stats = computeHabitStats(h, ym, refDay, wk);
    const ruleLbl = formatRuleLabel(h.rule, h.weeklyTarget);
    const isWorkout = isWorkoutHabit(h);

    const dayBtns = wk.days.map((d, di) => {
      const dowLbl = DOW_LABELS[di];
      const isSun = di === 0;
      if (!d) {
        return `<div class="m-day-col"><span class="m-dow${isSun ? ' sun' : ''}">${dowLbl}</span><span class="m-day-btn empty-slot">·</span></div>`;
      }
      const st = getHabitCellState(h, ym, d);
      const isFuture = refDay > 0 ? d > refDay : ym > curYm;
      const cls = [st, d === todayDay ? 'today' : '', isFuture && st === 'empty' ? 'future' : ''].filter(Boolean).join(' ');
      const wCodes = isWorkout ? normalizeWorkoutCodes(h.details?.get?.(d) || []) : [];
      let btnStyle = '';
      let innerHtml = '';
      if (st === 'done' && wCodes.length === 1) {
        const col = wColors[wCodes[0]];
        btnStyle = ` style="background:${hexToRgba(col, 0.16)};border-color:${escapeAttr(col)};color:${escapeAttr(col)}"`;
        innerHtml = renderWorkoutSvg(wCodes[0], col, 16);
      } else if (st === 'done' && wCodes.length >= 2) {
        const bg = getWorkoutMarkerBackground(wCodes, wColors);
        btnStyle = ` style="background:${escapeAttr(bg)};border-color:transparent;color:#fff"`;
        innerHtml = `${wCodes.length}`;
      } else {
        innerHtml = st === 'done' ? '✓' : (st === 'skip' ? '~' : (st === 'rest' ? '휴' : String(d)));
      }
      const wNames = wCodes.length > 0 ? ` · ${wCodes.map((c) => WORKOUT_MAP[c].name).join(', ')}` : '';
      const cellTitle = isWorkout
        ? `${h.emoji} ${h.name} ${monthNum}/${d}${wNames} · 탭: 종목 선택`
        : `${h.emoji} ${h.name} ${monthNum}/${d} · 탭: 완료 → ~ 면제 → 해제`;
      return (
        `<div class="m-day-col">` +
          `<span class="m-dow${isSun ? ' sun' : ''}${d === todayDay ? ' today' : ''}">${dowLbl}</span>` +
          `<button type="button" class="m-day-btn ${cls}" data-habit-cell="1"${isWorkout ? ' data-workout-cell="1"' : ''} data-habit-idx="${idx}" data-habit-day="${d}"${btnStyle} ${readonly ? 'disabled' : ''} ` +
            `title="${escapeAttr(cellTitle)}">${innerHtml}</button>` +
        `</div>`
      );
    }).join('');

    const heatCells = [];
    for (let d = 1; d <= totalDays; d++) {
      const st = getHabitCellState(h, ym, d);
      const isFuture = refDay > 0 ? d > refDay : ym > curYm;
      const cls = [st !== 'empty' ? st : '', isFuture && st === 'empty' ? 'future' : '', d === todayDay ? 'today' : ''].filter(Boolean).join(' ');
      const wCodes = isWorkout ? normalizeWorkoutCodes(h.details?.get?.(d) || []) : [];
      const hStyle = (st === 'done' && wCodes.length > 0)
        ? ` style="background:${escapeAttr(getWorkoutMarkerBackground(wCodes, wColors))}"`
        : '';
      heatCells.push(`<span class="m-cell ${cls}"${hStyle} title="${monthNum}/${d}"></span>`);
    }

    return (
      `<div class="habit-m-card">` +
        `<div class="m-card-head">` +
          `<div class="m-card-title">` +
            `<span>${escapeHtml(h.emoji)}</span>` +
            `<span>${escapeHtml(h.name)}</span>` +
            `<span class="h-rule-tag">${escapeHtml(ruleLbl)}</span>` +
            (h.auto ? `<span class="h-auto-star" title="반자동 연동">✦</span>` : '') +
            (!readonly ? `<button type="button" class="h-edit-btn" data-habit-edit="${idx}" title="습관 수정·삭제">✎</button>` : '') +
          `</div>` +
          `<span class="h-sum-pill ${stats.badgeTone}">${escapeHtml(stats.badgeText)}</span>` +
        `</div>` +
        `<div class="m-week-row">${dayBtns}</div>` +
        `<div class="m-heat-wrap">` +
          `<div class="m-heat" style="grid-template-columns:repeat(${totalDays}, 1fr)">${heatCells.join('')}</div>` +
          `<span class="m-heat-stat">${escapeHtml(stats.subRate)}</span>` +
        `</div>` +
      `</div>`
    );
  }).join('');

  return (
    `<div class="habit-month-section" id="habitSection">` +
      `<div class="habit-week-nav">` +
        `<button type="button" id="btnHabitPrevWk" data-habit-ym="${escapeAttr(ym)}" ${safeIdx === 0 ? 'disabled' : ''}>◀</button>` +
        `<span>${escapeHtml(wk.label)}</span>` +
        `<button type="button" id="btnHabitNextWk" data-habit-ym="${escapeAttr(ym)}" ${safeIdx === weeks.length - 1 ? 'disabled' : ''}>▶</button>` +
      `</div>` +
      `<div class="habit-m-cards">${cards}</div>` +
      `<div class="habit-grid-legend">` +
        `<span>원형 버튼 탭: 완료(✓) → 면제(~) → 해제</span>` +
        (!readonly ? `<button type="button" class="h-add-btn" id="btnAddHabit">＋ 습관 추가</button>` : '') +
      `</div>` +
    `</div>`
  );
}

export function renderHabitMonthlyToolbarHtml({ ym, mode = 'table', hasWorkout = false }) {
  const year = String(ym || '').slice(0, 4);
  const toggleHtml = hasWorkout
    ? `<div class="h-view-seg" role="group" aria-label="습관 보기 전환">` +
        `<button type="button" class="h-view-btn${mode === 'table' ? ' active' : ''}" data-habit-view-mode="table">표</button>` +
        `<button type="button" class="h-view-btn${mode === 'calendar' ? ' active' : ''}" data-habit-view-mode="calendar">달력</button>` +
      `</div>`
    : '';
  return (
    `<div class="h-monthly-actions">` +
      toggleHtml +
      `<button type="button" class="h-annual-link-btn" data-open-annual="${escapeAttr(year)}" title="${escapeAttr(year)}년 연간 운동 보기">연간 →</button>` +
    `</div>`
  );
}

export { renderWorkoutCalendarHtml };
