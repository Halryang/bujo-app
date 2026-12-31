// Habit Tracker UI Controller (Daily 1-row emoji strip, Monthly Grid / Mobile Cards, Modal, Auto-Check).

import { addDaysStr, newMonthlyTemplate, todayStr } from './bujo-core.js';
import {
  DEFAULT_HABITS, buildMonthWeeks, cloneHabitDefs,
  detectPmReflectionCompleted, detectQtCompleted,
  formatRuleLabel, getHabitCellState, getWeekIndexForDay,
  isRestDay, parseHabitsFromMonthly, renderDailyHabitStripHtml,
  upsertHabitsInMonthly
} from './habits.js';
import { isNarrowViewport, openConfirmDialog, showToast } from './ui-helpers.js';

export function createHabitsUiController({ storage, withFileLock, persistFile, getState, renderCanvas, openFile }) {
  let habitDailyOffset = 0; // 0 = viewed daily date, -1 = previous day
  let habitSkipMode = false;
  const habitMobileWeekByMonth = new Map(); // ym -> weekIdx
  const dismissedAutoHabits = new Set(); // `${auto}:${YYYY-MM-DD}`
  let scrollToHabitsOnOpen = false;
  let editingHabitCtx = null; // { ym, index } | null
  let habitToastMsg = '';
  let habitToastTone = 'green';
  let habitToastTimer = null;

  function findLatestMonthlyContent(excludeYm = '') {
    const candidates = [];
    for (const [rel, content] of storage.filesMap.entries()) {
      const m = rel.match(/^bujo\/(\d{4}-\d{2})\.md$/i);
      if (!m || m[1] === excludeYm) continue;
      if (parseHabitsFromMonthly(content, m[1]).length > 0) {
        candidates.push({ ym: m[1], content });
      }
    }
    candidates.sort((a, b) => b.ym.localeCompare(a.ym));
    return candidates[0]?.content || '';
  }

  function getEffectiveHabitsForMonth(ym) {
    const monthlyContent = storage.filesMap.get(`bujo/${ym}.md`);
    if (monthlyContent) {
      const parsed = parseHabitsFromMonthly(monthlyContent, ym);
      if (parsed.length > 0) return parsed;
    }
    const latest = findLatestMonthlyContent(ym);
    if (latest) {
      const carried = parseHabitsFromMonthly(latest, ym);
      if (carried.length > 0) return cloneHabitDefs(carried);
    }
    return cloneHabitDefs(DEFAULT_HABITS);
  }

  function getAutoStatusMapForDate(dateStr) {
    const st = getState();
    const qtContent = storage.filesMap.get(`bujo/qt/${dateStr}.md`) || '';
    const dailyContent = (st.currentPath === `bujo/daily/${dateStr}.md`)
      ? st.currentContent
      : (storage.filesMap.get(`bujo/daily/${dateStr}.md`) || '');
    return {
      qt: detectQtCompleted(qtContent),
      pm: detectPmReflectionCompleted(dailyContent)
    };
  }

  function setHabitInlineToast(msg, tone = 'green') {
    habitToastMsg = msg;
    habitToastTone = tone;
    clearTimeout(habitToastTimer);
    const el = document.getElementById('habitInlineToast');
    if (el) {
      el.textContent = (tone === 'amber' ? '~ ' : '✓ ') + msg;
      el.classList.toggle('amber', tone === 'amber');
      el.classList.add('show');
    }
    habitToastTimer = setTimeout(() => {
      habitToastMsg = '';
      const cur = document.getElementById('habitInlineToast');
      if (cur) cur.classList.remove('show');
    }, 2600);
  }

  function buildDailyHabitStripMarkup(dailyDateStr, todayStrVal) {
    const st = getState();
    const targetDateStr = addDaysStr(dailyDateStr, habitDailyOffset);
    const targetYm = targetDateStr.slice(0, 7);
    const habits = getEffectiveHabitsForMonth(targetYm);
    const autoStatusMap = getAutoStatusMapForDate(targetDateStr);
    return renderDailyHabitStripHtml({
      habits,
      targetDateStr,
      dailyDateStr,
      todayStrVal,
      offset: habitDailyOffset,
      skipMode: habitSkipMode,
      isMobile: isNarrowViewport(),
      autoStatusMap,
      toastMsg: habitToastMsg,
      toastTone: habitToastTone,
      readonly: st.currentReadonly
    });
  }

  async function mutateMonthlyHabits(targetYm, mutatorFn, commitMsg = '') {
    const monthlyPath = `bujo/${targetYm}.md`;
    return withFileLock(monthlyPath, async () => {
      const st = getState();
      let baseContent = storage.filesMap.get(monthlyPath);
      if (monthlyPath === st.currentPath && st.currentContent) {
        baseContent = st.currentContent;
      }
      if (!baseContent) {
        const fut = storage.filesMap.get('bujo/future.md') || '';
        baseContent = newMonthlyTemplate(targetYm, fut, findLatestMonthlyContent(targetYm));
      }
      const habits = parseHabitsFromMonthly(baseContent, targetYm);
      const working = habits.length > 0 ? habits : getEffectiveHabitsForMonth(targetYm);
      const result = mutatorFn(working);
      if (result === false) return { ok: false, aborted: true };
      const nextHabits = Array.isArray(result) ? result : working;
      const nextContent = upsertHabitsInMonthly(baseContent, nextHabits);
      if (nextContent === baseContent && storage.filesMap.has(monthlyPath)) {
        return { ok: true, unchanged: true };
      }
      const res = await persistFile(monthlyPath, nextContent, {
        commitMsg: commitMsg || `bujo: update habits ${targetYm}`,
        silentIfNotCurrent: monthlyPath !== st.currentPath,
        skipHabitAutoHook: true
      });
      const latestSt = getState();
      if (res && res.ok && !latestSt.rawMode && latestSt.viewMode === 'file') {
        if (latestSt.currentPath === monthlyPath || /^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(latestSt.currentPath)) {
          renderCanvas();
        }
      }
      return res;
    });
  }

  async function maybeAutoCheckHabitAfterSave(relPath, content) {
    let autoType = '';
    let dateStr = '';
    const qtMatch = relPath.match(/^bujo\/qt\/(\d{4}-\d{2}-\d{2})\.md$/i);
    const dailyMatch = relPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);

    if (qtMatch && detectQtCompleted(content)) {
      autoType = 'qt';
      dateStr = qtMatch[1];
    } else if (dailyMatch && detectPmReflectionCompleted(content)) {
      autoType = 'pm';
      dateStr = dailyMatch[1];
    } else {
      return;
    }

    if (dismissedAutoHabits.has(`${autoType}:${dateStr}`)) return;
    const ym = dateStr.slice(0, 7);
    const day = Number(dateStr.slice(8, 10));
    const today = storage.lastTreeInfo.today || todayStr();
    const monthlyPath = `bujo/${ym}.md`;
    if (!storage.filesMap.has(monthlyPath) && ym !== today.slice(0, 7)) return;

    let checkedHabit = null;
    await mutateMonthlyHabits(ym, (habits) => {
      const h = habits.find((x) => x.auto === autoType);
      if (!h) return false;
      if (getHabitCellState(h, ym, day) !== 'empty') return false;
      h.skip.delete(day);
      h.done.add(day);
      checkedHabit = h;
      return habits;
    }, `bujo: auto-check ${autoType} habit ${dateStr}`);

    if (checkedHabit) {
      const srcLabel = autoType === 'qt' ? 'QT 기록 감지' : '회고 작성 감지';
      const msg = `${srcLabel} → ${checkedHabit.emoji} ${checkedHabit.name} 자동 체크`;
      if (/^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(getState().currentPath)) {
        setHabitInlineToast(msg, 'green');
      } else {
        showToast(`✦ ${msg}`);
      }
    }
  }

  function bindHabitInteractions(canvas) {
    const st = getState();
    const strip = canvas.querySelector('#dailyHabitStrip');
    if (strip) {
      const toggleDayState = async (idx, targetYm, day, mode) => {
        const mNum = Number(targetYm.slice(5, 7));
        const dStr = `${targetYm}-${String(day).padStart(2, '0')}`;
        let feedback = null;
        await mutateMonthlyHabits(targetYm, (habits) => {
          const h = habits[idx];
          if (!h) return false;
          if (isRestDay(h, targetYm, day)) {
            feedback = { msg: `${h.emoji} ${h.name} · 자동 휴무`, tone: 'amber' };
            return false;
          }
          if (mode === 'skip') {
            if (h.skip.has(day)) {
              h.skip.delete(day);
              feedback = { msg: `${h.emoji} ${h.name} · ${mNum}/${day} 면제 해제`, tone: 'green' };
            } else {
              h.done.delete(day);
              h.skip.add(day);
              if (h.auto) dismissedAutoHabits.add(`${h.auto}:${dStr}`);
              feedback = { msg: `${h.emoji} ${h.name} · ${mNum}/${day} 면제(스트릭 보호)`, tone: 'amber' };
            }
          } else {
            if (h.done.has(day)) {
              h.done.delete(day);
              if (h.auto) dismissedAutoHabits.add(`${h.auto}:${dStr}`);
              feedback = { msg: `${h.emoji} ${h.name} · ${mNum}/${day} 완료 해제`, tone: 'green' };
            } else {
              h.skip.delete(day);
              h.done.add(day);
              if (h.auto) dismissedAutoHabits.delete(`${h.auto}:${dStr}`);
              feedback = { msg: `${h.emoji} ${h.name} · ${mNum}/${day} 완료`, tone: 'green' };
            }
          }
          return habits;
        }, `bujo: habit ${dStr}`);
        if (feedback) setHabitInlineToast(feedback.msg, feedback.tone);
      };

      strip.querySelectorAll('[data-habit-pill="1"]').forEach((btn) => {
        const idx = Number(btn.dataset.habitIdx);
        const targetYm = btn.dataset.habitYm;
        const day = Number(btn.dataset.habitDay);
        let pressTimer = null;
        let longPressed = false;
        const cancelPress = () => {
          if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
        };

        btn.addEventListener('pointerdown', (e) => {
          if (e.button === 2 || btn.disabled) return;
          longPressed = false;
          cancelPress();
          pressTimer = setTimeout(() => {
            longPressed = true;
            pressTimer = null;
            void toggleDayState(idx, targetYm, day, 'skip');
          }, 450);
        });
        btn.addEventListener('pointerup', cancelPress);
        btn.addEventListener('pointercancel', cancelPress);
        btn.addEventListener('pointerleave', cancelPress);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (longPressed) {
            e.preventDefault();
            longPressed = false;
            return;
          }
          if (btn.disabled) return;
          void toggleDayState(idx, targetYm, day, habitSkipMode ? 'skip' : 'done');
        });
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          cancelPress();
          longPressed = false;
          if (!btn.disabled) void toggleDayState(idx, targetYm, day, 'skip');
        });
      });

      strip.querySelector('#btnHabitSkipMode')?.addEventListener('click', (e) => {
        e.stopPropagation();
        habitSkipMode = !habitSkipMode;
        if (habitSkipMode) setHabitInlineToast('면제 모드 켜짐 · 이모지 탭으로 ~ 설정', 'amber');
        else setHabitInlineToast('면제 모드 꺼짐 · 완료 토글 모드', 'green');
        renderCanvas();
      });

      strip.querySelectorAll('[data-habit-offset]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          habitDailyOffset = Number(btn.dataset.habitOffset) || 0;
          renderCanvas();
        });
      });

      strip.querySelector('#btnHabitJumpMonthly')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const targetYm = e.currentTarget.dataset.habitJumpYm;
        const monthlyPath = `bujo/${targetYm}.md`;
        if (!storage.filesMap.has(monthlyPath)) {
          const fut = storage.filesMap.get('bujo/future.md') || '';
          const res = await persistFile(monthlyPath, newMonthlyTemplate(targetYm, fut, findLatestMonthlyContent(targetYm)), {
            commitMsg: `bujo: create monthly ${targetYm}`,
            skipHabitAutoHook: true
          });
          if (!res || !res.ok) return;
        }
        scrollToHabitsOnOpen = true;
        await openFile(monthlyPath);
      });

      strip.querySelector('[data-habit-apply-auto="1"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const dailyMatch = getState().currentPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
        if (!dailyMatch) return;
        const dStr = addDaysStr(dailyMatch[1], habitDailyOffset);
        const ym = dStr.slice(0, 7);
        const day = Number(dStr.slice(8, 10));
        const autoMap = getAutoStatusMapForDate(dStr);
        let applied = 0;
        await mutateMonthlyHabits(ym, (habits) => {
          for (const h of habits) {
            if (h.auto && autoMap[h.auto] && getHabitCellState(h, ym, day) === 'empty') {
              h.skip.delete(day);
              h.done.add(day);
              dismissedAutoHabits.delete(`${h.auto}:${dStr}`);
              applied++;
            }
          }
          return applied > 0 ? habits : false;
        }, `bujo: apply auto habits ${dStr}`);
        if (applied > 0) setHabitInlineToast(`자동 감지 ${applied}건 반영 완료`, 'green');
      });
    }

    const section = canvas.querySelector('#habitSection');
    if (!section) return;
    const monthlyMatch = st.currentPath.match(/^bujo\/(\d{4}-\d{2})\.md$/i);
    if (!monthlyMatch) return;
    const ym = monthlyMatch[1];

    section.querySelectorAll('[data-habit-cell="1"]').forEach((btn) => {
      const idx = Number(btn.dataset.habitIdx);
      const day = Number(btn.dataset.habitDay);
      const dStr = `${ym}-${String(day).padStart(2, '0')}`;
      const cycleOne = () => mutateMonthlyHabits(ym, (habits) => {
        const h = habits[idx];
        if (!h) return false;
        const cellSt = getHabitCellState(h, ym, day);
        if (cellSt === 'rest') { showToast(`${h.emoji} ${h.name}: 자동 휴무일입니다.`); return false; }
        if (cellSt === 'empty') {
          h.done.add(day);
          if (h.auto) dismissedAutoHabits.delete(`${h.auto}:${dStr}`);
        } else if (cellSt === 'done') {
          h.done.delete(day);
          h.skip.add(day);
          if (h.auto) dismissedAutoHabits.add(`${h.auto}:${dStr}`);
        } else {
          h.skip.delete(day);
          if (h.auto) dismissedAutoHabits.add(`${h.auto}:${dStr}`);
        }
        return habits;
      }, `bujo: update habit ${dStr}`);

      const toggleSkipOne = () => mutateMonthlyHabits(ym, (habits) => {
        const h = habits[idx];
        if (!h) return false;
        if (isRestDay(h, ym, day)) { showToast(`${h.emoji} ${h.name}: 자동 휴무일입니다.`); return false; }
        if (h.skip.has(day)) {
          h.skip.delete(day);
        } else {
          h.done.delete(day);
          h.skip.add(day);
          if (h.auto) dismissedAutoHabits.add(`${h.auto}:${dStr}`);
        }
        return habits;
      }, `bujo: skip habit ${dStr}`);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!btn.disabled) void cycleOne();
      });
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!btn.disabled) void toggleSkipOne();
      });
    });

    section.querySelectorAll('[data-habit-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openHabitModal(ym, Number(btn.dataset.habitEdit));
      });
    });

    section.querySelector('#btnAddHabit')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openHabitModal(ym, null);
    });

    section.querySelector('#btnHabitSeedDefaults')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await mutateMonthlyHabits(ym, () => cloneHabitDefs(DEFAULT_HABITS), `bujo: seed default habits ${ym}`);
      showToast('기본 습관 5개가 추가되었습니다.');
    });

    const shiftMobileWeek = (delta) => {
      const weeks = buildMonthWeeks(ym);
      const today = storage.lastTreeInfo.today || todayStr();
      const curYm = today.slice(0, 7);
      const defDay = ym === curYm ? Number(today.slice(8, 10)) : 1;
      const curIdx = habitMobileWeekByMonth.has(ym) ? habitMobileWeekByMonth.get(ym) : getWeekIndexForDay(weeks, defDay);
      const nextIdx = Math.min(weeks.length - 1, Math.max(0, curIdx + delta));
      habitMobileWeekByMonth.set(ym, nextIdx);
      renderCanvas();
    };
    section.querySelector('#btnHabitPrevWk')?.addEventListener('click', (e) => { e.stopPropagation(); shiftMobileWeek(-1); });
    section.querySelector('#btnHabitNextWk')?.addEventListener('click', (e) => { e.stopPropagation(); shiftMobileWeek(1); });
  }

  function syncHabitRuleVisibility() {
    const isWk = document.getElementById('hRuleSelect').value === 'weekly';
    document.getElementById('hWeeklyTargetWrap').style.display = isWk ? '' : 'none';
  }

  function syncHabitEmojiPresetHighlight() {
    const cur = document.getElementById('hEmojiInput').value.trim();
    document.querySelectorAll('#hEmojiPresets .habit-preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.emoji === cur);
    });
  }

  function openHabitModal(ym, editIdx = null) {
    const st = getState();
    const habits = parseHabitsFromMonthly(storage.filesMap.get(`bujo/${ym}.md`) || st.currentContent, ym);
    editingHabitCtx = { ym, index: editIdx };
    const isEdit = editIdx !== null && habits[editIdx];
    const h = isEdit ? habits[editIdx] : { emoji: '🎯', name: '', rule: 'daily', weeklyTarget: 3, auto: null };

    document.getElementById('habitModalTitle').textContent = isEdit ? '습관 수정' : '습관 추가';
    document.getElementById('hEmojiInput').value = h.emoji || '🎯';
    document.getElementById('hNameInput').value = h.name || '';
    document.getElementById('hRuleSelect').value = h.rule || 'daily';
    document.getElementById('hWeeklyTarget').value = String(h.weeklyTarget || 3);
    document.getElementById('hAutoSelect').value = h.auto || '';
    document.getElementById('btnHabitDelete').style.display = isEdit ? 'inline-block' : 'none';
    document.getElementById('hCountHint').textContent = habits.length >= 5 && !isEdit
      ? `현재 ${habits.length}개 등록됨 · 한 줄 이모지 바는 3~5개가 가장 보기 좋습니다.`
      : `현재 ${habits.length}개 등록됨 · 이모지·이름·주기는 ${ym}.md에 직접 저장됩니다.`;

    syncHabitRuleVisibility();
    syncHabitEmojiPresetHighlight();
    document.getElementById('habitModal').classList.add('open');
    setTimeout(() => document.getElementById('hNameInput').focus(), 40);
  }

  function closeHabitModal() {
    document.getElementById('habitModal')?.classList.remove('open');
    editingHabitCtx = null;
  }

  function bindHabitModalEvents() {
    document.getElementById('btnHabitClose')?.addEventListener('click', closeHabitModal);
    document.getElementById('btnHabitCancel')?.addEventListener('click', closeHabitModal);
    document.getElementById('habitModal')?.addEventListener('click', (e) => { if (e.target.id === 'habitModal') closeHabitModal(); });
    document.getElementById('hRuleSelect')?.addEventListener('change', syncHabitRuleVisibility);
    document.getElementById('hEmojiInput')?.addEventListener('input', syncHabitEmojiPresetHighlight);
    document.querySelectorAll('#hEmojiPresets .habit-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('hEmojiInput').value = btn.dataset.emoji;
        syncHabitEmojiPresetHighlight();
      });
    });

    document.getElementById('btnHabitSave')?.addEventListener('click', async () => {
      if (!editingHabitCtx) return;
      const { ym, index } = editingHabitCtx;
      const emoji = document.getElementById('hEmojiInput').value.trim() || '•';
      const name = document.getElementById('hNameInput').value.trim();
      const rule = document.getElementById('hRuleSelect').value || 'daily';
      const weeklyTarget = rule === 'weekly' ? Number(document.getElementById('hWeeklyTarget').value || 3) : null;
      const auto = document.getElementById('hAutoSelect').value || null;
      if (!name) { showToast('습관 이름을 입력해 주세요.'); return; }

      const res = await mutateMonthlyHabits(ym, (habits) => {
        if (index !== null && habits[index]) {
          habits[index] = { ...habits[index], emoji, name, rule, weeklyTarget, auto };
        } else {
          habits.push({ id: `h-${Date.now()}`, emoji, name, rule, weeklyTarget, auto, done: new Set(), skip: new Set() });
        }
        return habits;
      }, `bujo: save habit ${name} (${ym})`);
      if (res && res.ok) {
        closeHabitModal();
        showToast(`${emoji} ${name} 저장됨 (${formatRuleLabel(rule, weeklyTarget)})`);
      }
    });

    document.getElementById('btnHabitDelete')?.addEventListener('click', async () => {
      if (!editingHabitCtx || editingHabitCtx.index === null) return;
      const { ym, index } = editingHabitCtx;
      const st = getState();
      const habits = parseHabitsFromMonthly(storage.filesMap.get(`bujo/${ym}.md`) || st.currentContent, ym);
      const target = habits[index];
      if (!target) return;
      const ok = await openConfirmDialog({
        title: '습관 삭제',
        message: `'${target.emoji} ${target.name}' 항목을 ${ym} 월간 로그에서 삭제할까요?`,
        okText: '삭제',
        danger: true
      });
      if (!ok) return;
      const res = await mutateMonthlyHabits(ym, (list) => {
        if (!list[index]) return false;
        list.splice(index, 1);
        return list;
      }, `bujo: delete habit ${target.name} (${ym})`);
      if (res && res.ok) {
        closeHabitModal();
        showToast(`${target.emoji} ${target.name} 삭제됨`);
      }
    });
  }

  return {
    findLatestMonthlyContent,
    getEffectiveHabitsForMonth,
    getAutoStatusMapForDate,
    setAutoHabitDismissed: (autoType, dateStr, dismissed) => {
      if (!autoType || !dateStr) return;
      const key = `${autoType}:${dateStr}`;
      if (dismissed) dismissedAutoHabits.add(key);
      else dismissedAutoHabits.delete(key);
    },
    buildDailyHabitStripMarkup,
    mutateMonthlyHabits,
    maybeAutoCheckHabitAfterSave,
    bindHabitInteractions,
    openHabitModal,
    closeHabitModal,
    bindHabitModalEvents,
    getMobileWeekIdx: (ym) => habitMobileWeekByMonth.get(ym),
    hasMobileWeekIdx: (ym) => habitMobileWeekByMonth.has(ym),
    resetDailyOffset: () => { habitDailyOffset = 0; habitSkipMode = false; },
    consumeScrollToHabits: () => {
      if (!scrollToHabitsOnOpen) return false;
      scrollToHabitsOnOpen = false;
      return true;
    }
  };
}
