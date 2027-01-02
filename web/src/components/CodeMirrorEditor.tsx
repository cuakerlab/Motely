import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
  WidgetType,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { api, AttachmentMeta } from '../api/client';
import { decryptBinary } from '../crypto/vaultCrypto';
import { tGlobal } from '../i18n';
import { resolveAssetUrl } from '../platform/bridge';
import {
  getCachedE2eeImageUrl,
  getOrDecryptE2eeImage,
  isNormalImageLoaded,
  markNormalImageLoaded,
} from '../utils/imageCache';
import type { LightboxPayload } from './ImageLightbox';

export interface CodeMirrorHandle {
  insertAtCursor: (text: string) => void;
  focus: (pos?: 'start' | 'end') => void;
}

interface Props {
  noteId: string;
  noteTitle?: string;
  value: string;
  attachments?: Record<string, AttachmentMeta>;
  vaultKey?: CryptoKey | null;
  onChange: (val: string) => void;
  onUploadFiles: (files: File[]) => Promise<string[]>;
  onOpenLightbox?: (item: LightboxPayload) => void;
  onRequestVaultUnlock?: () => void;
  onMoveUpToTitle?: () => void;
  placeholder?: string;
}

interface InlineImageConfig {
  attachments: Record<string, AttachmentMeta>;
  vaultKey: CryptoKey | null;
  noteTitle?: string;
  onOpenLightbox?: (item: LightboxPayload) => void;
  onRequestVaultUnlock?: () => void;
}

const setInlineImageConfigEffect = StateEffect.define<InlineImageConfig>();

const motelyHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: 'var(--text)' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.monospace, color: 'var(--red)' },
  { tag: tags.link, color: 'var(--red)', textDecoration: 'underline' },
  { tag: tags.quote, color: 'var(--muted)' },
  { tag: tags.meta, color: 'var(--faint)' },
]);

function formatBytesShort(n: number): string {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return n + ' B';
}

function createBreathingLoaderDom(labelText: string): HTMLElement {
  const loader = document.createElement('div');
  loader.className = 'img-loader';
  loader.setAttribute('aria-label', labelText);

  const aura = document.createElement('div');
  aura.className = 'img-aura';

  const ring = document.createElement('span');
  ring.className = 'img-ring';
  const dot = document.createElement('span');
  dot.className = 'img-dot';

  aura.appendChild(ring);
  aura.appendChild(dot);

  const txt = document.createElement('span');
  txt.className = 'img-loader-txt';
  txt.textContent = labelText;

  loader.appendChild(aura);
  loader.appendChild(txt);
  return loader;
}

interface InlineWidgetSpec {
  mode: 'normal' | 'e2ee' | 'e2ee-locked';
  src: string;
  fullSrc: string;
  sha: string;
  alt: string;
  origName: string;
  metaLabel: string;
  aspectRatio: string;
  nonce: string;
  mime: string;
  size?: number;
  width?: number;
  height?: number;
  e2ee: boolean;
}

class InlineImageWidget extends WidgetType {
  constructor(
    readonly spec: InlineWidgetSpec,
    readonly getConfig: () => InlineImageConfig,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    if (!(other instanceof InlineImageWidget)) return false;
    const a = this.spec;
    const b = other.spec;
    return (
      a.mode === b.mode &&
      a.src === b.src &&
      a.fullSrc === b.fullSrc &&
      a.sha === b.sha &&
      a.alt === b.alt &&
      a.metaLabel === b.metaLabel &&
      a.aspectRatio === b.aspectRatio &&
      a.nonce === b.nonce &&
      a.mime === b.mime
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-img-widget';
    wrap.contentEditable = 'false';

    if (this.spec.mode === 'e2ee-locked') {
      const locked = document.createElement('div');
      locked.className = 'cm-img-locked';

      const info = document.createElement('span');
      info.textContent = tGlobal('ed.e2eeImgLocked', { alt: this.spec.alt, meta: this.spec.metaLabel });

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-ghost';
      btn.textContent = tGlobal('ed.unlockPreview');
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.getConfig().onRequestVaultUnlock?.();
      });

      locked.appendChild(info);
      locked.appendChild(btn);
      wrap.appendChild(locked);
      return wrap;
    }

    const card = document.createElement('div');
    card.className = 'cm-img-card';

    const stage = document.createElement('div');
    stage.className = 'img-stage cm-img-stage';
    if (this.spec.aspectRatio) {
      stage.style.aspectRatio = this.spec.aspectRatio;
    }

    if (this.spec.mode === 'normal') {
      this.mountNormalImage(stage);
    } else {
      this.mountE2eeImage(stage);
    }

    const meta = document.createElement('div');
    meta.className = 'cm-img-meta';
    const left = document.createElement('span');
    left.textContent = this.spec.alt;
    const right = document.createElement('span');
    right.textContent = this.spec.metaLabel;
    meta.appendChild(left);
    meta.appendChild(right);

    card.appendChild(stage);
    card.appendChild(meta);
    wrap.appendChild(card);
    return wrap;
  }

  private mountNormalImage(stage: HTMLElement): void {
    let retryCount = 0;

    const renderAttempt = () => {
      stage.innerHTML = '';
      stage.classList.remove('is-loaded', 'is-error');
      const alreadyLoaded = retryCount === 0 && isNormalImageLoaded(this.spec.src);
      let loaderEl: HTMLElement | null = null;
      if (!alreadyLoaded) {
        loaderEl = createBreathingLoaderDom(tGlobal('ed.developingImg'));
        stage.appendChild(loaderEl);
      } else {
        stage.classList.add('is-loaded');
      }

      const img = document.createElement('img');
      img.className = `img-el cm-img-el${alreadyLoaded ? ' is-loaded' : ''}`;
      img.alt = this.spec.alt;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src =
        retryCount > 0
          ? `${this.spec.src}${this.spec.src.includes('?') ? '&' : '?'}r=${retryCount}`
          : this.spec.src;

      img.addEventListener('load', () => {
        markNormalImageLoaded(this.spec.src);
        stage.style.aspectRatio = '';
        stage.classList.add('is-loaded');
        img.classList.add('is-loaded');
        if (loaderEl && loaderEl.parentNode === stage) {
          loaderEl.remove();
        }
      });

      img.addEventListener('error', () => {
        stage.classList.remove('is-loaded');
        stage.classList.add('is-error');
        stage.innerHTML = '';
        const errBox = document.createElement('div');
        errBox.className = 'img-error';
        const msg = document.createElement('span');
        msg.textContent = tGlobal('ed.imgLoadFailed');
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn-ghost';
        retryBtn.textContent = tGlobal('ed.reload');
        retryBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          retryCount += 1;
          renderAttempt();
        });
        errBox.appendChild(msg);
        errBox.appendChild(retryBtn);
        stage.appendChild(errBox);
      });

      img.addEventListener('click', (e) => {
        e.stopPropagation();
        const cfg = this.getConfig();
        cfg.onOpenLightbox?.({
          url: this.spec.fullSrc,
          thumbUrl: this.spec.src !== this.spec.fullSrc ? this.spec.src : undefined,
          alt: this.spec.alt,
          fileName: this.spec.origName,
          mime: this.spec.mime || undefined,
          size: this.spec.size,
          width: this.spec.width,
          height: this.spec.height,
          source: this.spec.sha
            ? {
                kind: 'note-attachment',
                sha256: this.spec.sha,
                e2ee: false,
                noteTitle: cfg.noteTitle,
              }
            : { kind: 'external' },
        });
      });

      stage.appendChild(img);
    };

    renderAttempt();
  }

  private mountE2eeImage(stage: HTMLElement): void {
    const startDecrypt = () => {
      const vk = this.getConfig().vaultKey;
      if (!vk) return;
      const cachedUrl = getCachedE2eeImageUrl(this.spec.sha);
      if (cachedUrl) {
        this.showDecryptedImage(stage, cachedUrl);
        return;
      }

      stage.innerHTML = '';
      stage.classList.remove('is-loaded', 'is-error');
      const loader = createBreathingLoaderDom(tGlobal('ed.decryptingImg'));
      stage.appendChild(loader);

      getOrDecryptE2eeImage(
        this.spec.sha,
        async () => {
          const buf = await api.fetchAttachmentBytes(this.spec.sha);
          return decryptBinary(vk, buf, this.spec.nonce);
        },
        this.spec.mime,
      )
        .then((url) => {
          if (!stage.isConnected) return;
          this.showDecryptedImage(stage, url);
        })
        .catch((err) => {
          if (!stage.isConnected) return;
          stage.classList.add('is-error');
          stage.innerHTML = '';
          const errBox = document.createElement('div');
          errBox.className = 'img-error';
          const msg = document.createElement('span');
          msg.textContent = err instanceof Error ? err.message : tGlobal('ed.imgDecryptFailed');
          const retryBtn = document.createElement('button');
          retryBtn.type = 'button';
          retryBtn.className = 'btn-ghost';
          retryBtn.textContent = tGlobal('ed.retryDecrypt');
          retryBtn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            startDecrypt();
          });
          errBox.appendChild(msg);
          errBox.appendChild(retryBtn);
          stage.appendChild(errBox);
        });
    };

    startDecrypt();
  }

  private showDecryptedImage(stage: HTMLElement, url: string): void {
    stage.innerHTML = '';
    stage.style.aspectRatio = '';
    stage.classList.add('is-loaded');
    const img = document.createElement('img');
    img.className = 'img-el cm-img-el is-loaded';
    img.src = url;
    img.alt = this.spec.alt;
    img.addEventListener('click', (e) => {
      e.stopPropagation();
      const cfg = this.getConfig();
      cfg.onOpenLightbox?.({
        url,
        alt: this.spec.alt,
        fileName: this.spec.origName,
        mime: this.spec.mime || undefined,
        size: this.spec.size,
        source: {
          kind: 'note-attachment',
          sha256: this.spec.sha,
          e2ee: true,
          encNonce: this.spec.nonce || null,
          noteTitle: cfg.noteTitle,
        },
      });
    });
    stage.appendChild(img);
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'mousedown';
  }
}

function buildInlineImageDecorations(
  state: EditorState,
  cfg: InlineImageConfig,
  getConfig: () => InlineImageConfig,
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
    const line = doc.line(lineNo);
    const match = line.text.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (!match) continue;
    const alt = match[1];
    const rawSrc = match[2].trim();

    let spec: InlineWidgetSpec | null = null;
    if (rawSrc.startsWith('attachment://')) {
      const sha = rawSrc.slice('attachment://'.length);
      const meta = cfg.attachments[sha];
      if (meta && !meta.is_image) {
        continue;
      }
      if (meta?.e2ee) {
        if (!meta.enc_nonce) continue;
        spec = {
          mode: cfg.vaultKey ? 'e2ee' : 'e2ee-locked',
          src: sha,
          fullSrc: sha,
          sha,
          alt: alt || meta.orig_name || tGlobal('ed.secretImageFallback'),
          origName: meta.orig_name,
          metaLabel: `${formatBytesShort(meta.size)} · E2EE`,
          aspectRatio: meta.width && meta.height ? `${meta.width} / ${meta.height}` : '',
          nonce: meta.enc_nonce,
          mime: meta.mime,
          size: meta.size,
          width: meta.width,
          height: meta.height,
          e2ee: true,
        };
      } else {
        const thumbUrl = resolveAssetUrl(`/a/${sha}?w=1200`);
        const fullUrl = resolveAssetUrl(`/a/${sha}`);
        const dim = meta?.width && meta?.height ? `${meta.width}×${meta.height} · ` : '';
        spec = {
          mode: 'normal',
          src: thumbUrl,
          fullSrc: fullUrl,
          sha,
          alt: alt || meta?.orig_name || sha.slice(0, 12),
          origName: meta?.orig_name || alt || sha.slice(0, 12),
          metaLabel: `${dim}${meta ? formatBytesShort(meta.size) : 'IMAGE'}`,
          aspectRatio: meta?.width && meta?.height ? `${meta.width} / ${meta.height}` : '',
          nonce: '',
          mime: meta?.mime || '',
          size: meta?.size,
          width: meta?.width,
          height: meta?.height,
          e2ee: false,
        };
      }
    } else if (/^https?:\/\//.test(rawSrc)) {
      spec = {
        mode: 'normal',
        src: rawSrc,
        fullSrc: rawSrc,
        sha: '',
        alt: alt || tGlobal('ed.externalImageFallback'),
        origName: alt || tGlobal('ed.externalImageFallback'),
        metaLabel: 'EXT IMAGE',
        aspectRatio: '',
        nonce: '',
        mime: '',
        e2ee: false,
      };
    }

    if (spec) {
      builder.add(
        line.to,
        line.to,
        Decoration.widget({
          widget: new InlineImageWidget(spec, getConfig),
          block: true,
          side: 1,
        }),
      );
    }
  }
  return builder.finish();
}

export const CodeMirrorEditor = forwardRef<CodeMirrorHandle, Props>(function CodeMirrorEditor(
  {
    noteId,
    noteTitle,
    value,
    attachments = {},
    vaultKey = null,
    onChange,
    onUploadFiles,
    onOpenLightbox,
    onRequestVaultUnlock,
    onMoveUpToTitle,
    placeholder,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onUploadRef = useRef(onUploadFiles);
  const onMoveUpRef = useRef(onMoveUpToTitle);
  const configRef = useRef<InlineImageConfig>({
    attachments,
    vaultKey,
    noteTitle,
    onOpenLightbox,
    onRequestVaultUnlock,
  });

  onChangeRef.current = onChange;
  onUploadRef.current = onUploadFiles;
  onMoveUpRef.current = onMoveUpToTitle;
  configRef.current = {
    attachments,
    vaultKey,
    noteTitle,
    onOpenLightbox,
    onRequestVaultUnlock,
  };

  useImperativeHandle(ref, () => ({
    insertAtCursor: (text: string) => {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const before = view.state.sliceDoc(0, from);
      const prefix = before.length > 0 && !before.endsWith('\n') ? '\n\n' : '';
      const insert = prefix + text + '\n';
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
      });
      view.focus();
    },
    focus: (pos?: 'start' | 'end') => {
      const view = viewRef.current;
      if (!view) return;
      if (pos === 'start') {
        view.dispatch({ selection: { anchor: 0 } });
      } else if (pos === 'end') {
        view.dispatch({ selection: { anchor: view.state.doc.length } });
      }
      view.focus();
    },
  }));

  useEffect(() => {
    if (!hostRef.current) return;

    const handleFiles = async (view: EditorView, files: File[]) => {
      if (!files.length) return;
      const snippets = await onUploadRef.current(files);
      if (!snippets.length) return;
      const { from, to } = view.state.selection.main;
      const before = view.state.sliceDoc(0, from);
      const prefix = before.length > 0 && !before.endsWith('\n') ? '\n\n' : '';
      const insert = prefix + snippets.join('\n\n') + '\n';
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
      });
    };

    const ensureCaretVisible = (view: EditorView) => {
      if (!view.hasFocus) return;
      const scrollEl = view.dom.closest('.ed-scroll') as HTMLElement | null;
      if (!scrollEl) return;
      const coords = view.coordsAtPos(view.state.selection.main.head);
      if (!coords) return;

      const rect = scrollEl.getBoundingClientRect();
      if (rect.height <= 0) return;

      const topMargin = 20;
      const bottomMargin = Math.min(110, Math.max(44, rect.height * 0.24));

      if (coords.bottom > rect.bottom - bottomMargin) {
        scrollEl.scrollTop += coords.bottom - (rect.bottom - bottomMargin);
      } else if (coords.top < rect.top + topMargin) {
        scrollEl.scrollTop -= (rect.top + topMargin) - coords.top;
      }
    };

    const timers: number[] = [];
    const scheduleCaretReveal = (view: EditorView, delays: number[]) => {
      window.requestAnimationFrame(() => ensureCaretVisible(view));
      for (const ms of delays) {
        const id = window.setTimeout(() => ensureCaretVisible(view), ms);
        timers.push(id);
      }
    };

    const inlineImageField = StateField.define<{
      cfg: InlineImageConfig;
      decos: DecorationSet;
    }>({
      create(st) {
        const cfg = configRef.current;
        return {
          cfg,
          decos: buildInlineImageDecorations(st, cfg, () => configRef.current),
        };
      },
      update(val, tr) {
        let nextCfg = val.cfg;
        let cfgChanged = false;
        for (const eff of tr.effects) {
          if (eff.is(setInlineImageConfigEffect)) {
            nextCfg = eff.value;
            cfgChanged = true;
          }
        }
        if (tr.docChanged || cfgChanged) {
          return {
            cfg: nextCfg,
            decos: buildInlineImageDecorations(tr.state, nextCfg, () => configRef.current),
          };
        }
        return val;
      },
      provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        markdown(),
        syntaxHighlighting(motelyHighlight),
        EditorView.lineWrapping,
        cmPlaceholder(placeholder || tGlobal('ed.placeholder')),
        inlineImageField,
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            onChangeRef.current(u.state.doc.toString());
          }
          if ((u.selectionSet || u.docChanged) && u.view.hasFocus) {
            window.requestAnimationFrame(() => ensureCaretVisible(u.view));
          }
        }),
        EditorView.domEventHandlers({
          focus(_e, view) {
            scheduleCaretReveal(view, [80, 260]);
            return false;
          },
          click(_e, view) {
            scheduleCaretReveal(view, [80, 260]);
            return false;
          },
          touchend(_e, view) {
            scheduleCaretReveal(view, [100, 280]);
            return false;
          },
          keydown(e, view) {
            if (
              e.key === 'ArrowUp' &&
              !e.isComposing &&
              !e.shiftKey &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.altKey &&
              onMoveUpRef.current
            ) {
              const sel = view.state.selection.main;
              if (sel.empty && sel.head === 0) {
                e.preventDefault();
                onMoveUpRef.current();
                return true;
              }
            }
            return false;
          },
          paste(e, view) {
            const items = [...(e.clipboardData?.items || [])];
            const files = items
              .filter((i) => i.kind === 'file')
              .map((i) => i.getAsFile())
              .filter((f): f is File => Boolean(f));
            if (files.length) {
              e.preventDefault();
              void handleFiles(view, files);
              return true;
            }
            return false;
          },
          drop(e, view) {
            const files = [...(e.dataTransfer?.files || [])];
            if (files.length) {
              e.preventDefault();
              void handleFiles(view, files);
              return true;
            }
            return false;
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;

    const onViewportChange = () => {
      scheduleCaretReveal(view, [80, 220]);
    };
    const vv = window.visualViewport;
    window.addEventListener('motely:keyboard-change', onViewportChange);
    window.addEventListener('motely:viewport-resized', onViewportChange);
    window.addEventListener('resize', onViewportChange);
    vv?.addEventListener('resize', onViewportChange);

    return () => {
      window.removeEventListener('motely:keyboard-change', onViewportChange);
      window.removeEventListener('motely:viewport-resized', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
      vv?.removeEventListener('resize', onViewportChange);
      for (const id of timers) {
        window.clearTimeout(id);
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [noteId]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setInlineImageConfigEffect.of({
        attachments,
        vaultKey,
        noteTitle,
        onOpenLightbox,
        onRequestVaultUnlock,
      }),
    });
  }, [attachments, vaultKey, noteTitle, onOpenLightbox, onRequestVaultUnlock]);

  return <div ref={hostRef} className="cm-host" />;
});
