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
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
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
      setErr(t('vunlock.passMinLen'));
      return;
    }
    if (masterPass !== confirmPass) {
      setErr(t('vunlock.passMismatch'));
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
      setErr(e instanceof Error ? e.message : t('vunlock.initFailed'));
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
      setErr(useRecovery ? t('vunlock.enterRecovery') : t('vunlock.enterMasterPass'));
      return;
    }
    const wrapped = vaultMeta.keys.find((k) => k.method === method);
    if (!wrapped) {
      setErr(t(useRecovery ? 'vunlock.missingEnvelopeRecovery' : 'vunlock.missingEnvelopePass'));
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
            payload: { type: 'note', title: t('vunlock.undecryptableItem'), fields: [], notes: '' },
          });
        }
      }
      setMasterPass('');
      setRecoveryInput('');
      onUnlocked(vk, decrypted, { ...vaultMeta, item_count: decrypted.length });
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('vunlock.unlockFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleKeychainUnlock = async () => {
    setErr(null);
    const saved = await keychainGet(KEYCHAIN_ACCOUNT);
    if (!saved) {
      localStorage.removeItem(VAULT_KEYCHAIN_FLAG);
      setErr(t('vunlock.keychainMissing'));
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
            <h3 style={{ marginTop: 6 }}>{t('vunlock.saveRecoveryTitle')}</h3>
            <p className="modal-sub">
              {t('vunlock.saveRecoveryDesc')}
            </p>
            <div className="rk-box mono">
              <span>{recoveryKeyShown}</span>
              <button
                className="btn-ghost"
                onClick={() => {
                  void navigator.clipboard?.writeText(recoveryKeyShown).catch(() => {});
                  setCopied(true);
                  onToast(t('vunlock.copiedRecoveryToast'));
                  setTimeout(() => setCopied(false), 1800);
                }}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? t('vunlock.copiedBtn') : t('vunlock.copyBtn')}
              </button>
            </div>
            <label className="chk-row" style={{ marginTop: 12 }}>
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(e) => setSavedConfirmed(e.target.checked)}
              />
              <span>{t('vunlock.savedRecoveryCheck')}</span>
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
                <ShieldCheck size={14} /> {t('vunlock.finishAndUnlock')}
              </button>
            </div>
          </>
        ) : !initialized ? (
          <>
            <h3 style={{ marginTop: 6 }}>{t('vunlock.setMasterTitle')}</h3>
            <p className="modal-sub">
              {t('vunlock.setMasterDesc')}
            </p>
            <label className="modal-field">
              <span>{t('vunlock.masterLabel')}</span>
              <input
                type="password"
                value={masterPass}
                onChange={(e) => setMasterPass(e.target.value)}
                placeholder={t('vunlock.masterPlaceholder')}
                autoFocus
              />
            </label>
            <div className="str-bar-row">
              <div className="sbar">
                {[1, 2, 3, 4].map((i) => (
                  <i key={i} className={masterPass && i <= str.score ? 'on' : ''} />
                ))}
              </div>
              <span className="mono">{masterPass ? t('vunlock.strengthMeta', { label: str.label, len: masterPass.length }) : 'AES-256-GCM'}</span>
            </div>
            <label className="modal-field">
              <span>{t('vunlock.confirmLabel')}</span>
              <input
                type="password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                placeholder={t('vunlock.confirmPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleInitVault(); }}
              />
            </label>
            {err && <div className="auth-err" style={{ marginTop: 10 }}>{err}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button className="btn-ghost" onClick={resetAndClose}>{t('vunlock.cancel')}</button>
              <button className="btn-red" disabled={busy} onClick={() => void handleInitVault()}>
                <Lock size={14} /> {busy ? t('vunlock.deriving') : t('vunlock.createVault')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h3 style={{ marginTop: 6 }}>{useRecovery ? t('vunlock.unlockWithRecoveryTitle') : t('vunlock.unlockTitle')}</h3>
            <p className="modal-sub">
              {t('vunlock.unlockDesc')}
            </p>
            {useRecovery ? (
              <label className="modal-field">
                <span>{t('vunlock.recoveryLabel')}</span>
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
                <span>{t('vunlock.masterFieldLabel')}</span>
                <input
                  type="password"
                  value={masterPass}
                  onChange={(e) => setMasterPass(e.target.value)}
                  placeholder={t('vunlock.masterFieldPlaceholder')}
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
                  <span>{t('vunlock.saveKeychain')}</span>
                </label>
                {hasKeychainSecret && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busy}
                    onClick={() => void handleKeychainUnlock()}
                  >
                    <ShieldCheck size={13} /> {t('vunlock.keychainQuickUnlock')}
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
                {useRecovery ? t('vunlock.switchToPass') : t('vunlock.switchToRecovery')}
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn-ghost" onClick={resetAndClose}>{t('vunlock.cancel')}</button>
                <button className="btn-red" disabled={busy} onClick={() => void handleUnlock()}>
                  {busy ? t('vunlock.unwrapping') : t('vunlock.unlock')}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
