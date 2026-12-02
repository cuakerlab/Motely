use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::seq::SliceRandom;
use rand::{Rng, RngCore};

use crate::AuthError;

const WORDS: &[&str] = &[
    "amber", "anchor", "bamboo", "breeze", "cedar", "cinder", "cloud", "cobalt", "coral",
    "crisp", "dawn", "ember", "falcon", "fern", "forest", "frost", "glacier", "harbor",
    "horizon", "indigo", "ivory", "jasper", "kyoto", "lantern", "linen", "lunar", "maple",
    "meadow", "mist", "noble", "north", "olive", "orbit", "otter", "paper", "pebble",
    "pine", "pixel", "quartz", "quiet", "river", "robin", "saffron", "sage", "silver",
    "slate", "solar", "spruce", "stone", "summit", "sunny", "swift", "timber", "trail",
    "velvet", "vermilion", "willow", "winter", "wren", "zephyr",
];

/// 生成默认高熵访问口令短语（例如 sunny-otter-maple-42）
pub fn generate_passphrase() -> String {
    let mut rng = rand::thread_rng();
    let picks: Vec<&str> = (0..4)
        .map(|_| *WORDS.choose(&mut rng).unwrap_or(&"motely"))
        .collect();
    let num: u16 = rng.gen_range(10..100);
    format!("{}-{num}", picks.join("-"))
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
