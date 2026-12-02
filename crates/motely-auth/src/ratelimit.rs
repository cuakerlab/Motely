use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 登录失败指数退避限速（连续失败 >=5 次触发锁定：30s -> 60s -> 300s）
#[derive(Clone, Default)]
pub struct LoginRateLimiter {
    inner: Arc<Mutex<HashMap<String, FailState>>>,
}

struct FailState {
    failures: u32,
    locked_until: Option<Instant>,
}

impl LoginRateLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn check_locked(&self, key: &str) -> Option<u64> {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        if let Some(st) = map.get_mut(key) {
            if let Some(until) = st.locked_until {
                if now < until {
                    return Some((until - now).as_secs().max(1));
                }
                st.locked_until = None;
            }
        }
        None
    }

    pub fn record_failure(&self, key: &str) {
        let mut map = self.inner.lock().unwrap();
        let st = map.entry(key.to_string()).or_insert(FailState {
            failures: 0,
            locked_until: None,
        });
        st.failures = st.failures.saturating_add(1);
        if st.failures >= 5 {
            let secs = match st.failures {
                5 => 30,
                6 => 60,
                _ => 300,
            };
            st.locked_until = Some(Instant::now() + Duration::from_secs(secs));
        }
    }

    pub fn record_success(&self, key: &str) {
        self.inner.lock().unwrap().remove(key);
    }
}
