// Native long-paste chips and attachments. Attachment mode originated in agy-powertools #135 (MIT).
(() => {
  globalThis.__agyLongPaste?.dispose?.();
  const PROVIDER = '__agy_inline_paste__';
  const SENT_PROVIDER = '__agy_sent_paste__';
  const PASTE_REF = /\[Pasted text #(\d+)(?: \+(\d+) lines)?\]/g;
  const APPENDIX = '\n\n---\n';
  const LEXICAL = 'application/x-lexical-editor';
  const EXCLUDED = '[data-agy-powertools-root],[data-agy-management-page],[data-testid="agy-powertools-page"],.xterm,.monaco-editor,.monaco-diff-editor,input,textarea';
  const ROOT = '.surface-composer-card,[data-testid="agent-input-box"],[aria-label="Message input"],[data-agy-original-aria-label="Message input"],[data-testid="agy-inline-edit-host"]';
  // shortcut: retain deleted-chip text until the next send for clipboard repaste; add clipboard-aware eviction if long-session memory proves costly.
  const { pool, numbers } = globalThis.__agyLongPasteDrafts ||= { pool: new Map(), numbers: new WeakMap() };
  let mode = 'off', threshold = 1000, language = 'zh-CN', disposed = false, verbatim = 0;
  let docCompact = false, messageEdit = false, active = true, hostRequest = null, hostNotify = null, lastDropTarget = null;
  const DOC_MAX_BYTES = 128 * 1024 * 1024;
  const PASTE_INLINE_ATTACH_MAX_BYTES = 1024 * 1024;
  const PASTE_FILE_REF_MAX_BYTES = 32 * 1024 * 1024;
  const DOC_PDF_MIN_BYTES = 512 * 1024;
  const DOC_CSV_MIN_BYTES = 128 * 1024;
  const DOC_UPLOAD_CHUNK = 960 * 1024;
  const DOC_OFFICE_RE = /\.(?:docx?|docm|dot[xm]|xlsx?|xlsm|xlsb|xlt[xm]|pptx?|pptm|pps[xm]|potx|od[tsp]|rtf|epub)$/i;
  const DOC_OFFICE_MIME = new Set([
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation',
    'application/rtf',
    'text/rtf',
    'application/epub+zip'
  ]);
  const t = (zh, en) => language === 'en' ? en : zh;
  const isSsh = () => globalThis.sshRemote?.kind === 'ssh' || /\(SSH:\s*[^)]+\)/i.test(document.title || '');
  const mediaName = media => String(media?.description || media?.name || media?.fileName || '').trim();
  const countLines = text => 1 + (text.match(/\r\n|[\r\n]/g)?.length || 0);
  const previewOf = text => text.slice(0, Math.min(/^(?:[^\r\n]*(?:\r\n|\r|\n)){8}/.exec(text)?.[0].length ?? text.length, 800));
  const anchor = entry => entry.kind === 'doc'
    ? `[Document #${entry.number}: ${entry.fileName}]`
    : `[Pasted text #${entry.number}${entry.lines > 1 ? ` +${entry.lines} lines` : ''}]`;
  const label = entry => {
    if (entry.kind === 'doc') {
      const icon = entry.delivery === 'index_card' ? '📦' : '📄';
      const tag = entry.summary || (entry.delivery === 'index_card' ? t('索引卡', 'Indexed') : t('已转全文', 'Full MD'));
      return `${icon} ${entry.fileName} (${tag})`;
    }
    return t(`≡ 粘贴的文本 #${entry.number}${entry.lines > 1 ? ` +${entry.lines} 行` : ''}`, `≡ ${anchor(entry).slice(1, -1)}`);
  };
  const dcOf = item => item?.scopeItem?.case === 'dynamicContext' ? item.scopeItem.value : null;
  const idOf = dc => dc?.providerLabel === PROVIDER ? dc.itemValue : null;
  function nodeId(node) {
    const raw = node?.data?.data;
    if (typeof raw !== 'string' || !raw.includes(PROVIDER)) return null;
    try { const json = JSON.parse(raw); return idOf(json.dynamicContext || dcOf(json)); } catch { return null; }
  }
  function walk(nodes, visit) {
    for (const node of nodes || []) { visit(node); if (node.children) walk(node.children, visit); }
  }
  const native = () => globalThis.__agyNativeBindings || {};
  const mediaList = box => box?.getMediaAttachments?.() || [];

  function attachmentFile(text, taken, box) {
    if (isSsh() || typeof box?.attachFiles !== 'function' || typeof box.getMediaAttachments !== 'function' || typeof File !== 'function') return null;
    const allowed = box.supportedMimeTypes;
    if ((typeof allowed?.get === 'function' ? allowed.get('text/plain') : allowed?.['text/plain']) === false) return null;
    let n = 1;
    while (taken.has(`pasted-${n}.txt`)) n++;
    return new File([text], `pasted-${n}.txt`, { type: 'text/plain' });
  }

  function recover(text, title, expand, extraAction, save) {
    const el = (tag, css, content) => {
      const node = document.createElement(tag);
      node.style.cssText = css;
      if (content != null) node.textContent = content;
      return node;
    };
    const border = '1px solid var(--border,rgba(128,128,128,.3))';
    const muted = 'var(--muted-foreground,GrayText)';
    const meta = value => t(`${countLines(value)} 行，${value.length} 字`, `${countLines(value)} lines, ${value.length} chars`);
    const dialog = el('dialog', `position:fixed;inset:0;margin:auto;width:min(720px,92vw);height:fit-content;max-height:94vh;overflow:auto;padding:0;border:${border};border-radius:14px;background:var(--background,Canvas);color:var(--foreground,CanvasText);box-shadow:0 24px 64px rgba(0,0,0,.28)`);
    dialog.setAttribute('aria-label', title);
    const counter = el('span', `font-size:12px;color:${muted};white-space:nowrap`, meta(text));
    const head = el('div', 'display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:16px 18px 10px;cursor:move;touch-action:none;user-select:none');
    head.append(el('span', 'font-size:14px;font-weight:600', title), counter);
    head.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const rect = dialog.getBoundingClientRect();
      const dx = event.clientX - rect.left, dy = event.clientY - rect.top;
      head.setPointerCapture(event.pointerId);
      head.onpointermove = move => {
        if (move.pointerId !== event.pointerId) return;
        const left = Math.max(0, Math.min(innerWidth - rect.width, move.clientX - dx));
        const top = Math.max(0, Math.min(innerHeight - rect.height, move.clientY - dy));
        Object.assign(dialog.style, { inset: 'auto', margin: '0', left: left + 'px', top: top + 'px' });
      };
    };
    head.onlostpointercapture = () => { head.onpointermove = null; };
    const input = el('textarea', `display:block;box-sizing:border-box;width:calc(100% - 36px);height:52vh;margin:0 18px;padding:10px 12px;border:${border};border-radius:10px;background:var(--card,transparent);color:inherit;font:inherit;font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;resize:vertical`);
    let current = text;
    input.value = text;
    input.spellcheck = false;
    input.readOnly = !save;
    input.setAttribute('aria-label', t('粘贴文本内容', 'Pasted text content'));
    const status = el('div', `min-height:18px;padding:8px 18px 0;font-size:12px;color:${muted}`, save?.hint || '');
    status.setAttribute('role', 'status');
    input.oninput = () => { current = input.value; counter.textContent = meta(current); };
    const footer = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 18px 16px');
    const button = (label, click, primary = false) => {
      const node = el('button', `height:30px;padding:0 14px;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;border:${primary ? '1px solid transparent' : border};background:${primary ? 'var(--primary,#2563eb)' : 'transparent'};color:${primary ? 'var(--primary-foreground,#fff)' : 'inherit'}`, label);
      node.type = 'button'; node.onclick = click;
      return node;
    };
    const copy = button(t('复制全文', 'Copy all'), async () => {
      input.select();
      let copied = true;
      try { await navigator.clipboard.writeText(current); } catch { copied = Boolean(document.execCommand?.('copy')); }
      if (copied) copy.textContent = t('已复制', 'Copied');
      else status.textContent = t('无法自动复制，请使用复制快捷键。', 'Use your copy shortcut to copy the selected text.');
    });
    copy.style.marginRight = 'auto';
    footer.append(copy);
    const addAction = (action, primary = false) => {
      const apply = button(action.label, async () => {
        apply.disabled = true;
        try {
          if (await action.onClick(current)) dialog.close();
          else status.textContent = t('无法修改此消息，请复制全文。', 'Could not edit this message. Copy the text instead.');
        } catch (error) {
          status.textContent = error.message || String(error);
        } finally { apply.disabled = false; }
      }, primary);
      footer.append(apply);
    };
    if (extraAction) addAction(extraAction);
    if (expand) footer.append(button(t('展开回输入框', 'Expand into input'), () => {
      if (expand(current)) { dialog.close(); return; }
      status.textContent = t('输入框里找不到这段粘贴，请复制全文后手动粘贴。', 'This paste is no longer in the input; copy all and paste it manually.');
      status.style.color = 'var(--error,#dc2626)';
    }));
    footer.append(button(save ? t('取消', 'Cancel') : t('关闭', 'Close'), () => dialog.close()));
    if (save) addAction(save, true);
    dialog.append(head, input, status, footer);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog); dialog.showModal();
    input.focus?.();
    input.setSelectionRange?.(0, 0);
    input.scrollTop = 0;
  }

  function reinsertText(editable, text, editor) {
    try { editor?.focus?.(); editable?.focus?.(); } catch {}
    try { return typeof document.execCommand === 'function' && document.execCommand('insertText', false, text); } catch { return false; }
  }

  // The composer remounts (and restores its draft) on conversation switches, so the chip may live in a newer editor than entry.editor.
  function replaceChip(entry, id, text, liveEditor) {
    for (const editor of new Set([liveEditor, entry.editor])) {
      if (typeof editor?.update !== 'function') continue;
      let replaced = false;
      try {
        editor.update(() => {
          const state = editor._pendingEditorState;
          const node = [...(state?._nodeMap?.values() || [])].find(n => nodeId({ data: n.getData?.() }) === id);
          if (!node) return;
          const index = node.getIndexWithinParent();
          node.getParent().select(index, index + 1).insertRawText(text);
          replaced = true;
        }, { discrete: true });
      } catch {}
      if (replaced) { entry.editor = editor; return true; }
    }
    return false;
  }

  function pasteButton(entry, React, open) {
    const h = React.createElement;
    const text = label(entry);
    const title = chipTitle(entry);
    const Tooltip = typeof Sy === 'function' || typeof Sy === 'object' ? Sy : null;
    const tipId = Tooltip && React.useId ? `agy-paste-${React.useId()}` : undefined;
    const preview = previewOf(entry.text);
    const button = h('button', {
      type: 'button', contentEditable: false, 'data-testid': 'agy-pasted-text-chip',
      className: 'inline-flex max-w-full items-center rounded border border-border bg-muted px-1.5 text-sm leading-5 align-baseline cursor-pointer hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
      'data-tooltip-id': tipId, title: tipId ? undefined : preview,
      onMouseDown: event => { if (event.button === 0) { event.preventDefault(); event.stopPropagation(); } },
      onClick: event => { event.preventDefault(); event.stopPropagation(); open(event.currentTarget); }
    }, text);
    return tipId ? h(React.Fragment, null, button, h(Tooltip, { id: tipId, place: 'top' }, h('div', { style: { maxWidth: 'min(560px, 80vw)', textAlign: 'left' } },
      h('div', { className: 'mb-1 font-medium' }, title),
      h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, preview + (preview.length < entry.text.length ? '\n…' : ''))))) : button;
  }

  const chipTitle = entry => entry.kind === 'doc' ? label(entry) : t(`粘贴的文本 #${entry.number}`, `Pasted text #${entry.number}`);

  function renderMention(dc, React) {
    if (dc.providerLabel === SENT_PROVIDER) {
      const match = /^\[Pasted text #(\d+)(?: \+(\d+) lines)?\]$/.exec(dc.itemLabel);
      if (!match) return null;
      const entry = { number: Number(match[1]), lines: Number(match[2] || 1), text: dc.itemValue };
      return React.createElement(PasteChip, { entry, React, sentRef: dc.itemLabel });
    }
    const id = idOf(dc);
    if (!id) return null;
    const entry = pool.get(id);
    if (!entry) return React.createElement('span', null, t('粘贴文本已失效，请重新粘贴', 'Pasted text expired; paste it again'));
    const props = { entry, React, id };
    return React.useState || React.useId ? React.createElement(PasteChip, props) : PasteChip(props);
  }

  function PasteChip({ entry, React, id, sentRef }) {
    const refresh = React.useState?.(0)[1];
    return pasteButton(entry, React, target => {
      const adapter = globalThis.__agyNativeAdapter;
      if (sentRef) {
        const step = target?.closest?.('[data-testid="user-input-step"]');
        const handler = step && adapter?.providers?.(step)?.find(p => p.value?.stepHandler)?.value.stepHandler;
        const canEdit = messageEdit && handler?.revertToIndex && !handler.isViewOnlyMode?.();
        recover(entry.text, chipTitle(entry), null, null, canEdit ? {
          label: t('保存到编辑草稿', 'Save to message draft'),
          hint: t('修改后可回到消息草稿，确认后再发送。', 'Apply your changes to the draft, then send when ready.'),
          onClick: async text => Boolean(await adapter.beginEdit(step, { pastedText: { ref: sentRef, text } }))
        } : null);
        return;
      }
      const liveEditor = adapter?.findComposer?.(target)?.editor;
      const fallbackNative = entry.kind === 'doc' && entry.originalFile && typeof entry.nativeAttach === 'function'
        ? {
            label: t('改用原文件上传', 'Attach original file'),
            onClick: async () => {
              const raw = entry.originalFile;
              const attach = entry.nativeAttach;
              if (replaceChip(entry, id, '', liveEditor)) pool.delete(id);
              try { await attach(raw); return true; } catch { return false; }
            }
          }
        : null;
      recover(entry.text, chipTitle(entry), value => replaceChip(entry, id, value, liveEditor), fallbackNative, {
        label: t('保存', 'Save'),
        onClick(value) {
          entry.text = value;
          entry.lines = countLines(value);
          refresh?.(n => n + 1);
          return true;
        }
      });
    });
  }

  function makeEntry(text, editor, box, extra = null) {
    const number = (numbers.get(editor) || 0) + 1;
    numbers.set(editor, number);
    const id = crypto.randomUUID();
    const entry = {
      text,
      lines: countLines(text),
      number,
      editor,
      box,
      ...(extra && typeof extra === 'object' ? extra : {})
    };
    pool.set(id, entry);
    return { id, entry };
  }

  function protectMentions(editor, ids) {
    editor.update(() => {
      for (const node of editor._pendingEditorState?._nodeMap?.values() || []) {
        const data = node.getData?.();
        if (data && ids.has(nodeId({ data })) && data.resolving !== 'true') node.setData({ ...data, resolving: 'true' });
      }
    }, { discrete: true, tag: 'history-merge' });
  }

  function insertVerified(editor, ids, insert) {
    const before = editor.getEditorState();
    try {
      insert();
      // The native guard downgrades mentions created with the resolving flag already on.
      protectMentions(editor, ids);
      const found = new Set();
      walk(editor.getEditorState().toJSON().root.children, node => { const id = nodeId(node); if (id) found.add(id); });
      if ([...ids].every(id => found.has(id))) return true;
    } catch {}
    if (editor.getEditorState() !== before) editor.setEditorState(before);
    for (const id of ids) pool.delete(id);
    return false;
  }

  function pasteCopied(clip, editable, editor, box) {
    const raw = clip.getData(LEXICAL);
    if (!raw?.includes(PROVIDER)) return false;
    let data;
    try { data = JSON.parse(raw); } catch { return false; }
    if (!Array.isArray(data.nodes)) return false;
    const own = [];
    walk(data.nodes, node => { const id = nodeId(node); if (id) own.push({ node, entry: pool.get(id) }); });
    if (!own.length || own.some(({ entry }) => !entry)) return false;
    const ids = new Set();
    for (const { node, entry } of own) {
      const extra = entry.kind === 'doc'
        ? { kind: 'doc', delivery: entry.delivery, fileName: entry.fileName, summary: entry.summary, docDir: entry.docDir, originalFile: entry.originalFile, nativeAttach: entry.nativeAttach }
        : null;
      const { id, entry: copy } = makeEntry(entry.text, editor, box, extra);
      ids.add(id);
      node.data = { ...node.data, data: JSON.stringify({ dynamicContext: { providerLabel: PROVIDER, itemValue: id, itemLabel: label(copy) } }) };
      delete node.data.resolving;
    }
    return insertVerified(editor, ids, () => {
      const clipboardData = new DataTransfer();
      clipboardData.setData(LEXICAL, JSON.stringify(data));
      editable.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
  }

  function onKeyDown(event) {
    if (event.key?.toLowerCase() === 'v' && event.shiftKey && (event.metaKey || event.ctrlKey) && !event.altKey) verbatim = Date.now();
  }

  function onPaste(event) {
    if (disposed || mode === 'off' || event.defaultPrevented || event.isTrusted === false) return;
    const force = Date.now() - verbatim < 500 || (event.shiftKey && (event.metaKey || event.ctrlKey));
    verbatim = 0;
    if (force) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (typeof el?.closest !== 'function' || el.closest(EXCLUDED)) return;
    const editable = el.closest('[contenteditable="true"]');
    if (!editable?.closest(ROOT)) return;
    const clip = event.clipboardData;
    if (!clip?.getData || clip.files?.length || [...(clip.items || [])].some(item => item.kind === 'file')) return;
    const text = clip.getData('text/plain');
    const adapter = globalThis.__agyNativeAdapter;
    const { editor, box } = adapter?.findComposer?.(editable, { exact: true }) || {};
    const consume = () => { event.preventDefault(); event.stopPropagation(); };
    if (mode === 'attachment') {
      if (!text || (text.length < threshold && countLines(text) <= 20)) return;
      const encoded = text.length > PASTE_INLINE_ATTACH_MAX_BYTES / 4 ? new TextEncoder().encode(text) : null;
      const byteLen = encoded ? encoded.byteLength : text.length;
      if (byteLen > PASTE_INLINE_ATTACH_MAX_BYTES) {
        if (byteLen > PASTE_FILE_REF_MAX_BYTES || isSsh() || typeof hostRequest !== 'function' || typeof adapter?.attachFileToComposer !== 'function') return;
        consume();
        void attachOversizedPaste(encoded || new TextEncoder().encode(text), text, editable, adapter);
        return;
      }
      const before = mediaList(box);
      const file = before.length < 5 && attachmentFile(text, new Set(before.map(m => mediaName(m).toLowerCase())), box);
      if (!file) return;
      consume();
      void (async () => {
        try {
          await box.attachFiles([file]);
          if (mediaList(box).some(m => mediaName(m) === file.name)) return;
        } catch {}
        if (!reinsertText(editable, text, editor)) recover(text, t('附件未添加，原文仍可复制', 'Attachment was not added; copy the original here'));
      })();
      return;
    }
    const { Gy, names, commonSchemas, Wb } = native();
    const pill = names?.contextScopePill;
    if (!editor?.update || !editor.setEditorState || typeof Gy !== 'function' || !pill || typeof globalThis[pill] !== 'function' || !adapter.ensureRequestHook(editable)) return;
    if (pasteCopied(clip, editable, editor, box)) { consume(); return; }
    if (!text || (text.length < threshold && countLines(text) <= 20)) return;
    const { id, entry } = makeEntry(text, editor, box);
    const value = { providerLabel: PROVIDER, itemValue: id, itemLabel: label(entry) };
    const scope = { scopeItem: { case: 'dynamicContext', value: { ...value, uri: '', description: '' } } };
    const item = typeof Wb === 'function' && commonSchemas?.ContextScopeItemSchema ? Wb(commonSchemas.ContextScopeItemSchema, scope) : scope;
    if (insertVerified(editor, new Set([id]), () => Gy(editor, item))) consume();
  }

  function textChunk(value) {
    const { Wb, commonSchemas, I } = native();
    const schema = commonSchemas?.TextOrScopeItemSchema || I?.TextOrScopeItemSchema;
    const chunk = { chunk: { case: 'text', value } };
    return typeof Wb === 'function' && schema ? Wb(schema, chunk) : chunk;
  }

  function pasteScope(providerLabel, itemValue, itemLabel) {
    const { Wb, commonSchemas } = native();
    const value = { scopeItem: { case: 'dynamicContext', value: { providerLabel, itemValue, itemLabel, uri: '' } } };
    return { chunk: { case: 'item', value: commonSchemas?.ContextScopeItemSchema && typeof Wb === 'function' ? Wb(commonSchemas.ContextScopeItemSchema, value) : value } };
  }

  // shortcut: recognize the existing numbered text appendices; leave ambiguous or file-backed content to the native renderer until the host can persist editable text chips.
  function mapSentPastes(items, makeChip) {
    if (!Array.isArray(items)) return items;
    let end = items.length;
    while (end > 0 && dcOf(items[end - 1]?.chunk?.value)?.providerLabel === '__agy_tail_ctx__') end--;
    let start = end;
    while (start > 0 && items[start - 1]?.chunk?.case === 'text') start--;
    const tail = items.slice(start, end).map(item => item.chunk.value).join('');
    if (!tail.includes(`${APPENDIX}[Pasted text #`)) return items;
    const headers = [...tail.matchAll(/\n\n---\n(\[Pasted text #\d+(?: \+(\d+) lines)?\])\n/g)];
    const first = headers[0];
    if (!first) return items;
    const head = [...items.slice(0, start), textChunk(tail.slice(0, first.index))];
    const refs = new Set(head.flatMap(item => item.chunk?.case === 'text'
      ? [...item.chunk.value.matchAll(PASTE_REF)].map(match => match[0]) : []));
    const contents = new Map();
    let i = 0;
    while (i < headers.length) {
      const header = headers[i];
      if (!refs.has(header[1]) || contents.has(header[1])) return items;
      const expected = Number(header[2] || 1);
      const from = header.index + header[0].length;
      let cursor = from, lines = 1;
      let j = i + 1;
      for (; j < headers.length; j++) {
        const next = headers[j];
        lines += countLines(tail.slice(cursor, next.index)) - 1;
        if (lines > expected) return items;
        if (lines === expected && refs.has(next[1])) break;
        cursor = next.index + (tail[next.index - 1] === '\r' ? 1 : 0);
      }
      const body = tail.slice(from, headers[j]?.index ?? tail.length);
      if (countLines(body) !== expected) return items;
      contents.set(header[1], body);
      i = j;
    }
    const chips = new Map();
    return [...head.flatMap(item => {
      if (item.chunk?.case !== 'text') return [item];
      const text = item.chunk.value;
      const pieces = [];
      let offset = 0;
      for (const match of text.matchAll(PASTE_REF)) {
        const ref = match[0];
        if (!contents.has(ref)) continue;
        if (match.index > offset) pieces.push(textChunk(text.slice(offset, match.index)));
        if (!chips.has(ref)) chips.set(ref, makeChip(ref, contents.get(ref)));
        pieces.push(chips.get(ref));
        offset = match.index + ref.length;
      }
      if (!offset) return [item];
      if (offset < text.length) pieces.push(textChunk(text.slice(offset)));
      return pieces;
    }), ...items.slice(end)];
  }

  function draftSentPastes(items, editor, box, paste) {
    let applied = false;
    const draft = mapSentPastes(items, (ref, text) => {
      const editing = paste?.ref === ref;
      if (editing) applied = true;
      const { id, entry } = makeEntry(editing ? paste.text : text, editor, box);
      return pasteScope(PROVIDER, id, label(entry));
    });
    if (paste && !applied) throw new Error(t('找不到要修改的粘贴文本，原消息未变动。', 'Could not find this pasted text. The original message is unchanged.'));
    return draft;
  }

  const stagingBoxes = new WeakSet();
  async function stageAttachment(entry, media, box) {
    if (media.length >= 5 || typeof box?.setMediaAttachments !== 'function') return null;
    const before = mediaList(box);
    if (before.length >= 5) return null;
    const taken = new Set([...before, ...media].map(m => mediaName(m).toLowerCase()));
    const file = attachmentFile(entry.text, taken, box);
    if (!file || stagingBoxes.has(box)) return null;
    stagingBoxes.add(box);
    try {
      await box.attachFiles([file]);
      const after = mediaList(box);
      const found = after.find(m => !before.includes(m) && mediaName(m) === file.name);
      if (!found) return null;
      box.setMediaAttachments(after.filter(m => m !== found));
      return found;
    } catch { return null; } finally { stagingBoxes.delete(box); }
  }

  function editorItems(editor) {
    let root;
    try { root = editor.getEditorState().toJSON().root; } catch { return null; }
    const fileScope = node => globalThis.__agyNativeAdapter?.fileMentionScope?.(node);
    let hasFile = false;
    const ids = new Set();
    walk(root.children, node => {
      const id = nodeId(node);
      if (id) ids.add(id);
      if (!hasFile && fileScope(node)) hasFile = true;
    });
    if (!ids.size && !hasFile) return null;
    const items = [];
    const append = node => {
      const id = nodeId(node);
      if (id) {
        if (!pool.has(id)) { recover([...ids].map(key => pool.get(key)?.text || '[original unavailable]').join('\n\n'), t('粘贴文本已失效，请勿发送', 'Pasted text expired; do not send')); throw new Error('Agy Max: pasted text is unavailable'); }
        const raw = JSON.parse(node.data.data);
        const value = raw.dynamicContext || dcOf(raw);
        const { Wb, commonSchemas } = native();
        const scope = { scopeItem: { case: 'dynamicContext', value } };
        const schema = commonSchemas?.ContextScopeItemSchema;
        items.push({ chunk: { case: 'item', value: typeof Wb === 'function' && schema ? Wb(schema, scope) : scope } });
      } else if (node.type === 'contextScopeItemMention' || node.type === 'beautifulMention') {
        let raw;
        try { raw = JSON.parse(node.data?.data || ''); } catch { return; }
        const scope = raw.scopeItem?.case ? raw : raw.dynamicContext ? { scopeItem: { case: 'dynamicContext', value: raw.dynamicContext } } : fileScope(node);
        if (scope) {
          const { Wb, commonSchemas } = native();
          const schema = commonSchemas?.ContextScopeItemSchema;
          items.push({ chunk: { case: 'item', value: typeof Wb === 'function' && schema ? Wb(schema, scope) : scope } });
        }
      } else if (node.type === 'linebreak') items.push(textChunk('\n'));
      else if (typeof node.text === 'string') items.push(textChunk(node.text));
      else if (Array.isArray(node.children)) node.children.forEach(append);
    };
    root.children.forEach((paragraph, i) => { if (i) items.push(textChunk('\n')); append(paragraph); });
    return items;
  }

  // Antigravity sends a mention flagged resolving as plain text of its itemValue, so a chip can arrive as its bare id.
  function splitChipIds(items) {
    if (!pool.size) return items;
    const re = new RegExp(`(${[...pool.keys()].join('|')})`);
    return items.flatMap(item => {
      const value = item?.chunk?.case === 'text' ? item.chunk.value : null;
      if (typeof value !== 'string' || !re.test(value)) return [item];
      return value.split(re).filter(Boolean).map(part => pool.has(part) ? { chipId: part } : textChunk(part));
    });
  }

  function prepareOutgoingPayload(payload, composer) {
    if (!Array.isArray(payload?.items)) return null;
    const parts = splitChipIds(payload.items);
    const ids = parts.map(item => item.chipId || (item?.chunk?.case === 'item' ? idOf(dcOf(item.chunk.value)) : null));
    const current = new Set(ids.filter(Boolean));
    const live = new Set(), seenEditors = new Set();
    const retain = root => walk(root?.children, node => { const id = nodeId(node); if (id) live.add(id); });
    for (const entry of pool.values()) {
      if (seenEditors.has(entry.editor)) continue;
      seenEditors.add(entry.editor);
      try { retain(entry.editor.getEditorState().toJSON().root); } catch {}
    }
    for (const { json, state } of globalThis.__agyNativeAdapter?.editDraftSnapshots?.() || []) {
      try { retain((json ? JSON.parse(json) : state?.toJSON?.())?.root); } catch {}
    }
    for (const id of pool.keys()) if (!current.has(id) && !live.has(id)) pool.delete(id);
    if (!ids.some(Boolean)) return null;
    const entries = new Map(ids.filter(Boolean).map(id => [id, pool.get(id)]));
    const draft = () => parts.map(({ chunk } = {}, i) => ids[i]
      ? (entries.get(ids[i])?.text ?? t('[原文已失效]', '[Original unavailable]'))
      : chunk?.case === 'text' ? chunk.value : chunk?.value?.scopeItem?.value?.itemLabel || '').join('');
    if ([...entries.values()].includes(undefined)) {
      recover(draft(), t('部分粘贴文本已失效，未发送，请重新粘贴', 'Some pasted text expired; message not sent. Paste it again.'));
      throw new Error('Agy Max: pasted text is unavailable');
    }
    return {
      async build(isCurrent = () => true) {
        const media = [...(payload.media || [])], refs = new Map(), appendix = [];
        for (const [id, entry] of entries) {
          if (!isCurrent()) return null;
          const ref = anchor(entry);
          const file = entry.kind !== 'doc' && (entry.text.length > 40000 || entry.lines > 1000)
            ? await stageAttachment(entry, media, composer || entry.box)
            : null;
          if (file) { media.push(file); refs.set(id, `${ref} (${mediaName(file)})`); }
          else {
            refs.set(id, ref);
            appendix.push(entry.kind === 'doc' ? `\n\n---\n${entry.text}` : `\n\n---\n${ref}\n${entry.text}`);
          }
        }
        const items = parts.map((item, i) => ids[i] ? textChunk(refs.get(ids[i])) : item);
        if (appendix.length) items.push(textChunk(appendix.join('')));
        return { ...payload, items, media };
      },
      recover() {
        recover(draft(), t('发送失败，原文仍可复制', 'Send failed; copy the original here'));
      },
      commit() { for (const id of entries.keys()) pool.delete(id); }
    };
  }

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const parts = [];
    for (let i = 0; i < u8.length; i += 0x8000) {
      parts.push(String.fromCharCode(...u8.subarray(i, i + 0x8000)));
    }
    return btoa(parts.join(''));
  }

  async function attachOversizedPaste(bytes, rawText, editable, adapter) {
    let uploadId = '', attached = false;
    try {
      const conversationId = adapter?.composerCascadeId?.(editable) || '';
      const started = await hostRequest('chatFlow.beginPasteText', { conversationId, totalSize: bytes.byteLength }, 15000);
      uploadId = started?.uploadId || '';
      if (!uploadId) throw new Error('upload-init-failed');
      for (let offset = 0; offset < bytes.byteLength; offset += DOC_UPLOAD_CHUNK) {
        if (disposed || mode === 'off') return;
        const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + DOC_UPLOAD_CHUNK));
        const chunk = await hostRequest('chatFlow.appendPasteTextChunk', { uploadId, offset, base64: bytesToBase64(slice) }, 20000);
        if (chunk?.ok !== true) throw new Error('chunk-failed');
      }
      const saved = await hostRequest('chatFlow.savePasteText', { uploadId }, 20000);
      if (saved?.ok === true && saved.uri) {
        const res = await adapter.attachFileToComposer({ mode: 'mention', kind: 'file', uri: saved.uri, name: saved.name }, editable, { exact: true });
        attached = Boolean(res?.ok);
      }
    } catch {} finally {
      if (uploadId) void hostRequest('chatFlow.releasePasteText', { uploadId, keep: attached }, 5000).catch(() => {});
    }
    if (!attached) {
      recover(rawText, t('超大粘贴文本未添加为本地文件，原文仍可复制', 'Oversized pasted text could not be attached; copy the original here'));
    }
  }

  function isCompactableDocument(file) {
    if (!docCompact || disposed || !file || typeof file !== 'object') return false;
    const size = Number(file.size) || 0;
    if (size <= 0 || size > DOC_MAX_BYTES) return false;
    const name = String(file.name || '').trim();
    const mime = String(file.type || '').toLowerCase();
    if (DOC_OFFICE_RE.test(name) || DOC_OFFICE_MIME.has(mime)) return true;
    if (/\.pdf$/i.test(name) || mime === 'application/pdf') return size >= DOC_PDF_MIN_BYTES;
    if (/\.(?:csv|tsv)$/i.test(name) || mime === 'text/csv' || mime === 'text/tab-separated-values') return size >= DOC_CSV_MIN_BYTES;
    return false;
  }

  function resolveLocalFilePath(file) {
    if (typeof file?.path === 'string' && file.path) return file.path;
    if (typeof globalThis.electronNative?.getPathForFile === 'function') {
      try {
        const p = globalThis.electronNative.getPathForFile(file);
        if (typeof p === 'string' && p) return p;
      } catch {}
    }
    return '';
  }

  async function ingestDocumentViaHost(file, conversationId) {
    const fileName = String(file.name || 'document');
    const mimeType = String(file.type || '');
    const remote = isSsh();
    const localPath = resolveLocalFilePath(file);
    if (localPath && /^(?:\/|[a-zA-Z]:[\\/])/.test(localPath)) {
      return hostRequest('docCompact.ingest', { conversationId, filePath: localPath, fileName, mimeType, isRemoteSsh: remote }, 45000);
    }
    if (file.size <= DOC_UPLOAD_CHUNK) {
      const base64 = bytesToBase64(await file.arrayBuffer());
      return hostRequest('docCompact.ingest', { conversationId, base64, fileName, mimeType, isRemoteSsh: remote }, 45000);
    }
    const began = await hostRequest('docCompact.beginUpload', { fileName, mimeType, totalSize: file.size }, 15000);
    const uploadId = began?.uploadId;
    if (!uploadId) throw new Error('无法初始化文档上传');
    try {
      for (let offset = 0; offset < file.size; offset += DOC_UPLOAD_CHUNK) {
        const slice = file.slice(offset, Math.min(file.size, offset + DOC_UPLOAD_CHUNK));
        const base64 = bytesToBase64(await slice.arrayBuffer());
        await hostRequest('docCompact.appendChunk', { uploadId, offset, base64 }, 20000);
      }
      return await hostRequest('docCompact.ingest', { conversationId, uploadId, fileName, mimeType, isRemoteSsh: remote }, 60000);
    } catch (error) {
      void hostRequest('docCompact.abortUpload', { uploadId }, 5000).catch(() => {});
      throw error;
    }
  }

  async function compactDocumentFile(file, { nativeAttach = null, supportedMimeTypes = null } = {}) {
    if (!isCompactableDocument(file) || typeof hostRequest !== 'function') return { handled: false };
    const adapter = globalThis.__agyNativeAdapter;
    const targetEl = lastDropTarget?.isConnected ? lastDropTarget : null;
    const { editor, box } = adapter?.findComposer?.(targetEl) || adapter?.findComposer?.() || {};
    const { Gy, names, commonSchemas, Wb } = native();
    const pill = names?.contextScopePill;
    const editorEl = editor?.getRootElement?.() || editor?._rootElement || targetEl;
    if (!editor?.update || !editor.setEditorState || typeof Gy !== 'function' || !pill || typeof globalThis[pill] !== 'function' || !adapter?.ensureRequestHook?.(editorEl)) {
      return { handled: false };
    }
    const conversationId = adapter?.composerCascadeId?.(editorEl) || '';
    let res;
    try {
      res = await ingestDocumentViaHost(file, conversationId);
    } catch {
      return { handled: false };
    }
    if (!res?.ok) {
      if (res?.error && typeof hostNotify === 'function') {
        hostNotify({ title: t('文档解析提示', 'Document compaction notice'), message: res.error, tag: 'agy-doc-compact' });
      }
      return { handled: false };
    }
    if (res.delivery === 'fallback_native' || !res.text) return { handled: false };
    if (disposed || !docCompact) return { handled: false };
    const canAttachNative = typeof nativeAttach === 'function'
      && (supportedMimeTypes == null || !file.type || supportedMimeTypes.get?.(file.type) === true);
    const { id, entry } = makeEntry(res.text, editor, box, {
      kind: 'doc',
      delivery: res.delivery,
      fileName: res.fileName || file.name || 'document',
      summary: res.summary || '',
      docDir: res.docDir || '',
      originalFile: canAttachNative ? file : null,
      nativeAttach: canAttachNative ? nativeAttach : null
    });
    const value = { providerLabel: PROVIDER, itemValue: id, itemLabel: label(entry) };
    const scope = { scopeItem: { case: 'dynamicContext', value: { ...value, uri: '', description: '' } } };
    const item = typeof Wb === 'function' && commonSchemas?.ContextScopeItemSchema ? Wb(commonSchemas.ContextScopeItemSchema, scope) : scope;
    if (insertVerified(editor, new Set([id]), () => Gy(editor, item))) return { handled: true, delivery: res.delivery };
    return { handled: false };
  }

  function onDropCapture(event) {
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (typeof el?.closest === 'function' && el.closest(ROOT)) lastDropTarget = el;
  }

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('paste', onPaste, true);
  document.addEventListener('drop', onDropCapture, true);
  globalThis.__agyLongPaste = {
    setOptions(opts = {}) {
      mode = ['chip', 'attachment', 'off'].includes(opts.mode) ? opts.mode : opts.enabled === true ? 'attachment' : 'off';
      threshold = [500, 1000, 2000, 4000].includes(opts.threshold) ? opts.threshold : 1000;
      language = opts.language || 'zh-CN';
      if (Object.hasOwn(opts, 'docCompact')) docCompact = opts.docCompact === true;
      if (Object.hasOwn(opts, 'active')) active = opts.active === true;
      if (Object.hasOwn(opts, 'messageEdit')) messageEdit = opts.messageEdit === true;
      if (typeof opts.request === 'function') hostRequest = opts.request;
      if (typeof opts.notify === 'function') hostNotify = opts.notify;
    },
    get hasDrafts() { return pool.size !== 0; },
    provider: PROVIDER,
    sentProvider: SENT_PROVIDER,
    renderMessageItems(items) { return active ? mapSentPastes(items, (ref, text) => pasteScope(SENT_PROVIDER, text, ref)) : items; },
    draftSentPastes,
    renderMention,
    prepareOutgoingPayload,
    editorItems,
    isCompactableDocument,
    compactDocumentFile,
    originalForNode(node) { return pool.get(nodeId(node))?.text; },
    recoverSendFailure(text) { recover(text, t('发送失败，原文仍可复制', 'Send failed; copy the original here')); },
    dispose() {
      disposed = true;
      lastDropTarget = null;
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('drop', onDropCapture, true);
    }
  };
})();
