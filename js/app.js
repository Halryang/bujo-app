import {
  CONTEXT_MAP,
  addCollectionLinkToIndex, addDaysStr, addMonthsStr, baseName, buildVaultSummary,
  detectNaturalDate, escapeAttr, escapeHtml, extractBulletBlock, extractContextTag,
  formatBulletLine, getOrderedContextKeys,
  insertBlockIntoSection, newCollectionTemplate,
  newDailyTemplate, newInboxTemplate, newMonthlyTemplate, newQtTemplate,
  nextMondayStr, parseBulletLine, parseFrontmatter, parseRepeatTag, relativeAssetHref,
  resolveRelativePath, searchVault, setBulletStatusAndMove,
  setLineContextTag, slugifyFilename, sortPriorityFirst, stripContextTag,
  todayStr, togglePriorityLine
} from './bujo-core.js?v=20261231122158';

import { BuJoStorage, IS_GITHUB_MODE } from './storage.js?v=20261231122158';
import {
  buildContextChipHtml, buildPreviewListHtml, formatAtLabelHtml,
  renderCalloutHtml, renderFrontmatterHtml, renderInline
} from './markdown.js?v=20261231122158';
import {
  compressImage, extractYoutubeId, generateAssetFilename,
  isDirectImageUrl, isSingleHttpUrl, resolveSmartLink
} from './media.js?v=20261231122158';
import {
  DEFAULT_HABITS, buildMonthWeeks, cloneHabitDefs,
  detectPmReflectionCompleted, detectQtCompleted,
  extractScheduledEventDays, formatRuleLabel, getHabitCellState,
  getWeekIndexForDay, isRestDay, parseHabitsFromMonthly,
  renderDailyHabitStripHtml, renderMonthlyHabitsDesktopHtml,
  renderMonthlyHabitsMobileHtml, upsertHabitsInMonthly
} from './habits.js?v=20261231122158';

// ============================================================
// State
// ============================================================
const storage = new BuJoStorage({
  onNeedAuth: (req) => openGhModal(req)
});

let vault = null; // Result of buildVaultSummary
let currentPath = '';
let currentContent = '';
let currentVersion = null;
let currentReadonly = false;
let rawMode = false;
let viewMode = 'file'; // 'file' | 'contexts'
let activeContextFilter = 'all';
let ctxPriorityOnly = false;
let docGroupByContext = localStorage.getItem('bw_ctx_group') !== '0';
let docContextFilter = 'all';
let docPriorityOnly = false;
let focusedBlk = 0;

let showAllDaily = false;
let showAllQt = false;

// Debounced save state (properly cleared & flushed before navigation)
let saveTimer = null;
let pendingSave = null; // { path, content, version }
let pendingConflict = null; // { path, localContent, latestContent, latestVersion }
const fileOpQueues = new Map(); // per-path read-modify-write serialization queue
const DRAFT_KEY = 'bw_draft_pending';

function withFileLock(relPath, fn) {
  const key = String(relPath || '__global__');
  const prev = fileOpQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  fileOpQueues.set(key, next);
  next.finally(() => {
    if (fileOpQueues.get(key) === next) fileOpQueues.delete(key);
  });
  return next;
}

function savePendingDraft(path, content, version) {
  if (!path) return;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ path, content, version, savedAt: Date.now() }));
  } catch {}
}

function clearPendingDraft(path = '') {
  try {
    if (!path) { localStorage.removeItem(DRAFT_KEY); return; }
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (!d || d.path === path) localStorage.removeItem(DRAFT_KEY);
  } catch {}
}

function readPendingDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// In-App Confirm / Prompt Dialog (replaces window.confirm/prompt for iOS/iPadOS PWA)
let dialogResolver = null;
function closeAppDialog(result) {
  const modal = document.getElementById('dialogModal');
  modal?.classList.remove('open');
  const fn = dialogResolver;
  dialogResolver = null;
  if (fn) fn(result);
}

function openAppDialog({ title = '확인', message = '', isPrompt = false, placeholder = '', defaultValue = '', okText = '확인', danger = false } = {}) {
  return new Promise(resolve => {
    if (dialogResolver) closeAppDialog(isPrompt ? null : false);
    dialogResolver = resolve;
    document.getElementById('dialogTitle').textContent = title;
    document.getElementById('dialogMessage').textContent = message;
    const wrap = document.getElementById('dialogInputWrap');
    const inp = document.getElementById('dialogInput');
    const okBtn = document.getElementById('btnDialogOk');
    okBtn.textContent = okText;
    okBtn.className = danger ? 'gh-btn danger' : 'gh-btn primary';
    if (isPrompt) {
      wrap.style.display = '';
      inp.placeholder = placeholder;
      inp.value = defaultValue;
    } else {
      wrap.style.display = 'none';
      inp.value = '';
    }
    document.getElementById('dialogModal').classList.add('open');
    setTimeout(() => (isPrompt ? inp : okBtn).focus(), 30);
  });
}

function openConfirmDialog({ title = '확인', message = '', okText = '확인', danger = false } = {}) {
  return openAppDialog({ title, message, isPrompt: false, okText, danger });
}

function openPromptDialog({ title = '입력', message = '', placeholder = '', defaultValue = '', okText = '확인' } = {}) {
  return openAppDialog({ title, message, isPrompt: true, placeholder, defaultValue, okText });
}

function clampPopover(pop) {
  if (!pop) return;
  pop.style.left = '';
  pop.style.right = '';
  pop.style.transform = '';
  requestAnimationFrame(() => {
    const rect = pop.getBoundingClientRect();
    const pad = 12;
    let dx = 0;
    if (rect.left < pad) dx = pad - rect.left;
    else if (rect.right > window.innerWidth - pad) dx = (window.innerWidth - pad) - rect.right;
    if (dx !== 0) pop.style.transform = `translateX(${Math.round(dx)}px)`;
  });
}

// Drag-and-drop context state
let dragTaskState = null;
let lastDragEndedAt = 0;

// Preview memory cache
const previewMemCache = new Map();
let previewEnabled = localStorage.getItem('bw_preview') !== '0';

// Dynamic image input callback
let pendingImageHandler = null;

// Compose sheet state
let composeTab = 'quick';
let qSym = 'todo';
let qCtx = 'none';
let qRepeat = '';
let activeComposeTray = '';
let qAttachments = []; // [{ base64, dataUrl, ext, filename, size }]
let nAttachments = [];

// Search state
let searchCategory = 'all';

// Habit Tracker state
let habitDailyOffset = 0; // 0 = viewed daily date, -1 = previous day
let habitSkipMode = false;
const habitMobileWeekByMonth = new Map(); // ym -> weekIdx
const dismissedAutoHabits = new Set(); // `${auto}:${YYYY-MM-DD}`
let scrollToHabitsOnOpen = false;
let editingHabitCtx = null; // { ym, index } | null
let habitToastMsg = '';
let habitToastTone = 'green';
let habitToastTimer = null;
let lastNarrowState = window.innerWidth <= 860;

// ============================================================
// Lazy Webfont Loader (Zero external fonts on default Sans!)
// ============================================================
const loadedFonts = new Set(['sans']);
const FONT_STYLES = {
  maru: {
    css: `
      @font-face { font-family: 'MaruBuri'; font-weight: 400; font-display: swap; src: url('https://hangeul.pstatic.net/hangeul_static/webfont/MaruBuri/MaruBuri-Regular.woff2') format('woff2'); }
      @font-face { font-family: 'MaruBuri'; font-weight: 600; font-display: swap; src: url('https://hangeul.pstatic.net/hangeul_static/webfont/MaruBuri/MaruBuri-SemiBold.woff2') format('woff2'); }
      @font-face { font-family: 'MaruBuri'; font-weight: 700; font-display: swap; src: url('https://hangeul.pstatic.net/hangeul_static/webfont/MaruBuri/MaruBuri-Bold.woff2') format('woff2'); }
    `
  },
  gowun: { href: 'https://fonts.googleapis.com/css2?family=Gowun+Batang:wght@400;700&display=swap' },
  serif: { href: 'https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;500;600&display=swap' },
  mono:  { href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&display=swap' }
};

function ensureFontLoaded(fontKey) {
  if (loadedFonts.has(fontKey) || !FONT_STYLES[fontKey]) return;
  loadedFonts.add(fontKey);
  const cfg = FONT_STYLES[fontKey];
  if (cfg.href) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = cfg.href;
    document.head.appendChild(link);
  } else if (cfg.css) {
    const style = document.createElement('style');
    style.textContent = cfg.css;
    document.head.appendChild(style);
  }
}

function applyFont(f) {
  ensureFontLoaded(f);
  document.body.classList.remove('font-maru', 'font-gowun', 'font-serif', 'font-mono');
  if (f === 'maru')  document.body.classList.add('font-maru');
  if (f === 'gowun') document.body.classList.add('font-gowun');
  if (f === 'serif') document.body.classList.add('font-serif');
  if (f === 'mono')  document.body.classList.add('font-mono');
  document.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('active', b.dataset.font === f));
  localStorage.setItem('bw_font', f);
}

// ============================================================
// Preferences & UI Utilities
// ============================================================
function updateThemeColorMeta() {
  const m = document.getElementById('metaThemeColor');
  if (m) m.content = document.body.classList.contains('dark') ? '#1B1B1D' : '#FBFBF9';
}

const isNarrowViewport = () => window.innerWidth <= 860;
function closeMobileDrawer() {
  if (!isNarrowViewport()) return;
  document.body.classList.add('sidebar-hidden');
  document.body.classList.remove('mobile-drawer-open');
  document.getElementById('btnSidebar')?.classList.remove('active');
}

function setSavePill(txt) {
  document.getElementById('savePill').textContent = txt;
  const dot = document.getElementById('saveDot');
  if (!dot) return;
  dot.classList.remove('busy', 'err');
  if (/편집|저장 중/.test(txt)) dot.classList.add('busy');
  else if (/실패|충돌/.test(txt)) dot.classList.add('err');
}

let toastTimer = null;
function showToast(msg, actionLabel, onAction) {
  const t = document.getElementById('toast');
  const m = document.getElementById('toastMsg');
  const btn = document.getElementById('toastAction');
  m.textContent = msg;
  if (actionLabel && onAction) {
    btn.textContent = actionLabel;
    btn.style.display = 'inline-block';
    btn.onclick = () => { t.classList.remove('show'); onAction(); };
  } else {
    btn.style.display = 'none';
    btn.onclick = null;
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
}

function openLightbox(src, alt) {
  const lb = document.getElementById('lightbox');
  const img = document.getElementById('lightboxImg');
  img.src = src;
  img.alt = alt || '';
  lb.classList.add('open');
}

function bindDoubleTap(el, handler) {
  let lastTapAt = 0, lastX = 0, lastY = 0;
  el.addEventListener('touchend', e => {
    if (e.changedTouches.length !== 1) return;
    if (e.target.closest('a, button, img')) return;
    const t = e.changedTouches[0];
    const now = Date.now();
    if (now - lastTapAt < 340 && Math.abs(t.clientX - lastX) < 28 && Math.abs(t.clientY - lastY) < 28) {
      lastTapAt = 0;
      e.preventDefault();
      handler(e);
    } else {
      lastTapAt = now; lastX = t.clientX; lastY = t.clientY;
    }
  });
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
function syncPreviewButtons() {
  document.getElementById('btnPreview')?.classList.toggle('active', previewEnabled);
  const mob = document.getElementById('btnMobilePreview');
  if (mob) {
    mob.classList.toggle('active', previewEnabled);
    mob.textContent = previewEnabled ? '미리보기 켜짐' : '미리보기 꺼짐';
  }
}

if (!previewEnabled) {
  document.body.classList.add('hide-previews');
}
syncPreviewButtons();
applyFont(localStorage.getItem('bw_font') || 'sans');

const IS_LOCALHOST = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !IS_LOCALHOST) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swReloadPrompted = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swReloadPrompted) return;
    swReloadPrompted = true;
    showToast('새 버전이 준비되었습니다.', '새로고침', () => location.reload());
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(() => {});
}

// ============================================================
// Vault State & Persistence (with Flush & Conflict Protection)
// ============================================================
function rebuildVaultAndNav() {
  const today = storage.lastTreeInfo.today || todayStr();
  vault = buildVaultSummary(storage.filesMap, storage.metaMap, today);
  renderNav();
  updateMigrationBadge();
}

function updateMigrationBadge() {
  const badge = document.getElementById('migBadge');
  if (!badge || !vault) return;
  const n = vault.migrationTasks.length;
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
  if (!pendingSave) return { ok: true };
  const { path, content, version } = pendingSave;
  pendingSave = null;
  savePendingDraft(path, content, version);
  const res = await persistFile(path, content, { expectedVersion: version, silentIfNotCurrent: path !== currentPath, keepalive });
  return res || { ok: false };
}

function scheduleSave(newContent) {
  currentContent = newContent;
  pendingSave = { path: currentPath, content: newContent, version: currentVersion };
  savePendingDraft(currentPath, newContent, currentVersion);
  setSavePill('편집 중...');
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await flushPendingSave();
  }, 700);
}

async function persistFile(relPath, content, { commitMsg = '', expectedVersion = null, forceOverwrite = false, silentIfNotCurrent = false, keepalive = false, skipHabitAutoHook = false } = {}) {
  const isCur = relPath === currentPath;
  if (isCur && !silentIfNotCurrent) setSavePill('저장 중...');

  const res = await storage.writeFile(relPath, content, {
    commitMsg,
    expectedVersion: expectedVersion ?? (isCur ? currentVersion : storage.versionMap.get(relPath)),
    forceOverwrite,
    keepalive
  });

  if (res && res.conflict) {
    if (isCur) setSavePill('충돌 확인 필요');
    openConflictModal({
      path: relPath,
      localContent: content,
      latestContent: res.latestContent,
      latestVersion: res.latestVersion
    });
    return { ok: false, conflict: true };
  }

  if (res && res.ok) {
    if (isCur) {
      currentVersion = res.version;
      const hasNewerPending = Boolean(pendingSave && pendingSave.path === relPath);
      const rawEl = rawMode ? document.getElementById('rawArea') : null;
      const hasNewerRaw = Boolean(rawEl && rawEl.value !== content);
      if (hasNewerPending) {
        pendingSave.version = res.version;
      }
      if (!hasNewerPending && !hasNewerRaw) {
        currentContent = content;
        clearPendingDraft(relPath);
        if (!silentIfNotCurrent) setSavePill('저장됨 ' + res.savedAt);
      }
    } else {
      clearPendingDraft(relPath);
    }
    rebuildVaultAndNav();
    if (!skipHabitAutoHook && !keepalive) {
      void maybeAutoCheckHabitAfterSave(relPath, content);
    }
    return res;
  }

  if (isCur && !silentIfNotCurrent) setSavePill('저장 실패');
  showToast((res && res.error) || '저장에 실패했습니다.');
  return res || { ok: false };
}

async function saveNow(newContent, commitMsg = '') {
  if (currentReadonly || !currentPath) return { ok: false };
  if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null; }
  pendingSave = null;
  currentContent = newContent;
  return persistFile(currentPath, newContent, { commitMsg, expectedVersion: currentVersion });
}

function openConflictModal(info) {
  pendingConflict = info;
  document.getElementById('conflictPathLabel').textContent = info.path;
  document.getElementById('conflictRemotePreview').value = info.latestContent || '';
  document.getElementById('conflictModal').classList.add('open');
}

function closeConflictModal() {
  document.getElementById('conflictModal').classList.remove('open');
  pendingConflict = null;
}

// ============================================================
// Initial Load & Navigation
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
  if (storage.lastTreeInfo.lastSync) {
    document.getElementById('syncText').textContent = storage.lastTreeInfo.lastSync.replace(/^\[[^\]]+\]\s*/, '');
  }

  const today = storage.lastTreeInfo.today || todayStr();
  const defaultDaily =
    vault.daily.find(d => d.name === today) ||
    vault.daily.find(d => d.name <= today) ||
    vault.daily[0];
  const target = selectPath || currentPath ||
    (defaultDaily && defaultDaily.path) ||
    (vault.inbox[0] && vault.inbox[0].path) ||
    (vault.core[0] && vault.core[0].path);

  if (target && viewMode === 'file') {
    await openFile(target);
  } else if (viewMode === 'contexts') {
    renderContextsCanvas();
  }
}

function makeNavBtn(item, badge = '') {
  const active = viewMode === 'file' && item.path === currentPath ? 'active' : '';
  return `<button class="nav-item ${active}" data-open="${escapeAttr(item.path)}" title="${escapeAttr(item.title)}"><span>${escapeHtml(item.title)}</span>${badge ? `<span class="nav-badge">${escapeHtml(badge)}</span>` : ''}</button>`;
}

function renderNav() {
  if (!vault) return;
  const today = storage.lastTreeInfo.today || todayStr();
  const tomorrow = addDaysStr(today, 1);
  const defCtx = storage.lastTreeInfo.defaultContext || '';

  // Inbox
  const totalInboxOpen = vault.inbox.reduce((acc, it) => acc + (Number(it.openCount) || 0), 0);
  const inboxBadge = document.getElementById('inboxTotalBadge');
  if (totalInboxOpen > 0) { inboxBadge.textContent = String(totalInboxOpen); inboxBadge.style.display = 'inline-block'; }
  else inboxBadge.style.display = 'none';
  document.getElementById('navInbox').innerHTML =
    vault.inbox.map(it => makeNavBtn(it, it.openCount > 0 ? String(it.openCount) : '')).join('') ||
    `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">비어 있음</div>`;

  // Contexts
  const cc = vault.contextCounts;
  const ctxBadge = document.getElementById('ctxTotalBadge');
  if (cc.total > 0) { ctxBadge.textContent = String(cc.total); ctxBadge.style.display = 'inline-block'; }
  else ctxBadge.style.display = 'none';

  const allActive = viewMode === 'contexts' && activeContextFilter === 'all' ? 'active' : '';
  let ctxNavHtml = `<button class="nav-item ${allActive}" data-open-ctx="all"><span class="nav-ctx-label">전체 영역 모아보기</span>${cc.total > 0 ? `<span class="nav-badge">${cc.total}</span>` : ''}</button>`;
  for (const key of getOrderedContextKeys(defCtx, false)) {
    const def = CONTEXT_MAP[key];
    const cnt = Number(cc[key]) || 0;
    const isAct = viewMode === 'contexts' && activeContextFilter === key ? 'active' : '';
    const here = defCtx === key ? `<span class="nav-here">여기</span>` : '';
    ctxNavHtml +=
      `<button class="nav-item ${isAct} ctx-tone ${def.cls}" data-open-ctx="${key}" data-ctx-drop="${key}" title="${escapeAttr(def.desc)}">` +
        `<span class="nav-ctx-label"><span class="nav-ctx-dot" style="background:${def.dot}"></span>${formatAtLabelHtml(def.key, def.cls)}${here}</span>` +
        `${cnt > 0 ? `<span class="nav-badge">${cnt}</span>` : ''}` +
      `</button>`;
  }
  const unassignedCnt = Number(cc['미분류']) || 0;
  if (unassignedCnt > 0) {
    const uAct = viewMode === 'contexts' && activeContextFilter === '미분류' ? 'active' : '';
    ctxNavHtml += `<button class="nav-item ${uAct}" data-open-ctx="미분류" data-ctx-drop=""><span class="nav-ctx-label"><span class="nav-ctx-dot" style="background:var(--bw-syntax)"></span>미분류</span><span class="nav-badge">${unassignedCnt}</span></button>`;
  }
  document.getElementById('navContexts').innerHTML = ctxNavHtml;
  renderContextDragDock();

  // Daily (expandable full history!)
  const dailySlice = showAllDaily ? vault.daily : vault.daily.slice(0, 12);
  let dailyHtml = dailySlice.map(d => {
    let badge = d.name.slice(5);
    if (d.name === today) badge = '오늘';
    else if (d.name === tomorrow) badge = '내일';
    else if (d.name > today) badge = '예정 ' + d.name.slice(5);
    return makeNavBtn(d, badge);
  }).join('') || `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">데일리 로그 없음</div>`;
  if (vault.daily.length > 12) {
    dailyHtml += `<button type="button" class="nav-more-btn" id="btnToggleAllDaily">${showAllDaily ? '▲ 최근 12일만 보기' : `▼ 전체 데일리 보기 (${vault.daily.length}개)`}</button>`;
  }
  document.getElementById('navDaily').innerHTML = dailyHtml;

  // QT (expandable full history!)
  const qtSlice = showAllQt ? vault.qt : vault.qt.slice(0, 10);
  let qtHtml = qtSlice.map(q => {
    const badge = q.name === today ? '오늘' : (q.name.length >= 10 ? q.name.slice(5, 10) : '');
    return makeNavBtn(q, badge);
  }).join('') || `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">매일 새벽 4시 자동 생성</div>`;
  if (vault.qt.length > 10) {
    qtHtml += `<button type="button" class="nav-more-btn" id="btnToggleAllQt">${showAllQt ? '▲ 최근 10개만 보기' : `▼ 전체 QT 보기 (${vault.qt.length}개)`}</button>`;
  }
  document.getElementById('navQt').innerHTML = qtHtml;

  // Monthly & Future
  const coreList = [...vault.monthly, ...vault.core];
  document.getElementById('navCore').innerHTML = coreList.map(c => makeNavBtn(c, c.name === 'index' ? '목차' : '')).join('');

  // Collections
  document.getElementById('navCollections').innerHTML =
    vault.collections.map(c => makeNavBtn(c, '')).join('') ||
    `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">컬렉션 없음</div>`;

  // Weekly
  document.getElementById('navWeekly').innerHTML =
    vault.weekly.map(w => makeNavBtn(w, '자동')).join('') ||
    `<div style="padding:4px 8px;font-size:12px;color:var(--bw-syntax)">토요일 23시 자동 생성</div>`;

  bindContextDropZones(document.getElementById('navContexts'));
}

// Event delegation on sidebar (replaces dozens of re-attached listeners!)
document.querySelector('.sidebar').addEventListener('click', e => {
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) { closeMobileDrawer(); openFile(openBtn.dataset.open); return; }
  const ctxBtn = e.target.closest('[data-open-ctx]');
  if (ctxBtn) { closeMobileDrawer(); openContextsView(ctxBtn.dataset.openCtx); return; }
  if (e.target.id === 'btnToggleAllDaily') { showAllDaily = !showAllDaily; renderNav(); return; }
  if (e.target.id === 'btnToggleAllQt') { showAllQt = !showAllQt; renderNav(); return; }
});

async function openFile(path, { forceRemote = false } = {}) {
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  const prevPath = currentPath;
  const wasContexts = viewMode === 'contexts';
  viewMode = 'file';
  docContextFilter = 'all';
  docPriorityOnly = false;
  if (prevPath !== path) {
    habitDailyOffset = 0;
    habitSkipMode = false;
  }

  const res = await storage.readFile(path, { forceRemote });
  if (!res || !res.ok) {
    showToast(`파일을 열 수 없습니다: ${path}`);
    return;
  }
  currentPath = res.path;
  currentContent = res.content;
  currentVersion = res.version;
  currentReadonly = Boolean(res.readonly);
  focusedBlk = 0;

  const parts = currentPath.split('/');
  document.getElementById('docName').textContent = (parts.pop() || '').replace(/\.md$/i, '');
  document.getElementById('docPath').textContent = parts.join('/') + '/';
  setSavePill(currentReadonly ? '읽기 전용' : '');
  renderNav();
  renderCanvas();

  if (prevPath !== currentPath || wasContexts) {
    const wrap = document.getElementById('canvasWrap');
    if (wrap) wrap.scrollTop = 0;
  }
}

async function openContextsView(filter = 'all', { keepPriorityFilter = false } = {}) {
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  viewMode = 'contexts';
  activeContextFilter = filter || 'all';
  if (!keepPriorityFilter) ctxPriorityOnly = false;
  rawMode = false;
  document.getElementById('btnRaw').classList.remove('active');
  document.getElementById('docPath').textContent = 'contexts/';
  document.getElementById('docName').textContent = activeContextFilter === 'all'
    ? '영역별 전체 모아보기'
    : (activeContextFilter === '미분류' ? '미분류' : `@${activeContextFilter}`);
  setSavePill('');
  renderNav();
  renderContextsCanvas();
  const wrap = document.getElementById('canvasWrap');
  if (wrap) wrap.scrollTop = 0;
}

// ============================================================
// Preview Hydration & Private GitHub Image Assets
// ============================================================
async function fetchPreviewData(url) {
  if (previewMemCache.has(url)) return previewMemCache.get(url);
  const p = storage.getPreview(url).catch(() => null);
  previewMemCache.set(url, p);
  const res = await p;
  if (!res || !res.ok) previewMemCache.delete(url);
  return res;
}

function renderYoutubeCard(slot, url, vid, title, author) {
  const thumb = `https://i.ytimg.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`;
  const t = title || 'YouTube 영상';
  const sub = author ? `${author} · YouTube` : 'YouTube';
  slot.innerHTML =
    `<div class="yt-card"><div class="yt-row">` +
      `<div class="yt-thumb-box" title="클릭해 인라인 재생"><img src="${escapeAttr(thumb)}" alt="${escapeAttr(t)}" loading="lazy" referrerpolicy="no-referrer" /><span class="yt-play">▶</span></div>` +
      `<a class="yt-meta-link" href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer"><div class="lc-body"><div class="lc-title">${escapeHtml(t)}</div><div class="lc-site">${escapeHtml(sub)}</div></div></a>` +
    `</div></div>`;
  const card = slot.querySelector('.yt-card');
  card.addEventListener('click', e => e.stopPropagation());
  slot.querySelector('.yt-thumb-box').addEventListener('click', e => {
    e.stopPropagation();
    card.innerHTML =
      `<div class="yt-player-wrap"><div class="yt-player-bar">` +
        `<span class="yt-bar-title">${escapeHtml(t)}</span>` +
        `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>` +
        `<button type="button" class="yt-close" title="닫기">×</button>` +
      `</div><div class="yt-iframe-box"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?autoplay=1" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div></div>`;
    card.querySelector('.yt-close').addEventListener('click', ev => {
      ev.stopPropagation();
      renderYoutubeCard(slot, url, vid, t, author);
    });
  });
}

function renderLinkCard(slot, data) {
  if (!data || (!data.title && !data.image)) { slot.innerHTML = ''; return; }
  const thumb = data.image ? `<img class="lc-thumb" src="${escapeAttr(data.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : '';
  const desc = data.description ? `<div class="lc-desc">${escapeHtml(data.description)}</div>` : '';
  slot.innerHTML =
    `<a class="link-card" href="${escapeAttr(data.url)}" target="_blank" rel="noopener noreferrer">${thumb}` +
      `<div class="lc-body"><div class="lc-title">${escapeHtml(data.title || data.site)}</div>${desc}<div class="lc-site">${escapeHtml(data.site || '')}</div></div>` +
    `</a>`;
  slot.querySelector('.link-card').addEventListener('click', e => e.stopPropagation());
  slot.querySelector('.lc-thumb')?.addEventListener('error', e => e.target.remove());
}

function renderDirectImagePreview(slot, url) {
  let label = '';
  try { label = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch {}
  slot.innerHTML =
    `<span class="md-img-wrap"><img src="${escapeAttr(url)}" alt="${escapeAttr(label)}" loading="lazy" referrerpolicy="no-referrer" data-lightbox-src="${escapeAttr(url)}" data-lightbox-alt="${escapeAttr(label)}" />` +
    (label ? `<span class="md-img-cap">${escapeHtml(label)}</span>` : '') + `</span>`;
  const img = slot.querySelector('img');
  img.addEventListener('click', e => { e.stopPropagation(); openLightbox(url, label); });
  img.addEventListener('error', () => { slot.innerHTML = ''; });
}

function hydratePreviews() {
  if (!previewEnabled) return;
  document.querySelectorAll('#canvas .preview-slot[data-preview-url]').forEach(slot => {
    if (slot.dataset.hydrated === '1') return;
    slot.dataset.hydrated = '1';
    const url = slot.dataset.previewUrl;
    if (isDirectImageUrl(url)) { renderDirectImagePreview(slot, url); return; }
    const vid = extractYoutubeId(url);
    if (vid) {
      renderYoutubeCard(slot, url, vid, 'YouTube 영상', '');
      fetchPreviewData(url).then(data => {
        if (!slot.isConnected || slot.querySelector('iframe')) return;
        if (data?.ok && data.title) renderYoutubeCard(slot, url, vid, data.title, data.author || '');
      });
      return;
    }
    fetchPreviewData(url).then(data => {
      if (!slot.isConnected) return;
      if (data?.ok) {
        if (data.type === 'image' && data.image) renderDirectImagePreview(slot, data.image);
        else renderLinkCard(slot, data);
      }
    });
  });
}

function hydrateGhAssets() {
  if (!IS_GITHUB_MODE || !storage.isConfigured()) return;
  document.querySelectorAll('#canvas img[data-gh-asset]').forEach(async img => {
    if (img.dataset.ghLoaded === '1') return;
    img.dataset.ghLoaded = '1';
    const objUrl = await storage.loadGhAssetBlobUrl(img.dataset.ghAsset);
    if (objUrl && img.isConnected) {
      img.src = objUrl;
      if (img.dataset.lightboxSrc !== undefined) img.dataset.lightboxSrc = objUrl;
    }
  });
}

// ============================================================
// Context Drag & Drop (Desktop HTML5 + Mobile/iPad Touch)
// ============================================================
function clearDragHighlights() {
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
}

function renderContextDragDock() {
  const dock = document.getElementById('ctxDragDock');
  if (!dock) return;
  const defCtx = storage.lastTreeInfo.defaultContext || '';
  const items = getOrderedContextKeys(defCtx, false).map(key => {
    const def = CONTEXT_MAP[key];
    return `<div class="ctx-dock-zone ctx-tone ${def.cls}" data-ctx-drop="${key}"><span class="nav-ctx-dot" style="background:${def.dot};margin-right:0"></span>${formatAtLabelHtml(def.key, def.cls)}</div>`;
  });
  items.push(`<div class="ctx-dock-zone" data-ctx-drop="">영역 해제</div>`);
  dock.innerHTML = `<span class="ctx-drag-dock-hint">영역에 놓기</span>${items.join('')}`;
  bindContextDropZones(dock);
}

async function moveTaskToContext(task, targetCtx) {
  if (!task || !task.path || typeof task.lineIndex !== 'number') return;
  const nextCtx = targetCtx || '';
  if (nextCtx === (task.fromCtx || '')) return;

  return withFileLock(task.path, async () => {
    const content = task.path === currentPath ? currentContent : storage.filesMap.get(task.path);
    if (typeof content !== 'string') return;
    const arr = content.split(/\r?\n/);
    if (task.lineIndex < 0 || task.lineIndex >= arr.length) return;
    arr[task.lineIndex] = setLineContextTag(arr[task.lineIndex], nextCtx);

    const res = await persistFile(task.path, arr.join('\n'), { commitMsg: `bujo: context @${nextCtx || 'none'}` });
    if (res && res.ok) {
      showToast(nextCtx ? `@${nextCtx} 영역으로 이동됨` : '영역 태그 해제됨');
      renderCanvas();
    }
  });
}

function bindContextDragHandles(rootEl) {
  if (!rootEl) return;
  const ghostEl = document.getElementById('ctxTouchGhost');
  rootEl.querySelectorAll('.glyph[data-drag-line]').forEach(el => {
    const readTask = () => ({
      path: el.dataset.dragPath || currentPath,
      lineIndex: Number(el.dataset.dragLine),
      fromCtx: el.dataset.dragCtx || ''
    });

    el.addEventListener('dragstart', e => {
      const task = readTask();
      dragTaskState = task;
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', JSON.stringify(task)); } catch {}
      const rowEl = el.closest('.item, .ctx-row');
      if (rowEl) {
        rowEl.classList.add('is-dragging');
        try { e.dataTransfer.setDragImage?.(rowEl, 18, 16); } catch {}
      }
      document.body.classList.add('ctx-dragging');
    });
    el.addEventListener('dragend', () => {
      lastDragEndedAt = Date.now();
      dragTaskState = null;
      document.body.classList.remove('ctx-dragging');
      document.querySelectorAll('.is-dragging').forEach(r => r.classList.remove('is-dragging'));
      clearDragHighlights();
    });

    // Touch drag (tap = toggle, hold/swipe horizontally = move context)
    let touchActive = false, touchDragging = false, holdTimer = null, startX = 0, startY = 0, activeDropZone = null;

    const beginTouchDrag = (cx, cy) => {
      if (touchDragging) return;
      touchDragging = true;
      dragTaskState = readTask();
      const rowEl = el.closest('.item, .ctx-row');
      if (rowEl) rowEl.classList.add('is-dragging');
      document.body.classList.add('ctx-dragging');
      try { navigator.vibrate?.(14); } catch {}
      if (ghostEl) {
        const textEl = rowEl?.querySelector('.item-text, .ctx-row-text');
        ghostEl.textContent = (textEl ? textEl.textContent.trim() : '항목 이동').slice(0, 44);
        ghostEl.style.left = `${cx}px`;
        ghostEl.style.top = `${cy}px`;
        ghostEl.classList.add('show');
      }
    };

    const cleanupTouch = () => {
      clearTimeout(holdTimer); holdTimer = null;
      touchActive = false; touchDragging = false; activeDropZone = null; dragTaskState = null;
      document.body.classList.remove('ctx-dragging');
      document.querySelectorAll('.is-dragging').forEach(r => r.classList.remove('is-dragging'));
      clearDragHighlights();
      ghostEl?.classList.remove('show');
    };

    el.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      touchActive = true; touchDragging = false; activeDropZone = null;
      startX = t.clientX; startY = t.clientY;
      holdTimer = setTimeout(() => { if (touchActive && !touchDragging) beginTouchDrag(startX, startY); }, 360);
    }, { passive: true });

    el.addEventListener('touchmove', e => {
      if (!touchActive || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX, dy = t.clientY - startY;
      if (!touchDragging) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { clearTimeout(holdTimer); touchActive = false; return; }
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) { clearTimeout(holdTimer); beginTouchDrag(t.clientX, t.clientY); }
        else return;
      }
      e.preventDefault();
      if (ghostEl) { ghostEl.style.left = `${t.clientX}px`; ghostEl.style.top = `${t.clientY}px`; }
      const hits = document.elementsFromPoint(t.clientX, t.clientY);
      let zone = null;
      for (const h of hits) {
        if (h === ghostEl || ghostEl?.contains(h)) continue;
        const z = h.closest('[data-ctx-drop]');
        if (z) { zone = z; break; }
      }
      if (zone !== activeDropZone) {
        clearDragHighlights();
        activeDropZone = zone;
        zone?.classList.add('drag-over');
      }
    }, { passive: false });

    el.addEventListener('touchend', async e => {
      if (!touchActive) return;
      if (touchDragging) {
        e.preventDefault();
        const task = dragTaskState, zone = activeDropZone;
        lastDragEndedAt = Date.now();
        cleanupTouch();
        if (task && zone) await moveTaskToContext(task, zone.dataset.ctxDrop || '');
      } else {
        clearTimeout(holdTimer); touchActive = false;
      }
    }, { passive: false });

    el.addEventListener('touchcancel', () => {
      if (touchDragging) lastDragEndedAt = Date.now();
      cleanupTouch();
    });
  });
}

function bindContextDropZones(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('[data-ctx-drop]').forEach(zone => {
    if (zone.dataset.ctxDropBound === '1') return;
    zone.dataset.ctxDropBound = '1';
    zone.addEventListener('dragover', e => {
      if (!dragTaskState) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      if (!zone.classList.contains('drag-over')) { clearDragHighlights(); zone.classList.add('drag-over'); }
    });
    zone.addEventListener('dragleave', e => {
      if (dragTaskState && !zone.contains(e.relatedTarget)) zone.classList.remove('drag-over');
    });
    zone.addEventListener('drop', async e => {
      e.preventDefault(); e.stopPropagation();
      let task = dragTaskState;
      if (!task) { try { task = JSON.parse(e.dataTransfer.getData('text/plain')); } catch {} }
      const targetCtx = zone.dataset.ctxDrop || '';
      lastDragEndedAt = Date.now();
      dragTaskState = null;
      document.body.classList.remove('ctx-dragging');
      document.querySelectorAll('.is-dragging').forEach(r => r.classList.remove('is-dragging'));
      clearDragHighlights();
      if (task) await moveTaskToContext(task, targetCtx);
    });
  });
}

function bindContextPopovers(container, onSelectContext) {
  container.querySelectorAll('[data-open-ctx]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const wrap = btn.closest('.ctx-chip-wrap');
      if (!wrap) return;
      const willOpen = !wrap.classList.contains('open');
      document.querySelectorAll('.ctx-chip-wrap.open').forEach(w => w.classList.remove('open'));
      if (willOpen) {
        wrap.classList.add('open');
        clampPopover(wrap.querySelector('.ctx-pop'));
      }
    });
  });
  container.querySelectorAll('.ctx-pop').forEach(pop => {
    pop.addEventListener('click', e => e.stopPropagation());
    pop.addEventListener('dblclick', e => e.stopPropagation());
  });
  container.querySelectorAll('[data-set-ctx]').forEach(opt => {
    opt.addEventListener('click', async e => {
      e.stopPropagation();
      const wrap = opt.closest('.ctx-chip-wrap');
      if (!wrap) return;
      wrap.classList.remove('open');
      await onSelectContext(wrap.dataset.ctxPath || currentPath, Number(wrap.dataset.ctxLine), opt.dataset.setCtx);
    });
  });
}

// ============================================================
// Core BuJo Operations (Single Source of Truth!)
// ============================================================
async function appendEntryToFile(targetPath, entryLines, { secRegex = /^할\s*일$/, fallbackHeading = '## 할 일', createTemplateFn = null } = {}) {
  return withFileLock(targetPath, async () => {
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

async function moveInboxItemToDaily(srcPath, lineIndex, targetDate) {
  return withFileLock(srcPath, async () => {
    const srcContent = storage.filesMap.get(srcPath);
    if (typeof srcContent !== 'string') return;
    const srcLines = srcContent.split(/\r?\n/);
    if (lineIndex < 0 || lineIndex >= srcLines.length) return;
    const block = extractBulletBlock(srcLines, lineIndex);
    let head = block[0].replace(/^(\s*)- \[ \]\s*•\s*/, '$1- [ ] ');
    let secRe = /^할\s*일$/, secHead = '## 할 일';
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
    if (currentPath === srcPath) renderCanvas();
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
      // Insert into first H2 section of collection
      const firstH2 = colLines.find(l => /^##\s+/.test(l));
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
    if (currentPath === srcPath) renderCanvas();
    const colTitle = storage.metaMap.get(colPath)?.title || baseName(colPath);
    showToast(`'${colTitle}' 컬렉션으로 이동됨`, '열기', () => openFile(colPath));
  });
}

// ============================================================
// Image Upload Helper (Auto WebP Resize + EXIF Strip)
// ============================================================
async function uploadAndFormatImage(file, targetMdPath, caption = '') {
  const compressed = await compressImage(file, { maxWidth: 1400, quality: 0.82 });
  const filename = generateAssetFilename(compressed.ext);
  const ym = (storage.lastTreeInfo.today || todayStr()).slice(0, 7);
  const up = await storage.uploadAsset({
    base64: compressed.base64,
    filename,
    dir: `bujo/assets/${ym}`
  });
  if (!up || !up.ok) throw new Error(up?.error || '이미지 업로드 실패');
  const relHref = relativeAssetHref(targetMdPath, up.path);
  const kb = Math.max(1, Math.round(compressed.size / 1024));
  const alt = caption.replace(/[\[\]]/g, '').trim();
  return { markdown: `![${alt}](${relHref})`, relHref, repoPath: up.path, kb, ext: compressed.ext };
}

function triggerFilePicker(onFiles) {
  pendingImageHandler = onFiles;
  const inp = document.getElementById('hiddenImageInput');
  inp.value = '';
  inp.click();
}

document.getElementById('hiddenImageInput').addEventListener('change', async e => {
  const files = Array.from(e.target.files || []);
  const fn = pendingImageHandler;
  pendingImageHandler = null;
  if (fn && files.length) await fn(files);
});

// ============================================================
// Render: Contexts View
// ============================================================
function renderContextsCanvas() {
  const canvas = document.getElementById('canvas');
  if (!vault) return;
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
  const filterBar = filterKeys.map(k => {
    const cnt = k === 'all' ? counts.total : (counts[k] || 0);
    if (k === '미분류' && cnt === 0 && activeContextFilter !== '미분류') return '';
    const act = activeContextFilter === k ? ' active' : '';
    const def = CONTEXT_MAP[k];
    const dot = def ? `<span class="nav-ctx-dot" style="background:${def.dot};margin-right:0"></span>` : '';
    const toneCls = def ? ` ctx-tone ${def.cls}` : '';
    const dropAttr = k !== 'all' ? ` data-ctx-drop="${k === '미분류' ? '' : k}"` : '';
    const label = k === 'all' ? '전체' : (def ? formatAtLabelHtml(def.key, def.cls) : '미분류');
    return `<button type="button" class="ctx-pill${toneCls}${act}" data-ctx-filter="${k}"${dropAttr}>${dot}${label} <span style="opacity:0.65">${cnt}</span></button>`;
  }).join('');

  const scopedTasks = activeContextFilter === 'all'
    ? tasks
    : tasks.filter(t => (t.context || '미분류') === activeContextFilter);
  const scopedPrioCount = scopedTasks.filter(t => t.priority).length;
  const prioPillBtn = (tasks.some(t => t.priority) || ctxPriorityOnly)
    ? `<button type="button" class="ctx-pill prio-pill${ctxPriorityOnly ? ' active' : ''}" id="btnCtxPriorityOnly">★ 중요 <span style="opacity:0.75">${scopedPrioCount}</span></button>`
    : '';

  const buckets = activeContextFilter === 'all' ? getOrderedContextKeys(defCtx, true) : [activeContextFilter];
  let cardsHtml = '';

  for (const key of buckets) {
    const rawList = tasks.filter(t => (t.context || '미분류') === key);
    if (key === '미분류' && rawList.length === 0 && activeContextFilter === 'all') continue;
    const prioCnt = rawList.filter(t => t.priority).length;
    const filteredList = ctxPriorityOnly ? rawList.filter(t => t.priority) : rawList;
    if (ctxPriorityOnly && activeContextFilter === 'all' && filteredList.length === 0) continue;
    const list = sortPriorityFirst(filteredList, t => t.priority);
    const def = CONTEXT_MAP[key];
    const isHere = defCtx && defCtx === key;
    const dot = def ? def.dot : 'var(--bw-syntax)';
    const title = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
    const desc = def ? def.desc : '영역이 아직 지정되지 않은 항목';
    const hereTag = isHere ? `<span class="nav-here">여기</span>` : '';

    const rowsHtml = list.length ? list.map(t => {
      const glyph = t.priority ? '*' : '•';
      const glyphCls = t.priority ? 'priority' : '';
      const srcLabel = t.sourceGroup === 'daily' ? t.sourceName : t.sourceTitle;
      const chipHtml = buildContextChipHtml(t.context, t.lineIndex, '', t.path);
      const prioBtnHtml = `<button type="button" class="prio-toggle-btn${t.priority ? ' active' : ''}" data-ctx-prio-path="${escapeAttr(t.path)}" data-ctx-prio-line="${t.lineIndex}" aria-pressed="${t.priority ? 'true' : 'false'}" title="${t.priority ? '중요 표시 해제' : '중요 할 일(*)로 지정'}">${t.priority ? '★' : '☆'}</button>`;
      return (
        `<div class="ctx-row${t.priority ? ' is-priority' : ''}">` +
          `<span class="glyph ctx-draggable ${glyphCls}" draggable="true" data-drag-path="${escapeAttr(t.path)}" data-drag-line="${t.lineIndex}" data-drag-ctx="${escapeAttr(t.context || '')}" data-ctx-toggle-path="${escapeAttr(t.path)}" data-ctx-toggle-line="${t.lineIndex}" title="클릭: 완료 처리 · 드래그: 영역 이동">${glyph}</span>` +
          `<div class="ctx-row-main">` +
            `<div class="ctx-row-text">${renderInline(t.cleanText, { currentPath: t.path, isGithubMode: IS_GITHUB_MODE })}</div>` +
            `<div class="ctx-row-meta">` +
              `<button type="button" class="ctx-src-link" data-jump-file="${escapeAttr(t.path)}">${escapeHtml(srcLabel)}</button>` +
            `</div>` +
          `</div>` +
          prioBtnHtml + chipHtml +
        `</div>`
      );
    }).join('') : `<div class="ctx-empty">${ctxPriorityOnly ? '중요 표시된 할 일이 없습니다.' : '할 일이 없습니다.'}</div>`;

    const quickAdd = def
      ? `<div class="ctx-quick-add"><span style="color:${dot};font-weight:600">+</span><button type="button" class="ctx-add-prio" data-ctx-add-prio="${key}" aria-pressed="false" title="중요 할 일(*)로 추가 전환">☆</button><input data-ctx-add="${key}" placeholder="${def.label} 할 일 추가 후 Enter (오늘 데일리에 저장)..." /></div>`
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

  if (ctxPriorityOnly && !cardsHtml) {
    cardsHtml = `<div class="ctx-card"><div class="ctx-empty">중요 표시된 할 일이 없습니다. <button type="button" class="ctx-src-link" id="btnResetCtxPrio">전체 할 일 보기</button></div></div>`;
  }

  canvas.innerHTML =
    `<div class="blk focused">` +
      `<h1 class="h1"><span class="hash">#</span>영역별 할 일</h1>` +
      `<p class="p doc-subtitle">${subtitle}</p>` +
      `<div class="ctx-bar">${filterBar}${prioPillBtn}</div>` +
    `</div>` + cardsHtml;

  canvas.querySelectorAll('[data-ctx-filter]').forEach(btn => {
    btn.addEventListener('click', () => openContextsView(btn.dataset.ctxFilter, { keepPriorityFilter: true }));
  });
  document.getElementById('btnCtxPriorityOnly')?.addEventListener('click', () => {
    ctxPriorityOnly = !ctxPriorityOnly;
    renderContextsCanvas();
  });
  document.getElementById('btnResetCtxPrio')?.addEventListener('click', () => {
    ctxPriorityOnly = false;
    renderContextsCanvas();
  });
  canvas.querySelectorAll('[data-jump-file]').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); openFile(btn.dataset.jumpFile); });
  });
  canvas.querySelectorAll('[data-ctx-prio-path]').forEach(btn => {
    btn.addEventListener('dblclick', e => e.stopPropagation());
    btn.addEventListener('click', async e => {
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
  canvas.querySelectorAll('[data-ctx-toggle-path]').forEach(el => {
    el.addEventListener('click', async e => {
      e.stopPropagation();
      if (Date.now() - lastDragEndedAt < 250) return;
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

  bindContextDragHandles(canvas);
  bindContextDropZones(canvas);
  bindContextPopovers(canvas, async (taskPath, lineIdx, newCtx) => {
    await moveTaskToContext({ path: taskPath, lineIndex: lineIdx, fromCtx: '__force__' }, newCtx);
  });

  canvas.querySelectorAll('[data-ctx-add-prio]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const nextActive = !btn.classList.contains('active');
      btn.classList.toggle('active', nextActive);
      btn.setAttribute('aria-pressed', nextActive ? 'true' : 'false');
      btn.textContent = nextActive ? '★' : '☆';
    });
  });

  canvas.querySelectorAll('[data-ctx-add]').forEach(inp => {
    inp.addEventListener('keydown', async e => {
      if (e.key === 'Enter' && inp.value.trim()) {
        const ctxKey = inp.dataset.ctxAdd;
        const prioBtn = inp.closest('.ctx-quick-add')?.querySelector('.ctx-add-prio');
        const isPrio = Boolean(prioBtn && prioBtn.classList.contains('active'));
        const today = storage.lastTreeInfo.today || todayStr();
        const line = setLineContextTag(`- [ ] ${isPrio ? '* ' : ''}${inp.value.trim()}`, ctxKey);
        const r = await appendEntryToFile(`bujo/daily/${today}.md`, [line], {
          secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
          createTemplateFn: () => newDailyTemplate(today)
        });
        if (r.ok) {
          inp.value = '';
          showToast(`오늘 데일리에 @${ctxKey}${isPrio ? ' 중요' : ''} 항목 추가됨`);
          renderContextsCanvas();
        }
      }
    });
  });
}

// ============================================================
// Render: Document Canvas (Markdown + BuJo + Grouping + Media)
// ============================================================
function updateStats() {
  document.getElementById('statChars').textContent = `${currentContent.length}자`;
  const lines = currentContent.split(/\r?\n/);
  let tot = 0, done = 0;
  for (const l of lines) {
    // Exclude canceled (~), migrated (>), and scheduled (<) from completion denominator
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
  if (viewMode === 'contexts') { renderContextsCanvas(); return; }
  const canvas = document.getElementById('canvas');
  updateStats();

  if (rawMode) {
    canvas.innerHTML = `<textarea class="raw-editor" id="rawArea" ${currentReadonly ? 'readonly' : ''} spellcheck="false"></textarea>`;
    const ta = document.getElementById('rawArea');
    ta.value = currentContent;
    ta.addEventListener('input', () => { scheduleSave(ta.value); updateStats(); });
    ta.addEventListener('keydown', async e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        await saveNow(ta.value);
      }
    });
    return;
  }

  const inlineOpts = { currentPath, isGithubMode: IS_GITHUB_MODE };
  const lines = currentContent.split(/\r?\n/);
  const docTitleText = (lines.find(l => l.startsWith('# ')) || '').replace(/^#\s+/, '').trim();
  const today = storage.lastTreeInfo.today || todayStr();
  const defCtx = storage.lastTreeInfo.defaultContext || '';
  const dailyMatch = currentPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
  const monthlyMatch = currentPath.match(/^bujo\/(\d{4}-\d{2})\.md$/i);
  let dailyHabitInserted = false;
  let skipQuickAddForPrevH2 = false;
  let html = '';
  let bIdx = 0;
  const wrapBlk = (inner) => `<div class="blk ${bIdx === focusedBlk ? 'focused' : ''}" data-bidx="${bIdx++}">${inner}</div>`;

  // Contextual top banners (Migration prompt on today's daily / Inbox cleanup on inbox docs)
  if (currentPath === `bujo/daily/${today}.md` && vault && vault.migrationTasks.length > 0) {
    html +=
      `<div class="doc-banner amber">` +
        `<span>이전 데일리 로그에 미완료 항목 <strong>${vault.migrationTasks.length}건</strong>이 남아 있습니다.</span>` +
        `<button type="button" id="btnBannerMigrate">⇄ 이월 리뷰 열기</button>` +
      `</div>`;
  } else if (!currentReadonly && /^bujo\/inbox\/.+\.md$/i.test(currentPath)) {
    const openCnt = storage.metaMap.get(currentPath)?.openCount || 0;
    html +=
      `<div class="doc-banner">` +
        `<span>인박스 노트 · 미처리 항목 <strong>${openCnt}건</strong></span>` +
        `<button type="button" class="danger" id="btnArchiveInbox">🗑 이 인박스 파일 정리(삭제)</button>` +
      `</div>`;
  }

  let i = 0, lastH2Idx = -1, lastH2SecId = 0, h2Seq = 0, prevWasH1 = false;

  const fm = parseFrontmatter(lines);
  if (fm) {
    html += wrapBlk(renderFrontmatterHtml(fm));
    i = fm.endIdx + 1;
  }

  const addQuickAddAt = (insertLineIdx, secId) => {
    if (currentReadonly) return '';
    return wrapBlk(
      `<div class="add-row collapsed" data-insert="${insertLineIdx}" data-add-sec="${secId}">` +
        `<button type="button" class="sym-pick" data-sym="todo" title="기호 변경 (• / * / ○ / –)">•</button>` +
        `<button type="button" class="ctx-add-pick" data-add-ctx="none" title="영역 직접 선택">영역</button>` +
        `<input class="add-input" placeholder="새 항목 또는 URL 입력 후 Enter..." />` +
        `<button type="button" class="add-tool-btn" data-row-link="1" title="스마트 링크/유튜브 추가">🔗</button>` +
        `<button type="button" class="add-tool-btn" data-row-img="1" title="이미지 첨부 (자동 WebP 압축)">🖼️</button>` +
        `<button type="button" class="add-tool-btn" data-row-close="1" title="닫기">×</button>` +
      `</div>`
    );
  };

  const renderBulletItemHtml = (lineIdx, b, { groupedInContext = false } = {}) => {
    const pad = Math.min(b.indent.length * 10, 40);
    const stateCls = b.kind === 'done' ? 'done' : (b.kind === 'canceled' ? 'canceled' : '');
    const isTaskKind = b.kind === 'todo' || b.kind === 'priority' || b.kind === 'done' || b.kind === 'canceled' || b.kind === 'migrated' || b.kind === 'scheduled';
    const ctxTag = isTaskKind ? extractContextTag(b.text) : '';
    const displayRaw = (!currentReadonly && ctxTag) ? stripContextTag(b.text) : b.text;
    const isEmptyBullet = !displayRaw.trim();
    const prioPrefix = (b.kind === 'done' && b.priority) ? `<span class="prio-star" title="중요 항목">*</span>` : '';
    const emptyPlaceholder = !isEmptyBullet
      ? prioPrefix + renderInline(displayRaw, inlineOpts)
      : `<span class="item-empty-ph">탭하여 작성...</span>`;
    const previews = !isEmptyBullet ? buildPreviewListHtml(displayRaw, false) : '';
    const ctxChipHtml = (!currentReadonly && isTaskKind && !isEmptyBullet)
      ? buildContextChipHtml(ctxTag, lineIdx, '', currentPath)
      : '';

    const isPriority = b.kind === 'priority';
    const prioToggleHtml = (!currentReadonly && (b.kind === 'todo' || b.kind === 'priority') && !isEmptyBullet)
      ? `<button type="button" class="prio-toggle-btn${isPriority ? ' active' : ''}" data-prio-line="${lineIdx}" aria-pressed="${isPriority ? 'true' : 'false'}" title="${isPriority ? '중요 표시 해제' : '중요 할 일(*)로 지정'}">${isPriority ? '★ 중요' : '☆ 중요'}</button>`
      : '';
    const microHtml = (!currentReadonly && (b.kind === 'todo' || b.kind === 'priority') && !isEmptyBullet)
      ? `<span class="item-micro"><button type="button" class="micro-btn" data-cancel-line="${lineIdx}" title="의식적 취소 (~)">~ 취소</button></span>`
      : '';
    const editBtnHtml = (!currentReadonly && !isEmptyBullet)
      ? `<button type="button" class="micro-btn item-edit-btn" data-tap-edit-line="${lineIdx}" title="내용 수정">✎ 수정</button>`
      : '';

    let triageHtml = '';
    if (!currentReadonly && currentPath.startsWith('bujo/inbox/') && b.kind !== 'done' && b.kind !== 'canceled' && b.text.trim() && !/^작성일\s*:/.test(b.text.trim())) {
      const dToday = today;
      const dTomorrow = addDaysStr(today, 1);
      const dNextWk = nextMondayStr(today);
      const colOpts = (vault?.collections || []).map(c =>
        `<button type="button" data-move-col="${escapeAttr(c.path)}">${escapeHtml(c.title)}</button>`
      ).join('') || `<div style="padding:4px 8px;font-size:11px;color:var(--bw-syntax)">컬렉션 없음</div>`;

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

    const canDragCtx = !currentReadonly && isTaskKind && !isEmptyBullet;
    const dragAttrs = canDragCtx
      ? ` draggable="true" data-drag-path="${escapeAttr(currentPath)}" data-drag-line="${lineIdx}" data-drag-ctx="${escapeAttr(ctxTag)}"`
      : '';
    const glyphCls = `${b.cls}${canDragCtx ? ' ctx-draggable' : ''}`;
    const glyphTitle = canDragCtx ? '클릭: 완료 전환 · 드래그: 영역 이동' : '클릭해 상태 전환';

    const hasActions = Boolean(!currentReadonly && !isEmptyBullet && (prioToggleHtml || ctxChipHtml || microHtml || editBtnHtml || triageHtml));
    const inlineCtxTagHtml = (!groupedInContext && ctxTag && !isEmptyBullet && !currentReadonly)
      ? `<span class="item-inline-ctx ctx-tone ${CONTEXT_MAP[ctxTag]?.cls || ''}">@${escapeHtml(ctxTag)}</span>`
      : '';
    const moreBtnHtml = hasActions
      ? `<button type="button" class="item-more-btn" data-toggle-item-actions="1" aria-label="항목 작업" title="중요 · 영역 · 취소 · 수정">···</button>`
      : '';
    const actionsRowHtml = hasActions
      ? `<div class="item-actions">${prioToggleHtml}${ctxChipHtml}${microHtml}${editBtnHtml}${triageHtml}</div>`
      : '';

    return wrapBlk(
      `<div class="item${isPriority ? ' is-priority' : ''}${groupedInContext ? ' in-ctx-group' : ''}${isEmptyBullet ? ' is-empty' : ''}" style="margin-left:${pad - 8}px" data-line="${lineIdx}">` +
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

    // Fenced code blocks (```lang ... ```)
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

    if (/^-{3,}$/.test(line.trim())) {
      prevWasH1 = false;
      html += wrapBlk(`<hr class="md-hr" />`);
      i++; continue;
    }

    if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().match(/^\|[\s:\-|]+\|$/)) {
      prevWasH1 = false;
      const headers = line.trim().slice(1, -1).split('|').map(c => c.trim());
      let tbl = `<table class="md-tbl"><thead><tr>${headers.map(h => `<th>${renderInline(h, inlineOpts)}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cols = lines[i].trim().slice(1, -1).split('|').map(c => c.trim());
        tbl += `<tr>${cols.map(c => `<td>${renderInline(c, inlineOpts)}</td>`).join('')}</tr>`;
        i++;
      }
      tbl += `</tbody></table>`;
      html += wrapBlk(tbl);
      continue;
    }

    if (line.startsWith('# ')) {
      prevWasH1 = true;
      html += wrapBlk(`<h1 class="h1"><span class="hash">#</span>${renderInline(line.slice(2), inlineOpts)}</h1>`);
      i++; continue;
    }

    if (line.startsWith('## ')) {
      prevWasH1 = false;
      if (lastH2Idx >= 0 && !skipQuickAddForPrevH2) html += addQuickAddAt(i, lastH2SecId);
      skipQuickAddForPrevH2 = false;
      if (dailyMatch && !dailyHabitInserted) {
        html += buildDailyHabitStripMarkup(dailyMatch[1], today);
        dailyHabitInserted = true;
      }
      lastH2Idx = i;
      const h2Title = line.slice(3).trim();
      const isDoneSection = /^완료$/.test(h2Title);
      const isHabitSection = Boolean(monthlyMatch && /^이달의\s*습관$/.test(h2Title));
      if (isDoneSection) skipQuickAddForPrevH2 = true;
      const curSecId = ++h2Seq;
      lastH2SecId = curSecId;
      const h2AddBtn = (!currentReadonly && !isDoneSection && !isHabitSection)
        ? `<button type="button" class="h2-add-btn" data-open-add-sec="${curSecId}" title="이 섹션에 항목 추가">＋ 추가</button>`
        : '';
      html += wrapBlk(`<div class="h2-row"><h2 class="h2"><span class="hash">##</span>${renderInline(line.slice(3), inlineOpts)}</h2>${h2AddBtn}</div>`);
      i++;

      // Interactive Habit Tracker section for monthly logs ("## 이달의 습관")
      if (monthlyMatch && /^이달의\s*습관$/.test(h2Title)) {
        skipQuickAddForPrevH2 = true;
        const ym = monthlyMatch[1];
        const secStart = i;
        let secEnd = i;
        while (secEnd < lines.length && !/^#{1,2}\s+/.test(lines[secEnd])) secEnd++;
        const habits = parseHabitsFromMonthly(currentContent, ym);
        if (habits.length > 0) {
          if (isNarrowViewport()) {
            const weeks = buildMonthWeeks(ym);
            const curYm = today.slice(0, 7);
            const defDay = ym === curYm ? Number(today.slice(8, 10)) : 1;
            const savedIdx = habitMobileWeekByMonth.has(ym)
              ? habitMobileWeekByMonth.get(ym)
              : getWeekIndexForDay(weeks, defDay);
            html += renderMonthlyHabitsMobileHtml({
              habits,
              ym,
              todayStrVal: today,
              weekIdx: savedIdx,
              readonly: currentReadonly
            });
          } else {
            const scheduledMap = extractScheduledEventDays(currentContent, Number(ym.slice(5, 7)));
            html += renderMonthlyHabitsDesktopHtml({
              habits,
              ym,
              todayStrVal: today,
              scheduledMap,
              readonly: currentReadonly
            });
          }
        } else {
          html +=
            `<div class="doc-banner" id="habitSection">` +
              `<span>아직 등록된 습관이 없습니다. 기본 5개(🙏 QT · 📖 통독 · 💪 운동 · 📚 독서 · ✍️ PM 회고)로 바로 시작할 수 있습니다.</span>` +
              (!currentReadonly
                ? `<div style="display:flex;gap:6px;flex-wrap:wrap">` +
                    `<button type="button" id="btnHabitSeedDefaults">＋ 기본 5개 시작</button>` +
                    `<button type="button" id="btnAddHabit">＋ 직접 추가</button>` +
                  `</div>`
                : '') +
            `</div>`;
        }
        // Preserve any non-habit extra note lines inside the section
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

      // Context grouping for "## 할 일" / "## 이달의 할 일" (now supports indented child items!)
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

        const nonEmpty = todoEntries.filter(e => e.b.text.trim());
        const hasAnyTag = nonEmpty.some(e => e.ctx);

        if (onlyBullets && nonEmpty.length > 0) {
          const presentCounts = {};
          nonEmpty.forEach(e => {
            const k = e.ctx || '미분류';
            presentCounts[k] = (presentCounts[k] || 0) + 1;
          });
          const filterTabs = [
            `<button type="button" class="doc-ftab${docContextFilter === 'all' ? ' active' : ''}" data-doc-ctx-filter="all">전체 ${nonEmpty.length}</button>`
          ];
          for (const k of getOrderedContextKeys(defCtx, true)) {
            if (!presentCounts[k]) continue;
            const def = CONTEXT_MAP[k];
            const toneCls = def ? ` ctx-tone ${def.cls}` : '';
            const lbl = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
            filterTabs.push(`<button type="button" class="doc-ftab${toneCls}${docContextFilter === k ? ' active' : ''}" data-doc-ctx-filter="${k}" data-ctx-drop="${def ? k : ''}">${lbl} ${presentCounts[k]}</button>`);
          }
          const ctxFiltered = docContextFilter === 'all'
            ? todoEntries
            : todoEntries.filter(e => (e.ctx || '미분류') === docContextFilter);
          const totalPrioCnt = nonEmpty.filter(e => e.b.kind === 'priority').length;
          const scopedPrioCnt = ctxFiltered.filter(e => e.b.text.trim() && e.b.kind === 'priority').length;
          if (totalPrioCnt > 0 || docPriorityOnly) {
            filterTabs.push(`<button type="button" class="doc-ftab prio-tab${docPriorityOnly ? ' active' : ''}" data-toggle-doc-prio="1">★ 중요 ${scopedPrioCnt}</button>`);
          }
          const groupToggleHtml = hasAnyTag
            ? `<button type="button" class="doc-group-toggle${docGroupByContext ? ' active' : ''}" data-toggle-doc-group="1">${docGroupByContext ? '영역별 묶기 ✓' : '영역별 묶기'}</button>`
            : '';
          html += wrapBlk(`<div class="doc-filter-bar"><div class="doc-filter-tabs">${filterTabs.join('')}</div>${groupToggleHtml}</div>`);

          const filtered = docPriorityOnly
            ? ctxFiltered.filter(e => e.b.kind === 'priority')
            : ctxFiltered;

          const renderEntryWithChildren = (entry, grouped = false) => {
            let out = renderBulletItemHtml(entry.idx, entry.b, { groupedInContext: grouped });
            for (const ch of entry.children) out += renderBulletItemHtml(ch.idx, ch.b, { groupedInContext: grouped });
            return out;
          };

          if (docGroupByContext && hasAnyTag) {
            let renderedAny = false;
            for (const k of getOrderedContextKeys(defCtx, true)) {
              const rawGrp = filtered.filter(e => e.b.text.trim() && (e.ctx || '미분류') === k);
              if (!rawGrp.length) continue;
              renderedAny = true;
              const grp = sortPriorityFirst(rawGrp, e => e.b.kind === 'priority');
              const grpPrioCnt = grp.filter(e => e.b.kind === 'priority').length;
              const def = CONTEXT_MAP[k];
              const dot = def ? def.dot : 'var(--bw-syntax)';
              const toneCls = def ? ` ctx-tone ${def.cls}` : '';
              const lbl = def ? formatAtLabelHtml(def.key, def.cls) : '미분류';
              const here = defCtx === k ? `<span class="nav-here">여기</span>` : '';
              let grpHtml = wrapBlk(`<div class="ctx-subhead${toneCls}"><span class="nav-ctx-dot" style="background:${dot};margin-right:0"></span><span>${lbl}</span>${here}${grpPrioCnt > 0 ? `<span class="prio-cnt-badge">★ ${grpPrioCnt}</span>` : ''}<span class="cnt">${grp.length}</span></div>`);
              for (const item of grp) grpHtml += renderEntryWithChildren(item, Boolean(item.ctx));
              html += `<div class="ctx-group-zone${toneCls}" data-ctx-drop="${def ? k : ''}">${grpHtml}</div>`;
            }
            if (!renderedAny && docPriorityOnly) {
              html += wrapBlk('<div class="ctx-empty">중요 표시된 할 일이 없습니다. 할 일을 탭해 ☆ 중요로 지정할 수 있습니다.</div>');
            }
          } else {
            const sorted = sortPriorityFirst(filtered, e => e.b.kind === 'priority');
            if (!sorted.length && docPriorityOnly) {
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
      html += wrapBlk(renderCalloutHtml(coMatch[1], coMatch[2] || '', coMatch[3] || '', bodyLines, { readonly: currentReadonly, inlineOpts }));
      continue;
    }

    if (line.trim() === '>') { i++; continue; }
    if (line.startsWith('> ')) {
      prevWasH1 = false;
      const canEdit = !currentReadonly && !line.includes('[목차]');
      html += wrapBlk(`<div class="quote"${canEdit ? ` data-edit-quote="${i}" title="더블클릭해 인라인 수정" style="cursor:text"` : ''}>${renderInline(line.slice(2), inlineOpts)}</div>`);
      i++; continue;
    }

    const b = parseBulletLine(line);
    if (b) { prevWasH1 = false; html += renderBulletItemHtml(i, b); i++; continue; }

    const subCls = prevWasH1 ? ' doc-subtitle' : '';
    prevWasH1 = false;
    html += wrapBlk(`<p class="p${subCls}"${!currentReadonly ? ` data-edit-para="${i}" title="더블클릭해 인라인 수정" style="cursor:text"` : ''}>${renderInline(line, inlineOpts)}</p>${buildPreviewListHtml(line, true)}`);
    i++;
  }

  if (dailyMatch && !dailyHabitInserted) {
    html += buildDailyHabitStripMarkup(dailyMatch[1], today);
  }
  if (lastH2Idx >= 0 && !skipQuickAddForPrevH2) html += addQuickAddAt(lines.length, lastH2SecId);
  canvas.innerHTML = html;

  bindCanvasInteractions(canvas, docTitleText);
  bindHabitInteractions(canvas);
  hydratePreviews();
  hydrateGhAssets();

  if (scrollToHabitsOnOpen && monthlyMatch) {
    scrollToHabitsOnOpen = false;
    requestAnimationFrame(() => {
      document.getElementById('habitSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

function bindCanvasInteractions(canvas, docTitleText) {
  document.getElementById('btnBannerMigrate')?.addEventListener('click', () => openMigrateModal());
  document.getElementById('btnArchiveInbox')?.addEventListener('click', async () => {
    const ok = await openConfirmDialog({
      title: '인박스 파일 정리',
      message: `'${baseName(currentPath)}' 인박스 파일을 삭제(정리)할까요?`,
      okText: '삭제',
      danger: true
    });
    if (!ok) return;
    const res = await storage.deleteInboxFile(currentPath);
    if (res && res.ok) {
      rebuildVaultAndNav();
      showToast('인박스 파일이 정리되었습니다.');
      const next = vault.inbox[0]?.path || vault.daily[0]?.path || vault.core[0]?.path;
      if (next) await openFile(next);
    } else {
      showToast(res?.error || '삭제 실패');
    }
  });

  canvas.querySelectorAll('[data-toggle-doc-group]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      docGroupByContext = !docGroupByContext;
      localStorage.setItem('bw_ctx_group', docGroupByContext ? '1' : '0');
      renderCanvas();
    });
  });
  canvas.querySelectorAll('[data-doc-ctx-filter]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      docContextFilter = btn.dataset.docCtxFilter;
      renderCanvas();
    });
  });
  canvas.querySelectorAll('[data-toggle-doc-prio]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      docPriorityOnly = !docPriorityOnly;
      renderCanvas();
    });
  });

  // Section header "+ 추가" opens quiet inline add row on demand
  canvas.querySelectorAll('[data-open-add-sec]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const secId = btn.dataset.openAddSec;
      const row = canvas.querySelector(`.add-row[data-add-sec="${secId}"]`);
      if (!row) return;
      const willOpen = row.classList.contains('collapsed');
      canvas.querySelectorAll('.add-row:not(.collapsed)').forEach(r => r.classList.add('collapsed'));
      if (willOpen) {
        row.classList.remove('collapsed');
        const inp = row.querySelector('.add-input');
        setTimeout(() => inp?.focus(), 20);
      }
    });
  });

  if (!currentReadonly) {
    bindContextPopovers(canvas, async (_p, lineIdx, newCtx) => {
      await moveTaskToContext({ path: currentPath, lineIndex: lineIdx, fromCtx: '__force__' }, newCtx);
    });
  }

  canvas.querySelectorAll('[data-toggle-callout]').forEach(head => {
    head.addEventListener('click', e => { e.stopPropagation(); head.closest('.callout')?.classList.toggle('collapsed'); });
  });
  canvas.querySelectorAll('.blk').forEach(el => {
    el.addEventListener('click', () => {
      focusedBlk = Number(el.dataset.bidx);
      canvas.querySelectorAll('.blk').forEach(x => x.classList.remove('focused'));
      el.classList.add('focused');
    });
  });
  canvas.querySelectorAll('[data-lightbox-src]').forEach(img => {
    img.addEventListener('click', e => { e.stopPropagation(); openLightbox(img.dataset.lightboxSrc, img.dataset.lightboxAlt || ''); });
  });
  canvas.querySelectorAll('.md-img-link, .md-link').forEach(a => a.addEventListener('click', e => e.stopPropagation()));
  canvas.querySelectorAll('[data-nav-rel]').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      openFile(resolveRelativePath(currentPath, a.dataset.navRel));
    });
  });

  // Inbox triage (Daily + Collection)
  canvas.querySelectorAll('.triage-wrap').forEach(wrap => {
    const lineIdx = Number(wrap.dataset.moveLine);
    wrap.addEventListener('click', e => e.stopPropagation());
    wrap.addEventListener('dblclick', e => e.stopPropagation());
    wrap.querySelectorAll('[data-move-date]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); moveInboxItemToDaily(currentPath, lineIdx, btn.dataset.moveDate); });
    });
    const pickBtn = wrap.querySelector('[data-open-picker]');
    const colBtn = wrap.querySelector('[data-open-col]');
    const dateInp = wrap.querySelector('.date-pop input[type="date"]');
    const goBtn = wrap.querySelector('.date-pop .go-btn');
    pickBtn?.addEventListener('click', e => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains('picker-open');
      canvas.querySelectorAll('.triage-wrap.picker-open, .triage-wrap.col-open').forEach(w => w.classList.remove('picker-open', 'col-open'));
      if (willOpen) {
        wrap.classList.add('picker-open');
        clampPopover(wrap.querySelector('.date-pop'));
        dateInp?.focus();
      }
    });
    goBtn?.addEventListener('click', e => {
      e.stopPropagation(); wrap.classList.remove('picker-open');
      if (dateInp?.value) moveInboxItemToDaily(currentPath, lineIdx, dateInp.value);
    });
    colBtn?.addEventListener('click', e => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains('col-open');
      canvas.querySelectorAll('.triage-wrap.picker-open, .triage-wrap.col-open').forEach(w => w.classList.remove('picker-open', 'col-open'));
      if (willOpen) {
        wrap.classList.add('col-open');
        clampPopover(wrap.querySelector('.col-pop'));
      }
    });
    wrap.querySelectorAll('[data-move-col]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation(); wrap.classList.remove('col-open');
        moveInboxItemToCollection(currentPath, lineIdx, btn.dataset.moveCol);
      });
    });
  });

  if (currentReadonly) return;

  bindContextDragHandles(canvas);
  bindContextDropZones(canvas);

  // Toggle status
  canvas.querySelectorAll('[data-toggle-line]').forEach(el => {
    el.addEventListener('click', async e => {
      e.stopPropagation();
      if (Date.now() - lastDragEndedAt < 250) return;
      const idx = Number(el.dataset.toggleLine);
      const lines = currentContent.split(/\r?\n/);
      const origLine = lines[idx] || '';
      const next = setBulletStatusAndMove(lines, idx);
      if (next) {
        const r = await saveNow(next.join('\n'), 'bujo: toggle status');
        renderCanvas();
        if (r?.ok) await maybeScheduleRecurringTask(currentPath, origLine, next);
      }
    });
  });

  // Toggle priority (*)
  canvas.querySelectorAll('[data-prio-line]').forEach(btn => {
    btn.addEventListener('dblclick', e => e.stopPropagation());
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const idx = Number(btn.dataset.prioLine);
      await withFileLock(currentPath, async () => {
        const arr = currentContent.split(/\r?\n/);
        const nextLine = togglePriorityLine(arr[idx]);
        if (!nextLine) return;
        const becamePrio = parseBulletLine(nextLine)?.kind === 'priority';
        arr[idx] = nextLine;
        const r = await saveNow(arr.join('\n'), 'bujo: toggle priority');
        if (r?.ok) {
          renderCanvas();
          showToast(becamePrio ? '중요 할 일(*)로 표시했습니다.' : '중요 표시를 해제했습니다.');
        }
      });
    });
  });

  // Cancel (~) action
  canvas.querySelectorAll('[data-cancel-line]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const idx = Number(btn.dataset.cancelLine);
      const next = setBulletStatusAndMove(currentContent.split(/\r?\n/), idx, 'canceled');
      if (next) { await saveNow(next.join('\n'), 'bujo: cancel task'); renderCanvas(); showToast('항목을 취소(~) 처리했습니다.'); }
    });
  });

  // Inline edits (bullet / paragraph / quote — skip no-op saves)
  const startBulletInlineEdit = (el) => {
    if (!el || !el.isConnected) return;
    const idx = Number(el.dataset.editLine);
    const arr = currentContent.split(/\r?\n/);
    const b = parseBulletLine(arr[idx]);
    if (!b) return;
    el.closest('.item')?.classList.remove('actions-open');
    const inp = document.createElement('input');
    inp.className = 'inline-edit';
    inp.value = b.text;
    el.replaceWith(inp);
    inp.focus(); inp.select();
    let saved = false;
    const commit = async () => {
      if (saved) return; saved = true;
      const nextLine = formatBulletLine(b, { text: inp.value });
      if (nextLine === arr[idx]) { renderCanvas(); return; }
      arr[idx] = nextLine;
      await saveNow(arr.join('\n'));
      renderCanvas();
    };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') commit(); if (ev.key === 'Escape') { saved = true; renderCanvas(); } });
    inp.addEventListener('blur', commit);
  };

  canvas.querySelectorAll('[data-edit-line]').forEach(el => {
    const item = el.closest('.item');
    el.addEventListener('click', e => {
      if (e.target.closest('a, button, img, input')) return;
      if (item && item.classList.contains('is-empty')) {
        e.stopPropagation();
        startBulletInlineEdit(el);
        return;
      }
      if (!item || !item.querySelector('.item-actions')) return;
      e.stopPropagation();
      const wasOpen = item.classList.contains('actions-open');
      canvas.querySelectorAll('.item.actions-open').forEach(o => o.classList.remove('actions-open'));
      if (!wasOpen) item.classList.add('actions-open');
    });
    el.addEventListener('dblclick', e => {
      e.stopPropagation();
      startBulletInlineEdit(el);
    });
  });

  canvas.querySelectorAll('[data-toggle-item-actions]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const item = btn.closest('.item');
      if (!item) return;
      const wasOpen = item.classList.contains('actions-open');
      canvas.querySelectorAll('.item.actions-open').forEach(o => o.classList.remove('actions-open'));
      if (!wasOpen) item.classList.add('actions-open');
    });
  });

  canvas.querySelectorAll('[data-tap-edit-line]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const item = btn.closest('.item');
      const textEl = item?.querySelector('[data-edit-line]');
      if (textEl) startBulletInlineEdit(textEl);
    });
  });

  canvas.querySelectorAll('[data-edit-para]').forEach(el => {
    const startEdit = e => {
      e.stopPropagation();
      const idx = Number(el.dataset.editPara);
      const arr = currentContent.split(/\r?\n/);
      const ta = document.createElement('textarea');
      ta.className = 'inline-edit'; ta.rows = 2; ta.style.width = '100%'; ta.value = arr[idx];
      el.replaceWith(ta); ta.focus(); ta.select();
      let saved = false;
      const commit = async () => {
        if (saved) return; saved = true;
        const nextLine = ta.value.replace(/\r?\n/g, ' ');
        if (nextLine === arr[idx]) { renderCanvas(); return; }
        arr[idx] = nextLine;
        await saveNow(arr.join('\n'));
        renderCanvas();
      };
      ta.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); } if (ev.key === 'Escape') { saved = true; renderCanvas(); } });
      ta.addEventListener('blur', commit);
    };
    el.addEventListener('dblclick', startEdit);
    bindDoubleTap(el, startEdit);
  });

  canvas.querySelectorAll('[data-edit-quote]').forEach(el => {
    const startEdit = e => {
      e.stopPropagation();
      const idx = Number(el.dataset.editQuote);
      const arr = currentContent.split(/\r?\n/);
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
        arr[idx] = nextLine;
        await saveNow(arr.join('\n'));
        renderCanvas();
      };
      ta.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); } if (ev.key === 'Escape') { saved = true; renderCanvas(); } });
      ta.addEventListener('blur', commit);
    };
    el.addEventListener('dblclick', startEdit);
    bindDoubleTap(el, startEdit);
  });

  // Quick Add rows (on-demand via section "+ 추가", manual context selection)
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

  canvas.querySelectorAll('.add-row').forEach(row => {
    let sIdx = 0, cIdx = 0;
    const btn = row.querySelector('.sym-pick');
    const ctxBtn = row.querySelector('.ctx-add-pick');
    const inp = row.querySelector('.add-input');
    const linkBtn = row.querySelector('[data-row-link]');
    const imgBtn = row.querySelector('[data-row-img]');
    const closeBtn = row.querySelector('[data-row-close]');

    const insertAtRow = async (rawLine) => {
      let insertAt = Number(row.dataset.insert);
      const arr = currentContent.split(/\r?\n/);
      while (insertAt > 0 && arr[insertAt - 1].trim() === '') insertAt--;
      arr.splice(insertAt, 0, rawLine);
      await saveNow(arr.join('\n'));
      renderCanvas();
    };

    closeBtn?.addEventListener('click', e => {
      e.stopPropagation();
      row.classList.add('collapsed');
    });

    btn.addEventListener('click', e => {
      e.stopPropagation();
      sIdx = (sIdx + 1) % syms.length;
      btn.textContent = syms[sIdx].glyph;
      btn.classList.toggle('is-priority', syms[sIdx].key === 'priority');
      if (ctxBtn) ctxBtn.style.display = (syms[sIdx].key === 'todo' || syms[sIdx].key === 'priority') ? '' : 'none';
    });

    ctxBtn?.addEventListener('click', e => {
      e.stopPropagation();
      cIdx = (cIdx + 1) % addCtxModes.length;
      const m = addCtxModes[cIdx];
      const def = CONTEXT_MAP[m.key];
      ctxBtn.className = 'ctx-add-pick' + (def ? ` ctx-tone ${def.cls}` : '');
      ctxBtn.innerHTML = def ? `<span class="at-sigil">@</span>${escapeHtml(def.key)}` : escapeHtml(m.label);
    });

    linkBtn?.addEventListener('click', async e => {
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
      inp.focus();
      showToast(`제목 변환됨: ${resolved.title.slice(0, 36)}`);
    });

    imgBtn?.addEventListener('click', e => {
      e.stopPropagation();
      triggerFilePicker(async files => {
        try {
          showToast('이미지 압축·업로드 중...');
          const res = await uploadAndFormatImage(files[0], currentPath, inp.value.trim());
          await insertAtRow(`- \`–\` ${res.markdown}`);
          showToast(`이미지 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()} · EXIF 제거)`);
        } catch (err) {
          showToast(err.message || '이미지 첨부 실패');
        }
      });
    });

    inp.addEventListener('keydown', async e => {
      if (e.key === 'Escape') {
        row.classList.add('collapsed');
        return;
      }
      if (e.key === 'Enter' && inp.value.trim()) {
        let entry = inp.value.trim();
        const sym = syms[sIdx];
        // Auto-resolve bare YouTube/webpage URL into clean [title](url) when entered alone!
        if (isSingleHttpUrl(entry)) {
          showToast('링크 제목 자동 변환 중...');
          const resolved = await resolveSmartLink(entry, storage);
          entry = resolved.markdown;
        }
        if ((sym.key === 'todo' || sym.key === 'priority') && !extractContextTag(entry)) {
          const mode = addCtxModes[cIdx].key;
          if (mode && mode !== 'none') entry = `${entry} @${mode}`;
        }
        await insertAtRow(sym.md + entry);
      }
    });
  });
}

// ============================================================
// Global Clipboard Image Paste & Drag-Drop onto Canvas
// ============================================================
document.addEventListener('paste', async e => {
  const items = Array.from(e.clipboardData?.items || []);
  const imgItem = items.find(it => it.type && it.type.startsWith('image/'));
  if (!imgItem) return;
  const file = imgItem.getAsFile();
  if (!file) return;

  // If Quick Compose modal is open, attach there!
  if (document.getElementById('composeModal').classList.contains('open')) {
    e.preventDefault();
    await addComposeAttachment(file, composeTab);
    return;
  }

  if (viewMode !== 'file' || currentReadonly || !currentPath) return;
  e.preventDefault();
  try {
    showToast('클립보드 이미지 압축·업로드 중...');
    const res = await uploadAndFormatImage(file, currentPath, '');
    if (rawMode) {
      const ta = document.getElementById('rawArea');
      if (ta) {
        const start = ta.selectionStart ?? ta.value.length;
        const next = ta.value.slice(0, start) + res.markdown + ta.value.slice(ta.selectionEnd ?? start);
        ta.value = next;
        await saveNow(next);
      }
    } else {
      const arr = currentContent.split(/\r?\n/);
      insertBlockIntoSection(arr, /^메모(?:\s*·\s*회고)?$|^항목$/, [`- \`–\` ${res.markdown}`], '## 메모 · 회고');
      await saveNow(arr.join('\n'), 'bujo: paste image');
      renderCanvas();
    }
    showToast(`스크린샷 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()} · EXIF 제거)`);
  } catch (err) {
    showToast(err.message || '이미지 첨부 실패');
  }
});

const canvasWrap = document.getElementById('canvasWrap');
let fileDragDepth = 0;
canvasWrap.addEventListener('dragenter', e => {
  if (!e.dataTransfer?.types?.includes('Files') || viewMode !== 'file' || currentReadonly) return;
  fileDragDepth++;
  canvasWrap.classList.add('file-drop-active');
});
canvasWrap.addEventListener('dragover', e => {
  if (!e.dataTransfer?.types?.includes('Files') || viewMode !== 'file' || currentReadonly) return;
  e.preventDefault();
});
canvasWrap.addEventListener('dragleave', () => {
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0) canvasWrap.classList.remove('file-drop-active');
});
canvasWrap.addEventListener('drop', async e => {
  if (!e.dataTransfer?.files?.length || viewMode !== 'file' || currentReadonly) return;
  const imgFile = Array.from(e.dataTransfer.files).find(f => f.type.startsWith('image/'));
  fileDragDepth = 0;
  canvasWrap.classList.remove('file-drop-active');
  if (!imgFile) return;
  e.preventDefault();
  try {
    showToast('드롭된 이미지 압축·업로드 중...');
    const res = await uploadAndFormatImage(imgFile, currentPath, '');
    const arr = currentContent.split(/\r?\n/);
    insertBlockIntoSection(arr, /^메모(?:\s*·\s*회고)?$|^항목$/, [`- \`–\` ${res.markdown}`], '## 메모 · 회고');
    await saveNow(arr.join('\n'), 'bujo: drop image');
    renderCanvas();
    showToast(`이미지 첨부 완료 (${res.kb}KB ${res.ext.toUpperCase()})`);
  } catch (err) {
    showToast(err.message || '이미지 업로드 실패');
  }
});

// ============================================================
// Global Search Modal (Mobile 1-tap 🔍 + Desktop Ctrl+K)
// ============================================================
const CAT_LABELS = { daily: '데일리', qt: 'QT', collections: '컬렉션', inbox: '인박스', weekly: '주간', core: '핵심' };

function openSearchModal() {
  const modal = document.getElementById('searchModal');
  modal.classList.add('open');
  const inp = document.getElementById('searchInput');
  inp.value = '';
  renderSearchResults();
  setTimeout(() => inp.focus(), 40);
}

function closeSearchModal() {
  document.getElementById('searchModal').classList.remove('open');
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

document.getElementById('btnSearch').addEventListener('click', openSearchModal);
document.getElementById('btnCloseSearch').addEventListener('click', closeSearchModal);
document.getElementById('searchModal').addEventListener('click', e => { if (e.target.id === 'searchModal') closeSearchModal(); });
document.getElementById('searchInput').addEventListener('input', renderSearchResults);
document.getElementById('searchInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const first = document.querySelector('#searchResults .search-item');
    if (first) { closeSearchModal(); openFile(first.dataset.searchOpen); }
  }
});
document.getElementById('searchChips').addEventListener('click', e => {
  const btn = e.target.closest('[data-search-cat]');
  if (!btn) return;
  searchCategory = btn.dataset.searchCat;
  document.querySelectorAll('#searchChips [data-search-cat]').forEach(b => b.classList.toggle('active', b === btn));
  renderSearchResults();
});
document.getElementById('searchResults').addEventListener('click', e => {
  const btn = e.target.closest('[data-search-open]');
  if (!btn) return;
  closeSearchModal();
  closeMobileDrawer();
  openFile(btn.dataset.searchOpen);
});

// ============================================================
// Migration Review Modal (Mindful BuJo Migration)
// ============================================================
function openMigrateModal() {
  renderMigrateModal();
  document.getElementById('migrateModal').classList.add('open');
}

function closeMigrateModal() {
  document.getElementById('migrateModal').classList.remove('open');
}

function renderMigrateModal() {
  const body = document.getElementById('migrateBody');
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

document.getElementById('migrateBody').addEventListener('click', async e => {
  const btn = e.target.closest('[data-mig-act]');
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
      const block = extractBulletBlock(srcArr, task.lineIndex);
      block[0] = `- [ ] ${task.priority ? '* ' : ''}${task.text}`;
      const addRes = await appendEntryToFile(`bujo/daily/${today}.md`, block, {
        secRegex: /^할\s*일$/, fallbackHeading: '## 할 일',
        createTemplateFn: () => newDailyTemplate(today)
      });
      if (!addRes || !addRes.ok) return;
      const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'migrated');
      if (nextSrc) {
        const srcRes = await persistFile(task.path, nextSrc.join('\n'), { commitMsg: `bujo: migrate task to ${today}` });
        if (!srcRes || !srcRes.ok) {
          showToast(`오늘(${today})에는 추가됐으나 원본 표시(>) 저장에 실패했습니다.`);
          return;
        }
      }
      showToast(`오늘(${today})로 이월되었습니다.`);
    } else if (act === 'monthly') {
      const block = extractBulletBlock(srcArr, task.lineIndex);
      block[0] = `- [ ] ${task.priority ? '* ' : ''}${task.text}`;
      const futureContent = storage.filesMap.get('bujo/future.md') || '';
      const addRes = await appendEntryToFile(`bujo/${ym}.md`, block, {
        secRegex: /^이달의\s*할\s*일$/, fallbackHeading: '## 이달의 할 일',
        createTemplateFn: () => newMonthlyTemplate(ym, futureContent, findLatestMonthlyContent(ym))
      });
      if (!addRes || !addRes.ok) return;
      const nextSrc = setBulletStatusAndMove(srcArr, task.lineIndex, 'scheduled');
      if (nextSrc) {
        const srcRes = await persistFile(task.path, nextSrc.join('\n'), { commitMsg: `bujo: schedule task to ${ym}` });
        if (!srcRes || !srcRes.ok) {
          showToast(`${ym} 월간 로그에는 추가됐으나 원본 표시(<) 저장에 실패했습니다.`);
          return;
        }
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
  if (viewMode === 'file') renderCanvas();
  else renderContextsCanvas();
});

document.getElementById('btnMigrate').addEventListener('click', openMigrateModal);
document.getElementById('btnCloseMigrate').addEventListener('click', closeMigrateModal);
document.getElementById('migrateModal').addEventListener('click', e => { if (e.target.id === 'migrateModal') closeMigrateModal(); });

// ============================================================
// 1-tap Unified Quick Compose / New Note Sheet (+)
// ============================================================
function getFileH2Sections(relPath) {
  const content = storage.filesMap.get(relPath) || (relPath.startsWith('bujo/daily/') ? newDailyTemplate(baseName(relPath)) : '');
  const headings = [];
  for (const ln of String(content).split(/\r?\n/)) {
    const m = ln.match(/^##\s+(.+)$/);
    if (m) headings.push(m[1].trim());
  }
  const usable = headings.filter(h => !/^완료$/.test(h));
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
  sel.innerHTML = sections.map(s => `<option value="${escapeAttr(s)}">## ${escapeHtml(s)}</option>`).join('');

  // Smart default section selection matching symbol & content
  let pick = '';
  if (preferYoutube) pick = sections.find(s => /유튜브|영상|클립/.test(s)) || '';
  if (!pick) {
    if (qSym === 'event') pick = sections.find(s => /일정/.test(s)) || '';
    else if (qSym === 'note') pick = sections.find(s => /메모|회고|유튜브|만족|코디/.test(s)) || '';
    else pick = sections.find(s => /할\s*일|체크리스트|읽고\s*싶은|사고\s*싶은|항목/.test(s)) || '';
  }
  sel.value = pick || sections[0];
}

async function maybeScheduleRecurringTask(sourcePath, originalLine, updatedLines) {
  const before = parseBulletLine(originalLine);
  if (!before || (before.kind !== 'todo' && before.kind !== 'priority')) return;
  const freq = parseRepeatTag(before.text);
  if (!freq) return;
  const expectedDone = formatBulletLine(before, { kind: 'done', priority: before.kind === 'priority' });
  if (!updatedLines.some(l => l === expectedDone)) return;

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
  if (existing.split(/\r?\n/).some(l => l.trim() === cleanLine)) return;

  const res = await appendEntryToFile(nextPath, [cleanLine], {
    secRegex: /^할\s*일$|^항목$/,
    fallbackHeading: '## 할 일',
    createTemplateFn: () => newDailyTemplate(nextDate)
  });
  if (res?.ok) showToast(`🔁 다음 반복(${nextDate})에 자동 추가됨`);
}

function toggleComposeTray(name = '') {
  activeComposeTray = activeComposeTray === name ? '' : name;
  document.querySelectorAll('#composeQuickPane [data-tray-panel]').forEach(p => {
    p.classList.toggle('open', p.dataset.trayPanel === activeComposeTray);
  });
  document.querySelectorAll('#qSummaryBar [data-q-tray]').forEach(c => {
    c.classList.toggle('active', c.dataset.qTray === activeComposeTray);
  });
}

function syncComposeSummaryChips() {
  const isDaily = document.getElementById('qTargetSelect').value === '__daily__';
  const isTask = qSym === 'todo' || qSym === 'priority';

  // Date chip
  const dateChip = document.getElementById('qChipDate');
  if (dateChip) {
    dateChip.style.display = isDaily ? '' : 'none';
    if (isDaily) {
      const today = storage.lastTreeInfo.today || todayStr();
      const val = document.getElementById('qDateInput').value || today;
      const wk = formatWeekdayKo(val);
      let label = `${Number(val.slice(5, 7))}/${Number(val.slice(8, 10))} ${wk}`;
      if (val === today) label = `오늘 ${wk}`;
      else if (val === addDaysStr(today, 1)) label = `내일 ${wk}`;
      dateChip.textContent = label;
      dateChip.classList.add('set');
    } else if (activeComposeTray === 'date') {
      toggleComposeTray('');
    }
  }

  // Context chip (explicit manual selection only!)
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

  // Type chip
  const typeChip = document.getElementById('qChipType');
  if (typeChip) {
    const typeLabels = { todo: '• 할 일', priority: '* 중요', event: '○ 일정', note: '– 메모' };
    typeChip.textContent = typeLabels[qSym] || '• 할 일';
    typeChip.classList.toggle('is-prio', qSym === 'priority');
  }

  // Repeat chip
  const repChip = document.getElementById('qChipRepeat');
  if (repChip) {
    repChip.style.display = isTask ? '' : 'none';
    repChip.textContent = qRepeat ? `↻ ${qRepeat}` : '↻ 반복';
    repChip.classList.toggle('set', Boolean(qRepeat));
    if (!isTask && activeComposeTray === 'repeat') toggleComposeTray('');
  }

  // Destination summary in quiet footer
  const destSum = document.getElementById('qDestSummary');
  if (destSum) {
    const sel = document.getElementById('qTargetSelect');
    const secSel = document.getElementById('qSectionSelect');
    const secTxt = secSel && secSel.value ? ` · ## ${secSel.value}` : '';
    if (isDaily) {
      const today = storage.lastTreeInfo.today || todayStr();
      const val = document.getElementById('qDateInput').value || today;
      destSum.textContent = `저장: ${val === today ? '오늘 데일리' : val}${secTxt}`;
    } else {
      const optLabel = sel.selectedOptions[0]?.textContent || '문서';
      destSum.textContent = `저장: ${optLabel}${secTxt}`;
    }
  }
}

function syncComposeCtxVisibility() {
  syncComposeSummaryChips();
}

function updateQuickDateSuggestion() {
  const box = document.getElementById('qDateSuggest');
  if (!box) return;
  const today = storage.lastTreeInfo.today || todayStr();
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

function formatWeekdayKo(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const names = ['일', '월', '화', '수', '목', '금', '토'];
  return `(${names[new Date(y, m - 1, d).getDay()]})`;
}

function getEffectiveQuickTargetPath() {
  const selVal = document.getElementById('qTargetSelect').value;
  if (selVal === '__daily__') {
    const today = storage.lastTreeInfo.today || todayStr();
    const dateVal = document.getElementById('qDateInput').value || today;
    return `bujo/daily/${dateVal}.md`;
  }
  return selVal;
}

function syncQuickDailyDateUI() {
  const isDaily = document.getElementById('qTargetSelect').value === '__daily__';
  if (isDaily) {
    const today = storage.lastTreeInfo.today || todayStr();
    const dateInput = document.getElementById('qDateInput');
    const val = dateInput.value || today;
    document.getElementById('qDateWeekday').textContent = formatWeekdayKo(val);
    document.querySelectorAll('#qDateChips [data-q-day-offset], #qDateChips [data-q-month-offset]').forEach(btn => {
      const expected = btn.dataset.qDayOffset !== undefined
        ? addDaysStr(today, Number(btn.dataset.qDayOffset))
        : addMonthsStr(today, Number(btn.dataset.qMonthOffset));
      btn.classList.toggle('active', val === expected);
    });
  }
  syncComposeSummaryChips();
}

function populateComposeTargets(preferredPath = '') {
  const sel = document.getElementById('qTargetSelect');
  const today = storage.lastTreeInfo.today || todayStr();
  const opts = [
    `<option value="__daily__">데일리 로그 (날짜 지정)</option>`
  ];
  if (vault) {
    for (const ib of vault.inbox) {
      opts.push(`<option value="${escapeAttr(ib.path)}">인박스 · ${escapeHtml(ib.title)}</option>`);
    }
    for (const col of vault.collections) {
      opts.push(`<option value="${escapeAttr(col.path)}">컬렉션 · ${escapeHtml(col.title)}</option>`);
    }
    for (const mo of vault.monthly.slice(0, 2)) {
      opts.push(`<option value="${escapeAttr(mo.path)}">월간 · ${escapeHtml(mo.title)}</option>`);
    }
  }
  sel.innerHTML = opts.join('');
  const dailyMatch = preferredPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/);
  if (dailyMatch) {
    sel.value = '__daily__';
    document.getElementById('qDateInput').value = dailyMatch[1];
  } else {
    document.getElementById('qDateInput').value = today;
    if (preferredPath && Array.from(sel.options).some(o => o.value === preferredPath)) {
      sel.value = preferredPath;
    }
  }
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncQuickDailyDateUI();
}

function setComposeTab(tab) {
  composeTab = tab;
  document.querySelectorAll('[data-compose-tab]').forEach(b => b.classList.toggle('active', b.dataset.composeTab === tab));
  document.getElementById('composeQuickPane').style.display = tab === 'quick' ? '' : 'none';
  document.getElementById('composeNotePane').style.display = tab === 'note' ? '' : 'none';
  const submitBtn = document.getElementById('btnComposeSubmit');
  if (submitBtn && !submitBtn.disabled) {
    submitBtn.textContent = tab === 'note' ? '만들기' : '저장';
  }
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

function openComposeModal({ tab = 'quick', noteType = 'inbox', prefillText = '', preferredTarget = '' } = {}) {
  qAttachments = [];
  nAttachments = [];
  qRepeat = '';
  qCtx = 'none';
  activeComposeTray = '';
  document.querySelectorAll('#composeQuickPane [data-tray-panel]').forEach(p => p.classList.remove('open'));
  document.querySelectorAll('#qSummaryBar [data-q-tray]').forEach(c => c.classList.remove('active'));
  document.querySelectorAll('#qCtxChips [data-q-ctx]').forEach(b => b.classList.toggle('active', b.dataset.qCtx === 'none'));
  document.querySelectorAll('#qRepeatChips [data-q-repeat]').forEach(b => b.classList.toggle('active', b.dataset.qRepeat === ''));
  renderComposeAttachments('quick');
  renderComposeAttachments('note');
  document.getElementById('qAttachStatus').textContent = '';
  document.getElementById('nAttachStatus').textContent = '';
  document.getElementById('qContentInput').value = prefillText;
  document.getElementById('nTitleInput').value = '';
  document.getElementById('nBodyInput').value = '';
  document.getElementById('nTypeSelect').value = noteType;
  document.getElementById('nDateInput').value = storage.lastTreeInfo.today || todayStr();
  updateNoteTypeFields();
  populateComposeTargets(preferredTarget || (viewMode === 'file' ? currentPath : ''));
  updateQuickDateSuggestion();
  setComposeTab(tab);
  document.getElementById('composeModal').classList.add('open');
  setTimeout(() => {
    (tab === 'quick' ? document.getElementById('qContentInput') : document.getElementById('nTitleInput')).focus();
  }, 40);
}

function closeComposeModal() {
  document.getElementById('composeModal').classList.remove('open');
}

function updateNoteTypeFields() {
  const t = document.getElementById('nTypeSelect').value;
  document.getElementById('nTitleField').style.display = (t === 'inbox' || t === 'collection') ? '' : 'none';
  document.getElementById('nDateField').style.display = (t === 'daily' || t === 'monthly') ? '' : 'none';
  document.getElementById('nDateLabel').textContent = t === 'monthly' ? '대상 월 (해당 월의 아무 날짜 선택)' : '날짜';
  document.querySelectorAll('#nTypeChips [data-n-type]').forEach(b => {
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

document.getElementById('btnCompose').addEventListener('click', () => openComposeModal({ tab: 'quick' }));
document.getElementById('btnNewInbox').addEventListener('click', () => { closeMobileDrawer(); openComposeModal({ tab: 'note', noteType: 'inbox' }); });
document.getElementById('btnNewCol').addEventListener('click', () => { closeMobileDrawer(); openComposeModal({ tab: 'note', noteType: 'collection' }); });
document.getElementById('btnCloseCompose').addEventListener('click', closeComposeModal);
document.getElementById('composeModal').addEventListener('click', e => { if (e.target.id === 'composeModal') closeComposeModal(); });
document.querySelectorAll('[data-compose-tab]').forEach(b => b.addEventListener('click', () => setComposeTab(b.dataset.composeTab)));
document.getElementById('nTypeSelect').addEventListener('change', updateNoteTypeFields);
document.getElementById('nTypeChips')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-n-type]');
  if (!btn) return;
  document.getElementById('nTypeSelect').value = btn.dataset.nType;
  updateNoteTypeFields();
});

// Summary chip bar & destination footer toggle trays cleanly
document.getElementById('composeQuickPane')?.addEventListener('click', e => {
  const trayBtn = e.target.closest('[data-q-tray]');
  if (trayBtn) {
    e.stopPropagation();
    toggleComposeTray(trayBtn.dataset.qTray);
  }
});

document.getElementById('qTargetSelect').addEventListener('change', () => {
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncQuickDailyDateUI();
  updateQuickDateSuggestion();
});
document.getElementById('qSectionSelect').addEventListener('change', syncComposeSummaryChips);
document.getElementById('qDateChips')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-q-day-offset], [data-q-month-offset]');
  if (!btn) return;
  const today = storage.lastTreeInfo.today || todayStr();
  const nextDate = btn.dataset.qDayOffset !== undefined
    ? addDaysStr(today, Number(btn.dataset.qDayOffset))
    : addMonthsStr(today, Number(btn.dataset.qMonthOffset));
  document.getElementById('qDateInput').value = nextDate;
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncQuickDailyDateUI();
  updateQuickDateSuggestion();
  toggleComposeTray('');
});
document.getElementById('qDateInput')?.addEventListener('change', () => {
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncQuickDailyDateUI();
  updateQuickDateSuggestion();
});

document.getElementById('qContentInput')?.addEventListener('input', updateQuickDateSuggestion);
document.getElementById('qDateSuggest')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-apply-suggest-date]');
  if (!btn) return;
  document.getElementById('qTargetSelect').value = '__daily__';
  document.getElementById('qDateInput').value = btn.dataset.applySuggestDate;
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncQuickDailyDateUI();
  updateQuickDateSuggestion();
});

document.getElementById('qMetaChips').addEventListener('click', e => {
  const btn = e.target.closest('[data-q-sym]');
  if (!btn) return;
  qSym = btn.dataset.qSym;
  document.querySelectorAll('#qMetaChips [data-q-sym]').forEach(b => b.classList.toggle('active', b === btn));
  populateComposeSections(getEffectiveQuickTargetPath(), Boolean(extractYoutubeId(document.getElementById('qContentInput').value)));
  syncComposeCtxVisibility();
  toggleComposeTray('');
});
document.getElementById('qCtxChips').addEventListener('click', e => {
  const btn = e.target.closest('[data-q-ctx]');
  if (!btn) return;
  qCtx = btn.dataset.qCtx;
  document.querySelectorAll('#qCtxChips [data-q-ctx]').forEach(b => b.classList.toggle('active', b === btn));
  syncComposeSummaryChips();
  toggleComposeTray('');
});
document.getElementById('qRepeatChips')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-q-repeat]');
  if (!btn) return;
  qRepeat = btn.dataset.qRepeat;
  document.querySelectorAll('#qRepeatChips [data-q-repeat]').forEach(b => b.classList.toggle('active', b === btn));
  syncComposeSummaryChips();
  toggleComposeTray('');
});

document.getElementById('btnQAttachImg').addEventListener('click', () => triggerFilePicker(files => addComposeAttachment(files[0], 'quick')));
document.getElementById('btnNAttachImg').addEventListener('click', () => triggerFilePicker(files => addComposeAttachment(files[0], 'note')));

document.getElementById('composeModal').addEventListener('click', e => {
  const rm = e.target.closest('[data-rm-att]');
  if (!rm) return;
  const [tab, idxStr] = rm.dataset.rmAtt.split(':');
  const idx = Number(idxStr);
  if (tab === 'quick') qAttachments.splice(idx, 1);
  else nAttachments.splice(idx, 1);
  renderComposeAttachments(tab);
});

async function handleSmartLinkButton(textareaId, statusId) {
  const ta = document.getElementById(textareaId);
  const st = document.getElementById(statusId);
  // Find first bare URL that is NOT already wrapped inside markdown [title](url)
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
  // Suggest watch-list if YouTube URL in quick tab!
  if (textareaId === 'qContentInput' && res.type === 'youtube') {
    const sel = document.getElementById('qTargetSelect');
    if (Array.from(sel.options).some(o => o.value === 'bujo/collections/watch-list.md')) {
      showToast('유튜브 영상 감지 — 보고 싶은 영상 컬렉션에 저장할까요?', '선택', () => {
        sel.value = 'bujo/collections/watch-list.md';
        qSym = 'note';
        document.querySelectorAll('#qMetaChips [data-q-sym]').forEach(b => b.classList.toggle('active', b.dataset.qSym === 'note'));
        syncComposeCtxVisibility();
        populateComposeSections(sel.value, true);
      });
    }
  }
}

document.getElementById('btnQSmartLink').addEventListener('click', () => handleSmartLinkButton('qContentInput', 'qAttachStatus'));
document.getElementById('btnNSmartLink').addEventListener('click', () => handleSmartLinkButton('nBodyInput', 'nAttachStatus'));

document.getElementById('btnComposeSubmit').addEventListener('click', async () => {
  const btn = document.getElementById('btnComposeSubmit');
  btn.disabled = true;
  btn.textContent = '저장 중...';
  try {
    const today = storage.lastTreeInfo.today || todayStr();
    const ymNow = today.slice(0, 7);

    if (composeTab === 'quick') {
      const targetPath = getEffectiveQuickTargetPath();
      const dailyMatch = targetPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/);
      let text = document.getElementById('qContentInput').value.trim();
      if (!text && !qAttachments.length) { showToast('내용이나 이미지를 입력해 주세요.'); return; }

      if (isSingleHttpUrl(text)) {
        const resolved = await resolveSmartLink(text, storage);
        text = resolved.markdown;
      }

      const mdLines = [];
      if (text) {
        const prefix = { todo: '- [ ] ', priority: '- [ ] * ', event: '- `○` ', note: '- `–` ' }[qSym] || '- [ ] ';
        let line = text;
        if ((qSym === 'todo' || qSym === 'priority') && !extractContextTag(line)) {
          if (qCtx && qCtx !== 'none') line = `${line} @${qCtx}`;
        }
        if ((qSym === 'todo' || qSym === 'priority') && qRepeat && !parseRepeatTag(line)) {
          line = `${line} #${qRepeat}`;
        }
        mdLines.push(prefix + line);
      }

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
        showToast('기록이 저장되었습니다.', '열기', () => openFile(targetPath));
        if (currentPath === targetPath) renderCanvas();
        else if (viewMode === 'contexts') renderContextsCanvas();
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
      content = storage.filesMap.get(targetPath) || newDailyTemplate(dateVal);
    } else if (noteType === 'monthly') {
      const ym = dateVal.slice(0, 7);
      targetPath = `bujo/${ym}.md`;
      const fut = storage.filesMap.get('bujo/future.md') || '';
      content = storage.filesMap.get(targetPath) || newMonthlyTemplate(ym, fut, findLatestMonthlyContent(ym));
    } else if (noteType === 'inbox') {
      if (!title) { showToast('노트 제목을 입력해 주세요.'); return; }
      let slug = slugifyFilename(title, 'inbox');
      targetPath = `bujo/inbox/${slug}.md`;
      let n = 2;
      while (storage.filesMap.has(targetPath)) { targetPath = `bujo/inbox/${slug}-${n++}.md`; }
    } else if (noteType === 'collection') {
      if (!title) { showToast('컬렉션 제목을 입력해 주세요.'); return; }
      let slug = slugifyFilename(title, 'col');
      targetPath = `bujo/collections/${slug}.md`;
      let n = 2;
      while (storage.filesMap.has(targetPath)) { targetPath = `bujo/collections/${slug}-${n++}.md`; }
    }

    // Upload any attached images for this new note (abort on failure)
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
      // Auto-register collection in bujo/index.md!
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
    btn.textContent = composeTab === 'note' ? '만들기' : '저장';
  }
});

// ============================================================
// Sidebar Quick Creators (+ 오늘 Daily, + 오늘 QT, + 이번 달 Monthly)
// ============================================================
document.getElementById('btnNewDaily').addEventListener('click', async () => {
  closeMobileDrawer();
  const today = storage.lastTreeInfo.today || todayStr();
  const rel = `bujo/daily/${today}.md`;
  if (!storage.filesMap.has(rel)) {
    await persistFile(rel, newDailyTemplate(today), { commitMsg: `bujo: create daily ${today}` });
  }
  await openFile(rel);
});

document.getElementById('btnNewQt').addEventListener('click', async () => {
  closeMobileDrawer();
  const today = storage.lastTreeInfo.today || todayStr();
  const rel = `bujo/qt/${today}.md`;
  if (!storage.filesMap.has(rel)) {
    await persistFile(rel, newQtTemplate(today), { commitMsg: `bujo: create qt ${today}` });
  }
  await openFile(rel);
});

document.getElementById('btnNewMonthly').addEventListener('click', async () => {
  closeMobileDrawer();
  const ym = (storage.lastTreeInfo.today || todayStr()).slice(0, 7);
  const rel = `bujo/${ym}.md`;
  if (!storage.filesMap.has(rel)) {
    const fut = storage.filesMap.get('bujo/future.md') || '';
    await persistFile(rel, newMonthlyTemplate(ym, fut, findLatestMonthlyContent(ym)), { commitMsg: `bujo: create monthly ${ym}` });
    showToast(`${ym} 월간 로그 생성 완료 (퓨처 로그 일정 반영)`);
  }
  await openFile(rel);
});

// ============================================================
// Topbar, Conflict Modal, GitHub Modal & Global Shortcuts
// ============================================================
document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileDrawer);
document.getElementById('btnSidebar').addEventListener('click', e => {
  const hidden = document.body.classList.toggle('sidebar-hidden');
  e.currentTarget.classList.toggle('active', !hidden);
  if (isNarrowViewport()) document.body.classList.toggle('mobile-drawer-open', !hidden);
});
function syncMoreMenuLabels() {
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setVal('menuRawVal', rawMode ? '켜짐' : '꺼짐');
  setVal('menuThemeVal', document.body.classList.contains('dark') ? '다크' : '라이트');
  setVal('menuPreviewVal', previewEnabled ? '켜짐' : '꺼짐');
  setVal('menuFocusVal', document.body.classList.contains('focus-mode') ? '켜짐' : '꺼짐');
}

function closeMoreMenu() {
  document.getElementById('moreMenuWrap')?.classList.remove('open');
  document.getElementById('btnMoreMenu')?.setAttribute('aria-expanded', 'false');
}

document.getElementById('btnMoreMenu')?.addEventListener('click', e => {
  e.stopPropagation();
  const wrap = document.getElementById('moreMenuWrap');
  const next = !wrap.classList.contains('open');
  wrap.classList.toggle('open', next);
  e.currentTarget.setAttribute('aria-expanded', next ? 'true' : 'false');
  syncMoreMenuLabels();
});
document.getElementById('moreMenuPop')?.addEventListener('click', e => e.stopPropagation());

async function toggleRawMode() {
  if (viewMode === 'contexts') { showToast('개별 문서에서 MD 원문을 열 수 있습니다.'); return; }
  const flushRes = await flushPendingSave();
  if (flushRes && !flushRes.ok) return;
  rawMode = !rawMode;
  document.getElementById('btnRaw')?.classList.toggle('active', rawMode);
  syncMoreMenuLabels();
  renderCanvas();
}

function toggleFocusMode() {
  const on = document.body.classList.toggle('focus-mode');
  document.getElementById('btnFocus')?.classList.toggle('active', on);
  localStorage.setItem('bw_focus', on ? '1' : '0');
  syncMoreMenuLabels();
}

function toggleThemeMode() {
  const isDark = document.body.classList.toggle('dark');
  document.getElementById('btnTheme').textContent = isDark ? '☀' : '☾';
  localStorage.setItem('bw_dark', isDark ? '1' : '0');
  updateThemeColorMeta();
  syncMoreMenuLabels();
}

document.getElementById('btnFocus').addEventListener('click', toggleFocusMode);
document.getElementById('btnRaw').addEventListener('click', toggleRawMode);
function togglePreviewMode() {
  previewEnabled = !previewEnabled;
  document.body.classList.toggle('hide-previews', !previewEnabled);
  syncPreviewButtons();
  syncMoreMenuLabels();
  localStorage.setItem('bw_preview', previewEnabled ? '1' : '0');
  if (previewEnabled) hydratePreviews();
}
document.getElementById('btnPreview').addEventListener('click', togglePreviewMode);
document.getElementById('btnMobilePreview')?.addEventListener('click', togglePreviewMode);
document.getElementById('btnMenuRaw')?.addEventListener('click', () => { closeMoreMenu(); toggleRawMode(); });
document.getElementById('btnMenuTheme')?.addEventListener('click', () => { closeMoreMenu(); toggleThemeMode(); });
document.getElementById('btnMenuPreview')?.addEventListener('click', () => { closeMoreMenu(); togglePreviewMode(); });
document.getElementById('btnMenuFocus')?.addEventListener('click', () => { closeMoreMenu(); toggleFocusMode(); });
syncMoreMenuLabels();

// In-app dialog modal handlers
document.getElementById('btnDialogClose').addEventListener('click', () => {
  const isPrompt = document.getElementById('dialogInputWrap').style.display !== 'none';
  closeAppDialog(isPrompt ? null : false);
});
document.getElementById('btnDialogCancel').addEventListener('click', () => {
  const isPrompt = document.getElementById('dialogInputWrap').style.display !== 'none';
  closeAppDialog(isPrompt ? null : false);
});
document.getElementById('btnDialogOk').addEventListener('click', () => {
  const isPrompt = document.getElementById('dialogInputWrap').style.display !== 'none';
  closeAppDialog(isPrompt ? document.getElementById('dialogInput').value : true);
});
document.getElementById('dialogInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    closeAppDialog(e.target.value);
  }
});
document.getElementById('dialogModal').addEventListener('click', e => {
  if (e.target.id === 'dialogModal') {
    const isPrompt = document.getElementById('dialogInputWrap').style.display !== 'none';
    closeAppDialog(isPrompt ? null : false);
  }
});
document.getElementById('btnTheme').addEventListener('click', toggleThemeMode);
document.querySelectorAll('[data-font]').forEach(btn => btn.addEventListener('click', () => applyFont(btn.dataset.font)));

document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').classList.remove('open');
  document.getElementById('lightboxImg').src = '';
});
document.addEventListener('click', e => {
  closeMoreMenu();
  document.querySelectorAll('.ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open')
    .forEach(w => w.classList.remove('open', 'picker-open', 'col-open'));
  if (!e.target.closest('.item.actions-open')) {
    document.querySelectorAll('.item.actions-open').forEach(i => i.classList.remove('actions-open'));
  }
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchModal();
    return;
  }
  if (e.key === 'Escape') {
    document.getElementById('lightbox').classList.remove('open');
    document.getElementById('lightboxImg').src = '';
    if (dialogResolver) {
      const isPrompt = document.getElementById('dialogInputWrap').style.display !== 'none';
      closeAppDialog(isPrompt ? null : false);
      return;
    }
    closeSearchModal();
    closeMigrateModal();
    closeComposeModal();
    closeConflictModal();
    closeHabitModal();
    document.querySelectorAll('.ctx-chip-wrap.open').forEach(w => w.classList.remove('open'));
  }
});

// Conflict resolution modal handlers
document.getElementById('btnCloseConflict').addEventListener('click', closeConflictModal);
document.getElementById('btnConflictReload').addEventListener('click', () => {
  if (!pendingConflict) return;
  const info = pendingConflict;
  closeConflictModal();
  storage.applyExternalVersion(info.path, info.latestContent, info.latestVersion);
  clearPendingDraft(info.path);
  if (info.path === currentPath) {
    currentContent = info.latestContent;
    currentVersion = info.latestVersion;
    setSavePill('원격 최신본 반영됨');
    renderCanvas();
  }
  rebuildVaultAndNav();
  showToast('원격 최신본을 불러왔습니다.');
});
document.getElementById('btnConflictOverwrite').addEventListener('click', async () => {
  if (!pendingConflict) return;
  const info = pendingConflict;
  closeConflictModal();
  const r = await persistFile(info.path, info.localContent, { forceOverwrite: true });
  if (r.ok) showToast('내 수정본으로 저장되었습니다.');
});

// GitHub Auth Modal
function openGhModal(required = false) {
  document.getElementById('ghRepoInp').value = storage.gh.repo;
  document.getElementById('ghBranchInp').value = storage.gh.branch;
  document.getElementById('ghTokenInp').value = storage.gh.token;
  document.getElementById('ghDefCtxInp').value = storage.gh.defaultContext || '';
  document.getElementById('ghErrMsg').textContent = '';
  document.getElementById('btnGhCancel').style.display = (required && !storage.gh.token) ? 'none' : 'inline-block';
  document.getElementById('btnGhLogout').style.display = storage.gh.token ? 'inline-block' : 'none';
  document.getElementById('ghModal').classList.add('open');
}

if (IS_GITHUB_MODE) {
  const settingsBtn = document.getElementById('btnGhSettings');
  settingsBtn.style.display = 'inline-block';
  settingsBtn.addEventListener('click', () => openGhModal(false));
  document.getElementById('btnGhCancel').addEventListener('click', () => document.getElementById('ghModal').classList.remove('open'));
  document.getElementById('btnGhLogout').addEventListener('click', () => {
    storage.clearGhConfig();
    clearPendingDraft();
    vault = null;
    currentPath = '';
    currentContent = '';
    currentVersion = null;
    rawMode = false;
    document.getElementById('canvas').innerHTML = '';
    for (const id of ['navInbox', 'navContexts', 'navDaily', 'navQt', 'navCore', 'navCollections', 'navWeekly']) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    }
    document.getElementById('docPath').textContent = '';
    document.getElementById('docName').textContent = 'GitHub 연결 필요';
    setSavePill('');
    openGhModal(true);
  });
  document.getElementById('btnGhSave').addEventListener('click', async () => {
    const repo = document.getElementById('ghRepoInp').value.trim();
    const branch = document.getElementById('ghBranchInp').value.trim() || 'main';
    const token = document.getElementById('ghTokenInp').value.trim();
    const defCtx = document.getElementById('ghDefCtxInp').value;
    const errEl = document.getElementById('ghErrMsg');
    if (!repo || !repo.includes('/')) { errEl.textContent = '저장소를 owner/repo 형식으로 입력해 주세요.'; return; }
    if (!token) { errEl.textContent = 'GitHub Personal Access Token을 입력해 주세요.'; return; }
    errEl.textContent = '연결 확인 중...';
    try {
      // Verify PAT & repo access BEFORE persisting credentials to localStorage
      const headSha = await storage.verifyGhConnection({ repo, branch, token });
      storage.saveGhConfig({ repo, branch, token, defaultContext: defCtx });
      storage.gh.lastHeadSha = headSha;
      document.getElementById('ghModal').classList.remove('open');
      showToast('GitHub 저장소에 연결되었습니다.');
      await loadVault('', { forceRemote: true });
    } catch (err) {
      errEl.textContent = err.message || '연결에 실패했습니다. 토큰과 권한을 확인해 주세요.';
    }
  });
}

// Manual Sync Button (Non-blocking!)
document.getElementById('btnSync').addEventListener('click', async () => {
  await flushPendingSave();
  const dot = document.getElementById('syncDot');
  const txt = document.getElementById('syncText');
  dot.className = 'dot busy';
  txt.textContent = 'GitHub 동기화 중...';
  const res = await storage.runSync();
  if (res && res.ok) {
    dot.className = 'dot';
    txt.textContent = (res.lastSync || '동기화 완료').replace(/^\[[^\]]+\]\s*/, '');
    await loadVault(currentPath, { forceRemote: true });
    showToast('최신 상태로 동기화되었습니다.');
  } else {
    dot.className = 'dot err';
    txt.textContent = '동기화 확인 필요: ' + (res?.lastSync || res?.error || '');
  }
});

// ============================================================
// Auto-Refresh on App Resume / Window Focus (Fixed saveTimer!)
// ============================================================
let autoRefreshBusy = false;
let lastAutoCheckAt = 0;
let lastLocalSyncAt = 0;

function isUserActivelyEditing() {
  if (saveTimer !== null || pendingSave !== null || rawMode || dragTaskState) return true;
  if (document.querySelector('.modal-overlay.open')) return true;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return true;
  if (document.querySelector('.ctx-chip-wrap.open, .triage-wrap.picker-open, .triage-wrap.col-open')) return true;
  return false;
}

async function applyLatestQuiet() {
  if (isUserActivelyEditing()) return false;
  const prevCur = currentContent;
  const res = await storage.refreshVault({ forceRemoteTree: IS_GITHUB_MODE });
  if (!res || !res.ok || isUserActivelyEditing()) return false;

  rebuildVaultAndNav();
  if (viewMode === 'contexts') {
    if (res.changedCount > 0) { renderContextsCanvas(); return true; }
    return false;
  }
  if (currentPath && storage.filesMap.has(currentPath)) {
    const next = storage.filesMap.get(currentPath);
    if (next !== prevCur) {
      currentContent = next;
      currentVersion = storage.versionMap.get(currentPath);
      renderCanvas();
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
  const txt = document.getElementById('syncText');
  try {
    if (IS_GITHUB_MODE) {
      if (!storage.isConfigured()) return;
      const changedRemote = await storage.checkRemoteChanged();
      if (!changedRemote) return;
      if (dot) dot.className = 'dot busy';
      const changed = await applyLatestQuiet();
      if (dot) dot.className = 'dot';
      if (txt) txt.textContent = storage.lastTreeInfo.lastSync || '최신 반영됨';
      if (changed) showToast('최신 내용으로 자동 갱신됨');
      return;
    }

    let changed = await applyLatestQuiet();
    if (force || now - lastLocalSyncAt >= 60000) {
      lastLocalSyncAt = now;
      if (dot) dot.className = 'dot busy';
      const syncRes = await storage.runSync().catch(() => null);
      if (syncRes && syncRes.ok) {
        if (dot) dot.className = 'dot';
        if (txt && syncRes.lastSync) txt.textContent = syncRes.lastSync.replace(/^\[[^\]]+\]\s*/, '');
        const afterChanged = await applyLatestQuiet();
        changed = changed || afterChanged;
      } else if (dot) {
        dot.className = 'dot';
      }
    }
    if (changed) showToast('최신 내용으로 자동 갱신됨');
  } catch {
    if (dot) dot.className = 'dot';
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
window.addEventListener('pageshow', e => { if (e.persisted) autoRefreshOnResume(true); });
window.addEventListener('beforeunload', e => {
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
      renderCanvas();
      showToast('임시 초안이 복구되었습니다.');
    }
  } else {
    clearPendingDraft(draft.path);
  }
}

// ============================================================
// Web Share Target & Deep Link (?share_url= / ?quick=1&url=)
// ============================================================
function handleIncomingShareParams() {
  const sp = new URLSearchParams(location.search);
  const shareUrl = sp.get('share_url') || sp.get('url') || '';
  const shareTitle = sp.get('share_title') || sp.get('title') || '';
  const shareText = sp.get('share_text') || sp.get('text') || '';
  const isQuick = sp.get('quick') === '1' || Boolean(shareUrl || shareTitle || shareText);
  if (!isQuick) return;

  // Clean query params so reloads don't reopen modal
  const cleanUrl = location.pathname + (sp.get('mode') ? `?mode=${sp.get('mode')}` : '');
  history.replaceState(null, '', cleanUrl);

  let prefill = '';
  const urlMatch = shareUrl || (shareText.match(/https?:\/\/[^\s]+/i)?.[0] || '');
  if (shareTitle && urlMatch) prefill = `[${shareTitle.replace(/[\[\]]/g, '')}](${urlMatch})`;
  else prefill = [shareTitle, shareText, shareUrl].filter(Boolean).join(' ').trim();

  let preferred = '';
  if (urlMatch && extractYoutubeId(urlMatch) && storage.filesMap.has('bujo/collections/watch-list.md')) {
    preferred = 'bujo/collections/watch-list.md';
  }
  openComposeModal({ tab: 'quick', prefillText: prefill, preferredTarget: preferred });
}

// ============================================================
// Habit Tracker (Approach A: bujo/YYYY-MM.md "## 이달의 습관")
// ============================================================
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
  const qtContent = storage.filesMap.get(`bujo/qt/${dateStr}.md`) || '';
  const dailyContent = (currentPath === `bujo/daily/${dateStr}.md`)
    ? currentContent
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
    readonly: currentReadonly
  });
}

async function mutateMonthlyHabits(targetYm, mutatorFn, commitMsg = '') {
  const monthlyPath = `bujo/${targetYm}.md`;
  return withFileLock(monthlyPath, async () => {
    let baseContent = storage.filesMap.get(monthlyPath);
    if (monthlyPath === currentPath && currentContent) {
      baseContent = currentContent;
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
      silentIfNotCurrent: monthlyPath !== currentPath,
      skipHabitAutoHook: true
    });
    if (res && res.ok && !rawMode && viewMode === 'file') {
      if (currentPath === monthlyPath || /^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(currentPath)) {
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
    if (/^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(currentPath)) {
      setHabitInlineToast(msg, 'green');
    } else {
      showToast(`✦ ${msg}`);
    }
  }
}

function bindHabitInteractions(canvas) {
  // Daily 1-row emoji strip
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
      const dailyMatch = currentPath.match(/^bujo\/daily\/(\d{4}-\d{2}-\d{2})\.md$/i);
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

  // Monthly habit grid / mobile cards
  const section = canvas.querySelector('#habitSection');
  if (!section) return;
  const monthlyMatch = currentPath.match(/^bujo\/(\d{4}-\d{2})\.md$/i);
  if (!monthlyMatch) return;
  const ym = monthlyMatch[1];

  section.querySelectorAll('[data-habit-cell="1"]').forEach((btn) => {
    const idx = Number(btn.dataset.habitIdx);
    const day = Number(btn.dataset.habitDay);
    const dStr = `${ym}-${String(day).padStart(2, '0')}`;
    const cycleOne = () => mutateMonthlyHabits(ym, (habits) => {
      const h = habits[idx];
      if (!h) return false;
      const st = getHabitCellState(h, ym, day);
      if (st === 'rest') { showToast(`${h.emoji} ${h.name}: 자동 휴무일입니다.`); return false; }
      if (st === 'empty') {
        h.done.add(day);
        if (h.auto) dismissedAutoHabits.delete(`${h.auto}:${dStr}`);
      } else if (st === 'done') {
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
  const habits = parseHabitsFromMonthly(storage.filesMap.get(`bujo/${ym}.md`) || currentContent, ym);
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

document.getElementById('btnHabitClose')?.addEventListener('click', closeHabitModal);
document.getElementById('btnHabitCancel')?.addEventListener('click', closeHabitModal);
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
  const habits = parseHabitsFromMonthly(storage.filesMap.get(`bujo/${ym}.md`) || currentContent, ym);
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

let resizeRenderTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeRenderTimer);
  resizeRenderTimer = setTimeout(() => {
    const nowNarrow = isNarrowViewport();
    if (nowNarrow !== lastNarrowState) {
      const crossedToMobile = nowNarrow && !lastNarrowState;
      lastNarrowState = nowNarrow;
      if (crossedToMobile) closeMobileDrawer();
      if (!rawMode && viewMode === 'file' && (/^bujo\/daily\/\d{4}-\d{2}-\d{2}\.md$/i.test(currentPath) || /^bujo\/\d{4}-\d{2}\.md$/i.test(currentPath))) {
        renderCanvas();
      }
    }
  }, 140);
});

// Boot
await loadVault();
await maybeRecoverPendingDraft();
handleIncomingShareParams();
