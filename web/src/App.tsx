import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Book,
  CheckCircle2,
  Clock,
  CloudOff,
  CloudUpload,
  Download,
  Eye,
  Inbox,
  KeyRound,
  Loader2,
  Lock,
  Menu,
  Moon,
  MoreHorizontal,
  PanelLeft,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Share2,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Unlock,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import {
  api,
  AttachmentMeta,
  AuthStatus,
  HealthInfo,
  HttpStatusError,
  isNetworkError,
  ConflictError,
  DecryptedVaultItem,
  DropFile,
  Note,
  NoteGroup,
  Notebook,
  NoteSummary,
  setUnauthorizedHandler,
  subscribeInFlightRequests,
  TagCount,
  UnauthorizedError,
  VaultKeysResponse,
} from './api/client';
import {
  decryptBinary,
  decryptNotePayload,
  decryptVaultRecord,
  encryptBinary,
  encryptNotePayload,
} from './crypto/vaultCrypto';
import { LanguageToggle, tGlobal, useI18n } from './i18n';
import {
  cachePlainNote,
  clearAllOfflineCache,
  enqueueOutbox,
  listOutbox,
  loadCachedNote,
  loadGroupsCache,
  loadNotebooksCache,
  loadNotesListCache,
  loadSyncCursor,
  removeCachedNote,
  saveGroupsCache,
  saveNotebooksCache,
  saveNotesListCache,
  SyncCursorState,
} from './offline/offlineCache';
import { runIncrementalSync } from './offline/syncEngine';
import {
  getSyncIntervalSecs,
  setSyncIntervalSecs,
} from './offline/syncSettings';
import { BrandLogo } from './components/BrandLogo';
import { CodeMirrorEditor, CodeMirrorHandle } from './components/CodeMirrorEditor';
import { CommandPalette } from './components/CommandPalette';
import { GroupTree } from './components/GroupTree';
import { GroupNameModal } from './components/GroupNameModal';
import { TitleHintModal } from './components/TitleHintModal';
import { ConnectingView } from './components/ConnectingView';
import { DropView } from './components/DropView';
import { HistoryModal } from './components/HistoryModal';
import { ImageLightbox, type LightboxPayload } from './components/ImageLightbox';
import { LoginView } from './components/LoginView';
import { MarkdownPreview } from './components/MarkdownPreview';
import { NoteContextMenu } from './components/NoteContextMenu';
import { NoteListItem } from './components/NoteListItem';
import { QuickCaptureModal } from './components/QuickCaptureModal';
import { SendToNoteModal, type SendToNoteTarget } from './components/SendToNoteModal';
import {
  computeNoteHash,
  createDraftNoteId,
  dedupeNoteSummaries,
  DraftNoteRegistry,
  insertPendingNotesRespectingPinned,
  isDraftNoteId,
  NoteSaveCoordinator,
  noteTitleHint,
  replaceDraftWithRealSummary,
  resolveLockedNoteTitle,
  SaveSnapshot,
} from './utils/noteSaveEngine';
import {
  clearAllImageCaches,
  clearE2eeImageCache,
  getCachedE2eeImageUrl,
} from './utils/imageCache';
import {
  buildCollaborateNotePrompt,
  buildCreateNotePrompt,
  buildNoteCollaborateLink,
  copyTextSafely,
  resolvePublicBaseUrl,
} from './utils/mcpPrompt';
import { DemoBanner } from './components/DemoBanner';
import { ServerConnectView } from './components/ServerConnectView';
import { SettingsView } from './components/SettingsView';
import { PrivacyModal } from './components/PrivacyModal';
import { SetupView } from './components/SetupView';
import { ShareModal } from './components/ShareModal';
import { StepUpModal } from './components/StepUpModal';
import { UpdateModal } from './components/UpdateModal';
import { UploadProgressModal } from './components/UploadProgressModal';
import { VaultUnlockModal } from './components/VaultUnlockModal';
import { VaultView } from './components/VaultView';
import { dispatchGlobalUploadProgress, downloadVerifiedBytes } from './utils/transferEngine';
import {
  checkAppUpdate,
  clearNativeSession,
  clearServerUrl,
  CloseBehavior,
  copySecretWithTtl,
  getPlatformInfo,
  getUpdateSettings,
  hideMainWindow,
  installAppUpdate,
  isDesktopApp,
  isLocalOfflineMode,
  isNativeApp,
  setSystemBarStyle,
  nativeClearSharedFiles,
  nativePeekSharedFiles,
  nativeUploadSharedFiles,
  openExternalUrl,
  PendingSharedFile,
  PlatformInfo,
  quitNativeApp,
  saveFile,
  SessionPersistence,
  setCloseBehavior,
  setSessionPersistence,
  setUpdateSettings,
  startWindowDrag,
  toggleWindowMaximize,
  UpdateCheckResult,
  UpdateProgressEvent,
  UpdateSettings,
  UpdateSettingsPatch,
} from './platform/bridge';

type FilterState =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'nb'; value: string }
  /** 二级分组筛选；`notebook` 为父级笔记本，分组被删时标题用它兜底 */
  | { type: 'group'; value: string; notebook: string }
  | { type: 'tag'; value: string }
  | { type: 'trash' }
  | { type: 'vault' }
  | { type: 'drop' }
  | { type: 'settings' };

const SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

// 慢请求超过该阈值再展示骨架屏，快请求与缓存命中直接秒开不闪烁
const NOTE_SKELETON_DELAY_MS = 120;
const NOTE_MEM_CACHE_MAX = 120;

// 与后端 motely_core::MAX_NOTEBOOK_NAME_CHARS 对齐
const MAX_NOTEBOOK_NAME_CHARS = 40;

function fmtTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return tGlobal('app.justNow');
  if (diff < 3_600_000) return tGlobal('app.minsAgo', { count: Math.floor(diff / 60_000) });
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return tGlobal('app.todayAt', { time });
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function extractAttachmentShas(md: string): string[] {
  const out = new Set<string>();
  const re = /attachment:\/\/([a-f0-9]{64})/g;
  for (const m of md.matchAll(re)) out.add(m[1]);
  return [...out];
}

/** 系统分享新建笔记时的默认标题 */
function sharedNoteTitle(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return tGlobal('app.shareBatchName', { time });
}

function EditorSkeleton({ label }: { label: string }) {
  return (
    <div className="ed-inner ed-skeleton" aria-busy="true" aria-label={tGlobal('app.loadingNoteAria')}>
      <div className="ed-skeleton-pill">
        <Loader2 size={14} className="spin" />
        <span>{label}</span>
      </div>
      <div className="sk-line sk-ed-title" />
      <div className="sk-line sk-ed-meta" />
      <div className="sk-line sk-ed-p" style={{ width: '92%' }} />
      <div className="sk-line sk-ed-p" style={{ width: '78%' }} />
      <div className="sk-line sk-ed-p" style={{ width: '86%' }} />
      <div className="sk-line sk-ed-p" style={{ width: '64%' }} />
      <div className="sk-line sk-ed-block" />
    </div>
  );
}

export function App() {
  const { locale, t, notebookLabel } = useI18n();
  const [platformReady, setPlatformReady] = useState(!isNativeApp());
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo | null>(null);
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const [syncIntervalSecs, setSyncIntervalSecsState] = useState(() => getSyncIntervalSecs());
  const [switchingServer, setSwitchingServer] = useState(false);
  const [hasOfflineCache, setHasOfflineCache] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connectLatencyMs, setConnectLatencyMs] = useState<number | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [demoInfo, setDemoInfo] = useState<HealthInfo | null>(null);
  const [dark, setDark] = useState(() => localStorage.getItem('motely-theme') === 'dark');
  const [zen, setZen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'list' | 'editor'>('list');
  const [online, setOnline] = useState(true);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [groups, setGroups] = useState<NoteGroup[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [filter, setFilter] = useState<FilterState>({ type: 'all' });
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [trashList, setTrashList] = useState<NoteSummary[]>([]);
  const [activeNote, setActiveNote] = useState<Note | null>(null);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [saveState, setSaveState] = useState('READY');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error' | 'offline'>('idle');
  const [savedPulse, setSavedPulse] = useState(false);
  const [conflictVer, setConflictVer] = useState<number | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);

  const [localAtts, setLocalAtts] = useState<Record<string, AttachmentMeta>>({});
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    body_md: string;
    is_locked: boolean;
  } | null>(null);
  const [stepUpRetry, setStepUpRetry] = useState<(() => Promise<void>) | null>(null);
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null);
  const [sendToNoteFile, setSendToNoteFile] = useState<DropFile | null>(null);
  const [e2eeDropConfirm, setE2eeDropConfirm] = useState<{
    fileName: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const [toastState, setToastState] = useState<{
    id: number;
    msg: string;
    action?: { label: string; onClick: () => void };
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(0);
  const [dragOver, setDragOver] = useState(false);

  // M3: Vault 零知识内存状态
  const [vaultMeta, setVaultMeta] = useState<VaultKeysResponse | null>(null);
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null);
  const [vaultItems, setVaultItems] = useState<DecryptedVaultItem[]>([]);
  const [vaultIdleLeftSec, setVaultIdleLeftSec] = useState(300);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [vaultFocusItemId, setVaultFocusItemId] = useState<string | null>(null);
  const [secretPickOpen, setSecretPickOpen] = useState(false);
  const [lockedNoteDecryptErr, setLockedNoteDecryptErr] = useState<string | null>(null);

  // M5/M6: 快速速记弹窗、离线待发队列与增量同步状态
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [outboxCount, setOutboxCount] = useState(0);
  const [syncCursor, setSyncCursor] = useState<SyncCursorState>({
    noteCursor: 0,
    vaultCursor: 0,
    groupCursor: 0,
    lastSyncedAt: 0,
  });
  const [syncing, setSyncing] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [closeBehavior, setCloseBehaviorState] = useState<CloseBehavior>('ask');
  const [sessionPersistence, setSessionPersistenceState] =
    useState<SessionPersistence>('encrypted_disk');
  const [closePromptOpen, setClosePromptOpen] = useState(false);
  const [closeRemember, setCloseRemember] = useState(true);
  const [uploadInFlight, setUploadInFlight] = useState(false);
  const [updateSettings, setUpdateSettingsState] = useState<UpdateSettings | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateBannerVisible, setUpdateBannerVisible] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const autoCheckedOnceRef = useRef(false);
  const [showGlobalProgress, setShowGlobalProgress] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [openingNoteId, setOpeningNoteId] = useState<string | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; note: NoteSummary } | null>(null);
  const [swipedNoteId, setSwipedNoteId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<NoteSummary | null>(null);
  const [dropCount, setDropCount] = useState<number>(0);
  const [dropRefresh, setDropRefresh] = useState<number>(0);
  const [pendingSharedFiles, setPendingSharedFiles] = useState<PendingSharedFile[]>([]);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 900px)').matches);
  const filterTypeRef = useRef<FilterState['type']>(filter.type);
  filterTypeRef.current = filter.type;
  const pendingShareOpenRef = useRef<boolean>(false);
  pendingShareOpenRef.current = pendingSharedFiles.length > 0;
  const shareUploadingRef = useRef<boolean>(false);

  const cmRef = useRef<CodeMirrorHandle>(null);
  const edScrollRef = useRef<HTMLDivElement>(null);
  const openSeqRef = useRef(0);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingVaultActionRef = useRef<((vk: CryptoKey, items: DecryptedVaultItem[]) => void) | null>(null);
  const isFlushingRef = useRef(false);
  const syncNowRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const initialUrlNoteIdRef = useRef<string | null>(null);
  const urlInitCheckedRef = useRef(false);
  if (!urlInitCheckedRef.current && typeof window !== 'undefined') {
    urlInitCheckedRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    const noteParam = sp.get('note')?.trim() || '';
    if (noteParam) {
      initialUrlNoteIdRef.current = noteParam;
    }
    if (sp.has('note') || sp.has('ai_grant')) {
      sp.delete('note');
      sp.delete('ai_grant');
      const nextQs = sp.toString();
      const nextUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }
  }
  const saveCoordRef = useRef(new NoteSaveCoordinator());
  const draftRegistryRef = useRef(new DraftNoteRegistry<Note, NoteSummary>());
  const listReqSeqRef = useRef(0);
  const noteMemCacheRef = useRef<Map<string, Note>>(new Map());
  const notesRef = useRef<NoteSummary[]>(notes);
  const filterRef = useRef<FilterState>(filter);
  const persistNoteRef = useRef<
    (nextTitle: string, nextBody: string, targetNote?: Note | null) => Promise<void>
  >(async () => {});
  const savedPulseTimerRef = useRef<number | null>(null);
  const activeNoteIdRef = useRef<string | null>(null);
  const draftRef = useRef<{
    noteId: string | null;
    title: string;
    body: string;
    isLocked: boolean;
    hash: string;
  }>({ noteId: null, title: '', body: '', isLocked: false, hash: '' });

  notesRef.current = notes;
  filterRef.current = filter;
  activeNoteIdRef.current = activeNote?.id ?? null;
  draftRef.current = {
    noteId: activeNote?.id ?? null,
    title,
    body,
    isLocked: Boolean(activeNote?.is_locked),
    hash: activeNote ? computeNoteHash(activeNote.id, title, body, activeNote.is_locked) : '',
  };

  const triggerSavedPulse = useCallback(() => {
    setSavedPulse(true);
    if (savedPulseTimerRef.current) window.clearTimeout(savedPulseTimerRef.current);
    savedPulseTimerRef.current = window.setTimeout(() => setSavedPulse(false), 650);
  }, []);

  // 全局网络请求流光进度条（延迟 120ms 展示，避免极快请求闪烁）
  useEffect(() => {
    let showTimer: number | null = null;
    return subscribeInFlightRequests((count) => {
      if (count > 0) {
        if (!showGlobalProgress && showTimer === null) {
          showTimer = window.setTimeout(() => {
            showTimer = null;
            setShowGlobalProgress(true);
          }, 120);
        }
      } else {
        if (showTimer !== null) {
          window.clearTimeout(showTimer);
          showTimer = null;
        }
        setShowGlobalProgress(false);
      }
    });
  }, [showGlobalProgress]);

  const toast = useCallback(
    (msg: string, action?: { label: string; onClick: () => void }) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      const nextId = ++toastSeqRef.current;
      setToastState({ id: nextId, msg, action });
      const duration = action ? 4800 : 2600;
      toastTimerRef.current = window.setTimeout(() => {
        setToastState((cur) => (cur?.id === nextId ? null : cur));
      }, duration);
    },
    [],
  );

  const handleCheckUpdate = useCallback(
    async (manual: boolean) => {
      if (!isNativeApp()) return;
      setCheckingUpdate(true);
      if (manual) setUpdateError(null);
      try {
        const res = await checkAppUpdate(manual);
        setUpdateInfo(res);
        if (res.has_update) {
          if (manual) {
            setUpdateBannerVisible(false);
            setUpdateModalOpen(true);
          } else if (!res.skipped) {
            setUpdateBannerVisible(true);
          }
        } else if (manual) {
          setUpdateBannerVisible(false);
          toast(t('app.alreadyLatest', { ver: res.current_version }));
        }
      } catch (e) {
        if (manual) {
          toast(e instanceof Error ? e.message : t('app.checkUpdateFailed'));
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [t, toast],
  );

  const handleInstallUpdate = useCallback(async () => {
    setUpdateInstalling(true);
    setUpdateError(null);
    setUpdateProgress({ stage: 'downloading', downloaded: 0, total: null, percent: null });
    try {
      await installAppUpdate();
    } catch (e) {
      setUpdateInstalling(false);
      setUpdateError(e instanceof Error ? e.message : t('app.upgradeFailed'));
    }
  }, [t]);

  const handleSkipUpdateVersion = useCallback(
    async (version: string) => {
      try {
        const saved = await setUpdateSettings({ skipped_version: version });
        setUpdateSettingsState(saved);
        setUpdateBannerVisible(false);
        setUpdateModalOpen(false);
        setUpdateInfo((prev) => (prev ? { ...prev, skipped: true } : prev));
        toast(t('app.skippedVersion', { ver: version }));
      } catch (e) {
        toast(e instanceof Error ? e.message : t('app.saveSkippedFailed'));
      }
    },
    [t, toast],
  );

  const handleUpdateSettingsChange = useCallback(
    async (patch: UpdateSettingsPatch) => {
      try {
        const saved = await setUpdateSettings(patch);
        setUpdateSettingsState(saved);
        if (patch.clear_skipped) {
          setUpdateInfo((prev) => (prev ? { ...prev, skipped: false } : prev));
          toast(t('app.updateRemindRestored'));
        } else if (patch.auto_check !== undefined) {
          toast(saved.auto_check ? t('app.autoCheckEnabled') : t('app.autoCheckDisabled'));
        } else if (patch.custom_url !== undefined) {
          toast(t('app.customUpdateSaved'));
        } else if (patch.source !== undefined) {
          toast(t('app.updateSourceSaved'));
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : t('app.updateSettingsFailed'));
      }
    },
    [t, toast],
  );

  const copySecret = useCallback(
    (value: string, label: string) => {
      void copySecretWithTtl(value, 30);
      toast(t('app.copiedSecretTtl', { label }));
    },
    [t, toast],
  );

  const rememberNote = useCallback((note: Note) => {
    const cache = noteMemCacheRef.current;
    if (cache.has(note.id)) {
      cache.delete(note.id);
    } else if (cache.size >= NOTE_MEM_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(note.id, note);
  }, []);

  const lockVault = useCallback(() => {
    clearE2eeImageCache();
    setVaultKey(null);
    setVaultItems([]);
    setSecretPickOpen(false);
    setVaultIdleLeftSec(300);
    setActiveNote((cur) => {
      if (cur?.is_locked) {
        setTitle(cur.title || tGlobal('app.lockedNoteTitle'));
        setBody('');
        setDirty(false);
        setMode('preview');
      }
      return cur;
    });
  }, []);

  const requestVaultUnlock = useCallback((thenRun?: (vk: CryptoKey, items: DecryptedVaultItem[]) => void) => {
    pendingVaultActionRef.current = thenRun || null;
    setVaultModalOpen(true);
  }, []);

  // 5 分钟无操作自动锁定保险库
  useEffect(() => {
    if (!vaultKey) return;
    setVaultIdleLeftSec(300);
    const resetIdle = () => setVaultIdleLeftSec(300);
    window.addEventListener('keydown', resetIdle);
    window.addEventListener('mousedown', resetIdle);
    const timer = window.setInterval(() => {
      setVaultIdleLeftSec((prev) => {
        if (prev <= 1) {
          lockVault();
          toast(t('app.vaultAutoLocked'));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      window.removeEventListener('keydown', resetIdle);
      window.removeEventListener('mousedown', resetIdle);
      window.clearInterval(timer);
    };
  }, [vaultKey, lockVault, toast]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('motely-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const useDarkSystemBar = dark || !platformReady || (isNativeApp() && switchingServer) || !auth || !auth.authenticated;
  useEffect(() => {
    setSystemBarStyle(useDarkSystemBar);
  }, [useDarkSystemBar]);

  // 移动端判定（与 tokens.css 的 900px 断点保持一致）
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = () => {
      setIsMobile(mq.matches);
      if (!mq.matches) {
        setSwipedNoteId(null);
      }
    };
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const refreshOutboxCount = useCallback(async () => {
    const items = await listOutbox();
    setOutboxCount(items.length);
    return items.length;
  }, []);

  const checkAuth = useCallback(async (allowOfflineFallback = true) => {
    setConnectError(null);
    const t0 = performance.now();
    try {
      const st = await api.authStatus();
      setConnectLatencyMs(Math.max(1, Math.round(performance.now() - t0)));
      if (st.user?.id) {
        try {
          const prevUid = window.localStorage.getItem('motely_last_user_id');
          if (prevUid && prevUid !== st.user.id) {
            noteMemCacheRef.current.clear();
            clearAllImageCaches();
            void clearAllOfflineCache();
          }
          window.localStorage.setItem('motely_last_user_id', st.user.id);
        } catch {
          /* ignore */
        }
      }
      setAuth(st);
      setOnline(true);
      return st;
    } catch (e) {
      setOnline(false);
      if (allowOfflineFallback) {
        if (isLocalOfflineMode()) {
          const offlineAuth: AuthStatus = {
            initialized: true,
            authenticated: true,
            totp_enabled: false,
            device_id: null,
            public_domain: null,
          };
          setAuth((prev) => prev || offlineAuth);
          return offlineAuth;
        }
        const [cachedNotes, cachedNbs] = await Promise.all([
          loadNotesListCache(),
          loadNotebooksCache(),
        ]);
        if (cachedNotes.length > 0 || cachedNbs.length > 0) {
          const offlineAuth: AuthStatus = {
            initialized: true,
            authenticated: true,
            totp_enabled: false,
            device_id: null,
            public_domain: null,
          };
          setAuth((prev) => prev || offlineAuth);
          return offlineAuth;
        }
      }
      setConnectError(e instanceof Error ? e.message : tGlobal('app.connectServerFailed'));
      return null;
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      lockVault();
      void clearAllOfflineCache();
      setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
    return () => setUnauthorizedHandler(null);
  }, [lockVault]);

  const loadSidebarAndList = useCallback(async (f: FilterState = filter) => {
    const reqSeq = ++listReqSeqRef.current;
    setListLoading(true);
    setSwipedNoteId(null);
    try {
      const needNotes =
        f.type !== 'trash' &&
        f.type !== 'settings' &&
        f.type !== 'vault' &&
        f.type !== 'drop';
      void api
        .listDrop()
        .then((res) => setDropCount(res.stats.total_count))
        .catch(() => {});
      const noteParams =
        f.type === 'nb'
          ? { notebook: f.value }
          : f.type === 'group'
            ? { notebook: f.notebook, group: f.value }
            : f.type === 'tag'
              ? { tag: f.value }
              : f.type === 'pinned'
                ? { pinned: true }
                : undefined;

      // 健康检查不阻塞列表渲染：每次刷新都探活会白白多付一次跨洋握手，
      // 而链路健康与否由下面这些真实业务请求自己就能反映出来。
      void api
        .health()
        .then((h) => setOnline(h.ok))
        .catch(() => setOnline(false));

      // 首屏（全部笔记）走聚合接口：一次请求拿回列表 + 笔记本 + 标签，
      // 省掉两次跨洋握手与隧道建连。服务端尚未升级到该接口时自动降级。
      let nbs: Notebook[];
      let tagList: TagCount[];
      let groupList: NoteGroup[];
      let trashOrNotes: NoteSummary[] | null;

      if (f.type === 'all' && needNotes) {
        try {
          const bs = await api.bootstrap();
          nbs = bs.notebooks;
          tagList = bs.tags;
          trashOrNotes = bs.notes;
          groupList = bs.groups ?? (await api.groups().catch(() => []));
        } catch {
          const [n, t, g, list] = await Promise.all([
            api.notebooks(),
            api.tags(),
            api.groups().catch(() => []),
            api.notes(noteParams),
          ]);
          nbs = n;
          tagList = t;
          groupList = g;
          trashOrNotes = list;
        }
      } else {
        const [n, t, g, list] = await Promise.all([
          api.notebooks(),
          api.tags(),
          api.groups().catch(() => []),
          f.type === 'trash'
            ? api.trash()
            : needNotes
              ? api.notes(noteParams)
              : Promise.resolve(null),
        ]);
        nbs = n;
        tagList = t;
        groupList = g;
        trashOrNotes = list;
      }

      if (reqSeq !== listReqSeqRef.current) return [];

      setNotebooks(nbs);
      setTags(tagList);
      setGroups(groupList);
      void saveNotebooksCache(nbs);
      void saveGroupsCache(groupList);

      if (f.type === 'trash' && Array.isArray(trashOrNotes)) {
        setTrashList(trashOrNotes);
      } else if (needNotes && Array.isArray(trashOrNotes)) {
        const list = trashOrNotes;
        const merged = draftRegistryRef.current.mergeIntoList(list, f);
        setNotes(merged);
        if (f.type === 'all') {
          void saveNotesListCache(list);
        }
        return merged;
      }
    } catch (err) {
      if (reqSeq !== listReqSeqRef.current) return [];
      if (err instanceof UnauthorizedError) return [];
      if (!isNetworkError(err)) {
        return [];
      }
      setOnline(false);
      const [cachedNbs, cachedGroups, cachedList] = await Promise.all([
        loadNotebooksCache(),
        loadGroupsCache(),
        loadNotesListCache(),
      ]);
      if (reqSeq !== listReqSeqRef.current) return [];
      setNotebooks(cachedNbs);
      setGroups(cachedGroups);
      if (f.type !== 'trash' && f.type !== 'settings' && f.type !== 'vault') {
        const filtered = cachedList.filter((n) => {
          if (f.type === 'nb') return n.notebook_id === f.value;
          if (f.type === 'group') {
            return n.notebook_id === f.notebook && n.group_id === f.value;
          }
          if (f.type === 'pinned') return n.pinned;
          if (f.type === 'tag') return n.tags.includes(f.value);
          return true;
        });
        const merged = draftRegistryRef.current.mergeIntoList(filtered, f);
        setNotes(merged);
        return merged;
      }
    } finally {
      if (reqSeq === listReqSeqRef.current) {
        setListLoading(false);
      }
    }
    return [];
  }, [filter]);

  const handleQuickCaptureSubmit = useCallback(
    async (qcTitle: string, qcBody: string) => {
      const now = Date.now();
      const titleText =
        qcTitle ||
        t('app.quickCaptureDefaultTitle', {
          time: new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
      try {
        await api.createNote('inbox', titleText, qcBody);
        setOnline(true);
        await loadSidebarAndList(filter);
        toast(t('app.qcSavedInbox'));
      } catch {
        setOnline(false);
        await enqueueOutbox({
          id: crypto.randomUUID(),
          title: titleText,
          body_md: qcBody,
          created_at: now,
        });
        await refreshOutboxCount();
        toast(t('app.qcQueuedOffline'));
      }
    },
    [filter, loadSidebarAndList, refreshOutboxCount, t, toast],
  );

  const hydrateE2eeAttachmentMetas = useCallback(async (md: string) => {
    const shas = extractAttachmentShas(md);
    if (!shas.length) return;
    const fetched: Record<string, AttachmentMeta> = {};
    await Promise.all(
      shas.map(async (sha) => {
        try {
          fetched[sha] = await api.attachmentMeta(sha);
        } catch {
          /* ignore */
        }
      }),
    );
    if (Object.keys(fetched).length > 0) {
      setLocalAtts((prev) => ({ ...prev, ...fetched }));
    }
  }, []);

  const applyOpenedNote = useCallback(
    async (n: Note, vk: CryptoKey | null, lineNo: number | null, offlineReadOnly = false) => {
      setActiveNote(n);
      setDirty(false);
      setConflictVer(null);
      setHighlightLine(lineNo);
      setMode('preview');
      setLockedNoteDecryptErr(null);

      if (!n.is_locked) {
        setTitle(n.title);
        setBody(n.body_md);
        saveCoordRef.current.seed(
          n.id,
          n.version,
          computeNoteHash(n.id, n.title, n.body_md, false),
        );
        setSaveState(offlineReadOnly ? 'OFFLINE · READ ONLY' : `SAVED · v${n.version}`);
        setSaveStatus(offlineReadOnly ? 'offline' : 'saved');
        setSavedPulse(false);
        return;
      }

      if (!vk) {
        setTitle(n.title || t('app.lockedNoteTitle'));
        setBody('');
        setSaveState(`LOCKED · v${n.version}`);
        setSaveStatus('idle');
        setSavedPulse(false);
        return;
      }

      if (!n.enc_nonce) {
        setLockedNoteDecryptErr(t('app.missingEncNonce'));
        setTitle(n.title || t('app.lockedNoteTitle'));
        setBody('');
        setSaveStatus('error');
        return;
      }

      try {
        const plain = await decryptNotePayload(vk, n.id, n.version, n.body_md, n.enc_nonce);
        setTitle(plain.title);
        setBody(plain.body_md);
        saveCoordRef.current.seed(
          n.id,
          n.version,
          computeNoteHash(n.id, plain.title, plain.body_md, true),
        );
        setSaveState(`E2EE · v${n.version}`);
        setSaveStatus(offlineReadOnly ? 'offline' : 'saved');
        setSavedPulse(false);
        void hydrateE2eeAttachmentMetas(plain.body_md);
      } catch (e) {
        setLockedNoteDecryptErr(e instanceof Error ? e.message : t('app.noteDecryptFailed'));
        setTitle(n.title || t('app.lockedNoteTitle'));
        setBody('');
        setSaveStatus('error');
      }
    },
    [hydrateE2eeAttachmentMetas, t],
  );

  const launchDraftCreate = useCallback(
    (draftNote: Note, draftSummary: NoteSummary, initTitle: string, initBody: string) => {
      const draftId = draftNote.id;
      const createPromise = (async (): Promise<Note | null> => {
        try {
          const created = await api.createNote(
            draftNote.notebook_id,
            initTitle,
            initBody,
            false,
            draftNote.visibility,
            draftNote.group_id ?? null,
          );
          const latestEntry = draftRegistryRef.current.getEntry(draftId);
          if (latestEntry?.deleted) {
            void api.deleteNote(created.id).catch(() => {});
            void loadSidebarAndList(filterRef.current);
            return null;
          }

          draftRegistryRef.current.markResolved(draftId, created);
          rememberNote(created);
          const createdHash = computeNoteHash(created.id, created.title, created.body_md, false);
          saveCoordRef.current.seed(created.id, created.version, createdHash);

          const stillHere = activeNoteIdRef.current === draftId;
          const curTitle = stillHere
            ? draftRef.current.title
            : (latestEntry?.pendingDraft?.title ?? initTitle);
          const curBody = stillHere
            ? draftRef.current.body
            : (latestEntry?.pendingDraft?.bodyMd ?? initBody);

          setNotes((prev) =>
            replaceDraftWithRealSummary(prev, draftId, {
              ...draftSummary,
              id: created.id,
              notebook_id: created.notebook_id,
              title: curTitle || created.title,
              excerpt: created.body_md.slice(0, 120),
              pinned: created.pinned,
              tags: created.tags,
              version: created.version,
              updated_at: created.updated_at,
              has_image: draftSummary.has_image,
              has_file: draftSummary.has_file,
              owner_id: created.owner_id,
              owner_name: created.owner_name,
              visibility: created.visibility,
              last_editor_id: created.last_editor_id,
              last_editor_name: created.last_editor_name,
              can_edit: created.can_edit,
              can_delete: created.can_delete,
            }),
          );

          const curHash = computeNoteHash(created.id, curTitle, curBody, false);
          if (stillHere) {
            activeNoteIdRef.current = created.id;
            draftRef.current = {
              noteId: created.id,
              title: curTitle,
              body: curBody,
              isLocked: false,
              hash: curHash,
            };
            setActiveNote(created);
          }

          if (curHash !== createdHash) {
            void persistNoteRef.current(curTitle, curBody, created);
          } else if (stillHere) {
            setDirty(false);
            setSaveState(`SAVED · v${created.version}`);
            setSaveStatus('saved');
            triggerSavedPulse();
          }

          void loadSidebarAndList(filterRef.current);
          return created;
        } catch (err) {
          const latestEntry = draftRegistryRef.current.getEntry(draftId);
          if (latestEntry?.deleted) return null;
          draftRegistryRef.current.markFailed(draftId);
          if (activeNoteIdRef.current === draftId) {
            setSaveState('ERROR');
            setSaveStatus('error');
          }
          toast(
            err instanceof Error
              ? t('app.draftSyncFailedMsg', { msg: err.message })
              : t('app.draftSyncFailed'),
          );
          return null;
        }
      })();

      draftRegistryRef.current.register(draftId, draftNote, draftSummary, createPromise);
      return createPromise;
    },
    [loadSidebarAndList, t, toast, triggerSavedPulse],
  );

  const ensureRealNote = useCallback(
    async (target: Note | NoteSummary | string): Promise<Note | null> => {
      const rawId = typeof target === 'string' ? target : target.id;
      const mappedId = draftRegistryRef.current.getRealId(rawId);
      if (!isDraftNoteId(mappedId)) {
        if (typeof target !== 'string' && 'body_md' in target && target.id === mappedId) {
          return target;
        }
        return await api.getNote(mappedId);
      }
      const resolved = await draftRegistryRef.current.resolveNote(mappedId);
      if (!resolved) {
        toast(t('app.draftWaitSync'));
        return null;
      }
      return resolved;
    },
    [t, toast],
  );

  const persistNote = useCallback(
    async (nextTitle: string, nextBody: string, targetNote: Note | null = activeNote) => {
      if (!targetNote) return;
      let effectiveNote: Note = targetNote;
      if (isDraftNoteId(effectiveNote.id)) {
        const draftId = effectiveNote.id;
        const resolved = draftRegistryRef.current.getRealNote(draftId);
        if (!resolved) {
          const entry = draftRegistryRef.current.getEntry(draftId);
          draftRegistryRef.current.updateDraftContent(draftId, nextTitle, nextBody);
          setNotes((prev) =>
            prev.map((item) =>
              item.id === draftId
                ? { ...item, title: nextTitle, updated_at: Date.now() }
                : item,
            ),
          );
          if (draftRegistryRef.current.isFailed(draftId) && entry) {
            if (activeNoteIdRef.current === draftId) {
              setSaveStatus('saving');
              setSaveState('CREATING…');
            }
            void launchDraftCreate(entry.note, entry.summary, nextTitle, nextBody);
            return;
          }
          if (activeNoteIdRef.current === draftId) {
            setSaveStatus('saving');
            setSaveState('CREATING…');
          }
          return;
        }
        effectiveNote = resolved;
      }
      if (effectiveNote.is_locked && !vaultKey) {
        toast(t('app.unlockVaultToSave'));
        return;
      }
      const snapshot: SaveSnapshot = {
        noteId: effectiveNote.id,
        title: nextTitle,
        bodyMd: nextBody,
        isLocked: effectiveNote.is_locked,
        hash: computeNoteHash(effectiveNote.id, nextTitle, nextBody, effectiveNote.is_locked),
      };

      saveCoordRef.current.enqueue<Note>(snapshot, effectiveNote.version, {
        onStart: (snap) => {
          if (activeNoteIdRef.current === snap.noteId) {
            setSaveStatus('saving');
            setSaveState('SAVING…');
          }
        },
        saveFn: async (snap, baseVersion) => {
          let updated: Note;
          if (snap.isLocked && vaultKey) {
            const nextVer = baseVersion + 1;
            const enc = await encryptNotePayload(vaultKey, snap.noteId, nextVer, {
              title: snap.title,
              body_md: snap.bodyMd,
            });
            updated = await api.updateNote(snap.noteId, {
              title: snap.title.trim() || tGlobal('note.untitled'),
              body_md: enc.ciphertext,
              enc_nonce: enc.enc_nonce,
              title_hint: noteTitleHint(snap.title) ?? null,
              base_version: baseVersion,
            });
          } else {
            updated = await api.updateNote(snap.noteId, {
              title: snap.title,
              body_md: snap.bodyMd,
              base_version: baseVersion,
            });
          }
          return { version: updated.version, payload: updated };
        },
        onSaved: (snap, updated, hasMorePending) => {
          rememberNote(updated);
          if (!updated.is_locked) {
            void cachePlainNote(updated);
          }
          if (activeNoteIdRef.current === snap.noteId) {
            // 仅更新版本等元数据，绝不覆盖用户正在继续输入的 title/body
            setActiveNote(updated);
            setConflictVer(null);
            if (!hasMorePending && draftRef.current.hash === snap.hash) {
              setDirty(false);
              setSaveState(`${updated.is_locked ? 'E2EE' : 'SAVED'} · v${updated.version}`);
              setSaveStatus('saved');
              triggerSavedPulse();
            } else {
              setDirty(true);
              setSaveState(hasMorePending ? 'SAVING…' : 'UNSAVED');
              setSaveStatus(hasMorePending ? 'saving' : 'dirty');
            }
          }
          void loadSidebarAndList(filter);
        },
        onSkipped: (reason, snap) => {
          if (activeNoteIdRef.current !== snap.noteId) return;
          if (reason === 'unchanged' && draftRef.current.hash === snap.hash) {
            const ver = saveCoordRef.current.getVersion(snap.noteId) ?? effectiveNote.version;
            setDirty(false);
            setSaveState(`${snap.isLocked ? 'E2EE' : 'SAVED'} · v${ver}`);
            setSaveStatus('saved');
          }
        },
        onError: (snap, err) => {
          if (activeNoteIdRef.current !== snap.noteId) return;
          if (err instanceof ConflictError) {
            const fallbackVer = (saveCoordRef.current.getVersion(snap.noteId) ?? effectiveNote.version) + 1;
            setConflictVer(err.currentVersion ?? fallbackVer);
            setSaveState('CONFLICT');
            setSaveStatus('conflict');
            toast(t('app.conflictDetected'));
          } else {
            setSaveState('ERROR');
            setSaveStatus('error');
            toast(err instanceof Error ? err.message : t('app.saveFailed'));
          }
        },
      });
    },
    [activeNote, filter, launchDraftCreate, loadSidebarAndList, rememberNote, t, toast, triggerSavedPulse, vaultKey],
  );
  persistNoteRef.current = persistNote;

  const openNote = useCallback(
    async (id: string, lineNo: number | null = null) => {
      const targetId = draftRegistryRef.current.getRealId(id);
      // 序号令牌：连点切换时，只有最后一次请求可以写入内容，避免旧响应覆盖新笔记
      const seq = ++openSeqRef.current;
      setSwipedNoteId(null);
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      // 切换其他笔记前异步排队保存上一篇未保存内容，不阻塞页面切换体验
      if (
        activeNote &&
        activeNote.id !== targetId &&
        dirty &&
        conflictVer === null &&
        online &&
        !(activeNote.is_locked && !vaultKey)
      ) {
        void persistNote(title, body, activeNote);
      }

      if (isDraftNoteId(targetId)) {
        const entry = draftRegistryRef.current.getEntry(targetId);
        if (!entry || entry.deleted) {
          setNoteLoading(false);
          setOpeningNoteId(null);
          return;
        }
        const draftTitle = entry.pendingDraft?.title ?? entry.note.title;
        const draftBody = entry.pendingDraft?.bodyMd ?? entry.note.body_md;
        activeNoteIdRef.current = entry.note.id;
        draftRef.current = {
          noteId: entry.note.id,
          title: draftTitle,
          body: draftBody,
          isLocked: false,
          hash: computeNoteHash(entry.note.id, draftTitle, draftBody, false),
        };
        setActiveNote(entry.note);
        setTitle(draftTitle);
        setBody(draftBody);
        setDirty(Boolean(draftTitle || draftBody));
        setConflictVer(null);
        setLockedNoteDecryptErr(null);
        setHighlightLine(lineNo);
        setMode('edit');
        setSaveState(entry.failed ? 'ERROR' : 'CREATING…');
        setSaveStatus(entry.failed ? 'error' : 'saving');
        setSavedPulse(false);
        setNoteLoading(false);
        setOpeningNoteId(null);
        return;
      }

      const summaryVer = notesRef.current.find((item) => item.id === targetId)?.version;
      let cached: Note | null = noteMemCacheRef.current.get(targetId) ?? null;
      if (!cached) {
        try {
          cached = await loadCachedNote(targetId);
        } catch {
          cached = null;
        }
        if (seq !== openSeqRef.current) return;
      }

      const canInstantRender = Boolean(cached && (!cached.is_locked || vaultKey));
      let instantShown = false;
      if (canInstantRender && cached) {
        rememberNote(cached);
        setNoteLoading(false);
        setOpeningNoteId(null);
        await applyOpenedNote(cached, vaultKey, lineNo, !online);
        if (seq !== openSeqRef.current) return;
        instantShown = true;
        // 缓存版本与列表最新 version 一致时直接 0ms 秒开，免去冗余网络请求
        if (summaryVer !== undefined && cached.version === summaryVer && online) {
          return;
        }
      }

      let skeletonTimer: number | null = null;
      if (!instantShown) {
        skeletonTimer = window.setTimeout(() => {
          if (seq === openSeqRef.current) {
            setNoteLoading(true);
            setOpeningNoteId(targetId);
          }
        }, NOTE_SKELETON_DELAY_MS);
      }

      const clearSkeletonTimer = () => {
        if (skeletonTimer !== null) {
          window.clearTimeout(skeletonTimer);
          skeletonTimer = null;
        }
      };

      try {
        if (saveCoordRef.current.isBusy(targetId)) {
          await saveCoordRef.current.waitForIdle(targetId);
        }
        const n = await api.getNote(targetId);
        if (seq !== openSeqRef.current) return;
        setOnline(true);
        rememberNote(n);
        if (!n.is_locked) {
          void cachePlainNote(n);
        }
        // 已先秒开缓存且版本更高：仅在用户尚未动手编辑该笔记时静默刷新正文
        if (instantShown && cached) {
          const isSameUserIdle =
            activeNoteIdRef.current === targetId &&
            draftRef.current.noteId === targetId &&
            saveCoordRef.current.isBusy(targetId) === false;
          if (n.version !== cached.version && isSameUserIdle) {
            await applyOpenedNote(n, vaultKey, lineNo, false);
          }
        } else {
          await applyOpenedNote(n, vaultKey, lineNo, false);
        }
      } catch (err) {
        if (seq !== openSeqRef.current) return;
        if (err instanceof UnauthorizedError) return;
        if (!isNetworkError(err)) {
          if (err instanceof HttpStatusError && err.status === 404) {
            noteMemCacheRef.current.delete(targetId);
            void removeCachedNote(targetId);
            draftRegistryRef.current.markDeleted(targetId);
            setNotes((prev) => prev.filter((item) => item.id !== targetId));
            if (!instantShown || activeNoteIdRef.current === targetId) {
              activeNoteIdRef.current = null;
              setActiveNote(null);
              setTitle('');
              setBody('');
              setDirty(false);
              setConflictVer(null);
              setHighlightLine(null);
              setMode('preview');
              setSaveState('NOT FOUND');
              setSaveStatus('idle');
            }
            toast(err.message || t('app.noteNotFoundOrDeleted'));
            void loadSidebarAndList(filterRef.current);
          } else {
            if (!instantShown) {
              setSaveState('ERROR');
              setSaveStatus('error');
            }
            toast(err instanceof Error ? err.message : t('app.openNoteFailed'));
          }
          return;
        }
        setOnline(false);
        if (!instantShown) {
          if (cached) {
            await applyOpenedNote(cached, vaultKey, lineNo, true);
          } else {
            setActiveNote(null);
            setTitle('');
            setBody('');
            setDirty(false);
            setConflictVer(null);
            setHighlightLine(null);
            setMode('preview');
            setSaveState('NOT FOUND');
            setSaveStatus('idle');
            toast(t('app.offlineNoteUnavailable'));
          }
        }
      } finally {
        clearSkeletonTimer();
        if (seq === openSeqRef.current) {
          setNoteLoading(false);
          setOpeningNoteId((cur) => (cur === targetId ? null : cur));
        }
      }
    },
    [activeNote, applyOpenedNote, body, conflictVer, dirty, online, persistNote, rememberNote, t, title, toast, vaultKey],
  );

  // 正在打开的笔记摘要（用于顶部面包屑与加载文案，避免显示上一封笔记的标题）
  const openingSummary = useMemo<NoteSummary | null>(() => {
    if (!openingNoteId) return null;
    return (
      notes.find((n) => n.id === openingNoteId) ??
      trashList.find((n) => n.id === openingNoteId) ??
      null
    );
  }, [openingNoteId, notes, trashList]);

  // 切换笔记后回到顶部，否则会停在上一个笔记的滚动位置
  useEffect(() => {
    const el = edScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [activeNote?.id]);

  // 解锁保险库后，如果当前停留在一篇已上锁笔记上且正处于锁定预览态，则自动解密打开
  useEffect(() => {
    if (vaultKey && activeNote?.is_locked && !dirty && !body) {
      void applyOpenedNote(activeNote, vaultKey, highlightLine);
    }
  }, [vaultKey, activeNote, dirty, body, highlightLine, applyOpenedNote]);

  const syncNow = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (isLocalOfflineMode()) return;
      if (isFlushingRef.current) return;
      isFlushingRef.current = true;
      setSyncing(true);
      try {
        const res = await runIncrementalSync();
        setOnline(true);
        setSyncCursor(res.cursor);
        setOutboxCount(res.remainingOutbox);

        if (res.pulledNotes.length > 0 || res.pushedCount > 0) {
          await loadSidebarAndList(filter);
          if (
            activeNote &&
            !isDraftNoteId(activeNote.id) &&
            !dirty &&
            !saveCoordRef.current.isBusy(activeNote.id)
          ) {
            const matched = res.pulledNotes.find((d) => d.id === activeNote.id);
            if (matched) {
              const curVer = saveCoordRef.current.getVersion(activeNote.id) ?? activeNote.version;
              if (matched.deleted_at !== null) {
                setActiveNote(null);
                setTitle('');
                setBody('');
                setSaveState('READY');
                setSaveStatus('idle');
                toast(t('app.noteDeletedElsewhere'));
              } else if (matched.version > curVer) {
                void openNote(activeNote.id, highlightLine);
              }
            }
          }
        }

        if (res.pulledVaultItems.length > 0 && vaultKey) {
          try {
            const rawItems = await api.vaultItems();
            const decrypted: DecryptedVaultItem[] = await Promise.all(
              rawItems.map(async (rec) => ({
                id: rec.id,
                version: rec.version,
                updated_at: rec.updated_at,
                deleted_at: rec.deleted_at,
                payload: await decryptVaultRecord(vaultKey, rec),
              })),
            );
            setVaultItems(decrypted);
            setVaultMeta((prev) => (prev ? { ...prev, item_count: decrypted.length } : prev));
          } catch {
            /* 保险库重新解密失败时等待用户重新解锁 */
          }
        }

        if (res.conflictCount > 0) {
          toast(t('app.syncDoneWithConflicts', { count: res.conflictCount }));
        } else if (res.pushedCount > 0) {
          const rem =
            res.remainingOutbox > 0
              ? t('app.syncRemainingOutbox', { count: res.remainingOutbox })
              : '';
          toast(t('app.syncPushedOutbox', { count: res.pushedCount, rem }));
        } else if (!opts?.silent && res.pulledNotes.length > 0) {
          toast(t('app.syncPulledChanges', { count: res.pulledNotes.length }));
        } else if (!opts?.silent) {
          toast(t('app.syncUpToDate', { seq: res.cursor.noteCursor }));
        }
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          return;
        }
        if (isNetworkError(err)) {
          setOnline(false);
          if (!opts?.silent) {
            toast(t('app.syncFailedOffline'));
          }
        } else if (!opts?.silent) {
          toast(err instanceof Error ? err.message : t('app.openNoteFailed'));
        }
      } finally {
        setSyncing(false);
        isFlushingRef.current = false;
      }
    },
    [activeNote, dirty, filter, highlightLine, loadSidebarAndList, openNote, t, toast, vaultKey],
  );

  const flushOutbox = useCallback(() => syncNow({ silent: true }), [syncNow]);

  const bootstrapWorkspace = useCallback(async () => {
    const health = await api.health().catch(() => null);
    if (health?.demo) setDemoInfo(health);
    else setDemoInfo(null);
    const st = await checkAuth();
    await refreshOutboxCount();
    void loadSyncCursor().then(setSyncCursor);
    if (st?.initialized && st.authenticated) {
      setWorkspaceLoading(true);
      try {
        // 保险库元数据不参与首屏阻塞：它只影响保险库入口的展示，
        // 晚一点拿到也不影响笔记列表先出来。
        void api
          .vaultKeys()
          .then((vm) => {
            if (vm) setVaultMeta(vm);
          })
          .catch(() => null);

        const list = await loadSidebarAndList({ type: 'all' });
        const deepNoteId = initialUrlNoteIdRef.current;
        if (deepNoteId) {
          initialUrlNoteIdRef.current = null;
          setOpeningNoteId(deepNoteId);
          void openNote(deepNoteId);
          if (isMobile) setMobilePane('editor');
        } else if (list[0]) {
          setOpeningNoteId(list[0].id);
          void openNote(list[0].id);
        }
        void syncNowRef.current({ silent: true });
      } finally {
        setWorkspaceLoading(false);
      }
    }
  }, [checkAuth, loadSidebarAndList, openNote, refreshOutboxCount]);

  useEffect(() => {
    void (async () => {
      const info = await getPlatformInfo();
      setPlatformInfo(info);
      setServerUrl(info.server_url);
      if (info.close_behavior) {
        setCloseBehaviorState(info.close_behavior);
      }
      if (info.session_persistence) {
        setSessionPersistenceState(info.session_persistence);
      }
      setPlatformReady(true);

      const [cachedNotes, cachedNbs] = await Promise.all([
        loadNotesListCache(),
        loadNotebooksCache(),
      ]);
      setHasOfflineCache(cachedNotes.length > 0 || cachedNbs.length > 0);

      void bootstrapWorkspace();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 原生端定时自动同步调度（当配置了服务端地址且同步间隔 > 0 时生效）
  useEffect(() => {
    if (!isNativeApp() || !serverUrl || !auth?.authenticated || syncIntervalSecs <= 0) {
      return;
    }
    const timerId = window.setInterval(() => {
      if (online) {
        void syncNowRef.current({ silent: true });
      }
    }, syncIntervalSecs * 1000);
    return () => window.clearInterval(timerId);
  }, [serverUrl, auth?.authenticated, syncIntervalSecs, online]);

  // 800ms 防抖异步自动保存
  useEffect(() => {
    if (!dirty || !activeNote || conflictVer !== null) return;
    if (activeNote.is_locked && !vaultKey) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);

    if (isDraftNoteId(activeNote.id)) {
      draftRegistryRef.current.updateDraftContent(activeNote.id, title, body);
      setNotes((prev) =>
        prev.map((item) =>
          item.id === activeNote.id ? { ...item, title, updated_at: Date.now() } : item,
        ),
      );
      if (draftRegistryRef.current.isFailed(activeNote.id)) {
        setSaveState('ERROR');
        setSaveStatus('error');
        return;
      }
      setSaveState('CREATING…');
      setSaveStatus('saving');
      return;
    }

    const busy = saveCoordRef.current.isBusy(activeNote.id);
    setSaveState(busy ? 'SAVING…' : 'UNSAVED');
    setSaveStatus(busy ? 'saving' : 'dirty');
    saveTimerRef.current = window.setTimeout(() => {
      void persistNote(title, body, activeNote);
    }, 800);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [dirty, title, body, activeNote, conflictVer, persistNote, vaultKey]);

  const handleNewNote = useCallback(() => {
    if (!online) {
      toast(t('app.offlineNewNoteHint'));
      return;
    }
    if (
      activeNote &&
      isDraftNoteId(activeNote.id) &&
      draftRegistryRef.current.isCreating(activeNote.id) &&
      !title.trim() &&
      !body.trim()
    ) {
      requestAnimationFrame(() => {
        titleInputRef.current?.focus();
      });
      return;
    }
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (
      activeNote &&
      dirty &&
      conflictVer === null &&
      !(activeNote.is_locked && !vaultKey)
    ) {
      void persistNote(title, body, activeNote);
    }

    // 在分组视图下新建笔记时，笔记直接落到当前分组；笔记本视图与全部视图则不带分组
    const nb =
      filter.type === 'nb'
        ? filter.value
        : filter.type === 'group'
          ? filter.notebook
          : 'inbox';
    const draftGroupId = filter.type === 'group' ? filter.value : null;
    const defaultVisibility = nb === 'family' ? 'family_edit' : 'private';
    const nextFilter: FilterState =
      filter.type === 'trash' ||
      filter.type === 'settings' ||
      filter.type === 'vault' ||
      filter.type === 'drop'
        ? { type: 'all' }
        : filter;

    const draftId = createDraftNoteId();
    const now = Date.now();
    const draftNote: Note = {
      id: draftId,
      notebook_id: nb,
      group_id: draftGroupId,
      title: '',
      body_md: '',
      is_locked: false,
      pinned: false,
      version: 1,
      created_at: now,
      updated_at: now,
      tags: [],
      attachments: [],
      owner_id: auth?.user?.id,
      owner_name: auth?.user?.display_name,
      visibility: defaultVisibility,
      can_edit: true,
      can_delete: true,
    };
    const draftSummary: NoteSummary = {
      id: draftId,
      notebook_id: nb,
      group_id: draftGroupId,
      title: '',
      excerpt: '',
      is_locked: false,
      pinned: false,
      version: 1,
      updated_at: now,
      tags: [],
      has_image: false,
      has_file: false,
      owner_id: auth?.user?.id,
      owner_name: auth?.user?.display_name,
      visibility: defaultVisibility,
      can_edit: true,
      can_delete: true,
    };

    filterRef.current = nextFilter;
    setFilter(nextFilter);
    setNotes((prev) =>
      insertPendingNotesRespectingPinned(
        [draftSummary],
        dedupeNoteSummaries(prev.filter((item) => item.id !== draftId)),
      ),
    );
    setNotebooks((prev) =>
      prev.map((item) => (item.id === nb ? { ...item, note_count: item.note_count + 1 } : item)),
    );
    activeNoteIdRef.current = draftId;
    draftRef.current = {
      noteId: draftId,
      title: '',
      body: '',
      isLocked: false,
      hash: computeNoteHash(draftId, '', '', false),
    };
    setActiveNote(draftNote);
    setTitle('');
    setBody('');
    setDirty(false);
    setConflictVer(null);
    setLockedNoteDecryptErr(null);
    setMode('edit');
    setMobilePane('editor');
    setMobileNavOpen(false);
    setSaveState('CREATING…');
    setSaveStatus('saving');
    setSavedPulse(false);
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });

    void launchDraftCreate(draftNote, draftSummary, '', '');
    if (nextFilter.type !== filter.type) {
      void loadSidebarAndList(nextFilter);
    }
  }, [
    activeNote,
    body,
    conflictVer,
    dirty,
    filter,
    launchDraftCreate,
    loadSidebarAndList,
    online,
    persistNote,
    title,
    toast,
    vaultKey,
  ]);

  const handleUploadFiles = useCallback(
    async (files: File[]): Promise<string[]> => {
      const snippets: string[] = [];
      const isLockedNote = Boolean(activeNote?.is_locked);
      if (isLockedNote && !vaultKey) {
        toast(t('app.unlockVaultToUpload'));
        requestVaultUnlock();
        return snippets;
      }

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          let meta: AttachmentMeta;
          const batch = { index: i + 1, total: files.length };
          if (isLockedNote && vaultKey) {
            const buf = await file.arrayBuffer();
            const { cipherBytes, enc_nonce } = await encryptBinary(vaultKey, buf);
            const mime = file.type || 'application/octet-stream';
            const isImg = SAFE_IMAGE_MIMES.has(mime);
            meta = await api.uploadE2eeAttachment(file.name, mime, isImg, enc_nonce, cipherBytes, undefined, batch);
          } else {
            meta = await api.uploadAttachment(file, undefined, batch);
          }
          setLocalAtts((prev) => ({ ...prev, [meta.sha256]: meta }));
          const md = meta.is_image
            ? `![${meta.orig_name}](attachment://${meta.sha256})`
            : `[${meta.orig_name}](attachment://${meta.sha256})`;
          snippets.push(md);
          toast(
            meta.e2ee
              ? t('app.uploadedE2eeAtt', { name: meta.orig_name })
              : meta.is_image
                ? t('app.uploadedImg', { name: meta.orig_name })
                : t('app.uploadedFile', { name: meta.orig_name }),
          );
        } catch (err) {
          toast(err instanceof Error ? err.message : t('upload.failed'));
        }
      }
      return snippets;
    },
    [activeNote?.is_locked, requestVaultUnlock, t, toast, vaultKey],
  );

  // 系统分享（相册 / 文件管理器 → 分享到 Motely）：
  // 分享的内容总是生成一篇新的快速笔记，不追加到当前打开的笔记。
  const insertSharedSnippet = useCallback(
    async (snippet: string) => {
      try {
        const created = await api.createNote('inbox', sharedNoteTitle(), snippet);
        await loadSidebarAndList(filter);
        setMobilePane('editor');
        await openNote(created.id);
        toast(t('app.shareSavedNote'));
      } catch {
        toast(t('app.shareSaveFailed'));
      }
    },
    [filter, loadSidebarAndList, openNote, t, toast],
  );

  const executeSharedUpload = useCallback(
    async (dest: 'drop' | 'note', showPreparing: boolean) => {
      if (shareUploadingRef.current) return;
      shareUploadingRef.current = true;
      let hadFiles = false;
      try {
        if (showPreparing) {
          dispatchGlobalUploadProgress({
            id: `share-prep-${Date.now()}`,
            active: true,
            stage: 'preparing',
            fileName: '',
            currentIndex: 1,
            totalFiles: 1,
            sentBytes: 0,
            totalBytes: 0,
            percent: 0,
            target: dest === 'drop' ? 'drop' : 'share',
            message: t('app.preparingShareFiles'),
          });
        }
        const results = await nativeUploadSharedFiles(dest === 'drop' ? '/api/drop' : '/api/attachments');
        if (!results.length) {
          return;
        }
        hadFiles = true;
        if (dest === 'drop') {
          let okCount = 0;
          for (const r of results) {
            if (!r.ok) {
              toast(r.error || t('app.shareUploadFailed'));
            } else {
              okCount += 1;
            }
          }
          if (okCount > 0) {
            setFilter({ type: 'drop' });
            setMobileNavOpen(false);
            setDropRefresh((n) => n + 1);
            toast(t('app.shareSavedDropCount', { count: okCount }));
          }
          return;
        }
        const snippets: string[] = [];
        for (const r of results) {
          if (!r.ok) {
            toast(r.error || t('app.shareUploadFailed'));
            continue;
          }
          let meta: AttachmentMeta;
          try {
            meta = JSON.parse(r.metaJson) as AttachmentMeta;
          } catch {
            toast(t('app.shareParseFailed'));
            continue;
          }
          setLocalAtts((prev) => ({ ...prev, [meta.sha256]: meta }));
          snippets.push(
            meta.is_image
              ? `![${meta.orig_name}](attachment://${meta.sha256})`
              : `[${meta.orig_name}](attachment://${meta.sha256})`,
          );
        }
        if (!snippets.length) {
          return;
        }
        if (
          filterTypeRef.current === 'drop' ||
          filterTypeRef.current === 'vault' ||
          filterTypeRef.current === 'settings' ||
          filterTypeRef.current === 'trash'
        ) {
          setFilter({ type: 'all' });
        }
        await insertSharedSnippet(snippets.join('\n\n'));
      } catch (err) {
        toast(err instanceof Error ? err.message : t('app.receiveShareFailed'));
        dispatchGlobalUploadProgress({
          id: 'share-err',
          active: false,
          stage: 'error',
          fileName: '',
          currentIndex: 1,
          totalFiles: 1,
          sentBytes: 0,
          totalBytes: 0,
          percent: 0,
          target: 'share',
          message: '',
        });
      } finally {
        if (showPreparing && !hadFiles) {
          dispatchGlobalUploadProgress({
            id: 'share-done-empty',
            active: false,
            stage: 'error',
            fileName: '',
            currentIndex: 1,
            totalFiles: 1,
            sentBytes: 0,
            totalBytes: 0,
            percent: 0,
            target: 'share',
            message: '',
          });
        }
        shareUploadingRef.current = false;
      }
    },
    [insertSharedSnippet, toast],
  );

  const handleConfirmShareTarget = useCallback(
    async (dest: 'drop' | 'note') => {
      setPendingSharedFiles([]);
      await executeSharedUpload(dest, true);
    },
    [executeSharedUpload],
  );

  const handleCancelShareTarget = useCallback(() => {
    setPendingSharedFiles([]);
    void nativeClearSharedFiles();
  }, []);

  // 鸿蒙端系统分享取件：先弹出目标选择（「文件中转站」或「新建笔记」），确认后再上传
  useEffect(() => {
    if (!isNativeApp()) {
      return;
    }
    let busy = false;
    const consume = async (fromEvent = false) => {
      if (busy || pendingShareOpenRef.current || shareUploadingRef.current) {
        return;
      }
      busy = true;
      try {
        const peeked = await nativePeekSharedFiles();
        if (peeked === null) {
          await executeSharedUpload(filterTypeRef.current === 'drop' ? 'drop' : 'note', fromEvent);
          return;
        }
        if (peeked.length > 0) {
          dispatchGlobalUploadProgress({
            id: 'share-choose',
            active: false,
            stage: 'done',
            fileName: '',
            currentIndex: 1,
            totalFiles: peeked.length,
            sentBytes: 0,
            totalBytes: 0,
            percent: 100,
            target: 'share',
            message: '',
          });
          setPendingSharedFiles(peeked);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : t('app.checkShareFailed'));
      } finally {
        busy = false;
      }
    };
    const onEvent = () => {
      void consume(true);
    };
    window.addEventListener('motely:shared-file', onEvent);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void consume(false);
      }
    }, 2000);
    return () => {
      window.removeEventListener('motely:shared-file', onEvent);
      window.clearInterval(timer);
    };
  }, [executeSharedUpload, toast]);

  const handleFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length || !activeNote) return;
    const snippets = await handleUploadFiles(files);
    if (!snippets.length) return;
    if (mode === 'edit' && cmRef.current) {
      cmRef.current.insertAtCursor(snippets.join('\n\n'));
    } else {
      const nextBody = `${body.trimEnd()}\n\n${snippets.join('\n\n')}\n`.replace(/^\n+/, '');
      setBody(nextBody);
      setDirty(true);
    }
  };

  const performToggleNoteLock = async (vk: CryptoKey) => {
    if (!activeNote) return;
    setBusyAction('lock');
    try {
      const targetNote = isDraftNoteId(activeNote.id)
        ? await ensureRealNote(activeNote)
        : activeNote;
      if (!targetNote) return;
      await saveCoordRef.current.waitForIdle(targetNote.id);
      const baseVer = saveCoordRef.current.getVersion(targetNote.id) ?? targetNote.version;
      if (!targetNote.is_locked) {
        const nextVer = baseVer + 1;
        const enc = await encryptNotePayload(vk, targetNote.id, nextVer, {
          title,
          body_md: body,
        });
        const locked = await api.lockNote(targetNote.id, {
          title_placeholder: title.trim() || t('note.untitled'),
          title_hint: noteTitleHint(title),
          ciphertext: enc.ciphertext,
          enc_nonce: enc.enc_nonce,
          base_version: baseVer,
        });
        saveCoordRef.current.updateVersion(
          locked.id,
          locked.version,
          computeNoteHash(locked.id, title, body, true),
        );
        setActiveNote(locked);
        setDirty(false);
        setSaveState(`E2EE · v${locked.version}`);
        setSaveStatus('saved');
        triggerSavedPulse();
        await loadSidebarAndList(filter);
        toast(t('app.noteLockedToast'));
      } else {
        if (!body && !title && targetNote.enc_nonce) {
          toast(t('app.decryptBeforeUnlock'));
          return;
        }
        const unlocked = await api.unlockNote(targetNote.id, {
          title,
          body_md: body,
          base_version: baseVer,
        });
        saveCoordRef.current.updateVersion(
          unlocked.id,
          unlocked.version,
          computeNoteHash(unlocked.id, title, body, false),
        );
        setActiveNote(unlocked);
        setDirty(false);
        setSaveState(`SAVED · v${unlocked.version}`);
        setSaveStatus('saved');
        triggerSavedPulse();
        await loadSidebarAndList(filter);
        toast(t('app.noteUnlockedToast'));
      }
    } finally {
      setBusyAction((cur) => (cur === 'lock' ? null : cur));
    }
  };

  const handleToggleLockButton = () => {
    if (!activeNote) return;
    if (!vaultKey) {
      requestVaultUnlock((vk) => {
        void performToggleNoteLock(vk);
      });
      return;
    }
    void performToggleNoteLock(vaultKey);
  };

  const handleInsertSecretButton = () => {
    if (!activeNote) return;
    if (!vaultKey) {
      requestVaultUnlock(() => {
        setSecretPickOpen(true);
      });
      return;
    }
    setSecretPickOpen(true);
  };

  const handleTogglePin = async () => {
    if (!activeNote) return;
    setBusyAction('pin');
    try {
      const targetNote = isDraftNoteId(activeNote.id)
        ? await ensureRealNote(activeNote)
        : activeNote;
      if (!targetNote) return;
      await saveCoordRef.current.waitForIdle(targetNote.id);
      const baseVer = saveCoordRef.current.getVersion(targetNote.id) ?? targetNote.version;
      const updated = await api.updateNote(targetNote.id, {
        pinned: !targetNote.pinned,
        base_version: baseVer,
      });
      saveCoordRef.current.updateVersion(updated.id, updated.version);
      setActiveNote(updated);
      await loadSidebarAndList(filter);
      toast(updated.pinned ? t('app.pinnedToast') : t('app.unpinnedToast'));
    } finally {
      setBusyAction((cur) => (cur === 'pin' ? null : cur));
    }
  };

  const handleMoveNotebook = async (nbId: string) => {
    if (!activeNote) return;
    const targetNote = isDraftNoteId(activeNote.id)
      ? await ensureRealNote(activeNote)
      : activeNote;
    if (!targetNote) return;
    await saveCoordRef.current.waitForIdle(targetNote.id);
    const baseVer = saveCoordRef.current.getVersion(targetNote.id) ?? targetNote.version;
    const updated = await api.updateNote(targetNote.id, {
      notebook_id: nbId,
      base_version: baseVer,
    });
    saveCoordRef.current.updateVersion(updated.id, updated.version);
    draftRegistryRef.current.updateNotebook(updated.id, nbId);
    draftRegistryRef.current.updateGroup(updated.id, updated.group_id ?? null);
    setActiveNote(updated);
    await loadSidebarAndList(filter);
    toast(t('app.movedNotebookToast'));
  };

  // ===== 笔记二级分组 =====
  const [groupModal, setGroupModal] = useState<
    { mode: 'create'; notebookId: string } | { mode: 'rename'; group: NoteGroup } | null
  >(null);
  const [groupDeleteTarget, setGroupDeleteTarget] = useState<NoteGroup | null>(null);
  // 笔记本行右侧菜单：同一时刻只开一个
  const [nbMenuFor, setNbMenuFor] = useState<string | null>(null);
  const nbMenuRef = useRef<HTMLDivElement | null>(null);
  // 待改名的笔记本
  const [nbNameModal, setNbNameModal] = useState<Notebook | null>(null);
  // 新建笔记本弹窗 / 删除确认
  const [nbCreateOpen, setNbCreateOpen] = useState(false);
  const [nbDeleteTarget, setNbDeleteTarget] = useState<Notebook | null>(null);
  // 私密笔记标题线索：待设置线索的目标笔记
  const [titleHintTarget, setTitleHintTarget] = useState<NoteSummary | null>(null);

  /** 为已上锁的私密笔记设置 / 清除标题线索 */
  const submitTitleHint = async (hint: string | null) => {
    if (!titleHintTarget) return;
    const target = titleHintTarget;
    setTitleHintTarget(null);
    try {
      const updated = await api.updateNote(target.id, {
        title_hint: hint,
        base_version: target.version,
      });
      setTitleHintTarget(null);
      setNotes((prev) =>
        prev.map((item) =>
          item.id === updated.id
            ? { ...item, title_hint: updated.title_hint ?? null, version: updated.version }
            : item,
        ),
      );
      if (activeNote?.id === updated.id) {
        setActiveNote((cur) =>
          cur && cur.id === updated.id
            ? { ...cur, title_hint: updated.title_hint ?? null, version: updated.version }
            : cur,
        );
      }
      void loadSidebarAndList(filter);
      toast(hint ? t('app.titleHintSaved') : t('app.titleHintCleared'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.titleHintSaveFailed'));
    }
  };

  const refreshGroups = useCallback(async () => {
    try {
      const list = await api.groups();
      setGroups(list);
      void saveGroupsCache(list);
      return list;
    } catch {
      return groups;
    }
  }, [groups]);

  // 点空白处收起笔记本菜单（只在菜单打开时挂监听）
  useEffect(() => {
    if (!nbMenuFor) return;
    const onDocClick = (e: MouseEvent) => {
      if (nbMenuRef.current && !nbMenuRef.current.contains(e.target as Node)) setNbMenuFor(null);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [nbMenuFor]);

  /** 打开笔记本改名弹窗；离线时只提示不动弹窗 */
  const handleRenameNotebook = (nb: Notebook) => {
    if (!online) {
      toast(t('app.nbOffline'));
      return;
    }
    setNbNameModal(nb);
  };

  /** 清除自定义名，回到默认名 */
  const resetNotebookName = async (nb: Notebook) => {
    if (!online) {
      toast(t('app.nbOffline'));
      return;
    }
    try {
      await api.renameNotebook(nb.id, null);
      await loadSidebarAndList(filter);
      toast(t('app.nbNameReset'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.nbRenameFailed'));
    }
  };

  const submitNotebookRename = async (name: string) => {
    if (!nbNameModal) return;
    const target = nbNameModal;
    const trimmed = name.trim();
    if (notebookNameTaken(trimmed, target.id)) {
      toast(t('app.nbNameTaken', { name: trimmed }));
      return;
    }
    try {
      await api.renameNotebook(target.id, name);
      setNbNameModal(null);
      await loadSidebarAndList(filter);
      toast(t('app.nbRenamed'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.nbRenameFailed'));
    }
  };

  /** 侧边栏里是否已有同名笔记本（比较的是当前语言下显示的名字） */
  const notebookNameTaken = (name: string, exceptId?: string) =>
    notebooks.some((nb) => nb.id !== exceptId && notebookLabel(nb) === name);

  /** 新建笔记本：建完直接切过去 */
  const submitCreateNotebook = async (name: string) => {
    if (!online) {
      toast(t('app.nbOffline'));
      return;
    }
    const trimmed = name.trim();
    if (notebookNameTaken(trimmed)) {
      toast(t('app.nbNameTaken', { name: trimmed }));
      return;
    }
    try {
      const created = await api.createNotebook(name);
      setNbCreateOpen(false);
      // selectSidebarFilter 会带新筛选条件刷新侧边栏与列表，不必再单独拉一次
      selectSidebarFilter({ type: 'nb', value: created.id });
      toast(t('app.nbCreated'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.nbCreateFailed'));
    }
  };

  /** 删除自建笔记本：先确认，删完把视图挪回收件箱 */
  const requestDeleteNotebook = (nb: Notebook) => {
    if (!online) {
      toast(t('app.nbOffline'));
      return;
    }
    setNbDeleteTarget(nb);
  };

  const confirmDeleteNotebook = async () => {
    const target = nbDeleteTarget;
    if (!target) return;
    try {
      await api.deleteNotebook(target.id);
      setNbDeleteTarget(null);
      // 服务端把笔记回收到收件箱：本地草稿跟着改归属，当前打开的笔记一并换本
      draftRegistryRef.current.detachNotebook(target.id);
      setActiveNote((cur) =>
        cur && cur.notebook_id === target.id
          ? { ...cur, notebook_id: 'inbox', group_id: null }
          : cur,
      );
      const wasActive =
        (filter.type === 'nb' && filter.value === target.id) ||
        (filter.type === 'group' && filter.notebook === target.id);
      if (wasActive) {
        selectSidebarFilter({ type: 'nb', value: 'inbox' });
      } else {
        await loadSidebarAndList(filter);
      }
      toast(t('app.nbDeleted'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.nbDeleteFailed'));
    }
  };

  const handleCreateGroup = async (notebookId: string) => {
    if (!online) {
      toast(t('app.groupOffline'));
      return;
    }
    setGroupModal({ mode: 'create', notebookId });
  };

  const handleRenameGroup = async (group: NoteGroup) => {
    if (!online) {
      toast(t('app.groupOffline'));
      return;
    }
    setGroupModal({ mode: 'rename', group });
  };

  const submitGroupModal = async (name: string) => {
    if (!groupModal) return;
    try {
      if (groupModal.mode === 'create') {
        const created = await api.createGroup(groupModal.notebookId, name);
        setGroupModal(null);
        await loadSidebarAndList(filter);
        selectSidebarFilter({ type: 'group', value: created.id, notebook: created.notebook_id }, false);
        toast(t('app.groupCreated'));
      } else {
        await api.updateGroup(groupModal.group.id, { name });
        setGroupModal(null);
        await loadSidebarAndList(filter);
        toast(t('app.groupRenamed'));
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.groupCreated'));
    }
  };

  const handleDeleteGroup = async (group: NoteGroup) => {
    if (!online) {
      toast(t('app.groupOffline'));
      return;
    }
    setGroupDeleteTarget(group);
  };

  const confirmDeleteGroup = async () => {
    const target = groupDeleteTarget;
    if (!target) return;
    setGroupDeleteTarget(null);
    try {
      await api.deleteGroup(target.id);
      const next: FilterState =
        filter.type === 'group' && filter.value === target.id
          ? { type: 'nb', value: target.notebook_id }
          : filter;
      if (next !== filter) setFilter(next);
      await loadSidebarAndList(next);
      toast(t('app.groupDeleted'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.groupDeleted'));
    }
  };

  const handleToggleGroupCollapse = async (group: NoteGroup, collapsed: boolean) => {
    // 折叠状态是纯视图偏好，先本地生效再异步落库，避免等待网络造成迟滞
    setGroups((prev) => prev.map((g) => (g.id === group.id ? { ...g, collapsed } : g)));
    if (!online) return;
    try {
      await api.updateGroup(group.id, { collapsed });
    } catch {
      /* 折叠状态落库失败不影响本地视图 */
    }
  };

  const handleReorderGroups = async (notebookId: string, ids: string[]) => {
    const byId = new Map(groups.map((g) => [g.id, g]));
    setGroups((prev) => {
      const others = prev.filter((g) => g.notebook_id !== notebookId);
      const reordered = ids
        .map((id, idx) => {
          const g = byId.get(id);
          return g ? { ...g, sort: idx } : null;
        })
        .filter((g): g is NoteGroup => g !== null);
      return [...others, ...reordered];
    });
    if (!online) return;
    try {
      await api.reorderGroups(notebookId, ids);
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.groupOffline'));
      void refreshGroups();
    }
  };

  const handleMoveNoteToGroup = async (groupId: string | null) => {
    if (!activeNote) return;
    if (!online) {
      toast(t('app.groupOffline'));
      return;
    }
    const targetNote = isDraftNoteId(activeNote.id)
      ? await ensureRealNote(activeNote)
      : activeNote;
    if (!targetNote) return;
    await saveCoordRef.current.waitForIdle(targetNote.id);
    const baseVer = saveCoordRef.current.getVersion(targetNote.id) ?? targetNote.version;
    try {
      const updated = await api.updateNote(targetNote.id, {
        group_id: groupId,
        base_version: baseVer,
      });
      saveCoordRef.current.updateVersion(updated.id, updated.version);
      draftRegistryRef.current.updateGroup(updated.id, groupId);
      setActiveNote(updated);
      rememberNote(updated);
      await loadSidebarAndList(filter);
      toast(t('app.groupMoved'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.groupMoved'));
    }
  };

  const handleChangeVisibility = async (nextVisibility: 'private' | 'family_read' | 'family_edit') => {
    if (!activeNote || isDraftNoteId(activeNote.id)) return;
    if (activeNote.is_locked && nextVisibility !== 'private') {
      toast(t('app.lockedCannotFamily'));
      return;
    }
    setBusyAction('visibility');
    try {
      await saveCoordRef.current.waitForIdle(activeNote.id);
      const baseVer = saveCoordRef.current.getVersion(activeNote.id) ?? activeNote.version;
      const updated = await api.updateNote(activeNote.id, {
        visibility: nextVisibility,
        base_version: baseVer,
      });
      saveCoordRef.current.updateVersion(updated.id, updated.version);
      setActiveNote(updated);
      rememberNote(updated);
      await loadSidebarAndList(filter);
      toast(
        nextVisibility === 'private'
          ? t('app.visPrivateToast')
          : nextVisibility === 'family_read'
            ? t('app.visFamilyReadToast')
            : t('app.visFamilyEditToast'),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.visChangeFailed'));
    } finally {
      setBusyAction((cur) => (cur === 'visibility' ? null : cur));
    }
  };

  const handleToggleTask = (lineIdx: number) => {
    if (activeNote?.can_edit === false) return;
    const lines = body.split('\n');
    const cur = lines[lineIdx];
    if (cur == null) return;
    lines[lineIdx] = /\[[xX]\]/.test(cur) ? cur.replace(/\[[xX]\]/, '[ ]') : cur.replace('[ ]', '[x]');
    setBody(lines.join('\n'));
    setDirty(true);
  };

  const handleDeleteNote = async () => {
    if (!activeNote) return;
    const targetId = activeNote.id;
    const targetNb = activeNote.notebook_id;
    if (isDraftNoteId(targetId)) {
      const real = draftRegistryRef.current.getRealNote(targetId);
      if (!real) {
        draftRegistryRef.current.markDeleted(targetId);
        activeNoteIdRef.current = null;
        const remain = notes.filter((n) => n.id !== targetId);
        setNotes(remain);
        setNotebooks((prev) =>
          prev.map((nb) =>
            nb.id === targetNb ? { ...nb, note_count: Math.max(0, nb.note_count - 1) } : nb,
          ),
        );
        setActiveNote(null);
        setTitle('');
        setBody('');
        setDirty(false);
        setSaveState('READY');
        setSaveStatus('idle');
        if (isMobile) {
          // 手机端：删除后回到笔记列表，不自动切到下一篇
          setMobilePane('list');
        } else if (remain[0]) {
          void openNote(remain[0].id);
        } else {
          setMobilePane('list');
        }
        toast(t('app.movedTrashToast'));
        return;
      }
    }
    const realId = draftRegistryRef.current.getRealId(targetId);
    setBusyAction('delete');
    try {
      await api.deleteNote(realId);
      draftRegistryRef.current.markDeleted(targetId);
      draftRegistryRef.current.markDeleted(realId);
      noteMemCacheRef.current.delete(realId);
      void removeCachedNote(realId);
      activeNoteIdRef.current = null;
      setNotes((prev) => prev.filter((n) => n.id !== targetId && n.id !== realId));
      setActiveNote(null);
      setTitle('');
      setBody('');
      setDirty(false);
      const list = await loadSidebarAndList(filter);
      if (isMobile) {
        // 手机端：删除后回到上一级笔记列表
        setMobilePane('list');
      } else if (list[0]) {
        void openNote(list[0].id);
      } else {
        setMobilePane('list');
      }
      toast(t('app.movedTrashToast'));
    } catch (err) {
      toast(err instanceof Error ? err.message : t('app.deleteRetryToast'));
    } finally {
      setBusyAction((cur) => (cur === 'delete' ? null : cur));
    }
  };

  // 从列表左滑删除：先弹确认框，确认后真正移除
  const confirmDeleteNote = async (note: NoteSummary) => {
    setPendingDelete(null);
    setSwipedNoteId(null);
    if (activeNote?.id === note.id) {
      await handleDeleteNote();
      return;
    }
    if (isDraftNoteId(note.id) && !draftRegistryRef.current.getRealNote(note.id)) {
      draftRegistryRef.current.markDeleted(note.id);
      setNotes((prev) => prev.filter((n) => n.id !== note.id));
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === note.notebook_id ? { ...nb, note_count: Math.max(0, nb.note_count - 1) } : nb,
        ),
      );
      toast(t('app.movedTrashToast'));
      return;
    }
    try {
      const realId = draftRegistryRef.current.getRealId(note.id);
      await api.deleteNote(realId);
      draftRegistryRef.current.markDeleted(note.id);
      draftRegistryRef.current.markDeleted(realId);
      noteMemCacheRef.current.delete(realId);
      void removeCachedNote(realId);
      setNotes((prev) => prev.filter((n) => n.id !== note.id && n.id !== realId));
      await loadSidebarAndList(filter);
      toast(t('app.movedTrashToast'));
    } catch {
      toast(t('app.deleteRetryToast'));
    }
  };

  const handleExportMd = () => {
    if (!activeNote) return;
    if (activeNote.is_locked && !vaultKey) {
      toast(t('app.unlockVaultToExport'));
      return;
    }
    const mdBlob = new Blob([`# ${title || t('note.untitled')}\n\n${body}`], { type: 'text/markdown;charset=utf-8' });
    void saveFile(mdBlob, `${(title || 'note').replace(/[/\\:*?"<>|]/g, '_')}.md`);
  };

  const handleRestoreConflictAsCopy = async () => {
    if (!activeNote) return;
    setBusyAction('conflict-copy');
    try {
      const copy = await api.createNote(
        activeNote.notebook_id,
        `${title || t('app.conflictCopyTitleFallback')}${t('app.conflictCopySuffix')}`,
        body,
      );
      setConflictVer(null);
      await loadSidebarAndList(filter);
      await openNote(copy.id);
      toast(t('app.savedConflictCopy'));
    } finally {
      setBusyAction((cur) => (cur === 'conflict-copy' ? null : cur));
    }
  };

  const handleCopyAiCreatePrompt = async () => {
    const baseUrl = resolvePublicBaseUrl(serverUrl, auth?.public_domain);
    const nb =
      filter.type === 'nb'
        ? notebooks.find((n) => n.id === filter.value)
        : undefined;
    const prompt = buildCreateNotePrompt({
      baseUrl,
      notebookId: nb?.id,
      notebookName: nb ? notebookLabel(nb) : undefined,
    });
    const ok = await copyTextSafely(prompt);
    toast(ok ? t('app.copiedAiCreatePrompt') : t('share.copyPermFailed'));
  };

  const handleCopyNoteAiGrant = async (
    target: { id: string; title: string; notebook_id: string; is_locked?: boolean },
    kind: 'prompt' | 'link',
  ) => {
    if (!online) {
      toast(t('app.offlineCannotAiLink'));
      return;
    }
    if (target.is_locked) {
      toast(t('app.lockedCannotAi'));
      return;
    }
    const busyKey = `ai-grant:${target.id}`;
    setBusyAction(busyKey);
    try {
      let realId = draftRegistryRef.current.getRealId(target.id);
      if (isDraftNoteId(realId)) {
        const real = await ensureRealNote(target.id);
        if (!real) {
          toast(t('app.noteNotSyncedYet'));
          return;
        }
        realId = real.id;
      }
      const res = await api.createNoteAiGrant(realId);
      const baseUrl = resolvePublicBaseUrl(serverUrl, auth?.public_domain);
      const nbObj = notebooks.find((n) => n.id === target.notebook_id);
      const nbName = nbObj ? notebookLabel(nbObj) : undefined;
      const text =
        kind === 'link'
          ? buildNoteCollaborateLink(baseUrl, realId, res.grant_token)
          : buildCollaborateNotePrompt({
              baseUrl,
              noteId: realId,
              noteTitle: target.title,
              notebookName: nbName,
              grantToken: res.grant_token,
            });
      const ok = await copyTextSafely(text);
      if (!ok) {
        toast(t('share.copyPermFailed'));
        return;
      }
      toast(
        kind === 'link'
          ? t('app.copiedAiLinkOnly')
          : t('app.copiedAiPromptWithLink'),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.genAiLinkFailed'));
    } finally {
      setBusyAction((cur) => (cur === busyKey ? null : cur));
    }
  };

  const handleRevokeNoteAiGrants = async (noteId: string) => {
    if (!online) {
      toast(t('app.offlineCannotRevokeAi'));
      return;
    }
    const realId = draftRegistryRef.current.getRealId(noteId);
    if (isDraftNoteId(realId)) {
      toast(t('app.noteNoServerGrant'));
      return;
    }
    try {
      const res = await api.revokeNoteAiGrants(realId);
      toast(
        res.revoked > 0
          ? t('app.revokedAiLinksCount', { count: res.revoked })
          : t('app.noActiveAiLinks'),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : t('app.revokeAiFailed'));
    }
  };

  const focusEditorBody = useCallback(
    (pos?: 'start' | 'end') => {
      if (activeNote?.is_locked && !vaultKey) return;
      if (online && mode !== 'edit') {
        setMode('edit');
      }
      requestAnimationFrame(() => {
        cmRef.current?.focus(pos);
        window.setTimeout(() => cmRef.current?.focus(pos), 0);
      });
    },
    [activeNote?.is_locked, mode, online, vaultKey],
  );

  useEffect(() => {
    syncNowRef.current = syncNow;
  }, [syncNow]);

  // 桌面客户端窗口拖动与双击标题栏缩放代理（绕过子元素拦截 data-tauri-drag-region）
  useEffect(() => {
    if (!isDesktopApp()) return;
    const interactiveSel = 'button, a, input, select, textarea, option, label, [contenteditable="true"], .no-drag';
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.detail !== 1) return;
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest('[data-tauri-drag-region]') || target.closest(interactiveSel)) {
        return;
      }
      e.preventDefault();
      void startWindowDrag();
    };
    const onDblClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest('[data-tauri-drag-region]') || target.closest(interactiveSel)) {
        return;
      }
      e.preventDefault();
      void toggleWindowMaximize();
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('dblclick', onDblClick);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('dblclick', onDblClick);
    };
  }, []);

  useEffect(() => {
    const onSwitchServer = () => {
      if (isNativeApp()) setSwitchingServer(true);
    };
    const onLockVaultEvent = () => {
      if (vaultKey) {
        lockVault();
        toast(t('app.vaultLocked'));
      }
    };
    const onCloseRequested = () => {
      setCloseRemember(true);
      setClosePromptOpen(true);
    };
    window.addEventListener('motely:switch-server', onSwitchServer);
    window.addEventListener('motely:lock-vault', onLockVaultEvent);
    window.addEventListener('motely:close-requested', onCloseRequested);
    const onMenuCheckUpdate = () => {
      void handleCheckUpdate(true);
    };
    const onUpdateProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateProgressEvent>).detail;
      if (detail) setUpdateProgress(detail);
    };
    window.addEventListener('motely:check-update', onMenuCheckUpdate);
    window.addEventListener('motely:update-progress', onUpdateProgress);
    return () => {
      window.removeEventListener('motely:switch-server', onSwitchServer);
      window.removeEventListener('motely:lock-vault', onLockVaultEvent);
      window.removeEventListener('motely:close-requested', onCloseRequested);
      window.removeEventListener('motely:check-update', onMenuCheckUpdate);
      window.removeEventListener('motely:update-progress', onUpdateProgress);
    };
  }, [handleCheckUpdate, lockVault, toast, vaultKey]);

  // 跟踪上传是否正在进行：关闭窗口时提示用户上传会继续 / 可取消
  useEffect(() => {
    const onUploadProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{ active?: boolean; stage?: string }>).detail;
      if (!detail) return;
      if (detail.stage === 'done' || detail.stage === 'error' || detail.stage === 'cancelled') {
        setUploadInFlight(false);
        return;
      }
      setUploadInFlight(detail.active !== false);
    };
    const onNativeTransfer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ direction?: string; stage?: string }>).detail;
      if (!detail || detail.direction !== 'upload') return;
      if (detail.stage === 'done' || detail.stage === 'cancelled') {
        setUploadInFlight(false);
        return;
      }
      setUploadInFlight(true);
    };
    window.addEventListener('motely:upload-progress', onUploadProgress);
    window.addEventListener('motely:transfer-progress', onNativeTransfer);
    return () => {
      window.removeEventListener('motely:upload-progress', onUploadProgress);
      window.removeEventListener('motely:transfer-progress', onNativeTransfer);
    };
  }, []);

  useEffect(() => {
    if (!isNativeApp()) return;
    getUpdateSettings()
      .then((s) => setUpdateSettingsState(s))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isNativeApp() || isLocalOfflineMode() || !auth?.authenticated || !updateSettings) return;
    if (!updateSettings.auto_check || autoCheckedOnceRef.current) return;
    autoCheckedOnceRef.current = true;
    const timer = window.setTimeout(() => {
      void handleCheckUpdate(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [auth?.authenticated, handleCheckUpdate, updateSettings]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const onQuickCapture = () => setQuickCaptureOpen(true);
    const onOnline = () => {
      setOnline(true);
      void syncNowRef.current({ silent: true });
    };
    const onOffline = () => setOnline(false);
    const onFocus = () => {
      void syncNowRef.current({ silent: true });
    };

    window.addEventListener('motely:quick-capture', onQuickCapture);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
      }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (e.altKey && (e.code === 'Space' || (e.shiftKey && k === 'n'))) {
        e.preventDefault();
        setQuickCaptureOpen(true);
      } else if (mod && e.shiftKey && k === 'l') {
        e.preventDefault();
        if (vaultKey) {
          lockVault();
          toast(t('app.vaultLockedNow'));
        }
      } else if (mod && k === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      } else if (mod && k === 'n') {
        e.preventDefault();
        void handleNewNote();
      } else if (mod && e.key === '/') {
        e.preventDefault();
        setMode((m) => (m === 'preview' ? 'edit' : 'preview'));
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setZen((z) => !z);
      } else if (mod && k === 's') {
        e.preventDefault();
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (activeNote && online) void persistNote(title, body, activeNote);
      }
    };
    window.addEventListener('keydown', onKey);

    const reconnectTimer = window.setInterval(() => {
      if (!online || outboxCount > 0) {
        void api
          .health()
          .then((h) => {
            if (h.ok) {
              setOnline(true);
              void syncNowRef.current({ silent: true });
            }
          })
          .catch(() => setOnline(false));
      }
    }, 10_000);

    const syncPollTimer = window.setInterval(() => {
      if (online) {
        void syncNowRef.current({ silent: true });
      }
    }, 30_000);

    return () => {
      window.removeEventListener('motely:quick-capture', onQuickCapture);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
      window.clearInterval(reconnectTimer);
      window.clearInterval(syncPollTimer);
    };
  }, [auth?.authenticated, activeNote, body, handleNewNote, lockVault, online, outboxCount, persistNote, title, toast, vaultKey]);

  useEffect(() => {
    const w = window as unknown as { __MOTELY_HANDLE_BACK__?: () => boolean };
    w.__MOTELY_HANDLE_BACK__ = () => {
      if (cmdkOpen) {
        setCmdkOpen(false);
        return true;
      }
      if (quickCaptureOpen) {
        setQuickCaptureOpen(false);
        return true;
      }
      if (mobileNavOpen) {
        setMobileNavOpen(false);
        return true;
      }
      if (filter.type !== 'vault' && filter.type !== 'settings' && mobilePane === 'editor') {
        setMobilePane('list');
        return true;
      }
      return false;
    };
    return () => {
      delete w.__MOTELY_HANDLE_BACK__;
    };
  }, [cmdkOpen, quickCaptureOpen, mobileNavOpen, mobilePane, filter.type]);

  useEffect(() => {
    let baseWidth = window.innerWidth;
    let baseHeight = window.innerHeight;
    let nativeKbHeight = 0;
    let settleTimer: number | null = null;
    let rafId: number | null = null;

    const applyMetrics = () => {
      if (Math.abs(window.innerWidth - baseWidth) > 40) {
        baseWidth = window.innerWidth;
        if (nativeKbHeight === 0) {
          baseHeight = window.innerHeight;
        }
      }
      const vv = window.visualViewport;
      const vvShrunk = vv ? Math.max(0, baseHeight - vv.height) : 0;
      if (nativeKbHeight === 0 && vvShrunk < 80 && window.innerHeight > baseHeight) {
        baseHeight = window.innerHeight;
      }
      const shrunkBySystem = Math.max(0, baseHeight - window.innerHeight);
      const effectiveKb = Math.max(nativeKbHeight, vvShrunk > 120 ? vvShrunk : 0);
      const overlap = effectiveKb > 0 ? Math.max(0, Math.round(effectiveKb - shrunkBySystem)) : 0;

      const root = document.documentElement;
      root.style.setProperty('--kb-overlap', `${overlap}px`);
      root.dataset.keyboardOpen = effectiveKb > 0 ? '1' : '0';
      window.dispatchEvent(new CustomEvent('motely:viewport-resized'));
    };

    const scheduleSync = () => {
      applyMetrics();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        applyMetrics();
      });
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        applyMetrics();
      }, 140);
    };

    const onNativeKeyboard = (e: Event) => {
      const detail = (e as CustomEvent<{ height?: number }>).detail;
      nativeKbHeight = Math.max(0, Number(detail?.height || 0));
      scheduleSync();
    };

    const vv = window.visualViewport;
    window.addEventListener('motely:keyboard-change', onNativeKeyboard);
    window.addEventListener('resize', scheduleSync);
    vv?.addEventListener('resize', scheduleSync);

    return () => {
      window.removeEventListener('motely:keyboard-change', onNativeKeyboard);
      window.removeEventListener('resize', scheduleSync);
      vv?.removeEventListener('resize', scheduleSync);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      document.documentElement.style.setProperty('--kb-overlap', '0px');
      delete document.documentElement.dataset.keyboardOpen;
    };
  }, []);

  const attachmentMap = useMemo(() => {
    const map: Record<string, AttachmentMeta> = { ...localAtts };
    if (activeNote) {
      for (const a of activeNote.attachments) {
        map[a.sha256] = a;
      }
    }
    return map;
  }, [activeNote, localAtts]);

  const confirmE2eeToDrop = useCallback((fileName: string): Promise<boolean> => {
    return new Promise((resolve) => {
      setE2eeDropConfirm({ fileName, resolve });
    });
  }, []);

  const jumpToNoteFromDrop = useCallback(
    async (noteId: string) => {
      const realId = draftRegistryRef.current.getRealId(noteId);
      setFilter({ type: 'all' });
      void loadSidebarAndList({ type: 'all' });
      setMobilePane('editor');
      await openNote(realId);
    },
    [loadSidebarAndList, openNote],
  );

  const handleSaveAttachmentToDrop = useCallback(
    async (
      sha256: string,
      meta: AttachmentMeta,
      noteTitleOverride?: string,
    ): Promise<'saved' | 'exists' | 'cancelled'> => {
      if (!online) {
        toast(t('app.offlineDropUnavailable'));
        return 'cancelled';
      }
      const noteLabel = (noteTitleOverride ?? (activeNote?.is_locked && !vaultKey ? '' : title))?.trim();
      const dropNote = noteLabel ? t('app.fromNotePrefix', { title: noteLabel }) : '';

      if (!meta.e2ee) {
        try {
          const res = await api.saveAttachmentToDrop({
            sha256,
            orig_name: meta.orig_name,
            note: dropNote,
            pinned: false,
          });
          setDropRefresh((n) => n + 1);
          if (!res.already_exists) {
            setDropCount((c) => c + 1);
          }
          toast(
            res.already_exists
              ? t('app.dropExistsToast', { name: meta.orig_name })
              : t('app.dropSavedToast', { name: meta.orig_name }),
            {
              label: t('app.viewAction'),
              onClick: () => {
                setLightbox(null);
                setFilter({ type: 'drop' });
                setMobileNavOpen(false);
              },
            },
          );
          return res.already_exists ? 'exists' : 'saved';
        } catch (err) {
          toast(err instanceof Error ? err.message : t('app.saveToDropFailed'));
          return 'cancelled';
        }
      }

      if (!vaultKey) {
        toast(t('app.unlockVaultForDrop'));
        requestVaultUnlock();
        return 'cancelled';
      }
      if (!meta.enc_nonce) {
        toast(t('app.missingEncParams'));
        return 'cancelled';
      }

      const confirmed = await confirmE2eeToDrop(meta.orig_name);
      if (!confirmed) return 'cancelled';

      try {
        let plainBytes: Uint8Array;
        const cachedBlobUrl = meta.is_image ? getCachedE2eeImageUrl(sha256) : null;
        if (cachedBlobUrl) {
          const resp = await fetch(cachedBlobUrl);
          plainBytes = new Uint8Array(await resp.arrayBuffer());
        } else {
          const cipherBuf = await api.fetchAttachmentBytes(sha256);
          plainBytes = await decryptBinary(vaultKey, cipherBuf, meta.enc_nonce);
        }
        const copy = new Uint8Array(plainBytes.byteLength);
        copy.set(plainBytes);
        const file = new File([copy.buffer], meta.orig_name, {
          type: meta.mime || 'application/octet-stream',
        });
        await api.uploadDrop(file, { note: dropNote, pinned: false });
        setDropCount((c) => c + 1);
        setDropRefresh((n) => n + 1);
        toast(t('app.decryptedDropSavedToast', { name: meta.orig_name }), {
          label: t('app.viewAction'),
          onClick: () => {
            setLightbox(null);
            setFilter({ type: 'drop' });
            setMobileNavOpen(false);
          },
        });
        return 'saved';
      } catch (err) {
        toast(err instanceof Error ? err.message : t('app.e2eeDropFailed'));
        return 'cancelled';
      }
    },
    [
      activeNote?.is_locked,
      confirmE2eeToDrop,
      online,
      requestVaultUnlock,
      t,
      title,
      toast,
      vaultKey,
    ],
  );

  const executeSendDropToNote = useCallback(
    async (
      dropFile: DropFile,
      target: SendToNoteTarget,
      caption: string,
      overrideVaultKey?: CryptoKey | null,
    ) => {
      const effectiveVk = overrideVaultKey ?? vaultKey;
      const targetLocked = target.mode !== 'new' && target.isLocked;
      if (targetLocked && !effectiveVk) {
        toast(t('app.targetLockedUnlockVault'));
        requestVaultUnlock((vk) => {
          void executeSendDropToNote(dropFile, target, caption, vk);
        });
        return;
      }

      let attMeta: AttachmentMeta;
      if (targetLocked && effectiveVk) {
        const plainBytes = await downloadVerifiedBytes(
          `/api/drop/${encodeURIComponent(dropFile.id)}/download`,
          dropFile.sha256,
          dropFile.size,
          undefined,
          dropFile.orig_name,
        );
        const { cipherBytes, enc_nonce } = await encryptBinary(effectiveVk, plainBytes);
        attMeta = await api.uploadE2eeAttachment(
          dropFile.orig_name,
          dropFile.mime || 'application/octet-stream',
          dropFile.is_image,
          enc_nonce,
          cipherBytes,
        );
      } else {
        const res = await api.promoteDropToAttachment(dropFile.id);
        attMeta = res.attachment;
      }

      const mediaMd = attMeta.is_image
        ? `![${attMeta.orig_name}](attachment://${attMeta.sha256})`
        : `[${attMeta.orig_name}](attachment://${attMeta.sha256})`;
      const cleanCaption = caption.trim();
      const snippet = cleanCaption ? `${cleanCaption}\n\n${mediaMd}` : mediaMd;

      let finalNoteId = '';
      let finalTitle = '';

      const isTargetActive =
        target.mode === 'active' ||
        (target.mode === 'existing' && activeNote?.id === target.noteId);

      if (isTargetActive && activeNote) {
        setLocalAtts((prev) => ({ ...prev, [attMeta.sha256]: attMeta }));
        const nextBody = body.trimEnd() ? `${body.trimEnd()}\n\n${snippet}` : snippet;
        setBody(nextBody);
        setDirty(true);
        void persistNote(title, nextBody);
        finalNoteId = draftRegistryRef.current.getRealId(activeNote.id);
        finalTitle = title || t('note.untitled');
      } else if (target.mode === 'new') {
        const created = await api.createNote(
          target.notebookId,
          target.title || dropFile.orig_name,
          snippet,
        );
        finalNoteId = created.id;
        finalTitle = created.title || t('note.untitled');
        void loadSidebarAndList(filterRef.current);
      } else {
        const realId = draftRegistryRef.current.getRealId(target.noteId);
        const full = await api.getNote(realId);
        if (full.is_locked) {
          if (!effectiveVk || !full.enc_nonce) {
            throw new Error(t('app.missingVaultKeyWrite'));
          }
          const plain = await decryptNotePayload(
            effectiveVk,
            full.id,
            full.version,
            full.body_md,
            full.enc_nonce,
          );
          const nextPlainBody = plain.body_md.trimEnd()
            ? `${plain.body_md.trimEnd()}\n\n${snippet}`
            : snippet;
          const enc = await encryptNotePayload(effectiveVk, full.id, full.version + 1, {
            title: plain.title,
            body_md: nextPlainBody,
          });
          await api.updateNote(full.id, {
            title: plain.title.trim() || t('note.untitled'),
            body_md: enc.ciphertext,
            enc_nonce: enc.enc_nonce,
            title_hint: noteTitleHint(plain.title) ?? null,
            base_version: full.version,
          });
          finalTitle = plain.title || t('app.lockedNotePlainTitle');
        } else {
          const nextPlainBody = full.body_md.trimEnd()
            ? `${full.body_md.trimEnd()}\n\n${snippet}`
            : snippet;
          await api.updateNote(full.id, {
            body_md: nextPlainBody,
            base_version: full.version,
          });
          finalTitle = full.title || t('note.untitled');
        }
        noteMemCacheRef.current.delete(full.id);
        finalNoteId = full.id;
        void loadSidebarAndList(filterRef.current);
      }

      setSendToNoteFile(null);
      toast(t('app.sentToNoteToast', { title: finalTitle }), {
        label: t('app.goViewAction'),
        onClick: () => {
          void jumpToNoteFromDrop(finalNoteId);
        },
      });
    },
    [
      activeNote,
      body,
      jumpToNoteFromDrop,
      loadSidebarAndList,
      persistNote,
      requestVaultUnlock,
      t,
      title,
      toast,
      vaultKey,
    ],
  );

  const handleSendDropToNote = useCallback(
    async (dropFile: DropFile, target: SendToNoteTarget, caption: string) => {
      if (!online) {
        toast(t('app.offlineSendNoteUnavailable'));
        return;
      }
      if (target.mode !== 'new' && target.isLocked && !vaultKey) {
        setSendToNoteFile(null);
        toast(t('app.targetLockedUnlockVault'));
        requestVaultUnlock((vk) => {
          void executeSendDropToNote(dropFile, target, caption, vk).catch((err) => {
            toast(err instanceof Error ? err.message : t('app.sendToNoteFailed'));
          });
        });
        return;
      }
      try {
        await executeSendDropToNote(dropFile, target, caption);
      } catch (err) {
        toast(err instanceof Error ? err.message : t('app.sendToNoteFailed'));
      }
    },
    [executeSendDropToNote, online, requestVaultUnlock, t, toast, vaultKey],
  );

  const openServerSwitch = useCallback(() => {
    setSwitchingServer(true);
  }, []);

  const activeNoteSummary = useMemo<NoteSummary | null>(() => {
    if (!activeNote) return null;
    return {
      id: activeNote.id,
      notebook_id: activeNote.notebook_id,
      title: activeNote.is_locked && vaultKey ? title : activeNote.title,
      excerpt: '',
      is_locked: activeNote.is_locked,
      pinned: activeNote.pinned,
      version: activeNote.version,
      updated_at: activeNote.updated_at,
      tags: activeNote.tags,
      has_image: activeNote.attachments.some((a) => a.is_image),
      has_file: activeNote.attachments.some((a) => !a.is_image),
    };
  }, [activeNote, title, vaultKey]);

  const openContextForActiveNote = useCallback(
    (e: React.MouseEvent) => {
      if (!activeNoteSummary) return;
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ x: e.clientX, y: e.clientY, note: activeNoteSummary });
    },
    [activeNoteSummary],
  );

  const resolvePlainNoteForMenu = useCallback(
    async (target: NoteSummary): Promise<{ title: string; body_md: string; note: Note } | null> => {
      if (activeNote && activeNote.id === target.id) {
        if (activeNote.is_locked && !vaultKey) {
          toast(t('app.unlockVaultForPrivateNote'));
          requestVaultUnlock();
          return null;
        }
        return { title, body_md: body, note: activeNote };
      }
      const mappedId = draftRegistryRef.current.getRealId(target.id);
      if (isDraftNoteId(mappedId)) {
        const entry = draftRegistryRef.current.getEntry(mappedId);
        if (!entry) return null;
        return {
          title: entry.pendingDraft?.title ?? entry.note.title,
          body_md: entry.pendingDraft?.bodyMd ?? entry.note.body_md,
          note: entry.note,
        };
      }
      const full = await api.getNote(mappedId);
      if (full.is_locked) {
        if (!vaultKey) {
          toast(t('app.unlockVaultForPrivateNote'));
          requestVaultUnlock();
          return null;
        }
        if (!full.enc_nonce) {
          toast(t('app.privateNoteMissingNonce'));
          return null;
        }
        const plain = await decryptNotePayload(vaultKey, full.id, full.version, full.body_md, full.enc_nonce);
        return { title: plain.title, body_md: plain.body_md, note: full };
      }
      return { title: full.title, body_md: full.body_md, note: full };
    },
    [activeNote, body, requestVaultUnlock, t, title, toast, vaultKey],
  );

  const lockOrUnlockTargetNote = useCallback(
    async (targetNote: Note, plainTitle: string, plainBody: string, vk: CryptoKey) => {
      setBusyAction('lock');
      try {
        await saveCoordRef.current.waitForIdle(targetNote.id);
        const baseVer = saveCoordRef.current.getVersion(targetNote.id) ?? targetNote.version;
        if (!targetNote.is_locked) {
          const nextVer = baseVer + 1;
          const enc = await encryptNotePayload(vk, targetNote.id, nextVer, {
            title: plainTitle,
            body_md: plainBody,
          });
          const locked = await api.lockNote(targetNote.id, {
            title_placeholder: plainTitle.trim() || t('note.untitled'),
            title_hint: noteTitleHint(plainTitle),
            ciphertext: enc.ciphertext,
            enc_nonce: enc.enc_nonce,
            base_version: baseVer,
          });
          saveCoordRef.current.updateVersion(
            locked.id,
            locked.version,
            computeNoteHash(locked.id, plainTitle, plainBody, true),
          );
          if (activeNote?.id === locked.id) {
            setActiveNote(locked);
            setDirty(false);
            setSaveState(`E2EE · v${locked.version}`);
            setSaveStatus('saved');
            triggerSavedPulse();
          }
          await loadSidebarAndList(filter);
          toast(t('app.noteLockedToast'));
        } else {
          const unlocked = await api.unlockNote(targetNote.id, {
            title: plainTitle,
            body_md: plainBody,
            base_version: baseVer,
          });
          saveCoordRef.current.updateVersion(
            unlocked.id,
            unlocked.version,
            computeNoteHash(unlocked.id, plainTitle, plainBody, false),
          );
          if (activeNote?.id === unlocked.id) {
            setActiveNote(unlocked);
            setDirty(false);
            setSaveState(`SAVED · v${unlocked.version}`);
            setSaveStatus('saved');
            triggerSavedPulse();
          }
          await loadSidebarAndList(filter);
          toast(t('app.noteUnlockedToast'));
        }
      } finally {
        setBusyAction((cur) => (cur === 'lock' ? null : cur));
      }
    },
    [activeNote?.id, filter, loadSidebarAndList, t, toast, triggerSavedPulse],
  );

  const applyCloseChoice = async (choice: 'background' | 'quit') => {
    setClosePromptOpen(false);
    if (closeRemember) {
      try {
        const saved = await setCloseBehavior(choice);
        setCloseBehaviorState(saved);
      } catch {
        /* ignore save error */
      }
    }
    if (choice === 'background') {
      await hideMainWindow();
    } else {
      await quitNativeApp();
    }
  };

  const closeConfirmModal = closePromptOpen ? (
    <div className="modal-bg" onClick={() => setClosePromptOpen(false)}>
      <div className="modal" style={{ width: 'min(430px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">// WINDOW CLOSE</div>
          <button type="button" className="icon-btn" onClick={() => setClosePromptOpen(false)}>
            <X size={16} />
          </button>
        </div>
        <h3 style={{ marginTop: 6 }}>{t('app.closeModalTitle')}</h3>
        <p className="modal-sub">
          {t('app.closeModalDescPrefix')}<code>⌥Space</code>{t('app.closeModalDescSuffix')}
        </p>
        {uploadInFlight && <p className="modal-sub close-upload-hint">{t('app.closeDuringUpload')}</p>}
        <label className="close-remember">
          <input
            type="checkbox"
            checked={closeRemember}
            onChange={(e) => setCloseRemember(e.target.checked)}
          />
          <span>{t('app.rememberCloseChoice')}</span>
        </label>
        <div className="close-modal-opts">
          <button type="button" className="btn-ghost" onClick={() => void applyCloseChoice('quit')}>
            {t('app.quitDirectly')}
          </button>
          <button type="button" className="btn-red" onClick={() => void applyCloseChoice('background')}>
            {t('app.runInBackground')}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  useEffect(() => {
    document.documentElement.classList.toggle('motely-demo', Boolean(demoInfo?.demo));
    return () => document.documentElement.classList.remove('motely-demo');
  }, [demoInfo?.demo]);

  const progressBar = (
    <>
      {demoInfo?.demo ? (
        <DemoBanner
          message={demoInfo.demo_message || t('demo.defaultMessage')}
          passphrase={demoInfo.demo_passphrase}
          maxUploadBytes={demoInfo.demo_max_upload_bytes}
        />
      ) : null}
      <div className="mac-drag-strip" data-tauri-drag-region />
      {showGlobalProgress ? <div className="global-progress" aria-hidden="true" /> : null}
      {closeConfirmModal}
      {groupModal && (
        <GroupNameModal
          title={
            groupModal.mode === 'create' ? t('app.groupNewTitle') : t('app.groupRenameTitle')
          }
          initial={groupModal.mode === 'rename' ? groupModal.group.name : ''}
          onSubmit={(name) => void submitGroupModal(name)}
          onClose={() => setGroupModal(null)}
        />
      )}
      {nbCreateOpen && (
        <GroupNameModal
          title={t('app.nbNewTitle')}
          maxLength={MAX_NOTEBOOK_NAME_CHARS}
          tooLongText={t('app.nbNameTooLong')}
          placeholder={t('app.nbNamePlaceholder')}
          eyebrow="// NOTEBOOK"
          onSubmit={(name) => void submitCreateNotebook(name)}
          onClose={() => setNbCreateOpen(false)}
        />
      )}
      {nbNameModal && (
        <GroupNameModal
          title={t('app.nbRenameTitle')}
          initial={
            nbNameModal.owner_id ? notebookLabel(nbNameModal) : nbNameModal.custom_name || ''
          }
          maxLength={MAX_NOTEBOOK_NAME_CHARS}
          tooLongText={t('app.nbNameTooLong')}
          placeholder={t('app.nbNamePlaceholder')}
          eyebrow="// NOTEBOOK"
          onSubmit={(name) => void submitNotebookRename(name)}
          onClose={() => setNbNameModal(null)}
        />
      )}
      {groupDeleteTarget && (
        <div className="modal-bg" onClick={() => setGroupDeleteTarget(null)}>
          <div
            className="modal"
            style={{ width: 'min(430px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// GROUP</div>
              <button type="button" className="icon-btn" onClick={() => setGroupDeleteTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <h3 style={{ marginTop: 6 }}>{t('app.groupDelete')}</h3>
            <p className="modal-sub">
              {t('app.groupDeleteConfirm', { name: groupDeleteTarget.name })}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="btn-ghost" onClick={() => setGroupDeleteTarget(null)}>
                {t('app.groupCancel')}
              </button>
              <button type="button" className="btn-red" onClick={() => void confirmDeleteGroup()}>
                {t('app.groupDelete')}
              </button>
            </div>
          </div>
        </div>
      )}
      {nbDeleteTarget && (
        <div className="modal-bg" onClick={() => setNbDeleteTarget(null)}>
          <div
            className="modal"
            style={{ width: 'min(430px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// NOTEBOOK</div>
              <button type="button" className="icon-btn" onClick={() => setNbDeleteTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <h3 style={{ marginTop: 6 }}>{t('app.nbDelete')}</h3>
            <p className="modal-sub">
              {t('app.nbDeleteConfirm', { name: notebookLabel(nbDeleteTarget) })}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="btn-ghost" onClick={() => setNbDeleteTarget(null)}>
                {t('app.groupCancel')}
              </button>
              <button type="button" className="btn-red" onClick={() => void confirmDeleteNotebook()}>
                {t('app.nbDelete')}
              </button>
            </div>
          </div>
        </div>
      )}
      {titleHintTarget && (
        <TitleHintModal
          initial={titleHintTarget.title_hint || ''}
          onSubmit={(hint) => void submitTitleHint(hint)}
          onClose={() => setTitleHintTarget(null)}
        />
      )}
    </>
  );

  if (!platformReady) {
    return (
      <>
        {progressBar}
        <ConnectingView
          phase="initializing"
          serverUrl={serverUrl}
          hasOfflineCache={hasOfflineCache}
          onSwitchServer={isNativeApp() ? openServerSwitch : undefined}
        />
      </>
    );
  }

  if (isNativeApp() && switchingServer) {
    return (
      <>
        {progressBar}
        <ServerConnectView
          initialUrl={serverUrl}
          isMobile={Boolean(platformInfo?.is_mobile)}
          hasOfflineCache={hasOfflineCache}
          canCancel={true}
          onCancel={() => setSwitchingServer(false)}
          onOfflineEnter={() => {
            setSwitchingServer(false);
            void bootstrapWorkspace();
          }}
          onConnected={(nextUrl) => {
            const changed = nextUrl !== serverUrl;
            setServerUrl(nextUrl);
            setSwitchingServer(false);
            setConnectError(null);
            setConnectLatencyMs(null);
            if (changed) {
              lockVault();
              noteMemCacheRef.current.clear();
              clearAllImageCaches();
              setActiveNote(null);
              setNotes([]);
              setNotebooks([]);
              setTags([]);
              void clearAllOfflineCache();
              void clearNativeSession();
            }
            setAuth(null);
            void bootstrapWorkspace();
          }}
        />
      </>
    );
  }

  if (!auth) {
    return (
      <>
        {progressBar}
        <ConnectingView
          phase={connectError ? 'error' : 'connecting'}
          serverUrl={serverUrl}
          errorMsg={connectError}
          latencyMs={connectLatencyMs}
          hasOfflineCache={hasOfflineCache}
          onRetry={() => void bootstrapWorkspace()}
          onSwitchServer={isNativeApp() ? openServerSwitch : undefined}
          onOfflineEnter={() => {
            setAuth({
              initialized: true,
              authenticated: true,
              totp_enabled: false,
              device_id: null,
              public_domain: null,
            });
            void loadSidebarAndList({ type: 'all' }).then((list) => {
              if (list[0]) void openNote(list[0].id);
            });
          }}
        />
      </>
    );
  }

  if (!auth.initialized) {
    return (
      <>
        {progressBar}
        <SetupView
          publicDomain={auth.public_domain}
          serverUrl={serverUrl}
          onSwitchServer={isNativeApp() ? openServerSwitch : undefined}
          onDone={() => void bootstrapWorkspace()}
        />
      </>
    );
  }

  if (!auth.authenticated) {
    return (
      <>
        {progressBar}
        <LoginView
          totpEnabled={auth.totp_enabled}
          initialPassphrase={demoInfo?.demo ? demoInfo.demo_passphrase || '' : ''}
          familyEnabled={Boolean(auth.family_enabled)}
          familyName={auth.family_name}
          hasMultipleUsers={Boolean(auth.has_multiple_users)}
          publicDomain={auth.public_domain}
          serverUrl={serverUrl}
          onSwitchServer={isNativeApp() ? openServerSwitch : undefined}
          onSuccess={() => void bootstrapWorkspace()}
        />
      </>
    );
  }

  const isLockedNoteBlocked = Boolean(activeNote?.is_locked && !vaultKey);
  const currentUserId = auth.user?.id;
  const isOwnerUser = !auth.user || auth.user.role === 'owner';
  const isNoteOwner = !activeNote?.owner_id || !currentUserId || activeNote.owner_id === currentUserId;
  const canEditNote = activeNote?.can_edit !== false;
  const canDeleteNote = activeNote?.can_delete !== false;

  const filterTitle =
    filter.type === 'all'
      ? t('app.navAllNotes')
      : filter.type === 'pinned'
        ? t('app.navPinned')
        : filter.type === 'trash'
          ? t('app.navTrash')
          : filter.type === 'vault'
            ? t('app.navVault')
            : filter.type === 'drop'
              ? t('app.navDrop')
              : filter.type === 'settings'
                ? t('app.navSettings')
                : filter.type === 'tag'
                  ? `#${filter.value}`
                  : filter.type === 'group'
                    ? (() => {
                        // 分组被删（例如另一台设备删掉）后 filter 可能还指着它：
                        // 标题回退到所属笔记本，组内笔记此刻也确实回到了那个笔记本
                        const g = groups.find((x) => x.id === filter.value);
                        if (g) return g.name;
                        const nb = notebooks.find((b) => b.id === filter.notebook);
                        return nb ? notebookLabel(nb) : filter.value;
                      })()
                    : (() => {
                        const found = notebooks.find((b) => b.id === filter.value);
                        return found ? notebookLabel(found) : filter.value;
                      })();

  const selectSidebarFilter = (next: FilterState, reloadList = true) => {
    setMobileNavOpen(false);
    setMobilePane('list');
    setFilter(next);
    if (next.type === 'vault') {
      void api.vaultKeys().then(setVaultMeta).catch(() => {});
    } else if (reloadList) {
      void loadSidebarAndList(next);
    }
  };

  const serverFeaturesEnabled = !isLocalOfflineMode() && online;

  return (
    <>
    {progressBar}
    <div
      className={`app-shell${zen && filter.type !== 'settings' && filter.type !== 'vault' ? ' zen' : ''}${mobileNavOpen ? ' mobile-nav-open' : ''}`}
    >
      <div className="mobile-nav-backdrop" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
      <aside className="sidebar">
        <div className="brand" data-tauri-drag-region>
          <BrandLogo />
          <span className="brand-word">MOTELY</span>
          {locale === 'zh-CN' && <span className="brand-cn">{t('common.brandCn')}</span>}
          <button
            type="button"
            className="icon-btn mobile-only"
            style={{ marginLeft: 'auto' }}
            onClick={() => setMobileNavOpen(false)}
            aria-label={t('app.closeMenuAria')}
          >
            <X size={16} />
          </button>
        </div>

        {auth.family_enabled && auth.user && (
          <button
            type="button"
            className="sb-member-badge"
            onClick={() => selectSidebarFilter({ type: 'settings' }, false)}
            title={t('app.currentUserTitle', { name: auth.user.display_name, username: auth.user.username })}
          >
            <span
              className="member-avatar-dot"
              style={{ background: auth.user.avatar_color || '#f43d3f' }}
            >
              {(auth.user.display_name || auth.user.username || 'U').slice(0, 1).toUpperCase()}
            </span>
            <span className="sb-member-name">{auth.user.display_name}</span>
            <span className="sb-member-role">{auth.user.role === 'owner' ? t('app.roleOwner') : t('app.roleMember')}</span>
          </button>
        )}

        <button
          className="sb-search"
          onClick={() => {
            setMobileNavOpen(false);
            setCmdkOpen(true);
          }}
        >
          <Search size={15} />
          <span>{t('app.searchTrigger')}</span>
          <span className="kbd">⌘K</span>
        </button>

        <button
          className={`nav-item${filter.type === 'all' ? ' on' : ''}`}
          onClick={() => selectSidebarFilter({ type: 'all' })}
        >
          <Book size={15} />
          {t('app.navAllNotes')}
          <span className="count">{notebooks.reduce((s, b) => s + b.note_count, 0)}</span>
        </button>

        <button
          className={`nav-item${filter.type === 'pinned' ? ' on' : ''}`}
          onClick={() => selectSidebarFilter({ type: 'pinned' })}
        >
          <Pin size={15} />
          {t('app.navPinned')}
        </button>

        <button
          className={`nav-item${filter.type === 'vault' ? ' on' : ''}`}
          onClick={() => selectSidebarFilter({ type: 'vault' }, false)}
        >
          <KeyRound size={15} style={{ color: 'var(--red)' }} />
          {t('app.navVault')}
          <span className="count">
            {vaultKey ? vaultItems.length : (vaultMeta?.item_count ?? 0)}
            {vaultKey ? ' 🔓' : ' 🔒'}
          </span>
        </button>

        {serverFeaturesEnabled && (
          <button
            className={`nav-item${filter.type === 'drop' ? ' on' : ''}`}
            onClick={() => selectSidebarFilter({ type: 'drop' }, false)}
          >
            <CloudUpload size={15} style={{ color: 'var(--red)' }} />
            {t('app.navDrop')}
            <span className="count">{dropCount}</span>
          </button>
        )}

        <button
          className="nav-item"
          onClick={() => {
            setMobileNavOpen(false);
            setQuickCaptureOpen(true);
          }}
          title={t('app.quickCaptureTip')}
        >
          <Send size={15} />
          {t('app.quickCaptureLabel')}
          {outboxCount > 0 ? (
            <span className="outbox-badge" style={{ marginLeft: 'auto' }}>{outboxCount}</span>
          ) : (
            <span className="count kbd-hint">⌥Space</span>
          )}
        </button>

        <div className="sb-label-row">
          <div className="sb-label">{t('app.secNotebooks')}</div>
          <button
            className="sb-icon-btn sb-nb-new"
            title={t('app.nbNew')}
            aria-label={t('app.nbNew')}
            onClick={() => {
              if (!online) {
                toast(t('app.nbOffline'));
                return;
              }
              setNbCreateOpen(true);
            }}
          >
            <Plus size={13} />
          </button>
        </div>
        {notebooks.map((nb) => {
          const nbActive =
            (filter.type === 'nb' && filter.value === nb.id) ||
            (filter.type === 'group' && filter.notebook === nb.id);
          const nbMenuOpen = nbMenuFor === nb.id;
          const nbCanRename = nb.scope !== 'family';
          const nbCanDelete = Boolean(nb.owner_id) && nb.owner_id === currentUserId;
          return (
            <div key={nb.id} className="sb-nb-block">
              {/* 菜单挂在行内：判断「点到外面」以整行为界，点菜单自己不算外面 */}
              <div
                className={`sb-nb-row${nbMenuOpen ? ' menu-open' : ''}`}
                ref={nbMenuOpen ? nbMenuRef : undefined}
              >
                <button
                  className={`nav-item${nbActive ? ' on' : ''}`}
                  onClick={() => selectSidebarFilter({ type: 'nb', value: nb.id })}
                >
                  {nb.id === 'inbox' ? (
                    <Inbox size={15} />
                  ) : nb.id === 'family' ? (
                    <Users size={15} style={{ color: 'var(--red)' }} />
                  ) : (
                    <Book size={15} />
                  )}
                  {notebookLabel(nb)}
                  <span className="count">{nb.note_count}</span>
                </button>
                <div className="sb-nb-actions">
                  <button
                    className="sb-icon-btn sb-nb-add"
                    title={t('app.groupNew')}
                    aria-label={t('app.groupNew')}
                    onClick={() => void handleCreateGroup(nb.id)}
                  >
                    <Plus size={14} />
                  </button>
                  <div className="sb-group-more">
                    <button
                      className="sb-icon-btn sb-nb-more"
                      title={t('app.nbMenu')}
                      aria-label={t('app.nbMenu')}
                      data-open={nbMenuOpen ? 'true' : undefined}
                      onClick={() => setNbMenuFor((cur) => (cur === nb.id ? null : nb.id))}
                    >
                      <MoreHorizontal size={14} />
                    </button>
                    {nbMenuOpen && (
                      <div className="sb-group-menu">
                        <button
                          onClick={() => {
                            setNbMenuFor(null);
                            void handleCreateGroup(nb.id);
                          }}
                        >
                          {t('app.groupNew')}
                        </button>
                        {nbCanRename && (
                          <button
                            onClick={() => {
                              setNbMenuFor(null);
                              handleRenameNotebook(nb);
                            }}
                          >
                            {t('app.nbRename')}
                          </button>
                        )}
                        {nbCanRename && nb.custom_name?.trim() ? (
                          <button
                            onClick={() => {
                              setNbMenuFor(null);
                              void resetNotebookName(nb);
                            }}
                          >
                            {t('app.nbRenameReset')}
                          </button>
                        ) : null}
                        {nbCanDelete && (
                          <button
                            className="danger"
                            onClick={() => {
                              setNbMenuFor(null);
                              requestDeleteNotebook(nb);
                            }}
                          >
                            {t('app.nbDelete')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {nbActive && (
                <GroupTree
                  notebooks={notebooks}
                  groups={groups}
                  activeNotebookId={nb.id}
                  activeGroupKey={filter.type === 'group' ? filter.value : null}
                  offline={!online}
                  onSelectGroup={(nbId, groupKey) =>
                    selectSidebarFilter({ type: 'group', value: groupKey, notebook: nbId })
                  }
                  onRenameGroup={(g) => void handleRenameGroup(g)}
                  onDeleteGroup={(g) => void handleDeleteGroup(g)}
                  onToggleCollapse={(g, collapsed) => void handleToggleGroupCollapse(g, collapsed)}
                  onReorderGroups={(nbId, ids) => void handleReorderGroups(nbId, ids)}
                />
              )}
            </div>
          );
        })}

        {tags.length > 0 && (
          <>
            <div className="sb-label">{t('app.secTags')}</div>
            <div className="sb-tags">
              {tags.map((tg) => (
                <button
                  key={tg.tag}
                  className={`sb-tag${filter.type === 'tag' && filter.value === tg.tag ? ' on' : ''}`}
                  onClick={() => selectSidebarFilter({ type: 'tag', value: tg.tag })}
                >
                  #{tg.tag}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="sb-bottom">
          <button
            className={`nav-item${filter.type === 'trash' ? ' on' : ''}`}
            onClick={() => selectSidebarFilter({ type: 'trash' })}
          >
            <Trash2 size={15} />
            {t('app.navTrash')}
          </button>
          <button
            className={`nav-item${filter.type === 'settings' ? ' on' : ''}`}
            onClick={() => selectSidebarFilter({ type: 'settings' }, false)}
          >
            <Shield size={15} />
            {t('app.navSettings')}
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button className="nav-item" style={{ flex: 1 }} onClick={() => setDark((d) => !d)}>
              {dark ? <Sun size={15} /> : <Moon size={15} />}
              {dark ? t('common.lightMode') : t('common.darkMode')}
            </button>
            <LanguageToggle compact className="nav-lang-btn" />
          </div>
        </div>
      </aside>

      <main className="workspace">
        <header className="mobile-topbar">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setMobileNavOpen(true)}
            aria-label={t('app.openMenuAria')}
          >
            <Menu size={18} />
          </button>
          <div className="mobile-topbar-title">
            <span className="mobile-topbar-name">{filterTitle}</span>
            {filter.type !== 'vault' &&
              filter.type !== 'settings' &&
              filter.type !== 'trash' &&
              filter.type !== 'drop' && (
                <span className="mobile-topbar-count">
                  {(workspaceLoading || listLoading) && notes.length === 0 ? '…' : notes.length}
                </span>
              )}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setCmdkOpen(true)}
            aria-label={t('app.searchAria')}
          >
            <Search size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setQuickCaptureOpen(true)}
            aria-label={t('app.quickCaptureAria')}
            style={{ position: 'relative' }}
          >
            <Send size={15} />
            {outboxCount > 0 && <span className="mobile-dot-badge" />}
          </button>
          {filter.type !== 'vault' && filter.type !== 'settings' && filter.type !== 'trash' && (
            <button
              type="button"
              className="icon-btn red"
              disabled={!online}
              onClick={() => handleNewNote()}
              title={t('app.newNoteTip')}
              aria-label={t('app.newNoteAria')}
            >
              <Plus size={16} />
            </button>
          )}
        </header>
        {(!online || outboxCount > 0) && (
          <div className="offline-banner">
            <WifiOff size={14} style={{ color: online ? 'var(--green)' : 'var(--red)' }} />
            <span style={{ flex: 1 }}>
              {online
                ? t('app.bannerOnlineOutbox', { count: outboxCount })
                : t('app.bannerOfflineBase', {
                    outbox: outboxCount > 0 ? t('app.bannerOfflineOutbox', { count: outboxCount }) : '',
                  })}
            </span>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => void flushOutbox().then(() => loadSidebarAndList(filter))}
            >
              {t('app.reconnectAndSync')}
            </button>
          </div>
        )}
        {filter.type === 'vault' ? (
          <VaultView
            vaultMeta={vaultMeta}
            vaultKey={vaultKey}
            items={vaultItems}
            idleLeftSec={vaultIdleLeftSec}
            focusItemId={vaultFocusItemId}
            onOpenUnlockModal={() => requestVaultUnlock()}
            onLock={() => {
              lockVault();
              toast(t('app.vaultLocked'));
            }}
            onItemsChanged={(next) => {
              setVaultItems(next);
              setVaultMeta((prev) => (prev ? { ...prev, item_count: next.length } : prev));
            }}
            onVaultKeysUpdated={(nextKeys) => {
              setVaultMeta((prev) =>
                prev ? { ...prev, initialized: true, keys: nextKeys } : prev,
              );
            }}
            onNeedStepUp={(retry) => setStepUpRetry(() => retry)}
            onCopySecret={copySecret}
            onToast={toast}
          />
        ) : filter.type === 'drop' ? (
          <DropView
            refreshSignal={dropRefresh}
            baseUrl={resolvePublicBaseUrl(serverUrl, auth?.public_domain)}
            familyEnabled={Boolean(auth.family_enabled)}
            currentUserId={currentUserId}
            isOwner={isOwnerUser}
            onCountChange={setDropCount}
            onOpenLightbox={(item) => setLightbox(item)}
            onSendToNote={(dropItem) => setSendToNoteFile(dropItem)}
            onToast={toast}
          />
        ) : filter.type === 'settings' ? (
          <SettingsView
            totpEnabled={auth.totp_enabled}
            familyEnabled={Boolean(auth.family_enabled)}
            familyName={auth.family_name}
            currentUser={auth.user}
            publicDomain={auth.public_domain}
            serverUrl={serverUrl}
            platformInfo={platformInfo}
            onFamilyChanged={async () => {
              await checkAuth(false);
              await loadSidebarAndList(filter);
            }}
            closeBehavior={closeBehavior}
            onCloseBehaviorChange={async (next) => {
              const saved = await setCloseBehavior(next);
              setCloseBehaviorState(saved);
              toast(
                saved === 'background'
                  ? t('app.closeBgSaved')
                  : saved === 'quit'
                    ? t('app.closeQuitSaved')
                    : t('app.closeAskSaved'),
              );
            }}
            sessionPersistence={sessionPersistence}
            onSessionPersistenceChange={async (next) => {
              const saved = await setSessionPersistence(next);
              setSessionPersistenceState(saved);
              toast(
                saved === 'memory_only'
                  ? t('app.persistMemorySaved')
                  : t('app.persistDiskSaved'),
              );
            }}
            updateSettings={updateSettings}
            updateInfo={updateInfo}
            checkingUpdate={checkingUpdate}
            onCheckUpdate={() => handleCheckUpdate(true)}
            onOpenUpdateModal={() => {
              setUpdateBannerVisible(false);
              setUpdateError(null);
              setUpdateModalOpen(true);
            }}
            onUpdateSettingsChange={handleUpdateSettingsChange}
            onSwitchServer={isNativeApp() ? openServerSwitch : undefined}
            onDisconnectServer={
              isNativeApp() && serverUrl
                ? async () => {
                    await clearServerUrl();
                    setServerUrl(null);
                    lockVault();
                    noteMemCacheRef.current.clear();
                    clearAllImageCaches();
                    setActiveNote(null);
                    setAuth(null);
                    await bootstrapWorkspace();
                    toast(locale === 'zh-CN' ? '已断开服务端并切换至纯本地单机模式' : 'Switched to local offline mode');
                  }
                : undefined
            }
            online={online}
            syncIntervalSecs={syncIntervalSecs}
            onSyncIntervalChange={(secs) => {
              setSyncIntervalSecs(secs);
              setSyncIntervalSecsState(secs);
              toast(
                secs === 0
                  ? (locale === 'zh-CN' ? '已设为仅手动同步' : 'Auto sync disabled')
                  : (locale === 'zh-CN' ? `已设为每 ${secs / 60} 分钟自动同步` : `Auto sync set to every ${secs / 60}m`),
              );
            }}
            onManualSync={() => syncNow({ silent: false })}
            syncing={syncing}
            lastSyncedAt={syncCursor.lastSyncedAt}
            onOpenPrivacy={() => setPrivacyModalOpen(true)}
            onTotpChanged={(enabled) => setAuth((prev) => (prev ? { ...prev, totp_enabled: enabled } : prev))}
            onLoggedOut={() => {
              lockVault();
              noteMemCacheRef.current.clear();
              clearAllImageCaches();
              void clearAllOfflineCache();
              void clearNativeSession();
              setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
            }}
            onNeedStepUp={(retry) => setStepUpRetry(() => retry)}
            onToast={toast}
          />
        ) : filter.type === 'trash' ? (
          <div className="trash-pane">
            <h2 style={{ fontSize: 24, fontWeight: 800 }} data-tauri-drag-region>{t('app.navTrash')}</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>
              {t('app.trashDesc')}
            </p>
            {trashList.length === 0 ? (
              <div className="nl-empty">{t('app.trashEmpty')}</div>
            ) : (
              trashList.map((tr) => (
                <div key={tr.id} className="trash-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 650 }}>
                      {tr.is_locked ? '🔒 ' : ''}
                      {(tr.is_locked
                        ? resolveLockedNoteTitle(tr.title, tr.title_hint) || t('note.privateNoHint')
                        : tr.title) || t('note.untitled')}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{tr.excerpt}</div>
                  </div>
                  <button
                    className={`btn-ghost${busyAction === `restore:${tr.id}` ? ' is-busy' : ''}`}
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction(`restore:${tr.id}`);
                      try {
                        const restored = await api.restoreNote(tr.id);
                        draftRegistryRef.current.forget(restored.id);
                        await loadSidebarAndList({ type: 'trash' });
                        setFilter({ type: 'all' });
                        await loadSidebarAndList({ type: 'all' });
                        setMobilePane('editor');
                        await openNote(restored.id);
                        toast(t('app.restoredToast'));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                  >
                    {busyAction === `restore:${tr.id}` ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}
                    {busyAction === `restore:${tr.id}` ? t('app.restoring') : t('app.restore')}
                  </button>
                  <button
                    className={`btn-ghost danger${busyAction === `purge:${tr.id}` ? ' is-busy' : ''}`}
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction(`purge:${tr.id}`);
                      try {
                        await api.purgeNote(tr.id);
                        await loadSidebarAndList({ type: 'trash' });
                        toast(t('app.purgedToast'));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                  >
                    {busyAction === `purge:${tr.id}` ? <Loader2 size={13} className="spin" /> : null}
                    {busyAction === `purge:${tr.id}` ? t('app.deleting') : t('app.purgeDelete')}
                  </button>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className={`notes-layout${zen ? ' zen' : ''} mobile-pane-${mobilePane}`}>
            <section className="notelist">
              <div className="nl-head" data-tauri-drag-region>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="nl-title">{filterTitle}</div>
                  <div className="nl-sub">
                    {(workspaceLoading || listLoading) && notes.length === 0
                      ? 'SYNCING NOTES…'
                      : t('app.notesCountSort', { count: notes.length })}
                  </div>
                </div>
                <button className="icon-btn" onClick={() => setCmdkOpen(true)} title={t('app.searchShortcutTip')}>
                  <Search size={16} />
                </button>
                {serverFeaturesEnabled && (
                  <button
                    className="icon-btn"
                    onClick={() => void handleCopyAiCreatePrompt()}
                    title={t('app.aiCreatePromptTip')}
                  >
                    <Sparkles size={16} />
                  </button>
                )}
                <button
                  className="icon-btn red"
                  disabled={!online}
                  onClick={() => handleNewNote()}
                  title={t('app.newNoteTip')}
                >
                  <Plus size={16} />
                </button>
              </div>
              <div className="nl-items">
                {notes.length === 0 && (workspaceLoading || listLoading) ? (
                  <div className="nl-skeleton-wrap" aria-busy="true" aria-label={t('app.loadingNotesAria')}>
                    <div className="nl-skeleton-banner">
                      <Loader2 size={14} className="spin" />
                      <span>{t('app.syncingNotesMsg')}</span>
                    </div>
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <div key={idx} className="nl-skeleton-card">
                        <div className="sk-line sk-title" style={{ width: `${62 + (idx % 3) * 12}%` }} />
                        <div className="sk-line sk-body" style={{ width: `${88 - (idx % 2) * 14}%` }} />
                        <div className="sk-line sk-meta" />
                      </div>
                    ))}
                  </div>
                ) : notes.length === 0 ? (
                  <div className="nl-empty">
                    {t('app.emptyNotesLine1')}<br />{t('app.emptyNotesLine2')}
                  </div>
                ) : (
                  notes.map((n) => (
                    <NoteListItem
                      key={n.id}
                      note={n}
                      active={activeNote?.id === n.id}
                      opening={openingNoteId === n.id}
                      familyEnabled={Boolean(auth.family_enabled)}
                      currentUserId={currentUserId}
                      enableSwipeDelete={isMobile}
                      swiped={isMobile && swipedNoteId === n.id}
                      fmtTime={fmtTime}
                      onOpen={(id) => {
                        setMobilePane('editor');
                        void openNote(id);
                      }}
                      onSwipeChange={(id, open) => setSwipedNoteId(open ? id : null)}
                      onRequestDelete={(note) => setPendingDelete(note)}
                      onContextMenu={(e, note) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtxMenu({ x: e.clientX, y: e.clientY, note });
                      }}
                    />
                  ))
                )}
              </div>
            </section>

            <section className="editor">
              <div
                className="ed-bar"
                data-tauri-drag-region
                onContextMenu={openContextForActiveNote}
              >
                <button
                  type="button"
                  className="icon-btn mobile-back-btn"
                  onClick={() => setMobilePane('list')}
                  title={t('app.backToList')}
                  aria-label={t('app.backToList')}
                >
                  <ArrowLeft size={17} />
                </button>
                <button
                  className={`icon-btn desktop-only${zen ? ' active' : ''}`}
                  onClick={() => setZen((z) => !z)}
                  title={t('app.zenTip')}
                >
                  <PanelLeft size={16} />
                </button>
                {activeNote && (
                  <>
                  <div className="crumb crumb-lead">
                    <span>//</span>
                    <select
                      value={activeNote.notebook_id}
                      disabled={!isNoteOwner || !online}
                      onChange={(e) => void handleMoveNotebook(e.target.value)}
                      title={!isNoteOwner ? t('app.onlyAuthorMoveNb') : undefined}
                    >
                      {notebooks.map((nb) => (
                        <option key={nb.id} value={nb.id}>{notebookLabel(nb)}</option>
                      ))}
                    </select>
                  </div>
                    {auth.family_enabled && !isDraftNoteId(activeNote.id) && (
                      isNoteOwner ? (
                        !activeNote.is_locked && (
                          <select
                            className={`vis-select vis-${activeNote.visibility || 'private'}`}
                            value={activeNote.visibility || 'private'}
                            disabled={!online || busyAction === 'visibility'}
                            onChange={(e) =>
                              void handleChangeVisibility(
                                e.target.value as 'private' | 'family_read' | 'family_edit',
                              )
                            }
                            title={t('app.visSelectTitle')}
                          >
                            <option value="private">{t('app.visPrivateOpt')}</option>
                            <option value="family_read">{t('app.visFamilyReadOpt')}</option>
                            <option value="family_edit">{t('app.visFamilyEditOpt')}</option>
                          </select>
                        )
                      ) : (
                        <span
                          className={`collab-badge ${canEditNote ? 'edit' : 'read'}`}
                          title={
                            activeNote.last_editor_name
                              ? t('app.lastEditedBy', { name: activeNote.last_editor_name })
                              : undefined
                          }
                        >
                          {t('app.collabFrom', {
                            name: activeNote.owner_name || t('app.collabMemberFallback'),
                            perm: canEditNote ? t('app.collabEditable') : t('app.collabReadonly'),
                          })}
                        </span>
                      )
                    )}
                  <div className="crumb crumb-title">
                    <span>/</span>
                    <b className={noteLoading ? 'is-opening' : undefined}>
                      {noteLoading
                        ? openingSummary?.title || t('app.openingNote')
                        : isLockedNoteBlocked
                          ? resolveLockedNoteTitle(activeNote.title, activeNote.title_hint) || t('app.lockedNotePlainTitle')
                          : title || t('note.untitled')}
                    </b>
                    <button
                      type="button"
                      className={`note-save-indicator is-${!online ? 'offline' : saveStatus}${savedPulse ? ' is-pulse' : ''}`}
                      onClick={() => {
                        if (!online) return;
                        if (saveStatus === 'saving') {
                          toast(
                            isDraftNoteId(activeNote.id)
                              ? t('app.creatingBgTip')
                              : t('app.savingBgTip'),
                          );
                          return;
                        }
                        if (activeNote && !isLockedNoteBlocked) {
                          if (saveTimerRef.current) {
                            window.clearTimeout(saveTimerRef.current);
                            saveTimerRef.current = null;
                          }
                          void persistNote(title, body, activeNote);
                        }
                      }}
                      title={
                        !online
                          ? t('app.syncStatusOffline')
                          : saveStatus === 'saving'
                            ? isDraftNoteId(activeNote.id)
                              ? t('app.syncStatusCreating')
                              : t('app.syncStatusSaving')
                            : saveStatus === 'dirty'
                              ? t('app.syncStatusUnsaved')
                              : saveStatus === 'conflict'
                                ? t('app.syncStatusConflict')
                                : saveStatus === 'error'
                                  ? t('app.syncStatusError')
                                  : t('app.syncStatusSynced', { ver: activeNote.version })
                      }
                      aria-label={saveState}
                    >
                      {!online ? (
                        <WifiOff size={13} />
                      ) : saveStatus === 'saving' ? (
                        <CloudUpload size={14} />
                      ) : saveStatus === 'dirty' ? (
                        <span className="dirty-dot" />
                      ) : saveStatus === 'conflict' ? (
                        <AlertTriangle size={14} />
                      ) : saveStatus === 'error' ? (
                        <CloudOff size={14} />
                      ) : (
                        <CheckCircle2 size={14} />
                      )}
                    </button>
                  </div>
                  </>
                )}
                <div className="ed-tools">
                  <div className="seg">
                    <button className={mode === 'preview' || !canEditNote ? 'on' : ''} onClick={() => setMode('preview')}>
                      {t('app.previewBtn')}
                    </button>
                    <button
                      className={mode === 'edit' && canEditNote ? 'on' : ''}
                      disabled={isLockedNoteBlocked || !online || !canEditNote}
                      title={!canEditNote ? t('app.editDisabledTip') : undefined}
                      onClick={() => {
                        if (!canEditNote) return;
                        setMode('edit');
                        setTimeout(() => cmRef.current?.focus(), 0);
                      }}
                    >
                      {t('app.editBtn')}
                    </button>
                  </div>
                  <input ref={fileRef} type="file" multiple hidden onChange={(e) => void handleFileInputChange(e)} />
                  <div className="ed-action-strip">
                  <button
                    className="icon-btn"
                    disabled={!activeNote || isLockedNoteBlocked || !online || !canEditNote}
                    onClick={() => fileRef.current?.click()}
                    title={t('app.uploadMediaTip')}
                  >
                    <Paperclip size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={!activeNote || isLockedNoteBlocked || !online || !canEditNote}
                    onClick={handleInsertSecretButton}
                    title={t('app.insertSecretTip')}
                  >
                    <KeyRound size={16} />
                  </button>
                  <button
                    className={`icon-btn${activeNote?.is_locked ? ' active' : ''}${busyAction === 'lock' ? ' is-busy' : ''}`}
                    disabled={!activeNote || !online || !isNoteOwner || busyAction === 'lock'}
                    onClick={handleToggleLockButton}
                    title={
                      !isNoteOwner
                        ? t('app.onlyAuthorLockTip')
                        : activeNote?.is_locked
                          ? t('ctx.unlockE2ee')
                          : t('ctx.lockE2ee')
                    }
                  >
                    {busyAction === 'lock' ? (
                      <Loader2 size={16} className="spin" />
                    ) : activeNote?.is_locked ? (
                      <Unlock size={16} />
                    ) : (
                      <Lock size={16} />
                    )}
                  </button>
                  <button
                    className={`icon-btn${activeNote?.pinned ? ' active' : ''}${busyAction === 'pin' ? ' is-busy' : ''}`}
                    disabled={!activeNote || !online || !isNoteOwner || busyAction === 'pin'}
                    onClick={() => void handleTogglePin()}
                    title={!isNoteOwner ? t('app.onlyAuthorPinTip') : t('app.pinTip')}
                  >
                    {busyAction === 'pin' ? <Loader2 size={16} className="spin" /> : <Pin size={16} />}
                  </button>
                  <button
                    className="icon-btn"
                    disabled={!activeNote || activeNote.is_locked || !online || isDraftNoteId(activeNote.id)}
                    onClick={() => setHistoryOpen(true)}
                    title={
                      activeNote && isDraftNoteId(activeNote.id)
                        ? t('app.historyPendingDraftTip')
                        : activeNote?.is_locked
                          ? t('ctx.lockedHistoryTip')
                          : t('history.title')
                    }
                  >
                    <Clock size={16} />
                  </button>
                  {serverFeaturesEnabled && (
                    <button
                      className={`icon-btn${busyAction === (activeNote ? `ai-grant:${activeNote.id}` : '') ? ' is-busy' : ''}`}
                      disabled={!activeNote || activeNote.is_locked || !online}
                      onClick={() =>
                        activeNote &&
                        void handleCopyNoteAiGrant(
                          {
                            id: activeNote.id,
                            title,
                            notebook_id: activeNote.notebook_id,
                            is_locked: activeNote.is_locked,
                          },
                          'prompt',
                        )
                      }
                      title={
                        activeNote?.is_locked
                          ? t('ctx.lockedAiTip')
                          : t('app.copiedAiPromptWithLink')
                      }
                    >
                      {busyAction === (activeNote ? `ai-grant:${activeNote.id}` : '') ? (
                        <Loader2 size={16} className="spin" />
                      ) : (
                        <Sparkles size={16} />
                      )}
                    </button>
                  )}
                  {serverFeaturesEnabled && (
                    <button
                      className="icon-btn"
                      disabled={!activeNote || isLockedNoteBlocked}
                      onClick={() =>
                        activeNote &&
                        setShareTarget({
                          id: draftRegistryRef.current.getRealId(activeNote.id),
                          title,
                          body_md: body,
                          is_locked: activeNote.is_locked,
                        })
                      }
                      title={t('app.shareBtnTip')}
                    >
                      <Share2 size={16} />
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    disabled={!activeNote || isLockedNoteBlocked}
                    onClick={handleExportMd}
                    title={t('app.exportMdTip')}
                  >
                    <Download size={16} />
                  </button>
                  <button
                    className={`icon-btn${busyAction === 'delete' ? ' is-busy' : ''}`}
                    disabled={!activeNote || !online || !canDeleteNote || busyAction === 'delete'}
                    onClick={() => void handleDeleteNote()}
                    title={!canDeleteNote ? t('ctx.deletePermTip') : t('ctx.moveToTrash')}
                  >
                    {busyAction === 'delete' ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}
                  </button>
                  </div>
                  <button
                    className={`btn-red${saveStatus === 'saving' ? ' is-busy' : ''}`}
                    style={{ height: 30, marginLeft: 4 }}
                    disabled={!activeNote || !canEditNote || (!dirty && saveStatus !== 'error') || isLockedNoteBlocked || !online}
                    onClick={() => {
                      if (saveTimerRef.current) {
                        window.clearTimeout(saveTimerRef.current);
                        saveTimerRef.current = null;
                      }
                      void persistNote(title, body, activeNote);
                    }}
                  >
                    {saveStatus === 'saving' ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                    {saveStatus === 'saving' ? t('app.syncingBtn') : t('app.saveBtn')}
                  </button>
                </div>
              </div>

              {conflictVer !== null && (
                <div className="conflict-bar">
                  <b>{t('app.conflictBannerTitle', { ver: conflictVer })}</b>
                  <span style={{ flex: 1 }}>{t('app.conflictBannerDesc')}</span>
                  <button
                    className={`btn-ghost${busyAction === 'conflict-copy' ? ' is-busy' : ''}`}
                    disabled={busyAction === 'conflict-copy'}
                    onClick={() => void handleRestoreConflictAsCopy()}
                  >
                    {busyAction === 'conflict-copy' ? <Loader2 size={12} className="spin" /> : null}
                    {t('app.saveConflictCopy')}
                  </button>
                  <button
                    className="btn-ghost"
                    onClick={() => activeNote && void openNote(activeNote.id)}
                  >
                    {t('app.reloadLatest')}
                  </button>
                </div>
              )}

              <div
                ref={edScrollRef}
                className={`ed-scroll${dragOver ? ' drag' : ''}`}
                onDragOver={(e) => {
                  if (activeNote && canEditNote && !isLockedNoteBlocked && [...e.dataTransfer.items].some((i) => i.kind === 'file')) {
                    e.preventDefault();
                    setDragOver(true);
                  }
                }}
                onDragLeave={(e) => {
                  if (e.target === e.currentTarget) setDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (!activeNote || !canEditNote || isLockedNoteBlocked) return;
                  const files = [...e.dataTransfer.files];
                  if (!files.length) return;
                  void handleUploadFiles(files).then((snippets) => {
                    if (!snippets.length) return;
                    if (mode === 'edit' && cmRef.current) {
                      cmRef.current.insertAtCursor(snippets.join('\n\n'));
                    } else {
                      setBody((prev) => `${prev.trimEnd()}\n\n${snippets.join('\n\n')}\n`.replace(/^\n+/, ''));
                      setDirty(true);
                    }
                  });
                }}
              >
                {noteLoading ? (
                  <EditorSkeleton
                    label={
                      openingSummary?.is_locked && vaultKey
                        ? t('app.decryptingNote')
                        : openingSummary
                          ? t('app.openingNamedNote', { title: openingSummary.title || t('note.untitled') })
                          : t('app.loadingNoteContent')
                    }
                  />
                ) : activeNote ? (
                  <div className="ed-inner ed-enter" key={activeNote.id}>
                    {activeNote.is_locked && !isLockedNoteBlocked && (
                      <div className="locked-note-banner">
                        <Lock size={14} style={{ color: 'var(--red)' }} />
                        <span>{t('app.lockedBannerDesc')}</span>
                      </div>
                    )}
                    {!canEditNote && !isLockedNoteBlocked && (
                      <div className="locked-note-banner readonly-note-banner">
                        <Eye size={14} style={{ color: 'var(--muted)' }} />
                        <span>
                          {t('app.readonlyBannerDesc', {
                            reason:
                              activeNote.visibility === 'family_read'
                                ? t('app.readonlyReasonFamily')
                                : t('app.readonlyReasonSecret'),
                            owner: activeNote.owner_name || '',
                          })}
                        </span>
                      </div>
                    )}

                    {isLockedNoteBlocked ? (
                      <div className="locked-note-gate">
                        <Lock size={34} style={{ color: 'var(--red)' }} />
                        {/* 未解锁时也给出标题线索，避免多篇私密笔记看起来一模一样 */}
                        <h3 className="locked-gate-hint">
                          {resolveLockedNoteTitle(activeNote.title, activeNote.title_hint) ||
                            t('app.lockedGateHintNone')}
                        </h3>
                        <h3>{t('app.lockedGateTitle')}</h3>
                        <p style={{ fontSize: 13, color: 'var(--muted)', maxWidth: 420 }}>
                          {t('app.lockedGateDesc')}
                        </p>
                        <button
                          className="btn-red"
                          style={{ marginTop: 8 }}
                          onClick={() => requestVaultUnlock()}
                        >
                          <Shield size={14} /> {t('app.unlockVaultToView')}
                        </button>
                      </div>
                    ) : lockedNoteDecryptErr ? (
                      <div className="locked-note-gate">
                        <Lock size={34} style={{ color: 'var(--red)' }} />
                        <h3>{t('app.lockedDecryptErrorTitle')}</h3>
                        <p style={{ fontSize: 13, color: 'var(--muted)' }}>{lockedNoteDecryptErr}</p>
                      </div>
                    ) : (
                      <>
                        <input
                          ref={titleInputRef}
                          className="ed-title"
                          value={title}
                          readOnly={!canEditNote}
                          placeholder={canEditNote ? t('app.titleInputEditablePlaceholder') : t('note.untitled')}
                          onChange={(e) => {
                            if (!canEditNote) return;
                            setTitle(e.target.value);
                            setDirty(true);
                          }}
                          onKeyDown={(e) => {
                            if (!canEditNote) return;
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (saveTimerRef.current) {
                                window.clearTimeout(saveTimerRef.current);
                                saveTimerRef.current = null;
                              }
                              if (
                                activeNote &&
                                online &&
                                !(activeNote.is_locked && !vaultKey) &&
                                (dirty || title !== activeNote.title)
                              ) {
                                void persistNote(title, body);
                              }
                              focusEditorBody('start');
                            } else if (
                              e.key === 'ArrowDown' &&
                              e.currentTarget.selectionStart === e.currentTarget.value.length &&
                              e.currentTarget.selectionEnd === e.currentTarget.value.length
                            ) {
                              e.preventDefault();
                              focusEditorBody('start');
                            }
                          }}
                        />
                        <div className="ed-meta" onContextMenu={openContextForActiveNote}>
                          <span>{t('app.createdTime', { time: fmtTime(activeNote.created_at) })}</span>
                          <span>{t('app.updatedTime', { time: fmtTime(activeNote.updated_at) })}</span>
                          {auth.family_enabled && activeNote.last_editor_name && (
                            <span>{t('app.lastEditorMeta', { name: activeNote.last_editor_name })}</span>
                          )}
                          <span>{t('app.charCount', { count: body.replace(/\s/g, '').length })}</span>
                          <span>v{activeNote.version}</span>
                        </div>
                        {mode === 'edit' && canEditNote ? (
                          <CodeMirrorEditor
                            ref={cmRef}
                            noteId={activeNote.id}
                            noteTitle={activeNote.is_locked && !vaultKey ? '' : title}
                            value={body}
                            attachments={attachmentMap}
                            vaultKey={vaultKey}
                            onOpenLightbox={(item) => setLightbox(item)}
                            onRequestVaultUnlock={() => requestVaultUnlock()}
                            onChange={(val) => {
                              setBody(val);
                              setDirty(true);
                            }}
                            onUploadFiles={handleUploadFiles}
                            onMoveUpToTitle={() => {
                              const el = titleInputRef.current;
                              if (el) {
                                el.focus();
                                const len = el.value.length;
                                el.setSelectionRange(len, len);
                              }
                            }}
                          />
                        ) : (
                          <div
                            onContextMenu={(e) => {
                              const sel = window.getSelection()?.toString();
                              if (!sel) openContextForActiveNote(e);
                            }}
                          >
                            <MarkdownPreview
                            bodyMd={body}
                            attachments={attachmentMap}
                            highlightLine={highlightLine}
                            noteTitle={activeNote.is_locked && !vaultKey ? '' : title}
                            vaultKey={vaultKey}
                            vaultItems={vaultItems}
                            onToggleTask={handleToggleTask}
                            onTagClick={(tag) => {
                              const f: FilterState = { type: 'tag', value: tag };
                              setFilter(f);
                              void loadSidebarAndList(f);
                            }}
                            onOpenLightbox={(item) => setLightbox(item)}
                            onSaveAttachmentToDrop={
                              serverFeaturesEnabled
                                ? (sha, meta) => handleSaveAttachmentToDrop(sha, meta)
                                : undefined
                            }
                            onDoubleClickEdit={() => {
                              if (!canEditNote) return;
                              setMode('edit');
                              setTimeout(() => cmRef.current?.focus(), 0);
                            }}
                            onCopy={(txt) => {
                              void navigator.clipboard?.writeText(txt).catch(() => {});
                              toast(t('app.copiedCodeToast'));
                            }}
                            onCopySecret={copySecret}
                            onRequestVaultUnlock={() => requestVaultUnlock()}
                            onOpenVaultItem={(itemId) => {
                              setVaultFocusItemId(itemId);
                              setFilter({ type: 'vault' });
                            }}
                          />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ) : workspaceLoading || openingNoteId !== null ? (
                  <EditorSkeleton label={t('app.loadingNoteContent')} />
                ) : (
                  <div className="nl-empty" style={{ marginTop: 120 }}>
                    {t('app.selectOrCreatePrompt')}
                  </div>
                )}
              </div>

              <div className="ed-status">
                <span>
                  <i className="dot" style={{ background: online ? 'var(--green)' : 'var(--red)' }} />
                  {noteLoading ? 'OPENING…' : saveState}
                </span>
                <span>SQLCIPHER · AES-GCM</span>
                <button
                  type="button"
                  className="sync-pill"
                  onClick={() => void syncNow({ silent: false })}
                  disabled={syncing || !online}
                  title={t('app.clickToSyncTip')}
                >
                  <RefreshCw size={10} className={syncing ? 'spin' : undefined} />
                  SYNC #{syncCursor.noteCursor}
                </button>
                <span className="r desktop-only">{t('app.shortcutsBar')}</span>
              </div>
            </section>
          </div>
        )}
      </main>

      <CommandPalette
        open={cmdkOpen}
        notebooks={notebooks}
        dark={dark}
        vaultUnlocked={Boolean(vaultKey)}
        onClose={() => setCmdkOpen(false)}
        onSelectNote={(id, lineNo) => {
          setMobileNavOpen(false);
          if (
            filter.type === 'trash' ||
            filter.type === 'settings' ||
            filter.type === 'vault' ||
            filter.type === 'drop'
          ) {
            setFilter({ type: 'all' });
            void loadSidebarAndList({ type: 'all' });
          }
          setMobilePane('editor');
          void openNote(id, lineNo);
        }}
        onNewNote={() => void handleNewNote()}
        onToggleMode={() => setMode((m) => (m === 'preview' ? 'edit' : 'preview'))}
        onToggleZen={() => setZen((z) => !z)}
        onToggleTheme={() => setDark((d) => !d)}
        onOpenVault={() => selectSidebarFilter({ type: 'vault' }, false)}
        onLockVault={() => {
          lockVault();
          toast(t('app.vaultLockedNow'));
        }}
        onOpenSettings={() => selectSidebarFilter({ type: 'settings' }, false)}
        onQuickCapture={() => {
          setMobileNavOpen(false);
          setQuickCaptureOpen(true);
        }}
        onOpenTrash={() => selectSidebarFilter({ type: 'trash' })}
      />

      <QuickCaptureModal
        open={quickCaptureOpen}
        online={online}
        outboxCount={outboxCount}
        onClose={() => setQuickCaptureOpen(false)}
        onSubmit={handleQuickCaptureSubmit}
        onFlushOutbox={() => flushOutbox()}
      />

      <HistoryModal
        open={historyOpen}
        noteId={activeNote?.id || null}
        canRestore={canEditNote}
        onClose={() => setHistoryOpen(false)}
        onRestore={async (revId) => {
          if (!activeNote) return;
          await saveCoordRef.current.waitForIdle(activeNote.id);
          const baseVer = saveCoordRef.current.getVersion(activeNote.id) ?? activeNote.version;
          const restored = await api.restoreRevision(activeNote.id, revId, baseVer);
          saveCoordRef.current.seed(
            restored.id,
            restored.version,
            computeNoteHash(restored.id, restored.title, restored.body_md, restored.is_locked),
          );
          setActiveNote(restored);
          setTitle(restored.title);
          setBody(restored.body_md);
          setDirty(false);
          setSaveState(`SAVED · v${restored.version}`);
          setSaveStatus('saved');
          setHistoryOpen(false);
          await loadSidebarAndList(filter);
          toast(t('app.restoredToVersion', { ver: restored.version }));
        }}
      />

      <ShareModal
        open={Boolean(shareTarget)}
        note={shareTarget}
        online={online}
        baseUrl={resolvePublicBaseUrl(serverUrl, auth?.public_domain)}
        onClose={() => setShareTarget(null)}
        onToast={toast}
      />

      <UpdateModal
        open={updateModalOpen}
        info={updateInfo}
        progress={updateProgress}
        installing={updateInstalling}
        error={updateError}
        onInstall={() => void handleInstallUpdate()}
        onOpenDownload={(url) => void openExternalUrl(url)}
        onSkipVersion={(ver) => void handleSkipUpdateVersion(ver)}
        onClose={() => {
          if (!updateInstalling) setUpdateModalOpen(false);
        }}
      />

      {updateBannerVisible && updateInfo?.has_update && updateInfo.latest_version && !updateModalOpen && (
        <div className="update-banner" role="status" aria-live="polite">
          <span className="update-banner-ico"><Sparkles size={16} /></span>
          <div className="update-banner-body">
            <div className="update-banner-title">{t('app.updateBannerTitle', { ver: updateInfo.latest_version })}</div>
            <div className="update-banner-sub mono">
              v{updateInfo.current_version} · {updateInfo.mode === 'auto' ? t('app.updateBannerAuto') : t('app.updateBannerManual')}
            </div>
          </div>
          <div className="update-banner-acts">
            <button
              type="button"
              className="btn-red"
              style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={() => {
                setUpdateBannerVisible(false);
                setUpdateError(null);
                setUpdateModalOpen(true);
              }}
            >
              {t('app.viewUpgradeBtn')}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('app.dismissUpdateAria')}
              onClick={() => setUpdateBannerVisible(false)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <VaultUnlockModal
        open={vaultModalOpen}
        vaultMeta={vaultMeta}
        onClose={() => {
          pendingVaultActionRef.current = null;
          setVaultModalOpen(false);
        }}
        onUnlocked={(vk, decItems, nextMeta) => {
          setVaultKey(vk);
          setVaultItems(decItems);
          setVaultMeta(nextMeta);
          setVaultModalOpen(false);
          const fn = pendingVaultActionRef.current;
          pendingVaultActionRef.current = null;
          toast(t('app.vaultUnlockedToast'));
          if (fn) fn(vk, decItems);
        }}
        onToast={toast}
      />

      {secretPickOpen && (
        <div className="modal-bg" onClick={() => setSecretPickOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// INSERT SECRET REFERENCE</div>
              <button className="icon-btn" onClick={() => setSecretPickOpen(false)}><X size={16} /></button>
            </div>
            <h3 style={{ marginTop: 6 }}>{t('app.insertSecretTitle')}</h3>
            <p className="modal-sub">{t('app.insertSecretDescPrefix')}<code>secret:&lt;id&gt;</code>{t('app.insertSecretDescSuffix')}</p>
            <div style={{ marginTop: 14, display: 'grid', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
              {vaultItems.length === 0 ? (
                <div className="nl-empty">{t('app.insertSecretEmpty')}</div>
              ) : (
                vaultItems.map((v) => (
                  <div
                    key={v.id}
                    className="pick-item"
                    onClick={() => {
                      const snippet = `\`\`\`secret:${v.id}\n\`\`\``;
                      if (mode === 'edit' && cmRef.current) {
                        cmRef.current.insertAtCursor(snippet);
                      } else {
                        setBody((prev) => `${prev.trimEnd()}\n\n${snippet}\n`.replace(/^\n+/, ''));
                        setDirty(true);
                      }
                      setSecretPickOpen(false);
                      toast(t('app.insertedSecretToast', { title: v.payload.title }));
                    }}
                  >
                    <KeyRound size={15} style={{ color: 'var(--red)' }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 650, fontSize: 13.5 }}>{v.payload.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>{v.payload.sub || v.payload.type}</div>
                    </div>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>{v.payload.type.toUpperCase()}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <StepUpModal
        open={stepUpRetry !== null}
        onClose={() => setStepUpRetry(null)}
        onVerified={async () => {
          const fn = stepUpRetry;
          setStepUpRetry(null);
          if (fn) await fn();
        }}
      />

      <ImageLightbox
        item={lightbox}
        onClose={() => setLightbox(null)}
        onSaveToDrop={async (item) => {
          if (item.source?.kind !== 'note-attachment') return 'cancelled';
          const src = item.source;
          const existingMeta = attachmentMap[src.sha256];
          const fallbackMeta: AttachmentMeta = existingMeta ?? {
            sha256: src.sha256,
            orig_name: item.fileName || item.alt || 'image',
            mime: item.mime || 'image/png',
            is_image: true,
            e2ee: src.e2ee,
            enc_nonce: src.encNonce ?? null,
            size: item.size || 0,
            width: item.width,
            height: item.height,
            created_at: Date.now(),
          };
          return await handleSaveAttachmentToDrop(src.sha256, fallbackMeta, src.noteTitle);
        }}
        onOpenDrop={() => {
          setFilter({ type: 'drop' });
          setMobileNavOpen(false);
        }}
        onSendDropToNote={(dropItem) => setSendToNoteFile(dropItem)}
        onToast={toast}
      />

      <SendToNoteModal
        file={sendToNoteFile}
        activeNote={
          activeNote
            ? {
                id: activeNote.id,
                title:
                  activeNote.is_locked && !vaultKey
                    ? resolveLockedNoteTitle(activeNote.title, activeNote.title_hint) ||
                      t('app.lockedNoteTitle')
                    : title,
                notebook_id: activeNote.notebook_id,
                is_locked: activeNote.is_locked,
              }
            : null
        }
        notebooks={notebooks}
        initialNotes={notes}
        onClose={() => setSendToNoteFile(null)}
        onSubmit={(target, caption) =>
          sendToNoteFile
            ? handleSendDropToNote(sendToNoteFile, target, caption)
            : Promise.resolve()
        }
      />

      {e2eeDropConfirm && (
        <div
          className="modal-bg modal-confirm-top"
          onClick={() => {
            e2eeDropConfirm.resolve(false);
            setE2eeDropConfirm(null);
          }}
        >
          <div
            className="modal"
            style={{ width: 'min(420px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="k-label">// SECURITY NOTICE · E2EE TO DROP</div>
            <h3 style={{ marginTop: 6 }}>{t('app.confirmDropTitle')}</h3>
            <p className="modal-sub">
              {t('app.confirmDropPart1')}<code>{e2eeDropConfirm.fileName}</code>{t('app.confirmDropPart2')}<strong>{t('app.confirmDropPart3')}</strong>{t('app.confirmDropPart4')}<strong>{t('app.confirmDropPart5')}</strong>{t('app.confirmDropPart6')}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  e2eeDropConfirm.resolve(false);
                  setE2eeDropConfirm(null);
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn-red"
                onClick={() => {
                  e2eeDropConfirm.resolve(true);
                  setE2eeDropConfirm(null);
                }}
              >
                {t('app.confirmDropBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingSharedFiles.length > 0 && (
        <div className="modal-bg" onClick={handleCancelShareTarget}>
          <div
            className="modal share-target-modal"
            style={{ width: 'min(440px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// INCOMING SHARE · {pendingSharedFiles.length} FILE(S)</div>
              <button type="button" className="icon-btn" onClick={handleCancelShareTarget}>
                <X size={16} />
              </button>
            </div>
            <h3 style={{ marginTop: 6 }}>{t('app.shareIntakeTitle')}</h3>

            <div className="share-target-files">
              {pendingSharedFiles.slice(0, 5).map((f, idx) => (
                <div key={`${f.name}-${idx}`} className="share-target-file">
                  <Paperclip size={13} style={{ color: 'var(--red)', flexShrink: 0 }} />
                  <span className="share-target-fname" title={f.name}>{f.name}</span>
                  <span className="mono share-target-fsize">
                    {f.size >= 1024 * 1024
                      ? `${(f.size / (1024 * 1024)).toFixed(1)} MB`
                      : f.size >= 1024
                        ? `${Math.round(f.size / 1024)} KB`
                        : `${f.size} B`}
                  </span>
                </div>
              ))}
              {pendingSharedFiles.length > 5 && (
                <div className="share-target-more">
                  {t('app.shareIntakeMore', { count: pendingSharedFiles.length - 5 })}
                </div>
              )}
            </div>

            <div className="share-target-choices">
              {serverFeaturesEnabled && (
                <button
                  type="button"
                  className="share-choice-btn is-primary"
                  onClick={() => void handleConfirmShareTarget('drop')}
                >
                  <span className="share-choice-ico">
                    <CloudUpload size={18} />
                  </span>
                  <span className="share-choice-body">
                    <b>{t('app.shareIntakeDropTitle')}</b>
                    <small>{t('app.shareIntakeDropDesc')}</small>
                  </span>
                </button>
              )}

              <button
                type="button"
                className="share-choice-btn"
                onClick={() => void handleConfirmShareTarget('note')}
              >
                <span className="share-choice-ico">
                  <Inbox size={18} />
                </span>
                <span className="share-choice-body">
                  <b>{t('app.shareIntakeNoteTitle')}</b>
                  <small>{t('app.shareIntakeNoteDesc')}</small>
                </span>
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
              <button type="button" className="btn-ghost" onClick={handleCancelShareTarget}>
                {t('app.shareIntakeCancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      <UploadProgressModal />

      {pendingDelete && (
        <div className="modal-bg" onClick={() => setPendingDelete(null)}>
          <div
            className="modal"
            style={{ width: 'min(430px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// MOVE TO TRASH</div>
              <button type="button" className="icon-btn" onClick={() => setPendingDelete(null)}>
                <X size={16} />
              </button>
            </div>
            <h3 style={{ marginTop: 6 }}>{t('app.confirmDeleteTitle')}</h3>
            <p className="modal-sub">
              {t('app.confirmDeleteDesc', { title: pendingDelete.title || t('note.untitled') })}
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
              <button type="button" className="btn-ghost" onClick={() => setPendingDelete(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn-red"
                onClick={() => void confirmDeleteNote(pendingDelete)}
              >
                <Trash2 size={13} />
                {t('ctx.moveToTrash')}
              </button>
            </div>
          </div>
        </div>
      )}

      {ctxMenu && (
        <NoteContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          note={ctxMenu.note}
          isActive={activeNote?.id === ctxMenu.note.id}
          mode={mode}
          online={online}
          serverAvailable={serverFeaturesEnabled}
          currentUserId={currentUserId}
          notebooks={notebooks}
          groups={groups.filter((g) => g.notebook_id === ctxMenu.note.notebook_id)}
          onClose={() => setCtxMenu(null)}
          onMoveGroup={(gid) => void handleMoveNoteToGroup(gid)}
          onOpenEdit={async () => {
            if (activeNote?.id !== ctxMenu.note.id) {
              await openNote(ctxMenu.note.id);
            }
            focusEditorBody('end');
          }}
          onTogglePreview={() => setMode('preview')}
          onNewNote={() => handleNewNote()}
          onSetTitleHint={() => {
            const target = ctxMenu.note;
            setTitleHintTarget(target);
          }}
          onTogglePin={async () => {
            const target = ctxMenu.note;
            if (activeNote?.id === target.id) {
              await handleTogglePin();
              return;
            }
            const full = await ensureRealNote(target);
            if (!full) return;
            await saveCoordRef.current.waitForIdle(full.id);
            const baseVer = saveCoordRef.current.getVersion(full.id) ?? full.version;
            const updated = await api.updateNote(full.id, {
              pinned: !full.pinned,
              base_version: baseVer,
            });
            saveCoordRef.current.updateVersion(updated.id, updated.version);
            await loadSidebarAndList(filter);
            toast(updated.pinned ? t('app.pinnedToast') : t('app.unpinnedToast'));
          }}
          onMoveNotebook={async (nbId) => {
            const target = ctxMenu.note;
            if (activeNote?.id === target.id) {
              await handleMoveNotebook(nbId);
              return;
            }
            const full = await ensureRealNote(target);
            if (!full) return;
            await saveCoordRef.current.waitForIdle(full.id);
            const baseVer = saveCoordRef.current.getVersion(full.id) ?? full.version;
            const updated = await api.updateNote(full.id, {
              notebook_id: nbId,
              base_version: baseVer,
            });
            saveCoordRef.current.updateVersion(updated.id, updated.version);
            draftRegistryRef.current.updateNotebook(updated.id, nbId);
            // 换笔记本时服务端会清空分组（分组不跨笔记本），这里同步回来
            draftRegistryRef.current.updateGroup(updated.id, updated.group_id ?? null);
            await loadSidebarAndList(filter);
            toast(t('app.movedNotebookToast'));
          }}
          onDuplicate={async () => {
            const resolved = await resolvePlainNoteForMenu(ctxMenu.note);
            if (!resolved) return;
            const copy = await api.createNote(
              resolved.note.notebook_id,
              `${resolved.title || t('note.untitled')}${t('app.duplicateCopySuffix')}`,
              resolved.body_md,
            );
            await loadSidebarAndList(filter);
            await openNote(copy.id);
            toast(t('app.createdDuplicateToast'));
          }}
          onToggleLock={async () => {
            const target = ctxMenu.note;
            if (activeNote?.id === target.id) {
              handleToggleLockButton();
              return;
            }
            const resolved = await resolvePlainNoteForMenu(target);
            if (!resolved) return;
            if (!vaultKey) {
              requestVaultUnlock(async (vk) => {
                const full = await ensureRealNote(target);
                if (!full) return;
                if (full.is_locked && full.enc_nonce) {
                  const plain = await decryptNotePayload(vk, full.id, full.version, full.body_md, full.enc_nonce);
                  await lockOrUnlockTargetNote(full, plain.title, plain.body_md, vk);
                } else {
                  await lockOrUnlockTargetNote(full, full.title, full.body_md, vk);
                }
              });
              return;
            }
            const realNote = isDraftNoteId(resolved.note.id)
              ? await ensureRealNote(resolved.note)
              : resolved.note;
            if (!realNote) return;
            await lockOrUnlockTargetNote(realNote, resolved.title, resolved.body_md, vaultKey);
          }}
          onOpenHistory={async () => {
            const target = ctxMenu.note;
            const real = isDraftNoteId(target.id) ? await ensureRealNote(target) : null;
            if (isDraftNoteId(target.id) && !real) return;
            const targetId = real?.id ?? draftRegistryRef.current.getRealId(target.id);
            if (activeNote?.id !== targetId) {
              await openNote(targetId);
            }
            setHistoryOpen(true);
          }}
          onCopyTitle={async () => {
            const titleVal = activeNote?.id === ctxMenu.note.id ? title : ctxMenu.note.title;
            const ok = await copyTextSafely(titleVal || t('note.untitled'));
            toast(ok ? t('app.copiedTitleToast') : t('share.copyPermFailed'));
          }}
          onCopyMarkdown={async () => {
            const resolved = await resolvePlainNoteForMenu(ctxMenu.note);
            if (!resolved) return;
            const md = `# ${resolved.title || t('note.untitled')}\n\n${resolved.body_md}`;
            const ok = await copyTextSafely(md);
            toast(ok ? t('app.copiedFullMdToast') : t('share.copyPermFailed'));
          }}
          onExportMarkdown={async () => {
            const resolved = await resolvePlainNoteForMenu(ctxMenu.note);
            if (!resolved) return;
            const mdBlob = new Blob([`# ${resolved.title || t('note.untitled')}\n\n${resolved.body_md}`], {
              type: 'text/markdown;charset=utf-8',
            });
            await saveFile(mdBlob, `${(resolved.title || 'note').replace(/[/\\:*?"<>|]/g, '_')}.md`);
          }}
          onShareNote={async () => {
            const resolved = await resolvePlainNoteForMenu(ctxMenu.note);
            if (!resolved) return;
            setShareTarget({
              id: draftRegistryRef.current.getRealId(resolved.note.id),
              title: resolved.title,
              body_md: resolved.body_md,
              is_locked: resolved.note.is_locked,
            });
          }}
          onCopyAiCollaboratePrompt={() => {
            const t = ctxMenu.note;
            void handleCopyNoteAiGrant(
              {
                id: t.id,
                title: activeNote?.id === t.id ? title : t.title,
                notebook_id: t.notebook_id,
                is_locked: t.is_locked,
              },
              'prompt',
            );
          }}
          onCopyAiCollaborateLink={() => {
            const t = ctxMenu.note;
            void handleCopyNoteAiGrant(
              {
                id: t.id,
                title: activeNote?.id === t.id ? title : t.title,
                notebook_id: t.notebook_id,
                is_locked: t.is_locked,
              },
              'link',
            );
          }}
          onRevokeAiGrants={() => {
            void handleRevokeNoteAiGrants(ctxMenu.note.id);
          }}
          onDelete={async () => {
            const target = ctxMenu.note;
            if (activeNote?.id === target.id) {
              await handleDeleteNote();
              return;
            }
            if (isDraftNoteId(target.id) && !draftRegistryRef.current.getRealNote(target.id)) {
              draftRegistryRef.current.markDeleted(target.id);
              setNotes((prev) => prev.filter((n) => n.id !== target.id));
              setNotebooks((prev) =>
                prev.map((nb) =>
                  nb.id === target.notebook_id
                    ? { ...nb, note_count: Math.max(0, nb.note_count - 1) }
                    : nb,
                ),
              );
              toast(t('app.movedTrashToast'));
              return;
            }
            const realId = draftRegistryRef.current.getRealId(target.id);
            try {
              await api.deleteNote(realId);
              draftRegistryRef.current.markDeleted(target.id);
              draftRegistryRef.current.markDeleted(realId);
              noteMemCacheRef.current.delete(realId);
              void removeCachedNote(realId);
              setNotes((prev) => prev.filter((n) => n.id !== target.id && n.id !== realId));
              await loadSidebarAndList(filter);
              toast(t('app.movedTrashToast'));
            } catch {
              toast(t('app.deleteRetryToast'));
            }
          }}
        />
      )}

      <PrivacyModal
        open={privacyModalOpen}
        requireConsent={false}
        onClose={() => setPrivacyModalOpen(false)}
      />

      {toastState && (
        <div className="toast-root">
          <div className="toast">
            <span>{toastState.msg}</span>
            {toastState.action && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  const act = toastState.action;
                  setToastState(null);
                  act?.onClick();
                }}
              >
                {toastState.action.label}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
    </>
  );
}
