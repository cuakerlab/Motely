use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::seq::SliceRandom;
use rand::{Rng, RngCore};

use crate::AuthError;

/// 口令词表。
///
/// 安全说明：词表大小直接决定口令熵。旧版只有 60 个词、4 词 + 两位数字，
/// 空间仅 60^4 × 90 ≈ 30 bit，在 GPU 穷举下属于可破解范围。
/// 现在扩充到 256 个词（8 bit/词），并生成 5 个词 + 4 位数字：
///   256^5 × 9000 ≈ 2^40 × 2^13.1 ≈ 53 bit，
/// 配合 Argon2id 单次校验开销，穷举成本已远超可行范围。
/// 若后续再增删词表，请保持 2 的幂大小并同步更新 PASS_WORDS 与测试。
const WORDS: &[&str] = &[
    "amber", "anchor", "apple", "april", "arbor", "arctic", "arrow", "aspen", "atlas", "aurora",
    "autumn", "azure", "badge", "bamboo", "banjo", "barley", "basil", "beacon", "beetle", "birch",
    "bishop", "bison", "blaze", "bloom", "bolt", "boulder", "bramble", "breeze", "brick", "bridge",
    "bronze", "brook", "buffalo", "butter", "cabin", "cactus", "camel", "candle", "canoe", "canyon",
    "carbon", "cargo", "castle", "cedar", "chalk", "cherry", "chestnut", "cider", "cinder", "citrus",
    "clover", "cloud", "cloverleaf", "cobalt", "cocoa", "comet", "compass", "copper", "coral", "cotton",
    "crane", "crater", "crescent", "crimson", "crisp", "crystal", "cypress", "daisy", "dapple", "dawn",
    "delta", "denim", "dew", "dolphin", "dragon", "drift", "dune", "dusk", "eagle", "earth",
    "echo", "eclipse", "ember", "emerald", "equinox", "falcon", "fathom", "feather", "fern", "ferry",
    "field", "fig", "finch", "flame", "flint", "flora", "flute", "forest", "fossil", "fox",
    "frost", "galaxy", "garden", "garlic", "ginger", "glacier", "glade", "glass", "glow", "gold",
    "granite", "grape", "grass", "grove", "gull", "harbor", "hazel", "heath", "hedge", "heron",
    "hickory", "hollow", "honey", "horizon", "hornet", "humble", "iceberg", "indigo", "iris", "iron",
    "island", "ivory", "ivy", "jade", "jaguar", "jasmin", "jasper", "juniper", "kayak", "kelp",
    "kernel", "kestrel", "kettle", "koala", "kyoto", "lagoon", "lantern", "lark", "lava", "leaf",
    "lemon", "lichen", "lilac", "lily", "linen", "lobster", "lotus", "lunar", "lynx", "magnet",
    "mango", "maple", "marble", "marigold", "marsh", "meadow", "mesa", "meteor", "mint", "mirror",
    "mist", "monsoon", "moon", "moss", "moth", "mountain", "mulberry", "myrtle", "nectar", "needle",
    "nickel", "night", "noble", "north", "nutmeg", "oak", "oasis", "ocean", "olive", "onyx",
    "opal", "orbit", "orchid", "osprey", "otter", "owl", "oxide", "paddle", "panda", "pansy",
    "paper", "parrot", "peach", "pearl", "pebble", "pelican", "pepper", "petal", "pewter", "pine",
    "pixel", "plum", "polar", "pond", "poppy", "prairie", "prism", "puddle", "pumpkin", "quartz",
    "quill", "quiet", "quince", "rabbit", "raccoon", "radish", "rain", "raven", "reef", "ridge",
    "river", "robin", "rocket", "rose", "rover", "ruby", "rust", "saffron", "sage", "salmon",
    "sand", "sapphire", "scarlet", "sequoia", "shadow", "shell", "shore", "silk", "silver", "slate",
    "smoke", "snow", "solar", "sparrow", "spruce", "star", "steel", "stone", "storm", "summit",
    "sunny", "swallow", "sweet", "swift", "tamarind", "tapestry", "teak", "thistle", "thunder", "tiger",
    "timber", "topaz", "trail", "tulip", "tundra", "turtle", "twilight", "umber", "valley", "velvet",
    "verde", "vessel", "violet", "vortex", "walnut", "wave", "whale", "wheat", "willow", "wind",
    "winter", "wolf", "wren", "yarrow", "yellow", "yonder", "zenith", "zephyr", "zinc", "zodiac",
];

const PICK_WORDS: usize = 5;

/// 生成默认高熵访问口令短语（例如 sunny-otter-maple-river-fern-4821）
///
/// 熵 ≈ log2(256^5 × 9000) ≈ 53 bit
pub fn generate_passphrase() -> String {
    let mut rng = rand::thread_rng();
    let picks: Vec<&str> = (0..PICK_WORDS)
        .map(|_| *WORDS.choose(&mut rng).unwrap_or(&"motely"))
        .collect();
    let num: u16 = rng.gen_range(1000..10000);
    format!("{}-{num}", picks.join("-"))
}

/// 口令短语最小熵下限（bit）。低于此值视为弱口令，初始化/改口令时应拒绝。
/// 53 bit 的口令短语留有余量；用户自定义口令则按长度单独校验。
pub const MIN_PASSPHRASE_BITS: f64 = 40.0;

/// 估算口令短语熵（基于词表假设）：按 "-" 切分，统计命名词表数量与末尾数字段。
/// 仅用于拒绝明显弱口令，不追求精确。
pub fn estimate_passphrase_bits(passphrase: &str) -> f64 {
    let trimmed = passphrase.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    let parts: Vec<&str> = trimmed.split('-').collect();
    let per_word = (WORDS.len() as f64).log2();
    let mut bits = 0.0;
    let mut word_hits = 0usize;
    for p in &parts {
        if WORDS.contains(&p.to_ascii_lowercase().as_str()) {
            bits += per_word;
            word_hits += 1;
        } else if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() {
            // 数字段：按 10^len 计
            bits += 10f64.powi(p.len() as i32).log2();
        } else {
            // 非词表片段：按字符集保守估算（小写字母+数字 ≈ 5.17 bit/字符）
            bits += p.chars().count() as f64 * 5.0;
        }
    }
    // 若完全不含词表词，说明是自由口令，按字符估算更合适
    if word_hits == 0 {
        return trimmed.chars().count() as f64 * 5.0;
    }
    bits
}

pub fn hash_passphrase(passphrase: &str) -> Result<String, AuthError> {
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    let hash = argon2
        .hash_password(passphrase.as_bytes(), &salt)
        .map_err(|e| AuthError::Hash(e.to_string()))?;
    Ok(hash.to_string())
}

pub fn verify_passphrase(passphrase: &str, hash: &str) -> Result<bool, AuthError> {
    let parsed = PasswordHash::new(hash).map_err(|e| AuthError::Hash(e.to_string()))?;
    Ok(Argon2::default()
        .verify_password(passphrase.as_bytes(), &parsed)
        .is_ok())
}

/// 生成 16 字节随机 Salt
pub fn random_salt_16() -> [u8; 16] {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    salt
}

/// 使用 Argon2id (m=64MB, t=3, p=1) 派生 32 字节备份加密密钥
pub fn derive_backup_key_32(passphrase: &str, salt: &[u8; 16]) -> Result<[u8; 32], AuthError> {
    let params = Params::new(65_536, 3, 1, Some(32))
        .map_err(|e| AuthError::Hash(format!("Argon2 参数错误: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut out)
        .map_err(|e| AuthError::Hash(format!("派生备份密钥失败: {e}")))?;
    Ok(out)
}
