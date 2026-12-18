/**
 * Where collected sessions and samples live in the browser.
 *
 * IndexedDB is used because a few thousand samples (several MB) won't fit in
 * localStorage's ~5 MB limit. Every IndexedDB call is wrapped in try/catch; if
 * IndexedDB is unavailable or fails (private browsing, disk full, blocked), the
 * store silently switches to memory and `persistent` becomes false, so the page
 * can tell the user to export. JSON export/import is the durable backup.
 */

import { emptyDataset, mergeDatasets, type Dataset, type Sample, type SessionMeta } from './dataset';

const DB_NAME = 'bat-mode';
const DB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class DataStore {
  private db: IDBDatabase | null = null;
  private memSessions = new Map<string, SessionMeta>();
  private memSamples = new Map<string, Sample>();
  persistent = false;
  lastError: string | null = null;

  static async open(): Promise<DataStore> {
    const s = new DataStore();
    try {
      if (typeof indexedDB === 'undefined') throw new Error('IndexedDB not available');
      s.db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, DB_VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('samples')) {
            const st = db.createObjectStore('samples', { keyPath: 'id' });
            st.createIndex('sessionId', 'sessionId');
          }
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.onblocked = () => reject(new Error('IndexedDB blocked by another tab'));
      });
      s.persistent = true;
    } catch (err) {
      s.fail(err);
    }
    return s;
  }

  private fail(err: unknown): void {
    this.lastError = err instanceof Error ? err.message : String(err);
    console.warn('[bat-mode] storage falling back to memory:', this.lastError);
    this.db = null;
    this.persistent = false;
  }

  private async put(store: 'sessions' | 'samples', value: SessionMeta | Sample): Promise<void> {
    if (store === 'sessions') this.memSessions.set(value.id, value as SessionMeta);
    else this.memSamples.set(value.id, value as Sample);
    if (!this.db) return;
    try {
      const tx = this.db.transaction(store, 'readwrite');
      await req(tx.objectStore(store).put(value));
    } catch (err) {
      this.fail(err);
    }
  }

  async saveSession(s: SessionMeta): Promise<void> {
    await this.put('sessions', s);
  }

  async addSample(s: Sample): Promise<void> {
    await this.put('samples', s);
  }

  async deleteSample(id: string): Promise<void> {
    this.memSamples.delete(id);
    if (!this.db) return;
    try {
      await req(this.db.transaction('samples', 'readwrite').objectStore('samples').delete(id));
    } catch (err) {
      this.fail(err);
    }
  }

  async deleteSession(id: string): Promise<void> {
    const samples = await this.getSamples(id);
    for (const s of samples) await this.deleteSample(s.id);
    this.memSessions.delete(id);
    if (!this.db) return;
    try {
      await req(this.db.transaction('sessions', 'readwrite').objectStore('sessions').delete(id));
    } catch (err) {
      this.fail(err);
    }
  }

  async getSessions(): Promise<SessionMeta[]> {
    if (this.db) {
      try {
        const all = await req(this.db.transaction('sessions').objectStore('sessions').getAll() as IDBRequest<SessionMeta[]>);
        for (const s of all) this.memSessions.set(s.id, s);
      } catch (err) {
        this.fail(err);
      }
    }
    return [...this.memSessions.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async getSamples(sessionId?: string): Promise<Sample[]> {
    if (this.db) {
      try {
        const st = this.db.transaction('samples').objectStore('samples');
        const all = await req(
          (sessionId ? st.index('sessionId').getAll(sessionId) : st.getAll()) as IDBRequest<Sample[]>,
        );
        for (const s of all) this.memSamples.set(s.id, s);
      } catch (err) {
        this.fail(err);
      }
    }
    const xs = [...this.memSamples.values()];
    return (sessionId ? xs.filter((s) => s.sessionId === sessionId) : xs).sort((a, b) => a.t - b.t);
  }

  async exportDataset(sessionIds?: string[]): Promise<Dataset> {
    const sessions = (await this.getSessions()).filter((s) => !sessionIds || sessionIds.includes(s.id));
    const ids = new Set(sessions.map((s) => s.id));
    const samples = (await this.getSamples()).filter((s) => ids.has(s.sessionId));
    return { ...emptyDataset(), sessions, samples };
  }

  /** Add everything from an imported dataset that isn't already stored. */
  async importDataset(d: Dataset): Promise<{ sessions: number; samples: number; duplicates: number }> {
    const current = await this.exportDataset();
    const { dataset, duplicates } = mergeDatasets(current, d);
    const haveS = new Set(current.sessions.map((s) => s.id));
    const haveX = new Set(current.samples.map((s) => s.id));
    let ns = 0;
    let nx = 0;
    for (const s of dataset.sessions) if (!haveS.has(s.id)) { await this.saveSession(s); ns++; }
    for (const x of dataset.samples) if (!haveX.has(x.id)) { await this.addSample(x); nx++; }
    return { sessions: ns, samples: nx, duplicates };
  }
}
