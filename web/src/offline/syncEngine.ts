import {
  api,
  SyncConflict,
  SyncGroupDelta,
  SyncNoteDelta,
  SyncNoteOp,
  VaultItemRecord,
} from '../api/client';
import { tGlobal } from '../i18n';
import {
  applyGroupDeltasToCache,
  applyNoteDeltasToCache,
  listOutbox,
  loadSyncCursor,
  removeOutboxItem,
  saveSyncCursor,
  SyncCursorState,
} from './offlineCache';
import { listDirtyLocalNotes, markLocalNoteSynced } from './localStore';

export interface SyncRunResult {
  pushedCount: number;
  conflictCount: number;
  remainingOutbox: number;
  pulledNotes: SyncNoteDelta[];
  pulledGroups: SyncGroupDelta[];
  pulledVaultItems: VaultItemRecord[];
  conflicts: SyncConflict[];
  cursor: SyncCursorState;
}

const MAX_PULL_PAGES = 10;

/// 执行一次完整的增量双向同步：先批量推送离线待发队列，再按游标分批拉取多端增量变更
export async function runIncrementalSync(): Promise<SyncRunResult> {
  const pending = await listOutbox();
  const dirtyLocalNotes = await listDirtyLocalNotes();
  let pushedCount = 0;
  let conflictCount = 0;
  const conflicts: SyncConflict[] = [];

  if (pending.length > 0 || dirtyLocalNotes.length > 0) {
    const notesOps: SyncNoteOp[] = [
      ...pending.map((item): SyncNoteOp => ({
        op: 'create',
        client_op_id: item.id,
        notebook_id: 'inbox',
        title:
          item.title ||
          tGlobal('crypto.quickNoteTitle', {
            time: new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          }),
        body_md: item.body_md,
      })),
      ...dirtyLocalNotes
        .filter((n) => !n.is_locked)
        .map((n): SyncNoteOp => ({
          op: 'create',
          client_op_id: `local:${n.id}`,
          id: n.id,
          notebook_id: n.notebook_id === 'inbox' || n.notebook_id === 'notes' ? n.notebook_id : 'inbox',
          title: n.title,
          body_md: n.body_md,
          pinned: n.pinned,
        })),
    ];

    if (notesOps.length > 0) {
      const pushRes = await api.syncPush({ notes: notesOps });
      for (const applied of pushRes.applied) {
        if (applied.client_op_id) {
          if (applied.client_op_id.startsWith('local:')) {
            await markLocalNoteSynced(applied.client_op_id.slice('local:'.length));
          } else {
            await removeOutboxItem(applied.client_op_id);
          }
          pushedCount++;
        }
      }
      for (const c of pushRes.conflicts) {
        conflicts.push(c);
        conflictCount++;
        if (c.reason === 'already_exists' && c.client_op_id) {
          if (c.client_op_id.startsWith('local:')) {
            await markLocalNoteSynced(c.client_op_id.slice('local:'.length));
          } else {
            await removeOutboxItem(c.client_op_id);
          }
        }
      }
    }
  }

  let cursor = await loadSyncCursor();
  let noteCursor = cursor.noteCursor;
  let vaultCursor = cursor.vaultCursor;
  let groupCursor = cursor.groupCursor;
  let serverTime = cursor.lastSyncedAt;
  let finishedAllPages = false;

  const pulledNotes: SyncNoteDelta[] = [];
  const pulledGroups: SyncGroupDelta[] = [];
  const pulledVaultItems: VaultItemRecord[] = [];

  for (let page = 0; page < MAX_PULL_PAGES; page++) {
    const pull = await api.syncPull(noteCursor, vaultCursor, 200, groupCursor);
    if (pull.notes.length > 0) pulledNotes.push(...pull.notes);
    if (pull.groups?.length) pulledGroups.push(...pull.groups);
    if (pull.vault_items.length > 0) pulledVaultItems.push(...pull.vault_items);

    serverTime = pull.server_time;
    const advanced =
      pull.note_cursor > noteCursor ||
      pull.vault_cursor > vaultCursor ||
      (pull.group_cursor ?? 0) > groupCursor;
    noteCursor = Math.max(noteCursor, pull.note_cursor);
    vaultCursor = Math.max(vaultCursor, pull.vault_cursor);
    groupCursor = Math.max(groupCursor, pull.group_cursor ?? 0);

    if (!pull.has_more || !advanced) {
      if (!pull.has_more) {
        noteCursor = Math.max(noteCursor, pull.latest_note_seq);
        vaultCursor = Math.max(vaultCursor, pull.latest_vault_seq);
        groupCursor = Math.max(groupCursor, pull.latest_group_seq ?? 0);
        finishedAllPages = true;
      }
      break;
    }
  }

  if (pulledNotes.length > 0) {
    await applyNoteDeltasToCache(pulledNotes);
  }
  if (pulledGroups.length > 0) {
    await applyGroupDeltasToCache(pulledGroups);
  }

  const nextCursor: SyncCursorState = {
    noteCursor: Math.max(cursor.noteCursor, noteCursor),
    vaultCursor: Math.max(cursor.vaultCursor, vaultCursor),
    groupCursor: Math.max(cursor.groupCursor, groupCursor),
    lastSyncedAt: serverTime || Date.now(),
  };

  if (
    finishedAllPages ||
    nextCursor.noteCursor !== cursor.noteCursor ||
    nextCursor.vaultCursor !== cursor.vaultCursor ||
    nextCursor.groupCursor !== cursor.groupCursor ||
    pulledNotes.length > 0 ||
    pulledGroups.length > 0 ||
    pulledVaultItems.length > 0 ||
    cursor.lastSyncedAt === 0
  ) {
    await saveSyncCursor(nextCursor);
    cursor = nextCursor;
  }

  const remainingOutbox = (await listOutbox()).length;

  return {
    pushedCount,
    conflictCount,
    remainingOutbox,
    pulledNotes,
    pulledGroups,
    pulledVaultItems,
    conflicts,
    cursor,
  };
}
