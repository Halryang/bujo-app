// IndexedDB vault cache & offline write queue (Outbox) for BuJo PWA.
// Replaces the 1.5MB localStorage blob cache and queues offline edits for sequential replay.
// Uses synchronous onsuccess callbacks inside readwrite transactions for iPadOS/WebKit Safari safety.

const DB_NAME = 'bujo-pwa-vault-v1';
const DB_VERSION = 1;
const STORE_BLOBS = 'blobs';
const STORE_FILES = 'files';
const STORE_OUTBOX = 'outbox';

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * In-memory fallback store used when IndexedDB is unavailable (e.g. Node unit tests
 * or strict browser private mode). Implements the exact same async API as IdbVaultStore.
 */
export class MemoryVaultStore {
  constructor() {
    this.blobs = new Map();
    this.files = new Map();
    this.outbox = new Map();
  }
  async init() { return true; }
  async getAllBlobs() { return new Map(this.blobs); }
  async putBlobs(entries) {
    for (const [sha, content] of entries) this.blobs.set(sha, content);
  }
  async pruneBlobs(activeShas) {
    for (const sha of Array.from(this.blobs.keys())) {
      if (!activeShas.has(sha)) this.blobs.delete(sha);
    }
  }
  async getAllFiles() { return Array.from(this.files.values()); }
  async putFiles(records) {
    for (const rec of records) this.files.set(rec.path, { ...rec });
  }
  async deleteFile(path) { this.files.delete(path); }
  async getOutbox() {
    return Array.from(this.outbox.values()).sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
  }
  async enqueueOutbox({ path, content, commitMsg = '', expectedVersion = null }) {
    const prev = this.outbox.get(path);
    const rec = {
      path,
      content: String(content ?? ''),
      commitMsg: commitMsg || prev?.commitMsg || '',
      expectedVersion: prev ? prev.expectedVersion : (expectedVersion ?? null),
      queuedAt: prev ? prev.queuedAt : Date.now(),
      updatedAt: Date.now(),
      attempts: prev ? prev.attempts : 0,
      lastError: ''
    };
    this.outbox.set(path, rec);
    return rec;
  }
  async removeOutbox(path) { this.outbox.delete(path); }
  async updateOutboxError(path, errMsg) {
    const prev = this.outbox.get(path);
    if (!prev) return;
    prev.attempts = (prev.attempts || 0) + 1;
    prev.lastError = String(errMsg || '');
    prev.updatedAt = Date.now();
  }
  async clearAll() {
    this.blobs.clear();
    this.files.clear();
    this.outbox.clear();
  }
}

export class IdbVaultStore {
  constructor() {
    this._db = null;
    this._fallback = null;
    this._initPromise = null;
  }

  async init() {
    if (this._db) return true;
    if (this._fallback) return false;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      if (typeof indexedDB === 'undefined') {
        this._fallback = new MemoryVaultStore();
        return false;
      }
      try {
        const db = await new Promise((resolve, reject) => {
          const openReq = indexedDB.open(DB_NAME, DB_VERSION);
          openReq.onupgradeneeded = () => {
            const d = openReq.result;
            if (!d.objectStoreNames.contains(STORE_BLOBS)) {
              d.createObjectStore(STORE_BLOBS, { keyPath: 'sha' });
            }
            if (!d.objectStoreNames.contains(STORE_FILES)) {
              d.createObjectStore(STORE_FILES, { keyPath: 'path' });
            }
            if (!d.objectStoreNames.contains(STORE_OUTBOX)) {
              d.createObjectStore(STORE_OUTBOX, { keyPath: 'path' });
            }
          };
          openReq.onsuccess = () => resolve(openReq.result);
          openReq.onerror = () => reject(openReq.error || new Error('IndexedDB open failed'));
          openReq.onblocked = () => reject(new Error('IndexedDB open blocked'));
        });
        db.onversionchange = () => {
          try { db.close(); } catch (err) { console.debug('[idb] close on versionchange:', err); }
          this._db = null;
        };
        this._db = db;
        return true;
      } catch (err) {
        console.warn('[idb] IndexedDB unavailable, falling back to memory store:', err);
        this._fallback = new MemoryVaultStore();
        return false;
      } finally {
        this._initPromise = null;
      }
    })();

    return this._initPromise;
  }

  async _ready() {
    await this.init();
    return this._db;
  }

  async getAllBlobs() {
    const db = await this._ready();
    if (!db) return this._fallback.getAllBlobs();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const rows = await reqToPromise(tx.objectStore(STORE_BLOBS).getAll());
    const map = new Map();
    for (const r of (rows || [])) {
      if (r && r.sha) map.set(r.sha, String(r.content ?? ''));
    }
    return map;
  }

  async putBlobs(entries) {
    if (!entries || !entries.length) return;
    const db = await this._ready();
    if (!db) return this._fallback.putBlobs(entries);
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    const store = tx.objectStore(STORE_BLOBS);
    const now = Date.now();
    for (const [sha, content] of entries) {
      store.put({ sha, content: String(content ?? ''), updatedAt: now });
    }
    await txDone(tx);
  }

  async pruneBlobs(activeShas) {
    const db = await this._ready();
    if (!db) return this._fallback.pruneBlobs(activeShas);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_BLOBS);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        for (const sha of (keysReq.result || [])) {
          if (!activeShas.has(sha)) store.delete(sha);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('pruneBlobs failed'));
      tx.onabort = () => reject(tx.error || new Error('pruneBlobs aborted'));
    });
  }

  async getAllFiles() {
    const db = await this._ready();
    if (!db) return this._fallback.getAllFiles();
    const tx = db.transaction(STORE_FILES, 'readonly');
    return (await reqToPromise(tx.objectStore(STORE_FILES).getAll())) || [];
  }

  async putFiles(records) {
    if (!records || !records.length) return;
    const db = await this._ready();
    if (!db) return this._fallback.putFiles(records);
    const tx = db.transaction(STORE_FILES, 'readwrite');
    const store = tx.objectStore(STORE_FILES);
    const now = Date.now();
    for (const rec of records) {
      store.put({
        path: rec.path,
        content: String(rec.content ?? ''),
        version: rec.version ?? null,
        updatedAt: now
      });
    }
    await txDone(tx);
  }

  async deleteFile(path) {
    const db = await this._ready();
    if (!db) return this._fallback.deleteFile(path);
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).delete(path);
    await txDone(tx);
  }

  async getOutbox() {
    const db = await this._ready();
    if (!db) return this._fallback.getOutbox();
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const rows = (await reqToPromise(tx.objectStore(STORE_OUTBOX).getAll())) || [];
    return rows.sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
  }

  async enqueueOutbox({ path, content, commitMsg = '', expectedVersion = null }) {
    const db = await this._ready();
    if (!db) return this._fallback.enqueueOutbox({ path, content, commitMsg, expectedVersion });
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      let savedRec = null;
      const getReq = store.get(path);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        savedRec = {
          path,
          content: String(content ?? ''),
          commitMsg: commitMsg || prev?.commitMsg || '',
          expectedVersion: prev ? prev.expectedVersion : (expectedVersion ?? null),
          queuedAt: prev ? prev.queuedAt : Date.now(),
          updatedAt: Date.now(),
          attempts: prev ? prev.attempts : 0,
          lastError: ''
        };
        store.put(savedRec);
      };
      tx.oncomplete = () => resolve(savedRec);
      tx.onerror = () => reject(tx.error || new Error('enqueueOutbox failed'));
      tx.onabort = () => reject(tx.error || new Error('enqueueOutbox aborted'));
    });
  }

  async removeOutbox(path) {
    const db = await this._ready();
    if (!db) return this._fallback.removeOutbox(path);
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).delete(path);
    await txDone(tx);
  }

  async updateOutboxError(path, errMsg) {
    const db = await this._ready();
    if (!db) return this._fallback.updateOutboxError(path, errMsg);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      const getReq = store.get(path);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        if (prev) {
          prev.attempts = (prev.attempts || 0) + 1;
          prev.lastError = String(errMsg || '');
          prev.updatedAt = Date.now();
          store.put(prev);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('updateOutboxError failed'));
      tx.onabort = () => reject(tx.error || new Error('updateOutboxError aborted'));
    });
  }

  async clearAll() {
    const db = await this._ready();
    if (!db) return this._fallback.clearAll();
    const tx = db.transaction([STORE_BLOBS, STORE_FILES, STORE_OUTBOX], 'readwrite');
    tx.objectStore(STORE_BLOBS).clear();
    tx.objectStore(STORE_FILES).clear();
    tx.objectStore(STORE_OUTBOX).clear();
    await txDone(tx);
  }
}
