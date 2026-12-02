use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rand::Rng;
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

const PAIR_TTL: Duration = Duration::from_secs(5 * 60);
const EMOJIS: &[&str] = &[
    "🦊", "🌲", "🚲", "⚓", "🧭", "🔑", "🦉", "🌊", "🏔️", "🏮", "⚡", "🍀", "🌙", "🔥", "💎", "🌵",
];

#[derive(Debug, Clone, Serialize)]
pub struct PairStartInfo {
    pub pair_id: String,
    pub code: String,
    pub emojis: Vec<String>,
    pub expires_in_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairLookupInfo {
    pub pair_id: String,
    pub code: String,
    pub device_name: String,
    pub ip: String,
    pub emojis: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum PairPollResult {
    Pending { expires_in_secs: u64 },
    Approved { session_token: String },
    Expired,
}

struct PairEntry {
    pair_id: String,
    code: String,
    device_name: String,
    ip: String,
    emojis: Vec<String>,
    expires_at: Instant,
    approved_token: Option<String>,
}

#[derive(Clone, Default)]
pub struct PairingManager {
    inner: Arc<Mutex<HashMap<String, PairEntry>>>,
}

impl PairingManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(&self, device_name: &str, ip: &str) -> PairStartInfo {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, v| now < v.expires_at);

        let pair_id = Uuid::new_v4().to_string();
        let code_num: u32 = rand::thread_rng().gen_range(100_000..1_000_000);
        let code = format!("{code_num:06}");
        let emojis = derive_emojis(&pair_id, &code);

        map.insert(
            pair_id.clone(),
            PairEntry {
                pair_id: pair_id.clone(),
                code: code.clone(),
                device_name: device_name.to_string(),
                ip: ip.to_string(),
                emojis: emojis.clone(),
                expires_at: now + PAIR_TTL,
                approved_token: None,
            },
        );

        PairStartInfo {
            pair_id,
            code,
            emojis,
            expires_in_secs: PAIR_TTL.as_secs(),
        }
    }

    pub fn lookup_by_code(&self, raw_code: &str) -> Option<PairLookupInfo> {
        let code: String = raw_code.chars().filter(|c| c.is_ascii_digit()).collect();
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, v| now < v.expires_at);

        map.values()
            .find(|e| e.code == code && e.approved_token.is_none())
            .map(|e| PairLookupInfo {
                pair_id: e.pair_id.clone(),
                code: e.code.clone(),
                device_name: e.device_name.clone(),
                ip: e.ip.clone(),
                emojis: e.emojis.clone(),
            })
    }

    pub fn approve(&self, raw_code: &str, session_token: String) -> Option<PairLookupInfo> {
        let code: String = raw_code.chars().filter(|c| c.is_ascii_digit()).collect();
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, v| now < v.expires_at);

        let entry = map
            .values_mut()
            .find(|e| e.code == code && e.approved_token.is_none())?;
        entry.approved_token = Some(session_token);
        Some(PairLookupInfo {
            pair_id: entry.pair_id.clone(),
            code: entry.code.clone(),
            device_name: entry.device_name.clone(),
            ip: entry.ip.clone(),
            emojis: entry.emojis.clone(),
        })
    }

    pub fn poll(&self, pair_id: &str) -> PairPollResult {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        let Some(entry) = map.get(pair_id) else {
            return PairPollResult::Expired;
        };
        if now >= entry.expires_at {
            map.remove(pair_id);
            return PairPollResult::Expired;
        }
        if entry.approved_token.is_some() {
            let removed = map.remove(pair_id).unwrap();
            return PairPollResult::Approved {
                session_token: removed.approved_token.unwrap(),
            };
        }
        PairPollResult::Pending {
            expires_in_secs: (entry.expires_at - now).as_secs(),
        }
    }
}

fn derive_emojis(pair_id: &str, code: &str) -> Vec<String> {
    let mut h = Sha256::new();
    h.update(pair_id.as_bytes());
    h.update(b"|");
    h.update(code.as_bytes());
    let digest = h.finalize();
    (0..4)
        .map(|i| EMOJIS[(digest[i] as usize) % EMOJIS.len()].to_string())
        .collect()
}
