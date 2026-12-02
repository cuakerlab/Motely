use serde::{Deserialize, Serialize};
use thiserror::Error;

/// motely-core 统一错误类型
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("版本冲突，当前最新版本为 v{current}")]
    VersionConflict { current: i64 },

    #[error("资源不存在: {0}")]
    NotFound(String),

    #[error("无效输入: {0}")]
    InvalidInput(String),

    #[error("加解密失败: {0}")]
    Crypto(String),

    #[error("数据库错误: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
}

pub type CoreResult<T> = Result<T, CoreError>;

/// 笔记本模型（一级分类）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Notebook {
    pub id: String,
    pub name: String,
    pub sort: i64,
    pub note_count: i64,
}

/// 笔记完整模型
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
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
    pub tags: Vec<String>,
    pub attachments: Vec<AttachmentMeta>,
}

/// 标签统计
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: i64,
}

/// 笔记版本历史快照
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRevision {
    pub id: String,
    pub note_id: String,
    pub body_md: String,
    pub created_at: i64,
}

/// 恢复历史版本入参
#[derive(Debug, Clone, Deserialize)]
pub struct RestoreRevisionInput {
    pub base_version: i64,
}

/// 笔记列表摘要
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: String,
    pub notebook_id: String,
    pub title: String,
    pub excerpt: String,
    pub is_locked: bool,
    pub pinned: bool,
    pub version: i64,
    pub updated_at: i64,
    pub tags: Vec<String>,
    pub has_image: bool,
    pub has_file: bool,
}

/// 新建笔记入参
#[derive(Debug, Clone, Deserialize)]
pub struct CreateNoteInput {
    pub notebook_id: Option<String>,
    pub title: String,
    pub body_md: String,
    #[serde(default)]
    pub pinned: bool,
}

/// 更新笔记入参（强制乐观锁 base_version）
#[derive(Debug, Clone, Deserialize)]
pub struct UpdateNoteInput {
    pub notebook_id: Option<String>,
    pub title: Option<String>,
    pub body_md: Option<String>,
    pub pinned: Option<bool>,
    pub base_version: i64,
}

/// 附件元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentMeta {
    pub sha256: String,
    pub orig_name: String,
    pub mime: String,
    pub is_image: bool,
    pub e2ee: bool,
    pub enc_nonce: Option<String>,
    pub size: i64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub created_at: i64,
}

/// 全文检索命中结果（含行号与片段）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub note_id: String,
    pub notebook_id: String,
    pub title: String,
    pub heading: String,
    pub line_no: i64,
    pub snippet: String,
    pub score: f64,
}
