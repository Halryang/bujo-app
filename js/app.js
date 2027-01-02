// BuJo · Byword Edition — Lean Main Application Orchestrator.
// Wires storage, views, modals, drag-and-drop, previews, habits UI, offline outbox & sync status.

import {
  baseName, buildVaultSummary, changeBulletContext, insertBlockIntoSection,
  moveBulletBlockToSection, moveBulletBlockToTarget, newDailyTemplate, newMonthlyTemplate,
  newQtTemplate, relativeAssetHref, resolveLineIndex, todayStr
} from './bujo-core.js';
import { BuJoStorage, IS_GITHUB_MODE } from './storage.js';
import { compressImage, extractYoutubeId, generateAssetFilename } from './media.js';
import {
  applyFont, bindDialogEvents, clearPendingDraft, closeAppDialog, closeLightbox,
  closeMobileDrawer, hasActiveDialog, isNarrowViewport, openConfirmDialog,
  readPendingDraft, savePendingDraft, setSavePill, showToast, updateThemeColorMeta
} from './ui-helpers.js';
import { createPreviewController } from './previews.js';
import { createContextDragController } from './drag-context.js';
import { createHabitsUiController } from './habits-ui.js';
import { createRoutineUiController } from './routine-ui.js';
import { createModalsController } from './modals.js';
import { createViewsController } from './views.js';
import { bindSnippets } from './snippets.js';

// ============================================================
// Central App State
// ============================================================
const state = {
  vault: null,
  currentPath: '',
  currentContent: '',
  currentVersion: null,
  currentReadonly: false,
  rawMode: false,
  viewMode: 'file', // 'file' | 'contexts' | 'annual'
  annualYear: Number((todayStr() || '2027-01-01').slice(0, 4)),
  annualSelectedDate: '',
  annualFilterCode: null,
  activeContextFilter: 'all',
  ctxPriorityOnly: false,
  docGroupByContext: localStorage.getItem('bw_ctx_group') !== '0',
  docContextFilter: 'all',
  docPriorityOnly: false,
  focusedBlk: 0,
  showAllDaily: false,
  showAllQt: false,
  previewEnabled: localStorage.getItem('bw_preview') !== '0'
};

const getState = () => state;
const setState = (patch) => Object.assign(state, patch);

let saveTimer = null;
let pendingSave = null; // { path, content, version }
let activeFlush = null; // in-flight typing autosave; the next one must wait for its new version
const fileOpQueues = new Map();
let pendingImageHandler = null;
let lastNarrowState = isNarrowViewport();
let lastConflictNotifiedAt = '';

function withFileLock(relPath, fn) {
  const key = String(relPath || '__global__');
  const prev = fileOpQueues.get(key) || Promise.resolve();
  const next = prev.catch((err) => { console.debug('[app] previous locked op rejected:', err); }).then(fn);
  fileOpQueues.set(key, next);
  next.finally(() => {
    if (fileOpQueues.get(key) === next) fileOpQueues.delete(key);
  });
  return next;
}

// ============================================================
// Storage Instance + Sync / Outbox Status Indicator
// ============================================================
const storage = new BuJoStorage({
  onNeedAuth: (req) => modals.openGhModal(req),
  onOutboxChange: (count) => {
    updateSyncStatusBar();
    if (count > 0 && !state.rawMode && (state.viewMode === 'annual' || (state.viewMode === 'file' && state.currentPath))) {
      views.renderCanvas();
    }
  }
});

function updateSyncStatusBar() {
  const dot = document.getElementById('syncDot');
  const txt = document.getElementById('syncText');
  if (!dot || !txt) return;
  const syncSt = storage.lastTreeInfo.syncStatus;
  const pendingCnt = storage.getPendingOutboxCount();

  if (syncSt && syncSt.state === 'conflict') {
    dot.className = 'dot err';
    txt.textContent = `⚠ 동기화 충돌 (${syncSt.branch || '확인 필요'})`;
    if (syncSt.updatedAt && syncSt.updatedAt !== lastConflictNotifiedAt) {
      lastConflictNotifiedAt = syncSt.updatedAt;
      showToast(`⚠ Git 동기화 충돌 감지 — 백업 분기 ${syncSt.branch || ''} 생성됨`, '다시 동기화', () => triggerManualSync());
    }
    return;
  }

  if (pendingCnt > 0) {
    dot.className = 'dot busy';
    txt.textContent = `오프라인 대기 ${pendingCnt}건`;
    return;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    dot.className = 'dot busy';
    txt.textContent = '오프라인 (캐시 사용)';
    return;
  }

  dot.className = 'dot';
  if (storage.lastTreeInfo.lastSync) {
    txt.textContent = storage.lastTreeInfo.lastSync.replace(/^\[[^\]]+\]\s*/, '');
  } else {
    txt.textContent = '준비됨';
  }
}

// ============================================================
// Controllers Composition
// ============================================================
const previewCtrl = createPreviewController({
  storage,
  isPreviewEnabled: () => state.previewEnabled
});

function notifyStaleMove() {
  views.renderCanvas();
  showToast('방금 내용이 바뀌어 이동하지 않았습니다. 다시 시도해 주세요.');
}

async function moveTaskToContext(task, targetCtx, { ensureTodoSection = false } = {}) {
  if (!task || !task.path || typeof task.lineIndex !== 'number') return;
  const nextCtx = targetCtx || '';

  return withFileLock(task.path, async () => {
    const content = task.path === state.currentPath ? state.currentContent : storage.filesMap.get(task.path);
    if (typeof content !== 'string') return;
    const arr = content.split(/\r?\n/);

    const lineIndex = resolveLineIndex(arr, task.lineIndex, task.renderedContent);
    if (lineIndex < 0) { notifyStaleMove(); return; }
    const moved = changeBulletContext(arr, lineIndex, nextCtx, { ensureTodoSection });
    if (!moved.ok || !moved.changed) return;
    const nextContent = moved.lines.join('\n');

    const res = await persistFile(task.path, nextContent, { commitMsg: `bujo: context @${nextCtx || 'none'}` });
    if (res && res.ok) {
      showToast(nextCtx ? `@${nextCtx} 영역으로 ${ensureTodoSection ? '이동' : '지정'}됨` : '영역 태그 해제됨');
      views.renderCanvas();
    }
  });
}

async function reorderBulletItem({ path, srcIndex, targetIndex, placement, targetContext, srcRendered, targetRendered }) {
  if (!path || typeof srcIndex !== 'number' || typeof targetIndex !== 'number') return;
  return withFileLock(path, async () => {
    const content = path === state.currentPath ? state.currentContent : storage.filesMap.get(path);
    if (typeof content !== 'string') return;
    const arr = content.split(/\r?\n/);
    const srcLine = resolveLineIndex(arr, srcIndex, srcRendered);
    const targetLine = resolveLineIndex(arr, targetIndex, targetRendered);
    if (srcLine < 0 || targetLine < 0) { notifyStaleMove(); return; }
    const moved = moveBulletBlockToTarget(arr, srcLine, targetLine, placement, { targetContext });
    if (!moved.ok || !moved.changed) return;

    const res = await persistFile(path, moved.lines.join('\n'), { commitMsg: 'bujo: reorder item' });
    if (res && res.ok) {
      views.renderCanvas();
      showToast(placement === 'child' ? '하위 항목으로 이동됨' : '항목 순서 변경됨');
    }
  });
}

async function moveBulletToSection({ path, srcIndex, h2LineIndex, sectionTitle, srcRendered, targetRendered }) {
  if (!path || typeof srcIndex !== 'number' || typeof h2LineIndex !== 'number') return;
  return withFileLock(path, async () => {
    const content = path === state.currentPath ? state.currentContent : storage.filesMap.get(path);
    if (typeof content !== 'string') return;
    const arr = content.split(/\r?\n/);
    const srcLine = resolveLineIndex(arr, srcIndex, srcRendered);
    const h2Line = resolveLineIndex(arr, h2LineIndex, targetRendered);
    if (srcLine < 0 || h2Line < 0) { notifyStaleMove(); return; }
    const moved = moveBulletBlockToSection(arr, srcLine, h2Line);
    if (!moved.ok || !moved.changed) return;

    const res = await persistFile(path, moved.lines.join('\n'), { commitMsg: 'bujo: move item to section' });
    if (res && res.ok) {
      views.renderCanvas();
      showToast(`${sectionTitle || '섹션'}으로 이동됨`);
    }
  });
}

const dragCtrl = createContextDragController({
  storage,
  getCurrentPath: () => state.currentPath,
  getRenderedContent: (path) => views.getRenderedContent(path),
  onMoveContext: moveTaskToContext,
  onReorderItem: reorderBulletItem,
  onMoveToSection: moveBulletToSection
});

const habitsUi = createHabitsUiController({
  storage,
  withFileLock,
  persistFile,
  fetchIfMissing,
  ensureDoc,
  getState,
  renderCanvas: () => views.renderCanvas(),
  openFile,
  onOpenAnnual: (year) => { void openAnnualView(year); }
});

const modals = createModalsController({
  storage,
  getVault: () => state.vault,
  getState,
  setState,
  withFileLock,
  persistFile,
  appendEntryToFile,
  fetchIfMissing,
  flushPendingSave,
  findLatestMonthlyContent: habitsUi.findLatestMonthlyContent,
  openFile,
  renderCanvas: () => views.renderCanvas(),
  renderContextsCanvas: () => views.renderContextsCanvas(),
  triggerFilePicker,
  rebuildVaultAndNav,
  loadVault,
  resetAppAfterLogout,
  syncMoreMenuLabels
});

const routineUi = createRoutineUiController({
  storage,
  getVault: () => state.vault,
  getState,
  withFileLock,
  persistFile,
  appendEntryToFile,
  ensureDoc,
  habitsUi,
  maybeScheduleRecurringTask: (...args) => modals.maybeScheduleRecurringTask(...args),
  openFile,
  renderCanvas: () => views.renderCanvas(),
  renderContextsCanvas: () => views.renderContextsCanvas()
});

const views = createViewsController({
  storage,
  getVault: () => state.vault,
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
  openMigrateModal: modals.openMigrateModal,
  rebuildVaultAndNav,
  triggerManualSync,
  dragCtrl,
  previewCtrl,
  habitsUi,
  routineUi,
  maybeScheduleRecurringTask: modals.maybeScheduleRecurringTask,
  triggerFilePicker,
  uploadAndFormatImage,
  moveTaskToContext
});

// ============================================================
// Vault State & Persistence
// ============================================================
function rebuildVaultAndNav() {
  const today = storage.lastTreeInfo.today || todayStr();
  state.vault = buildVaultSummary(storage.filesMap, storage.metaMap, today);
  views.renderNav();
  updateMigrationBadge();
  routineUi.syncRoutineTriggerLabel();
}

function updateMigrationBadge() {
  const badge = document.getElementById('migBadge');
  if (!badge || !state.vault) return;
  const n = state.vault.migrationTasks.length;
  if (n > 0) {
    badge.textContent = String(n);
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

async function flushPendingSave({ keepalive = false } = {}) {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  let prevRes = null;
  while (activeFlush) prevRes = await activeFlush;
  if (!pendingSave) return prevRes || { ok: true };
  const { path, content, version } = pendingSave;
  pendingSave = null;
  savePendingDraft(path, content, version);
  activeFlush = persistFile(path, content, {
    expectedVersion: version,
    silentIfNotCurrent: path !== state.currentPath,
    keepalive
  }).catch((err) => ({ ok: false, error: err?.message })).finally(() => { activeFlush = null; });
  return (await activeFlush) || { ok: false };
}

function scheduleSave(newContent) {
  state.currentContent = newContent;
  pendingSave = { path: state.currentPath, content: newContent, version: state.currentVersion };
  savePendingDraft(state.currentPath, newContent, state.currentVersion);
  setSavePill('편집 중...');
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await flushPendingSave();
  }, 700);
}

async function persistFile(relPath, content, {
  commitMsg = '', expectedVersion = null, forceOverwrite = false,
  silentIfNotCurrent = false, keepalive = false, skipHabitAutoHook = false
} = {}) {
  let isCur = relPath === state.currentPath;
  if (isCur && !silentIfNotCurrent) setSavePill('저장 중...');

  const res = await storage.writeFile(relPath, content, {
    commitMsg,
    expectedVersion: expectedVersion ?? (isCur ? state.currentVersion : storage.versionMap.get(relPath)),
    forceOverwrite,
    keepalive
  });
  // Another document may have been opened while this save was in flight
  isCur = relPath === state.currentPath;

  if (res && res.conflict) {
    if (isCur) setSavePill('충돌 확인 필요');
    modals.openConflictModal({
      path: relPath,
      localContent: content,
      latestContent: res.latestContent,
      latestVersion: res.latestVersion
    });
    return { ok: false, conflict: true };
  }

  if (res && res.ok) {
    if (isCur) {
      state.currentVersion = res.version;
      const hasNewerPending = Boolean(pendingSave && pendingSave.path === relPath);
      const rawEl = state.rawMode ? document.getElementById('rawArea') : null;
      const hasNewerRaw = Boolean(rawEl && rawEl.value !== content);
      if (hasNewerPending) pendingSave.version = res.version;
      if (!hasNewerPending && !hasNewerRaw) {
        state.currentContent = content;
        clearPendingDraft(relPath);
        if (!silentIfNotCurrent) {
          setSavePill(res.queued ? `오프라인 대기 (${res.savedAt})` : `저장됨 ${res.savedAt}`);
        }
      }
    } else {
      clearPendingDraft(relPath);
    }
    rebuildVaultAndNav();
    updateSyncStatusBar();
    if (!skipHabitAutoHook && !keepalive) {
      void habitsUi.maybeAutoCheckHabitAfterSave(relPath, content);
    }
    return res;
  }

  if (isCur && !silentIfNotCurrent) setSavePill('저장 실패');
  showToast((res && res.error) || '저장에 실패했습니다.');
  return res || { ok: false };
}

function syncCurrentVersionFromStorage() {
  if (!state.currentPath) return;
  if (storage.versionMap.has(state.currentPath)) {
    state.currentVersion = storage.versionMap.get(state.currentPath);
  }
}

// A file missing from memory may already exist (written by another device or a background sync).
// Loads it in that case so callers extend it instead of creating a blank one over it.
async function fetchIfMissing(relPath) {
  if (storage.filesMap.has(relPath)) return true;
  const res = await storage.readFile(relPath, { forceRemote: true }).catch((err) => {
    console.debug('[app] existence check skipped:', err?.message || err);
    return null;
  });
  if (!res?.ok) return false;
  rebuildVaultAndNav();
  return true;
}

async function ensureDoc(relPath, makeContent, opts = {}) {
  return withFileLock(relPath, async () => {
    if (await fetchIfMissing(relPath)) return { ok: true, existed: true };
    return persistFile(relPath, makeContent(), opts);
  });
}

async function appendEntryToFile(targetPath, entryLines, { secRegex = /^할\s*일$/, fallbackHeading = '## 할 일', createTemplateFn = null } = {}) {
  return withFileLock(targetPath, async () => {
    if (createTemplateFn) await fetchIfMissing(targetPath);
    let content = storage.filesMap.get(targetPath);
    let created = false;
    if (typeof content !== 'string') {
      if (!createTemplateFn) return { ok: false, error: '대상 파일을 찾을 수 없습니다.' };
      content = createTemplateFn();
      created = true;
    }
    const lines = content.split(/\r?\n/);
    insertBlockIntoSection(lines, secRegex, entryLines, fallbackHeading);
    const res = await persistFile(targetPath, lines.join('\n'), { commitMsg: `bujo: add item to ${baseName(targetPath)}` });
    return Object.assign({}, res, { created, path: targetPath });
  });
}

// ============================================================
// Vault Load & Navigation
// ============================================================
async function loadVault(selectPath = '', { forceRemote = false } = {}) {
  let res;
  try {
    res = await storage.refreshVault({ forceRemoteTree: forceRemote });
  } catch (err) {
    document.getElementById('docName').textContent = err?.rateLimited ? 'API 한도 초과' : '불러오기 실패';
    showToast(err?.message || '저장소를 불러오지 못했습니다.');
    return;
  }
  if (!res || !res.ok) {
    document.getElementById('docName').textContent = res?.needAuth ? 'GitHub 연결 필요' : '불러오기 실패';
    if (res?.error && !res.needAuth) showToast(res.error);
    return;
  }
  if (res.truncated) {
    showToast('저장소 트리가 일부 생략되어 캐시 삭제를 건너뛰었습니다.');
  } else if (res.failedBlobs > 0) {
    showToast(`일부 문서(${res.failedBlobs}건)를 불러오지 못했습니다. 잠시 후 동기화해 주세요.`);
  }

  rebuildVaultAndNav();
  updateSyncStatusBar();

  const today = storage.lastTreeInfo.today || todayStr();
  const defaultDaily =
    state.vault.daily.find((d) => d.name === today) ||
    state.vault.daily.find((d) => d.name <= today) ||
    state.vault.daily[0];
  const target = selectPath || state.currentPath ||
    (defaultDaily && defaultDaily.path) ||
    (state.vault.inbox[0] && state.vault.inbox[0].path) ||
    (state.vault.core[0] && state.vault.core[0].path);

  if (target && state.viewMode === 'file') {
    await openFile(target);
  } else if (state.viewMode === 'contexts') {
    views.renderContextsCanvas();
  } else if (state.viewMode === 'annual') {
    views.renderCanvas();
  }
}

async function openFile(path, { forceRemote = false } = {}) {
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  const prevPath = state.currentPath;
  const wasNonFile = state.viewMode !== 'file';
  state.viewMode = 'file';
  state.docContextFilter = 'all';
  state.docPriorityOnly = false;
  if (prevPath !== path) habitsUi.resetDailyOffset();

  const res = await storage.readFile(path, { forceRemote });
  if (!res || !res.ok) {
    showToast(`파일을 열 수 없습니다: ${path}`);
    return;
  }
  state.currentPath = res.path;
  state.currentContent = res.content;
  state.currentVersion = res.version;
  state.currentReadonly = Boolean(res.readonly);
  state.focusedBlk = 0;

  const parts = state.currentPath.split('/');
  document.getElementById('docName').textContent = (parts.pop() || '').replace(/\.md$/i, '');
  document.getElementById('docPath').textContent = parts.join('/') + '/';
  setSavePill(state.currentReadonly ? '읽기 전용' : '');
  views.renderNav();
  views.renderCanvas();

  if (prevPath !== state.currentPath || wasNonFile) {
    const wrap = document.getElementById('canvasWrap');
    if (wrap) wrap.scrollTop = 0;
  }
}

async function openContextsView(filter = 'all', { keepPriorityFilter = false } = {}) {
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  state.viewMode = 'contexts';
  state.activeContextFilter = filter || 'all';
  if (!keepPriorityFilter) state.ctxPriorityOnly = false;
  state.rawMode = false;
  document.getElementById('btnRaw')?.classList.remove('active');
  document.getElementById('docPath').textContent = 'contexts/';
  document.getElementById('docName').textContent = state.activeContextFilter === 'all'
    ? '영역별 전체 모아보기'
    : (state.activeContextFilter === '미분류' ? '미분류' : `@${state.activeContextFilter}`);
  setSavePill('');
  views.renderNav();
  views.renderContextsCanvas();
  const wrap = document.getElementById('canvasWrap');
  if (wrap) wrap.scrollTop = 0;
}

async function openAnnualView(year) {
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  const fallbackYear = Number((storage.lastTreeInfo?.today || todayStr()).slice(0, 4));
  const nextYear = Number(year) || fallbackYear;
  if (state.annualYear !== nextYear) {
    state.annualSelectedDate = '';
  }
  state.viewMode = 'annual';
  state.annualYear = nextYear;
  state.rawMode = false;
  document.getElementById('btnRaw')?.classList.remove('active');
  document.getElementById('docPath').textContent = 'habits/';
  document.getElementById('docName').textContent = `${state.annualYear}년 연간 운동`;
  setSavePill('');
  views.renderNav();
  views.renderCanvas();
  const wrap = document.getElementById('canvasWrap');
  if (wrap) wrap.scrollTop = 0;
}

function resetAppAfterLogout() {
  if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null; }
  pendingSave = null;
  clearPendingDraft();
  state.viewMode = 'file';
  state.vault = null;
  state.currentPath = '';
  state.currentContent = '';
  state.currentVersion = null;
  state.rawMode = false;
  document.getElementById('canvas').innerHTML = '';
  for (const id of ['navInbox', 'navContexts', 'navDaily', 'navQt', 'navCore', 'navCollections', 'navWeekly']) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  }
  document.getElementById('docPath').textContent = '';
  document.getElementById('docName').textContent = 'GitHub 연결 필요';
  setSavePill('');
}

// ============================================================
// Image Upload & File Picker Helpers
// ============================================================
async function uploadAndFormatImage(file, targetMdPath, caption = '') {
  const compressed = await compressImage(file, { maxWidth: 1400, quality: 0.82 });
  const filename = generateAssetFilename(compressed.ext);
  const ym = (storage.lastTreeInfo.today || todayStr()).slice(0, 7);
  const up = await storage.uploadAsset({ base64: compressed.base64, filename, dir: `bujo/assets/${ym}` });
  if (!up || !up.ok) throw new Error(up?.error || '이미지 업로드 실패');
  const relHref = relativeAssetHref(targetMdPath, up.path);
  const kb = Math.max(1, Math.round(compressed.size / 1024));
  const alt = caption.replace(/[\[\]]/g, '').trim();
  return { markdown: `![${alt}](${relHref})`, relHref, repoPath: up.path, kb, ext: compressed.ext };
}

async function appendImageToDoc(path, markdown) {
  const res = await appendEntryToFile(path, [`- \`–\` ${markdown}`], {
    secRegex: /^메모(?:\s*·\s*회고)?$|^항목$/, fallbackHeading: '## 메모 · 회고'
  });
  if (res?.ok) views.renderCanvas();
  return res;
}

function triggerFilePicker(onFiles) {
  pendingImageHandler = onFiles;
  const inp = document.getElementById('hiddenImageInput');
  inp.value = '';
  inp.click();
}

document.getElementById('hiddenImageInput')?.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  const fn = pendingImageHandler;
  pendingImageHandler = null;
  if (fn && files.length) await fn(files);
});

// ============================================================
// Preferences, Topbar, More Menu & Shortcuts
// ============================================================
function syncPreviewButtons() {
  document.getElementById('btnPreview')?.classList.toggle('active', state.previewEnabled);
  const mob = document.getElementById('btnMobilePreview');
  if (mob) {
    mob.classList.toggle('active', state.previewEnabled);
    mob.textContent = state.previewEnabled ? '미리보기 켜짐' : '미리보기 꺼짐';
  }
}

function syncMoreMenuLabels() {
  routineUi.syncRoutineTriggerLabel();
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setVal('menuRawVal', state.rawMode ? '켜짐' : '꺼짐');
  setVal('menuThemeVal', document.body.classList.contains('dark') ? '다크' : '라이트');
  setVal('menuPreviewVal', state.previewEnabled ? '켜짐' : '꺼짐');
  setVal('menuExtPreviewVal', storage.externalPreviewEnabled ? '켜짐' : '꺼짐');
  setVal('menuFocusVal', document.body.classList.contains('focus-mode') ? '켜짐' : '꺼짐');
  const extStatusBtn = document.getElementById('btnExtPreviewStatus');
  if (extStatusBtn) {
    extStatusBtn.textContent = storage.externalPreviewEnabled ? '외부메타: 켜짐' : '외부메타: 꺼짐';
    extStatusBtn.title = storage.externalPreviewEnabled
      ? '외부 링크 제목 조회(noembed/OG) 켜짐 — 클릭해 프라이버시 모드로 전환'
      : '외부 링크 제목 조회 꺼짐(프라이버시 모드) — 클릭해 다시 켜기';
  }
}

function closeMoreMenu() {
  document.getElementById('moreMenuWrap')?.classList.remove('open');
  document.getElementById('btnMoreMenu')?.setAttribute('aria-expanded', 'false');
}

async function toggleRawMode() {
  if (state.viewMode === 'contexts' || state.viewMode === 'annual') { showToast('개별 문서에서 MD 원문을 열 수 있습니다.'); return; }
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  state.rawMode = !state.rawMode;
  document.getElementById('btnRaw')?.classList.toggle('active', state.rawMode);
  syncMoreMenuLabels();
  views.renderCanvas();
}

function toggleFocusMode() {
  const on = document.body.classList.toggle('focus-mode');
  document.getElementById('btnFocus')?.classList.toggle('active', on);
  try { localStorage.setItem('bw_focus', on ? '1' : '0'); } catch (err) { console.debug('[app] persist focus:', err); }
  syncMoreMenuLabels();
}

function toggleThemeMode() {
  const isDark = document.body.classList.toggle('dark');
  document.getElementById('btnTheme').textContent = isDark ? '☀' : '☾';
  try { localStorage.setItem('bw_dark', isDark ? '1' : '0'); } catch (err) { console.debug('[app] persist dark:', err); }
  updateThemeColorMeta();
  syncMoreMenuLabels();
}

function togglePreviewMode() {
  state.previewEnabled = !state.previewEnabled;
  document.body.classList.toggle('hide-previews', !state.previewEnabled);
  syncPreviewButtons();
  syncMoreMenuLabels();
  try { localStorage.setItem('bw_preview', state.previewEnabled ? '1' : '0'); } catch (err) { console.debug('[app] persist preview:', err); }
  if (state.previewEnabled) previewCtrl.hydratePreviews();
}

function toggleExternalPreviewMode() {
  storage.setExternalPreviewEnabled(!storage.externalPreviewEnabled);
  previewCtrl.clearCache();
  syncMoreMenuLabels();
  showToast(storage.externalPreviewEnabled ? '외부 링크 메타 조회(noembed) 켜짐' : '외부 링크 메타 조회 꺼짐 (프라이버시 모드)');
  if (state.viewMode === 'file' && !state.rawMode) views.renderCanvas();
}

// Restore saved preferences
if (localStorage.getItem('bw_dark') === '1') {
  document.body.classList.add('dark');
  document.getElementById('btnTheme').textContent = '☀';
}
updateThemeColorMeta();
if (isNarrowViewport()) {
  document.body.classList.add('sidebar-hidden');
  document.getElementById('btnSidebar')?.classList.remove('active');
}
if (localStorage.getItem('bw_focus') === '1') {
  document.body.classList.add('focus-mode');
  document.getElementById('btnFocus')?.classList.add('active');
}
if (!state.previewEnabled) document.body.classList.add('hide-previews');
syncPreviewButtons();
applyFont(localStorage.getItem('bw_font') || 'sans');
syncMoreMenuLabels();

// Bind topbar & sidebar quick creators
document.getElementById('sidebarBackdrop')?.addEventListener('click', closeMobileDrawer);
document.getElementById('btnSidebar')?.addEventListener('click', (e) => {
  const hidden = document.body.classList.toggle('sidebar-hidden');
  e.currentTarget.classList.toggle('active', !hidden);
  if (isNarrowViewport()) document.body.classList.toggle('mobile-drawer-open', !hidden);
});
document.getElementById('btnMoreMenu')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const wrap = document.getElementById('moreMenuWrap');
  const next = !wrap.classList.contains('open');
  wrap.classList.toggle('open', next);
  e.currentTarget.setAttribute('aria-expanded', next ? 'true' : 'false');
  syncMoreMenuLabels();
});
document.getElementById('moreMenuPop')?.addEventListener('click', (e) => e.stopPropagation());
document.getElementById('btnFocus')?.addEventListener('click', toggleFocusMode);
document.getElementById('btnRaw')?.addEventListener('click', toggleRawMode);
document.getElementById('btnPreview')?.addEventListener('click', togglePreviewMode);
document.getElementById('btnMobilePreview')?.addEventListener('click', togglePreviewMode);
document.getElementById('btnMenuRaw')?.addEventListener('click', () => { closeMoreMenu(); toggleRawMode(); });
document.getElementById('btnMenuTheme')?.addEventListener('click', () => { closeMoreMenu(); toggleThemeMode(); });
document.getElementById('btnMenuPreview')?.addEventListener('click', () => { closeMoreMenu(); togglePreviewMode(); });
document.getElementById('btnMenuExtPreview')?.addEventListener('click', () => { closeMoreMenu(); toggleExternalPreviewMode(); });
document.getElementById('btnExtPreviewStatus')?.addEventListener('click', toggleExternalPreviewMode);
document.getElementById('btnMenuFocus')?.addEventListener('click', () => { closeMoreMenu(); toggleFocusMode(); });
document.getElementById('btnTheme')?.addEventListener('click', toggleThemeMode);
document.querySelectorAll('[data-font]').forEach((btn) => btn.addEventListener('click', () => applyFont(btn.dataset.font)));

document.getElementById('btnNewDaily')?.addEventListener('click', async () => {
  closeMobileDrawer();
  const today = storage.lastTreeInfo.today || todayStr();
  const rel = `bujo/daily/${today}.md`;
  const made = await ensureDoc(rel, () => newDailyTemplate(today), { commitMsg: `bujo: create daily ${today}` });
  if (!made?.ok) return;
  await openFile(rel);
});

document.getElementById('btnNewQt')?.addEventListener('click', async () => {
  closeMobileDrawer();
  const today = storage.lastTreeInfo.today || todayStr();
  const rel = `bujo/qt/${today}.md`;
  const made = await ensureDoc(rel, () => newQtTemplate(today), { commitMsg: `bujo: create qt ${today}` });
  if (!made?.ok) return;
  await openFile(rel);
});

document.getElementById('btnNewMonthly')?.addEventListener('click', async () => {
  closeMobileDrawer();
  const ym = (storage.lastTreeInfo.today || todayStr()).slice(0, 7);
  const rel = `bujo/${ym}.md`;
  const made = await ensureDoc(
    rel,
    () => newMonthlyTemplate(ym, storage.filesMap.get('bujo/future.md') || '', habitsUi.findLatestMonthlyContent(ym)),
    { commitMsg: `bujo: create monthly ${ym}` }
  );
  if (!made?.ok) return;
  if (!made.existed) showToast(`${ym} 월간 로그 생성 완료 (퓨처 로그 일정 반영)`);
  await openFile(rel);
});

// Lightbox, click-outside & keyboard shortcuts
document.getElementById('lightbox')?.addEventListener('click', closeLightbox);
document.addEventListener('click', (e) => {
  closeMoreMenu();
  document.querySelectorAll('.ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open, .daily-move-wrap.open, .add-date-wrap.open, .date-jump.open')
    .forEach((w) => w.classList.remove('open', 'picker-open', 'col-open'));
  if (!e.target.closest('.item.actions-open')) {
    document.querySelectorAll('.item.actions-open').forEach((i) => i.classList.remove('actions-open'));
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    modals.openSearchModal();
    return;
  }
  if (e.key === 'Escape') {
    closeLightbox();
    if (hasActiveDialog()) {
      const isPrompt = document.getElementById('dialogInputWrap')?.style.display !== 'none';
      closeAppDialog(isPrompt ? null : false);
      return;
    }
    modals.closeSearchModal();
    modals.closeMigrateModal();
    modals.closeComposeModal();
    modals.closeConflictModal();
    habitsUi.closeHabitModal();
    habitsUi.closeWorkoutPicker();
    routineUi.closeRoutineModal();
    document.querySelectorAll('.ctx-chip-wrap.open, .daily-move-wrap.open, .add-date-wrap.open, .date-jump.open')
      .forEach((w) => w.classList.remove('open'));
  }
});

// ============================================================
// Clipboard Image Paste & Canvas File Drop
// ============================================================
document.addEventListener('paste', async (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
  if (!imgItem) return;
  const file = imgItem.getAsFile();
  if (!file) return;

  if (modals.isComposeOpen()) {
    e.preventDefault();
    await modals.addComposeAttachment(file, modals.getComposeTab());
    return;
  }
  if (state.viewMode !== 'file' || state.currentReadonly || !state.currentPath) return;
  e.preventDefault();
  const docPath = state.currentPath;
  try {
    showToast('클립보드 이미지 압축·업로드 중...');
    const res = await uploadAndFormatImage(file, docPath, '');
    if (state.rawMode) {
      const ta = document.getElementById('rawArea');
      if (ta) {
        const start = ta.selectionStart ?? ta.value.length;
        const next = ta.value.slice(0, start) + res.markdown + ta.value.slice(ta.selectionEnd ?? start);
        ta.value = next;
        scheduleSave(next);
        await flushPendingSave();
      }
    } else {
      const saved = await appendImageToDoc(docPath, res.markdown);
      if (!saved?.ok) return;
    }
    showToast(`스크린샷 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()} · EXIF 제거)`);
  } catch (err) {
    showToast(err.message || '이미지 첨부 실패');
  }
});

const canvasWrap = document.getElementById('canvasWrap');
let fileDragDepth = 0;
canvasWrap?.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files') || state.viewMode !== 'file' || state.currentReadonly) return;
  fileDragDepth++;
  canvasWrap.classList.add('file-drop-active');
});
canvasWrap?.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files') || state.viewMode !== 'file' || state.currentReadonly) return;
  e.preventDefault();
});
canvasWrap?.addEventListener('dragleave', () => {
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0) canvasWrap.classList.remove('file-drop-active');
});
canvasWrap?.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.files?.length || state.viewMode !== 'file' || state.currentReadonly) return;
  const imgFile = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
  fileDragDepth = 0;
  canvasWrap.classList.remove('file-drop-active');
  if (!imgFile) return;
  e.preventDefault();
  const docPath = state.currentPath;
  try {
    showToast('드롭된 이미지 압축·업로드 중...');
    const res = await uploadAndFormatImage(imgFile, docPath, '');
    const saved = await appendImageToDoc(docPath, res.markdown);
    if (!saved?.ok) return;
    showToast(`이미지 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()})`);
  } catch (err) {
    showToast(err.message || '이미지 업로드 실패');
  }
});

// ============================================================
// Manual Sync, Outbox Flush & Auto-Refresh on Resume / Online
// ============================================================
async function triggerManualSync() {
  await flushPendingSave();
  const dot = document.getElementById('syncDot');
  const txt = document.getElementById('syncText');
  if (dot) dot.className = 'dot busy';
  if (txt) txt.textContent = 'GitHub 동기화 중...';
  try {
    const res = await storage.runSync({ onConflict: (info) => modals.openConflictModal(info) });
    syncCurrentVersionFromStorage();
    if (res && res.hasConflicts) {
      updateSyncStatusBar();
      if (dot) dot.className = 'dot err';
      if (txt) txt.textContent = res.error || '동기화 충돌 확인 필요';
      showToast(res.error || '동기화 충돌을 해결해 주세요.');
      return;
    }
    if (res && res.ok) {
      await loadVault(state.currentPath, { forceRemote: true });
      updateSyncStatusBar();
      const extra = res.flushed ? ` (대기 ${res.flushed}건 반영)` : '';
      showToast(`최신 상태로 동기화되었습니다.${extra}`);
    } else {
      updateSyncStatusBar();
      if (dot) dot.className = 'dot err';
      if (txt) txt.textContent = '동기화 확인 필요: ' + (res?.syncStatus?.message || res?.lastSync || res?.error || '');
      showToast(res?.syncStatus?.message || res?.error || '동기화 중 확인이 필요합니다.');
    }
  } catch (err) {
    updateSyncStatusBar();
    showToast(err?.message || '동기화 요청에 실패했습니다.');
  }
}

document.getElementById('btnSync')?.addEventListener('click', triggerManualSync);

let autoRefreshBusy = false;
let lastAutoCheckAt = 0;
let lastLocalSyncAt = 0;

function isUserActivelyEditing() {
  if (saveTimer !== null || pendingSave !== null || state.rawMode || dragCtrl.isDragging()) return true;
  if (document.querySelector('.modal-overlay.open, .w-picker-backdrop.open')) return true;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return true;
  if (document.querySelector('.ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open, .daily-move-wrap.open, .add-date-wrap.open, .date-jump.open, .item-edit-box')) return true;
  return false;
}

async function applyLatestQuiet() {
  if (isUserActivelyEditing()) return false;
  const prevCur = state.currentContent;
  const res = await storage.refreshVault({ forceRemoteTree: IS_GITHUB_MODE });
  if (!res || !res.ok || isUserActivelyEditing()) return false;

  rebuildVaultAndNav();
  updateSyncStatusBar();
  if (state.viewMode === 'contexts') {
    if (res.changedCount > 0) { views.renderContextsCanvas(); return true; }
    return false;
  }
  if (state.viewMode === 'annual') {
    if (res.changedCount > 0) { views.renderCanvas(); return true; }
    return false;
  }
  if (state.currentPath && storage.filesMap.has(state.currentPath)) {
    const next = storage.filesMap.get(state.currentPath);
    if (next !== prevCur) {
      state.currentContent = next;
      state.currentVersion = storage.versionMap.get(state.currentPath);
      views.renderCanvas();
      return true;
    }
  }
  return res.changedCount > 0;
}

async function autoRefreshOnResume(force = false) {
  if (autoRefreshBusy || isUserActivelyEditing()) return;
  const now = Date.now();
  if (!force && now - lastAutoCheckAt < 8000) return;
  lastAutoCheckAt = now;
  autoRefreshBusy = true;

  const dot = document.getElementById('syncDot');
  try {
    if (storage.getPendingOutboxCount() > 0 && navigator.onLine !== false) {
      const outRes = await storage.flushOutbox({ onConflict: (info) => modals.openConflictModal(info) });
      syncCurrentVersionFromStorage();
      if (outRes.flushed > 0) {
        showToast(`오프라인 대기 항목 ${outRes.flushed}건이 동기화되었습니다.`);
        updateSyncStatusBar();
        if (state.viewMode === 'file' && !state.rawMode) views.renderCanvas();
      }
      if (outRes.conflicts.length > 0) return;
    }

    if (IS_GITHUB_MODE) {
      if (!storage.isConfigured()) return;
      const changedRemote = await storage.checkRemoteChanged();
      if (!changedRemote) return;
      if (dot) dot.className = 'dot busy';
      const changed = await applyLatestQuiet();
      updateSyncStatusBar();
      if (changed) showToast('최신 내용으로 자동 갱신됨');
      return;
    }

    let changed = await applyLatestQuiet();
    if (force || now - lastLocalSyncAt >= 60000) {
      lastLocalSyncAt = now;
      if (dot) dot.className = 'dot busy';
      const syncRes = await storage.runSync({ onConflict: (info) => modals.openConflictModal(info) }).catch((err) => {
        console.debug('[app] background runSync failed:', err);
        return null;
      });
      if (syncRes && syncRes.ok) {
        const afterChanged = await applyLatestQuiet();
        changed = changed || afterChanged;
      }
      updateSyncStatusBar();
    }
    if (changed) showToast('최신 내용으로 자동 갱신됨');
  } catch (err) {
    console.debug('[app] autoRefreshOnResume error:', err);
    updateSyncStatusBar();
  } finally {
    autoRefreshBusy = false;
  }
}

function backupAndFlushOnLeave() {
  if (pendingSave) {
    savePendingDraft(pendingSave.path, pendingSave.content, pendingSave.version);
    flushPendingSave({ keepalive: true });
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') autoRefreshOnResume(false);
  else backupAndFlushOnLeave();
});
window.addEventListener('pagehide', backupAndFlushOnLeave);
window.addEventListener('focus', () => autoRefreshOnResume(false));
window.addEventListener('pageshow', (e) => { if (e.persisted) autoRefreshOnResume(true); });
window.addEventListener('online', () => {
  updateSyncStatusBar();
  autoRefreshOnResume(true);
});
window.addEventListener('offline', () => {
  updateSyncStatusBar();
  showToast('오프라인 상태입니다. 작성한 내용은 로컬 대기열에 안전하게 저장됩니다.');
});
window.addEventListener('beforeunload', (e) => {
  if (pendingSave) {
    backupAndFlushOnLeave();
    e.preventDefault();
    e.returnValue = '';
  }
});

async function maybeRecoverPendingDraft() {
  const draft = readPendingDraft();
  if (!draft || !draft.path || typeof draft.content !== 'string') return;
  const currentStored = storage.filesMap.get(draft.path);
  if (currentStored === draft.content) {
    clearPendingDraft(draft.path);
    return;
  }
  const restore = await openConfirmDialog({
    title: '미저장 임시 초안 복구',
    message: `이전 세션에서 저장이 중단된 '${baseName(draft.path)}' 임시 초안이 남아 있습니다. 지금 복구해 저장할까요?`,
    okText: '복구 및 저장'
  });
  if (restore) {
    await openFile(draft.path);
    const res = await persistFile(draft.path, draft.content, { commitMsg: 'bujo: recover interrupted draft' });
    if (res && res.ok) {
      clearPendingDraft(draft.path);
      views.renderCanvas();
      showToast('임시 초안이 복구되었습니다.');
    }
  } else {
    clearPendingDraft(draft.path);
  }
}

// Old installs and links still use "?share_text="; new ones use "#share_text=", which browsers never send to a server.
// Called before anything else loads so the text leaves the address bar right away.
function takeShareFromUrl() {
  const sp = new URLSearchParams(location.search);
  const hp = new URLSearchParams(location.hash.slice(1));
  const pick = (...names) => names.map((n) => hp.get(n) || sp.get(n)).find(Boolean) || '';
  const share = {
    url: pick('share_url', 'url'),
    title: pick('share_title', 'title'),
    text: pick('share_text', 'text')
  };
  if (pick('quick') !== '1' && !share.url && !share.title && !share.text) return null;
  history.replaceState(null, '', location.pathname + (sp.get('mode') ? `?mode=${encodeURIComponent(sp.get('mode'))}` : ''));
  return share;
}

// Shares the service worker received from the phone's share sheet and kept on this device
async function takeSharesFromInbox() {
  if (!('caches' in window) || !(await caches.has('bujo-share-inbox'))) return [];
  const cache = await caches.open('bujo-share-inbox');
  const shares = [];
  for (const req of await cache.keys()) {
    shares.push(await (await cache.match(req)).json());
    await cache.delete(req);
  }
  return shares;
}

async function openIncomingShares(fromUrl) {
  const inbox = await takeSharesFromInbox().catch((err) => {
    console.warn('[share] inbox read failed:', err);
    return [];
  });
  const shares = [fromUrl, ...inbox].filter(Boolean);
  if (!shares.length) return;
  const parts = shares.map(formatShare);
  modals.openComposeModal({
    tab: 'quick',
    prefillText: parts.map((p) => p.prefill).filter(Boolean).join('\n'),
    preferredTarget: parts.length === 1 ? parts[0].preferred : ''
  });
}

function formatShare({ url: shareUrl, title: shareTitle, text: shareText }) {
  let prefill = '';
  const urlMatch = shareUrl || (shareText.match(/https?:\/\/[^\s]+/i)?.[0] || '');
  if (shareTitle && urlMatch) prefill = `[${shareTitle.replace(/[\[\]]/g, '')}](${urlMatch})`;
  else prefill = [shareTitle, shareText, shareUrl].filter(Boolean).join(' ').trim();

  let preferred = '';
  if (urlMatch && extractYoutubeId(urlMatch) && storage.filesMap.has('bujo/collections/watch-list.md')) {
    preferred = 'bujo/collections/watch-list.md';
  }
  return { prefill, preferred };
}

// Service Worker Registration (PWA mode only, deferred waiting activation)
const IS_LOCALHOST = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !IS_LOCALHOST) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swSkipRequested = false;
  let swReloading = false;
  let promptedWorker = null;

  const promptWaitingSw = (worker, { force = false } = {}) => {
    if (!worker || swSkipRequested || !navigator.serviceWorker.controller) return;
    if (!force && promptedWorker === worker) return;
    promptedWorker = worker;
    showToast('새 버전이 준비되었습니다.', '새로고침', () => {
      swSkipRequested = true;
      worker.postMessage({ type: 'SKIP_WAITING' });
      // Browsers may hold the switch back while the old worker is busy; reopening the page releases it
      setTimeout(() => { if (!swReloading) location.reload(); }, 3000);
    }, 10000);
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloading) return;
    if (swSkipRequested) {
      swReloading = true;
      location.reload();
      return;
    }
    if (hadController) {
      showToast('새 버전이 적용되었습니다.', '새로고침', () => {
        swReloading = true;
        location.reload();
      }, 10000);
    }
  });

  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    const watchInstalling = (worker) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          promptWaitingSw(reg.waiting || worker);
        }
      });
    };

    if (reg.waiting && navigator.serviceWorker.controller) {
      promptWaitingSw(reg.waiting);
    }
    if (reg.installing) {
      watchInstalling(reg.installing);
    }
    reg.addEventListener('updatefound', () => watchInstalling(reg.installing));
    reg.update().catch((err) => console.debug('[sw] update check failed:', err));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (reg.waiting && navigator.serviceWorker.controller) {
          promptWaitingSw(reg.waiting, { force: true });
        } else {
          reg.update().catch((err) => console.debug('[sw] update check failed:', err));
        }
      }
    });
  }).catch((err) => console.warn('[sw] registration failed:', err));
}

// Resize listener
let resizeRenderTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeRenderTimer);
  resizeRenderTimer = setTimeout(() => {
    const nowNarrow = isNarrowViewport();
    if (nowNarrow !== lastNarrowState) {
      const crossedToMobile = nowNarrow && !lastNarrowState;
      lastNarrowState = nowNarrow;
      if (crossedToMobile) closeMobileDrawer();
      if (!state.rawMode && state.viewMode === 'file' && (/^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(state.currentPath) || /^bujo\/\d{4}-\d{2}\.md$/i.test(state.currentPath))) {
        views.renderCanvas();
      }
    }
  }, 140);
});

// Wire all delegated & modal event handlers
bindDialogEvents();
views.bindSidebarEvents();
modals.bindModalEvents();
habitsUi.bindHabitModalEvents();
routineUi.bindRoutineEvents();
bindSnippets(document);

const sharedFromUrl = takeShareFromUrl();

// Boot: hydrate IDB & flush pending outbox BEFORE loading/opening so state.currentVersion is never stale
await storage.waitForCacheReady();
let bootFlushed = 0;
if (storage.getPendingOutboxCount() > 0 && navigator.onLine !== false && storage.isConfigured()) {
  const outRes = await storage.flushOutbox({ onConflict: (info) => modals.openConflictModal(info) });
  bootFlushed = outRes.flushed;
}
await loadVault();
syncCurrentVersionFromStorage();
if (bootFlushed > 0) showToast(`오프라인 대기 항목 ${bootFlushed}건이 동기화되었습니다.`);
await maybeRecoverPendingDraft();
await openIncomingShares(sharedFromUrl);
window.addEventListener('hashchange', () => {
  const share = takeShareFromUrl();
  if (share) openIncomingShares(share);
});
