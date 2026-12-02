import type { Note, Notebook, NoteSummary } from '../api/client';

const DB_NAME = 'motely-offline-v1';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_NOTES = 'notes_cache';
const STORE_OUTBOX = 'outbox';

export interface OutboxCaptureItem {
  id: string;
  title: string;
  body_md: string;
  created_at: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
      if (!db.objectStoreNames.contains(STORE_NOTES)) {
        db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request error'));
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
}

export async function saveNotebooksCache(notebooks: Notebook[]): Promise<void> {
  try {
    await withStore(STORE_META, 'readwrite', (s) => s.put(notebooks, 'notebooks'));
  } catch {
    /* ignore cache error */
  }
}

export async function loadNotebooksCache(): Promise<Notebook[]> {
  try {
    const res = await withStore<Notebook[] | undefined>(STORE_META, 'readonly', (s) => s.get('notebooks'));
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

export async function saveNotesListCache(list: NoteSummary[]): Promise<void> {
  try {
    await withStore(STORE_META, 'readwrite', (s) => s.put(list, 'notes_list'));
  } catch {
    /* ignore cache error */
  }
}

export async function loadNotesListCache(): Promise<NoteSummary[]> {
  try {
    const res = await withStore<NoteSummary[] | undefined>(STORE_META, 'readonly', (s) => s.get('notes_list'));
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

/// 安全边界：仅缓存未上锁的普通笔记；已上锁私密笔记绝不写入浏览器离线缓存
export async function cachePlainNote(note: Note): Promise<void> {
  if (note.is_locked) return;
  try {
    await withStore(STORE_NOTES, 'readwrite', (s) => s.put(note));
  } catch {
    /* ignore cache error */
  }
}

export async function loadCachedNote(id: string): Promise<Note | null> {
  try {
    const note = await withStore<Note | undefined>(STORE_NOTES, 'readonly', (s) => s.get(id));
    if (!note || note.is_locked) return null;
    return note;
  } catch {
    return null;
  }
}

export async function clearAllOfflineCache(): Promise<void> {
  try {
    const db = await openDb();
    await Promise.all([
      new Promise<void>((resolve) => {
        const tx = db.transaction([STORE_META, STORE_NOTES, STORE_OUTBOX], 'readwrite');
        tx.objectStore(STORE_META).clear();
        tx.objectStore(STORE_NOTES).clear();
        tx.objectStore(STORE_OUTBOX).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      }),
    ]);
    db.close();
  } catch {
    /* ignore */
  }
}

export async function enqueueOutbox(item: OutboxCaptureItem): Promise<void> {
  await withStore(STORE_OUTBOX, 'readwrite', (s) => s.put(item));
}

export async function listOutbox(): Promise<OutboxCaptureItem[]> {
  try {
    const items = await withStore<OutboxCaptureItem[]>(STORE_OUTBOX, 'readonly', (s) => s.getAll());
    return Array.isArray(items) ? items.sort((a, b) => a.created_at - b.created_at) : [];
  } catch {
    return [];
  }
}

export async function removeOutboxItem(id: string): Promise<void> {
  await withStore(STORE_OUTBOX, 'readwrite', (s) => s.delete(id));
}
