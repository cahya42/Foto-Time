import { store } from '../context';

const KEY = 'sync:queue';

export interface SyncQueueItem {
  id: string;
  createdAt: number;
  type: 'backup' | 'photo-meta';
  payload: string;
  attempts: number;
  status: 'pending' | 'done' | 'failed';
  lastError: string;
}

class SyncQueue {
  private items: SyncQueueItem[] = [];
  private loaded = false;
  private processing = false;

  async init(): Promise<void> {
    if (this.loaded) return;
    const v = await store.kvGet<SyncQueueItem[]>(KEY);
    this.items = Array.isArray(v) ? v : [];
    this.loaded = true;
    if (navigator.onLine) void this.process();
    window.addEventListener('online', () => void this.process());
  }

  async list(): Promise<SyncQueueItem[]> {
    await this.init();
    return [...this.items];
  }

  async enqueue(type: SyncQueueItem['type'], payload: unknown): Promise<SyncQueueItem> {
    await this.init();
    const item: SyncQueueItem = {
      id: `sq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      type,
      payload: JSON.stringify(payload),
      attempts: 0,
      status: 'pending',
      lastError: '',
    };
    this.items.unshift(item);
    await this.persist();
    void this.process();
    return item;
  }

  async process(): Promise<{ done: number; failed: number }> {
    await this.init();
    if (this.processing) return { done: 0, failed: 0 };
    this.processing = true;
    let done = 0; let failed = 0;
    try {
      const endpoint = store.settings.syncEndpoint?.trim();
      for (const item of this.items) {
        if (item.status !== 'pending') continue;
        if (!endpoint) { item.status = 'failed'; item.lastError = 'Endpoint sync belum diatur.'; failed++; continue; }
        item.attempts++;
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: item.type, payload: JSON.parse(item.payload), sentAt: new Date().toISOString() }),
            signal: AbortSignal.timeout(15000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          item.status = 'done';
          item.lastError = '';
          done++;
        } catch (e) {
          item.status = item.attempts >= 5 ? 'failed' : 'pending';
          item.lastError = (e as Error).message;
          if (item.status === 'failed') failed++;
        }
      }
      await this.persist();
    } finally {
      this.processing = false;
    }
    return { done, failed };
  }

  async clearDone(): Promise<void> {
    await this.init();
    this.items = this.items.filter((x) => x.status !== 'done');
    await this.persist();
  }

  private async persist(): Promise<void> {
    await store.kvSet(KEY, this.items);
  }
}

export const syncQueue = new SyncQueue();
