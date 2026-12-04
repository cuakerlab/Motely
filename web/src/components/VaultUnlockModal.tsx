import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { api, DecryptedVaultItem, VaultKeysResponse } from '../api/client';
import {
  calcPasswordStrength,
  createInitialVaultBundle,
  decryptVaultRecord,
  unwrapVaultKey,
} from '../crypto/vaultCrypto';
import { isNativeApp, keychainGet, keychainSet } from '../platform/bridge';

const KEYCHAIN_ACCOUNT = 'vault-master';
const VAULT_KEYCHAIN_FLAG = 'motely_vault_keychain_enrolled';

interface Props {
  open: boolean;
  vaultMeta: VaultKeysResponse | null;
  onClose: () => void;
  onUnlocked: (vk: CryptoKey, items: DecryptedVaultItem[], nextMeta: VaultKeysResponse) => void;
  onToast: (msg: string) => void;
}

export function VaultUnlockModal({ open, vaultMeta, onClose, onUnlocked, onToast }: Props) {
  const [masterPass, setMasterPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryKeyShown, setRecoveryKeyShown] = useState<string | null>(null);
  const [pendingState, setPendingState] = useState<{
    vk: CryptoKey;
    meta: VaultKeysResponse;
  } | null>(null);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const native = isNativeApp();
  const [saveKeychain, setSaveKeychain] = useState(false);
  const [hasKeychainSecret, setHasKeychainSecret] = useState(false);

  useEffect(() => {
    if (!open || !native || !vaultMeta?.initialized) {
      setHasKeychainSecret(false);
      return;
    }
    setHasKeychainSecret(localStorage.getItem(VAULT_KEYCHAIN_FLAG) === '1');
  }, [open, native, vaultMeta?.initialized]);

  if (!open) return null;

  const initialized = Boolean(vaultMeta?.initialized);
  const str = calcPasswordStrength(masterPass);

  const resetAndClose = () => {
    setMasterPass('');
    setConfirmPass('');
    setRecoveryInput('');
    setErr(null);
    setRecoveryKeyShown(null);
    setPendingState(null);
    setSavedConfirmed(false);
    setSaveKeychain(false);
    onClose();
  };

  const handleInitVault = async () => {
    setErr(null);
    if (masterPass.length < 8) {
      setErr('保险库主密语至少需要 8 位');
      return;
    }
    if (masterPass !== confirmPass) {
      setErr('两次输入的主密语不一致');
      return;
    }
    setBusy(true);
    try {
      const bundle = await createInitialVaultBundle(masterPass);
      const res = await api.vaultInit(bundle.keys);
      setPendingState({
        vk: bundle.vaultKey,
        meta: { initialized: true, keys: res.keys, item_count: 0 },
      });
      setRecoveryKeyShown(bundle.recoveryKey);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '初始化保险库失败');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (explicitPass?: string) => {
    if (!vaultMeta) return;
    setErr(null);
    const useExplicit = explicitPass !== undefined;
    const method = !useExplicit && useRecovery ? 'recovery' : 'passphrase';
    const secret = useExplicit
      ? explicitPass.trim()
      : (useRecovery ? recoveryInput : masterPass).trim();
    if (!secret) {
      setErr(useRecovery ? '请输入恢复密钥' : '请输入保险库主密语');
      return;
    }
    const wrapped = vaultMeta.keys.find((k) => k.method === method);
    if (!wrapped) {
      setErr(`未找到对应的${useRecovery ? '恢复密钥' : '主密语'}封装`);
      return;
    }
    setBusy(true);
    try {
      const vk = await unwrapVaultKey(secret, wrapped);
      if (native && !useRecovery && saveKeychain && !useExplicit) {
        try {
          await keychainSet(KEYCHAIN_ACCOUNT, secret);
          localStorage.setItem(VAULT_KEYCHAIN_FLAG, '1');
        } catch {
          /* ignore keychain write failure */
        }
      }
      const records = await api.vaultItems(false);
      const decrypted: DecryptedVaultItem[] = [];
      for (const rec of records) {
        try {
          const payload = await decryptVaultRecord(vk, rec);
          decrypted.push({
            id: rec.id,
            version: rec.version,
            updated_at: rec.updated_at,
            deleted_at: rec.deleted_at,
            payload,
          });
        } catch {
          decrypted.push({
            id: rec.id,
            version: rec.version,
            updated_at: rec.updated_at,
            deleted_at: rec.deleted_at,
            payload: { type: 'note', title: '无法解密的条目', fields: [], notes: '' },
          });
        }
      }
      setMasterPass('');
      setRecoveryInput('');
      onUnlocked(vk, decrypted, { ...vaultMeta, item_count: decrypted.length });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '解锁失败');
    } finally {
      setBusy(false);
    }
  };

  const handleKeychainUnlock = async () => {
    setErr(null);
    const saved = await keychainGet(KEYCHAIN_ACCOUNT);
    if (!saved) {
      localStorage.removeItem(VAULT_KEYCHAIN_FLAG);
      setErr('系统钥匙串中未找到已保存的保险库主密语');
      setHasKeychainSecret(false);
      return;
    }
    await handleUnlock(saved);
  };

  return (
    <div className="modal-bg" onClick={resetAndClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">
            {recoveryKeyShown
              ? '// VAULT RECOVERY KEY'
              : initialized
                ? '// ZERO-KNOWLEDGE VAULT'
                : '// INITIALIZE VAULT'}
          </div>
          <button className="icon-btn" onClick={resetAndClose}><X size={16} /></button>
        </div>

        {recoveryKeyShown && pendingState ? (
          <>
            <h3 style={{ marginTop: 6 }}>保存你的保险库恢复密钥</h3>
            <p className="modal-sub">
              这是唯一能独立解开保险库与已上锁私密笔记的恢复密钥，服务端永远不存明文。请立即抄录或安全存放。
            </p>
            <div className="rk-box mono">
              <span>{recoveryKeyShown}</span>
              <button
                className="btn-ghost"
                onClick={() => {
                  void navigator.clipboard?.writeText(recoveryKeyShown).catch(() => {});
                  setCopied(true);
                  onToast('已复制恢复密钥');
                  setTimeout(() => setCopied(false), 1800);
                }}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
            <label className="chk-row" style={{ marginTop: 12 }}>
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(e) => setSavedConfirmed(e.target.checked)}
              />
              <span>我已妥善保存这组恢复密钥</span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button
                className="btn-red"
                disabled={!savedConfirmed}
                onClick={() => {
                  const st = pendingState;
                  setRecoveryKeyShown(null);
                  setPendingState(null);
                  setSavedConfirmed(false);
                  onUnlocked(st.vk, [], st.meta);
                }}
              >
                <ShieldCheck size={14} /> 完成并解锁
              </button>
            </div>
          </>
        ) : !initialized ? (
          <>
            <h3 style={{ marginTop: 6 }}>设置保险库主密语</h3>
            <p className="modal-sub">
              主密语只在当前浏览器内通过 PBKDF2-SHA256 派生密钥并包裹 256-bit Vault Key，绝不发送到服务器。建议与登录访问口令不同。
            </p>
            <label className="modal-field">
              <span>主密语（至少 8 位）</span>
              <input
                type="password"
                value={masterPass}
                onChange={(e) => setMasterPass(e.target.value)}
                placeholder="输入高强度主密语"
                autoFocus
              />
            </label>
            <div className="str-bar-row">
              <div className="sbar">
                {[1, 2, 3, 4].map((i) => (
                  <i key={i} className={masterPass && i <= str.score ? 'on' : ''} />
                ))}
              </div>
              <span className="mono">{masterPass ? `${str.label} · ${masterPass.length} 位` : 'AES-256-GCM'}</span>
            </div>
            <label className="modal-field">
              <span>再次确认主密语</span>
              <input
                type="password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                placeholder="重复输入主密语"
                onKeyDown={(e) => { if (e.key === 'Enter') void handleInitVault(); }}
              />
            </label>
            {err && <div className="auth-err" style={{ marginTop: 10 }}>{err}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button className="btn-ghost" onClick={resetAndClose}>取消</button>
              <button className="btn-red" disabled={busy} onClick={() => void handleInitVault()}>
                <Lock size={14} /> {busy ? '派生加密中…' : '创建保险库'}
              </button>
            </div>
          </>
        ) : (
          <>
            <h3 style={{ marginTop: 6 }}>{useRecovery ? '使用恢复密钥解锁' : '解锁密码保险库'}</h3>
            <p className="modal-sub">
              解锁后 Vault Key 以不可导出状态暂存内存，5 分钟无操作自动清空。
            </p>
            {useRecovery ? (
              <label className="modal-field">
                <span>保险库恢复密钥</span>
                <input
                  value={recoveryInput}
                  onChange={(e) => setRecoveryInput(e.target.value)}
                  placeholder="RK-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                  spellCheck={false}
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleUnlock(); }}
                />
              </label>
            ) : (
              <label className="modal-field">
                <span>保险库主密语</span>
                <input
                  type="password"
                  value={masterPass}
                  onChange={(e) => setMasterPass(e.target.value)}
                  placeholder="输入保险库主密语"
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleUnlock(); }}
                />
              </label>
            )}
            {err && <div className="auth-err" style={{ marginTop: 10 }}>{err}</div>}
            {native && !useRecovery && (
              <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <label className="chk-row">
                  <input
                    type="checkbox"
                    checked={saveKeychain}
                    onChange={(e) => setSaveKeychain(e.target.checked)}
                  />
                  <span>保存主密语到系统钥匙串</span>
                </label>
                {hasKeychainSecret && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busy}
                    onClick={() => void handleKeychainUnlock()}
                  >
                    <ShieldCheck size={13} /> 钥匙串快速解锁
                  </button>
                )}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setUseRecovery((v) => !v);
                  setErr(null);
                }}
              >
                <KeyRound size={13} />
                {useRecovery ? '改用主密语解锁' : '改用恢复密钥'}
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn-ghost" onClick={resetAndClose}>取消</button>
                <button className="btn-red" disabled={busy} onClick={() => void handleUnlock()}>
                  {busy ? '解包中…' : '解锁'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
