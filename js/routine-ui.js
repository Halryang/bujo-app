// Sunsama-style AM/PM 3-Minute Routine UI Controller (#routineModal + Quiet 1-Line Suggestion Bar).

import {
  CONTEXT_DEFS, CONTEXT_MAP, addDaysStr, escapeAttr, escapeHtml,
  extractBulletBlock, extractContextTag, insertBlockIntoSection,
  newDailyTemplate, newMonthlyTemplate, parseBulletLine,
  setBulletStatusAndMove, setLineContextTag, sortPriorityFirst,
  todayStr, togglePriorityLine
} from './bujo-core.js';
import {
  detectPmReflectionCompleted, formatRuleLabel,
  getHabitCellState, isRestDay
} from './habits.js';
import {
  WORKOUT_MAP, hexToRgba, isWorkoutHabit, normalizeWorkoutCodes,
  normalizeWorkoutColors, renderWorkoutSvg
} from './workout.js';
import {
  AM_STEPS, PM_STEPS, RECOMMENDED_PRIORITY_LIMIT, REFLECTION_PROMPTS,
  applyDutyExemptAll, evaluateRoutinePrompt, extractDailyRoutineSnapshot,
  extractMonthlyOneThing, filterMigrationTasksBeforeDate,
  formatReflectionLines, formatShortDateKo, getRoutineStateKey,
  pruneRoutineState, renderQuietRoutineBarHtml, resolveRoutineContext,
  revertDutyExemptAll, summarizeHabitDay
} from './routine.js';
import { showToast } from './ui-helpers.js';

const ROUTINE_STORAGE_KEY = 'bw_routine_state';

export function createRoutineUiController({
  storage,
  getVault,
  getState,
  withFileLock,
  persistFile,
  appendEntryToFile,
  habitsUi,
  maybeScheduleRecurringTask,
  openFile,
  renderCanvas,
  renderContextsCanvas
}) {
  let isOpen = false;
  let phase = 'am'; // 'am' | 'pm'
  let stepIdx = 0;  // 0 | 1 | 2
  let targetDate = '';
  let isAfterMidnight = false;
  let reflectDraft = '';
  let amAddType = 'todo'; // 'todo' | 'event'
  let amAddCtx = '';      // '' | '직장' | '집' | '외출' | '어디서나'
  let busy = false;

  // ============================================================
  // Local Routine State (Dismissed / Completed Tracking)
  // ============================================================
  function getCalendarToday() {
    return storage.lastTreeInfo.today || todayStr();
  }

  function getRoutineContextNow() {
    return resolveRoutineContext(new Date(), { todayOverride: getCalendarToday() });
  }

  function readRoutineState() {
    try {
      const raw = localStorage.getItem(ROUTINE_STORAGE_KEY);
      if (!raw) return { done: {}, dismissed: {} };
      return pruneRoutineState(JSON.parse(raw), getCalendarToday());
    } catch (err) {
      console.debug('[routine] readRoutineState failed:', err);
      return { done: {}, dismissed: {} };
    }
  }

  function writeRoutineState(next) {
    const pruned = pruneRoutineState(next, getCalendarToday());
    try {
      localStorage.setItem(ROUTINE_STORAGE_KEY, JSON.stringify(pruned));
    } catch (err) {
      console.debug('[routine] writeRoutineState failed:', err);
    }
  }

  function markRoutineFlag(bucket, targetPhase, dateStr) {
    const st = readRoutineState();
    const key = getRoutineStateKey(targetPhase, dateStr);
    st[bucket][key] = true;
    writeRoutineState(st);
  }

  function getDailyContent(dateStr) {
    const st = getState();
    const rel = `bujo/daily/${dateStr}.md`;
    if (st.currentPath === rel && typeof st.currentContent === 'string') {
      return st.currentContent;
    }
    return storage.filesMap.get(rel) || '';
  }

  function getMonthlyContent(ym) {
    const st = getState();
    const rel = `bujo/${ym}.md`;
    if (st.currentPath === rel && typeof st.currentContent === 'string') {
      return st.currentContent;
    }
    return storage.filesMap.get(rel) || '';
  }

  function refreshActiveView() {
    const st = getState();
    if (st.viewMode === 'file') renderCanvas();
    else renderContextsCanvas();
  }

  // ============================================================
  // Quiet 1-Line Suggestion Bar & Topbar Trigger Label
  // ============================================================
  function syncRoutineTriggerLabel() {
    const ctx = getRoutineContextNow();
    const btn = document.getElementById('btnRoutine');
    const icon = ctx.defaultPhase === 'pm' ? '☾' : '☀';
    if (btn) {
      const lbl = ctx.isAfterMidnight ? '어제 마무리' : (ctx.defaultPhase === 'pm' ? '저녁 루틴' : '아침 루틴');
      btn.title = `Sunsama 스타일 3분 루틴 (${lbl})`;
      const iconEl = btn.querySelector('.routine-btn-ico');
      if (iconEl) iconEl.textContent = icon;
    }
    const menuVal = document.getElementById('menuRoutineVal');
    if (menuVal) {
      menuVal.textContent = ctx.isAfterMidnight ? '어제 저녁' : (ctx.defaultPhase === 'pm' ? '저녁 3분' : '아침 3분');
    }
  }

  function buildQuietRoutineBarInfo(viewedDailyDate) {
    const st = getState();
    const vault = getVault();
    if (!vault || st.currentReadonly) return { html: '', prompt: null };
    const ctx = getRoutineContextNow();
    const targetDaily = getDailyContent(ctx.targetDate);
    const snap = extractDailyRoutineSnapshot(targetDaily, ctx.targetDate);
    const migTasks = filterMigrationTasksBeforeDate(vault.migrationTasks, ctx.targetDate);
    const prompt = evaluateRoutinePrompt({
      viewedDailyDate,
      ctx,
      routineState: readRoutineState(),
      migrationCount: migTasks.length,
      openTaskCount: snap.topLevelOpenTasks.length,
      priorityCount: snap.priorityCount,
      hasPmReflection: detectPmReflectionCompleted(targetDaily),
      readonly: st.currentReadonly
    });
    return { html: renderQuietRoutineBarHtml(prompt), prompt };
  }

  function bindQuietRoutineBar(canvas) {
    const startBtn = canvas.querySelector('#btnRoutinePromptStart');
    if (startBtn) {
      startBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openRoutineModal({
          phase: startBtn.dataset.routinePhase || 'am',
          targetDate: startBtn.dataset.routineDate || ''
        });
      });
    }
    const dismissBtn = canvas.querySelector('#btnRoutinePromptDismiss');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = dismissBtn.dataset.routinePhase || 'am';
        const d = dismissBtn.dataset.routineDate || getCalendarToday();
        markRoutineFlag('dismissed', p, d);
        canvas.querySelector('#routinePromptBar')?.remove();
        showToast('오늘 루틴 제안 바를 숨겼습니다. 상단 루틴 버튼으로 언제든 열 수 있어요.');
      });
    }
  }

  // ============================================================
  // Modal Lifecycle
  // ============================================================
  function openRoutineModal(opts = {}) {
    const st = getState();
    if (st.currentReadonly) {
      showToast('읽기 전용 모드에서는 루틴을 실행할 수 없습니다.');
      return;
    }
    const ctx = getRoutineContextNow();
    phase = opts.phase === 'am' || opts.phase === 'pm'
      ? opts.phase
      : (ctx.suggestedPhase || ctx.defaultPhase);

    if (opts.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.targetDate)) {
      targetDate = opts.targetDate;
      isAfterMidnight = ctx.isAfterMidnight && targetDate === ctx.targetDate;
    } else if (phase === 'pm' && ctx.isAfterMidnight) {
      targetDate = ctx.targetDate;
      isAfterMidnight = true;
    } else {
      targetDate = ctx.calendarToday;
      isAfterMidnight = false;
    }

    stepIdx = Math.max(0, Math.min(2, Number(opts.stepIdx) || 0));
    reflectDraft = '';
    amAddType = 'todo';
    amAddCtx = '';
    isOpen = true;

    renderRoutineModal();
    document.getElementById('routineModal')?.classList.add('open');
    focusActiveStepInput();
  }

  function closeRoutineModal() {
    isOpen = false;
    document.getElementById('routineModal')?.classList.remove('open');
  }

  function focusActiveStepInput() {
    if (!isOpen) return;
    setTimeout(() => {
      if (phase === 'pm' && stepIdx === 2) {
        const ta = document.getElementById('rReflectInput');
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      }
    }, 45);
  }

  // ============================================================
  // Rendering (#routineModal)
  // ============================================================
  function renderRoutineModal() {
    const steps = phase === 'pm' ? PM_STEPS : AM_STEPS;
    const calToday = getCalendarToday();
    const yesterday = addDaysStr(calToday, -1);

    // Header segmented switch
    document.querySelectorAll('#routinePhaseTabs [data-r-phase]').forEach((b) => {
      b.classList.toggle('active', b.dataset.rPhase === phase);
    });

    // Date context badge + optional Yesterday/Today switch in PM mode
    const dateMetaEl = document.getElementById('routineDateMeta');
    if (dateMetaEl) {
      const shortLbl = formatShortDateKo(targetDate);
      const isYesterday = targetDate === yesterday;
      const badgeCls = isAfterMidnight && isYesterday ? 'r-date-pill is-midnight' : 'r-date-pill';
      const prefix = isYesterday ? (isAfterMidnight ? '자정 넘김 · 어제 ' : '어제 ') : (targetDate === calToday ? '오늘 ' : '');
      let switchBtnHtml = '';
      if (phase === 'pm') {
        const nextToggleDate = isYesterday ? calToday : yesterday;
        const toggleLabel = isYesterday ? '오늘로' : '어제로';
        switchBtnHtml = `<button type="button" class="r-date-switch" data-r-switch-date="${escapeAttr(nextToggleDate)}" title="${escapeAttr(nextToggleDate)}로 대상 날짜 전환">${toggleLabel}</button>`;
      }
      dateMetaEl.innerHTML = `<span class="${badgeCls}">${escapeHtml(prefix + shortLbl)}</span>${switchBtnHtml}`;
    }

    // Stepper bar
    const stepperEl = document.getElementById('routineStepper');
    if (stepperEl) {
      stepperEl.innerHTML = steps.map((s, idx) => {
        const cls = idx === stepIdx ? 'active' : (idx < stepIdx ? 'done' : '');
        return (
          `<button type="button" class="r-step-pill ${cls}" data-r-step="${idx}">` +
            `<span class="r-step-num">${idx < stepIdx ? '✓' : s.num}</span>` +
            `<span class="r-step-lbl">${escapeHtml(s.title)}</span>` +
          `</button>`
        );
      }).join('');
    }

    // Body
    const bodyEl = document.getElementById('routineBody');
    if (bodyEl) {
      const step = steps[stepIdx];
      let inner = '';
      if (phase === 'am') {
        if (stepIdx === 0) inner = renderAmStep1Migrate();
        else if (stepIdx === 1) inner = renderAmStep2Context();
        else inner = renderAmStep3Priorities();
      } else {
        if (stepIdx === 0) inner = renderPmStep1Wrapup();
        else if (stepIdx === 1) inner = renderPmStep2Habits();
        else inner = renderPmStep3Reflect();
      }
      bodyEl.innerHTML =
        `<div class="r-step-head">` +
          `<div class="r-step-title">${escapeHtml(step.title)}</div>` +
          `<div class="r-step-sub">${escapeHtml(step.subtitle)}</div>` +
        `</div>` +
        inner;
    }

    // Footer buttons
    const prevBtn = document.getElementById('btnRoutinePrev');
    const nextBtn = document.getElementById('btnRoutineNext');
    const progEl = document.getElementById('routineStepCounter');
    if (prevBtn) prevBtn.style.visibility = stepIdx > 0 ? 'visible' : 'hidden';
    if (progEl) progEl.textContent = `${stepIdx + 1} / 3`;
    if (nextBtn) {
      nextBtn.disabled = busy;
      if (stepIdx < 2) {
        nextBtn.textContent = '다음 →';
        nextBtn.className = 'gh-btn primary';
      } else {
        nextBtn.textContent = phase === 'am' ? '☀ 아침 루틴 완료' : '☾ 저녁 루틴 완료';
        nextBtn.className = 'gh-btn primary r-finish-btn';
      }
    }
  }

  // ---- AM Step 1: Migration ----
  function renderAmStep1Migrate() {
    const vault = getVault();
    const items = filterMigrationTasksBeforeDate(vault?.migrationTasks || [], targetDate);
    const ym = targetDate.slice(0, 7);
    const shortTarget = targetDate.slice(5);

    if (!items.length) {
      return (
        `<div class="r-empty-card">` +
          `<div class="r-empty-ico">✓</div>` +
          `<div class="r-empty-title">이전 미완료 항목이 없습니다</div>` +
          `<div class="r-empty-desc">밀린 일 없이 깔끔하게 하루를 시작할 수 있어요.</div>` +
        `</div>`
      );
    }

    const batchBar = items.length >= 2
      ? `<div class="r-section-bar">` +
          `<span class="r-section-lbl">미완료 ${items.length}건</span>` +
          `<button type="button" class="r-quiet-btn" data-r-am-migrate-all="1">남은 ${items.length}건 모두 &gt; 오늘로</button>` +
        `</div>`
      : '';

    const listHtml = items.map((t, idx) =>
      `<div class="r-item-card">` +
        `<div class="r-item-top">` +
          `<span class="r-item-txt">${t.priority ? '<span class="prio-star">*</span>' : ''}${escapeHtml(t.cleanText || t.text)}</span>` +
        `</div>` +
        `<div class="r-item-meta">` +
          `<span>${escapeHtml(t.sourceName)}</span>` +
          (t.context ? `<span class="r-ctx-tag ctx-tone ${CONTEXT_MAP[t.context]?.cls || ''}">@${escapeHtml(t.context)}</span>` : '') +
        `</div>` +
        `<div class="r-item-actions">` +
          `<button type="button" class="mig-btn primary" data-r-am-mig="today" data-r-idx="${idx}">&gt; 오늘(${escapeHtml(shortTarget)})</button>` +
          `<button type="button" class="mig-btn" data-r-am-mig="monthly" data-r-idx="${idx}">&lt; ${escapeHtml(ym)}</button>` +
          `<button type="button" class="mig-btn done" data-r-am-mig="done" data-r-idx="${idx}">× 완료</button>` +
          `<button type="button" class="mig-btn cancel" data-r-am-mig="cancel" data-r-idx="${idx}">~ 취소</button>` +
        `</div>` +
      `</div>`
    ).join('');

    return batchBar + `<div class="r-list">${listHtml}</div>`;
  }

  // ---- AM Step 2: Today's Schedule + Monthly One-Thing + Quick Add ----
  function renderAmStep2Context() {
    const targetYm = targetDate.slice(0, 7);
    const oneThing = extractMonthlyOneThing(getMonthlyContent(targetYm));
    const snap = extractDailyRoutineSnapshot(getDailyContent(targetDate), targetDate);

    const oneThingHtml = oneThing
      ? `<div class="r-onething-card">` +
          `<span class="r-onething-lbl">${Number(targetYm.slice(5, 7))}월 원씽</span>` +
          `<span class="r-onething-val">${escapeHtml(oneThing)}</span>` +
        `</div>`
      : '';

    const eventsHtml = snap.events.length
      ? snap.events.map((ev) =>
          `<div class="r-event-row"><span class="r-ev-glyph">○</span><span>${escapeHtml(ev.text)}</span></div>`
        ).join('')
      : `<div class="r-muted-note">등록된 일정이 없습니다. 아래에서 바로 추가할 수 있어요.</div>`;

    const ctxChipsHtml = CONTEXT_DEFS.map((c) =>
      `<button type="button" class="ctx-pill ctx-tone ${c.cls}${amAddCtx === c.key ? ' active' : ''}" data-r-add-ctx="${c.key}">@${c.key}</button>`
    ).join('');

    return (
      oneThingHtml +
      `<div class="r-block">` +
        `<div class="r-block-head">오늘 일정 · 핵심 (${snap.events.length})</div>` +
        `<div class="r-events-box">${eventsHtml}</div>` +
      `</div>` +
      `<div class="r-block">` +
        `<div class="r-block-head">오늘에 빠르게 추가 (현재 할 일 ${snap.topLevelOpenTasks.length}건)</div>` +
        `<div class="r-quick-box">` +
          `<div class="r-quick-row">` +
            `<button type="button" class="r-type-toggle" id="btnRoutineAddType" title="유형 전환 (• 할 일 / ○ 일정)">${amAddType === 'event' ? '○ 일정' : '• 할 일'}</button>` +
            `<input id="rAmQuickInput" class="r-quick-input" placeholder="${amAddType === 'event' ? '예: 14:00 치과 예약...' : '오늘 할 일 입력 후 Enter...'}" autocomplete="off" />` +
            `<button type="button" class="r-quick-submit" id="btnRoutineAmAdd">추가</button>` +
          `</div>` +
          (amAddType === 'todo'
            ? `<div class="r-ctx-row">${ctxChipsHtml}<button type="button" class="ctx-pill${amAddCtx === '' ? ' active' : ''}" data-r-add-ctx="">없음</button></div>`
            : '') +
        `</div>` +
      `</div>`
    );
  }

  // ---- AM Step 3: Top 1~3 Priorities (*) ----
  function renderAmStep3Priorities() {
    const snap = extractDailyRoutineSnapshot(getDailyContent(targetDate), targetDate);
    const tasks = sortPriorityFirst(snap.topLevelOpenTasks, (t) => t.priority);
    const prioCnt = snap.priorityCount;
    const overLimit = prioCnt > RECOMMENDED_PRIORITY_LIMIT;

    const statusBar =
      `<div class="r-prio-bar${overLimit ? ' is-warn' : ''}">` +
        `<span>오늘 핵심 <strong>${prioCnt} / ${RECOMMENDED_PRIORITY_LIMIT}</strong></span>` +
        `<span class="r-prio-hint">${overLimit ? '3개 이하로 좁히면 집중력이 올라가요' : (prioCnt > 0 ? '좋아요! 핵심이 정해졌어요' : '탭해서 오늘 꼭 끝낼 일 고르기')}</span>` +
      `</div>`;

    const listHtml = tasks.length
      ? tasks.map((t) =>
          `<button type="button" class="r-prio-row${t.priority ? ' is-priority' : ''}" data-r-toggle-prio="${t.lineIndex}">` +
            `<span class="r-prio-star" aria-hidden="true">${t.priority ? '★' : '☆'}</span>` +
            `<span class="r-prio-txt">${escapeHtml(t.cleanText)}</span>` +
            (t.context ? `<span class="r-ctx-tag ctx-tone ${CONTEXT_MAP[t.context]?.cls || ''}">@${escapeHtml(t.context)}</span>` : '') +
          `</button>`
        ).join('')
      : `<div class="r-muted-note">오늘 등록된 할 일이 없습니다. 아래에서 핵심 할 일을 바로 추가해 보세요.</div>`;

    const quickPrioAdd =
      `<div class="r-quick-row r-prio-quick">` +
        `<span class="r-prio-star is-accent" aria-hidden="true">★</span>` +
        `<input id="rAmPrioInput" class="r-quick-input" placeholder="오늘의 핵심(*) 바로 추가 후 Enter..." autocomplete="off" />` +
        `<button type="button" class="r-quick-submit" id="btnRoutineAddPrio">추가</button>` +
      `</div>`;

    return statusBar + `<div class="r-list">${listHtml}</div>` + quickPrioAdd;
  }

  // ---- PM Step 1: Wrap Up Today's Open Tasks ----
  function renderPmStep1Wrapup() {
    const snap = extractDailyRoutineSnapshot(getDailyContent(targetDate), targetDate);
    const nextDate = addDaysStr(targetDate, 1);
    const targetYm = targetDate.slice(0, 7);
    const open = sortPriorityFirst(snap.topLevelOpenTasks, (t) => t.priority);

    const summaryBar =
      `<div class="r-done-summary">` +
        `<span>오늘 완료 <strong>${snap.doneTasks.length}건</strong></span>` +
        `<span class="r-sep-dot">·</span>` +
        `<span>남은 할 일 <strong>${open.length}건</strong></span>` +
        (open.length >= 2
          ? `<button type="button" class="r-quiet-btn" data-r-pm-defer-all="1">남은 ${open.length}건 모두 &gt; 내일로</button>`
          : '') +
      `</div>`;

    if (!open.length) {
      return (
        summaryBar +
        `<div class="r-empty-card">` +
          `<div class="r-empty-ico">✓</div>` +
          `<div class="r-empty-title">남은 할 일이 모두 정리되었습니다</div>` +
          `<div class="r-empty-desc">오늘 하루 수고 많으셨어요. 습관 체크로 넘어갈까요?</div>` +
        `</div>`
      );
    }

    const listHtml = open.map((t) =>
      `<div class="r-item-card">` +
        `<div class="r-item-top">` +
          `<span class="r-item-txt">${t.priority ? '<span class="prio-star">*</span>' : ''}${escapeHtml(t.cleanText)}</span>` +
          (t.context ? `<span class="r-ctx-tag ctx-tone ${CONTEXT_MAP[t.context]?.cls || ''}">@${escapeHtml(t.context)}</span>` : '') +
        `</div>` +
        `<div class="r-item-actions">` +
          `<button type="button" class="mig-btn done" data-r-pm-act="done" data-r-line="${t.lineIndex}">× 완료</button>` +
          `<button type="button" class="mig-btn primary" data-r-pm-act="tomorrow" data-r-line="${t.lineIndex}">&gt; 내일(${escapeHtml(nextDate.slice(5))})</button>` +
          `<button type="button" class="mig-btn" data-r-pm-act="monthly" data-r-line="${t.lineIndex}">&lt; ${escapeHtml(targetYm)}</button>` +
          `<button type="button" class="mig-btn cancel" data-r-pm-act="cancel" data-r-line="${t.lineIndex}">~ 취소</button>` +
        `</div>` +
      `</div>`
    ).join('');

    return summaryBar + `<div class="r-list">${listHtml}</div>`;
  }

  // ---- PM Step 2: Habits + Bulk Duty Exemption (~) ----
  function renderPmStep2Habits() {
    const ym = targetDate.slice(0, 7);
    const day = Number(targetDate.slice(8, 10));
    const habits = habitsUi.getEffectiveHabitsForMonth(ym);
    const autoMap = habitsUi.getAutoStatusMapForDate(targetDate);
    const sum = summarizeHabitDay(habits, ym, day);

    const hasPendingAuto = habits.some((h) => h.auto && autoMap[h.auto] && getHabitCellState(h, ym, day) === 'empty');
    const canBulkExempt = sum.empty > 0;
    const canRevertExempt = !canBulkExempt && sum.skip > 0;

    const toolbarHtml =
      `<div class="r-habit-toolbar">` +
        `<div class="r-habit-stats">` +
          `<span>${escapeHtml(formatShortDateKo(targetDate))}</span>` +
          `<span class="r-sep-dot">·</span>` +
          `<span>완료 <strong>${sum.done}</strong></span>` +
          (sum.skip > 0 ? `<span class="r-sep-dot">·</span><span class="r-skip-cnt">면제 ~${sum.skip}</span>` : '') +
        `</div>` +
        `<div class="r-habit-bulk-acts">` +
          (hasPendingAuto
            ? `<button type="button" class="r-auto-btn" id="btnRoutineApplyAuto">✦ 자동 감지 반영</button>`
            : '') +
          (canBulkExempt
            ? `<button type="button" class="r-duty-btn" id="btnRoutineDutyExempt" title="완료하지 않은 습관을 모두 면제(~) 처리해 연속 기록을 보호합니다">🏥 당직 · 일괄 ~ 면제</button>`
            : (canRevertExempt
              ? `<button type="button" class="r-duty-btn is-revert" id="btnRoutineDutyRevert">↩ 일괄 면제 해제</button>`
              : '')) +
        `</div>` +
      `</div>`;

    const wColors = normalizeWorkoutColors(habitsUi.getWorkoutColors?.());
    const rowsHtml = habits.map((h, idx) => {
      const st = getHabitCellState(h, ym, day);
      const isRest = st === 'rest';
      const isDone = st === 'done';
      const isSkip = st === 'skip';
      const autoHit = Boolean(h.auto && autoMap[h.auto]);
      const ruleLbl = formatRuleLabel(h.rule, h.weeklyTarget);
      const isWorkout = isWorkoutHabit(h);
      const wCodes = isWorkout ? normalizeWorkoutCodes(h.details?.get?.(day) || []) : [];

      let stateBadge = '';
      if (isWorkout && wCodes.length > 0) {
        stateBadge = `<span class="r-w-badges">` + wCodes.map((c) => (
          `<span class="w-yr-badge" style="color:${escapeAttr(wColors[c])};background:${hexToRgba(wColors[c], 0.14)};border-color:${hexToRgba(wColors[c], 0.36)}">` +
            renderWorkoutSvg(c, wColors[c], 12) +
            `<span>${escapeHtml(WORKOUT_MAP[c].name)}</span>` +
          `</span>`
        )).join('') + `</span>`;
      } else if (isDone) {
        stateBadge = `<span class="r-h-badge done">${autoHit ? '✦ 완료' : '✓ 완료'}</span>`;
      } else if (isSkip) {
        stateBadge = `<span class="r-h-badge skip">~ 면제</span>`;
      } else if (isRest) {
        stateBadge = `<span class="r-h-badge rest">휴무</span>`;
      } else {
        stateBadge = autoHit ? `<span class="r-h-badge auto">✦ 감지됨</span>` : `<span class="r-h-badge empty">${isWorkout ? '종목 선택' : '미완료'}</span>`;
      }

      return (
        `<div class="r-habit-row ${st}">` +
          `<button type="button" class="r-habit-main" data-r-habit-toggle="${idx}"${isWorkout ? ' data-r-workout="1"' : ''} ${isRest ? 'disabled' : ''}>` +
            `<span class="r-h-emoji">${escapeHtml(h.emoji)}</span>` +
            `<span class="r-h-info">` +
              `<span class="r-h-name">${escapeHtml(h.name)}</span>` +
              `<span class="r-h-rule">${escapeHtml(ruleLbl)}</span>` +
            `</span>` +
            stateBadge +
          `</button>` +
          `<button type="button" class="r-habit-skip-btn${isSkip ? ' active' : ''}" data-r-habit-skip="${idx}" ${isRest ? 'disabled' : ''} title="당직·여행 등 면제(~) 토글">~</button>` +
        `</div>`
      );
    }).join('');

    return (
      toolbarHtml +
      `<div class="r-habit-list">${rowsHtml}</div>` +
      `<p class="r-habit-note">완료된 습관은 그대로 보존되며, <code>~</code> 면제는 달성률 분모와 연속 기록(스트릭)을 보호합니다.</p>`
    );
  }

  // ---- PM Step 3: Write-First Reflection ----
  function renderPmStep3Reflect() {
    const snap = extractDailyRoutineSnapshot(getDailyContent(targetDate), targetDate);
    const promptChips = REFLECTION_PROMPTS.map((p) =>
      `<button type="button" class="r-prompt-chip" data-r-prompt-prefix="${escapeAttr(p.prefix)}">＋ ${escapeHtml(p.label)}</button>`
    ).join('');

    const existingHtml = snap.reflections.length
      ? `<div class="r-existing-reflect">` +
          `<div class="r-existing-lbl">오늘 이미 기록된 메모 · 회고 (${snap.reflections.length})</div>` +
          snap.reflections.map((r) => `<div class="r-existing-line">– ${escapeHtml(r.text)}</div>`).join('') +
        `</div>`
      : '';

    return (
      `<div class="r-write-first">` +
        `<textarea id="rReflectInput" class="r-reflect-ta" rows="4" placeholder="오늘 하루, 한 줄만 자유롭게 남겨보세요... (비워두고 마무리해도 괜찮습니다)">${escapeHtml(reflectDraft)}</textarea>` +
        `<div class="r-prompt-row">${promptChips}</div>` +
        `<div class="r-reflect-hint">저장 위치: <code>bujo/daily/${escapeHtml(targetDate)}.md</code> · <code>## 메모 · 회고</code> (작성 시 ✍️ PM 회고 자동 체크)</div>` +
      `</div>` +
      existingHtml
    );
  }

  // ============================================================
  // Actions (AM / PM Steps)
  // ============================================================
  async function handleAmMigrateOne(act, idx) {
    const vault = getVault();
    const items = filterMigrationTasksBeforeDate(vault?.migrationTasks || [], targetDate);
    const task = items[idx];
    if (!task) return;

    await withFileLock(task.path, async () => {
      const ym = targetDate.slice(0, 7);
      const srcRaw = storage.filesMap.get(task.path);
      if (typeof srcRaw !== 'string') return;
      const srcArr = srcRaw.split(/\r?\n/);
      if (task.lineIndex < 0 || task.lineIndex >= srcArr.length) return;

      if (act === 'today') {
        const block = extractBulletBlock(srcArr, task.lineIndex);
        block[0] = `- [ ] ${task.priority ? '* ' : ''}${task.text}`;
        const addRes = await appendEntryToFile(`bujo/daily/${targetDate}.md`, block, {
          secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
          createTemplateFn: () => newDailyTemplate(targetDate)
        });
        if (!addRes || !addRes.ok) return;
        const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'migrated');
        if (nextSrc) {
          await persistFile(task.path, nextSrc.join('\n'), { commitMsg: `bujo: migrate task to ${targetDate}` });
        }
        showToast(`오늘(${targetDate.slice(5)})로 이월했습니다.`);
      } else if (act === 'monthly') {
        const block = extractBulletBlock(srcArr, task.lineIndex);
        block[0] = `- [ ] ${task.priority ? '* ' : ''}${task.text}`;
        const fut = storage.filesMap.get('bujo/future.md') || '';
        const addRes = await appendEntryToFile(`bujo/${ym}.md`, block, {
          secRegex: /^이달의\s*할\s*일$/, fallbackHeading: '## 이달의 할 일',
          createTemplateFn: () => newMonthlyTemplate(ym, fut, habitsUi.findLatestMonthlyContent(ym))
        });
        if (!addRes || !addRes.ok) return;
        const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'scheduled');
        if (nextSrc) {
          await persistFile(task.path, nextSrc.join('\n'), { commitMsg: `bujo: schedule task to ${ym}` });
        }
        showToast(`${ym} 월간 로그로 옮겼습니다.`);
      } else if (act === 'done') {
        const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'done');
        if (nextSrc) {
          await persistFile(task.path, nextSrc.join('\n'), { commitMsg: 'bujo: complete task in AM routine' });
          showToast('완료 처리했습니다.');
        }
      } else if (act === 'cancel') {
        const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'canceled');
        if (nextSrc) {
          await persistFile(task.path, nextSrc.join('\n'), { commitMsg: 'bujo: cancel task in AM routine' });
          showToast('취소(~) 처리했습니다.');
        }
      }
    });

    renderRoutineModal();
    refreshActiveView();
  }

  async function handleAmMigrateAllToday() {
    const vault = getVault();
    const items = filterMigrationTasksBeforeDate(vault?.migrationTasks || [], targetDate);
    if (!items.length) return;

    // Group by source file and collect blocks
    const bySource = new Map();
    const combinedBlocks = [];
    for (const t of items) {
      const raw = storage.filesMap.get(t.path);
      if (typeof raw !== 'string') continue;
      const lines = raw.split(/\r?\n/);
      if (t.lineIndex < 0 || t.lineIndex >= lines.length) continue;
      const blk = extractBulletBlock(lines, t.lineIndex);
      blk[0] = `- [ ] ${t.priority ? '* ' : ''}${t.text}`;
      combinedBlocks.push(...blk);
      if (!bySource.has(t.path)) bySource.set(t.path, []);
      bySource.get(t.path).push(t.lineIndex);
    }
    if (!combinedBlocks.length) return;

    const addRes = await appendEntryToFile(`bujo/daily/${targetDate}.md`, combinedBlocks, {
      secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
      createTemplateFn: () => newDailyTemplate(targetDate)
    });
    if (!addRes || !addRes.ok) return;

    for (const [srcPath, indices] of bySource.entries()) {
      await withFileLock(srcPath, async () => {
        const raw = storage.filesMap.get(srcPath);
        if (typeof raw !== 'string') return;
        let arr = raw.split(/\r?\n/);
        const sortedDesc = [...new Set(indices)].sort((a, b) => b - a);
        for (const li of sortedDesc) {
          const next = setBulletStatusAndMove(arr, li, 'migrated');
          if (next) arr = next;
        }
        await persistFile(srcPath, arr.join('\n'), { commitMsg: `bujo: batch migrate to ${targetDate}` });
      });
    }

    showToast(`${items.length}건을 오늘(${targetDate.slice(5)})로 일괄 이월했습니다.`);
    renderRoutineModal();
    refreshActiveView();
  }

  async function handleAmQuickAdd(forcePriority = false) {
    const inp = document.getElementById(forcePriority ? 'rAmPrioInput' : 'rAmQuickInput');
    const raw = (inp?.value || '').trim();
    if (!raw) return;

    const isEvent = !forcePriority && amAddType === 'event';
    let mdLine;
    if (isEvent) {
      mdLine = `- \`○\` ${raw}`;
    } else {
      let body = raw;
      if (!extractContextTag(body) && amAddCtx) {
        body = `${body} @${amAddCtx}`;
      }
      mdLine = forcePriority ? `- [ ] * ${body}` : `- [ ] ${body}`;
    }

    const res = await appendEntryToFile(`bujo/daily/${targetDate}.md`, [mdLine], {
      secRegex: isEvent ? /^일정\s*·\s*핵심$/ : /^할\s*일$/,
      fallbackHeading: isEvent ? '## 일정 · 핵심' : '## 할 일',
      createTemplateFn: () => newDailyTemplate(targetDate)
    });
    if (res && res.ok) {
      if (inp) inp.value = '';
      showToast(forcePriority ? '오늘의 핵심(*)에 추가했습니다.' : (isEvent ? '오늘 일정에 추가했습니다.' : '오늘 할 일에 추가했습니다.'));
      renderRoutineModal();
      refreshActiveView();
      setTimeout(() => document.getElementById(forcePriority ? 'rAmPrioInput' : 'rAmQuickInput')?.focus(), 30);
    }
  }

  async function handleToggleTodayPriority(lineIndex) {
    const rel = `bujo/daily/${targetDate}.md`;
    await withFileLock(rel, async () => {
      const content = getDailyContent(targetDate);
      if (!content) return;
      const arr = content.split(/\r?\n/);
      if (lineIndex < 0 || lineIndex >= arr.length) return;
      const nextLine = togglePriorityLine(arr[lineIndex]);
      if (!nextLine) return;
      arr[lineIndex] = nextLine;
      const res = await persistFile(rel, arr.join('\n'), { commitMsg: 'bujo: toggle AM priority' });
      if (res && res.ok) {
        renderRoutineModal();
        refreshActiveView();
      }
    });
  }

  async function handlePmTaskAction(act, lineIndex) {
    const rel = `bujo/daily/${targetDate}.md`;
    const nextDate = addDaysStr(targetDate, 1);
    const targetYm = targetDate.slice(0, 7);

    await withFileLock(rel, async () => {
      const content = getDailyContent(targetDate);
      if (!content) return;
      const arr = content.split(/\r?\n/);
      if (lineIndex < 0 || lineIndex >= arr.length) return;
      const origLine = arr[lineIndex] || '';
      const parsed = parseBulletLine(origLine);
      if (!parsed) return;

      if (act === 'done') {
        const nextArr = setBulletStatusAndMove(arr, lineIndex, 'done');
        if (nextArr) {
          const r = await persistFile(rel, nextArr.join('\n'), { commitMsg: 'bujo: complete task in PM routine' });
          if (r && r.ok) {
            showToast('완료 처리했습니다.');
            await maybeScheduleRecurringTask(rel, origLine, nextArr);
          }
        }
      } else if (act === 'tomorrow') {
        const blk = extractBulletBlock(arr, lineIndex);
        blk[0] = `- [ ] ${parsed.priority ? '* ' : ''}${parsed.text}`;
        const addRes = await appendEntryToFile(`bujo/daily/${nextDate}.md`, blk, {
          secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
          createTemplateFn: () => newDailyTemplate(nextDate)
        });
        if (!addRes || !addRes.ok) return;
        const nextArr = setBulletStatusAndMove(arr, lineIndex, 'migrated');
        if (nextArr) {
          await persistFile(rel, nextArr.join('\n'), { commitMsg: `bujo: defer task to ${nextDate}` });
        }
        showToast(`내일(${nextDate.slice(5)})로 이월했습니다.`);
      } else if (act === 'monthly') {
        const blk = extractBulletBlock(arr, lineIndex);
        blk[0] = `- [ ] ${parsed.priority ? '* ' : ''}${parsed.text}`;
        const fut = storage.filesMap.get('bujo/future.md') || '';
        const addRes = await appendEntryToFile(`bujo/${targetYm}.md`, blk, {
          secRegex: /^이달의\s*할\s*일$/, fallbackHeading: '## 이달의 할 일',
          createTemplateFn: () => newMonthlyTemplate(targetYm, fut, habitsUi.findLatestMonthlyContent(targetYm))
        });
        if (!addRes || !addRes.ok) return;
        const nextArr = setBulletStatusAndMove(arr, lineIndex, 'scheduled');
        if (nextArr) {
          await persistFile(rel, nextArr.join('\n'), { commitMsg: `bujo: schedule task to ${targetYm}` });
        }
        showToast(`${targetYm} 월간 로그로 옮겼습니다.`);
      } else if (act === 'cancel') {
        const nextArr = setBulletStatusAndMove(arr, lineIndex, 'canceled');
        if (nextArr) {
          await persistFile(rel, nextArr.join('\n'), { commitMsg: 'bujo: cancel task in PM routine' });
          showToast('취소(~) 처리했습니다.');
        }
      }
    });

    renderRoutineModal();
    refreshActiveView();
  }

  async function handlePmDeferAllTomorrow() {
    const rel = `bujo/daily/${targetDate}.md`;
    const nextDate = addDaysStr(targetDate, 1);

    await withFileLock(rel, async () => {
      const content = getDailyContent(targetDate);
      if (!content) return;
      const snap = extractDailyRoutineSnapshot(content, targetDate);
      const open = snap.topLevelOpenTasks;
      if (!open.length) return;

      let arr = content.split(/\r?\n/);
      const combined = [];
      for (const t of open) {
        const blk = extractBulletBlock(arr, t.lineIndex);
        blk[0] = `- [ ] ${t.priority ? '* ' : ''}${t.text}`;
        combined.push(...blk);
      }

      const addRes = await appendEntryToFile(`bujo/daily/${nextDate}.md`, combined, {
        secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
        createTemplateFn: () => newDailyTemplate(nextDate)
      });
      if (!addRes || !addRes.ok) return;

      const sortedDesc = open.map((t) => t.lineIndex).sort((a, b) => b - a);
      for (const li of sortedDesc) {
        const nextArr = setBulletStatusAndMove(arr, li, 'migrated');
        if (nextArr) arr = nextArr;
      }
      await persistFile(rel, arr.join('\n'), { commitMsg: `bujo: defer remaining tasks to ${nextDate}` });
      showToast(`남은 ${open.length}건을 내일(${nextDate.slice(5)})로 이월했습니다.`);
    });

    renderRoutineModal();
    refreshActiveView();
  }

  async function handlePmHabitToggle(idx, mode) {
    const ym = targetDate.slice(0, 7);
    const day = Number(targetDate.slice(8, 10));
    await habitsUi.mutateMonthlyHabits(ym, (habits) => {
      const h = habits[idx];
      if (!h || isRestDay(h, ym, day)) return false;
      if (mode === 'skip') {
        if (h.skip.has(day)) {
          h.skip.delete(day);
        } else {
          h.done.delete(day);
          if (h.details) h.details.delete(day);
          h.skip.add(day);
          if (h.auto) habitsUi.setAutoHabitDismissed(h.auto, targetDate, true);
        }
      } else {
        if (h.done.has(day)) {
          h.done.delete(day);
          if (h.details) h.details.delete(day);
          if (h.auto) habitsUi.setAutoHabitDismissed(h.auto, targetDate, true);
        } else {
          h.skip.delete(day);
          h.done.add(day);
          if (h.auto) habitsUi.setAutoHabitDismissed(h.auto, targetDate, false);
        }
      }
      return habits;
    }, `bujo: routine habit ${targetDate}`);

    renderRoutineModal();
  }

  async function handleDutyExemptAll() {
    const ym = targetDate.slice(0, 7);
    const day = Number(targetDate.slice(8, 10));
    let count = 0;
    await habitsUi.mutateMonthlyHabits(ym, (habits) => {
      const res = applyDutyExemptAll(habits, ym, day);
      count = res.changedCount;
      if (!count) return false;
      for (const h of habits) {
        if (h.auto && h.skip.has(day)) habitsUi.setAutoHabitDismissed(h.auto, targetDate, true);
      }
      return habits;
    }, `bujo: duty exempt habits ${targetDate}`);

    if (count > 0) {
      showToast(`당직 면제(~) ${count}건 일괄 적용 · 연속 기록이 보호됩니다.`);
      renderRoutineModal();
    }
  }

  async function handleDutyRevertAll() {
    const ym = targetDate.slice(0, 7);
    const day = Number(targetDate.slice(8, 10));
    let count = 0;
    await habitsUi.mutateMonthlyHabits(ym, (habits) => {
      const res = revertDutyExemptAll(habits, ym, day);
      count = res.revertedCount;
      if (!count) return false;
      return habits;
    }, `bujo: revert duty exempt ${targetDate}`);

    if (count > 0) {
      showToast(`일괄 면제 ${count}건을 해제했습니다.`);
      renderRoutineModal();
    }
  }

  async function handleApplyAutoHabits() {
    const ym = targetDate.slice(0, 7);
    const day = Number(targetDate.slice(8, 10));
    const autoMap = habitsUi.getAutoStatusMapForDate(targetDate);
    let applied = 0;
    await habitsUi.mutateMonthlyHabits(ym, (habits) => {
      for (const h of habits) {
        if (h.auto && autoMap[h.auto] && getHabitCellState(h, ym, day) === 'empty') {
          h.skip.delete(day);
          h.done.add(day);
          habitsUi.setAutoHabitDismissed(h.auto, targetDate, false);
          applied++;
        }
      }
      return applied > 0 ? habits : false;
    }, `bujo: apply auto habits ${targetDate}`);

    if (applied > 0) {
      showToast(`✦ 자동 감지 ${applied}건이 반영되었습니다.`);
      renderRoutineModal();
    }
  }

  async function finishRoutine() {
    if (busy) return;
    busy = true;
    renderRoutineModal();
    try {
      const rel = `bujo/daily/${targetDate}.md`;
      if (phase === 'am') {
        if (!storage.filesMap.has(rel)) {
          await persistFile(rel, newDailyTemplate(targetDate), { commitMsg: `bujo: create daily ${targetDate}` });
        }
        markRoutineFlag('done', 'am', targetDate);
        const snap = extractDailyRoutineSnapshot(getDailyContent(targetDate), targetDate);
        closeRoutineModal();
        await openFile(rel);
        showToast(snap.priorityCount > 0
          ? `☀ 아침 루틴 완료! 오늘 핵심 ${snap.priorityCount}개에 집중해 봐요.`
          : '☀ 아침 루틴을 마쳤습니다. 좋은 하루 보내세요!');
      } else {
        const ta = document.getElementById('rReflectInput');
        if (ta) reflectDraft = ta.value;
        const mdLines = formatReflectionLines(reflectDraft);
        if (mdLines.length > 0) {
          const res = await appendEntryToFile(rel, mdLines, {
            secRegex: /^메모(?:\s*·\s*회고)?$/,
            fallbackHeading: '## 메모 · 회고',
            createTemplateFn: () => newDailyTemplate(targetDate)
          });
          if (!res || !res.ok) return;
          // Ensure PM habit auto-checks cleanly if not skipped/rest
          habitsUi.setAutoHabitDismissed('pm', targetDate, false);
          await habitsUi.maybeAutoCheckHabitAfterSave(rel, getDailyContent(targetDate));
        }
        markRoutineFlag('done', 'pm', targetDate);
        closeRoutineModal();
        if (storage.filesMap.has(rel)) {
          await openFile(rel);
        } else {
          refreshActiveView();
        }
        showToast(`☾ ${formatShortDateKo(targetDate)} 저녁 루틴 완료! 편안한 밤 되세요.`);
      }
    } finally {
      busy = false;
      syncRoutineTriggerLabel();
    }
  }

  // ============================================================
  // Event Binding
  // ============================================================
  function bindRoutineEvents() {
    syncRoutineTriggerLabel();

    document.getElementById('btnRoutine')?.addEventListener('click', () => openRoutineModal());
    document.getElementById('btnMenuRoutine')?.addEventListener('click', () => {
      document.getElementById('moreMenuWrap')?.classList.remove('open');
      document.getElementById('btnMoreMenu')?.setAttribute('aria-expanded', 'false');
      openRoutineModal();
    });
    document.getElementById('btnCloseRoutine')?.addEventListener('click', closeRoutineModal);
    document.getElementById('routineModal')?.addEventListener('click', (e) => {
      if (e.target.id === 'routineModal') closeRoutineModal();
    });

    // Mode tabs (AM / PM)
    document.getElementById('routinePhaseTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r-phase]');
      if (!btn || busy) return;
      const nextPhase = btn.dataset.rPhase;
      if (nextPhase === phase) return;
      const ctx = getRoutineContextNow();
      phase = nextPhase;
      stepIdx = 0;
      if (phase === 'pm' && ctx.isAfterMidnight) {
        targetDate = ctx.targetDate;
        isAfterMidnight = true;
      } else {
        targetDate = ctx.calendarToday;
        isAfterMidnight = false;
      }
      renderRoutineModal();
    });

    // Yesterday <-> Today switch in header
    document.getElementById('routineDateMeta')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r-switch-date]');
      if (!btn || busy) return;
      const nextDate = btn.dataset.rSwitchDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
      const ctx = getRoutineContextNow();
      targetDate = nextDate;
      isAfterMidnight = ctx.isAfterMidnight && targetDate === ctx.targetDate;
      renderRoutineModal();
      focusActiveStepInput();
    });

    // Stepper tabs
    document.getElementById('routineStepper')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r-step]');
      if (!btn || busy) return;
      if (phase === 'pm' && stepIdx === 2) {
        const ta = document.getElementById('rReflectInput');
        if (ta) reflectDraft = ta.value;
      }
      stepIdx = Number(btn.dataset.rStep) || 0;
      renderRoutineModal();
      focusActiveStepInput();
    });

    // Footer Prev / Next / Finish
    document.getElementById('btnRoutinePrev')?.addEventListener('click', () => {
      if (busy || stepIdx <= 0) return;
      if (phase === 'pm' && stepIdx === 2) {
        const ta = document.getElementById('rReflectInput');
        if (ta) reflectDraft = ta.value;
      }
      stepIdx -= 1;
      renderRoutineModal();
      focusActiveStepInput();
    });

    document.getElementById('btnRoutineNext')?.addEventListener('click', () => {
      if (busy) return;
      if (stepIdx < 2) {
        stepIdx += 1;
        renderRoutineModal();
        focusActiveStepInput();
      } else {
        void finishRoutine();
      }
    });

    // Delegated body events
    const bodyEl = document.getElementById('routineBody');
    bodyEl?.addEventListener('click', (e) => {
      if (busy) return;

      const amMig = e.target.closest('[data-r-am-mig]');
      if (amMig) { void handleAmMigrateOne(amMig.dataset.rAmMig, Number(amMig.dataset.rIdx)); return; }

      if (e.target.closest('[data-r-am-migrate-all]')) { void handleAmMigrateAllToday(); return; }

      if (e.target.closest('#btnRoutineAddType')) {
        amAddType = amAddType === 'todo' ? 'event' : 'todo';
        renderRoutineModal();
        setTimeout(() => document.getElementById('rAmQuickInput')?.focus(), 20);
        return;
      }

      const ctxChip = e.target.closest('[data-r-add-ctx]');
      if (ctxChip) {
        amAddCtx = ctxChip.dataset.rAddCtx || '';
        renderRoutineModal();
        setTimeout(() => document.getElementById('rAmQuickInput')?.focus(), 20);
        return;
      }

      if (e.target.closest('#btnRoutineAmAdd')) { void handleAmQuickAdd(false); return; }
      if (e.target.closest('#btnRoutineAddPrio')) { void handleAmQuickAdd(true); return; }

      const prioRow = e.target.closest('[data-r-toggle-prio]');
      if (prioRow) { void handleToggleTodayPriority(Number(prioRow.dataset.rTogglePrio)); return; }

      const pmAct = e.target.closest('[data-r-pm-act]');
      if (pmAct) { void handlePmTaskAction(pmAct.dataset.rPmAct, Number(pmAct.dataset.rLine)); return; }

      if (e.target.closest('[data-r-pm-defer-all]')) { void handlePmDeferAllTomorrow(); return; }

      const hToggle = e.target.closest('[data-r-habit-toggle]');
      if (hToggle && !hToggle.disabled) {
        const idx = Number(hToggle.dataset.rHabitToggle);
        if (hToggle.dataset.rWorkout === '1' && typeof habitsUi.openWorkoutPicker === 'function') {
          habitsUi.openWorkoutPicker({
            ym: targetDate.slice(0, 7),
            day: Number(targetDate.slice(8, 10)),
            habitIdx: idx,
            onSaved: () => renderRoutineModal()
          });
          return;
        }
        void handlePmHabitToggle(idx, 'done');
        return;
      }

      const hSkip = e.target.closest('[data-r-habit-skip]');
      if (hSkip && !hSkip.disabled) { void handlePmHabitToggle(Number(hSkip.dataset.rHabitSkip), 'skip'); return; }

      if (e.target.closest('#btnRoutineDutyExempt')) { void handleDutyExemptAll(); return; }
      if (e.target.closest('#btnRoutineDutyRevert')) { void handleDutyRevertAll(); return; }
      if (e.target.closest('#btnRoutineApplyAuto')) { void handleApplyAutoHabits(); return; }

      const promptChip = e.target.closest('[data-r-prompt-prefix]');
      if (promptChip) {
        const ta = document.getElementById('rReflectInput');
        if (!ta) return;
        const prefix = promptChip.dataset.rPromptPrefix || '';
        const cur = ta.value;
        const sep = cur.trim() && !cur.endsWith('\n') ? '\n' : '';
        ta.value = cur + sep + prefix;
        reflectDraft = ta.value;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    });

    bodyEl?.addEventListener('input', (e) => {
      if (e.target?.id === 'rReflectInput') {
        reflectDraft = e.target.value;
      }
    });

    bodyEl?.addEventListener('keydown', (e) => {
      if (e.target?.id === 'rAmQuickInput' && e.key === 'Enter') {
        e.preventDefault();
        void handleAmQuickAdd(false);
      } else if (e.target?.id === 'rAmPrioInput' && e.key === 'Enter') {
        e.preventDefault();
        void handleAmQuickAdd(true);
      } else if (e.target?.id === 'rReflectInput' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void finishRoutine();
      }
    });
  }

  return {
    openRoutineModal,
    closeRoutineModal,
    isRoutineOpen: () => isOpen,
    syncRoutineTriggerLabel,
    buildQuietRoutineBarInfo,
    bindQuietRoutineBar,
    bindRoutineEvents
  };
}
