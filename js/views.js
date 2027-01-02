// Views Controller: Sidebar Navigation, Contexts View, Document Canvas, Inbox Triage.

import {
  CONTEXT_MAP, addDaysStr, baseName, detectNaturalDate, escapeAttr, escapeHtml,
  applyInlineEdit, extractBulletBlock, extractContextTag, formatBulletLine, formatMultilineQuickEntries,
  getOrderedContextKeys, insertBlockIntoSection, isValidDateStr, newDailyTemplate, newMonthlyTemplate,
  findEnclosingH2, nextMondayStr, parseBulletLine, parseFrontmatter, parseMultilineQuickItems,
  prepareDailyReschedule, removeBulletBlockFromLines, resolveLineIndex, resolveRelativePath, setBulletStatusAndMove,
  setLineContextTag, sortPriorityFirst, stripContextTag, todayStr, togglePriorityLine
} from './bujo-core.js';
import {
  buildContextChipHtml, buildPreviewListHtml, findHtmlCommentEndLine,
  formatAtLabelHtml, renderCalloutHtml, renderFrontmatterHtml, renderInline
} from './markdown.js';
import { bindDateJump, buildDateJumpHeaderHtml, matchLogPath } from './date-jump.js';
import { isSingleHttpUrl, resolveSmartLink } from './media.js';
import { SNIPPET_TYPE_EVENT } from './snippets.js';
import {
  buildMonthWeeks, extractScheduledEventDays, getWeekIndexForDay,
  parseHabitsFromMonthly, renderHabitMonthlyToolbarHtml,
  renderMonthlyHabitsDesktopHtml, renderMonthlyHabitsMobileHtml,
  renderWorkoutCalendarHtml
} from './habits.js';
import {
  getWorkoutCounts, isWorkoutHabit, normalizeWorkoutCodes, renderAnnualWorkoutHtml
} from './workout.js';
import {
  bindDoubleTap, clampPopover, closeMobileDrawer, isNarrowViewport,
  openConfirmDialog, openLightbox, openPromptDialog, showToast
} from './ui-helpers.js';

export function createViewsController({
  storage,
  getVault,
  getState,
  setState,
  withFileLock,
  persistFile,
  flushPendingSave,
  scheduleSave,
  appendEntryToFile,
  ensureDoc,
  openFile,
  openContextsView,
  openAnnualView,
  openMigrateModal,
  rebuildVaultAndNav,
  triggerManualSync,
  dragCtrl,
  previewCtrl,
  habitsUi,
  routineUi,
  maybeScheduleRecurringTask,
  triggerFilePicker,
  uploadAndFormatImage,
  moveTaskToContext
}) {
  // Content each visible row was drawn from, so line indexes can be checked against later changes
  let renderedContents = new Map();
  const getRenderedContent = (path) => renderedContents.get(path);

  const getToday = () => todayStr() || storage.lastTreeInfo.today;

  const getLatestContent = (path) => (path === getState().currentPath ? getState().currentContent : storage.filesMap.get(path));

  // Every line edit waits its turn per file and is applied to the latest content, so quick
  // consecutive taps never race each other into a false "edited on another device" conflict.
  async function updateLine({ path, lineIndex, rendered, commitMsg = '' }, mutate) {
    return withFileLock(path, async () => {
      const raw = getLatestContent(path);
      if (typeof raw !== 'string') return { ok: false };
      const lines = raw.split(/\r?\n/);
      const idx = resolveLineIndex(lines, lineIndex, rendered);
      if (idx < 0) {
        showToast('방금 내용이 바뀌어 적용하지 않았습니다. 다시 시도해 주세요.');
        return { ok: false };
      }
      const origLine = lines[idx];
      const next = mutate(lines.slice(), idx);
      if (!next) return { ok: false };
      const res = await persistFile(path, next.join('\n'), { commitMsg });
      return { ok: Boolean(res?.ok), origLine, lines: next };
    });
  }

  function formatWeekdayKo(dateStr) {
    if (!isValidDateStr(dateStr)) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    const names = ['일', '월', '화', '수', '목', '금', '토'];
    return `(${names[new Date(y, m - 1, d).getDay()]})`;
  }

  function formatCompactDateLabel(dateStr, today = getToday()) {
    if (!isValidDateStr(dateStr)) return '날짜';
    const wk = formatWeekdayKo(dateStr);
    if (dateStr === today) return `오늘 ${wk}`;
    if (dateStr === addDaysStr(today, 1)) return `내일 ${wk}`;
    if (dateStr === addDaysStr(today, 2)) return `모레 ${wk}`;
    return `${Number(dateStr.slice(5, 7))}/${Number(dateStr.slice(8, 10))} ${wk}`;
  }

  function buildQuickDatePopoverHtml(currentDate, today = getToday(), { includeGo = true } = {}) {
    const dToday = today;
    const dTomorrow = addDaysStr(today, 1);
    const dPlus2 = addDaysStr(today, 2);
    const dPlus7 = addDaysStr(today, 7);
    const dNextMon = nextMondayStr(today);
    const presets = [
      { label: '오늘', date: dToday },
      { label: '내일', date: dTomorrow },
      { label: '+2일', date: dPlus2 },
      { label: '+1주', date: dPlus7 },
      { label: '다음 월', date: dNextMon }
    ];
    const chipsHtml = presets.map((p) =>
      `<button type="button" class="dm-chip${currentDate === p.date ? ' active' : ''}" data-dm-date="${p.date}" title="${p.date} ${formatWeekdayKo(p.date)}">${p.label}</button>`
    ).join('');
    const pickerVal = isValidDateStr(currentDate) ? currentDate : dTomorrow;
    return (
      `<div class="dm-chips">${chipsHtml}</div>` +
      `<div class="dm-custom">` +
        `<input type="date" class="dm-date-inp" value="${pickerVal}" />` +
        (includeGo ? `<button type="button" class="go-btn" data-dm-go="1">이동</button>` : '') +
      `</div>`
    );
  }

  async function rescheduleDailyItem({
    srcPath,
    lineIndex,
    targetDate,
    editedText = null,
    editedKind = null,
    keepTrace = false
  }) {
    if (!isValidDateStr(targetDate)) {
      showToast('올바른 날짜를 선택해 주세요.');
      return { ok: false };
    }
    const srcDailyMatch = String(srcPath || '').match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
    const srcDate = srcDailyMatch ? srcDailyMatch[1] : '';

    // Same date: only apply text/kind edit in-place
    if (srcDate && srcDate === targetDate) {
      if (editedText === null && !editedKind) return { ok: true, moved: false };
      return withFileLock(srcPath, async () => {
        const raw = srcPath === getState().currentPath ? getState().currentContent : storage.filesMap.get(srcPath);
        if (typeof raw !== 'string') return { ok: false };
        const arr = raw.split(/\r?\n/);
        const next = applyInlineEdit(arr, lineIndex, { text: editedText, kind: editedKind });
        if (!next) return { ok: false };
        if (next.join('\n') === arr.join('\n')) return { ok: true, moved: false };
        const res = await persistFile(srcPath, next.join('\n'), { commitMsg: 'bujo: edit item' });
        return { ok: Boolean(res?.ok), moved: false };
      });
    }

    const srcRawInitial = srcPath === getState().currentPath ? getState().currentContent : storage.filesMap.get(srcPath);
    if (typeof srcRawInitial !== 'string') {
      showToast('원본 문서를 찾을 수 없습니다.');
      return { ok: false };
    }
    const initialPrep = prepareDailyReschedule({
      srcContent: srcRawInitial,
      lineIndex,
      editedText,
      editedKind,
      keepTrace
    });
    if (!initialPrep.ok) {
      showToast(initialPrep.error || '항목을 이동할 수 없습니다.');
      return { ok: false };
    }

    const dstPath = `bujo/daily/${targetDate}.md`;
    const addRes = await appendEntryToFile(dstPath, initialPrep.movedBlock, {
      secRegex: initialPrep.secRegex,
      fallbackHeading: initialPrep.fallbackHeading,
      createTemplateFn: () => newDailyTemplate(targetDate)
    });
    if (!addRes || !addRes.ok) return { ok: false };

    const rmRes = await withFileLock(srcPath, async () => {
      const latestSrc = srcPath === getState().currentPath ? getState().currentContent : storage.filesMap.get(srcPath);
      if (typeof latestSrc !== 'string') return { ok: false };
      const latestLines = latestSrc.split(/\r?\n/);
      let resolvedIdx = lineIndex;
      if (latestLines[resolvedIdx] !== initialPrep.originalLine) {
        resolvedIdx = latestLines.indexOf(initialPrep.originalLine);
      }
      if (resolvedIdx < 0) return { ok: true };
      const finalPrep = prepareDailyReschedule({
        srcContent: latestSrc,
        lineIndex: resolvedIdx,
        editedText,
        editedKind,
        keepTrace
      });
      if (!finalPrep.ok) return { ok: false };
      return persistFile(srcPath, finalPrep.nextSrcContent, {
        commitMsg: keepTrace ? `bujo: migrate item to ${targetDate}` : `bujo: move item to ${targetDate}`
      });
    });

    if (!rmRes || !rmRes.ok) {
      showToast(`${targetDate}에는 추가됐으나 원본 정리에 실패했습니다. 중복 여부를 확인해 주세요.`);
      return { ok: false };
    }

    if (getState().viewMode === 'contexts') renderContextsCanvas();
    else renderCanvas();

    const wk = formatWeekdayKo(targetDate);
    showToast(`${targetDate} ${wk}로 이동됨`, '열기', () => openFile(dstPath));
    return { ok: true, moved: true, dstPath };
  }

  async function deleteItem({ srcPath, lineIndex, originalLine }) {
    return withFileLock(srcPath, async () => {
      const latestRaw = srcPath === getState().currentPath ? getState().currentContent : storage.filesMap.get(srcPath);
      if (typeof latestRaw !== 'string') {
        showToast('원본 문서를 찾을 수 없습니다.');
        return { ok: false };
      }
      const lines = latestRaw.split(/\r?\n/);
      let resolvedIdx = lineIndex;
      if (typeof originalLine === 'string' && lines[resolvedIdx] !== originalLine) {
        resolvedIdx = lines.indexOf(originalLine);
      }
      if (resolvedIdx < 0 || resolvedIdx >= lines.length || !parseBulletLine(lines[resolvedIdx])) {
        showToast('삭제할 항목을 찾을 수 없습니다.');
        return { ok: false };
      }
      const block = extractBulletBlock(lines, resolvedIdx);
      const childCount = Math.max(0, block.length - 1);
      const nextLines = removeBulletBlockFromLines(lines, resolvedIdx, block.length);
      const res = await persistFile(srcPath, nextLines.join('\n'), { commitMsg: 'bujo: delete item' });
      if (!res?.ok) return { ok: false };
      renderCanvas();
      showToast(childCount > 0 ? `항목과 하위 ${childCount}개 삭제됨` : '항목 삭제됨');
      return { ok: true, childCount };
    });
  }

  function makeNavBtn(item, badge = '') {
    const st = getState();
    const active = st.viewMode === 'file' && item.path === st.currentPath ? 'active' : '';
    return `<button class="nav-item ${active}" data-open="${escapeAttr(item.path)}" title="${escapeAttr(item.title)}"><span>${escapeHtml(item.title)}</span>${badge ? `<span class="nav-badge">${escapeHtml(badge)}</span>` : ''}</button>`;
  }

  function renderNav() {
    const vault = getVault();
    if (!vault) return;
    const st = getState();
    const today = getToday();
    const tomorrow = addDaysStr(today, 1);
    const defCtx = storage.lastTreeInfo.defaultContext || '';

    const totalInboxOpen = vault.inbox.reduce((acc, it) => acc + (Number(it.openCount) || 0), 0);
    const inboxBadge = document.getElementById('inboxTotalBadge');
    if (totalInboxOpen > 0) { inboxBadge.textContent = String(totalInboxOpen); inboxBadge.style.display = 'inline-block'; }
    else inboxBadge.style.display = 'none';
    document.getElementById('navInbox').innerHTML =
      vault.inbox.map((it) => makeNavBtn(it, it.openCount > 0 ? String(it.openCount) : '')).join('') ||
      `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">비어 있음</div>`;

    const cc = vault.contextCounts;
    const ctxBadge = document.getElementById('ctxTotalBadge');
    if (cc.total > 0) { ctxBadge.textContent = String(cc.total); ctxBadge.style.display = 'inline-block'; }
    else ctxBadge.style.display = 'none';

    const allActive = st.viewMode === 'contexts' && st.activeContextFilter === 'all' ? 'active' : '';
    let ctxNavHtml = `<button class="nav-item ${allActive}" data-open-ctx="all"><span class="nav-ctx-label">전체 영역 모아보기</span>${cc.total > 0 ? `<span class="nav-badge">${cc.total}</span>` : ''}</button>`;
    for (const key of getOrderedContextKeys(defCtx, false)) {
      const def = CONTEXT_MAP[key];
      const cnt = Number(cc[key]) || 0;
      const isAct = st.viewMode === 'contexts' && st.activeContextFilter === key ? 'active' : '';
      const here = defCtx === key ? `<span class="nav-here">여기</span>` : '';
      ctxNavHtml +=
        `<button class="nav-item ${isAct} ctx-tone ${def.cls}" data-open-ctx="${key}" data-ctx-drop="${key}" title="${escapeAttr(def.desc)}">` +
          `<span class="nav-ctx-label"><span class="nav-ctx-dot" style="background:${def.dot}"></span>${formatAtLabelHtml(def.key, def.cls)}${here}</span>` +
          `${cnt > 0 ? `<span class="nav-badge">${cnt}</span>` : ''}` +
        `</button>`;
    }
    const unassignedCnt = Number(cc['미분류']) || 0;
    if (unassignedCnt > 0) {
      const uAct = st.viewMode === 'contexts' && st.activeContextFilter === '미분류' ? 'active' : '';
      ctxNavHtml += `<button class="nav-item ${uAct}" data-open-ctx="미분류" data-ctx-drop=""><span class="nav-ctx-label"><span class="nav-ctx-dot" style="background:var(--bw-syntax)"></span>미분류</span><span class="nav-badge">${unassignedCnt}</span></button>`;
    }
    document.getElementById('navContexts').innerHTML = ctxNavHtml;
    dragCtrl.renderContextDragDock();

    const dailySlice = st.showAllDaily ? vault.daily : vault.daily.slice(0, 12);
    let dailyHtml = dailySlice.map((d) => {
      let badge = d.name.slice(5);
      if (d.name === today) badge = '오늘';
      else if (d.name === tomorrow) badge = '내일';
      else if (d.name > today) badge = '예정 ' + d.name.slice(5);
      return makeNavBtn(d, badge);
    }).join('') || `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">데일리 로그 없음</div>`;
    if (vault.daily.length > 12) {
      dailyHtml += `<button type="button" class="nav-more-btn" id="btnToggleAllDaily">${st.showAllDaily ? '▲ 최근 12일만 보기' : `▼ 전체 데일리 보기 (${vault.daily.length}개)`}</button>`;
    }
    document.getElementById('navDaily').innerHTML = dailyHtml;

    const qtSlice = st.showAllQt ? vault.qt : vault.qt.slice(0, 10);
    let qtHtml = qtSlice.map((q) => {
      const badge = q.name === today ? '오늘' : (q.name.length >= 10 ? q.name.slice(5, 10) : '');
      return makeNavBtn(q, badge);
    }).join('') || `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">매일 새벽 4시 자동 생성</div>`;
    if (vault.qt.length > 10) {
      qtHtml += `<button type="button" class="nav-more-btn" id="btnToggleAllQt">${st.showAllQt ? '▲ 최근 10개만 보기' : `▼ 전체 QT 보기 (${vault.qt.length}개)`}</button>`;
    }
    document.getElementById('navQt').innerHTML = qtHtml;

    const coreList = [...vault.monthly, ...vault.core];
    const annualActive = st.viewMode === 'annual' ? ' active' : '';
    const curYear = (today || '2027-01-01').slice(0, 4);
    const annualBtn = `<button type="button" class="nav-item${annualActive}" data-open-annual-nav="${curYear}"><span class="nav-label">연간 운동</span><span class="nav-badge">${curYear}</span></button>`;
    document.getElementById('navCore').innerHTML = coreList.map((c) => makeNavBtn(c, c.name === 'index' ? '목차' : '')).join('') + annualBtn;

    document.getElementById('navCollections').innerHTML =
      vault.collections.map((c) => makeNavBtn(c, '')).join('') ||
      `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">컬렉션 없음</div>`;

    document.getElementById('navWeekly').innerHTML =
      vault.weekly.map((w) => makeNavBtn(w, '자동')).join('') ||
      `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">토요일 23시 자동 생성</div>`;

    dragCtrl.bindContextDropZones(document.getElementById('navContexts'));
  }

  function bindSidebarEvents() {
    document.querySelector('.sidebar')?.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open]');
      if (openBtn) { closeMobileDrawer(); openFile(openBtn.dataset.open); return; }
      const ctxBtn = e.target.closest('[data-open-ctx]');
      if (ctxBtn) { closeMobileDrawer(); openContextsView(ctxBtn.dataset.openCtx); return; }
      const annBtn = e.target.closest('[data-open-annual-nav]');
      if (annBtn) { closeMobileDrawer(); openAnnualView?.(Number(annBtn.dataset.openAnnualNav)); return; }
      if (e.target.id === 'btnToggleAllDaily') { setState({ showAllDaily: !getState().showAllDaily }); renderNav(); return; }
      if (e.target.id === 'btnToggleAllQt') { setState({ showAllQt: !getState().showAllQt }); renderNav(); return; }
    });
  }

  // ============================================================
  // Inbox Triage Actions
  // ============================================================
  async function moveInboxItemToDaily(srcPath, lineIndex, targetDate) {
    return withFileLock(srcPath, async () => {
      const srcContent = storage.filesMap.get(srcPath);
      if (typeof srcContent !== 'string') return;
      const srcLines = srcContent.split(/\r?\n/);
      if (lineIndex < 0 || lineIndex >= srcLines.length) return;
      const block = extractBulletBlock(srcLines, lineIndex);
      let head = block[0].replace(/^(\s*)- \[ \]\s*•\s*/, '$1- [ ] ');
      let secRe = /^할\s*일$/;
      let secHead = '## 할 일';
      if (/^\s*-\s*(?:`–`|–)\s*/.test(head)) { secRe = /^메모(?:\s*·\s*회고)?$/; secHead = '## 메모 · 회고'; }
      else if (!/^\s*-\s*(?:\[[ xX~]\]|`○`|○|`<`|`>`|`\*`|\*)/.test(head)) {
        head = head.replace(/^(\s*)-\s+/, '$1- [ ] ');
      }
      block[0] = head;

      const targetRel = `bujo/daily/${targetDate}.md`;
      const addRes = await appendEntryToFile(targetRel, block, {
        secRegex: secRe, fallbackHeading: secHead,
        createTemplateFn: () => newDailyTemplate(targetDate)
      });
      if (!addRes || !addRes.ok) return;

      srcLines.splice(lineIndex, block.length);
      if (lineIndex > 0 && lineIndex < srcLines.length && srcLines[lineIndex - 1].trim() === '' && srcLines[lineIndex].trim() === '') {
        srcLines.splice(lineIndex, 1);
      }
      const rmRes = await persistFile(srcPath, srcLines.join('\n'), { commitMsg: `bujo: move inbox item to ${targetDate}` });
      if (!rmRes || !rmRes.ok) {
        showToast(`${targetDate}에는 추가됐으나 원본 인박스 정리에 실패했습니다. 중복 여부를 확인해 주세요.`);
        return;
      }
      if (getState().currentPath === srcPath) renderCanvas();
      showToast(`${targetDate} 데일리로 이동됨`, '열기', () => openFile(targetRel));
    });
  }

  async function moveInboxItemToCollection(srcPath, lineIndex, colPath) {
    return withFileLock(srcPath, async () => {
      const srcContent = storage.filesMap.get(srcPath);
      if (typeof srcContent !== 'string') return;
      const srcLines = srcContent.split(/\r?\n/);
      if (lineIndex < 0 || lineIndex >= srcLines.length) return;
      const block = extractBulletBlock(srcLines, lineIndex);

      const putRes = await withFileLock(colPath, async () => {
        const colContent = storage.filesMap.get(colPath);
        if (typeof colContent !== 'string') return { ok: false };
        const colLines = colContent.split(/\r?\n/);
        const firstH2 = colLines.find((l) => /^##\s+/.test(l));
        const secRe = firstH2 ? new RegExp('^' + firstH2.slice(3).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') : /^항목$/;
        insertBlockIntoSection(colLines, secRe, block, '## 항목');
        return persistFile(colPath, colLines.join('\n'), { commitMsg: `bujo: move inbox item to ${baseName(colPath)}` });
      });
      if (!putRes || !putRes.ok) return;

      srcLines.splice(lineIndex, block.length);
      if (lineIndex > 0 && lineIndex < srcLines.length && srcLines[lineIndex - 1].trim() === '' && srcLines[lineIndex].trim() === '') {
        srcLines.splice(lineIndex, 1);
      }
      const rmRes = await persistFile(srcPath, srcLines.join('\n'), { commitMsg: 'bujo: remove moved inbox item' });
      if (!rmRes || !rmRes.ok) {
        showToast('컬렉션에는 추가됐으나 원본 인박스 정리에 실패했습니다. 중복 여부를 확인해 주세요.');
        return;
      }
      if (getState().currentPath === srcPath) renderCanvas();
      const colTitle = storage.metaMap.get(colPath)?.title || baseName(colPath);
      showToast(`'${colTitle}' 컬렉션으로 이동됨`, '열기', () => openFile(colPath));
    });
  }

  // ============================================================
  // Top Status Alerts (Sync Conflict & Offline Outbox)
  // ============================================================
  function buildAlertBannersHtml() {
    let out = '';
    const syncSt = storage.lastTreeInfo.syncStatus;
    if (syncSt && syncSt.state === 'conflict') {
      const br = syncSt.branch ? ` · 백업 분기: <code>${escapeHtml(syncSt.branch)}</code>` : '';
      out +=
        `<div class="doc-banner danger">` +
          `<span>⚠ <strong>Git 동기화 충돌 감지</strong> — ${escapeHtml(syncSt.message || '충돌로 인해 자동 동기화가 보류되었습니다.')}${br}</span>` +
          `<button type="button" id="btnBannerRetrySync">↻ 다시 동기화</button>` +
        `</div>`;
    }
    const pendingCnt = storage.getPendingOutboxCount();
    if (pendingCnt > 0) {
      out +=
        `<div class="doc-banner amber">` +
          `<span>오프라인 저장 대기 <strong>${pendingCnt}건</strong> — 네트워크 복귀 시 자동 동기화됩니다.</span>` +
          `<button type="button" id="btnBannerFlushOutbox">↻ 지금 동기화</button>` +
        `</div>`;
    }
    return out;
  }

  function bindAlertBanners(canvas) {
    canvas.querySelector('#btnBannerRetrySync')?.addEventListener('click', () => triggerManualSync());
    canvas.querySelector('#btnBannerFlushOutbox')?.addEventListener('click', () => triggerManualSync());
  }

  // ============================================================
  // Render: Annual Workout View
  // ============================================================
  function renderAnnualWorkoutCanvas() {
    const canvas = document.getElementById('canvas');
    if (!canvas) return;
    const st = getState();
    const year = Number(st.annualYear) || Number((storage.lastTreeInfo?.today || todayStr()).slice(0, 4));
    const availableMonths = [];
    const workoutsByDate = new Map();

    for (let m = 1; m <= 12; m++) {
      const ym = `${year}-${String(m).padStart(2, '0')}`;
      const relPath = `bujo/${ym}.md`;
      const content = storage.filesMap.get(relPath);
      if (!content) continue;
      availableMonths.push(ym);
      const habits = parseHabitsFromMonthly(content, ym);
      const wHabit = habits.find((h) => isWorkoutHabit(h));
      if (!wHabit) continue;
      const maxDay = new Date(year, m, 0).getDate();
      for (let d = 1; d <= maxDay; d++) {
        const codes = normalizeWorkoutCodes(wHabit.details?.get?.(d) || []);
        const done = wHabit.done.has(d);
        const skip = wHabit.skip.has(d);
        if (codes.length > 0 || done || skip) {
          const key = `${ym}-${String(d).padStart(2, '0')}`;
          workoutsByDate.set(key, { codes, done, skip });
        }
      }
    }

    const { counts, activeDays } = getWorkoutCounts(workoutsByDate);
    const statChars = document.getElementById('statChars');
    const statTasks = document.getElementById('statTasks');
    if (statChars) statChars.textContent = `${year}년 운동 ${activeDays}일`;
    if (statTasks) statTasks.textContent = `런닝 ${counts.R} · 수영 ${counts.S} · 요가 ${counts.Y} · 등산 ${counts.H}`;

    const selectedDate = st.annualSelectedDate && st.annualSelectedDate.startsWith(`${year}-`)
      ? st.annualSelectedDate
      : '';

    const html = renderAnnualWorkoutHtml({
      year,
      workoutsByDate,
      availableMonths,
      colors: habitsUi.getWorkoutColors(),
      selectedDate,
      filterCode: st.annualFilterCode || null,
      readonly: false
    });

    canvas.innerHTML = buildAlertBannersHtml() + `<div class="annual-canvas-inner">${html}</div>`;
    bindAlertBanners(canvas);

    canvas.querySelectorAll('[data-w-yr-shift]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.wYrShift) || 0;
        openAnnualView?.(year + delta);
      });
    });

    canvas.querySelectorAll('[data-w-yr-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.wYrFilter;
        setState({ annualFilterCode: st.annualFilterCode === code ? null : code });
        renderAnnualWorkoutCanvas();
      });
    });

    canvas.querySelectorAll('[data-w-yr-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setState({ annualSelectedDate: btn.dataset.wYrDay });
        renderAnnualWorkoutCanvas();
      });
    });

    canvas.querySelectorAll('[data-w-yr-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.wYrEdit;
        const ym = key.slice(0, 7);
        const day = Number(key.slice(8, 10));
        habitsUi.openWorkoutPicker({ ym, day });
      });
    });

    canvas.querySelectorAll('[data-w-yr-open-ym]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ym = btn.dataset.wYrOpenYm;
        const rel = `bujo/${ym}.md`;
        if (storage.filesMap.has(rel)) {
          habitsUi.requestScrollToHabits();
          openFile(rel);
        }
      });
    });

    canvas.querySelector('#btnAnnualColorCfg')?.addEventListener('click', () => {
      habitsUi.openWorkoutPicker({ colorOnly: true });
    });
  }

  // ============================================================
  // Render: Contexts View
  // ============================================================
  function renderContextsCanvas() {
    const canvas = document.getElementById('canvas');
    const vault = getVault();
    if (!vault) return;
    const st = getState();
    renderedContents = new Map(storage.filesMap);
    const tasks = vault.contextTasks;
    const counts = vault.contextCounts;
    const defCtx = storage.lastTreeInfo.defaultContext || '';
    const pcName = storage.lastTreeInfo.computerName || '';

    document.getElementById('statChars').textContent = `미완료 ${tasks.length}개`;
    document.getElementById('statTasks').textContent = defCtx ? `현재 기기: @${defCtx}` : '영역별 보기';

    const subtitle = pcName && defCtx
      ? `현재 <strong>${escapeHtml(pcName)}</strong> · <strong>@${escapeHtml(defCtx)}</strong> 우선 표시 · 데일리·인박스·월간·태그된 컬렉션 통합`
      : `데일리·인박스·월간·태그된 컬렉션의 미완료 할 일을 영역별로 묶어 봅니다.`;

    const filterKeys = ['all', ...getOrderedContextKeys(defCtx, true)];
    const filterBar = filterKeys.map((k) => {
      const cnt = k === 'all' ? counts.total : (counts[k] || 0);
      if (k === '미분류' && cnt === 0 && st.activeContextFilter !== '미분류') return '';
      const act = st.activeContextFilter === k ? ' active' : '';
      const def = CONTEXT_MAP[k];
      const dot = def ? `<span class="nav-ctx-dot" style="background:${def.dot};margin-right:0"></span>` : '';
      const toneCls = def ? ` ctx-tone ${def.cls}` : '';
      const dropAttr = k !== 'all' ? ` data-ctx-drop="${k === '미분류' ? '' : k}"` : '';
      const label = k === 'all' ? '전체' : (def ? formatAtLabelHtml(def.key, def.cls) : '미분류');
      return `<button type="button" class="ctx-pill${toneCls}${act}" data-ctx-filter="${k}"${dropAttr}>${dot}${label} <span style="opacity:0.65">${cnt}</span></button>`;
    }).join('');

    const scopedTasks = st.activeContextFilter === 'all'
      ? tasks
      : tasks.filter((t) => (t.context || '미분류') === st.activeContextFilter);
    const scopedPrioCount = scopedTasks.filter((t) => t.priority).length;
    const prioPillBtn = (tasks.some((t) => t.priority) || st.ctxPriorityOnly)
      ? `<button type="button" class="ctx-pill prio-pill${st.ctxPriorityOnly ? ' active' : ''}" id="btnCtxPriorityOnly">★ 중요 <span style="opacity:0.75">${scopedPrioCount}</span></button>`
      : '';

    const buckets = st.activeContextFilter === 'all' ? getOrderedContextKeys(defCtx, true) : [st.activeContextFilter];
    let cardsHtml = '';

    for (const key of buckets) {
      const rawList = tasks.filter((t) => (t.context || '미분류') === key);
      if (key === '미분류' && rawList.length === 0 && st.activeContextFilter === 'all') continue;
      const prioCnt = rawList.filter((t) => t.priority).length;
      const filteredList = st.ctxPriorityOnly ? rawList.filter((t) => t.priority) : rawList;
      if (st.ctxPriorityOnly && st.activeContextFilter === 'all' && filteredList.length === 0) continue;
      const list = sortPriorityFirst(filteredList, (t) => t.priority);
      const def = CONTEXT_MAP[key];
      const isHere = defCtx && defCtx === key;
      const dot = def ? def.dot : 'var(--bw-syntax)';
      const title = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
      const desc = def ? def.desc : '영역이 아직 지정되지 않은 항목';
      const hereTag = isHere ? `<span class="nav-here">여기</span>` : '';

      const rowsHtml = list.length ? list.map((t) => {
        const glyph = t.priority ? '*' : '•';
        const glyphCls = t.priority ? 'priority' : '';
        const srcLabel = t.sourceGroup === 'daily' ? t.sourceName : t.sourceTitle;
        const chipHtml = buildContextChipHtml(t.context, t.lineIndex, '', t.path);
        const prioBtnHtml = `<button type="button" class="prio-toggle-btn${t.priority ? ' active' : ''}" data-ctx-prio-path="${escapeAttr(t.path)}" data-ctx-prio-line="${t.lineIndex}" aria-pressed="${t.priority ? 'true' : 'false'}" title="${t.priority ? '중요 표시 해제' : '중요 할 일(*)로 지정'}">${t.priority ? '★' : '☆'}</button>`;
        const ctxMoveHtml = t.sourceGroup === 'daily'
          ? `<span class="daily-move-wrap ctx-dm-wrap" data-dm-path="${escapeAttr(t.path)}" data-dm-line="${t.lineIndex}" data-dm-cur="${escapeAttr(t.sourceName)}">` +
              `<button type="button" class="ctx-dm-btn" data-dm-toggle="1" title="다른 날짜로 이동">📅</button>` +
              `<div class="daily-move-pop">${buildQuickDatePopoverHtml(t.sourceName)}</div>` +
            `</span>`
          : '';
        return (
          `<div class="ctx-row${t.priority ? ' is-priority' : ''}">` +
            `<span class="glyph ctx-draggable ${glyphCls}" data-drag-path="${escapeAttr(t.path)}" data-drag-line="${t.lineIndex}" data-ctx-toggle-path="${escapeAttr(t.path)}" data-ctx-toggle-line="${t.lineIndex}" title="클릭: 완료 처리 · 드래그: 영역 이동">${glyph}</span>` +
            `<div class="ctx-row-main">` +
              `<div class="ctx-row-text">${renderInline(t.cleanText, { currentPath: t.path, isGithubMode: storage.isGithubMode })}</div>` +
              `<div class="ctx-row-meta">` +
                `<button type="button" class="ctx-src-link" data-jump-file="${escapeAttr(t.path)}">${escapeHtml(srcLabel)}</button>` +
                ctxMoveHtml +
              `</div>` +
            `</div>` +
            prioBtnHtml + chipHtml +
          `</div>`
        );
      }).join('') : `<div class="ctx-empty">${st.ctxPriorityOnly ? '중요 표시된 할 일이 없습니다.' : '할 일이 없습니다.'}</div>`;

      const quickAdd = def
        ? `<div class="ctx-quick-add"><span style="color:${dot};font-weight:600">+</span><button type="button" class="ctx-add-prio" data-ctx-add-prio="${key}" aria-pressed="false" title="중요 할 일(*)로 추가 전환">☆</button><textarea class="ctx-add-input" data-ctx-add="${key}" rows="1" placeholder="${def.label} 할 일 추가 (줄바꿈으로 여러 항목)..."></textarea><button type="button" class="add-submit-btn ctx-add-submit" data-ctx-submit="${key}">추가</button></div>`
        : '';

      cardsHtml +=
        `<div class="ctx-card${isHere ? ' is-here' : ''}${def ? ` ctx-tone ${def.cls}` : ''}" data-ctx-drop="${def ? key : ''}">` +
          `<div class="ctx-card-head">` +
            `<span class="ctx-card-title"><span class="nav-ctx-dot" style="background:${dot};margin-right:0"></span>${title}${hereTag}<span class="ctx-card-desc">${escapeHtml(desc)}</span></span>` +
            `<span class="ctx-card-badges">${prioCnt > 0 ? `<span class="prio-cnt-badge" title="중요 할 일 ${prioCnt}건">★ ${prioCnt}</span>` : ''}<span class="nav-badge">${list.length}</span></span>` +
          `</div>` +
          rowsHtml + quickAdd +
        `</div>`;
    }

    if (st.ctxPriorityOnly && !cardsHtml) {
      cardsHtml = `<div class="ctx-card"><div class="ctx-empty">중요 표시된 할 일이 없습니다. <button type="button" class="ctx-src-link" id="btnResetCtxPrio">전체 할 일 보기</button></div></div>`;
    }

    canvas.innerHTML =
      buildAlertBannersHtml() +
      `<div class="blk focused">` +
        `<h1 class="h1"><span class="hash">#</span>영역별 할 일</h1>` +
        `<p class="p doc-subtitle">${subtitle}</p>` +
        `<div class="ctx-bar">${filterBar}${prioPillBtn}</div>` +
      `</div>` + cardsHtml;

    bindAlertBanners(canvas);

    canvas.querySelectorAll('[data-ctx-filter]').forEach((btn) => {
      btn.addEventListener('click', () => openContextsView(btn.dataset.ctxFilter, { keepPriorityFilter: true }));
    });
    document.getElementById('btnCtxPriorityOnly')?.addEventListener('click', () => {
      setState({ ctxPriorityOnly: !getState().ctxPriorityOnly });
      renderContextsCanvas();
    });
    document.getElementById('btnResetCtxPrio')?.addEventListener('click', () => {
      setState({ ctxPriorityOnly: false });
      renderContextsCanvas();
    });
    canvas.querySelectorAll('[data-jump-file]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openFile(btn.dataset.jumpFile); });
    });
    canvas.querySelectorAll('[data-ctx-prio-path]').forEach((btn) => {
      btn.addEventListener('dblclick', (e) => e.stopPropagation());
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = btn.dataset.ctxPrioPath;
        const idx = Number(btn.dataset.ctxPrioLine);
        await withFileLock(p, async () => {
          const raw = storage.filesMap.get(p);
          if (typeof raw !== 'string') return;
          const arr = raw.split(/\r?\n/);
          const nextLine = togglePriorityLine(arr[idx]);
          if (!nextLine) return;
          const becamePrio = parseBulletLine(nextLine)?.kind === 'priority';
          arr[idx] = nextLine;
          const r = await persistFile(p, arr.join('\n'), { commitMsg: 'bujo: toggle priority' });
          if (r.ok) {
            showToast(becamePrio ? '중요 할 일(*)로 표시했습니다.' : '중요 표시를 해제했습니다.');
            renderContextsCanvas();
          }
        });
      });
    });
    canvas.querySelectorAll('[data-ctx-toggle-path]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (Date.now() - dragCtrl.getLastDragEndedAt() < 250) return;
        const p = el.dataset.ctxTogglePath;
        const idx = Number(el.dataset.ctxToggleLine);
        await withFileLock(p, async () => {
          const raw = storage.filesMap.get(p);
          if (typeof raw !== 'string') return;
          const lines = raw.split(/\r?\n/);
          const origLine = lines[idx] || '';
          const next = setBulletStatusAndMove(lines, idx);
          if (next) {
            const r = await persistFile(p, next.join('\n'), { commitMsg: 'bujo: toggle task' });
            if (r.ok) {
              showToast('완료 처리되었습니다.');
              renderContextsCanvas();
              await maybeScheduleRecurringTask(p, origLine, next);
            }
          }
        });
      });
    });

    dragCtrl.bindContextDragHandles(canvas);
    dragCtrl.bindContextDropZones(canvas);
    dragCtrl.bindItemDropTargets(canvas);
    dragCtrl.bindContextPopovers(canvas, async (taskPath, lineIdx, newCtx) => {
      await moveTaskToContext({ path: taskPath, lineIndex: lineIdx, renderedContent: getRenderedContent(taskPath) }, newCtx);
    });
    bindDailyMovePopovers(canvas);

    canvas.querySelectorAll('[data-ctx-add-prio]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextActive = !btn.classList.contains('active');
        btn.classList.toggle('active', nextActive);
        btn.setAttribute('aria-pressed', nextActive ? 'true' : 'false');
        btn.textContent = nextActive ? '★' : '☆';
      });
    });

    const isTouchOnlyInput = () => Boolean(
      window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches &&
      !window.matchMedia('(pointer: fine)').matches
    );

    const resizeCtxTextarea = (ta) => {
      if (!ta) return;
      ta.style.height = 'auto';
      const nextH = ta.scrollHeight > 0 ? Math.min(ta.scrollHeight, 140) : 24;
      ta.style.height = `${nextH}px`;
    };

    canvas.querySelectorAll('[data-ctx-add]').forEach((inp) => {
      let submitting = false;
      const wrap = inp.closest('.ctx-quick-add');
      const submitBtn = wrap?.querySelector('[data-ctx-submit]');

      const syncCtxSubmitLabel = () => {
        if (!submitBtn) return;
        const count = parseMultilineQuickItems(inp.value).length;
        submitBtn.textContent = count >= 2 ? `${count}건 추가` : '추가';
      };

      const submitCtxInput = async () => {
        if (submitting) return;
        const parsedItems = parseMultilineQuickItems(inp.value);
        if (!parsedItems.length) return;
        submitting = true;
        try {
          const ctxKey = inp.dataset.ctxAdd;
          const prioBtn = wrap?.querySelector('.ctx-add-prio');
          const isPrio = Boolean(prioBtn && prioBtn.classList.contains('active'));
          const today = getToday();
          const hasUrl = parsedItems.some((it) => isSingleHttpUrl(it.text));
          if (hasUrl) showToast('링크 제목 자동 변환 중...');
          const resolvedItems = await Promise.all(parsedItems.map(async (it) => {
            if (isSingleHttpUrl(it.text)) {
              const resolved = await resolveSmartLink(it.text, storage);
              return { indent: it.indent, text: resolved.markdown };
            }
            return it;
          }));
          const mdLines = formatMultilineQuickEntries(resolvedItems, {
            sym: isPrio ? 'priority' : 'todo',
            ctx: ctxKey
          });
          if (!mdLines.length) return;
          const r = await appendEntryToFile(`bujo/daily/${today}.md`, mdLines, {
            secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
            createTemplateFn: () => newDailyTemplate(today)
          });
          if (r.ok) {
            inp.value = '';
            resizeCtxTextarea(inp);
            syncCtxSubmitLabel();
            const countLabel = resolvedItems.length >= 2 ? ` ${resolvedItems.length}건` : ' 항목';
            showToast(`오늘 데일리에 @${ctxKey}${isPrio ? ' 중요' : ''}${countLabel} 추가됨`);
            renderContextsCanvas();
          }
        } finally {
          submitting = false;
        }
      };

      inp.addEventListener('input', () => {
        resizeCtxTextarea(inp);
        syncCtxSubmitLabel();
      });
      submitBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        void submitCtxInput();
      });
      inp.addEventListener('keydown', async (e) => {
        if (e.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          await submitCtxInput();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !isTouchOnlyInput()) {
          e.preventDefault();
          await submitCtxInput();
        }
      });
    });
  }

  // ============================================================
  // Render: Document Canvas
  // ============================================================
  function updateStats() {
    const st = getState();
    document.getElementById('statChars').textContent = `${st.currentContent.length}자`;
    const lines = st.currentContent.split(/\r?\n/);
    let tot = 0;
    let done = 0;
    for (const l of lines) {
      const b = parseBulletLine(l);
      if (!b) continue;
      if (b.kind === 'todo' || b.kind === 'priority' || b.kind === 'done') {
        tot++;
        if (b.kind === 'done') done++;
      }
    }
    document.getElementById('statTasks').textContent = `${done}/${tot} 완료`;
  }

  function renderCanvas() {
    const st = getState();
    if (st.viewMode === 'contexts') { renderContextsCanvas(); return; }
    if (st.viewMode === 'annual') { renderAnnualWorkoutCanvas(); return; }
    const canvas = document.getElementById('canvas');
    updateStats();

    if (st.rawMode) {
      canvas.innerHTML = `<textarea class="raw-editor" id="rawArea" data-snippets="markdown" ${st.currentReadonly ? 'readonly' : ''} spellcheck="false"></textarea>`;
      const ta = document.getElementById('rawArea');
      ta.value = st.currentContent;
      ta.addEventListener('input', () => { scheduleSave(ta.value); updateStats(); });
      ta.addEventListener('keydown', async (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          scheduleSave(ta.value);
          await flushPendingSave();
        }
      });
      return;
    }

    const vault = getVault();
    const inlineOpts = { currentPath: st.currentPath, isGithubMode: storage.isGithubMode };
    const lines = st.currentContent.split(/\r?\n/);
    const today = getToday();
    const defCtx = storage.lastTreeInfo.defaultContext || '';
    const dailyMatch = st.currentPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
    const monthlyMatch = st.currentPath.match(/^bujo\/(\d{4}-\d{2})\.md$/i);
    const dateJump = matchLogPath(st.currentPath);
    let dateJumpInserted = false;
    const routineBar = dailyMatch && routineUi
      ? routineUi.buildQuietRoutineBarInfo(dailyMatch[1])
      : { html: '', prompt: null };
    let dailyHabitInserted = false;
    let skipQuickAddForPrevH2 = false;
    let html = buildAlertBannersHtml();
    let bIdx = 0;
    const wrapBlk = (inner) => `<div class="blk ${bIdx === st.focusedBlk ? 'focused' : ''}" data-bidx="${bIdx++}">${inner}</div>`;

    if (st.currentPath === `bujo/daily/${today}.md` && vault && vault.migrationTasks.length > 0 && !(routineBar.prompt && routineBar.prompt.phase === 'am')) {
      html +=
        `<div class="doc-banner amber">` +
          `<span>이전 데일리 로그에 미완료 항목 <strong>${vault.migrationTasks.length}건</strong>이 남아 있습니다.</span>` +
          `<button type="button" id="btnBannerMigrate">⇄ 이월 리뷰 열기</button>` +
        `</div>`;
    } else if (!st.currentReadonly && /^bujo\/inbox\/.+\.md$/i.test(st.currentPath)) {
      const openCnt = storage.metaMap.get(st.currentPath)?.openCount || 0;
      html +=
        `<div class="doc-banner">` +
          `<span>인박스 노트 · 미처리 항목 <strong>${openCnt}건</strong></span>` +
          `<button type="button" class="danger" id="btnArchiveInbox">🗑 이 인박스 파일 정리(삭제)</button>` +
        `</div>`;
    }

    let i = 0;
    let lastH2Idx = -1;
    let lastH2SecId = 0;
    let lastH2Title = '';
    let h2Seq = 0;
    let prevWasH1 = false;

    const fm = parseFrontmatter(lines);
    if (fm) {
      html += wrapBlk(renderFrontmatterHtml(fm));
      i = fm.endIdx + 1;
    }

    const getDefaultSymForSectionTitle = (title) => {
      const t = String(title || '').trim();
      if (/메모|회고|노트|기록|아이디어|생각/.test(t)) return { key: 'note', glyph: '–' };
      if (/일정|핵심|스케줄/.test(t)) return { key: 'event', glyph: '○' };
      return { key: 'todo', glyph: '•' };
    };

    const addQuickAddAt = (insertLineIdx, secId, secTitle = '') => {
      if (st.currentReadonly) return '';
      const curDailyDate = dailyMatch ? dailyMatch[1] : '';
      const defSym = getDefaultSymForSectionTitle(secTitle);
      const showCtxInit = defSym.key === 'todo' || defSym.key === 'priority';
      const datePickerHtml = curDailyDate
        ? `<span class="add-date-wrap" data-add-date="${curDailyDate}">` +
            `<button type="button" class="add-date-btn" data-add-date-toggle="1" title="저장할 날짜 변경">${escapeHtml(formatCompactDateLabel(curDailyDate, today))}</button>` +
            `<div class="daily-move-pop add-date-pop">${buildQuickDatePopoverHtml(curDailyDate, today, { includeGo: false })}</div>` +
          `</span>`
        : '';
      return wrapBlk(
        `<div class="add-row collapsed" data-insert="${insertLineIdx}" data-add-sec="${secId}"${curDailyDate ? ` data-cur-daily="${curDailyDate}"` : ''}>` +
          `<button type="button" class="sym-pick" data-sym="${defSym.key}" title="기호 변경 (• / * / ○ / –)">${defSym.glyph}</button>` +
          `<button type="button" class="ctx-add-pick" data-add-ctx="none" title="영역 직접 선택"${showCtxInit ? '' : ' style="display:none"'}>영역</button>` +
          datePickerHtml +
          `<textarea class="add-input" data-snippets="type" rows="1" placeholder="새 항목 입력 (줄바꿈으로 여러 항목 · URL 가능)"></textarea>` +
          `<button type="button" class="add-submit-btn" data-row-submit="1" title="항목 추가">추가</button>` +
          `<button type="button" class="add-tool-btn" data-row-link="1" title="스마트 링크/유튜브 추가">🔗</button>` +
          `<button type="button" class="add-tool-btn" data-row-img="1" title="이미지 첨부 (자동 WebP 압축)">🖼️</button>` +
          `<button type="button" class="add-tool-btn" data-row-close="1" title="닫기">×</button>` +
        `</div>` +
        (curDailyDate ? `<div class="add-date-suggest" data-add-suggest-sec="${secId}" style="display:none"></div>` : '')
      );
    };

    const renderBulletItemHtml = (lineIdx, b, { groupedInContext = false, parentCtx = '' } = {}) => {
      const pad = Math.min(b.indent.length * 10, 40);
      const stateCls = b.kind === 'done' ? 'done' : (b.kind === 'canceled' ? 'canceled' : '');
      const isTaskKind = b.kind === 'todo' || b.kind === 'priority' || b.kind === 'done' || b.kind === 'canceled' || b.kind === 'migrated' || b.kind === 'scheduled';
      const ctxTag = (isTaskKind || groupedInContext) ? extractContextTag(b.text) : '';
      const displayRaw = (!st.currentReadonly && ctxTag) ? stripContextTag(b.text) : b.text;
      const isEmptyBullet = !displayRaw.trim();
      const prioPrefix = (b.kind === 'done' && b.priority) ? `<span class="prio-star" title="중요 항목">*</span>` : '';
      const emptyPlaceholder = !isEmptyBullet
        ? prioPrefix + renderInline(displayRaw, inlineOpts)
        : `<span class="item-empty-ph">탭하여 작성...</span>`;
      const previews = !isEmptyBullet ? buildPreviewListHtml(displayRaw, false) : '';
      const ctxChipHtml = (!st.currentReadonly && isTaskKind && !isEmptyBullet)
        ? buildContextChipHtml(ctxTag, lineIdx, '', st.currentPath)
        : '';

      const isPriority = b.kind === 'priority';
      const prioToggleHtml = (!st.currentReadonly && (b.kind === 'todo' || b.kind === 'priority') && !isEmptyBullet)
        ? `<button type="button" class="prio-toggle-btn${isPriority ? ' active' : ''}" data-prio-line="${lineIdx}" aria-pressed="${isPriority ? 'true' : 'false'}" title="${isPriority ? '중요 표시 해제' : '중요 할 일(*)로 지정'}">${isPriority ? '★ 중요' : '☆ 중요'}</button>`
        : '';
      const microHtml = (!st.currentReadonly && (b.kind === 'todo' || b.kind === 'priority') && !isEmptyBullet)
        ? `<span class="item-micro"><button type="button" class="micro-btn" data-cancel-line="${lineIdx}" title="의식적 취소 (~)">~ 취소</button></span>`
        : '';
      const editBtnHtml = (!st.currentReadonly && !isEmptyBullet)
        ? `<button type="button" class="micro-btn item-edit-btn" data-tap-edit-line="${lineIdx}" title="${dailyMatch ? '내용 · 날짜 수정' : '내용 수정'}">✎ 수정</button>`
        : '';

      const dailyMoveHtml = (!st.currentReadonly && dailyMatch && !isEmptyBullet)
        ? `<span class="daily-move-wrap" data-dm-path="${escapeAttr(st.currentPath)}" data-dm-line="${lineIdx}" data-dm-cur="${escapeAttr(dailyMatch[1])}">` +
            `<button type="button" class="micro-btn item-date-btn" data-dm-toggle="1" title="다른 날짜로 바로 이동">📅 날짜 이동</button>` +
            `<div class="daily-move-pop">${buildQuickDatePopoverHtml(dailyMatch[1], today)}</div>` +
          `</span>`
        : '';

      let triageHtml = '';
      if (!st.currentReadonly && st.currentPath.startsWith('bujo/inbox/') && b.kind !== 'done' && b.kind !== 'canceled' && b.text.trim() && !/^작성일\s*:/.test(b.text.trim())) {
        const dToday = today;
        const dTomorrow = addDaysStr(today, 1);
        const dNextWk = nextMondayStr(today);
        const colOpts = (vault?.collections || []).map((c) =>
          `<button type="button" data-move-col="${escapeAttr(c.path)}">${escapeHtml(c.title)}</button>`
        ).join('') || `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">컬렉션 없음</div>`;

        triageHtml =
          `<span class="triage-wrap" data-move-line="${lineIdx}">` +
            `<button type="button" class="triage-btn" data-move-date="${dToday}" title="${dToday}">오늘</button>` +
            `<button type="button" class="triage-btn" data-move-date="${dTomorrow}" title="${dTomorrow}">내일</button>` +
            `<button type="button" class="triage-btn" data-move-date="${dNextWk}" title="${dNextWk}">다음 주</button>` +
            `<button type="button" class="triage-btn" data-open-picker="1" title="특정 날짜로 이동">날짜</button>` +
            `<button type="button" class="triage-btn" data-open-col="1" title="컬렉션으로 이동">컬렉션</button>` +
            `<span class="date-pop"><input type="date" value="${dTomorrow}" /><button type="button" class="go-btn">이동</button></span>` +
            `<span class="col-pop">${colOpts}</span>` +
          `</span>`;
      }

      const canDragReorder = !st.currentReadonly && !isEmptyBullet;
      const canDragCtx = canDragReorder && isTaskKind;
      const dragAttrs = canDragReorder
        ? ` data-drag-path="${escapeAttr(st.currentPath)}" data-drag-line="${lineIdx}" data-drag-allow-ctx="${canDragCtx ? '1' : '0'}"`
        : '';
      const glyphCls = `${b.cls}${canDragReorder ? ' ctx-draggable' : ''}`;
      const glyphTitle = canDragCtx
        ? '클릭: 완료 전환 · 드래그: 순서/하위/영역 이동'
        : (canDragReorder ? '드래그: 순서/하위 이동' : '클릭해 상태 전환');

      const hasActions = Boolean(!st.currentReadonly && !isEmptyBullet && (prioToggleHtml || ctxChipHtml || dailyMoveHtml || microHtml || editBtnHtml || triageHtml));
      const inlineCtxTagHtml = ((!groupedInContext || (parentCtx && ctxTag !== parentCtx)) && ctxTag && !isEmptyBullet && !st.currentReadonly)
        ? `<span class="item-inline-ctx ctx-tone ${CONTEXT_MAP[ctxTag]?.cls || ''}">@${escapeHtml(ctxTag)}</span>`
        : '';
      const moreBtnHtml = hasActions
        ? `<button type="button" class="item-more-btn" data-toggle-item-actions="1" aria-label="항목 작업" title="중요 · 영역 · 날짜 · 취소 · 수정">···</button>`
        : '';
      const actionsRowHtml = hasActions
        ? `<div class="item-actions">${prioToggleHtml}${ctxChipHtml}${dailyMoveHtml}${microHtml}${editBtnHtml}${triageHtml}</div>`
        : '';

      const indentStyle = pad > 0 ? ` style="--item-indent:${pad}px"` : '';
      const emptySecDropAttr = (isEmptyBullet && !st.currentReadonly && lastH2Idx >= 0)
        ? ` data-sec-drop-line="${lastH2Idx}" data-sec-drop-title="${escapeAttr(lastH2Title)}"`
        : '';
      return wrapBlk(
        `<div class="item${isPriority ? ' is-priority' : ''}${groupedInContext ? ' in-ctx-group' : ''}${isEmptyBullet ? ' is-empty' : ''}"${indentStyle} data-line="${lineIdx}"${emptySecDropAttr}>` +
          `<span class="glyph ${glyphCls}"${dragAttrs} data-toggle-line="${lineIdx}" title="${glyphTitle}">${b.glyph}</span>` +
          `<span class="item-text ${stateCls}" data-edit-line="${lineIdx}">${emptyPlaceholder}${inlineCtxTagHtml}</span>` +
          moreBtnHtml +
          actionsRowHtml +
        `</div>` + previews
      );
    };

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      if (/^```/.test(line.trim())) {
        prevWasH1 = false;
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length && /^```/.test(lines[i].trim())) i++;
        html += wrapBlk(`<pre class="md-codeblock"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      const commentEnd = findHtmlCommentEndLine(lines, i);
      if (commentEnd >= i) {
        i = commentEnd + 1;
        continue;
      }

      if (/^-{3,}$/.test(line.trim())) {
        prevWasH1 = false;
        html += wrapBlk(`<hr class="md-hr" />`);
        i++; continue;
      }

      if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().match(/^\|[\s:\-|]+\|$/)) {
        prevWasH1 = false;
        const headers = line.trim().slice(1, -1).split('|').map((c) => c.trim());
        let tbl = `<table class="md-tbl"><thead><tr>${headers.map((h) => `<th>${renderInline(h, inlineOpts)}</th>`).join('')}</tr></thead><tbody>`;
        i += 2;
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          const cols = lines[i].trim().slice(1, -1).split('|').map((c) => c.trim());
          tbl += `<tr>${cols.map((c) => `<td>${renderInline(c, inlineOpts)}</td>`).join('')}</tr>`;
          i++;
        }
        tbl += `</tbody></table>`;
        html += wrapBlk(tbl);
        continue;
      }

      if (line.startsWith('# ')) {
        prevWasH1 = true;
        const titleHtml = renderInline(line.slice(2), inlineOpts);
        if (dateJump && !dateJumpInserted) {
          dateJumpInserted = true;
          html += wrapBlk(buildDateJumpHeaderHtml({
            mode: dateJump.mode,
            current: dateJump.key,
            titleHtml,
            paths: storage.filesMap.keys()
          }));
        } else {
          html += wrapBlk(`<h1 class="h1"><span class="hash">#</span>${titleHtml}</h1>`);
        }
        i++; continue;
      }

      if (line.startsWith('## ')) {
        prevWasH1 = false;
        if (lastH2Idx >= 0 && !skipQuickAddForPrevH2) html += addQuickAddAt(i, lastH2SecId, lastH2Title);
        skipQuickAddForPrevH2 = false;
        if (dailyMatch && !dailyHabitInserted) {
          if (routineBar.html) html += routineBar.html;
          html += habitsUi.buildDailyHabitStripMarkup(dailyMatch[1], today);
          dailyHabitInserted = true;
        }
        lastH2Idx = i;
        const h2Title = line.slice(3).trim();
        lastH2Title = h2Title;
        const isDoneSection = /^완료$/.test(h2Title);
        const isHabitSection = Boolean(monthlyMatch && /^이달의\s*습관$/.test(h2Title));
        if (isDoneSection) skipQuickAddForPrevH2 = true;
        const curSecId = ++h2Seq;
        lastH2SecId = curSecId;
        let h2RightHtml = '';
        if (isHabitSection && monthlyMatch) {
          const ymForHdr = monthlyMatch[1];
          const hdrHabits = parseHabitsFromMonthly(st.currentContent, ymForHdr);
          const hasWorkout = hdrHabits.some((h) => isWorkoutHabit(h));
          h2RightHtml = renderHabitMonthlyToolbarHtml({
            ym: ymForHdr,
            mode: habitsUi.getMonthlyViewMode(),
            hasWorkout
          });
        } else if (!st.currentReadonly && !isDoneSection && !isHabitSection) {
          h2RightHtml = `<button type="button" class="h2-add-btn" data-open-add-sec="${curSecId}" title="이 섹션에 항목 추가">＋ 추가</button>`;
        }
        const h2DropAttr = (!st.currentReadonly && !isHabitSection)
          ? ` data-sec-drop-line="${i}" data-sec-drop-title="${escapeAttr(h2Title)}"`
          : '';
        html += wrapBlk(`<div class="h2-row"${h2DropAttr}><h2 class="h2"><span class="hash">##</span>${renderInline(line.slice(3), inlineOpts)}</h2>${h2RightHtml}</div>`);
        i++;

        if (monthlyMatch && /^이달의\s*습관$/.test(h2Title)) {
          skipQuickAddForPrevH2 = true;
          const ym = monthlyMatch[1];
          const secStart = i;
          let secEnd = i;
          while (secEnd < lines.length && !/^#{1,2}\s+/.test(lines[secEnd])) secEnd++;
          const habits = parseHabitsFromMonthly(st.currentContent, ym);
          if (habits.length > 0) {
            const wIdx = habits.findIndex((h) => isWorkoutHabit(h));
            if (habitsUi.getMonthlyViewMode() === 'calendar' && wIdx >= 0) {
              html += `<div id="habitSection">` + renderWorkoutCalendarHtml({
                ym,
                habit: habits[wIdx],
                habitIndex: wIdx,
                colors: habitsUi.getWorkoutColors(),
                todayStrVal: today,
                filterCode: habitsUi.getCalendarFilter(),
                readonly: st.currentReadonly
              }) + `</div>`;
            } else if (isNarrowViewport()) {
              const weeks = buildMonthWeeks(ym);
              const curYm = today.slice(0, 7);
              const defDay = ym === curYm ? Number(today.slice(8, 10)) : 1;
              const savedIdx = habitsUi.hasMobileWeekIdx(ym)
                ? habitsUi.getMobileWeekIdx(ym)
                : getWeekIndexForDay(weeks, defDay);
              html += renderMonthlyHabitsMobileHtml({
                habits, ym, todayStrVal: today, weekIdx: savedIdx,
                workoutColors: habitsUi.getWorkoutColors(), readonly: st.currentReadonly
              });
            } else {
              const scheduledMap = extractScheduledEventDays(st.currentContent, Number(ym.slice(5, 7)));
              html += renderMonthlyHabitsDesktopHtml({
                habits, ym, todayStrVal: today, scheduledMap,
                workoutColors: habitsUi.getWorkoutColors(), readonly: st.currentReadonly
              });
            }
          } else {
            html +=
              `<div class="doc-banner" id="habitSection">` +
                `<span>아직 등록된 습관이 없습니다. 기본 5개(🙏 QT · 📖 통독 · 💪 운동 · 📚 독서 · ✍️ PM 회고)로 바로 시작할 수 있습니다.</span>` +
                (!st.currentReadonly
                  ? `<div style="display:flex;gap:6px;flex-wrap:wrap">` +
                      `<button type="button" id="btnHabitSeedDefaults">＋ 기본 5개 시작</button>` +
                      `<button type="button" id="btnAddHabit">＋ 직접 추가</button>` +
                    `</div>`
                  : '') +
              `</div>`;
          }
          for (let k = secStart; k < secEnd; k++) {
            const ln = lines[k];
            if (!ln.trim()) continue;
            if (/^\s*-\s*\[habit\]\s+/i.test(ln)) continue;
            if (/^\s*-\s*`?–`?\s*QT\s*·\s*운동\s*·\s*독서\s*·\s*PM\s*회고\s*$/.test(ln)) continue;
            const pb = parseBulletLine(ln);
            if (pb) html += renderBulletItemHtml(k, pb);
            else html += wrapBlk(`<p class="p">${renderInline(ln, inlineOpts)}</p>`);
          }
          i = secEnd;
          continue;
        }

        if (/^(?:이달의\s+)?할\s*일$/.test(h2Title)) {
          const secStart = i;
          let secEnd = i;
          while (secEnd < lines.length && !/^#{1,3}\s+/.test(lines[secEnd])) secEnd++;

          const todoEntries = [];
          let onlyBullets = true;
          for (let k = secStart; k < secEnd; k++) {
            if (!lines[k].trim()) continue;
            const pb = parseBulletLine(lines[k]);
            if (!pb) { onlyBullets = false; break; }
            if (pb.indent.length > 0 && todoEntries.length > 0) {
              todoEntries[todoEntries.length - 1].children.push({ idx: k, b: pb });
            } else {
              todoEntries.push({ idx: k, b: pb, ctx: extractContextTag(pb.text), children: [] });
            }
          }

          const nonEmpty = todoEntries.filter((e) => e.b.text.trim());
          const hasAnyTag = nonEmpty.some((e) => e.ctx);

          if (onlyBullets && nonEmpty.length > 0) {
            const presentCounts = {};
            nonEmpty.forEach((e) => {
              const k = e.ctx || '미분류';
              presentCounts[k] = (presentCounts[k] || 0) + 1;
            });
            const filterTabs = [
              `<button type="button" class="doc-ftab${st.docContextFilter === 'all' ? ' active' : ''}" data-doc-ctx-filter="all">전체 ${nonEmpty.length}</button>`
            ];
            for (const k of getOrderedContextKeys(defCtx, true)) {
              if (!presentCounts[k]) continue;
              const def = CONTEXT_MAP[k];
              const toneCls = def ? ` ctx-tone ${def.cls}` : '';
              const lbl = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
              filterTabs.push(`<button type="button" class="doc-ftab${toneCls}${st.docContextFilter === k ? ' active' : ''}" data-doc-ctx-filter="${k}" data-ctx-drop="${def ? k : ''}">${lbl} ${presentCounts[k]}</button>`);
            }
            const ctxFiltered = st.docContextFilter === 'all'
              ? todoEntries
              : todoEntries.filter((e) => (e.ctx || '미분류') === st.docContextFilter);
            const totalPrioCnt = nonEmpty.filter((e) => e.b.kind === 'priority').length;
            const scopedPrioCnt = ctxFiltered.filter((e) => e.b.text.trim() && e.b.kind === 'priority').length;
            if (totalPrioCnt > 0 || st.docPriorityOnly) {
              filterTabs.push(`<button type="button" class="doc-ftab prio-tab${st.docPriorityOnly ? ' active' : ''}" data-toggle-doc-prio="1">★ 중요 ${scopedPrioCnt}</button>`);
            }
            const groupToggleHtml = hasAnyTag
              ? `<button type="button" class="doc-group-toggle${st.docGroupByContext ? ' active' : ''}" data-toggle-doc-group="1">${st.docGroupByContext ? '영역별 묶기 ✓' : '영역별 묶기'}</button>`
              : '';
            html += wrapBlk(`<div class="doc-filter-bar"><div class="doc-filter-tabs">${filterTabs.join('')}</div>${groupToggleHtml}</div>`);

            const filtered = st.docPriorityOnly
              ? ctxFiltered.filter((e) => e.b.kind === 'priority')
              : ctxFiltered;

            const renderEntryWithChildren = (entry, grouped = false) => {
              let out = renderBulletItemHtml(entry.idx, entry.b, { groupedInContext: grouped });
              for (const ch of entry.children) out += renderBulletItemHtml(ch.idx, ch.b, { groupedInContext: grouped, parentCtx: entry.ctx });
              return out;
            };

            if (st.docGroupByContext && hasAnyTag) {
              let renderedAny = false;
              for (const k of getOrderedContextKeys(defCtx, true)) {
                const rawGrp = filtered.filter((e) => e.b.text.trim() && (e.ctx || '미분류') === k);
                if (!rawGrp.length) continue;
                renderedAny = true;
                const grp = sortPriorityFirst(rawGrp, (e) => e.b.kind === 'priority');
                const grpPrioCnt = grp.filter((e) => e.b.kind === 'priority').length;
                const def = CONTEXT_MAP[k];
                const dot = def ? def.dot : 'var(--bw-syntax)';
                const toneCls = def ? ` ctx-tone ${def.cls}` : '';
                const lbl = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
                const here = defCtx === k ? `<span class="nav-here">여기</span>` : '';
                let grpHtml = wrapBlk(`<div class="ctx-subhead${toneCls}"><span class="nav-ctx-dot" style="background:${dot};margin-right:0"></span><span>${lbl}</span>${here}${grpPrioCnt > 0 ? `<span class="prio-cnt-badge">★ ${grpPrioCnt}</span>` : ''}<span class="cnt">${grp.length}</span></div>`);
                for (const item of grp) grpHtml += renderEntryWithChildren(item, Boolean(item.ctx));
                html += `<div class="ctx-group-zone${toneCls}" data-ctx-drop="${def ? k : ''}">${grpHtml}</div>`;
              }
              if (!renderedAny && st.docPriorityOnly) {
                html += wrapBlk('<div class="ctx-empty">중요 표시된 할 일이 없습니다. 할 일을 탭해 ☆ 중요로 지정할 수 있습니다.</div>');
              }
            } else {
              const sorted = sortPriorityFirst(filtered, (e) => e.b.kind === 'priority');
              if (!sorted.length && st.docPriorityOnly) {
                html += wrapBlk('<div class="ctx-empty">중요 표시된 할 일이 없습니다. 할 일을 탭해 ☆ 중요로 지정할 수 있습니다.</div>');
              } else {
                for (const item of sorted) html += renderEntryWithChildren(item, false);
              }
            }
            i = secEnd;
            continue;
          }
        }
        continue;
      }

      if (line.startsWith('### ')) {
        prevWasH1 = false;
        html += wrapBlk(`<h3 class="h3"><span class="hash">###</span>${renderInline(line.slice(4), inlineOpts)}</h3>`);
        i++; continue;
      }

      const coMatch = line.match(/^>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?(?:\s+(.*))?$/);
      if (coMatch) {
        prevWasH1 = false;
        const bodyLines = [];
        i++;
        while (i < lines.length && (/^>(?:\s|$)/.test(lines[i]) || lines[i].trim() === '>')) {
          bodyLines.push({ idx: i, text: lines[i].replace(/^>\s?/, '') });
          i++;
        }
        html += wrapBlk(renderCalloutHtml(coMatch[1], coMatch[2] || '', coMatch[3] || '', bodyLines, { readonly: st.currentReadonly, inlineOpts }));
        continue;
      }

      if (line.trim() === '>') { i++; continue; }
      if (line.startsWith('> ')) {
        prevWasH1 = false;
        const canEdit = !st.currentReadonly && !line.includes('[목차]');
        html += wrapBlk(`<div class="quote"${canEdit ? ` data-edit-quote="${i}" title="더블클릭해 인라인 수정" style="cursor:text"` : ''}>${renderInline(line.slice(2), inlineOpts)}</div>`);
        i++; continue;
      }

      const b = parseBulletLine(line);
      if (b) { prevWasH1 = false; html += renderBulletItemHtml(i, b); i++; continue; }

      const subCls = prevWasH1 ? ' doc-subtitle' : '';
      prevWasH1 = false;
      html += wrapBlk(`<p class="p${subCls}"${!st.currentReadonly ? ` data-edit-para="${i}" title="더블클릭해 인라인 수정" style="cursor:text"` : ''}>${renderInline(line, inlineOpts)}</p>${buildPreviewListHtml(line, true)}`);
      i++;
    }

    if (dailyMatch && !dailyHabitInserted) {
      if (routineBar.html) html += routineBar.html;
      html += habitsUi.buildDailyHabitStripMarkup(dailyMatch[1], today);
    }
    if (lastH2Idx >= 0 && !skipQuickAddForPrevH2) html += addQuickAddAt(lines.length, lastH2SecId, lastH2Title);
    canvas.innerHTML = html;
    renderedContents = new Map([[st.currentPath, st.currentContent]]);

    bindAlertBanners(canvas);
    bindCanvasInteractions(canvas);
    bindDateJump(canvas, {
      getPaths: () => storage.filesMap.keys(),
      getToday,
      openLog: (mode, key) => openFile(logPath(mode, key)),
      createLog,
      closeOtherPopovers,
      clampPopover
    });
    routineUi?.bindQuietRoutineBar(canvas);
    habitsUi.bindHabitInteractions(canvas);
    previewCtrl.hydratePreviews();
    previewCtrl.hydrateGhAssets();

    if (monthlyMatch && habitsUi.consumeScrollToHabits()) {
      requestAnimationFrame(() => {
        document.getElementById('habitSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  const logPath = (mode, key) => (mode === 'monthly' ? `bujo/${key}.md` : `bujo/${mode}/${key}.md`);

  async function createLog(mode, key) {
    const rel = logPath(mode, key);
    const res = await ensureDoc(rel, () => (mode === 'daily'
      ? newDailyTemplate(key)
      : newMonthlyTemplate(key, storage.filesMap.get('bujo/future.md') || '', habitsUi.findLatestMonthlyContent(key))
    ), { commitMsg: `bujo: create ${mode} ${key}` });
    if (!res?.ok) {
      if (!res?.conflict) showToast('기록을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
    await openFile(rel);
    return true;
  }

  function closeOtherPopovers() {
    document.querySelectorAll('.daily-move-wrap.open, .add-date-wrap.open, .ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open')
      .forEach((w) => w.classList.remove('open', 'picker-open', 'col-open'));
  }

  function bindDailyMovePopovers(canvas) {
    canvas.querySelectorAll('.daily-move-wrap').forEach((wrap) => {
      const srcPath = wrap.dataset.dmPath;
      const lineIdx = Number(wrap.dataset.dmLine);
      const curDate = wrap.dataset.dmCur || '';
      const pop = wrap.querySelector('.daily-move-pop');
      const toggleBtn = wrap.querySelector('[data-dm-toggle]');
      const dateInp = wrap.querySelector('.dm-date-inp');
      const goBtn = wrap.querySelector('[data-dm-go]');

      wrap.addEventListener('click', (e) => e.stopPropagation());
      wrap.addEventListener('dblclick', (e) => e.stopPropagation());

      toggleBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !wrap.classList.contains('open');
        document.querySelectorAll('.date-jump.open, .daily-move-wrap.open, .add-date-wrap.open, .ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open')
          .forEach((w) => w.classList.remove('open', 'picker-open', 'col-open'));
        if (willOpen) {
          wrap.classList.add('open');
          if (pop) clampPopover(pop);
        }
      });

      wrap.querySelectorAll('[data-dm-date]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const nextDate = btn.dataset.dmDate;
          wrap.classList.remove('open');
          if (nextDate === curDate) {
            showToast('이미 해당 날짜의 항목입니다.');
            return;
          }
          await rescheduleDailyItem({ srcPath, lineIndex: lineIdx, targetDate: nextDate });
        });
      });

      goBtn?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextDate = dateInp?.value || '';
        wrap.classList.remove('open');
        if (!isValidDateStr(nextDate)) {
          showToast('올바른 날짜를 선택해 주세요.');
          return;
        }
        if (nextDate === curDate) {
          showToast('이미 해당 날짜의 항목입니다.');
          return;
        }
        await rescheduleDailyItem({ srcPath, lineIndex: lineIdx, targetDate: nextDate });
      });

      dateInp?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          goBtn?.click();
        } else if (e.key === 'Escape') {
          wrap.classList.remove('open');
        }
      });
    });
  }

  function bindCanvasInteractions(canvas) {
    const st = getState();
    const vault = getVault();
    document.getElementById('btnBannerMigrate')?.addEventListener('click', () => openMigrateModal());
    document.getElementById('btnArchiveInbox')?.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: '인박스 파일 정리',
        message: `'${baseName(st.currentPath)}' 인박스 파일을 삭제(정리)할까요?`,
        okText: '삭제',
        danger: true
      });
      if (!ok) return;
      const res = await storage.deleteInboxFile(st.currentPath);
      if (res && res.ok) {
        rebuildVaultAndNav();
        showToast('인박스 파일이 정리되었습니다.');
        const v = getVault();
        const next = v?.inbox[0]?.path || v?.daily[0]?.path || v?.core[0]?.path;
        if (next) await openFile(next);
      } else {
        showToast(res?.error || '삭제 실패');
      }
    });

    canvas.querySelectorAll('[data-toggle-doc-group]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextVal = !getState().docGroupByContext;
        setState({ docGroupByContext: nextVal });
        try { localStorage.setItem('bw_ctx_group', nextVal ? '1' : '0'); } catch (err) { console.debug('[views] persist group:', err); }
        renderCanvas();
      });
    });
    canvas.querySelectorAll('[data-doc-ctx-filter]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setState({ docContextFilter: btn.dataset.docCtxFilter });
        renderCanvas();
      });
    });
    canvas.querySelectorAll('[data-toggle-doc-prio]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setState({ docPriorityOnly: !getState().docPriorityOnly });
        renderCanvas();
      });
    });

    canvas.querySelectorAll('[data-open-add-sec]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const secId = btn.dataset.openAddSec;
        const row = canvas.querySelector(`.add-row[data-add-sec="${secId}"]`);
        if (!row) return;
        const willOpen = row.classList.contains('collapsed');
        canvas.querySelectorAll('.add-row:not(.collapsed)').forEach((r) => r.classList.add('collapsed'));
        if (willOpen) {
          row.classList.remove('collapsed');
          const inp = row.querySelector('.add-input');
          setTimeout(() => {
            if (inp) {
              inp.style.height = 'auto';
              if (inp.scrollHeight > 0) inp.style.height = `${Math.min(inp.scrollHeight, 160)}px`;
              inp.focus();
            }
          }, 20);
        }
      });
    });

    if (!st.currentReadonly) {
      dragCtrl.bindContextPopovers(canvas, async (_p, lineIdx, newCtx) => {
        await moveTaskToContext({ path: getState().currentPath, lineIndex: lineIdx, renderedContent: getRenderedContent(getState().currentPath) }, newCtx);
      });
    }

    canvas.querySelectorAll('[data-toggle-callout]').forEach((head) => {
      head.addEventListener('click', (e) => { e.stopPropagation(); head.closest('.callout')?.classList.toggle('collapsed'); });
    });
    canvas.querySelectorAll('.blk').forEach((el) => {
      el.addEventListener('click', () => {
        setState({ focusedBlk: Number(el.dataset.bidx) });
        canvas.querySelectorAll('.blk').forEach((x) => x.classList.remove('focused'));
        el.classList.add('focused');
      });
    });
    canvas.querySelectorAll('[data-lightbox-src]').forEach((img) => {
      img.addEventListener('click', (e) => { e.stopPropagation(); openLightbox(img.dataset.lightboxSrc, img.dataset.lightboxAlt || ''); });
    });
    canvas.querySelectorAll('.md-img-link, .md-link').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
    canvas.querySelectorAll('[data-nav-rel]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openFile(resolveRelativePath(getState().currentPath, a.dataset.navRel));
      });
    });

    // Inbox triage
    canvas.querySelectorAll('.triage-wrap').forEach((wrap) => {
      const lineIdx = Number(wrap.dataset.moveLine);
      wrap.addEventListener('click', (e) => e.stopPropagation());
      wrap.addEventListener('dblclick', (e) => e.stopPropagation());
      wrap.querySelectorAll('[data-move-date]').forEach((btn) => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); moveInboxItemToDaily(getState().currentPath, lineIdx, btn.dataset.moveDate); });
      });
      const pickBtn = wrap.querySelector('[data-open-picker]');
      const colBtn = wrap.querySelector('[data-open-col]');
      const dateInp = wrap.querySelector('.date-pop input[type="date"]');
      const goBtn = wrap.querySelector('.date-pop .go-btn');
      pickBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !wrap.classList.contains('picker-open');
        canvas.querySelectorAll('.triage-wrap.picker-open, .triage-wrap.col-open').forEach((w) => w.classList.remove('picker-open', 'col-open'));
        if (willOpen) {
          wrap.classList.add('picker-open');
          clampPopover(wrap.querySelector('.date-pop'));
          dateInp?.focus();
        }
      });
      goBtn?.addEventListener('click', (e) => {
        e.stopPropagation(); wrap.classList.remove('picker-open');
        if (dateInp?.value) moveInboxItemToDaily(getState().currentPath, lineIdx, dateInp.value);
      });
      colBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !wrap.classList.contains('col-open');
        canvas.querySelectorAll('.triage-wrap.picker-open, .triage-wrap.col-open').forEach((w) => w.classList.remove('picker-open', 'col-open'));
        if (willOpen) {
          wrap.classList.add('col-open');
          clampPopover(wrap.querySelector('.col-pop'));
        }
      });
      wrap.querySelectorAll('[data-move-col]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation(); wrap.classList.remove('col-open');
          moveInboxItemToCollection(getState().currentPath, lineIdx, btn.dataset.moveCol);
        });
      });
    });

    if (st.currentReadonly) return;

    bindDailyMovePopovers(canvas);
    dragCtrl.bindContextDragHandles(canvas);
    dragCtrl.bindContextDropZones(canvas);
    dragCtrl.bindItemDropTargets(canvas);

    canvas.querySelectorAll('[data-toggle-line]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (Date.now() - dragCtrl.getLastDragEndedAt() < 250) return;
        const idx = Number(el.dataset.toggleLine);
        const path = getState().currentPath;
        const r = await updateLine(
          { path, lineIndex: idx, rendered: getRenderedContent(path), commitMsg: 'bujo: toggle status' },
          (lines, i) => setBulletStatusAndMove(lines, i)
        );
        renderCanvas();
        if (r.ok) await maybeScheduleRecurringTask(path, r.origLine, r.lines);
      });
    });

    canvas.querySelectorAll('[data-prio-line]').forEach((btn) => {
      btn.addEventListener('dblclick', (e) => e.stopPropagation());
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.prioLine);
        const path = getState().currentPath;
        let becamePrio = false;
        const r = await updateLine(
          { path, lineIndex: idx, rendered: getRenderedContent(path), commitMsg: 'bujo: toggle priority' },
          (lines, i) => {
            const nextLine = togglePriorityLine(lines[i]);
            if (!nextLine) return null;
            becamePrio = parseBulletLine(nextLine)?.kind === 'priority';
            lines[i] = nextLine;
            return lines;
          }
        );
        if (r.ok) {
          renderCanvas();
          showToast(becamePrio ? '중요 할 일(*)로 표시했습니다.' : '중요 표시를 해제했습니다.');
        }
      });
    });

    canvas.querySelectorAll('[data-cancel-line]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.cancelLine);
        const path = getState().currentPath;
        const r = await updateLine(
          { path, lineIndex: idx, rendered: getRenderedContent(path), commitMsg: 'bujo: cancel task' },
          (lines, i) => setBulletStatusAndMove(lines, i, 'canceled')
        );
        renderCanvas();
        if (r.ok) showToast('항목을 취소(~) 처리했습니다.');
      });
    });

    const startBulletInlineEdit = (el) => {
      if (!el || !el.isConnected) return;
      const idx = Number(el.dataset.editLine);
      const curState = getState();
      const arr = curState.currentContent.split(/\r?\n/);
      const b = parseBulletLine(arr[idx]);
      if (!b) return;
      const itemEl = el.closest('.item');
      itemEl?.classList.remove('actions-open');

      const curDailyMatch = curState.currentPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
      const curDailyDate = curDailyMatch ? curDailyMatch[1] : '';

      const autoResizeInlineTextarea = (ta) => {
        if (!ta) return;
        ta.style.height = 'auto';
        const nextH = ta.scrollHeight > 0 ? ta.scrollHeight : 32;
        ta.style.height = `${nextH}px`;
      };

      const confirmDelete = async () => {
        const originalLine = arr[idx];
        const latestRaw = getLatestContent(curState.currentPath);
        const latestLines = typeof latestRaw === 'string' ? latestRaw.split(/\r?\n/) : arr;
        const resolvedIdx = latestLines[idx] === originalLine ? idx : latestLines.indexOf(originalLine);
        const childCount = resolvedIdx >= 0 ? extractBulletBlock(latestLines, resolvedIdx).length - 1 : 0;
        const preview = b.text.trim().replace(/\s+/g, ' ');
        const label = `'${preview.length > 40 ? `${preview.slice(0, 40)}…` : preview}' 항목`;
        const ok = await openConfirmDialog({
          title: '항목 삭제',
          message: childCount > 0 ? `${label}과 하위 ${childCount}개 항목을 함께 삭제할까요?` : `${label}을 삭제할까요?`,
          okText: '삭제',
          danger: true
        });
        if (!ok) return false;
        const res = await deleteItem({ srcPath: curState.currentPath, lineIndex: idx, originalLine });
        return Boolean(res?.ok);
      };

      // Non-daily document or empty placeholder: auto-wrapping inline edit
      if (!curDailyDate || !b.text.trim()) {
        const inp = document.createElement('textarea');
        inp.className = 'inline-edit';
        inp.rows = 1;
        inp.value = b.text;
        let box = null;
        if (b.text.trim()) {
          itemEl?.classList.add('editing');
          inp.classList.add('item-edit-text');
          box = document.createElement('div');
          box.className = 'item-edit-box';
          box.innerHTML =
            `<div class="item-edit-foot"><div class="item-edit-btns">` +
              `<button type="button" class="micro-btn danger" data-ed-delete="1" title="이 항목 삭제">삭제</button>` +
              `<button type="button" class="micro-btn" data-ed-cancel="1">취소</button>` +
              `<button type="button" class="micro-btn primary" data-ed-save="1">저장</button>` +
            `</div></div>`;
          box.prepend(inp);
        }
        el.replaceWith(box || inp);
        autoResizeInlineTextarea(inp);
        inp.addEventListener('input', () => autoResizeInlineTextarea(inp));
        inp.addEventListener('click', (ev) => ev.stopPropagation());
        inp.addEventListener('dblclick', (ev) => ev.stopPropagation());
        inp.focus(); inp.select();
        let saved = false;
        const commit = async () => {
          if (saved) return; saved = true;
          const nextLine = formatBulletLine(b, { text: inp.value.replace(/\r?\n/g, ' ') });
          if (nextLine === arr[idx]) { renderCanvas(); return; }
          await updateLine(
            { path: curState.currentPath, lineIndex: idx, rendered: arr.join('\n') },
            (lines, i) => { lines[i] = nextLine; return lines; }
          );
          renderCanvas();
        };
        inp.addEventListener('keydown', (ev) => {
          if (ev.isComposing) return;
          if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); }
          if (ev.key === 'Escape') { ev.preventDefault(); saved = true; renderCanvas(); }
        });
        inp.addEventListener('blur', commit);
        if (box) {
          // Keep focus in the text while pressing a button, so blur does not autosave before 삭제/취소 runs
          box.addEventListener('pointerdown', (ev) => { if (ev.target !== inp) ev.preventDefault(); });
          box.addEventListener('mousedown', (ev) => { if (ev.target !== inp) ev.preventDefault(); });
          box.addEventListener('click', (ev) => ev.stopPropagation());
          box.addEventListener('dblclick', (ev) => ev.stopPropagation());
          box.querySelector('[data-ed-save]').addEventListener('click', () => { void commit(); });
          box.querySelector('[data-ed-cancel]').addEventListener('click', () => {
            if (saved) return;
            saved = true;
            renderCanvas();
          });
          box.querySelector('[data-ed-delete]').addEventListener('click', async () => {
            if (saved) return;
            saved = true;
            if (await confirmDelete()) return;
            saved = false;
            if (inp.isConnected) inp.focus();
          });
        }
        return;
      }

      // Daily log item edit: text + kind switcher + date selector (quick chips + calendar + optional > trace)
      const today = getToday();
      let selectedDate = curDailyDate;
      // Closed items (done/canceled/migrated/scheduled) show their own state so 할 일 stays pickable to reopen them
      const closedLabel = { done: '× 완료', canceled: '~ 취소', migrated: '> 이월', scheduled: '< 예약' }[b.kind];
      const baseKindGroup = closedLabel ? 'closed'
        : (b.kind === 'event' ? 'event' : ((b.kind === 'note' || b.kind === 'plain') ? 'note' : 'todo'));
      let selectedKindGroup = baseKindGroup;
      const kindChoices = [
        ...(closedLabel ? [{ key: 'closed', label: closedLabel }] : []),
        { key: 'todo', label: '• 할 일' },
        { key: 'note', label: '– 노트' },
        { key: 'event', label: '○ 일정' }
      ];
      const getEffectiveEditedKind = () => {
        if (selectedKindGroup === baseKindGroup) return null;
        return selectedKindGroup === 'todo' && b.priority ? 'priority' : selectedKindGroup;
      };
      const canKeepTraceForCurrent = () => {
        const eff = getEffectiveEditedKind() || b.kind;
        return eff === 'todo' || eff === 'priority';
      };

      itemEl?.classList.add('editing');
      const box = document.createElement('div');
      box.className = 'item-edit-box';

      const dToday = today;
      const dTomorrow = addDaysStr(today, 1);
      const dPlus2 = addDaysStr(today, 2);
      const dPlus7 = addDaysStr(today, 7);
      const dNextMon = nextMondayStr(today);
      const presets = [
        { label: '오늘', date: dToday },
        { label: '내일', date: dTomorrow },
        { label: '+2일', date: dPlus2 },
        { label: '+1주', date: dPlus7 },
        { label: '다음 월', date: dNextMon }
      ];

      box.innerHTML =
        `<textarea class="inline-edit item-edit-text" rows="1" autocomplete="off"></textarea>` +
        `<div class="item-edit-kind-row">` +
          `<span class="item-edit-date-lbl">유형</span>` +
          `<div class="item-edit-chips">` +
            kindChoices.map((k) =>
              `<button type="button" class="dm-chip${selectedKindGroup === k.key ? ' active' : ''}" data-ed-kind="${k.key}">${k.label}</button>`
            ).join('') +
          `</div>` +
        `</div>` +
        `<div class="item-edit-date-row">` +
          `<span class="item-edit-date-lbl">📅 날짜</span>` +
          `<div class="item-edit-chips">` +
            presets.map((p) =>
              `<button type="button" class="dm-chip${selectedDate === p.date ? ' active' : ''}" data-ed-date="${p.date}" title="${p.date} ${formatWeekdayKo(p.date)}">${p.label}</button>`
            ).join('') +
          `</div>` +
          `<input type="date" class="item-edit-date-inp" value="${curDailyDate}" aria-label="항목 날짜" />` +
          `<span class="item-edit-date-badge"></span>` +
        `</div>` +
        `<div class="item-edit-foot">` +
          `<div class="item-edit-left">` +
            `<label class="item-edit-trace" style="display:none"><input type="checkbox" class="item-edit-trace-chk" /><span>원본에 <code>&gt;</code> 이월 흔적 남기기</span></label>` +
          `</div>` +
          `<div class="item-edit-btns">` +
            `<button type="button" class="micro-btn danger" data-ed-delete="1" title="이 항목 삭제">삭제</button>` +
            `<button type="button" class="micro-btn" data-ed-cancel="1">취소</button>` +
            `<button type="button" class="micro-btn primary" data-ed-save="1">저장</button>` +
          `</div>` +
        `</div>`;

      const textInp = box.querySelector('.item-edit-text');
      const dateInp = box.querySelector('.item-edit-date-inp');
      const dateBadge = box.querySelector('.item-edit-date-badge');
      const deleteBtn = box.querySelector('[data-ed-delete]');
      const traceWrap = box.querySelector('.item-edit-trace');
      const traceChk = box.querySelector('.item-edit-trace-chk');
      const saveBtn = box.querySelector('[data-ed-save]');
      const cancelBtn = box.querySelector('[data-ed-cancel]');

      textInp.value = b.text;
      el.replaceWith(box);
      autoResizeInlineTextarea(textInp);
      textInp.addEventListener('input', () => autoResizeInlineTextarea(textInp));
      box.addEventListener('click', (e) => e.stopPropagation());
      box.addEventListener('dblclick', (e) => e.stopPropagation());

      const syncDateUI = () => {
        const moved = selectedDate !== curDailyDate;
        if (dateInp && dateInp.value !== selectedDate) dateInp.value = selectedDate;
        box.querySelectorAll('[data-ed-date]').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.edDate === selectedDate);
        });
        box.querySelectorAll('[data-ed-kind]').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.edKind === selectedKindGroup);
        });
        if (dateBadge) {
          dateBadge.textContent = moved
            ? `→ ${formatCompactDateLabel(selectedDate, today)}`
            : formatWeekdayKo(selectedDate);
          dateBadge.classList.toggle('is-moved', moved);
        }
        if (traceWrap) traceWrap.style.display = (moved && canKeepTraceForCurrent()) ? 'inline-flex' : 'none';
        if (saveBtn) {
          saveBtn.textContent = moved
            ? `${Number(selectedDate.slice(5, 7))}/${Number(selectedDate.slice(8, 10))}로 이동·저장`
            : '저장';
        }
      };
      syncDateUI();

      box.querySelectorAll('[data-ed-kind]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectedKindGroup = btn.dataset.edKind;
          syncDateUI();
        });
      });

      box.querySelectorAll('[data-ed-date]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectedDate = btn.dataset.edDate;
          syncDateUI();
        });
      });

      const onDatePick = () => {
        if (isValidDateStr(dateInp.value)) {
          selectedDate = dateInp.value;
          syncDateUI();
        }
      };
      dateInp?.addEventListener('input', onDatePick);
      dateInp?.addEventListener('change', onDatePick);

      let finished = false;
      const cancel = () => {
        if (finished) return;
        finished = true;
        renderCanvas();
      };
      const commit = async () => {
        if (finished) return;
        const targetDate = isValidDateStr(dateInp?.value) ? dateInp.value : selectedDate;
        if (!isValidDateStr(targetDate)) {
          showToast('날짜 형식이 올바르지 않습니다.');
          return;
        }
        finished = true;
        if (saveBtn) saveBtn.disabled = true;
        const res = await rescheduleDailyItem({
          srcPath: curState.currentPath,
          lineIndex: idx,
          targetDate,
          editedText: textInp.value.replace(/\r?\n/g, ' '),
          editedKind: getEffectiveEditedKind(),
          keepTrace: Boolean(traceChk?.checked) && canKeepTraceForCurrent()
        });
        if (!res?.ok) {
          finished = false;
          if (saveBtn) saveBtn.disabled = false;
          return;
        }
        if (!res.moved) renderCanvas();
      };

      const removeItem = async () => {
        if (finished) return;
        const buttons = [deleteBtn, saveBtn, cancelBtn].filter(Boolean);
        finished = true;
        buttons.forEach((btn) => { btn.disabled = true; });
        if (await confirmDelete()) return;
        finished = false;
        buttons.forEach((btn) => { btn.disabled = false; });
      };

      deleteBtn?.addEventListener('click', (e) => { e.stopPropagation(); void removeItem(); });
      saveBtn?.addEventListener('click', (e) => { e.stopPropagation(); void commit(); });
      cancelBtn?.addEventListener('click', (e) => { e.stopPropagation(); cancel(); });
      textInp.addEventListener('keydown', (ev) => {
        if (ev.isComposing) return;
        if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void commit(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
      });
      dateInp?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); void commit(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
      });

      textInp.focus();
      textInp.select();
    };

    canvas.querySelectorAll('[data-edit-line]').forEach((el) => {
      const item = el.closest('.item');
      el.addEventListener('click', (e) => {
        if (e.target.closest('a, button, img, input, textarea')) return;
        if (item && item.classList.contains('is-empty')) {
          e.stopPropagation();
          startBulletInlineEdit(el);
          return;
        }
        if (!item || !item.querySelector('.item-actions')) return;
        e.stopPropagation();
        const wasOpen = item.classList.contains('actions-open');
        canvas.querySelectorAll('.item.actions-open').forEach((o) => o.classList.remove('actions-open'));
        if (!wasOpen) item.classList.add('actions-open');
      });
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        startBulletInlineEdit(el);
      });
    });

    canvas.querySelectorAll('[data-toggle-item-actions]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = btn.closest('.item');
        if (!item) return;
        const wasOpen = item.classList.contains('actions-open');
        canvas.querySelectorAll('.item.actions-open').forEach((o) => o.classList.remove('actions-open'));
        if (!wasOpen) item.classList.add('actions-open');
      });
    });

    canvas.querySelectorAll('[data-tap-edit-line]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = btn.closest('.item');
        const textEl = item?.querySelector('[data-edit-line]');
        if (textEl) startBulletInlineEdit(textEl);
      });
    });

    canvas.querySelectorAll('[data-edit-para]').forEach((el) => {
      const startEdit = (e) => {
        e.stopPropagation();
        const idx = Number(el.dataset.editPara);
        const path = getState().currentPath;
        const arr = getState().currentContent.split(/\r?\n/);
        const ta = document.createElement('textarea');
        ta.className = 'inline-edit'; ta.rows = 2; ta.style.width = '100%'; ta.value = arr[idx];
        el.replaceWith(ta); ta.focus(); ta.select();
        let saved = false;
        const commit = async () => {
          if (saved) return; saved = true;
          const nextLine = ta.value.replace(/\r?\n/g, ' ');
          if (nextLine === arr[idx]) { renderCanvas(); return; }
          await updateLine(
            { path, lineIndex: idx, rendered: arr.join('\n') },
            (lines, i) => { lines[i] = nextLine; return lines; }
          );
          renderCanvas();
        };
        ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); } if (ev.key === 'Escape') { saved = true; renderCanvas(); } });
        ta.addEventListener('blur', commit);
      };
      el.addEventListener('dblclick', startEdit);
      bindDoubleTap(el, startEdit);
    });

    canvas.querySelectorAll('[data-edit-quote]').forEach((el) => {
      const startEdit = (e) => {
        e.stopPropagation();
        const idx = Number(el.dataset.editQuote);
        const path = getState().currentPath;
        const arr = getState().currentContent.split(/\r?\n/);
        const rawVal = arr[idx].replace(/^>\s?/, '');
        const ta = document.createElement('textarea');
        ta.className = 'inline-edit'; ta.rows = Math.max(2, Math.min(6, Math.ceil(rawVal.length / 46)));
        ta.style.width = '100%'; ta.value = rawVal;
        el.replaceWith(ta); ta.focus(); ta.select();
        let saved = false;
        const commit = async () => {
          if (saved) return; saved = true;
          const nextLine = '> ' + ta.value.replace(/\r?\n/g, ' ');
          if (nextLine === arr[idx]) { renderCanvas(); return; }
          await updateLine(
            { path, lineIndex: idx, rendered: arr.join('\n') },
            (lines, i) => { lines[i] = nextLine; return lines; }
          );
          renderCanvas();
        };
        ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); } if (ev.key === 'Escape') { saved = true; renderCanvas(); } });
        ta.addEventListener('blur', commit);
      };
      el.addEventListener('dblclick', startEdit);
      bindDoubleTap(el, startEdit);
    });

    const syms = [
      { key: 'todo', glyph: '•', md: '- [ ] ' },
      { key: 'priority', glyph: '*', md: '- [ ] * ' },
      { key: 'event', glyph: '○', md: '- `○` ' },
      { key: 'note', glyph: '–', md: '- `–` ' }
    ];
    const addCtxModes = [
      { key: 'none', label: '영역' },
      { key: '직장', label: '@직장' },
      { key: '집', label: '@집' },
      { key: '외출', label: '@외출' },
      { key: '어디서나', label: '@어디서나' }
    ];

    canvas.querySelectorAll('.add-row').forEach((row) => {
      const btn = row.querySelector('.sym-pick');
      const initSymKey = btn?.dataset.sym || 'todo';
      let sIdx = Math.max(0, syms.findIndex((s) => s.key === initSymKey));
      let cIdx = 0;
      const curDailyDate = row.dataset.curDaily || '';
      let targetAddDate = curDailyDate;
      const secId = row.dataset.addSec || '';
      const suggestBox = secId ? canvas.querySelector(`.add-date-suggest[data-add-suggest-sec="${secId}"]`) : null;
      const ctxBtn = row.querySelector('.ctx-add-pick');
      const dateWrap = row.querySelector('.add-date-wrap');
      const dateBtn = row.querySelector('[data-add-date-toggle]');
      const datePop = row.querySelector('.add-date-pop');
      const dateInp = row.querySelector('.add-date-pop .dm-date-inp');
      const inp = row.querySelector('.add-input');
      const submitBtn = row.querySelector('[data-row-submit]');
      const linkBtn = row.querySelector('[data-row-link]');
      const imgBtn = row.querySelector('[data-row-img]');
      const closeBtn = row.querySelector('[data-row-close]');

      const syncAddDateUI = () => {
        if (!curDailyDate || !dateBtn) return;
        const today = getToday();
        dateBtn.textContent = formatCompactDateLabel(targetAddDate, today);
        dateBtn.classList.toggle('is-other-day', targetAddDate !== curDailyDate);
        if (dateInp && dateInp.value !== targetAddDate) dateInp.value = targetAddDate;
        dateWrap?.querySelectorAll('[data-dm-date]').forEach((b) => {
          b.classList.toggle('active', b.dataset.dmDate === targetAddDate);
        });
      };

      const updateAddDateSuggestion = () => {
        if (!curDailyDate || !suggestBox) return;
        const today = getToday();
        const hit = detectNaturalDate(inp.value, today);
        if (!hit || hit.date === targetAddDate) {
          suggestBox.style.display = 'none';
          suggestBox.innerHTML = '';
          return;
        }
        suggestBox.style.display = '';
        suggestBox.innerHTML = `<button type="button" class="suggest-pill" data-add-apply-date="${hit.date}">✦ "${escapeHtml(hit.label)}" 감지 → ${hit.date.slice(5)} ${formatWeekdayKo(hit.date)}로 지정</button>`;
      };

      suggestBox?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-add-apply-date]');
        if (!b) return;
        e.stopPropagation();
        targetAddDate = b.dataset.addApplyDate;
        syncAddDateUI();
        updateAddDateSuggestion();
        inp.focus();
      });

      if (dateWrap) {
        dateWrap.addEventListener('click', (e) => e.stopPropagation());
        dateBtn?.addEventListener('click', (e) => {
          e.stopPropagation();
          const willOpen = !dateWrap.classList.contains('open');
          document.querySelectorAll('.date-jump.open, .daily-move-wrap.open, .add-date-wrap.open, .ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open')
            .forEach((w) => w.classList.remove('open', 'picker-open', 'col-open'));
          if (willOpen) {
            dateWrap.classList.add('open');
            if (datePop) clampPopover(datePop);
          }
        });
        dateWrap.querySelectorAll('[data-dm-date]').forEach((b) => {
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            targetAddDate = b.dataset.dmDate;
            dateWrap.classList.remove('open');
            syncAddDateUI();
            updateAddDateSuggestion();
            inp.focus();
          });
        });
        const onAddDatePick = () => {
          if (isValidDateStr(dateInp?.value)) {
            targetAddDate = dateInp.value;
            syncAddDateUI();
            updateAddDateSuggestion();
          }
        };
        dateInp?.addEventListener('input', onAddDatePick);
        dateInp?.addEventListener('change', onAddDatePick);
      }

      let submitting = false;
      const isTouchOnlyInput = () => Boolean(
        window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches &&
        !window.matchMedia('(pointer: fine)').matches
      );

      const resizeRowTextarea = () => {
        if (!inp) return;
        inp.style.height = 'auto';
        const nextH = inp.scrollHeight > 0 ? Math.min(inp.scrollHeight, 160) : 26;
        inp.style.height = `${nextH}px`;
      };

      const syncRowSubmitLabel = () => {
        if (!submitBtn) return;
        const count = parseMultilineQuickItems(inp.value).length;
        submitBtn.textContent = count >= 2 ? `${count}건 추가` : '추가';
      };

      const docPath = getState().currentPath;
      const docRendered = getRenderedContent(docPath);
      const insertAtRow = async (rawLines, symKey = 'todo') => {
        const linesToInsert = Array.isArray(rawLines) ? rawLines : [rawLines];
        if (!linesToInsert.length) return;
        if (curDailyDate && targetAddDate && targetAddDate !== curDailyDate) {
          const dstPath = `bujo/daily/${targetAddDate}.md`;
          const secRegex = symKey === 'event' ? /^일정\s*·\s*핵심$/ : (symKey === 'note' ? /^메모(?:\s*·\s*회고)?$/ : /^할\s*일$/);
          const fallbackHeading = symKey === 'event' ? '## 일정 · 핵심' : (symKey === 'note' ? '## 메모 · 회고' : '## 할 일');
          const res = await appendEntryToFile(dstPath, linesToInsert, {
            secRegex,
            fallbackHeading,
            createTemplateFn: () => newDailyTemplate(targetAddDate)
          });
          if (res?.ok) {
            inp.value = '';
            resizeRowTextarea();
            syncRowSubmitLabel();
            updateAddDateSuggestion();
            const cntSuffix = linesToInsert.length >= 2 ? ` ${linesToInsert.length}건` : '';
            showToast(`${targetAddDate} ${formatWeekdayKo(targetAddDate)}에${cntSuffix} 추가됨`, '열기', () => openFile(dstPath));
          }
          return;
        }
        const saved = await withFileLock(docPath, async () => {
          const raw = getLatestContent(docPath);
          if (typeof raw !== 'string') return { ok: false };
          const arr = raw.split(/\r?\n/);
          let insertAt = Number(row.dataset.insert);
          const renderedLines = String(docRendered ?? raw).split(/\r?\n/);
          const section = findEnclosingH2(renderedLines, insertAt);
          if (section && renderedLines.join('\n') !== arr.join('\n')) {
            // Lines shifted since this row was drawn: add to the same section instead of a stale index
            const secRe = new RegExp(`^${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
            insertBlockIntoSection(arr, secRe, linesToInsert, `## ${section}`);
            return persistFile(docPath, arr.join('\n'));
          }
          while (insertAt > 0 && arr[insertAt - 1].trim() === '') insertAt--;
          // Replace single empty placeholder line (e.g. "- `–` ") if present at section tail
          if (insertAt > 0 && /^\s*-\s*(?:\[[ xX~]\]\s*(?:•\s*)?|`?(?:–|○|\*)`?\s*)?$/.test(arr[insertAt - 1])) {
            arr.splice(insertAt - 1, 1, ...linesToInsert);
          } else {
            arr.splice(insertAt, 0, ...linesToInsert);
          }
          return persistFile(docPath, arr.join('\n'));
        });
        if (!saved?.ok) return;
        renderCanvas();
        if (linesToInsert.length >= 2) {
          showToast(`${linesToInsert.length}건 추가되었습니다.`);
        }
      };

      const submitRowInput = async () => {
        if (submitting) return;
        const parsedItems = parseMultilineQuickItems(inp.value);
        if (!parsedItems.length) return;
        submitting = true;
        try {
          const sym = syms[sIdx];
          const hasUrl = parsedItems.some((it) => isSingleHttpUrl(it.text));
          if (hasUrl) showToast('링크 제목 자동 변환 중...');
          const resolvedItems = await Promise.all(parsedItems.map(async (it) => {
            if (isSingleHttpUrl(it.text)) {
              const resolved = await resolveSmartLink(it.text, storage);
              return { indent: it.indent, text: resolved.markdown };
            }
            return it;
          }));
          const mdLines = formatMultilineQuickEntries(resolvedItems, {
            sym: sym.key,
            ctx: addCtxModes[cIdx].key
          });
          await insertAtRow(mdLines, sym.key);
        } finally {
          submitting = false;
        }
      };

      closeBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        row.classList.add('collapsed');
        if (suggestBox) { suggestBox.style.display = 'none'; suggestBox.innerHTML = ''; }
      });

      submitBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        void submitRowInput();
      });

      const setSym = (idx) => {
        sIdx = idx;
        btn.textContent = syms[sIdx].glyph;
        btn.classList.toggle('is-priority', syms[sIdx].key === 'priority');
        if (ctxBtn) ctxBtn.style.display = (syms[sIdx].key === 'todo' || syms[sIdx].key === 'priority') ? '' : 'none';
      };
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setSym((sIdx + 1) % syms.length);
      });
      inp.addEventListener(SNIPPET_TYPE_EVENT, (e) => setSym(syms.findIndex((s) => s.key === e.detail.key)));

      ctxBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        cIdx = (cIdx + 1) % addCtxModes.length;
        const m = addCtxModes[cIdx];
        const def = CONTEXT_MAP[m.key];
        ctxBtn.className = 'ctx-add-pick' + (def ? ` ctx-tone ${def.cls}` : '');
        ctxBtn.innerHTML = def ? `<span class="at-sigil">@</span>${escapeHtml(def.key)}` : escapeHtml(m.label);
      });

      linkBtn?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const existing = inp.value.trim();
        const raw = existing || await openPromptDialog({
          title: '스마트 링크 추가',
          message: '추가할 유튜브 또는 웹페이지 URL을 붙여넣으세요.',
          placeholder: 'https://...',
          okText: '변환'
        });
        if (!raw || !/^https?:\/\//i.test(raw.trim())) return;
        showToast('링크 제목 조회 중...');
        const resolved = await resolveSmartLink(raw.trim(), storage);
        inp.value = resolved.markdown;
        resizeRowTextarea();
        syncRowSubmitLabel();
        inp.focus();
        showToast(`제목 변환됨: ${resolved.title.slice(0, 36)}`);
      });

      imgBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerFilePicker(async (files) => {
          try {
            showToast('이미지 압축·업로드 중...');
            const res = await uploadAndFormatImage(files[0], getState().currentPath, inp.value.trim());
            await insertAtRow(`- \`–\` ${res.markdown}`, 'note');
            showToast(`이미지 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()} · EXIF 제거)`);
          } catch (err) {
            showToast(err.message || '이미지 첨부 실패');
          }
        });
      });

      inp.addEventListener('input', () => {
        updateAddDateSuggestion();
        resizeRowTextarea();
        syncRowSubmitLabel();
      });
      inp.addEventListener('keydown', async (e) => {
        if (e.isComposing) return;
        if (e.key === 'Escape') {
          row.classList.add('collapsed');
          if (suggestBox) { suggestBox.style.display = 'none'; suggestBox.innerHTML = ''; }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          await submitRowInput();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !isTouchOnlyInput()) {
          e.preventDefault();
          await submitRowInput();
        }
      });
    });
  }

  return {
    renderNav,
    renderContextsCanvas,
    renderCanvas,
    getRenderedContent,
    updateStats,
    moveInboxItemToDaily,
    moveInboxItemToCollection,
    bindSidebarEvents
  };
}
