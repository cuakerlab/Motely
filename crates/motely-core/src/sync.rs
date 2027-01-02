//! 基于单调递增 `sync_seq` 游标的增量双向同步与乐观锁冲突检测模块

use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::{
    validate_visibility, AttachmentMeta, CoreError, CoreResult, VaultItemRecord, FAMILY_NOTEBOOK_ID,
    OWNER_USER_ID,
};
use crate::search::extract_tags;
use crate::{
    can_delete_note, can_edit_note, can_view_note, contains_secret_ref, load_note_attachments,
    sanitize_secret_refs, sync_note_indexes, user_display_name, MotelyCore,
};

const DEFAULT_SYNC_LIMIT: usize = 200;
const MAX_SYNC_LIMIT: usize = 500;
const DEFAULT_NOTEBOOK_ID: &str = "inbox";
const MAX_VAULT_REVISIONS: i64 = 5;

/// 增量拉取的笔记变更记录（包含活跃笔记与软删除墓碑）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncNoteDelta {
    pub id: String,
    pub notebook_id: String,
    /// 所属分组；None 表示「未分组」。旧客户端不识别该字段，忽略即可
    #[serde(default)]
    pub group_id: Option<String>,
    pub title: String,
    pub body_md: String,
    pub is_locked: bool,
    pub enc_nonce: Option<String>,
    /// 私密笔记标题线索（未上锁或未保留线索时为 None）
    #[serde(default)]
    pub title_hint: Option<String>,
    pub pinned: bool,
    pub version: i64,
    pub sync_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub tags: Vec<String>,
    pub attachments: Vec<AttachmentMeta>,
    #[serde(default = "default_owner_id")]
    pub owner_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default = "default_visibility")]
    pub visibility: String,
    #[serde(default)]
    pub last_editor_id: Option<String>,
    #[serde(default)]
    pub last_editor_name: Option<String>,
    #[serde(default = "default_true")]
    pub can_edit: bool,
    #[serde(default = "default_true")]
    pub can_delete: bool,
}

fn default_owner_id() -> String {
    OWNER_USER_ID.to_string()
}

fn default_visibility() -> String {
    "private".to_string()
}

fn default_true() -> bool {
    true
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
    /// 分组变更（含软删除墓碑），按 sync_seq 递增
    #[serde(default)]
    pub groups: Vec<SyncGroupDelta>,
    #[serde(default)]
    pub group_cursor: i64,
    #[serde(default)]
    pub latest_group_seq: i64,
    pub server_time: i64,
}

/// 增量拉取的分组变更记录
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncGroupDelta {
    pub id: String,
    pub notebook_id: String,
    pub name: String,
    pub sort: i64,
    pub collapsed: bool,
    pub sync_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

/// 笔记增量推送操作
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SyncNoteOp {
    Create {
        client_op_id: Option<String>,
        id: Option<String>,
        notebook_id: Option<String>,
        /// 所属分组；缺省或 null 表示不分组
        #[serde(default)]
        group_id: Option<String>,
        title: String,
        body_md: String,
        pinned: Option<bool>,
        #[serde(default)]
        visibility: Option<String>,
    },
    Update {
        client_op_id: Option<String>,
        id: String,
        base_version: i64,
        notebook_id: Option<String>,
        /// 分组变更：缺省 = 不改动；显式 null = 移到未分组
        #[serde(
            default,
            deserialize_with = "crate::model::deserialize_tri_state",
            skip_serializing_if = "Option::is_none"
        )]
        group_id: Option<Option<String>>,
        /// 私密笔记标题线索：缺省 = 不改动；显式 null = 清除；字符串 = 设为该线索
        #[serde(
            default,
            deserialize_with = "crate::model::deserialize_tri_state",
            skip_serializing_if = "Option::is_none"
        )]
        title_hint: Option<Option<String>>,
        title: Option<String>,
        body_md: Option<String>,
        pinned: Option<bool>,
        #[serde(default)]
        visibility: Option<String>,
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
    Groups,
}

fn max_seq(conn: &rusqlite::Connection, table: SyncTable) -> i64 {
    let sql = match table {
        SyncTable::Notes => "SELECT COALESCE(MAX(sync_seq), 0) FROM notes",
        SyncTable::VaultItems => "SELECT COALESCE(MAX(sync_seq), 0) FROM vault_items",
        SyncTable::Groups => "SELECT COALESCE(MAX(sync_seq), 0) FROM note_groups",
    };
    conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0)
}

fn next_seq(tx: &rusqlite::Transaction<'_>, table: SyncTable) -> i64 {
    max_seq(tx, table) + 1
}

fn resolve_notebook_id(
    conn: &rusqlite::Connection,
    requested: Option<&str>,
    user_id: &str,
) -> String {
    if let Some(nb_id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        // 与 REST 侧一致：别人私有的笔记本等同于不存在，避免笔记落进看不见的笔记本
        let visible = crate::notebook_visible(conn, user_id, nb_id).unwrap_or(false);
        if visible {
            return nb_id.to_string();
        }
    }
    DEFAULT_NOTEBOOK_ID.to_string()
}

/// 校验分组归属；分组不存在、已删除或不属于该笔记本时返回 None（即未分组）。
/// 同步路径上宁可退化为未分组，也不要因为一个过期 group_id 让整批写入失败。
fn resolve_group_id(
    conn: &rusqlite::Connection,
    notebook_id: &str,
    requested: Option<&str>,
) -> Option<String> {
    let gid = requested.map(str::trim).filter(|s| !s.is_empty())?;
    let exists = conn
        .query_row(
            "SELECT 1 FROM note_groups
             WHERE id = ?1 AND notebook_id = ?2 AND deleted_at IS NULL",
            params![gid, notebook_id],
            |_| Ok(true),
        )
        .optional()
        .unwrap_or(None)
        .is_some();
    if exists {
        Some(gid.to_string())
    } else {
        None
    }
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
    /// 按游标增量拉取笔记与保险库变更（包含删除墓碑，默认 owner）
    pub fn sync_pull(
        &self,
        note_since: i64,
        vault_since: i64,
        limit: Option<usize>,
    ) -> CoreResult<SyncPullResponse> {
        self.sync_pull_for_user(OWNER_USER_ID, true, note_since, vault_since, 0, limit)
    }

    pub fn sync_pull_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        note_since: i64,
        vault_since: i64,
        group_since: i64,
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
        let latest_group_seq = max_seq(conn, SyncTable::Groups);

        let mut note_stmt = conn.prepare(
            "SELECT id, notebook_id, group_id, title, body_md, is_locked, enc_nonce, title_hint, pinned, version, sync_seq, created_at, updated_at, deleted_at,
                    COALESCE(owner_id, 'owner') AS owner_id,
                    COALESCE(visibility, 'private') AS visibility,
                    last_editor_id
             FROM notes
             WHERE sync_seq > ?1
               AND (COALESCE(owner_id, 'owner') = ?2
                    OR (is_locked = 0 AND COALESCE(visibility, 'private') IN ('family_read', 'family_edit')))
             ORDER BY sync_seq ASC
             LIMIT ?3",
        )?;
        let note_rows = note_stmt.query_map(params![note_since, user_id, query_limit], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)? != 0,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, i64>(8)? != 0,
                r.get::<_, i64>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, i64>(11)?,
                r.get::<_, i64>(12)?,
                r.get::<_, Option<i64>>(13)?,
                r.get::<_, String>(14)?,
                r.get::<_, String>(15)?,
                r.get::<_, Option<String>>(16)?,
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
            group_id,
            title,
            raw_body,
            is_locked,
            enc_nonce,
            title_hint,
            pinned,
            version,
            sync_seq,
            created_at,
            updated_at,
            deleted_at,
            owner_id,
            visibility,
            last_editor_id,
        ) in raw_notes
        {
            note_cursor = sync_seq;
            let is_author = owner_id == user_id;
            let body_md = if !is_locked && !is_author {
                sanitize_secret_refs(&raw_body)
            } else {
                raw_body.clone()
            };
            // 上锁私密笔记与已删除墓碑不回传明文标签和衍生索引
            let (tags, attachments) = if is_locked || deleted_at.is_some() {
                (Vec::new(), Vec::new())
            } else {
                (extract_tags(&body_md), load_note_attachments(conn, &id)?)
            };
            let owner_name = user_display_name(conn, &owner_id);
            let last_editor_name = last_editor_id
                .as_deref()
                .map(|eid| user_display_name(conn, eid));
            let can_edit = can_edit_note(&owner_id, &visibility, is_locked, user_id)
                && (is_author || !contains_secret_ref(&raw_body));
            let can_delete = can_delete_note(&owner_id, &visibility, user_id, is_owner);
            notes.push(SyncNoteDelta {
                id,
                notebook_id,
                group_id,
                title,
                body_md,
                is_locked,
                enc_nonce,
                title_hint: if is_locked { title_hint } else { None },
                pinned,
                version,
                sync_seq,
                created_at,
                updated_at,
                deleted_at,
                tags,
                attachments,
                owner_id,
                owner_name,
                visibility,
                last_editor_id,
                last_editor_name,
                can_edit,
                can_delete,
            });
        }

        let mut vault_stmt = conn.prepare(
            "SELECT id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at
             FROM vault_items
             WHERE sync_seq > ?1
               AND COALESCE(user_id, 'owner') = ?2
             ORDER BY sync_seq ASC
             LIMIT ?3",
        )?;
        let vault_rows = vault_stmt.query_map(params![vault_since, user_id, query_limit], |r| {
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

        // 分组变更：分组是笔记本内的组织维度，随笔记一起增量下发。
        // 已软删的分组也要下发墓碑，客户端据此移除本地条目。
        // 只下发调用者可见笔记本下的分组：自建笔记本是私有的，分组名不该串给别的成员
        let mut group_stmt = conn.prepare(
            "SELECT id, notebook_id, name, sort, collapsed, sync_seq, created_at, updated_at, deleted_at
             FROM note_groups g
             WHERE g.sync_seq > ?1
               AND EXISTS (SELECT 1 FROM notebooks nb
                           WHERE nb.id = g.notebook_id
                             AND (nb.owner_id IS NULL OR nb.owner_id = ?3))
             ORDER BY g.sync_seq ASC
             LIMIT ?2",
        )?;
        let group_rows = group_stmt.query_map(params![group_since, query_limit, user_id], |r| {
            Ok(SyncGroupDelta {
                id: r.get(0)?,
                notebook_id: r.get(1)?,
                name: r.get(2)?,
                sort: r.get(3)?,
                collapsed: r.get::<_, i64>(4)? != 0,
                sync_seq: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                deleted_at: r.get(8)?,
            })
        })?;
        let mut groups = Vec::new();
        for row in group_rows {
            groups.push(row?);
        }
        let groups_has_more = groups.len() > capped_limit;
        if groups_has_more {
            groups.truncate(capped_limit);
        }
        let group_cursor = groups.last().map(|g| g.sync_seq).unwrap_or(group_since);

        Ok(SyncPullResponse {
            note_cursor,
            vault_cursor,
            latest_note_seq,
            latest_vault_seq,
            has_more: notes_has_more || vault_has_more || groups_has_more,
            notes,
            vault_items,
            groups,
            group_cursor,
            latest_group_seq,
            server_time: Utc::now().timestamp_millis(),
        })
    }

    /// 批量推送本地离线队列与多端变更（默认 owner）
    pub fn sync_push(&self, req: SyncPushRequest) -> CoreResult<SyncPushResponse> {
        self.sync_push_for_user(OWNER_USER_ID, true, req)
    }

    pub fn sync_push_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        req: SyncPushRequest,
    ) -> CoreResult<SyncPushResponse> {
        let now = Utc::now().timestamp_millis();
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        let mut applied = Vec::new();
        let mut conflicts = Vec::new();

        for op in req.notes {
            apply_note_op(&tx, now, user_id, is_owner, op, &mut applied, &mut conflicts)?;
        }
        for op in req.vault_items {
            apply_vault_op(&tx, now, user_id, op, &mut applied, &mut conflicts)?;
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
    user_id: &str,
    is_owner: bool,
    op: SyncNoteOp,
    applied: &mut Vec<SyncAppliedItem>,
    conflicts: &mut Vec<SyncConflict>,
) -> CoreResult<()> {
    match op {
        SyncNoteOp::Create {
            client_op_id,
            id,
            notebook_id,
            group_id,
            title,
            body_md,
            pinned,
            visibility,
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

            let resolved_nb = resolve_notebook_id(tx, notebook_id.as_deref(), user_id);
            let vis = match visibility.as_deref() {
                Some(v) => match validate_visibility(v) {
                    Ok(valid) => valid.to_string(),
                    Err(_) => {
                        conflicts.push(build_conflict(
                            "note",
                            target_id,
                            client_op_id,
                            "invalid_visibility",
                            None,
                            None,
                        ));
                        return Ok(());
                    }
                },
                None if resolved_nb == FAMILY_NOTEBOOK_ID => "family_edit".to_string(),
                None => "private".to_string(),
            };
            let clean_title = if title.trim().is_empty() {
                "未命名笔记".to_string()
            } else {
                title
            };
            // 分组必须存在且属于目标笔记本；不合法则退化为「未分组」，不让同步整体失败
            let resolved_group = resolve_group_id(tx, &resolved_nb, group_id.as_deref());
            let seq = next_seq(tx, SyncTable::Notes);
            tx.execute(
                "INSERT INTO notes (id, notebook_id, group_id, title, body_md, is_locked, pinned, version, sync_seq, created_at, updated_at, owner_id, visibility, last_editor_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 1, ?7, ?8, ?8, ?9, ?10, ?9)",
                params![
                    &target_id,
                    &resolved_nb,
                    &resolved_group,
                    &clean_title,
                    &body_md,
                    i64::from(pinned.unwrap_or(false)),
                    seq,
                    now,
                    user_id,
                    &vis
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
            group_id,
            title_hint,
            title,
            body_md,
            pinned,
            visibility,
        } => {
            let row = tx
                .query_row(
                    "SELECT notebook_id, group_id, title, body_md, is_locked, title_hint, pinned, version, updated_at, deleted_at,
                            COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                     FROM notes WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)? != 0,
                            r.get::<_, Option<String>>(5)?,
                            r.get::<_, i64>(6)? != 0,
                            r.get::<_, i64>(7)?,
                            r.get::<_, i64>(8)?,
                            r.get::<_, Option<i64>>(9)?,
                            r.get::<_, String>(10)?,
                            r.get::<_, String>(11)?,
                        ))
                    },
                )
                .optional()?;
            let Some((
                cur_nb,
                cur_group,
                cur_title,
                cur_body,
                is_locked,
                cur_hint,
                cur_pinned,
                cur_ver,
                cur_upd,
                deleted_at,
                owner_id,
                cur_vis,
            )) = row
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
            if !can_view_note(&owner_id, &cur_vis, is_locked, user_id) {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "not_found",
                    None,
                    None,
                ));
                return Ok(());
            }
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
            if !can_edit_note(&owner_id, &cur_vis, is_locked, user_id)
                || (owner_id != user_id && contains_secret_ref(&cur_body))
            {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "forbidden",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
            if let Some(ref req_vis) = visibility {
                match validate_visibility(req_vis) {
                    Ok(v) => {
                        if v != cur_vis && owner_id != user_id {
                            conflicts.push(build_conflict(
                                "note",
                                id,
                                client_op_id,
                                "forbidden",
                                Some(cur_ver),
                                Some(cur_upd),
                            ));
                            return Ok(());
                        }
                    }
                    Err(_) => {
                        conflicts.push(build_conflict(
                            "note",
                            id,
                            client_op_id,
                            "invalid_visibility",
                            Some(cur_ver),
                            Some(cur_upd),
                        ));
                        return Ok(());
                    }
                }
            }
            if let Some(ref req_nb) = notebook_id {
                if req_nb != &cur_nb && owner_id != user_id {
                    conflicts.push(build_conflict(
                        "note",
                        id,
                        client_op_id,
                        "forbidden",
                        Some(cur_ver),
                        Some(cur_upd),
                    ));
                    return Ok(());
                }
                if req_nb != &cur_nb
                    && !crate::notebook_visible(tx, user_id, req_nb).unwrap_or(false)
                {
                    conflicts.push(build_conflict(
                        "note",
                        id,
                        client_op_id,
                        "invalid_notebook",
                        Some(cur_ver),
                        Some(cur_upd),
                    ));
                    return Ok(());
                }
            }
            if let Some(req_pin) = pinned {
                if req_pin != cur_pinned && owner_id != user_id {
                    conflicts.push(build_conflict(
                        "note",
                        id,
                        client_op_id,
                        "forbidden",
                        Some(cur_ver),
                        Some(cur_upd),
                    ));
                    return Ok(());
                }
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

            let nb_snapshot = cur_nb.clone();
            let new_nb = notebook_id
                .as_deref()
                .map(|req_nb| resolve_notebook_id(tx, Some(req_nb), user_id))
                .unwrap_or(cur_nb);
            let nb_changed = new_nb != nb_snapshot;
            // 分组：显式指定则按目标笔记本校验；未指定但换了本则清空（旧分组属于旧本）
            let new_group: Option<String> = match group_id {
                Some(None) => None,
                Some(Some(ref g)) => resolve_group_id(tx, &new_nb, Some(g)),
                None if nb_changed => None,
                None => cur_group.clone(),
            };
            let new_vis = match visibility.as_deref() {
                Some(v) => validate_visibility(v)?.to_string(),
                None if new_nb == FAMILY_NOTEBOOK_ID && cur_vis == "private" && owner_id == user_id => {
                    "family_edit".to_string()
                }
                None => cur_vis,
            };
            let new_title = title.unwrap_or(cur_title);
            let new_body = body_md.unwrap_or_else(|| cur_body.clone());
            // 标题线索只对上锁笔记有意义；未上锁笔记标题即明文，线索一律清空
            let new_hint: Option<String> = if is_locked {
                match title_hint {
                    Some(None) => None,
                    Some(Some(ref h)) => {
                        let h = h.trim();
                        if h.is_empty() {
                            None
                        } else {
                            Some(crate::truncate_chars(h, crate::MAX_TITLE_HINT_CHARS))
                        }
                    }
                    None => cur_hint.clone(),
                }
            } else {
                None
            };
            let new_pinned = if owner_id == user_id {
                pinned.unwrap_or(cur_pinned)
            } else {
                cur_pinned
            };
            let new_ver = cur_ver + 1;
            let seq = next_seq(tx, SyncTable::Notes);

            if new_body != cur_body {
                tx.execute(
                    "INSERT INTO note_revisions (id, note_id, body_md, created_at, editor_id) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![Uuid::new_v4().to_string(), &id, &cur_body, now, user_id],
                )?;
            }

            tx.execute(
                "UPDATE notes
                 SET notebook_id = ?1, group_id = ?2, title = ?3, body_md = ?4, title_hint = ?5, pinned = ?6, version = ?7, sync_seq = ?8, updated_at = ?9, visibility = ?10, last_editor_id = ?11
                 WHERE id = ?12",
                params![
                    &new_nb,
                    &new_group,
                    &new_title,
                    &new_body,
                    &new_hint,
                    i64::from(new_pinned),
                    new_ver,
                    seq,
                    now,
                    &new_vis,
                    user_id,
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
                    "SELECT version, updated_at, deleted_at, COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private'), is_locked
                     FROM notes WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, Option<i64>>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, i64>(5)? != 0,
                        ))
                    },
                )
                .optional()?;
            let Some((cur_ver, cur_upd, deleted_at, owner_id, cur_vis, is_locked)) = row else {
                conflicts.push(build_conflict("note", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if !can_view_note(&owner_id, &cur_vis, is_locked, user_id) {
                conflicts.push(build_conflict("note", id, client_op_id, "not_found", None, None));
                return Ok(());
            }
            if !can_delete_note(&owner_id, &cur_vis, user_id, is_owner) {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    "forbidden",
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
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
                    "SELECT title, body_md, is_locked, version, deleted_at, COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private'), updated_at
                     FROM notes WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)? != 0,
                            r.get::<_, i64>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, String>(6)?,
                            r.get::<_, i64>(7)?,
                        ))
                    },
                )
                .optional()?;
            let Some((title, body_md, is_locked, cur_ver, deleted_at, owner_id, cur_vis, cur_upd)) = row
            else {
                conflicts.push(build_conflict("note", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if !can_delete_note(&owner_id, &cur_vis, user_id, is_owner) {
                conflicts.push(build_conflict(
                    "note",
                    id,
                    client_op_id,
                    if owner_id == user_id || cur_vis != "private" {
                        "forbidden"
                    } else {
                        "not_found"
                    },
                    Some(cur_ver),
                    Some(cur_upd),
                ));
                return Ok(());
            }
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
    user_id: &str,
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
                "INSERT INTO vault_items (id, user_id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, NULL)",
                params![&target_id, user_id, &ct, &nonce, seq, now],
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
                    "SELECT ciphertext, nonce, version, updated_at, deleted_at, COALESCE(user_id, 'owner')
                     FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, Vec<u8>>(0)?,
                            r.get::<_, Vec<u8>>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                            r.get::<_, String>(5)?,
                        ))
                    },
                )
                .optional()?;
            let Some((old_ct, old_nonce, cur_ver, cur_upd, deleted_at, item_owner)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if item_owner != user_id {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            }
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
                    "SELECT version, updated_at, deleted_at, COALESCE(user_id, 'owner')
                     FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, Option<i64>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?;
            let Some((cur_ver, cur_upd, deleted_at, item_owner)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if item_owner != user_id {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            }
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
                    "SELECT version, deleted_at, COALESCE(user_id, 'owner')
                     FROM vault_items WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, Option<i64>>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()?;
            let Some((cur_ver, deleted_at, item_owner)) = row else {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            };
            if item_owner != user_id {
                conflicts.push(build_conflict("vault", id, client_op_id, "not_found", None, None));
                return Ok(());
            }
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
                ..Default::default()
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
                    group_id: None,
                    title: Some("第一条修改".into()),
                    body_md: None,
                    enc_nonce: None,
                    pinned: None,
                    base_version: n1.version,
                    ..Default::default()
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
    fn sync_push_cannot_write_into_private_notebook_of_another_user() {
        let (_dir, core) = make_core();
        let private_nb = core
            .create_notebook_for_user(
                OWNER_USER_ID,
                crate::model::CreateNotebookInput { name: "只属于主人".into() },
            )
            .unwrap();
        let member = "member-1";
        let note = core
            .create_note_for_user(
                member,
                false,
                CreateNoteInput {
                    notebook_id: Some("inbox".into()),
                    title: "成员的笔记".into(),
                    body_md: "正文".into(),
                    ..Default::default()
                },
            )
            .unwrap();

        // 换本到别人的私有笔记本：报冲突，笔记留在收件箱
        let res = core
            .sync_push_for_user(
                member,
                false,
                SyncPushRequest {
                    notes: vec![SyncNoteOp::Update {
                        client_op_id: Some("op-move".into()),
                        id: note.id.clone(),
                        base_version: note.version,
                        notebook_id: Some(private_nb.id.clone()),
                        group_id: None,
                        title_hint: None,
                        title: None,
                        body_md: None,
                        pinned: None,
                        visibility: None,
                    }],
                    vault_items: vec![],
                },
            )
            .unwrap();
        assert_eq!(res.conflicts.len(), 1);
        assert_eq!(res.conflicts[0].reason, "invalid_notebook");
        assert_eq!(core.get_note_for_user(member, false, &note.id).unwrap().notebook_id, "inbox");

        // 新建时指名别人的私有笔记本：回落到收件箱，不串门
        let res = core
            .sync_push_for_user(
                member,
                false,
                SyncPushRequest {
                    notes: vec![SyncNoteOp::Create {
                        client_op_id: Some("op-create".into()),
                        id: Some("note-from-member".into()),
                        notebook_id: Some(private_nb.id.clone()),
                        group_id: None,
                        title: "串门笔记".into(),
                        body_md: "正文".into(),
                        pinned: None,
                        visibility: None,
                    }],
                    vault_items: vec![],
                },
            )
            .unwrap();
        assert!(res.conflicts.is_empty());
        assert_eq!(
            core.get_note_for_user(member, false, "note-from-member")
                .unwrap()
                .notebook_id,
            "inbox"
        );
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
                ..Default::default()
            })
            .unwrap();
        core.update_note(
            &seed.id,
            UpdateNoteInput {
                notebook_id: None,
                group_id: None,
                title: Some("服务端较新版本".into()),
                body_md: None,
                enc_nonce: None,
                pinned: None,
                base_version: seed.version,
                ..Default::default()
            },
        )
        .unwrap();

        let res = core
            .sync_push(SyncPushRequest {
                notes: vec![
                    SyncNoteOp::Update {
                    title_hint: None,
                        client_op_id: Some("op-stale".into()),
                        id: seed.id.clone(),
                        base_version: 1,
                        notebook_id: None,
                        group_id: None,
                        title: Some("旧设备尝试覆盖".into()),
                        body_md: None,
                        pinned: None,
                        visibility: None,
                    },
                    SyncNoteOp::Create {
                        client_op_id: Some("op-new".into()),
                        id: Some("note-from-b".into()),
                        notebook_id: Some("non_existent_nb".into()),
                        group_id: None,
                        title: "设备B新增".into(),
                        body_md: "正文 #sync".into(),
                        pinned: Some(true),
                        visibility: None,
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
