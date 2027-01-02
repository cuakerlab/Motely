import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import { api, CaptchaChallengeInfo, CaptchaTrailPoint } from '../api/client';
import { useI18n } from '../i18n';

interface Props {
  resetKey: number;
  disabled?: boolean;
  onTokenChange: (token: string | null) => void;
  onUnsupported?: () => void;
}

type CaptchaPhase = 'loading' | 'ready' | 'dragging' | 'verifying' | 'verified' | 'failed';

function isLegacyCaptchaUnsupported(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    /unexpected token\s*['"]?</i.test(msg) ||
    /not valid json/i.test(msg) ||
    /<!doctype/i.test(msg) ||
    /\b(404|405|501)\b/.test(msg)
  );
}

export function BehaviorCaptcha({ resetKey, disabled = false, onTokenChange, onUnsupported }: Props) {
  const { t } = useI18n();
  const [challenge, setChallenge] = useState<CaptchaChallengeInfo | null>(null);
  const [phase, setPhase] = useState<CaptchaPhase>('loading');
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [sliderRatio, setSliderRatio] = useState(0); // 0..1

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startPerf: number;
    maxTrackPx: number;
    trail: CaptchaTrailPoint[];
    currentRatio: number;
  } | null>(null);
  const reloadTimerRef = useRef<number | null>(null);

  const loadChallenge = useCallback(async () => {
    if (reloadTimerRef.current) {
      window.clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = null;
    }
    dragStateRef.current = null;
    setPhase('loading');
    setErrMsg(null);
    setSliderRatio(0);
    onTokenChange(null);

    try {
      const next = await api.getCaptcha();
      setChallenge(next);
      setPhase('ready');
    } catch (e) {
      if (isLegacyCaptchaUnsupported(e) && onUnsupported) {
        onUnsupported();
        return;
      }
      const rawMsg = e instanceof Error ? e.message : '';
      setErrMsg(
        rawMsg && !/unexpected token|not valid json|<!doctype/i.test(rawMsg)
          ? rawMsg
          : t('auth.captchaLoadFailed'),
      );
      setPhase('failed');
    }
  }, [onTokenChange, onUnsupported, t]);

  useEffect(() => {
    void loadChallenge();
    return () => {
      if (reloadTimerRef.current) {
        window.clearTimeout(reloadTimerRef.current);
      }
    };
  }, [loadChallenge, resetKey]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || !challenge || (phase !== 'ready' && phase !== 'failed')) return;
    if (phase === 'failed') return;

    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return;

    const maxTrackPx = Math.max(1, track.clientWidth - thumb.clientWidth);
    e.currentTarget.setPointerCapture(e.pointerId);

    const startPerf = performance.now();
    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPerf,
      maxTrackPx,
      trail: [{ x: 0, y: 0, t: 0 }],
      currentRatio: 0,
    };
    setErrMsg(null);
    setPhase('dragging');
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId || !challenge) return;

    const rawPx = e.clientX - ds.startClientX;
    const clampedPx = Math.max(0, Math.min(ds.maxTrackPx, rawPx));
    const ratio = clampedPx / ds.maxTrackPx;
    ds.currentRatio = ratio;
    setSliderRatio(ratio);

    const maxLogicalX = challenge.width - challenge.piece_size;
    const logicalX = Number((ratio * maxLogicalX).toFixed(2));
    const relY = Number((e.clientY - ds.startClientY).toFixed(2));
    const relT = Math.max(0, Math.round(performance.now() - ds.startPerf));

    const lastPt = ds.trail[ds.trail.length - 1];
    if (
      ds.trail.length < 500 &&
      (!lastPt || Math.abs(logicalX - lastPt.x) >= 0.5 || relT - lastPt.t >= 16)
    ) {
      ds.trail.push({ x: logicalX, y: relY, t: relT });
    }
  };

  const finishDrag = async (e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId || !challenge) return;
    dragStateRef.current = null;

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }

    const maxLogicalX = challenge.width - challenge.piece_size;
    const finalX = Math.round(ds.currentRatio * maxLogicalX);
    const durationMs = Math.max(0, Math.round(performance.now() - ds.startPerf));
    const trail = [...ds.trail];
    const lastPt = trail[trail.length - 1];
    if (!lastPt || Math.abs(finalX - lastPt.x) > 0.1) {
      trail.push({
        x: finalX,
        y: Number((e.clientY - ds.startClientY).toFixed(2)),
        t: durationMs,
      });
    }

    if (finalX < 10) {
      setSliderRatio(0);
      setPhase('ready');
      return;
    }

    setPhase('verifying');
    try {
      const res = await api.verifyCaptcha(challenge.challenge_id, finalX, durationMs, trail);
      setPhase('verified');
      onTokenChange(res.captcha_token);
    } catch (err) {
      onTokenChange(null);
      setPhase('failed');
      setErrMsg(err instanceof Error ? err.message : t('auth.captchaVerifyFailed'));
      reloadTimerRef.current = window.setTimeout(() => {
        void loadChallenge();
      }, 750);
    }
  };

  const maxLogicalX = challenge ? challenge.width - challenge.piece_size : 256;
  const pieceLeftPct = challenge ? ((sliderRatio * maxLogicalX) / challenge.width) * 100 : 0;
  const pieceWidthPct = challenge ? (challenge.piece_size / challenge.width) * 100 : 14.67;
  const pieceTopPct = challenge ? (challenge.y / challenge.height) * 100 : 0;
  const pieceHeightPct = challenge ? (challenge.piece_size / challenge.height) * 100 : 32.35;

  return (
    <div className={`captcha-box is-${phase}`}>
      <div className="captcha-head">
        <span className="captcha-lbl">
          <span>{t('auth.captchaTitle')}</span>
          <span className="captcha-tag">
            {phase === 'verified' ? 'VERIFIED' : 'HUMAN CHECK'}
          </span>
        </span>
        <button
          type="button"
          className="captcha-refresh"
          onClick={() => void loadChallenge()}
          disabled={disabled || phase === 'loading' || phase === 'verifying'}
          title={t('auth.captchaRefresh')}
        >
          <RefreshCw size={12} className={phase === 'loading' ? 'spin' : undefined} />
        </button>
      </div>

      {phase !== 'verified' && (
        <div className="captcha-canvas">
          {challenge ? (
            <>
              <img
                src={challenge.bg_image}
                alt=""
                className="captcha-bg"
                draggable={false}
              />
              <img
                src={challenge.piece_image}
                alt=""
                className="captcha-piece"
                draggable={false}
                style={{
                  left: `${pieceLeftPct}%`,
                  top: `${pieceTopPct}%`,
                  width: `${pieceWidthPct}%`,
                  height: `${pieceHeightPct}%`,
                }}
              />
            </>
          ) : (
            <div className="captcha-placeholder">
              {phase === 'loading' ? (
                <Loader2 size={18} className="spin" />
              ) : (
                <span>{errMsg || t('auth.captchaLoadFailed')}</span>
              )}
            </div>
          )}
        </div>
      )}

      <div ref={trackRef} className="captcha-track">
        <div
          className="captcha-fill"
          style={{ width: phase === 'verified' ? '100%' : `${sliderRatio * 100}%` }}
        />
        <span className="captcha-track-text">
          {phase === 'verified'
            ? t('auth.captchaVerified')
            : phase === 'verifying'
              ? t('auth.captchaChecking')
              : phase === 'failed'
                ? errMsg || t('auth.captchaVerifyFailed')
                : t('auth.captchaSlideHint')}
        </span>
        <div
          ref={thumbRef}
          className="captcha-thumb"
          role="slider"
          aria-label={t('auth.captchaSlideHint')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(sliderRatio * 100)}
          style={{
            left:
              phase === 'verified'
                ? 'calc(100% - 40px)'
                : `calc(${sliderRatio} * (100% - 40px))`,
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishDrag(e)}
          onPointerCancel={(e) => void finishDrag(e)}
        >
          {phase === 'verified' ? (
            <Check size={16} />
          ) : phase === 'verifying' ? (
            <Loader2 size={15} className="spin" />
          ) : (
            <ChevronRight size={17} />
          )}
        </div>
      </div>
    </div>
  );
}
