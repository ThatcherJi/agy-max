// Native long-paste chips and attachments. Attachment mode originated in agy-powertools #135 (MIT).
(() => {
  globalThis.__agyLongPaste?.dispose?.();
  const PROVIDER = '__agy_inline_paste__';
  const LEXICAL = 'application/x-lexical-editor';
  const EXCLUDED = '[data-agy-powertools-root],[data-agy-management-page],[data-testid="agy-powertools-page"],.xterm,.monaco-editor,.monaco-diff-editor,input,textarea';
  const ROOT = '.surface-composer-card,[data-testid="agent-input-box"],[aria-label="Message input"],[data-agy-original-aria-label="Message input"],[data-testid="agy-inline-edit-host"]';
  // shortcut: retain deleted-chip text until the next send for clipboard repaste; add clipboard-aware eviction if long-session memory proves costly.
  const { pool, numbers } = globalThis.__agyLongPasteDrafts ||= { pool: new Map(), numbers: new WeakMap() };
  let mode = 'off', threshold = 1000, language = 'zh-CN', disposed = false, verbatim = 0;
  const t = (zh, en) => language === 'en' ? en : zh;
  const isSsh = () => globalThis.sshRemote?.kind === 'ssh' || /\(SSH:\s*[^)]+\)/i.test(document.title || '');
  const mediaName = media => String(media?.description || media?.name || media?.fileName || '').trim();
  const countLines = text => 1 + (text.match(/\r\n|[\r\n]/g)?.length || 0);
  const anchor = entry => `[Pasted text #${entry.number}${entry.lines > 1 ? ` +${entry.lines} lines` : ''}]`;
  const label = entry => t(`≡ 粘贴的文本 #${entry.number}${entry.lines > 1 ? ` +${entry.lines} 行` : ''}`, `≡ ${anchor(entry).slice(1, -1)}`);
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

  function recover(text, title, expand) {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', title);
    dialog.style.cssText = 'width:min(640px,90vw);padding:16px;border-radius:12px;background:var(--vscode-editorWidget-background,Canvas);color:var(--vscode-foreground,CanvasText)';
    const heading = document.createElement('p'); heading.textContent = title;
    const input = document.createElement('textarea'); input.readOnly = true; input.value = text;
    input.style.cssText = 'width:100%;height:45vh;white-space:pre;resize:vertical';
    const button = (text, click) => {
      const el = document.createElement('button'); el.textContent = text; el.onclick = click; return el;
    };
    dialog.append(heading, input, button(t('复制原文', 'Copy original'), async () => {
      input.select();
      try { await navigator.clipboard.writeText(text); } catch { document.execCommand?.('copy'); }
    }));
    if (expand) dialog.append(button(t('展开回输入框', 'Expand into input'), () => {
      if (expand()) dialog.close();
      else heading.textContent = t('无法展开，请复制原文', 'Could not expand; copy the original instead');
    }));
    dialog.append(button(t('关闭', 'Close'), () => dialog.close()));
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog); dialog.showModal();
  }

  function reinsertText(editable, text, editor) {
    try { editor?.focus?.(); editable?.focus?.(); } catch {}
    try { return typeof document.execCommand === 'function' && document.execCommand('insertText', false, text); } catch { return false; }
  }

  function hasChip(editor, id) {
    try { let found = false; walk(editor.getEditorState().toJSON().root.children, node => { if (nodeId(node) === id) found = true; }); return found; } catch { return false; }
  }

  function expandChip(entry, id) {
    const editor = entry.editor;
    let inserted = false;
    try {
      editor.update(() => {
        const state = editor._pendingEditorState;
        const node = [...(state?._nodeMap?.values() || [])].find(n => nodeId({ data: n.getData?.() }) === id);
        if (!node) return;
        const index = node.getIndexWithinParent();
        const selection = node.getParent().select(index, index + 1);
        selection.insertRawText(entry.text);
        inserted = true;
      }, { discrete: true });
      return inserted;
    } catch { return false; }
  }

  function renderMention(dc, React) {
    const id = idOf(dc);
    if (!id) return null;
    const entry = pool.get(id);
    if (!entry) return React.createElement('span', null, t('粘贴文本已失效，请重新粘贴', 'Pasted text expired; paste it again'));
    return React.createElement('button', {
      type: 'button', contentEditable: false, className: 'inline-flex items-center rounded-full bg-muted px-2 text-xs align-baseline',
      title: entry.preview, onMouseDown: event => event.preventDefault(),
      onClick: event => { event.preventDefault(); event.stopPropagation(); recover(entry.text, label(entry), () => expandChip(entry, id)); }
    }, label(entry));
  }

  function makeEntry(text, editor, box) {
    const number = (numbers.get(editor) || 0) + 1;
    numbers.set(editor, number);
    const id = crypto.randomUUID();
    const lines = countLines(text);
    const previewEnd = /^(?:[^\r\n]*(?:\r\n|\r|\n)){8}/.exec(text)?.[0].length ?? text.length;
    const entry = { text, lines, number, editor, box, preview: text.slice(0, Math.min(previewEnd, 800)) };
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
      const { id, entry: copy } = makeEntry(entry.text, editor, box);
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
      if (!text || text.length > 1024 * 1024 || new TextEncoder().encode(text).length > 1024 * 1024 || (text.length < threshold && countLines(text) <= 20)) return;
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
    const ids = new Set(); walk(root.children, node => { const id = nodeId(node); if (id) ids.add(id); });
    if (!ids.size) return null;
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
        const scope = raw.scopeItem?.case ? raw : raw.dynamicContext ? { scopeItem: { case: 'dynamicContext', value: raw.dynamicContext } } : null;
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

  function prepareOutgoingPayload(payload, composer) {
    if (!Array.isArray(payload?.items)) return null;
    const ids = payload.items.map(item => item?.chunk?.case === 'item' ? idOf(dcOf(item.chunk.value)) : null);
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
    const draft = () => payload.items.map(({ chunk } = {}, i) => ids[i]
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
          const file = (entry.text.length > 40000 || entry.lines > 1000) ? await stageAttachment(entry, media, composer || entry.box) : null;
          if (file) { media.push(file); refs.set(id, `${ref} (${mediaName(file)})`); }
          else { refs.set(id, ref); appendix.push(`\n\n---\n${ref}\n${entry.text}`); }
        }
        const items = payload.items.map((item, i) => ids[i] ? textChunk(refs.get(ids[i])) : item);
        if (appendix.length) items.push(textChunk(appendix.join('')));
        return { ...payload, items, media };
      },
      recover() {
        recover(draft(), t('发送失败，原文仍可复制', 'Send failed; copy the original here'));
      },
      commit() { for (const id of entries.keys()) pool.delete(id); }
    };
  }

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('paste', onPaste, true);
  globalThis.__agyLongPaste = {
    setOptions(opts = {}) {
      mode = ['chip', 'attachment', 'off'].includes(opts.mode) ? opts.mode : opts.enabled === true ? 'attachment' : 'off';
      threshold = [500, 1000, 2000, 4000].includes(opts.threshold) ? opts.threshold : 1000;
      language = opts.language || 'zh-CN';
    },
    get hasDrafts() { return pool.size !== 0; },
    provider: PROVIDER,
    renderMention,
    prepareOutgoingPayload,
    editorItems,
    originalForNode(node) { return pool.get(nodeId(node))?.text; },
    recoverSendFailure(text) { recover(text, t('发送失败，原文仍可复制', 'Send failed; copy the original here')); },
    dispose() { disposed = true; document.removeEventListener('keydown', onKeyDown, true); document.removeEventListener('paste', onPaste, true); }
  };
})();
