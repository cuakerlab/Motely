//! 基于单调递增 `sync_seq` 游标的增量双向同步与乐观锁冲突检测模块

use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::{AttachmentMeta, CoreError, CoreResult, VaultItemRecord};
use crate::search::extract_tags;
use crate::{load_note_attachments, sync_note_indexes, MotelyCore};

const DEFAULT_SYNC_LIMIT: usize = 200;
const MAX_SYNC_LIMIT: usize = 500;
const DEFAULT_NOTEBOOK_ID: &str = "inbox";
const MAX_VAULT_REVISIONS: i64 = 5;

/// 增量拉取的笔记变更记录（包含活跃笔记与软删除墓碑）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncNoteDelta {
    pub id: String,
    pub notebook_id: String,
    pub title: String,
    pub body_md: String,
    pub is_locked: bool,
    pub enc_nonce: Option<String>,
    pub pinned: bool,
    pub version: i64,
    pub sync_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub tags: Vec<String>,
    pub attachments: Vec<AttachmentMeta>,
}

/// 增量拉取响应体
#[derive(Debug, Clone, Serialize)]
pub struct SyncPullResponse {
    pub note_cursor: i64,
    pub vault_cursor: i64,
    pub latest_note_seq: i64,
    pub latest_vault_seq: i64,
    pub has_more: bool,
    pub notes: Vec<SyncNoteDelta>,
    pub vault_items: Vec<VaultItemRecord>,
    pub server_time: i64,
}

/// 笔记增量推送操作
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SyncNoteOp {
    Create {
        client_op_id: Option<String>,
        id: Option<String>,
        notebook_id: Option<String>,
        title: String,
        body_md: String,
        pinned: Option<bool>,
    },
    Update {
        client_op_id: Option<String>,
        id: String,
        base_version: i64,
        notebook_id: Option<String>,
        title: Option<String>,
        body_md: Option<String>,
        pinned: Option<bool>,
    },
    Delete {
        client_op_id: Option<String>,
        id: String,
        base_version: Option<i64>,
    },
    Restore {
        client_op_id: Option<String>,
        id: String,
    },
}

/// 保险库条目增量推送操作（服务端仅处理十六进制密文）
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SyncVaultOp {
    Create {
        client_op_id: Option<String>,
        id: Option<String>,
        ciphertext_hex: String,
        nonce_hex: String,
    },
    Update {
        client_op_id: Option<String>,
        id: String,
        base_version: i64,
        ciphertext_hex: String,
        nonce_hex: String,
    },
    Delete {
        client_op_id: Option<String>,
        id: String,
        base_version: Option<i64>,
    },
    Restore {
        client_op_id: Option<String>,
        id: String,
    },
}

/// 批量推送请求
#[derive(Debug, Clone, Deserialize)]
pub struct SyncPushRequest {
    #[serde(default)]
    pub notes: Vec<SyncNoteOp>,
    #[serde(default)]
    pub vault_items: Vec<SyncVaultOp>,
}

/// 同步已应用记录
#[derive(Debug, Clone, Serialize)]
pub struct SyncAppliedItem {
    pub entity: String,
    pub id: String,
    pub op: String,
    pub client_op_id: Option<String>,
    pub version: i64,
    pub sync_seq: i64,
}

/// 乐观锁或状态冲突详情（不阻断同批次其他合法操作）
#[derive(Debug, Clone, Serialize)]
pub struct SyncConflict {
    pub entity: String,
    pub id: String,
    pub client_op_id: Option<String>,
    pub reason: String,
    pub server_version: Option<i64>,
    pub server_updated_at: Option<i64>,
}

/// 批量推送响应体
#[derive(Debug, Clone, Serialize)]
pub struct SyncPushResponse {
    pub applied: Vec<SyncAppliedItem>,
    pub conflicts: Vec<SyncConflict>,
    pub latest_note_seq: i64,
    pub latest_vault_seq: i64,
    pub server_time: i64,
}

enum SyncTable {
    Notes,
    VaultItems,
}

fn max_seq(conn: &rusqlite::Connection, table: SyncTable) -> i64 {
    let sql = match table {
        SyncTable::Notes => "SELECT COALESCE(MAX(sync_seq), 0) FROM notes",
        SyncTable::VaultItems => "SELECT COALESCE(MAX(sync_seq), 0) FROM vault_items",
    };
    conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0)
}

fn next_seq(tx: &rusqlite::Transaction<'_>, table: SyncTable) -> i64 {
    max_seq(tx, table) + 1
}

fn resolve_notebook_id(conn: &rusqlite::Connection, requested: Option<&str>) -> String {
    if let Some(nb_id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let exists = conn
            .query_row("SELECT 1 FROM notebooks WHERE id = ?1", params![nb_id], |_| Ok(true))
            .optional()
            .unwrap_or(None)
            .is_some();
        if exists {
            return nb_id.to_string();
        }
    }
    DEFAULT_NOTEBOOK_ID.to_string()
}

fn build_conflict(
    entity: &str,
    id: impl Into<String>,
    client_op_id: Option<String>,
    reason: &str,
    server_version: Option<i64>,
    server_updated_at: Option<i64>,
) -> SyncConflict {
    SyncConflict {
        entity: entity.to_string(),
        id: id.into(),
        client_op_id,
        reason: reason.to_string(),
        server_version,
        server_updated_at,
    }
}

impl MotelyCore {
    /// 按游标增量拉取笔记与保险库变更（包含删除墓碑）
    pub fn sync_pull(
        &self,
        note_since: i64,
        vault_since: i64,
        limit: Option<usize>,
    ) -> CoreResult<SyncPullResponse> {
        let capped_limit = limit.unwrap_or(DEFAULT_SYNC_LIMIT).clamp(1, MAX_SYNC_LIMIT);
        let query_limit = (capped_limit + 1) as i64;
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let conn = db.conn();

        let latest_note_seq = max_seq(conn, SyncTable::Notes);
        let latest_vault_seq = max_seq(conn, SyncTable::VaultItems);

        let mut note_stmt = conn.prepare(
            "SELECT id, notebook_id, title, body_md, is_locked, enc_nonce, pinned, version, sync_seq, created_at, updated_at, deleted_at
             FROM notes
             WHERE sync_seq > ?1
             ORDER BY sync_seq ASC
             LIMIT ?2",
        )?;
        let note_rows = note_stmt.query_map(params![note_since, query_limit], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)? != 0,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, i64>(6)? != 0,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, Option<i64>>(11)?,
            ))
        })?;

        let mut raw_notes = Vec::new();
        for row in note_rows {
            raw_notes.push(row?);
        }
        let notes_has_more = raw_notes.len() > capped_limit;
        if notes_has_more {
            raw_notes.truncate(capped_limit);
        }

        let mut notes = Vec::with_capacity(raw_notes.len());
        let mut note_cursor = note_since;
        for (
            id,
            notebook_id,
            title,
            body_md,
            is_locked,
            enc_nonce,
            pinned,
            version,
            sync_seq,
            created_at,
            updated_at,
            deleted_at,
        ) in raw_notes
        {
            note_cursor = sync_seq;
            // 上锁私密笔记与已删除墓碑不回传明文标签和衍生索引
            let (tags, attachments) = if is_locked || deleted_at.is_some() {
                (Vec::new(), Vec::new())
            } else {
                (extract_tags(&body_md), load_note_attachments(conn, &id)?)
            };
            notes.push(SyncNoteDelta {
                id,
                notebook_id,
                title,
                body_md,
                is_locked,
                enc_nonce,
                pinned,
                version,
                sync_seq,
                created_at,
                updated_at,
                deleted_at,
                tags,
                attachments,
            });
        }

        let mut vault_stmt = conn.prepare(
            "SELECT id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at
             FROM vault_items
             WHERE sync_seq > ?1
             ORDER BY sync_seq ASC
             LIMIT ?2",
        )?;
        let vault_rows = vault_stmt.query_map(params![vault_since, query_limit], |r| {
            let ct: Vec<u8> = r.get(1)?;
            let nonce: Vec<u8> = r.get(2)?;
            Ok(VaultItemRecord {
                id: r.get(0)?,
                ciphertext_hex: hex::encode(ct),
                nonce_hex: hex::encode(nonce),
                version: r.get(3)?,
                sync_seq: r.get(4)?,
                updated_at: r.get(5)?,
                deleted_at: r.get(6)?,
            })
        })?;

        let mut vault_items = Vec::new();
        for row in vault_rows {
            vault_items.push(row?);
        }
        let vault_has_more = vault_items.len() > capped_limit;
        if vault_has_more {
            vault_items.truncate(capped_limit);
        }
        let vault_cursor = vault_items.last().map(|v| v.sync_seq).unwrap_or(vault_since);

        Ok(SyncPullResponse {
            note_cursor,
            vault_cursor,
            latest_note_seq,
            latest_vault_seq,
            has_more: notes_has_more || vault_has_more,
            notes,
            vault_items,
            server_time: Utc::now().timestamp_millis(),
        })
    }

    /// 批量推送本地离线队列与多端变更，单条版本冲突记入 `conflicts` 且不覆盖服务端数据
    pub fn sync_push(&self, req: SyncPushRequest) -> CoreResult<SyncPushResponse> {
        let now = Utc::now().timestamp_millis();
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        let mut applied = Vec::new();
        let mut conflicts = Vec::new();

        for op in req.notes {
            apply_note_op(&tx, now, op, &mut applied, &mut conflicts)?;
        }
        for op in req.vault_items {
            apply_vault_op(&tx, now, op, &mut applied, &mut conflicts)?;
        }

        let latest_note_seq = max_seq(&tx, SyncTable::Notes);
        let latest_vault_seq = max_seq(&tx, SyncTable::VaultItems);
        tx.commit()?;

        Ok(SyncPushResponse {
            applied,
            conflicts,
            latest_note_seq,
            latest_vault_seq,
            server_time: now,
        })
    }
}

fn apply_note_op(
    tx: &rusqlite::Transaction<'_>,
    now: i64,
    op: SyncNoteOp,
    applied: &mut Vec<SyncAppliedItem>,
    conflicts: &mut Vec<SyncConflict>,
) -> CoreResult<()> {
    match op {
        SyncNoteOp::Create {
            client_op_id,
            id,
            notebook_id,
            title,
            body_md,
            pinned,
        } => {
            let target_id = id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let existing = tx
                .query_row(
                    "SELECT version, updated_at FROM notes WHERE id = ?1",
                    params![&target_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?;
            if let Some((ver, upd)) = existing {
                conflicts.push(build_conflict(
                    "note",
                    target_id,
                    client_op_id,
                    "already_exists",
                    Some(ver),
                    Some(upd),
                ));
                return Ok(());
            }

            let resolved_nb = resolve_notebook_id(tx, notebook_id.as_deref());
            let clean_title = if title.trim().is_empty() {
                "未命名笔记".to_string()
            } else {
                title
            };
            let seq = next_seq(tx, SyncTable::Notes);
            tx.execute(
                "INSERT INTO notes (id, notebook_id, title, body_md, is_locked, pinned, version, sync_seq, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0, ?5, 1, ?6, ?7, ?7)",
                params![
                    &target_id,
                    &resolved_nb,
                    &clean_title,
                    &body_md,
                    i64::from(pinned.unwrap_or(false)),
                    seq,
                    now
                ],
            )?;
            sync_note_indexes(tx, &target_id, &clean_title, &body_md, false)?;
            applied.push(SyncAppliedItem {
                entity: "note".into(),
                id: target_id,
                op: "create".into(),
                client_op_id,
                version: 1,
                sync_seq: seq,
            });
        }
        SyncNoteOp::Update {
            client_op_id,
            id,
            base_version,
            notebook_id,
            title,
            body_md,
            pinned,
        } => {
            let row = tx
                .query_row(
                    "SELECT notebook_id, title, body_md, is_locked, pinned, version, updated_at, deleted_at
                     FROM notes WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, i64>(3)? != 0,
                            r.get::<_, i64>(4)? != 0,
                            r.get::<_, i64>(5)?,
                            r.get::<_, i64>(6)?,
                            r.get::<_, Option<i64>>(7)?,
                        ))
                    },
                )
                .optional()?;
            let Some((cur_nb, cur_title, cur_body, is_locked, cur_pinned, cur_ver, cur_upd, deleted_at)) = row
            else {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "not_found",
                    None,
                    None,
                ));
                return Ok(());
            };
            if deleted_at.is_some() {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "already_deleted",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
            if is_locked {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "locked_note_readonly_in_sync",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
            if cur_ver != base_version {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "version_mismatch",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }

            let new_nb = notebook_id
                .as_deref()
                .map(|req_nb| resolve_notebook_id(tx, Some(req_nb)))
                .unwrap_or(cur_nb);
            let new_title = title.unwrap_or(cur_title);
            let new_body = body_md.unwrap_or_else(|| cur_body.clone());
            let new_pinned = pinned.unwrap_or(cur_pinned);
            let new_ver = cur_ver + 1;
            let seq = next_seq(tx, SyncTable::Notes);

            if new_body != cur_body {
                tx.execute(
                    "INSERT INTO note_revisions (id, note_id, body_md, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![Uuid::new_v4().to_string(), &id, &cur_body, now],
                )?;
            }

            tx.execute(
                "UPDATE notes
                 SET notebook_id = ?1, title = ?2, body_md = ?3, pinned = ?4, version = ?5, sync_seq = ?6, updated_at = ?7
                 WHERE id = ?8",
                params![
                    &new_nb,
                    &new_title,
                    &new_body,
                    i64::from(new_pinned),
                    new_ver,
                    seq,
                    now,
                    &id
                ],
            )?;
            sync_note_indexes(tx, &id, &new_title, &new_body, false)?;
            applied.push(SyncAppliedItem {
                entity: "note".into(),
                id,
                op: "update".into(),
                client_op_id,
                version: new_ver,
                sync_seq: seq,
            });
        }
        SyncNoteOp::Delete {
            client_op_id,
            id,
            base_version,
        } => {
            let row = tx
                .query_row(
                    "SELECT version, updated_at, deleted_at FROM notes WHERE id = ?1",
                    params![&id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<i64>>(2)?)),
                )
                .optional()?;
            let Some((cur_ver, cur_upd, deleted_at)) = row else {
                conflicts.push(build_conflict("note", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if let Some(expected) = base_version {
                if expected != cur_ver {
                    conflicts.push(build_conflict(
                        "note",
                        id,
                        client_op_id,
                        "version_mismatch",
                        Some(cur_ver),
                        Some(cur_upd),
                    ));
                    return Ok(());
                }
            }
            if deleted_at.is_none() {
                let seq = next_seq(tx, SyncTable::Notes);
                tx.execute(
                    "UPDATE notes SET deleted_at = ?1, updated_at = ?1, sync_seq = ?2 WHERE id = ?3",
                    params![now, seq, &id],
                )?;
                tx.execute("DELETE FROM blocks_fts WHERE note_id = ?1", params![&id])?;
                applied.push(SyncAppliedItem {
                    entity: "note".into(),
                    id,
                    op: "delete".into(),
                    client_op_id,
                    version: cur_ver,
                    sync_seq: seq,
                });
            }
        }
        SyncNoteOp::Restore { client_op_id, id } => {
            let row = tx
                .query_row(
                    "SELECT title, body_md, is_locked, version, deleted_at FROM notes WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)? != 0,
                            r.get::<_, i64>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                        ))
                    },
                )
                .optional()?;
            let Some((title, body_md, is_locked, cur_ver, deleted_at)) = row else {
                conflicts.push(build_conflict("note", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if deleted_at.is_some() {
                let seq = next_seq(tx, SyncTable::Notes);
                tx.execute(
                    "UPDATE notes SET deleted_at = NULL, updated_at = ?1, sync_seq = ?2 WHERE id = ?3",
                    params![now, seq, &id],
                )?;
                sync_note_indexes(tx, &id, &title, &body_md, is_locked)?;
                applied.push(SyncAppliedItem {
                    entity: "note".into(),
                    id,
                    op: "restore".into(),
                    client_op_id,
                    version: cur_ver,
                    sync_seq: seq,
                });
            }
        }
    }
    Ok(())
}

fn apply_vault_op(
    tx: &rusqlite::Transaction<'_>,
    now: i64,
    op: SyncVaultOp,
    applied: &mut Vec<SyncAppliedItem>,
    conflicts: &mut Vec<SyncConflict>,
) -> CoreResult<()> {
    match op {
        SyncVaultOp::Create {
            client_op_id,
            id,
            ciphertext_hex,
            nonce_hex,
        } => {
            let target_id = id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let (Ok(ct), Ok(nonce)) = (hex::decode(&ciphertext_hex), hex::decode(&nonce_hex)) else {
                conflicts.push(build_conflict(
                    "vault",
                    target_id,
                    client_op_id,
                    "invalid_hex",
                    None,
                    None,
                ));
                return Ok(());
            };
            if ct.is_empty() || nonce.len() < 12 {
                conflicts.push(build_conflict(
                    "vault",
                    target_id,
                    client_op_id,
                    "invalid_hex",
                    None,
                    None,
                ));
                return Ok(());
            }
            let existing = tx
                .query_row(
                    "SELECT version, updated_at FROM vault_items WHERE id = ?1",
                    params![&target_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?;
            if let Some((ver, upd)) = existing {
                conflicts.push(build_conflict(
                    "vault",
                    target_id,
                    client_op_id,
                    "already_exists",
                    Some(ver),
                    Some(upd),
                ));
                return Ok(());
            }
            let seq = next_seq(tx, SyncTable::VaultItems);
            tx.execute(
                "INSERT INTO vault_items (id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, 1, ?4, ?5, NULL)",
                params![&target_id, &ct, &nonce, seq, now],
            )?;
            applied.push(SyncAppliedItem {
                entity: "vault".into(),
                id: target_id,
                op: "create".into(),
                client_op_id,
                version: 1,
                sync_seq: seq,
            });
        }
        SyncVaultOp::Update {
            client_op_id,
            id,
            base_version,
            ciphertext_hex,
            nonce_hex,
        } => {
            let (Ok(ct), Ok(nonce)) = (hex::decode(&ciphertext_hex), hex::decode(&nonce_hex)) else {
                conflicts.push(build_conflict(
                    "vault",
                    id,
                    client_op_id,
                    "invalid_hex",
                    None,
                    None,
                ));
                return Ok(());
            };
            let row = tx
                .query_row(
                    "SELECT ciphertext, nonce, version, updated_at, deleted_at FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, Vec<u8>>(0)?,
                            r.get::<_, Vec<u8>>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                        ))
                    },
                )
                .optional()?;
            let Some((old_ct, old_nonce, cur_ver, cur_upd, deleted_at)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if deleted_at.is_some() {
                conflicts.push(build_conflict(
                    "vault",
                    id,
                    client_op_id,
                    "already_deleted",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
            if cur_ver != base_version {
                conflicts.push(build_conflict(
                    "vault",
                    id,
                    client_op_id,
                    "version_mismatch",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
            let new_ver = cur_ver + 1;
            let seq = next_seq(tx, SyncTable::VaultItems);
            tx.execute(
                "INSERT INTO vault_revisions (id, item_id, ciphertext, nonce, version, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![Uuid::new_v4().to_string(), &id, &old_ct, &old_nonce, cur_ver, now],
            )?;
            tx.execute(
                "DELETE FROM vault_revisions
                 WHERE item_id = ?1 AND id NOT IN (
                     SELECT id FROM vault_revisions
                     WHERE item_id = ?1
                     ORDER BY version DESC, created_at DESC
                     LIMIT ?2
                 )",
                params![&id, MAX_VAULT_REVISIONS],
            )?;
            tx.execute(
                "UPDATE vault_items SET ciphertext = ?1, nonce = ?2, version = ?3, sync_seq = ?4, updated_at = ?5 WHERE id = ?6",
                params![&ct, &nonce, new_ver, seq, now, &id],
            )?;
            applied.push(SyncAppliedItem {
                entity: "vault".into(),
                id,
                op: "update".into(),
                client_op_id,
                version: new_ver,
                sync_seq: seq,
            });
        }
        SyncVaultOp::Delete {
            client_op_id,
            id,
            base_version,
        } => {
            let row = tx
                .query_row(
                    "SELECT version, updated_at, deleted_at FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<i64>>(2)?)),
                )
                .optional()?;
            let Some((cur_ver, cur_upd, deleted_at)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if let Some(expected) = base_version {
                if expected != cur_ver {
                    conflicts.push(build_conflict(
                        "vault",
                        id,
                        client_op_id,
                        "version_mismatch",
                        Some(cur_ver),
                        Some(cur_upd),
                    ));
                    return Ok(());
                }
            }
            if deleted_at.is_none() {
                let seq = next_seq(tx, SyncTable::VaultItems);
                tx.execute(
                    "UPDATE vault_items SET deleted_at = ?1, updated_at = ?1, sync_seq = ?2 WHERE id = ?3",
                    params![now, seq, &id],
                )?;
                applied.push(SyncAppliedItem {
                    entity: "vault".into(),
                    id,
                    op: "delete".into(),
                    client_op_id,
                    version: cur_ver,
                    sync_seq: seq,
                });
            }
        }
        SyncVaultOp::Restore { client_op_id, id } => {
            let row = tx
                .query_row(
                    "SELECT version, deleted_at FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)),
                )
                .optional()?;
            let Some((cur_ver, deleted_at)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if deleted_at.is_some() {
                let seq = next_seq(tx, SyncTable::VaultItems);
                tx.execute(
                    "UPDATE vault_items SET deleted_at = NULL, updated_at = ?1, sync_seq = ?2 WHERE id = ?3",
                    params![now, seq, &id],
                )?;
                applied.push(SyncAppliedItem {
                    entity: "vault".into(),
                    id,
                    op: "restore".into(),
                    client_op_id,
                    version: cur_ver,
                    sync_seq: seq,
                });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::StorageKey;
    use crate::model::{CreateNoteInput, UpdateNoteInput, UpsertVaultItemInput};
    use tempfile::TempDir;

    fn make_core() -> (TempDir, MotelyCore) {
        let dir = TempDir::new().unwrap();
        let key = StorageKey::generate();
        let core = MotelyCore::open(dir.path(), Some(key)).unwrap();
        (dir, core)
    }

    #[test]
    fn sync_pull_tracks_create_update_delete_restore_in_order() {
        let (_dir, core) = make_core();
        let n1 = core
            .create_note(CreateNoteInput {
                notebook_id: None,
                title: "第一条".into(),
                body_md: "内容 #alpha".into(),
                pinned: false,
            })
            .unwrap();
        let first_pull = core.sync_pull(0, 0, Some(50)).unwrap();
        assert_eq!(first_pull.notes.len(), 1);
        assert_eq!(first_pull.note_cursor, n1.sync_seq);
        assert_eq!(first_pull.notes[0].deleted_at, None);

        let updated = core
            .update_note(
                &n1.id,
                UpdateNoteInput {
                    notebook_id: None,
                    title: Some("第一条修改".into()),
                    body_md: None,
                    enc_nonce: None,
                    pinned: None,
                    base_version: n1.version,
                },
            )
            .unwrap();
        let pull2 = core.sync_pull(first_pull.note_cursor, 0, None).unwrap();
        assert_eq!(pull2.notes.len(), 1);
        assert_eq!(pull2.notes[0].title, "第一条修改");
        assert!(pull2.note_cursor > first_pull.note_cursor);

        core.delete_note(&updated.id).unwrap();
        let pull3 = core.sync_pull(pull2.note_cursor, 0, None).unwrap();
        assert_eq!(pull3.notes.len(), 1);
        assert!(pull3.notes[0].deleted_at.is_some());
        assert!(pull3.note_cursor > pull2.note_cursor);

        let restored = core.restore_note(&n1.id).unwrap();
        let pull4 = core.sync_pull(pull3.note_cursor, 0, None).unwrap();
        assert_eq!(pull4.notes.len(), 1);
        assert_eq!(pull4.notes[0].deleted_at, None);
        assert_eq!(pull4.notes[0].sync_seq, restored.sync_seq);
    }

    #[test]
    fn sync_push_applies_batch_and_reports_version_conflicts_without_overwriting() {
        let (_dir, core) = make_core();
        let seed = core
            .create_note(CreateNoteInput {
                notebook_id: None,
                title: "初始标题".into(),
                body_md: "初始内容".into(),
                pinned: false,
            })
            .unwrap();
        core.update_note(
            &seed.id,
            UpdateNoteInput {
                notebook_id: None,
                title: Some("服务端较新版本".into()),
                body_md: None,
                enc_nonce: None,
                pinned: None,
                base_version: seed.version,
            },
        )
        .unwrap();

        let res = core
            .sync_push(SyncPushRequest {
                notes: vec![
                    SyncNoteOp::Update {
                        client_op_id: Some("op-stale".into()),
                        id: seed.id.clone(),
                        base_version: 1,
                        notebook_id: None,
                        title: Some("旧设备尝试覆盖".into()),
                        body_md: None,
                        pinned: None,
                    },
                    SyncNoteOp::Create {
                        client_op_id: Some("op-new".into()),
                        id: Some("note-from-b".into()),
                        notebook_id: Some("non_existent_nb".into()),
                        title: "设备B新增".into(),
                        body_md: "正文 #sync".into(),
                        pinned: Some(true),
                    },
                ],
                vault_items: vec![],
            })
            .unwrap();

        assert_eq!(res.conflicts.len(), 1);
        assert_eq!(res.conflicts[0].reason, "version_mismatch");
        assert_eq!(res.conflicts[0].server_version, Some(2));
        assert_eq!(res.applied.len(), 1);
        assert_eq!(res.applied[0].id, "note-from-b");

        let latest = core.get_note(&seed.id).unwrap();
        assert_eq!(latest.title, "服务端较新版本");
        let created = core.get_note("note-from-b").unwrap();
        assert_eq!(created.notebook_id, DEFAULT_NOTEBOOK_ID);
        assert!(created.pinned);
    }

    #[test]
    fn sync_pull_and_push_cover_vault_ciphertext_and_tombstones() {
        let (_dir, core) = make_core();
        let item = core
            .upsert_vault_item(UpsertVaultItemInput {
                id: None,
                ciphertext_hex: hex::encode([1u8, 2, 3, 4]),
                nonce_hex: hex::encode([9u8; 12]),
                base_version: None,
            })
            .unwrap();

        let push_res = core
            .sync_push(SyncPushRequest {
                notes: vec![],
                vault_items: vec![SyncVaultOp::Update {
                    client_op_id: Some("v-upd".into()),
                    id: item.id.clone(),
                    base_version: 1,
                    ciphertext_hex: hex::encode([5u8, 6, 7, 8]),
                    nonce_hex: hex::encode([8u8; 12]),
                }],
            })
            .unwrap();
        assert_eq!(push_res.applied.len(), 1);
        assert!(push_res.conflicts.is_empty());

        let pull1 = core.sync_pull(0, 0, None).unwrap();
        assert_eq!(pull1.vault_items.len(), 1);
        assert_eq!(pull1.vault_items[0].version, 2);

        core.delete_vault_item(&item.id).unwrap();
        let pull2 = core.sync_pull(0, pull1.vault_cursor, None).unwrap();
        assert_eq!(pull2.vault_items.len(), 1);
        assert!(pull2.vault_items[0].deleted_at.is_some());

        core.restore_vault_item(&item.id).unwrap();
        let pull3 = core.sync_pull(0, pull2.vault_cursor, None).unwrap();
        assert_eq!(pull3.vault_items.len(), 1);
        assert_eq!(pull3.vault_items[0].deleted_at, None);
    }
}
