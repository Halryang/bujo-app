// Shared UI helpers: dialogs, toasts, lightbox, popovers, lazy webfont loader,
// viewport helpers, and pending draft persistence.

const DRAFT_KEY = 'bw_draft_pending';

export const isNarrowViewport = () => window.innerWidth <= 860;
export const isPhoneViewport = () => window.innerWidth <= 600;

export function updateThemeColorMeta() {
  const m = document.getElementById('metaThemeColor');
  if (m) m.content = document.body.classList.contains('dark') ? '#1B1B1D' : '#FBFBF9';
}

export function closeMobileDrawer() {
  if (!isNarrowViewport()) return;
  document.body.classList.add('sidebar-hidden');
  document.body.classList.remove('mobile-drawer-open');
  document.getElementById('btnSidebar')?.classList.remove('active');
}

export function setSavePill(txt) {
  const pill = document.getElementById('savePill');
  if (pill) pill.textContent = txt;
  const dot = document.getElementById('saveDot');
  if (!dot) return;
  dot.classList.remove('busy', 'err');
  if (/편집|저장 중|대기/.test(txt)) dot.classList.add('busy');
  else if (/실패|충돌/.test(txt)) dot.classList.add('err');
}

let toastTimer = null;
export function showToast(msg, actionLabel, onAction, durationMs = 4500) {
  const t = document.getElementById('toast');
  const m = document.getElementById('toastMsg');
  const btn = document.getElementById('toastAction');
  if (!t || !m || !btn) return;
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
  toastTimer = setTimeout(() => t.classList.remove('show'), durationMs);
}

export function openLightbox(src, alt) {
  const lb = document.getElementById('lightbox');
  const img = document.getElementById('lightboxImg');
  if (!lb || !img) return;
  img.src = src;
  img.alt = alt || '';
  lb.classList.add('open');
}

export function closeLightbox() {
  const lb = document.getElementById('lightbox');
  const img = document.getElementById('lightboxImg');
  if (lb) lb.classList.remove('open');
  if (img) img.src = '';
}

export function bindDoubleTap(el, handler) {
  let lastTapAt = 0;
  let lastX = 0;
  let lastY = 0;
  el.addEventListener('touchend', (e) => {
    if (e.changedTouches.length !== 1) return;
    if (e.target.closest('a, button, img')) return;
    const t = e.changedTouches[0];
    const now = Date.now();
    if (now - lastTapAt < 340 && Math.abs(t.clientX - lastX) < 28 && Math.abs(t.clientY - lastY) < 28) {
      lastTapAt = 0;
      e.preventDefault();
      handler(e);
    } else {
      lastTapAt = now;
      lastX = t.clientX;
      lastY = t.clientY;
    }
  });
}

export function clampPopover(pop) {
  if (!pop) return;
  const apply = () => {
    pop.style.left = '';
    pop.style.right = '';
    pop.style.transform = '';
    const rect = pop.getBoundingClientRect();
    if (!rect.width) return;
    const pad = 12;
    let dx = 0;
    if (rect.left < pad) dx = pad - rect.left;
    else if (rect.right > window.innerWidth - pad) dx = (window.innerWidth - pad) - rect.right;
    if (dx !== 0) pop.style.transform = `translateX(${Math.round(dx)}px)`;
  };
  apply();
  requestAnimationFrame(apply);
}

// ============================================================
// Pending Draft Backup (localStorage)
// ============================================================
export function savePendingDraft(path, content, version) {
  if (!path) return;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ path, content, version, savedAt: Date.now() }));
  } catch (err) {
    console.warn('[ui] savePendingDraft failed (quota or storage blocked):', err);
  }
}

export function clearPendingDraft(path = '') {
  try {
    if (!path) { localStorage.removeItem(DRAFT_KEY); return; }
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (!d || d.path === path) localStorage.removeItem(DRAFT_KEY);
  } catch (err) {
    console.debug('[ui] clearPendingDraft failed:', err);
  }
}

export function readPendingDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.debug('[ui] readPendingDraft failed:', err);
    return null;
  }
}

// ============================================================
// In-App Confirm / Prompt Dialog (iOS/iPadOS Standalone PWA Safe)
// ============================================================
let dialogResolver = null;

export function hasActiveDialog() {
  return Boolean(dialogResolver);
}

export function closeAppDialog(result) {
  const modal = document.getElementById('dialogModal');
  modal?.classList.remove('open');
  const fn = dialogResolver;
  dialogResolver = null;
  if (fn) fn(result);
}

export function openAppDialog({ title = '확인', message = '', isPrompt = false, placeholder = '', defaultValue = '', okText = '확인', danger = false } = {}) {
  return new Promise((resolve) => {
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

export function openConfirmDialog({ title = '확인', message = '', okText = '확인', danger = false } = {}) {
  return openAppDialog({ title, message, isPrompt: false, okText, danger });
}

export function openPromptDialog({ title = '입력', message = '', placeholder = '', defaultValue = '', okText = '확인' } = {}) {
  return openAppDialog({ title, message, isPrompt: true, placeholder, defaultValue, okText });
}

export function bindDialogEvents() {
  const dismiss = () => {
    const isPrompt = document.getElementById('dialogInputWrap')?.style.display !== 'none';
    closeAppDialog(isPrompt ? null : false);
  };
  document.getElementById('btnDialogClose')?.addEventListener('click', dismiss);
  document.getElementById('btnDialogCancel')?.addEventListener('click', dismiss);
  document.getElementById('btnDialogOk')?.addEventListener('click', () => {
    const isPrompt = document.getElementById('dialogInputWrap')?.style.display !== 'none';
    closeAppDialog(isPrompt ? document.getElementById('dialogInput').value : true);
  });
  document.getElementById('dialogInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      closeAppDialog(e.target.value);
    }
  });
  document.getElementById('dialogModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'dialogModal') dismiss();
  });
}

// ============================================================
// Lazy Webfont Loader (Zero external fonts on default Sans)
// ============================================================
const loadedFonts = new Set(['sans']);
const FONT_STYLES = {
  gangwon: {
    css: `
      @font-face { font-family: 'GangwonEduModu'; font-weight: 400; font-style: normal; font-display: swap; src: url('https://cdn.jsdelivr.net/gh/fonts-archive/GangwonEduModu/GangwonEduModu-Light.woff2') format('woff2'); }
      @font-face { font-family: 'GangwonEduModu'; font-weight: 700; font-style: normal; font-display: swap; src: url('https://cdn.jsdelivr.net/gh/fonts-archive/GangwonEduModu/GangwonEduModu-Bold.woff2') format('woff2'); }
    `
  },
  gowun: { href: 'https://fonts.googleapis.com/css2?family=Gowun+Batang:wght@400;700&display=swap' },
  serif: { href: 'https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;500;600&display=swap' },
  mono:  { href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&display=swap' }
};
const VALID_FONTS = new Set(['sans', 'gangwon', 'gowun', 'serif', 'mono']);

export function ensureFontLoaded(fontKey) {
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

export function applyFont(f) {
  const next = VALID_FONTS.has(f) ? f : 'sans';
  ensureFontLoaded(next);
  document.body.classList.remove('font-gangwon', 'font-gowun', 'font-serif', 'font-mono');
  if (next === 'gangwon') document.body.classList.add('font-gangwon');
  if (next === 'gowun')   document.body.classList.add('font-gowun');
  if (next === 'serif')   document.body.classList.add('font-serif');
  if (next === 'mono')    document.body.classList.add('font-mono');
  document.querySelectorAll('[data-font]').forEach((b) => b.classList.toggle('active', b.dataset.font === next));
  try {
    localStorage.setItem('bw_font', next);
  } catch (err) {
    console.debug('[ui] persist font failed:', err);
  }
}
