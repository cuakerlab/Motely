pub mod blob;
pub mod crypto;
pub mod db;
pub mod drop;
pub mod model;
pub mod ops;
pub mod search;
pub mod sync;
pub mod vault;

use std::collections::{BTreeSet, HashMap};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, ImageFormat, ImageReader};
use rusqlite::params;
use uuid::Uuid;

use crate::blob::{compute_sha256_hex, validate_sha256, BlobStore, LocalEncryptedBlobStore};
use crate::crypto::StorageKey;
use crate::db::Database;
use crate::model::{
    validate_visibility, AttachmentMeta, CoreError, CoreResult, CreateGroupInput,
    CreateNotebookInput, CreateNoteInput, LockNoteInput, Note, NoteGroup, NoteRevision,
    NoteSummary, Notebook, SearchHit, TagCount, UnlockNoteInput, UpdateGroupInput, UpdateNoteInput,
    FAMILY_NOTEBOOK_ID, OWNER_USER_ID,
};
use crate::search::{build_fts_query, extract_tags, parse_search_query, split_blocks, tokenize_cjk};

/// 仅这些安全位图 MIME 支持在正文中内联预览，其余一切文件（含 SVG/PDF/ZIP）均强制下载
pub(crate) const SAFE_INLINE_IMAGE_MIMES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/avif",
];

pub(crate) const MAX_IMAGE_DIM: u32 = 16_384;
pub(crate) const MAX_IMAGE_PIXELS: u64 = 100_000_000;

/// 私密笔记标题线索最大字符数（按 Unicode 字符计，不切坏中文/emoji）
pub(crate) const MAX_TITLE_HINT_CHARS: usize = 60;

/// 笔记本自定义名最大字符数。比分组名（80）短——侧边栏一行要放得下
pub const MAX_NOTEBOOK_NAME_CHARS: usize = 40;

/// 笔记本对用户是否可见：内置笔记本（`owner_id` 为 NULL）所有人可见，
/// 自建笔记本只对创建者可见。所有写入路径都要过这一关，否则笔记或分组
/// 会落进别人看不见的笔记本里——列表查不到，等于凭空消失
pub(crate) fn notebook_visible(
    conn: &rusqlite::Connection,
    user_id: &str,
    notebook_id: &str,
) -> CoreResult<bool> {
    let visible: i64 = conn.query_row(
        "SELECT count(*) FROM notebooks
         WHERE id = ?1 AND deleted_at IS NULL AND (owner_id IS NULL OR owner_id = ?2)",
        params![notebook_id, user_id],
        |r| r.get(0),
    )?;
    Ok(visible > 0)
}

/// 按字符（而非字节）截断，避免把多字节字符切坏
pub(crate) fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

/// 根据文件头魔数识别图片 MIME（兼容历史 WebP 缩略图与新生成的高压缩 JPEG 缩略图）
pub fn detect_image_mime<'a>(bytes: &[u8], fallback: &'a str) -> &'a str {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return "image/jpeg";
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return "image/png";
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return "image/gif";
    }
    fallback
}

fn is_webp_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

fn has_transparent_pixels(img: &DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    let rgba = img.to_rgba8();
    let raw = rgba.as_raw();
    // 抽样快速判定：大多数截图虽含 Alpha 通道但全为 255（完全不透明）
    let total_pixels = raw.len() / 4;
    let step = (total_pixels / 4096).max(1);
    let mut idx = 3;
    while idx < raw.len() {
        if raw[idx] < 252 {
            return true;
        }
        idx += 4 * step;
    }
    false
}

/// 生成轻量缩略图：不透明图采用有损 JPEG（大幅缩减 5~15 倍体积），含透明像素保留 WebP
pub(crate) fn encode_thumbnail_bytes(img: &DynamicImage, target_w: u32) -> Option<Vec<u8>> {
    let resized = if img.width() > target_w {
        img.resize(target_w, u32::MAX, FilterType::Triangle)
    } else {
        img.clone()
    };

    if has_transparent_pixels(&resized) {
        let mut webp_buf = Cursor::new(Vec::new());
        if resized.write_to(&mut webp_buf, ImageFormat::WebP).is_ok() {
            return Some(webp_buf.into_inner());
        }
    }

    let rgb = resized.to_rgb8();
    let quality = if target_w <= 256 { 76 } else { 82 };
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, quality);
    if enc
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .is_ok()
    {
        Some(out)
    } else {
        None
    }
}

pub(crate) fn user_display_name(conn: &rusqlite::Connection, user_id: &str) -> String {
    conn.query_row(
        "SELECT display_name FROM users WHERE id = ?1",
        params![user_id],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_else(|_| {
        if user_id == OWNER_USER_ID {
            "主人".to_string()
        } else {
            user_id.to_string()
        }
    })
}

pub(crate) fn can_view_note(
    owner_id: &str,
    visibility: &str,
    is_locked: bool,
    user_id: &str,
) -> bool {
    owner_id == user_id || (!is_locked && (visibility == "family_read" || visibility == "family_edit"))
}

pub(crate) fn can_edit_note(
    owner_id: &str,
    visibility: &str,
    is_locked: bool,
    user_id: &str,
) -> bool {
    owner_id == user_id || (!is_locked && visibility == "family_edit")
}

pub fn can_delete_note_check(
    owner_id: &str,
    visibility: &str,
    user_id: &str,
    is_owner: bool,
) -> bool {
    can_delete_note(owner_id, visibility, user_id, is_owner)
}

pub(crate) fn can_delete_note(
    owner_id: &str,
    visibility: &str,
    user_id: &str,
    is_owner: bool,
) -> bool {
    owner_id == user_id || (is_owner && visibility != "private")
}

/// 检查 Markdown 正文是否包含作者的保险库私密引用（`secret://` 或 ```` ```secret:... ``` ````）
pub fn contains_secret_ref(body_md: &str) -> bool {
    if body_md.contains("secret://") {
        return true;
    }
    body_md.lines().any(|l| l.trim_start().starts_with("```secret:"))
}

/// 对非作者（协作者或外部读者）剥离正文中的保险库私密引用，避免暴露 `secret://<id>`
pub fn sanitize_secret_refs(body_md: &str) -> String {
    let mut pre_lines: Vec<&str> = Vec::new();
    let mut in_secret_fence = false;
    for line in body_md.lines() {
        let trimmed = line.trim();
        if !in_secret_fence && trimmed.starts_with("```secret:") {
            in_secret_fence = true;
            pre_lines.push("[作者私密引用]");
            continue;
        }
        if in_secret_fence {
            if trimmed.starts_with("```") {
                in_secret_fence = false;
            }
            continue;
        }
        pre_lines.push(line);
    }
    let stripped = pre_lines.join("\n");

    let mut out = String::with_capacity(stripped.len());
    let mut rest = stripped.as_str();

    while let Some(idx) = rest.find("secret://") {
        if idx >= 2 && rest[..idx].ends_with("](") {
            let prefix = &rest[..idx - 2];
            if let Some(open_bracket) = prefix.rfind('[') {
                if !prefix[open_bracket..].contains('\n') {
                    let after_scheme = &rest[idx..];
                    if let Some(close_paren) = after_scheme.find(')') {
                        if !after_scheme[..close_paren].contains('\n') {
                            out.push_str(&prefix[..open_bracket]);
                            out.push_str("[作者私密引用]");
                            rest = &after_scheme[close_paren + 1..];
                            continue;
                        }
                    }
                }
            }
        }

        out.push_str(&rest[..idx]);
        out.push_str("[作者私密引用]");
        let after = &rest[idx + "secret://".len()..];
        let token_len = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(after.len());
        rest = &after[token_len..];
    }

    out.push_str(rest);
    if body_md.ends_with('\n') && !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

const LEGACY_WEBP_REENCODE_THRESHOLD: usize = 220 * 1024;

/// Motely 核心引擎（封装 SQLCipher 数据库 + 本地落盘加密存储）
#[derive(Clone)]
pub struct MotelyCore {
    data_dir: PathBuf,
    db: Arc<Mutex<Database>>,
    blobs: LocalEncryptedBlobStore,
    storage_key_from_env: bool,
}

impl MotelyCore {
    /// 打开指定数据目录（自动加载或创建 storage.key 与 SQLCipher 数据库）
    pub fn open(data_dir: impl AsRef<Path>, key_override: Option<StorageKey>) -> CoreResult<Self> {
        let data_dir = data_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&data_dir)?;

        let storage_key_from_env = key_override.is_some();
        let key = match key_override {
            Some(k) => k,
            None => StorageKey::load_or_create_file(&data_dir.join("storage.key"))?,
        };

        let db = Database::open(&data_dir.join("motely.db"), &key)?;
        let blobs = LocalEncryptedBlobStore::new(&data_dir, key)?;

        Ok(Self {
            data_dir,
            db: Arc::new(Mutex::new(db)),
            blobs,
            storage_key_from_env,
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn db(&self) -> &Arc<Mutex<Database>> {
        &self.db
    }

    pub fn blobs(&self) -> &LocalEncryptedBlobStore {
        &self.blobs
    }

    pub fn storage_key(&self) -> StorageKey {
        self.blobs.key()
    }

    pub fn is_storage_key_overridden(&self) -> bool {
        self.storage_key_from_env
    }

    pub fn list_notebooks(&self) -> CoreResult<Vec<Notebook>> {
        self.list_notebooks_for_user(OWNER_USER_ID)
    }

    pub fn list_notebooks_for_user(&self, user_id: &str) -> CoreResult<Vec<Notebook>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let family_enabled: bool = db
            .conn()
            .query_row("SELECT enabled FROM family_config WHERE id = 1", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0)
            != 0;

        let mut stmt = db.conn().prepare(
            "SELECT nb.id, nb.name, nb.sort, COALESCE(nb.scope, 'personal') AS scope,
                    nn.name AS custom_name, nb.owner_id,
                    CASE
                      WHEN COALESCE(nb.scope, 'personal') = 'family' THEN (
                        SELECT count(*) FROM notes n
                        WHERE n.deleted_at IS NULL AND n.is_locked = 0
                          AND n.visibility IN ('family_read', 'family_edit')
                      )
                      ELSE (
                        SELECT count(*) FROM notes n
                        WHERE n.notebook_id = nb.id AND n.deleted_at IS NULL AND n.owner_id = ?1
                      )
                    END AS note_count
             FROM notebooks nb
             LEFT JOIN notebook_names nn ON nn.notebook_id = nb.id AND nn.user_id = ?1
             WHERE (COALESCE(nb.scope, 'personal') != 'family' OR ?2 = 1)
               AND (nb.owner_id IS NULL OR nb.owner_id = ?1)
               AND nb.deleted_at IS NULL
             ORDER BY nb.sort ASC",
        )?;
        let rows = stmt.query_map(params![user_id, i64::from(family_enabled)], |r| {
            Ok(Notebook {
                id: r.get(0)?,
                name: r.get(1)?,
                sort: r.get(2)?,
                scope: r.get(3)?,
                custom_name: r.get(4)?,
                owner_id: r.get(5)?,
                note_count: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 取单个笔记本（带当前用户的自定义名）。
    pub fn notebook_for_user(&self, user_id: &str, notebook_id: &str) -> CoreResult<Notebook> {
        self.list_notebooks_for_user(user_id)?
            .into_iter()
            .find(|nb| nb.id == notebook_id)
            .ok_or_else(|| CoreError::NotFound(format!("笔记本 {notebook_id}")))
    }

    /// 给笔记本改名（按用户保存）。
    ///
    /// 可改名的是所有对自己可见、且不是共享空间的笔记本——内置四个默认笔记本
    /// 与自建笔记本都算。`name` 为空或全空白时删除该用户的自定义名，回退默认名。
    /// 共享空间 `family` 的名字由家庭配置持有，这里不受理
    pub fn rename_notebook_for_user(
        &self,
        user_id: &str,
        notebook_id: &str,
        name: Option<&str>,
    ) -> CoreResult<Notebook> {
        if notebook_id == FAMILY_NOTEBOOK_ID {
            return Err(CoreError::InvalidInput(
                "共享空间的名字走家庭配置，不能在这里改名".into(),
            ));
        }
        let target = self.notebook_for_user(user_id, notebook_id)?;
        if target.scope == "family" {
            return Err(CoreError::InvalidInput(
                "共享空间的名字走家庭配置，不能在这里改名".into(),
            ));
        }

        let trimmed = name
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_string);
        if let Some(n) = &trimmed {
            if n.chars().count() > MAX_NOTEBOOK_NAME_CHARS {
                return Err(CoreError::InvalidInput(format!(
                    "笔记本名称不能超过 {MAX_NOTEBOOK_NAME_CHARS} 个字符"
                )));
            }
        }

        let now = Utc::now().timestamp_millis();
        {
            let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            // 与新建保持一致：可见范围内不允许重名（自定义名也参与去重），
            // 否则改名可以把侧边栏变成两个一模一样的条目
            if let Some(n) = &trimmed {
                let dup: i64 = db.conn().query_row(
                    "SELECT count(*) FROM notebooks nb
                     LEFT JOIN notebook_names nn ON nn.notebook_id = nb.id AND nn.user_id = ?2
                     WHERE nb.id != ?3
                       AND (nb.owner_id IS NULL OR nb.owner_id = ?2)
                       AND nb.deleted_at IS NULL
                       AND (nb.name = ?1 OR nn.name = ?1)",
                    params![n, user_id, notebook_id],
                    |r| r.get(0),
                )?;
                if dup > 0 {
                    return Err(CoreError::InvalidInput(format!("已存在同名笔记本「{n}」")));
                }
            }
            match &trimmed {
                Some(n) => {
                    db.conn().execute(
                        "INSERT INTO notebook_names (user_id, notebook_id, name, updated_at)
                         VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(user_id, notebook_id)
                         DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
                        params![user_id, notebook_id, n, now],
                    )?;
                }
                None => {
                    db.conn().execute(
                        "DELETE FROM notebook_names WHERE user_id = ?1 AND notebook_id = ?2",
                        params![user_id, notebook_id],
                    )?;
                }
            }
        }

        self.notebook_for_user(user_id, notebook_id)
    }

    /// 新建一个只属于调用者的笔记本，追加到侧边栏末尾。
    ///
    /// 内置笔记本是全局共享的（`owner_id` 为 NULL），自建笔记本带 `owner_id`，
    /// 只出现在创建者自己的列表里；同一用户可见范围内不允许重名
    pub fn create_notebook_for_user(
        &self,
        user_id: &str,
        input: CreateNotebookInput,
    ) -> CoreResult<Notebook> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(CoreError::InvalidInput("笔记本名称不能为空".into()));
        }
        if name.chars().count() > MAX_NOTEBOOK_NAME_CHARS {
            return Err(CoreError::InvalidInput(format!(
                "笔记本名称不能超过 {MAX_NOTEBOOK_NAME_CHARS} 个字符"
            )));
        }

        let id = Uuid::new_v4().to_string();
        {
            let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let tx = db.conn_mut().transaction()?;
            // 重名判断要把自定义名也算进去，否则「改名成 A」再新建 A 会出现两个 A
            let dup: i64 = tx.query_row(
                "SELECT count(*) FROM notebooks nb
                 LEFT JOIN notebook_names nn ON nn.notebook_id = nb.id AND nn.user_id = ?2
                 WHERE (nb.owner_id IS NULL OR nb.owner_id = ?2)
                   AND nb.deleted_at IS NULL
                   AND (nb.name = ?1 OR nn.name = ?1)",
                params![&name, user_id],
                |r| r.get(0),
            )?;
            if dup > 0 {
                return Err(CoreError::InvalidInput(format!("已存在同名笔记本「{name}」")));
            }
            let sort: i64 = tx
                .query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM notebooks", [], |r| r.get(0))
                .unwrap_or(1);
            tx.execute(
                "INSERT INTO notebooks (id, name, sort, scope, owner_id)
                 VALUES (?1, ?2, ?3, 'personal', ?4)",
                params![&id, &name, sort, user_id],
            )?;
            tx.commit()?;
        }

        self.notebook_for_user(user_id, &id)
    }

    /// 删除自建的笔记本：其中的笔记回收到收件箱，不删数据。
    ///
    /// 内置笔记本（`owner_id` 为 NULL）不能删。笔记换本时递增版本与同步序号，
    /// 分组连同笔记本一起消失，避免留下指向已删笔记本的孤儿行
    pub fn delete_notebook_for_user(&self, user_id: &str, notebook_id: &str) -> CoreResult<()> {
        if notebook_id == FAMILY_NOTEBOOK_ID {
            return Err(CoreError::InvalidInput("共享空间不能删除".into()));
        }

        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let owner: Option<String> = match tx.query_row(
            "SELECT owner_id FROM notebooks WHERE id = ?1",
            params![notebook_id],
            |r| r.get(0),
        ) {
            Ok(v) => v,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(CoreError::NotFound(format!("笔记本 {notebook_id}")))
            }
            Err(e) => return Err(e.into()),
        };
        match owner.as_deref() {
            None => {
                return Err(CoreError::InvalidInput("内置笔记本不能删除".into()));
            }
            Some(o) if o != user_id => {
                return Err(CoreError::Forbidden("只能删除自己创建的笔记本".into()));
            }
            Some(_) => {}
        }

        // 逐行分配不同的 sync_seq：客户端游标按「本页最后一条的 seq」前进，
        // 整批共用同一个 seq 时，被分页 LIMIT 截断的剩余行会被当成已读跳过
        // （单本笔记数超过 DEFAULT_SYNC_LIMIT 才会撞上），只能等下次 bootstrap 纠正
        let note_ids: Vec<String> = {
            let mut stmt = tx.prepare("SELECT id FROM notes WHERE notebook_id = ?1 ORDER BY id")?;
            let rows = stmt.query_map(params![notebook_id], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut note_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) FROM notes", [], |r| r.get(0))
            .unwrap_or(0);
        for id in &note_ids {
            note_seq += 1;
            tx.execute(
                "UPDATE notes SET notebook_id = 'inbox', group_id = NULL,
                                  version = version + 1, sync_seq = ?1, updated_at = ?2
                 WHERE id = ?3",
                params![note_seq, now, id],
            )?;
        }
        // 分组留墓碑而不是物理删除：增量同步靠墓碑把下游的旧条目清掉
        let group_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM note_groups WHERE notebook_id = ?1 AND deleted_at IS NULL
                 ORDER BY id",
            )?;
            let rows = stmt.query_map(params![notebook_id], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut group_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) FROM note_groups", [], |r| r.get(0))
            .unwrap_or(0);
        for id in &group_ids {
            group_seq += 1;
            tx.execute(
                "UPDATE note_groups SET deleted_at = ?1, sync_seq = ?2, updated_at = ?1
                 WHERE id = ?3",
                params![now, group_seq, id],
            )?;
        }
        tx.execute("DELETE FROM notebook_names WHERE notebook_id = ?1", params![notebook_id])?;
        // 笔记本本身软删：行要留着，否则墓碑分组的外键就断了
        tx.execute(
            "UPDATE notebooks SET deleted_at = ?1 WHERE id = ?2 AND deleted_at IS NULL",
            params![now, notebook_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// 列出指定笔记本下的分组（按 sort 升序）。
    ///
    /// 不返回「未分组」虚拟节点：该节点由客户端按 `group_id == null` 聚合，
    /// 避免为历史数据凭空造出分组记录。
    pub fn list_groups_for_user(
        &self,
        user_id: &str,
        notebook_id: &str,
    ) -> CoreResult<Vec<NoteGroup>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        if !notebook_visible(db.conn(), user_id, notebook_id)? {
            return Err(CoreError::InvalidInput(format!(
                "笔记本不存在或无权访问: {notebook_id}"
            )));
        }
        let mut stmt = db.conn().prepare(
            "SELECT g.id, g.notebook_id, g.name, g.sort, g.collapsed, g.sync_seq,
                    g.created_at, g.updated_at,
                    (SELECT count(*) FROM notes n
                     WHERE n.group_id = g.id AND n.deleted_at IS NULL AND n.owner_id = ?2) AS note_count
             FROM note_groups g
             WHERE g.notebook_id = ?1 AND g.deleted_at IS NULL
             ORDER BY g.sort ASC, g.created_at ASC",
        )?;
        let rows = stmt.query_map(params![notebook_id, user_id], |r| {
            Ok(NoteGroup {
                id: r.get(0)?,
                notebook_id: r.get(1)?,
                name: r.get(2)?,
                sort: r.get(3)?,
                collapsed: r.get::<_, i64>(4)? != 0,
                sync_seq: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                note_count: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 一次拉取全部笔记本下的分组，供侧边栏与离线缓存使用。
    pub fn list_all_groups_for_user(&self, user_id: &str) -> CoreResult<Vec<NoteGroup>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut stmt = db.conn().prepare(
            "SELECT g.id, g.notebook_id, g.name, g.sort, g.collapsed, g.sync_seq,
                    g.created_at, g.updated_at,
                    (SELECT count(*) FROM notes n
                     WHERE n.group_id = g.id AND n.deleted_at IS NULL AND n.owner_id = ?1) AS note_count
             FROM note_groups g
             WHERE g.deleted_at IS NULL
               AND EXISTS (SELECT 1 FROM notebooks nb
                           WHERE nb.id = g.notebook_id
                             AND (nb.owner_id IS NULL OR nb.owner_id = ?1))
             ORDER BY g.notebook_id ASC, g.sort ASC, g.created_at ASC",
        )?;
        let rows = stmt.query_map(params![user_id], |r| {
            Ok(NoteGroup {
                id: r.get(0)?,
                notebook_id: r.get(1)?,
                name: r.get(2)?,
                sort: r.get(3)?,
                collapsed: r.get::<_, i64>(4)? != 0,
                sync_seq: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                note_count: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn create_group_for_user(
        &self,
        user_id: &str,
        input: CreateGroupInput,
    ) -> CoreResult<NoteGroup> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(CoreError::InvalidInput("分组名称不能为空".into()));
        }
        if name.chars().count() > 80 {
            return Err(CoreError::InvalidInput("分组名称不能超过 80 个字符".into()));
        }
        let notebook_id = input.notebook_id.trim().to_string();
        if notebook_id.is_empty() {
            return Err(CoreError::InvalidInput("缺少笔记本 ID".into()));
        }

        let now = Utc::now().timestamp_millis();
        let id = Uuid::new_v4().to_string();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        if !notebook_visible(&tx, user_id, &notebook_id)? {
            return Err(CoreError::InvalidInput(format!(
                "笔记本不存在或无权访问: {notebook_id}"
            )));
        }

        // 同笔记本下不允许重名，避免侧边栏出现两个一模一样的条目
        let dup: i64 = tx.query_row(
            "SELECT count(*) FROM note_groups
             WHERE notebook_id = ?1 AND deleted_at IS NULL AND name = ?2",
            params![&notebook_id, &name],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(CoreError::InvalidInput(format!("该笔记本下已存在分组「{name}」")));
        }

        let sort = match input.sort {
            Some(s) => s,
            None => tx
                .query_row(
                    "SELECT COALESCE(MAX(sort), -1) + 1 FROM note_groups
                     WHERE notebook_id = ?1 AND deleted_at IS NULL",
                    params![&notebook_id],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0),
        };
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM note_groups", [], |r| {
                r.get(0)
            })
            .unwrap_or(1);

        tx.execute(
            "INSERT INTO note_groups (id, notebook_id, name, sort, collapsed, sync_seq, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?6)",
            params![&id, &notebook_id, &name, sort, next_seq, now],
        )?;
        tx.commit()?;
        let _ = user_id;

        Ok(NoteGroup {
            id,
            notebook_id,
            name,
            sort,
            collapsed: false,
            note_count: 0,
            sync_seq: next_seq,
            created_at: now,
            updated_at: now,
        })
    }

    pub fn update_group_for_user(
        &self,
        user_id: &str,
        id: &str,
        input: UpdateGroupInput,
    ) -> CoreResult<NoteGroup> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let (notebook_id, cur_name, cur_sort, cur_collapsed, cur_created) = tx
            .query_row(
                "SELECT notebook_id, name, sort, collapsed, created_at FROM note_groups
                 WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)? != 0,
                        r.get::<_, i64>(4)?,
                    ))
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("分组不存在: {id}"))
                }
                other => CoreError::Db(other),
            })?;
        // 别人的私有笔记本里的分组等同于不存在：分组 id 不该成为越过笔记本权限的后门
        if !notebook_visible(&tx, user_id, &notebook_id)? {
            return Err(CoreError::NotFound(format!("分组不存在: {id}")));
        }

        let new_name = match input.name {
            Some(ref n) => {
                let n = n.trim().to_string();
                if n.is_empty() {
                    return Err(CoreError::InvalidInput("分组名称不能为空".into()));
                }
                if n.chars().count() > 80 {
                    return Err(CoreError::InvalidInput("分组名称不能超过 80 个字符".into()));
                }
                if n != cur_name {
                    let dup: i64 = tx.query_row(
                        "SELECT count(*) FROM note_groups
                         WHERE notebook_id = ?1 AND deleted_at IS NULL AND name = ?2 AND id != ?3",
                        params![&notebook_id, &n, id],
                        |r| r.get(0),
                    )?;
                    if dup > 0 {
                        return Err(CoreError::InvalidInput(format!(
                            "该笔记本下已存在分组「{n}」"
                        )));
                    }
                }
                n
            }
            None => cur_name.clone(),
        };
        let new_sort = input.sort.unwrap_or(cur_sort);
        let new_collapsed = input.collapsed.unwrap_or(cur_collapsed);

        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM note_groups", [], |r| {
                r.get(0)
            })
            .unwrap_or(1);

        tx.execute(
            "UPDATE note_groups SET name = ?1, sort = ?2, collapsed = ?3, sync_seq = ?4, updated_at = ?5
             WHERE id = ?6",
            params![
                &new_name,
                new_sort,
                i64::from(new_collapsed),
                next_seq,
                now,
                id
            ],
        )?;
        let note_count: i64 = tx.query_row(
            "SELECT count(*) FROM notes WHERE group_id = ?1 AND deleted_at IS NULL",
            params![id],
            |r| r.get(0),
        )?;
        tx.commit()?;

        Ok(NoteGroup {
            id: id.to_string(),
            notebook_id,
            name: new_name,
            sort: new_sort,
            collapsed: new_collapsed,
            note_count,
            sync_seq: next_seq,
            created_at: cur_created,
            updated_at: now,
        })
    }

    /// 删除分组：分组内笔记回到笔记本（父级）而非被一并删除，避免误删数据。
    pub fn delete_group_for_user(&self, user_id: &str, id: &str) -> CoreResult<()> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let notebook_id: String = match tx.query_row(
            "SELECT notebook_id FROM note_groups WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |r| r.get(0),
        ) {
            Ok(v) => v,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(CoreError::NotFound(format!("分组不存在: {id}")))
            }
            Err(e) => return Err(e.into()),
        };
        // 与改名一致：看不见的笔记本里的分组等同于不存在
        if !notebook_visible(&tx, user_id, &notebook_id)? {
            return Err(CoreError::NotFound(format!("分组不存在: {id}")));
        }

        // 先摘掉归属，再软删分组；两步在同一事务里保证不会出现悬空 group_id。
        // 每条笔记各占一个 sync_seq，避免整批共用序号被分页截断后漏同步
        let note_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM notes WHERE group_id = ?1 AND deleted_at IS NULL ORDER BY id",
            )?;
            let rows = stmt.query_map(params![id], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut note_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) FROM notes", [], |r| r.get(0))
            .unwrap_or(0);
        for note_id in &note_ids {
            note_seq += 1;
            tx.execute(
                "UPDATE notes SET group_id = NULL, sync_seq = ?1, updated_at = ?2 WHERE id = ?3",
                params![note_seq, now, note_id],
            )?;
        }

        let gseq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM note_groups", [], |r| {
                r.get(0)
            })
            .unwrap_or(1);
        tx.execute(
            "UPDATE note_groups SET deleted_at = ?1, sync_seq = ?2, updated_at = ?1 WHERE id = ?3",
            params![now, gseq, id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// 批量重排分组顺序（拖拽排序后一次提交）
    pub fn reorder_groups_for_user(
        &self,
        user_id: &str,
        notebook_id: &str,
        ids: &[String],
    ) -> CoreResult<()> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        // 排序同样要先过笔记本可见性，否则拿到分组 id 就能改动别人的私有笔记本
        if !notebook_visible(&tx, user_id, notebook_id)? {
            return Err(CoreError::NotFound(format!("笔记本 {notebook_id}")));
        }
        for (idx, gid) in ids.iter().enumerate() {
            let next_seq: i64 = tx
                .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM note_groups", [], |r| {
                    r.get(0)
                })
                .unwrap_or(1);
            tx.execute(
                "UPDATE note_groups SET sort = ?1, sync_seq = ?2, updated_at = ?3
                 WHERE id = ?4 AND notebook_id = ?5 AND deleted_at IS NULL",
                params![idx as i64, next_seq, now, gid, notebook_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_tags(&self) -> CoreResult<Vec<TagCount>> {
        self.list_tags_for_user(OWNER_USER_ID)
    }

    pub fn list_tags_for_user(&self, user_id: &str) -> CoreResult<Vec<TagCount>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut stmt = db.conn().prepare(
            "SELECT nt.tag, count(*) AS cnt
             FROM note_tags nt
             JOIN notes n ON n.id = nt.note_id
             WHERE n.deleted_at IS NULL
               AND n.is_locked = 0
               AND (n.owner_id = ?1 OR n.visibility IN ('family_read', 'family_edit'))
             GROUP BY nt.tag
             ORDER BY cnt DESC, nt.tag ASC",
        )?;
        let rows = stmt.query_map(params![user_id], |r| {
            Ok(TagCount {
                tag: r.get(0)?,
                count: r.get(1)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn list_notes(
        &self,
        notebook_id: Option<&str>,
        tag: Option<&str>,
        pinned_only: bool,
    ) -> CoreResult<Vec<NoteSummary>> {
        self.list_notes_for_user(OWNER_USER_ID, true, notebook_id, tag, pinned_only, None, None)
    }

    /// 列出笔记。
    ///
    /// `group_filter` 语义：`None` = 不按分组过滤；`Some(None)` = 只看「未分组」；
    /// `Some(Some(id))` = 只看指定分组。
    #[allow(clippy::too_many_arguments)]
    pub fn list_notes_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        notebook_id: Option<&str>,
        tag: Option<&str>,
        pinned_only: bool,
        scope: Option<&str>,
        group_filter: Option<Option<&str>>,
    ) -> CoreResult<Vec<NoteSummary>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut sql = String::from(
            "SELECT n.id, n.notebook_id, n.group_id, n.title, n.body_md, n.is_locked, n.title_hint, n.pinned, n.version, n.updated_at,
                    EXISTS(SELECT 1 FROM note_attachments na JOIN attachments a ON a.sha256 = na.sha256 WHERE na.note_id = n.id AND a.is_image = 1),
                    EXISTS(SELECT 1 FROM note_attachments na JOIN attachments a ON a.sha256 = na.sha256 WHERE na.note_id = n.id AND a.is_image = 0),
                    COALESCE(n.owner_id, 'owner'),
                    COALESCE(uo.display_name, CASE WHEN COALESCE(n.owner_id, 'owner') = 'owner' THEN '主人' ELSE n.owner_id END),
                    COALESCE(n.visibility, 'private'),
                    n.last_editor_id,
                    ue.display_name
             FROM notes n
             LEFT JOIN users uo ON uo.id = n.owner_id
             LEFT JOIN users ue ON ue.id = n.last_editor_id
             WHERE n.deleted_at IS NULL",
        );
        let mut bind_vals: Vec<String> = Vec::new();
        if scope == Some("family") || notebook_id == Some(FAMILY_NOTEBOOK_ID) {
            sql.push_str(" AND n.is_locked = 0 AND n.visibility IN ('family_read', 'family_edit')");
        } else if scope == Some("mine") {
            sql.push_str(" AND n.owner_id = ?");
            bind_vals.push(user_id.to_string());
            if let Some(nb) = notebook_id {
                sql.push_str(" AND n.notebook_id = ?");
                bind_vals.push(nb.to_string());
            }
        } else if let Some(nb) = notebook_id {
            sql.push_str(" AND n.owner_id = ? AND n.notebook_id = ?");
            bind_vals.push(user_id.to_string());
            bind_vals.push(nb.to_string());
        } else {
            sql.push_str(
                " AND (n.owner_id = ? OR (n.is_locked = 0 AND n.visibility IN ('family_read', 'family_edit')))",
            );
            bind_vals.push(user_id.to_string());
        }

        if pinned_only {
            sql.push_str(" AND n.pinned = 1");
        }
        if let Some(t) = tag {
            sql.push_str(" AND EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag = ?)");
            bind_vals.push(t.to_string());
        }
        match group_filter {
            None => {}
            Some(None) => sql.push_str(" AND n.group_id IS NULL"),
            Some(Some(gid)) => {
                sql.push_str(" AND n.group_id = ?");
                bind_vals.push(gid.to_string());
            }
        }
        sql.push_str(" ORDER BY n.pinned DESC, n.updated_at DESC");

        let mut stmt = db.conn().prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(bind_vals.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)? != 0,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, i64>(7)? != 0,
                r.get::<_, i64>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, i64>(10)? != 0,
                r.get::<_, i64>(11)? != 0,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
                r.get::<_, String>(14)?,
                r.get::<_, Option<String>>(15)?,
                r.get::<_, Option<String>>(16)?,
            ))
        })?;

        let mut summaries = Vec::new();
        for row in rows {
            let (
                id,
                nb_id,
                group_id,
                title,
                body_md,
                is_locked,
                title_hint,
                pinned,
                version,
                updated_at,
                has_image,
                has_file,
                owner_id,
                owner_name,
                visibility,
                last_editor_id,
                last_editor_name,
            ) = row?;
            let is_author = owner_id == user_id;
            let visible_body = if !is_locked && !is_author {
                sanitize_secret_refs(&body_md)
            } else {
                body_md.clone()
            };
            let tags = if is_locked {
                Vec::new()
            } else {
                extract_tags(&visible_body)
            };
            let excerpt = if is_locked {
                "[已上锁的私密笔记]".to_string()
            } else {
                make_excerpt(&visible_body)
            };
            let can_edit = can_edit_note(&owner_id, &visibility, is_locked, user_id)
                && (is_author || !contains_secret_ref(&body_md));
            let can_delete = can_delete_note(&owner_id, &visibility, user_id, is_owner);
            summaries.push(NoteSummary {
                id,
                notebook_id: nb_id,
                group_id,
                title,
                excerpt,
                is_locked,
                title_hint: if is_locked { title_hint } else { None },
                pinned,
                version,
                updated_at,
                tags,
                has_image: !is_locked && has_image,
                has_file: !is_locked && has_file,
                owner_id,
                owner_name,
                visibility,
                last_editor_id,
                last_editor_name,
                can_edit,
                can_delete,
            });
        }
        Ok(summaries)
    }

    pub fn list_trash(&self) -> CoreResult<Vec<NoteSummary>> {
        self.list_trash_for_user(OWNER_USER_ID)
    }

    pub fn list_trash_for_user(&self, user_id: &str) -> CoreResult<Vec<NoteSummary>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let owner_name = user_display_name(db.conn(), user_id);
        let mut stmt = db.conn().prepare(
            "SELECT n.id, n.notebook_id, n.group_id, n.title, n.body_md, n.is_locked, n.title_hint, n.pinned, n.version, n.deleted_at,
                    COALESCE(n.visibility, 'private'), n.last_editor_id
             FROM notes n
             WHERE n.deleted_at IS NOT NULL AND n.owner_id = ?1
             ORDER BY n.deleted_at DESC",
        )?;
        let rows = stmt.query_map(params![user_id], |r| {
            let is_locked = r.get::<_, i64>(5)? != 0;
            let body_md: String = r.get(4)?;
            Ok(NoteSummary {
                id: r.get(0)?,
                notebook_id: r.get(1)?,
                group_id: r.get(2)?,
                title: r.get(3)?,
                excerpt: if is_locked {
                    "[已上锁的私密笔记]".to_string()
                } else {
                    make_excerpt(&body_md)
                },
                is_locked,
                title_hint: if is_locked { r.get(6)? } else { None },
                pinned: r.get::<_, i64>(7)? != 0,
                version: r.get(8)?,
                updated_at: r.get(9)?,
                tags: if is_locked { Vec::new() } else { extract_tags(&body_md) },
                has_image: false,
                has_file: false,
                owner_id: user_id.to_string(),
                owner_name: owner_name.clone(),
                visibility: r.get(10)?,
                last_editor_id: r.get(11)?,
                last_editor_name: None,
                can_edit: true,
                can_delete: true,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn create_note(&self, input: CreateNoteInput) -> CoreResult<Note> {
        self.create_note_for_user(OWNER_USER_ID, true, input)
    }

    pub fn create_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        input: CreateNoteInput,
    ) -> CoreResult<Note> {
        let now = Utc::now().timestamp_millis();
        let id = Uuid::new_v4().to_string();
        let notebook_id = input.notebook_id.unwrap_or_else(|| "inbox".to_string());
        let visibility = match input.visibility.as_deref() {
            Some(v) => validate_visibility(v)?.to_string(),
            None if notebook_id == FAMILY_NOTEBOOK_ID => "family_edit".to_string(),
            None => "private".to_string(),
        };

        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        if !notebook_visible(&tx, user_id, &notebook_id)? {
            return Err(CoreError::InvalidInput(format!(
                "笔记本不存在或无权访问: {notebook_id}"
            )));
        }

        // 分组必须存在且属于同一笔记本，避免跨笔记本串组
        let group_id = match input.group_id.as_deref().map(str::trim) {
            Some(g) if !g.is_empty() => {
                let ok: i64 = tx.query_row(
                    "SELECT count(*) FROM note_groups
                     WHERE id = ?1 AND notebook_id = ?2 AND deleted_at IS NULL",
                    params![g, &notebook_id],
                    |r| r.get(0),
                )?;
                if ok == 0 {
                    return Err(CoreError::InvalidInput(format!("分组不存在: {g}")));
                }
                Some(g.to_string())
            }
            _ => None,
        };

        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| {
                r.get(0)
            })
            .unwrap_or(1);

        tx.execute(
            "INSERT INTO notes (id, notebook_id, group_id, title, body_md, is_locked, pinned, version, sync_seq, created_at, updated_at, owner_id, visibility, last_editor_id)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 1, ?7, ?8, ?9, ?10, ?11, ?10)",
            params![
                &id,
                &notebook_id,
                &group_id,
                &input.title,
                &input.body_md,
                i64::from(input.pinned),
                next_seq,
                now,
                now,
                user_id,
                &visibility
            ],
        )?;

        sync_note_indexes(&tx, &id, &input.title, &input.body_md, false)?;
        let attachments = load_note_attachments(&tx, &id)?;
        let owner_name = user_display_name(&tx, user_id);
        tx.commit()?;

        Ok(Note {
        title_hint: None,
            id,
            notebook_id,
            group_id,
            title: input.title,
            body_md: input.body_md.clone(),
            is_locked: false,
            enc_nonce: None,
            pinned: input.pinned,
            version: 1,
            sync_seq: next_seq,
            created_at: now,
            updated_at: now,
            tags: extract_tags(&input.body_md),
            attachments,
            owner_id: user_id.to_string(),
            owner_name: owner_name.clone(),
            visibility: visibility.clone(),
            last_editor_id: Some(user_id.to_string()),
            last_editor_name: Some(owner_name),
            can_edit: true,
            can_delete: can_delete_note(user_id, &visibility, user_id, is_owner),
        })
    }

    pub fn get_note(&self, id: &str) -> CoreResult<Note> {
        self.get_note_for_user(OWNER_USER_ID, true, id)
    }

    pub fn get_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
    ) -> CoreResult<Note> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut note = db
            .conn()
            .query_row(
                "SELECT n.id, n.notebook_id, n.group_id, n.title, n.body_md, n.is_locked, n.enc_nonce, n.title_hint, n.pinned, n.version, n.sync_seq, n.created_at, n.updated_at,
                        COALESCE(n.owner_id, 'owner'),
                        COALESCE(uo.display_name, CASE WHEN COALESCE(n.owner_id, 'owner') = 'owner' THEN '主人' ELSE n.owner_id END),
                        COALESCE(n.visibility, 'private'),
                        n.last_editor_id,
                        ue.display_name
                 FROM notes n
                 LEFT JOIN users uo ON uo.id = n.owner_id
                 LEFT JOIN users ue ON ue.id = n.last_editor_id
                 WHERE n.id = ?1 AND n.deleted_at IS NULL",
                params![id],
                |r| {
                    let is_locked = r.get::<_, i64>(5)? != 0;
                    let raw_body: String = r.get(4)?;
                    let owner_id: String = r.get(13)?;
                    let visibility: String = r.get(15)?;
                    let is_author = owner_id == user_id;
                    let body_md = if !is_locked && !is_author {
                        sanitize_secret_refs(&raw_body)
                    } else {
                        raw_body.clone()
                    };
                    let tags = if is_locked {
                        Vec::new()
                    } else {
                        extract_tags(&body_md)
                    };
                    let can_edit = can_edit_note(&owner_id, &visibility, is_locked, user_id)
                        && (is_author || !contains_secret_ref(&raw_body));
                    let can_delete = can_delete_note(&owner_id, &visibility, user_id, is_owner);
                    Ok(Note {
                        id: r.get(0)?,
                        notebook_id: r.get(1)?,
                        group_id: r.get(2)?,
                        title: r.get(3)?,
                        body_md,
                        is_locked,
                        enc_nonce: r.get(6)?,
                        title_hint: if is_locked { r.get(7)? } else { None },
                        pinned: r.get::<_, i64>(8)? != 0,
                        version: r.get(9)?,
                        sync_seq: r.get(10)?,
                        created_at: r.get(11)?,
                        updated_at: r.get(12)?,
                        tags,
                        attachments: Vec::new(),
                        owner_id,
                        owner_name: r.get(14)?,
                        visibility,
                        last_editor_id: r.get(16)?,
                        last_editor_name: r.get(17)?,
                        can_edit,
                        can_delete,
                    })
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("笔记不存在: {id}"))
                }
                other => CoreError::Db(other),
            })?;

        if !can_view_note(&note.owner_id, &note.visibility, note.is_locked, user_id) {
            return Err(CoreError::NotFound(format!("笔记不存在: {id}")));
        }

        note.attachments = load_note_attachments(db.conn(), &note.id)?;
        Ok(note)
    }

    pub fn update_note(&self, id: &str, input: UpdateNoteInput) -> CoreResult<Note> {
        self.update_note_for_user(OWNER_USER_ID, true, id, input)
    }

    pub fn update_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
        input: UpdateNoteInput,
    ) -> CoreResult<Note> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let cur = tx
            .query_row(
                "SELECT notebook_id, group_id, title, body_md, is_locked, enc_nonce, title_hint, pinned, version, created_at,
                        COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                 FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)? != 0,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, i64>(7)? != 0,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                    ))
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("笔记不存在: {id}"))
                }
                other => CoreError::Db(other),
            })?;

        let (
            cur_nb,
            cur_group,
            cur_title,
            cur_body,
            is_locked,
            enc_nonce,
            cur_hint,
            cur_pinned,
            cur_ver,
            created_at,
            owner_id,
            cur_visibility,
        ) = cur;

        // 记录原笔记本，供后续判断「是否换本」时使用（cur_nb 会被 unwrap_or 消费）
        let cur_nb_snapshot = cur_nb.clone();
        if !can_view_note(&owner_id, &cur_visibility, is_locked, user_id) {
            return Err(CoreError::NotFound(format!("笔记不存在: {id}")));
        }
        if !can_edit_note(&owner_id, &cur_visibility, is_locked, user_id) {
            return Err(CoreError::Forbidden("该笔记为共享只读，仅作者可编辑".into()));
        }
        if owner_id != user_id && contains_secret_ref(&cur_body) {
            return Err(CoreError::Forbidden(
                "该笔记包含作者的保险库私密引用，仅作者本人可编辑".into(),
            ));
        }

        if let Some(ref req_vis) = input.visibility {
            let validated = validate_visibility(req_vis)?;
            if validated != cur_visibility && owner_id != user_id {
                return Err(CoreError::Forbidden("仅笔记作者可调整共享范围".into()));
            }
            if is_locked && validated != "private" {
                return Err(CoreError::InvalidInput(
                    "已上锁的 E2EE 私密笔记不能设为共享空间可见".into(),
                ));
            }
        }

        if let Some(ref req_nb) = input.notebook_id {
            if req_nb != &cur_nb && owner_id != user_id {
                return Err(CoreError::Forbidden("仅笔记作者可移动所属笔记本".into()));
            }
            // 换到别人看不见的笔记本后，这篇笔记会从作者自己的列表里消失
            if req_nb != &cur_nb && !notebook_visible(&tx, user_id, req_nb)? {
                return Err(CoreError::InvalidInput(format!(
                    "笔记本不存在或无权访问: {req_nb}"
                )));
            }
        }

        if cur_ver != input.base_version {
            return Err(CoreError::VersionConflict { current: cur_ver });
        }

        let new_nb = input.notebook_id.unwrap_or(cur_nb);
        let nb_changed = new_nb != cur_nb_snapshot;
        let new_visibility = match input.visibility.as_deref() {
            Some(v) => validate_visibility(v)?.to_string(),
            None if !is_locked
                && new_nb == FAMILY_NOTEBOOK_ID
                && cur_visibility == "private"
                && owner_id == user_id =>
            {
                "family_edit".to_string()
            }
            None => cur_visibility,
        };

        // 分组变更：None = 不动；Some(None) = 移到未分组；Some(Some(id)) = 指定分组。
        // 换笔记本时若未显式指定分组，则清空分组——旧分组属于旧笔记本，留着会串组。
        let new_group: Option<String> = match input.group_id {
            Some(None) => None,
            Some(Some(ref g)) => {
                let g = g.trim();
                if g.is_empty() {
                    None
                } else {
                    let ok: i64 = tx.query_row(
                        "SELECT count(*) FROM note_groups
                         WHERE id = ?1 AND notebook_id = ?2 AND deleted_at IS NULL",
                        params![g, &new_nb],
                        |r| r.get(0),
                    )?;
                    if ok == 0 {
                        return Err(CoreError::InvalidInput(format!("分组不存在: {g}")));
                    }
                    Some(g.to_string())
                }
            }
            None if nb_changed => None,
            None => cur_group.clone(),
        };
        let new_title = input.title.unwrap_or(cur_title);
        let new_body = input.body_md.unwrap_or_else(|| cur_body.clone());
        let new_nonce = if is_locked {
            input.enc_nonce.or(enc_nonce)
        } else {
            None
        };
        // 标题线索：外层 None = 不改动；Some(None) = 清除；Some(Some(text)) = 设为指定线索。
        // 只有已上锁的笔记才保留线索；未上锁笔记的标题本就是明文，无需线索
        let new_hint: Option<String> = if is_locked {
            match input.title_hint {
                Some(None) => None,
                Some(Some(ref h)) => {
                    let h = h.trim();
                    if h.is_empty() {
                        None
                    } else {
                        Some(truncate_chars(h, MAX_TITLE_HINT_CHARS))
                    }
                }
                None => cur_hint.clone(),
            }
        } else {
            None
        };
        let new_pinned = if owner_id == user_id {
            input.pinned.unwrap_or(cur_pinned)
        } else {
            cur_pinned
        };
        let new_ver = cur_ver + 1;
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| {
                r.get(0)
            })
            .unwrap_or(1);

        // 未上锁笔记生成版本历史快照（若正文有变化）
        if !is_locked && new_body != cur_body {
            tx.execute(
                "INSERT INTO note_revisions (id, note_id, body_md, created_at, editor_id) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![Uuid::new_v4().to_string(), id, &cur_body, now, user_id],
            )?;
        }

        tx.execute(
            "UPDATE notes
             SET notebook_id = ?1, group_id = ?2, title = ?3, body_md = ?4, enc_nonce = ?5, title_hint = ?6, pinned = ?7, version = ?8, sync_seq = ?9, updated_at = ?10, visibility = ?11, last_editor_id = ?12
             WHERE id = ?13",
            params![
                &new_nb,
                &new_group,
                &new_title,
                &new_body,
                &new_nonce,
                &new_hint,
                i64::from(new_pinned),
                new_ver,
                next_seq,
                now,
                &new_visibility,
                user_id,
                id
            ],
        )?;

        sync_note_indexes(&tx, id, &new_title, &new_body, is_locked)?;
        let attachments = load_note_attachments(&tx, id)?;
        let owner_name = user_display_name(&tx, &owner_id);
        let editor_name = user_display_name(&tx, user_id);
        tx.commit()?;

        let tags = if is_locked {
            Vec::new()
        } else {
            extract_tags(&new_body)
        };
        Ok(Note {
            id: id.to_string(),
            notebook_id: new_nb,
            group_id: new_group,
            title: new_title,
            body_md: new_body,
            is_locked,
            enc_nonce: new_nonce,
            title_hint: new_hint,
            pinned: new_pinned,
            version: new_ver,
            sync_seq: next_seq,
            created_at,
            updated_at: now,
            tags,
            attachments,
            can_edit: can_edit_note(&owner_id, &new_visibility, is_locked, user_id),
            can_delete: can_delete_note(&owner_id, &new_visibility, user_id, is_owner),
            owner_id,
            owner_name,
            visibility: new_visibility,
            last_editor_id: Some(user_id.to_string()),
            last_editor_name: Some(editor_name),
        })
    }

    /// 将普通笔记转为客户端 E2EE 私密笔记：存储密文并立即抹除服务端索引、标签与明文历史
    pub fn lock_note(&self, id: &str, input: LockNoteInput) -> CoreResult<Note> {
        self.lock_note_for_user(OWNER_USER_ID, true, id, input)
    }

    pub fn lock_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
        input: LockNoteInput,
    ) -> CoreResult<Note> {
        let nonce_bytes = hex::decode(input.enc_nonce.trim())
            .map_err(|e| CoreError::InvalidInput(format!("enc_nonce 格式无效: {e}")))?;
        if nonce_bytes.len() != 12 {
            return Err(CoreError::InvalidInput("enc_nonce 必须为 12 字节 Hex".into()));
        }
        if input.ciphertext.trim().is_empty() {
            return Err(CoreError::InvalidInput("密文不能为空".into()));
        }

        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let (notebook_id, group_id, cur_ver, pinned, created_at, owner_id, cur_vis) = tx
            .query_row(
                "SELECT notebook_id, group_id, version, pinned, created_at, COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                 FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)? != 0,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => CoreError::NotFound(format!("笔记不存在: {id}")),
                other => CoreError::Db(other),
            })?;

        if !can_view_note(&owner_id, &cur_vis, false, user_id) {
            return Err(CoreError::NotFound(format!("笔记不存在: {id}")));
        }
        if owner_id != user_id {
            return Err(CoreError::Forbidden("仅笔记作者本人可将笔记设为私密加密".into()));
        }
        if cur_ver != input.base_version {
            return Err(CoreError::VersionConflict { current: cur_ver });
        }

        let placeholder = input
            .title_placeholder
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "🔒 私密笔记".to_string());
        // 标题线索：用户显式选择保留时写入，让列表里多条私密笔记能互相区分。
        // 线索只是被用户授权保留的短片段，真实标题与正文依旧只存在于客户端密文中
        let title_hint: Option<String> = input
            .title_hint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, MAX_TITLE_HINT_CHARS));
        let new_ver = cur_ver + 1;
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| r.get(0))
            .unwrap_or(1);

        tx.execute(
            "UPDATE notes
             SET title = ?1, body_md = ?2, is_locked = 1, enc_nonce = ?3, title_hint = ?4, version = ?5, sync_seq = ?6, updated_at = ?7, visibility = 'private', last_editor_id = ?8
             WHERE id = ?9",
            params![
                &placeholder,
                &input.ciphertext,
                &input.enc_nonce,
                &title_hint,
                new_ver,
                next_seq,
                now,
                user_id,
                id
            ],
        )?;

        // 抹除服务端残留明文快照、全文索引、标签与明文附件关联
        tx.execute("DELETE FROM blocks_fts WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM note_revisions WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM note_attachments WHERE note_id = ?1", params![id])?;
        let owner_name = user_display_name(&tx, &owner_id);
        tx.commit()?;

        Ok(Note {
            id: id.to_string(),
            notebook_id,
            group_id,
            title: placeholder,
            body_md: input.ciphertext,
            is_locked: true,
            enc_nonce: Some(input.enc_nonce),
            title_hint,
            pinned,
            version: new_ver,
            sync_seq: next_seq,
            created_at,
            updated_at: now,
            tags: Vec::new(),
            attachments: Vec::new(),
            owner_id: owner_id.clone(),
            owner_name: owner_name.clone(),
            visibility: "private".to_string(),
            last_editor_id: Some(user_id.to_string()),
            last_editor_name: Some(owner_name),
            can_edit: true,
            can_delete: can_delete_note(&owner_id, "private", user_id, is_owner),
        })
    }

    /// 将私密笔记解除上锁恢复为普通笔记，并重建服务端全文索引与标签
    pub fn unlock_note(&self, id: &str, input: UnlockNoteInput) -> CoreResult<Note> {
        self.unlock_note_for_user(OWNER_USER_ID, true, id, input)
    }

    pub fn unlock_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
        input: UnlockNoteInput,
    ) -> CoreResult<Note> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;

        let (notebook_id, group_id, is_locked, cur_ver, pinned, created_at, owner_id, visibility) = tx
            .query_row(
                "SELECT notebook_id, group_id, is_locked, version, pinned, created_at, COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                 FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, i64>(2)? != 0,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)? != 0,
                        r.get::<_, i64>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => CoreError::NotFound(format!("笔记不存在: {id}")),
                other => CoreError::Db(other),
            })?;

        if owner_id != user_id {
            return Err(CoreError::NotFound(format!("笔记不存在: {id}")));
        }
        if !is_locked {
            return Err(CoreError::InvalidInput("该笔记未处于上锁状态".into()));
        }
        if cur_ver != input.base_version {
            return Err(CoreError::VersionConflict { current: cur_ver });
        }

        let new_ver = cur_ver + 1;
        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| r.get(0))
            .unwrap_or(1);

        tx.execute(
            "UPDATE notes
             SET title = ?1, body_md = ?2, is_locked = 0, enc_nonce = NULL, title_hint = NULL, version = ?3, sync_seq = ?4, updated_at = ?5, last_editor_id = ?6
             WHERE id = ?7",
            params![&input.title, &input.body_md, new_ver, next_seq, now, user_id, id],
        )?;

        sync_note_indexes(&tx, id, &input.title, &input.body_md, false)?;
        let attachments = load_note_attachments(&tx, id)?;
        let owner_name = user_display_name(&tx, &owner_id);
        tx.commit()?;

        Ok(Note {
            id: id.to_string(),
            notebook_id,
            group_id,
            title: input.title,
            body_md: input.body_md.clone(),
            is_locked: false,
            enc_nonce: None,
            title_hint: None,
            pinned,
            version: new_ver,
            sync_seq: next_seq,
            created_at,
            updated_at: now,
            tags: extract_tags(&input.body_md),
            attachments,
            owner_id: owner_id.clone(),
            owner_name: owner_name.clone(),
            visibility: visibility.clone(),
            last_editor_id: Some(user_id.to_string()),
            last_editor_name: Some(owner_name),
            can_edit: true,
            can_delete: can_delete_note(&owner_id, &visibility, user_id, is_owner),
        })
    }

    pub fn list_revisions(&self, note_id: &str) -> CoreResult<Vec<NoteRevision>> {
        self.list_revisions_for_user(OWNER_USER_ID, note_id)
    }

    pub fn list_revisions_for_user(
        &self,
        user_id: &str,
        note_id: &str,
    ) -> CoreResult<Vec<NoteRevision>> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (owner_id, visibility, is_locked) = db
            .conn()
            .query_row(
                "SELECT COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private'), is_locked
                 FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![note_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0)),
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("笔记不存在: {note_id}"))
                }
                other => CoreError::Db(other),
            })?;
        if !can_view_note(&owner_id, &visibility, is_locked, user_id) {
            return Err(CoreError::NotFound(format!("笔记不存在: {note_id}")));
        }

        let mut stmt = db.conn().prepare(
            "SELECT nr.id, nr.note_id, nr.body_md, nr.created_at, nr.editor_id, u.display_name
             FROM note_revisions nr
             LEFT JOIN users u ON u.id = nr.editor_id
             WHERE nr.note_id = ?1
             ORDER BY nr.created_at DESC LIMIT 50",
        )?;
        let rows = stmt.query_map(params![note_id], |r| {
            let raw_body: String = r.get(2)?;
            let body_md = if owner_id != user_id {
                sanitize_secret_refs(&raw_body)
            } else {
                raw_body
            };
            Ok(NoteRevision {
                id: r.get(0)?,
                note_id: r.get(1)?,
                body_md,
                created_at: r.get(3)?,
                editor_id: r.get(4)?,
                editor_name: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn restore_revision(&self, note_id: &str, rev_id: &str, base_version: i64) -> CoreResult<Note> {
        self.restore_revision_for_user(OWNER_USER_ID, true, note_id, rev_id, base_version)
    }

    pub fn restore_revision_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        note_id: &str,
        rev_id: &str,
        base_version: i64,
    ) -> CoreResult<Note> {
        let target_body: String = {
            let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let (owner_id, visibility, is_locked) = db
                .conn()
                .query_row(
                    "SELECT COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private'), is_locked
                     FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                    params![note_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0)),
                )
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => {
                        CoreError::NotFound(format!("笔记不存在: {note_id}"))
                    }
                    other => CoreError::Db(other),
                })?;
            if !can_view_note(&owner_id, &visibility, is_locked, user_id) {
                return Err(CoreError::NotFound(format!("笔记不存在: {note_id}")));
            }
            if !can_edit_note(&owner_id, &visibility, is_locked, user_id) {
                return Err(CoreError::Forbidden("该笔记为共享只读，无权恢复历史版本".into()));
            }
            db.conn()
                .query_row(
                    "SELECT body_md FROM note_revisions WHERE id = ?1 AND note_id = ?2",
                    params![rev_id, note_id],
                    |r| r.get(0),
                )
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => {
                        CoreError::NotFound(format!("历史版本不存在: {rev_id}"))
                    }
                    other => CoreError::Db(other),
                })?
        };
        self.update_note_for_user(
            user_id,
            is_owner,
            note_id,
            UpdateNoteInput {
                notebook_id: None,
                group_id: None,
                title: None,
                body_md: Some(target_body),
                enc_nonce: None,
                title_hint: None,
                pinned: None,
                visibility: None,
                base_version,
            },
        )
    }

    pub fn delete_note(&self, id: &str) -> CoreResult<()> {
        self.delete_note_for_user(OWNER_USER_ID, true, id)
    }

    pub fn delete_note_for_user(&self, user_id: &str, is_owner: bool, id: &str) -> CoreResult<()> {
        let now = Utc::now().timestamp_millis();
        let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let tx = db.conn_mut().transaction()?;
        let (owner_id, visibility, is_locked) = tx
            .query_row(
                "SELECT COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private'), is_locked
                 FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0)),
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => CoreError::NotFound(format!("笔记不存在: {id}")),
                other => CoreError::Db(other),
            })?;
        if !can_view_note(&owner_id, &visibility, is_locked, user_id) {
            return Err(CoreError::NotFound(format!("笔记不存在: {id}")));
        }
        if !can_delete_note(&owner_id, &visibility, user_id, is_owner) {
            return Err(CoreError::Forbidden("仅笔记作者或房主可删除该笔记".into()));
        }

        let next_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| r.get(0))
            .unwrap_or(1);
        tx.execute(
            "UPDATE notes SET deleted_at = ?1, updated_at = ?1, sync_seq = ?2 WHERE id = ?3 AND deleted_at IS NULL",
            params![now, next_seq, id],
        )?;
        tx.execute("DELETE FROM blocks_fts WHERE note_id = ?1", params![id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn restore_note(&self, id: &str) -> CoreResult<Note> {
        self.restore_note_for_user(OWNER_USER_ID, true, id)
    }

    pub fn restore_note_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
    ) -> CoreResult<Note> {
        let now = Utc::now().timestamp_millis();
        {
            let mut db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let tx = db.conn_mut().transaction()?;
            let (title, body_md, is_locked, owner_id, visibility) = tx
                .query_row(
                    "SELECT title, body_md, is_locked, COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                     FROM notes WHERE id = ?1 AND deleted_at IS NOT NULL",
                    params![id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)? != 0,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    },
                )
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => {
                        CoreError::NotFound(format!("回收站中未找到该笔记: {id}"))
                    }
                    other => CoreError::Db(other),
                })?;
            if !can_delete_note(&owner_id, &visibility, user_id, is_owner) {
                return Err(CoreError::NotFound(format!("回收站中未找到该笔记: {id}")));
            }

            let next_seq: i64 = tx
                .query_row("SELECT COALESCE(MAX(sync_seq), 0) + 1 FROM notes", [], |r| r.get(0))
                .unwrap_or(1);
            tx.execute(
                "UPDATE notes SET deleted_at = NULL, updated_at = ?1, sync_seq = ?2 WHERE id = ?3",
                params![now, next_seq, id],
            )?;
            sync_note_indexes(&tx, id, &title, &body_md, is_locked)?;
            tx.commit()?;
        }
        self.get_note_for_user(user_id, is_owner, id)
    }

    pub fn purge_note(&self, id: &str) -> CoreResult<()> {
        self.purge_note_for_user(OWNER_USER_ID, true, id)
    }

    pub fn purge_note_for_user(&self, user_id: &str, is_owner: bool, id: &str) -> CoreResult<()> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (owner_id, visibility) = db
            .conn()
            .query_row(
                "SELECT COALESCE(owner_id, 'owner'), COALESCE(visibility, 'private')
                 FROM notes WHERE id = ?1 AND deleted_at IS NOT NULL",
                params![id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("回收站中未找到该笔记: {id}"))
                }
                other => CoreError::Db(other),
            })?;
        if !can_delete_note(&owner_id, &visibility, user_id, is_owner) {
            return Err(CoreError::NotFound(format!("回收站中未找到该笔记: {id}")));
        }

        db.conn().execute(
            "DELETE FROM notes WHERE id = ?1 AND deleted_at IS NOT NULL",
            params![id],
        )?;
        Ok(())
    }

    /// 全文检索：支持 `#标签` / `in:笔记本` / `has:image` / `has:file` / `is:pinned` 与 CJK 1~N 字精确短语匹配
    pub fn search(&self, raw_query: &str, limit: usize) -> CoreResult<Vec<SearchHit>> {
        self.search_for_user(OWNER_USER_ID, raw_query, limit)
    }

    pub fn search_for_user(
        &self,
        user_id: &str,
        raw_query: &str,
        limit: usize,
    ) -> CoreResult<Vec<SearchHit>> {
        let parsed = parse_search_query(raw_query);
        let fts_q = build_fts_query(&parsed.text);
        if fts_q.is_empty() && !parsed.has_filters() {
            return Ok(Vec::new());
        }

        let mut filter_sql = String::from(
            " AND (n.owner_id = ? OR n.visibility IN ('family_read', 'family_edit'))",
        );
        let mut filter_params: Vec<rusqlite::types::Value> =
            vec![rusqlite::types::Value::Text(user_id.to_string())];
        for tag in &parsed.tags {
            filter_sql.push_str(" AND EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag = ?)");
            filter_params.push(rusqlite::types::Value::Text(tag.clone()));
        }
        if let Some(nb) = &parsed.notebook {
            filter_sql.push_str(" AND (n.notebook_id = ? OR EXISTS (SELECT 1 FROM notebooks nb WHERE nb.id = n.notebook_id AND nb.deleted_at IS NULL AND nb.name = ?))");
            filter_params.push(rusqlite::types::Value::Text(nb.clone()));
            filter_params.push(rusqlite::types::Value::Text(nb.clone()));
        }
        if parsed.has_image {
            filter_sql.push_str(" AND EXISTS (SELECT 1 FROM note_attachments na JOIN attachments a ON a.sha256 = na.sha256 WHERE na.note_id = n.id AND a.is_image = 1)");
        }
        if parsed.has_file {
            filter_sql.push_str(" AND EXISTS (SELECT 1 FROM note_attachments na JOIN attachments a ON a.sha256 = na.sha256 WHERE na.note_id = n.id AND a.is_image = 0)");
        }
        if parsed.pinned_only {
            filter_sql.push_str(" AND n.pinned = 1");
        }

        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        if fts_q.is_empty() {
            let sql = format!(
                "SELECT n.id, n.notebook_id, n.title, n.body_md, COALESCE(n.owner_id, 'owner')
                 FROM notes n
                 WHERE n.deleted_at IS NULL AND n.is_locked = 0 {filter_sql}
                 ORDER BY n.pinned DESC, n.updated_at DESC
                 LIMIT ?"
            );
            filter_params.push(rusqlite::types::Value::Integer(limit as i64));
            let mut stmt = db.conn().prepare(&sql)?;
            let rows = stmt.query_map(rusqlite::params_from_iter(filter_params.iter()), |r| {
                let raw_body: String = r.get(3)?;
                let note_owner: String = r.get(4)?;
                let safe_body = if note_owner != user_id {
                    sanitize_secret_refs(&raw_body)
                } else {
                    raw_body
                };
                Ok(SearchHit {
                    note_id: r.get(0)?,
                    notebook_id: r.get(1)?,
                    title: r.get(2)?,
                    heading: String::new(),
                    line_no: 1,
                    snippet: make_excerpt(&safe_body),
                    score: 1.0,
                })
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            return Ok(out);
        }

        let sql = format!(
            "SELECT f.note_id, n.notebook_id, n.title, f.heading, f.line_no,
                    snippet(blocks_fts, 4, '[[', ']]', '…', 16),
                    bm25(blocks_fts, 10.0, 4.0, 1.0) AS rank,
                    COALESCE(n.owner_id, 'owner')
             FROM blocks_fts f
             JOIN notes n ON n.id = f.note_id
             WHERE blocks_fts MATCH ? AND n.deleted_at IS NULL AND n.is_locked = 0 {filter_sql}
             ORDER BY rank ASC, n.updated_at DESC
             LIMIT ?"
        );
        let mut params_vec = Vec::with_capacity(filter_params.len() + 2);
        params_vec.push(rusqlite::types::Value::Text(fts_q));
        params_vec.extend(filter_params);
        params_vec.push(rusqlite::types::Value::Integer(limit as i64));

        let mut stmt = db.conn().prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec.iter()), |r| {
            let raw_snip: String = r.get(5)?;
            let note_owner: String = r.get(7)?;
            let safe_snip = if note_owner != user_id {
                sanitize_secret_refs(&compact_cjk_spaces(&raw_snip))
            } else {
                compact_cjk_spaces(&raw_snip)
            };
            Ok(SearchHit {
                note_id: r.get(0)?,
                notebook_id: r.get(1)?,
                title: r.get(2)?,
                heading: r.get(3)?,
                line_no: r.get(4)?,
                snippet: safe_snip,
                score: -r.get::<_, f64>(6)?,
            })
        })?;

        // 每篇笔记在结果里只保留得分最高的一处主命中，避免同篇刷屏
        let mut best: HashMap<String, SearchHit> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for row in rows {
            let hit = row?;
            if !best.contains_key(&hit.note_id) {
                order.push(hit.note_id.clone());
                best.insert(hit.note_id.clone(), hit);
            }
        }
        Ok(order.into_iter().filter_map(|id| best.remove(&id)).collect())
    }

    /// 保存全类型附件（仅白名单位图设为 is_image=true 并生成缩略图；其余类型一律仅下载）
    pub fn save_attachment(&self, orig_name: &str, bytes: &[u8]) -> CoreResult<AttachmentMeta> {
        if bytes.is_empty() {
            return Err(CoreError::InvalidInput("不能上传空文件".into()));
        }

        let clean_name = sanitize_filename(orig_name);
        let mime = detect_mime(&clean_name, bytes);
        let is_image = SAFE_INLINE_IMAGE_MIMES.contains(&mime.as_str());
        let sha256 = compute_sha256_hex(bytes);
        let now = Utc::now().timestamp_millis();

        let mut width: Option<u32> = None;
        let mut height: Option<u32> = None;

        if is_image {
            if let Ok((w, h)) = self.process_inline_image(&sha256, bytes) {
                width = Some(w);
                height = Some(h);
            }
        }

        // 原文件按 SHA-256 分桶落盘加密（去重）
        self.blobs.put(&sha256, bytes)?;

        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachments (sha256, orig_name, mime, is_image, e2ee, size, w, h, created_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8)",
            params![
                &sha256,
                &clean_name,
                &mime,
                i64::from(is_image),
                bytes.len() as i64,
                width.map(i64::from),
                height.map(i64::from),
                now
            ],
        )?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachment_owners (sha256, user_id, created_at) VALUES (?1, ?2, ?3)",
            params![&sha256, OWNER_USER_ID, now],
        )?;

        self.get_attachment_meta_inner(db.conn(), &sha256)
    }

    /// 保存客户端 E2EE 加密后的私密笔记附件（不做服务端解码与缩略图生成，原样分桶落盘）
    pub fn save_e2ee_attachment(
        &self,
        orig_name: &str,
        declared_mime: &str,
        is_image: bool,
        enc_nonce: &str,
        cipher_bytes: &[u8],
    ) -> CoreResult<AttachmentMeta> {
        if cipher_bytes.is_empty() {
            return Err(CoreError::InvalidInput("不能上传空文件".into()));
        }
        let nonce_bytes = hex::decode(enc_nonce.trim())
            .map_err(|e| CoreError::InvalidInput(format!("enc_nonce 格式无效: {e}")))?;
        if nonce_bytes.len() != 12 {
            return Err(CoreError::InvalidInput("enc_nonce 必须为 12 字节 Hex".into()));
        }

        let clean_name = sanitize_filename(orig_name);
        let mime = if declared_mime.trim().is_empty() {
            "application/octet-stream".to_string()
        } else {
            declared_mime.trim().to_string()
        };
        let safe_is_image = is_image && SAFE_INLINE_IMAGE_MIMES.contains(&mime.as_str());
        let sha256 = compute_sha256_hex(cipher_bytes);
        let now = Utc::now().timestamp_millis();

        self.blobs.put(&sha256, cipher_bytes)?;

        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachments (sha256, orig_name, mime, is_image, e2ee, enc_nonce, size, w, h, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, NULL, NULL, ?7)",
            params![
                &sha256,
                &clean_name,
                &mime,
                i64::from(safe_is_image),
                enc_nonce.trim(),
                cipher_bytes.len() as i64,
                now
            ],
        )?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachment_owners (sha256, user_id, created_at) VALUES (?1, ?2, ?3)",
            params![&sha256, OWNER_USER_ID, now],
        )?;

        self.get_attachment_meta_inner(db.conn(), &sha256)
    }

    pub fn register_attachment_owner(&self, sha256: &str, user_id: &str) -> CoreResult<()> {
        validate_sha256(sha256)?;
        let now = Utc::now().timestamp_millis();
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachment_owners (sha256, user_id, created_at) VALUES (?1, ?2, ?3)",
            params![sha256, user_id, now],
        )?;
        Ok(())
    }

    pub fn can_user_access_attachment(&self, user_id: &str, sha256: &str) -> CoreResult<bool> {
        validate_sha256(sha256)?;
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let owns: i64 = db
            .conn()
            .query_row(
                "SELECT count(*) FROM attachment_owners WHERE sha256 = ?1 AND user_id = ?2",
                params![sha256, user_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if owns > 0 {
            return Ok(true);
        }
        let shared: i64 = db
            .conn()
            .query_row(
                "SELECT count(*)
                 FROM note_attachments na
                 JOIN notes n ON n.id = na.note_id
                 WHERE na.sha256 = ?1
                   AND n.deleted_at IS NULL
                   AND n.is_locked = 0
                   AND n.visibility IN ('family_read', 'family_edit')",
                params![sha256],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(shared > 0)
    }

    pub fn get_attachment_meta(&self, sha256: &str) -> CoreResult<AttachmentMeta> {
        validate_sha256(sha256)?;
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        self.get_attachment_meta_inner(db.conn(), sha256)
    }

    pub fn read_attachment(
        &self,
        sha256: &str,
        width: Option<u32>,
    ) -> CoreResult<(AttachmentMeta, Vec<u8>, bool)> {
        let meta = self.get_attachment_meta(sha256)?;
        if meta.is_image && !meta.e2ee {
            if let Some(req_w) = width {
                let bucket_w = if req_w <= 256 { 256 } else { 1200 };
                if let Ok(thumb) = self.blobs.get_thumb(sha256, bucket_w) {
                    // 历史旧版无损 WebP 缩略图体积往往达到数 MB：首次读取时按需重编码瘦身并覆盖缓存
                    if !(is_webp_magic(&thumb) && thumb.len() > LEGACY_WEBP_REENCODE_THRESHOLD) {
                        return Ok((meta, thumb, true));
                    }
                    if let Ok(raw) = self.blobs.get(sha256) {
                        if let Ok(img) = ImageReader::new(Cursor::new(&raw))
                            .with_guessed_format()
                            .and_then(|r| Ok(r))
                        {
                            if let Ok(decoded) = img.decode() {
                                if let Some(slim) = encode_thumbnail_bytes(&decoded, bucket_w) {
                                    if slim.len() < thumb.len() && slim.len() < raw.len() {
                                        let _ = self.blobs.put_thumb(sha256, bucket_w, &slim);
                                        return Ok((meta, slim, true));
                                    }
                                }
                            }
                        }
                        if raw.len() < thumb.len() {
                            return Ok((meta, raw, false));
                        }
                    }
                    return Ok((meta, thumb, true));
                }

                // 未命中缩略图时按需生成并落盘（前提是确实比原图更小）
                let raw = self.blobs.get(sha256)?;
                if let Ok(reader) = ImageReader::new(Cursor::new(&raw)).with_guessed_format() {
                    if let Ok(decoded) = reader.decode() {
                        if let Some(slim) = encode_thumbnail_bytes(&decoded, bucket_w) {
                            if slim.len() < raw.len() {
                                let _ = self.blobs.put_thumb(sha256, bucket_w, &slim);
                                return Ok((meta, slim, true));
                            }
                        }
                    }
                }
                return Ok((meta, raw, false));
            }
        }
        let raw = self.blobs.get(sha256)?;
        Ok((meta, raw, false))
    }

    pub fn doctor(&self) -> CoreResult<DoctorReport> {
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let integrity: String =
            db.conn()
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        let notes_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM notes WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let locked_notes_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM notes WHERE deleted_at IS NULL AND is_locked = 1",
            [],
            |r| r.get(0),
        )?;
        let vault_items_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM vault_items WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let revisions_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM note_revisions",
            [],
            |r| r.get(0),
        )?;
        let fts_blocks: i64 =
            db.conn()
                .query_row("SELECT count(*) FROM blocks_fts", [], |r| r.get(0))?;
        let attachments_count: i64 =
            db.conn()
                .query_row("SELECT count(*) FROM attachments", [], |r| r.get(0))?;
        let orphan_attachments_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM attachments a
             WHERE a.e2ee = 0
               AND NOT EXISTS (SELECT 1 FROM note_attachments na WHERE na.sha256 = a.sha256)",
            [],
            |r| r.get(0),
        )?;
        Ok(DoctorReport {
            sqlcipher_ok: true,
            integrity,
            notes_count,
            locked_notes_count,
            vault_items_count,
            revisions_count,
            fts_blocks,
            attachments_count,
            orphan_attachments_count,
            attachments_dir_ok: self.blobs.attachments_dir().exists(),
        })
    }

    pub(crate) fn get_attachment_meta_inner(
        &self,
        conn: &rusqlite::Connection,
        sha256: &str,
    ) -> CoreResult<AttachmentMeta> {
        conn.query_row(
            "SELECT sha256, orig_name, mime, is_image, e2ee, enc_nonce, size, w, h, created_at
             FROM attachments WHERE sha256 = ?1",
            params![sha256],
            |r| {
                Ok(AttachmentMeta {
                    sha256: r.get(0)?,
                    orig_name: r.get(1)?,
                    mime: r.get(2)?,
                    is_image: r.get::<_, i64>(3)? != 0,
                    e2ee: r.get::<_, i64>(4)? != 0,
                    enc_nonce: r.get(5)?,
                    size: r.get(6)?,
                    width: r.get::<_, Option<i64>>(7)?.map(|v| v as u32),
                    height: r.get::<_, Option<i64>>(8)?.map(|v| v as u32),
                    created_at: r.get(9)?,
                })
            },
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                CoreError::NotFound(format!("附件不存在: {sha256}"))
            }
            other => CoreError::Db(other),
        })
    }

    pub(crate) fn process_inline_image(&self, sha256: &str, bytes: &[u8]) -> CoreResult<(u32, u32)> {
        let reader = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| CoreError::InvalidInput(format!("无法识别图片格式: {e}")))?;
        let (w, h) = reader
            .into_dimensions()
            .map_err(|e| CoreError::InvalidInput(format!("读取图片尺寸失败: {e}")))?;

        if w == 0 || h == 0 || w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM || u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS {
            return Err(CoreError::InvalidInput("图片像素尺寸超出安全限制".into()));
        }

        let img = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| CoreError::InvalidInput(e.to_string()))?
            .decode()
            .map_err(|e| CoreError::InvalidInput(format!("图片解码失败: {e}")))?;

        for target_w in [256u32, 1200u32] {
            if let Some(thumb) = encode_thumbnail_bytes(&img, target_w) {
                self.blobs.put_thumb(sha256, target_w, &thumb)?;
            }
        }

        Ok((w, h))
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DoctorReport {
    pub sqlcipher_ok: bool,
    pub integrity: String,
    pub notes_count: i64,
    pub locked_notes_count: i64,
    pub vault_items_count: i64,
    pub revisions_count: i64,
    pub fts_blocks: i64,
    pub attachments_count: i64,
    pub orphan_attachments_count: i64,
    pub attachments_dir_ok: bool,
}

pub(crate) fn load_note_attachments(
    conn: &rusqlite::Connection,
    note_id: &str,
) -> CoreResult<Vec<AttachmentMeta>> {
    let mut stmt = conn.prepare(
        "SELECT a.sha256, a.orig_name, a.mime, a.is_image, a.e2ee, a.enc_nonce, a.size, a.w, a.h, a.created_at
         FROM note_attachments na
         JOIN attachments a ON a.sha256 = na.sha256
         WHERE na.note_id = ?1
         ORDER BY a.created_at ASC",
    )?;
    let rows = stmt.query_map(params![note_id], |r| {
        Ok(AttachmentMeta {
            sha256: r.get(0)?,
            orig_name: r.get(1)?,
            mime: r.get(2)?,
            is_image: r.get::<_, i64>(3)? != 0,
            e2ee: r.get::<_, i64>(4)? != 0,
            enc_nonce: r.get(5)?,
            size: r.get(6)?,
            width: r.get::<_, Option<i64>>(7)?.map(|v| v as u32),
            height: r.get::<_, Option<i64>>(8)?.map(|v| v as u32),
            created_at: r.get(9)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub(crate) fn sync_note_indexes(
    tx: &rusqlite::Transaction<'_>,
    note_id: &str,
    title: &str,
    body_md: &str,
    is_locked: bool,
) -> CoreResult<()> {
    tx.execute("DELETE FROM note_tags WHERE note_id = ?1", params![note_id])?;
    tx.execute("DELETE FROM blocks_fts WHERE note_id = ?1", params![note_id])?;
    tx.execute("DELETE FROM note_attachments WHERE note_id = ?1", params![note_id])?;

    if is_locked {
        return Ok(());
    }

    for tag in extract_tags(body_md) {
        tx.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?1, ?2)",
            params![note_id, tag],
        )?;
    }

    let tok_title = tokenize_cjk(title);
    let blocks = split_blocks(body_md);
    if blocks.is_empty() {
        tx.execute(
            "INSERT INTO blocks_fts (note_id, line_no, title, heading, content) VALUES (?1, 1, ?2, '', '')",
            params![note_id, tok_title],
        )?;
    } else {
        for (line_no, heading, content) in blocks {
            tx.execute(
                "INSERT INTO blocks_fts (note_id, line_no, title, heading, content) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    note_id,
                    line_no,
                    tok_title,
                    tokenize_cjk(&heading),
                    tokenize_cjk(&content)
                ],
            )?;
        }
    }

    for sha in extract_attachment_refs(body_md) {
        let exists: i64 = tx.query_row(
            "SELECT count(*) FROM attachments WHERE sha256 = ?1",
            params![&sha],
            |r| r.get(0),
        )?;
        if exists > 0 {
            tx.execute(
                "INSERT OR IGNORE INTO note_attachments (note_id, sha256) VALUES (?1, ?2)",
                params![note_id, sha],
            )?;
        }
    }

    Ok(())
}

fn extract_attachment_refs(body_md: &str) -> BTreeSet<String> {
    let mut refs = BTreeSet::new();
    let needle = "attachment://";
    let mut rest = body_md;
    while let Some(pos) = rest.find(needle) {
        let after = &rest[pos + needle.len()..];
        if after.len() >= 64 {
            let candidate = &after[..64];
            if validate_sha256(candidate).is_ok() {
                refs.insert(candidate.to_string());
            }
        }
        rest = after;
    }
    refs
}

pub(crate) fn detect_mime(clean_name: &str, bytes: &[u8]) -> String {
    if let Some(kind) = infer::get(bytes) {
        return kind.mime_type().to_string();
    }
    let lower = clean_name.to_ascii_lowercase();
    if lower.ends_with(".svg") {
        "image/svg+xml".to_string()
    } else if lower.ends_with(".md") {
        "text/markdown".to_string()
    } else if lower.ends_with(".txt") || lower.ends_with(".log") {
        "text/plain".to_string()
    } else if lower.ends_with(".json") {
        "application/json".to_string()
    } else {
        "application/octet-stream".to_string()
    }
}

pub(crate) fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0' | '"' | '\r' | '\n'))
        .collect();
    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    }
}

fn make_excerpt(body_md: &str) -> String {
    let mut out = String::new();
    for line in body_md.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("```") || t.starts_with("![") {
            continue;
        }
        let cleaned = t.trim_start_matches('#').trim();
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(cleaned);
        if out.chars().count() >= 100 {
            break;
        }
    }
    out.chars().take(120).collect()
}

/// 将 FTS5 snippet 里单字拆开的中文字之间多余空格压缩还原，便于前端展示
fn compact_cjk_spaces(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let is_cjk_like = |c: char| ('\u{4E00}'..='\u{9FFF}').contains(&c) || c == '[' || c == ']';
    for i in 0..chars.len() {
        if chars[i] == ' '
            && i > 0
            && i + 1 < chars.len()
            && is_cjk_like(chars[i - 1])
            && is_cjk_like(chars[i + 1])
        {
            continue;
        }
        out.push(chars[i]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};
    use tempfile::tempdir;

    #[test]
    fn sqlcipher_rejects_wrong_key() {
        let dir = tempdir().unwrap();
        let k1 = StorageKey::generate();
        let k2 = StorageKey::generate();
        {
            let core = MotelyCore::open(dir.path(), Some(k1)).unwrap();
            core.create_note(CreateNoteInput {
                notebook_id: None,
                title: "机密验证".into(),
                body_md: "内容".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        }
        let err = MotelyCore::open(dir.path(), Some(k2)).err().unwrap();
        assert!(matches!(err, CoreError::Crypto(_)));
    }

    #[test]
    fn attachment_disk_storage_is_encrypted_and_recoverable() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let payload = b"SECRET_PDF_PAYLOAD_0123456789_ARCHIVE_DATA".repeat(200);
        let meta = core.save_attachment("report.pdf", &payload).unwrap();
        assert!(!meta.is_image);

        let disk_path = core.blobs().attachment_path(&meta.sha256).unwrap();
        let raw_on_disk = std::fs::read(disk_path).unwrap();
        assert!(raw_on_disk.starts_with(b"MTLY1"));
        assert!(!raw_on_disk
            .windows(b"SECRET_PDF_PAYLOAD".len())
            .any(|w| w == b"SECRET_PDF_PAYLOAD"));

        let (_, decrypted, _) = core.read_attachment(&meta.sha256, None).unwrap();
        assert_eq!(decrypted, payload);
    }

    #[test]
    fn cjk_fts_matches_single_and_two_char_queries_with_line_no() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        core.create_note(CreateNoteInput {
            notebook_id: Some("life".into()),
            title: "京都冬季旅行".into(),
            body_md: "#旅行\n\n第一段闲聊。\n\n## 安全事项\n记得把密码锁进保险库。\n\nRust FTS5 测试。".into(),
            pinned: false,
            ..Default::default()
        })
        .unwrap();

        let hits_2char = core.search("密码", 10).unwrap();
        assert_eq!(hits_2char.len(), 1);
        assert_eq!(hits_2char[0].line_no, 6);

        let hits_title = core.search("京都", 10).unwrap();
        assert_eq!(hits_title.len(), 1);

        let hits_1char = core.search("锁", 10).unwrap();
        assert_eq!(hits_1char.len(), 1);

        let hits_en = core.search("Rust", 10).unwrap();
        assert_eq!(hits_en.len(), 1);
        assert_eq!(hits_en[0].line_no, 8);
    }

    #[test]
    fn note_crud_and_optimistic_lock_conflict() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let n = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "初稿".into(),
                body_md: "#rust\n\n正文内容".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(n.version, 1);
        assert_eq!(n.tags, vec!["rust"]);

        let updated = core
            .update_note(
                &n.id,
                UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: Some("二稿".into()),
                    body_md: None,
                    enc_nonce: None,
                    pinned: Some(true),
                    base_version: 1,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(updated.version, 2);
        assert!(updated.pinned);

        let conflict = core
            .update_note(
                &n.id,
                UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: Some("过期写入".into()),
                    body_md: None,
                    enc_nonce: None,
                    pinned: None,
                    base_version: 1,
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(matches!(conflict, CoreError::VersionConflict { current: 2 }));
    }

    #[test]
    fn only_safe_raster_images_are_marked_inline_image() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        // 构造最小合法 4x4 PNG
        let img = ImageBuffer::from_pixel(4, 4, Rgba([244u8, 61, 63, 255]));
        let mut png_bytes = Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, ImageFormat::Png).unwrap();
        let png_meta = core
            .save_attachment("dot.png", &png_bytes.into_inner())
            .unwrap();
        assert!(png_meta.is_image);
        assert_eq!(png_meta.mime, "image/png");
        assert_eq!(png_meta.width, Some(4));

        // SVG、ZIP、PDF 均不可作为内联图片预览
        let svg_meta = core
            .save_attachment("xss.svg", b"<svg onload=alert(1)></svg>")
            .unwrap();
        assert!(!svg_meta.is_image);

        let zip_meta = core
            .save_attachment("bundle.zip", b"PK\x03\x04\x14\x00\x00\x00")
            .unwrap();
        assert!(!zip_meta.is_image);

        let pdf_meta = core
            .save_attachment("doc.pdf", b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")
            .unwrap();
        assert!(!pdf_meta.is_image);
    }

    #[test]
    fn trash_restore_revisions_and_search_filters() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        let img = ImageBuffer::from_pixel(4, 4, Rgba([244u8, 61, 63, 255]));
        let mut png_bytes = Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, ImageFormat::Png).unwrap();
        let png = core.save_attachment("pic.png", &png_bytes.into_inner()).unwrap();

        let n = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "项目规划".into(),
                body_md: format!("#架构\n\n第一版正文\n\n![图](attachment://{})\n", png.sha256),
                pinned: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(n.attachments.len(), 1);

        let v2 = core
            .update_note(
                &n.id,
                UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: None,
                    body_md: Some("#架构\n\n第二版正文".into()),
                    enc_nonce: None,
                    pinned: None,
                    base_version: 1,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(v2.version, 2);

        let revs = core.list_revisions(&n.id).unwrap();
        assert_eq!(revs.len(), 1);

        // 恢复回第一版
        let v3 = core.restore_revision(&n.id, &revs[0].id, 2).unwrap();
        assert_eq!(v3.version, 3);
        assert!(v3.body_md.contains("第一版正文"));
        assert_eq!(v3.attachments.len(), 1);

        // 过滤检索语法
        assert_eq!(core.search("#架构 in:工作 has:image is:pinned", 10).unwrap().len(), 1);
        assert_eq!(core.search("#架构 in:生活", 10).unwrap().len(), 0);
        assert_eq!(core.list_tags().unwrap()[0].tag, "架构");

        // 软删除进回收站后检索不可见，恢复后重新可检索
        core.delete_note(&n.id).unwrap();
        assert_eq!(core.search("第一版", 10).unwrap().len(), 0);
        assert_eq!(core.list_trash().unwrap().len(), 1);

        core.restore_note(&n.id).unwrap();
        assert_eq!(core.search("第一版", 10).unwrap().len(), 1);
        assert_eq!(core.list_trash().unwrap().len(), 0);
    }

    #[test]
    fn lossy_jpeg_thumbnail_shrinks_opaque_large_image_and_upgrades_legacy_webp() {
        let dir = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        // 构造一张摄影平滑渐变大图（1600x1000）编码为 PNG 模拟高清图片
        let mut rgba = image::RgbaImage::new(1600, 1000);
        for (x, y, px) in rgba.enumerate_pixels_mut() {
            let r = (x * 255 / 1600) as u8;
            let g = (y * 255 / 1000) as u8;
            let b = (((x + y) * 255) / 2600) as u8;
            *px = image::Rgba([r, g, b, 255]);
        }
        let mut png_bytes = Vec::new();
        DynamicImage::ImageRgba8(rgba)
            .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .unwrap();

        let meta = core.save_attachment("screenshot.png", &png_bytes).unwrap();
        assert!(meta.is_image);

        let (_, thumb_bytes, is_thumb) = core.read_attachment(&meta.sha256, Some(1200)).unwrap();
        assert!(is_thumb);
        assert_eq!(detect_image_mime(&thumb_bytes, "image/png"), "image/jpeg");
        assert!(
            thumb_bytes.len() < 150 * 1024,
            "JPEG 缩略图 {} 应远小于 150 KiB",
            thumb_bytes.len(),
        );

        // 模拟旧版无损大 WebP 缓存，验证读取时自动重写为紧凑 JPEG
        let fake_legacy_webp = {
            let mut v = b"RIFF\x00\x00\x00\x00WEBP".to_vec();
            v.resize(600 * 1024, b'A');
            v
        };
        core.blobs().put_thumb(&meta.sha256, 1200, &fake_legacy_webp).unwrap();
        let (_, upgraded, is_thumb_after) = core.read_attachment(&meta.sha256, Some(1200)).unwrap();
        assert!(is_thumb_after);
        assert_eq!(detect_image_mime(&upgraded, "image/webp"), "image/jpeg");
        assert!(upgraded.len() < LEGACY_WEBP_REENCODE_THRESHOLD);
    }

    #[test]
    fn note_groups_crud_filter_and_delete_falls_back_to_ungrouped() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        // 存量笔记（建表时已存在，group_id 为 NULL）应当归入未分组
        let legacy = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "历史笔记".into(),
                body_md: "没有分组".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        assert!(legacy.group_id.is_none());

        let uid = OWNER_USER_ID;
        let g1 = core
            .create_group_for_user(
                uid,
                CreateGroupInput {
                    notebook_id: "work".into(),
                    name: "周报".into(),
                    sort: None,
                },
            )
            .unwrap();
        let g2 = core
            .create_group_for_user(
                uid,
                CreateGroupInput {
                    notebook_id: "work".into(),
                    name: "素材".into(),
                    sort: None,
                },
            )
            .unwrap();
        assert_eq!(core.list_all_groups_for_user(uid).unwrap().len(), 2);

        // 同笔记本内重名应被拒绝
        assert!(core
            .create_group_for_user(
                uid,
                CreateGroupInput {
                    notebook_id: "work".into(),
                    name: "周报".into(),
                    sort: None,
                },
            )
            .is_err());

        let grouped = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                group_id: Some(g1.id.clone()),
                title: "本周周报".into(),
                body_md: "内容".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(grouped.group_id.as_deref(), Some(g1.id.as_str()));

        // 分组计数
        let groups = core.list_all_groups_for_user(uid).unwrap();
        let g1_row = groups.iter().find(|g| g.id == g1.id).unwrap();
        assert_eq!(g1_row.note_count, 1);

        // 未分组过滤
        let ungrouped = core
            .list_notes_for_user(uid, true, None, None, false, None, Some(None))
            .unwrap();
        assert!(ungrouped.iter().any(|n| n.id == legacy.id));
        assert!(!ungrouped.iter().any(|n| n.id == grouped.id));

        // 指定分组过滤
        let in_g1 = core
            .list_notes_for_user(uid, true, None, None, false, None, Some(Some(&g1.id)))
            .unwrap();
        assert_eq!(in_g1.len(), 1);
        assert_eq!(in_g1[0].id, grouped.id);

        // 换笔记本时分组自动清空（分组不能跨笔记本）
        let moved = core
            .update_note(
                &grouped.id,
                UpdateNoteInput {
                    notebook_id: Some("life".into()),
                    group_id: None,
                    base_version: grouped.version,
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(moved.group_id.is_none());

        // 分组里再放两篇，删除分组时它们要各自占用不同的 sync_seq
        let g1n1 = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                group_id: Some(g1.id.clone()),
                title: "组内一".into(),
                body_md: "a".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        let g1n2 = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                group_id: Some(g1.id.clone()),
                title: "组内二".into(),
                body_md: "b".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        // 删除分组：组内笔记回到笔记本而不是被删除
        core.delete_group_for_user(uid, &g1.id).unwrap();
        let after = core.get_note(&grouped.id).unwrap();
        assert!(after.group_id.is_none());
        let mut seqs = vec![
            core.get_note(&g1n1.id).unwrap().sync_seq,
            core.get_note(&g1n2.id).unwrap().sync_seq,
        ];
        seqs.sort_unstable();
        assert_eq!(
            seqs[0] + 1,
            seqs[1],
            "组内笔记应各自递增占用 sync_seq: {seqs:?}"
        );
        assert!(core.get_note(&g1n1.id).unwrap().group_id.is_none());
        // 仍能在正常列表里查到，说明只是丢了分组而不是进了回收站
        assert!(core
            .list_notes_for_user(uid, true, None, None, false, None, Some(None))
            .unwrap()
            .iter()
            .any(|n| n.id == grouped.id));
        assert_eq!(core.list_all_groups_for_user(uid).unwrap().len(), 1);
        let _ = g2;

        // 排序：按给定顺序重排
        let ga = core
            .create_group_for_user(
                uid,
                CreateGroupInput {
                    notebook_id: "work".into(),
                    name: "A".into(),
                    sort: Some(10),
                },
            )
            .unwrap();
        let gb = core
            .create_group_for_user(
                uid,
                CreateGroupInput {
                    notebook_id: "work".into(),
                    name: "B".into(),
                    sort: Some(20),
                },
            )
            .unwrap();
        core.reorder_groups_for_user(uid, "work", &[gb.id.clone(), ga.id.clone()])
            .unwrap();
        let sorted = core.list_groups_for_user(uid, "work").unwrap();
        let pos = |id: &str| sorted.iter().position(|g| g.id == id).unwrap();
        assert!(pos(&gb.id) < pos(&ga.id), "重排后 B 应排在 A 之前");
        assert_eq!(sorted[pos(&gb.id)].sort, 0);
        assert_eq!(sorted[pos(&ga.id)].sort, 1);
    }

    /// 私密笔记标题线索：上锁后可保留一条线索用于列表区分，解锁或显式清除后消失
    #[test]
    fn locked_note_title_hint_survives_lock_and_clears_on_unlock() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let uid = OWNER_USER_ID;

        let mk = |title: &str| {
            core.create_note_for_user(
                uid,
                true,
                CreateNoteInput {
                    title: title.into(),
                    body_md: "正文".into(),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        let a = mk("银行开户资料");
        let b = mk("体检报告");

        let lock = |n: &Note, hint: Option<&str>| {
            core.lock_note_for_user(
                uid,
                true,
                &n.id,
                LockNoteInput {
                    title_placeholder: Some("🔒 私密笔记".into()),
                    title_hint: hint.map(|s| s.to_string()),
                    ciphertext: "deadbeefcafebabe".into(),
                    enc_nonce: "aa".repeat(12),
                    base_version: n.version,
                },
            )
            .unwrap()
        };

        let a_locked = lock(&a, Some("银行开户资料"));
        assert_eq!(a_locked.title, "🔒 私密笔记");
        assert_eq!(a_locked.title_hint.as_deref(), Some("银行开户资料"));
        // 不保留线索时列表只能看到统一占位符，符合原有行为
        let b_locked = lock(&b, None);
        assert!(b_locked.title_hint.is_none());

        // 列表中两条私密笔记可通过线索区分
        let list = core.list_notes_for_user(uid, true, None, None, false, None, None).unwrap();
        let hint_of = |id: &str| {
            list.iter()
                .find(|s| s.id == id)
                .and_then(|s| s.title_hint.clone())
        };
        assert_eq!(hint_of(&a.id).as_deref(), Some("银行开户资料"));
        assert!(hint_of(&b.id).is_none());

        // 单独更新线索不改动标题占位符
        let updated = core
            .update_note_for_user(
                uid,
                true,
                &a.id,
                UpdateNoteInput {
                    title_hint: Some(Some("开户资料".into())),
                    base_version: a_locked.version,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(updated.title, "🔒 私密笔记");
        assert_eq!(updated.title_hint.as_deref(), Some("开户资料"));

        // 显式清空线索
        let cleared = core
            .update_note_for_user(
                uid,
                true,
                &a.id,
                UpdateNoteInput {
                    title_hint: Some(None),
                    base_version: updated.version,
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(cleared.title_hint.is_none());

        // 解锁后线索被清空，标题恢复明文
        let unlocked = core
            .unlock_note_for_user(
                uid,
                true,
                &b.id,
                UnlockNoteInput {
                    title: "体检报告".into(),
                    body_md: "正文".into(),
                    base_version: b_locked.version,
                },
            )
            .unwrap();
        assert!(unlocked.title_hint.is_none());
        assert_eq!(unlocked.title, "体检报告");

        // 超长线索按字符截断，不会切坏中文
        let c = mk("长标题");
        let long = "备".repeat(MAX_TITLE_HINT_CHARS + 20);
        let c_locked = lock(&c, Some(&long));
        assert_eq!(
            c_locked.title_hint.unwrap().chars().count(),
            MAX_TITLE_HINT_CHARS
        );
    }

    #[test]
    fn notebook_rename_is_per_user_and_falls_back_to_default() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        let owner = OWNER_USER_ID;
        let member = "member-1";

        // 初始沿用默认名，没有自定义名
        let initial = core.notebook_for_user(owner, "work").unwrap();
        assert_eq!(initial.name, "工作");
        assert!(initial.custom_name.is_none());

        // 改名只写调用者自己的记录，默认名保持不变以便回退
        let renamed = core
            .rename_notebook_for_user(owner, "work", Some("  项目  "))
            .unwrap();
        assert_eq!(renamed.custom_name.as_deref(), Some("项目"));
        assert_eq!(renamed.name, "工作");
        assert!(core.notebook_for_user(member, "work").unwrap().custom_name.is_none());

        // 再次改名覆盖旧值
        let renamed_again = core
            .rename_notebook_for_user(owner, "work", Some("项目 A"))
            .unwrap();
        assert_eq!(renamed_again.custom_name.as_deref(), Some("项目 A"));

        // 空串 / 纯空白 / None 都回到默认名
        assert!(core
            .rename_notebook_for_user(owner, "work", Some("   "))
            .unwrap()
            .custom_name
            .is_none());
        assert!(core
            .rename_notebook_for_user(owner, "work", None)
            .unwrap()
            .custom_name
            .is_none());

        // 共享空间与未知 id 不在白名单内
        assert!(core
            .rename_notebook_for_user(owner, "family", Some("家"))
            .is_err());
        assert!(core
            .rename_notebook_for_user(owner, "unknown", Some("x"))
            .is_err());

        // 长度按字符计：超一个字符拒绝，正好卡上限接受
        let too_long = "长".repeat(MAX_NOTEBOOK_NAME_CHARS + 1);
        assert!(core
            .rename_notebook_for_user(owner, "life", Some(&too_long))
            .is_err());
        let at_limit = "长".repeat(MAX_NOTEBOOK_NAME_CHARS);
        let ok = core
            .rename_notebook_for_user(owner, "life", Some(&at_limit))
            .unwrap();
        assert_eq!(
            ok.custom_name.as_deref().map(|n| n.chars().count()),
            Some(MAX_NOTEBOOK_NAME_CHARS)
        );

        // 列表接口要带出自定义名，供侧边栏与 bootstrap 使用
        let list = core.list_notebooks_for_user(owner).unwrap();
        assert!(list
            .iter()
            .find(|nb| nb.id == "work")
            .unwrap()
            .custom_name
            .is_none());
        assert_eq!(
            list.iter()
                .find(|nb| nb.id == "life")
                .unwrap()
                .custom_name
                .as_deref(),
            Some(at_limit.as_str())
        );
    }

    #[test]
    fn custom_notebooks_are_private_ordered_and_deletable() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let owner = OWNER_USER_ID;
        let member = "member-1";
        let mk = |name: &str| CreateNotebookInput { name: name.into() };

        // 新建：去掉首尾空白，归属创建者，追加到末尾
        let nb = core.create_notebook_for_user(owner, mk(" 旅行 ")).unwrap();
        assert_eq!(nb.name, "旅行");
        assert_eq!(nb.owner_id.as_deref(), Some(owner));
        let owner_list = core.list_notebooks_for_user(owner).unwrap();
        assert_eq!(owner_list.last().unwrap().id, nb.id);
        // 只出现在创建者自己的列表里
        assert!(!core
            .list_notebooks_for_user(member)
            .unwrap()
            .iter()
            .any(|n| n.id == nb.id));

        // 同名拒绝；改名后的名字也占位，但只在同一个人的可见范围内
        assert!(core.create_notebook_for_user(owner, mk("旅行")).is_err());
        core.rename_notebook_for_user(owner, "work", Some("工作台")).unwrap();
        assert!(core.create_notebook_for_user(owner, mk("工作台")).is_err());
        assert!(core.create_notebook_for_user(member, mk("工作台")).is_ok());

        // 改名也不能撞上可见范围内的其他笔记本，但恢复自己的名字不算冲突
        assert!(core.rename_notebook_for_user(owner, "work", Some("旅行")).is_err());
        assert!(core.rename_notebook_for_user(owner, "work", Some("生活")).is_err());
        assert!(core.rename_notebook_for_user(owner, "work", Some("工作")).is_ok());

        // 空名与超长拒绝
        assert!(core.create_notebook_for_user(owner, mk("   ")).is_err());
        let too_long = "长".repeat(MAX_NOTEBOOK_NAME_CHARS + 1);
        assert!(core.create_notebook_for_user(owner, mk(&too_long)).is_err());

        // 组内笔记：删除笔记本后回收到收件箱、分组清空、版本与同步序号递增
        let group = core
            .create_group_for_user(
                owner,
                CreateGroupInput {
                    notebook_id: nb.id.clone(),
                    name: "行程".into(),
                    sort: None,
                },
            )
            .unwrap();
        let note = core
            .create_note(CreateNoteInput {
                notebook_id: Some(nb.id.clone()),
                group_id: Some(group.id.clone()),
                title: "东京五日".into(),
                body_md: "行程草稿".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        // 私有笔记本：别的成员既不能往里写笔记、建分组，也不能把笔记换进去
        assert!(core
            .create_note_for_user(
                member,
                false,
                CreateNoteInput {
                    notebook_id: Some(nb.id.clone()),
                    title: "串门".into(),
                    body_md: "不该写进来".into(),
                    ..Default::default()
                },
            )
            .is_err());
        assert!(core
            .create_group_for_user(
                member,
                CreateGroupInput {
                    notebook_id: nb.id.clone(),
                    name: "偷偷".into(),
                    sort: None,
                },
            )
            .is_err());
        let member_note = core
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
        assert!(core
            .update_note_for_user(
                member,
                false,
                &member_note.id,
                UpdateNoteInput {
                    notebook_id: Some(nb.id.clone()),
                    base_version: member_note.version,
                    ..Default::default()
                },
            )
            .is_err());
        // 分组列表与 bootstrap 聚合都不下发别人私有笔记本的分组
        assert!(!core
            .list_all_groups_for_user(member)
            .unwrap()
            .iter()
            .any(|g| g.notebook_id == nb.id));
        assert!(core.list_groups_for_user(member, &nb.id).is_err());
        assert!(core
            .list_all_groups_for_user(owner)
            .unwrap()
            .iter()
            .any(|g| g.notebook_id == nb.id));
        // 分组 id 也不能越过笔记本权限：改名、删除、排序都得先看得见那个笔记本
        assert!(core
            .update_group_for_user(
                member,
                &group.id,
                UpdateGroupInput {
                    name: Some("别人改的".into()),
                    ..Default::default()
                },
            )
            .is_err());
        assert!(core.delete_group_for_user(member, &group.id).is_err());
        assert!(core
            .reorder_groups_for_user(member, &nb.id, std::slice::from_ref(&group.id))
            .is_err());
        assert_eq!(
            core.list_groups_for_user(owner, &nb.id).unwrap()[0].name,
            "行程",
            "别人的改名请求不该生效"
        );

        // 内置笔记本不能删；别人的自建笔记本也不能删
        assert!(core.delete_notebook_for_user(owner, "work").is_err());
        assert!(core.delete_notebook_for_user(member, &nb.id).is_err());

        // 同一本里放三篇，删除后各自占用不同的 sync_seq：
        // 共用同一序号时，客户端分页拉取会把同 seq 的剩余行当成已读跳过
        let extra_a = core
            .create_note(CreateNoteInput {
                notebook_id: Some(nb.id.clone()),
                group_id: Some(group.id.clone()),
                title: "大阪三日".into(),
                body_md: "草稿".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        let extra_b = core
            .create_note(CreateNoteInput {
                notebook_id: Some(nb.id.clone()),
                group_id: None,
                title: "京都两日".into(),
                body_md: "草稿".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        core.delete_notebook_for_user(owner, &nb.id).unwrap();
        let moved = core.get_note(&note.id).unwrap();
        assert_eq!(moved.notebook_id, "inbox");
        assert!(moved.group_id.is_none());
        assert_eq!(moved.version, note.version + 1);
        let mut seqs = vec![
            moved.sync_seq,
            core.get_note(&extra_a.id).unwrap().sync_seq,
            core.get_note(&extra_b.id).unwrap().sync_seq,
        ];
        seqs.sort_unstable();
        assert!(
            seqs.windows(2).all(|w| w[0] < w[1]),
            "搬回收件箱的笔记应各自占用递增的 sync_seq: {seqs:?}"
        );
        assert!(!core
            .list_notebooks_for_user(owner)
            .unwrap()
            .iter()
            .any(|n| n.id == nb.id));
        assert!(core
            .list_all_groups_for_user(owner)
            .unwrap()
            .iter()
            .all(|g| g.notebook_id != nb.id));
        // 分组以墓碑形式下发，增量同步的客户端才能把本地条目清掉
        let pull = core.sync_pull_for_user(owner, true, 0, 0, 0, None).unwrap();
        let tomb = pull
            .groups
            .iter()
            .find(|g| g.notebook_id == nb.id)
            .expect("分组应作为墓碑下发");
        assert!(tomb.deleted_at.is_some());
        // 别人的同步里不该出现这个笔记本的分组（含墓碑）
        assert!(!core
            .sync_pull_for_user(member, false, 0, 0, 0, None)
            .unwrap()
            .groups
            .iter()
            .any(|g| g.notebook_id == nb.id));
        // 删除后同名可以重建
        assert!(core.create_notebook_for_user(owner, mk("旅行")).is_ok());
    }
}
