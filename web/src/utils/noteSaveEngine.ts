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
