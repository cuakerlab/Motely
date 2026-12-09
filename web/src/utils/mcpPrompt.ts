import { tGlobal } from '../i18n';
import { copyTextNative } from '../platform/bridge';

/**
 * MCP 远程接入地址、客户端配置与 AI 协作提示词构建工具
 */

export function resolvePublicBaseUrl(
  serverUrl?: string | null,
  publicDomain?: string | null,
): string {
  const srv = serverUrl?.trim().replace(/\/+$/, '');
  if (srv) return srv;
  const pub = publicDomain?.trim().replace(/\/+$/, '');
  if (pub && pub !== window.location.host) {
    if (pub.startsWith('http://') || pub.startsWith('https://')) {
      return pub;
    }
    return `https://${pub}`;
  }
  return window.location.origin.replace(/\/+$/, '');
}

/** 将后端返回的绝对链接或相对路径规范化为完整访问 URL，避免重复拼接域名 */
export function resolvePublicUrl(baseUrl: string, rawPathOrUrl: string): string {
  const raw = rawPathOrUrl.trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const origin = (baseUrl || window.location.origin).replace(/\/+$/, '');
  return raw.startsWith('/') ? `${origin}${raw}` : `${origin}/${raw}`;
}

export function buildMcpEndpointUrl(baseUrl: string, token?: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  const trimmed = token?.trim();
  return trimmed ? `${clean}/mcp?token=${encodeURIComponent(trimmed)}` : `${clean}/mcp`;
}

export function buildMcpConfigJson(baseUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        motely: {
          type: 'http',
          url: buildMcpEndpointUrl(baseUrl),
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

export function buildNoteCollaborateLink(
  baseUrl: string,
  noteId: string,
  grantToken: string,
): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return `${clean}/?note=${encodeURIComponent(noteId)}&ai_grant=${encodeURIComponent(grantToken)}`;
}

export function buildCreateNotePrompt(opts: {
  baseUrl: string;
  notebookId?: string;
  notebookName?: string;
}): string {
  const endpoint = buildMcpEndpointUrl(opts.baseUrl);
  const nbHint =
    opts.notebookId && opts.notebookName
      ? tGlobal('mcp.nbHintPreferred', { name: opts.notebookName, id: opts.notebookId })
      : tGlobal('mcp.nbHintFallback');

  return tGlobal('mcp.createBody', { endpoint, nbHint });
}

export function buildCollaborateNotePrompt(opts: {
  baseUrl: string;
  noteId: string;
  noteTitle: string;
  notebookName?: string;
  grantToken: string;
}): string {
  const endpoint = buildMcpEndpointUrl(opts.baseUrl);
  const collabLink = buildNoteCollaborateLink(opts.baseUrl, opts.noteId, opts.grantToken);
  const titleText = opts.noteTitle.trim() || tGlobal('note.untitled');
  const nbPart = opts.notebookName ? tGlobal('mcp.collabNbPart', { name: opts.notebookName }) : '';

  return tGlobal('mcp.collabBody', { title: titleText, nbPart, collabLink, endpoint });
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (await copyTextNative(text)) {
    return true;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 降级到传统选区复制，兼容非安全上下文与部分内嵌 WebView
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
