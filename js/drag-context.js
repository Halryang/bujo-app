// Context Drag & Drop (Desktop HTML5 + Mobile/iPad Touch) & Context Popovers.

import { CONTEXT_MAP, getOrderedContextKeys } from './bujo-core.js';
import { formatAtLabelHtml } from './markdown.js';
import { clampPopover } from './ui-helpers.js';

export function createContextDragController({ storage, getCurrentPath, onMoveContext, onReorderItem }) {
  let dragTaskState = null;
  let lastDragEndedAt = 0;

  function clearDragHighlights() {
    document.querySelectorAll('.drag-over, .drop-before, .drop-after, .drop-child').forEach((el) => {
      el.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-child');
    });
  }

  function getDropPlacement(rowEl, clientY) {
    const rect = rowEl.getBoundingClientRect();
    const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
    if (ratio < 0.3) return 'before';
    if (ratio > 0.7) return 'after';
    return 'child';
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
        fromCtx: el.dataset.dragCtx || '',
        allowCtx: el.dataset.dragAllowCtx !== '0'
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
        document.body.classList.add('item-reordering');
        if (task.allowCtx) document.body.classList.add('ctx-dragging');
      });

      el.addEventListener('dragend', () => {
        lastDragEndedAt = Date.now();
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging', 'item-reordering');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
      });

      // Touch drag (tap = toggle, hold/swipe horizontally = move context or reorder/nest)
      let touchActive = false;
      let touchDragging = false;
      let holdTimer = null;
      let startX = 0;
      let startY = 0;
      let activeDropZone = null;
      let activeItemDrop = null;
      let ghostBaseText = '항목 이동';

      const beginTouchDrag = (cx, cy) => {
        if (touchDragging) return;
        touchDragging = true;
        dragTaskState = readTask();
        const rowEl = el.closest('.item, .ctx-row');
        if (rowEl) rowEl.classList.add('is-dragging');
        document.body.classList.add('item-reordering');
        if (dragTaskState.allowCtx) document.body.classList.add('ctx-dragging');
        try {
          navigator.vibrate?.(14);
        } catch (err) {
          console.debug('[drag] vibrate unavailable:', err);
        }
        if (ghostEl) {
          const textEl = rowEl?.querySelector('.item-text, .ctx-row-text');
          ghostBaseText = (textEl ? textEl.textContent.trim() : '항목 이동').slice(0, 44);
          ghostEl.textContent = ghostBaseText;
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
        activeItemDrop = null;
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging', 'item-reordering');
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
        activeItemDrop = null;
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
        let itemHit = null;
        for (const h of hits) {
          if (h === ghostEl || ghostEl?.contains(h)) continue;
          if (!zone && dragTaskState?.allowCtx) {
            const z = h.closest('[data-ctx-drop]');
            if (z) { zone = z; break; }
          }
          if (!itemHit && onReorderItem && dragTaskState?.path === getCurrentPath()) {
            const itemEl = h.closest('.item[data-line]:not(.is-empty)');
            if (itemEl && Number(itemEl.dataset.line) !== dragTaskState.lineIndex) {
              itemHit = itemEl;
            }
          }
        }
        if (zone) {
          if (zone !== activeDropZone || activeItemDrop) {
            clearDragHighlights();
            activeItemDrop = null;
            activeDropZone = zone;
            zone.classList.add('drag-over');
            if (ghostEl) ghostEl.textContent = ghostBaseText;
          }
        } else if (itemHit) {
          const placement = getDropPlacement(itemHit, t.clientY);
          const lineIndex = Number(itemHit.dataset.line);
          if (!activeItemDrop || activeItemDrop.rowEl !== itemHit || activeItemDrop.placement !== placement) {
            clearDragHighlights();
            activeDropZone = null;
            activeItemDrop = { rowEl: itemHit, lineIndex, placement };
            itemHit.classList.add(`drop-${placement}`);
            if (ghostEl) {
              ghostEl.textContent = placement === 'child' ? `↳ 하위로: ${ghostBaseText}` : ghostBaseText;
            }
          }
        } else if (activeDropZone || activeItemDrop) {
          clearDragHighlights();
          activeDropZone = null;
          activeItemDrop = null;
          if (ghostEl) ghostEl.textContent = ghostBaseText;
        }
      }, { passive: false });

      el.addEventListener('touchend', async (e) => {
        if (!touchActive) return;
        if (touchDragging) {
          e.preventDefault();
          const task = dragTaskState;
          const zone = activeDropZone;
          const itemDrop = activeItemDrop;
          lastDragEndedAt = Date.now();
          cleanupTouch();
          if (task && zone && task.allowCtx) {
            await onMoveContext(task, zone.dataset.ctxDrop || '');
          } else if (task && itemDrop && onReorderItem) {
            await onReorderItem({
              path: task.path,
              srcIndex: task.lineIndex,
              targetIndex: itemDrop.lineIndex,
              placement: itemDrop.placement
            });
          }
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
        if (!dragTaskState || !dragTaskState.allowCtx) return;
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
        document.body.classList.remove('ctx-dragging', 'item-reordering');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
        if (task && task.allowCtx !== false) await onMoveContext(task, targetCtx);
      });
    });
  }

  function bindItemDropTargets(rootEl) {
    if (!rootEl || !onReorderItem) return;
    rootEl.querySelectorAll('.item[data-line]:not(.is-empty)').forEach((row) => {
      if (row.dataset.itemDropBound === '1') return;
      row.dataset.itemDropBound = '1';
      row.addEventListener('dragover', (e) => {
        if (!dragTaskState || dragTaskState.path !== getCurrentPath()) return;
        const targetLine = Number(row.dataset.line);
        if (Number.isNaN(targetLine) || targetLine === dragTaskState.lineIndex) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const placement = getDropPlacement(row, e.clientY);
        const cls = `drop-${placement}`;
        if (!row.classList.contains(cls)) {
          clearDragHighlights();
          row.classList.add(cls);
        }
      });
      row.addEventListener('dragleave', (e) => {
        if (dragTaskState && !row.contains(e.relatedTarget)) {
          row.classList.remove('drop-before', 'drop-after', 'drop-child');
        }
      });
      row.addEventListener('drop', async (e) => {
        let task = dragTaskState;
        if (!task) {
          try {
            const raw = e.dataTransfer.getData('text/plain');
            if (raw) task = JSON.parse(raw);
          } catch (err) {
            console.debug('[drag] parse dropped item payload failed:', err);
          }
        }
        const targetLine = Number(row.dataset.line);
        const placement = getDropPlacement(row, e.clientY);
        if (!task || task.path !== getCurrentPath() || Number.isNaN(targetLine) || targetLine === task.lineIndex) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        lastDragEndedAt = Date.now();
        dragTaskState = null;
        document.body.classList.remove('ctx-dragging', 'item-reordering');
        document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
        clearDragHighlights();
        await onReorderItem({
          path: task.path,
          srcIndex: task.lineIndex,
          targetIndex: targetLine,
          placement
        });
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
    bindItemDropTargets,
    bindContextPopovers,
    isDragging: () => Boolean(dragTaskState),
    getLastDragEndedAt: () => lastDragEndedAt
  };
}
