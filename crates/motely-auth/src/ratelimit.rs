use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 单维度连续失败阈值：达到即触发锁定
const FAIL_THRESHOLD: u32 = 5;
/// 全局（整个实例）每分钟允许的失败次数上限。
/// 用于兜住一切未知的绕过方式（伪造 X-Forwarded-For、分布式来源等）：
/// 即便攻击者每次换 key，全局窗口也会把爆破速度压到 10 次/分钟以内。
const GLOBAL_FAIL_PER_MINUTE: u32 = 10;
/// 超过该空闲时长的条目在下次操作时被清理，避免 HashMap 无界增长（内存耗尽 DoS）
const IDLE_EVICT: Duration = Duration::from_secs(3600);
/// 触发清理的条目数阈值
const EVICT_TRIGGER_LEN: usize = 1024;

/// 登录失败指数退避限速器。
///
/// 支持多维度 key 同时计数（例如 "ip:1.2.3.4"、"user:u_abc"）：
/// 任一维度超限即锁定，避免仅靠 IP 维度被伪造请求头绕过。
#[derive(Clone, Default)]
pub struct LoginRateLimiter {
    inner: Arc<Mutex<LimiterInner>>,
}

#[derive(Default)]
struct LimiterInner {
    buckets: HashMap<String, FailState>,
    global: Vec<Instant>,
}

struct FailState {
    failures: u32,
    locked_until: Option<Instant>,
    last_seen: Instant,
}

impl LoginRateLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// 返回仍需等待的秒数；None 表示未锁定
    pub fn check_locked(&self, key: &str) -> Option<u64> {
        let mut inner = self.inner.lock().unwrap();
        let now = Instant::now();
        inner.evict_stale(now);
        if let Some(st) = inner.buckets.get_mut(key) {
            st.last_seen = now;
            if let Some(until) = st.locked_until {
                if now < until {
                    return Some((until - now).as_secs().max(1));
                }
                st.locked_until = None;
            }
        }
        None
    }

    /// 检查多个维度，返回第一个命中的锁定等待秒数
    pub fn check_locked_any<'a, I>(&self, keys: I) -> Option<u64>
    where
        I: IntoIterator<Item = &'a str>,
    {
        for k in keys {
            if let Some(w) = self.check_locked(k) {
                return Some(w);
            }
        }
        None
    }

    pub fn record_failure(&self, key: &str) {
        let mut inner = self.inner.lock().unwrap();
        let now = Instant::now();
        inner.evict_stale(now);
        inner.global.push(now);
        let st = inner.buckets.entry(key.to_string()).or_insert(FailState {
            failures: 0,
            locked_until: None,
            last_seen: now,
        });
        st.failures = st.failures.saturating_add(1);
        st.last_seen = now;
        if st.failures >= FAIL_THRESHOLD {
            let secs = match st.failures {
                5 => 30,
                6 => 60,
                7 => 120,
                _ => 300,
            };
            st.locked_until = Some(now + Duration::from_secs(secs));
        }
    }

    /// 一次失败同时记入多个维度
    pub fn record_failure_many<'a, I>(&self, keys: I)
    where
        I: IntoIterator<Item = &'a str>,
    {
        for k in keys {
            self.record_failure(k);
        }
    }

    /// 全局滑动窗口是否已超限（不区分来源）。调用方应据此返回 429。
    pub fn global_exceeded(&self) -> bool {
        let mut inner = self.inner.lock().unwrap();
        let now = Instant::now();
        let window = Duration::from_secs(60);
        inner.global.retain(|t| now.duration_since(*t) < window);
        inner.global.len() as u32 >= GLOBAL_FAIL_PER_MINUTE
    }

    pub fn record_success(&self, key: &str) {
        self.inner.lock().unwrap().buckets.remove(key);
    }

    pub fn record_success_many<'a, I>(&self, keys: I)
    where
        I: IntoIterator<Item = &'a str>,
    {
        let mut inner = self.inner.lock().unwrap();
        for k in keys {
            inner.buckets.remove(k);
        }
    }

    /// 当前跟踪的 key 数量（测试/可观测用）
    pub fn tracked_keys(&self) -> usize {
        self.inner.lock().unwrap().buckets.len()
    }
}

impl LimiterInner {
    fn evict_stale(&mut self, now: Instant) {
        if self.buckets.len() < EVICT_TRIGGER_LEN {
            return;
        }
        self.buckets.retain(|_, st| {
            // 保留仍在锁定中的条目，其余按空闲时长淘汰
            if let Some(until) = st.locked_until {
                if now < until {
                    return true;
                }
            }
            now.duration_since(st.last_seen) < IDLE_EVICT
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_threshold() {
        let rl = LoginRateLimiter::new();
        for _ in 0..FAIL_THRESHOLD - 1 {
            rl.record_failure("1.2.3.4");
            assert!(rl.check_locked("1.2.3.4").is_none());
        }
        rl.record_failure("1.2.3.4");
        assert!(rl.check_locked("1.2.3.4").is_some());
    }

    #[test]
    fn rotating_ip_does_not_bypass_account_dimension() {
        let rl = LoginRateLimiter::new();
        // 攻击者每次换 IP，但账号维度 key 固定
        for i in 0..FAIL_THRESHOLD {
            let ip = format!("10.0.0.{i}");
            rl.record_failure_many([ip.as_str(), "user:u_abc"]);
        }
        assert!(rl.check_locked_any(["10.0.0.99", "user:u_abc"]).is_some());
    }

    #[test]
    fn global_window_caps_total_failures() {
        let rl = LoginRateLimiter::new();
        for i in 0..GLOBAL_FAIL_PER_MINUTE {
            rl.record_failure(&format!("rotating-{i}"));
        }
        assert!(rl.global_exceeded());
    }

    #[test]
    fn success_clears_key() {
        let rl = LoginRateLimiter::new();
        for _ in 0..FAIL_THRESHOLD {
            rl.record_failure("1.2.3.4");
        }
        rl.record_success("1.2.3.4");
        assert!(rl.check_locked("1.2.3.4").is_none());
    }
}
