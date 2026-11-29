// Auto-attach long plain-text pastes as native pasted-N.txt attachments.
// Ported from agy-powertools v2.17.3 #135 (MIT), re-wired to agy-max's native adapter.
(() => {
  globalThis.__agyLongPaste?.dispose?.();
  const MAX_BYTES = 1048576;
  const MAX_ATTACHMENTS = 5;
  const THRESHOLDS = [1000, 2000, 4000, 8000];
  const EXCLUDED = '[data-agy-powertools-root],[data-agy-management-page],[data-testid="agy-powertools-page"],.xterm,.monaco-editor,.monaco-diff-editor,input,textarea';
  const ROOT = '.surface-composer-card,[data-testid="agent-input-box"],[aria-label="Message input"],[data-agy-original-aria-label="Message input"],[data-testid="agy-inline-edit-host"]';
  const state = { enabled: false, threshold: 2000 };
  let disposed = false;

  const isSshRestricted = () => Boolean(globalThis.sshRemote?.kind === 'ssh' || /\(SSH:\s*[^)]+\)/i.test(document.title || ''));
  // shortcut: without TextEncoder the size is unknown, so we skip attaching (native paste) instead of guessing.
  const byteLength = text => (typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : Infinity);
  const plainTextAllowed = map => {
    if (!map || typeof map !== 'object') return true;
    if (typeof map.get === 'function') return map.get('text/plain') !== false;
    return map['text/plain'] !== false;
  };

  // Re-insert the text the paste handler swallowed, so a failed attach never loses it.
  function reinsertText(editable, text, lexicalEditor) {
    try { lexicalEditor?.focus?.(); } catch {}
    try { editable?.focus?.(); } catch {}
    let inserted = false;
    if (typeof document.execCommand === 'function') {
      try { inserted = Boolean(document.execCommand('insertText', false, text)); } catch { inserted = false; }
    }
    if (!inserted && typeof editable?.dispatchEvent === 'function') {
      const InputEventCtor = globalThis.InputEvent;
      const evt = typeof InputEventCtor === 'function'
        ? new InputEventCtor('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true })
        : { type: 'beforeinput', inputType: 'insertText', data: text, bubbles: true, cancelable: true };
      try { editable.dispatchEvent(evt); } catch {}
    }
  }

  function onPaste(event) {
    if (disposed || !state.enabled || !event || event.defaultPrevented) return;
    const raw = event.target;
    const targetEl = raw && raw.nodeType === 3 ? raw.parentElement : raw;
    if (!targetEl || typeof targetEl.closest !== 'function' || targetEl.closest(EXCLUDED)) return;
    const editable = targetEl.closest('[contenteditable="true"]');
    if (!editable || !editable.closest(ROOT)) return;
    const clip = event.clipboardData;
    if (!clip) return;
    if (clip.files && clip.files.length > 0) return;
    if (clip.items && Array.from(clip.items).some(item => item?.kind === 'file')) return;
    const text = typeof clip.getData === 'function' ? String(clip.getData('text/plain') || '') : '';
    if (!text || text.length < state.threshold) return;
    if (byteLength(text) > MAX_BYTES || isSshRestricted() || typeof File !== 'function') return;
    const target = globalThis.__agyNativeAdapter?.findComposer?.(editable) || null;
    const box = target?.box || null;
    if (!box || typeof box.attachFiles !== 'function') return;
    if (!plainTextAllowed(box.supportedMimeTypes)) return;
    const existingRaw = typeof box.getMediaAttachments === 'function' ? box.getMediaAttachments() : [];
    const existing = Array.isArray(existingRaw) ? existingRaw : [];
    if (existing.length >= MAX_ATTACHMENTS) return;
    const taken = new Set(existing.map(m => String(m?.description || m?.name || m?.fileName || '').trim().toLowerCase()).filter(Boolean));
    let seq = 1;
    while (taken.has(`pasted-${seq}.txt`)) seq++;
    const file = new File([text], `pasted-${seq}.txt`, { type: 'text/plain' });
    // Not stopImmediatePropagation: native-beta-ai.js listens on the same node and must still dismiss ghost text.
    event.preventDefault();
    event.stopPropagation();
    const fallback = () => reinsertText(editable, text, target?.editor);
    try {
      Promise.resolve(box.attachFiles([file])).catch(fallback);
    } catch {
      fallback();
    }
  }

  document.addEventListener('paste', onPaste, { capture: true });

  globalThis.__agyLongPaste = {
    setOptions(opts = {}) {
      state.enabled = opts.enabled === true;
      const threshold = Number(opts.threshold);
      state.threshold = THRESHOLDS.includes(threshold) ? threshold : 2000;
    },
    get enabled() { return state.enabled && !disposed; },
    dispose() {
      disposed = true;
      document.removeEventListener('paste', onPaste, { capture: true });
    }
  };
})();
