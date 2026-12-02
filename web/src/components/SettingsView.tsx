import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Copy,
  Download,
  Key,
  Laptop,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  api,
  AuditEntry,
  CaptureTokenInfo,
  DeviceInfo,
  DoctorReport,
  PairLookupInfo,
  StepUpRequiredError,
} from '../api/client';

interface Props {
  totpEnabled: boolean;
  publicDomain?: string | null;
  onTotpChanged: (enabled: boolean) => void;
  onLoggedOut: () => void;
  onNeedStepUp: (retry: () => Promise<void>) => void;
  onToast: (msg: string) => void;
}

export function SettingsView({ totpEnabled, publicDomain, onTotpChanged, onLoggedOut, onNeedStepUp, onToast }: Props) {
  const domain = publicDomain || window.location.host;
  const rpId = domain.replace(/:\d+$/, '');
  const captureUrl =
    publicDomain && publicDomain !== window.location.host
      ? `https://${publicDomain}/api/capture`
      : `${window.location.origin}/api/capture`;
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [curDevId, setCurDevId] = useState('');
  const [recStatus, setRecStatus] = useState<{ remaining: number; total: number }>({ remaining: 0, total: 10 });
  const [captureTokens, setCaptureTokens] = useState<CaptureTokenInfo[]>([]);
  const [auditList, setAuditList] = useState<AuditEntry[]>([]);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [exporting, setExporting] = useState(false);

  const [newPass, setNewPass] = useState('');
  const [totpDraft, setTotpDraft] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');

  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairLookup, setPairLookup] = useState<PairLookupInfo | null>(null);
  const [newCapName, setNewCapName] = useState('');
  const [createdCapPlain, setCreatedCapPlain] = useState<string | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [devs, rec, caps, audits, doc] = await Promise.all([
        api.devices(),
        api.recoveryStatus(),
        api.captureTokens(),
        api.audit(),
        api.doctor(),
      ]);
      setCurDevId(devs.current_device_id);
      setDevices(devs.devices);
      setRecStatus(rec);
      setCaptureTokens(caps);
      setAuditList(audits);
      setDoctor(doc);
    } catch (e) {
      onToast(e instanceof Error ? e.message : '加载设置失败');
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runSensitive = useCallback(
    async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        if (e instanceof StepUpRequiredError) {
          onNeedStepUp(fn);
        } else {
          onToast(e instanceof Error ? e.message : '操作失败');
        }
      }
    },
    [onNeedStepUp, onToast],
  );

  const handleChangePassphrase = () =>
    runSensitive(async () => {
      await api.changePassphrase(newPass);
      setNewPass('');
      await loadAll();
      onToast('访问口令已更新');
    });

  const handleStartTotp = async () => {
    try {
      const res = await api.totpSetup();
      setTotpDraft(res);
      setTotpConfirmCode('');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '生成密钥失败');
    }
  };

  const handleConfirmTotp = async () => {
    try {
      await api.totpConfirm(totpConfirmCode);
      setTotpDraft(null);
      setTotpConfirmCode('');
      onTotpChanged(true);
      await loadAll();
      onToast('已启用 TOTP 两步验证');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '验证码无效');
    }
  };

  const handleDisableTotp = () =>
    runSensitive(async () => {
      await api.totpDisable();
      onTotpChanged(false);
      await loadAll();
      onToast('已关闭 TOTP 两步验证');
    });

  const handleLookupPair = async () => {
    try {
      const info = await api.pairLookup(pairCodeInput);
      setPairLookup(info);
    } catch (e) {
      onToast(e instanceof Error ? e.message : '配对码无效或已过期');
    }
  };

  const handleApprovePair = () =>
    runSensitive(async () => {
      if (!pairLookup) return;
      await api.pairApprove(pairLookup.code);
      setPairLookup(null);
      setPairCodeInput('');
      await loadAll();
      onToast(`已批准设备：${pairLookup.device_name}`);
    });

  const handleCreateCapture = async () => {
    if (!newCapName.trim()) return;
    try {
      const res = await api.createCaptureToken(newCapName.trim());
      setCreatedCapPlain(res.token);
      setNewCapName('');
      await loadAll();
      onToast('速记 Token 已创建（仅显示这一次）');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '创建失败');
    }
  };

  return (
    <div className="settings-pane">
      <div className="st-inner">
        <div className="st-title">SETTINGS</div>
        <p className="st-lead">
          无账号、零硬件依赖的身份与安全中心。访问口令在任意内网与设备开箱即用；可在下方开启 TOTP、管理设备或创建只写速记 Token。
        </p>

        {/* 01 登录与身份 */}
        <div className="st-sec">
          <div className="st-head"><span>// 01</span> 登录与身份</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Key size={16} /></span>
              <div className="st-main">
                <h4>修改实例访问口令 <span className="st-badge green">ARGON2ID</span></h4>
                <p>用于任意浏览器和内网 IP 登录（至少 8 位）。</p>
              </div>
              <div className="st-acts">
                <input
                  type="password"
                  className="st-input"
                  placeholder="新口令（>= 8 位）"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                />
                <button className="btn-ghost" disabled={newPass.trim().length < 8} onClick={() => void handleChangePassphrase()}>
                  更新
                </button>
              </div>
            </div>

            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>
                  TOTP 两步验证
                  <span className={`st-badge${totpEnabled ? ' green' : ''}`}>{totpEnabled ? '已启用' : '未启用'}</span>
                </h4>
                <p>基于 RFC 6238，任意验证器 App 扫描或输入密钥即可使用。</p>
              </div>
              <div className="st-acts">
                {totpEnabled ? (
                  <button className="btn-ghost danger" onClick={() => void handleDisableTotp()}>关闭 TOTP</button>
                ) : (
                  <button className="btn-ghost" onClick={() => void handleStartTotp()}>配置 TOTP</button>
                )}
              </div>

              {totpDraft && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    密钥（Base32）：<b id="totp-secret">{totpDraft.secret}</b>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--faint)', wordBreak: 'break-all', marginTop: 4 }}>
                    {totpDraft.otpauth_uri}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <input
                      className="st-input"
                      placeholder="输入 6 位动态码确认"
                      value={totpConfirmCode}
                      onChange={(e) => setTotpConfirmCode(e.target.value)}
                      maxLength={7}
                    />
                    <button className="btn-red" style={{ height: 32 }} onClick={() => void handleConfirmTotp()}>
                      确认开启
                    </button>
                    <button className="btn-ghost" onClick={() => setTotpDraft(null)}>取消</button>
                  </div>
                </div>
              )}
            </div>

            <div className="st-row">
              <span className="st-ico"><Laptop size={16} /></span>
              <div className="st-main">
                <h4>本机 Passkey 快捷登录 <span className="st-badge">HTTPS 后启用</span></h4>
                <p>当前为基础通道（零硬件口令）；将 <code>https://{rpId}</code> 接入 HTTPS 反代（如 Caddy / Cloudflare Tunnel）后，可在此以 RP ID <code>{rpId}</code> 叠加本机 Touch ID / Face ID / Windows PIN 快捷登录。</p>
              </div>
            </div>
          </div>
        </div>

        {/* 02 设备与配对 */}
        <div className="st-sec">
          <div className="st-head"><span>// 02</span> 已信任设备与配对</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><QrCode size={16} /></span>
              <div className="st-main">
                <h4>批准新设备加入</h4>
                <p>输入新设备登录页显示的 6 位配对码，核对 4 个校验图案后批准。</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder="6 位配对码"
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  maxLength={7}
                />
                <button className="btn-ghost" onClick={() => void handleLookupPair()}>查询</button>
              </div>
              {pairLookup && (
                <div className="st-subbox" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div style={{ flex: 1 }}>
                    <b>{pairLookup.device_name}</b> <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>({pairLookup.ip})</span>
                    <div style={{ fontSize: 18, marginTop: 4 }}>{pairLookup.emojis.join(' ')}</div>
                  </div>
                  <button className="btn-red" style={{ height: 32 }} onClick={() => void handleApprovePair()}>批准</button>
                </div>
              )}
            </div>

            {devices.map((d) => (
              <div key={d.id} className="st-row">
                <span className="st-ico"><Laptop size={16} /></span>
                <div className="st-main">
                  <h4>
                    {d.name}
                    {d.id === curDevId && <span className="st-badge green">当前</span>}
                  </h4>
                  <p className="mono" style={{ fontSize: 11 }}>
                    {d.kind} · 最近活跃 {new Date(d.last_seen_at).toLocaleString()}
                  </p>
                </div>
                <div className="st-acts">
                  {d.id === curDevId ? (
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        await api.logout();
                        onLoggedOut();
                      }}
                    >
                      <LogOut size={13} /> 退出登录
                    </button>
                  ) : (
                    <button
                      className="btn-ghost danger"
                      onClick={() =>
                        void runSensitive(async () => {
                          await api.revokeDevice(d.id);
                          await loadAll();
                          onToast(`已吊销设备：${d.name}`);
                        })
                      }
                    >
                      吊销
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 03 恢复码与速记 Token */}
        <div className="st-sec">
          <div className="st-head"><span>// 03</span> 恢复码与只写速记 Token</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><RefreshCw size={16} /></span>
              <div className="st-main">
                <h4>
                  一次性恢复码
                  <span className={`st-badge${recStatus.remaining <= 3 ? ' red' : ''}`}>
                    剩余 {recStatus.remaining} / {recStatus.total}
                  </span>
                </h4>
                <p>恢复登录身份；服务器终端也可执行 <code>motely auth reset</code> 重置凭证。</p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  onClick={() =>
                    void runSensitive(async () => {
                      const res = await api.regenerateRecovery();
                      setNewCodes(res.recovery_codes);
                      await loadAll();
                      onToast('已生成新的恢复码（旧码作废）');
                    })
                  }
                >
                  重新生成
                </button>
              </div>
              {newCodes && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {newCodes.map((c) => <span key={c}>{c}</span>)}
                  </div>
                </div>
              )}
            </div>

            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Terminal size={16} /></span>
              <div className="st-main">
                <h4>Append-only 速记 Token</h4>
                <p>仅允许向收件箱写入速记（<code>POST {captureUrl}</code>），完全无权读取任何笔记或附件。</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder="用途名称，如 iPhone 快捷指令"
                  value={newCapName}
                  onChange={(e) => setNewCapName(e.target.value)}
                />
                <button className="btn-ghost" onClick={() => void handleCreateCapture()}>
                  <Plus size={13} /> 生成
                </button>
              </div>
              {createdCapPlain && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    Token（只显示这一次）：<b id="created-cap-token">{createdCapPlain}</b>
                    <button
                      className="btn-ghost"
                      style={{ marginLeft: 8, height: 24 }}
                      onClick={() => {
                        void navigator.clipboard?.writeText(createdCapPlain).catch(() => {});
                        onToast('已复制速记 Token');
                      }}
                    >
                      <Copy size={11} /> 复制
                    </button>
                  </div>
                </div>
              )}
            </div>

            {captureTokens.map((t) => (
              <div key={t.id} className="st-row">
                <span className="st-ico"><Key size={15} /></span>
                <div className="st-main">
                  <h4>{t.name}</h4>
                  <p className="mono" style={{ fontSize: 11 }}>
                    创建于 {new Date(t.created_at).toLocaleString()}
                    {t.last_used_at ? ` · 最近使用 ${new Date(t.last_used_at).toLocaleString()}` : ' · 未使用'}
                  </p>
                </div>
                <div className="st-acts">
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      await api.deleteCaptureToken(t.id);
                      await loadAll();
                      onToast('已删除速记 Token');
                    }}
                  >
                    <Trash2 size={13} /> 删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 04 审计日志 */}
        <div className="st-sec">
          <div className="st-head"><span>// 04</span> 审计日志（最近 50 条）</div>
          <div className="st-card">
            {auditList.length === 0 ? (
              <div className="nl-empty">暂无审计记录</div>
            ) : (
              auditList.map((a) => (
                <div key={a.id} className="st-row" style={{ paddingBlock: 10 }}>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--faint)', width: 150, flex: 'none' }}>
                    {new Date(a.at).toLocaleString()}
                  </span>
                  <span style={{ flex: 1, color: a.ok ? 'var(--text)' : 'var(--red)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    {!a.ok && <AlertTriangle size={13} />}
                    {a.event}
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>{a.ip || '—'}</span>
                </div>
              ))
            )}
          </div>
        </div>
        {/* 05 数据自检与导出 */}
        <div className="st-sec">
          <div className="st-head"><span>// 05</span> 数据自检与离线导出</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Activity size={16} /></span>
              <div className="st-main">
                <h4>
                  存储健康自检（<code>motely doctor</code>）
                  {doctor && (
                    <span className={`st-badge ${doctor.sqlcipher_ok && doctor.integrity === 'ok' ? 'green' : 'red'}`}>
                      {doctor.sqlcipher_ok && doctor.integrity === 'ok' ? 'HEALTHY' : doctor.integrity}
                    </span>
                  )}
                </h4>
                <p>SQLCipher 数据库完整性、全文索引块与加密附件分桶实时检查。</p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  onClick={async () => {
                    const doc = await api.doctor();
                    setDoctor(doc);
                    onToast('已完成存储健康自检');
                  }}
                >
                  <RefreshCw size={13} /> 刷新自检
                </button>
              </div>
            </div>

            {doctor && (
              <div className="doc-grid">
                <div className="doc-cell">
                  <span>ACTIVE NOTES</span>
                  <b>{doctor.notes_count - doctor.locked_notes_count}</b>
                </div>
                <div className="doc-cell">
                  <span>LOCKED NOTES</span>
                  <b>{doctor.locked_notes_count}</b>
                </div>
                <div className="doc-cell">
                  <span>VAULT ITEMS</span>
                  <b>{doctor.vault_items_count}</b>
                </div>
                <div className="doc-cell">
                  <span>FTS5 BLOCKS</span>
                  <b>{doctor.fts_blocks}</b>
                </div>
                <div className="doc-cell">
                  <span>ATTACHMENTS</span>
                  <b>{doctor.attachments_count}</b>
                </div>
                <div className="doc-cell">
                  <span>REVISIONS</span>
                  <b>{doctor.revisions_count}</b>
                </div>
              </div>
            )}

            <div className="st-row">
              <span className="st-ico"><Download size={16} /></span>
              <div className="st-main">
                <h4>导出 Obsidian 兼容压缩包（.zip）</h4>
                <p>包含全部未上锁笔记的 YAML Frontmatter、Markdown 及 <code>attachments/</code> 文件；已上锁私密笔记与保险库密文默认跳过，绝不明文导出。</p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-red"
                  disabled={exporting}
                  onClick={() =>
                    void runSensitive(async () => {
                      setExporting(true);
                      try {
                        const { blob, filename } = await api.downloadExportZip();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = filename;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                        onToast(`已导出 ${filename}`);
                      } finally {
                        setExporting(false);
                      }
                    })
                  }
                >
                  <Download size={13} /> {exporting ? '打包中…' : '导出 ZIP'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
