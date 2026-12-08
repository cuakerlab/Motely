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
  isNativeApp,
  PlatformInfo,
  saveFile,
  SessionPersistence,
  UpdateCheckResult,
  UpdateSettings,
  UpdateSettingsPatch,
  UpdateSource,
} from '../platform/bridge';
import {
  buildCreateNotePrompt,
  buildMcpConfigJson,
  buildMcpEndpointUrl,
  copyTextSafely,
  resolvePublicBaseUrl,
} from '../utils/mcpPrompt';
import { buildPublicShareUrl } from '../utils/shareUtils';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function backupKindLabel(kind: string): { text: string; tone?: 'green' | 'red' } {
  switch (kind) {
    case 'mbk2':
      return { text: 'MBK2 全量加密', tone: 'green' };
    case 'mbk1':
      return { text: 'MBK1 数据库加密' };
    case 'age':
      return { text: 'AGE 公钥加密' };
    case 'db':
      return { text: 'SQLCipher 快照' };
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
  onFamilyChanged,
  onTotpChanged,
  onLoggedOut,
  onNeedStepUp,
  onToast,
}: Props) {
  const native = isNativeApp();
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
  const [familyNameInput, setFamilyNameInput] = useState(familyName ?? '我的家庭空间');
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
      onToast(e instanceof Error ? e.message : '加载设置失败');
    }
  }, [onToast, isOwner, currentUser]);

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

  const handleCreateCapture = () => {
    const clean = newCapName.trim();
    if (!clean) return;
    return runSensitive(async () => {
      const res = await api.createCaptureToken(clean);
      setCreatedCapPlain(res.token);
      setNewCapName('');
      await loadAll();
      onToast('速记 Token 已创建（仅显示这一次）');
    });
  };

  const handleCreateMcp = () => {
    const clean = newMcpName.trim() || 'AI MCP Client';
    return runSensitive(async () => {
      const res = await api.createMcpToken(clean);
      setCreatedMcpPlain(res.token);
      setNewMcpName('');
      await loadAll();
      onToast('MCP Token 已创建（仅显示这一次）');
    });
  };

  const famActive = Boolean(familyOverview?.config.enabled ?? familyEnabled);
  const effectiveMe = familyOverview?.me ?? currentUser ?? null;

  const handleSaveProfile = async () => {
    const name = profileDisplayName.trim();
    if (!name) return onToast('显示昵称不能为空');
    setSavingProfile(true);
    try {
      await api.updateMyProfile({ display_name: name, avatar_color: profileColor });
      await loadAll();
      await onFamilyChanged?.();
      onToast('个人名片已更新');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '更新名片失败');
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
          family_name: familyNameInput.trim() || '我的家庭空间',
        });
        await loadAll();
        await onFamilyChanged?.();
        onToast(nextEnabled ? '已开启家庭协作空间' : '已切换回个人独享模式（现有成员账号保留，可随时重新开启）');
      } finally {
        setSavingFamilyConfig(false);
      }
    });

  const handleSaveFamilyName = () =>
    runSensitive(async () => {
      const name = familyNameInput.trim();
      if (!name) return onToast('空间名称不能为空');
      setSavingFamilyConfig(true);
      try {
        await api.updateFamilyConfig({ family_name: name });
        await loadAll();
        await onFamilyChanged?.();
        onToast('家庭空间名称已保存');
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
        const fullUrl = `${publicBaseUrl}${res.join_url}`;
        setCreatedInviteUrl(fullUrl);
        setInviteHint('');
        await loadAll();
        onToast('一次性邀请链接已生成');
      } finally {
        setCreatingInvite(false);
      }
    });

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await api.revokeFamilyInvite(inviteId);
      await loadAll();
      onToast('已撤销邀请链接');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '撤销失败');
    }
  };

  const handleToggleMemberStatus = (member: PublicUserInfo) =>
    runSensitive(async () => {
      const next = member.status === 'active' ? 'disabled' : 'active';
      await api.updateFamilyMemberStatus(member.id, next);
      await loadAll();
      onToast(next === 'disabled' ? `已停用 ${member.display_name}` : `已恢复 ${member.display_name}`);
    });

  const handleResetMemberPassphrase = (member: PublicUserInfo) =>
    runSensitive(async () => {
      if (resetPassInput.trim().length < 8) {
        return onToast('重置口令至少需要 8 位');
      }
      setResettingPass(true);
      try {
        await api.resetFamilyMemberPassphrase(member.id, resetPassInput);
        setResetTargetUserId(null);
        setResetPassInput('');
        onToast(`已重置 ${member.display_name} 的登录口令`);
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
            ? `Motely · 私笺（${familyOverview?.config.family_name || familyName || '家庭协作空间'}）—— 个人私密笔记严格隔离，协作笔记本与中转站仅在家庭成员间加密流转。`
            : 'Motely · 私笺 —— 专为你一人定制的私有加密笔记与零知识金库中心。数据留于自有内网，访问口令与加密资产完全受你掌控。'}
        </p>

        {native && (
          <div className="st-sec">
            <div className="st-head"><span>// 00</span> 客户端与服务器</div>
            <div className="st-card">
              <div className="st-row">
                <span className="st-ico"><Laptop size={16} /></span>
                <div className="st-main">
                  <h4>
                    当前连接：{serverUrl || domain}
                    <span className="st-badge green">
                      {platformInfo ? `${platformInfo.os.toUpperCase()} · ${platformInfo.arch}` : 'NATIVE'}
                    </span>
                  </h4>
                  <p>
                    客户端 v{platformInfo?.version || '0.2.0'}
                    {platformInfo?.shortcut
                      ? ` · 全局速记快捷键 ${platformInfo.shortcut}（${platformInfo.shortcut_registered ? '已启用' : '被系统占用'}）`
                      : ''}
                  </p>
                </div>
                {onSwitchServer && (
                  <div className="st-acts">
                    <button className="btn-ghost" onClick={onSwitchServer}>
                      切换服务器
                    </button>
                  </div>
                )}
              </div>
              {!platformInfo?.is_mobile && onCloseBehaviorChange && (
                <div className="st-row">
                  <span className="st-ico"><Activity size={16} /></span>
                  <div className="st-main">
                    <h4>关闭主窗口时</h4>
                    <p>后台运行可从菜单栏托盘或 Dock 一键唤起，支持 ⌥Space 全局速记。</p>
                  </div>
                  <div className="st-acts">
                    <div className="seg" role="group" aria-label="关闭主窗口行为">
                      {(
                        [
                          { id: 'ask', label: '每次询问' },
                          { id: 'background', label: '后台运行' },
                          { id: 'quit', label: '直接退出' },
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
                    <h4>本地会话存储策略</h4>
                    <p>
                      默认使用 AES-256-GCM 加密保存在本机（自动清理旧明文文件）；切为「仅驻留内存」可立即擦除磁盘会话文件，防止同机高权限 AI 读取，重启客户端后重新登录即可。
                    </p>
                  </div>
                  <div className="st-acts">
                    <div className="seg" role="group" aria-label="本地会话存储策略">
                      {(
                        [
                          { id: 'encrypted_disk', label: '加密落盘' },
                          { id: 'memory_only', label: '仅驻留内存' },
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
                      客户端更新
                      {updateInfo?.has_update && updateInfo.latest_version ? (
                        <span className="st-badge red">NEW v{updateInfo.latest_version}</span>
                      ) : updateInfo && !updateInfo.has_update ? (
                        <span className="st-badge green">已是最新</span>
                      ) : null}
                    </h4>
                    <p>
                      当前版本 v{platformInfo?.version || '0.2.0'}
                      {updateSettings?.skipped_version
                        ? ` · 已跳过 v${updateSettings.skipped_version}`
                        : ' · 支持 Ed25519 签名校验与桌面端一键升级'}
                    </p>
                  </div>
                  <div className="st-acts">
                    {updateSettings?.skipped_version && onUpdateSettingsChange && (
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => void onUpdateSettingsChange({ clear_skipped: true })}
                      >
                        恢复提醒
                      </button>
                    )}
                    {updateInfo?.has_update && onOpenUpdateModal && (
                      <button type="button" className="btn-red" onClick={onOpenUpdateModal}>
                        查看升级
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
                          <Loader2 size={13} className="spin" /> 检查中…
                        </>
                      ) : (
                        <>
                          <RefreshCw size={13} /> 检查更新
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
                      <h4>启动时自动检查新版本</h4>
                      <p>客户端启动并登录后延迟静默检查，仅在发现新版本时于右下角轻提示，不打断写作。</p>
                    </div>
                    <div className="st-acts">
                      <div className="seg" role="group" aria-label="启动自动检查更新">
                        {(
                          [
                            { id: true, label: '开启' },
                            { id: false, label: '关闭' },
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
                      <h4>更新分发源</h4>
                      <p>
                        {updateSettings.source === 'server'
                          ? '从当前已连服务器 /api/updates/latest.json 拉取（可将清单与更新包放于服务端数据目录 updates/ 下）。'
                          : updateSettings.source === 'github'
                            ? '仅从 GitHub Releases 检查最新版与安装包。'
                            : updateSettings.source === 'custom'
                              ? '从自定义 latest.json 清单地址检查与下载签名包。'
                              : '优先检查当前服务器自托管更新目录，未配置时自动回退 GitHub Releases。'}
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
                            保存地址
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="st-acts">
                      <div className="seg" role="group" aria-label="更新分发源">
                        {(
                          [
                            { id: 'auto', label: '自动' },
                            { id: 'server', label: '当前服务器' },
                            { id: 'github', label: 'GitHub' },
                            { id: 'custom', label: '自定义' },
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

        {/* 家庭协作空间 */}
        <div className="st-sec">
          <div className="st-head">
            <span>// F</span> 家庭协作空间（FAMILY EDITION）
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
                    我的身份名片
                    <span className="st-badge">{effectiveMe.role === 'owner' ? '空间管理员' : '家庭成员'}</span>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--faint)', fontWeight: 400 }}>
                      @{effectiveMe.username}
                    </span>
                  </h4>
                  <p>用于在家庭协作笔记、版本历史与中转站文件中标识作者身份。</p>
                </div>
                <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                  <input
                    className="st-input"
                    style={{ width: 140 }}
                    placeholder="显示昵称"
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
                        aria-label={`选择颜色 ${c}`}
                      />
                    ))}
                  </div>
                  <button
                    className="btn-ghost"
                    disabled={savingProfile || !profileDisplayName.trim()}
                    onClick={() => void handleSaveProfile()}
                  >
                    {savingProfile ? '保存中…' : '保存名片'}
                  </button>
                </div>
              </div>
            )}

            {isOwner && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><Users size={16} /></span>
                <div className="st-main">
                  <h4>
                    家庭协作空间开关
                    <span className={`st-badge${famActive ? ' green' : ''}`}>
                      {famActive ? '已开启' : '个人独享模式'}
                    </span>
                  </h4>
                  <p>
                    开启后，可邀请家人朋友注册独立账号；每个人的「私密笔记 / 保险库 / 速记 Token」严格物理隔离，仅显式设为「家庭可读」或「家庭可协作」的笔记与中转站文件对成员可见。随时可关闭退回个人版。
                  </p>
                </div>
                <div className="st-acts">
                  {famActive ? (
                    <button
                      className="btn-ghost danger"
                      disabled={savingFamilyConfig}
                      onClick={() => void handleToggleFamilyEnabled(false)}
                    >
                      退回个人模式
                    </button>
                  ) : (
                    <button
                      className="btn-red"
                      disabled={savingFamilyConfig}
                      onClick={() => void handleToggleFamilyEnabled(true)}
                    >
                      开启家庭协作
                    </button>
                  )}
                </div>

                {famActive && (
                  <div className="st-subbox" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="k-label" style={{ marginRight: 4 }}>空间名称</span>
                    <input
                      className="st-input"
                      style={{ flex: 1, minWidth: 180 }}
                      value={familyNameInput}
                      onChange={(e) => setFamilyNameInput(e.target.value)}
                      placeholder="例如：张家大院 / 我们的私笺"
                    />
                    <button
                      className="btn-ghost"
                      disabled={savingFamilyConfig || !familyNameInput.trim()}
                      onClick={() => void handleSaveFamilyName()}
                    >
                      保存名称
                    </button>
                  </div>
                )}
              </div>
            )}

            {famActive && isOwner && (
              <div className="st-row" style={{ flexWrap: 'wrap' }}>
                <span className="st-ico"><UserPlus size={16} /></span>
                <div className="st-main">
                  <h4>生成成员邀请链接（一次性有效）</h4>
                  <p>家人打开链接后自行设定用户名与独立登录口令，服务端仅存 Argon2id 哈希与加密邀请凭证。</p>
                </div>
                <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                  <input
                    className="st-input"
                    style={{ width: 150 }}
                    placeholder="备注称呼（可选，如 妈妈）"
                    value={inviteHint}
                    onChange={(e) => setInviteHint(e.target.value)}
                  />
                  <select
                    className="st-input"
                    style={{ width: 100 }}
                    value={inviteTtlHours}
                    onChange={(e) => setInviteTtlHours(Number(e.target.value))}
                  >
                    <option value={24}>24 小时</option>
                    <option value={72}>3 天</option>
                    <option value={168}>7 天</option>
                  </select>
                  <button
                    className="btn-red"
                    disabled={creatingInvite}
                    onClick={() => void handleCreateInvite()}
                  >
                    <Plus size={13} /> {creatingInvite ? '生成中…' : '生成邀请'}
                  </button>
                </div>

                {createdInviteUrl && (
                  <div className="st-subbox fam-invite-url-box">
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      邀请链接已就绪（请发送给受邀家人，使用后立即失效）：
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <code className="mono" style={{ flex: 1, wordBreak: 'break-all', fontSize: 11.5 }}>
                        {createdInviteUrl}
                      </code>
                      <button
                        className="btn-ghost"
                        onClick={async () => {
                          const ok = await copyTextSafely(createdInviteUrl);
                          onToast(ok ? '已复制邀请链接' : '复制失败，请手动选中复制');
                        }}
                      >
                        <Copy size={12} /> 复制链接
                      </button>
                      <button className="btn-ghost" onClick={() => setCreatedInviteUrl(null)}>
                        收起
                      </button>
                    </div>
                  </div>
                )}

                {familyOverview && familyOverview.invites.length > 0 && (
                  <div className="st-subbox">
                    <div className="k-label" style={{ marginBottom: 6 }}>
                      邀请记录（{familyOverview.invites.length}）
                    </div>
                    {familyOverview.invites.map((inv) => {
                      const used = Boolean(inv.used_by);
                      const expired = !used && inv.expires_at <= Math.floor(Date.now() / 1000);
                      return (
                        <div key={inv.id} className="fam-invite-row">
                          <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                            {inv.display_hint || '家庭成员邀请'}
                          </span>
                          <span className={`st-badge${used ? ' green' : expired ? ' red' : ''}`}>
                            {used ? '已使用' : expired ? '已过期' : '待加入'}
                          </span>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--faint)', flex: 1 }}>
                            过期：{new Date(inv.expires_at * 1000).toLocaleString()}
                          </span>
                          {!used && (
                            <button
                              className="btn-ghost danger"
                              style={{ height: 26, fontSize: 11 }}
                              onClick={() => void handleRevokeInvite(inv.id)}
                            >
                              撤销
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
                  <h4>家庭成员列表（{familyOverview.members.length} 人）</h4>
                  <p>{isOwner ? '管理员可随时停用成员会话或为其重置遗忘的口令。' : '仅列出本空间已加入成员的公开名片信息。'}</p>
                </div>
                <div className="st-subbox">
                  {familyOverview.members.map((m) => (
                    <div key={m.id} className="fam-member-row">
                      <span className="member-avatar-dot" style={{ background: m.avatar_color || '#c43b2a' }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b>{m.display_name}</b>
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--faint)' }}>@{m.username}</span>
                          <span className="st-badge">{m.role === 'owner' ? '管理员' : '成员'}</span>
                          {m.totp_enabled && <span className="st-badge green">TOTP</span>}
                          {m.status !== 'active' && <span className="st-badge red">已停用</span>}
                        </div>
                      </div>
                      {isOwner && m.role !== 'owner' && (
                        <div className="st-acts" style={{ flexWrap: 'wrap' }}>
                          <button
                            className={`btn-ghost${m.status === 'active' ? ' danger' : ''}`}
                            style={{ height: 28, fontSize: 11.5 }}
                            onClick={() => void handleToggleMemberStatus(m)}
                          >
                            {m.status === 'active' ? '停用' : '恢复'}
                          </button>
                          <button
                            className="btn-ghost"
                            style={{ height: 28, fontSize: 11.5 }}
                            onClick={() => {
                              setResetTargetUserId((prev) => (prev === m.id ? null : m.id));
                              setResetPassInput('');
                            }}
                          >
                            重置口令
                          </button>
                        </div>
                      )}
                      {isOwner && resetTargetUserId === m.id && (
                        <div style={{ width: '100%', display: 'flex', gap: 8, marginTop: 8 }}>
                          <input
                            type="password"
                            className="st-input"
                            style={{ flex: 1 }}
                            placeholder={`为 ${m.display_name} 设置新口令（至少 8 位）`}
                            value={resetPassInput}
                            onChange={(e) => setResetPassInput(e.target.value)}
                          />
                          <button
                            className="btn-red"
                            style={{ height: 32 }}
                            disabled={resettingPass || resetPassInput.trim().length < 8}
                            onClick={() => void handleResetMemberPassphrase(m)}
                          >
                            确认重置
                          </button>
                          <button
                            className="btn-ghost"
                            style={{ height: 32 }}
                            onClick={() => {
                              setResetTargetUserId(null);
                              setResetPassInput('');
                            }}
                          >
                            取消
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

        {/* AI / MCP 远程接入 */}
        <div className="st-sec">
          <div className="st-head"><span>// MCP</span> AI 笔记协作与最小权限接入</div>
          <div className="st-card">
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Sparkles size={16} /></span>
              <div className="st-main">
                <h4>远程 MCP 服务端点</h4>
                <p>
                  端点：<code>POST {mcpEndpointUrl}</code>。AI 仅允许<b>新建笔记</b>（并在新建笔记内自由编辑），以及编辑你明确分享了<b>单篇 AI 协作链接</b>的笔记；严禁读取/搜索其他私人笔记、严禁删除笔记、严禁访问 E2EE 上锁笔记与保险库，AI 创建或编辑的笔记将自动打上 <code>#AI</code> 标签。
                </p>
              </div>
              <div className="st-acts">
                <button
                  className="btn-ghost"
                  onClick={async () => {
                    const prompt = buildCreateNotePrompt({ baseUrl: publicBaseUrl });
                    await copyTextSafely(prompt);
                    onToast('已复制「AI 创建笔记提示词」（含 MCP 链接）');
                  }}
                >
                  <Copy size={13} /> 复制 AI 创建提示词
                </button>
              </div>
            </div>

            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><Key size={16} /></span>
              <div className="st-main">
                <h4>MCP 接入 Token <span className="st-badge">STEP-UP 保护</span></h4>
                <p>为 Claude、Cursor、Codex、Antigravity 等受信任客户端生成专属访问令牌（生成需输入主访问口令确认）。</p>
              </div>
              <div className="st-acts">
                <input
                  className="st-input"
                  placeholder="客户端名称，如 Cursor / Claude"
                  value={newMcpName}
                  onChange={(e) => setNewMcpName(e.target.value)}
                />
                <button className="btn-red" onClick={() => void handleCreateMcp()}>
                  <Plus size={13} /> 生成 Token
                </button>
              </div>
              {createdMcpPlain && (
                <div className="st-subbox">
                  <div className="mono" style={{ fontSize: 12 }}>
                    MCP Token（仅显示这一次，请勿分享到公共聊天或提示词中）：<b>{createdMcpPlain}</b>
                  </div>
                  <pre className="st-codebox">{buildMcpConfigJson(publicBaseUrl, createdMcpPlain)}</pre>
                  <div className="st-acts" style={{ marginTop: 10 }}>
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        await copyTextSafely(createdMcpPlain);
                        onToast('已复制 MCP Token（请妥善保管）');
                      }}
                    >
                      <Copy size={12} /> 复制 Token
                    </button>
                    <button
                      className="btn-red"
                      onClick={async () => {
                        await copyTextSafely(buildMcpConfigJson(publicBaseUrl, createdMcpPlain));
                        onToast('已复制 MCP 客户端配置 JSON');
                      }}
                    >
                      <Copy size={12} /> 复制客户端 JSON
                    </button>
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        const prompt = buildCreateNotePrompt({ baseUrl: publicBaseUrl });
                        await copyTextSafely(prompt);
                        onToast('已复制安全提示词（不含明文 Token）');
                      }}
                    >
                      <Sparkles size={12} /> 复制无 Token 创建提示词
                    </button>
                  </div>
                </div>
              )}
            </div>

            {mcpTokens.map((t) => (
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
                      await api.deleteMcpToken(t.id);
                      await loadAll();
                      onToast('已吊销 MCP Token');
                    }}
                  >
                    <Trash2 size={13} /> 吊销
                  </button>
                </div>
              </div>
            ))}

            <div className="st-row">
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>已授权 AI 协作的笔记（{mcpGrants.length}）</h4>
                <p>仅这里列出的笔记可被 MCP 读取或编辑；单篇协作链接默认 24 小时过期且首次使用后锁定到当前客户端 Token。</p>
              </div>
              {mcpGrants.some((g) => g.source === 'shared_link') && (
                <div className="st-acts">
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      const res = await api.revokeAllMcpGrants();
                      await loadAll();
                      onToast(`已一键撤销 ${res.revoked} 条 AI 协作链接`);
                    }}
                  >
                    <Trash2 size={13} /> 一键撤销全部协作链接
                  </button>
                </div>
              )}
            </div>

            {mcpGrants.length === 0 ? (
              <div className="nl-empty" style={{ padding: '20px 16px' }}>
                暂无生效中的 AI 协作笔记授权
              </div>
            ) : (
              mcpGrants.map((g) => (
                <div key={g.id} className="st-row">
                  <span className="st-ico"><Sparkles size={14} /></span>
                  <div className="st-main">
                    <h4>
                      {g.note_title || '无标题'}{' '}
                      <span className={`st-badge${g.source === 'shared_link' ? ' green' : ''}`}>
                        {g.source === 'shared_link' ? '协作链接授权' : 'AI 新建'}
                      </span>
                      {g.source === 'shared_link' && (
                        <span className="st-badge">
                          {g.mcp_token_id ? '已绑定客户端' : '待首次绑定'}
                        </span>
                      )}
                    </h4>
                    <p className="mono" style={{ fontSize: 11 }}>
                      ID: {g.note_id} · 创建于 {new Date(g.created_at).toLocaleString()}
                      {g.expires_at ? ` · 过期于 ${new Date(g.expires_at).toLocaleString()}` : ''}
                      {g.last_used_at ? ` · 最近编辑 ${new Date(g.last_used_at).toLocaleString()}` : ''}
                    </p>
                  </div>
                  <div className="st-acts">
                    <button
                      className="btn-ghost danger"
                      onClick={async () => {
                        await api.revokeMcpGrant(g.id);
                        await loadAll();
                        onToast('已撤销该笔记的 AI 协作授权');
                      }}
                    >
                      <Trash2 size={13} /> 撤销
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 公开只读分享链接总览 */}
        <div className="st-sec">
          <div className="st-head"><span>// SHARE</span> 生效中的公开分享（{shares.length}）</div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Globe size={16} /></span>
              <div className="st-main">
                <h4>免鉴权公开分享管理</h4>
                <p>访客无需登录即可只读访问下述笔记及对应笔记内的非加密图片；其他未分享笔记与图片始终受到鉴权隔离。</p>
              </div>
            </div>
            {shares.length === 0 ? (
              <div className="nl-empty" style={{ padding: '20px 16px' }}>
                暂无生效中的公开分享链接
              </div>
            ) : (
              shares.map((s) => {
                const url = buildPublicShareUrl(publicBaseUrl, s.token);
                return (
                  <div key={s.id} className="st-row">
                    <span className="st-ico"><Share2 size={14} /></span>
                    <div className="st-main">
                      <h4>
                        {s.note_title || '无标题'}{' '}
                        <span className="st-badge green">免鉴权只读</span>
                      </h4>
                      <p className="mono" style={{ fontSize: 11 }}>
                        创建于 {new Date(s.created_at).toLocaleString()}
                        {s.expires_at ? ` · 过期于 ${new Date(s.expires_at).toLocaleString()}` : ' · 永久有效'}
                      </p>
                    </div>
                    <div className="st-acts">
                      <button
                        className="btn-ghost"
                        onClick={async () => {
                          const ok = await copyTextSafely(url);
                          onToast(ok ? '已复制公开分享链接' : '复制失败，请检查剪贴板权限');
                        }}
                      >
                        <Copy size={13} /> 复制链接
                      </button>
                      <button
                        className="btn-ghost danger"
                        onClick={async () => {
                          await api.revokeShareById(s.id);
                          await loadAll();
                          onToast('已停止公开分享');
                        }}
                      >
                        <Trash2 size={13} /> 停止分享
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
          <div className="st-head"><span>// 04</span> 审计日志（最近 50 条）</div>
          <div className="st-card">
            {auditList.length === 0 ? (
              <div className="nl-empty">暂无审计记录</div>
            ) : (
              auditList.map((a) => (
                <div key={a.id} className="st-row st-audit-row" style={{ paddingBlock: 10 }}>
                  <span className="mono st-audit-time" style={{ fontSize: 11.5, color: 'var(--faint)', width: 150, flex: 'none' }}>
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
        {/* 05 数据自检、备份与恢复（仅管理员） */}
        {isOwner && (
        <div className="st-sec">
          <div className="st-head"><span>// 05</span> 数据自检、备份与恢复</div>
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
                  disabled={verifyingBlobs}
                  onClick={async () => {
                    setVerifyingBlobs(true);
                    try {
                      const rep = await api.verifyBlobs();
                      setBlobVerifyReport(rep);
                      if (rep.failed.length === 0) {
                        onToast(`全量校验通过：共验证 ${rep.ok_count} 个加密文件`);
                      } else {
                        onToast(`发现 ${rep.failed.length} 个损坏或异常文件`);
                      }
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : '全量文件校验失败');
                    } finally {
                      setVerifyingBlobs(false);
                    }
                  }}
                >
                  {verifyingBlobs ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
                  {verifyingBlobs ? '校验中…' : '深度校验全部文件'}
                </button>
                <button
                  className="btn-ghost"
                  onClick={async () => {
                    const [doc, baks] = await Promise.all([api.doctor(), api.listBackups()]);
                    setDoctor(doc);
                    setBackups(baks);
                    onToast('已完成存储健康自检');
                  }}
                >
                  <RefreshCw size={13} /> 刷新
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
                      ? `全部 ${blobVerifyReport.ok_count} 个加密存储文件已通过 AEAD + SHA-256 逐块完整性校验`
                      : `检测到 ${blobVerifyReport.failed.length} 个完整性异常文件`}
                  </span>
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--faint)' }}>
                    附件 {blobVerifyReport.attachments_checked} · 中转站 {blobVerifyReport.drop_files_checked}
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
                <h4>创建全量加密备份（<code>.motelybak</code>）</h4>
                <p>使用独立口令（Argon2id + AES-256-GCM）加密打包数据库与全部加密附件；绝不含 <code>storage.key</code>，请另行离线保管存储密钥。</p>
              </div>
              <div className="st-subbox" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="st-input"
                    type="password"
                    placeholder="独立备份口令（至少 12 位）"
                    value={bakPass}
                    onChange={(e) => setBakPass(e.target.value)}
                    style={{ width: 210 }}
                  />
                  <input
                    className="st-input"
                    type="password"
                    placeholder="再次输入确认口令"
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
                    包含附件（全量备份）
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn-ghost"
                    disabled={creatingBak}
                    onClick={() => {
                      if (bakPass.trim().length < 12) return onToast('备份口令至少需要 12 位');
                      if (bakPass !== bakPass2) return onToast('两次输入的备份口令不一致');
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
                          onToast(`已创建加密备份 ${res.file.name}`);
                        } finally {
                          setCreatingBak(false);
                        }
                      });
                    }}
                  >
                    <Plus size={13} /> {creatingBak ? '打包中…' : '创建并保存到服务器'}
                  </button>
                  <button
                    className="btn-red"
                    disabled={creatingBak}
                    onClick={() => {
                      if (bakPass.trim().length < 12) return onToast('备份口令至少需要 12 位');
                      if (bakPass !== bakPass2) return onToast('两次输入的备份口令不一致');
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
                          onToast(`已生成并下载 ${filename}`);
                        } finally {
                          setCreatingBak(false);
                        }
                      });
                    }}
                  >
                    <Download size={13} /> {creatingBak ? '打包中…' : '创建并下载到本地'}
                  </button>
                </div>
              </div>
            </div>

            {/* 最近恢复结果提示 */}
            {lastRestore && (
              <div className="st-row">
                <div className="st-subbox" style={{ marginTop: 0, borderStyle: 'solid', borderColor: 'var(--green)' }}>
                  <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 4 }}>
                    已从 {lastRestore.restored_from}（{lastRestore.format.toUpperCase()}）完成恢复
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
                    恢复了 {lastRestore.notes_count} 篇笔记、{lastRestore.locked_notes_count} 篇私密笔记、
                    {lastRestore.vault_items_count} 条保险库条目、{lastRestore.attachments_restored} 个附件。
                    恢复前已自动留底快照：<code>{lastRestore.pre_restore_snapshot}</code>
                    {lastRestore.storage_key_updated ? '；服务器 storage.key 已同步更新。' : '。'}
                    如恢复了历史口令或旧会话，请刷新页面重新登录。
                  </div>
                </div>
              </div>
            )}

            {/* 服务器备份列表 */}
            <div className="st-row" style={{ flexWrap: 'wrap' }}>
              <span className="st-ico"><RotateCcw size={16} /></span>
              <div className="st-main">
                <h4>服务器备份与一键恢复（<code>data/backups/</code>，共 {backups.length} 份）</h4>
                <p>恢复前系统会自动把当前状态留底为 <code>pre-restore-*.db</code>，校验通过后在线原子切换。</p>
              </div>
              <div className="st-subbox" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {backups.length === 0 ? (
                  <div className="nl-empty" style={{ padding: '8px 0' }}>暂无服务器备份文件</div>
                ) : (
                  backups.map((b) => {
                    const badge = backupKindLabel(b.kind);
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
                              {formatBytes(b.size)} · {new Date(b.modified_at).toLocaleString()}
                            </div>
                          </div>
                          <div className="st-acts">
                            <button
                              className="btn-ghost"
                              onClick={() =>
                                void runSensitive(async () => {
                                  const { blob, filename } = await api.downloadBackup(b.name);
                                  await saveFile(blob, filename);
                                  onToast(`已下载 ${filename}`);
                                })
                              }
                            >
                              <Download size={13} /> 下载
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
                              <RotateCcw size={13} /> {isSelected ? '收起' : '恢复'}
                            </button>
                            <button
                              className="btn-ghost danger"
                              onClick={() => {
                                if (!window.confirm(`确认删除服务器备份 ${b.name}？此操作不可撤回。`)) return;
                                void runSensitive(async () => {
                                  await api.deleteBackup(b.name);
                                  if (isSelected) setRestoreTarget(null);
                                  await loadAll();
                                  onToast(`已删除 ${b.name}`);
                                });
                              }}
                            >
                              <Trash2 size={13} /> 删除
                            </button>
                          </div>
                        </div>

                        {isSelected && (
                          <div style={{ background: 'var(--bg)', border: '1px solid var(--line-2)', padding: 12 }}>
                            {!b.restorable_in_web ? (
                              <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
                                <b>.age 备份</b> 由你的离线私钥加密，服务器不保留该私钥。请在服务器终端使用离线私钥恢复：
                                <div style={{ marginTop: 6 }}>
                                  <code>
                                    curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore --file /var/lib/motely/backups/{b.name} --age-identity ./backup.key
                                  </code>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                  或在本机用 <code>age -d -i backup.key {b.name} &gt; restored.db</code> 解密后，在下方“上传本地备份恢复”上传 <code>restored.db</code>。
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                                  即将用 <code>{b.name}</code> 覆盖当前数据库（先自动留底 <code>pre-restore-*.db</code>）。
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                  {(b.kind === 'mbk2' || b.kind === 'mbk1') && (
                                    <input
                                      className="st-input"
                                      type="password"
                                      placeholder="备份加密口令"
                                      value={restorePass}
                                      onChange={(e) => setRestorePass(e.target.value)}
                                      style={{ width: 200 }}
                                    />
                                  )}
                                  <input
                                    className="st-input"
                                    placeholder="输入 RESTORE 确认"
                                    value={restoreConfirm}
                                    onChange={(e) => setRestoreConfirm(e.target.value)}
                                    style={{ width: 160 }}
                                  />
                                  <button
                                    className="btn-ghost"
                                    onClick={() => setShowRestoreCrossKey((v) => !v)}
                                  >
                                    <Key size={13} /> {showRestoreCrossKey ? '隐藏 storage.key' : '跨机恢复填写原 storage.key'}
                                  </button>
                                </div>
                                {showRestoreCrossKey && (
                                  <input
                                    className="st-input"
                                    placeholder="原服务器 64 位 Hex storage.key（同机恢复请留空）"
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
                                        return onToast('请输入备份加密口令');
                                      }
                                      if (restoreConfirm.trim() !== 'RESTORE') {
                                        return onToast('请输入大写的 RESTORE 确认恢复');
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
                                          onToast(`已恢复 ${summary.notes_count} 篇笔记与 ${summary.attachments_restored} 个附件`);
                                        } finally {
                                          setRestoringServer(false);
                                        }
                                      });
                                    }}
                                  >
                                    <RotateCcw size={13} /> {restoringServer ? '恢复中…' : '确认立即恢复'}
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
                <h4>上传本地备份文件恢复（<code>.motelybak</code> / <code>.db</code>）</h4>
                <p>从本地电脑上传备份文件执行恢复；若备份超过 50MB 遇反代体积限制，可在服务器终端运行 <code>install.sh restore</code>。</p>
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
                      placeholder="备份口令（.db 文件可留空）"
                      value={uploadPass}
                      onChange={(e) => setUploadPass(e.target.value)}
                      style={{ width: 210 }}
                    />
                  )}
                  <input
                    className="st-input"
                    placeholder="输入 RESTORE 确认"
                    value={uploadConfirm}
                    onChange={(e) => setUploadConfirm(e.target.value)}
                    style={{ width: 155 }}
                  />
                  <button
                    className="btn-ghost"
                    onClick={() => setShowUploadCrossKey((v) => !v)}
                  >
                    <Key size={13} /> {showUploadCrossKey ? '隐藏 storage.key' : '跨机恢复填写原 storage.key'}
                  </button>
                </div>
                {showUploadCrossKey && (
                  <input
                    className="st-input"
                    placeholder="原服务器 64 位 Hex storage.key（同机恢复请留空）"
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
                      if (!uploadFile) return onToast('请先选择本地备份文件');
                      if (uploadFile.name.endsWith('.motelybak') && !uploadPass.trim()) {
                        return onToast('恢复 .motelybak 需要输入备份口令');
                      }
                      if (uploadConfirm.trim() !== 'RESTORE') {
                        return onToast('请输入大写的 RESTORE 确认恢复');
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
                          onToast(`上传恢复完成：${summary.notes_count} 篇笔记，${summary.attachments_restored} 个附件`);
                        } finally {
                          setRestoringUpload(false);
                        }
                      });
                    }}
                  >
                    <Upload size={13} /> {restoringUpload ? '上传并恢复中…' : '上传并恢复'}
                  </button>
                </div>
              </div>
            </div>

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
                        await saveFile(blob, filename);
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
        )}

        <div className="st-sec">
          <div className="st-head">
            <span>// 06</span> 关于 Motely · 私笺
          </div>
          <div className="st-card">
            <div className="st-row">
              <span className="st-ico"><Shield size={16} /></span>
              <div className="st-main">
                <h4>
                  Motely · 私笺 <span className="st-badge">BESPOKE PRIVATE EDITION</span>
                </h4>
                <p>
                  <b>CuakerLab（歘客实验室）出品</b> · 专为你一人而设的私有加密笺簿与零知识金库，数据留于内网，思想只归自己。
                </p>
              </div>
              <div className="st-acts">
                <a
                  className="btn-ghost"
                  href="https://github.com/cuakerlab/Motely"
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={13} /> 开源仓库
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
