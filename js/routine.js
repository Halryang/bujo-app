// Pure, Node-testable Sunsama-style AM/PM 3-Minute Routine module.
// Zero DOM / window globals; all user-supplied text is escaped before HTML output.

import {
  addDaysStr, escapeAttr, escapeHtml, extractContextTag,
  findH2Range, fmtDate, parseBulletLine, stripContextTag
} from './bujo-core.js';
import { getHabitCellState, isRestDay } from './habits.js';

export const MIDNIGHT_CUTOFF_HOUR = 4; // 00:00 ~ 03:59 maps PM routine to yesterday
export const AM_END_HOUR = 12;         // 04:00 ~ 11:59 suggests AM routine
export const PM_START_HOUR = 18;       // 18:00 ~ 23:59 suggests PM routine
export const RECOMMENDED_PRIORITY_LIMIT = 3;

export const AM_STEPS = [
  { id: 'migrate', num: 1, title: '이전 이월', subtitle: '어제까지 남은 일을 의식적으로 선별합니다.' },
  { id: 'context', num: 2, title: '일정 · 원씽', subtitle: '오늘 일정과 이번 달 원씽을 훑어봅니다.' },
  { id: 'priorities', num: 3, title: '핵심 3개', subtitle: '오늘 꼭 끝낼 중요 할 일(*) 1~3개를 고릅니다.' }
];

export const PM_STEPS = [
  { id: 'wrapup', num: 1, title: '하루 정리', subtitle: '완료한 일을 돌아보고 남은 할 일을 정리합니다.' },
  { id: 'habits', num: 2, title: '습관 체크', subtitle: '오늘의 습관을 체크하거나 당직 시 일괄 ~ 면제합니다.' },
  { id: 'reflect', num: 3, title: '1줄 회고', subtitle: '떠오르는 생각 한 줄이면 충분합니다.' }
];

export const REFLECTION_PROMPTS = [
  { key: 'thanks', label: '감사', prefix: '감사한 일: ' },
  { key: 'win', label: '잘한 점', prefix: '잘한 점: ' },
  { key: 'next', label: '내일 한 가지', prefix: '내일 한 가지: ' },
  { key: 'learn', label: '배운 점', prefix: '배운 점: ' }
];

const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];

// ============================================================
// Time Window & Midnight Rollover Mapping
// ============================================================
export function formatShortDateKo(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return String(dateStr || '');
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = DOW_KO[new Date(y, m - 1, d).getDay()];
  return `${m}/${d} (${dow})`;
}

/**
 * Resolves the active routine time context.
 * - 00:00 ~ 03:59 -> PM routine automatically mapped to yesterday (midnight rollover)
 * - 04:00 ~ 11:59 -> AM routine targeting today
 * - 12:00 ~ 17:59 -> Quiet daytime (no unsolicited prompt); manual default AM (<15h) / PM (>=15h)
 * - 18:00 ~ 23:59 -> PM routine targeting today
 */
export function resolveRoutineContext(now = new Date(), { todayOverride = '', cutoffHour = MIDNIGHT_CUTOFF_HOUR } = {}) {
  const dt = now instanceof Date ? now : new Date(now);
  const hour = dt.getHours();
  const calendarToday = /^\d{4}-\d{2}-\d{2}$/.test(String(todayOverride || ''))
    ? todayOverride
    : fmtDate(dt);

  if (hour < cutoffHour) {
    const yesterday = addDaysStr(calendarToday, -1);
    return {
      calendarToday,
      hour,
      suggestedPhase: 'pm',
      defaultPhase: 'pm',
      targetDate: yesterday,
      isAfterMidnight: true
    };
  }
  if (hour < AM_END_HOUR) {
    return {
      calendarToday,
      hour,
      suggestedPhase: 'am',
      defaultPhase: 'am',
      targetDate: calendarToday,
      isAfterMidnight: false
    };
  }
  if (hour >= PM_START_HOUR) {
    return {
      calendarToday,
      hour,
      suggestedPhase: 'pm',
      defaultPhase: 'pm',
      targetDate: calendarToday,
      isAfterMidnight: false
    };
  }
  return {
    calendarToday,
    hour,
    suggestedPhase: null,
    defaultPhase: hour < 15 ? 'am' : 'pm',
    targetDate: calendarToday,
    isAfterMidnight: false
  };
}

export function getRoutineStateKey(phase, targetDate) {
  return `${phase === 'pm' ? 'pm' : 'am'}:${targetDate}`;
}

export function pruneRoutineState(rawState, referenceDate, maxAgeDays = 14) {
  const clean = { done: {}, dismissed: {} };
  if (!rawState || typeof rawState !== 'object') return clean;
  const minDate = /^\d{4}-\d{2}-\d{2}$/.test(String(referenceDate || ''))
    ? addDaysStr(referenceDate, -maxAgeDays)
    : '';
  for (const bucket of ['done', 'dismissed']) {
    const src = rawState[bucket];
    if (!src || typeof src !== 'object') continue;
    for (const [k, v] of Object.entries(src)) {
      if (!v) continue;
      const m = k.match(/^(?:am|pm):(\d{4}-\d{2}-\d{2})$/);
      if (!m) continue;
      if (minDate && m[1] < minDate) continue;
      clean[bucket][k] = v;
    }
  }
  return clean;
}

/**
 * Decides whether to show the quiet 1-line routine suggestion bar on a daily log.
 */
export function evaluateRoutinePrompt({
  viewedDailyDate,
  ctx,
  routineState = { done: {}, dismissed: {} },
  migrationCount = 0,
  openTaskCount = 0,
  priorityCount = 0,
  hasPmReflection = false,
  readonly = false
}) {
  if (readonly || !ctx || !ctx.suggestedPhase) return null;
  if (!viewedDailyDate) return null;

  // Show on today's daily log, or on the midnight-mapped yesterday daily log
  const isRelevantDoc = viewedDailyDate === ctx.calendarToday || viewedDailyDate === ctx.targetDate;
  if (!isRelevantDoc) return null;

  const phase = ctx.suggestedPhase;
  const targetDate = ctx.targetDate;
  const key = getRoutineStateKey(phase, targetDate);

  if (routineState?.done?.[key] || routineState?.dismissed?.[key]) return null;

  // If user already wrote a PM reflection in the target day manually, stay quiet
  if (phase === 'pm' && hasPmReflection) return null;

  if (phase === 'am') {
    const hints = [];
    if (migrationCount > 0) hints.push(`이월 ${migrationCount}건`);
    if (priorityCount > 0) hints.push(`핵심 ${priorityCount}개`);
    else hints.push('오늘 핵심 고르기');
    return {
      phase: 'am',
      targetDate,
      isAfterMidnight: false,
      icon: '☀',
      title: '아침 3분 루틴',
      meta: hints.join(' · '),
      cta: '시작'
    };
  }

  const pmHints = [];
  if (ctx.isAfterMidnight) {
    pmHints.push(`자정 넘김 · 어제(${formatShortDateKo(targetDate)}) 정리`);
  } else {
    if (openTaskCount > 0) pmHints.push(`남은 일 ${openTaskCount}건`);
    pmHints.push('습관 · 1줄 회고');
  }
  return {
    phase: 'pm',
    targetDate,
    isAfterMidnight: Boolean(ctx.isAfterMidnight),
    icon: '☾',
    title: ctx.isAfterMidnight ? '어제 저녁 마무리' : '저녁 3분 루틴',
    meta: pmHints.join(' · '),
    cta: '시작'
  };
}

// ============================================================
// Daily & Monthly Content Extractors
// ============================================================
export function extractDailyRoutineSnapshot(dailyContent = '', dateStr = '') {
  const lines = String(dailyContent || '').split(/\r?\n/);
  const events = [];
  const openTasks = [];
  const doneTasks = [];
  const reflections = [];

  let currentSection = '';
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const hm = ln.match(/^##\s+(.+)$/);
    if (hm) {
      currentSection = hm[1].trim();
      continue;
    }
    const b = parseBulletLine(ln);
    if (!b) continue;
    const rawText = b.text.trim();
    if (!rawText || rawText === '•') continue;

    if (/^일정/.test(currentSection) && b.kind === 'event') {
      events.push({ lineIndex: i, text: rawText });
      continue;
    }
    if (/^메모(?:\s*·\s*회고)?$/.test(currentSection)) {
      reflections.push({ lineIndex: i, text: rawText, kind: b.kind });
      continue;
    }
    if (/^완료$/.test(currentSection) || b.kind === 'done') {
      if (b.kind === 'done') {
        doneTasks.push({ lineIndex: i, text: rawText, priority: Boolean(b.priority) });
      }
      continue;
    }
    if (b.kind === 'todo' || b.kind === 'priority') {
      const ctx = extractContextTag(rawText);
      const cleanText = ctx ? stripContextTag(rawText) : rawText;
      openTasks.push({
        lineIndex: i,
        text: rawText,
        cleanText: cleanText || rawText,
        context: ctx,
        priority: b.kind === 'priority',
        indentLen: b.indent.length
      });
    }
  }

  return {
    dateStr,
    events,
    openTasks,
    topLevelOpenTasks: openTasks.filter((t) => t.indentLen === 0),
    priorityCount: openTasks.filter((t) => t.priority).length,
    doneTasks,
    reflections
  };
}

export function extractMonthlyOneThing(monthlyContent = '') {
  const lines = String(monthlyContent || '').split(/\r?\n/);
  const range = findH2Range(lines, /^이달의\s*원씽/);
  if (!range) return '';
  for (let i = range.headingIdx + 1; i < range.endIdx; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    const b = parseBulletLine(ln);
    if (b && b.text.trim()) return b.text.trim();
    const plain = ln.replace(/^-\s*`?\*`?\s*/, '').trim();
    if (plain) return plain;
  }
  return '';
}

export function filterMigrationTasksBeforeDate(migrationTasks, targetDate) {
  if (!Array.isArray(migrationTasks)) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate || ''))) return migrationTasks.slice();
  return migrationTasks.filter((t) => !t?.sourceName || t.sourceName < targetDate);
}

// ============================================================
// Duty Bulk Exemption (~) for Habits
// ============================================================
/**
 * Marks all currently-empty (non-rest, non-done) habits on (ym, day) as skip (~).
 * Never overwrites already completed habits or automatic rest days.
 */
export function applyDutyExemptAll(habits, ym, day) {
  let changedCount = 0;
  const skippedNames = [];
  for (const h of habits || []) {
    if (!h) continue;
    if (isRestDay(h, ym, day)) continue;
    if (h.done?.has(day)) continue;
    if (h.skip?.has(day)) continue;
    h.skip.add(day);
    changedCount++;
    skippedNames.push(`${h.emoji} ${h.name}`);
  }
  return { changedCount, skippedNames };
}

/**
 * Reverts skip (~) marks on (ym, day) for habits that were exempted.
 */
export function revertDutyExemptAll(habits, ym, day) {
  let revertedCount = 0;
  for (const h of habits || []) {
    if (!h || isRestDay(h, ym, day)) continue;
    if (h.skip?.has(day)) {
      h.skip.delete(day);
      revertedCount++;
    }
  }
  return { revertedCount };
}

export function summarizeHabitDay(habits, ym, day) {
  let done = 0;
  let skip = 0;
  let empty = 0;
  let rest = 0;
  for (const h of habits || []) {
    const st = getHabitCellState(h, ym, day);
    if (st === 'done') done++;
    else if (st === 'skip') skip++;
    else if (st === 'rest') rest++;
    else empty++;
  }
  return { done, skip, empty, rest, total: (habits || []).length };
}

// ============================================================
// Write-First Reflection Formatting
// ============================================================
export function formatReflectionLines(rawText) {
  const raw = String(rawText || '').replace(/\r\n/g, '\n');
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^-\s+/.test(trimmed)) {
      out.push(trimmed);
    } else {
      out.push(`- \`–\` ${trimmed}`);
    }
  }
  return out;
}

// ============================================================
// XSS-Safe Quiet 1-Line Prompt Bar Renderer
// ============================================================
export function renderQuietRoutineBarHtml(prompt) {
  if (!prompt) return '';
  const phaseCls = prompt.phase === 'pm' ? ' is-pm' : ' is-am';
  const midnightCls = prompt.isAfterMidnight ? ' is-midnight' : '';
  return (
    `<div class="routine-prompt-bar${phaseCls}${midnightCls}" id="routinePromptBar" role="region" aria-label="${escapeAttr(prompt.title)}">` +
      `<div class="rp-left">` +
        `<span class="rp-icon" aria-hidden="true">${escapeHtml(prompt.icon)}</span>` +
        `<span class="rp-title">${escapeHtml(prompt.title)}</span>` +
        `<span class="rp-sep" aria-hidden="true">·</span>` +
        `<span class="rp-meta">${escapeHtml(prompt.meta)}</span>` +
      `</div>` +
      `<div class="rp-actions">` +
        `<button type="button" class="rp-start-btn" id="btnRoutinePromptStart" data-routine-phase="${escapeAttr(prompt.phase)}" data-routine-date="${escapeAttr(prompt.targetDate)}">${escapeHtml(prompt.cta)}</button>` +
        `<button type="button" class="rp-dismiss-btn" id="btnRoutinePromptDismiss" data-routine-phase="${escapeAttr(prompt.phase)}" data-routine-date="${escapeAttr(prompt.targetDate)}" title="오늘은 닫기" aria-label="루틴 제안 닫기">×</button>` +
      `</div>` +
    `</div>`
  );
}
