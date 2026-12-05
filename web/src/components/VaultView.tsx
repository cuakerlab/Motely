import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  DecryptedVaultItem,
  VaultField,
  VaultItemPayload,
  VaultItemType,
  VaultKeysResponse,
} from '../api/client';
import {
  calcPasswordStrength,
  decryptVaultItem,
  decryptVaultRecord,
  encryptVaultItem,
  generatePassword,
} from '../crypto/vaultCrypto';
import { TotpLiveRow } from './TotpLiveRow';

interface Props {
  vaultMeta: VaultKeysResponse | null;
  vaultKey: CryptoKey | null;
  items: DecryptedVaultItem[];
  idleLeftSec: number;
  focusItemId: string | null;
  onOpenUnlockModal: () => void;
  onLock: () => void;
  onItemsChanged: (next: DecryptedVaultItem[]) => void;
  onCopySecret: (value: string, label: string) => void;
  onToast: (msg: string) => void;
}

const CATS: Array<[VaultItemType | 'all', string]> = [
  ['all', '全部'],
  ['login', '登录'],
  ['card', '银行卡'],
  ['wifi', 'Wi‑Fi'],
  ['key', '服务器'],
  ['apikey', 'API Key'],
  ['note', '安全笔记'],
];

const TYPE_EN: Record<VaultItemType, string> = {
  login: 'LOGIN',
  card: 'CARD',
  wifi: 'WI-FI',
  key: 'SSH / SERVER',
  apikey: 'API KEY',
  note: 'SECURE NOTE',
};

const AVATAR_COLORS = ['#0f0e15', '#b91c1c', '#1d4ed8', '#047857', '#6d28d9', '#b45309'];
function pickColor(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i++) sum += id.charCodeAt(i);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function fmtMMSS(sec: number): string {
  const s = Math.max(0, sec);
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

export function VaultView({
  vaultMeta,
  vaultKey,
  items,
  idleLeftSec,
  focusItemId,
  onOpenUnlockModal,
  onLock,
  onItemsChanged,
  onCopySecret,
  onToast,
}: Props) {
  const [cat, setCat] = useState<VaultItemType | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(focusItemId);
  const [showTrash, setShowTrash] = useState(false);
  const [trashItems, setTrashItems] = useState<DecryptedVaultItem[]>([]);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<VaultItemPayload>({
    type: 'login',
    title: '',
    sub: '',
    url: '',
    fields: [
      { k: '用户名', v: '', secret: false },
      { k: '密码', v: '', secret: true },
    ],
    totp_secret: '',
    notes: '',
  });
  const [saving, setSaving] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [revOpen, setRevOpen] = useState(false);
  const [revisions, setRevisions] = useState<
    Array<{ id: string; version: number; created_at: number; payload: VaultItemPayload }>
  >([]);

  const [genOpen, setGenOpen] = useState(false);
  const [genOpts, setGenOpts] = useState({ length: 20, digits: true, symbols: true, words: false });
  const [genValue, setGenValue] = useState(() =>
    generatePassword({ length: 20, digits: true, symbols: true, words: false }),
  );

  useEffect(() => {
    if (focusItemId) {
      setSelectedId(focusItemId);
      setShowTrash(false);
      setEditingId(null);
      setMobileDetailOpen(true);
    }
  }, [focusItemId]);

  // 切换到未解锁状态时立即清空所有局部状态中的明文草稿与历史缓存
  useEffect(() => {
    if (!vaultKey) {
      setTrashItems([]);
      setRevealedKeys({});
      setEditingId(null);
      setRevisions([]);
      setRevOpen(false);
    }
  }, [vaultKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (cat !== 'all' && it.payload.type !== cat) return false;
      if (!q) return true;
      const hay = `${it.payload.title} ${it.payload.sub || ''} ${it.payload.url || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, cat, query]);

  const activeItem = useMemo(
    () => filtered.find((it) => it.id === selectedId) || items.find((it) => it.id === selectedId) || filtered[0] || null,
    [filtered, items, selectedId],
  );

  const revealField = (fieldKey: string) => {
    setRevealedKeys((prev) => {
      const nextVal = !prev[fieldKey];
      if (nextVal) {
        window.setTimeout(() => {
          setRevealedKeys((cur) => ({ ...cur, [fieldKey]: false }));
        }, 15_000);
      }
      return { ...prev, [fieldKey]: nextVal };
    });
  };

  const handleCopy = (fieldKey: string, val: string, label: string) => {
    onCopySecret(val, label);
    setCopiedKey(fieldKey);
    window.setTimeout(() => setCopiedKey((cur) => (cur === fieldKey ? null : cur)), 1600);
  };

  const loadTrash = async () => {
    if (!vaultKey) return;
    const raw = await api.vaultItems(true);
    const dec: DecryptedVaultItem[] = [];
    for (const r of raw) {
      try {
        dec.push({
          id: r.id,
          version: r.version,
          updated_at: r.updated_at,
          deleted_at: r.deleted_at,
          payload: await decryptVaultRecord(vaultKey, r),
        });
      } catch {
        /* ignore undecryptable */
      }
    }
    setTrashItems(dec);
  };

  const startNew = () => {
    setShowTrash(false);
    setRevOpen(false);
    setEditingId('new');
    setMobileDetailOpen(true);
    setDraft({
      type: 'login',
      title: '',
      sub: '',
      url: '',
      fields: [
        { k: '账号', v: '', secret: false },
        { k: '密码', v: '', secret: true },
      ],
      totp_secret: '',
      notes: '',
    });
  };

  const startEdit = (item: DecryptedVaultItem) => {
    setRevOpen(false);
    setEditingId(item.id);
    setMobileDetailOpen(true);
    setDraft({
      type: item.payload.type,
      title: item.payload.title,
      sub: item.payload.sub || '',
      url: item.payload.url || '',
      fields: item.payload.fields.map((f) => ({ ...f })),
      totp_secret: item.payload.totp_secret || '',
      notes: item.payload.notes || '',
    });
  };

  const handleSaveDraft = async () => {
    if (!vaultKey) return;
    if (!draft.title.trim()) {
      onToast('请填写条目标题');
      return;
    }
    setSaving(true);
    try {
      const cleanedFields: VaultField[] = draft.fields
        .map((f) => ({ k: f.k.trim(), v: f.v, secret: Boolean(f.secret) }))
        .filter((f) => f.k || f.v);
      const firstAccount = cleanedFields.find((f) => !f.secret && f.v)?.v;
      const payload: VaultItemPayload = {
        type: draft.type,
        title: draft.title.trim(),
        sub: draft.sub?.trim() || firstAccount || TYPE_EN[draft.type],
        url: draft.url?.trim() || undefined,
        fields: cleanedFields,
        totp_secret: draft.totp_secret?.trim() || undefined,
        notes: draft.notes?.trim() || undefined,
      };

      if (editingId === 'new') {
        const id = crypto.randomUUID();
        const enc = await encryptVaultItem(vaultKey, id, 1, payload);
        const rec = await api.createVaultItem({ id, ...enc });
        const created: DecryptedVaultItem = {
          id: rec.id,
          version: rec.version,
          updated_at: rec.updated_at,
          deleted_at: null,
          payload,
        };
        onItemsChanged([created, ...items]);
        setSelectedId(created.id);
        setEditingId(null);
        onToast('条目已加密保存');
      } else if (editingId) {
        const cur = items.find((i) => i.id === editingId);
        if (!cur) return;
        const nextVer = cur.version + 1;
        const enc = await encryptVaultItem(vaultKey, cur.id, nextVer, payload);
        const rec = await api.updateVaultItem(cur.id, { ...enc, base_version: cur.version });
        const updated: DecryptedVaultItem = {
          id: rec.id,
          version: rec.version,
          updated_at: rec.updated_at,
          deleted_at: null,
          payload,
        };
        onItemsChanged(items.map((i) => (i.id === cur.id ? updated : i)));
        setEditingId(null);
        onToast(`已更新至 v${updated.version}`);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleLoadRevisions = async (item: DecryptedVaultItem) => {
    if (!vaultKey) return;
    if (revOpen) {
      setRevOpen(false);
      return;
    }
    const raw = await api.vaultItemRevisions(item.id);
    const out: Array<{ id: string; version: number; created_at: number; payload: VaultItemPayload }> = [];
    for (const r of raw) {
      try {
        const payload = await decryptVaultItem(vaultKey, item.id, r.version, r.ciphertext_hex, r.nonce_hex);
        out.push({ id: r.id, version: r.version, created_at: r.created_at, payload });
      } catch {
        /* ignore */
      }
    }
    setRevisions(out);
    setRevOpen(true);
  };

  if (!vaultKey) {
    const initialized = Boolean(vaultMeta?.initialized);
    const count = vaultMeta?.item_count ?? 0;
    return (
      <div className="vault-locked">
        <div className="auth-grid-bg" />
        <div className="vl-frame">
          <span className="cross tl" />
          <span className="cross br" />
          <div className="vl-icon">
            <div className="scan" />
            <Lock size={34} strokeWidth={1.5} />
          </div>
          <div className="vl-title">VAULT</div>
          <div className="vl-sub">
            {initialized
              ? `// LOCKED · ${count} ITEMS · AES-256-GCM`
              : '// NOT INITIALIZED · ZERO-KNOWLEDGE'}
          </div>
          <button className="btn-red" style={{ height: 44, padding: '0 26px', marginTop: 20 }} onClick={onOpenUnlockModal}>
            <Shield size={16} />
            {initialized ? '解锁密码保险库' : '初始化密码保险库'}
          </button>
          <div className="vl-meta mono">
            PBKDF2-SHA256 · EXTRACTABLE=FALSE · AUTO-LOCK 5 MIN
          </div>
        </div>
      </div>
    );
  }

  const secretPw = activeItem?.payload.fields.find((f) => f.secret && /密码|pass|key|secret|token/i.test(f.k))
    || activeItem?.payload.fields.find((f) => f.secret);
  const pwStrength = secretPw ? calcPasswordStrength(secretPw.v) : null;

  return (
    <div className={`vault-shell ${mobileDetailOpen ? 'mobile-detail-open' : 'mobile-detail-closed'}`}>
      <div className="vault-list-pane">
        <div className="vh">
          <div className="vh-top" data-tauri-drag-region>
            <span className="vh-title">VAULT</span>
            <span className="autolock mono" title="无操作自动锁定">
              <i className="lock-dot" />
              {fmtMMSS(idleLeftSec)}
            </span>
            <button
              className="icon-btn"
              title="强密码生成器"
              onClick={() => {
                setGenValue(generatePassword(genOpts));
                setGenOpen(true);
              }}
            >
              <RefreshCw size={15} />
            </button>
            <button
              className={`icon-btn${showTrash ? ' active' : ''}`}
              title="保险库回收站"
              onClick={() => {
                const next = !showTrash;
                setShowTrash(next);
                setEditingId(null);
                if (next) {
                  setMobileDetailOpen(true);
                  void loadTrash();
                }
              }}
            >
              <Trash2 size={15} />
            </button>
            <button className="icon-btn" title="立即锁定 ⌘⇧L" onClick={onLock}>
              <Lock size={15} />
            </button>
            <button className="icon-btn red" title="新建加密条目" onClick={startNew}>
              <Plus size={15} />
            </button>
          </div>
          <div className="vsearch">
            <Search size={14} />
            <input
              placeholder="检索条目（仅在本地内存）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="cats">
            {CATS.map(([k, lbl]) => (
              <button
                key={k}
                className={`cat${cat === k ? ' on' : ''}`}
                onClick={() => setCat(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="v-items">
          {filtered.length === 0 ? (
            <div className="nl-empty">
              {items.length === 0 ? '保险库还是空的，点击右上角 + 新建' : '没有匹配的条目'}
            </div>
          ) : (
            filtered.map((it) => (
              <div
                key={it.id}
                className={`v-item${!editingId && !showTrash && activeItem?.id === it.id ? ' on' : ''}`}
                onClick={() => {
                  setShowTrash(false);
                  setEditingId(null);
                  setRevOpen(false);
                  setSelectedId(it.id);
                  setMobileDetailOpen(true);
                }}
              >
                <span className="v-avatar" style={{ background: pickColor(it.id) }}>
                  {(it.payload.title[0] || 'V').toUpperCase()}
                </span>
                <div className="v-imeta">
                  <h4>{it.payload.title}</h4>
                  <p>{it.payload.sub || TYPE_EN[it.payload.type]}</p>
                </div>
                <span className="mono v-tag">{TYPE_EN[it.payload.type]}</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="vault-detail-pane">
        <div className="mobile-subbar">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setMobileDetailOpen(false);
              setShowTrash(false);
              setEditingId(null);
            }}
          >
            <ArrowLeft size={14} /> 返回列表
          </button>
        </div>
        {showTrash ? (
          <div className="vd-inner">
            <div className="k-label">// VAULT TRASH</div>
            <h2 style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>保险库回收站</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
              删除条目仍以密文保留，可恢复或彻底清除（连同密文历史一并销毁）。
            </p>
            <div style={{ marginTop: 18, display: 'grid', gap: 10 }}>
              {trashItems.length === 0 ? (
                <div className="nl-empty">回收站为空</div>
              ) : (
                trashItems.map((t) => (
                  <div key={t.id} className="trash-row">
                    <div style={{ flex: 1 }}>
                      <b>{t.payload.title}</b>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>
                        {TYPE_EN[t.payload.type]} · v{t.version}
                      </div>
                    </div>
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        const rec = await api.restoreVaultItem(t.id);
                        const restored: DecryptedVaultItem = {
                          id: rec.id,
                          version: rec.version,
                          updated_at: rec.updated_at,
                          deleted_at: null,
                          payload: t.payload,
                        };
                        onItemsChanged([restored, ...items]);
                        setTrashItems((prev) => prev.filter((x) => x.id !== t.id));
                        onToast('已恢复条目');
                      }}
                    >
                      <RotateCcw size={13} /> 恢复
                    </button>
                    <button
                      className="btn-ghost danger"
                      onClick={async () => {
                        await api.purgeVaultItem(t.id);
                        setTrashItems((prev) => prev.filter((x) => x.id !== t.id));
                        onToast('已彻底销毁密文');
                      }}
                    >
                      彻底销毁
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : editingId ? (
          <div className="vd-inner">
            <div className="k-label">{editingId === 'new' ? '// NEW ITEM' : '// EDIT ITEM'}</div>
            <h2 style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
              {editingId === 'new' ? '新建加密条目' : '编辑加密条目'}
            </h2>
            <div className="vf-form">
              <div className="vf-grid">
                <label className="vf-field">
                  <span>标题 *</span>
                  <input
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    placeholder="如：GitHub / 阿里云 Root"
                  />
                </label>
                <label className="vf-field">
                  <span>类型</span>
                  <select
                    value={draft.type}
                    onChange={(e) => setDraft({ ...draft, type: e.target.value as VaultItemType })}
                  >
                    {CATS.filter(([k]) => k !== 'all').map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="vf-grid">
                <label className="vf-field">
                  <span>摘要 / 用户名（列表副标题）</span>
                  <input
                    value={draft.sub || ''}
                    onChange={(e) => setDraft({ ...draft, sub: e.target.value })}
                    placeholder="如：me@example.com"
                  />
                </label>
                <label className="vf-field">
                  <span>关联网址（可选）</span>
                  <input
                    value={draft.url || ''}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                    placeholder="https://..."
                  />
                </label>
              </div>

              <div className="vf-sec-head">
                <span>自定义字段</span>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      fields: [...draft.fields, { k: '新字段', v: '', secret: false }],
                    })
                  }
                >
                  <Plus size={12} /> 添加字段
                </button>
              </div>

              <div className="vf-fields-edit">
                {draft.fields.map((f, idx) => (
                  <div key={idx} className="vf-edit-row">
                    <input
                      style={{ width: 130 }}
                      value={f.k}
                      placeholder="字段名"
                      onChange={(e) => {
                        const next = [...draft.fields];
                        next[idx] = { ...f, k: e.target.value };
                        setDraft({ ...draft, fields: next });
                      }}
                    />
                    <input
                      style={{ flex: 1 }}
                      value={f.v}
                      placeholder="字段值"
                      onChange={(e) => {
                        const next = [...draft.fields];
                        next[idx] = { ...f, v: e.target.value };
                        setDraft({ ...draft, fields: next });
                      }}
                    />
                    {f.secret && (
                      <button
                        type="button"
                        className="btn-ghost"
                        title="生成随机强密码填入"
                        onClick={() => {
                          const next = [...draft.fields];
                          next[idx] = { ...f, v: generatePassword(genOpts) };
                          setDraft({ ...draft, fields: next });
                        }}
                      >
                        <RefreshCw size={12} /> 生成
                      </button>
                    )}
                    <label className="chk-mini">
                      <input
                        type="checkbox"
                        checked={Boolean(f.secret)}
                        onChange={(e) => {
                          const next = [...draft.fields];
                          next[idx] = { ...f, secret: e.target.checked };
                          setDraft({ ...draft, fields: next });
                        }}
                      />
                      掩码
                    </label>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() =>
                        setDraft({ ...draft, fields: draft.fields.filter((_, i) => i !== idx) })
                      }
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>

              <label className="vf-field">
                <span>TOTP 种子密钥（Base32，可选）</span>
                <input
                  value={draft.totp_secret || ''}
                  onChange={(e) => setDraft({ ...draft, totp_secret: e.target.value })}
                  placeholder="JBSWY3DPEHPK3PXP"
                  spellCheck={false}
                />
              </label>

              <label className="vf-field">
                <span>安全备注（可选）</span>
                <textarea
                  rows={3}
                  value={draft.notes || ''}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  placeholder="备份说明、SSH 指纹等"
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button className="btn-ghost" onClick={() => setEditingId(null)}>取消</button>
                <button className="btn-red" disabled={saving} onClick={() => void handleSaveDraft()}>
                  {saving ? '客户端加密保存中…' : '本地加密并保存'}
                </button>
              </div>
            </div>
          </div>
        ) : !activeItem ? (
          <div className="nl-empty" style={{ marginTop: 120 }}>
            选择一个保险库条目查看详情，或点击左侧 + 新建
          </div>
        ) : (
          <div className="vd-inner">
            <div className="vd-head">
              <span className="v-avatar lg" style={{ background: pickColor(activeItem.id) }}>
                {(activeItem.payload.title[0] || 'V').toUpperCase()}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="vd-type mono">{TYPE_EN[activeItem.payload.type]}</div>
                <h2>{activeItem.payload.title}</h2>
                {activeItem.payload.url && (
                  <a className="vd-url" href={activeItem.payload.url} target="_blank" rel="noopener noreferrer">
                    {activeItem.payload.url}
                  </a>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn-ghost" onClick={() => startEdit(activeItem)}>
                  <Edit3 size={13} /> 编辑
                </button>
                <button className="btn-ghost" onClick={() => void handleLoadRevisions(activeItem)}>
                  <History size={13} /> 历史
                </button>
                <button
                  className="btn-ghost danger"
                  onClick={async () => {
                    await api.deleteVaultItem(activeItem.id);
                    const next = items.filter((i) => i.id !== activeItem.id);
                    onItemsChanged(next);
                    setSelectedId(next[0]?.id || null);
                    onToast('条目已移入保险库回收站');
                  }}
                >
                  <Trash2 size={13} /> 删除
                </button>
              </div>
            </div>

            <div className="vd-fields">
              {activeItem.payload.fields.map((f, idx) => {
                const key = `${activeItem.id}|${idx}`;
                const shown = !f.secret || Boolean(revealedKeys[key]);
                return (
                  <div key={key} className="vd-field">
                    <span className="vf-k">{f.k}</span>
                    <span className={`vf-v mono${f.secret && !shown ? ' masked' : ''}`}>
                      {shown ? f.v : '••••••••••••••••'}
                    </span>
                    <div className="vf-acts">
                      {f.secret && (
                        <button className="icon-btn" title="显示 / 隐藏（15秒后自动隐藏）" onClick={() => revealField(key)}>
                          {shown ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      )}
                      <button
                        className="icon-btn"
                        title="复制（30秒后自动清空剪贴板）"
                        onClick={() => handleCopy(key, f.v, f.k)}
                      >
                        {copiedKey === key ? <Check size={14} color="var(--green)" /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                );
              })}

              {activeItem.payload.totp_secret && (
                <TotpLiveRow
                  secret={activeItem.payload.totp_secret}
                  onCopy={(code) => handleCopy(`${activeItem.id}|totp`, code, 'TOTP 验证码')}
                />
              )}
            </div>

            {pwStrength && secretPw && (
              <div className="vd-sec">
                <h5>// 密码健康</h5>
                <div className="str-bar-row">
                  <div className="sbar">
                    {[1, 2, 3, 4].map((i) => (
                      <i key={i} className={i <= pwStrength.score ? 'on' : ''} />
                    ))}
                  </div>
                  <span className="mono">{pwStrength.label} · {secretPw.v.length} 位</span>
                </div>
              </div>
            )}

            {activeItem.payload.notes && (
              <div className="vd-sec">
                <h5>// 安全备注</h5>
                <div className="vd-notes">{activeItem.payload.notes}</div>
              </div>
            )}

            <div className="vd-sec">
              <h5>// 笔记加密引用（正文永不存明文）</h5>
              <div className="vd-ref-bar">
                <code className="mono">```secret:{activeItem.id}```</code>
                <button
                  className="btn-ghost"
                  onClick={() => {
                    const snippet = `\`\`\`secret:${activeItem.id}\n\`\`\``;
                    void navigator.clipboard?.writeText(snippet).catch(() => {});
                    onToast('已复制 secret 引用块，可直接粘贴进笔记');
                  }}
                >
                  <KeyRound size={12} /> 复制引用代码
                </button>
              </div>
            </div>

            {revOpen && (
              <div className="vd-sec">
                <h5>// 历史密文版本（最多保留 5 次）</h5>
                {revisions.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>暂无历史修改记录</div>
                ) : (
                  <div style={{ display: 'grid', gap: 8 }}>
                    {revisions.map((r) => (
                      <div key={r.id} className="rev-row">
                        <span className="mono">v{r.version}</span>
                        <span style={{ flex: 1 }}>{r.payload.title}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>
                          {new Date(r.created_at).toLocaleString()}
                        </span>
                        <button
                          className="btn-ghost"
                          onClick={() => {
                            setEditingId(activeItem.id);
                            setDraft({ ...r.payload });
                            setRevOpen(false);
                            onToast(`已加载 v${r.version} 到编辑器，请确认保存`);
                          }}
                        >
                          载入恢复
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="vd-foot mono">
              <span>UPDATED {new Date(activeItem.updated_at).toLocaleString()}</span>
              <span>VERSION v{activeItem.version}</span>
              <span>CLIENT DECRYPTED · AES-256-GCM</span>
            </div>
          </div>
        )}
      </div>

      {genOpen && (
        <div className="modal-bg" onClick={() => setGenOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// PASSWORD GENERATOR</div>
              <button className="icon-btn" onClick={() => setGenOpen(false)}><X size={16} /></button>
            </div>
            <h3 style={{ marginTop: 6 }}>生成强密码</h3>
            <p className="modal-sub">使用浏览器 crypto.getRandomValues 在本地生成。</p>
            <div className="gen-out mono">{genValue}</div>
            <div className="gen-row">
              <span>长度 <b>{genOpts.length}</b></span>
              <input
                type="range"
                min={8}
                max={48}
                value={genOpts.length}
                onChange={(e) => {
                  const next = { ...genOpts, length: Number(e.target.value) };
                  setGenOpts(next);
                  setGenValue(generatePassword(next));
                }}
              />
            </div>
            <label className="gen-row">
              <span>包含数字</span>
              <input
                type="checkbox"
                checked={genOpts.digits}
                onChange={(e) => {
                  const next = { ...genOpts, digits: e.target.checked };
                  setGenOpts(next);
                  setGenValue(generatePassword(next));
                }}
              />
            </label>
            <label className="gen-row">
              <span>包含符号</span>
              <input
                type="checkbox"
                checked={genOpts.symbols}
                onChange={(e) => {
                  const next = { ...genOpts, symbols: e.target.checked };
                  setGenOpts(next);
                  setGenValue(generatePassword(next));
                }}
              />
            </label>
            <label className="gen-row">
              <span>易记单词模式</span>
              <input
                type="checkbox"
                checked={genOpts.words}
                onChange={(e) => {
                  const next = { ...genOpts, words: e.target.checked };
                  setGenOpts(next);
                  setGenValue(generatePassword(next));
                }}
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button className="btn-ghost" onClick={() => setGenValue(generatePassword(genOpts))}>
                <RefreshCw size={13} /> 重新生成
              </button>
              <button
                className="btn-red"
                onClick={() => onCopySecret(genValue, '生成的密码')}
              >
                <Copy size={13} /> 复制（30s 清空）
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
