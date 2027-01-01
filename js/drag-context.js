// Context Drag & Drop (Desktop HTML5 + Mobile/iPad Touch) & Context Popovers.

import { CONTEXT_MAP, getOrderedContextKeys } from './bujo-core.js';
import { formatAtLabelHtml } from './markdown.js';
import { clampPopover } from './ui-helpers.js';

export function createContextDragController({ storage, getCurrentPath, onMoveContext }) {
  let dragTaskState = null;
  let lastDragEndedAt = 0;

  function clearDragHighlights() {
    document.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
  }

  function renderContextDragDock() {
    const dock = document.getElementById('ctxDragDock');
    if (!dock) return;
    const defCtx = storage.lastTreeInfo.defaultContext || '';
    const items = getOrderedContextKeys(defCtx, false).map((key) => {
      const def = CONTEXT_MAP[key];
      return `<div class="ctx-dock-zone ctx-tone ${def.cls}" data-ctx-drop="${key}"><span class="nav-ctx-dot" style="background:${def.dot};margin-right:0"></span>${formatAtLabelHtml(def.key, def.cls)}</div>`;
    });
    items.push(`<div class="ctx-dock-zone" data-ctx-drop="">영역 해제</div>`);
    dock.innerHTML = `<span class="ctx-drag-dock-hint">영역에 놓기</span>${items.join('')}`;
    bindContextDropZones(dock);
  }

  function bindContextDragHandles(rootEl) {
    if (!rootEl) return;
    const ghostEl = document.getElementById('ctxTouchGhost');
    rootEl.querySelectorAll('.glyph[data-drag-line]').forEach((el) => {
      const readTask = () => ({
        path: el.dataset.dragPath || getCurrentPath(),
        lineIndex: Number(el.dataset.dragLine),
        fromCtx: el.dataset.dragCtx || ''
      });

      el.addEventListener('dragstart', (e) => {
        const task = readTask();
        dragTaskState = task;
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', JSON.stringify(task));
        } catch (err) {
          console.debug('[drag] setData failed:', err);
        }
        const rowEl = el.closest('.item, .ctx-row');
        if (rowEl) {
          rowEl.classList.add('is-dragging');
          try {
            e.dataTransfer.setDragImage?.(rowEl, 18, 16);
          } catch (err) {
            console.debug('[drag] setDragImage failed:', err);
          }
        }
        document.body.classList.add('ctx-dragging');
      });

      el.addEventListener('dragend', () => {
        lastDragEndedAt = Date.now();
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
      });

      // Touch drag (tap = toggle, hold/swipe horizontally = move context)
      let touchActive = false;
      let touchDragging = false;
      let holdTimer = null;
      let startX = 0;
      let startY = 0;
      let activeDropZone = null;

      const beginTouchDrag = (cx, cy) => {
        if (touchDragging) return;
        touchDragging = true;
        dragTaskState = readTask();
        const rowEl = el.closest('.item, .ctx-row');
        if (rowEl) rowEl.classList.add('is-dragging');
        document.body.classList.add('ctx-dragging');
        try {
          navigator.vibrate?.(14);
        } catch (err) {
          console.debug('[drag] vibrate unavailable:', err);
        }
        if (ghostEl) {
          const textEl = rowEl?.querySelector('.item-text, .ctx-row-text');
          ghostEl.textContent = (textEl ? textEl.textContent.trim() : '항목 이동').slice(0, 44);
          ghostEl.style.left = `${cx}px`;
          ghostEl.style.top = `${cy}px`;
          ghostEl.classList.add('show');
        }
      };

      const cleanupTouch = () => {
        clearTimeout(holdTimer);
        holdTimer = null;
        touchActive = false;
        touchDragging = false;
        activeDropZone = null;
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
        ghostEl?.classList.remove('show');
      };

      el.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        touchActive = true;
        touchDragging = false;
        activeDropZone = null;
        startX = t.clientX;
        startY = t.clientY;
        holdTimer = setTimeout(() => { if (touchActive && !touchDragging) beginTouchDrag(startX, startY); }, 360);
      }, { passive: true });

      el.addEventListener('touchmove', (e) => {
        if (!touchActive || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - startX;
        const dy = t.clientY - startY;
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

      el.addEventListener('touchend', async (e) => {
        if (!touchActive) return;
        if (touchDragging) {
          e.preventDefault();
          const task = dragTaskState;
          const zone = activeDropZone;
          lastDragEndedAt = Date.now();
          cleanupTouch();
          if (task && zone) await onMoveContext(task, zone.dataset.ctxDrop || '');
        } else {
          clearTimeout(holdTimer);
          touchActive = false;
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
    rootEl.querySelectorAll('[data-ctx-drop]').forEach((zone) => {
      if (zone.dataset.ctxDropBound === '1') return;
      zone.dataset.ctxDropBound = '1';
      zone.addEventListener('dragover', (e) => {
        if (!dragTaskState) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        if (!zone.classList.contains('drag-over')) { clearDragHighlights(); zone.classList.add('drag-over'); }
      });
      zone.addEventListener('dragleave', (e) => {
        if (dragTaskState && !zone.contains(e.relatedTarget)) zone.classList.remove('drag-over');
      });
      zone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        let task = dragTaskState;
        if (!task) {
          try {
            const raw = e.dataTransfer.getData('text/plain');
            if (raw) task = JSON.parse(raw);
          } catch (err) {
            console.debug('[drag] parse dropped payload failed:', err);
          }
        }
        const targetCtx = zone.dataset.ctxDrop || '';
        lastDragEndedAt = Date.now();
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
        if (task) await onMoveContext(task, targetCtx);
      });
    });
  }

  function bindContextPopovers(container, onSelectContext) {
    container.querySelectorAll('[data-open-ctx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const wrap = btn.closest('.ctx-chip-wrap');
        if (!wrap) return;
        const willOpen = !wrap.classList.contains('open');
        document.querySelectorAll('.ctx-chip-wrap.open').forEach((w) => w.classList.remove('open'));
        if (willOpen) {
          wrap.classList.add('open');
          clampPopover(wrap.querySelector('.ctx-pop'));
        }
      });
    });
    container.querySelectorAll('.ctx-pop').forEach((pop) => {
      pop.addEventListener('click', (e) => e.stopPropagation());
      pop.addEventListener('dblclick', (e) => e.stopPropagation());
    });
    container.querySelectorAll('[data-set-ctx]').forEach((opt) => {
      opt.addEventListener('click', async (e) => {
        e.stopPropagation();
        const wrap = opt.closest('.ctx-chip-wrap');
        if (!wrap) return;
        wrap.classList.remove('open');
        await onSelectContext(wrap.dataset.ctxPath || getCurrentPath(), Number(wrap.dataset.ctxLine), opt.dataset.setCtx);
      });
    });
  }

  return {
    renderContextDragDock,
    bindContextDragHandles,
    bindContextDropZones,
    bindContextPopovers,
    isDragging: () => Boolean(dragTaskState),
    getLastDragEndedAt: () => lastDragEndedAt
  };
}
