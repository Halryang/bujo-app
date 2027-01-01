// Link/YouTube/Image preview hydration & private GitHub asset blob URL loader.

import { escapeAttr, escapeHtml } from './bujo-core.js';
import { extractYoutubeId, isDirectImageUrl } from './media.js';
import { openLightbox } from './ui-helpers.js';

export function createPreviewController({ storage, isPreviewEnabled }) {
  const previewMemCache = new Map();

  async function fetchPreviewData(url) {
    const cacheKey = `${storage.externalPreviewEnabled ? '1' : '0'}:${url}`;
    if (previewMemCache.has(cacheKey)) return previewMemCache.get(cacheKey);
    const p = storage.getPreview(url).catch((err) => {
      console.debug('[previews] getPreview failed:', err);
      return null;
    });
    previewMemCache.set(cacheKey, p);
    const res = await p;
    if (!res || !res.ok) previewMemCache.delete(cacheKey);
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
    card.addEventListener('click', (e) => e.stopPropagation());
    slot.querySelector('.yt-thumb-box').addEventListener('click', (e) => {
      e.stopPropagation();
      card.innerHTML =
        `<div class="yt-player-wrap"><div class="yt-player-bar">` +
          `<span class="yt-bar-title">${escapeHtml(t)}</span>` +
          `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>` +
          `<button type="button" class="yt-close" title="닫기">×</button>` +
        `</div><div class="yt-iframe-box"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?autoplay=1" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div></div>`;
      card.querySelector('.yt-close').addEventListener('click', (ev) => {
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
    slot.querySelector('.link-card').addEventListener('click', (e) => e.stopPropagation());
    slot.querySelector('.lc-thumb')?.addEventListener('error', (e) => e.target.remove());
  }

  function renderDirectImagePreview(slot, url) {
    let label = '';
    try {
      label = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (err) {
      console.debug('[previews] parse image URL failed:', err);
    }
    slot.innerHTML =
      `<span class="md-img-wrap"><img src="${escapeAttr(url)}" alt="${escapeAttr(label)}" loading="lazy" referrerpolicy="no-referrer" data-lightbox-src="${escapeAttr(url)}" data-lightbox-alt="${escapeAttr(label)}" />` +
      (label ? `<span class="md-img-cap">${escapeHtml(label)}</span>` : '') + `</span>`;
    const img = slot.querySelector('img');
    img.addEventListener('click', (e) => { e.stopPropagation(); openLightbox(url, label); });
    img.addEventListener('error', () => { slot.innerHTML = ''; });
  }

  function hydratePreviews() {
    if (!isPreviewEnabled()) return;
    document.querySelectorAll('#canvas .preview-slot[data-preview-url]').forEach((slot) => {
      if (slot.dataset.hydrated === '1') return;
      slot.dataset.hydrated = '1';
      const url = slot.dataset.previewUrl;
      if (isDirectImageUrl(url)) { renderDirectImagePreview(slot, url); return; }
      const vid = extractYoutubeId(url);
      if (vid) {
        renderYoutubeCard(slot, url, vid, 'YouTube 영상', '');
        if (!storage.externalPreviewEnabled) return;
        fetchPreviewData(url).then((data) => {
          if (!slot.isConnected || slot.querySelector('iframe')) return;
          if (data?.ok && data.title) renderYoutubeCard(slot, url, vid, data.title, data.author || '');
        });
        return;
      }
      if (!storage.externalPreviewEnabled) return;
      fetchPreviewData(url).then((data) => {
        if (!slot.isConnected) return;
        if (data?.ok) {
          if (data.type === 'image' && data.image) renderDirectImagePreview(slot, data.image);
          else renderLinkCard(slot, data);
        }
      });
    });
  }

  function hydrateGhAssets() {
    if (!storage.isGithubMode || !storage.isConfigured()) return;
    document.querySelectorAll('#canvas img[data-gh-asset]').forEach(async (img) => {
      if (img.dataset.ghLoaded === '1') return;
      img.dataset.ghLoaded = '1';
      try {
        const objUrl = await storage.loadGhAssetBlobUrl(img.dataset.ghAsset);
        if (objUrl && img.isConnected) {
          img.src = objUrl;
          if (img.dataset.lightboxSrc !== undefined) img.dataset.lightboxSrc = objUrl;
        }
      } catch (err) {
        console.debug('[previews] loadGhAssetBlobUrl failed:', err);
      }
    });
  }

  return {
    hydratePreviews,
    hydrateGhAssets,
    clearCache: () => previewMemCache.clear()
  };
}
