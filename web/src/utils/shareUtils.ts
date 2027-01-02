/**
 * 笔记分享格式化、脱敏与公开链接构建工具
 */
import { tGlobal } from '../i18n';

export function buildPublicShareUrl(baseUrl: string, token: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return `${clean}/s/${encodeURIComponent(token)}`;
}

export function buildPublicShareAssetUrl(
  baseUrl: string,
  token: string,
  sha256: string,
  query?: string,
): string {
  const clean = baseUrl.replace(/\/+$/, '');
  const qs = query ? `?${query}` : '';
  return `${clean}/api/share/${encodeURIComponent(token)}/a/${encodeURIComponent(sha256)}${qs}`;
}

/** 移除保险库私密引用（```secret:...``` 与 secret://...），防止误分享到剪贴板 */
export function sanitizeSecretsForShare(bodyMd: string): string {
  const lines = bodyMd.split('\n');
  const outLines: string[] = [];
  let inSecretFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!inSecretFence && trimmed.startsWith('```secret:')) {
      inSecretFence = true;
      outLines.push(tGlobal('shareFmt.secretHidden'));
      continue;
    }
    if (inSecretFence) {
      if (trimmed.startsWith('```')) {
        inSecretFence = false;
      }
      continue;
    }
    outLines.push(line);
  }
  const hiddenLabel = tGlobal('shareFmt.secretHidden');
  return outLines
    .join('\n')
    .replace(/\[[^\]]*\]\(secret:\/\/[A-Za-z0-9_-]+\)/g, hiddenLabel)
    .replace(/secret:\/\/[A-Za-z0-9_-]+/g, hiddenLabel);
}

/** 生成用于剪贴板分享的 Markdown（可选自动将 attachment:// 替换为公开可访问图片/附件链接） */
export function formatShareMarkdown(opts: {
  title: string;
  bodyMd: string;
  baseUrl?: string;
  shareToken?: string | null;
}): string {
  let body = sanitizeSecretsForShare(opts.bodyMd);
  if (opts.baseUrl && opts.shareToken) {
    const base = opts.baseUrl;
    const tok = opts.shareToken;
    body = body.replace(
      /!\[([^\]]*)\]\(attachment:\/\/([a-f0-9]{64})\)/g,
      (_, alt, sha) =>
        `![${alt}](${buildPublicShareAssetUrl(base, tok, sha, 'w=1200')})`,
    );
    body = body.replace(
      /\[([^\]]+)\]\(attachment:\/\/([a-f0-9]{64})\)/g,
      (_, label, sha) =>
        `[${label}](${buildPublicShareAssetUrl(base, tok, sha)})`,
    );
  }
  const cleanTitle = opts.title.trim() || tGlobal('note.untitled');
  const trimmedBody = body.trim();
  return trimmedBody ? `# ${cleanTitle}\n\n${trimmedBody}` : `# ${cleanTitle}`;
}

/** 生成适合直接粘贴到微信/飞书/短信的纯文本 */
export function formatSharePlainText(title: string, bodyMd: string): string {
  const sanitized = sanitizeSecretsForShare(bodyMd);
  const lines = sanitized.split('\n');
  const out: string[] = [];
  let inCode = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(rawLine);
      continue;
    }

    let line = rawLine
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^[-*]\s+\[([ xX])\]\s+/, (_, chk) => (chk.trim() ? '☑ ' : '☐ '))
      .replace(/^[-*]\s+/, '• ')
      .replace(/!\[([^\]]*)\]\(attachment:\/\/[a-f0-9]{64}\)/g, (_, alt) =>
        alt ? tGlobal('shareFmt.imageWithAlt', { alt }) : tGlobal('shareFmt.image'),
      )
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt, url) =>
        alt ? `${tGlobal('shareFmt.imageWithAlt', { alt })} ${url}` : url,
      )
      .replace(/\[([^\]]+)\]\(attachment:\/\/[a-f0-9]{64}\)/g, (_, label) =>
        tGlobal('shareFmt.attachment', { label }),
      )
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1');

    out.push(line);
  }

  const cleanTitle = title.trim() || tGlobal('note.untitled');
  const bodyText = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return bodyText ? `${cleanTitle}\n\n${bodyText}` : cleanTitle;
}
