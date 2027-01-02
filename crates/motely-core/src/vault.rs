use chrono::Utc;
use rusqlite::params;
use uuid::Uuid;

use crate::model::{
    CoreError, CoreResult, UpsertVaultItemInput, VaultInitInput, VaultItemRecord,
    VaultRevisionRecord, VaultWrappedKey, OWNER_USER_ID,
};
use crate::MotelyCore;

const MAX_VAULT_REVISIONS: usize = 5;

fn decode_hex_field(raw: &str, label: &str) -> CoreResult<Vec<u8>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput(format!("{label} 不能为空")));
    }
    hex::decode(trimmed).map_err(|e| CoreError::InvalidInput(format!("{label} 不是有效的 Hex: {e}")))
}

fn validate_wrapped_keys(keys: &[VaultWrappedKey]) -> CoreResult<()> {
    if keys.is_empty() {
        return Err(CoreError::InvalidInput("至少需要提供一份保险库密钥封装".into()));
    }
    let has_root = keys
        .iter()
        .any(|k| k.method == "passphrase" || k.method == "recovery");
    if !has_root {
        return Err(CoreError::InvalidInput(
            "保险库必须保留主密语或恢复密钥作为根封装".into(),
        ));
    }
    for k in keys {
        if !matches!(
            k.method.as_str(),
            "passphrase" | "recovery" | "prf" | "keychain"
        ) {
            return Err(CoreError::InvalidInput(format!(
                "不支持的密钥封装方式: {}",
                k.method
            )));
        }
        decode_hex_field(&k.wrapped_key_hex, "wrapped_key")?;
        if let Some(salt) = &k.salt_hex {
            if !salt.trim().is_empty() {
                decode_hex_field(salt, "salt")?;
            }
        }
    }
    Ok(())
}

impl MotelyCore {
    /// 读取所有保险库 KEK 封装条目（默认归属 owner）
    pub fn get_vault_keys(&self) -> CoreResult<Vec<VaultWrappedKey>> {
        self.get_vault_keys_for_user(OWNER_USER_ID)
    }

    pub fn get_vault_keys_for_user(&self, user_id: &str) -> CoreResult<Vec<VaultWrappedKey>> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut stmt = db.conn().prepare(
            "SELECT id, method, credential_id, kdf_params, salt, wrapped_key
             FROM vault_wrapped_keys
             WHERE COALESCE(user_id, 'owner') = ?1
             ORDER BY CASE method WHEN 'passphrase' THEN 0 WHEN 'recovery' THEN 1 ELSE 2 END, id ASC",
        )?;
        let rows = stmt.query_map(params![user_id], |r| {
            let salt_blob: Option<Vec<u8>> = r.get(4)?;
            let wrapped_blob: Vec<u8> = r.get(5)?;
            Ok(VaultWrappedKey {
                id: r.get(0)?,
                method: r.get(1)?,
                credential_id: r.get(2)?,
                kdf_params: r.get(3)?,
                salt_hex: salt_blob.map(hex::encode),
                wrapped_key_hex: hex::encode(wrapped_blob),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 统计未删除的保险库条目数
    pub fn count_vault_items(&self) -> CoreResult<i64> {
        self.count_vault_items_for_user(OWNER_USER_ID)
    }

    pub fn count_vault_items_for_user(&self, user_id: &str) -> CoreResult<i64> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let cnt: i64 = db.conn().query_row(
            "SELECT count(*) FROM vault_items WHERE deleted_at IS NULL AND COALESCE(user_id, 'owner') = ?1",
            params![user_id],
            |r| r.get(0),
        )?;
        Ok(cnt)
    }

    /// 首次初始化保险库（已存在封装时拒绝重复初始化）
    pub fn init_vault(&self, input: VaultInitInput) -> CoreResult<Vec<VaultWrappedKey>> {
        self.init_vault_for_user(OWNER_USER_ID, input)
    }

    pub fn init_vault_for_user(
        &self,
        user_id: &str,
        input: VaultInitInput,
    ) -> CoreResult<Vec<VaultWrappedKey>> {
        validate_wrapped_keys(&input.keys)?;
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let existing: i64 = tx.query_row(
            "SELECT count(*) FROM vault_wrapped_keys WHERE COALESCE(user_id, 'owner') = ?1",
            params![user_id],
            |r| r.get(0),
        )?;
        if existing > 0 {
            return Err(CoreError::InvalidInput("密码保险库已初始化".into()));
        }

        insert_wrapped_keys(&tx, user_id, &input.keys)?;
        tx.commit()?;
        drop(db);
        self.get_vault_keys_for_user(user_id)
    }

    /// 替换保险库密钥封装（如更改主密语、重置恢复密钥或叠加指纹封装）
    pub fn replace_vault_keys(&self, keys: Vec<VaultWrappedKey>) -> CoreResult<Vec<VaultWrappedKey>> {
        self.replace_vault_keys_for_user(OWNER_USER_ID, keys)
    }

    pub fn replace_vault_keys_for_user(
        &self,
        user_id: &str,
        keys: Vec<VaultWrappedKey>,
    ) -> CoreResult<Vec<VaultWrappedKey>> {
        validate_wrapped_keys(&keys)?;
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let existing: i64 = tx.query_row(
            "SELECT count(*) FROM vault_wrapped_keys WHERE COALESCE(user_id, 'owner') = ?1",
            params![user_id],
            |r| r.get(0),
        )?;
        if existing == 0 {
            return Err(CoreError::InvalidInput("密码保险库尚未初始化".into()));
        }

        tx.execute(
            "DELETE FROM vault_wrapped_keys WHERE COALESCE(user_id, 'owner') = ?1",
            params![user_id],
        )?;
        insert_wrapped_keys(&tx, user_id, &keys)?;
        tx.commit()?;
        drop(db);
        self.get_vault_keys_for_user(user_id)
    }

    /// 列出活跃或回收站中的保险库密文条目
    pub fn list_vault_items(&self, only_deleted: bool) -> CoreResult<Vec<VaultItemRecord>> {
        self.list_vault_items_for_user(OWNER_USER_ID, only_deleted)
    }

    pub fn list_vault_items_for_user(
        &self,
        user_id: &str,
        only_deleted: bool,
    ) -> CoreResult<Vec<VaultItemRecord>> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let sql = if only_deleted {
            "SELECT id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at
             FROM vault_items
             WHERE COALESCE(user_id, 'owner') = ?1 AND deleted_at IS NOT NULL
             ORDER BY deleted_at DESC"
        } else {
            "SELECT id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at
             FROM vault_items
             WHERE COALESCE(user_id, 'owner') = ?1 AND deleted_at IS NULL
             ORDER BY updated_at DESC"
        };
        let mut stmt = db.conn().prepare(sql)?;
        let rows = stmt.query_map(params![user_id], |r| {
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
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 新建或更新保险库密文条目（更新强制乐观锁 base_version，并保留最近 5 条密文历史）
    pub fn upsert_vault_item(&self, input: UpsertVaultItemInput) -> CoreResult<VaultItemRecord> {
        self.upsert_vault_item_for_user(OWNER_USER_ID, input)
    }

    pub fn upsert_vault_item_for_user(
        &self,
        user_id: &str,
        input: UpsertVaultItemInput,
    ) -> CoreResult<VaultItemRecord> {
        let ct = decode_hex_field(&input.ciphertext_hex, "ciphertext")?;
        let nonce = decode_hex_field(&input.nonce_hex, "nonce")?;
        if nonce.len() != 12 {
            return Err(CoreError::InvalidInput("AES-GCM nonce 必须为 12 字节".into()));
        }

        let now = Utc::now().timestamp_millis();
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM vault_items",
                [],
                |r| r.get(0),
            )
            .unwrap_or(1);

        let item_id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let existing: Option<(Vec<u8>, Vec<u8>, i64, Option<i64>, String)> = tx
            .query_row(
                "SELECT ciphertext, nonce, version, deleted_at, COALESCE(user_id, 'owner')
                 FROM vault_items WHERE id = ?1",
                params![&item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .ok();

        let version = match existing {
            None => {
                if let Some(bv) = input.base_version {
                    if bv != 0 {
                        return Err(CoreError::NotFound(format!("保险库条目不存在: {item_id}")));
                    }
                }
                tx.execute(
                    "INSERT INTO vault_items (id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at, user_id)
                     VALUES (?1, ?2, ?3, 1, ?4, ?5, NULL, ?6)",
                    params![&item_id, &ct, &nonce, next_seq, now, user_id],
                )?;
                1
            }
            Some((old_ct, old_nonce, cur_ver, deleted_at, item_owner)) => {
                if item_owner != user_id {
                    return Err(CoreError::NotFound(format!("保险库条目不存在: {item_id}")));
                }
                if deleted_at.is_some() {
                    return Err(CoreError::NotFound(format!("保险库条目已在回收站: {item_id}")));
                }
                let base_ver = input.base_version.ok_or_else(|| {
                    CoreError::InvalidInput("更新保险库条目必须携带 base_version".into())
                })?;
                if base_ver != cur_ver {
                    return Err(CoreError::VersionConflict { current: cur_ver });
                }

                // 保存旧密文到历史版本，仅保留最近 MAX_VAULT_REVISIONS 条
                tx.execute(
                    "INSERT INTO vault_revisions (id, item_id, ciphertext, nonce, version, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        Uuid::new_v4().to_string(),
                        &item_id,
                        &old_ct,
                        &old_nonce,
                        cur_ver,
                        now
                    ],
                )?;
                tx.execute(
                    "DELETE FROM vault_revisions
                     WHERE item_id = ?1 AND id NOT IN (
                         SELECT id FROM vault_revisions
                         WHERE item_id = ?1
                         ORDER BY version DESC, created_at DESC
                         LIMIT ?2
                     )",
                    params![&item_id, MAX_VAULT_REVISIONS as i64],
                )?;

                let next_ver = cur_ver + 1;
                tx.execute(
                    "UPDATE vault_items
                     SET ciphertext = ?1, nonce = ?2, version = ?3, sync_seq = ?4, updated_at = ?5
                     WHERE id = ?6 AND COALESCE(user_id, 'owner') = ?7",
                    params![&ct, &nonce, next_ver, next_seq, now, &item_id, user_id],
                )?;
                next_ver
            }
        };

        tx.commit()?;
        Ok(VaultItemRecord {
            id: item_id,
            ciphertext_hex: hex::encode(ct),
            nonce_hex: hex::encode(nonce),
            version,
            sync_seq: next_seq,
            updated_at: now,
            deleted_at: None,
        })
    }

    /// 软删除保险库条目（移入回收站）
    pub fn delete_vault_item(&self, id: &str) -> CoreResult<()> {
        self.delete_vault_item_for_user(OWNER_USER_ID, id)
    }

    pub fn delete_vault_item_for_user(&self, user_id: &str, id: &str) -> CoreResult<()> {
        let now = Utc::now().timestamp_millis();
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM vault_items", [], |r| r.get(0))
            .unwrap_or(1);
        let affected = tx.execute(
            "UPDATE vault_items
             SET deleted_at = ?1, updated_at = ?1, sync_seq = ?2
             WHERE id = ?3 AND COALESCE(user_id, 'owner') = ?4 AND deleted_at IS NULL",
            params![now, next_seq, id, user_id],
        )?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("保险库条目不存在: {id}")));
        }
        tx.commit()?;
        Ok(())
    }

    /// 从回收站恢复保险库条目
    pub fn restore_vault_item(&self, id: &str) -> CoreResult<VaultItemRecord> {
        self.restore_vault_item_for_user(OWNER_USER_ID, id)
    }

    pub fn restore_vault_item_for_user(
        &self,
        user_id: &str,
        id: &str,
    ) -> CoreResult<VaultItemRecord> {
        let now = Utc::now().timestamp_millis();
        let mut db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM vault_items", [], |r| r.get(0))
            .unwrap_or(1);
        let affected = tx.execute(
            "UPDATE vault_items
             SET deleted_at = NULL, updated_at = ?1, sync_seq = ?2
             WHERE id = ?3 AND COALESCE(user_id, 'owner') = ?4 AND deleted_at IS NOT NULL",
            params![now, next_seq, id, user_id],
        )?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("回收站中未找到保险库条目: {id}")));
        }
        let rec = tx.query_row(
            "SELECT id, ciphertext, nonce, version, sync_seq, updated_at, deleted_at
             FROM vault_items WHERE id = ?1",
            params![id],
            |r| {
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
            },
        )?;
        tx.commit()?;
        Ok(rec)
    }

    /// 彻底清除回收站中的保险库条目（级联删除 vault_revisions）
    pub fn purge_vault_item(&self, id: &str) -> CoreResult<()> {
        self.purge_vault_item_for_user(OWNER_USER_ID, id)
    }

    pub fn purge_vault_item_for_user(&self, user_id: &str, id: &str) -> CoreResult<()> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let affected = db.conn().execute(
            "DELETE FROM vault_items
             WHERE id = ?1 AND COALESCE(user_id, 'owner') = ?2 AND deleted_at IS NOT NULL",
            params![id, user_id],
        )?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("回收站中未找到保险库条目: {id}")));
        }
        Ok(())
    }

    /// 读取保险库条目的历史密文版本（最多 5 条）
    pub fn list_vault_revisions(&self, item_id: &str) -> CoreResult<Vec<VaultRevisionRecord>> {
        self.list_vault_revisions_for_user(OWNER_USER_ID, item_id)
    }

    pub fn list_vault_revisions_for_user(
        &self,
        user_id: &str,
        item_id: &str,
    ) -> CoreResult<Vec<VaultRevisionRecord>> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let owned: i64 = db
            .conn()
            .query_row(
                "SELECT count(*) FROM vault_items WHERE id = ?1 AND COALESCE(user_id, 'owner') = ?2",
                params![item_id, user_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if owned == 0 {
            return Err(CoreError::NotFound(format!("保险库条目不存在: {item_id}")));
        }
        let mut stmt = db.conn().prepare(
            "SELECT id, item_id, ciphertext, nonce, version, created_at
             FROM vault_revisions
             WHERE item_id = ?1
             ORDER BY version DESC, created_at DESC
             LIMIT 5",
        )?;
        let rows = stmt.query_map(params![item_id], |r| {
            let ct: Vec<u8> = r.get(2)?;
            let nonce: Vec<u8> = r.get(3)?;
            Ok(VaultRevisionRecord {
                id: r.get(0)?,
                item_id: r.get(1)?,
                ciphertext_hex: hex::encode(ct),
                nonce_hex: hex::encode(nonce),
                version: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

fn insert_wrapped_keys(
    tx: &rusqlite::Transaction<'_>,
    user_id: &str,
    keys: &[VaultWrappedKey],
) -> CoreResult<()> {
    for k in keys {
        let wrapped_blob = decode_hex_field(&k.wrapped_key_hex, "wrapped_key")?;
        let salt_blob: Option<Vec<u8>> = match &k.salt_hex {
            Some(s) if !s.trim().is_empty() => Some(decode_hex_field(s, "salt")?),
            _ => None,
        };
        let raw_id = if k.id.trim().is_empty() {
            Uuid::new_v4().to_string()
        } else {
            k.id.clone()
        };
        // 多用户场景避免前端默认固定 id 撞主键（保留 owner 兼容）
        let id = if user_id == OWNER_USER_ID || raw_id.starts_with(&format!("{user_id}:")) {
            raw_id
        } else {
            format!("{user_id}:{raw_id}")
        };
        tx.execute(
            "INSERT INTO vault_wrapped_keys (id, method, credential_id, kdf_params, salt, wrapped_key, user_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                &k.method,
                &k.credential_id,
                &k.kdf_params,
                salt_blob,
                wrapped_blob,
                user_id
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::StorageKey;
    use crate::model::{CreateNoteInput, LockNoteInput, UnlockNoteInput};
    use tempfile::tempdir;

    fn sample_key(method: &str, id: &str) -> VaultWrappedKey {
        VaultWrappedKey {
            id: id.into(),
            method: method.into(),
            credential_id: None,
            kdf_params: Some(r#"{"alg":"PBKDF2","iter":600000}"#.into()),
            salt_hex: Some("00112233445566778899aabbccddeeff".into()),
            wrapped_key_hex: "deadbeef".repeat(12),
        }
    }

    #[test]
    fn vault_init_crud_revisions_and_trash() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), Some(StorageKey::generate())).unwrap();

        assert!(core.get_vault_keys().unwrap().is_empty());
        let keys = core
            .init_vault(VaultInitInput {
                keys: vec![
                    sample_key("passphrase", "k1"),
                    sample_key("recovery", "k2"),
                ],
            })
            .unwrap();
        assert_eq!(keys.len(), 2);

        // 防重复初始化
        assert!(core
            .init_vault(VaultInitInput {
                keys: vec![sample_key("passphrase", "k3")],
            })
            .is_err());

        // 创建条目
        let nonce_1 = "11".repeat(12);
        let item = core
            .upsert_vault_item(UpsertVaultItemInput {
                id: Some("item-1".into()),
                ciphertext_hex: "aabbccdd".into(),
                nonce_hex: nonce_1.clone(),
                base_version: None,
            })
            .unwrap();
        assert_eq!(item.version, 1);
        assert_eq!(core.count_vault_items().unwrap(), 1);

        // 乐观锁冲突
        let err = core
            .upsert_vault_item(UpsertVaultItemInput {
                id: Some("item-1".into()),
                ciphertext_hex: "1122".into(),
                nonce_hex: nonce_1.clone(),
                base_version: Some(99),
            })
            .unwrap_err();
        assert!(matches!(err, CoreError::VersionConflict { current: 1 }));

        // 连续更新 7 次 -> 应最多保留 5 条历史密文
        let mut cur_ver = 1;
        for i in 0..7u8 {
            let updated = core
                .upsert_vault_item(UpsertVaultItemInput {
                    id: Some("item-1".into()),
                    ciphertext_hex: hex::encode(vec![i; 16]),
                    nonce_hex: hex::encode([i; 12]),
                    base_version: Some(cur_ver),
                })
                .unwrap();
            cur_ver = updated.version;
        }
        assert_eq!(cur_ver, 8);
        let revs = core.list_vault_revisions("item-1").unwrap();
        assert_eq!(revs.len(), 5);
        assert_eq!(revs[0].version, 7);
        assert_eq!(revs[4].version, 3);

        // 软删除 -> 恢复 -> 再删除并彻底清除
        core.delete_vault_item("item-1").unwrap();
        assert!(core.list_vault_items(false).unwrap().is_empty());
        assert_eq!(core.list_vault_items(true).unwrap().len(), 1);

        let restored = core.restore_vault_item("item-1").unwrap();
        assert!(restored.deleted_at.is_none());

        core.delete_vault_item("item-1").unwrap();
        core.purge_vault_item("item-1").unwrap();
        assert!(core.list_vault_items(true).unwrap().is_empty());
    }

    #[test]
    fn note_lock_clears_fts_and_revisions_and_unlock_restores_search() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), Some(StorageKey::generate())).unwrap();

        let n1 = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "核心密钥记录".into(),
                body_md: "生产服务器密码在这里 #机密".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        let n2 = core
            .update_note(
                &n1.id,
                crate::model::UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: None,
                    body_md: Some("生产服务器新密码记录 #机密".into()),
                    enc_nonce: None,
                    pinned: None,
                    base_version: n1.version,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(core.list_revisions(&n1.id).unwrap().len(), 1);
        assert_eq!(core.search("服务器", 10).unwrap().len(), 1);

        // 上锁：服务端必须抹除 FTS 索引、标签与明文版本历史
        let locked = core
            .lock_note(
                &n1.id,
                LockNoteInput {
                title_hint: None,
                    title_placeholder: Some("🔒 私密笔记".into()),
                    ciphertext: "deadbeefcafebabe".into(),
                    enc_nonce: "aa".repeat(12),
                    base_version: n2.version,
                },
            )
            .unwrap();
        assert!(locked.is_locked);
        assert_eq!(locked.version, n2.version + 1);
        assert!(core.search("服务器", 10).unwrap().is_empty());
        assert!(core.list_revisions(&n1.id).unwrap().is_empty());
        assert!(core.list_tags().unwrap().is_empty());

        // 在上锁状态下继续更新密文：不可产生版本历史或 FTS
        let locked2 = core
            .update_note(
                &n1.id,
                crate::model::UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: None,
                    body_md: Some("cafebabe12345678".into()),
                    enc_nonce: Some("bb".repeat(12)),
                    pinned: None,
                    base_version: locked.version,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(locked2.enc_nonce.as_deref(), Some(&"bb".repeat(12)[..]));
        assert!(core.list_revisions(&n1.id).unwrap().is_empty());

        // 解除上锁：重建 FTS 与标签
        let unlocked = core
            .unlock_note(
                &n1.id,
                UnlockNoteInput {
                    title: "解密后的标题".into(),
                    body_md: "生产服务器恢复明文 #机密".into(),
                    base_version: locked2.version,
                },
            )
            .unwrap();
        assert!(!unlocked.is_locked);
        assert!(unlocked.enc_nonce.is_none());
        assert_eq!(core.search("服务器", 10).unwrap().len(), 1);
        assert_eq!(core.list_tags().unwrap().len(), 1);
    }

    #[test]
    fn e2ee_attachment_skips_thumbnail_and_returns_ciphertext() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), Some(StorageKey::generate())).unwrap();
        let cipher = b"opaque-aes-gcm-ciphertext-bytes";
        let nonce = "cc".repeat(12);
        let meta = core
            .save_e2ee_attachment("secret.png", "image/png", true, &nonce, cipher)
            .unwrap();
        assert!(meta.e2ee);
        assert!(meta.is_image);
        assert_eq!(meta.enc_nonce.as_deref(), Some(nonce.as_str()));

        let (read_meta, bytes, is_thumb) = core.read_attachment(&meta.sha256, Some(256)).unwrap();
        assert!(!is_thumb);
        assert!(read_meta.e2ee);
        assert_eq!(bytes, cipher);
    }
}
