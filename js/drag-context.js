// Unified Pointer-Based Drag & Drop (Desktop Mouse + Mobile/iPad Touch) & Context Popovers.
// Replaces flaky HTML5 Drag-and-Drop / competing Touch handlers so the bottom context dock,
// 3-zone item reordering/nesting, and touch long-press never drop or cancel prematurely.

import { CONTEXT_MAP, extractBulletBlock, getOrderedContextKeys, resolveLineIndex } from './bujo-core.js';
import { formatAtLabelHtml } from './markdown.js';
import { clampPopover } from './ui-helpers.js';

const TOUCH_HOLD_MS = 360;

export function createContextDragController({ storage, getCurrentPath, getRenderedContent, onMoveContext, onReorderItem, onMoveToSection }) {
  let activeDrag = null; // { task, rowEl, ghostBaseText, activeCtxZone, activeItemDrop, activeSectionDrop }
  let lastDragEndedAt = 0;
  let lastPointer = { x: 0, y: 0 };
  let autoScrollRaf = 0;

  function stopAutoScroll() {
    if (autoScrollRaf) {
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = 0;
    }
  }

  function startAutoScroll() {
    if (autoScrollRaf) return;
    const step = () => {
      if (!activeDrag) {
        autoScrollRaf = 0;
        return;
      }
      const scrollEl = document.querySelector('.canvas-wrap') || document.scrollingElement;
      if (scrollEl) {
        const rect = scrollEl.getBoundingClientRect ? scrollEl.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, height: window.innerHeight };
        const edge = Math.min(76, Math.max(54, rect.height * 0.14));
        const overDock = Boolean(document.elementFromPoint(lastPointer.x, lastPointer.y)?.closest('#ctxDragDock'));
        let delta = 0;

        if (lastPointer.y < rect.top + edge) {
          const ratio = Math.min(1, Math.max(0.15, (rect.top + edge - lastPointer.y) / edge));
          delta = -Math.ceil(ratio * 14);
        } else if (!overDock && lastPointer.y > rect.bottom - edge) {
          const ratio = Math.min(1, Math.max(0.15, (lastPointer.y - (rect.bottom - edge)) / edge));
          delta = Math.ceil(ratio * 14);
        }

        if (delta !== 0) {
          const prevTop = scrollEl.scrollTop;
          scrollEl.scrollTop += delta;
          if (scrollEl.scrollTop !== prevTop) {
            applyTargetHighlight(resolveDropTarget(lastPointer.x, lastPointer.y, activeDrag.task));
          }
        }
      }
      autoScrollRaf = requestAnimationFrame(step);
    };
    autoScrollRaf = requestAnimationFrame(step);
  }

  function clearDragHighlights() {
    document.querySelectorAll('.drag-over, .drop-before, .drop-after, .drop-child, .drop-section').forEach((el) => {
      el.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-child', 'drop-section');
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
  }

  // Current on-screen line range of the dragged block (the canvas may re-render mid-drag)
  function getOwnRange(task) {
    const rendered = getRenderedContent?.(task.path);
    if (typeof rendered !== 'string') return { start: task.lineIndex, end: task.lineIndex + 1 };
    if (task.ownRange?.rendered !== rendered) {
      const lines = rendered.split(/\r?\n/);
      const start = resolveLineIndex(lines, task.lineIndex, task.renderedContent);
      const end = start < 0 ? -1 : start + extractBulletBlock(lines, start).length;
      task.ownRange = { rendered, start, end };
    }
    return task.ownRange;
  }

  // Hit-test priority:
  // 1. Explicit context drop zones (dock, sidebar, filter tabs, context-view cards)
  //    Releasing over the dragged item itself or its own sub-bullets is always a no-op
  // 2. Document bullet items (.item[data-line]:not(.is-empty)) for 3-zone reorder/nesting — BEFORE enclosing .ctx-group-zone
  // 3. Section drop targets (.h2-row[data-sec-drop-line] or empty placeholder .item.is-empty[data-sec-drop-line])
  // 4. Proximity snap to nearest .item within 10px vertical gap or left indent margin (helps PC mouse precision)
  // 5. Enclosing .ctx-group-zone (header / empty area of another context group)
  function resolveDropTarget(clientX, clientY, task) {
    const ghostEl = document.getElementById('ctxTouchGhost');
    const hits = document.elementsFromPoint(clientX, clientY);
    const sameDoc = task.path === getCurrentPath();
    const own = getOwnRange(task);
    const isOwnLine = (lineNum) => lineNum >= own.start && lineNum < own.end;
    let itemHit = null;
    let sectionHit = null;
    let groupZoneHit = null;

    for (const h of hits) {
      if (h === ghostEl || ghostEl?.contains(h)) continue;

      const z = h.closest('[data-ctx-drop]');
      if (z) {
        if (!z.classList.contains('ctx-group-zone')) {
          if (task.allowCtx) return { kind: 'ctx', zone: z };
        } else if (!groupZoneHit && sameDoc) {
          groupZoneHit = z;
        }
      }
      // The dock covers the document: its label and gaps must not drop onto rows hidden behind it
      if (h.closest('#ctxDragDock')) return null;

      if (!itemHit && onReorderItem && sameDoc) {
        const itemEl = h.closest('.item[data-line]:not(.is-empty)');
        if (itemEl) {
          const lineNum = Number(itemEl.dataset.line);
          if (isOwnLine(lineNum)) return null;
          if (!Number.isNaN(lineNum)) itemHit = itemEl;
        }
      }

      if (!sectionHit && onMoveToSection && sameDoc) {
        const secEl = h.closest('[data-sec-drop-line]');
        if (secEl) {
          const h2Num = Number(secEl.dataset.secDropLine);
          if (!Number.isNaN(h2Num) && h2Num >= 0) {
            sectionHit = { el: secEl, h2LineIndex: h2Num, title: secEl.dataset.secDropTitle || '섹션' };
          }
        }
      }
    }

    const buildItemResult = (el, placementOverride = null) => {
      const placement = placementOverride || getDropPlacement(el, clientY);
      const lineIndex = Number(el.dataset.line);
      const parentZone = el.closest('.ctx-group-zone[data-ctx-drop]');
      const targetContext = parentZone ? (parentZone.dataset.ctxDrop || '') : undefined;
      return { kind: 'item', rowEl: el, lineIndex, placement, targetContext };
    };

    if (itemHit) return buildItemResult(itemHit);
    if (sectionHit) return { kind: 'section', ...sectionHit };

    // Proximity snap for 8px row gaps or left indent margin on desktop mouse
    if (onReorderItem && sameDoc) {
      const canvas = document.getElementById('canvas');
      const canvasRect = canvas?.getBoundingClientRect();
      if (canvasRect && clientX >= canvasRect.left - 32 && clientX <= canvasRect.right + 32) {
        let bestEl = null;
        let bestDist = 11;
        let bestPlacement = null;
        canvas.querySelectorAll('.item[data-line]:not(.is-empty)').forEach((row) => {
          const lineNum = Number(row.dataset.line);
          if (Number.isNaN(lineNum) || isOwnLine(lineNum)) return;
          const r = row.getBoundingClientRect();
          if (r.height <= 0) return;
          if (clientY >= r.top && clientY <= r.bottom) {
            bestEl = row;
            bestDist = 0;
            bestPlacement = getDropPlacement(row, clientY);
          } else if (clientY < r.top && (r.top - clientY) < bestDist) {
            bestEl = row;
            bestDist = r.top - clientY;
            bestPlacement = 'before';
          } else if (clientY > r.bottom && (clientY - r.bottom) < bestDist) {
            bestEl = row;
            bestDist = clientY - r.bottom;
            bestPlacement = 'after';
          }
        });
        if (bestEl) return buildItemResult(bestEl, bestPlacement);
      }
    }

    if (groupZoneHit && sameDoc) {
      // Empty space of the group the item already sits in is not a move
      const isOwnGroup = [...groupZoneHit.querySelectorAll('.item[data-line]')].some((el) => isOwnLine(Number(el.dataset.line)));
      if (!isOwnGroup) {
        return { kind: 'ctx', zone: groupZoneHit, isGroupZone: true };
      }
    }

    return null;
  }

  function applyTargetHighlight(target) {
    if (!activeDrag) return;
    const ghostEl = document.getElementById('ctxTouchGhost');

    if (target?.kind === 'ctx') {
      if (activeDrag.activeCtxZone !== target.zone || activeDrag.activeItemDrop || activeDrag.activeSectionDrop) {
        clearDragHighlights();
        activeDrag.activeItemDrop = null;
        activeDrag.activeSectionDrop = null;
        activeDrag.activeCtxZone = target.zone;
        target.zone.classList.add('drag-over');
        if (ghostEl) {
          const ctxName = target.zone.dataset.ctxDrop ? `@${target.zone.dataset.ctxDrop}` : '영역 해제';
          ghostEl.textContent = `→ ${ctxName}: ${activeDrag.ghostBaseText}`;
        }
      }
      return;
    }

    if (target?.kind === 'item') {
      const prev = activeDrag.activeItemDrop;
      if (!prev || prev.rowEl !== target.rowEl || prev.placement !== target.placement || activeDrag.activeSectionDrop) {
        clearDragHighlights();
        activeDrag.activeCtxZone = null;
        activeDrag.activeSectionDrop = null;
        activeDrag.activeItemDrop = target;
        target.rowEl.classList.add(`drop-${target.placement}`);
        if (ghostEl) {
          ghostEl.textContent = target.placement === 'child'
            ? `↳ 하위로: ${activeDrag.ghostBaseText}`
            : activeDrag.ghostBaseText;
        }
      }
      return;
    }

    if (target?.kind === 'section') {
      const prev = activeDrag.activeSectionDrop;
      if (!prev || prev.el !== target.el || activeDrag.activeCtxZone || activeDrag.activeItemDrop) {
        clearDragHighlights();
        activeDrag.activeCtxZone = null;
        activeDrag.activeItemDrop = null;
        activeDrag.activeSectionDrop = target;
        target.el.classList.add('drop-section');
        if (ghostEl) {
          ghostEl.textContent = `↳ ${target.title}: ${activeDrag.ghostBaseText}`;
        }
      }
      return;
    }

    if (activeDrag.activeCtxZone || activeDrag.activeItemDrop || activeDrag.activeSectionDrop) {
      clearDragHighlights();
      activeDrag.activeCtxZone = null;
      activeDrag.activeItemDrop = null;
      activeDrag.activeSectionDrop = null;
      if (ghostEl) ghostEl.textContent = activeDrag.ghostBaseText;
    }
  }

  function suppressNextClick() {
    const handler = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('click', handler, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', handler, { capture: true }), 320);
  }

  function bindContextDragHandles(rootEl) {
    if (!rootEl) return;
    const ghostEl = document.getElementById('ctxTouchGhost');

    rootEl.querySelectorAll('.glyph[data-drag-line]').forEach((el) => {
      if (el.dataset.dragBound === '1') return;
      el.dataset.dragBound = '1';

      // Prevent long-press native context menu on touch devices from cancelling drag
      el.addEventListener('contextmenu', (e) => e.preventDefault());

      // touch-action: pan-y leaves swipes to native scrolling; once a long press has started a drag,
      // cancelling touchmove keeps the browser from taking the gesture back
      el.addEventListener('touchmove', (e) => {
        if (activeDrag && e.cancelable) e.preventDefault();
      }, { passive: false });

      const readTask = () => ({
        path: el.dataset.dragPath || getCurrentPath(),
        lineIndex: Number(el.dataset.dragLine),
        allowCtx: el.dataset.dragAllowCtx !== '0',
        renderedContent: getRenderedContent?.(el.dataset.dragPath || getCurrentPath())
      });

      el.addEventListener('pointerdown', (downEv) => {
        if (downEv.pointerType === 'mouse' && downEv.button !== 0) return;
        if (activeDrag) return;

        // Prevent text selection while dragging with mouse (click still fires normally on short click)
        if (downEv.pointerType === 'mouse') downEv.preventDefault();

        // Captured on press: an earlier save may re-render the canvas before the drag ends
        const task = readTask();
        const pointerId = downEv.pointerId;
        const isTouch = downEv.pointerType !== 'mouse';
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const moveThreshold = isTouch ? 10 : 5;

        let started = false;
        let holdTimer = null;

        const startDrag = (cx, cy) => {
          if (started) return;
          started = true;
          clearTimeout(holdTimer);
          holdTimer = null;

          const rowEl = el.closest('.item, .ctx-row');
          const textEl = rowEl?.querySelector('.item-text, .ctx-row-text');
          const ghostBaseText = (textEl ? textEl.textContent.trim() : '항목 이동').slice(0, 40);

          activeDrag = {
            task,
            rowEl,
            ghostBaseText,
            activeCtxZone: null,
            activeItemDrop: null,
            activeSectionDrop: null
          };

          rowEl?.classList.add('is-dragging');
          document.body.classList.add('item-reordering');
          if (task.allowCtx) document.body.classList.add('ctx-dragging');

          if (isTouch) {
            try {
              navigator.vibrate?.(14);
            } catch (err) {
              console.debug('[drag] vibrate unavailable:', err);
            }
          }

          if (ghostEl) {
            ghostEl.textContent = ghostBaseText;
            ghostEl.style.left = `${cx}px`;
            ghostEl.style.top = `${cy}px`;
            ghostEl.classList.add('show');
          }

          lastPointer = { x: cx, y: cy };
          applyTargetHighlight(resolveDropTarget(cx, cy, task));
          startAutoScroll();
        };

        const cleanupListeners = () => {
          stopAutoScroll();
          clearTimeout(holdTimer);
          holdTimer = null;
          window.removeEventListener('pointermove', onPointerMove, true);
          window.removeEventListener('pointerup', onPointerEnd, true);
          window.removeEventListener('pointercancel', onPointerCancel, true);
          window.removeEventListener('keydown', onKeyDown, true);
        };

        const finishVisuals = () => {
          stopAutoScroll();
          const snapshot = activeDrag;
          activeDrag = null;
          document.body.classList.remove('ctx-dragging', 'item-reordering');
          document.querySelectorAll('.is-dragging').forEach((r) => r.classList.remove('is-dragging'));
          clearDragHighlights();
          ghostEl?.classList.remove('show');
          return snapshot;
        };

        const onPointerMove = (moveEv) => {
          if (moveEv.pointerId !== pointerId) return;
          const dx = moveEv.clientX - startX;
          const dy = moveEv.clientY - startY;

          if (!started) {
            if (Math.hypot(dx, dy) >= moveThreshold) {
              // Touch: moving before the long press completes is a scroll, never a drag
              if (isTouch) { cleanupListeners(); return; }
              startDrag(moveEv.clientX, moveEv.clientY);
            }
            return;
          }

          if (moveEv.cancelable) moveEv.preventDefault();
          lastPointer = { x: moveEv.clientX, y: moveEv.clientY };
          if (ghostEl) {
            ghostEl.style.left = `${moveEv.clientX}px`;
            ghostEl.style.top = `${moveEv.clientY}px`;
          }
          if (activeDrag) {
            applyTargetHighlight(resolveDropTarget(moveEv.clientX, moveEv.clientY, activeDrag.task));
          }
        };

        const onPointerEnd = async (upEv) => {
          if (upEv.pointerId !== pointerId) return;
          cleanupListeners();
          if (!started) return;

          if (upEv.cancelable) upEv.preventDefault();
          lastDragEndedAt = Date.now();
          suppressNextClick();

          // Re-resolve at exact release coordinates in case the last move jumped
          if (activeDrag) {
            applyTargetHighlight(resolveDropTarget(upEv.clientX, upEv.clientY, activeDrag.task));
          }
          const snapshot = finishVisuals();
          if (!snapshot) return;

          const { activeCtxZone, activeItemDrop, activeSectionDrop } = snapshot;
          const srcRendered = task.renderedContent;
          const targetRendered = getRenderedContent?.(task.path);
          if (activeCtxZone) {
            const isGroupZone = activeCtxZone.classList.contains('ctx-group-zone');
            if (task.allowCtx || isGroupZone) {
              await onMoveContext(task, activeCtxZone.dataset.ctxDrop || '', { ensureTodoSection: isGroupZone });
            }
          } else if (activeItemDrop && onReorderItem) {
            await onReorderItem({
              path: task.path,
              srcIndex: task.lineIndex,
              targetIndex: activeItemDrop.lineIndex,
              placement: activeItemDrop.placement,
              targetContext: activeItemDrop.targetContext,
              srcRendered,
              targetRendered
            });
          } else if (activeSectionDrop && onMoveToSection) {
            await onMoveToSection({
              path: task.path,
              srcIndex: task.lineIndex,
              h2LineIndex: activeSectionDrop.h2LineIndex,
              sectionTitle: activeSectionDrop.title,
              srcRendered,
              targetRendered
            });
          }
        };

        const onPointerCancel = (cancelEv) => {
          if (cancelEv.pointerId !== pointerId) return;
          cleanupListeners();
          if (!started) return;
          lastDragEndedAt = Date.now();
          finishVisuals();
        };

        const onKeyDown = (keyEv) => {
          if (keyEv.key !== 'Escape') return;
          cleanupListeners();
          if (!started) return;
          lastDragEndedAt = Date.now();
          finishVisuals();
        };

        if (isTouch) {
          holdTimer = setTimeout(() => {
            if (!started) startDrag(startX, startY);
          }, TOUCH_HOLD_MS);
        }

        window.addEventListener('pointermove', onPointerMove, true);
        window.addEventListener('pointerup', onPointerEnd, true);
        window.addEventListener('pointercancel', onPointerCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
      });
    });
  }

  // Kept as no-ops for backwards API compatibility with views.js (drop targets are resolved dynamically via elementsFromPoint)
  function bindContextDropZones() {}
  function bindItemDropTargets() {}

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
    resolveDropTarget,
    bindContextDragHandles,
    bindContextDropZones,
    bindItemDropTargets,
    bindContextPopovers,
    isDragging: () => Boolean(activeDrag),
    getLastDragEndedAt: () => lastDragEndedAt
  };
}
