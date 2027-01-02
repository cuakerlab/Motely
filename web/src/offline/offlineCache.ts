import type { Note, NoteGroup, Notebook, NoteSummary, SyncGroupDelta, SyncNoteDelta } from '../api/client';
import { tGlobal } from '../i18n';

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

export interface SyncCursorState {
  noteCursor: number;
  vaultCursor: number;
  groupCursor: number;
  lastSyncedAt: number;
}

const DEFAULT_CURSOR: SyncCursorState = {
  noteCursor: 0,
  vaultCursor: 0,
  groupCursor: 0,
  lastSyncedAt: 0,
};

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

export async function saveGroupsCache(groups: NoteGroup[]): Promise<void> {
  try {
    await withStore(STORE_META, 'readwrite', (s) => s.put(groups, 'groups'));
  } catch {
    /* ignore cache error */
  }
}

export async function loadGroupsCache(): Promise<NoteGroup[]> {
  try {
    const res = await withStore<NoteGroup[] | undefined>(STORE_META, 'readonly', (s) => s.get('groups'));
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

export async function removeCachedNote(id: string): Promise<void> {
  try {
    await withStore(STORE_NOTES, 'readwrite', (s) => s.delete(id));
  } catch {
    /* ignore cache error */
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

export async function loadSyncCursor(): Promise<SyncCursorState> {
  try {
    const res = await withStore<SyncCursorState | undefined>(STORE_META, 'readonly', (s) =>
      s.get('sync_cursor'),
    );
    if (res && typeof res.noteCursor === 'number' && typeof res.vaultCursor === 'number') {
      return { ...DEFAULT_CURSOR, ...res, groupCursor: res.groupCursor ?? 0 };
    }
    return { ...DEFAULT_CURSOR };
  } catch {
    return { ...DEFAULT_CURSOR };
  }
}

export async function saveSyncCursor(cursor: SyncCursorState): Promise<void> {
  try {
    await withStore(STORE_META, 'readwrite', (s) => s.put(cursor, 'sync_cursor'));
  } catch {
    /* ignore cache error */
  }
}

function deltaToSummary(delta: SyncNoteDelta): NoteSummary {
  const excerpt = delta.is_locked
    ? tGlobal('crypto.encryptedWithVaultKey')
    : delta.body_md
        .replace(/[#>*`\-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
  const hasImage = !delta.is_locked && delta.attachments.some((a) => a.is_image);
  const hasFile = !delta.is_locked && delta.attachments.some((a) => !a.is_image);
  return {
    id: delta.id,
    notebook_id: delta.notebook_id,
    group_id: delta.group_id ?? null,
    title: delta.title,
    excerpt,
    is_locked: delta.is_locked,
    title_hint: delta.is_locked ? (delta.title_hint ?? null) : null,
    pinned: delta.pinned,
    version: delta.version,
    updated_at: delta.updated_at,
    tags: delta.is_locked ? [] : delta.tags,
    has_image: hasImage,
    has_file: hasFile,
  };
}

/// 将服务端增量变更同步到 IndexedDB 离线缓存；已删除或上锁的笔记立即移出明文缓存
export async function applyNoteDeltasToCache(deltas: SyncNoteDelta[]): Promise<void> {
  if (!deltas.length) return;
  try {
    const currentList = await loadNotesListCache();
    const listMap = new Map<string, NoteSummary>(currentList.map((n) => [n.id, n]));
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_NOTES, STORE_META], 'readwrite');
      const noteStore = tx.objectStore(STORE_NOTES);
      const metaStore = tx.objectStore(STORE_META);

      for (const d of deltas) {
        if (d.deleted_at !== null) {
          noteStore.delete(d.id);
          listMap.delete(d.id);
          continue;
        }
        listMap.set(d.id, deltaToSummary(d));
        if (d.is_locked) {
          noteStore.delete(d.id);
        } else {
          const plainNote: Note = {
            id: d.id,
            notebook_id: d.notebook_id,
            group_id: d.group_id ?? null,
            title: d.title,
            body_md: d.body_md,
            is_locked: false,
            enc_nonce: d.enc_nonce,
            pinned: d.pinned,
            version: d.version,
            created_at: d.created_at,
            updated_at: d.updated_at,
            tags: d.tags,
            attachments: d.attachments,
          };
          noteStore.put(plainNote);
        }
      }

      const sortedList = [...listMap.values()].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updated_at - a.updated_at;
      });
      metaStore.put(sortedList, 'notes_list');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    /* ignore cache error */
  }
}

/** 将分组增量合并进离线缓存；墓碑直接移除 */
export async function applyGroupDeltasToCache(deltas: SyncGroupDelta[]): Promise<void> {
  if (!deltas.length) return;
  try {
    const current = await loadGroupsCache();
    const map = new Map<string, NoteGroup>(current.map((g) => [g.id, g]));
    for (const d of deltas) {
      if (d.deleted_at !== null) {
        map.delete(d.id);
        continue;
      }
      map.set(d.id, {
        id: d.id,
        notebook_id: d.notebook_id,
        name: d.name,
        sort: d.sort,
        collapsed: d.collapsed,
        note_count: map.get(d.id)?.note_count ?? 0,
      });
    }
    const sorted = [...map.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
    await saveGroupsCache(sorted);
  } catch {
    /* ignore cache error */
  }
}
