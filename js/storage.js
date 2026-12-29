// Unified Storage Adapter: Local Node/PS Server vs GitHub REST API (PWA).
// Handles incremental caching, optimistic conflict detection, asset uploads, and async sync.

import { computeFileMeta, todayStr } from './bujo-core.js';

const IS_LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !location.search.includes('mode=github');
export const IS_GITHUB_MODE = !IS_LOCAL_SERVER;

const MAX_LOCALSTORAGE_BYTES = 1_500_000; // 1.5MB cap to avoid QuotaExceededError

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function base64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function ghEncodePath(p) {
  return String(p || '').split('/').map(encodeURIComponent).join('/');
}

function formatTimeNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export class BuJoStorage {
  constructor({ onNeedAuth } = {}) {
    this.mode = IS_GITHUB_MODE ? 'github' : 'local';
    this.onNeedAuth = onNeedAuth || (() => {});

    // Shared in-memory vault cache
    this.filesMap = new Map();    // path -> content string
    this.versionMap = new Map();  // path -> mtime (local) or blobSha (github)
    this.metaMap = new Map();     // path -> computeFileMeta(path, content)
    this.assetShaMap = new Map(); // asset relPath -> blobSha (github)
    this.assetUrlCache = new Map(); // sha -> objectURL (github, LRU max 40)
    this._writeQueues = new Map(); // per-path Promise serialization queue
    this.lastTreeInfo = {
      today: todayStr(),
      computerName: IS_GITHUB_MODE ? 'Mobile / Web' : 'PC',
      defaultContext: '',
      lastSync: ''
    };

    // GitHub config
    this.gh = {
      repo: localStorage.getItem('bw_gh_repo') || 'Halryang/homepc',
      branch: localStorage.getItem('bw_gh_branch') || 'main',
      token: localStorage.getItem('bw_gh_token') || '',
      defaultContext: localStorage.getItem('bw_gh_defctx') ?? '어디서나',
      lastHeadSha: '',
      blobCache: new Map() // blobSha -> utf8 text
    };

    if (IS_GITHUB_MODE) {
      this._loadBlobCache();
    }
  }

  isConfigured() {
    return !IS_GITHUB_MODE || Boolean(this.gh.token);
  }

  saveGhConfig({ repo, branch, token, defaultContext }) {
    this.gh.repo = repo;
    this.gh.branch = branch || 'main';
    this.gh.token = token;
    this.gh.defaultContext = defaultContext || '';
    localStorage.setItem('bw_gh_repo', this.gh.repo);
    localStorage.setItem('bw_gh_branch', this.gh.branch);
    localStorage.setItem('bw_gh_token', this.gh.token);
    localStorage.setItem('bw_gh_defctx', this.gh.defaultContext);
  }

  clearAssetUrls() {
    for (const url of this.assetUrlCache.values()) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    this.assetUrlCache.clear();
    this.assetShaMap.clear();
  }

  clearGhConfig() {
    localStorage.removeItem('bw_gh_token');
    localStorage.removeItem('bw_gh_blobs_v2');
    localStorage.removeItem('bw_gh_blobs_v1');
    this.gh.token = '';
    this.gh.lastHeadSha = '';
    this.gh.blobCache.clear();
    this.clearAssetUrls();
    this.filesMap.clear();
    this.versionMap.clear();
    this.metaMap.clear();
  }

  _loadBlobCache() {
    try {
      const raw = localStorage.getItem('bw_gh_blobs_v2') || localStorage.getItem('bw_gh_blobs_v1');
      if (raw) {
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj)) this.gh.blobCache.set(k, v);
      }
    } catch {}
  }

  _persistBlobCache() {
    if (!IS_GITHUB_MODE) return;
    try {
      const active = {};
      let bytes = 0;
      for (const sha of this.versionMap.values()) {
        if (!this.gh.blobCache.has(sha)) continue;
        const txt = this.gh.blobCache.get(sha);
        if (bytes + txt.length * 2 > MAX_LOCALSTORAGE_BYTES) break;
        active[sha] = txt;
        bytes += txt.length * 2;
      }
      localStorage.setItem('bw_gh_blobs_v2', JSON.stringify(active));
    } catch {}
  }

  _updateLocalCache(relPath, content, version) {
    this.filesMap.set(relPath, content);
    if (version !== undefined && version !== null) this.versionMap.set(relPath, version);
    this.metaMap.set(relPath, computeFileMeta(relPath, content));
  }

  applyExternalVersion(relPath, content, version) {
    if (IS_GITHUB_MODE && version) {
      this.gh.blobCache.set(version, content);
    }
    this._updateLocalCache(relPath, content, version);
    if (IS_GITHUB_MODE) this._persistBlobCache();
  }

  _enqueueWrite(relPath, taskFn) {
    const key = String(relPath || '__global__');
    const prev = this._writeQueues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(taskFn);
    this._writeQueues.set(key, next);
    next.finally(() => {
      if (this._writeQueues.get(key) === next) {
        this._writeQueues.delete(key);
      }
    });
    return next;
  }

  _removeFromLocalCache(relPath) {
    this.filesMap.delete(relPath);
    this.versionMap.delete(relPath);
    this.metaMap.delete(relPath);
  }

  async _localFetch(url, opts = {}) {
    const headers = Object.assign({ 'X-BuJo-Client': '1' }, opts.headers || {});
    const res = await fetch(url, Object.assign({}, opts, { headers, cache: 'no-store' }));
    return res;
  }

  async _ghFetch(apiPath, opts = {}) {
    const { tokenOverride, suppressAuthPrompt, ...fetchOpts } = opts;
    const headers = Object.assign({
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }, fetchOpts.headers || {});
    const token = tokenOverride !== undefined ? tokenOverride : this.gh.token;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`https://api.github.com${apiPath}`, Object.assign({}, fetchOpts, { headers, cache: 'no-store' }));
    if (res.status === 401) {
      const e = new Error('GitHub 토큰이 유효하지 않습니다.');
      e.status = 401;
      if (!suppressAuthPrompt) this.onNeedAuth(true);
      throw e;
    }
    if (res.status === 403) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      const retryAfter = res.headers.get('retry-after');
      if (remaining === '0' || retryAfter) {
        const resetSec = Number(res.headers.get('x-ratelimit-reset') || 0);
        const waitMin = resetSec ? Math.max(1, Math.ceil((resetSec * 1000 - Date.now()) / 60000)) : null;
        const e = new Error(waitMin
          ? `GitHub API 호출 한도 초과 (${waitMin}분 후 재시도 가능)`
          : 'GitHub API 호출 한도 초과 — 잠시 후 다시 시도해 주세요.');
        e.status = 403;
        e.rateLimited = true;
        throw e;
      }
      const e = new Error('GitHub 접근 권한 오류 (403) — 저장소 권한을 확인해 주세요.');
      e.status = 403;
      if (!suppressAuthPrompt) this.onNeedAuth(true);
      throw e;
    }
    return res;
  }

  async ghGetHeadSha(override = null) {
    const repo = override?.repo || this.gh.repo;
    const branch = override?.branch || this.gh.branch;
    const r = await this._ghFetch(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}?t=${Date.now()}`, {
      tokenOverride: override?.token,
      suppressAuthPrompt: Boolean(override)
    });
    if (!r.ok) return '';
    const d = await r.json();
    return d?.object?.sha || '';
  }

  async verifyGhConnection(override = null) {
    const sha = await this.ghGetHeadSha(override);
    if (!sha) throw new Error('저장소 또는 브랜치를 찾을 수 없습니다.');
    if (!override) this.gh.lastHeadSha = sha;
    return sha;
  }

  // ============================================================
  // Tree + Incremental Content Sync
  // ============================================================
  async refreshVault({ forceRemoteTree = false } = {}) {
    if (IS_GITHUB_MODE) {
      if (!this.gh.token) {
        this.onNeedAuth(true);
        return { ok: false, needAuth: true };
      }
      let headSha = this.gh.lastHeadSha;
      let fetchedHeadSha = '';
      if (forceRemoteTree || !headSha || this.versionMap.size === 0) {
        fetchedHeadSha = await this.ghGetHeadSha();
        if (fetchedHeadSha) headSha = fetchedHeadSha;
      }
      const ref = headSha || encodeURIComponent(this.gh.branch);
      const res = await this._ghFetch(`/repos/${this.gh.repo}/git/trees/${ref}?recursive=1`);
      if (!res.ok) throw new Error(`저장소 조회 실패 (${res.status})`);
      const data = await res.json();
      const isTruncated = Boolean(data.truncated);

      const seenMd = new Set();
      const toFetch = [];
      if (!isTruncated) this.assetShaMap.clear();

      for (const item of (data.tree || [])) {
        if (item.type !== 'blob' || !/^(bujo|weekly)\//.test(item.path)) continue;
        if (item.path.endsWith('.md')) {
          seenMd.add(item.path);
          const prevSha = this.versionMap.get(item.path);
          if (prevSha === item.sha && this.filesMap.has(item.path)) continue;
          if (this.gh.blobCache.has(item.sha)) {
            this._updateLocalCache(item.path, this.gh.blobCache.get(item.sha), item.sha);
          } else {
            toFetch.push({ path: item.path, sha: item.sha });
          }
        } else {
          this.assetShaMap.set(item.path, item.sha);
        }
      }

      // Guard against GitHub truncated tree: skip pruning so cached notes aren't wiped!
      if (!isTruncated) {
        for (const existing of Array.from(this.filesMap.keys())) {
          if (!seenMd.has(existing)) this._removeFromLocalCache(existing);
        }
      }

      // Batch fetch missing/changed blobs with concurrency limit & error tracking
      let idx = 0;
      let failedBlobs = 0;
      let rateLimitError = null;
      const worker = async () => {
        while (idx < toFetch.length && !rateLimitError) {
          const item = toFetch[idx++];
          try {
            const r = await this._ghFetch(`/repos/${this.gh.repo}/git/blobs/${item.sha}`);
            if (r.ok) {
              const b = await r.json();
              const text = base64ToUtf8(b.content || '');
              this.gh.blobCache.set(item.sha, text);
              this._updateLocalCache(item.path, text, item.sha);
            } else {
              failedBlobs++;
            }
          } catch (err) {
            failedBlobs++;
            if (err && err.rateLimited) {
              rateLimitError = err;
              break;
            }
          }
        }
      };
      if (toFetch.length) {
        await Promise.all(Array.from({ length: Math.min(8, toFetch.length) }, worker));
        this._persistBlobCache();
      }
      if (rateLimitError) throw rateLimitError;

      // Only advance lastHeadSha AFTER tree & blob sync completed cleanly
      if (fetchedHeadSha && failedBlobs === 0 && !isTruncated) {
        this.gh.lastHeadSha = fetchedHeadSha;
      }

      const now = new Date();
      this.lastTreeInfo = {
        today: todayStr(),
        computerName: 'Mobile / Web',
        defaultContext: this.gh.defaultContext || '',
        lastSync: `GitHub ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
      };
      return { ok: true, ...this.lastTreeInfo, changedCount: toFetch.length - failedBlobs, truncated: isTruncated, failedBlobs };
    }

    // Local Node/PS Server mode
    const res = await this._localFetch('/api/tree');
    const data = await res.json();
    if (!data || !data.ok) return { ok: false, error: data?.error || '로컬 서버 응답 오류' };

    const seen = new Set();
    const needRead = [];
    for (const f of (data.files || [])) {
      seen.add(f.path);
      if (this.versionMap.get(f.path) !== f.mtime || !this.filesMap.has(f.path)) {
        needRead.push(f.path);
      }
    }
    for (const existing of Array.from(this.filesMap.keys())) {
      if (!seen.has(existing)) this._removeFromLocalCache(existing);
    }

    if (needRead.length) {
      const bRes = await this._localFetch('/api/files/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: needRead })
      });
      const bData = await bRes.json();
      if (bData && bData.ok && bData.files) {
        for (const [p, info] of Object.entries(bData.files)) {
          this._updateLocalCache(p, info.content, info.mtime);
        }
      }
    }

    this.lastTreeInfo = {
      today: data.today || todayStr(),
      computerName: data.computerName || 'PC',
      defaultContext: data.defaultContext || '',
      lastSync: data.lastSync || ''
    };
    return { ok: true, ...this.lastTreeInfo, changedCount: needRead.length };
  }

  async readFile(relPath, { forceRemote = false } = {}) {
    if (!forceRemote && this.filesMap.has(relPath)) {
      return {
        ok: true,
        path: relPath,
        content: this.filesMap.get(relPath),
        version: this.versionMap.get(relPath),
        readonly: relPath.startsWith('weekly/')
      };
    }

    if (IS_GITHUB_MODE) {
      const r = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}?ref=${encodeURIComponent(this.gh.branch)}`);
      if (!r.ok) return { ok: false, error: '파일을 찾을 수 없습니다.' };
      const d = await r.json();
      const content = base64ToUtf8(d.content || '');
      if (d.sha) {
        this.gh.blobCache.set(d.sha, content);
        this._updateLocalCache(relPath, content, d.sha);
        this._persistBlobCache();
      }
      return { ok: true, path: relPath, content, version: d.sha || '', readonly: relPath.startsWith('weekly/') };
    }

    const r = await this._localFetch('/api/file?path=' + encodeURIComponent(relPath));
    const d = await r.json();
    if (!d || !d.ok) return { ok: false, error: d?.error || '파일 읽기 실패' };
    this._updateLocalCache(d.path, d.content, d.mtime);
    return { ok: true, path: d.path, content: d.content, version: d.mtime, readonly: Boolean(d.readonly) };
  }

  async writeFile(relPath, content, opts = {}) {
    return this._enqueueWrite(relPath, () => this._writeFileDirect(relPath, content, opts));
  }

  async _writeFileDirect(relPath, content, { commitMsg = '', expectedVersion = null, forceOverwrite = false, keepalive = false } = {}) {
    const strContent = String(content ?? '');
    if (IS_GITHUB_MODE) {
      let knownSha = forceOverwrite ? '' : (expectedVersion || this.versionMap.get(relPath) || '');
      if (forceOverwrite) {
        const latest = await this.readFile(relPath, { forceRemote: true }).catch(() => null);
        if (latest && latest.ok && latest.version) knownSha = latest.version;
      }

      const body = {
        message: commitMsg || `bujo: update ${relPath.split('/').pop()} (mobile)`,
        content: utf8ToBase64(strContent),
        branch: this.gh.branch
      };
      if (knownSha) body.sha = knownSha;
      const bodyStr = JSON.stringify(body);
      const useKeepalive = keepalive && bodyStr.length < 60000;

      let res;
      try {
        res = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
          keepalive: useKeepalive
        });
      } catch (err) {
        return { ok: false, rateLimited: Boolean(err?.rateLimited), error: err?.message || 'GitHub 저장 요청 실패' };
      }

      // Safe conflict handling: DO NOT silently overwrite remote changes!
      if (res.status === 409 || res.status === 422) {
        const latest = await this.readFile(relPath, { forceRemote: true }).catch(() => null);
        if (latest && latest.ok) {
          // If it's a brand-new file collision or content actually differs, surface conflict
          if (latest.content === strContent) {
            return { ok: true, path: relPath, version: latest.version, savedAt: formatTimeNow() };
          }
          return {
            ok: false,
            conflict: true,
            path: relPath,
            latestContent: latest.content,
            latestVersion: latest.version,
            error: '다른 기기에서 이 문서가 먼저 수정되었습니다.'
          };
        }
      }

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        return { ok: false, error: `GitHub 저장 실패 (${res.status}) ${txt.slice(0, 100)}` };
      }

      const saved = await res.json();
      const newSha = saved?.content?.sha || '';
      if (saved?.commit?.sha) this.gh.lastHeadSha = saved.commit.sha;
      if (newSha) {
        this.gh.blobCache.set(newSha, strContent);
        this._updateLocalCache(relPath, strContent, newSha);
        this._persistBlobCache();
      } else {
        this._updateLocalCache(relPath, strContent, null);
      }
      const now = new Date();
      this.lastTreeInfo.lastSync = `GitHub ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      return { ok: true, path: relPath, version: newSha, savedAt: formatTimeNow() };
    }

    // Local Server mode
    const resolvedExpected = forceOverwrite ? null : (expectedVersion ?? this.versionMap.get(relPath) ?? null);
    const payload = { path: relPath, content: strContent };
    if (resolvedExpected) payload.expectedMtime = resolvedExpected;
    const payloadStr = JSON.stringify(payload);
    const res = await this._localFetch('/api/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payloadStr,
      keepalive: keepalive && payloadStr.length < 60000
    });
    const d = await res.json();
    if (res.status === 409 && d.conflict) {
      return {
        ok: false,
        conflict: true,
        path: relPath,
        latestContent: d.latestContent,
        latestVersion: d.latestMtime,
        error: '파일이 외부에서 먼저 변경되었습니다.'
      };
    }
    if (!d || !d.ok) return { ok: false, error: d?.error || '저장 실패' };
    this._updateLocalCache(d.path, strContent, d.mtime);
    return { ok: true, path: d.path, version: d.mtime, savedAt: d.savedAt || formatTimeNow() };
  }

  async deleteInboxFile(relPath) {
    if (!/^bujo\/inbox\/[^/]+\.md$/i.test(relPath)) {
      return { ok: false, error: '인박스 파일만 삭제할 수 있습니다.' };
    }
    return this._enqueueWrite(relPath, async () => {
      if (IS_GITHUB_MODE) {
        let sha = this.versionMap.get(relPath);
        if (!sha) {
          const latest = await this.readFile(relPath, { forceRemote: true }).catch(() => null);
          sha = latest?.version || '';
        }
        if (!sha) return { ok: false, error: '파일 SHA를 찾을 수 없습니다.' };
        const res = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: `bujo: archive empty inbox ${relPath.split('/').pop()}`,
            sha,
            branch: this.gh.branch
          })
        });
        if (!res.ok) return { ok: false, error: `삭제 실패 (${res.status})` };
        const d = await res.json().catch(() => null);
        if (d?.commit?.sha) this.gh.lastHeadSha = d.commit.sha;
        this._removeFromLocalCache(relPath);
        return { ok: true, path: relPath };
      }

      const res = await this._localFetch('/api/file?path=' + encodeURIComponent(relPath), { method: 'DELETE' });
      const d = await res.json();
      if (!d || !d.ok) return { ok: false, error: d?.error || '삭제 실패' };
      this._removeFromLocalCache(relPath);
      return { ok: true, path: relPath };
    });
  }

  // ============================================================
  // Image Asset Upload & Retrieval
  // ============================================================
  async uploadAsset({ base64, filename, dir }) {
    const targetDir = dir || `bujo/assets/${todayStr().slice(0, 7)}`;
    const relPath = `${targetDir}/${filename}`;

    if (IS_GITHUB_MODE) {
      const res = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `bujo: attach image ${filename}`,
          content: base64,
          branch: this.gh.branch
        })
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        return { ok: false, error: `이미지 업로드 실패 (${res.status}) ${txt.slice(0, 80)}` };
      }
      const saved = await res.json();
      const sha = saved?.content?.sha || '';
      if (saved?.commit?.sha) this.gh.lastHeadSha = saved.commit.sha;
      if (sha) this.assetShaMap.set(relPath, sha);
      return { ok: true, path: relPath, sha };
    }

    const res = await this._localFetch('/api/asset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: targetDir, filename, dataBase64: base64 })
    });
    const d = await res.json();
    if (!d || !d.ok) return { ok: false, error: d?.error || '이미지 저장 실패' };
    return { ok: true, path: d.path };
  }

  async loadGhAssetBlobUrl(relPath) {
    if (!IS_GITHUB_MODE || !this.gh.token) return '';
    const ext = (relPath.split('.').pop() || '').toLowerCase();
    const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
    // Never create same-origin blob URLs for SVG or unknown types (XSS protection)
    if (!mimeMap[ext]) return '';

    let sha = this.assetShaMap.get(relPath);
    if (sha && this.assetUrlCache.has(sha)) {
      const existing = this.assetUrlCache.get(sha);
      this.assetUrlCache.delete(sha);
      this.assetUrlCache.set(sha, existing);
      return existing;
    }

    let b64 = '';
    if (sha) {
      const r = await this._ghFetch(`/repos/${this.gh.repo}/git/blobs/${sha}`);
      if (r.ok) {
        const d = await r.json();
        b64 = d.content || '';
      }
    } else {
      const r = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}?ref=${encodeURIComponent(this.gh.branch)}`);
      if (r.ok) {
        const d = await r.json();
        sha = d.sha || relPath;
        this.assetShaMap.set(relPath, sha);
        b64 = d.content || '';
      }
    }
    if (!b64) return '';
    const bytes = base64ToBytes(b64);
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeMap[ext] }));
    // Enforce LRU cap (40) and revoke evicted ObjectURLs to prevent mobile memory leaks
    while (this.assetUrlCache.size >= 40) {
      const oldestKey = this.assetUrlCache.keys().next().value;
      const oldestUrl = this.assetUrlCache.get(oldestKey);
      this.assetUrlCache.delete(oldestKey);
      try { URL.revokeObjectURL(oldestUrl); } catch {}
    }
    this.assetUrlCache.set(sha, url);
    return url;
  }

  // ============================================================
  // Link Preview & Non-blocking Sync
  // ============================================================
  async _clientSidePreview(rawUrl) {
    const vidM = String(rawUrl || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/i);
    if (vidM) {
      const vid = vidM[1];
      let title = 'YouTube 영상';
      let author = '';
      try {
        const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + vid)}`);
        if (r.ok) {
          const oe = await r.json();
          if (oe.title) title = oe.title;
          if (oe.author_name) author = oe.author_name;
        }
      } catch {}
      return { ok: true, type: 'youtube', url: rawUrl, videoId: vid, title, author, site: 'YouTube', image: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` };
    }
    try {
      const u = new URL(rawUrl);
      if (/\.(png|jpe?g|webp|gif|avif)$/i.test(u.pathname)) {
        return { ok: true, type: 'image', url: rawUrl, image: rawUrl };
      }
      const host = u.hostname.replace(/^www\./, '');
      return { ok: true, type: 'link', url: rawUrl, title: host + (u.pathname.length > 1 ? u.pathname.slice(0, 48) : ''), site: host, description: '', image: '' };
    } catch {
      return { ok: false };
    }
  }

  async getPreview(rawUrl) {
    if (IS_GITHUB_MODE) return this._clientSidePreview(rawUrl);
    try {
      const r = await this._localFetch('/api/preview?url=' + encodeURIComponent(rawUrl));
      if (r.ok) {
        const d = await r.json().catch(() => null);
        if (d && d.ok) return d;
      }
    } catch {}
    // Seamless fallback if running PowerShell server.ps1 without /api/preview
    return this._clientSidePreview(rawUrl);
  }

  async runSync() {
    if (IS_GITHUB_MODE) {
      const res = await this.refreshVault({ forceRemoteTree: true });
      return { ok: Boolean(res.ok), lastSync: this.lastTreeInfo.lastSync };
    }
    // Non-blocking async trigger + lightweight status polling
    const startRes = await this._localFetch('/api/sync', { method: 'POST' });
    const startData = await startRes.json();
    if (!startData || !startData.ok) return { ok: false, error: startData?.error || '동기화 시작 실패' };

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 450));
      const stRes = await this._localFetch('/api/sync/status');
      const st = await stRes.json();
      if (!st.running) {
        return { ok: st.exitCode === 0, exitCode: st.exitCode, lastSync: st.lastSync };
      }
    }
    return { ok: true, running: true, lastSync: '백그라운드 동기화 진행 중' };
  }

  async checkRemoteChanged() {
    if (IS_GITHUB_MODE) {
      if (!this.gh.token) return false;
      const headSha = await this.ghGetHeadSha().catch(() => '');
      if (!headSha || (this.gh.lastHeadSha && headSha === this.gh.lastHeadSha)) return false;
      // Do NOT overwrite this.gh.lastHeadSha here — wait until refreshVault() succeeds!
      return true;
    }
    return true;
  }
}
