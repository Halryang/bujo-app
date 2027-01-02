// Modals Controller: Global Search, Migration Review, Unified Quick Compose / New Note,
// Conflict Resolution, and GitHub Settings.

import {
  CONTEXT_MAP, addCollectionLinkToIndex, addDaysStr, addMonthsStr, baseName,
  detectNaturalDate, escapeAttr, escapeHtml,
  formatBulletLine, formatMultilineQuickEntries, insertBlockIntoSection, isValidDateStr,
  newCollectionTemplate, newDailyTemplate, newInboxTemplate, newMonthlyTemplate,
  parseBulletLine, parseMultilineQuickItems, parseRepeatTag, prepareMigration, relativeAssetHref,
  searchVault, setBulletStatusAndMove, slugifyFilename, todayStr
} from './bujo-core.js';
import {
  compressImage, extractYoutubeId, generateAssetFilename,
  isSingleHttpUrl, resolveSmartLink
} from './media.js';
import { SNIPPET_TYPE_EVENT } from './snippets.js';
import {
  clearPendingDraft, closeMobileDrawer, openConfirmDialog, openPromptDialog, setSavePill, showToast
} from './ui-helpers.js';

const CAT_LABELS = { daily: '데일리', qt: 'QT', collections: '컬렉션', inbox: '인박스', weekly: '주간', core: '핵심' };

function formatWeekdayKo(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const names = ['일', '월', '화', '수', '목', '금', '토'];
  return `(${names[new Date(y, m - 1, d).getDay()]})`;
}

export function createModalsController({
  storage,
  getVault,
  getState,
  setState,
  withFileLock,
  persistFile,
  appendEntryToFile,
  fetchIfMissing,
  flushPendingSave,
  findLatestMonthlyContent,
  openFile,
  renderCanvas,
  renderContextsCanvas,
  triggerFilePicker,
  rebuildVaultAndNav,
  loadVault,
  resetAppAfterLogout,
  syncMoreMenuLabels
}) {
  const conflictQueue = [];
  let pendingConflict = null; // { path, localContent, latestContent, latestVersion, fromOutbox }
  let searchCategory = 'all';

  // Compose state
  let composeTab = 'quick';
  let qSym = 'todo';
  let qCtx = 'none';
  let qRepeat = '';
  let activeComposeTray = '';
  let qAttachments = [];
  let nAttachments = [];

  const getToday = () => todayStr() || storage.lastTreeInfo.today;

  // ============================================================
  // Conflict Modal (Queued — handles multi-file outbox conflicts without data loss)
  // ============================================================
  function showConflictModalItem(info) {
    pendingConflict = info;
    const moreLabel = conflictQueue.length > 0 ? ` (대기 +${conflictQueue.length}건)` : '';
    document.getElementById('conflictPathLabel').textContent = `${info.path}${moreLabel}`;
    document.getElementById('conflictRemotePreview').value = info.latestContent || '';
    document.getElementById('conflictModal').classList.add('open');
  }

  function openConflictModal(info) {
    if (!info || !info.path) return;
    if (pendingConflict) {
      if (pendingConflict.path === info.path) {
        showConflictModalItem(info);
        return;
      }
      const existingIdx = conflictQueue.findIndex((c) => c.path === info.path);
      if (existingIdx >= 0) conflictQueue[existingIdx] = info;
      else conflictQueue.push(info);
      const moreLabel = ` (대기 +${conflictQueue.length}건)`;
      document.getElementById('conflictPathLabel').textContent = `${pendingConflict.path}${moreLabel}`;
      return;
    }
    showConflictModalItem(info);
  }

  function closeConflictModal({ advanceQueue = true } = {}) {
    document.getElementById('conflictModal')?.classList.remove('open');
    pendingConflict = null;
    if (advanceQueue && conflictQueue.length > 0) {
      const next = conflictQueue.shift();
      showConflictModalItem(next);
    }
  }

  // ============================================================
  // Global Search Modal
  // ============================================================
  function openSearchModal() {
    const modal = document.getElementById('searchModal');
    modal.classList.add('open');
    const inp = document.getElementById('searchInput');
    inp.value = '';
    renderSearchResults();
    setTimeout(() => inp.focus(), 40);
  }

  function closeSearchModal() {
    document.getElementById('searchModal')?.classList.remove('open');
  }

  function renderSearchResults() {
    const q = document.getElementById('searchInput').value;
    const list = searchVault(storage.filesMap, storage.metaMap, q, searchCategory);
    const el = document.getElementById('searchResults');
    if (!list.length) {
      el.innerHTML = `<div style="padding:20px;text-align:center;font-size:13px;color:var(--bw-syntax)">검색 결과가 없습니다.</div>`;
      return;
    }
    el.innerHTML = list.map((r, idx) =>
      `<button type="button" class="search-item${idx === 0 ? ' selected' : ''}" data-search-open="${escapeAttr(r.path)}">` +
        `<div class="search-item-top">` +
          `<span class="search-item-title">${escapeHtml(r.title)}</span>` +
          `<span class="search-item-cat">${escapeHtml(CAT_LABELS[r.category] || r.category)} · ${escapeHtml(r.path.replace(/^bujo\//, ''))}</span>` +
        `</div>` +
        (r.snippet ? `<div class="search-item-snip">${escapeHtml(r.snippet)}</div>` : '') +
      `</button>`
    ).join('');
  }

  // ============================================================
  // Migration Review Modal
  // ============================================================
  function openMigrateModal() {
    renderMigrateModal();
    document.getElementById('migrateModal').classList.add('open');
  }

  function closeMigrateModal() {
    document.getElementById('migrateModal')?.classList.remove('open');
  }

  function renderMigrateModal() {
    const body = document.getElementById('migrateBody');
    const vault = getVault();
    const items = vault ? vault.migrationTasks : [];
    const today = storage.lastTreeInfo.today || todayStr();
    const ym = today.slice(0, 7);

    if (!items.length) {
      body.innerHTML = `<div style="padding:26px 8px;text-align:center;color:var(--bw-text-soft);font-size:13.5px">이전 데일리 로그에 미완료 항목이 없습니다. 깔끔하게 정리되었습니다!</div>`;
      return;
    }

    body.innerHTML =
      `<p style="font-size:12.5px;color:var(--bw-text-soft);margin-bottom:12px;line-height:1.55">` +
        `불렛저널의 핵심은 <strong>의식적인 선별</strong>입니다. 각 항목이 여전히 가치 있는지 확인하고 이월(<code>&gt;</code>), 월간 스케줄(<code>&lt;</code>), 완료(<code>×</code>), 취소(<code>~</code>)를 선택하세요.` +
      `</p>` +
      items.map((t, idx) =>
        `<div class="mig-item" data-mig-idx="${idx}">` +
          `<div class="mig-item-text">${t.priority ? '<span class="prio-star">*</span>' : ''}${escapeHtml(t.text)}</div>` +
          `<div class="mig-item-meta"><span>원본: ${escapeHtml(t.sourceName)}</span>${t.context ? `<span>@${escapeHtml(t.context)}</span>` : ''}</div>` +
          `<div class="mig-actions">` +
            `<button type="button" class="mig-btn primary" data-mig-act="today" data-mig-idx="${idx}">&gt; 오늘(${today.slice(5)})로 이월</button>` +
            `<button type="button" class="mig-btn" data-mig-act="monthly" data-mig-idx="${idx}">&lt; ${ym} 월간으로</button>` +
            `<button type="button" class="mig-btn done" data-mig-act="done" data-mig-idx="${idx}">× 완료</button>` +
            `<button type="button" class="mig-btn cancel" data-mig-act="cancel" data-mig-idx="${idx}">~ 취소</button>` +
          `</div>` +
        `</div>`
      ).join('');
  }

  // ============================================================
  // Recurring Task Helper + Unified Quick Compose / New Note Sheet
  // ============================================================
  function getFileH2Sections(relPath) {
    const content = storage.filesMap.get(relPath) || (relPath.startsWith('bujo/daily/') ? newDailyTemplate(baseName(relPath)) : '');
    const headings = [];
    for (const ln of String(content).split(/\r?\n/)) {
      const m = ln.match(/^##\s+(.+)$/);
      if (m) headings.push(m[1].trim());
    }
    const usable = headings.filter((h) => !/^완료$/.test(h));
    return usable.length ? usable : headings;
  }

  function populateComposeSections(targetPath, preferYoutube = false) {
    const sel = document.getElementById('qSectionSelect');
    const field = document.getElementById('qSectionField');
    const sections = getFileH2Sections(targetPath);
    if (!sections.length) {
      field.style.display = 'none';
      sel.innerHTML = '';
      return;
    }
    field.style.display = '';
    sel.innerHTML = sections.map((s) => `<option value="${escapeAttr(s)}">## ${escapeHtml(s)}</option>`).join('');

    let pick = '';
    if (preferYoutube) pick = sections.find((s) => /유튜브|영상|클립/.test(s)) || '';
    if (!pick) {
      if (qSym === 'event') pick = sections.find((s) => /일정/.test(s)) || '';
      else if (qSym === 'note') pick = sections.find((s) => /메모|회고|유튜브|만족|코디/.test(s)) || '';
      else pick = sections.find((s) => /할\s*일|체크리스트|읽고\s*싶은|사고\s*싶은|항목/.test(s)) || '';
    }
    sel.value = pick || sections[0];
  }

  async function maybeScheduleRecurringTask(sourcePath, originalLine, updatedLines) {
    const before = parseBulletLine(originalLine);
    if (!before || (before.kind !== 'todo' && before.kind !== 'priority')) return;
    const freq = parseRepeatTag(before.text);
    if (!freq) return;
    const expectedDone = formatBulletLine(before, { kind: 'done', priority: before.kind === 'priority' });
    if (!updatedLines.some((l) => l === expectedDone)) return;

    const today = storage.lastTreeInfo.today || todayStr();
    const baseMatch = sourcePath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/);
    const baseDate = baseMatch ? baseMatch[1] : today;
    const nextDate = freq === '매일' ? addDaysStr(baseDate, 1)
      : freq === '매주' ? addDaysStr(baseDate, 7)
      : freq === '격주' ? addDaysStr(baseDate, 14)
      : freq === '매달' ? addMonthsStr(baseDate, 1)
      : addMonthsStr(baseDate, 12);

    const nextPath = `bujo/daily/${nextDate}.md`;
    const existing = storage.filesMap.get(nextPath) || '';
    const cleanLine = formatBulletLine(before, { indent: '', kind: before.kind === 'priority' ? 'priority' : 'todo', priority: before.kind === 'priority' });
    if (existing.split(/\r?\n/).some((l) => l.trim() === cleanLine)) return;

    const res = await appendEntryToFile(nextPath, [cleanLine], {
      secRegex: /^할\s*일$|^항목$/,
      fallbackHeading: '## 할 일',
      createTemplateFn: () => newDailyTemplate(nextDate)
    });
    if (res?.ok) showToast(`🔁 다음 반복(${nextDate})에 자동 추가됨`);
  }

  function toggleComposeTray(name = '') {
    activeComposeTray = activeComposeTray === name ? '' : name;
    document.querySelectorAll('#composeQuickPane [data-tray-panel]').forEach((p) => {
      p.classList.toggle('open', p.dataset.trayPanel === activeComposeTray);
    });
    document.querySelectorAll('#qSummaryBar [data-q-tray]').forEach((c) => {
      c.classList.toggle('active', c.dataset.qTray === activeComposeTray);
    });
  }

  function getEffectiveQuickTargetPath() {
    const selVal = document.getElementById('qTargetSelect').value;
    if (selVal === '__daily__') {
      const today = getToday();
      const rawVal = document.getElementById('qDateInput').value;
      const dateVal = isValidDateStr(rawVal) ? rawVal : today;
      return `bujo/daily/${dateVal}.md`;
    }
    return selVal;
  }

  function syncComposeSummaryChips() {
    const isDaily = document.getElementById('qTargetSelect').value === '__daily__';
    const isTask = qSym === 'todo' || qSym === 'priority';

    const dateChip = document.getElementById('qChipDate');
    if (dateChip) {
      dateChip.style.display = '';
      if (isDaily) {
        const today = getToday();
        const rawVal = document.getElementById('qDateInput').value;
        const val = isValidDateStr(rawVal) ? rawVal : today;
        const wk = formatWeekdayKo(val);
        let label = `${Number(val.slice(5, 7))}/${Number(val.slice(8, 10))} ${wk}`;
        if (val === today) label = `오늘 ${wk}`;
        else if (val === addDaysStr(today, 1)) label = `내일 ${wk}`;
        else if (val === addDaysStr(today, 2)) label = `모레 ${wk}`;
        dateChip.textContent = label;
        dateChip.classList.add('set');
      } else {
        dateChip.textContent = '📅 날짜 지정';
        dateChip.classList.remove('set');
      }
    }

    const ctxChip = document.getElementById('qChipCtx');
    if (ctxChip) {
      ctxChip.style.display = isTask ? '' : 'none';
      ctxChip.classList.remove('set', 'ctx-tone', 'ctx-work', 'ctx-home', 'ctx-out', 'ctx-any');
      if (qCtx && qCtx !== 'none' && CONTEXT_MAP[qCtx]) {
        const def = CONTEXT_MAP[qCtx];
        ctxChip.textContent = `@${def.key}`;
        ctxChip.classList.add('set', 'ctx-tone', def.cls);
      } else {
        ctxChip.textContent = '@ 영역';
      }
      if (!isTask && activeComposeTray === 'ctx') toggleComposeTray('');
    }

    const typeChip = document.getElementById('qChipType');
    if (typeChip) {
      const typeLabels = { todo: '• 할 일', priority: '* 중요', event: '○ 일정', note: '– 메모' };
      typeChip.textContent = typeLabels[qSym] || '• 할 일';
      typeChip.classList.toggle('is-prio', qSym === 'priority');
    }

    const repChip = document.getElementById('qChipRepeat');
    if (repChip) {
      repChip.style.display = isTask ? '' : 'none';
      repChip.textContent = qRepeat ? `↻ ${qRepeat}` : '↻ 반복';
      repChip.classList.toggle('set', Boolean(qRepeat));
      if (!isTask && activeComposeTray === 'repeat') toggleComposeTray('');
    }

    const destSum = document.getElementById('qDestSummary');
    if (destSum) {
      const sel = document.getElementById('qTargetSelect');
      const secSel = document.getElementById('qSectionSelect');
      const secTxt = secSel && secSel.value ? ` · ## ${secSel.value}` : '';
      if (isDaily) {
        const today = getToday();
        const rawVal = document.getElementById('qDateInput').value;
        const val = isValidDateStr(rawVal) ? rawVal : today;
        destSum.textContent = `저장: ${val === today ? '오늘 데일리' : `${val} ${formatWeekdayKo(val)}`}${secTxt}`;
      } else {
        const optLabel = sel.selectedOptions[0]?.textContent || '문서';
        destSum.textContent = `저장: ${optLabel}${secTxt}`;
      }
    }
  }

  function updateQuickDateSuggestion() {
    const box = document.getElementById('qDateSuggest');
    if (!box) return;
    const today = getToday();
    const hit = detectNaturalDate(document.getElementById('qContentInput').value, today);
    const currentTarget = getEffectiveQuickTargetPath();
    if (!hit || currentTarget === `bujo/daily/${hit.date}.md`) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    box.style.display = '';
    box.innerHTML = `<button type="button" class="suggest-pill" data-apply-suggest-date="${hit.date}">✦ "${escapeHtml(hit.label)}" 감지 → ${hit.date.slice(5)} ${formatWeekdayKo(hit.date)}로 지정</button>`;
  }

  function syncQuickDailyDateUI() {
    const isDaily = document.getElementById('qTargetSelect').value === '__daily__';
    const today = getToday();
    const dateInput = document.getElementById('qDateInput');
    const val = isValidDateStr(dateInput.value) ? dateInput.value : today;
    document.getElementById('qDateWeekday').textContent = formatWeekdayKo(val);
    document.querySelectorAll('#qDateChips [data-q-day-offset], #qDateChips [data-q-month-offset]').forEach((btn) => {
      const expected = btn.dataset.qDayOffset !== undefined
        ? addDaysStr(today, Number(btn.dataset.qDayOffset))
        : addMonthsStr(today, Number(btn.dataset.qMonthOffset));
      btn.classList.toggle('active', isDaily && val === expected);
    });
    syncComposeSummaryChips();
  }

  function populateComposeTargets(preferredPath = '') {
    const sel = document.getElementById('qTargetSelect');
    const vault = getVault();
    const today = getToday();
    const opts = [`<option value="__daily__">데일리 로그 (날짜 지정)</option>`];
    if (vault) {
      for (const ib of vault.inbox) opts.push(`<option value="${escapeAttr(ib.path)}">인박스 · ${escapeHtml(ib.title)}</option>`);
      for (const col of vault.collections) opts.push(`<option value="${escapeAttr(col.path)}">컬렉션 · ${escapeHtml(col.title)}</option>`);
      for (const mo of vault.monthly.slice(0, 2)) opts.push(`<option value="${escapeAttr(mo.path)}">월간 · ${escapeHtml(mo.title)}</option>`);
    }
    sel.innerHTML = opts.join('');
    const dailyMatch = preferredPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/);
    if (dailyMatch) {
      sel.value = '__daily__';
      document.getElementById('qDateInput').value = dailyMatch[1];
    } else {
      document.getElementById('qDateInput').value = today;
      if (preferredPath && Array.from(sel.options).some((o) => o.value === preferredPath)) {
        sel.value = preferredPath;
      }
    }
    populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
    syncQuickDailyDateUI();
  }

  function autoResizeQuickTextarea() {
    const ta = document.getElementById('qContentInput');
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = ta.scrollHeight > 0 ? Math.min(Math.max(ta.scrollHeight, 82), 240) : 82;
    ta.style.height = `${nextH}px`;
  }

  function syncComposeSubmitLabel() {
    const submitBtn = document.getElementById('btnComposeSubmit');
    if (!submitBtn || submitBtn.disabled) return;
    if (composeTab === 'note') {
      submitBtn.textContent = '만들기';
      return;
    }
    const ta = document.getElementById('qContentInput');
    const count = parseMultilineQuickItems(ta ? ta.value : '').length;
    submitBtn.textContent = count >= 2 ? `${count}건 저장` : '저장';
  }

  function setComposeTab(tab) {
    composeTab = tab;
    document.querySelectorAll('[data-compose-tab]').forEach((b) => b.classList.toggle('active', b.dataset.composeTab === tab));
    document.getElementById('composeQuickPane').style.display = tab === 'quick' ? '' : 'none';
    document.getElementById('composeNotePane').style.display = tab === 'note' ? '' : 'none';
    syncComposeSubmitLabel();
  }

  function renderComposeAttachments(tab) {
    const list = tab === 'quick' ? qAttachments : nAttachments;
    const el = document.getElementById(tab === 'quick' ? 'qAttachList' : 'nAttachList');
    el.innerHTML = list.map((a, idx) =>
      `<div class="attach-thumb"><img src="${a.dataUrl}" alt="" /><button type="button" data-rm-att="${tab}:${idx}">×</button></div>`
    ).join('');
  }

  async function addComposeAttachment(file, tab) {
    const statusEl = document.getElementById(tab === 'quick' ? 'qAttachStatus' : 'nAttachStatus');
    statusEl.textContent = '압축 중...';
    try {
      const c = await compressImage(file, { maxWidth: 1400, quality: 0.82 });
      const item = { base64: c.base64, dataUrl: c.dataUrl, ext: c.ext, filename: generateAssetFilename(c.ext), size: c.size };
      if (tab === 'quick') qAttachments.push(item);
      else nAttachments.push(item);
      renderComposeAttachments(tab);
      statusEl.textContent = `준비됨 (${Math.max(1, Math.round(c.size / 1024))}KB ${c.ext.toUpperCase()})`;
    } catch (err) {
      statusEl.textContent = err.message || '압축 실패';
    }
  }

  function updateNoteTypeFields() {
    const t = document.getElementById('nTypeSelect').value;
    document.getElementById('nTitleField').style.display = (t === 'inbox' || t === 'collection') ? '' : 'none';
    document.getElementById('nDateField').style.display = (t === 'daily' || t === 'monthly') ? '' : 'none';
    document.getElementById('nDateLabel').textContent = t === 'monthly' ? '대상 월 (해당 월의 아무 날짜 선택)' : '날짜';
    document.querySelectorAll('#nTypeChips [data-n-type]').forEach((b) => {
      b.classList.toggle('set', b.dataset.nType === t);
    });
    const destMap = {
      inbox: '저장: bujo/inbox/',
      collection: '저장: bujo/collections/ (목차 자동 연결)',
      daily: '저장: bujo/daily/',
      monthly: '저장: bujo/ 월간 로그 (퓨처 로그 반영)'
    };
    const nDest = document.getElementById('nDestSummary');
    if (nDest) nDest.textContent = destMap[t] || '';
  }

  function openComposeModal({ tab = 'quick', noteType = 'inbox', prefillText = '', preferredTarget = '' } = {}) {
    const st = getState();
    qAttachments = [];
    nAttachments = [];
    qSym = 'todo';
    qRepeat = '';
    qCtx = 'none';
    activeComposeTray = '';
    document.querySelectorAll('#composeQuickPane [data-tray-panel]').forEach((p) => p.classList.remove('open'));
    document.querySelectorAll('#qSummaryBar [data-q-tray]').forEach((c) => c.classList.remove('active'));
    document.querySelectorAll('#qMetaChips [data-q-sym]').forEach((b) => b.classList.toggle('active', b.dataset.qSym === 'todo'));
    document.querySelectorAll('#qCtxChips [data-q-ctx]').forEach((b) => b.classList.toggle('active', b.dataset.qCtx === 'none'));
    document.querySelectorAll('#qRepeatChips [data-q-repeat]').forEach((b) => b.classList.toggle('active', b.dataset.qRepeat === ''));
    renderComposeAttachments('quick');
    renderComposeAttachments('note');
    document.getElementById('qAttachStatus').textContent = '';
    document.getElementById('nAttachStatus').textContent = '';
    document.getElementById('qContentInput').value = prefillText;
    document.getElementById('nTitleInput').value = '';
    document.getElementById('nBodyInput').value = '';
    document.getElementById('nTypeSelect').value = noteType;
    document.getElementById('nDateInput').value = getToday();
    updateNoteTypeFields();
    populateComposeTargets(preferredTarget || (st.viewMode === 'file' ? st.currentPath : ''));
    updateQuickDateSuggestion();
    setComposeTab(tab);
    document.getElementById('composeModal').classList.add('open');
    setTimeout(() => {
      autoResizeQuickTextarea();
      syncComposeSubmitLabel();
      (tab === 'quick' ? document.getElementById('qContentInput') : document.getElementById('nTitleInput')).focus();
    }, 40);
  }

  function closeComposeModal() {
    document.getElementById('composeModal')?.classList.remove('open');
  }

  async function handleSmartLinkButton(textareaId, statusId) {
    const ta = document.getElementById(textareaId);
    const st = document.getElementById(statusId);
    const val = ta.value;
    let bareMatch = null;
    const re = /https?:\/\/[^\s<>]+/gi;
    let m;
    while ((m = re.exec(val)) !== null) {
      const before = val.slice(Math.max(0, m.index - 2), m.index);
      if (before.endsWith('](')) continue;
      bareMatch = { url: m[0], index: m.index };
      break;
    }
    if (!bareMatch && /\[[^\]]+\]\(https?:\/\/[^)\s]+\)/i.test(val)) {
      st.textContent = '이미 마크다운 링크로 변환되어 있습니다.';
      return;
    }
    const rawUrl = bareMatch
      ? bareMatch.url
      : (await openPromptDialog({
          title: 'URL 제목 자동 변환',
          message: '변환할 유튜브 또는 웹페이지 URL을 입력하세요.',
          placeholder: 'https://...',
          okText: '변환'
        }) || '').trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;
    st.textContent = '제목 조회 중...';
    const res = await resolveSmartLink(rawUrl, storage);
    if (bareMatch) {
      ta.value = val.slice(0, bareMatch.index) + res.markdown + val.slice(bareMatch.index + bareMatch.url.length);
    } else {
      ta.value = (val ? val + '\n' : '') + res.markdown;
    }
    st.textContent = `변환됨: ${res.title.slice(0, 32)}`;
    if (textareaId === 'qContentInput') {
      autoResizeQuickTextarea();
      syncComposeSubmitLabel();
    }
    if (textareaId === 'qContentInput' && res.type === 'youtube') {
      const sel = document.getElementById('qTargetSelect');
      if (Array.from(sel.options).some((o) => o.value === 'bujo/collections/watch-list.md')) {
        showToast('유튜브 영상 감지 — 보고 싶은 영상 컬렉션에 저장할까요?', '선택', () => {
          sel.value = 'bujo/collections/watch-list.md';
          qSym = 'note';
          document.querySelectorAll('#qMetaChips [data-q-sym]').forEach((b) => b.classList.toggle('active', b.dataset.qSym === 'note'));
          syncComposeSummaryChips();
          populateComposeSections(sel.value, true);
        });
      }
    }
  }

  // ============================================================
  // GitHub Settings Modal
  // ============================================================
  // Queued writes belong to the connected repo: send them there first, and never drop them silently
  async function confirmUnsentLoss(actionLabel) {
    storage.setQuietAuth(true);
    let unsent = 0;
    try {
      const typed = await flushPendingSave();
      unsent = (await storage.settleWrites()) + (typed?.ok === false ? 1 : 0);
    } finally {
      storage.setQuietAuth(false);
    }
    if (!unsent) return true;
    return openConfirmDialog({
      title: `보내지 못한 기록 ${unsent}건`,
      message: `${storage.gh.repo}에 아직 저장하지 못한 기록이 있습니다. 지금 ${actionLabel}하면 이 기록은 삭제됩니다.`,
      okText: `삭제하고 ${actionLabel}`,
      danger: true
    });
  }

  function openGhModal(required = false) {
    document.getElementById('ghRepoInp').value = storage.gh.repo;
    document.getElementById('ghBranchInp').value = storage.gh.branch;
    document.getElementById('ghTokenInp').value = storage.gh.token;
    document.getElementById('ghDefCtxInp').value = storage.gh.defaultContext || '';
    const emailEl = document.getElementById('ghCommitEmailInp');
    if (emailEl) {
      emailEl.value = storage.gh.commitEmail || '';
      const eff = storage.getEffectiveCommitEmail();
      emailEl.placeholder = eff
        ? `자동 보호 중: ${eff}`
        : '비워두면 자동 보호 (id+username@users.noreply.github.com)';
    }
    const extEl = document.getElementById('ghExtPreviewChk');
    if (extEl) extEl.checked = storage.externalPreviewEnabled;
    document.getElementById('ghErrMsg').textContent = '';
    document.getElementById('btnGhCancel').style.display = (required && !storage.isConfigured()) ? 'none' : 'inline-block';
    document.getElementById('btnGhLogout').style.display = storage.gh.token ? 'inline-block' : 'none';
    document.getElementById('ghModal').classList.add('open');
  }

  // ============================================================
  // Event Binding
  // ============================================================
  function bindModalEvents() {
    // Search
    document.getElementById('btnSearch')?.addEventListener('click', openSearchModal);
    document.getElementById('btnCloseSearch')?.addEventListener('click', closeSearchModal);
    document.getElementById('searchModal')?.addEventListener('click', (e) => { if (e.target.id === 'searchModal') closeSearchModal(); });
    document.getElementById('searchInput')?.addEventListener('input', renderSearchResults);
    document.getElementById('searchInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const first = document.querySelector('#searchResults .search-item');
        if (first) { closeSearchModal(); openFile(first.dataset.searchOpen); }
      }
    });
    document.getElementById('searchChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-cat]');
      if (!btn) return;
      searchCategory = btn.dataset.searchCat;
      document.querySelectorAll('#searchChips [data-search-cat]').forEach((b) => b.classList.toggle('active', b === btn));
      renderSearchResults();
    });
    document.getElementById('searchResults')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-open]');
      if (!btn) return;
      closeSearchModal();
      closeMobileDrawer();
      openFile(btn.dataset.searchOpen);
    });

    // Migration
    document.getElementById('btnMigrate')?.addEventListener('click', openMigrateModal);
    document.getElementById('btnCloseMigrate')?.addEventListener('click', closeMigrateModal);
    document.getElementById('migrateModal')?.addEventListener('click', (e) => { if (e.target.id === 'migrateModal') closeMigrateModal(); });
    document.getElementById('migrateBody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-mig-act]');
      const vault = getVault();
      if (!btn || !vault) return;
      const act = btn.dataset.migAct;
      const task = vault.migrationTasks[Number(btn.dataset.migIdx)];
      if (!task) return;

      await withFileLock(task.path, async () => {
        const today = storage.lastTreeInfo.today || todayStr();
        const ym = today.slice(0, 7);
        const srcRaw = storage.filesMap.get(task.path);
        if (typeof srcRaw !== 'string') return;
        const srcArr = srcRaw.split(/\r?\n/);
        if (task.lineIndex < 0 || task.lineIndex >= srcArr.length) return;

        if (act === 'today') {
          const mig = prepareMigration(srcArr, [task.lineIndex], 'migrated');
          if (!mig.count) return;
          const addRes = await appendEntryToFile(`bujo/daily/${today}.md`, mig.movedLines, {
            secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
            createTemplateFn: () => newDailyTemplate(today)
          });
          if (!addRes || !addRes.ok) return;
          const srcRes = await persistFile(task.path, mig.lines.join('\n'), { commitMsg: `bujo: migrate task to ${today}` });
          if (!srcRes || !srcRes.ok) {
            showToast(`오늘(${today})에는 추가됐으나 원본 표시(>) 저장에 실패했습니다.`);
            return;
          }
          showToast(`오늘(${today})로 이월되었습니다.`);
        } else if (act === 'monthly') {
          const mig = prepareMigration(srcArr, [task.lineIndex], 'scheduled');
          if (!mig.count) return;
          const futureContent = storage.filesMap.get('bujo/future.md') || '';
          const addRes = await appendEntryToFile(`bujo/${ym}.md`, mig.movedLines, {
            secRegex: /^이달의\s*할\s*일$/, fallbackHeading: '## 이달의 할 일',
            createTemplateFn: () => newMonthlyTemplate(ym, futureContent, findLatestMonthlyContent(ym))
          });
          if (!addRes || !addRes.ok) return;
          const srcRes = await persistFile(task.path, mig.lines.join('\n'), { commitMsg: `bujo: schedule task to ${ym}` });
          if (!srcRes || !srcRes.ok) {
            showToast(`${ym} 월간 로그에는 추가됐으나 원본 표시(<) 저장에 실패했습니다.`);
            return;
          }
          showToast(`${ym} 월간 로그로 스케줄링되었습니다.`);
        } else if (act === 'done') {
          const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'done');
          if (nextSrc) {
            const srcRes = await persistFile(task.path, nextSrc.join('\n'), { commitMsg: 'bujo: complete task in review' });
            if (srcRes && srcRes.ok) showToast('완료 처리되었습니다.');
          }
        } else if (act === 'cancel') {
          const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'canceled');
          if (nextSrc) {
            const srcRes = await persistFile(task.path, nextSrc.join('\n'), { commitMsg: 'bujo: cancel task in review' });
            if (srcRes && srcRes.ok) showToast('취소(~) 처리되었습니다.');
          }
        }
      });

      renderMigrateModal();
      if (getState().viewMode === 'file') renderCanvas();
      else renderContextsCanvas();
    });

    // Compose / New Note
    document.getElementById('btnCompose')?.addEventListener('click', () => openComposeModal({ tab: 'quick' }));
    document.getElementById('btnNewInbox')?.addEventListener('click', () => { closeMobileDrawer(); openComposeModal({ tab: 'note', noteType: 'inbox' }); });
    document.getElementById('btnNewCol')?.addEventListener('click', () => { closeMobileDrawer(); openComposeModal({ tab: 'note', noteType: 'collection' }); });
    document.getElementById('btnCloseCompose')?.addEventListener('click', closeComposeModal);
    document.getElementById('composeModal')?.addEventListener('click', (e) => { if (e.target.id === 'composeModal') closeComposeModal(); });
    document.querySelectorAll('[data-compose-tab]').forEach((b) => b.addEventListener('click', () => setComposeTab(b.dataset.composeTab)));
    document.getElementById('nTypeSelect')?.addEventListener('change', updateNoteTypeFields);
    document.getElementById('nTypeChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-n-type]');
      if (!btn) return;
      document.getElementById('nTypeSelect').value = btn.dataset.nType;
      updateNoteTypeFields();
    });

    document.getElementById('composeQuickPane')?.addEventListener('click', (e) => {
      const trayBtn = e.target.closest('[data-q-tray]');
      if (trayBtn) {
        e.stopPropagation();
        toggleComposeTray(trayBtn.dataset.qTray);
      }
    });

    document.getElementById('qTargetSelect')?.addEventListener('change', () => {
      populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
      syncQuickDailyDateUI();
      updateQuickDateSuggestion();
    });
    document.getElementById('qSectionSelect')?.addEventListener('change', syncComposeSummaryChips);
    document.getElementById('qDateChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-day-offset], [data-q-month-offset]');
      if (!btn) return;
      const today = getToday();
      const nextDate = btn.dataset.qDayOffset !== undefined
        ? addDaysStr(today, Number(btn.dataset.qDayOffset))
        : addMonthsStr(today, Number(btn.dataset.qMonthOffset));
      document.getElementById('qTargetSelect').value = '__daily__';
      document.getElementById('qDateInput').value = nextDate;
      populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
      syncQuickDailyDateUI();
      updateQuickDateSuggestion();
      toggleComposeTray('');
    });
    const onQuickDateInputChanged = () => {
      const val = document.getElementById('qDateInput')?.value || '';
      if (!isValidDateStr(val)) return;
      document.getElementById('qTargetSelect').value = '__daily__';
      populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
      syncQuickDailyDateUI();
      updateQuickDateSuggestion();
    };
    document.getElementById('qDateInput')?.addEventListener('input', onQuickDateInputChanged);
    document.getElementById('qDateInput')?.addEventListener('change', onQuickDateInputChanged);

    document.getElementById('qContentInput')?.addEventListener('input', () => {
      updateQuickDateSuggestion();
      autoResizeQuickTextarea();
      syncComposeSubmitLabel();
    });
    document.getElementById('qContentInput')?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        document.getElementById('btnComposeSubmit')?.click();
      }
    });
    document.getElementById('qDateSuggest')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-apply-suggest-date]');
      if (!btn) return;
      document.getElementById('qTargetSelect').value = '__daily__';
      document.getElementById('qDateInput').value = btn.dataset.applySuggestDate;
      populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
      syncQuickDailyDateUI();
      updateQuickDateSuggestion();
    });

    document.getElementById('qMetaChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-sym]');
      if (!btn) return;
      qSym = btn.dataset.qSym;
      document.querySelectorAll('#qMetaChips [data-q-sym]').forEach((b) => b.classList.toggle('active', b === btn));
      populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
      syncComposeSummaryChips();
      toggleComposeTray('');
    });
    document.getElementById('qContentInput')?.addEventListener(SNIPPET_TYPE_EVENT, (e) => {
      document.querySelector(`#qMetaChips [data-q-sym="${e.detail.key}"]`)?.click();
    });
    document.getElementById('qCtxChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-ctx]');
      if (!btn) return;
      qCtx = btn.dataset.qCtx;
      document.querySelectorAll('#qCtxChips [data-q-ctx]').forEach((b) => b.classList.toggle('active', b === btn));
      syncComposeSummaryChips();
      toggleComposeTray('');
    });
    document.getElementById('qRepeatChips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-repeat]');
      if (!btn) return;
      qRepeat = btn.dataset.qRepeat;
      document.querySelectorAll('#qRepeatChips [data-q-repeat]').forEach((b) => b.classList.toggle('active', b === btn));
      syncComposeSummaryChips();
      toggleComposeTray('');
    });

    document.getElementById('btnQAttachImg')?.addEventListener('click', () => triggerFilePicker((files) => addComposeAttachment(files[0], 'quick')));
    document.getElementById('btnNAttachImg')?.addEventListener('click', () => triggerFilePicker((files) => addComposeAttachment(files[0], 'note')));

    document.getElementById('composeModal')?.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-att]');
      if (!rm) return;
      const [tab, idxStr] = rm.dataset.rmAtt.split(':');
      const idx = Number(idxStr);
      if (tab === 'quick') qAttachments.splice(idx, 1);
      else nAttachments.splice(idx, 1);
      renderComposeAttachments(tab);
    });

    document.getElementById('btnQSmartLink')?.addEventListener('click', () => handleSmartLinkButton('qContentInput', 'qAttachStatus'));
    document.getElementById('btnNSmartLink')?.addEventListener('click', () => handleSmartLinkButton('nBodyInput', 'nAttachStatus'));

    document.getElementById('btnComposeSubmit')?.addEventListener('click', async () => {
      const btn = document.getElementById('btnComposeSubmit');
      btn.disabled = true;
      btn.textContent = '저장 중...';
      try {
        const today = getToday();
        const ymNow = today.slice(0, 7);

        if (composeTab === 'quick') {
          const isDailyTarget = document.getElementById('qTargetSelect').value === '__daily__';
          const rawDateVal = document.getElementById('qDateInput').value;
          if (isDailyTarget && rawDateVal && !isValidDateStr(rawDateVal)) {
            showToast('날짜 형식이 올바르지 않습니다. 날짜를 다시 선택해 주세요.');
            return;
          }
          const targetPath = getEffectiveQuickTargetPath();
          const dailyMatch = targetPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/);
          const rawInput = document.getElementById('qContentInput').value;
          const parsedItems = parseMultilineQuickItems(rawInput);
          if (!parsedItems.length && !qAttachments.length) { showToast('내용이나 이미지를 입력해 주세요.'); return; }

          const resolvedItems = await Promise.all(parsedItems.map(async (item) => {
            if (isSingleHttpUrl(item.text)) {
              const resolved = await resolveSmartLink(item.text, storage);
              return { indent: item.indent, text: resolved.markdown };
            }
            return item;
          }));

          const mdLines = formatMultilineQuickEntries(resolvedItems, {
            sym: qSym,
            ctx: qCtx,
            repeat: qRepeat
          });

          for (const att of qAttachments) {
            const up = await storage.uploadAsset({ base64: att.base64, filename: att.filename, dir: `bujo/assets/${ymNow}` });
            if (!up || !up.ok) {
              showToast(up?.error || '이미지 업로드에 실패해 저장을 중단했습니다.');
              return;
            }
            mdLines.push(`- \`–\` ![](${relativeAssetHref(targetPath, up.path)})`);
          }

          const chosenSec = document.getElementById('qSectionSelect').value.trim();
          const escapedSec = chosenSec ? chosenSec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
          const secRegex = escapedSec
            ? new RegExp('^' + escapedSec + '$')
            : (qSym === 'note' ? /^메모(?:\s*·\s*회고)?$|^항목$/ : (qSym === 'event' ? /^일정\s*·\s*핵심$|^이달의\s*일정$/ : /^할\s*일$|^이달의\s*할\s*일$|^항목$/));
          const fallbackH = chosenSec ? `## ${chosenSec}` : (qSym === 'note' ? '## 메모 · 회고' : (qSym === 'event' ? '## 일정 · 핵심' : '## 할 일'));
          const res = await appendEntryToFile(targetPath, mdLines, {
            secRegex, fallbackHeading: fallbackH,
            createTemplateFn: dailyMatch ? () => newDailyTemplate(dailyMatch[1]) : null
          });
          if (res.ok) {
            closeComposeModal();
            const addedCount = resolvedItems.length;
            const savedLabel = res.queued
              ? (addedCount >= 2 ? `오프라인 대기열에 ${addedCount}건 저장되었습니다.` : '오프라인 대기열에 저장되었습니다.')
              : (dailyMatch
                ? (dailyMatch[1] === today
                  ? (addedCount >= 2 ? `오늘 데일리에 ${addedCount}건 저장되었습니다.` : '오늘 데일리에 저장되었습니다.')
                  : (addedCount >= 2
                    ? `${dailyMatch[1]} ${formatWeekdayKo(dailyMatch[1])}에 ${addedCount}건 저장되었습니다.`
                    : `${dailyMatch[1]} ${formatWeekdayKo(dailyMatch[1])}에 저장되었습니다.`))
                : (addedCount >= 2 ? `${addedCount}건이 저장되었습니다.` : '기록이 저장되었습니다.'));
            showToast(savedLabel, '열기', () => openFile(targetPath));
            const st = getState();
            if (st.currentPath === targetPath) renderCanvas();
            else if (st.viewMode === 'contexts') renderContextsCanvas();
          }
          return;
        }

        // Tab 2: New Note creation
        const noteType = document.getElementById('nTypeSelect').value;
        const title = document.getElementById('nTitleInput').value.trim();
        const dateVal = document.getElementById('nDateInput').value || today;
        let body = document.getElementById('nBodyInput').value.trim();

        let targetPath = '';
        let content = '';

        if (noteType === 'daily') {
          targetPath = `bujo/daily/${dateVal}.md`;
          await fetchIfMissing(targetPath);
          content = storage.filesMap.get(targetPath) || newDailyTemplate(dateVal);
        } else if (noteType === 'monthly') {
          const ym = dateVal.slice(0, 7);
          targetPath = `bujo/${ym}.md`;
          const fut = storage.filesMap.get('bujo/future.md') || '';
          await fetchIfMissing(targetPath);
          content = storage.filesMap.get(targetPath) || newMonthlyTemplate(ym, fut, findLatestMonthlyContent(ym));
        } else if (noteType === 'inbox') {
          if (!title) { showToast('노트 제목을 입력해 주세요.'); return; }
          const slug = slugifyFilename(title, 'inbox');
          targetPath = `bujo/inbox/${slug}.md`;
          let n = 2;
          while (await fetchIfMissing(targetPath)) { targetPath = `bujo/inbox/${slug}-${n++}.md`; }
        } else if (noteType === 'collection') {
          if (!title) { showToast('컬렉션 제목을 입력해 주세요.'); return; }
          const slug = slugifyFilename(title, 'col');
          targetPath = `bujo/collections/${slug}.md`;
          let n = 2;
          while (await fetchIfMissing(targetPath)) { targetPath = `bujo/collections/${slug}-${n++}.md`; }
        }

        const imgLines = [];
        for (const att of nAttachments) {
          const up = await storage.uploadAsset({ base64: att.base64, filename: att.filename, dir: `bujo/assets/${ymNow}` });
          if (!up || !up.ok) {
            showToast(up?.error || '이미지 업로드에 실패해 노트 생성을 중단했습니다.');
            return;
          }
          imgLines.push(`- \`–\` ![](${relativeAssetHref(targetPath, up.path)})`);
        }
        if (imgLines.length) body = (body ? body + '\n\n' : '') + imgLines.join('\n');

        if (noteType === 'inbox') content = newInboxTemplate(title, today, body);
        else if (noteType === 'collection') content = newCollectionTemplate(title, body);
        else if (body) {
          const arr = content.split(/\r?\n/);
          insertBlockIntoSection(arr, /^메모(?:\s*·\s*회고)?$|^이달의\s*할\s*일$/, body.split(/\r?\n/), '## 메모 · 회고');
          content = arr.join('\n');
        }

        const res = await persistFile(targetPath, content, { commitMsg: `bujo: create ${baseName(targetPath)}` });
        if (res.ok) {
          if (noteType === 'collection') {
            const idxRaw = storage.filesMap.get('bujo/index.md');
            if (typeof idxRaw === 'string') {
              const updatedIdx = addCollectionLinkToIndex(idxRaw, title, targetPath.split('/').pop());
              if (updatedIdx) await persistFile('bujo/index.md', updatedIdx, { commitMsg: `bujo: link collection ${title}` });
            }
          }
          closeComposeModal();
          await openFile(targetPath);
          showToast(`새 노트가 생성되었습니다: ${title || baseName(targetPath)}`);
        }
      } finally {
        btn.disabled = false;
        syncComposeSubmitLabel();
      }
    });

    // Conflict resolution modal
    document.getElementById('btnCloseConflict')?.addEventListener('click', () => closeConflictModal({ advanceQueue: true }));
    document.getElementById('btnConflictReload')?.addEventListener('click', async () => {
      if (!pendingConflict) return;
      const info = pendingConflict;
      closeConflictModal({ advanceQueue: false });
      await storage.clearOutboxItem(info.path);
      storage.applyExternalVersion(info.path, info.latestContent, info.latestVersion);
      clearPendingDraft(info.path);
      const st = getState();
      if (info.path === st.currentPath) {
        setState({ currentContent: info.latestContent, currentVersion: info.latestVersion });
        setSavePill('원격 최신본 반영됨');
        renderCanvas();
      }
      rebuildVaultAndNav();
      showToast('원격 최신본을 불러왔습니다.');
      if (conflictQueue.length > 0) showConflictModalItem(conflictQueue.shift());
    });
    document.getElementById('btnConflictOverwrite')?.addEventListener('click', async () => {
      if (!pendingConflict) return;
      const info = pendingConflict;
      closeConflictModal({ advanceQueue: false });
      const r = await persistFile(info.path, info.localContent, { forceOverwrite: true });
      if (r.ok) {
        await storage.clearOutboxItem(info.path);
        showToast('내 수정본으로 저장되었습니다.');
      }
      if (conflictQueue.length > 0) showConflictModalItem(conflictQueue.shift());
    });

    // GitHub settings modal
    if (storage.isGithubMode) {
      const settingsBtn = document.getElementById('btnGhSettings');
      if (settingsBtn) {
        settingsBtn.style.display = 'inline-block';
        settingsBtn.addEventListener('click', () => openGhModal(false));
      }
      document.getElementById('btnGhCancel')?.addEventListener('click', () => document.getElementById('ghModal').classList.remove('open'));
      document.getElementById('btnGhLogout')?.addEventListener('click', async () => {
        if (!(await confirmUnsentLoss('연결 해제'))) return;
        storage.clearGhConfig();
        resetAppAfterLogout();
        openGhModal(true);
      });
      document.getElementById('btnGhSave')?.addEventListener('click', async () => {
        const repo = document.getElementById('ghRepoInp').value.trim();
        const branch = document.getElementById('ghBranchInp').value.trim() || 'main';
        const token = document.getElementById('ghTokenInp').value.trim();
        const defCtx = document.getElementById('ghDefCtxInp').value;
        const commitEmail = document.getElementById('ghCommitEmailInp')?.value.trim() || '';
        const extPreview = document.getElementById('ghExtPreviewChk')?.checked ?? true;
        const errEl = document.getElementById('ghErrMsg');
        if (!repo || !repo.includes('/')) { errEl.textContent = '저장소를 owner/repo 형식으로 입력해 주세요.'; return; }
        if (!token) { errEl.textContent = 'GitHub Personal Access Token을 입력해 주세요.'; return; }
        if (commitEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(commitEmail)) {
          errEl.textContent = '커밋 이메일 형식이 올바르지 않습니다.';
          return;
        }
        errEl.textContent = '연결 확인 중...';
        try {
          const headSha = await storage.verifyGhConnection({ repo, branch, token });
          if (storage.isVaultChange({ repo, branch })) {
            errEl.textContent = '보내지 않은 기록을 기존 저장소에 먼저 저장하는 중...';
            if (!(await confirmUnsentLoss('저장소 전환'))) {
              errEl.textContent = '전환을 취소했습니다. 기존 저장소에 그대로 연결되어 있습니다.';
              return;
            }
            await storage.resetVault();
            resetAppAfterLogout();
          }
          storage.saveGhConfig({ repo, branch, token, defaultContext: defCtx, commitEmail });
          storage.setExternalPreviewEnabled(extPreview);
          storage.gh.lastHeadSha = headSha;
          storage.ensureCommitIdentity().catch((e) => console.debug('[modals] ensureCommitIdentity:', e));
          syncMoreMenuLabels();
          document.getElementById('ghModal').classList.remove('open');
          showToast('GitHub 저장소에 연결되었습니다.');
          await loadVault('', { forceRemote: true });
        } catch (err) {
          errEl.textContent = err.message || '연결에 실패했습니다. 토큰과 권한을 확인해 주세요.';
        }
      });
    }
  }

  return {
    openSearchModal,
    closeSearchModal,
    openMigrateModal,
    closeMigrateModal,
    openComposeModal,
    closeComposeModal,
    addComposeAttachment,
    maybeScheduleRecurringTask,
    openConflictModal,
    closeConflictModal,
    openGhModal,
    isComposeOpen: () => Boolean(document.getElementById('composeModal')?.classList.contains('open')),
    getComposeTab: () => composeTab,
    bindModalEvents
  };
}
