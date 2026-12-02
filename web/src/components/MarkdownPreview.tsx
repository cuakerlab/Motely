import { useEffect, useRef } from 'react';
import DOMPurify from 'dompurify';
import { Check, Copy, Download, File as FileIcon } from 'lucide-react';
import { AttachmentMeta } from '../api/client';

interface Props {
  bodyMd: string;
  attachments: Record<string, AttachmentMeta>;
  highlightLine: number | null;
  onToggleTask: (lineIdx: number) => void;
  onTagClick: (tag: string) => void;
  onOpenLightbox: (url: string, alt: string) => void;
  onDoubleClickEdit: () => void;
  onCopy: (text: string) => void;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function formatBytes(n: number): string {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return n + ' B';
}

function sanitizeInline(raw: string): string {
  let t = escapeHtml(raw);
  const codes: string[] = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  t = t
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, '$1<span class="tag" data-tag="$2">#$2</span>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);

  return DOMPurify.sanitize(t, {
    ALLOWED_TAGS: ['strong', 'em', 'code', 'a', 'span'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'data-tag'],
  });
}

function renderInlineParagraphWithFiles(
  line: string,
  attachments: Record<string, AttachmentMeta>,
  keyPrefix: string,
) {
  const attLinkRe = /\[([^\]]+)\]\(attachment:\/\/([a-f0-9]{64})\)/g;
  const matches = [...line.matchAll(attLinkRe)];
  if (!matches.length) {
    return <span dangerouslySetInnerHTML={{ __html: sanitizeInline(line) }} />;
  }

  // 如果整行主要是文件下载链接，直接渲染为精致文件下载卡片
  if (matches.length === 1 && line.trim() === matches[0][0]) {
    const [, label, sha] = matches[0];
    const meta = attachments[sha];
    const name = meta?.orig_name || label;
    return (
      <div className="file-card" key={keyPrefix}>
        <span className="f-ico"><FileIcon size={17} /></span>
        <div className="f-meta">
          <div className="f-name">{name}</div>
          <div className="f-sub">
            {meta ? `${meta.mime} · ${formatBytes(meta.size)}` : 'ATTACHMENT · DOWNLOAD ONLY'}
          </div>
        </div>
        <a className="f-dl" href={`/a/${sha}`} download={name}>
          <Download size={13} />
          下载
        </a>
      </div>
    );
  }

  return <span dangerouslySetInnerHTML={{ __html: sanitizeInline(line) }} />;
}

export function MarkdownPreview({
  bodyMd,
  attachments,
  highlightLine,
  onToggleTask,
  onTagClick,
  onOpenLightbox,
  onDoubleClickEdit,
  onCopy,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!highlightLine || !rootRef.current) return;
    let target: HTMLElement | null = null;
    const blocks = rootRef.current.querySelectorAll<HTMLElement>('[data-line]');
    for (const b of blocks) {
      const l = Number(b.dataset.line || 0);
      if (l <= highlightLine) target = b;
      else break;
    }
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('flash');
      void target.offsetWidth;
      target.classList.add('flash');
    }
  }, [highlightLine, bodyMd]);

  const lines = bodyMd.split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;
  const isBlockStart = (l: string) => /^(```|#{1,6}\s|>|\||\s*[-*]\s|\d+\.\s|!\[)/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```\s*(\S*)/);
    if (fence) {
      const lang = fence[1];
      const startLine = i + 1;
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      const code = buf.join('\n');
      nodes.push(
        <pre key={`pre-${startLine}`} data-line={startLine}>
          <span className="pre-head">
            {lang && <span>{lang}</span>}
            <button type="button" onClick={() => onCopy(code)} title="复制代码">
              <Copy size={12} />
            </button>
          </span>
          <code>{code}</code>
        </pre>,
      );
      continue;
    }

    // Heading
    const hd = line.match(/^(#{1,6})\s+(.*)/);
    if (hd) {
      const level = Math.min(4, hd[1].length);
      const lineNo = i + 1;
      const html = { __html: sanitizeInline(hd[2]) };
      if (level === 1) nodes.push(<h1 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else if (level === 2) nodes.push(<h2 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else if (level === 3) nodes.push(<h3 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else nodes.push(<h4 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      nodes.push(<hr key={`hr-${i}`} data-line={i + 1} />);
      i++;
      continue;
    }

    // Image or attachment syntax ![alt](attachment://<sha256>)
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (imgMatch) {
      const alt = imgMatch[1];
      const src = imgMatch[2];
      const lineNo = i + 1;
      if (src.startsWith('attachment://')) {
        const sha = src.slice('attachment://'.length);
        const meta = attachments[sha];
        // 严格策略：只有确定为安全白名单位图 (is_image === true) 才内联预览；其余一律强制文件下载卡片
        if (meta && !meta.is_image) {
          nodes.push(
            <div className="file-card" key={`fc-${lineNo}`} data-line={lineNo}>
              <span className="f-ico"><FileIcon size={17} /></span>
              <div className="f-meta">
                <div className="f-name">{meta.orig_name}</div>
                <div className="f-sub">{meta.mime} · {formatBytes(meta.size)}</div>
              </div>
              <a className="f-dl" href={`/a/${sha}`} download={meta.orig_name}>
                <Download size={13} />
                下载
              </a>
            </div>,
          );
        } else {
          const thumbUrl = `/a/${sha}?w=1200`;
          const fullUrl = `/a/${sha}`;
          nodes.push(
            <figure key={`fig-${lineNo}`} data-line={lineNo}>
              <img
                src={thumbUrl}
                alt={alt}
                loading="lazy"
                onClick={() => onOpenLightbox(fullUrl, alt || meta?.orig_name || 'image')}
              />
              <figcaption>
                <span>{alt || meta?.orig_name || sha.slice(0, 12)}</span>
                <span>
                  {meta?.width && meta?.height ? `${meta.width}×${meta.height} · ` : ''}
                  {meta ? formatBytes(meta.size) : 'IMAGE'}
                </span>
              </figcaption>
            </figure>,
          );
        }
      } else if (/^https?:\/\//.test(src)) {
        nodes.push(
          <figure key={`fig-${lineNo}`} data-line={lineNo}>
            <img src={src} alt={alt} loading="lazy" onClick={() => onOpenLightbox(src, alt)} />
            {alt && <figcaption><span>{alt}</span></figcaption>}
          </figure>,
        );
      }
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const start = i + 1;
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      nodes.push(
        <blockquote key={`bq-${start}`} data-line={start} dangerouslySetInnerHTML={{ __html: sanitizeInline(buf.join(' ')) }} />,
      );
      continue;
    }

    // GFM Table
    if (line.startsWith('|')) {
      const start = i + 1;
      const rows: string[] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        rows.push(lines[i]);
        i++;
      }
      const splitCells = (r: string) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = splitCells(rows[0]);
      const body = rows.slice(1).filter((r) => !/^[\s|:-]+$/.test(r));
      nodes.push(
        <table key={`tbl-${start}`} data-line={start}>
          <thead>
            <tr>{head.map((h, idx) => <th key={idx} dangerouslySetInnerHTML={{ __html: sanitizeInline(h) }} />)}</tr>
          </thead>
          <tbody>
            {body.map((r, rIdx) => (
              <tr key={rIdx}>
                {splitCells(r).map((c, cIdx) => (
                  <td key={cIdx} dangerouslySetInnerHTML={{ __html: sanitizeInline(c) }} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    // Unordered or Task list
    if (/^\s*[-*]\s/.test(line)) {
      const start = i + 1;
      const items: Array<{ lineIdx: number; text: string }> = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) {
        items.push({ lineIdx: i, text: lines[i].replace(/^\s*[-*]\s/, '') });
        i++;
      }
      if (items.every((it) => /^\[[ xX]\]\s/.test(it.text))) {
        nodes.push(
          <ul className="tasks" key={`ul-${start}`} data-line={start}>
            {items.map((it) => {
              const done = /^\[[xX]\]/.test(it.text);
              return (
                <li
                  key={it.lineIdx}
                  className={`task${done ? ' done' : ''}`}
                  data-line={it.lineIdx + 1}
                  onClick={() => onToggleTask(it.lineIdx)}
                >
                  <span className="box">{done && <Check size={11} strokeWidth={3} />}</span>
                  <span className="t" dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text.slice(4)) }} />
                </li>
              );
            })}
          </ul>,
        );
      } else {
        nodes.push(
          <ul key={`ul-${start}`} data-line={start}>
            {items.map((it) => (
              <li key={it.lineIdx} data-line={it.lineIdx + 1} dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text) }} />
            ))}
          </ul>,
        );
      }
      continue;
    }

    // Ordered list
    if (/^\d+\.\s/.test(line)) {
      const start = i + 1;
      const items: Array<{ lineIdx: number; text: string }> = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) {
        items.push({ lineIdx: i, text: lines[i].replace(/^\d+\.\s/, '') });
        i++;
      }
      nodes.push(
        <ol key={`ol-${start}`} data-line={start}>
          {items.map((it) => (
            <li key={it.lineIdx} data-line={it.lineIdx + 1} dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text) }} />
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (or standalone file attachment download card)
    const start = i + 1;
    const pLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      pLines.push(lines[i]);
      i++;
    }
    if (!pLines.length) {
      pLines.push(line);
      i++;
    }
    if (pLines.length === 1 && /^\[([^\]]+)\]\(attachment:\/\/([a-f0-9]{64})\)\s*$/.test(pLines[0].trim())) {
      nodes.push(
        <div key={`p-${start}`} data-line={start}>
          {renderInlineParagraphWithFiles(pLines[0], attachments, `fc-${start}`)}
        </div>,
      );
    } else {
      nodes.push(
        <p key={`p-${start}`} data-line={start}>
          {pLines.map((pl, idx) => (
            <span key={idx}>
              {renderInlineParagraphWithFiles(pl, attachments, `p-${start}-${idx}`)}
              {idx < pLines.length - 1 && <br />}
            </span>
          ))}
        </p>,
      );
    }
  }

  return (
    <div
      ref={rootRef}
      className="md"
      onClick={(e) => {
        const tagEl = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
        if (tagEl?.dataset.tag) {
          e.stopPropagation();
          onTagClick(tagEl.dataset.tag);
        }
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('a, button, .task, .tag, .file-card, img')) {
          onDoubleClickEdit();
        }
      }}
    >
      {bodyMd.trim() ? nodes : <p style={{ color: 'var(--faint)' }}>空白笔记 —— 双击或按 ⌘/ 开始书写。</p>}
    </div>
  );
}
