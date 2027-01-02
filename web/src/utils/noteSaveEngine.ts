/**
 * 私密笔记「标题线索」：上锁后服务端标题统一为占位符，列表里多条私密笔记无法区分。
 * 这里从明文标题截取一段短线索（与后端 MAX_TITLE_HINT_CHARS 对齐），随上锁请求一起提交。
 * 真实标题与正文仍然只存在于本机密文中，服务端仅保存这条被用户授权保留的片段。
 */
export const MAX_TITLE_HINT_CHARS = 60;

const LEGACY_LOCKED_PLACEHOLDERS = new Set([
  '🔒 私密笔记',
  '🔒 Private Note',
  '🔒 锁定',
  '私密笔记',
  'Private Note',
]);

/**
 * 解析私密笔记在列表与标题栏的展示名称：
 * 优先保留真实标题（排除历史占位符），其次使用 title_hint，均为空时返回 null 由调用方回退默认文案。
 */
export function resolveLockedNoteTitle(
  title?: string | null,
  titleHint?: string | null,
): string | null {
  const cleanTitle = (title || '').trim();
  if (cleanTitle && !LEGACY_LOCKED_PLACEHOLDERS.has(cleanTitle)) {
    return cleanTitle;
  }
  const cleanHint = (titleHint || '').trim();
  if (cleanHint) {
    return cleanHint;
  }
  return null;
}

export function noteTitleHint(title: string): string | undefined {
  const trimmed = title.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  return chars.length > MAX_TITLE_HINT_CHARS ? chars.slice(0, MAX_TITLE_HINT_CHARS).join('') : trimmed;
}

/**
 * 笔记内容同步指纹（双 32-bit FNV-1a + 字节长度，确定性且无 async 竞态）
 */
export function computeNoteHash(
  noteId: string,
  title: string,
  bodyMd: string,
  isLocked: boolean,
): string {
  const input = `${noteId}\u0000${isLocked ? '1' : '0'}\u0000${title}\u0000${bodyMd}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}:${input.length}`;
}

export interface SaveSnapshot {
  noteId: string;
  title: string;
  bodyMd: string;
  isLocked: boolean;
  hash: string;
}

export interface SaveEnqueueOptions<T> {
  saveFn: (snap: SaveSnapshot, baseVersion: number) => Promise<{ version: number; payload: T }>;
  onStart?: (snap: SaveSnapshot) => void;
  onSaved?: (snap: SaveSnapshot, result: T, hasMorePending: boolean) => void;
  onError?: (snap: SaveSnapshot, err: unknown) => void;
  onSkipped?: (reason: 'unchanged' | 'duplicate-inflight', snap: SaveSnapshot) => void;
}

interface PendingTask<T = unknown> {
  snap: SaveSnapshot;
  opts: SaveEnqueueOptions<T>;
}

interface NoteCoordinatorEntry {
  version: number;
  lastSavedHash: string | null;
  inFlightHash: string | null;
  inFlightPromise: Promise<void> | null;
  pending: PendingTask<any> | null;
}

export type EnqueueOutcome = 'started' | 'queued' | 'skipped-unchanged' | 'skipped-inflight';

/**
 * 按 noteId 维护单飞串行保存队列，解决快速保存触发同 base_version 409 冲突，并自动做内容 Hash 去重。
 */
export class NoteSaveCoordinator {
  private entries = new Map<string, NoteCoordinatorEntry>();

  private getOrCreate(noteId: string, fallbackVersion = 1): NoteCoordinatorEntry {
    let entry = this.entries.get(noteId);
    if (!entry) {
      entry = {
        version: fallbackVersion,
        lastSavedHash: null,
        inFlightHash: null,
        inFlightPromise: null,
        pending: null,
      };
      this.entries.set(noteId, entry);
    }
    return entry;
  }

  /**
   * 同步打开/新建/恢复版本后的基线版本号与已落库内容 Hash
   */
  seed(noteId: string, version: number, savedHash: string | null): void {
    const entry = this.getOrCreate(noteId, version);
    if (!entry.inFlightPromise) {
      entry.version = version;
      entry.lastSavedHash = savedHash;
      entry.pending = null;
    } else if (version > entry.version) {
      entry.version = version;
    }
  }

  /**
   * 外部元数据变更（置顶、更换笔记本、上锁/解锁）后推进版本号
   */
  updateVersion(noteId: string, version: number, savedHash?: string | null): void {
    const entry = this.getOrCreate(noteId, version);
    entry.version = Math.max(entry.version, version);
    if (savedHash !== undefined) {
      entry.lastSavedHash = savedHash;
    }
  }

  getVersion(noteId: string): number | undefined {
    return this.entries.get(noteId)?.version;
  }

  isBusy(noteId: string): boolean {
    const entry = this.entries.get(noteId);
    return Boolean(entry && (entry.inFlightPromise || entry.pending));
  }

  hasPending(noteId: string): boolean {
    return Boolean(this.entries.get(noteId)?.pending);
  }

  async waitForIdle(noteId: string): Promise<void> {
    const entry = this.entries.get(noteId);
    if (!entry) return;
    while (entry.inFlightPromise) {
      await entry.inFlightPromise.catch(() => {});
    }
  }

  enqueue<T>(
    snap: SaveSnapshot,
    fallbackVersion: number,
    opts: SaveEnqueueOptions<T>,
  ): EnqueueOutcome {
    const entry = this.getOrCreate(snap.noteId, fallbackVersion);

    if (entry.inFlightPromise) {
      if (entry.inFlightHash === snap.hash) {
        entry.pending = null;
        opts.onSkipped?.('duplicate-inflight', snap);
        return 'skipped-inflight';
      }
      entry.pending = { snap, opts };
      return 'queued';
    }

    if (entry.lastSavedHash !== null && entry.lastSavedHash === snap.hash) {
      opts.onSkipped?.('unchanged', snap);
      return 'skipped-unchanged';
    }

    const drain = async () => {
      let curSnap: SaveSnapshot = snap;
      let curOpts: SaveEnqueueOptions<any> = opts;

      try {
        while (true) {
          if (entry.lastSavedHash !== null && entry.lastSavedHash === curSnap.hash) {
            curOpts.onSkipped?.('unchanged', curSnap);
            break;
          }

          entry.inFlightHash = curSnap.hash;
          curOpts.onStart?.(curSnap);

          try {
            const res = await curOpts.saveFn(curSnap, entry.version);
            entry.version = res.version;
            entry.lastSavedHash = curSnap.hash;

            if (entry.pending && entry.pending.snap.hash === entry.lastSavedHash) {
              entry.pending = null;
            }

            const hasMore = entry.pending !== null;
            curOpts.onSaved?.(curSnap, res.payload, hasMore);

            if (entry.pending) {
              const next = entry.pending;
              entry.pending = null;
              curSnap = next.snap;
              curOpts = next.opts;
              continue;
            }
            break;
          } catch (err) {
            entry.pending = null;
            curOpts.onError?.(curSnap, err);
            break;
          }
        }
      } finally {
        entry.inFlightHash = null;
        entry.inFlightPromise = null;
      }
    };

    entry.inFlightPromise = drain();
    return 'started';
  }
}

export const DRAFT_NOTE_PREFIX = 'draft:';

export function isDraftNoteId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(DRAFT_NOTE_PREFIX);
}

export function createDraftNoteId(): string {
  const uid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${DRAFT_NOTE_PREFIX}${uid}`;
}

export interface NoteSummaryLike {
  id: string;
  notebook_id: string;
  title: string;
  excerpt?: string;
  pinned: boolean;
  tags: string[];
  version?: number;
  updated_at: number;
}

function mergeTwoSummaries<T extends NoteSummaryLike>(existing: T, incoming: T): T {
  const existingVer = existing.version ?? 0;
  const incomingVer = incoming.version ?? 0;
  const preferIncoming =
    incomingVer > existingVer ||
    (incomingVer === existingVer && incoming.updated_at >= existing.updated_at);
  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  return {
    ...primary,
    title: incoming.title || existing.title,
    excerpt: primary.excerpt || secondary.excerpt,
    updated_at: Math.max(existing.updated_at, incoming.updated_at),
  };
}

/** 按 id 严格去重笔记摘要列表，避免同一篇笔记在列表与选中态中同时高亮两条 */
export function dedupeNoteSummaries<T extends NoteSummaryLike>(list: T[]): T[] {
  const indexById = new Map<string, number>();
  const out: T[] = [];
  for (const item of list) {
    const idx = indexById.get(item.id);
    if (idx === undefined) {
      indexById.set(item.id, out.length);
      out.push(item);
    } else {
      out[idx] = mergeTwoSummaries(out[idx], item);
    }
  }
  return out;
}

/** 将待插入笔记按置顶分区插入列表（置顶在前、草稿/新建在非置顶首位），并严格按 id 去重 */
export function insertPendingNotesRespectingPinned<T extends NoteSummaryLike>(
  pendingItems: T[],
  existingList: T[],
): T[] {
  const cleanPending = dedupeNoteSummaries(pendingItems);
  const cleanExisting = dedupeNoteSummaries(existingList);
  const existingMap = new Map(cleanExisting.map((item) => [item.id, item]));

  const mergedPending = cleanPending.map((item) => {
    const matched = existingMap.get(item.id);
    return matched ? mergeTwoSummaries(matched, item) : item;
  });
  const pendingIds = new Set(mergedPending.map((item) => item.id));
  const rest = cleanExisting.filter((item) => !pendingIds.has(item.id));

  const pinnedPending = mergedPending.filter((item) => item.pinned);
  const normalPending = mergedPending.filter((item) => !item.pinned);
  const pinnedExisting = rest.filter((item) => item.pinned);
  const normalExisting = rest.filter((item) => !item.pinned);

  return dedupeNoteSummaries([
    ...pinnedPending,
    ...pinnedExisting,
    ...normalPending,
    ...normalExisting,
  ]);
}

/** 将 draftId 原地转正为 realId，若并发列表已包含 realId 则自动合并去重并遵守置顶排序 */
export function replaceDraftWithRealSummary<T extends NoteSummaryLike>(
  prev: T[],
  draftId: string,
  resolvedPatch: T,
): T[] {
  const existingDraft = prev.find((item) => item.id === draftId);
  const existingReal = prev.find((item) => item.id === resolvedPatch.id);

  let merged = resolvedPatch;
  if (existingDraft) {
    merged = {
      ...existingDraft,
      ...resolvedPatch,
      title: resolvedPatch.title || existingDraft.title,
      excerpt: resolvedPatch.excerpt || existingDraft.excerpt,
      updated_at: Math.max(existingDraft.updated_at, resolvedPatch.updated_at),
    };
  }
  if (existingReal) {
    merged = mergeTwoSummaries(existingReal, merged);
  }

  const cleanedPrev = prev.filter(
    (item) => item.id !== draftId && item.id !== resolvedPatch.id,
  );
  return insertPendingNotesRespectingPinned([merged], cleanedPrev);
}

export interface DraftEntry<
  TNote extends { id: string; notebook_id: string; group_id?: string | null },
  TSummary extends NoteSummaryLike,
> {
  draftId: string;
  notebookId: string;
  /** 所属分组；null / undefined 表示未分组 */
  groupId: string | null;
  note: TNote;
  summary: TSummary;
  promise: Promise<TNote | null> | null;
  realNote: TNote | null;
  failed: boolean;
  deleted: boolean;
  confirmedInServer: boolean;
  pendingDraft: { title: string; bodyMd: string } | null;
}

/**
 * 乐观新建笔记生命周期注册表：支持 0ms 打开空白页、后台创建、草稿追随与 draftId -> realId 无感转正
 */
export class DraftNoteRegistry<
  TNote extends {
    id: string;
    notebook_id: string;
    group_id?: string | null;
    title: string;
    body_md: string;
    pinned?: boolean;
    version?: number;
    updated_at?: number;
  },
  TSummary extends NoteSummaryLike,
> {
  private entries = new Map<string, DraftEntry<TNote, TSummary>>();
  private draftToReal = new Map<string, string>();
  private realToEntry = new Map<string, DraftEntry<TNote, TSummary>>();

  register(
    draftId: string,
    note: TNote,
    summary: TSummary,
    promise: Promise<TNote | null>,
  ): DraftEntry<TNote, TSummary> {
    const existing = this.entries.get(draftId);
    if (existing) {
      existing.promise = promise;
      existing.failed = false;
      existing.confirmedInServer = false;
      existing.note = note;
      existing.summary = summary;
      return existing;
    }
    const entry: DraftEntry<TNote, TSummary> = {
      draftId,
      notebookId: note.notebook_id,
      groupId: note.group_id ?? null,
      note,
      summary,
      promise,
      realNote: null,
      failed: false,
      deleted: false,
      confirmedInServer: false,
      pendingDraft: null,
    };
    this.entries.set(draftId, entry);
    return entry;
  }

  updateDraftContent(draftId: string, title: string, bodyMd: string): void {
    const entry = this.entries.get(draftId);
    if (!entry) return;
    entry.pendingDraft = { title, bodyMd };
    entry.note = { ...entry.note, title, body_md: bodyMd };
    entry.summary = {
      ...entry.summary,
      title,
      updated_at: Date.now(),
    };
  }

  markResolved(draftId: string, realNote: TNote): void {
    const entry = this.entries.get(draftId);
    if (!entry) return;
    entry.realNote = realNote;
    entry.promise = null;
    entry.failed = false;
    this.draftToReal.set(draftId, realNote.id);
    this.realToEntry.set(realNote.id, entry);
  }

  markFailed(draftId: string): void {
    const entry = this.entries.get(draftId);
    if (!entry) return;
    entry.failed = true;
    entry.promise = null;
  }

  markDeleted(id: string): void {
    const entry = this.getEntry(id);
    if (!entry) return;
    entry.deleted = true;
  }

  forget(id: string): void {
    const entry = this.getEntry(id);
    if (!entry) return;
    this.entries.delete(entry.draftId);
    if (entry.realNote) {
      this.realToEntry.delete(entry.realNote.id);
    }
  }

  /**
   * 笔记本被删时让本地草稿跟着换归属。
   *
   * 服务端把该本笔记回收到收件箱，草稿也一并改到收件箱，保留未保存内容。
   * 未创建的草稿不能直接丢弃：编辑器里那篇草稿会失去登记，之后的输入
   * 静默存不进去；而服务端对未知笔记本本来也会回落到收件箱，两处一致
   */
  detachNotebook(notebookId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.notebookId !== notebookId) continue;
      entry.notebookId = 'inbox';
      entry.groupId = null;
      entry.note = { ...entry.note, notebook_id: 'inbox', group_id: null };
      entry.summary = { ...entry.summary, notebook_id: 'inbox' };
      if (entry.realNote) {
        entry.realNote = { ...entry.realNote, notebook_id: 'inbox', group_id: null };
      }
    }
  }

  updateNotebook(id: string, notebookId: string): void {
    const entry = this.getEntry(id);
    if (!entry) return;
    entry.notebookId = notebookId;
    entry.note = { ...entry.note, notebook_id: notebookId };
    entry.summary = { ...entry.summary, notebook_id: notebookId };
    if (entry.realNote) {
      entry.realNote = { ...entry.realNote, notebook_id: notebookId };
    }
  }

  /** 笔记被移动到别的分组时同步草稿状态，避免乐观列表里的分组信息失真 */
  updateGroup(id: string, groupId: string | null): void {
    const entry = this.getEntry(id);
    if (!entry) return;
    entry.groupId = groupId;
    entry.note = { ...entry.note, group_id: groupId };
    entry.summary = { ...entry.summary, group_id: groupId };
    if (entry.realNote) {
      entry.realNote = { ...entry.realNote, group_id: groupId };
    }
  }

  getEntry(id: string): DraftEntry<TNote, TSummary> | undefined {
    return this.entries.get(id) ?? this.realToEntry.get(id);
  }

  getRealNote(id: string): TNote | null {
    return this.getEntry(id)?.realNote ?? null;
  }

  getRealId(id: string): string {
    return this.draftToReal.get(id) ?? id;
  }

  isCreating(id: string): boolean {
    const entry = this.entries.get(id);
    return Boolean(entry && entry.promise && !entry.realNote && !entry.deleted);
  }

  isFailed(id: string): boolean {
    const entry = this.entries.get(id);
    return Boolean(entry && entry.failed && !entry.realNote && !entry.deleted);
  }

  async resolveNote(id: string): Promise<TNote | null> {
    const entry = this.getEntry(id);
    if (!entry) return null;
    if (entry.deleted) return null;
    if (entry.realNote) return entry.realNote;
    if (entry.promise) {
      return await entry.promise;
    }
    return null;
  }

  mergeIntoList(
    serverList: TSummary[],
    filter: { type: string; value?: string; notebook?: string },
  ): TSummary[] {
    const deletedRealIds = new Set<string>();
    const serverIds = new Set(serverList.map((item) => item.id));
    const pendingItems: TSummary[] = [];
    const toForget: string[] = [];

    for (const entry of this.entries.values()) {
      if (entry.deleted) {
        if (entry.realNote && serverIds.has(entry.realNote.id)) {
          deletedRealIds.add(entry.realNote.id);
        } else if (!entry.promise) {
          // 服务端列表已不包含且无在途创建请求时自动清理，避免后续从回收站恢复时被误过滤
          toForget.push(entry.draftId);
        }
        continue;
      }

      if (entry.realNote && serverIds.has(entry.realNote.id)) {
        entry.confirmedInServer = true;
        continue;
      }

      const matches =
        filter.type === 'all' ||
        (filter.type === 'nb' && entry.notebookId === filter.value) ||
        (filter.type === 'group' &&
          entry.notebookId === filter.notebook &&
          entry.groupId === filter.value);
      if (!matches) continue;

      if (!entry.realNote) {
        pendingItems.push(entry.summary);
      } else if (!entry.confirmedInServer) {
        // 若并发拉取返回的是尚未包含刚创建笔记的旧快照，且服务端尚未确认过该笔记，则暂时保留转正后的条目
        pendingItems.push({
          ...entry.summary,
          id: entry.realNote.id,
          title: entry.pendingDraft?.title ?? entry.summary.title,
          version: entry.realNote.version ?? entry.summary.version,
          updated_at: entry.realNote.updated_at ?? entry.summary.updated_at,
        });
      }
    }

    for (const draftId of toForget) {
      this.forget(draftId);
    }

    const filteredServer = serverList.filter((item) => !deletedRealIds.has(item.id));
    return insertPendingNotesRespectingPinned(pendingItems, filteredServer);
  }
}
