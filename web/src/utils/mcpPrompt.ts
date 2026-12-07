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
      ? `请优先存入笔记本「${opts.notebookName}」（notebook_id: "${opts.notebookId}"）。`
      : '如不确定分类，可先调用 list_notebooks 查看可用笔记本或默认存入 inbox（收件箱）。';

  return [
    '请通过你在客户端里已配置的 Motely MCP 服务帮我整理并创建一篇新笔记：',
    `- MCP 服务地址：${endpoint}（请使用你客户端内已配置的 MCP Token 鉴权）`,
    `- 操作要求：调用 create_note 创建 Markdown 笔记；${nbHint}`,
    '- 权限与规范：你只能新建笔记并在该篇新建笔记内部继续读取/更新（update_note / append_note），切勿尝试读取或删除我的其他私人笔记；保存后系统会自动为本篇打上 #AI 标签。',
    '',
    '【我的记录需求】：',
    '（在这里写下你想让 AI 记录或整理的主题内容）',
  ].join('\n');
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
  const titleText = opts.noteTitle.trim() || '无标题';
  const nbText = opts.notebookName ? `（所属笔记本：${opts.notebookName}）` : '';

  return [
    `请帮我更新 / 补充这篇 Motely 笔记《${titleText}》${nbText}：`,
    `- 专属 AI 协作链接：${collabLink}`,
    `- MCP 服务地址：${endpoint}（需通过你自己的客户端 MCP Token 鉴权）`,
    '- 安全说明：此链接默认 24 小时后自动失效，且在首次读取/编辑后自动绑定到你的 MCP 客户端。',
    '- 操作步骤：',
    '  1. 先调用 get_note（参数 note 直接传入上面的“专属 AI 协作链接”）读取笔记最新正文与内容；',
    '  2. 在该篇笔记内部按下方需求自由编辑：追加小节优先用 append_note，整体改写用 update_note（note 均传上面的协作链接）；',
    '  3. 请勿访问或修改其他未授权笔记；更新后系统会自动保留版本历史并打上 #AI 标签。',
    '',
    '【本次需要补充/修改的内容】：',
    '（在这里描述要补充或修改的内容）',
  ].join('\n');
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
