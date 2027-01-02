import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Key,
  Laptop,
  Loader2,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Share2,
  Shield,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  api,
  AuditEntry,
  BackupFileInfo,
  BlobIntegrityReport,
  CaptureTokenInfo,
  DeviceInfo,
  DoctorReport,
  FamilyOverview,
  McpNoteGrantInfo,
  McpTokenInfo,
  NoteShareInfo,
  PairLookupInfo,
  PublicUserInfo,
  RestoreSummary,
  StepUpRequiredError,
} from '../api/client';
import {
  CloseBehavior,
  isLocalOfflineMode,
  isNativeApp,
  PlatformInfo,
  saveFile,
  SessionPersistence,
  UpdateCheckResult,
  UpdateSettings,
  UpdateSettingsPatch,
  UpdateSource,
} from '../platform/bridge';
import { localApi } from '../offline/localStore';
import { SYNC_INTERVAL_OPTIONS } from '../offline/syncSettings';
import {
  buildCreateNotePrompt,
  buildMcpConfigJson,
  buildMcpEndpointUrl,
  copyTextSafely,
  resolvePublicBaseUrl,
  resolvePublicUrl,
} from '../utils/mcpPrompt';
import { buildPublicShareUrl } from '../utils/shareUtils';
import { LocalePreference, useI18n } from '../i18n';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function backupKindLabel(
  kind: string,
  t: ReturnType<typeof useI18n>['t'],
): { text: string; tone?: 'green' | 'red' } {
  switch (kind) {
    case 'mbk2':
      return { text: t('settings.bakKind.mbk2'), tone: 'green' };
    case 'mbk1':
      return { text: t('settings.bakKind.mbk1') };
    case 'age':
      return { text: t('settings.bakKind.age') };
    case 'db':
      return { text: t('settings.bakKind.db') };
    default:
      return { text: kind.toUpperCase() };
  }
}

interface Props {
  totpEnabled: boolean;
  familyEnabled?: boolean;
  familyName?: string | null;
  currentUser?: PublicUserInfo | null;
  publicDomain?: string | null;
  serverUrl?: string | null;
  platformInfo?: PlatformInfo | null;
  closeBehavior?: CloseBehavior;
  onCloseBehaviorChange?: (next: CloseBehavior) => void | Promise<void>;
  sessionPersistence?: SessionPersistence;
  onSessionPersistenceChange?: (next: SessionPersistence) => void | Promise<void>;
  updateSettings?: UpdateSettings | null;
  updateInfo?: UpdateCheckResult | null;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void | Promise<void>;
  onOpenUpdateModal?: () => void;
  onUpdateSettingsChange?: (patch: UpdateSettingsPatch) => void | Promise<void>;
  onSwitchServer?: () => void;
  onDisconnectServer?: () => void | Promise<void>;
  online?: boolean;
  syncIntervalSecs?: number;
  onSyncIntervalChange?: (secs: number) => void;
  onManualSync?: () => void | Promise<void>;
  syncing?: boolean;
  lastSyncedAt?: number;
  onOpenPrivacy?: () => void;
  onFamilyChanged?: () => void | Promise<void>;
  onTotpChanged: (enabled: boolean) => void;
  onLoggedOut: () => void;
  onNeedStepUp: (retry: () => Promise<void>) => void;
  onToast: (msg: string) => void;
}

const AVATAR_COLORS = ['#c43b2a', '#2d7a4f', '#2563eb', '#9333ea', '#d97706', '#0d9488'];

export function SettingsView({
  totpEnabled,
  familyEnabled = false,
  familyName,
  currentUser,
  publicDomain,
  serverUrl,
  platformInfo,
  closeBehavior = 'ask',
  onCloseBehaviorChange,
  sessionPersistence = 'encrypted_disk',
  onSessionPersistenceChange,
  updateSettings,
  updateInfo,
  checkingUpdate = false,
  onCheckUpdate,
  onOpenUpdateModal,
  onUpdateSettingsChange,
  onSwitchServer,
  onDisconnectServer,
  online = true,
  syncIntervalSecs = 300,
  onSyncIntervalChange,
  onManualSync,
  syncing = false,
  lastSyncedAt = 0,
  onOpenPrivacy,
  onFamilyChanged,
  onTotpChanged,
  onLoggedOut,
  onNeedStepUp,
  onToast,
}: Props) {
  const { preference, setPreference, t, formatDateTime, locale } = useI18n();
  const native = isNativeApp();
  const localMode = isLocalOfflineMode();
  const serverAvailable = !localMode && online;
  const isZh = locale === 'zh-CN';
  const isOwner = !currentUser || currentUser.role === 'owner';
  const parsedServerHost = (() => {
    if (!serverUrl) return null;
    try {
      return new URL(serverUrl).host;
    } catch {
      return null;
    }
  })();
  const domain = parsedServerHost || publicDomain || window.location.host;
  const rpId = domain.replace(/:\d+$/, '');
  const captureUrl = serverUrl
    ? `${serverUrl.replace(/\/+$/, '')}/api/capture`
    : publicDomain && publicDomain !== window.location.host
      ? `https://${publicDomain}/api/capture`
      : `${window.location.origin}/api/capture`;
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [curDevId, setCurDevId] = useState('');
  const [recStatus, setRecStatus] = useState<{ remaining: number; total: number }>({ remaining: 0, total: 10 });
  const [captureTokens, setCaptureTokens] = useState<CaptureTokenInfo[]>([]);
  const [auditList, setAuditList] = useState<AuditEntry[]>([]);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [blobVerifyReport, setBlobVerifyReport] = useState<BlobIntegrityReport | null>(null);
  const [verifyingBlobs, setVerifyingBlobs] = useState(false);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [exporting, setExporting] = useState(false);

  const [bakPass, setBakPass] = useState('');
  const [bakPass2, setBakPass2] = useState('');
  const [bakIncludeAtt, setBakIncludeAtt] = useState(true);
  const [creatingBak, setCreatingBak] = useState(false);

  const [restoreTarget, setRestoreTarget] = useState<BackupFileInfo | null>(null);
  const [restorePass, setRestorePass] = useState('');
  const [restoreStorageKey, setRestoreStorageKey] = useState('');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [showRestoreCrossKey, setShowRestoreCrossKey] = useState(false);
  const [restoringServer, setRestoringServer] = useState(false);

  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPass, setUploadPass] = useState('');
  const [uploadStorageKey, setUploadStorageKey] = useState('');
  const [uploadConfirm, setUploadConfirm] = useState('');
  const [showUploadCrossKey, setShowUploadCrossKey] = useState(false);
  const [restoringUpload, setRestoringUpload] = useState(false);
  const [lastRestore, setLastRestore] = useState<RestoreSummary | null>(null);

  const [newPass, setNewPass] = useState('');
  const [totpDraft, setTotpDraft] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');

  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairLookup, setPairLookup] = useState<PairLookupInfo | null>(null);
  const [newCapName, setNewCapName] = useState('');
  const [createdCapPlain, setCreatedCapPlain] = useState<string | null>(null);
  const [mcpTokens, setMcpTokens] = useState<McpTokenInfo[]>([]);
  const [mcpGrants, setMcpGrants] = useState<McpNoteGrantInfo[]>([]);
  const [shares, setShares] = useState<NoteShareInfo[]>([]);
  const [newMcpName, setNewMcpName] = useState('');
  const [createdMcpPlain, setCreatedMcpPlain] = useState<string | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [customUpdateUrl, setCustomUpdateUrl] = useState(updateSettings?.custom_url ?? '');

  // 家庭协作空间状态
  const [familyOverview, setFamilyOverview] = useState<FamilyOverview | null>(null);
  const [profileDisplayName, setProfileDisplayName] = useState(currentUser?.display_name ?? '');
  const [profileColor, setProfileColor] = useState(currentUser?.avatar_color ?? '#c43b2a');
  const [savingProfile, setSavingProfile] = useState(false);
  const [familyNameInput, setFamilyNameInput] = useState(familyName ?? '');
  const [savingFamilyConfig, setSavingFamilyConfig] = useState(false);
  const [inviteHint, setInviteHint] = useState('');
  const [inviteTtlHours, setInviteTtlHours] = useState(72);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [resetTargetUserId, setResetTargetUserId] = useState<string | null>(null);
  const [resetPassInput, setResetPassInput] = useState('');
  const [resettingPass, setResettingPass] = useState(false);

  useEffect(() => {
    setCustomUpdateUrl(updateSettings?.custom_url ?? '');
  }, [updateSettings?.custom_url]);

  const publicBaseUrl = resolvePublicBaseUrl(serverUrl, publicDomain);
  const mcpEndpointUrl = buildMcpEndpointUrl(publicBaseUrl);

  const loadAll = useCallback(async () => {
    if (!serverAvailable) {
      try {
        const doc = await api.doctor();
        setDoctor(doc);
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      const [devs, rec, caps, mcps, grants, activeShares, audits, doc, baks, fam] = await Promise.all([
        api.devices(),
        api.recoveryStatus(),
        api.captureTokens(),
        api.mcpTokens().catch(() => [] as McpTokenInfo[]),
        api.mcpGrants().catch(() => [] as McpNoteGrantInfo[]),
        api.listShares().catch(() => [] as NoteShareInfo[]),
        api.audit(),
        isOwner ? api.doctor() : Promise.resolve(null),
        isOwner ? api.listBackups() : Promise.resolve([] as BackupFileInfo[]),
        api.familyOverview().catch(() => null),
      ]);
      setCurDevId(devs.current_device_id);
      setDevices(devs.devices);
      setRecStatus(rec);
      setCaptureTokens(caps);
      setMcpTokens(mcps);
      setMcpGrants(grants);
      setShares(activeShares);
      setAuditList(audits);
      setDoctor(doc);
      setBackups(baks);
      setFamilyOverview(fam);
      if (fam?.me) {
        setProfileDisplayName(fam.me.display_name);
        setProfileColor(fam.me.avatar_color || '#c43b2a');
      } else if (currentUser) {
        setProfileDisplayName(currentUser.display_name);
        setProfileColor(currentUser.avatar_color || '#c43b2a');
      }
      if (fam?.config?.family_name) {
        setFamilyNameInput(fam.config.family_name);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.loadFailed'));
    }
  }, [serverAvailable, onToast, isOwner, currentUser, t]);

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
          onToast(e instanceof Error ? e.message : t('settings.actionFailed'));
        }
      }
    },
    [onNeedStepUp, onToast, t],
  );

  const handleChangePassphrase = () =>
    runSensitive(async () => {
      await api.changePassphrase(newPass);
      setNewPass('');
      await loadAll();
      onToast(t('settings.passUpdated'));
    });

  const handleStartTotp = async () => {
    try {
      const res = await api.totpSetup();
      setTotpDraft(res);
      setTotpConfirmCode('');
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.totpSetupFailed'));
    }
  };

  const handleConfirmTotp = async () => {
    try {
      await api.totpConfirm(totpConfirmCode);
      setTotpDraft(null);
      setTotpConfirmCode('');
      onTotpChanged(true);
      await loadAll();
      onToast(t('settings.totpEnabledToast'));
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.totpInvalidCode'));
    }
  };

  const handleDisableTotp = () =>
    runSensitive(async () => {
      await api.totpDisable();
      onTotpChanged(false);
      await loadAll();
      onToast(t('settings.totpDisabledToast'));
    });

  const handleLookupPair = async () => {
    try {
      const info = await api.pairLookup(pairCodeInput);
      setPairLookup(info);
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.pairInvalid'));
    }
  };

  const handleApprovePair = () =>
    runSensitive(async () => {
      if (!pairLookup) return;
      await api.pairApprove(pairLookup.code);
      setPairLookup(null);
      setPairCodeInput('');
      await loadAll();
      onToast(t('settings.pairApproved', { name: pairLookup.device_name }));
    });

  const handleCreateCapture = () => {
    const clean = newCapName.trim();
    if (!clean) return;
    return runSensitive(async () => {
      const res = await api.createCaptureToken(clean);
      setCreatedCapPlain(res.token);
      setNewCapName('');
      await loadAll();
      onToast(t('settings.capCreated'));
    });
  };

  const handleCreateMcp = () => {
    const clean = newMcpName.trim() || 'AI MCP Client';
    return runSensitive(async () => {
      const res = await api.createMcpToken(clean);
      setCreatedMcpPlain(res.token);
      setNewMcpName('');
      await loadAll();
      onToast(t('settings.mcpCreated'));
    });
  };

  const famActive = Boolean(familyOverview?.config.enabled ?? familyEnabled);
  const effectiveMe = familyOverview?.me ?? currentUser ?? null;

  const handleSaveProfile = async () => {
    const name = profileDisplayName.trim();
    if (!name) return onToast(t('settings.profileEmpty'));
    setSavingProfile(true);
    try {
      await api.updateMyProfile({ display_name: name, avatar_color: profileColor });
      await loadAll();
      await onFamilyChanged?.();
      onToast(t('settings.profileUpdated'));
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.profileUpdateFailed'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleToggleFamilyEnabled = (nextEnabled: boolean) =>
    runSensitive(async () => {
      setSavingFamilyConfig(true);
      try {
        await api.updateFamilyConfig({
          enabled: nextEnabled,
          family_name: familyNameInput.trim() || t('settings.defaultFamilyName'),
        });
        await loadAll();
        await onFamilyChanged?.();
        onToast(nextEnabled ? t('settings.familyEnabledToast') : t('settings.familyDisabledToast'));
      } finally {
        setSavingFamilyConfig(false);
      }
    });

  const handleSaveFamilyName = () =>
    runSensitive(async () => {
      const name = familyNameInput.trim();
      if (!name) return onToast(t('settings.familyNameEmpty'));
      setSavingFamilyConfig(true);
      try {
        await api.updateFamilyConfig({ family_name: name });
        await loadAll();
        await onFamilyChanged?.();
        onToast(t('settings.familyNameSaved'));
      } finally {
        setSavingFamilyConfig(false);
      }
    });

  const handleCreateInvite = () =>
    runSensitive(async () => {
      setCreatingInvite(true);
      try {
        const res = await api.createFamilyInvite({
          display_hint: inviteHint.trim() || undefined,
          ttl_hours: inviteTtlHours,
        });
        const fullUrl = resolvePublicUrl(
          publicBaseUrl,
          res.join_url || `/join/${encodeURIComponent(res.code)}`,
        );
        setCreatedInviteUrl(fullUrl);
        setInviteHint('');
        await loadAll();
        onToast(t('settings.inviteCreated'));
      } finally {
        setCreatingInvite(false);
      }
    });

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await api.revokeFamilyInvite(inviteId);
      await loadAll();
      onToast(t('settings.inviteRevoked'));
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('settings.revokeFailed'));
    }
  };

  const handleToggleMemberStatus = (member: PublicUserInfo) =>
    runSensitive(async () => {
      const next = member.status === 'active' ? 'disabled' : 'active';
      await api.updateFamilyMemberStatus(member.id, next);
      await loadAll();
      onToast(
        next === 'disabled'
          ? t('settings.memberDisabled', { name: member.display_name })
          : t('settings.memberEnabled', { name: member.display_name }),
      );
    });

  const handleResetMemberPassphrase = (member: PublicUserInfo) =>
    runSensitive(async () => {
      if (resetPassInput.trim().length < 8) {
        return onToast(t('settings.resetPassMinLen'));
      }
      setResettingPass(true);
      try {
        await api.resetFamilyMemberPassphrase(member.id, resetPassInput);
        setResetTargetUserId(null);
        setResetPassInput('');
        onToast(t('settings.memberPassReset', { name: member.display_name }));
      } finally {
        setResettingPass(false);
      }
    });

  return (
    <div className="settings-pane">
      <div className="st-inner">
        <div className="st-title" data-tauri-drag-region>SETTINGS</div>
        <p className="st-lead">
          {famActive
            ? t('settings.leadFamily', {
                name: familyOverview?.config.family_name || familyName || t('settings.defaultFamilyName'),
              })
            : t('settings.leadPersonal')}
        </p>

        {/* 界面偏好与语言（Web 与客户端通用） */}
        <div className="st-sec">
          <div className="st-head"><span>// LANG</span> {t('settings.langHead')}</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Globe size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.langTitle')}</h4>
                <p>{t('settings.langDesc')}</p>
              </div>
              <div className="st-acts">
                <div className="seg" role="group" aria-label={t('settings.langAria')}>
                  {(
                    [
                      { id: 'system', label: t('settings.langSystem') },
                      { id: 'zh-CN', label: t('settings.langZh') },
                      { id: 'en-US', label: t('settings.langEn') },
                    ] as Array<{ id: LocalePreference; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={preference === opt.id ? 'on' : ''}
                      onClick={() => setPreference(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {native && (
          <div className="st-sec">
            <div className="st-head"><span>// 00</span> {isZh ? '数据同步与服务端' : 'Data Sync & Server'}</div>
            <div className="st-card">
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><Laptop size={16} /></span>
                <div className="st-main">
                  <h4>
                    {localMode
                      ? (isZh ? '纯本地单机模式（数据仅存本机）' : 'Standalone Offline Mode (Local Only)')
                      : t('settings.s00.currentConn', { host: serverUrl || domain })}
                    <span className={`st-badge ${serverAvailable ? 'green' : ''}`}>
                      {!localMode && !online
                        ? (isZh ? '服务端未连通' : 'OFFLINE')
                        : platformInfo
                          ? `${platformInfo.os.toUpperCase()} · ${platformInfo.arch}`
                          : 'NATIVE'}
                    </span>
                  </h4>
                  <p>
                    {t('settings.s00.clientVer', { ver: platformInfo?.version || '1.1.2' })}
                    {localMode
                      ? (isZh
                          ? ` · 当前为纯本地单机模式，所有笔记与保险库数据保存在本机，断网可完整使用${!online ? '（设备离线，暂不可连接外部私有服务端）' : ''}`
                          : ` · Local standalone mode: all notes and vault data stay on device and work offline${!online ? ' (offline: connect to a network to sync with a private server)' : ''}`)
                      : lastSyncedAt > 0
                        ? (isZh
                            ? ` · 最近同步：${formatDateTime(lastSyncedAt)}`
                            : ` · Last sync: ${formatDateTime(lastSyncedAt)}`)
                        : ''}
                  </p>
                </div>
                <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                  {onSwitchServer && (
                    <button
                      className="btn-ghost"
                      onClick={() => {
                        if (localMode && !online) {
                          onToast?.(
                            isZh
                              ? '当前设备处于离线状态，本地笔记与保险库可正常使用；如需连接个人私有/局域网自建服务端同步，请先连接网络后再试。'
                              : 'Device is offline. Local notes and vault work normally. Connect to a network to set up private server sync.',
                          );
                          return;
                        }
                        onSwitchServer();
                      }}
                    >
                      {localMode
                        ? (isZh ? '可选：连接个人私有服务端（同步）' : 'Optional: Connect Private Server (Sync)')
                        : t('settings.s00.switchServer')}
                    </button>
                  )}
                  {!localMode && onManualSync && (
                    <button className="btn-ghost" disabled={syncing} onClick={() => void onManualSync()}>
                      <RefreshCw size={14} className={syncing ? 'spin' : ''} />
                      {syncing
                        ? (isZh ? '同步中…' : 'Syncing…')
                        : (isZh ? '立即同步' : 'Sync Now')}
                    </button>
                  )}
                  {!localMode && onDisconnectServer && (
                    <button className="btn-ghost danger" onClick={() => void onDisconnectServer()}>
                      {isZh ? '断开并切回本地' : 'Disconnect to Local'}
                    </button>
                  )}
                </div>
              </div>

              {!localMode && onSyncIntervalChange && (
                <div className="st-row" style={{ flexWrap: 'wrap' }}>
                  <span className="st-ico"><RefreshCw size={16} /></span>
                  <div className="st-main">
                    <h4>{isZh ? '自动同步上传间隔' : 'Auto Sync Interval'}</h4>
                    <p>
                      {isZh
                        ? '配置后台定时将本地变更同步至服务端并拉取多端更新的时间间隔。'
                        : 'Configure how often changes are automatically synced with your server.'}
                    </p>
                  </div>
                  <div className="st-acts">
                    <div className="seg" role="group" aria-label="Auto Sync Interval">
                      {SYNC_INTERVAL_OPTIONS.map((secs) => {
                        const label =
                          secs === 0
                            ? (isZh ? '仅手动' : 'Manual')
                            : secs < 60
                              ? `${secs}s`
                              : (isZh ? `${secs / 60} 分钟` : `${secs / 60}m`);
                        return (
                          <button
                            key={secs}
                            type="button"
                            className={syncIntervalSecs === secs ? 'on' : ''}
                            onClick={() => onSyncIntervalChange(secs)}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {localMode && (
                <div className="st-row">
                  <span className="st-ico"><Download size={16} /></span>
                  <div className="st-main">
                    <h4>{isZh ? '导出本地数据备份 (JSON)' : 'Export Local Data (JSON)'}</h4>
                    <p>
                      {isZh
                        ? '将当前设备本地的全部笔记本、分组、笔记与加密保险库导出保存为 JSON 文件。'
                        : 'Export all local notebooks, groups, notes, and encrypted vault items to a JSON file.'}
                    </p>
                  </div>
                  <div className="st-acts">
                    <button
                      className="btn-ghost"
                      onClick={() =>
                        void (async () => {
                          const json = await localApi.downloadExportJson();
                          const blob = new Blob([json], { type: 'application/json' });
                          const saved = await saveFile(
                            blob,
                            `motely-local-backup-${new Date().toISOString().slice(0, 10)}.json`,
                          );
                          if (saved) onToast(isZh ? '本地备份已保存' : 'Local backup saved');
                        })()
                      }
                    >
                      {isZh ? '导出本地数据' : 'Export JSON'}
                    </button>
                  </div>
                </div>
              )}

              {onOpenPrivacy && (
                <div className="st-row">
                  <span className="st-ico"><ShieldCheck size={16} /></span>
                  <div className="st-main">
                    <h4>{isZh ? '隐私政策与本地数据说明' : 'Privacy Policy & Data Notice'}</h4>
                    <p>
                      {isZh
                        ? '查看单机存储策略、权限使用说明与可选同步条款。'
                        : 'Review local storage policy, minimal permissions, and optional sync terms.'}
                    </p>
                  </div>
                  <div className="st-acts">
                    <button className="btn-ghost" onClick={onOpenPrivacy}>
                      {isZh ? '查看说明' : 'View Policy'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {native && !localMode && (
          <div className="st-sec">
            <div className="st-head"><span>// 00B</span> {t('settings.s00.head')}</div>
            <div className="st-card">
              {!platformInfo?.is_mobile && onCloseBehaviorChange && (
                <div className="st-row">
                  <span className="st-ico"><Activity size={16} /></span>
                  <div className="st-main">
                    <h4>{t('settings.s00.closeTitle')}</h4>
                    <p>{t('settings.s00.closeDesc')}</p>
                  </div>
                  <div className="st-acts">
                    <div className="seg" role="group" aria-label={t('settings.s00.closeAria')}>
                      {(
                        [
                          { id: 'ask', label: t('settings.s00.closeAsk') },
                          { id: 'background', label: t('settings.s00.closeBg') },
                          { id: 'quit', label: t('settings.s00.closeQuit') },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={closeBehavior === opt.id ? 'on' : ''}
                          onClick={() => void onCloseBehaviorChange(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {!platformInfo?.is_mobile && onSessionPersistenceChange && (
                <div className="st-row">
                  <span className="st-ico"><Shield size={16} /></span>
                  <div className="st-main">
                    <h4>{t('settings.s00.sessTitle')}</h4>
                    <p>
                      {t('settings.s00.sessDesc')}
                    </p>
                  </div>
                  <div className="st-acts">
                    <div className="seg" role="group" aria-label={t('settings.s00.sessAria')}>
                      {(
                        [
                          { id: 'encrypted_disk', label: t('settings.s00.sessDisk') },
                          { id: 'memory_only', label: t('settings.s00.sessMem') },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={sessionPersistence === opt.id ? 'on' : ''}
                          onClick={() => void onSessionPersistenceChange(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {onCheckUpdate && (
                <div className="st-row">
                  <span className="st-ico"><Download size={16} /></span>
                  <div className="st-main">
                    <h4>
                      {t('settings.s00.updateTitle')}
                      {updateInfo?.has_update && updateInfo.latest_version ? (
                        <span className="st-badge red">NEW v{updateInfo.latest_version}</span>
                      ) : updateInfo && !updateInfo.has_update ? (
                        <span className="st-badge green">{t('settings.s00.upToDate')}</span>
                      ) : null}
                    </h4>
                    <p>
                      {t('settings.s00.curVer', { ver: platformInfo?.version || '0.2.0' })}
                      {updateSettings?.skipped_version
                        ? t('settings.s00.skippedVer', { ver: updateSettings.skipped_version })
                        : t('settings.s00.ed25519Note')}
                    </p>
                  </div>
                  <div className="st-acts">
                    {updateSettings?.skipped_version && onUpdateSettingsChange && (
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => void onUpdateSettingsChange({ clear_skipped: true })}
                      >
                        {t('settings.s00.restoreRemind')}
                      </button>
                    )}
                    {updateInfo?.has_update && onOpenUpdateModal && (
                      <button type="button" className="btn-red" onClick={onOpenUpdateModal}>
                        {t('settings.s00.viewUpdate')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={checkingUpdate}
                      onClick={() => void onCheckUpdate()}
                    >
                      {checkingUpdate ? (
                        <>
                          <Loader2 size={13} className="spin" /> {t('settings.s00.checking')}
                        </>
                      ) : (
                        <>
                          <RefreshCw size={13} /> {t('settings.s00.checkUpdate')}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
              {updateSettings && onUpdateSettingsChange && (
                <>
                  <div className="st-row">
                    <span className="st-ico"><Sparkles size={16} /></span>
                    <div className="st-main">
                      <h4>{t('settings.s00.autoCheckTitle')}</h4>
                      <p>{t('settings.s00.autoCheckDesc')}</p>
                    </div>
                    <div className="st-acts">
                      <div className="seg" role="group" aria-label={t('settings.s00.autoCheckAria')}>
                        {(
                          [
                            { id: true, label: t('settings.s00.on') },
                            { id: false, label: t('settings.s00.off') },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={String(opt.id)}
                            type="button"
                            className={updateSettings.auto_check === opt.id ? 'on' : ''}
                            onClick={() => void onUpdateSettingsChange({ auto_check: opt.id })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="st-row" style={{ flexWrap: 'wrap' }}>
                    <span className="st-ico"><Globe size={16} /></span>
                    <div className="st-main">
                      <h4>{t('settings.s00.sourceTitle')}</h4>
                      <p>
                        {updateSettings.source === 'server'
                          ? t('settings.s00.sourceServerDesc')
                          : updateSettings.source === 'github'
                            ? t('settings.s00.sourceGithubDesc')
                            : updateSettings.source === 'custom'
                              ? t('settings.s00.sourceCustomDesc')
                              : t('settings.s00.sourceAutoDesc')}
                      </p>
                      {updateSettings.source === 'custom' && (
                        <div className="st-acts" style={{ marginTop: 8 }}>
                          <input
                            type="url"
                            className="st-input"
                            style={{ minWidth: 260, flex: '1 1 260px' }}
                            placeholder="https://example.com/motely/latest.json"
                            value={customUpdateUrl}
                            onChange={(e) => setCustomUpdateUrl(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn-ghost"
                            disabled={!customUpdateUrl.trim()}
                            onClick={() =>
                              void onUpdateSettingsChange({ custom_url: customUpdateUrl.trim() })
                            }
                          >
                            {t('settings.s00.saveCustomUrl')}
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="st-acts">
                      <div className="seg" role="group" aria-label={t('settings.s00.sourceAria')}>
                        {(
                          [
                            { id: 'auto', label: t('settings.s00.srcAuto') },
                            { id: 'server', label: t('settings.s00.srcServer') },
                            { id: 'github', label: t('settings.s00.srcGithub') },
                            { id: 'custom', label: t('settings.s00.srcCustom') },
                          ] as Array<{ id: UpdateSource; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className={updateSettings.source === opt.id ? 'on' : ''}
                            onClick={() => void onUpdateSettingsChange({ source: opt.id })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {serverAvailable && (
          <>
        {/* 01 登录与身份 */}
        <div className="st-sec">
          <div className="st-head"><span>// 01</span> {t('settings.s01.head')}</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Key size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s01.changePassTitle')} <span className="st-badge green">ARGON2ID</span></h4>
                <p>{t('settings.s01.changePassDesc')}</p>
              </div>
              <div className="st-acts">
                <input
                  type="password"
                  className="st-input"
                  placeholder={t('settings.s01.newPassPh')}
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                />
                <button className="btn-ghost" disabled={newPass.trim().length < 8} onClick={() => void handleChangePassphrase()}>
                  {t('settings.s01.updateBtn')}
                </button>
              </div>
            </div>

            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>
                  {t('settings.s01.totpTitle')}
                  <span className={`st-badge${totpEnabled ? ' green' : ''}`}>{totpEnabled ? t('settings.s01.totpOn') : t('settings.s01.totpOff')}</span>
                </h4>
                <p>{t('settings.s01.totpDesc')}</p>
              </div>
              <div className="st-acts">
                {totpEnabled ? (
                  <button className="btn-ghost danger" onClick={() => void handleDisableTotp()}>{t('settings.s01.disableTotp')}</button>
                ) : (
                  <button className="btn-ghost" onClick={() => void handleStartTotp()}>{t('settings.s01.setupTotp')}</button>
                )}
              </div>

              {totpDraft && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    {t('settings.s01.totpSecretLabel')}<b id="totp-secret">{totpDraft.secret}</b>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--faint)', wordBreak: 'break-all', marginTop: 4 }}>
                    {totpDraft.otpauth_uri}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <input
                      className="st-input"
                      placeholder={t('settings.s01.totpCodePh')}
                      value={totpConfirmCode}
                      onChange={(e) => setTotpConfirmCode(e.target.value)}
                      maxLength={7}
                    />
                    <button className="btn-red" style={{ height: 32 }} onClick={() => void handleConfirmTotp()}>
                      {t('settings.s01.totpConfirm')}
                    </button>
                    <button className="btn-ghost" onClick={() => setTotpDraft(null)}>{t('drop.cancelBtn')}</button>
                  </div>
                </div>
              )}
            </div>

            <div className="st-row">
              <span className="st-ico"><Laptop size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s01.passkeyTitle')} <span className="st-badge">{t('settings.s01.passkeyBadge')}</span></h4>
                <p>{t('settings.s01.passkeyDescPre')}<code>https://{rpId}</code>{t('settings.s01.passkeyDescMid')}<code>{rpId}</code>{t('settings.s01.passkeyDescPost')}</p>
              </div>
            </div>
          </div>
        </div>

        {/* 家庭协作空间 */}
        <div className="st-sec">
          <div className="st-head">
            <span>// F</span> {t('settings.fam.head')}
          </div>
          <div className="st-card">
            {effectiveMe && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico">
                  <span
                    className="member-avatar-dot"
                    style={{ background: profileColor, width: 16, height: 16 }}
                  />
                </span>
                <div className="st-main">
                  <h4>
                    {t('settings.fam.profileTitle')}
                    <span className="st-badge">{effectiveMe.role === 'owner' ? t('settings.fam.roleOwner') : t('settings.fam.roleMember')}</span>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--faint)', fontWeight: 400 }}>
                      @{effectiveMe.username}
                    </span>
                  </h4>
                  <p>{t('settings.fam.profileDesc')}</p>
                </div>
                <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                  <input
                    className="st-input"
                    style={{ width: 140 }}
                    placeholder={t('settings.fam.displayNamePh')}
                    value={profileDisplayName}
                    onChange={(e) => setProfileDisplayName(e.target.value)}
                  />
                  <div className="avatar-color-picker">
                    {AVATAR_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`avatar-color-dot${profileColor === c ? ' on' : ''}`}
                        style={{ background: c }}
                        onClick={() => setProfileColor(c)}
                        aria-label={t('settings.fam.colorAria', { color: c })}
                      />
                    ))}
                  </div>
                  <button
                    className="btn-ghost"
                    disabled={savingProfile || !profileDisplayName.trim()}
                    onClick={() => void handleSaveProfile()}
                  >
                    {savingProfile ? t('settings.fam.saving') : t('settings.fam.saveProfile')}
                  </button>
                </div>
              </div>
            )}

            {isOwner && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><Users size={16} /></span>
                <div className="st-main">
                  <h4>
                    {t('settings.fam.switchTitle')}
                    <span className={`st-badge${famActive ? ' green' : ''}`}>
                      {famActive ? t('settings.fam.switchOn') : t('settings.fam.switchOff')}
                    </span>
                  </h4>
                  <p>
                    {t('settings.fam.switchDesc')}
                  </p>
                </div>
                <div className="st-acts">
                  {famActive ? (
                    <button
                      className="btn-ghost danger"
                      disabled={savingFamilyConfig}
                      onClick={() => void handleToggleFamilyEnabled(false)}
                    >
                      {t('settings.fam.disableBtn')}
                    </button>
                  ) : (
                    <button
                      className="btn-red"
                      disabled={savingFamilyConfig}
                      onClick={() => void handleToggleFamilyEnabled(true)}
                    >
                      {t('settings.fam.enableBtn')}
                    </button>
                  )}
                </div>

                {famActive && (
                  <div className="st-subbox" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="k-label" style={{ marginRight: 4 }}>{t('settings.fam.spaceNameLabel')}</span>
                    <input
                      className="st-input"
                      style={{ flex: 1, minWidth: 180 }}
                      value={familyNameInput}
                      onChange={(e) => setFamilyNameInput(e.target.value)}
                      placeholder={t('settings.fam.spaceNamePh')}
                    />
                    <button
                      className="btn-ghost"
                      disabled={savingFamilyConfig || !familyNameInput.trim()}
                      onClick={() => void handleSaveFamilyName()}
                    >
                      {t('settings.fam.saveSpaceName')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {famActive && isOwner && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><UserPlus size={16} /></span>
                <div className="st-main">
                  <h4>{t('settings.fam.inviteTitle')}</h4>
                  <p>{t('settings.fam.inviteDesc')}</p>
                </div>
                <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                  <input
                    className="st-input"
                    style={{ width: 150 }}
                    placeholder={t('settings.fam.inviteHintPh')}
                    value={inviteHint}
                    onChange={(e) => setInviteHint(e.target.value)}
                  />
                  <select
                    className="st-input"
                    style={{ width: 100 }}
                    value={inviteTtlHours}
                    onChange={(e) => setInviteTtlHours(Number(e.target.value))}
                  >
                    <option value={24}>{t('drop.ttl24h')}</option>
                    <option value={72}>{t('drop.ttl72h')}</option>
                    <option value={168}>{t('drop.ttl168h')}</option>
                  </select>
                  <button
                    className="btn-red"
                    disabled={creatingInvite}
                    onClick={() => void handleCreateInvite()}
                  >
                    <Plus size={13} /> {creatingInvite ? t('settings.fam.creatingInvite') : t('settings.fam.createInvite')}
                  </button>
                </div>

                {createdInviteUrl && (
                  <div className="st-subbox fam-invite-url-box">
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      {t('settings.fam.inviteReady')}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <code className="mono" style={{ flex: 1, wordBreak: 'break-all', fontSize: 11.5 }}>
                        {createdInviteUrl}
                      </code>
                      <button
                        className="btn-ghost"
                        onClick={async () => {
                          const ok = await copyTextSafely(createdInviteUrl);
                          onToast(ok ? t('settings.fam.copiedInviteToast') : t('settings.fam.copyInviteFail'));
                        }}
                      >
                        <Copy size={12} /> {t('drop.copyLinkBtn')}
                      </button>
                      <button className="btn-ghost" onClick={() => setCreatedInviteUrl(null)}>
                        {t('settings.fam.collapseBtn')}
                      </button>
                    </div>
                  </div>
                )}

                {familyOverview && familyOverview.invites.length > 0 && (
                  <div className="st-subbox">
                    <div className="k-label" style={{ marginBottom: 6 }}>
                      {t('settings.fam.inviteHistory', { count: familyOverview.invites.length })}
                    </div>
                    {familyOverview.invites.map((inv) => {
                      const used = Boolean(inv.used_by);
                      const expiresAtMs =
                        inv.expires_at < 1e12 ? inv.expires_at * 1000 : inv.expires_at;
                      const expired = !used && expiresAtMs <= Date.now();
                      return (
                        <div key={inv.id} className="fam-invite-row">
                          <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                            {inv.display_hint || t('settings.fam.inviteDefaultHint')}
                          </span>
                          <span className={`st-badge${used ? ' green' : expired ? ' red' : ''}`}>
                            {used ? t('settings.fam.invUsed') : expired ? t('settings.fam.invExpired') : t('settings.fam.invPending')}
                          </span>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--faint)', flex: 1 }}>
                            {t('settings.fam.invExpiresAt', { time: formatDateTime(expiresAtMs) })}
                          </span>
                          {!used && (
                            <button
                              className="btn-ghost danger"
                              style={{ height: 26, fontSize: 11 }}
                              onClick={() => void handleRevokeInvite(inv.id)}
                            >
                              {t('settings.s02.revokeBtn')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {famActive && familyOverview && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><User size={16} /></span>
                <div className="st-main">
                  <h4>{t('settings.fam.membersTitle', { count: familyOverview.members.length })}</h4>
                  <p>{isOwner ? t('settings.fam.membersDescOwner') : t('settings.fam.membersDescMember')}</p>
                </div>
                <div className="st-subbox">
                  {familyOverview.members.map((m) => (
                    <div key={m.id} className="fam-member-row">
                      <span className="member-avatar-dot" style={{ background: m.avatar_color || '#c43b2a' }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b>{m.display_name}</b>
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--faint)' }}>@{m.username}</span>
                          <span className="st-badge">{m.role === 'owner' ? t('settings.fam.badgeOwner') : t('settings.fam.badgeMember')}</span>
                          {m.totp_enabled && <span className="st-badge green">TOTP</span>}
                          {m.status !== 'active' && <span className="st-badge red">{t('settings.fam.badgeDisabled')}</span>}
                        </div>
                      </div>
                      {isOwner && m.role !== 'owner' && (
                        <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                          <button
                            className={`btn-ghost${m.status === 'active' ? ' danger' : ''}`}
                            style={{ height: 28, fontSize: 11.5 }}
                            onClick={() => void handleToggleMemberStatus(m)}
                          >
                            {m.status === 'active' ? t('settings.fam.disableMemberBtn') : t('settings.fam.enableMemberBtn')}
                          </button>
                          <button
                            className="btn-ghost"
                            style={{ height: 28, fontSize: 11.5 }}
                            onClick={() => {
                              setResetTargetUserId((prev) => (prev === m.id ? null : m.id));
                              setResetPassInput('');
                            }}
                          >
                            {t('settings.fam.resetPassBtn')}
                          </button>
                        </div>
                      )}
                      {isOwner && resetTargetUserId === m.id && (
                        <div style={{ width: '100%', display: 'flex', gap: 8, marginTop: 8 }}>
                          <input
                            type="password"
                            className="st-input"
                            style={{ flex: 1 }}
                            placeholder={t('settings.fam.resetPassPh', { name: m.display_name })}
                            value={resetPassInput}
                            onChange={(e) => setResetPassInput(e.target.value)}
                          />
                          <button
                            className="btn-red"
                            style={{ height: 32 }}
                            disabled={resettingPass || resetPassInput.trim().length < 8}
                            onClick={() => void handleResetMemberPassphrase(m)}
                          >
                            {t('settings.fam.confirmResetBtn')}
                          </button>
                          <button
                            className="btn-ghost"
                            style={{ height: 32 }}
                            onClick={() => {
                              setResetTargetUserId(null);
                              setResetPassInput('');
                            }}
                          >
                            {t('drop.cancelBtn')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 02 设备与配对 */}
        <div className="st-sec">
          <div className="st-head"><span>// 02</span> {t('settings.s02.head')}</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><QrCode size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s02.approveTitle')}</h4>
                <p>{t('settings.s02.approveDesc')}</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder={t('settings.s02.codePh')}
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  maxLength={7}
                />
                <button className="btn-ghost" onClick={() => void handleLookupPair()}>{t('settings.s02.lookupBtn')}</button>
              </div>
              {pairLookup && (
                <div className="st-subbox" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div style={{ flex: 1 }}>
                    <b>{pairLookup.device_name}</b> <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>({pairLookup.ip})</span>
                    <div style={{ fontSize: 18, marginTop: 4 }}>{pairLookup.emojis.join(' ')}</div>
                  </div>
                  <button className="btn-red" style={{ height: 32 }} onClick={() => void handleApprovePair()}>{t('settings.s02.approveBtn')}</button>
                </div>
              )}
            </div>

            {devices.map((d) => (
              <div key={d.id} className="st-row">
                <span className="st-ico"><Laptop size={16} /></span>
                <div className="st-main">
                  <h4>
                    {d.name}
                    {d.id === curDevId && <span className="st-badge green">{t('settings.s02.currentBadge')}</span>}
                  </h4>
                  <p className="mono" style={{ fontSize: 11 }}>
                    {t('settings.s02.lastSeen', { kind: d.kind, time: formatDateTime(d.last_seen_at) })}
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
                      <LogOut size={13} /> {t('settings.s02.logoutBtn')}
                    </button>
                  ) : (
                    <button
                      className="btn-ghost danger"
                      onClick={() =>
                        void runSensitive(async () => {
                          await api.revokeDevice(d.id);
                          await loadAll();
                          onToast(t('settings.s02.revokedDeviceToast', { name: d.name }));
                        })
                      }
                    >
                      {t('settings.s02.revokeBtn')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 03 恢复码与速记 Token */}
        <div className="st-sec">
          <div className="st-head"><span>// 03</span> {t('settings.s03.head')}</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><RefreshCw size={16} /></span>
              <div className="st-main">
                <h4>
                  {t('settings.s03.recoveryTitle')}
                  <span className={`st-badge${recStatus.remaining <= 3 ? ' red' : ''}`}>
                    {t('settings.s03.recoveryRemaining', { rem: recStatus.remaining, total: recStatus.total })}
                  </span>
                </h4>
                <p>{t('settings.s03.recoveryDescPre')}<code>motely auth reset</code>{t('settings.s03.recoveryDescPost')}</p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  onClick={() =>
                    void runSensitive(async () => {
                      const res = await api.regenerateRecovery();
                      setNewCodes(res.recovery_codes);
                      await loadAll();
                      onToast(t('settings.s03.regenSuccessToast'));
                    })
                  }
                >
                  {t('settings.s03.regenBtn')}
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
                <h4>{t('settings.s03.capTitle')}</h4>
                <p>{t('settings.s03.capDescPre')}<code>POST {captureUrl}</code>{t('settings.s03.capDescPost')}</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder={t('settings.s03.capNamePh')}
                  value={newCapName}
                  onChange={(e) => setNewCapName(e.target.value)}
                />
                <button className="btn-ghost" onClick={() => void handleCreateCapture()}>
                  <Plus size={13} /> {t('settings.s03.createBtn')}
                </button>
              </div>
              {createdCapPlain && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    {t('settings.s03.tokenOnceLabel')}<b id="created-cap-token">{createdCapPlain}</b>
                    <button
                      className="btn-ghost"
                      style={{ marginLeft: 8, height: 24 }}
                      onClick={() => {
                        void navigator.clipboard?.writeText(createdCapPlain).catch(() => {});
                        onToast(t('settings.s03.copiedCapToast'));
                      }}
                    >
                      <Copy size={11} /> {t('settings.s03.copyBtn')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {captureTokens.map((tok) => (
              <div key={tok.id} className="st-row">
                <span className="st-ico"><Key size={15} /></span>
                <div className="st-main">
                  <h4>{tok.name}</h4>
                  <p className="mono" style={{ fontSize: 11 }}>
                    {t('settings.s03.createdAt', { time: formatDateTime(tok.created_at) })}
                    {tok.last_used_at ? t('settings.s03.lastUsedAt', { time: formatDateTime(tok.last_used_at) }) : t('settings.s03.neverUsed')}
                  </p>
                </div>
                <div className="st-acts">
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      await api.deleteCaptureToken(tok.id);
                      await loadAll();
                      onToast(t('settings.s03.capDeletedToast'));
                    }}
                  >
                    <Trash2 size={13} /> {t('vault.deleteBtn')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* AI / MCP 远程接入 */}
        <div className="st-sec">
          <div className="st-head"><span>// MCP</span> {t('settings.mcp.head')}</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Sparkles size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.mcp.endpointTitle')}</h4>
                <p>
                  {t('settings.mcp.endpointP1')}<code>POST {mcpEndpointUrl}</code>{t('settings.mcp.endpointP2')}<b>{t('settings.mcp.endpointB1')}</b>{t('settings.mcp.endpointP3')}<b>{t('settings.mcp.endpointB2')}</b>{t('settings.mcp.endpointP4')}<code>#AI</code>{t('settings.mcp.endpointP5')}
                </p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  onClick={async () => {
                    const prompt = buildCreateNotePrompt({ baseUrl: publicBaseUrl });
                    await copyTextSafely(prompt);
                    onToast(t('settings.mcp.copiedPromptToast'));
                  }}
                >
                  <Copy size={13} /> {t('settings.mcp.copyPromptBtn')}
                </button>
              </div>
            </div>

            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Key size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.mcp.tokenTitle')}<span className="st-badge">{t('settings.mcp.stepUpBadge')}</span></h4>
                <p>{t('settings.mcp.tokenDesc')}</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder={t('settings.mcp.clientPh')}
                  value={newMcpName}
                  onChange={(e) => setNewMcpName(e.target.value)}
                />
                <button className="btn-red" onClick={() => void handleCreateMcp()}>
                  <Plus size={13} /> {t('settings.mcp.genTokenBtn')}
                </button>
              </div>
              {createdMcpPlain && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    {t('settings.mcp.mcpOnceNotice')}<b>{createdMcpPlain}</b>
                  </div>
                  <pre className="st-codebox">{buildMcpConfigJson(publicBaseUrl, createdMcpPlain)}</pre>
                  <div className="st-acts" style={{ marginTop: 10 }}>
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        await copyTextSafely(createdMcpPlain);
                        onToast(t('settings.mcp.copiedMcpToast'));
                      }}
                    >
                      <Copy size={12} /> {t('settings.mcp.copyTokenBtn')}
                    </button>
                    <button
                      className="btn-red"
                      onClick={async () => {
                        await copyTextSafely(buildMcpConfigJson(publicBaseUrl, createdMcpPlain));
                        onToast(t('settings.mcp.copiedJsonToast'));
                      }}
                    >
                      <Copy size={12} /> {t('settings.mcp.copyJsonBtn')}
                    </button>
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        const prompt = buildCreateNotePrompt({ baseUrl: publicBaseUrl });
                        await copyTextSafely(prompt);
                        onToast(t('settings.mcp.copiedSafePromptToast'));
                      }}
                    >
                      <Sparkles size={12} /> {t('settings.mcp.copySafePromptBtn')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {mcpTokens.map((tok) => (
              <div key={tok.id} className="st-row">
                <span className="st-ico"><Key size={15} /></span>
                <div className="st-main">
                  <h4>{tok.name}</h4>
                  <p className="mono" style={{ fontSize: 11 }}>
                    {t('settings.s03.createdAt', { time: formatDateTime(tok.created_at) })}
                    {tok.last_used_at ? t('settings.s03.lastUsedAt', { time: formatDateTime(tok.last_used_at) }) : t('settings.s03.neverUsed')}
                  </p>
                </div>
                <div className="st-acts">
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      await api.deleteMcpToken(tok.id);
                      await loadAll();
                      onToast(t('settings.mcp.revokedMcpToast'));
                    }}
                  >
                    <Trash2 size={13} /> {t('settings.s02.revokeBtn')}
                  </button>
                </div>
              </div>
            ))}

            <div className="st-row">
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.mcp.grantsTitle', { count: mcpGrants.length })}</h4>
                <p>{t('settings.mcp.grantsDesc')}</p>
              </div>
              {mcpGrants.some((g) => g.source === 'shared_link') && (
                <div className="st-acts">
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      const res = await api.revokeAllMcpGrants();
                      await loadAll();
                      onToast(t('settings.mcp.revokedAllGrantsToast', { count: res.revoked }));
                    }}
                  >
                    <Trash2 size={13} /> {t('settings.mcp.revokeAllGrantsBtn')}
                  </button>
                </div>
              )}
            </div>

            {mcpGrants.length === 0 ? (
              <div className="nl-empty" style={{ padding: '20px 16px' }}>
                {t('settings.mcp.noGrants')}
              </div>
            ) : (
              mcpGrants.map((g) => (
                <div key={g.id} className="st-row">
                  <span className="st-ico"><Sparkles size={14} /></span>
                  <div className="st-main">
                    <h4>
                      {g.note_title || t('settings.mcp.untitled')}{' '}
                      <span className={`st-badge${g.source === 'shared_link' ? ' green' : ''}`}>
                        {g.source === 'shared_link' ? t('settings.mcp.grantShared') : t('settings.mcp.grantAiCreated')}
                      </span>
                      {g.source === 'shared_link' && (
                        <span className="st-badge">
                          {g.mcp_token_id ? t('settings.mcp.grantBound') : t('settings.mcp.grantPending')}
                        </span>
                      )}
                    </h4>
                    <p className="mono" style={{ fontSize: 11 }}>
                      ID: {g.note_id} · {t('settings.s03.createdAt', { time: formatDateTime(g.created_at) })}
                      {g.expires_at ? t('settings.mcp.expiresAt', { time: formatDateTime(g.expires_at) }) : ''}
                      {g.last_used_at ? t('settings.mcp.lastEditedAt', { time: formatDateTime(g.last_used_at) }) : ''}
                    </p>
                  </div>
                  <div className="st-acts">
                    <button
                      className="btn-ghost danger"
                      onClick={async () => {
                        await api.revokeMcpGrant(g.id);
                        await loadAll();
                        onToast(t('settings.mcp.grantRevokedToast'));
                      }}
                    >
                      <Trash2 size={13} /> {t('settings.s02.revokeBtn')}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 公开只读分享链接总览 */}
        <div className="st-sec">
          <div className="st-head"><span>// SHARE</span> {t('settings.share.head', { count: shares.length })}</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Globe size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.share.title')}</h4>
                <p>{t('settings.share.desc')}</p>
              </div>
            </div>
            {shares.length === 0 ? (
              <div className="nl-empty" style={{ padding: '20px 16px' }}>
                {t('settings.share.empty')}
              </div>
            ) : (
              shares.map((s) => {
                const url = buildPublicShareUrl(publicBaseUrl, s.token);
                return (
                  <div key={s.id} className="st-row">
                    <span className="st-ico"><Share2 size={14} /></span>
                    <div className="st-main">
                      <h4>
                        {s.note_title || t('settings.mcp.untitled')}{' '}
                        <span className="st-badge green">{t('settings.share.badge')}</span>
                      </h4>
                      <p className="mono" style={{ fontSize: 11 }}>
                        {t('settings.s03.createdAt', { time: formatDateTime(s.created_at) })}
                        {s.expires_at ? t('settings.mcp.expiresAt', { time: formatDateTime(s.expires_at) }) : t('settings.share.perm')}
                      </p>
                    </div>
                    <div className="st-acts">
                      <button
                        className="btn-ghost"
                        onClick={async () => {
                          const ok = await copyTextSafely(url);
                          onToast(ok ? t('settings.share.copiedToast') : t('settings.share.copyFailToast'));
                        }}
                      >
                        <Copy size={13} /> {t('drop.copyLinkBtn')}
                      </button>
                      <button
                        className="btn-ghost danger"
                        onClick={async () => {
                          await api.revokeShareById(s.id);
                          await loadAll();
                          onToast(t('settings.share.revokedToast'));
                        }}
                      >
                        <Trash2 size={13} /> {t('settings.share.stopBtn')}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 04 审计日志 */}
        <div className="st-sec">
          <div className="st-head"><span>// 04</span> {t('settings.s04.head')}</div>
          <div className="st-card">
            {auditList.length === 0 ? (
              <div className="nl-empty">{t('settings.s04.empty')}</div>
            ) : (
              auditList.map((a) => (
                <div key={a.id} className="st-row st-audit-row" style={{ paddingBlock: 10 }}>
                  <span className="mono st-audit-time" style={{ fontSize: 11.5, color: 'var(--faint)', width: 150, flex: 'none' }}>
                    {formatDateTime(a.at)}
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
        {/* 05 数据自检、备份与恢复（仅管理员） */}
        {isOwner && (
        <div className="st-sec">
          <div className="st-head"><span>// 05</span> {t('settings.s05.head')}</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Activity size={16} /></span>
              <div className="st-main">
                <h4>
                  {t('settings.s05.doctorTitle')}<code>motely doctor</code>)
                  {doctor && (
                    <span className={`st-badge ${doctor.sqlcipher_ok && doctor.integrity === 'ok' ? 'green' : 'red'}`}>
                      {doctor.sqlcipher_ok && doctor.integrity === 'ok' ? 'HEALTHY' : doctor.integrity}
                    </span>
                  )}
                </h4>
                <p>{t('settings.s05.doctorDesc')}</p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  disabled={verifyingBlobs}
                  onClick={async () => {
                    setVerifyingBlobs(true);
                    try {
                      const rep = await api.verifyBlobs();
                      setBlobVerifyReport(rep);
                      if (rep.failed.length === 0) {
                        onToast(t('settings.s05.verifyOkToast', { count: rep.ok_count }));
                      } else {
                        onToast(t('settings.s05.verifyBadToast', { count: rep.failed.length }));
                      }
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : t('settings.s05.verifyFailToast'));
                    } finally {
                      setVerifyingBlobs(false);
                    }
                  }}
                >
                  {verifyingBlobs ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
                  {verifyingBlobs ? t('settings.s05.verifying') : t('settings.s05.verifyAllBtn')}
                </button>
                <button
                  className="btn-ghost"
                  onClick={async () => {
                    const [doc, baks] = await Promise.all([api.doctor(), api.listBackups()]);
                    setDoctor(doc);
                    setBackups(baks);
                    onToast(t('settings.s05.doctorRefreshedToast'));
                  }}
                >
                  <RefreshCw size={13} /> {t('settings.s05.refreshBtn')}
                </button>
              </div>
            </div>

            {blobVerifyReport && (
              <div
                style={{
                  margin: '0 0 14px',
                  padding: '10px 14px',
                  border: `1px solid ${blobVerifyReport.failed.length === 0 ? 'var(--line-2)' : 'var(--red)'}`,
                  background: 'var(--bg)',
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  {blobVerifyReport.failed.length === 0 ? (
                    <CheckCircle2 size={15} style={{ color: '#1b8a4b' }} />
                  ) : (
                    <AlertTriangle size={15} style={{ color: 'var(--red)' }} />
                  )}
                  <span>
                    {blobVerifyReport.failed.length === 0
                      ? t('settings.s05.verifySummaryOk', { count: blobVerifyReport.ok_count })
                      : t('settings.s05.verifySummaryBad', { count: blobVerifyReport.failed.length })}
                  </span>
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--faint)' }}>
                    {t('settings.s05.verifyCounts', {
                      att: blobVerifyReport.attachments_checked,
                      drop: blobVerifyReport.drop_files_checked,
                    })}
                  </span>
                </div>
                {blobVerifyReport.failed.length > 0 && (
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: 'var(--red)' }}>
                    {blobVerifyReport.failed.map((f, idx) => (
                      <li key={`${f.scope}-${f.id}-${idx}`} className="mono" style={{ fontSize: 11.5 }}>
                        [{f.scope}] {f.orig_name} ({f.id}): {f.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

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

            {/* 立即创建全量加密备份 */}
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Archive size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s05.createBakTitle')}<code>.motelybak</code>)</h4>
                <p>{t('settings.s05.createBakDescPre')}<code>storage.key</code>{t('settings.s05.createBakDescPost')}</p>
              </div>
              <div className="st-subbox" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="st-input"
                    type="password"
                    placeholder={t('settings.s05.bakPassPh')}
                    value={bakPass}
                    onChange={(e) => setBakPass(e.target.value)}
                    style={{ width: 210 }}
                  />
                  <input
                    className="st-input"
                    type="password"
                    placeholder={t('settings.s05.bakPass2Ph')}
                    value={bakPass2}
                    onChange={(e) => setBakPass2(e.target.value)}
                    style={{ width: 190 }}
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--muted)' }}>
                    <input
                      type="checkbox"
                      checked={bakIncludeAtt}
                      onChange={(e) => setBakIncludeAtt(e.target.checked)}
                    />
                    {t('settings.s05.includeAtt')}
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn-ghost"
                    disabled={creatingBak}
                    onClick={() => {
                      if (bakPass.trim().length < 12) return onToast(t('settings.s05.bakPassMinLen'));
                      if (bakPass !== bakPass2) return onToast(t('settings.s05.bakPassMismatch'));
                      void runSensitive(async () => {
                        setCreatingBak(true);
                        try {
                          const res = await api.createBackup({
                            passphrase: bakPass,
                            include_attachments: bakIncludeAtt,
                          });
                          setBakPass('');
                          setBakPass2('');
                          await loadAll();
                          onToast(t('settings.s05.createdBakToast', { name: res.file.name }));
                        } finally {
                          setCreatingBak(false);
                        }
                      });
                    }}
                  >
                    <Plus size={13} /> {creatingBak ? t('settings.s05.packing') : t('settings.s05.createOnServerBtn')}
                  </button>
                  <button
                    className="btn-red"
                    disabled={creatingBak}
                    onClick={() => {
                      if (bakPass.trim().length < 12) return onToast(t('settings.s05.bakPassMinLen'));
                      if (bakPass !== bakPass2) return onToast(t('settings.s05.bakPassMismatch'));
                      void runSensitive(async () => {
                        setCreatingBak(true);
                        try {
                          const res = await api.createBackup({
                            passphrase: bakPass,
                            include_attachments: bakIncludeAtt,
                          });
                          const { blob, filename } = await api.downloadBackup(res.file.name);
                          await saveFile(blob, filename);
                          setBakPass('');
                          setBakPass2('');
                          await loadAll();
                          onToast(t('settings.s05.createdDownloadToast', { name: filename }));
                        } finally {
                          setCreatingBak(false);
                        }
                      });
                    }}
                  >
                    <Download size={13} /> {creatingBak ? t('settings.s05.packing') : t('settings.s05.createDownloadBtn')}
                  </button>
                </div>
              </div>
            </div>

            {/* 最近恢复结果提示 */}
            {lastRestore && (
              <div className="st-row">
                <div className="st-subbox" style={{ marginTop: 0, borderStyle: 'solid', borderColor: 'var(--green)' }}>
                  <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 4 }}>
                    {t('settings.s05.lastRestoreTitle', {
                      name: lastRestore.restored_from,
                      fmt: lastRestore.format.toUpperCase(),
                    })}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
                    {t('settings.s05.lastRestoreCounts', {
                      notes: lastRestore.notes_count,
                      locked: lastRestore.locked_notes_count,
                      vault: lastRestore.vault_items_count,
                      att: lastRestore.attachments_restored,
                    })}
                    {t('settings.s05.lastRestoreSnap')}<code>{lastRestore.pre_restore_snapshot}</code>
                    {lastRestore.storage_key_updated ? t('settings.s05.lastRestoreKeyUpdated') : '.'}
                    {t('settings.s05.lastRestoreReload')}
                  </div>
                </div>
              </div>
            )}

            {/* 服务器备份列表 */}
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><RotateCcw size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s05.serverBaksTitlePre')}<code>data/backups/</code>{t('settings.s05.serverBaksTitlePost', { count: backups.length })}</h4>
                <p>{t('settings.s05.serverBaksDescPre')}<code>pre-restore-*.db</code>{t('settings.s05.serverBaksDescPost')}</p>
              </div>
              <div className="st-subbox" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {backups.length === 0 ? (
                  <div className="nl-empty" style={{ padding: '8px 0' }}>{t('settings.s05.noBackups')}</div>
                ) : (
                  backups.map((b) => {
                    const badge = backupKindLabel(b.kind, t);
                    const isSelected = restoreTarget?.name === b.name;
                    return (
                      <div
                        key={b.name}
                        style={{
                          borderBottom: '1px solid var(--line)',
                          paddingBottom: 10,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{b.name}</code>
                              <span className={`st-badge ${badge.tone ?? ''}`}>{badge.text}</span>
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--faint)', marginTop: 2 }}>
                              {formatBytes(b.size)} · {formatDateTime(b.modified_at)}
                            </div>
                          </div>
                          <div className="st-acts">
                            <button
                              className="btn-ghost"
                              onClick={() =>
                                void runSensitive(async () => {
                                  const { blob, filename } = await api.downloadBackup(b.name);
                                  await saveFile(blob, filename);
                                  onToast(t('settings.s05.downloadedBakToast', { name: filename }));
                                })
                              }
                            >
                              <Download size={13} /> {t('settings.s05.downloadBtn')}
                            </button>
                            <button
                              className="btn-ghost"
                              onClick={() => {
                                if (isSelected) {
                                  setRestoreTarget(null);
                                } else {
                                  setRestoreTarget(b);
                                  setRestorePass('');
                                  setRestoreStorageKey('');
                                  setRestoreConfirm('');
                                  setShowRestoreCrossKey(false);
                                }
                              }}
                            >
                              <RotateCcw size={13} /> {isSelected ? t('settings.fam.collapseBtn') : t('settings.s05.restoreBtn')}
                            </button>
                            <button
                              className="btn-ghost danger"
                              onClick={() => {
                                if (!window.confirm(t('settings.s05.confirmDeleteBak', { name: b.name }))) return;
                                void runSensitive(async () => {
                                  await api.deleteBackup(b.name);
                                  if (isSelected) setRestoreTarget(null);
                                  await loadAll();
                                  onToast(t('settings.s05.deletedBakToast', { name: b.name }));
                                });
                              }}
                            >
                              <Trash2 size={13} /> {t('vault.deleteBtn')}
                            </button>
                          </div>
                        </div>

                        {isSelected && (
                          <div style={{ background: 'var(--bg)', border: '1px solid var(--line-2)', padding: 12 }}>
                            {!b.restorable_in_web ? (
                              <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
                                <b>{t('settings.s05.ageTitle')}</b>{t('settings.s05.ageDesc')}
                                <div style={{ marginTop: 6 }}>
                                  <code>
                                    curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore --file /var/lib/motely/backups/{b.name} --age-identity ./backup.key
                                  </code>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                  {t('settings.s05.ageAlt1')}<code>age -d -i backup.key {b.name} &gt; restored.db</code>{t('settings.s05.ageAlt2')}<code>restored.db</code>{t('settings.s05.ageAlt3')}
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                                  {t('settings.s05.willOverwrite1')}<code>{b.name}</code>{t('settings.s05.willOverwrite2')}<code>pre-restore-*.db</code>{t('settings.s05.willOverwrite3')}
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                  {(b.kind === 'mbk2' || b.kind === 'mbk1') && (
                                    <input
                                      className="st-input"
                                      type="password"
                                      placeholder={t('settings.s05.restorePassPh')}
                                      value={restorePass}
                                      onChange={(e) => setRestorePass(e.target.value)}
                                      style={{ width: 200 }}
                                    />
                                  )}
                                  <input
                                    className="st-input"
                                    placeholder={t('settings.s05.restoreConfirmPh')}
                                    value={restoreConfirm}
                                    onChange={(e) => setRestoreConfirm(e.target.value)}
                                    style={{ width: 160 }}
                                  />
                                  <button
                                    className="btn-ghost"
                                    onClick={() => setShowRestoreCrossKey((v) => !v)}
                                  >
                                    <Key size={13} /> {showRestoreCrossKey ? t('settings.s05.hideStorageKey') : t('settings.s05.showStorageKey')}
                                  </button>
                                </div>
                                {showRestoreCrossKey && (
                                  <input
                                    className="st-input"
                                    placeholder={t('settings.s05.storageKeyPh')}
                                    value={restoreStorageKey}
                                    onChange={(e) => setRestoreStorageKey(e.target.value)}
                                    style={{ width: '100%' }}
                                  />
                                )}
                                <div>
                                  <button
                                    className="btn-red"
                                    disabled={restoringServer}
                                    onClick={() => {
                                      if ((b.kind === 'mbk2' || b.kind === 'mbk1') && !restorePass.trim()) {
                                        return onToast(t('settings.s05.needRestorePass'));
                                      }
                                      if (restoreConfirm.trim() !== 'RESTORE') {
                                        return onToast(t('settings.s05.needRestoreConfirm'));
                                      }
                                      void runSensitive(async () => {
                                        setRestoringServer(true);
                                        try {
                                          const summary = await api.restoreServerBackup(b.name, {
                                            passphrase: restorePass || undefined,
                                            storage_key_hex: restoreStorageKey || undefined,
                                          });
                                          setLastRestore(summary);
                                          setRestoreTarget(null);
                                          setRestorePass('');
                                          setRestoreStorageKey('');
                                          setRestoreConfirm('');
                                          await loadAll();
                                          onToast(t('settings.s05.restoredToast', {
                                            notes: summary.notes_count,
                                            att: summary.attachments_restored,
                                          }));
                                        } finally {
                                          setRestoringServer(false);
                                        }
                                      });
                                    }}
                                  >
                                    <RotateCcw size={13} /> {restoringServer ? t('settings.s05.restoring') : t('settings.s05.confirmRestoreBtn')}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* 上传本地备份文件恢复 */}
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Upload size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s05.uploadTitle')}<code>.motelybak</code> / <code>.db</code>)</h4>
                <p>{t('settings.s05.uploadDescPre')}<code>install.sh restore</code>{t('settings.s05.uploadDescPost')}</p>
              </div>
              <div className="st-subbox" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="file"
                    accept=".motelybak,.db"
                    onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                    style={{ fontSize: 12 }}
                  />
                  {(!uploadFile || uploadFile.name.endsWith('.motelybak')) && (
                    <input
                      className="st-input"
                      type="password"
                      placeholder={t('settings.s05.uploadPassPh')}
                      value={uploadPass}
                      onChange={(e) => setUploadPass(e.target.value)}
                      style={{ width: 210 }}
                    />
                  )}
                  <input
                    className="st-input"
                    placeholder={t('settings.s05.restoreConfirmPh')}
                    value={uploadConfirm}
                    onChange={(e) => setUploadConfirm(e.target.value)}
                    style={{ width: 155 }}
                  />
                  <button
                    className="btn-ghost"
                    onClick={() => setShowUploadCrossKey((v) => !v)}
                  >
                    <Key size={13} /> {showUploadCrossKey ? t('settings.s05.hideStorageKey') : t('settings.s05.showStorageKey')}
                  </button>
                </div>
                {showUploadCrossKey && (
                  <input
                    className="st-input"
                    placeholder={t('settings.s05.storageKeyPh')}
                    value={uploadStorageKey}
                    onChange={(e) => setUploadStorageKey(e.target.value)}
                    style={{ width: '100%' }}
                  />
                )}
                <div>
                  <button
                    className="btn-red"
                    disabled={restoringUpload}
                    onClick={() => {
                      if (!uploadFile) return onToast(t('settings.s05.needUploadFile'));
                      if (uploadFile.name.endsWith('.motelybak') && !uploadPass.trim()) {
                        return onToast(t('settings.s05.needUploadPass'));
                      }
                      if (uploadConfirm.trim() !== 'RESTORE') {
                        return onToast(t('settings.s05.needRestoreConfirm'));
                      }
                      const fileToRestore = uploadFile;
                      void runSensitive(async () => {
                        setRestoringUpload(true);
                        try {
                          const summary = await api.restoreUploadBackup(
                            fileToRestore,
                            uploadPass || undefined,
                            uploadStorageKey || undefined,
                          );
                          setLastRestore(summary);
                          setUploadFile(null);
                          setUploadPass('');
                          setUploadStorageKey('');
                          setUploadConfirm('');
                          await loadAll();
                          onToast(t('settings.s05.uploadRestoredToast', {
                            notes: summary.notes_count,
                            att: summary.attachments_restored,
                          }));
                        } finally {
                          setRestoringUpload(false);
                        }
                      });
                    }}
                  >
                    <Upload size={13} /> {restoringUpload ? t('settings.s05.uploadingRestore') : t('settings.s05.uploadRestoreBtn')}
                  </button>
                </div>
              </div>
            </div>

            <div className="st-row">
              <span className="st-ico"><Download size={16} /></span>
              <div className="st-main">
                <h4>{t('settings.s05.exportTitle')}</h4>
                <p>{t('settings.s05.exportDescPre')}<code>attachments/</code>{t('settings.s05.exportDescPost')}</p>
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
                        await saveFile(blob, filename);
                        onToast(t('settings.s05.exportedToast', { name: filename }));
                      } finally {
                        setExporting(false);
                      }
                    })
                  }
                >
                  <Download size={13} /> {exporting ? t('settings.s05.packing') : t('settings.s05.exportBtn')}
                </button>
              </div>
            </div>
          </div>
        </div>
        )}
          </>
        )}

        <div className="st-sec">
          <div className="st-head">
            <span>// 06</span> {t('settings.s06.head')}
          </div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>
                  {t('settings.s06.aboutName')} <span className="st-badge">BESPOKE PRIVATE EDITION</span>
                </h4>
                <p>
                  <b>{t('settings.s06.aboutDescPre')}</b>{t('settings.s06.aboutDescPost')}
                </p>
                <p style={{ marginTop: 4 }}>
                  {isZh ? '开发者：李世光' : 'Developer: 李世光'}
                </p>
              </div>
              <div className="st-acts">
                <a
                  className="btn-ghost"
                  href="https://github.com/cuakerlab/Motely"
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={13} /> {t('settings.s06.repoBtn')}
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
