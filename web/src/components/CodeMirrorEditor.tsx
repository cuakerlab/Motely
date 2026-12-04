import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export interface CodeMirrorHandle {
  insertAtCursor: (text: string) => void;
  focus: (pos?: 'start' | 'end') => void;
}

interface Props {
  noteId: string;
  value: string;
  onChange: (val: string) => void;
  onUploadFiles: (files: File[]) => Promise<string[]>;
  onMoveUpToTitle?: () => void;
  placeholder?: string;
}

const motelyHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: 'var(--text)' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.monospace, color: 'var(--red)' },
  { tag: tags.link, color: 'var(--red)', textDecoration: 'underline' },
  { tag: tags.quote, color: 'var(--muted)' },
  { tag: tags.meta, color: 'var(--faint)' },
]);

export const CodeMirrorEditor = forwardRef<CodeMirrorHandle, Props>(function CodeMirrorEditor(
  { noteId, value, onChange, onUploadFiles, onMoveUpToTitle, placeholder },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onUploadRef = useRef(onUploadFiles);
  const onMoveUpRef = useRef(onMoveUpToTitle);
  onChangeRef.current = onChange;
  onUploadRef.current = onUploadFiles;
  onMoveUpRef.current = onMoveUpToTitle;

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

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        markdown(),
        syntaxHighlighting(motelyHighlight),
        EditorView.lineWrapping,
        cmPlaceholder(placeholder || '用 Markdown 写下想法… 粘贴或拖入图片/文件即可上传'),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            onChangeRef.current(u.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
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
    return () => {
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

  return <div ref={hostRef} className="cm-host" />;
});
