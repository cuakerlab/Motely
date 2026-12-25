use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use image::{ImageEncoder, Rgba, RgbaImage};
use rand::Rng;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const CAPTCHA_WIDTH: u32 = 300;
pub const CAPTCHA_HEIGHT: u32 = 136;
pub const PIECE_SIZE: u32 = 44;

const CHALLENGE_TTL: Duration = Duration::from_secs(120);
const TOKEN_TTL: Duration = Duration::from_secs(180);
const MAX_CHALLENGES: usize = 4096;
const MAX_TOKENS: usize = 4096;
const IP_WINDOW: Duration = Duration::from_secs(60);
const IP_MAX_ISSUES_PER_MIN: usize = 30;
const POSITION_TOLERANCE_PX: i32 = 6;

#[derive(Clone, Default)]
pub struct CaptchaManager {
    inner: Arc<Mutex<CaptchaState>>,
}

#[derive(Default)]
struct CaptchaState {
    challenges: HashMap<String, CaptchaChallenge>,
    tokens: HashMap<String, Instant>,
    ip_issues: HashMap<String, Vec<Instant>>,
}

struct CaptchaChallenge {
    target_x: i32,
    expires_at: Instant,
}

#[derive(Serialize)]
pub struct IssuedCaptcha {
    pub challenge_id: String,
    pub bg_image: String,
    pub piece_image: String,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub piece_size: u32,
    pub expires_in_secs: u64,
}

#[derive(Deserialize)]
pub struct TrailPoint {
    pub x: f64,
    #[allow(dead_code)]
    pub y: f64,
    pub t: u64,
}

#[derive(Deserialize)]
pub struct VerifyCaptchaInput {
    pub challenge_id: String,
    pub x: i32,
    pub duration_ms: u64,
    pub trail: Vec<TrailPoint>,
}

#[derive(Debug)]
pub enum CaptchaError {
    RateLimited,
    InvalidOrExpired,
    VerificationFailed,
}

impl CaptchaManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// 生成新的滑块拼图挑战（受单 IP 频率限制）
    pub fn issue(&self, ip: &str) -> Result<IssuedCaptcha, CaptchaError> {
        let now = Instant::now();
        {
            let mut st = self.inner.lock().unwrap();
            st.evict_expired(now);

            let entry = st.ip_issues.entry(ip.to_string()).or_default();
            entry.retain(|t| now.duration_since(*t) < IP_WINDOW);
            if entry.len() >= IP_MAX_ISSUES_PER_MIN {
                return Err(CaptchaError::RateLimited);
            }
            entry.push(now);
        }

        let mut rng = rand::thread_rng();
        let target_x = rng.gen_range(84..=(CAPTCHA_WIDTH as i32 - PIECE_SIZE as i32 - 16));
        let target_y = rng.gen_range(18..=(CAPTCHA_HEIGHT - PIECE_SIZE - 16));

        let (bg_png, piece_png) = render_puzzle_images(target_x as u32, target_y);
        let challenge_id = format!("cap_{}", Uuid::new_v4().simple());

        {
            let mut st = self.inner.lock().unwrap();
            if st.challenges.len() >= MAX_CHALLENGES {
                // 超过容量上限时移除最早过期的挑战，避免内存无界增长
                if let Some(oldest_key) = st
                    .challenges
                    .iter()
                    .min_by_key(|(_, c)| c.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    st.challenges.remove(&oldest_key);
                }
            }
            st.challenges.insert(
                challenge_id.clone(),
                CaptchaChallenge {
                    target_x,
                    expires_at: now + CHALLENGE_TTL,
                },
            );
        }

        Ok(IssuedCaptcha {
            challenge_id,
            bg_image: format!("data:image/png;base64,{}", base64_encode(&bg_png)),
            piece_image: format!("data:image/png;base64,{}", base64_encode(&piece_png)),
            y: target_y,
            width: CAPTCHA_WIDTH,
            height: CAPTCHA_HEIGHT,
            piece_size: PIECE_SIZE,
            expires_in_secs: CHALLENGE_TTL.as_secs(),
        })
    }

    /// 校验滑块位置与拖拽行为轨迹；无论成功或失败，挑战均被一次性销毁。
    pub fn verify(&self, input: &VerifyCaptchaInput) -> Result<String, CaptchaError> {
        let now = Instant::now();
        let challenge = {
            let mut st = self.inner.lock().unwrap();
            st.evict_expired(now);
            st.challenges.remove(input.challenge_id.trim())
        };

        let Some(challenge) = challenge else {
            return Err(CaptchaError::InvalidOrExpired);
        };
        if now > challenge.expires_at {
            return Err(CaptchaError::InvalidOrExpired);
        }

        if (input.x - challenge.target_x).abs() > POSITION_TOLERANCE_PX {
            return Err(CaptchaError::VerificationFailed);
        }
        if !validate_behavior_trail(input.x, input.duration_ms, &input.trail) {
            return Err(CaptchaError::VerificationFailed);
        }

        let token = format!("ctok_{}", Uuid::new_v4().simple());
        let mut st = self.inner.lock().unwrap();
        if st.tokens.len() >= MAX_TOKENS {
            if let Some(oldest_key) = st
                .tokens
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                st.tokens.remove(&oldest_key);
            }
        }
        st.tokens.insert(token.clone(), now + TOKEN_TTL);
        Ok(token)
    }

    /// 一次性消费验证码 Token（用于登录接口前置拦截）
    pub fn consume_token(&self, token: Option<&str>) -> bool {
        let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) else {
            return false;
        };
        let now = Instant::now();
        let mut st = self.inner.lock().unwrap();
        st.evict_expired(now);
        match st.tokens.remove(tok) {
            Some(exp) => now <= exp,
            None => false,
        }
    }
}

impl CaptchaState {
    fn evict_expired(&mut self, now: Instant) {
        self.challenges.retain(|_, c| now <= c.expires_at);
        self.tokens.retain(|_, exp| now <= *exp);
        self.ip_issues.retain(|_, list| {
            list.retain(|t| now.duration_since(*t) < IP_WINDOW);
            !list.is_empty()
        });
    }
}

/// 校验前端上报的拖拽轨迹是否符合真实人类操作特征
fn validate_behavior_trail(final_x: i32, duration_ms: u64, trail: &[TrailPoint]) -> bool {
    if !(180..=60_000).contains(&duration_ms) {
        return false;
    }
    if trail.len() < 5 || trail.len() > 600 {
        return false;
    }

    let first = &trail[0];
    let last = &trail[trail.len() - 1];

    // 起点应在左侧初始区附近，终点应接近最终提交的位置
    if first.x.is_nan() || last.x.is_nan() || first.x > 25.0 || (last.x - final_x as f64).abs() > 14.0
    {
        return false;
    }

    // 时间戳应非递减且跨越合理时长
    if last.t < first.t || (last.t - first.t) < 120 {
        return false;
    }

    let mut prev_t = first.t;
    let mut prev_x = first.x;
    let mut max_step = 0.0_f64;
    let mut distinct_x = 1usize;

    for pt in trail.iter().skip(1) {
        if pt.x.is_nan() || pt.t < prev_t {
            return false;
        }
        let dx = (pt.x - prev_x).abs();
        if dx > max_step {
            max_step = dx;
        }
        if dx >= 0.5 {
            distinct_x += 1;
        }
        prev_t = pt.t;
        prev_x = pt.x;
    }

    if distinct_x < 4 {
        return false;
    }

    // 防止“起点 + 瞬间跳到终点”的伪造轨迹
    let total_dist = (final_x as f64 - first.x).abs().max(1.0);
    if max_step > total_dist * 0.85 && total_dist > 30.0 {
        return false;
    }

    true
}

/// 判断局部坐标 (px, py) 是否在拼图块遮罩内，以及是否处于 1px 描边边缘
fn puzzle_mask(px: u32, py: u32) -> (bool, bool) {
    let x = px as i32;
    let y = py as i32;

    // 主体 32x32 位于 [2..34, 8..40]，顶部圆凸起中心 (18, 8) r=6，右侧圆凸起中心 (34, 24) r=6
    let in_rect = (2..=33).contains(&x) && (8..=39).contains(&y);
    let in_top = (x - 18) * (x - 18) + (y - 8) * (y - 8) <= 36;
    let in_right = (x - 34) * (x - 34) + (y - 24) * (y - 24) <= 36;
    let inside = in_rect || in_top || in_right;
    if !inside {
        return (false, false);
    }

    // 检查四邻域是否全在内部；若任意邻域在外部，则为描边像素
    let is_inside = |nx: i32, ny: i32| -> bool {
        ((2..=33).contains(&nx) && (8..=39).contains(&ny))
            || ((nx - 18) * (nx - 18) + (ny - 8) * (ny - 8) <= 36)
            || ((nx - 34) * (nx - 34) + (ny - 24) * (ny - 24) <= 36)
    };
    let edge =
        !is_inside(x - 1, y) || !is_inside(x + 1, y) || !is_inside(x, y - 1) || !is_inside(x, y + 1);
    (true, edge)
}

fn render_puzzle_images(target_x: u32, target_y: u32) -> (Vec<u8>, Vec<u8>) {
    let mut rng = rand::thread_rng();
    let mut bg = RgbaImage::from_pixel(CAPTCHA_WIDTH, CAPTCHA_HEIGHT, Rgba([15, 14, 21, 255]));

    // 1. 绘制 24px 暗色网格背景（契合 Motely 深墨网格视觉）
    for x in (0..CAPTCHA_WIDTH).step_by(24) {
        for y in 0..CAPTCHA_HEIGHT {
            bg.put_pixel(x, y, Rgba([28, 27, 38, 255]));
        }
    }
    for y in (0..CAPTCHA_HEIGHT).step_by(24) {
        for x in 0..CAPTCHA_WIDTH {
            bg.put_pixel(x, y, Rgba([28, 27, 38, 255]));
        }
    }

    // 2. 绘制随机色块与几何干扰纹理（提高图像识别门槛）
    let palette = [
        Rgba([244, 61, 63, 75]),   // Motely accent red
        Rgba([243, 237, 226, 48]), // Cream
        Rgba([110, 108, 130, 65]), // Muted slate
        Rgba([196, 70, 72, 60]),
    ];

    for _ in 0..14 {
        let rx = rng.gen_range(0..CAPTCHA_WIDTH as i32);
        let ry = rng.gen_range(0..CAPTCHA_HEIGHT as i32);
        let rw = rng.gen_range(12..42);
        let rh = rng.gen_range(8..28);
        let col = palette[rng.gen_range(0..palette.len())];
        for dy in 0..rh {
            for dx in 0..rw {
                let px = rx + dx;
                let py = ry + dy;
                if px >= 0 && px < CAPTCHA_WIDTH as i32 && py >= 0 && py < CAPTCHA_HEIGHT as i32 {
                    blend_pixel(&mut bg, px as u32, py as u32, col);
                }
            }
        }
    }

    // 3. 绘制随机斜线
    for _ in 0..8 {
        let x0 = rng.gen_range(0..CAPTCHA_WIDTH as i32);
        let y0 = rng.gen_range(0..CAPTCHA_HEIGHT as i32);
        let x1 = rng.gen_range(0..CAPTCHA_WIDTH as i32);
        let y1 = rng.gen_range(0..CAPTCHA_HEIGHT as i32);
        let col = palette[rng.gen_range(0..palette.len())];
        draw_line(&mut bg, x0, y0, x1, y1, col);
    }

    // 4. 抠出拼图块并在背景图上绘制缺口阴影
    let mut piece = RgbaImage::from_pixel(PIECE_SIZE, PIECE_SIZE, Rgba([0, 0, 0, 0]));
    for py in 0..PIECE_SIZE {
        for px in 0..PIECE_SIZE {
            let (inside, edge) = puzzle_mask(px, py);
            if !inside {
                continue;
            }
            let bx = target_x + px;
            let by = target_y + py;
            if bx >= CAPTCHA_WIDTH || by >= CAPTCHA_HEIGHT {
                continue;
            }

            let src = *bg.get_pixel(bx, by);
            if edge {
                piece.put_pixel(px, py, Rgba([243, 237, 226, 240]));
                bg.put_pixel(bx, by, Rgba([244, 61, 63, 210]));
            } else {
                let pr = (src[0] as u16 * 125 / 100).min(255) as u8;
                let pg = (src[1] as u16 * 125 / 100).min(255) as u8;
                let pb = (src[2] as u16 * 125 / 100).min(255) as u8;
                piece.put_pixel(px, py, Rgba([pr, pg, pb, 255]));

                let dr = (src[0] as u16 * 28 / 100) as u8;
                let dg = (src[1] as u16 * 28 / 100) as u8;
                let db = (src[2] as u16 * 28 / 100) as u8;
                bg.put_pixel(bx, by, Rgba([dr, dg, db, 255]));
            }
        }
    }

    (encode_png(&bg), encode_png(&piece))
}

fn blend_pixel(img: &mut RgbaImage, x: u32, y: u32, fg: Rgba<u8>) {
    let bg = *img.get_pixel(x, y);
    let a = fg[3] as u16;
    let inv = 255 - a;
    let r = ((fg[0] as u16 * a + bg[0] as u16 * inv) / 255) as u8;
    let g = ((fg[1] as u16 * a + bg[1] as u16 * inv) / 255) as u8;
    let b = ((fg[2] as u16 * a + bg[2] as u16 * inv) / 255) as u8;
    img.put_pixel(x, y, Rgba([r, g, b, 255]));
}

fn draw_line(img: &mut RgbaImage, mut x0: i32, mut y0: i32, x1: i32, y1: i32, col: Rgba<u8>) {
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        if x0 >= 0 && x0 < CAPTCHA_WIDTH as i32 && y0 >= 0 && y0 < CAPTCHA_HEIGHT as i32 {
            blend_pixel(img, x0 as u32, y0 as u32, col);
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

fn encode_png(img: &RgbaImage) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    let encoder = image::codecs::png::PngEncoder::new(&mut out);
    let _ = encoder.write_image(
        img.as_raw(),
        img.width(),
        img.height(),
        image::ExtendedColorType::Rgba8,
    );
    out.into_inner()
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn human_trail(target_x: i32) -> (u64, Vec<TrailPoint>) {
        let steps = 10;
        let mut trail = Vec::with_capacity(steps + 1);
        for i in 0..=steps {
            let ratio = i as f64 / steps as f64;
            trail.push(TrailPoint {
                x: (target_x as f64) * ratio,
                y: if i % 2 == 0 { 1.0 } else { -1.0 },
                t: (i as u64) * 35,
            });
        }
        (350, trail)
    }

    #[test]
    fn captcha_issue_verify_and_one_time_consume() {
        let mgr = CaptchaManager::new();
        let issued = mgr.issue("127.0.0.1").unwrap();
        assert!(issued.bg_image.starts_with("data:image/png;base64,"));
        assert!(issued.piece_image.starts_with("data:image/png;base64,"));

        let target_x = {
            let st = mgr.inner.lock().unwrap();
            st.challenges.get(&issued.challenge_id).unwrap().target_x
        };

        let (duration_ms, trail) = human_trail(target_x);
        let tok = mgr
            .verify(&VerifyCaptchaInput {
                challenge_id: issued.challenge_id.clone(),
                x: target_x + 2,
                duration_ms,
                trail,
            })
            .unwrap();

        assert!(mgr.consume_token(Some(&tok)));
        // 不可重放
        assert!(!mgr.consume_token(Some(&tok)));
    }

    #[test]
    fn captcha_rejects_wrong_position_and_destroys_challenge() {
        let mgr = CaptchaManager::new();
        let issued = mgr.issue("127.0.0.1").unwrap();
        let target_x = {
            let st = mgr.inner.lock().unwrap();
            st.challenges.get(&issued.challenge_id).unwrap().target_x
        };

        let (duration_ms, trail) = human_trail(target_x + 25);
        let err = mgr.verify(&VerifyCaptchaInput {
            challenge_id: issued.challenge_id.clone(),
            x: target_x + 25,
            duration_ms,
            trail,
        });
        assert!(matches!(err, Err(CaptchaError::VerificationFailed)));

        // 同一 challenge_id 不可二次尝试
        let (duration_ms2, trail2) = human_trail(target_x);
        let err2 = mgr.verify(&VerifyCaptchaInput {
            challenge_id: issued.challenge_id,
            x: target_x,
            duration_ms: duration_ms2,
            trail: trail2,
        });
        assert!(matches!(err2, Err(CaptchaError::InvalidOrExpired)));
    }

    #[test]
    fn captcha_rejects_instant_bot_trail() {
        let mgr = CaptchaManager::new();
        let issued = mgr.issue("127.0.0.1").unwrap();
        let target_x = {
            let st = mgr.inner.lock().unwrap();
            st.challenges.get(&issued.challenge_id).unwrap().target_x
        };

        let err = mgr.verify(&VerifyCaptchaInput {
            challenge_id: issued.challenge_id,
            x: target_x,
            duration_ms: 40,
            trail: vec![
                TrailPoint { x: 0.0, y: 0.0, t: 0 },
                TrailPoint { x: target_x as f64, y: 0.0, t: 10 },
            ],
        });
        assert!(matches!(err, Err(CaptchaError::VerificationFailed)));
    }
}
