import { useState } from 'react';
import { X } from 'lucide-react';
import {
  api,
  StepUpRequiredError,
  VaultKeysResponse,
  VaultWrappedKey,
} from '../api/client';
import { calcPasswordStrength, rewrapVaultPassphrase } from '../crypto/vaultCrypto';
import { isNativeApp, keychainSet } from '../platform/bridge';
import { useI18n } from '../i18n';

const KEYCHAIN_ACCOUNT = 'vault-master';
const VAULT_KEYCHAIN_FLAG = 'motely_vault_keychain_enrolled';

interface Props {
  open: boolean;
  vaultMeta: VaultKeysResponse | null;
  onClose: () => void;
  onKeysUpdated: (nextKeys: VaultWrappedKey[]) => void;
  onNeedStepUp: (retry: () => Promise<void>) => void;
  onToast: (msg: string) => void;
}

export function VaultChangePassModal({
  open,
  vaultMeta,
  onClose,
  onKeysUpdated,
  onNeedStepUp,
  onToast,
}: Props) {
  const { t } = useI18n();
  const [verifyMethod, setVerifyMethod] = useState<'passphrase' | 'recovery'>('passphrase');
  const [currentSecret, setCurrentSecret] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!open || !vaultMeta?.initialized) return null;

  const str = calcPasswordStrength(newPass);

  const resetAndClose = () => {
    setVerifyMethod('passphrase');
    setCurrentSecret('');
    setNewPass('');
    setConfirmPass('');
    setErr(null);
    onClose();
  };

  const handleSubmit = async () => {
    setErr(null);
    const secret = currentSecret.trim();
    if (!secret) {
      setErr(
        verifyMethod === 'recovery' ? t('vunlock.enterRecovery') : t('vchange.enterCurrentPass'),
      );
      return;
    }
    if (newPass.length < 8) {
      setErr(t('vunlock.passMinLen'));
      return;
    }
    if (newPass !== confirmPass) {
      setErr(t('vunlock.passMismatch'));
      return;
    }

    setBusy(true);
    try {
      const nextKeys = await rewrapVaultPassphrase(
        secret,
        verifyMethod,
        vaultMeta.keys,
        newPass,
      );

      const submitUpdate = async (isRetry = false) => {
        if (isRetry) {
          setBusy(true);
          setErr(null);
        }
        try {
          const res = await api.vaultUpdateKeys(nextKeys);
          if (isNativeApp() && localStorage.getItem(VAULT_KEYCHAIN_FLAG) === '1') {
            try {
              await keychainSet(KEYCHAIN_ACCOUNT, newPass);
            } catch {
              /* ignore keychain write failure */
            }
          }
          onKeysUpdated(res.keys);
          onToast(t('vchange.successToast'));
          resetAndClose();
        } catch (errAfterStepUp) {
          if (isRetry) {
            setErr(errAfterStepUp instanceof Error ? errAfterStepUp.message : t('vchange.failed'));
            return;
          }
          throw errAfterStepUp;
        } finally {
          if (isRetry) {
            setBusy(false);
          }
        }
      };

      try {
        await submitUpdate(false);
      } catch (e) {
        if (e instanceof StepUpRequiredError) {
          onNeedStepUp(() => submitUpdate(true));
          return;
        }
        throw e;
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('vchange.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={resetAndClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">// VAULT KEY ROTATION</div>
          <button className="icon-btn" onClick={resetAndClose}>
            <X size={16} />
          </button>
        </div>

        <h3 style={{ marginTop: 6 }}>{t('vchange.title')}</h3>
        <p className="modal-sub">{t('vchange.desc')}</p>

        <label className="modal-field">
          <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>
              {verifyMethod === 'recovery'
                ? t('vunlock.recoveryLabel')
                : t('vchange.currentPassLabel')}
            </span>
            <button
              type="button"
              onClick={() => {
                setErr(null);
                setCurrentSecret('');
                setVerifyMethod((m) => (m === 'passphrase' ? 'recovery' : 'passphrase'));
              }}
              style={{ color: 'var(--red)', fontSize: 11.5 }}
            >
              {verifyMethod === 'recovery'
                ? t('vchange.useCurrentPass')
                : t('vchange.useRecoveryKey')}
            </button>
          </span>
          <input
            type={verifyMethod === 'recovery' ? 'text' : 'password'}
            value={currentSecret}
            onChange={(e) => setCurrentSecret(e.target.value)}
            placeholder={
              verifyMethod === 'recovery'
                ? 'RK-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX'
                : t('vchange.currentPassPlaceholder')
            }
            spellCheck={false}
            autoFocus
          />
        </label>

        <label className="modal-field">
          <span>{t('vchange.newPassLabel')}</span>
          <input
            type="password"
            value={newPass}
            onChange={(e) => setNewPass(e.target.value)}
            placeholder={t('vunlock.masterPlaceholder')}
          />
        </label>
        <div className="str-bar-row">
          <div className="sbar">
            {[1, 2, 3, 4].map((i) => (
              <i key={i} className={newPass && i <= str.score ? 'on' : ''} />
            ))}
          </div>
          <span className="mono">
            {newPass
              ? t('vunlock.strengthMeta', { label: str.label, len: newPass.length })
              : 'AES-256-GCM'}
          </span>
        </div>

        <label className="modal-field">
          <span>{t('vchange.confirmNewPassLabel')}</span>
          <input
            type="password"
            value={confirmPass}
            onChange={(e) => setConfirmPass(e.target.value)}
            placeholder={t('vunlock.confirmPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSubmit();
            }}
          />
        </label>

        {err && (
          <div className="auth-err" style={{ marginTop: 10 }}>
            {err}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button className="btn-ghost" onClick={resetAndClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button
            className="btn-red"
            disabled={busy || !currentSecret.trim() || !newPass || !confirmPass}
            onClick={() => void handleSubmit()}
          >
            {busy ? t('vchange.updating') : t('vchange.submitBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}
