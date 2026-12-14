import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { setAppLocale } from '../platform/bridge';
import { enUS } from './en-US';
import { MessageKey, zhCN } from './zh-CN';

export type Locale = 'zh-CN' | 'en-US';
export type LocalePreference = 'system' | Locale;
export type { MessageKey };

const LOCALE_STORAGE_KEY = 'motely_locale';

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

export function resolveSystemLocale(): Locale {
  if (typeof navigator === 'undefined') return 'zh-CN';
  const raw = (navigator.language || (navigator.languages && navigator.languages[0]) || 'zh-CN').toLowerCase();
  return raw.startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function readStoredLocalePreference(): LocalePreference {
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'zh-CN' || raw === 'en-US' || raw === 'system') {
      return raw;
    }
  } catch {
    /* ignore storage failures */
  }
  return 'system';
}

export function resolveLocale(pref: LocalePreference): Locale {
  return pref === 'system' ? resolveSystemLocale() : pref;
}

let currentLocale: Locale = resolveLocale(
  typeof window !== 'undefined' ? readStoredLocalePreference() : 'system',
);

export function getCurrentLocale(): Locale {
  return currentLocale;
}

function formatMessage(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, k) =>
    Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : match,
  );
}

export function tGlobal(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = DICTIONARIES[currentLocale] ?? zhCN;
  const tpl = dict[key] ?? zhCN[key] ?? key;
  return formatMessage(tpl, params);
}

export function formatDateTimeGlobal(
  input: number | string | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  try {
    return new Intl.DateTimeFormat(
      currentLocale === 'zh-CN' ? 'zh-CN' : 'en-US',
      options ?? {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      },
    ).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function formatDateGlobal(input: number | string | Date): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  try {
    return new Intl.DateTimeFormat(currentLocale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}

export function notebookLabelGlobal(nb: {
  id: string;
  name: string;
  custom_name?: string | null;
}): string {
  const custom = nb.custom_name?.trim();
  if (custom) return custom;
  switch (nb.id) {
    case 'inbox':
      return tGlobal('nb.inbox');
    case 'work':
      return tGlobal('nb.work');
    case 'life':
      return tGlobal('nb.life');
    case 'read':
      return tGlobal('nb.read');
    case 'family':
      return tGlobal('nb.family');
    default:
      return nb.name;
  }
}

const BACKEND_ERROR_RULES: Array<[RegExp, string]> = [
  [/未登录或会话已失效/, 'Not signed in or session expired'],
  [/敏感操作需要重新验证|step[- ]?up/i, 'Please re-enter your passphrase to verify this action'],
  [/动态验证码|TOTP/i, 'Invalid or missing 6-digit TOTP authenticator code'],
  [/口令错误|密码错误|passphrase/i, 'Incorrect passphrase or credentials'],
  [/已停用|禁用|disabled/i, 'This account has been disabled'],
  [/仅.*管理员|需要管理员|only owner|forbidden/i, 'Permission denied'],
  [/无权.*编辑|仅只读|只读笔记|cannot edit/i, 'You do not have permission to modify this item'],
  [/无权.*删除|cannot delete/i, 'You do not have permission to delete this item'],
  [/邀请链接.*无效|邀请.*已过期|邀请.*已使用/, 'Invite link is invalid, expired, or already used'],
  [/用户名.*已存在|已被占用/, 'This username is already taken'],
  [/用户名.*格式|仅支持.*字母/, 'Invalid username format (letters, numbers, dot, underscore, hyphen only)'],
  [/未找到.*笔记|笔记不存在/, 'Note not found'],
  [/文件不存在|未找到.*文件/, 'File not found'],
  [/版本冲突|已被其他设备修改/, 'Version conflict: this note was modified elsewhere'],
  [/请求过于频繁|请稍后再试|rate limit/i, 'Too many attempts. Please wait a moment and try again'],
  [/分享链接不存在|已停止分享/, 'Share link does not exist, has expired, or was revoked'],
  [/(?:家庭协作|协作空间).*未开启/, 'Collaboration space is not enabled on this server'],
  [/包含加密保险库引用/, 'Cannot share or collaborate on a note containing vault secret references'],
  [/网关暂时不可用/, 'Gateway temporarily unavailable, please retry'],
];

/**
 * 将服务端返回的常见中文错误消息与状态码在英文模式下转换为自然英文提示。
 */
export function translateError(rawMsg: string, code?: string): string {
  if (currentLocale === 'zh-CN') return rawMsg;
  if (!rawMsg) return code || 'Request failed';
  for (const [re, en] of BACKEND_ERROR_RULES) {
    if (re.test(rawMsg)) {
      return en;
    }
  }
  if (code === 'FORBIDDEN') return 'Permission denied';
  if (code === 'STEP_UP_REQUIRED') return 'Please re-enter your passphrase to verify this action';
  if (code === 'UNAUTHORIZED') return 'Not signed in or session expired';
  if (code === 'CONFLICT') return 'Version conflict detected';
  return rawMsg;
}

interface I18nContextValue {
  locale: Locale;
  preference: LocalePreference;
  setPreference: (pref: LocalePreference) => void;
  toggleLocale: () => void;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  formatDateTime: (input: number | string | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatDate: (input: number | string | Date) => string;
  notebookLabel: (nb: { id: string; name: string }) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LocalePreference>(() => readStoredLocalePreference());
  const locale = useMemo(() => resolveLocale(preference), [preference]);

  currentLocale = locale;

  useEffect(() => {
    currentLocale = locale;
    document.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
    document.title = locale === 'zh-CN' ? 'Motely · 私笺' : 'Motely';
    void setAppLocale(locale);
  }, [locale]);

  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    const nextLocale = resolveLocale(next);
    currentLocale = nextLocale;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setPreference(locale === 'zh-CN' ? 'en-US' : 'zh-CN');
  }, [locale, setPreference]);

  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => {
      const dict = DICTIONARIES[locale] ?? zhCN;
      const tpl = dict[key] ?? zhCN[key] ?? key;
      return formatMessage(tpl, params);
    },
    [locale],
  );

  const formatDateTime = useCallback(
    (input: number | string | Date, options?: Intl.DateTimeFormatOptions) => {
      const d = input instanceof Date ? input : new Date(input);
      if (Number.isNaN(d.getTime())) return String(input);
      try {
        return new Intl.DateTimeFormat(
          locale === 'zh-CN' ? 'zh-CN' : 'en-US',
          options ?? {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          },
        ).format(d);
      } catch {
        return d.toLocaleString();
      }
    },
    [locale],
  );

  const formatDate = useCallback(
    (input: number | string | Date) => {
      const d = input instanceof Date ? input : new Date(input);
      if (Number.isNaN(d.getTime())) return String(input);
      try {
        return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      } catch {
        return d.toLocaleDateString();
      }
    },
    [locale],
  );

  const notebookLabel = useCallback(
    (nb: { id: string; name: string; custom_name?: string | null }) => {
      const custom = nb.custom_name?.trim();
      if (custom) return custom;
      switch (nb.id) {
        case 'inbox':
          return t('nb.inbox');
        case 'work':
          return t('nb.work');
        case 'life':
          return t('nb.life');
        case 'read':
          return t('nb.read');
        case 'family':
          return t('nb.family');
        default:
          return nb.name;
      }
    },
    [t],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      preference,
      setPreference,
      toggleLocale,
      t,
      formatDateTime,
      formatDate,
      notebookLabel,
    }),
    [locale, preference, setPreference, toggleLocale, t, formatDateTime, formatDate, notebookLabel],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}

export function LanguageToggle({
  className = 'btn-ghost',
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const { locale, toggleLocale, t } = useI18n();
  const label = locale === 'zh-CN' ? t('common.langShortEn') : t('common.langShortZh');
  const title = locale === 'zh-CN' ? t('common.switchToEn') : t('common.switchToZh');

  return (
    <button
      type="button"
      className={`lang-toggle-btn ${className}`.trim()}
      onClick={toggleLocale}
      title={title}
      aria-label={title}
    >
      {compact ? label : locale === 'zh-CN' ? 'EN' : '中文'}
    </button>
  );
}
