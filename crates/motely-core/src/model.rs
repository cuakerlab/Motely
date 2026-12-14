use serde::{Deserialize, Deserializer, Serialize};
use thiserror::Error;

/// 反序列化「三态 Option」：字段缺省 = 不改动（None），显式 `null` = 清空（Some(None)），
/// 显式值 = 设为该值（Some(Some(v)))。
///
/// serde 默认把 JSON `null` 解成外层 `None`，与「字段不存在」无法区分，
/// 所以「移到未分组」这种清空语义必须走自定义反序列化。
pub fn deserialize_tri_state<'de, D>(de: D) -> Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(de)?))
}

pub const OWNER_USER_ID: &str = "owner";
pub const FAMILY_NOTEBOOK_ID: &str = "family";

pub fn validate_visibility(s: &str) -> CoreResult<&'static str> {
    match s.trim() {
        "private" => Ok("private"),
        "family_read" => Ok("family_read"),
        "family_edit" => Ok("family_edit"),
        other => Err(CoreError::InvalidInput(format!(
            "无效的笔记可见性: {other}（支持 private / family_read / family_edit）"
        ))),
    }
}

pub fn validate_drop_visibility(s: &str) -> CoreResult<&'static str> {
    match s.trim() {
        "private" => Ok("private"),
        "family" => Ok("family"),
        other => Err(CoreError::InvalidInput(format!(
            "无效的中转站可见性: {other}（支持 private / family）"
        ))),
    }
}

/// motely-core 统一错误类型
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("版本冲突，当前最新版本为 v{current}")]
    VersionConflict { current: i64 },

    #[error("无权限执行此操作: {0}")]
    Forbidden(String),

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
    #[serde(default)]
    pub scope: String,
    /// 当前用户给这个笔记本起的名字；`None` 表示沿用默认名。
    /// 默认名留在 `name` 里，客户端按「自定义名 → 本地化默认名 → name」回退
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_name: Option<String>,
    /// 自建笔记本的创建者；`None` 表示内置默认笔记本（所有人可见）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
}

/// 新建笔记本入参
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateNotebookInput {
    pub name: String,
}

/// 笔记本改名入参。
///
/// `name` 为 `None`、空串或纯空白都表示恢复默认名，与分组改名不同——
/// 这里不要求「必须给出名字」，因为默认名本身就是一个合法取值
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateNotebookInput {
    #[serde(default)]
    pub name: Option<String>,
}

/// 笔记分组（笔记本内的二级归类）
///
/// `note_count` 为该分组下未删除笔记数。分组是笔记本下的可选层：
/// `group_id` 为 NULL 的笔记不属于任何分组，直接归在笔记本（父级）列表里，
/// 既不落库也不需要「未分组」这类实体记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteGroup {
    pub id: String,
    pub notebook_id: String,
    pub name: String,
    pub sort: i64,
    pub collapsed: bool,
    pub note_count: i64,
    pub sync_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 新建分组入参
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateGroupInput {
    pub notebook_id: String,
    pub name: String,
    #[serde(default)]
    pub sort: Option<i64>,
}

/// 更新分组入参（改名 / 排序 / 折叠状态）
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateGroupInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub sort: Option<i64>,
    #[serde(default)]
    pub collapsed: Option<bool>,
}

/// 笔记完整模型
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub notebook_id: String,
    /// 所属分组；None 表示「未分组」（含全部历史笔记）
    #[serde(default)]
    pub group_id: Option<String>,
    pub title: String,
    pub body_md: String,
    pub is_locked: bool,
    pub enc_nonce: Option<String>,
    /// 私密笔记标题线索：仅当用户选择「保留标题线索」时存在，用于列表区分多条私密笔记。
    /// 正文与真实标题仍只有客户端持有，服务端只看到这条被用户授权保留的短线索
    #[serde(default)]
    pub title_hint: Option<String>,
    pub pinned: bool,
    pub version: i64,
    pub sync_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub tags: Vec<String>,
    pub attachments: Vec<AttachmentMeta>,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub last_editor_id: Option<String>,
    #[serde(default)]
    pub last_editor_name: Option<String>,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub can_delete: bool,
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
    #[serde(default)]
    pub editor_id: Option<String>,
    #[serde(default)]
    pub editor_name: Option<String>,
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
    /// 所属分组；None 表示「未分组」（含全部历史笔记）
    #[serde(default)]
    pub group_id: Option<String>,
    pub title: String,
    pub excerpt: String,
    pub is_locked: bool,
    /// 私密笔记标题线索（未上锁笔记为 None）
    #[serde(default)]
    pub title_hint: Option<String>,
    pub pinned: bool,
    pub version: i64,
    pub updated_at: i64,
    pub tags: Vec<String>,
    pub has_image: bool,
    pub has_file: bool,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub last_editor_id: Option<String>,
    #[serde(default)]
    pub last_editor_name: Option<String>,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub can_delete: bool,
}

/// 新建笔记入参
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateNoteInput {
    pub notebook_id: Option<String>,
    /// 所属分组；None 表示不分组
    #[serde(default)]
    pub group_id: Option<String>,
    pub title: String,
    pub body_md: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub visibility: Option<String>,
}

/// 更新笔记入参（强制乐观锁 base_version）
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateNoteInput {
    pub notebook_id: Option<String>,
    /// 分组变更：外层 None = 不改动；`Some(None)` = 移到「未分组」；
    /// `Some(Some(id))` = 移到指定分组。用双层 Option 才能表达「清空」。
    #[serde(
        default,
        deserialize_with = "deserialize_tri_state",
        skip_serializing_if = "Option::is_none"
    )]
    pub group_id: Option<Option<String>>,
    pub title: Option<String>,
    pub body_md: Option<String>,
    pub enc_nonce: Option<String>,
    /// 私密笔记标题线索：外层 None = 不改动；`Some(None)` = 清除线索；
    /// `Some(Some(text))` = 设为指定线索。与 group_id 一样用双层 Option 表达「清空」
    #[serde(
        default,
        deserialize_with = "deserialize_tri_state",
        skip_serializing_if = "Option::is_none"
    )]
    pub title_hint: Option<Option<String>>,
    pub pinned: Option<bool>,
    #[serde(default)]
    pub visibility: Option<String>,
    pub base_version: i64,
}

/// 单篇笔记 E2EE 上锁入参
#[derive(Debug, Clone, Deserialize)]
pub struct LockNoteInput {
    pub title_placeholder: Option<String>,
    /// 用户显式选择保留的标题线索（客户端已截断）。None = 不保留任何线索
    #[serde(default)]
    pub title_hint: Option<String>,
    pub ciphertext: String,
    pub enc_nonce: String,
    pub base_version: i64,
}

/// 单篇笔记解除上锁入参
#[derive(Debug, Clone, Deserialize)]
pub struct UnlockNoteInput {
    pub title: String,
    pub body_md: String,
    pub base_version: i64,
}

/// 保险库密钥封装条目（服务端只存 KEK 包裹后的密文）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultWrappedKey {
    pub id: String,
    pub method: String,
    pub credential_id: Option<String>,
    pub kdf_params: Option<String>,
    pub salt_hex: Option<String>,
    pub wrapped_key_hex: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VaultInitInput {
    pub keys: Vec<VaultWrappedKey>,
}

/// 保险库密文条目（服务端零知识，仅保存密文与版本）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultItemRecord {
    pub id: String,
    pub ciphertext_hex: String,
    pub nonce_hex: String,
    pub version: i64,
    pub sync_seq: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertVaultItemInput {
    pub id: Option<String>,
    pub ciphertext_hex: String,
    pub nonce_hex: String,
    pub base_version: Option<i64>,
}

/// 保险库条目密文历史版本（每条保留最近 5 次）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultRevisionRecord {
    pub id: String,
    pub item_id: String,
    pub ciphertext_hex: String,
    pub nonce_hex: String,
    pub version: i64,
    pub created_at: i64,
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
