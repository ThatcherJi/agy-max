(() => {
  globalThis.__agyHdImagePaste?.dispose?.();
  const MAX_NATIVE_DIM = 1024;
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const CHUNK_BYTES = 960 * 1024;
  const IMAGE_TYPES = new Set(['image/png', 'image/webp', 'image/jpeg', 'image/jpg', 'image/gif', 'image/bmp']);
  const EXCLUDED = '[data-agy-powertools-root],[data-agy-management-page],[data-testid="agy-powertools-page"],.xterm,.monaco-editor,.monaco-diff-editor,input,textarea';
  const ROOT = '.surface-composer-card,[data-testid="agent-input-box"],[aria-label="Message input"],[data-agy-original-aria-label="Message input"],[data-testid="agy-inline-edit-host"]';
  let options = {};
  let disposed = false;

  const isSshRestricted = () => Boolean(globalThis.sshRemote?.kind === 'ssh' || /\(SSH:\s*[^)]+\)/i.test(document.title || ''));
  const eligible = file => file.size > 0 && file.size <= MAX_FILE_BYTES && IMAGE_TYPES.has(file.type.toLowerCase());

  const readImageDims = async file => {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file);
        const dims = { width: bmp?.width || 0, height: bmp?.height || 0 };
        try { bmp?.close?.(); } catch {}
        if (dims.width > 0 && dims.height > 0) return dims;
      } catch {}
    }
    if (typeof Image === 'function' && typeof globalThis.URL?.createObjectURL === 'function') {
      return new Promise(resolve => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        const done = dims => {
          try { URL.revokeObjectURL?.(url); } catch {}
          resolve(dims);
        };
        img.onload = () => done({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
        img.onerror = () => done({ width: 0, height: 0 });
        img.src = url;
      });
    }
    return { width: 0, height: 0 };
  };

  async function chunkBase64(file, offset) {
    const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
    const parts = [];
    for (let index = 0; index < bytes.length; index += 0x8000) {
      parts.push(String.fromCharCode(...bytes.subarray(index, index + 0x8000)));
    }
    return btoa(parts.join(''));
  }

  function announce(zh, en, message, tag) {
    try { options.notify?.({ title: options.uiText?.(zh, en) || zh, message, tag }); } catch {}
  }

  async function attachOriginal(file, { adapter, editable, conversationId, stillCurrent }) {
    if (!eligible(file) || !options.enabled || disposed || !stillCurrent()) return false;
    const request = options.request;
    let uploadId, attached = false;
    try {
      const { width, height } = await readImageDims(file);
      if (Math.max(width, height) <= MAX_NATIVE_DIM || !options.enabled || disposed || !stillCurrent()) return false;
      const started = await request('chatFlow.beginHdImage', {
        conversationId, width, height, mimeType: file.type.toLowerCase(), totalSize: file.size
      }, 15000);
      uploadId = started?.uploadId;
      if (!uploadId) return false;
      for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
        const base64 = await chunkBase64(file, offset);
        if (!options.enabled || disposed || !stillCurrent()) return false;
        const chunk = await request('chatFlow.appendHdImageChunk', { uploadId, offset, base64 }, 15000);
        if (chunk?.ok !== true || chunk.received !== Math.min(offset + CHUNK_BYTES, file.size)) return false;
      }
      if (!options.enabled || disposed || !stillCurrent()) return false;
      const saved = await request('chatFlow.saveHdImage', { uploadId }, 15000);
      if (saved?.ok !== true || !saved.uri || !options.enabled || disposed || !stillCurrent()) return false;
      const result = await adapter.attachFileToComposer({ mode: 'mention', kind: 'file', uri: saved.uri, name: saved.name }, editable, { exact: true });
      attached = result?.ok === true && result.mode === 'mention';
      if (attached) announce('已按原画质无损粘贴', 'Pasted lossless HD image', `${width}x${height} - ${saved.name}`, 'agy-hd-paste-ok');
    } catch {} finally {
      if (uploadId) void request('chatFlow.releaseHdImage', { uploadId, keep: attached }, 5000).catch(() => {});
    }
    return attached;
  }

  function onPaste(event) {
    if (disposed || !options.enabled || event.defaultPrevented || event.isTrusted === false || isSshRestricted()) return;
    if (typeof options.request !== 'function') return;
    const raw = event.target;
    const targetEl = raw && raw.nodeType === 3 ? raw.parentElement : raw;
    if (!targetEl || typeof targetEl.closest !== 'function' || targetEl.closest(EXCLUDED)) return;
    const editable = targetEl.closest('[contenteditable="true"]');
    if (!editable || !editable.closest(ROOT)) return;
    const clip = event.clipboardData;
    if (!clip?.items?.length || clip.getData?.('text/plain') || Array.from(clip.types || []).some(type => type.startsWith('text/') || type === 'application/x-lexical-editor')) return;
    const items = Array.from(clip.items);
    if (items.some(item => item.kind !== 'file' || !item.type.toLowerCase().startsWith('image/'))) return;
    const files = items.map(item => item.getAsFile());
    if (files.some(file => !file) || !files.some(eligible)) return;

    const adapter = globalThis.__agyNativeAdapter || null;
    const { box, editor } = adapter?.findComposer?.(editable, { exact: true }) || {};
    if (typeof box?.attachFiles !== 'function' || typeof adapter?.attachFileToComposer !== 'function') return;
    const conversationId = adapter.composerCascadeId(editable);
    const stillCurrent = () => {
      if (editable.isConnected === false || adapter.active === false) return false;
      const target = adapter.findComposer(editable, { exact: true });
      return target?.box === box && target?.editor === editor && adapter.composerCascadeId(editable) === conversationId;
    };
    event.preventDefault();
    event.stopPropagation();

    return (async () => {
      for (const file of files) {
        if (await attachOriginal(file, { adapter, editable, conversationId, stillCurrent })) continue;
        try {
          if (stillCurrent()) {
            const before = box.getMediaAttachments?.()?.length;
            const result = await box.attachFiles([file]);
            const after = box.getMediaAttachments?.()?.length;
            if (result !== false && result?.ok !== false && (before == null || after > before)) continue;
          }
        } catch {}
        announce('图片未能添加，请重新粘贴', 'Image could not be attached. Paste it again.', file.name, 'agy-hd-paste-failed');
      }
    })();
  }

  document.addEventListener('paste', onPaste, { capture: true });

  globalThis.__agyHdImagePaste = {
    setOptions(opts = {}) { options = opts; },
    get enabled() { return options.enabled === true && !disposed; },
    dispose() {
      disposed = true;
      document.removeEventListener('paste', onPaste, { capture: true });
    }
  };
})();
