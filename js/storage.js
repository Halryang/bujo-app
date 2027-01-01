// Unified Storage Adapter: Local Node.js Server vs GitHub REST API (PWA).
// Handles IndexedDB vault caching, offline write queue (Outbox), optimistic conflict detection,
// asset uploads, opt-outable external link previews, and async sync.

import { computeFileMeta, todayStr } from './bujo-core.js';
import { IdbVaultStore } from './idb-store.js';

const _loc = typeof location !== 'undefined' ? location : { hostname: 'localhost', search: '' };
const IS_LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(_loc.hostname) && !_loc.search.includes('mode=github');
export const IS_GITHUB_MODE = !IS_LOCAL_SERVER;

function getDefaultStorageBag() {
  if (typeof localStorage !== 'undefined') return localStorage;
  const mem = new Map();
  return {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
}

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

function isNetworkFailure(err) {
  if (!err) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err.status) return false; // Explicit HTTP error (401/403/409/422) is NOT an offline network failure
  const name = String(err.name || '');
  const msg = String(err.message || '');
  return name === 'TypeError' || name === 'AbortError' || /network|failed to fetch|load failed|offline|ECONN/i.test(msg);
}

export class BuJoStorage {
  constructor({ onNeedAuth, onOutboxChange, modeOverride, fetchImpl, idbStore, storageBag, isOnlineFn } = {}) {
    this.isGithubMode = modeOverride ? modeOverride === 'github' : IS_GITHUB_MODE;
    this.mode = this.isGithubMode ? 'github' : 'local';
    this.onNeedAuth = onNeedAuth || (() => {});
    this.onOutboxChange = onOutboxChange || (() => {});
    this._fetch = fetchImpl || ((...args) => fetch(...args));
    this._ls = storageBag || getDefaultStorageBag();
    this._isOnline = isOnlineFn || (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this._idb = idbStore || new IdbVaultStore();

    // Shared in-memory vault cache
    this.filesMap = new Map();      // path -> content string
    this.versionMap = new Map();    // path -> mtime (local) or blobSha (github)
    this.metaMap = new Map();       // path -> computeFileMeta(path, content)
    this.assetShaMap = new Map();   // asset relPath -> blobSha (github)
    this.assetUrlCache = new Map(); // sha -> objectURL (github, LRU max 40)
    this._writeQueues = new Map();  // per-path Promise serialization queue
    this._flushingOutbox = false;
    this._outboxCount = 0;
    this._quietAuth = false;

    this.lastTreeInfo = {
      today: todayStr(),
      computerName: this.isGithubMode ? 'Mobile / Web' : 'PC',
      defaultContext: '',
      lastSync: '',
      syncStatus: null
    };

    // GitHub config (zero hardcoded personal repo/context identifiers!)
    this.gh = {
      repo: this._ls.getItem('bw_gh_repo') || '',
      branch: this._ls.getItem('bw_gh_branch') || 'main',
      token: this._ls.getItem('bw_gh_token') || '',
      defaultContext: this._ls.getItem('bw_gh_defctx') ?? '',
      commitEmail: this._ls.getItem('bw_gh_email') || '',
      autoCommitEmail: this._ls.getItem('bw_gh_auto_email') || '',
      autoCommitName: this._ls.getItem('bw_gh_auto_name') || '',
      autoCommitRepo: this._ls.getItem('bw_gh_auto_repo') || '',
      lastHeadSha: '',
      blobCache: new Map() // blobSha -> utf8 text
    };
    this._identityPromise = null;

    // External preview opt-out setting (defaults to enabled unless user turns off)
    this.externalPreviewEnabled = this._ls.getItem('bw_ext_preview') !== '0';

    this._cacheReadyPromise = this._hydrateFromIdb();
  }

  async waitForCacheReady() {
    if (this._cacheReadyPromise) await this._cacheReadyPromise;
  }

  async _hydrateFromIdb() {
    try {
      await this._idb.init();
      // One-time migration from legacy localStorage blob cache (eliminates 1.5MB cap)
      const legacyRaw = this._ls.getItem('bw_gh_blobs_v2') || this._ls.getItem('bw_gh_blobs_v1');
      if (legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw);
          const entries = Object.entries(parsed || {});
          if (entries.length) {
            await this._idb.putBlobs(entries);
          }
          this._ls.removeItem('bw_gh_blobs_v2');
          this._ls.removeItem('bw_gh_blobs_v1');
        } catch (migErr) {
          console.warn('[storage] legacy blob cache migration failed:', migErr);
        }
      }

      if (this.isGithubMode) {
        const blobs = await this._idb.getAllBlobs();
        for (const [sha, text] of blobs.entries()) {
          this.gh.blobCache.set(sha, text);
        }
        const cachedFiles = await this._idb.getAllFiles();
        for (const rec of cachedFiles) {
          if (rec && rec.path && !this.filesMap.has(rec.path)) {
            this._updateLocalCache(rec.path, rec.content, rec.version);
          }
        }
      }

      // Overlay any pending outbox edits so offline changes are never lost across reloads
      const pending = await this._idb.getOutbox();
      this._outboxCount = pending.length;
      for (const item of pending) {
        if (item && item.path) {
          this._updateLocalCache(item.path, item.content, item.expectedVersion);
        }
      }
      this.onOutboxChange(this._outboxCount);
    } catch (err) {
      console.warn('[storage] IndexedDB hydration failed:', err);
    }
  }

  setExternalPreviewEnabled(enabled) {
    this.externalPreviewEnabled = Boolean(enabled);
    try {
      this._ls.setItem('bw_ext_preview', this.externalPreviewEnabled ? '1' : '0');
    } catch (err) {
      console.debug('[storage] persist ext_preview failed:', err);
    }
  }

  isConfigured() {
    return !this.isGithubMode || Boolean(this.gh.repo && this.gh.token);
  }

  getPendingOutboxCount() {
    return this._outboxCount;
  }

  saveGhConfig({ repo, branch, token, defaultContext, commitEmail }) {
    const nextRepo = String(repo || '').trim();
    const nextToken = String(token || '').trim();
    const repoOrTokenChanged = (nextRepo !== this.gh.repo) || (nextToken !== this.gh.token);
    this.gh.repo = nextRepo;
    this.gh.branch = String(branch || 'main').trim() || 'main';
    this.gh.token = nextToken;
    this.gh.defaultContext = String(defaultContext || '').trim();
    if (commitEmail !== undefined) {
      this.gh.commitEmail = String(commitEmail || '').trim();
      this._ls.setItem('bw_gh_email', this.gh.commitEmail);
    }
    if (repoOrTokenChanged) {
      this.gh.autoCommitEmail = '';
      this.gh.autoCommitName = '';
      this.gh.autoCommitRepo = '';
      this._ls.removeItem('bw_gh_auto_email');
      this._ls.removeItem('bw_gh_auto_name');
      this._ls.removeItem('bw_gh_auto_repo');
      this._identityPromise = null;
    }
    this._ls.setItem('bw_gh_repo', this.gh.repo);
    this._ls.setItem('bw_gh_branch', this.gh.branch);
    this._ls.setItem('bw_gh_token', this.gh.token);
    this._ls.setItem('bw_gh_defctx', this.gh.defaultContext);
  }

  clearAssetUrls() {
    for (const url of this.assetUrlCache.values()) {
      try { URL.revokeObjectURL(url); } catch (err) { console.debug('[storage] revokeObjectURL:', err); }
    }
    this.assetUrlCache.clear();
    this.assetShaMap.clear();
  }

  // Keeps a rejected old token from reopening the settings dialog over what the user is typing
  setQuietAuth(on) {
    this._quietAuth = Boolean(on);
  }

  isVaultChange({ repo, branch }) {
    if (!this.gh.repo) return false;
    const key = (r, b) => `${String(r || '').trim().toLowerCase()}#${String(b || '').trim() || 'main'}`;
    return key(repo, branch) !== key(this.gh.repo, this.gh.branch);
  }

  // Delivers everything still waiting to the currently connected repo. Returns how many could not be sent.
  async settleWrites() {
    await Promise.allSettled([...this._writeQueues.values()]);
    if (this._outboxCount > 0) await this.flushOutbox();
    return this._outboxCount;
  }

  // Forgets every cached document and queued write so nothing can leak into another repo
  async resetVault() {
    this.gh.lastHeadSha = '';
    this.gh.blobCache.clear();
    this.clearAssetUrls();
    this.filesMap.clear();
    this.versionMap.clear();
    this.metaMap.clear();
    this._outboxCount = 0;
    this.onOutboxChange(0);
    await this._idb.clearAll();
  }

  clearGhConfig() {
    this._ls.removeItem('bw_gh_token');
    this._ls.removeItem('bw_gh_repo');
    this._ls.removeItem('bw_gh_defctx');
    this._ls.removeItem('bw_gh_email');
    this._ls.removeItem('bw_gh_auto_email');
    this._ls.removeItem('bw_gh_auto_name');
    this._ls.removeItem('bw_gh_auto_repo');
    this._ls.removeItem('bw_gh_blobs_v2');
    this._ls.removeItem('bw_gh_blobs_v1');
    this.gh.token = '';
    this.gh.repo = '';
    this.gh.defaultContext = '';
    this.gh.commitEmail = '';
    this.gh.autoCommitEmail = '';
    this.gh.autoCommitName = '';
    this.gh.autoCommitRepo = '';
    this._identityPromise = null;
    this.resetVault().catch((err) => console.warn('[storage] clearAll IDB failed:', err));
  }

  async clearOutboxItem(relPath) {
    await this._idb.removeOutbox(relPath).catch((err) => console.debug('[storage] clearOutboxItem:', err));
    const rem = await this._idb.getOutbox().catch(() => []);
    this._outboxCount = rem.length;
    this.onOutboxChange(this._outboxCount);
  }

  async _persistVaultSnapshot(changedBlobs = [], changedFiles = [], prunedShas = null) {
    if (!this.isGithubMode) return;
    try {
      if (changedBlobs.length) await this._idb.putBlobs(changedBlobs);
      if (changedFiles.length) await this._idb.putFiles(changedFiles);
      if (prunedShas) await this._idb.pruneBlobs(prunedShas);
    } catch (err) {
      console.warn('[storage] IndexedDB snapshot persist failed:', err);
    }
  }

  _updateLocalCache(relPath, content, version) {
    this.filesMap.set(relPath, content);
    if (version !== undefined && version !== null) this.versionMap.set(relPath, version);
    this.metaMap.set(relPath, computeFileMeta(relPath, content));
  }

  applyExternalVersion(relPath, content, version) {
    if (this.isGithubMode && version) {
      this.gh.blobCache.set(version, content);
    }
    this._updateLocalCache(relPath, content, version);
    if (this.isGithubMode) {
      this._persistVaultSnapshot(
        version ? [[version, content]] : [],
        [{ path: relPath, content, version }]
      );
    }
  }

  _enqueueWrite(relPath, taskFn) {
    const key = String(relPath || '__global__');
    const prev = this._writeQueues.get(key) || Promise.resolve();
    const next = prev.catch((err) => { console.debug('[storage] previous queued write rejected:', err); }).then(taskFn);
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
    if (this.isGithubMode) {
      this._idb.deleteFile(relPath).catch((err) => console.debug('[storage] deleteFile IDB:', err));
    }
  }

  async _localFetch(url, opts = {}) {
    const headers = Object.assign({ 'X-BuJo-Client': '1' }, opts.headers || {});
    return this._fetch(url, Object.assign({}, opts, { headers, cache: 'no-store' }));
  }

  async _ghFetch(apiPath, opts = {}) {
    const { tokenOverride, suppressAuthPrompt, ...fetchOpts } = opts;
    const headers = Object.assign({
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }, fetchOpts.headers || {});
    const token = tokenOverride !== undefined ? tokenOverride : this.gh.token;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await this._fetch(`https://api.github.com${apiPath}`, Object.assign({}, fetchOpts, { headers, cache: 'no-store' }));
    if (res.status === 401) {
      const e = new Error('GitHub 토큰이 유효하지 않습니다.');
      e.status = 401;
      if (!suppressAuthPrompt && !this._quietAuth) this.onNeedAuth(true);
      throw e;
    }
    if (res.status === 403) {
      const remaining = res.headers?.get?.('x-ratelimit-remaining');
      const retryAfter = res.headers?.get?.('retry-after');
      if (remaining === '0' || retryAfter) {
        const resetSec = Number(res.headers?.get?.('x-ratelimit-reset') || 0);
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
      if (!suppressAuthPrompt && !this._quietAuth) this.onNeedAuth(true);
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
    // Best-effort prefetch of GitHub noreply commit identity so mobile commits never leak real email
    this.ensureCommitIdentity(override || undefined).catch((err) => console.debug('[storage] noreply identity prefetch:', err));
    return sha;
  }

  getEffectiveCommitEmail() {
    const manual = String(this.gh.commitEmail || '').trim();
    if (manual && manual.includes('@')) return manual;
    if (this.gh.autoCommitEmail && this.gh.autoCommitRepo === this.gh.repo) {
      return this.gh.autoCommitEmail;
    }
    const owner = (this.gh.repo || '').split('/')[0]?.trim();
    return owner ? `${owner}@users.noreply.github.com` : '';
  }

  _buildCommitIdentity() {
    const manual = String(this.gh.commitEmail || '').trim();
    const ownerName = (this.gh.repo || '').split('/')[0]?.trim() || 'BuJo';
    if (manual && manual.includes('@')) {
      return { name: ownerName, email: manual };
    }
    if (this.gh.autoCommitEmail && this.gh.autoCommitRepo === this.gh.repo) {
      return { name: this.gh.autoCommitName || ownerName, email: this.gh.autoCommitEmail };
    }
    if (ownerName && ownerName !== 'BuJo') {
      return { name: ownerName, email: `${ownerName}@users.noreply.github.com` };
    }
    return null;
  }

  _saveAutoIdentity(repo, login, id) {
    const cleanLogin = String(login || '').trim();
    const cleanId = Number(id);
    if (!cleanLogin || !Number.isFinite(cleanId) || cleanId <= 0) return null;
    const email = `${cleanId}+${cleanLogin}@users.noreply.github.com`;
    if (repo === this.gh.repo) {
      this.gh.autoCommitEmail = email;
      this.gh.autoCommitName = cleanLogin;
      this.gh.autoCommitRepo = repo;
      try {
        this._ls.setItem('bw_gh_auto_email', email);
        this._ls.setItem('bw_gh_auto_name', cleanLogin);
        this._ls.setItem('bw_gh_auto_repo', repo);
      } catch (err) {
        console.debug('[storage] persist auto noreply email failed:', err);
      }
    }
    return { name: cleanLogin, email };
  }

  async ensureCommitIdentity(override = null) {
    const manual = String(this.gh.commitEmail || '').trim();
    if (!override && manual && manual.includes('@')) {
      return this._buildCommitIdentity();
    }
    const targetRepo = String(override?.repo || this.gh.repo || '').trim();
    const targetToken = override?.token !== undefined ? override.token : this.gh.token;
    if (!override && this.gh.autoCommitEmail && this.gh.autoCommitRepo === targetRepo) {
      return this._buildCommitIdentity();
    }
    if (!targetRepo || !targetToken || !this._isOnline()) {
      return this._buildCommitIdentity();
    }
    if (!override && this._identityPromise) {
      return this._identityPromise;
    }

    const resolveTask = (async () => {
      // 1) Try /user (returns { id, login } for classic & standard fine-grained PATs)
      try {
        const res = await this._ghFetch('/user', { tokenOverride: targetToken, suppressAuthPrompt: true });
        if (res.ok) {
          const d = await res.json().catch(() => null);
          if (d?.id && d?.login) {
            const saved = this._saveAutoIdentity(targetRepo, d.login, d.id);
            if (saved) return saved;
          }
        }
      } catch (err) {
        console.debug('[storage] /user noreply lookup skipped:', err?.message || err);
      }

      // 2) Fallback: /repos/{owner}/{repo} owner metadata (works even with repo-only fine-grained PATs)
      try {
        const res = await this._ghFetch(`/repos/${targetRepo}`, { tokenOverride: targetToken, suppressAuthPrompt: true });
        if (res.ok) {
          const d = await res.json().catch(() => null);
          if (d?.owner?.id && d?.owner?.login) {
            const saved = this._saveAutoIdentity(targetRepo, d.owner.login, d.owner.id);
            if (saved) return saved;
          }
        }
      } catch (err) {
        console.debug('[storage] /repos noreply lookup skipped:', err?.message || err);
      }

      // 3) Guaranteed noreply fallback so GitHub API never falls back to account's real primary email
      return this._buildCommitIdentity();
    })();

    if (!override) {
      this._identityPromise = resolveTask.finally(() => { this._identityPromise = null; });
      return this._identityPromise;
    }
    return resolveTask;
  }

  // ============================================================
  // Tree + Incremental Content Sync (Offline-Resilient)
  // ============================================================
  async refreshVault({ forceRemoteTree = false } = {}) {
    await this.waitForCacheReady();

    if (this.isGithubMode) {
      if (!this.gh.repo || !this.gh.token) {
        this.onNeedAuth(true);
        return { ok: false, needAuth: true };
      }

      if (!this._isOnline()) {
        if (this.filesMap.size > 0) {
          this.lastTreeInfo = {
            today: todayStr(),
            computerName: 'Mobile / Web',
            defaultContext: this.gh.defaultContext || '',
            lastSync: `오프라인 캐시 (${this._outboxCount ? `대기 ${this._outboxCount}건` : '읽기/쓰기 가능'})`,
            syncStatus: null
          };
          return { ok: true, offline: true, ...this.lastTreeInfo, changedCount: 0 };
        }
        return { ok: false, offline: true, error: '오프라인 상태이며 로컬 캐시가 없습니다.' };
      }

      let headSha = this.gh.lastHeadSha;
      let fetchedHeadSha = '';
      // Prefetch GitHub noreply commit identity in background so Settings & writes never expose real email
      if (!this.gh.commitEmail && (!this.gh.autoCommitEmail || this.gh.autoCommitRepo !== this.gh.repo)) {
        this.ensureCommitIdentity().catch((err) => console.debug('[storage] background noreply lookup:', err));
      }
      try {
        if (forceRemoteTree || !headSha || this.versionMap.size === 0) {
          fetchedHeadSha = await this.ghGetHeadSha();
          if (fetchedHeadSha) headSha = fetchedHeadSha;
        }
        const ref = headSha || encodeURIComponent(this.gh.branch);
        const res = await this._ghFetch(`/repos/${this.gh.repo}/git/trees/${ref}?recursive=1`);
        if (!res.ok) throw new Error(`저장소 조회 실패 (${res.status})`);
        const data = await res.json();
        const isTruncated = Boolean(data.truncated);

        const pendingPaths = new Set((await this._idb.getOutbox()).map((x) => x.path));
        const seenMd = new Set();
        const toFetch = [];
        const updatedFilesForIdb = [];
        const updatedBlobsForIdb = [];
        if (!isTruncated) this.assetShaMap.clear();

        for (const item of (data.tree || [])) {
          if (item.type !== 'blob' || !/^(bujo|weekly)\//.test(item.path)) continue;
          if (item.path.endsWith('.md')) {
            seenMd.add(item.path);
            // Keep locally queued offline edits intact until outbox flushes
            if (pendingPaths.has(item.path)) continue;
            const prevSha = this.versionMap.get(item.path);
            if (prevSha === item.sha && this.filesMap.has(item.path)) continue;
            if (this.gh.blobCache.has(item.sha)) {
              const txt = this.gh.blobCache.get(item.sha);
              this._updateLocalCache(item.path, txt, item.sha);
              updatedFilesForIdb.push({ path: item.path, content: txt, version: item.sha });
            } else {
              toFetch.push({ path: item.path, sha: item.sha });
            }
          } else {
            this.assetShaMap.set(item.path, item.sha);
          }
        }

        if (!isTruncated) {
          for (const existing of Array.from(this.filesMap.keys())) {
            if (!seenMd.has(existing) && !pendingPaths.has(existing)) {
              this._removeFromLocalCache(existing);
            }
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
                updatedBlobsForIdb.push([item.sha, text]);
                updatedFilesForIdb.push({ path: item.path, content: text, version: item.sha });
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
        }

        if (updatedBlobsForIdb.length || updatedFilesForIdb.length) {
          const activeShas = !isTruncated && failedBlobs === 0 ? new Set(this.versionMap.values()) : null;
          await this._persistVaultSnapshot(updatedBlobsForIdb, updatedFilesForIdb, activeShas);
        }
        if (rateLimitError) throw rateLimitError;

        if (fetchedHeadSha && failedBlobs === 0 && !isTruncated) {
          this.gh.lastHeadSha = fetchedHeadSha;
        }

        const now = new Date();
        this.lastTreeInfo = {
          today: todayStr(),
          computerName: 'Mobile / Web',
          defaultContext: this.gh.defaultContext || '',
          lastSync: `GitHub ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
          syncStatus: null
        };
        return { ok: true, ...this.lastTreeInfo, changedCount: toFetch.length - failedBlobs, truncated: isTruncated, failedBlobs };
      } catch (err) {
        if (isNetworkFailure(err) && this.filesMap.size > 0) {
          this.lastTreeInfo = {
            today: todayStr(),
            computerName: 'Mobile / Web',
            defaultContext: this.gh.defaultContext || '',
            lastSync: `오프라인 캐시 (${this._outboxCount ? `대기 ${this._outboxCount}건` : '연결 대기'})`,
            syncStatus: null
          };
          return { ok: true, offline: true, ...this.lastTreeInfo, changedCount: 0 };
        }
        throw err;
      }
    }

    // Local Node.js Server mode
    const res = await this._localFetch('/api/tree');
    const data = await res.json();
    if (!data || !data.ok) return { ok: false, error: data?.error || '로컬 서버 응답 오류' };

    const pendingPaths = new Set((await this._idb.getOutbox()).map((x) => x.path));
    const seen = new Set();
    const needRead = [];
    for (const f of (data.files || [])) {
      seen.add(f.path);
      if (pendingPaths.has(f.path)) continue;
      if (this.versionMap.get(f.path) !== f.mtime || !this.filesMap.has(f.path)) {
        needRead.push(f.path);
      }
    }
    for (const existing of Array.from(this.filesMap.keys())) {
      if (!seen.has(existing) && !pendingPaths.has(existing)) this._removeFromLocalCache(existing);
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
      lastSync: data.lastSync || '',
      syncStatus: data.syncStatus || null
    };
    return { ok: true, ...this.lastTreeInfo, changedCount: needRead.length };
  }

  async _fetchGhRemoteWithoutCacheMutation(relPath) {
    const r = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}?ref=${encodeURIComponent(this.gh.branch)}`);
    if (!r.ok) return { ok: false, status: r.status };
    const d = await r.json();
    return { ok: true, path: relPath, content: base64ToUtf8(d.content || ''), version: d.sha || '' };
  }

  async readFile(relPath, { forceRemote = false } = {}) {
    await this.waitForCacheReady();
    if (!forceRemote && this.filesMap.has(relPath)) {
      return {
        ok: true,
        path: relPath,
        content: this.filesMap.get(relPath),
        version: this.versionMap.get(relPath),
        readonly: relPath.startsWith('weekly/')
      };
    }

    if (this.isGithubMode) {
      const r = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}?ref=${encodeURIComponent(this.gh.branch)}`);
      if (!r.ok) return { ok: false, error: '파일을 찾을 수 없습니다.' };
      const d = await r.json();
      const content = base64ToUtf8(d.content || '');
      if (d.sha) {
        this.gh.blobCache.set(d.sha, content);
        this._updateLocalCache(relPath, content, d.sha);
        await this._persistVaultSnapshot([[d.sha, content]], [{ path: relPath, content, version: d.sha }]);
      }
      return { ok: true, path: relPath, content, version: d.sha || '', readonly: relPath.startsWith('weekly/') };
    }

    const r = await this._localFetch('/api/file?path=' + encodeURIComponent(relPath));
    const d = await r.json();
    if (!d || !d.ok) return { ok: false, error: d?.error || '파일 읽기 실패' };
    this._updateLocalCache(d.path, d.content, d.mtime);
    return { ok: true, path: d.path, content: d.content, version: d.mtime, readonly: Boolean(d.readonly) };
  }

  async _queueOfflineWrite(relPath, content, { commitMsg = '', expectedVersion = null } = {}) {
    const baseVer = expectedVersion ?? this.versionMap.get(relPath) ?? null;
    await this._idb.enqueueOutbox({ path: relPath, content, commitMsg, expectedVersion: baseVer });
    this._updateLocalCache(relPath, content, baseVer);
    if (this.isGithubMode) {
      await this._persistVaultSnapshot([], [{ path: relPath, content, version: baseVer }]);
    }
    const allPending = await this._idb.getOutbox();
    this._outboxCount = allPending.length;
    this.onOutboxChange(this._outboxCount);
    return {
      ok: true,
      queued: true,
      pendingCount: this._outboxCount,
      path: relPath,
      version: baseVer,
      savedAt: formatTimeNow()
    };
  }

  async writeFile(relPath, content, opts = {}) {
    await this.waitForCacheReady();
    return this._enqueueWrite(relPath, () => this._writeFileDirect(relPath, content, opts));
  }

  async _writeFileDirect(relPath, content, { commitMsg = '', expectedVersion = null, forceOverwrite = false, keepalive = false, fromOutbox = false } = {}) {
    const strContent = String(content ?? '');
    if (this.isGithubMode) {
      if (!this._isOnline()) {
        if (fromOutbox) return { ok: false, offline: true, error: '오프라인 상태' };
        return this._queueOfflineWrite(relPath, strContent, { commitMsg, expectedVersion });
      }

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
      const identity = await this.ensureCommitIdentity();
      if (identity) {
        body.committer = identity;
        body.author = identity;
      }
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
        if (isNetworkFailure(err)) {
          if (fromOutbox) return { ok: false, offline: true, error: err?.message || '네트워크 오프라인' };
          return this._queueOfflineWrite(relPath, strContent, { commitMsg, expectedVersion });
        }
        return { ok: false, status: err?.status, rateLimited: Boolean(err?.rateLimited), error: err?.message || 'GitHub 저장 요청 실패' };
      }

      // Safe conflict handling: fetch remote WITHOUT mutating local cache/IDB,
      // and distinguish genuine SHA conflicts from 422 validation errors (e.g. bad email).
      if (res.status === 409 || res.status === 422) {
        const errText = await res.text().catch(() => '');
        const latest = await this._fetchGhRemoteWithoutCacheMutation(relPath).catch(() => null);
        if (latest && latest.ok) {
          // If 422 occurred while our SHA still matches remote, it's a validation error (not a conflict)
          if (res.status === 422 && knownSha && latest.version === knownSha) {
            return { ok: false, status: 422, error: `GitHub 검증 오류 (422) ${errText.slice(0, 120)}` };
          }
          if (latest.content === strContent) {
            this.applyExternalVersion(relPath, latest.content, latest.version);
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
        return { ok: false, status: res.status, error: `GitHub 저장 실패 (${res.status}) ${errText.slice(0, 120)}` };
      }

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        return { ok: false, status: res.status, error: `GitHub 저장 실패 (${res.status}) ${txt.slice(0, 100)}` };
      }

      const saved = await res.json();
      const newSha = saved?.content?.sha || '';
      if (saved?.commit?.sha) this.gh.lastHeadSha = saved.commit.sha;
      if (newSha) {
        this.gh.blobCache.set(newSha, strContent);
        this._updateLocalCache(relPath, strContent, newSha);
        await this._persistVaultSnapshot([[newSha, strContent]], [{ path: relPath, content: strContent, version: newSha }]);
      } else {
        this._updateLocalCache(relPath, strContent, null);
      }
      // If a direct online write succeeded for a path that was also in outbox, clear it
      if (!fromOutbox && this._outboxCount > 0) {
        await this.clearOutboxItem(relPath);
      }
      const now = new Date();
      this.lastTreeInfo.lastSync = `GitHub ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      return { ok: true, path: relPath, version: newSha, savedAt: formatTimeNow() };
    }

    // Local Server mode
    const resolvedExpected = forceOverwrite ? null : (expectedVersion ?? this.versionMap.get(relPath) ?? null);
    const payload = { path: relPath, content: strContent };
    if (resolvedExpected) payload.expectedMtime = resolvedExpected;
    if (forceOverwrite) payload.force = true;
    const payloadStr = JSON.stringify(payload);
    let res;
    try {
      res = await this._localFetch('/api/file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadStr,
        keepalive: keepalive && payloadStr.length < 60000
      });
    } catch (err) {
      if (isNetworkFailure(err) && !fromOutbox) {
        return this._queueOfflineWrite(relPath, strContent, { commitMsg, expectedVersion: resolvedExpected });
      }
      return { ok: false, error: err?.message || '로컬 서버 연결 실패' };
    }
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
    if (!fromOutbox && this._outboxCount > 0) {
      await this.clearOutboxItem(relPath);
    }
    return { ok: true, path: d.path, version: d.mtime, savedAt: d.savedAt || formatTimeNow() };
  }

  /**
   * Replays queued offline writes sequentially.
   * Stops immediately on network loss, rate-limit, or auth error.
   * Conflicted items STAY in outbox until user explicitly chooses Reload or Overwrite!
   */
  async flushOutbox({ onConflict } = {}) {
    await this.waitForCacheReady();
    if (this._flushingOutbox || !this._isOnline()) {
      return { flushed: 0, remaining: this._outboxCount, conflicts: [], flushedPaths: [] };
    }
    const queue = await this._idb.getOutbox();
    if (!queue.length) {
      this._outboxCount = 0;
      this.onOutboxChange(0);
      return { flushed: 0, remaining: 0, conflicts: [], flushedPaths: [] };
    }

    this._flushingOutbox = true;
    let flushed = 0;
    const flushedPaths = [];
    const conflicts = [];
    try {
      for (const item of queue) {
        if (!this._isOnline()) break;
        const r = await this._enqueueWrite(item.path, () => this._writeFileDirect(item.path, item.content, {
          commitMsg: item.commitMsg,
          expectedVersion: item.expectedVersion,
          fromOutbox: true
        }));
        if (r && r.ok) {
          await this._idb.removeOutbox(item.path);
          flushed++;
          flushedPaths.push(item.path);
        } else if (r && r.conflict) {
          // Keep item in outbox so reloading/dismissing the modal NEVER loses offline edits!
          await this._idb.updateOutboxError(item.path, r.error || '동기화 충돌');
          const conflictInfo = {
            path: item.path,
            localContent: item.content,
            latestContent: r.latestContent,
            latestVersion: r.latestVersion,
            fromOutbox: true
          };
          conflicts.push(conflictInfo);
          if (typeof onConflict === 'function') onConflict(conflictInfo);
        } else {
          await this._idb.updateOutboxError(item.path, r?.error || '재전송 실패');
          if (r?.offline || r?.rateLimited || r?.status === 401 || r?.status === 403) break;
        }
      }
    } finally {
      const remaining = (await this._idb.getOutbox().catch(() => [])).length;
      this._outboxCount = remaining;
      this._flushingOutbox = false;
      this.onOutboxChange(this._outboxCount);
    }
    return { flushed, remaining: this._outboxCount, conflicts, flushedPaths };
  }

  async deleteInboxFile(relPath) {
    if (!/^bujo\/inbox\/[^/]+\.md$/i.test(relPath)) {
      return { ok: false, error: '인박스 파일만 삭제할 수 있습니다.' };
    }
    return this._enqueueWrite(relPath, async () => {
      if (this.isGithubMode) {
        let sha = this.versionMap.get(relPath);
        if (!sha) {
          const latest = await this.readFile(relPath, { forceRemote: true }).catch(() => null);
          sha = latest?.version || '';
        }
        if (!sha) return { ok: false, error: '파일 SHA를 찾을 수 없습니다.' };
        const delBody = {
          message: `bujo: archive empty inbox ${relPath.split('/').pop()}`,
          sha,
          branch: this.gh.branch
        };
        const identity = await this.ensureCommitIdentity();
        if (identity) {
          delBody.committer = identity;
          delBody.author = identity;
        }
        const res = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(delBody)
        });
        if (!res.ok) return { ok: false, error: `삭제 실패 (${res.status})` };
        const d = await res.json().catch(() => null);
        if (d?.commit?.sha) this.gh.lastHeadSha = d.commit.sha;
        await this._idb.removeOutbox(relPath).catch((err) => console.debug('[storage] removeOutbox on delete:', err));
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

    if (this.isGithubMode) {
      const body = {
        message: `bujo: attach image ${filename}`,
        content: base64,
        branch: this.gh.branch
      };
      const identity = await this.ensureCommitIdentity();
      if (identity) {
        body.committer = identity;
        body.author = identity;
      }
      const res = await this._ghFetch(`/repos/${this.gh.repo}/contents/${ghEncodePath(relPath)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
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
    if (!this.isGithubMode || !this.gh.token) return '';
    const ext = (relPath.split('.').pop() || '').toLowerCase();
    const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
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
    while (this.assetUrlCache.size >= 40) {
      const oldestKey = this.assetUrlCache.keys().next().value;
      const oldestUrl = this.assetUrlCache.get(oldestKey);
      this.assetUrlCache.delete(oldestKey);
      try { URL.revokeObjectURL(oldestUrl); } catch (err) { console.debug('[storage] revokeObjectURL LRU:', err); }
    }
    this.assetUrlCache.set(sha, url);
    return url;
  }

  // ============================================================
  // Link Preview (with noembed.com opt-out) & Non-blocking Sync
  // ============================================================
  async _clientSidePreview(rawUrl) {
    const vidM = String(rawUrl || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/i);
    if (vidM) {
      const vid = vidM[1];
      let title = 'YouTube 영상';
      let author = '';
      if (this.externalPreviewEnabled) {
        try {
          const r = await this._fetch(`https://noembed.com/embed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + vid)}`);
          if (r.ok) {
            const oe = await r.json();
            if (oe.title) title = oe.title;
            if (oe.author_name) author = oe.author_name;
          }
        } catch (err) {
          console.debug('[storage] noembed preview failed:', err);
        }
      }
      return { ok: true, type: 'youtube', url: rawUrl, videoId: vid, title, author, site: 'YouTube', image: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` };
    }
    try {
      const u = new URL(rawUrl);
      if (/\.(png|jpe?g|webp|gif|avif)$/i.test(u.pathname)) {
        return { ok: true, type: 'image', url: rawUrl, image: rawUrl };
      }
      const host = u.hostname.replace(/^www\./, '');
      return { ok: true, type: 'link', url: rawUrl, title: host + (u.pathname.length > 1 ? u.pathname.slice(0, 48) : ''), site: host, description: '', image: '' };
    } catch (err) {
      console.debug('[storage] invalid preview URL:', err);
      return { ok: false };
    }
  }

  async getPreview(rawUrl) {
    if (this.isGithubMode) return this._clientSidePreview(rawUrl);
    if (!this.externalPreviewEnabled) return this._clientSidePreview(rawUrl);
    try {
      const r = await this._localFetch('/api/preview?url=' + encodeURIComponent(rawUrl));
      if (r.ok) {
        const d = await r.json().catch(() => null);
        if (d && d.ok) return d;
      }
    } catch (err) {
      console.debug('[storage] local /api/preview fallback:', err);
    }
    return this._clientSidePreview(rawUrl);
  }

  async runSync({ onConflict } = {}) {
    await this.waitForCacheReady();
    if (this.isGithubMode) {
      const outRes = await this.flushOutbox({ onConflict });
      if (outRes.conflicts.length > 0) {
        return {
          ok: false,
          hasConflicts: true,
          conflicts: outRes.conflicts,
          flushed: outRes.flushed,
          remaining: outRes.remaining,
          error: `동기화 충돌 ${outRes.conflicts.length}건 확인 필요`
        };
      }
      const res = await this.refreshVault({ forceRemoteTree: true });
      return {
        ok: Boolean(res.ok),
        flushed: outRes.flushed,
        remaining: outRes.remaining,
        lastSync: this.lastTreeInfo.lastSync,
        syncStatus: this.lastTreeInfo.syncStatus
      };
    }
    // Flush any queued local writes first
    const outRes = await this.flushOutbox({ onConflict });
    if (outRes.conflicts.length > 0) {
      return {
        ok: false,
        hasConflicts: true,
        conflicts: outRes.conflicts,
        flushed: outRes.flushed,
        remaining: outRes.remaining,
        error: `동기화 충돌 ${outRes.conflicts.length}건 확인 필요`
      };
    }

    const startRes = await this._localFetch('/api/sync', { method: 'POST' });
    const startData = await startRes.json();
    if (!startData || !startData.ok) return { ok: false, error: startData?.error || '동기화 시작 실패' };

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 450));
      const stRes = await this._localFetch('/api/sync/status');
      const st = await stRes.json();
      if (!st.running) {
        this.lastTreeInfo.syncStatus = st.syncStatus || null;
        return { ok: st.exitCode === 0, exitCode: st.exitCode, lastSync: st.lastSync, syncStatus: st.syncStatus || null };
      }
    }
    return { ok: true, running: true, lastSync: '백그라운드 동기화 진행 중' };
  }

  async checkRemoteChanged() {
    if (this.isGithubMode) {
      if (!this.gh.token || !this.gh.repo || !this._isOnline()) return false;
      const headSha = await this.ghGetHeadSha().catch(() => '');
      if (!headSha || (this.gh.lastHeadSha && headSha === this.gh.lastHeadSha)) return false;
      return true;
    }
    return true;
  }
}
