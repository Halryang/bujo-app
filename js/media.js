// Media helpers: Client-side Canvas image compression (EXIF-stripped WebP/JPEG)
// and smart YouTube / webpage link resolver.

export function extractYoutubeId(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/i);
  return m ? m[1] : null;
}

export function isDirectImageUrl(url) {
  try {
    const u = new URL(url);
    return /\.(png|jpe?g|webp|gif|avif)$/i.test(u.pathname);
  } catch (err) {
    console.debug('[media] isDirectImageUrl parse failed:', err);
    return false;
  }
}

export function isSingleHttpUrl(text) {
  const t = String(text || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(t);
}

export function generateAssetFilename(ext = 'webp') {
  const d = new Date();
  const stamp =
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-` +
    `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6);
  return `img-${stamp}-${rand}.${ext}`;
}

/**
 * Resizes and compresses an image File/Blob via <canvas>.
 * Automatically strips all EXIF metadata (GPS, camera/device info).
 */
export async function compressImage(fileOrBlob, { maxWidth = 1400, quality = 0.82 } = {}) {
  let bitmap = null;
  let width = 0;
  let height = 0;
  let imgEl = null;
  let objUrl = '';

  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(fileOrBlob);
        width = bitmap.width;
        height = bitmap.height;
      } catch (err) {
        console.debug('[media] createImageBitmap fallback to Image():', err);
        bitmap = null;
      }
    }

    if (!bitmap) {
      objUrl = URL.createObjectURL(fileOrBlob);
      imgEl = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('이미지를 불러올 수 없습니다.'));
        im.src = objUrl;
      });
      width = imgEl.naturalWidth || imgEl.width;
      height = imgEl.naturalHeight || imgEl.height;
    }

    const scale = width > maxWidth ? (maxWidth / width) : 1;
    const outW = Math.max(1, Math.round(width * scale));
    const outH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap || imgEl, 0, 0, outW, outH);

    // Prefer WebP; fall back to JPEG (e.g. older iOS Safari)
    let dataUrl = canvas.toDataURL('image/webp', quality);
    let ext = 'webp';
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
      ext = 'jpg';
    }
    const base64 = dataUrl.split(',')[1] || '';
    const approxBytes = Math.round((base64.length * 3) / 4);
    return { base64, dataUrl, ext, width: outW, height: outH, size: approxBytes };
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try { bitmap.close(); } catch (err) { console.debug('[media] bitmap.close failed:', err); }
    }
    if (objUrl) {
      try { URL.revokeObjectURL(objUrl); } catch (err) { console.debug('[media] revokeObjectURL failed:', err); }
    }
  }
}

export async function resolveSmartLink(rawUrl, storage) {
  const url = String(rawUrl || '').trim();
  const pv = await storage.getPreview(url).catch(() => null);
  if (pv && pv.ok) {
    if (pv.type === 'youtube') {
      const label = pv.author ? `${pv.title} — ${pv.author}` : (pv.title || 'YouTube 영상');
      return { url, title: label, type: 'youtube', markdown: `[${label.replace(/[\[\]]/g, '')}](${url})` };
    }
    if (pv.title) {
      const clean = pv.title.replace(/[\[\]]/g, '').trim();
      return { url, title: clean, type: pv.type || 'link', markdown: `[${clean}](${url})` };
    }
  }
  try {
    const u = new URL(url);
    const label = u.hostname.replace(/^www\./, '');
    return { url, title: label, type: 'link', markdown: `[${label}](${url})` };
  } catch (err) {
    console.debug('[media] resolveSmartLink URL parse failed:', err);
    return { url, title: url, type: 'link', markdown: url };
  }
}
