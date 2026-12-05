import { useState } from 'react';
import { ArrowRight, Globe, Loader2, Server, WifiOff } from 'lucide-react';
import { probeServer, setServerUrl } from '../platform/bridge';
import { BrandLogo } from './BrandLogo';

interface Props {
  initialUrl?: string | null;
  hasOfflineCache?: boolean;
  canCancel?: boolean;
  onConnected: (serverUrl: string) => void;
  onOfflineEnter?: () => void;
  onCancel?: () => void;
}

export function ServerConnectView({
  initialUrl,
  hasOfflineCache,
  canCancel,
  onConnected,
  onOfflineEnter,
  onCancel,
}: Props) {
  const [urlInput, setUrlInput] = useState(initialUrl || 'http://127.0.0.1:8080');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleConnect = async () => {
    setErr(null);
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErr('请输入你的 Motely 服务器地址');
      return;
    }
    setBusy(true);
    try {
      const probe = await probeServer(trimmed);
      const saved = await setServerUrl(probe.normalized_url);
      onConnected(saved);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '连接服务器失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-grid-bg" />
      <div className="auth-top" data-tauri-drag-region>
        <div className="brand">
          <BrandLogo />
          <span className="brand-word">MOTELY</span>
          <span className="brand-cn">私笺</span>
        </div>
        <span className="server-pill">
          <i className="d" />
          NATIVE CLIENT · SERVER SETUP
        </span>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        <div className="k-label">// CONNECT PRIVATE SANCTUARY</div>
        <h1>连接你的私笺领地</h1>
        <p className="auth-sub">
          Motely 私笺是专为你一人定制的私有加密笔记。请输入你的专属内网穿透域名或私有局域网入口地址。
        </p>

        <label className="auth-field">
          <span className="auth-field-lbl">
            <span>服务器地址</span>
            <span>HTTP / HTTPS</span>
          </span>
          <input
            className="auth-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://notes.example.com 或 http://127.0.0.1:8080"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleConnect();
            }}
          />
        </label>

        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-ghost dark"
            onClick={() => setUrlInput('http://127.0.0.1:8080')}
          >
            <Server size={12} /> 本机调试 127.0.0.1:8080
          </button>
          <button
            type="button"
            className="btn-ghost dark"
            onClick={() => setUrlInput('https://')}
          >
            <Globe size={12} /> 自定义 HTTPS 域名
          </button>
        </div>

        {err && <div className="auth-err">{err}</div>}

        <button
          className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
          disabled={busy || !urlInput.trim()}
          onClick={() => void handleConnect()}
        >
          {busy ? <Loader2 size={16} className="spin" /> : null}
          {busy ? '正在检测服务器…' : '测试并连接'}
          {!busy ? <ArrowRight size={16} /> : null}
        </button>

        <div className="auth-links">
          {hasOfflineCache && onOfflineEnter && (
            <button type="button" onClick={onOfflineEnter}>
              <WifiOff size={13} /> 暂不联网，进入本地缓存
            </button>
          )}
          {canCancel && onCancel && (
            <button type="button" onClick={onCancel}>
              ← 返回
            </button>
          )}
        </div>
      </div>

      <div className="auth-foot">
        <span>MOTELY · 私笺 · CuakerLab（歘客实验室）出品</span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
