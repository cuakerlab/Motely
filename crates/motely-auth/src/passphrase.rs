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
/// 现在扩充到 300 个词（8.23 bit/词），并生成 5 个词 + 4 位数字：
///   300^5 × 9000 ≈ 2^41.1 × 2^13.1 ≈ 54.3 bit，
/// 配合 Argon2id 单次校验开销，穷举成本已远超可行范围。
/// 词表必须全部小写字母、无重复（否则 "-" 切分与熵估算会失真），
/// 由 `tests::wordlist_size_and_uniqueness` 守护。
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
/// 熵 ≈ log2(300^5 × 9000) ≈ 54.3 bit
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

/// 估算口令短语熵（基于词表假设）：按 "-" 切分，统计命名词表数量与数字段。
///
/// 仅用于拒绝明显弱口令，不追求精确，但必须做到「宁严勿松」：
/// - 重复词只计一次分（"amber-amber-amber" 真实熵接近 0）
/// - 自由文本按 4 bit/字符（而非 5）保守估算，避免 "abc12345" 这类
///   字典词 + 顺序数字被误判为够强
/// - 常见弱口令词直接判 0
pub fn estimate_passphrase_bits(passphrase: &str) -> f64 {
    let trimmed = passphrase.trim();
    if trimmed.is_empty() {
        return 0.0;
    }

    // 常见弱口令 / 字典词：完全命中即视为极低熵
    const WEAK_EXACT: &[&str] = &[
        "password", "passphrase", "12345678", "123456789", "qwerty", "letmein",
        "admin", "abc12345", "motely", "changeme", "iloveyou", "welcome",
    ];
    // 常见弱基词：口令若以它开头/结尾（如 motely2024、admin123），熵同样很低
    const WEAK_BASE: &[&str] = &[
        "password", "passphrase", "motely", "admin", "qwerty", "welcome", "letmein",
    ];
    let lower_all = trimmed.to_ascii_lowercase();
    if WEAK_EXACT.iter().any(|w| lower_all == *w) {
        return 0.0;
    }
    // 弱基词 + 短数字/年份后缀是最常见的口令模式，直接判 0
    if WEAK_BASE
        .iter()
        .any(|b| lower_all.starts_with(b) || lower_all.ends_with(b))
    {
        return 0.0;
    }

    let parts: Vec<&str> = trimmed.split('-').collect();
    let per_word = (WORDS.len() as f64).log2();
    let mut bits = 0.0;
    let mut word_hits = 0usize;
    let mut seen_words: Vec<String> = Vec::new();

    for p in &parts {
        let lower = p.to_ascii_lowercase();
        if WORDS.contains(&lower.as_str()) {
            // 重复词不再贡献熵：攻击者无需枚举重复项
            if !seen_words.contains(&lower) {
                bits += per_word;
                seen_words.push(lower);
            }
            word_hits += 1;
        } else if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() {
            // 数字段：按 10^len 计
            bits += 10f64.powi(p.len() as i32).log2();
        } else {
            // 非词表片段：按 4 bit/字符保守估算
            bits += p.chars().count() as f64 * 4.0;
        }
    }

    // 完全不含词表词：视为自由口令，按字符保守估算
    if word_hits == 0 {
        return trimmed.chars().count() as f64 * 4.0;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wordlist_size_and_uniqueness() {
        assert_eq!(WORDS.len(), 300, "词表大小变化需同步更新注释与熵估算");
        let mut sorted = WORDS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), WORDS.len(), "词表存在重复项，会降低熵");
        // 全部小写、仅字母，保证 "a-b-c" 切分无歧义
        for w in WORDS {
            assert!(w.chars().all(|c| c.is_ascii_lowercase()), "非小写词: {w}");
        }
    }

    #[test]
    fn generated_passphrase_meets_strength_floor() {
        for _ in 0..200 {
            let p = generate_passphrase();
            let bits = estimate_passphrase_bits(&p);
            assert!(
                bits >= MIN_PASSPHRASE_BITS,
                "生成口令 {p} 熵 {bits:.1} 低于下限"
            );
            // 5 个词 + 1 个数字段
            assert_eq!(p.split('-').count(), PICK_WORDS + 1, "口令结构异常: {p}");
        }
    }

    #[test]
    fn estimate_rejects_obviously_weak_inputs() {
        for weak in ["abc12345", "password", "12345678", "aaaa1111", "motely2024"] {
            assert!(
                estimate_passphrase_bits(weak) < MIN_PASSPHRASE_BITS,
                "弱口令 {weak} 未被识别为弱口令"
            );
        }
    }

    #[test]
    fn estimate_accepts_long_freeform_passwords() {
        // 用户自定义的长口令不应被误拒（按 5 bit/字符保守估算）
        for ok in [
            "correct-horse-battery-staple",
            "MyD0gAteMyH0mew0rk!",
            "这是一个足够长的中文访问口令用于测试",
        ] {
            assert!(
                estimate_passphrase_bits(ok) >= MIN_PASSPHRASE_BITS,
                "合法口令 {ok} 被误判为弱口令"
            );
        }
    }

    #[test]
    fn estimate_does_not_overcount_repeated_words() {
        // 重复词不应被当成高熵
        let a = estimate_passphrase_bits("amber-amber-amber-amber-amber-1111");
        let b = estimate_passphrase_bits("amber-anchor-apple-april-arbor-1111");
        assert!(a < b, "重复词估算不应高于不同词");
    }

    #[test]
    fn verify_still_works_for_legacy_4word_passphrases() {
        // 旧格式口令（4 词 + 2 位）必须仍然可以验证登录，只是不再被生成
        let legacy = "sunny-otter-maple-42";
        let h = hash_passphrase(legacy).unwrap();
        assert!(verify_passphrase(legacy, &h).unwrap());
    }
}
