import type {
  AttachmentMeta,
  AuthStatus,
  DoctorReport,
  HealthInfo,
  Note,
  NoteGroup,
  NoteRevision,
  NoteSummary,
  Notebook,
  SearchHit,
  TagCount,
  VaultItemRecord,
  VaultKeysResponse,
  VaultRevisionRecord,
  VaultWrappedKey,
} from '../api/client';
import { tGlobal } from '../i18n';

const LOCAL_DB_NAME = 'motely-local-v1';
const LOCAL_DB_VERSION = 1;

const STORE_NOTEBOOKS = 'notebooks';
const STORE_GROUPS = 'groups';
const STORE_NOTES = 'notes';
const STORE_ATTACHMENTS = 'attachments';
const STORE_VAULT_KEYS = 'vault_keys';
const STORE_VAULT_ITEMS = 'vault_items';
const STORE_REVISIONS = 'revisions';
const STORE_META = 'meta';

export interface LocalStoredNote extends Note {
  deleted_at: number | null;
  dirty_sync?: boolean;
}

export interface LocalStoredVaultItem extends VaultItemRecord {
  dirty_sync?: boolean;
}

interface LocalAttachmentRecord {
  sha256: string;
  meta: AttachmentMeta;
  bytes: ArrayBuffer;
}

function openLocalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NOTEBOOKS)) {
        db.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_GROUPS)) {
        db.createObjectStore(STORE_GROUPS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_NOTES)) {
        db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
        db.createObjectStore(STORE_ATTACHMENTS, { keyPath: 'sha256' });
      }
      if (!db.objectStoreNames.contains(STORE_VAULT_KEYS)) {
        db.createObjectStore(STORE_VAULT_KEYS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_VAULT_ITEMS)) {
        db.createObjectStore(STORE_VAULT_ITEMS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_REVISIONS)) {
        db.createObjectStore(STORE_REVISIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local IndexedDB'));
  });
}

async function runTx<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  executor: (stores: Record<string, IDBObjectStore>) => Promise<T> | IDBRequest<T>,
): Promise<T> {
  const db = await openLocalDb();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const map: Record<string, IDBObjectStore> = {};
    for (const n of names) {
      map[n] = tx.objectStore(n);
    }
    tx.oncomplete = () => db.close();
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB transaction failed'));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB transaction aborted'));
    };
    try {
      const res = executor(map);
      if (res instanceof Promise) {
        res.then(resolve).catch(reject);
      } else {
        res.onsuccess = () => resolve(res.result);
        res.onerror = () => reject(res.error || new Error('IndexedDB request failed'));
      }
    } catch (e) {
      reject(e);
    }
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function extractTagsFromMarkdown(md: string): string[] {
  const tags = new Set<string>();
  const re = /(?:^|\s)#([\p{L}\p{N}_\-/]{1,32})/gu;
  for (const m of md.matchAll(re)) {
    tags.add(m[1]);
  }
  return [...tags];
}

function noteToSummary(note: LocalStoredNote): NoteSummary {
  const excerpt = note.is_locked
    ? tGlobal('crypto.encryptedWithVaultKey')
    : note.body_md
        .replace(/[#>*`\-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
  return {
    id: note.id,
    notebook_id: note.notebook_id,
    group_id: note.group_id ?? null,
    title: note.title,
    excerpt,
    is_locked: note.is_locked,
    title_hint: note.is_locked ? (note.title_hint ?? null) : null,
    pinned: note.pinned,
    version: note.version,
    updated_at: note.updated_at,
    tags: note.is_locked ? [] : note.tags,
    has_image: !note.is_locked && note.attachments.some((a) => a.is_image),
    has_file: !note.is_locked && note.attachments.some((a) => !a.is_image),
    can_edit: true,
    can_delete: true,
  };
}

function stripLocalFields(note: LocalStoredNote): Note {
  const { deleted_at: _d, dirty_sync: _s, ...rest } = note;
  return rest;
}

async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let seededPromise: Promise<void> | null = null;

/**
 * 确保本地单机库存在默认笔记本（收件箱 / 随记）
 */
export async function ensureLocalSeed(): Promise<void> {
  if (seededPromise) return seededPromise;
  seededPromise = (async () => {
    const existing = await runTx<Notebook[]>(STORE_NOTEBOOKS, 'readonly', (s) =>
      s[STORE_NOTEBOOKS].getAll(),
    );
    if (existing.length > 0) return;

    const defaults: Notebook[] = [
      { id: 'inbox', name: '收件箱', sort: 0, note_count: 0, scope: 'personal' },
      { id: 'notes', name: '随记', sort: 1, note_count: 0, scope: 'personal' },
    ];
    await runTx<void>(STORE_NOTEBOOKS, 'readwrite', async (s) => {
      for (const nb of defaults) {
        await reqPromise(s[STORE_NOTEBOOKS].put(nb));
      }
    });

    const seededFlag = await runTx<unknown>(STORE_META, 'readonly', (s) =>
      s[STORE_META].get('welcome_seeded'),
    );
    if (!seededFlag) {
      const now = Date.now();
      const welcomeNote: LocalStoredNote = {
        id: crypto.randomUUID(),
        notebook_id: 'inbox',
        group_id: null,
        title: '欢迎使用 Motely 单机离线版',
        body_md: [
          '当前处于 **纯本地单机模式**，您的所有笔记、附件与密码保险库数据均安全保存在本机存储中，无需注册或连接服务器即可随时使用。',
          '',
          '### 核心功能',
          '- **笔记管理**：支持 Markdown 编辑、笔记本与二级分组、置顶、标签 `#标签` 与本地全文检索。',
          '- **零知识加密**：支持对私密笔记上锁以及使用密码保险库（PBKDF2 + AES-256-GCM）。',
          '- **可选云同步**：如需多端同步，可在「设置 → 数据同步与服务端」中配置您的自建 Motely 服务器地址，并自由设置自动同步间隔。',
        ].join('\n'),
        is_locked: false,
        enc_nonce: null,
        title_hint: null,
        pinned: true,
        version: 1,
        created_at: now,
        updated_at: now,
        tags: ['使用指南'],
        attachments: [],
        can_edit: true,
        can_delete: true,
        deleted_at: null,
        dirty_sync: false,
      };
      await runTx<void>([STORE_NOTES, STORE_META], 'readwrite', async (s) => {
        await reqPromise(s[STORE_NOTES].put(welcomeNote));
        await reqPromise(s[STORE_META].put(true, 'welcome_seeded'));
      });
    }
  })().catch(() => {
    seededPromise = null;
  });
  return seededPromise;
}

export async function listDirtyLocalNotes(): Promise<LocalStoredNote[]> {
  const all = await runTx<LocalStoredNote[]>(STORE_NOTES, 'readonly', (s) =>
    s[STORE_NOTES].getAll(),
  );
  return all.filter((n) => Boolean(n.dirty_sync) && n.deleted_at === null);
}

export async function markLocalNoteSynced(id: string): Promise<void> {
  await runTx<void>(STORE_NOTES, 'readwrite', async (s) => {
    const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
    if (existing) {
      existing.dirty_sync = false;
      await reqPromise(s[STORE_NOTES].put(existing));
    }
  });
}

async function listActiveNotes(): Promise<LocalStoredNote[]> {
  const all = await runTx<LocalStoredNote[]>(STORE_NOTES, 'readonly', (s) =>
    s[STORE_NOTES].getAll(),
  );
  return all.filter((n) => n.deleted_at === null);
}

export const localApi = {
  health: async (): Promise<HealthInfo> => ({
    ok: true,
    version: 'local',
    demo: false,
    demo_passphrase: null,
  }),

  authStatus: async (): Promise<AuthStatus> => ({
    initialized: true,
    authenticated: true,
    totp_enabled: false,
    device_id: 'local-device',
    public_domain: null,
    family_enabled: false,
    has_multiple_users: false,
  }),

  notebooks: async (): Promise<Notebook[]> => {
    await ensureLocalSeed();
    const [nbs, notes] = await Promise.all([
      runTx<Notebook[]>(STORE_NOTEBOOKS, 'readonly', (s) => s[STORE_NOTEBOOKS].getAll()),
      listActiveNotes(),
    ]);
    const counts = new Map<string, number>();
    for (const n of notes) {
      counts.set(n.notebook_id, (counts.get(n.notebook_id) ?? 0) + 1);
    }
    return nbs
      .map((nb) => ({ ...nb, note_count: counts.get(nb.id) ?? 0 }))
      .sort((a, b) => a.sort - b.sort);
  },

  createNotebook: async (name: string): Promise<Notebook> => {
    const nbs = await localApi.notebooks();
    const nb: Notebook = {
      id: `nb-${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim(),
      sort: nbs.length,
      note_count: 0,
      scope: 'personal',
    };
    await runTx(STORE_NOTEBOOKS, 'readwrite', (s) => s[STORE_NOTEBOOKS].put(nb));
    return nb;
  },

  deleteNotebook: async (id: string): Promise<void> => {
    await runTx<void>([STORE_NOTEBOOKS, STORE_NOTES, STORE_GROUPS], 'readwrite', async (s) => {
      await reqPromise(s[STORE_NOTEBOOKS].delete(id));
      const notes = await reqPromise<LocalStoredNote[]>(s[STORE_NOTES].getAll());
      for (const n of notes) {
        if (n.notebook_id === id) {
          n.notebook_id = 'inbox';
          n.group_id = null;
          n.dirty_sync = true;
          await reqPromise(s[STORE_NOTES].put(n));
        }
      }
      const groups = await reqPromise<NoteGroup[]>(s[STORE_GROUPS].getAll());
      for (const g of groups) {
        if (g.notebook_id === id) {
          await reqPromise(s[STORE_GROUPS].delete(g.id));
        }
      }
    });
  },

  renameNotebook: async (id: string, name: string | null): Promise<Notebook> => {
    return runTx<Notebook>(STORE_NOTEBOOKS, 'readwrite', async (s) => {
      const nb = await reqPromise<Notebook | undefined>(s[STORE_NOTEBOOKS].get(id));
      if (!nb) throw new Error('笔记本不存在');
      nb.custom_name = name?.trim() || null;
      if (name && name.trim()) nb.name = name.trim();
      await reqPromise(s[STORE_NOTEBOOKS].put(nb));
      return nb;
    });
  },

  groups: async (notebook?: string): Promise<NoteGroup[]> => {
    const [groups, notes] = await Promise.all([
      runTx<NoteGroup[]>(STORE_GROUPS, 'readonly', (s) => s[STORE_GROUPS].getAll()),
      listActiveNotes(),
    ]);
    const counts = new Map<string, number>();
    for (const n of notes) {
      if (n.group_id) counts.set(n.group_id, (counts.get(n.group_id) ?? 0) + 1);
    }
    return groups
      .filter((g) => !notebook || g.notebook_id === notebook)
      .map((g) => ({ ...g, note_count: counts.get(g.id) ?? 0 }))
      .sort((a, b) => a.sort - b.sort);
  },

  createGroup: async (notebook_id: string, name: string, sort?: number): Promise<NoteGroup> => {
    const existing = await localApi.groups(notebook_id);
    const group: NoteGroup = {
      id: `grp-${crypto.randomUUID().slice(0, 8)}`,
      notebook_id,
      name: name.trim(),
      sort: sort ?? existing.length,
      collapsed: false,
      note_count: 0,
    };
    await runTx(STORE_GROUPS, 'readwrite', (s) => s[STORE_GROUPS].put(group));
    return group;
  },

  updateGroup: async (
    id: string,
    patch: { name?: string; sort?: number; collapsed?: boolean },
  ): Promise<NoteGroup> => {
    return runTx<NoteGroup>(STORE_GROUPS, 'readwrite', async (s) => {
      const g = await reqPromise<NoteGroup | undefined>(s[STORE_GROUPS].get(id));
      if (!g) throw new Error('分组不存在');
      if (patch.name !== undefined) g.name = patch.name.trim();
      if (patch.sort !== undefined) g.sort = patch.sort;
      if (patch.collapsed !== undefined) g.collapsed = patch.collapsed;
      await reqPromise(s[STORE_GROUPS].put(g));
      return g;
    });
  },

  deleteGroup: async (id: string): Promise<void> => {
    await runTx<void>([STORE_GROUPS, STORE_NOTES], 'readwrite', async (s) => {
      await reqPromise(s[STORE_GROUPS].delete(id));
      const notes = await reqPromise<LocalStoredNote[]>(s[STORE_NOTES].getAll());
      for (const n of notes) {
        if (n.group_id === id) {
          n.group_id = null;
          n.dirty_sync = true;
          await reqPromise(s[STORE_NOTES].put(n));
        }
      }
    });
  },

  reorderGroups: async (_notebook_id: string, ids: string[]): Promise<NoteGroup[]> => {
    return runTx<NoteGroup[]>(STORE_GROUPS, 'readwrite', async (s) => {
      const all = await reqPromise<NoteGroup[]>(s[STORE_GROUPS].getAll());
      const map = new Map(all.map((g) => [g.id, g]));
      for (let i = 0; i < ids.length; i++) {
        const g = map.get(ids[i]);
        if (g) {
          g.sort = i;
          await reqPromise(s[STORE_GROUPS].put(g));
        }
      }
      return all.sort((a, b) => a.sort - b.sort);
    });
  },

  tags: async (): Promise<TagCount[]> => {
    const notes = await listActiveNotes();
    const counts = new Map<string, number>();
    for (const n of notes) {
      if (n.is_locked) continue;
      for (const tag of n.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count);
  },

  trash: async (): Promise<NoteSummary[]> => {
    const all = await runTx<LocalStoredNote[]>(STORE_NOTES, 'readonly', (s) =>
      s[STORE_NOTES].getAll(),
    );
    return all
      .filter((n) => n.deleted_at !== null)
      .sort((a, b) => (b.deleted_at ?? 0) - (a.deleted_at ?? 0))
      .map(noteToSummary);
  },

  bootstrap: async () => {
    const [notebooks, groups, tags, notes] = await Promise.all([
      localApi.notebooks(),
      localApi.groups(),
      localApi.tags(),
      localApi.notes(),
    ]);
    return {
      notebooks,
      groups,
      tags,
      notes,
      trash_count: (await localApi.trash()).length,
    };
  },

  notes: async (params?: {
    notebook?: string;
    group?: string;
    tag?: string;
    pinned?: boolean;
  }): Promise<NoteSummary[]> => {
    await ensureLocalSeed();
    let list = await listActiveNotes();
    if (params?.notebook) list = list.filter((n) => n.notebook_id === params.notebook);
    if (params?.group) list = list.filter((n) => n.group_id === params.group);
    if (params?.tag) list = list.filter((n) => !n.is_locked && n.tags.includes(params.tag!));
    if (params?.pinned) list = list.filter((n) => n.pinned);
    return list
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updated_at - a.updated_at;
      })
      .map(noteToSummary);
  },

  getNote: async (id: string): Promise<Note> => {
    const rec = await runTx<LocalStoredNote | undefined>(STORE_NOTES, 'readonly', (s) =>
      s[STORE_NOTES].get(id),
    );
    if (!rec || rec.deleted_at !== null) {
      throw new Error('笔记不存在');
    }
    return stripLocalFields(rec);
  },

  createNote: async (
    notebook_id: string,
    title: string,
    body_md: string,
    group_id?: string | null,
  ): Promise<Note> => {
    await ensureLocalSeed();
    const now = Date.now();
    const shas = [...new Set([...body_md.matchAll(/attachment:\/\/([a-f0-9]{64})/g)].map((m) => m[1]))];
    const attachments: AttachmentMeta[] = [];
    for (const sha of shas) {
      const att = await runTx<LocalAttachmentRecord | undefined>(STORE_ATTACHMENTS, 'readonly', (s) =>
        s[STORE_ATTACHMENTS].get(sha),
      );
      if (att) attachments.push(att.meta);
    }
    const note: LocalStoredNote = {
      id: crypto.randomUUID(),
      notebook_id: notebook_id || 'inbox',
      group_id: group_id ?? null,
      title,
      body_md,
      is_locked: false,
      enc_nonce: null,
      title_hint: null,
      pinned: false,
      version: 1,
      created_at: now,
      updated_at: now,
      tags: extractTagsFromMarkdown(body_md),
      attachments,
      can_edit: true,
      can_delete: true,
      deleted_at: null,
      dirty_sync: true,
    };
    await runTx(STORE_NOTES, 'readwrite', (s) => s[STORE_NOTES].put(note));
    return stripLocalFields(note);
  },

  updateNote: async (
    id: string,
    patch: {
      title?: string;
      body_md?: string;
      notebook_id?: string;
      group_id?: string | null;
      pinned?: boolean;
      enc_nonce?: string | null;
      title_hint?: string | null;
      base_version?: number;
      visibility?: string;
    },
  ): Promise<Note> => {
    return runTx<Note>([STORE_NOTES, STORE_REVISIONS, STORE_ATTACHMENTS], 'readwrite', async (s) => {
      const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
      if (!existing || existing.deleted_at !== null) throw new Error('笔记不存在');

      // 保存历史版本快照
      const rev: NoteRevision = {
        id: crypto.randomUUID(),
        note_id: id,
        body_md: existing.body_md,
        created_at: existing.updated_at,
      };
      await reqPromise(s[STORE_REVISIONS].put(rev));

      if (patch.title !== undefined) existing.title = patch.title;
      if (patch.body_md !== undefined) {
        existing.body_md = patch.body_md;
        if (!existing.is_locked) {
          existing.tags = extractTagsFromMarkdown(patch.body_md);
          const shas = [
            ...new Set([...patch.body_md.matchAll(/attachment:\/\/([a-f0-9]{64})/g)].map((m) => m[1])),
          ];
          const attachments: AttachmentMeta[] = [];
          for (const sha of shas) {
            const att = await reqPromise<LocalAttachmentRecord | undefined>(
              s[STORE_ATTACHMENTS].get(sha),
            );
            if (att) attachments.push(att.meta);
          }
          existing.attachments = attachments;
        }
      }
      if (patch.notebook_id !== undefined) existing.notebook_id = patch.notebook_id;
      if (patch.group_id !== undefined) existing.group_id = patch.group_id;
      if (patch.pinned !== undefined) existing.pinned = patch.pinned;
      if (patch.enc_nonce !== undefined) existing.enc_nonce = patch.enc_nonce;
      if (patch.title_hint !== undefined) existing.title_hint = patch.title_hint;
      existing.version += 1;
      existing.updated_at = Date.now();
      existing.dirty_sync = true;

      await reqPromise(s[STORE_NOTES].put(existing));
      return stripLocalFields(existing);
    });
  },

  lockNote: async (
    id: string,
    payload: {
      title: string;
      ciphertext_b64: string;
      enc_nonce: string;
      base_version: number;
      title_hint?: string | null;
    },
  ): Promise<Note> => {
    return runTx<Note>(STORE_NOTES, 'readwrite', async (s) => {
      const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
      if (!existing) throw new Error('笔记不存在');
      existing.is_locked = true;
      existing.title = payload.title;
      existing.body_md = payload.ciphertext_b64;
      existing.enc_nonce = payload.enc_nonce;
      existing.title_hint = payload.title_hint ?? null;
      existing.tags = [];
      existing.version += 1;
      existing.updated_at = Date.now();
      existing.dirty_sync = true;
      await reqPromise(s[STORE_NOTES].put(existing));
      return stripLocalFields(existing);
    });
  },

  unlockNote: async (
    id: string,
    payload: { title: string; body_md: string; base_version: number },
  ): Promise<Note> => {
    return runTx<Note>(STORE_NOTES, 'readwrite', async (s) => {
      const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
      if (!existing) throw new Error('笔记不存在');
      existing.is_locked = false;
      existing.title = payload.title;
      existing.body_md = payload.body_md;
      existing.enc_nonce = null;
      existing.title_hint = null;
      existing.tags = extractTagsFromMarkdown(payload.body_md);
      existing.version += 1;
      existing.updated_at = Date.now();
      existing.dirty_sync = true;
      await reqPromise(s[STORE_NOTES].put(existing));
      return stripLocalFields(existing);
    });
  },

  deleteNote: async (id: string): Promise<void> => {
    await runTx<void>(STORE_NOTES, 'readwrite', async (s) => {
      const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
      if (existing) {
        existing.deleted_at = Date.now();
        await reqPromise(s[STORE_NOTES].put(existing));
      }
    });
  },

  restoreNote: async (id: string): Promise<void> => {
    await runTx<void>(STORE_NOTES, 'readwrite', async (s) => {
      const existing = await reqPromise<LocalStoredNote | undefined>(s[STORE_NOTES].get(id));
      if (existing) {
        existing.deleted_at = null;
        existing.updated_at = Date.now();
        await reqPromise(s[STORE_NOTES].put(existing));
      }
    });
  },

  purgeNote: async (id: string): Promise<void> => {
    await runTx(STORE_NOTES, 'readwrite', (s) => s[STORE_NOTES].delete(id));
  },

  revisions: async (id: string): Promise<NoteRevision[]> => {
    const all = await runTx<NoteRevision[]>(STORE_REVISIONS, 'readonly', (s) =>
      s[STORE_REVISIONS].getAll(),
    );
    return all
      .filter((r) => r.note_id === id)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, 30);
  },

  restoreRevision: async (id: string, revId: string): Promise<Note> => {
    const rev = await runTx<NoteRevision | undefined>(STORE_REVISIONS, 'readonly', (s) =>
      s[STORE_REVISIONS].get(revId),
    );
    if (!rev) throw new Error('历史版本不存在');
    return localApi.updateNote(id, { body_md: rev.body_md });
  },

  search: async (q: string): Promise<SearchHit[]> => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    const notes = await listActiveNotes();
    const hits: SearchHit[] = [];
    for (const n of notes) {
      if (n.is_locked) continue;
      const titleMatch = n.title.toLowerCase().includes(needle);
      const lines = n.body_md.split('\n');
      let matchLine = -1;
      let snippet = '';
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(needle)) {
          matchLine = i + 1;
          snippet = lines[i].trim().slice(0, 120);
          break;
        }
      }
      if (titleMatch || matchLine > 0) {
        hits.push({
          note_id: n.id,
          notebook_id: n.notebook_id,
          title: n.title,
          heading: '',
          line_no: matchLine > 0 ? matchLine : 1,
          snippet: snippet || n.title,
          score: titleMatch ? 2 : 1,
        });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  },

  attachmentMeta: async (sha256: string): Promise<AttachmentMeta> => {
    const rec = await runTx<LocalAttachmentRecord | undefined>(STORE_ATTACHMENTS, 'readonly', (s) =>
      s[STORE_ATTACHMENTS].get(sha256),
    );
    if (!rec) throw new Error('本地附件不存在');
    return rec.meta;
  },

  uploadAttachment: async (file: File): Promise<AttachmentMeta> => {
    const bytes = await file.arrayBuffer();
    const sha256 = await computeSha256Hex(bytes);
    const mime = file.type || 'application/octet-stream';
    const meta: AttachmentMeta = {
      sha256,
      orig_name: file.name || 'attachment.bin',
      mime,
      is_image: mime.startsWith('image/'),
      e2ee: false,
      enc_nonce: null,
      size: bytes.byteLength,
      created_at: Date.now(),
    };
    await runTx(STORE_ATTACHMENTS, 'readwrite', (s) =>
      s[STORE_ATTACHMENTS].put({ sha256, meta, bytes }),
    );
    return meta;
  },

  uploadE2eeAttachment: async (
    blob: Blob,
    origName: string,
    origMime: string,
    encNonceHex: string,
  ): Promise<AttachmentMeta> => {
    const bytes = await blob.arrayBuffer();
    const sha256 = await computeSha256Hex(bytes);
    const meta: AttachmentMeta = {
      sha256,
      orig_name: origName,
      mime: origMime || 'application/octet-stream',
      is_image: origMime.startsWith('image/'),
      e2ee: true,
      enc_nonce: encNonceHex,
      size: bytes.byteLength,
      created_at: Date.now(),
    };
    await runTx(STORE_ATTACHMENTS, 'readwrite', (s) =>
      s[STORE_ATTACHMENTS].put({ sha256, meta, bytes }),
    );
    return meta;
  },

  fetchAttachmentBytes: async (sha256: string): Promise<ArrayBuffer> => {
    const rec = await runTx<LocalAttachmentRecord | undefined>(STORE_ATTACHMENTS, 'readonly', (s) =>
      s[STORE_ATTACHMENTS].get(sha256),
    );
    if (!rec) throw new Error('本地附件不存在');
    return rec.bytes;
  },

  vaultKeys: async (): Promise<VaultKeysResponse> => {
    const [keys, items] = await Promise.all([
      runTx<VaultWrappedKey[]>(STORE_VAULT_KEYS, 'readonly', (s) => s[STORE_VAULT_KEYS].getAll()),
      runTx<LocalStoredVaultItem[]>(STORE_VAULT_ITEMS, 'readonly', (s) =>
        s[STORE_VAULT_ITEMS].getAll(),
      ),
    ]);
    return {
      initialized: keys.length > 0,
      keys,
      item_count: items.filter((i) => i.deleted_at === null).length,
    };
  },

  vaultInit: async (keys: VaultWrappedKey[]): Promise<void> => {
    await runTx<void>(STORE_VAULT_KEYS, 'readwrite', async (s) => {
      await reqPromise(s[STORE_VAULT_KEYS].clear());
      for (const k of keys) {
        await reqPromise(s[STORE_VAULT_KEYS].put(k));
      }
    });
  },

  vaultUpdateKeys: async (keys: VaultWrappedKey[]): Promise<void> => {
    await localApi.vaultInit(keys);
  },

  vaultItems: async (trash = false): Promise<VaultItemRecord[]> => {
    const all = await runTx<LocalStoredVaultItem[]>(STORE_VAULT_ITEMS, 'readonly', (s) =>
      s[STORE_VAULT_ITEMS].getAll(),
    );
    return all
      .filter((i) => (trash ? i.deleted_at !== null : i.deleted_at === null))
      .sort((a, b) => b.updated_at - a.updated_at);
  },

  createVaultItem: async (payload: {
    id?: string;
    ciphertext_hex: string;
    nonce_hex: string;
  }): Promise<VaultItemRecord> => {
    const item: LocalStoredVaultItem = {
      id: payload.id || crypto.randomUUID(),
      ciphertext_hex: payload.ciphertext_hex,
      nonce_hex: payload.nonce_hex,
      version: 1,
      sync_seq: 0,
      updated_at: Date.now(),
      deleted_at: null,
      dirty_sync: true,
    };
    await runTx(STORE_VAULT_ITEMS, 'readwrite', (s) => s[STORE_VAULT_ITEMS].put(item));
    return item;
  },

  updateVaultItem: async (
    id: string,
    payload: { ciphertext_hex: string; nonce_hex: string },
  ): Promise<VaultItemRecord> => {
    return runTx<VaultItemRecord>(STORE_VAULT_ITEMS, 'readwrite', async (s) => {
      const item = await reqPromise<LocalStoredVaultItem | undefined>(s[STORE_VAULT_ITEMS].get(id));
      if (!item) throw new Error('保险库条目不存在');
      item.ciphertext_hex = payload.ciphertext_hex;
      item.nonce_hex = payload.nonce_hex;
      item.version += 1;
      item.updated_at = Date.now();
      item.dirty_sync = true;
      await reqPromise(s[STORE_VAULT_ITEMS].put(item));
      return item;
    });
  },

  deleteVaultItem: async (id: string): Promise<void> => {
    await runTx<void>(STORE_VAULT_ITEMS, 'readwrite', async (s) => {
      const item = await reqPromise<LocalStoredVaultItem | undefined>(s[STORE_VAULT_ITEMS].get(id));
      if (item) {
        item.deleted_at = Date.now();
        await reqPromise(s[STORE_VAULT_ITEMS].put(item));
      }
    });
  },

  restoreVaultItem: async (id: string): Promise<void> => {
    await runTx<void>(STORE_VAULT_ITEMS, 'readwrite', async (s) => {
      const item = await reqPromise<LocalStoredVaultItem | undefined>(s[STORE_VAULT_ITEMS].get(id));
      if (item) {
        item.deleted_at = null;
        item.updated_at = Date.now();
        await reqPromise(s[STORE_VAULT_ITEMS].put(item));
      }
    });
  },

  purgeVaultItem: async (id: string): Promise<void> => {
    await runTx(STORE_VAULT_ITEMS, 'readwrite', (s) => s[STORE_VAULT_ITEMS].delete(id));
  },

  vaultItemRevisions: async (_id: string): Promise<VaultRevisionRecord[]> => [],

  doctor: async (): Promise<DoctorReport> => {
    const [notes, items, revs, atts] = await Promise.all([
      listActiveNotes(),
      localApi.vaultItems(false),
      runTx<NoteRevision[]>(STORE_REVISIONS, 'readonly', (s) => s[STORE_REVISIONS].getAll()),
      runTx<LocalAttachmentRecord[]>(STORE_ATTACHMENTS, 'readonly', (s) =>
        s[STORE_ATTACHMENTS].getAll(),
      ),
    ]);
    return {
      sqlcipher_ok: true,
      integrity: 'ok (local IndexedDB)',
      notes_count: notes.length,
      locked_notes_count: notes.filter((n) => n.is_locked).length,
      vault_items_count: items.length,
      revisions_count: revs.length,
      fts_blocks: notes.length,
      attachments_count: atts.length,
      orphan_attachments_count: 0,
      attachments_dir_ok: true,
    };
  },

  downloadExportJson: async (): Promise<string> => {
    const [notebooks, groups, notes, items] = await Promise.all([
      localApi.notebooks(),
      localApi.groups(),
      listActiveNotes(),
      localApi.vaultItems(false),
    ]);
    return JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        mode: 'local-standalone',
        notebooks,
        groups,
        notes: notes.map(stripLocalFields),
        vault_items: items,
      },
      null,
      2,
    );
  },
};
