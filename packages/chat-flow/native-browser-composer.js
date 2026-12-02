(() => {
  globalThis.__agyCreateBrowserComposer = function createBrowserComposer(env = {}) {
    const h = globalThis.React?.createElement;
    const doc = typeof document !== 'undefined' ? document : null;
    const win = typeof window !== 'undefined' ? window : null;

    const MAX_ATTACHMENTS = 8;
    const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
    const WINDOW_PREFS_KEY = 'agy.browserFloatingWindow.v1';
    const DEFAULT_WIN_PREFS = { mode: 'minimized', width: 420, height: 540, rightOffset: 18, bottomOffset: 18, dockLeft: null, dockBottom: null };
    const MIN_WIN_WIDTH = 320;
    const MIN_WIN_HEIGHT = 300;

    function clampNum(val, min, max) {
      const n = Number(val);
      if (!Number.isFinite(n)) return min;
      return Math.max(min, Math.min(max, n));
    }

    function loadWindowPrefs() {
      try {
        const raw = globalThis.localStorage?.getItem?.(WINDOW_PREFS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const mode = ['minimized', 'normal', 'maximized'].includes(parsed.mode) ? parsed.mode : 'minimized';
            const hasDockLeft = parsed.dockLeft !== null && parsed.dockLeft !== undefined && Number.isFinite(Number(parsed.dockLeft));
            const hasDockBottom = parsed.dockBottom !== null && parsed.dockBottom !== undefined && Number.isFinite(Number(parsed.dockBottom));
            return {
              mode,
              width: clampNum(parsed.width ?? DEFAULT_WIN_PREFS.width, MIN_WIN_WIDTH, 1600),
              height: clampNum(parsed.height ?? DEFAULT_WIN_PREFS.height, MIN_WIN_HEIGHT, 1400),
              rightOffset: clampNum(parsed.rightOffset ?? DEFAULT_WIN_PREFS.rightOffset, 8, 2400),
              bottomOffset: clampNum(parsed.bottomOffset ?? DEFAULT_WIN_PREFS.bottomOffset, 8, 1600),
              dockLeft: hasDockLeft ? Math.round(clampNum(parsed.dockLeft, 8, 3600)) : null,
              dockBottom: hasDockBottom ? Math.round(clampNum(parsed.dockBottom, 8, 2400)) : null
            };
          }
        }
      } catch {}
      return { ...DEFAULT_WIN_PREFS };
    }

    let windowPrefs = loadWindowPrefs();
    let windowMode = windowPrefs.mode;
    let lastExpandedMode = windowMode === 'maximized' ? 'maximized' : 'normal';
    let windowDragCleanup = null;
    let dragRafId = 0;
    let lastDragDownAt = 0;
    let suppressNextBackdropClickUntil = 0;
    let suppressNextPillClickUntil = 0;
    let dockDragging = false;
    let pinnedToBottom = true;
    let copiedCodeKey = '';
    let copiedCodeTimer = 0;

    function saveWindowPrefs() {
      windowPrefs = { ...windowPrefs, mode: windowMode };
      try {
        globalThis.localStorage?.setItem?.(WINDOW_PREFS_KEY, JSON.stringify(windowPrefs));
      } catch {}
    }

    let disposed = false;
    let enabled = false;
    let autoOpen = true;
    let panelOpen = false;
    let overlayLock = { portal: false, tabKey: '' };
    let wcvTabKey = '';
    let verifiedWcvTabKey = '';
    let unsubWcvCursor = null;
    let suppressHoleClickUntil = 0;
    const passthroughDiag = {
      lastHitTier: '',
      lastTabKey: '',
      lastPoint: null,
      lastMissReason: '',
      lastError: '',
      sentCount: 0
    };
    let styleEl = null;
    let triggerHostEl = null;
    let triggerRoot = null;
    let overlayHostEl = null;
    let overlayRoot = null;
    let bottomHostEl = null;
    let bottomRoot = null;
    let listenersInstalled = false;
    let unsubStore = null;
    let unsubWcvZOrder = null;
    let unsubWcvGuest = null;
    let nativeBarObserver = null;
    let rafSyncId = 0;
    let autoOpenTimer = 0;
    let flushTimer = 0;
    let feedPollTimer = 0;
    let feedFetchInFlight = false;
    let sending = false;
    let capturingPage = false;
    let sendError = '';
    let replyExpanded = false;
    let dragActive = false;
    let listening = false;
    let speechRec = null;
    let attSeq = 0;
    let queueSeq = 0;

    const draftsByCid = new Map();
    const attachmentsByCid = new Map();
    const queuedByCid = new Map();
    const awaitingTurnStartByCid = new Map();
    const seenSigByCid = new Map();
    const prevRunningByCid = new Map();
    const unreadCids = new Set();
    const dismissedTabSigs = new Set();
    const elevatedTabKeys = new Set();
    const hiddenNativeBars = new Set();
    const NATIVE_BAR_ATTR = 'data-agy-hidden-native-browser-bar';
    const ROOT_ACTIVE_ATTR = 'data-agy-browser-composer';
    const NATIVE_BAR_TEXT_RE = /ask anything|unread message|new message|未读消息|询问任何问题|问点什么|何でも質問/i;
    const liveSnapshotsByCid = new Map();
    const expandedTools = new Set();
    const expandedThinks = new Set();
    const uiListeners = new Set();

    let lastPanelState = {
      isOpen: false,
      isBrowser: false,
      isMaximized: false,
      cascadeId: '',
      scopeKey: '',
      tabId: '',
      tabKey: '',
      url: '',
      title: '',
      conversationTitle: '',
      modifiedSec: 0,
      waitingStepsCount: 0,
      notFullyIdle: false,
      latestReply: ''
    };

    const uiText = (zh, en) => (typeof env.uiText === 'function' ? env.uiText(zh, en) : zh);

    function emitUi() {
      for (const fn of uiListeners) {
        try { fn(); } catch {}
      }
    }

    function getWcvBrowser() {
      return env.wcvBrowser || win?.electronNative?.wcvBrowser || globalThis.electronNative?.wcvBrowser || null;
    }

    function revokePreviewUrl(url) {
      if (url && typeof url === 'string' && url.startsWith('blob:')) {
        try { globalThis.URL?.revokeObjectURL?.(url); } catch {}
      }
    }

    function revokeMediaList(list) {
      if (!Array.isArray(list)) return;
      for (const item of list) revokePreviewUrl(item?.previewUrl);
    }

    function getAttachments(cid) {
      return cid ? (attachmentsByCid.get(cid) || []) : [];
    }

    function addAttachments(cid, nextItems = []) {
      if (!cid || !nextItems.length) return;
      const current = [...getAttachments(cid)];
      let skippedLimit = false;
      for (const item of nextItems) {
        if (!item?.bytes?.length) {
          revokePreviewUrl(item?.previewUrl);
          continue;
        }
        if (current.length >= MAX_ATTACHMENTS) {
          revokePreviewUrl(item.previewUrl);
          skippedLimit = true;
          continue;
        }
        current.push({
          id: ++attSeq,
          name: String(item.name || `screenshot-${attSeq}.png`),
          mimeType: String(item.mimeType || 'image/png'),
          bytes: item.bytes,
          previewUrl: String(item.previewUrl || '')
        });
      }
      attachmentsByCid.set(cid, current);
      if (skippedLimit) {
        env.notify?.({
          title: uiText(`最多附加 ${MAX_ATTACHMENTS} 张截图`, `Up to ${MAX_ATTACHMENTS} images per message`),
          message: uiText('其余图片已跳过，可先发送当前消息再继续附加。', 'Extra images were skipped.'),
          tag: 'agy-bc-max-images'
        });
      }
      emitUi();
    }

    function removeAttachment(cid, attId) {
      const current = getAttachments(cid);
      const next = [];
      for (const item of current) {
        if (item.id === attId) revokePreviewUrl(item.previewUrl);
        else next.push(item);
      }
      attachmentsByCid.set(cid, next);
      emitUi();
    }

    function decodeBase64Bytes(b64) {
      const clean = String(b64 || '').replace(/\s+/g, '');
      if (!clean) return null;
      try {
        if (typeof atob === 'function') {
          const bin = atob(clean);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes;
        }
        if (typeof Buffer === 'function') {
          return new Uint8Array(Buffer.from(clean, 'base64'));
        }
      } catch {}
      return null;
    }

    function decodeDataUrlImage(dataUrl, fallbackName = 'webpage-screenshot.png') {
      const m = String(dataUrl || '').match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!m) return null;
      const mimeType = m[1].toLowerCase();
      const bytes = decodeBase64Bytes(m[2]);
      if (!bytes || !bytes.length) return null;
      return {
        name: fallbackName,
        mimeType,
        bytes,
        previewUrl: dataUrl
      };
    }

    function readFileAsBytes(file) {
      if (!file) return Promise.resolve(null);
      if (typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer().then(buf => new Uint8Array(buf)).catch(() => null);
      }
      if (typeof globalThis.FileReader === 'function') {
        return new Promise(resolve => {
          try {
            const reader = new globalThis.FileReader();
            reader.onload = () => {
              resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : null);
            };
            reader.onerror = () => resolve(null);
            reader.readAsArrayBuffer(file);
          } catch {
            resolve(null);
          }
        });
      }
      return Promise.resolve(null);
    }

    function makePreviewUrl(file, bytes, mimeType) {
      try {
        if (file && typeof globalThis.URL?.createObjectURL === 'function') {
          return globalThis.URL.createObjectURL(file);
        }
      } catch {}
      if (bytes?.length && typeof btoa === 'function' && bytes.length <= 2 * 1024 * 1024) {
        try {
          let bin = '';
          const step = 0x2000;
          for (let i = 0; i < bytes.length; i += step) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
          }
          return `data:${mimeType || 'image/png'};base64,${btoa(bin)}`;
        } catch {}
      }
      return '';
    }

    async function ingestImageFiles(cid, files) {
      if (!cid || !files?.length) return 0;
      const items = [];
      let oversized = false;
      for (const file of files) {
        if (!file) continue;
        const mime = String(file.type || '').toLowerCase();
        const isImg = mime.startsWith('image/') || /\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(String(file.name || ''));
        if (!isImg) continue;
        if (Number(file.size || 0) > MAX_IMAGE_BYTES) {
          oversized = true;
          continue;
        }
        const bytes = await readFileAsBytes(file);
        if (!bytes || !bytes.length) continue;
        const cleanMime = mime.startsWith('image/') ? mime : 'image/png';
        const previewUrl = makePreviewUrl(file, bytes, cleanMime);
        items.push({
          name: String(file.name || `screenshot-${Date.now()}.png`),
          mimeType: cleanMime,
          bytes,
          previewUrl
        });
      }
      if (oversized) {
        env.notify?.({
          title: uiText('图片过大', 'Image too large'),
          message: uiText('单张截图需小于 12 MB。', 'Each image must be under 12 MB.'),
          tag: 'agy-bc-image-oversized'
        });
      }
      if (items.length) addAttachments(cid, items);
      return items.length;
    }

    function collectClipboardImageFiles(clipboardData) {
      const files = [];
      if (!clipboardData) return files;
      const items = clipboardData.items ? [...clipboardData.items] : [];
      for (const it of items) {
        if (it?.kind === 'file' && String(it.type || '').toLowerCase().startsWith('image/')) {
          const f = it.getAsFile?.();
          if (f) files.push(f);
        }
      }
      if (!files.length && clipboardData.files) {
        for (const f of [...clipboardData.files]) {
          if (String(f?.type || '').toLowerCase().startsWith('image/')) files.push(f);
        }
      }
      return files;
    }

    function getQueue(cid) {
      return cid ? (queuedByCid.get(cid) || []) : [];
    }

    function enqueuePayload(cid, text, mediaList = []) {
      const cleanText = String(text || '').trim();
      const media = Array.isArray(mediaList) ? [...mediaList] : [];
      if (!cid || (!cleanText && !media.length)) return null;
      const entry = {
        id: ++queueSeq,
        text: cleanText,
        media,
        createdAt: Date.now()
      };
      const next = [...getQueue(cid), entry];
      queuedByCid.set(cid, next);
      emitUi();
      return entry;
    }

    function removeQueuedItem(cid, queueId) {
      const cur = getQueue(cid);
      const next = [];
      for (const item of cur) {
        if (item.id === queueId) revokeMediaList(item.media);
        else next.push(item);
      }
      queuedByCid.set(cid, next);
      emitUi();
    }

    function clearAutoOpenTimer() {
      if (autoOpenTimer) {
        clearTimeout(autoOpenTimer);
        autoOpenTimer = 0;
      }
    }

    function clearFlushTimer() {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = 0;
      }
    }

    function resolveSpeechLang() {
      const lang = String(env.options?.()?.language || 'zh-CN');
      if (lang === 'en') return 'en-US';
      if (lang === 'ja') return 'ja-JP';
      if (lang === 'zh-TW' || lang === 'yue') return 'zh-TW';
      return 'zh-CN';
    }

    function stopDictation() {
      listening = false;
      if (speechRec) {
        const rec = speechRec;
        speechRec = null;
        try { rec.onresult = null; rec.onerror = null; rec.onend = null; rec.stop?.(); } catch {}
      }
    }

    let dragModalLocked = false;
    let guestKeyFocus = false;
    let activeHolePress = null;
    let pendingHoleMove = null;
    let holeMoveRafId = 0;

    function clearHoleInteraction({ releasePress = false } = {}) {
      guestKeyFocus = false;
      if (holeMoveRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(holeMoveRafId);
        holeMoveRafId = 0;
      }
      pendingHoleMove = null;
      if (releasePress && activeHolePress) {
        const press = activeHolePress;
        activeHolePress = null;
        const wcv = getWcvBrowser();
        if (typeof wcv?.sendMouse === 'function' && press.tabKey) {
          try {
            void wcv.sendMouse(press.tabKey, {
              type: 'mouseReleased',
              x: press.lastX || 0,
              y: press.lastY || 0,
              button: press.button || 'left',
              buttons: 0,
              clickCount: press.clickCount || 1,
              modifiers: 0
            }, 'hub-css');
          } catch {}
        }
      } else {
        activeHolePress = null;
      }
    }

    function focusHubIfNeeded() {
      guestKeyFocus = false;
      const wcv = getWcvBrowser();
      if (wcv?.isThreeLayerStack !== true || !lastPanelState.tabKey) return;
      if (typeof doc?.hasFocus === 'function' && doc.hasFocus()) return;
      try { void wcv.focusHub?.(lastPanelState.tabKey); } catch {}
    }

    function collectTabKeyCandidates(primaryKey = '') {
      const out = [];
      const add = v => {
        const s = String(v || '').trim();
        if (s && !out.includes(s)) out.push(s);
      };
      add(verifiedWcvTabKey);
      add(wcvTabKey);
      add(primaryKey);
      add(overlayLock.tabKey);
      add(lastPanelState.tabKey);
      add(lastPanelState.tabId);
      if (lastPanelState.cascadeId && lastPanelState.tabId) {
        add(`cascadeId:${lastPanelState.cascadeId}::${lastPanelState.tabId}`);
        add(`${lastPanelState.cascadeId}::${lastPanelState.tabId}`);
      }
      try {
        const domKeyEl = doc?.querySelector?.('[data-wcv-tab-key],[data-tab-key]');
        add(domKeyEl?.getAttribute?.('data-wcv-tab-key'));
        add(domKeyEl?.getAttribute?.('data-tab-key'));
      } catch {}
      return out;
    }

    function probeVerifiedTabKey(primaryKey = '', skipKey = '') {
      const wcv = getWcvBrowser();
      if (!wcv || wcv.isThreeLayerStack === true || typeof wcv.setOverlayActive !== 'function') return;
      const candidates = collectTabKeyCandidates(primaryKey).filter(k => k && k !== skipKey);
      if (!candidates.length) return;
      void (async () => {
        for (const cand of candidates) {
          if (disposed || !panelOpen) return;
          if (verifiedWcvTabKey) return;
          try {
            const state = await wcv.setOverlayActive(cand, true);
            if (state && typeof state === 'object') {
              const confirmed = String(state.tabKey || cand).trim();
              if (confirmed) {
                verifiedWcvTabKey = confirmed;
                wcvTabKey = confirmed;
                overlayLock.tabKey = confirmed;
                return;
              }
            }
          } catch {}
        }
      })();
    }

    function applyWcvOverlay(active, tabKey = '', { forceModal = false, focus = false } = {}) {
      const wcv = getWcvBrowser();
      const targetTabKey = String(verifiedWcvTabKey || wcvTabKey || tabKey || overlayLock.tabKey || '').trim();
      const threeLayer = wcv?.isThreeLayerStack === true;
      if (active && threeLayer && !forceModal) {
        if (overlayLock.portal || overlayLock.tabKey) {
          const prevTabKey = overlayLock.tabKey || targetTabKey;
          overlayLock.portal = false;
          overlayLock.tabKey = '';
          if (prevTabKey) {
            try { void wcv?.setOverlayActive?.(prevTabKey, false); } catch {}
          }
          try { void wcv?.setPortalOverlayOpen?.(false); } catch {}
        }
        if (focus && targetTabKey) {
          try { void wcv?.focusHub?.(targetTabKey); } catch {}
        }
        return;
      }
      if (active) {
        const portalChanged = !overlayLock.portal;
        if (portalChanged) {
          try { void wcv?.setPortalOverlayOpen?.(true); } catch {}
          overlayLock.portal = true;
        }
        const tabChanged = Boolean(targetTabKey && overlayLock.tabKey !== targetTabKey);
        if (tabChanged) {
          if (overlayLock.tabKey) {
            try { void wcv?.setOverlayActive?.(overlayLock.tabKey, false); } catch {}
          }
          try {
            const res = wcv?.setOverlayActive?.(targetTabKey, true);
            if (res && typeof res.then === 'function') {
              void res.then(st => {
                if (st && typeof st === 'object') {
                  const confirmed = String(st.tabKey || targetTabKey).trim();
                  if (confirmed) {
                    verifiedWcvTabKey = confirmed;
                    wcvTabKey = confirmed;
                  }
                } else if (st === null && !verifiedWcvTabKey) {
                  probeVerifiedTabKey(tabKey, targetTabKey);
                }
              }).catch(() => {});
            }
          } catch {}
          overlayLock.tabKey = targetTabKey;
        } else if (!threeLayer && !targetTabKey && !verifiedWcvTabKey) {
          probeVerifiedTabKey(tabKey);
        }
        if ((portalChanged || tabChanged || focus) && targetTabKey) {
          try { void wcv?.focusHub?.(targetTabKey); } catch {}
        }
        return;
      }
      if (!overlayLock.portal && !overlayLock.tabKey) return;
      const prevTabKey = overlayLock.tabKey || verifiedWcvTabKey || wcvTabKey || targetTabKey;
      overlayLock.portal = false;
      overlayLock.tabKey = '';
      if (prevTabKey) {
        try { void wcv?.setOverlayActive?.(prevTabKey, false); } catch {}
      }
      try { void wcv?.setPortalOverlayOpen?.(false); } catch {}
    }

    function setDragModalLock(active) {
      const next = Boolean(active);
      if (dragModalLocked === next) return;
      dragModalLocked = next;
      if (next) clearHoleInteraction({ releasePress: true });
      const bd = doc?.querySelector?.('[data-testid="agy-browser-composer-backdrop"]');
      if (bd) {
        if (next) bd.setAttribute?.('data-dragging', 'true');
        else bd.removeAttribute?.('data-dragging');
      }
      const wcv = getWcvBrowser();
      if (wcv?.isThreeLayerStack === true) {
        if (next) applyWcvOverlay(true, lastPanelState.tabKey, { forceModal: true, focus: false });
        else applyWcvOverlay(false, lastPanelState.tabKey);
      }
    }

    function computeConversationStatus(cid, panel) {
      const exec = cid ? env.adapter?.executionState?.(cid) : null;
      const isRunning = Boolean(
        (exec && (exec.status === 2 || exec.status === 4 || exec.live?.inFlightStep))
        || panel?.notFullyIdle
      );
      const isWaiting = Boolean(exec?.live?.waiting || (panel?.waitingStepsCount || 0) > 0);
      const errorText = String(exec?.live?.errorText || exec?.live?.genError || '').trim();
      const toolName = String(exec?.live?.toolName || '').trim();
      const hasUnread = Boolean(cid && unreadCids.has(cid));
      return { exec, isRunning, isWaiting, errorText, toolName, hasUnread };
    }

    function updateUnreadTracking(cid, panel, statusInfo) {
      if (!cid) return;
      if (statusInfo.isRunning) {
        awaitingTurnStartByCid.delete(cid);
      }
      const sig = `${panel?.modifiedSec || 0}|${String(panel?.latestReply || '').slice(0, 160)}`;
      const wasRunning = prevRunningByCid.get(cid) === true;
      prevRunningByCid.set(cid, statusInfo.isRunning);
      if (panelOpen) {
        unreadCids.delete(cid);
        seenSigByCid.set(cid, sig);
        return;
      }
      if (!seenSigByCid.has(cid)) {
        seenSigByCid.set(cid, sig);
        return;
      }
      const prevSig = seenSigByCid.get(cid);
      const finishedRun = wasRunning && !statusInfo.isRunning;
      if (panel?.isBrowser && panel?.isOpen && (finishedRun || (sig !== prevSig && Boolean(panel?.latestReply)))) {
        unreadCids.add(cid);
      }
      seenSigByCid.set(cid, sig);
    }

    function readEffectivePanelState() {
      const fromAdapter = env.adapter?.browserPanelState?.() || null;
      const base = fromAdapter && typeof fromAdapter === 'object'
        ? { ...fromAdapter }
        : { isOpen: false, isBrowser: false, isMaximized: false, cascadeId: '', tabId: '', tabKey: '', url: '', title: '' };
      if (!base.cascadeId) {
        base.cascadeId = String(env.currentId?.() || '');
      }
      if (!base.tabKey && wcvTabKey) {
        base.tabKey = wcvTabKey;
      }
      const domAuxOpen = Boolean(doc?.querySelector?.('[data-side-panel-open="true"],[data-aux-pane-open="true"],[data-testid="toggle-aux-sidebar"][aria-expanded="true"]'));
      if (!base.isBrowser && wcvTabKey && domAuxOpen) {
        base.isOpen = true;
        base.isBrowser = true;
        base.tabKey = wcvTabKey;
      }
      return base;
    }

    function tabIdentityFor(panel, cid = '') {
      const targetCid = cid || panel?.cascadeId || String(env.currentId?.() || '');
      const key = String(panel?.tabKey || panel?.tabId || '').trim();
      return key ? `${targetCid}:${key}` : '';
    }

    function detectSplitBrowserPaneRect() {
      if (!doc || !win?.innerWidth || !win?.innerHeight) return null;
      const isSplitPaneRect = r => Boolean(
        r && r.width >= 260 && r.width <= win.innerWidth * 0.96 && r.height >= Math.max(200, win.innerHeight * 0.4)
      );
      const selectors = [
        '[data-testid="aux-pane"]',
        '[data-testid="side-panel"]',
        '[data-side-panel-open="true"]',
        '[data-aux-pane-open="true"]'
      ];
      for (const sel of selectors) {
        const el = doc.querySelector?.(sel);
        const rect = el?.getBoundingClientRect?.();
        if (isSplitPaneRect(rect)) return rect;
      }
      const anchors = [
        '[data-tab-id^="browser__"][aria-selected="true"]',
        '[data-testid="pane-titlebar-toolbar"]',
        '[data-testid="toggle-aux-sidebar"]'
      ];
      for (const sel of anchors) {
        let cur = doc.querySelector?.(sel)?.parentElement;
        while (cur && cur !== doc.body) {
          const r = cur.getBoundingClientRect?.();
          if (isSplitPaneRect(r)) return r;
          cur = cur.parentElement;
        }
      }
      return null;
    }

    function clearHiddenNativeBars() {
      try { doc?.documentElement?.removeAttribute?.(ROOT_ACTIVE_ATTR); } catch {}
      for (const el of hiddenNativeBars) {
        try { el?.removeAttribute?.(NATIVE_BAR_ATTR); } catch {}
      }
      hiddenNativeBars.clear();
      try {
        for (const el of doc?.querySelectorAll?.(`[${NATIVE_BAR_ATTR}]`) || []) {
          el.removeAttribute?.(NATIVE_BAR_ATTR);
        }
      } catch {}
    }

    function isSafeNativeBarCandidate(el, hole) {
      if (!el || el === doc?.body || el === doc?.documentElement) return false;
      if (el.closest?.('[data-agy-powertools-root],[data-testid="conversation-view"],[data-testid="pane-titlebar-toolbar"],[role="menu"],[role="listbox"]')) {
        return false;
      }
      if (hole && (el === hole || (typeof el.contains === 'function' && el.contains(hole)))) {
        return false;
      }
      if (el.querySelector?.('[data-browser-hole],[data-testid="conversation-view"],[data-testid="pane-titlebar-toolbar"],[data-agy-powertools-root]')) {
        return false;
      }
      const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
      if (r && (r.width > 0 || r.height > 0)) {
        if (r.width > 760 || r.height > 260 || r.width < 90 || r.height < 28) return false;
      }
      return true;
    }

    function matchesNativeBarSignature(el, holeRect) {
      if (!el) return false;
      const ownText = String(el.textContent || '').trim();
      if (ownText && NATIVE_BAR_TEXT_RE.test(ownText)) return true;
      const ownAttrs = [
        el.getAttribute?.('placeholder'),
        el.getAttribute?.('data-placeholder'),
        el.getAttribute?.('aria-label')
      ].filter(Boolean).join(' ');
      if (ownAttrs && NATIVE_BAR_TEXT_RE.test(ownAttrs)) return true;
      const controls = typeof el.querySelectorAll === 'function'
        ? [...(el.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"], [placeholder], [data-placeholder], button') || [])]
        : [];
      let hasInputOrMic = false;
      for (const c of controls) {
        const meta = [
          c.getAttribute?.('placeholder'),
          c.getAttribute?.('data-placeholder'),
          c.getAttribute?.('aria-label'),
          c.getAttribute?.('title'),
          c.textContent
        ].filter(Boolean).join(' ');
        if (meta && NATIVE_BAR_TEXT_RE.test(meta)) return true;
        if (c.matches?.('textarea, input, [contenteditable="true"], [role="textbox"]') || /mic|voice|dictat|语音|麦克风/i.test(meta)) {
          hasInputOrMic = true;
        }
      }
      if (hasInputOrMic && holeRect) {
        const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (
          r && r.width > 0 && r.height > 0
          && r.bottom >= holeRect.bottom - 150
          && r.top >= holeRect.top + holeRect.height * 0.45
          && r.left >= holeRect.left - 24
          && r.right <= holeRect.right + 24
        ) {
          return true;
        }
      }
      return false;
    }

    function climbToNativeBarRoot(seed, hole) {
      let cur = seed;
      let best = isSafeNativeBarCandidate(cur, hole) ? cur : null;
      for (let depth = 0; depth < 8 && cur?.parentElement; depth++) {
        const parent = cur.parentElement;
        if (parent === doc?.body || parent === doc?.documentElement) break;
        if (hole && typeof parent.contains === 'function' && parent.contains(hole)) break;
        if (parent.matches?.('[data-testid="aux-pane"],[data-testid="side-panel"],[data-testid="conversation-view"]')) break;
        if (!isSafeNativeBarCandidate(parent, hole)) break;
        best = parent;
        cur = parent;
      }
      return best;
    }

    function syncNativeBrowserBarSuppression(active) {
      if (!doc || !active) {
        clearHiddenNativeBars();
        return false;
      }
      try { doc.documentElement?.setAttribute?.(ROOT_ACTIVE_ATTR, '1'); } catch {}
      for (const prev of [...hiddenNativeBars]) {
        if (!prev || prev.isConnected === false) hiddenNativeBars.delete(prev);
      }
      const hole = doc.querySelector?.('[data-browser-hole]:not([data-browser-hole="false"])') || null;
      const rawHoleRect = typeof hole?.getBoundingClientRect === 'function' ? hole.getBoundingClientRect() : null;
      const holeRect = rawHoleRect && rawHoleRect.width >= 200 && rawHoleRect.height >= 160 ? rawHoleRect : null;
      const seeds = new Set();

      // Detector 1: sibling floating overlays around [data-browser-hole]
      if (hole) {
        let anc = hole.parentElement;
        for (let up = 0; up < 3 && anc && anc !== doc.body && anc !== doc.documentElement; up++) {
          if (anc.getAttribute?.('data-testid') === 'conversation-view') break;
          for (const child of anc.children || []) {
            if (!child || child === hole || child.closest?.('[data-agy-powertools-root]')) continue;
            if (typeof child.contains === 'function' && child.contains(hole)) continue;
            seeds.add(child);
          }
          anc = anc.parentElement;
        }
      }

      // Detector 2: point sampling along the bottom strip of [data-browser-hole]
      if (holeRect && typeof doc.elementsFromPoint === 'function') {
        const xs = [
          holeRect.left + holeRect.width * 0.5,
          holeRect.right - 140,
          holeRect.right - 260,
          holeRect.left + holeRect.width * 0.32,
          holeRect.left + holeRect.width * 0.68
        ];
        const ys = [holeRect.bottom - 38, holeRect.bottom - 84];
        for (const y of ys) {
          if (y <= holeRect.top + holeRect.height * 0.45) continue;
          for (const x of xs) {
            if (x < holeRect.left + 8 || x > holeRect.right - 8) continue;
            let hits = [];
            try { hits = doc.elementsFromPoint(x, y) || []; } catch {}
            for (const hit of hits) {
              if (!hit || hit === hole || hit.hasAttribute?.('data-browser-hole')) break;
              if (hit.closest?.('[data-agy-powertools-root]')) continue;
              seeds.add(hit);
            }
          }
        }
      }

      // Detector 3: direct textbox/placeholder scan outside main conversation-view
      if (typeof doc.querySelectorAll === 'function') {
        const inputs = doc.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"], [placeholder], [data-placeholder]') || [];
        for (const inp of inputs) {
          if (!inp || inp.closest?.('[data-agy-powertools-root],[data-testid="conversation-view"]')) continue;
          if (matchesNativeBarSignature(inp, holeRect)) seeds.add(inp);
        }
      }

      for (const seed of seeds) {
        const root = climbToNativeBarRoot(seed, hole);
        if (!root || !isSafeNativeBarCandidate(root, hole)) continue;
        if (!matchesNativeBarSignature(root, holeRect)) continue;
        if (root.getAttribute?.(NATIVE_BAR_ATTR) !== '1') {
          try { root.setAttribute?.(NATIVE_BAR_ATTR, '1'); } catch {}
        }
        hiddenNativeBars.add(root);
      }
      return hiddenNativeBars.size > 0;
    }

    function resolvePaneDockStyle() {
      const vw = Number(win?.innerWidth || 0);
      const vh = Number(win?.innerHeight || 0);
      const pane = detectSplitBrowserPaneRect();
      const threeLayer = getWcvBrowser()?.isThreeLayerStack === true;
      const nativeBarSuppressed = hiddenNativeBars.size > 0;
      const hasCustomDock = windowPrefs.dockLeft !== null && windowPrefs.dockBottom !== null;
      if (hasCustomDock) {
        const availW = vw > 0 ? vw : (pane?.width || 1280);
        const availH = vh > 0 ? vh : 800;
        const maxW = pane
          ? Math.max(280, Math.min(580, Math.round(pane.width - 28)))
          : Math.max(280, Math.min(580, Math.round(availW - 32)));
        const left = Math.round(clampNum(windowPrefs.dockLeft, 8, Math.max(8, availW - maxW - 8)));
        const bottom = Math.round(clampNum(windowPrefs.dockBottom, 8, Math.max(8, availH - 72)));
        return {
          left: `${left}px`,
          bottom: `${bottom}px`,
          width: `${maxW}px`,
          transform: 'none'
        };
      }
      if (!threeLayer || nativeBarSuppressed) {
        if (!pane) return null;
        const maxW = Math.max(280, Math.min(580, Math.round(pane.width - 28)));
        const centerX = Math.round(pane.left + pane.width / 2);
        const bottomPx = Math.max(16, Math.round(vh - pane.bottom + 18));
        return {
          left: `${centerX}px`,
          bottom: `${bottomPx}px`,
          width: `${maxW}px`,
          transform: 'translateX(-50%)'
        };
      }
      const effVw = vw || 1280;
      const effVh = vh || 800;
      const reg = pane || { left: 0, right: effVw, top: 44, bottom: effVh, width: effVw };
      const regRight = Number.isFinite(reg.right) ? reg.right : (reg.left + reg.width);
      const maxW = Math.max(280, Math.min(580, Math.round(reg.width - 28)));
      const baseBottom = Math.max(16, Math.round(effVh - reg.bottom + 18));
      const nativeBarReserve = 400;
      const clearWidth = reg.width - nativeBarReserve - 20;
      if (clearWidth >= 460) {
        const width = Math.min(maxW, Math.round(clearWidth));
        const left = Math.round(clampNum(
          reg.left + 20 + Math.max(0, (clearWidth - width) / 2),
          8,
          Math.max(8, regRight - nativeBarReserve - width)
        ));
        return {
          left: `${left}px`,
          bottom: `${baseBottom}px`,
          width: `${width}px`,
          transform: 'none'
        };
      }
      const centerX = Math.round(reg.left + reg.width / 2);
      return {
        left: `${centerX}px`,
        bottom: `${baseBottom + 62}px`,
        width: `${maxW}px`,
        transform: 'translateX(-50%)'
      };
    }

    function resolveBottomPillStyle() {
      const vw = Number(win?.innerWidth || 1280);
      const vh = Number(win?.innerHeight || 800);
      const pane = detectSplitBrowserPaneRect();
      if (windowPrefs.dockLeft !== null && windowPrefs.dockBottom !== null) {
        const left = Math.round(clampNum(windowPrefs.dockLeft, 8, Math.max(8, vw - 180)));
        const bottom = Math.round(clampNum(windowPrefs.dockBottom, 8, Math.max(8, vh - 54)));
        return {
          left: `${left}px`,
          bottom: `${bottom}px`,
          transform: 'none'
        };
      }
      const baseBottom = pane ? Math.max(16, Math.round(vh - pane.bottom + 20)) : 20;
      if (hiddenNativeBars.size > 0) {
        const centerX = pane ? Math.round(pane.left + pane.width / 2) : Math.round(vw / 2);
        return {
          left: `${centerX}px`,
          bottom: `${baseBottom}px`,
          transform: 'translateX(-50%)'
        };
      }
      const baseLeft = Math.round(clampNum((pane?.left || 0) + 20, 12, Math.max(12, vw - 220)));
      return {
        left: `${baseLeft}px`,
        bottom: `${baseBottom}px`,
        transform: 'none'
      };
    }

    function resolveBrowserRegionRect() {
      const vw = Number(win?.innerWidth || 1280);
      const vh = Number(win?.innerHeight || 800);
      const defaultRect = { left: 0, top: 44, right: vw, bottom: vh, width: vw, height: Math.max(320, vh - 44) };
      if (!doc) return defaultRect;
      const isBrowserPaneRect = r => Boolean(
        r
        && r.width >= 300
        && r.height >= Math.max(200, vh * 0.4)
        && (lastPanelState.isMaximized ? r.width >= vw * 0.65 : (r.right >= vw * 0.65 || r.width >= vw * 0.48))
      );
      let pane = null;
      if (!lastPanelState.isMaximized) {
        for (const sel of ['[data-testid="aux-pane"]', '[data-testid="side-panel"]', '[data-side-panel-open="true"]', '[data-aux-pane-open="true"]']) {
          const r = doc.querySelector?.(sel)?.getBoundingClientRect?.();
          if (isBrowserPaneRect(r)) {
            pane = r;
            break;
          }
        }
        if (!pane) {
          for (const sel of ['[data-tab-id^="browser__"][aria-selected="true"]', '[data-testid="toggle-aux-sidebar"]']) {
            let cur = doc.querySelector?.(sel)?.parentElement;
            while (cur && cur !== doc.body) {
              if (cur.getAttribute?.('data-testid') === 'conversation-view') break;
              const r = cur.getBoundingClientRect?.();
              if (isBrowserPaneRect(r)) {
                pane = r;
                break;
              }
              cur = cur.parentElement;
            }
            if (pane) break;
          }
        }
      }
      const tbList = typeof doc.querySelectorAll === 'function'
        ? [...(doc.querySelectorAll('[data-testid="pane-titlebar-toolbar"]') || [])]
        : [doc.querySelector?.('[data-testid="pane-titlebar-toolbar"]')].filter(Boolean);
      const tbTarget = tbList.find(el => {
        const r = el?.getBoundingClientRect?.();
        if (!r || r.bottom <= 16 || r.bottom >= vh * 0.35) return false;
        return pane ? (r.left >= pane.left - 8 && r.right <= pane.right + 8) : (r.width >= vw * 0.45 || r.right >= vw * 0.65);
      });
      const tbRect = tbTarget?.getBoundingClientRect?.();
      const baseLeft = pane ? Math.max(0, Math.round(pane.left)) : 0;
      const baseRight = pane ? Math.min(vw, Math.round(pane.right)) : vw;
      const minTop = tbRect ? Math.round(tbRect.bottom + 4) : (pane ? Math.round(pane.top + 38) : 44);
      const baseTop = pane ? Math.max(Math.round(pane.top), minTop) : minTop;
      const baseBottom = pane ? Math.min(vh, Math.round(pane.bottom)) : vh;
      return {
        left: baseLeft,
        top: baseTop,
        right: baseRight,
        bottom: baseBottom,
        width: Math.max(MIN_WIN_WIDTH + 16, baseRight - baseLeft),
        height: Math.max(MIN_WIN_HEIGHT + 16, baseBottom - baseTop)
      };
    }

    function computeWindowFrameMetrics(mode = windowMode) {
      const region = resolveBrowserRegionRect();
      if (mode === 'maximized') {
        const left = region.left + 8;
        const top = region.top + 6;
        const width = Math.max(MIN_WIN_WIDTH, region.width - 16);
        const height = Math.max(MIN_WIN_HEIGHT, region.height - 14);
        return { left, top, width, height, region };
      }
      const vw = Number(win?.innerWidth || 1280);
      const vh = Number(win?.innerHeight || 800);
      const maxW = Math.max(MIN_WIN_WIDTH, region.width - 16);
      const maxH = Math.max(MIN_WIN_HEIGHT, region.height - 16);
      const width = Math.round(clampNum(windowPrefs.width, MIN_WIN_WIDTH, maxW));
      const height = Math.round(clampNum(windowPrefs.height, MIN_WIN_HEIGHT, maxH));
      const dragRight = Math.max(region.right, vw);
      const dragBottom = Math.max(region.bottom, vh);
      const maxRightOff = Math.max(8, dragRight - width - 8);
      const maxBottomOff = Math.max(8, dragBottom - height - region.top - 8);
      const rightOffset = Math.round(clampNum(windowPrefs.rightOffset, 8, maxRightOff));
      const bottomOffset = Math.round(clampNum(windowPrefs.bottomOffset, 8, maxBottomOff));
      const left = Math.round(dragRight - width - rightOffset);
      const top = Math.round(dragBottom - height - bottomOffset);
      return { left, top, width, height, rightOffset, bottomOffset, region, dragBounds: { left: 8, top: region.top + 6, right: dragRight, bottom: dragBottom } };
    }

    function clearWindowDrag() {
      dockDragging = false;
      setDragModalLock(false);
      if (dragRafId) {
        try {
          if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(dragRafId);
          else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragRafId);
        } catch {}
        dragRafId = 0;
      }
      if (windowDragCleanup) {
        try { windowDragCleanup(); } catch {}
        windowDragCleanup = null;
      }
    }

    function bindDragChannel(e, onMove, onEnd) {
      const usePointer = e?.type !== 'mousedown';
      if (usePointer) {
        win?.addEventListener?.('pointermove', onMove, true);
        win?.addEventListener?.('pointerup', onEnd, true);
        win?.addEventListener?.('pointercancel', onEnd, true);
      } else {
        win?.addEventListener?.('mousemove', onMove, true);
        win?.addEventListener?.('mouseup', onEnd, true);
      }
      win?.addEventListener?.('blur', onEnd);
      return () => {
        if (usePointer) {
          win?.removeEventListener?.('pointermove', onMove, true);
          win?.removeEventListener?.('pointerup', onEnd, true);
          win?.removeEventListener?.('pointercancel', onEnd, true);
        } else {
          win?.removeEventListener?.('mousemove', onMove, true);
          win?.removeEventListener?.('mouseup', onEnd, true);
        }
        win?.removeEventListener?.('blur', onEnd);
      };
    }

    function scheduleDragFrame(applyFn) {
      const raf = typeof win?.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
      if (!raf) {
        applyFn();
        return;
      }
      if (dragRafId) return;
      dragRafId = raf(() => {
        dragRafId = 0;
        applyFn();
      });
    }

    function resetDockPosition(e) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      windowPrefs.dockLeft = null;
      windowPrefs.dockBottom = null;
      saveWindowPrefs();
      emitUi();
    }

    function startDockDrag(e, { kind = 'dock', allowButtonOrigin = false } = {}) {
      if (!e || e.button > 0) return;
      const now = Date.now();
      if (e.type === 'mousedown' && now - lastDragDownAt < 80) return;
      const isHandle = Boolean(e.target?.closest?.('[data-drag-handle="true"]'));
      if (!isHandle && !allowButtonOrigin && e.target?.closest?.('button,a,input,textarea,[data-no-drag="true"],[data-testid="agy-browser-composer-input-slot"]')) {
        return;
      }
      if (allowButtonOrigin && e.target?.closest?.('[data-no-drag="true"]')) return;
      lastDragDownAt = now;
      if (isHandle || !allowButtonOrigin) {
        e.preventDefault?.();
        e.stopPropagation?.();
      }
      clearWindowDrag();
      const vw = Number(win?.innerWidth || 1280);
      const vh = Number(win?.innerHeight || 800);
      const startX = Number(e.clientX || 0);
      const startY = Number(e.clientY || 0);
      const hostEl = e.currentTarget?.closest?.('.agy-bc-dock, .agy-bc-bottom-pill-row') || e.currentTarget || null;
      const rect = typeof hostEl?.getBoundingClientRect === 'function' ? hostEl.getBoundingClientRect() : null;
      let startLeft = 0;
      let startBottom = 18;
      let elWidth = kind === 'pill' ? 180 : Math.min(580, Math.max(280, vw - 32));
      let elHeight = kind === 'pill' ? 38 : 52;
      if (rect && rect.width > 0 && rect.height > 0) {
        startLeft = rect.left;
        startBottom = vh - rect.bottom;
        elWidth = rect.width;
        elHeight = rect.height;
      } else {
        const style = kind === 'pill' ? resolveBottomPillStyle() : resolvePaneDockStyle();
        if (style) {
          const parsedW = parseFloat(style.width);
          if (Number.isFinite(parsedW) && parsedW > 0) elWidth = parsedW;
          const parsedL = parseFloat(style.left);
          if (Number.isFinite(parsedL)) {
            startLeft = String(style.transform || '').includes('-50%') ? (parsedL - elWidth / 2) : parsedL;
          } else {
            startLeft = Math.round((vw - elWidth) / 2);
          }
          const parsedB = parseFloat(style.bottom);
          if (Number.isFinite(parsedB)) startBottom = parsedB;
        } else {
          startLeft = Math.round((vw - elWidth) / 2);
          startBottom = 18;
        }
      }
      const threshold = allowButtonOrigin && !isHandle ? 4 : 2;
      const minLeft = 8;
      const maxLeft = Math.max(minLeft, vw - elWidth - 8);
      const minBottom = 8;
      const maxBottom = Math.max(minBottom, vh - elHeight - 44);
      let moved = false;
      let latestLeft = Math.round(startLeft);
      let latestBottom = Math.round(startBottom);
      let gpuPrimed = false;
      const hasDomStyle = Boolean(hostEl?.style && typeof hostEl.style === 'object');
      try {
        if (e.pointerId != null && typeof e.currentTarget?.setPointerCapture === 'function') {
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      } catch {}
      const applyFrame = () => {
        if (!hasDomStyle) return;
        if (!gpuPrimed) {
          gpuPrimed = true;
          hostEl.style.left = `${Math.round(startLeft)}px`;
          hostEl.style.bottom = `${Math.round(startBottom)}px`;
          hostEl.style.animation = 'none';
          hostEl.style.transition = 'none';
          hostEl.style.willChange = 'transform';
          hostEl.setAttribute?.('data-dragging', 'true');
        }
        const tx = Math.round(latestLeft - startLeft);
        const ty = Math.round(-(latestBottom - startBottom));
        hostEl.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      };
      const restoreDom = () => {
        if (!hasDomStyle || !gpuPrimed) return;
        hostEl.style.willChange = '';
        hostEl.style.animation = '';
        hostEl.style.transition = '';
        hostEl.style.transform = 'none';
        hostEl.style.left = `${latestLeft}px`;
        hostEl.style.bottom = `${latestBottom}px`;
        hostEl.removeAttribute?.('data-dragging');
      };
      const onMove = ev => {
        const dx = Number(ev?.clientX || 0) - startX;
        const dy = Number(ev?.clientY || 0) - startY;
        if (!moved && Math.abs(dx) < threshold && Math.abs(dy) < threshold) return;
        if (!moved) {
          moved = true;
          dockDragging = true;
          setDragModalLock(true);
        }
        latestLeft = Math.round(clampNum(startLeft + dx, minLeft, maxLeft));
        latestBottom = Math.round(clampNum(startBottom - dy, minBottom, maxBottom));
        scheduleDragFrame(applyFrame);
      };
      const onEnd = () => {
        if (moved) {
          windowPrefs.dockLeft = latestLeft;
          windowPrefs.dockBottom = latestBottom;
          suppressNextBackdropClickUntil = Date.now() + 260;
          suppressNextPillClickUntil = Date.now() + 260;
          saveWindowPrefs();
        }
        restoreDom();
        clearWindowDrag();
        emitUi();
      };
      const unbind = bindDragChannel(e, onMove, onEnd);
      windowDragCleanup = () => {
        unbind();
        restoreDom();
      };
    }

    function startWindowDrag(e) {
      if (windowMode !== 'normal' || !e || e.button > 0) return;
      const now = Date.now();
      if (e.type === 'mousedown' && now - lastDragDownAt < 80) return;
      if (e.target?.closest?.('button,a,input,textarea,[data-no-drag="true"]')) return;
      lastDragDownAt = now;
      e.preventDefault?.();
      e.stopPropagation?.();
      clearWindowDrag();
      setDragModalLock(true);
      const startX = Number(e.clientX || 0);
      const startY = Number(e.clientY || 0);
      const start = computeWindowFrameMetrics('normal');
      const bounds = start.dragBounds || start.region;
      const minLeft = bounds.left;
      const maxLeft = Math.max(minLeft, bounds.right - start.width - 8);
      const minTop = bounds.top;
      const maxTop = Math.max(minTop, bounds.bottom - start.height - 8);
      const winEl = e.currentTarget?.closest?.('.agy-bc-win') || doc?.querySelector?.('[data-testid="agy-browser-chat-window"]') || null;
      const hasDomStyle = Boolean(winEl?.style && typeof winEl.style === 'object');
      let moved = false;
      let latestLeft = start.left;
      let latestTop = start.top;
      let gpuPrimed = false;
      try {
        if (e.pointerId != null && typeof e.currentTarget?.setPointerCapture === 'function') {
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      } catch {}
      const applyFrame = () => {
        if (!hasDomStyle) return;
        if (!gpuPrimed) {
          gpuPrimed = true;
          winEl.style.animation = 'none';
          winEl.style.transition = 'none';
          winEl.style.willChange = 'transform';
          winEl.setAttribute?.('data-dragging', 'true');
        }
        winEl.style.transform = `translate3d(${Math.round(latestLeft - start.left)}px, ${Math.round(latestTop - start.top)}px, 0)`;
      };
      const restoreDom = () => {
        if (!hasDomStyle || !gpuPrimed) return;
        winEl.style.willChange = '';
        winEl.style.animation = '';
        winEl.style.transition = '';
        winEl.style.transform = '';
        winEl.style.left = `${latestLeft}px`;
        winEl.style.top = `${latestTop}px`;
        winEl.removeAttribute?.('data-dragging');
      };
      const onMove = ev => {
        const dx = Number(ev?.clientX || 0) - startX;
        const dy = Number(ev?.clientY || 0) - startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        latestLeft = Math.round(clampNum(start.left + dx, minLeft, maxLeft));
        latestTop = Math.round(clampNum(start.top + dy, minTop, maxTop));
        scheduleDragFrame(applyFrame);
      };
      const onEnd = () => {
        if (moved) {
          windowPrefs.rightOffset = Math.round(bounds.right - start.width - latestLeft);
          windowPrefs.bottomOffset = Math.round(bounds.bottom - start.height - latestTop);
          suppressNextBackdropClickUntil = Date.now() + 260;
        }
        restoreDom();
        clearWindowDrag();
        saveWindowPrefs();
        emitUi();
      };
      const unbind = bindDragChannel(e, onMove, onEnd);
      windowDragCleanup = () => {
        unbind();
        restoreDom();
      };
    }

    function startWindowResize(dir, e) {
      if (windowMode !== 'normal' || !dir || !e || e.button > 0) return;
      const now = Date.now();
      if (e.type === 'mousedown' && now - lastDragDownAt < 80) return;
      lastDragDownAt = now;
      e.preventDefault?.();
      e.stopPropagation?.();
      clearWindowDrag();
      setDragModalLock(true);
      const startX = Number(e.clientX || 0);
      const startY = Number(e.clientY || 0);
      const start = computeWindowFrameMetrics('normal');
      const bounds = start.dragBounds || start.region;
      const startRight = start.left + start.width;
      const startBottom = start.top + start.height;
      const winEl = e.currentTarget?.closest?.('.agy-bc-win') || doc?.querySelector?.('[data-testid="agy-browser-chat-window"]') || null;
      const hasDomStyle = Boolean(winEl?.style && typeof winEl.style === 'object');
      let moved = false;
      let curLeft = start.left;
      let curTop = start.top;
      let curRight = startRight;
      let curBottom = startBottom;
      let gpuPrimed = false;
      try {
        if (e.pointerId != null && typeof e.currentTarget?.setPointerCapture === 'function') {
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      } catch {}
      const applyFrame = () => {
        if (!hasDomStyle) return;
        if (!gpuPrimed) {
          gpuPrimed = true;
          winEl.style.animation = 'none';
          winEl.style.transition = 'none';
          winEl.style.willChange = 'left, top, width, height';
          winEl.setAttribute?.('data-dragging', 'true');
        }
        winEl.style.left = `${Math.round(curLeft)}px`;
        winEl.style.top = `${Math.round(curTop)}px`;
        winEl.style.width = `${Math.round(curRight - curLeft)}px`;
        winEl.style.height = `${Math.round(curBottom - curTop)}px`;
      };
      const restoreDom = () => {
        if (!hasDomStyle || !gpuPrimed) return;
        winEl.style.willChange = '';
        winEl.style.animation = '';
        winEl.style.transition = '';
        winEl.removeAttribute?.('data-dragging');
      };
      const onMove = ev => {
        const dx = Number(ev?.clientX || 0) - startX;
        const dy = Number(ev?.clientY || 0) - startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        let left = start.left;
        let top = start.top;
        let right = startRight;
        let bottom = startBottom;
        if (dir.includes('w')) {
          left = clampNum(start.left + dx, bounds.left, startRight - MIN_WIN_WIDTH);
        }
        if (dir.includes('e')) {
          right = clampNum(startRight + dx, start.left + MIN_WIN_WIDTH, bounds.right - 8);
        }
        if (dir.includes('n')) {
          top = clampNum(start.top + dy, bounds.top, startBottom - MIN_WIN_HEIGHT);
        }
        if (dir.includes('s')) {
          bottom = clampNum(startBottom + dy, start.top + MIN_WIN_HEIGHT, bounds.bottom - 8);
        }
        curLeft = left;
        curTop = top;
        curRight = right;
        curBottom = bottom;
        scheduleDragFrame(applyFrame);
      };
      const onEnd = () => {
        if (moved) {
          windowPrefs.width = Math.round(curRight - curLeft);
          windowPrefs.height = Math.round(curBottom - curTop);
          windowPrefs.rightOffset = Math.round(bounds.right - curRight);
          windowPrefs.bottomOffset = Math.round(bounds.bottom - curBottom);
          suppressNextBackdropClickUntil = Date.now() + 260;
        }
        restoreDom();
        clearWindowDrag();
        saveWindowPrefs();
        emitUi();
      };
      const unbind = bindDragChannel(e, onMove, onEnd);
      windowDragCleanup = () => {
        unbind();
        restoreDom();
      };
    }

    function clearFeedPoll() {
      if (feedPollTimer) {
        clearInterval(feedPollTimer);
        feedPollTimer = 0;
      }
    }

    function updateSnapshotForCid(cid) {
      if (!cid) return null;
      const syncSnap = env.adapter?.conversationSnapshotSync?.(cid);
      if (syncSnap && typeof syncSnap === 'object') {
        const prev = liveSnapshotsByCid.get(cid);
        if (!prev || syncSnap.entries?.length >= (prev.entries?.length || 0)) {
          liveSnapshotsByCid.set(cid, syncSnap);
        } else {
          liveSnapshotsByCid.set(cid, { ...prev, status: syncSnap.status, isRunning: syncSnap.isRunning });
        }
      }
      return liveSnapshotsByCid.get(cid) || null;
    }

    async function refreshSnapshotAsync(cid) {
      if (!cid || disposed || feedFetchInFlight) return;
      if (typeof env.adapter?.fetchConversationSnapshot !== 'function') return;
      feedFetchInFlight = true;
      try {
        const snap = await env.adapter.fetchConversationSnapshot(cid);
        if (!disposed && snap && typeof snap === 'object') {
          liveSnapshotsByCid.set(cid, snap);
          emitUi();
        }
      } catch {}
      finally {
        feedFetchInFlight = false;
      }
    }

    function syncFeedPolling(cid, isRunning) {
      const shouldPoll = Boolean(enabled && panelOpen && windowMode !== 'minimized' && cid);
      if (!shouldPoll) {
        clearFeedPoll();
        return;
      }
      if (!feedPollTimer) {
        void refreshSnapshotAsync(cid);
        feedPollTimer = setInterval(() => {
          const curCid = lastPanelState.cascadeId || String(env.currentId?.() || '');
          if (!enabled || !panelOpen || windowMode === 'minimized' || !curCid) {
            clearFeedPoll();
            return;
          }
          const st = computeConversationStatus(curCid, lastPanelState);
          updateSnapshotForCid(curCid);
          if (st.isRunning || !liveSnapshotsByCid.get(curCid)?.entries?.length) {
            void refreshSnapshotAsync(curCid);
          }
        }, isRunning ? 850 : 2500);
      }
    }

    function buildStyleText() {
      return `
        html[${ROOT_ACTIVE_ATTR}="1"] [${NATIVE_BAR_ATTR}="1"]{display:none!important;pointer-events:none!important;visibility:hidden!important}
        [data-agy-powertools-root="browser-composer-trigger"]{display:inline-flex;align-items:center;vertical-align:middle;margin-right:4px;flex-shrink:0}
        .agy-bc-trigger{position:relative;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--secondary-foreground,var(--muted-foreground));cursor:pointer;-webkit-app-region:no-drag;app-region:no-drag;transition:background-color 130ms ease,color 130ms ease}
        .agy-bc-trigger:hover,.agy-bc-trigger:focus-visible{background:var(--secondary);color:var(--foreground);outline:none}
        .agy-bc-trigger[data-open="true"]{background:var(--secondary);color:var(--foreground)}
        .agy-bc-trigger svg{width:16px;height:16px;flex-shrink:0}
        .agy-bc-trigger .agy-bc-dot{position:absolute;top:5px;right:5px;width:6px;height:6px;box-shadow:0 0 0 1.5px var(--background)}
        .agy-bc-trigger .agy-bc-dot[data-tone="idle"]{display:none}
        .agy-bc-dot{width:7px;height:7px;border-radius:9999px;flex-shrink:0;background:color-mix(in srgb,var(--muted-foreground) 52%,transparent)}
        .agy-bc-dot[data-tone="running"]{background:var(--primary);animation:agy-bc-pulse 1.5s ease-in-out infinite}
        .agy-bc-dot[data-tone="waiting"]{background:var(--warning,#f59e0b)}
        .agy-bc-dot[data-tone="error"]{background:var(--error,#ef4444)}
        .agy-bc-dot[data-tone="unread"]{background:var(--success,#10b981)}
        @keyframes agy-bc-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(.88)}}
        @keyframes agy-bc-rise{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
        .agy-bc-bottom-pill-row{position:fixed;left:20px;bottom:20px;z-index:2147482850;-webkit-app-region:no-drag;app-region:no-drag;display:inline-flex;align-items:center;gap:4px;max-width:calc(100vw - 32px);height:38px;padding:0 6px 0 8px;border-radius:9999px;border:0;background:rgba(255,255,255,.96);color:var(--foreground);backdrop-filter:blur(16px) saturate(145%);-webkit-backdrop-filter:blur(16px) saturate(145%);box-shadow:0 4px 18px rgba(60,64,67,.16),0 1px 4px rgba(60,64,67,.08);animation:agy-bc-rise 130ms cubic-bezier(.16,1,.3,1) backwards;touch-action:none;user-select:none}
        .agy-bc-bottom-pill-row[data-dragging="true"]{cursor:grabbing;animation:none!important;transition:none!important;box-shadow:0 10px 28px rgba(60,64,67,.24),0 2px 8px rgba(60,64,67,.12)}
        html.dark .agy-bc-bottom-pill-row,[data-theme="dark"] .agy-bc-bottom-pill-row{border:1px solid rgba(255,255,255,.11);background:rgba(28,29,34,.92);box-shadow:0 10px 28px -4px rgba(0,0,0,.48)}
        .agy-bc-drag-handle{display:inline-flex;align-items:center;justify-content:center;width:18px;height:26px;padding:0;border:0;border-radius:9999px;background:transparent;color:var(--muted-foreground);opacity:.5;cursor:grab;user-select:none;touch-action:none;-webkit-app-region:no-drag;app-region:no-drag;flex-shrink:0;transition:opacity 120ms ease,background-color 120ms ease,color 120ms ease}
        .agy-bc-drag-handle:hover{opacity:.95;background:color-mix(in srgb,var(--foreground) 7%,transparent);color:var(--foreground)}
        .agy-bc-drag-handle:active{cursor:grabbing;opacity:1}
        .agy-bc-drag-handle svg{width:12px;height:14px;display:block;flex-shrink:0}
        .agy-bc-bottom-pill{display:inline-flex;align-items:center;gap:8px;height:100%;padding:0 6px 0 0;border:0;background:transparent;color:var(--foreground);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;outline:none}
        .agy-bc-bottom-expand{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:9999px;background:transparent;color:var(--muted-foreground);cursor:pointer;outline:none;transition:background-color 120ms ease,color 120ms ease}
        .agy-bc-bottom-expand:hover,.agy-bc-bottom-expand:focus-visible{background:color-mix(in srgb,var(--foreground) 8%,transparent);color:var(--foreground)}
        .agy-bc-win{position:fixed;z-index:2147482910;pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag;display:flex;flex-direction:column;border-radius:16px;border:1px solid var(--border,rgba(0,0,0,.12));background:var(--card,var(--background,#fff));color:var(--foreground);box-shadow:0 18px 48px rgba(0,0,0,.18),0 2px 8px rgba(0,0,0,.08);overflow:hidden;box-sizing:border-box;contain:layout style;animation:agy-bc-rise 140ms cubic-bezier(.16,1,.3,1) backwards}
        .agy-bc-win[data-dragging="true"],.agy-bc-dock[data-dragging="true"]{animation:none!important;transition:none!important;will-change:transform}
        html.dark .agy-bc-win{box-shadow:0 22px 58px rgba(0,0,0,.62)}
        .agy-bc-win[data-mode="maximized"]{border-radius:12px}
        .agy-bc-win-head{-webkit-app-region:no-drag;app-region:no-drag;display:flex;align-items:center;justify-content:space-between;gap:8px;height:40px;padding:0 10px 0 14px;border-bottom:1px solid var(--border,rgba(0,0,0,.08));background:color-mix(in srgb,var(--secondary,rgba(0,0,0,.03)) 45%,var(--card,var(--background,#fff)));flex-shrink:0;cursor:grab;user-select:none;touch-action:none}
        .agy-bc-win-head:active{cursor:grabbing}
        .agy-bc-win[data-mode="maximized"] .agy-bc-win-head{cursor:default}
        .agy-bc-win-title{display:flex;align-items:center;gap:8px;min-width:0;font-size:12.5px;font-weight:600;color:var(--foreground)}
        .agy-bc-win-titletext{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .agy-bc-win-state{font-size:11px;font-weight:500;color:var(--muted-foreground);white-space:nowrap;flex-shrink:0}
        .agy-bc-win-actions{-webkit-app-region:no-drag;app-region:no-drag;display:inline-flex;align-items:center;gap:2px;flex-shrink:0}
        .agy-bc-win-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:8px;overflow:hidden;background:transparent;color:var(--muted-foreground);cursor:pointer;outline:none!important;transition:background-color 120ms ease,color 120ms ease}
        .agy-bc-win-btn:hover,.agy-bc-win-btn:focus-visible{background:color-mix(in srgb,var(--foreground) 8%,transparent);color:var(--foreground)}
        .agy-bc-win-body-wrap{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
        .agy-bc-win-body{flex:1;min-height:0;overflow-y:auto;padding:12px 14px 14px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin}
        .agy-bc-win-body > *{flex-shrink:0}
        .agy-bc-win-empty{margin:auto;text-align:center;font-size:12.5px;color:var(--muted-foreground);padding:24px 12px}
        .agy-bc-scroll-down{position:absolute;right:14px;bottom:10px;z-index:5;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid var(--border,rgba(0,0,0,.12));border-radius:9999px;background:var(--card,var(--background,#fff));color:var(--foreground);box-shadow:0 4px 12px rgba(0,0,0,.12);cursor:pointer}
        .agy-bc-scroll-down:hover{background:var(--secondary)}
        .agy-bc-msg-user{align-self:flex-end;max-width:86%;padding:8px 12px;border-radius:14px 14px 4px 14px;background:color-mix(in srgb,var(--primary,#1a73e8) 10%,var(--secondary,#f1f3f4));color:var(--foreground);font-size:13px;line-height:1.5;word-break:break-word}
        .agy-bc-msg-media{margin-top:5px;display:flex;flex-wrap:wrap;gap:4px}
        .agy-bc-msg-chip{display:inline-flex;align-items:center;padding:2px 7px;border-radius:9999px;background:color-mix(in srgb,var(--foreground) 7%,transparent);font-size:11px;color:var(--muted-foreground)}
        .agy-bc-msg-asst{display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:1.55;color:var(--foreground);word-break:break-word}
        .agy-bc-msg-asst[data-update="true"]{color:var(--secondary-foreground,var(--muted-foreground));font-size:12.5px}
        .agy-bc-think,.agy-bc-tool{flex-shrink:0;border:0;border-radius:8px;background:transparent}
        .agy-bc-fold-btn{width:100%;min-height:26px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 6px;border:0;border-radius:8px;background:transparent;color:var(--muted-foreground);font:inherit;font-size:12px;line-height:1.4;text-align:left;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
        .agy-bc-fold-btn:hover{background:color-mix(in srgb,var(--foreground) 5%,transparent);color:var(--foreground)}
        .agy-bc-fold-left{display:flex;align-items:center;gap:6px;min-width:0;flex:1}
        .agy-bc-fold-title{font-weight:500;flex-shrink:0}
        .agy-bc-fold-sub{color:var(--muted-foreground);opacity:.82;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--font-mono,ui-monospace,monospace);font-size:11.5px}
        .agy-bc-fold-badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--muted-foreground);flex-shrink:0}
        .agy-bc-fold-badge[data-status="running"]{color:var(--primary)}
        .agy-bc-fold-badge[data-status="waiting"]{color:var(--warning,#f59e0b)}
        .agy-bc-fold-badge[data-status="error"]{color:var(--error,#ef4444)}
        .agy-bc-fold-badge[data-status="done"]{color:var(--muted-foreground);opacity:.78}
        .agy-bc-fold-body{margin:2px 0 4px 18px;padding:4px 8px;border-left:1.5px solid var(--border,rgba(0,0,0,.1));font-size:12px;line-height:1.45;color:var(--secondary-foreground,var(--muted-foreground))}
        .agy-bc-fold-pre{margin:6px 0 0;padding:7px 9px;border-radius:8px;background:color-mix(in srgb,var(--foreground) 5%,var(--background,#fff));font-family:var(--font-mono,ui-monospace,monospace);font-size:11.5px;line-height:1.45;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto;scrollbar-width:thin}
        .agy-bc-md{display:flex;flex-direction:column;gap:6px}
        .agy-bc-md p,.agy-bc-md ul,.agy-bc-md ol,.agy-bc-md blockquote{margin:0}
        .agy-bc-md ul,.agy-bc-md ol{padding-left:18px;display:flex;flex-direction:column;gap:2px}
        .agy-bc-md blockquote{padding-left:10px;border-left:2px solid var(--border,rgba(0,0,0,.2));color:var(--muted-foreground)}
        .agy-bc-md h1,.agy-bc-md h2,.agy-bc-md h3,.agy-bc-md h4{margin:4px 0 0;font-weight:600;line-height:1.35}
        .agy-bc-md h1{font-size:15.5px}.agy-bc-md h2{font-size:14.5px}.agy-bc-md h3,.agy-bc-md h4{font-size:13.5px}
        .agy-bc-md code{padding:1px 4px;border-radius:4px;background:color-mix(in srgb,var(--foreground) 7%,transparent);font-family:var(--font-mono,ui-monospace,monospace);font-size:12px}
        .agy-bc-md a{color:var(--primary,#1a73e8);text-decoration:underline;text-underline-offset:2px}
        .agy-bc-md hr{border:0;border-top:1px solid var(--border,rgba(0,0,0,.1));margin:4px 0}
        .agy-bc-codewrap{border:1px solid var(--border,rgba(0,0,0,.1));border-radius:10px;overflow:hidden;background:color-mix(in srgb,var(--secondary,#f3f4f6) 65%,var(--background,#fff))}
        .agy-bc-codehead{display:flex;align-items:center;justify-content:space-between;padding:4px 9px;border-bottom:1px solid color-mix(in srgb,var(--border,rgba(0,0,0,.08)) 70%,transparent);font-size:11px;color:var(--muted-foreground)}
        .agy-bc-codecopy{border:0;background:transparent;color:var(--muted-foreground);font:inherit;font-size:11px;cursor:pointer;padding:1px 5px;border-radius:5px}
        .agy-bc-codecopy:hover{background:color-mix(in srgb,var(--foreground) 7%,transparent);color:var(--foreground)}
        .agy-bc-codewrap pre{margin:0;padding:8px 10px;overflow-x:auto;font-family:var(--font-mono,ui-monospace,monospace);font-size:12px;line-height:1.45;scrollbar-width:thin}
        .agy-bc-waitbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,var(--warning,#f59e0b) 13%,var(--card,#fff));border:1px solid color-mix(in srgb,var(--warning,#f59e0b) 28%,transparent);font-size:12px;color:var(--foreground)}
        .agy-bc-waitbtn{border:0;border-radius:7px;padding:3px 9px;background:var(--foreground);color:var(--background);font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;flex-shrink:0}
        .agy-bc-win-foot{padding:8px 10px 10px;border-top:1px solid var(--border,rgba(0,0,0,.08));background:var(--card,var(--background,#fff));display:flex;flex-direction:column;gap:6px;flex-shrink:0}
        .agy-bc-win-foot .agy-bc-pill{min-height:42px;box-shadow:none;border:1px solid var(--border,rgba(0,0,0,.1));background:color-mix(in srgb,var(--secondary,#f3f4f6) 45%,var(--background,#fff))}
        .agy-bc-win-foot .agy-bc-pill:focus-within{box-shadow:none;border-color:color-mix(in srgb,var(--foreground) 22%,var(--border))}
        .agy-bc-win-foot .agy-bc-pill[data-multiline="true"]{border-radius:16px;padding:9px 10px 7px 11px;background:var(--background,#fff)}
        .agy-bc-resize{position:absolute;z-index:8;-webkit-app-region:no-drag;app-region:no-drag;touch-action:none}
        .agy-bc-resize[data-dir="n"]{top:-3px;left:10px;right:10px;height:7px;cursor:ns-resize}
        .agy-bc-resize[data-dir="s"]{bottom:-3px;left:10px;right:10px;height:7px;cursor:ns-resize}
        .agy-bc-resize[data-dir="w"]{left:-3px;top:10px;bottom:10px;width:7px;cursor:ew-resize}
        .agy-bc-resize[data-dir="e"]{right:-3px;top:10px;bottom:10px;width:7px;cursor:ew-resize}
        .agy-bc-resize[data-dir="nw"]{top:-3px;left:-3px;width:13px;height:13px;cursor:nwse-resize}
        .agy-bc-resize[data-dir="ne"]{top:-3px;right:-3px;width:13px;height:13px;cursor:nesw-resize}
        .agy-bc-resize[data-dir="sw"]{bottom:-3px;left:-3px;width:13px;height:13px;cursor:nesw-resize}
        .agy-bc-resize[data-dir="se"]{bottom:-3px;right:-3px;width:13px;height:13px;cursor:nwse-resize}
        .agy-bc-win[data-mode="normal"] .agy-bc-resize[data-dir="nw"]::after{content:"";position:absolute;top:5px;left:5px;width:6px;height:6px;border-top:1.5px solid color-mix(in srgb,var(--muted-foreground) 45%,transparent);border-left:1.5px solid color-mix(in srgb,var(--muted-foreground) 45%,transparent);border-top-left-radius:2px}
        .agy-bc-kbd{font-size:10.5px;font-weight:500;color:var(--muted-foreground);opacity:.72;padding-left:2px}
        .agy-bc-backdrop{position:fixed;inset:0;z-index:2147482900;background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none;-webkit-app-region:no-drag;app-region:no-drag}
        .agy-bc-backdrop[data-passthrough="true"]{pointer-events:none}
        .agy-bc-backdrop[data-passthrough="true"][data-dragging="true"]{pointer-events:auto}
        .agy-bc-dock{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);width:min(580px,calc(100vw - 32px));max-width:calc(100vw - 24px);display:flex;flex-direction:column;gap:7px;box-sizing:border-box;pointer-events:none;-webkit-app-region:no-drag;app-region:no-drag}
        .agy-bc-dock > *{pointer-events:auto}
        .agy-bc-stack-pill{border-radius:14px;border:1px solid var(--border,rgba(0,0,0,.1));background:var(--card,var(--background,#fff));color:var(--foreground);box-shadow:0 4px 16px rgba(0,0,0,.09);animation:agy-bc-rise 130ms cubic-bezier(.16,1,.3,1) both}
        .agy-bc-reply{padding:8px 12px;font-size:12px;line-height:1.45;color:var(--secondary-foreground);cursor:pointer}
        .agy-bc-reply-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px;font-size:11px;font-weight:600;color:var(--muted-foreground)}
        .agy-bc-reply-text{white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .agy-bc-reply[data-expanded="true"] .agy-bc-reply-text{display:block;max-height:140px;overflow-y:auto;scrollbar-width:thin}
        .agy-bc-queue{padding:4px;display:flex;flex-direction:column;gap:2px}
        .agy-bc-queue-row{display:flex;align-items:center;gap:8px;min-width:0;padding:4px 8px;border-radius:10px;font-size:12.5px;color:var(--foreground);transition:background-color 120ms ease}
        .agy-bc-queue-row:hover{background:color-mix(in srgb,var(--foreground) 4.5%,transparent)}
        .agy-bc-queue-icon{display:inline-flex;align-items:center;justify-content:center;color:var(--muted-foreground);flex-shrink:0}
        .agy-bc-queue-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .agy-bc-queue-media{font-size:11px;color:var(--muted-foreground);flex-shrink:0}
        .agy-bc-queue-actions{display:inline-flex;align-items:center;gap:2px;flex-shrink:0}
        .agy-bc-queue-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:9999px;overflow:hidden;background:transparent;color:var(--muted-foreground);cursor:pointer;outline:none!important;transition:background-color 120ms ease,color 120ms ease}
        .agy-bc-queue-iconbtn:hover,.agy-bc-queue-iconbtn:focus-visible{background:color-mix(in srgb,var(--foreground) 8%,transparent);color:var(--foreground)}
        .agy-bc-tray{padding:6px 8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .agy-bc-thumb{position:relative;width:42px;height:42px;border-radius:10px;overflow:hidden;border:1px solid var(--border,rgba(0,0,0,.1));background:var(--secondary);flex-shrink:0}
        .agy-bc-thumb img{display:block;width:100%;height:100%;object-fit:cover}
        .agy-bc-thumb-badge{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:10px;font-weight:600;color:var(--muted-foreground)}
        .agy-bc-thumb-del{position:absolute;top:2px;right:2px;width:16px;height:16px;padding:0;border:0;border-radius:9999px;background:rgba(15,23,42,.72);color:#fff;font-size:11px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
        .agy-bc-thumb-del:hover{background:var(--error,#ef4444)}
        .agy-bc-error{padding:6px 12px;border-radius:12px;background:color-mix(in srgb,var(--error,#ef4444) 10%,var(--card,#fff));border:1px solid color-mix(in srgb,var(--error,#ef4444) 24%,transparent);font-size:12px;line-height:1.4;color:var(--error,#ef4444)}
        .agy-bc-pill{width:100%;min-height:46px;padding:6px 8px 6px 10px;border-radius:24px;border:0;background:var(--card,var(--background,#fff));color:var(--foreground);backdrop-filter:blur(20px) saturate(145%);-webkit-backdrop-filter:blur(20px) saturate(145%);box-shadow:0 4px 20px rgba(0,0,0,.12),0 1px 4px rgba(0,0,0,.06);display:flex;flex-wrap:nowrap;align-items:center;gap:4px;box-sizing:border-box;-webkit-app-region:no-drag;app-region:no-drag;animation:agy-bc-rise 140ms cubic-bezier(.16,1,.3,1) both;transition:border-radius 150ms ease,box-shadow 160ms ease,padding 150ms ease}
        .agy-bc-pill[data-draggable="true"]{cursor:grab}
        .agy-bc-pill[data-dragging="true"]{cursor:grabbing;box-shadow:0 12px 32px rgba(0,0,0,.2),0 2px 8px rgba(0,0,0,.1)}
        .agy-bc-pill[data-multiline="true"]{flex-wrap:wrap;align-items:center;border-radius:18px;padding:10px 10px 8px 12px;row-gap:6px;column-gap:4px}
        html.dark .agy-bc-pill{border:1px solid var(--border,rgba(255,255,255,.1));box-shadow:0 10px 32px rgba(0,0,0,.48)}
        .agy-bc-pill:focus-within{box-shadow:0 8px 26px rgba(0,0,0,.16),0 2px 6px rgba(0,0,0,.08)}
        html.dark .agy-bc-pill:focus-within{border-color:color-mix(in srgb,var(--foreground) 18%,var(--border));box-shadow:0 12px 36px rgba(0,0,0,.58)}
        .agy-bc-pill[data-drag="true"]{box-shadow:0 8px 26px color-mix(in srgb,var(--primary) 22%,transparent),0 0 0 2px color-mix(in srgb,var(--primary) 35%,transparent)}
        .agy-bc-pill-left{order:1;display:inline-flex;align-items:center;gap:2px;flex-shrink:0}
        .agy-bc-pill-right{order:3;display:inline-flex;align-items:center;gap:2px;flex-shrink:0}
        .agy-bc-input-slot{order:2;flex:1;min-width:0;display:flex;align-items:center}
        .agy-bc-pill > textarea.agy-bc-textarea{order:2}
        .agy-bc-pill[data-multiline="true"] .agy-bc-input-slot,.agy-bc-pill[data-multiline="true"] > textarea.agy-bc-textarea{order:0;flex:1 0 100%;width:100%;align-items:stretch}
        .agy-bc-pill[data-multiline="true"] .agy-bc-pill-left{order:1;margin-right:auto;padding-bottom:0}
        .agy-bc-pill[data-multiline="true"] .agy-bc-pill-right{order:2;padding-bottom:0}
        .agy-bc-status-pill{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:9999px;background:transparent;cursor:pointer;outline:none!important;flex-shrink:0;transition:background-color 120ms ease}
        .agy-bc-status-pill:hover,.agy-bc-status-pill:focus-visible{background:color-mix(in srgb,var(--foreground) 7.5%,transparent)}
        .agy-bc-spark{display:inline-flex;align-items:center;justify-content:center;color:var(--muted-foreground);flex-shrink:0}
        .agy-bc-spark[data-tone="running"]{color:var(--primary);animation:agy-bc-pulse 1.5s ease-in-out infinite}
        .agy-bc-spark[data-tone="waiting"]{color:var(--warning,#f59e0b)}
        .agy-bc-spark[data-tone="error"]{color:var(--error,#ef4444)}
        .agy-bc-spark[data-tone="unread"]{color:var(--success,#10b981)}
        textarea.agy-bc-textarea,textarea.agy-bc-textarea:hover,textarea.agy-bc-textarea:focus,textarea.agy-bc-textarea:focus-visible,textarea.agy-bc-textarea:active,.agy-bc-textarea{box-sizing:border-box!important;display:block!important;flex:1!important;min-width:0!important;width:100%!important;height:24px;min-height:24px!important;max-height:220px!important;padding:2px 6px!important;margin:0!important;border:0!important;border-radius:0!important;background:transparent!important;color:var(--foreground,#1f1f1f)!important;font-family:inherit!important;font-size:13.5px!important;font-weight:400!important;line-height:21px!important;letter-spacing:normal!important;resize:none!important;outline:none!important;outline-offset:0!important;box-shadow:none!important;-webkit-appearance:none!important;appearance:none!important;overflow-x:hidden!important;overflow-y:hidden;scrollbar-width:thin;word-break:break-word!important;white-space:pre-wrap!important}
        .agy-bc-textarea::placeholder{color:var(--muted-foreground);opacity:.72}
        .agy-bc-circle-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:9999px;overflow:hidden;background:transparent;color:var(--muted-foreground);cursor:pointer;outline:none!important;flex-shrink:0;transition:background-color 120ms ease,color 120ms ease,transform 110ms ease}
        .agy-bc-circle-btn:hover:not(:disabled),.agy-bc-circle-btn:focus-visible:not(:disabled){background:color-mix(in srgb,var(--foreground) 7.5%,transparent);color:var(--foreground);outline:none!important}
        .agy-bc-circle-btn:disabled{opacity:.42;cursor:default}
        .agy-bc-circle-btn[data-listening="true"]{background:color-mix(in srgb,var(--error,#ef4444) 14%,transparent);color:var(--error,#ef4444);animation:agy-bc-pulse 1.2s ease-in-out infinite}
        .agy-bc-circle-btn[data-stop="true"]{background:color-mix(in srgb,var(--foreground) 8%,transparent);color:var(--foreground)}
        .agy-bc-circle-btn[data-stop="true"]:hover{background:color-mix(in srgb,var(--foreground) 14%,transparent)}
        .agy-bc-circle-btn svg{width:15px;height:15px;display:block;flex-shrink:0}
        .agy-bc-send{position:relative;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;min-width:32px;padding:0;border:0;border-radius:9999px;overflow:hidden;background:var(--foreground,#111215);color:var(--background,#ffffff);font:inherit;cursor:pointer;outline:none!important;flex-shrink:0;transition:opacity 130ms ease,transform 110ms ease,background-color 130ms ease}
        .agy-bc-send[data-queue="true"]:not(:disabled){background:var(--primary,#1a73e8);color:var(--primary-foreground,#ffffff)}
        .agy-bc-send:hover:not(:disabled){opacity:.88}
        .agy-bc-send:active:not(:disabled){transform:scale(.93)}
        .agy-bc-send:disabled{background:color-mix(in srgb,var(--foreground,#111215) 9%,transparent);color:var(--muted-foreground);opacity:.48;cursor:default}
        .agy-bc-send svg{width:15px;height:15px;display:block;flex-shrink:0}
        @media(prefers-reduced-motion:reduce){.agy-bc-pill,.agy-bc-stack-pill,.agy-bc-dot,.agy-bc-spark,.agy-bc-circle-btn,.agy-bc-send{animation:none!important;transition:none!important}}
      `;
    }

    function textareaShadowCss() {
      return `
        :host{display:flex!important;flex:1!important;min-width:0!important;width:100%!important;align-items:center!important}
        textarea,textarea:hover,textarea:focus,textarea:focus-visible,textarea:active{box-sizing:border-box!important;display:block!important;width:100%!important;height:24px;min-height:24px!important;max-height:220px!important;padding:2px 6px!important;margin:0!important;border:0!important;border-radius:0!important;background:transparent!important;color:var(--foreground,#1f1f1f)!important;font-family:inherit!important;font-size:13.5px!important;font-weight:400!important;line-height:21px!important;letter-spacing:normal!important;resize:none!important;outline:none!important;outline-offset:0!important;box-shadow:none!important;-webkit-appearance:none!important;appearance:none!important;overflow-x:hidden!important;overflow-y:hidden;scrollbar-width:thin;word-break:break-word!important;white-space:pre-wrap!important}
        textarea::placeholder{color:var(--muted-foreground,#5f6368);opacity:.72}
      `;
    }

    function ensureStyle() {
      if (styleEl || !doc?.head) return;
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-agy-browser-composer-style', '1');
      styleEl.textContent = buildStyleText();
      doc.head.appendChild?.(styleEl);
    }

    function formatPageMention(panel) {
      const url = String(panel?.url || '').trim();
      if (!url) return '';
      const rawTitle = String(panel?.title || '').replace(/[\r\n\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
      return rawTitle && rawTitle !== url ? `[${rawTitle.slice(0, 80)}](${url})` : url;
    }

    function setWindowMode(nextMode, { persist = true } = {}) {
      if (!['minimized', 'normal', 'maximized'].includes(nextMode)) return;
      windowMode = nextMode;
      if (nextMode !== 'minimized') lastExpandedMode = nextMode;
      if (persist) saveWindowPrefs();
      const cid = lastPanelState.cascadeId || String(env.currentId?.() || '');
      if (nextMode !== 'minimized' && cid) {
        updateSnapshotForCid(cid);
        void refreshSnapshotAsync(cid);
      }
      reconcileUi();
      emitUi();
    }

    function openPanel({ auto = false, mode = null } = {}) {
      if (disposed || !enabled) return;
      clearAutoOpenTimer();
      const latest = readEffectivePanelState();
      if (!latest.isBrowser || !latest.isOpen) return;
      lastPanelState = latest;
      if (!auto) {
        const sig = tabIdentityFor(latest);
        if (sig) dismissedTabSigs.delete(sig);
      }
      if (mode && ['minimized', 'normal', 'maximized'].includes(mode)) {
        windowMode = mode;
        if (mode !== 'minimized') lastExpandedMode = mode;
        saveWindowPrefs();
      } else if (auto && !panelOpen && windowMode !== 'minimized') {
        windowMode = windowPrefs.mode || 'minimized';
      }
      sendError = '';
      panelOpen = true;
      if (latest.cascadeId) {
        unreadCids.delete(latest.cascadeId);
        if (windowMode !== 'minimized') {
          updateSnapshotForCid(latest.cascadeId);
          void refreshSnapshotAsync(latest.cascadeId);
        }
      }
      applyWcvOverlay(true, latest.tabKey, { forceModal: false, focus: !auto });
      reconcileUi();
      emitUi();
    }

    function closePanel({ restoreOverlay = true, markDismissed = true } = {}) {
      clearAutoOpenTimer();
      clearFeedPoll();
      clearWindowDrag();
      clearHoleInteraction({ releasePress: true });
      stopDictation();
      dragActive = false;
      sendError = '';
      if (markDismissed) {
        const sig = tabIdentityFor(lastPanelState);
        if (sig) dismissedTabSigs.add(sig);
      }
      if (panelOpen) {
        panelOpen = false;
        replyExpanded = false;
      }
      if (restoreOverlay) {
        applyWcvOverlay(false, lastPanelState.tabKey);
      }
      reconcileUi();
      emitUi();
    }

    function minimizeWindow() {
      windowMode = 'minimized';
      saveWindowPrefs();
      clearFeedPoll();
      clearWindowDrag();
      const wcv = getWcvBrowser();
      if (wcv?.isThreeLayerStack === true) {
        closePanel({ restoreOverlay: true, markDismissed: true });
        return;
      }
      reconcileUi();
      emitUi();
    }

    function togglePanel() {
      if (panelOpen) closePanel();
      else openPanel({ mode: lastExpandedMode });
    }

    async function dispatchPayload(cid, text, mediaList = [], { fromQueue = false } = {}) {
      const cleanText = String(text || '').trim();
      const media = Array.isArray(mediaList) ? mediaList : [];
      if ((!cleanText && !media.length) || sending) return false;
      if (!cid) {
        sendError = uiText('当前没有可发送的主对话，请先打开一个会话', 'No active main conversation to send to.');
        emitUi();
        return false;
      }
      if (typeof env.adapter?.sendChatMessage !== 'function') {
        sendError = uiText('当前客户端版本暂不支持直发主对话', 'Direct send is unavailable in this client version.');
        emitUi();
        return false;
      }
      sending = true;
      sendError = '';
      stopDictation();
      awaitingTurnStartByCid.set(cid, Date.now());
      emitUi();
      let sentOk = false;
      try {
        sentOk = await env.adapter.sendChatMessage(cid, cleanText, media);
        if (!sentOk) {
          awaitingTurnStartByCid.delete(cid);
          sendError = uiText('发送失败，请稍后重试', 'Send failed, please try again.');
          if (fromQueue) {
            queuedByCid.set(cid, [{ id: ++queueSeq, text: cleanText, media, createdAt: Date.now() }, ...getQueue(cid)]);
          }
          return false;
        }
        if (fromQueue) revokeMediaList(media);
        unreadCids.delete(cid);
        return true;
      } catch (err) {
        awaitingTurnStartByCid.delete(cid);
        sendError = String(err?.message || uiText('发送失败，请稍后重试', 'Send failed, please try again.'));
        if (fromQueue) {
          queuedByCid.set(cid, [{ id: ++queueSeq, text: cleanText, media, createdAt: Date.now() }, ...getQueue(cid)]);
        }
        return false;
      } finally {
        sending = false;
        emitUi();
        if (sentOk) {
        updateSnapshotForCid(cid);
        void refreshSnapshotAsync(cid);
      }
      if (sentOk && getQueue(cid).length > 0 && !flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = 0;
            reconcileUi();
          }, 350);
        }
      }
    }

    async function submitDraft(textOverride = null, { forceImmediate = false } = {}) {
      const cid = lastPanelState.cascadeId || String(env.currentId?.() || '');
      const raw = textOverride !== null ? String(textOverride) : String(draftsByCid.get(cid) || '');
      const text = raw.trim();
      const media = textOverride === null ? [...getAttachments(cid)] : [];
      if ((!text && !media.length) || sending) return false;
      if (!cid) {
        sendError = uiText('当前没有可发送的主对话，请先打开一个会话', 'No active main conversation to send to.');
        emitUi();
        return false;
      }
      const st = computeConversationStatus(cid, lastPanelState);
      if (!forceImmediate && (st.isRunning || st.isWaiting || getQueue(cid).length > 0)) {
        enqueuePayload(cid, text, media);
        if (textOverride === null) {
          draftsByCid.set(cid, '');
          attachmentsByCid.set(cid, []);
        }
        sendError = '';
        emitUi();
        return true;
      }
      const prevDraft = textOverride === null ? raw : '';
      if (textOverride === null) {
        draftsByCid.set(cid, '');
        attachmentsByCid.set(cid, []);
        emitUi();
      }
      const ok = await dispatchPayload(cid, text, media, { fromQueue: false });
      if (textOverride === null) {
        if (ok) {
          revokeMediaList(media);
        } else {
          if (!draftsByCid.get(cid) && prevDraft) draftsByCid.set(cid, prevDraft);
          if (!getAttachments(cid).length && media.length) attachmentsByCid.set(cid, media);
          emitUi();
        }
      }
      return ok;
    }

    function maybeFlushQueues(activePanel) {
      if (disposed || !enabled || sending) return;
      const now = Date.now();
      for (const [cid, list] of queuedByCid.entries()) {
        if (!Array.isArray(list) || !list.length) continue;
        const st = computeConversationStatus(cid, cid === activePanel?.cascadeId ? activePanel : null);
        if (st.isRunning || st.isWaiting || st.errorText) continue;
        const waitAt = awaitingTurnStartByCid.get(cid) || 0;
        if (waitAt && now - waitAt < 4000) {
          if (!flushTimer) {
            flushTimer = setTimeout(() => {
              flushTimer = 0;
              reconcileUi();
            }, 450);
          }
          continue;
        }
        awaitingTurnStartByCid.delete(cid);
        const [nextItem, ...rest] = list;
        queuedByCid.set(cid, rest);
        void dispatchPayload(cid, nextItem.text, nextItem.media, { fromQueue: true });
        break;
      }
    }

    function maybeAutoOpen(nextPanel, cid) {
      if (disposed || !enabled || !autoOpen || panelOpen) return;
      if (!nextPanel?.isBrowser || !nextPanel?.isOpen) return;
      const sig = tabIdentityFor(nextPanel, cid);
      if (!sig || dismissedTabSigs.has(sig)) return;
      const wcv = getWcvBrowser();
      if (wcv?.isThreeLayerStack === true) {
        openPanel({ auto: true });
        return;
      }
      if (autoOpenTimer) return;
      const delay = nextPanel.tabKey && elevatedTabKeys.has(nextPanel.tabKey) ? 90 : 220;
      autoOpenTimer = setTimeout(() => {
        autoOpenTimer = 0;
        if (!disposed && enabled && autoOpen && !panelOpen) {
          openPanel({ auto: true });
        }
      }, delay);
    }

    function renderSvg(paths, size = 14, strokeWidth = 1.8) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true'
      }, ...paths.map((p, idx) => (
        typeof p === 'string'
          ? h('path', { key: idx, d: p })
          : h(p[0], { key: idx, ...p[1] })
      )));
    }

    function renderNativeIcon(name, size, fallbackPaths, strokeWidth = 1.8) {
      const NativeDq = env.NativeIcon || globalThis.__agyNativeBindings?.dq || null;
      if (typeof NativeDq === 'function') {
        return h(NativeDq, { name, size, style: { flexShrink: 0, lineHeight: 1 } });
      }
      return renderSvg(fallbackPaths, size, strokeWidth);
    }

    function TriggerPillView() {
      const [, bump] = globalThis.React.useReducer(n => n + 1, 0);
      globalThis.React.useEffect(() => {
        uiListeners.add(bump);
        return () => { uiListeners.delete(bump); };
      }, []);

      if (!enabled || !lastPanelState.isBrowser || !lastPanelState.isOpen) return null;
      const cid = lastPanelState.cascadeId || String(env.currentId?.() || '');
      const st = computeConversationStatus(cid, lastPanelState);
      const qCount = getQueue(cid).length;
      const tone = st.errorText ? 'error' : st.isWaiting ? 'waiting' : st.isRunning ? 'running' : st.hasUnread ? 'unread' : 'idle';
      const label = st.isWaiting
        ? uiText('待确认', 'Waiting')
        : st.isRunning
          ? uiText('运行中', 'Running')
          : st.hasUnread
            ? uiText('新回复', 'Reply')
            : uiText('主对话', 'Main chat');
      const tip = `${label}${qCount > 0 ? uiText(`，排队 ${qCount} 条`, `, ${qCount} queued`) : ''} (Alt+/)`;
      return h('button', {
        type: 'button',
        className: 'agy-bc-trigger',
        'data-testid': 'agy-browser-chat-trigger',
        'data-tone': tone,
        'data-open': panelOpen ? 'true' : 'false',
        'aria-expanded': panelOpen ? 'true' : 'false',
        title: tip,
        onClick: e => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          togglePanel();
        }
      },
        renderSvg(['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'], 16, 1.8),
        h('span', { className: 'agy-bc-dot', 'data-tone': tone, 'aria-hidden': 'true' }));
    }

    function BottomFloatingPillView() {
      const [, bump] = globalThis.React.useReducer(n => n + 1, 0);
      globalThis.React.useEffect(() => {
        uiListeners.add(bump);
        return () => { uiListeners.delete(bump); };
      }, []);
      const wcv = getWcvBrowser();
      if (!enabled || panelOpen || !lastPanelState.isBrowser || !lastPanelState.isOpen || wcv?.isThreeLayerStack !== true) {
        return null;
      }
      const cid = lastPanelState.cascadeId || String(env.currentId?.() || '');
      const st = computeConversationStatus(cid, lastPanelState);
      const qCount = getQueue(cid).length;
      const tone = st.errorText ? 'error' : st.isWaiting ? 'waiting' : st.isRunning ? 'running' : st.hasUnread ? 'unread' : 'idle';
      const text = qCount > 0
        ? uiText(`主对话排队中 (${qCount})`, `Queued (${qCount})`)
        : st.isRunning
          ? uiText('主对话运行中', 'Running...')
          : st.hasUnread
            ? uiText('查看主对话新回复', 'New reply')
            : uiText('问问主对话…', 'Ask main chat...');
      const pillStyle = resolveBottomPillStyle();
      return h('div', {
        className: 'agy-bc-bottom-pill-row',
        'data-testid': 'agy-browser-bottom-pill-row',
        'data-dragging': dockDragging ? 'true' : 'false',
        style: pillStyle,
        onPointerDown: e => startDockDrag(e, { kind: 'pill', allowButtonOrigin: true }),
        onMouseDown: e => startDockDrag(e, { kind: 'pill', allowButtonOrigin: true })
      },
        h('span', {
          className: 'agy-bc-drag-handle',
          'data-drag-handle': 'true',
          'data-testid': 'agy-browser-bottom-pill-drag',
          title: uiText('拖动位置（双击重置）', 'Drag to move (double-click to reset)'),
          'aria-hidden': 'true',
          onDoubleClick: resetDockPosition
        }, renderSvg([
          ['circle', { cx: 9, cy: 7, r: 1.2, fill: 'currentColor', stroke: 'none' }],
          ['circle', { cx: 15, cy: 7, r: 1.2, fill: 'currentColor', stroke: 'none' }],
          ['circle', { cx: 9, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }],
          ['circle', { cx: 15, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }],
          ['circle', { cx: 9, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' }],
          ['circle', { cx: 15, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' }]
        ], 12, 0)),
        h('button', {
          type: 'button',
          className: 'agy-bc-bottom-pill',
          'data-testid': 'agy-browser-floating-pill',
          title: uiText('点击输入主对话 (Alt+/)，按住可拖动位置', 'Click to ask main chat (Alt+/), drag to move'),
          onClick: e => {
            if (Date.now() < suppressNextPillClickUntil) {
              e?.preventDefault?.();
              e?.stopPropagation?.();
              return;
            }
            e?.preventDefault?.();
            e?.stopPropagation?.();
            openPanel({ mode: 'minimized' });
          }
        },
          h('span', { className: 'agy-bc-dot', 'data-tone': tone, 'aria-hidden': 'true' }),
          h('span', null, text)),
        h('button', {
          type: 'button',
          className: 'agy-bc-bottom-expand',
          'data-no-drag': 'true',
          'data-testid': 'agy-browser-pill-expand',
          title: uiText('展开主对话小窗', 'Open main chat window'),
          'aria-label': uiText('展开主对话小窗', 'Open main chat window'),
          onClick: e => {
            if (Date.now() < suppressNextPillClickUntil) {
              e?.preventDefault?.();
              e?.stopPropagation?.();
              return;
            }
            e?.preventDefault?.();
            e?.stopPropagation?.();
            openPanel({ mode: lastExpandedMode });
          }
        }, renderSvg(['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'], 13, 1.9)));
    }

    function stripNativeBoxStyles(el) {
      if (!el?.style) return;
      if (typeof el.style.setProperty === 'function') {
        for (const [k, v] of [
          ['border', '0px solid transparent'],
          ['border-width', '0px'],
          ['border-style', 'none'],
          ['border-color', 'transparent'],
          ['outline', '0px none transparent'],
          ['outline-width', '0px'],
          ['outline-style', 'none'],
          ['outline-color', 'transparent'],
          ['outline-offset', '0px'],
          ['box-shadow', 'none'],
          ['background', 'transparent'],
          ['background-color', 'transparent'],
          ['resize', 'none'],
          ['-webkit-appearance', 'none'],
          ['appearance', 'none']
        ]) {
          try { el.style.setProperty(k, v, 'important'); } catch {}
        }
      }
    }

    const TEXTAREA_MIN_HEIGHT = 24;
    const TEXTAREA_MAX_HEIGHT = 220;

    function resolveTextareaMaxHeight() {
      const vh = Number(win?.innerHeight || 0);
      if (vh > 0) return Math.min(TEXTAREA_MAX_HEIGHT, Math.max(120, Math.floor(vh * 0.34)));
      return TEXTAREA_MAX_HEIGHT;
    }

    function syncTextareaMetrics(el, setMultiline, wasMultiline = false) {
      try {
        if (!el || !el.style) return false;
        stripNativeBoxStyles(el);
        const val = String(el.value || '');
        if (typeof el.style.setProperty === 'function') {
          el.style.setProperty('height', '0px', 'important');
        } else {
          el.style.height = '0px';
        }
        const sh = Number(el.scrollHeight || 0);
        const maxH = resolveTextareaMaxHeight();
        const hPx = val ? Math.min(maxH, Math.max(TEXTAREA_MIN_HEIGHT, sh || TEXTAREA_MIN_HEIGHT)) : TEXTAREA_MIN_HEIGHT;
        const overflowY = sh > maxH ? 'auto' : 'hidden';
        if (typeof el.style.setProperty === 'function') {
          el.style.setProperty('height', `${hPx}px`, 'important');
          el.style.setProperty('overflow-y', overflowY, 'important');
        } else {
          el.style.height = `${hPx}px`;
          el.style.overflowY = overflowY;
        }
        const nextMultiline = !val
          ? false
          : (val.includes('\n') || sh > 34)
            ? true
            : (wasMultiline ? (val.length > 16 || sh > 28) : false);
        if (typeof setMultiline === 'function') {
          setMultiline(nextMultiline);
        }
        return nextMultiline;
      } catch {
        return false;
      }
    }

    function ShadowTextarea({ value, placeholder, onInput, onChange, onPaste, onKeyDown, setMultiline, multilineRef, inputRef }) {
      const slotRef = globalThis.React.useRef(null);
      const innerRef = globalThis.React.useRef(null);
      const callbacksRef = globalThis.React.useRef(null);
      const composingRef = globalThis.React.useRef(false);
      callbacksRef.current = { onInput, onPaste, onKeyDown, setMultiline, multilineRef };

      const syncInner = ta => {
        const ref = callbacksRef.current?.multilineRef;
        const next = syncTextareaMetrics(ta, callbacksRef.current?.setMultiline, Boolean(ref?.current));
        if (ref) ref.current = next;
      };

      const canUseShadow = Boolean(doc?.createElement?.('div')?.attachShadow);

      globalThis.React.useEffect(() => {
        if (!canUseShadow) return;
        const slot = slotRef.current;
        if (!slot || typeof slot.attachShadow !== 'function' || innerRef.current) return;
        let ro = null;
        try {
          const shadow = slot.shadowRoot || slot.attachShadow({ mode: 'open' });
          const s = doc.createElement('style');
          s.setAttribute('data-agy-browser-input-style', '1');
          s.textContent = textareaShadowCss();
          const ta = doc.createElement('textarea');
          ta.className = 'agy-bc-textarea';
          ta.setAttribute('data-testid', 'agy-browser-composer-input');
          ta.setAttribute('rows', '1');
          ta.value = String(value || '');
          ta.placeholder = String(placeholder || '');
          stripNativeBoxStyles(ta);
          ta.addEventListener('compositionstart', () => { composingRef.current = true; });
          ta.addEventListener('compositionend', e => {
            composingRef.current = false;
            callbacksRef.current?.onInput?.(e);
            syncInner(ta);
          });
          ta.addEventListener('input', e => {
            callbacksRef.current?.onInput?.(e);
            syncInner(ta);
          });
          ta.addEventListener('paste', e => { callbacksRef.current?.onPaste?.(e); });
          ta.addEventListener('keydown', e => { callbacksRef.current?.onKeyDown?.(e); });
          shadow.appendChild(s);
          shadow.appendChild(ta);
          innerRef.current = ta;
          if (inputRef) inputRef.current = ta;
          syncInner(ta);
          if (typeof ResizeObserver === 'function') {
            ro = new ResizeObserver(() => {
              if (innerRef.current) syncInner(innerRef.current);
            });
            ro.observe(slot);
          }
        } catch {}
        return () => {
          try { ro?.disconnect?.(); } catch {}
          innerRef.current = null;
          if (inputRef) inputRef.current = null;
        };
      }, [canUseShadow]);

      globalThis.React.useEffect(() => {
        const ta = innerRef.current;
        if (!ta) return;
        if (!composingRef.current && ta.value !== String(value || '')) {
          ta.value = String(value || '');
          syncInner(ta);
        }
        if (ta.placeholder !== String(placeholder || '')) {
          ta.placeholder = String(placeholder || '');
        }
      }, [value, placeholder]);

      if (!canUseShadow) {
        return h('textarea', {
          ref: el => {
            if (inputRef) inputRef.current = el;
            if (el) stripNativeBoxStyles(el);
          },
          rows: 1,
          className: 'agy-bc-textarea',
          'data-testid': 'agy-browser-composer-input',
          style: {
            border: '0',
            outline: 'none',
            outlineStyle: 'none',
            outlineWidth: '0',
            boxShadow: 'none',
            resize: 'none',
            background: 'transparent'
          },
          value,
          placeholder,
          onInput,
          onChange,
          onPaste,
          onKeyDown
        });
      }
      return h('div', {
        ref: slotRef,
        className: 'agy-bc-input-slot',
        'data-testid': 'agy-browser-composer-input-slot'
      });
    }

    function sanitizeLinkUrl(raw) {
      const s = String(raw || '').trim();
      return /^(?:https?:\/\/|mailto:)/i.test(s) ? s : '';
    }

    function renderInlineMarkdown(text, prefix = 'md') {
      const src = String(text || '');
      if (!src) return null;
      const nodes = [];
      const tokenRe = /`([^`\n]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*\n]+)\*/g;
      let last = 0;
      let idx = 0;
      let m;
      while ((m = tokenRe.exec(src)) !== null) {
        if (m.index > last) nodes.push(src.slice(last, m.index));
        if (m[1] !== undefined) {
          nodes.push(h('code', { key: `${prefix}-c-${idx++}` }, m[1]));
        } else if (m[2] !== undefined && m[3] !== undefined) {
          const safeHref = sanitizeLinkUrl(m[3]);
          nodes.push(safeHref
            ? h('a', { key: `${prefix}-a-${idx++}`, href: safeHref, target: '_blank', rel: 'noopener noreferrer' }, m[2])
            : `${m[2]} (${m[3]})`);
        } else if (m[4] !== undefined) {
          nodes.push(h('strong', { key: `${prefix}-b-${idx++}` }, renderInlineMarkdown(m[4], `${prefix}-bi-${idx}`)));
        } else if (m[5] !== undefined) {
          nodes.push(h('del', { key: `${prefix}-s-${idx++}` }, m[5]));
        } else if (m[6] !== undefined) {
          nodes.push(h('em', { key: `${prefix}-i-${idx++}` }, m[6]));
        }
        last = tokenRe.lastIndex;
      }
      if (last < src.length) nodes.push(src.slice(last));
      return nodes;
    }

    function copySnippet(key, codeText) {
      try { void globalThis.navigator?.clipboard?.writeText?.(String(codeText || '')); } catch {}
      copiedCodeKey = key;
      if (copiedCodeTimer) clearTimeout(copiedCodeTimer);
      copiedCodeTimer = setTimeout(() => {
        copiedCodeTimer = 0;
        copiedCodeKey = '';
        emitUi();
      }, 1500);
      emitUi();
    }

    function renderMarkdownBlocks(markdown, prefix = 'blk') {
      const src = String(markdown || '').replace(/\r\n/g, '\n');
      if (!src.trim()) return null;
      const out = [];
      const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
      let cursor = 0;
      let blockIdx = 0;
      const pushProse = chunk => {
        const lines = String(chunk || '').split('\n');
        let i = 0;
        while (i < lines.length) {
          const line = lines[i];
          if (!line.trim()) { i++; continue; }
          if (/^---+$|^\*\*\*+$/.test(line.trim())) {
            out.push(h('hr', { key: `${prefix}-hr-${blockIdx++}` }));
            i++;
            continue;
          }
          const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
          if (headingMatch) {
            const tag = `h${headingMatch[1].length}`;
            out.push(h(tag, { key: `${prefix}-h-${blockIdx++}` }, renderInlineMarkdown(headingMatch[2], `${prefix}-hi-${blockIdx}`)));
            i++;
            continue;
          }
          if (/^>\s?/.test(line)) {
            const qLines = [];
            while (i < lines.length && /^>\s?/.test(lines[i])) {
              qLines.push(lines[i].replace(/^>\s?/, ''));
              i++;
            }
            out.push(h('blockquote', { key: `${prefix}-q-${blockIdx++}` }, renderInlineMarkdown(qLines.join(' '), `${prefix}-qi-${blockIdx}`)));
            continue;
          }
          if (/^\s*[-*+]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
              items.push(h('li', { key: `${prefix}-uli-${i}` }, renderInlineMarkdown(lines[i].replace(/^\s*[-*+]\s+/, ''), `${prefix}-ulc-${i}`)));
              i++;
            }
            out.push(h('ul', { key: `${prefix}-ul-${blockIdx++}` }, ...items));
            continue;
          }
          if (/^\s*\d+\.\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
              items.push(h('li', { key: `${prefix}-oli-${i}` }, renderInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''), `${prefix}-olc-${i}`)));
              i++;
            }
            out.push(h('ol', { key: `${prefix}-ol-${blockIdx++}` }, ...items));
            continue;
          }
          const pLines = [];
          while (
            i < lines.length
            && lines[i].trim()
            && !/^(?:#{1,4}\s+|>\s?|\s*[-*+]\s+|\s*\d+\.\s+|---+$|\*\*\*+$)/.test(lines[i])
          ) {
            pLines.push(lines[i]);
            i++;
          }
          out.push(h('p', { key: `${prefix}-p-${blockIdx++}` }, renderInlineMarkdown(pLines.join(' '), `${prefix}-pi-${blockIdx}`)));
        }
      };
      let fm;
      while ((fm = fenceRe.exec(src)) !== null) {
        if (fm.index > cursor) pushProse(src.slice(cursor, fm.index));
        const lang = String(fm[1] || '').trim() || 'text';
        const codeText = String(fm[2] || '').replace(/\n$/, '');
        const codeKey = `${prefix}-code-${blockIdx++}`;
        const copied = copiedCodeKey === codeKey;
        out.push(h('div', { key: codeKey, className: 'agy-bc-codewrap' },
          h('div', { className: 'agy-bc-codehead' },
            h('span', null, lang),
            h('button', {
              type: 'button',
              className: 'agy-bc-codecopy',
              onClick: () => copySnippet(codeKey, codeText)
            }, copied ? uiText('已复制', 'Copied') : uiText('复制', 'Copy'))),
          h('pre', null, h('code', null, codeText))));
        cursor = fenceRe.lastIndex;
      }
      if (cursor < src.length) pushProse(src.slice(cursor));
      return h('div', { className: 'agy-bc-md' }, ...out);
    }

    function toolDisplayInfo(entry) {
      const rawName = String(entry?.caseName || entry?.name || 'tool');
      if (/command/i.test(rawName)) {
        return {
          label: uiText('终端命令', 'Command'),
          icon: ['M4 17l6-6-6-6', 'M12 19h8']
        };
      }
      if (/view|read|outline/i.test(rawName)) {
        return {
          label: uiText('读取文件', 'Read'),
          icon: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6']
        };
      }
      if (/write|replace|edit/i.test(rawName)) {
        return {
          label: uiText('修改文件', 'Edit'),
          icon: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z']
        };
      }
      if (/grep|search|find|list|glob/i.test(rawName)) {
        return {
          label: uiText('搜索定位', 'Search'),
          icon: [['circle', { cx: 11, cy: 11, r: 7 }], 'M21 21l-4.35-4.35']
        };
      }
      if (/web|url|browser/i.test(rawName)) {
        return {
          label: uiText('网页操作', 'Web'),
          icon: [['circle', { cx: 12, cy: 12, r: 9 }], 'M3.6 9h16.8', 'M12 3a14 14 0 0 0 0 18']
        };
      }
      if (/subagent|send_message/i.test(rawName)) {
        return {
          label: /send_message/i.test(rawName) ? uiText('协作消息', 'Message') : uiText('子智能体', 'Subagent'),
          icon: ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z']
        };
      }
      if (/update_steps/i.test(rawName)) {
        return {
          label: uiText('更新步骤', 'Steps'),
          icon: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M5 6h.01', 'M5 12h.01', 'M5 18h.01']
        };
      }
      return {
        label: rawName,
        icon: ['M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z']
      };
    }

    function statusBadgeLabel(status) {
      if (status === 'running') return uiText('执行中', 'Running');
      if (status === 'waiting') return uiText('待确认', 'Waiting');
      if (status === 'error') return uiText('失败', 'Error');
      if (status === 'stopped') return uiText('已停止', 'Stopped');
      return uiText('完成', 'Done');
    }

    function renderConversationEntry(entry) {
      if (!entry) return null;
      if (entry.kind === 'user') {
        return h('div', { key: entry.id, className: 'agy-bc-msg-user', 'data-testid': 'agy-browser-win-msg-user' },
          entry.text && renderMarkdownBlocks(entry.text, entry.id),
          entry.media?.length > 0 && h('div', { className: 'agy-bc-msg-media' },
            ...entry.media.map((m, idx) => h('span', { key: `${entry.id}-m-${idx}`, className: 'agy-bc-msg-chip' },
              m.name || `${uiText('图片', 'Image')} ${idx + 1}`))));
      }
      if (entry.kind === 'thinking') {
        const isOpen = expandedThinks.has(entry.id) || entry.status === 'running';
        return h('div', { key: entry.id, className: 'agy-bc-think', 'data-testid': 'agy-browser-win-msg-think' },
          h('button', {
            type: 'button',
            className: 'agy-bc-fold-btn',
            onClick: () => {
              if (expandedThinks.has(entry.id)) expandedThinks.delete(entry.id);
              else expandedThinks.add(entry.id);
              emitUi();
            }
          },
            h('span', { className: 'agy-bc-fold-left' },
              renderSvg(['M12 3a7 7 0 0 0-4 12.7V18a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.3A7 7 0 0 0 12 3z', 'M9 22h6'], 13, 1.8),
              h('span', { className: 'agy-bc-fold-title' }, uiText('思考过程', 'Thinking'))),
            h('span', { className: 'agy-bc-fold-badge', 'data-status': entry.status },
              entry.status === 'running' ? uiText('思考中…', 'Thinking...') : (isOpen ? uiText('收起', 'Hide') : uiText('展开', 'Show')))),
          isOpen && h('div', { className: 'agy-bc-fold-body' },
            h('div', { className: 'agy-bc-fold-pre' }, entry.text)));
      }
      if (entry.kind === 'tool') {
        const info = toolDisplayInfo(entry);
        const isOpen = expandedTools.has(entry.id);
        const hasDetail = Boolean(entry.args || entry.output);
        return h('div', { key: entry.id, className: 'agy-bc-tool', 'data-testid': 'agy-browser-win-msg-tool' },
          h('button', {
            type: 'button',
            className: 'agy-bc-fold-btn',
            onClick: () => {
              if (!hasDetail) return;
              if (expandedTools.has(entry.id)) expandedTools.delete(entry.id);
              else expandedTools.add(entry.id);
              emitUi();
            }
          },
            h('span', { className: 'agy-bc-fold-left' },
              renderSvg(info.icon, 13, 1.8),
              h('span', { className: 'agy-bc-fold-title' }, info.label),
              entry.target && h('span', { className: 'agy-bc-fold-sub', title: entry.target }, entry.target)),
            h('span', { className: 'agy-bc-fold-badge', 'data-status': entry.status }, statusBadgeLabel(entry.status))),
          isOpen && hasDetail && h('div', { className: 'agy-bc-fold-body' },
            entry.args && entry.args !== entry.target && h('pre', { className: 'agy-bc-fold-pre' }, entry.args),
            entry.output && h('pre', { className: 'agy-bc-fold-pre' }, entry.output)));
      }
      if (entry.kind === 'error') {
        return h('div', { key: entry.id, className: 'agy-bc-error' }, entry.text);
      }
      if (entry.kind === 'assistant') {
        return h('div', {
          key: entry.id,
          className: 'agy-bc-msg-asst',
          'data-testid': 'agy-browser-win-msg-assistant',
          'data-update': entry.isUpdate ? 'true' : 'false'
        }, renderMarkdownBlocks(entry.text, entry.id));
      }
      return null;
    }

    function ComposerOverlayView() {
      const [, bump] = globalThis.React.useReducer(n => n + 1, 0);
      const [multiline, setMultilineState] = globalThis.React.useState
        ? globalThis.React.useState(false)
        : [false, () => {}];
      const multilineRef = globalThis.React.useRef(false);
      const setMultiline = next => {
        const val = Boolean(next);
        multilineRef.current = val;
        setMultilineState(val);
      };
      const textareaRef = globalThis.React.useRef(null);
      const fileInputRef = globalThis.React.useRef(null);
      const feedBodyRef = globalThis.React.useRef(null);

      globalThis.React.useEffect(() => {
        uiListeners.add(bump);
        return () => { uiListeners.delete(bump); };
      }, []);

      globalThis.React.useEffect(() => {
        if (panelOpen) {
          stripNativeBoxStyles(textareaRef.current);
          const timer = setTimeout(() => {
            try {
              syncTextareaMetrics(textareaRef.current, setMultiline, multilineRef.current);
              textareaRef.current?.focus?.();
            } catch {}
          }, 20);
          return () => clearTimeout(timer);
        }
      }, [panelOpen, windowMode, lastPanelState.cascadeId]);

      globalThis.React.useEffect(() => {
        if (!panelOpen || !textareaRef.current) return;
        const run = () => { syncTextareaMetrics(textareaRef.current, setMultiline, multilineRef.current); };
        if (typeof requestAnimationFrame === 'function') {
          const id = requestAnimationFrame(run);
          return () => { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id); };
        }
        run();
      }, [multiline, panelOpen, windowMode]);

      const activeCid = lastPanelState.cascadeId || String(env.currentId?.() || '');
      const activeSnap = activeCid ? updateSnapshotForCid(activeCid) : null;
      const activeSt = computeConversationStatus(activeCid, lastPanelState);

      globalThis.React.useEffect(() => {
        syncFeedPolling(activeCid, activeSt.isRunning);
        return () => { if (!panelOpen || windowMode === 'minimized') clearFeedPoll(); };
      }, [enabled, panelOpen, windowMode, activeCid, activeSt.isRunning]);

      const lastEntrySig = activeSnap?.entries?.length
        ? `${activeSnap.entries.length}:${String(activeSnap.entries.at(-1)?.text || '').length}:${String(activeSnap.entries.at(-1)?.output || '').length}`
        : '0';

      globalThis.React.useEffect(() => {
        if (panelOpen && windowMode !== 'minimized' && pinnedToBottom && feedBodyRef.current) {
          try {
            feedBodyRef.current.scrollTop = feedBodyRef.current.scrollHeight || 0;
          } catch {}
        }
      }, [panelOpen, windowMode, activeCid, lastEntrySig]);

      if (!enabled || !panelOpen) return null;
      const cid = activeCid;
      const draft = draftsByCid.get(cid) || '';
      const attachments = getAttachments(cid);
      const queueList = getQueue(cid);
      const st = activeSt;
      const snapshot = activeSnap || { entries: [], isRunning: st.isRunning };
      const isBusyQueueMode = Boolean(st.isRunning || st.isWaiting || queueList.length > 0);
      const tone = st.errorText ? 'error' : st.isWaiting ? 'waiting' : st.isRunning ? 'running' : st.hasUnread ? 'unread' : 'idle';
      const titleText = lastPanelState.conversationTitle || uiText('主对话', 'Main chat');
      const statusText = st.errorText
        ? uiText('出错', 'Error')
        : st.isWaiting
          ? uiText('待确认', 'Waiting')
          : st.isRunning
            ? uiText('运行中', 'Running')
            : st.hasUnread
              ? uiText('新回复', 'Reply')
              : '';
      const pageMention = formatPageMention(lastPanelState);
      const SpeechCtor = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
      const replyBody = st.errorText || lastPanelState.latestReply || '';
      const dockStyle = resolvePaneDockStyle();
      const canCapturePage = typeof getWcvBrowser()?.capturePage === 'function' && Boolean(lastPanelState.tabKey || wcvTabKey);
      const isMultiline = Boolean(multiline || draft.includes('\n') || draft.length > 36);
      const canSubmit = Boolean(draft.trim() || attachments.length > 0);
      const isWindowOpen = windowMode === 'normal' || windowMode === 'maximized';

      const handleAttachPage = () => {
        if (!pageMention) return;
        const cur = draftsByCid.get(cid) || '';
        const next = cur ? `${cur.trimEnd()} ${pageMention} ` : `${pageMention} `;
        draftsByCid.set(cid, next);
        emitUi();
        setTimeout(() => {
          syncTextareaMetrics(textareaRef.current, setMultiline);
          try { textareaRef.current?.focus?.(); } catch {}
        }, 0);
      };

      const handleCapturePage = async () => {
        if (capturingPage) return;
        const wcv = getWcvBrowser();
        const targetTabKey = String(lastPanelState.tabKey || overlayLock.tabKey || wcvTabKey || '').trim();
        if (!targetTabKey || typeof wcv?.capturePage !== 'function') {
          env.notify?.({
            title: uiText('网页截图不可用', 'Page capture unavailable'),
            message: uiText('可直接使用 Ctrl+V 粘贴截图或点击图片图标选择本地截图。', 'Paste a screenshot with Ctrl+V or select an image file.'),
            tag: 'agy-bc-capture-unavailable'
          });
          return;
        }
        capturingPage = true;
        emitUi();
        try {
          const dataUrl = await wcv.capturePage(targetTabKey);
          const decoded = decodeDataUrlImage(dataUrl, 'webpage-screenshot.png');
          if (!decoded) {
            env.notify?.({
              title: uiText('未能截取当前网页', 'Could not capture page'),
              message: uiText('网页尚未完成渲染，可直接用 Ctrl+V 粘贴截图。', 'Page may still be rendering; you can paste screenshots with Ctrl+V.'),
              tag: 'agy-bc-capture-empty'
            });
            return;
          }
          addAttachments(cid, [decoded]);
        } catch (err) {
          env.notify?.({
            title: uiText('网页截图失败', 'Page capture failed'),
            message: String(err?.message || ''),
            tag: 'agy-bc-capture-err'
          });
        } finally {
          capturingPage = false;
          emitUi();
          try { textareaRef.current?.focus?.(); } catch {}
        }
      };

      const handlePasteEvent = e => {
        const files = collectClipboardImageFiles(e?.clipboardData);
        if (!files.length) return;
        const plain = String(e?.clipboardData?.getData?.('text/plain') || '');
        if (!plain) {
          e.preventDefault?.();
          e.stopPropagation?.();
        }
        return ingestImageFiles(cid, files);
      };

      const handleToggleVoice = () => {
        if (listening) {
          stopDictation();
          emitUi();
          return;
        }
        if (typeof SpeechCtor !== 'function') {
          env.notify?.({
            title: uiText('语音输入不可用', 'Dictation unavailable'),
            message: uiText('当前内置浏览器宿主未提供 Web Speech 接口，可切回主对话使用原生麦克风或直接键入。', 'SpeechRecognition is unavailable in this Electron window; switch back to main chat for native mic or type here.'),
            tag: 'agy-bc-speech-unsupported'
          });
          return;
        }
        try {
          const rec = new SpeechCtor();
          rec.lang = resolveSpeechLang();
          rec.interimResults = false;
          rec.continuous = false;
          rec.onresult = evt => {
            const chunks = [];
            for (const res of evt?.results || []) {
              const t = res?.[0]?.transcript;
              if (t) chunks.push(t);
            }
            const spoken = chunks.join(' ').trim();
            if (spoken) {
              const cur = draftsByCid.get(cid) || '';
              draftsByCid.set(cid, cur ? `${cur.trimEnd()} ${spoken}` : spoken);
            }
            stopDictation();
            emitUi();
            setTimeout(() => {
              syncTextareaMetrics(textareaRef.current, setMultiline);
              try { textareaRef.current?.focus?.(); } catch {}
            }, 0);
          };
          rec.onerror = err => {
            stopDictation();
            env.notify?.({
              title: uiText('语音识别未完成', 'Speech input failed'),
              message: String(err?.error || uiText('请检查麦克风权限或网络连接', 'Check microphone permission or network')),
              tag: 'agy-bc-speech-error'
            });
            emitUi();
          };
          rec.onend = () => {
            if (listening) {
              stopDictation();
              emitUi();
            }
          };
          speechRec = rec;
          listening = true;
          emitUi();
          rec.start();
        } catch (err) {
          stopDictation();
          env.notify?.({
            title: uiText('无法启动语音识别', 'Could not start speech input'),
            message: String(err?.message || ''),
            tag: 'agy-bc-speech-error'
          });
          emitUi();
        }
      };

      const handleBackToChat = () => {
        closePanel({ restoreOverlay: true });
        if (lastPanelState.isOpen) {
          try { env.adapter?.toggleAuxPane?.(); } catch {}
        }
      };

      const renderComposerStacks = includeReplyPreview => [
        includeReplyPreview && replyBody && replyExpanded && h('div', {
          key: 'reply',
          className: 'agy-bc-stack-pill agy-bc-reply',
          'data-expanded': 'true',
          'data-testid': 'agy-browser-composer-reply',
          onClick: () => { replyExpanded = false; emitUi(); }
        },
          h('div', { className: 'agy-bc-reply-head' },
            h('span', null, titleText),
            h('span', null, uiText('点击收起', 'Collapse'))),
          h('div', { className: 'agy-bc-reply-text' }, replyBody)),
        queueList.length > 0 && h('div', {
          key: 'queue',
          className: 'agy-bc-stack-pill agy-bc-queue',
          'data-testid': 'agy-browser-composer-queue'
        }, ...queueList.map(item => h('div', { key: item.id, className: 'agy-bc-queue-row' },
          h('span', { className: 'agy-bc-queue-icon', 'aria-hidden': 'true' },
            renderNativeIcon('schedule', 14, [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 7v5l3 2'], 1.8)),
          h('span', { className: 'agy-bc-queue-text', title: item.text || uiText('[图片]', '[Image]') }, item.text || uiText('[图片]', '[Image]')),
          item.media?.length > 0 && h('span', { className: 'agy-bc-queue-media' }, `${item.media.length} ${uiText('张图', 'img')}`),
          h('div', { className: 'agy-bc-queue-actions' },
            h('button', {
              type: 'button',
              className: 'agy-bc-queue-iconbtn',
              'data-testid': `agy-browser-queue-send-${item.id}`,
              title: uiText('立即发送', 'Send now'),
              'aria-label': uiText('立即发送', 'Send now'),
              onClick: () => {
                const cur = getQueue(cid);
                queuedByCid.set(cid, cur.filter(q => q.id !== item.id));
                void dispatchPayload(cid, item.text, item.media, { fromQueue: true });
              }
            }, renderNativeIcon('arrow_upward', 14, ['M12 19V5', 'M5 12l7-7 7 7'], 2)),
            h('button', {
              type: 'button',
              className: 'agy-bc-queue-iconbtn',
              'data-testid': `agy-browser-queue-remove-${item.id}`,
              title: uiText('取消排队', 'Remove'),
              'aria-label': uiText('取消排队', 'Remove'),
              onClick: () => removeQueuedItem(cid, item.id)
            }, renderNativeIcon('close', 14, ['M18 6L6 18', 'M6 6l12 12'], 1.9)))))),
        attachments.length > 0 && h('div', {
          key: 'tray',
          className: 'agy-bc-stack-pill agy-bc-tray',
          'data-testid': 'agy-browser-composer-attachments'
        }, ...attachments.map(att => h('div', { key: att.id, className: 'agy-bc-thumb', title: att.name },
          att.previewUrl
            ? h('img', { src: att.previewUrl, alt: att.name })
            : h('span', { className: 'agy-bc-thumb-badge' }, 'IMG'),
          h('button', {
            type: 'button',
            className: 'agy-bc-thumb-del',
            'data-testid': `agy-browser-attachment-remove-${att.id}`,
            title: uiText('移除图片', 'Remove image'),
            'aria-label': uiText('移除图片', 'Remove image'),
            onClick: () => removeAttachment(cid, att.id)
          }, '×')))),
        sendError && h('div', { key: 'err', className: 'agy-bc-error', role: 'alert', 'data-testid': 'agy-browser-composer-error' }, sendError)
      ].filter(Boolean);

      const renderComposerPill = ({ compactChrome = false } = {}) => h('section', {
        className: 'agy-bc-pill',
        role: compactChrome ? undefined : 'region',
        'aria-label': compactChrome ? undefined : uiText('主对话快捷圆框', 'Quick main conversation pill'),
            'data-testid': 'agy-browser-floating-composer',
            'data-multiline': isMultiline ? 'true' : 'false',
            'data-drag': dragActive ? 'true' : 'false',
            'data-draggable': compactChrome ? 'false' : 'true',
            'data-dragging': !compactChrome && dockDragging ? 'true' : 'false',
            onPointerDown: compactChrome ? undefined : e => startDockDrag(e, { kind: 'dock' }),
            onMouseDown: compactChrome ? undefined : e => startDockDrag(e, { kind: 'dock' }),
            onDragOver: e => {
              if (e?.dataTransfer?.types && [...e.dataTransfer.types].includes('Files')) {
                e.preventDefault?.();
                dragActive = true;
                emitUi();
              }
            },
            onDragLeave: e => {
              if (e?.currentTarget === e?.target && dragActive) {
                dragActive = false;
                emitUi();
              }
            },
            onDrop: e => {
              dragActive = false;
              const files = e?.dataTransfer?.files ? [...e.dataTransfer.files] : [];
              if (files.length) {
                e.preventDefault?.();
                e.stopPropagation?.();
                void ingestImageFiles(cid, files);
              } else {
                emitUi();
              }
            },
            onPaste: handlePasteEvent,
            onClick: e => e?.stopPropagation?.()
          },
            h('input', {
              ref: fileInputRef,
              type: 'file',
              accept: 'image/*',
              multiple: true,
              style: { display: 'none' },
              'data-testid': 'agy-browser-image-file-input',
              onChange: e => {
                const files = e?.target?.files ? [...e.target.files] : [];
                if (files.length) void ingestImageFiles(cid, files);
                try { if (e?.target) e.target.value = ''; } catch {}
              }
            }),
            h('div', { className: 'agy-bc-pill-left' },
              !compactChrome && h('span', {
                className: 'agy-bc-drag-handle',
                'data-drag-handle': 'true',
                'data-testid': 'agy-browser-pill-drag-handle',
                title: uiText('拖动胶囊位置（双击重置）', 'Drag pill position (double-click to reset)'),
                'aria-label': uiText('拖动胶囊位置', 'Drag pill position'),
                onDoubleClick: resetDockPosition
              }, renderSvg([
                ['circle', { cx: 9, cy: 7, r: 1.2, fill: 'currentColor', stroke: 'none' }],
                ['circle', { cx: 15, cy: 7, r: 1.2, fill: 'currentColor', stroke: 'none' }],
                ['circle', { cx: 9, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }],
                ['circle', { cx: 15, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }],
                ['circle', { cx: 9, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' }],
                ['circle', { cx: 15, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' }]
              ], 12, 0)),
              !compactChrome && h('button', {
                type: 'button',
                className: 'agy-bc-status-pill',
                'data-tone': tone,
                'data-testid': 'agy-browser-composer-status',
                title: replyBody
                  ? `${statusText ? `${statusText} - ` : ''}${titleText} (${uiText('点击展开或收起最新回复', 'Click to toggle latest reply')})`
                  : `${statusText ? `${statusText} - ` : ''}${titleText}`,
                'aria-label': statusText || titleText,
                onClick: () => {
                  if (replyBody) {
                    replyExpanded = !replyExpanded;
                    emitUi();
                  }
                }
              },
                h('span', { className: 'agy-bc-dot', 'data-tone': tone, 'aria-hidden': 'true' })),
              h('button', {
                type: 'button',
                className: 'agy-bc-circle-btn',
                'data-testid': 'agy-browser-attach-image',
                title: uiText('添加图片', 'Attach image'),
                'aria-label': uiText('添加图片', 'Attach image'),
                onClick: () => { try { fileInputRef.current?.click?.(); } catch {} }
              }, renderSvg([
                ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 3 }],
                ['circle', { cx: 8.5, cy: 10.5, r: 1.5 }],
                'M21 15l-5-5L5 19'
              ], 15, 1.8)),
              canCapturePage && h('button', {
                type: 'button',
                className: 'agy-bc-circle-btn',
                'data-testid': 'agy-browser-capture-page',
                disabled: capturingPage,
                title: uiText('截取当前网页', 'Capture webpage'),
                'aria-label': uiText('截取当前网页', 'Capture webpage'),
                onClick: () => handleCapturePage()
              }, renderNativeIcon('photo_camera', 16, [
                'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z',
                ['circle', { cx: 12, cy: 13, r: 3 }]
              ], 1.8)),
              pageMention && h('button', {
                type: 'button',
                className: 'agy-bc-circle-btn',
                'data-testid': 'agy-browser-attach-url',
                title: `${uiText('引用当前网页', 'Attach page URL')}: ${pageMention}`,
                'aria-label': uiText('引用当前网页', 'Attach current page'),
                onClick: handleAttachPage
              }, renderSvg([
                ['circle', { cx: 12, cy: 12, r: 9 }],
                'M3.6 9h16.8',
                'M3.6 15h16.8',
                'M12 3a14 14 0 0 0 0 18',
                'M12 3a14 14 0 0 1 0 18'
              ], 15, 1.8))),
            h(ShadowTextarea, {
              inputRef: textareaRef,
              setMultiline,
              multilineRef,
              value: draft,
              placeholder: uiText('问问主对话…', 'Ask main chat...'),
              onInput: e => {
                draftsByCid.set(cid, String(e?.target?.value ?? ''));
                sendError = '';
                syncTextareaMetrics(e?.target || textareaRef.current, setMultiline, multilineRef.current);
                emitUi();
              },
              onChange: e => {
                draftsByCid.set(cid, String(e?.target?.value ?? ''));
                sendError = '';
                syncTextareaMetrics(e?.target || textareaRef.current, setMultiline, multilineRef.current);
                emitUi();
              },
              onPaste: handlePasteEvent,
              onKeyDown: e => {
                if (e?.key === 'Escape') {
                  e.preventDefault?.();
                  e.stopPropagation?.();
                  closePanel();
                  return;
                }
                if (
                  e?.key === 'Enter'
                  && !e.shiftKey
                  && !e.altKey
                  && !e.isComposing
                  && e.keyCode !== 229
                ) {
                  e.preventDefault?.();
                  e.stopPropagation?.();
                  return submitDraft(null, { forceImmediate: Boolean(e.ctrlKey || e.metaKey) });
                }
              }
            }),
            h('div', { className: 'agy-bc-pill-right' },
              st.isRunning && h('button', {
                type: 'button',
                className: 'agy-bc-circle-btn',
                'data-stop': 'true',
                'data-testid': 'agy-browser-composer-stop',
                title: uiText('停止', 'Stop'),
                'aria-label': uiText('停止', 'Stop'),
                onClick: () => { void env.adapter?.cancelInvocation?.(cid); }
              }, h('svg', {
                width: 14,
                height: 14,
                viewBox: '0 0 24 24',
                fill: 'currentColor',
                'aria-hidden': 'true'
              }, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }))),
              h('button', {
                type: 'button',
                className: 'agy-bc-circle-btn',
                'data-testid': 'agy-browser-voice-btn',
                'data-listening': listening ? 'true' : 'false',
                title: listening ? uiText('停止语音输入', 'Stop dictation') : uiText('语音输入', 'Voice input'),
                'aria-label': listening ? uiText('停止语音输入', 'Stop dictation') : uiText('语音输入', 'Voice input'),
                onClick: handleToggleVoice
              }, renderNativeIcon('mic', 16, [
                'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z',
                'M19 10v2a7 7 0 0 1-14 0v-2',
                'M12 19v3'
              ], 1.85)),
          !compactChrome && h('button', {
            type: 'button',
            className: 'agy-bc-circle-btn',
            'data-testid': 'agy-browser-expand-window',
            title: uiText('展开主对话小窗', 'Expand floating main chat window'),
            'aria-label': uiText('展开主对话小窗', 'Expand floating main chat window'),
            onClick: () => setWindowMode(lastExpandedMode)
          }, renderSvg(['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'], 14, 1.9)),
          !compactChrome && h('button', {
            type: 'button',
            className: 'agy-bc-circle-btn',
            'data-testid': 'agy-browser-composer-back-chat',
            title: uiText('回到主对话', 'Open main chat'),
            'aria-label': uiText('回到主对话', 'Open main chat'),
            onClick: handleBackToChat
          }, renderNativeIcon('open_in_new', 15, [
            'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
            'M15 3h6v6',
            'M10 14L21 3'
          ], 1.8)),
          !compactChrome && h('button', {
            type: 'button',
            className: 'agy-bc-circle-btn',
            'data-testid': 'agy-browser-composer-close',
            title: uiText('关闭 (Esc)', 'Close (Esc)'),
            'aria-label': uiText('关闭', 'Close'),
            onClick: () => closePanel()
          }, renderNativeIcon('close', 16, ['M18 6L6 18', 'M6 6l12 12'], 1.9)),
              h('button', {
                type: 'button',
                className: 'agy-bc-send',
                'data-testid': 'agy-browser-composer-send',
                'data-queue': isBusyQueueMode ? 'true' : 'false',
                title: isBusyQueueMode
                  ? uiText('排队发送（空闲后自动发出；Ctrl+Enter 立即发送）', 'Queue message (Ctrl+Enter to send now)')
                  : uiText('发送 (Enter)', 'Send (Enter)'),
                'aria-label': isBusyQueueMode ? uiText('排队', 'Queue') : uiText('发送', 'Send'),
                disabled: sending || !canSubmit,
                onClick: e => submitDraft(null, { forceImmediate: Boolean(e?.ctrlKey || e?.metaKey) })
              }, sending
                ? renderSvg([['circle', { cx: 12, cy: 12, r: 7 }]], 15, 2)
                : isBusyQueueMode
                  ? renderSvg([
                    'M3 7h7',
                    'M3 12h5',
                    'M3 17h5',
                    'M17 18V7',
                    'M13 11l4-4 4 4'
                  ], 15, 2)
                  : renderNativeIcon('arrow_upward', 16, ['M12 19V5', 'M5 12l7-7 7 7'], 2.2))));

      const winFrame = isWindowOpen ? computeWindowFrameMetrics(windowMode) : null;
      const winStyle = winFrame ? {
        left: `${winFrame.left}px`,
        top: `${winFrame.top}px`,
        width: `${winFrame.width}px`,
        height: `${winFrame.height}px`
      } : undefined;
      const entries = snapshot?.entries || [];

      return h('div', {
        className: 'agy-bc-backdrop',
        'data-testid': 'agy-browser-composer-backdrop',
        'data-passthrough': 'true',
        'data-dragging': dragModalLocked ? 'true' : undefined,
        onClick: e => {
          if (e?.target === e?.currentTarget) {
            if (Date.now() < suppressNextBackdropClickUntil) return;
            if (isWindowOpen) minimizeWindow();
            else closePanel();
          }
        }
      },
        isWindowOpen
          ? h('section', {
            className: 'agy-bc-win',
            role: 'region',
            'aria-label': titleText,
            'data-mode': windowMode,
            'data-testid': 'agy-browser-chat-window',
            style: winStyle,
            onPointerDown: focusHubIfNeeded,
            onClick: e => e?.stopPropagation?.()
          },
            windowMode === 'normal' && ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map(dir => h('div', {
              key: dir,
              className: 'agy-bc-resize',
              'data-dir': dir,
              'data-testid': `agy-browser-win-resize-${dir}`,
              onPointerDown: e => startWindowResize(dir, e),
              onMouseDown: e => startWindowResize(dir, e)
            })),
            h('header', {
              className: 'agy-bc-win-head',
              'data-testid': 'agy-browser-win-header',
              onPointerDown: startWindowDrag,
              onMouseDown: startWindowDrag,
              onDoubleClick: e => {
                if (e?.target?.closest?.('button,a,[data-no-drag="true"]')) return;
                setWindowMode(windowMode === 'maximized' ? 'normal' : 'maximized');
              }
            },
              h('div', { className: 'agy-bc-win-title' },
                h('span', { className: 'agy-bc-dot', 'data-tone': tone, 'aria-hidden': 'true' }),
                h('span', { className: 'agy-bc-win-titletext', title: titleText }, titleText),
                statusText && h('span', { className: 'agy-bc-win-state' }, statusText)),
              h('div', { className: 'agy-bc-win-actions', 'data-no-drag': 'true' },
                h('button', {
                  type: 'button',
                  className: 'agy-bc-win-btn',
                  'data-testid': 'agy-browser-composer-back-chat',
                  title: uiText('回到主对话', 'Open main chat'),
                  'aria-label': uiText('回到主对话', 'Open main chat'),
                  onClick: handleBackToChat
                }, renderNativeIcon('open_in_new', 15, [
                  'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
                  'M15 3h6v6',
                  'M10 14L21 3'
                ], 1.8)),
                h('button', {
                  type: 'button',
                  className: 'agy-bc-win-btn',
                  'data-testid': 'agy-browser-win-minimize',
                  title: uiText('最小化为底部胶囊', 'Minimize to bottom pill'),
                  'aria-label': uiText('最小化', 'Minimize'),
                  onClick: () => minimizeWindow()
                }, renderSvg(['M5 12h14'], 14, 2)),
                h('button', {
                  type: 'button',
                  className: 'agy-bc-win-btn',
                  'data-testid': 'agy-browser-win-maximize',
                  title: windowMode === 'maximized' ? uiText('还原小窗', 'Restore') : uiText('最大化', 'Maximize'),
                  'aria-label': windowMode === 'maximized' ? uiText('还原小窗', 'Restore') : uiText('最大化', 'Maximize'),
                  onClick: () => setWindowMode(windowMode === 'maximized' ? 'normal' : 'maximized')
                }, windowMode === 'maximized'
                  ? renderSvg(['M8 8h10v10H8z', 'M6 14H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v1'], 14, 1.8)
                  : renderSvg([['rect', { x: 5, y: 5, width: 14, height: 14, rx: 2 }]], 14, 1.8)),
                h('button', {
                  type: 'button',
                  className: 'agy-bc-win-btn',
                  'data-testid': 'agy-browser-composer-close',
                  title: uiText('关闭 (Esc)', 'Close (Esc)'),
                  'aria-label': uiText('关闭', 'Close'),
                  onClick: () => closePanel()
                }, renderNativeIcon('close', 15, ['M18 6L6 18', 'M6 6l12 12'], 1.9)))),
            h('div', { className: 'agy-bc-win-body-wrap' },
              h('div', {
                ref: feedBodyRef,
                className: 'agy-bc-win-body',
                'data-testid': 'agy-browser-win-messages',
                onScroll: e => {
                  const el = e?.target;
                  if (!el) return;
                  const nearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 64;
                  if (nearBottom !== pinnedToBottom) {
                    pinnedToBottom = nearBottom;
                    emitUi();
                  }
                }
              },
                entries.length > 0
                  ? entries.map(renderConversationEntry)
                  : h('div', { className: 'agy-bc-win-empty' }, uiText('暂无主对话消息，可以直接在下方提问', 'No messages yet. Ask below.'))),
              !pinnedToBottom && h('button', {
                type: 'button',
                className: 'agy-bc-scroll-down',
                'data-testid': 'agy-browser-win-scroll-bottom',
                title: uiText('回到底部', 'Scroll to bottom'),
                'aria-label': uiText('回到底部', 'Scroll to bottom'),
                onClick: () => {
                  pinnedToBottom = true;
                  if (feedBodyRef.current) {
                    try { feedBodyRef.current.scrollTop = feedBodyRef.current.scrollHeight || 0; } catch {}
                  }
                  emitUi();
                }
              }, renderSvg(['M12 5v14', 'M5 12l7 7 7-7'], 14, 2))),
            h('footer', { className: 'agy-bc-win-foot' },
              st.isWaiting && h('div', { className: 'agy-bc-waitbar', 'data-testid': 'agy-browser-win-waiting' },
                h('span', null, uiText('主对话正在等待确认或审批', 'Main chat is waiting for approval')),
                h('button', {
                  type: 'button',
                  className: 'agy-bc-waitbtn',
                  onClick: handleBackToChat
                }, uiText('去主对话确认', 'Open main chat'))),
              ...renderComposerStacks(false),
              renderComposerPill({ compactChrome: true })))
          : h('div', {
            className: 'agy-bc-dock',
            style: dockStyle || undefined,
            onPointerDown: focusHubIfNeeded,
            onClick: e => e?.stopPropagation?.()
          },
            ...renderComposerStacks(true),
            renderComposerPill({ compactChrome: false })));
    }

    function unmountTrigger() {
      if (triggerRoot) {
        try { triggerRoot.unmount(); } catch {}
        triggerRoot = null;
      }
      if (triggerHostEl) {
        try { triggerHostEl.remove(); } catch {}
        triggerHostEl = null;
      }
    }

    function unmountOverlay() {
      if (overlayRoot) {
        try { overlayRoot.unmount(); } catch {}
        overlayRoot = null;
      }
      if (overlayHostEl) {
        try { overlayHostEl.remove(); } catch {}
        overlayHostEl = null;
      }
    }

    function unmountBottomPill() {
      if (bottomRoot) {
        try { bottomRoot.unmount(); } catch {}
        bottomRoot = null;
      }
      if (bottomHostEl) {
        try { bottomHostEl.remove(); } catch {}
        bottomHostEl = null;
      }
    }

    function findTriggerSlot() {
      if (!doc) return null;
      const auxBtn = doc.querySelector?.('[data-testid="toggle-aux-sidebar"]');
      if (auxBtn?.parentElement && !auxBtn.closest?.('[data-agy-powertools-root]')) {
        return { parent: auxBtn.parentElement, before: auxBtn };
      }
      const toolbar = doc.querySelector?.('[data-testid="pane-titlebar-toolbar"]');
      if (toolbar) {
        const row = toolbar.lastElementChild?.matches?.('div:not([aria-hidden="true"])') ? toolbar.lastElementChild : toolbar;
        if (row) return { parent: row, before: null };
      }
      return null;
    }

    function mountTrigger() {
      if (!doc || !globalThis.ReactDOM?.createRoot || !h) return;
      const slot = findTriggerSlot();
      if (!slot?.parent) {
        unmountTrigger();
        return;
      }
      if (!triggerHostEl || triggerHostEl.parentElement !== slot.parent || !triggerHostEl.isConnected) {
        unmountTrigger();
        triggerHostEl = doc.createElement('span');
        triggerHostEl.dataset.agyPowertoolsRoot = 'browser-composer-trigger';
        slot.parent.insertBefore?.(triggerHostEl, slot.before || null);
        if (!triggerHostEl.parentElement) slot.parent.appendChild?.(triggerHostEl);
        triggerRoot = globalThis.ReactDOM.createRoot(triggerHostEl);
      }
      triggerRoot.render(h(TriggerPillView));
    }

    function mountOverlay() {
      if (!doc?.body || !globalThis.ReactDOM?.createRoot || !h) return;
      if (!overlayHostEl || !overlayHostEl.isConnected) {
        unmountOverlay();
        overlayHostEl = doc.createElement('div');
        overlayHostEl.dataset.agyPowertoolsRoot = 'browser-composer';
        doc.body.appendChild(overlayHostEl);
        overlayRoot = globalThis.ReactDOM.createRoot(overlayHostEl);
      }
      overlayRoot.render(h(ComposerOverlayView));
    }

    function mountBottomPill() {
      const wcv = getWcvBrowser();
      if (!doc?.body || !globalThis.ReactDOM?.createRoot || !h || wcv?.isThreeLayerStack !== true) {
        unmountBottomPill();
        return;
      }
      if (!bottomHostEl || !bottomHostEl.isConnected) {
        unmountBottomPill();
        bottomHostEl = doc.createElement('div');
        bottomHostEl.dataset.agyPowertoolsRoot = 'browser-composer-bottom';
        doc.body.appendChild(bottomHostEl);
        bottomRoot = globalThis.ReactDOM.createRoot(bottomHostEl);
      }
      bottomRoot.render(h(BottomFloatingPillView));
    }

    function reconcileUi() {
      if (disposed || !enabled) {
        clearAutoOpenTimer();
        clearFlushTimer();
        clearHiddenNativeBars();
        if (panelOpen) {
          panelOpen = false;
          stopDictation();
        }
        applyWcvOverlay(false);
        unmountTrigger();
        unmountOverlay();
        unmountBottomPill();
        return;
      }
      ensureStyle();
      const next = readEffectivePanelState();
      lastPanelState = next;
      const cid = next.cascadeId || String(env.currentId?.() || '');
      const statusInfo = computeConversationStatus(cid, next);
      updateUnreadTracking(cid, next, statusInfo);
      maybeFlushQueues(next);

      if (!next.isBrowser || !next.isOpen) {
        clearAutoOpenTimer();
        clearHiddenNativeBars();
        clearHoleInteraction({ releasePress: false });
        verifiedWcvTabKey = '';
        dismissedTabSigs.clear();
        if (panelOpen) {
          panelOpen = false;
          stopDictation();
        }
        applyWcvOverlay(false, next.tabKey);
        unmountTrigger();
        unmountOverlay();
        unmountBottomPill();
        emitUi();
        return;
      }

      syncNativeBrowserBarSuppression(true);
      maybeAutoOpen(next, cid);

      if (panelOpen) {
        applyWcvOverlay(true, next.tabKey, { forceModal: dragModalLocked, focus: false });
      }
      mountTrigger();
      mountBottomPill();
      if (panelOpen) {
        mountOverlay();
      } else {
        unmountOverlay();
      }
      emitUi();
    }

    function scheduleReconcile() {
      if (disposed || !enabled) return;
      if (typeof requestAnimationFrame === 'function') {
        if (rafSyncId) return;
        rafSyncId = requestAnimationFrame(() => {
          rafSyncId = 0;
          reconcileUi();
        });
      } else {
        reconcileUi();
      }
    }

    function isEditableTarget(el) {
      if (!el || typeof el.closest !== 'function') return false;
      if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') return true;
      return Boolean(el.closest('input, textarea, [contenteditable="true"], .monaco-editor, .xterm'));
    }

    const HOLE_SEL = '[data-browser-hole]:not([data-browser-hole="false"])';
    const ANY_HOLE_SEL = '[data-browser-hole]';
    const VIEWPORT_HINT_SEL = '[data-wcv-tab-key], [data-tab-key], [data-testid*="browser-view"], [data-testid*="browser-viewport"], [data-testid*="browser-canvas"], [data-testid*="browser-content"], [data-testid*="wcv"]';
    const OVERLAY_GUARD_SEL = '.agy-bc-win, .agy-bc-dock, .agy-bc-bottom-pill-row, [data-agy-powertools-root], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-select-popup]';
    const CONTROL_GUARD_SEL = 'button, a, input, textarea, select, label, [contenteditable="true"], [role="button"], [role="menuitem"], [role="tab"], [role="textbox"], [role="switch"], [role="checkbox"], [role="slider"], [data-testid="pane-titlebar-toolbar"], [data-testid="browser-address-input"], [data-testid="sidebar"], nav';
    const CDP_BUTTONS = ['left', 'middle', 'right', 'back', 'forward'];

    function cdpModifiers(e) {
      return (e?.altKey ? 1 : 0) | (e?.ctrlKey ? 2 : 0) | (e?.metaKey ? 4 : 0) | (e?.shiftKey ? 8 : 0);
    }

    function activeTwoLayerTabKey() {
      const wcv = getWcvBrowser();
      if (!wcv || wcv.isThreeLayerStack === true || typeof wcv.sendMouse !== 'function') return '';
      return String(verifiedWcvTabKey || wcvTabKey || overlayLock.tabKey || lastPanelState.tabKey || lastPanelState.tabId || '').trim();
    }

    function isTransparentSurface(el) {
      if (!el || typeof win?.getComputedStyle !== 'function') return true;
      try {
        const bg = String(win.getComputedStyle(el)?.backgroundColor || '').trim().toLowerCase();
        return !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' || bg === 'rgba(0,0,0,0)';
      } catch {
        return false;
      }
    }

    function pointInRect(cx, cy, r) {
      return Boolean(r && r.width > 0 && r.height > 0 && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);
    }

    function queryAllSafe(sel) {
      if (!doc || typeof doc.querySelectorAll !== 'function') {
        const single = doc?.querySelector?.(sel);
        return single ? [single] : [];
      }
      try {
        const list = [...(doc.querySelectorAll(sel) || [])];
        if (list.length) return list;
      } catch {}
      const single = doc?.querySelector?.(sel);
      return single ? [single] : [];
    }

    function resolvePaneViewportRect() {
      const vw = Number(win?.innerWidth || 0);
      const vh = Number(win?.innerHeight || 0);
      const splitPane = detectSplitBrowserPaneRect();
      const paneRect = (!lastPanelState.isMaximized && splitPane)
        ? splitPane
        : (vw > 0 && vh > 0 ? { left: 0, top: 0, right: vw, bottom: vh, width: vw, height: vh } : splitPane);
      if (!paneRect || !(paneRect.width >= 160) || !(paneRect.height >= 120)) return null;
      let headerBottom = paneRect.top;
      const chromeEls = queryAllSafe('[data-testid="pane-titlebar-toolbar"],[data-testid="browser-address-input"],[data-tab-id^="browser__"],[data-testid*="browser-toolbar"],[data-testid*="browser-header"]');
      for (const el of chromeEls) {
        const r = el?.getBoundingClientRect?.();
        if (!r || !(r.width > 0) || !(r.height > 0)) continue;
        if (r.right < paneRect.left + 8 || r.left > paneRect.right - 8) continue;
        if (r.top >= paneRect.top - 8 && r.bottom <= paneRect.top + 160) {
          headerBottom = Math.max(headerBottom, r.bottom);
        }
      }
      if (headerBottom <= paneRect.top + 4 && paneRect.top < 20) {
        headerBottom = paneRect.top + 42;
      }
      const height = paneRect.bottom - headerBottom;
      if (!(height >= 100)) return null;
      return {
        left: paneRect.left,
        top: headerBottom,
        right: paneRect.right,
        bottom: paneRect.bottom,
        width: paneRect.width,
        height
      };
    }

    function isInsideLeftMainChat(rawTarget, cx, paneRect) {
      if (lastPanelState.isMaximized) return false;
      const conv = rawTarget?.closest?.('[data-testid="conversation-view"]');
      if (!conv) return false;
      const cr = conv.getBoundingClientRect?.();
      if (!cr || !(cr.width > 0)) return false;
      if (paneRect && cr.right <= paneRect.left + 12) return true;
      return cx < cr.right && cr.width < Number(win?.innerWidth || 9999) * 0.85;
    }

    function findPassthroughHole(e) {
      if (disposed || !enabled || !panelOpen || dragModalLocked || !e) return null;
      const tabKey = activeTwoLayerTabKey();
      if (!tabKey) {
        passthroughDiag.lastMissReason = 'no-tab-key';
        return null;
      }
      const rawTarget = (typeof e.composedPath === 'function' && e.composedPath()?.[0]) || e.target;
      if (!rawTarget || typeof rawTarget.closest !== 'function') {
        passthroughDiag.lastMissReason = 'no-target';
        return null;
      }
      if (rawTarget.closest(OVERLAY_GUARD_SEL)) {
        passthroughDiag.lastMissReason = 'overlay-guard';
        return null;
      }
      if (rawTarget.closest(CONTROL_GUARD_SEL)) {
        passthroughDiag.lastMissReason = 'control-guard';
        return null;
      }
      const cx = Number(e.clientX);
      const cy = Number(e.clientY);
      const hasCoords = Number.isFinite(cx) && Number.isFinite(cy);

      // Tier 1: Direct click on or inside any [data-browser-hole]
      const directHole = rawTarget.closest(ANY_HOLE_SEL);
      if (directHole && typeof directHole.getBoundingClientRect === 'function') {
        const rect = directHole.getBoundingClientRect();
        if (rect && rect.width >= 80 && rect.height >= 80) {
          passthroughDiag.lastHitTier = 'tier1-direct-hole';
          passthroughDiag.lastTabKey = tabKey;
          passthroughDiag.lastMissReason = '';
          return { tabKey, hole: directHole, rect };
        }
      }

      if (!hasCoords) {
        passthroughDiag.lastMissReason = 'no-coords';
        return null;
      }

      // Tier 2: Any [data-browser-hole] in DOM containing (cx, cy) (also covers pointer-events:none on hole!)
      for (const hole of queryAllSafe(ANY_HOLE_SEL)) {
        const rect = hole?.getBoundingClientRect?.();
        if (!rect || !(rect.width >= 100) || !(rect.height >= 100) || !pointInRect(cx, cy, rect)) continue;
        const related = rawTarget === hole
          || (typeof hole.contains === 'function' && hole.contains(rawTarget))
          || (typeof rawTarget.contains === 'function' && rawTarget.contains(hole))
          || isTransparentSurface(rawTarget);
        if (related) {
          passthroughDiag.lastHitTier = 'tier2-hole-rect';
          passthroughDiag.lastTabKey = tabKey;
          passthroughDiag.lastMissReason = '';
          return { tabKey, hole, rect };
        }
      }

      // Tier 3: Explicit browser viewport marker element containing (cx, cy)
      for (const vp of queryAllSafe(VIEWPORT_HINT_SEL)) {
        if (!vp || vp.closest?.(OVERLAY_GUARD_SEL) || vp.closest?.(CONTROL_GUARD_SEL)) continue;
        const rect = vp.getBoundingClientRect?.();
        if (!rect || !(rect.width >= 100) || !(rect.height >= 100) || !pointInRect(cx, cy, rect)) continue;
        passthroughDiag.lastHitTier = 'tier3-viewport-hint';
        passthroughDiag.lastTabKey = tabKey;
        passthroughDiag.lastMissReason = '';
        return { tabKey, hole: vp, rect };
      }

      // Tier 4: Pane-geometry fallback when two-layer stack DOM has no [data-browser-hole] attribute
      const paneVp = resolvePaneViewportRect();
      if (paneVp && pointInRect(cx, cy, paneVp) && !isInsideLeftMainChat(rawTarget, cx, paneVp)) {
        const selfRect = typeof rawTarget.getBoundingClientRect === 'function' ? rawTarget.getBoundingClientRect() : null;
        const useSelf = Boolean(
          selfRect && selfRect.width >= 160 && selfRect.height >= 120
          && selfRect.left >= paneVp.left - 8 && selfRect.right <= paneVp.right + 8
          && selfRect.top >= paneVp.top - 8 && selfRect.bottom <= paneVp.bottom + 8
          && isTransparentSurface(rawTarget)
        );
        passthroughDiag.lastHitTier = useSelf ? 'tier4-self-transparent' : 'tier4-pane-viewport';
        passthroughDiag.lastTabKey = tabKey;
        passthroughDiag.lastMissReason = '';
        return { tabKey, hole: useSelf ? rawTarget : null, rect: useSelf ? selfRect : paneVp };
      }

      passthroughDiag.lastMissReason = 'outside-browser-viewport';
      return null;
    }

    function sendMouseSafe(tabKey, params) {
      const wcv = getWcvBrowser();
      if (typeof wcv?.sendMouse !== 'function' || !tabKey) return;
      passthroughDiag.sentCount += 1;
      passthroughDiag.lastTabKey = tabKey;
      passthroughDiag.lastPoint = { type: params.type, x: params.x, y: params.y };
      try {
        const res = wcv.sendMouse(tabKey, params, 'hub-css');
        if (res && typeof res.catch === 'function') {
          void res.catch(err => { passthroughDiag.lastError = String(err?.message || err); });
        }
      } catch (err) {
        passthroughDiag.lastError = String(err?.message || err);
      }
    }

    function flushPendingHoleMove() {
      if (holeMoveRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(holeMoveRafId);
        holeMoveRafId = 0;
      }
      const next = pendingHoleMove;
      pendingHoleMove = null;
      if (!next) return;
      sendMouseSafe(next.tabKey, next.params);
    }

    function queueHoleMove(tabKey, params) {
      pendingHoleMove = { tabKey, params };
      if (typeof requestAnimationFrame === 'function') {
        if (holeMoveRafId) return;
        holeMoveRafId = requestAnimationFrame(() => {
          holeMoveRafId = 0;
          flushPendingHoleMove();
        });
      } else {
        flushPendingHoleMove();
      }
    }

    function onHolePointerDown(e) {
      if (disposed || !enabled || !panelOpen || dragModalLocked || !e) return;
      const hit = findPassthroughHole(e);
      if (!hit) return;
      e.stopPropagation?.();
    }

    function onHoleClickSuppress(e) {
      if (Date.now() >= suppressHoleClickUntil) return;
      const hit = findPassthroughHole(e);
      if (!hit) return;
      e.preventDefault?.();
      e.stopPropagation?.();
    }

    function onHoleMouseDown(e) {
      if (disposed || !enabled || !panelOpen || dragModalLocked || !e) return;
      const hit = findPassthroughHole(e);
      if (!hit) {
        guestKeyFocus = false;
        return;
      }
      const x = Math.round((e.clientX || 0) - hit.rect.left);
      const y = Math.round((e.clientY || 0) - hit.rect.top);
      const button = CDP_BUTTONS[e.button] || 'left';
      const clickCount = Math.max(1, Math.min(3, Number(e.detail) || 1));
      flushPendingHoleMove();
      try {
        const activeEl = doc?.activeElement;
        if (activeEl && activeEl !== doc.body && typeof activeEl.blur === 'function') activeEl.blur();
      } catch {}
      guestKeyFocus = true;
      suppressHoleClickUntil = Date.now() + 350;
      activeHolePress = { tabKey: hit.tabKey, hole: hit.hole, rect: hit.rect, button, clickCount, lastX: x, lastY: y };
      e.preventDefault?.();
      e.stopPropagation?.();
      sendMouseSafe(hit.tabKey, {
        type: 'mousePressed',
        x,
        y,
        button,
        buttons: typeof e.buttons === 'number' ? e.buttons : 1,
        clickCount,
        modifiers: cdpModifiers(e)
      });
    }

    function onHoleMouseMove(e) {
      if (disposed || !enabled || !panelOpen || dragModalLocked || !e) return;
      if (activeHolePress) {
        const rect = (typeof activeHolePress.hole?.getBoundingClientRect === 'function'
          ? activeHolePress.hole.getBoundingClientRect()
          : null) || activeHolePress.rect;
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
        const x = Math.round((e.clientX || 0) - rect.left);
        const y = Math.round((e.clientY || 0) - rect.top);
        activeHolePress.lastX = x;
        activeHolePress.lastY = y;
        queueHoleMove(activeHolePress.tabKey, {
          type: 'mouseMoved',
          x,
          y,
          button: activeHolePress.button,
          buttons: typeof e.buttons === 'number' ? e.buttons : 1,
          modifiers: cdpModifiers(e)
        });
        return;
      }
      const hit = findPassthroughHole(e);
      if (!hit) return;
      const x = Math.round((e.clientX || 0) - hit.rect.left);
      const y = Math.round((e.clientY || 0) - hit.rect.top);
      queueHoleMove(hit.tabKey, {
        type: 'mouseMoved',
        x,
        y,
        button: 'none',
        buttons: typeof e.buttons === 'number' ? e.buttons : 0,
        modifiers: cdpModifiers(e)
      });
    }

    function onHoleMouseUp(e) {
      if (!activeHolePress) return;
      const press = activeHolePress;
      activeHolePress = null;
      flushPendingHoleMove();
      const rect = (typeof press.hole?.getBoundingClientRect === 'function'
        ? press.hole.getBoundingClientRect()
        : null) || press.rect;
      const x = rect ? Math.round((e?.clientX ?? 0) - rect.left) : (press.lastX || 0);
      const y = rect ? Math.round((e?.clientY ?? 0) - rect.top) : (press.lastY || 0);
      sendMouseSafe(press.tabKey, {
        type: 'mouseReleased',
        x,
        y,
        button: press.button,
        buttons: typeof e?.buttons === 'number' ? e.buttons : 0,
        clickCount: press.clickCount,
        modifiers: cdpModifiers(e)
      });
    }

    function onHoleWheel(e) {
      const hit = findPassthroughHole(e);
      if (!hit) return;
      const x = Math.round((e.clientX || 0) - hit.rect.left);
      const y = Math.round((e.clientY || 0) - hit.rect.top);
      const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? (hit.rect.height || 600) : 1;
      e.preventDefault?.();
      e.stopPropagation?.();
      sendMouseSafe(hit.tabKey, {
        type: 'mouseWheel',
        x,
        y,
        deltaX: Math.round((Number(e.deltaX) || 0) * scale),
        deltaY: Math.round((Number(e.deltaY) || 0) * scale),
        modifiers: cdpModifiers(e)
      });
    }

    function onHoleContextMenu(e) {
      const hit = findPassthroughHole(e);
      if (!hit) return;
      e.preventDefault?.();
      e.stopPropagation?.();
    }

    function onHolePaste(e) {
      if (!guestKeyFocus || disposed || !enabled || !panelOpen || dragModalLocked || !e) return;
      const activeEl = doc?.activeElement;
      if (activeEl && (isEditableTarget(activeEl) || activeEl.closest?.(OVERLAY_GUARD_SEL))) {
        guestKeyFocus = false;
        return;
      }
      const tabKey = activeTwoLayerTabKey();
      const wcv = getWcvBrowser();
      if (!tabKey || typeof wcv?.insertText !== 'function') return;
      const text = e.clipboardData?.getData?.('text/plain') || '';
      if (!text) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      try { void wcv.insertText(tabKey, text); } catch {}
    }

    function onHoleKeyUp(e) {
      if (!guestKeyFocus || disposed || !enabled || !panelOpen || dragModalLocked || !e) return;
      if (e.isComposing || e.keyCode === 229) return;
      const activeEl = doc?.activeElement;
      if (activeEl && (isEditableTarget(activeEl) || activeEl.closest?.(OVERLAY_GUARD_SEL))) {
        guestKeyFocus = false;
        return;
      }
      const tabKey = activeTwoLayerTabKey();
      const wcv = getWcvBrowser();
      if (!tabKey || typeof wcv?.sendKey !== 'function') return;
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'v') return;
      try {
        void wcv.sendKey(tabKey, {
          type: 'keyUp',
          key: String(e.key || ''),
          code: String(e.code || ''),
          windowsVirtualKeyCode: Number(e.keyCode) || 0,
          modifiers: cdpModifiers(e)
        });
      } catch {}
    }

    function onWindowBlurPassthrough() {
      if (activeHolePress || pendingHoleMove) {
        clearHoleInteraction({ releasePress: true });
      }
    }

    function onGlobalKeyDown(e) {
      if (disposed || !enabled || !e) return;
      const realTarget = (typeof e.composedPath === 'function' && e.composedPath()?.[0]) || e.target;
      if (
        e.altKey
        && !e.ctrlKey
        && !e.metaKey
        && !e.shiftKey
        && (e.key === '/' || e.code === 'Slash')
        && (panelOpen || !isEditableTarget(realTarget))
      ) {
        const cur = readEffectivePanelState();
        if (cur.isBrowser && cur.isOpen) {
          guestKeyFocus = false;
          e.preventDefault?.();
          e.stopPropagation?.();
          togglePanel();
          return;
        }
      }
      if (guestKeyFocus && panelOpen && !dragModalLocked && !e.isComposing && e.keyCode !== 229) {
        const activeEl = doc?.activeElement;
        if (isEditableTarget(realTarget) || isEditableTarget(activeEl) || realTarget?.closest?.(OVERLAY_GUARD_SEL)) {
          guestKeyFocus = false;
        } else {
          const tabKey = activeTwoLayerTabKey();
          const wcv = getWcvBrowser();
          if (tabKey && typeof wcv?.sendKey === 'function') {
            const key = String(e.key || '');
            const lower = key.toLowerCase();
            if ((e.ctrlKey || e.metaKey) && lower === 'v') return;
            const modifiers = cdpModifiers(e);
            const code = String(e.code || '');
            const vk = Number(e.keyCode) || 0;
            const isPrintable = key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;
            e.preventDefault?.();
            e.stopPropagation?.();
            try {
              if (isPrintable) {
                void wcv.sendKey(tabKey, { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text: key, unmodifiedText: key });
              } else {
                void wcv.sendKey(tabKey, { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers });
                if (key === 'Enter') {
                  void wcv.sendKey(tabKey, { type: 'char', key, code, windowsVirtualKeyCode: 13, modifiers, text: '\r', unmodifiedText: '\r' });
                }
              }
            } catch {}
            return;
          }
        }
      }
      if (panelOpen && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        if (!doc?.querySelector?.('[role="listbox"],[role="menu"],[data-select-popup]')) {
          e.preventDefault?.();
          e.stopPropagation?.();
          closePanel();
          return;
        }
      }
    }

    function onWindowPageHide() {
      if (panelOpen || overlayLock.portal) {
        closePanel();
      }
    }

    function installListeners() {
      if (listenersInstalled) return;
      listenersInstalled = true;
      doc?.addEventListener?.('keydown', onGlobalKeyDown, true);
      doc?.addEventListener?.('keyup', onHoleKeyUp, true);
      doc?.addEventListener?.('paste', onHolePaste, true);
      doc?.addEventListener?.('pointerdown', onHolePointerDown, true);
      doc?.addEventListener?.('mousedown', onHoleMouseDown, true);
      doc?.addEventListener?.('mousemove', onHoleMouseMove, true);
      doc?.addEventListener?.('click', onHoleClickSuppress, true);
      doc?.addEventListener?.('dblclick', onHoleClickSuppress, true);
      doc?.addEventListener?.('auxclick', onHoleClickSuppress, true);
      doc?.addEventListener?.('wheel', onHoleWheel, { capture: true, passive: false });
      doc?.addEventListener?.('contextmenu', onHoleContextMenu, true);
      win?.addEventListener?.('mouseup', onHoleMouseUp, true);
      win?.addEventListener?.('blur', onWindowBlurPassthrough);
      win?.addEventListener?.('pagehide', onWindowPageHide);
      win?.addEventListener?.('resize', scheduleReconcile);
      const st = env.adapter?.store?.();
      if (st?.subscribe) {
        try {
          unsubStore = st.subscribe(() => scheduleReconcile());
        } catch {}
      }
      const wcv = getWcvBrowser();
      if (typeof wcv?.onZOrderChanged === 'function') {
        try {
          unsubWcvZOrder = wcv.onZOrderChanged(evt => {
            if (!evt || typeof evt !== 'object') return;
            const key = String(evt.tabKey || '').trim();
            if (evt.zOrder === 1 && key) {
              wcvTabKey = key;
              verifiedWcvTabKey = key;
              elevatedTabKeys.add(wcvTabKey);
              scheduleReconcile();
            } else if (evt.zOrder === 0 && key) {
              if (evt.portalOverlayOpen || evt.overlayActive || overlayLock.portal || panelOpen) {
                wcvTabKey = key;
                verifiedWcvTabKey = key;
              } else if (key === wcvTabKey) {
                const cur = readEffectivePanelState();
                if (!cur.isOpen) {
                  wcvTabKey = '';
                  verifiedWcvTabKey = '';
                  scheduleReconcile();
                }
              }
            }
          });
        } catch {}
      }
      if (typeof wcv?.onGuestEvent === 'function') {
        try {
          unsubWcvGuest = wcv.onGuestEvent(evt => {
            if (!evt || typeof evt !== 'object') return;
            const key = String(evt.tabKey || '').trim();
            if ((evt.type === 'destroyed' || evt.type === 'closed' || evt.type === 'disposed') && key) {
              elevatedTabKeys.delete(key);
              if (key === wcvTabKey) wcvTabKey = '';
              if (key === verifiedWcvTabKey) verifiedWcvTabKey = '';
              scheduleReconcile();
            } else if (key) {
              wcvTabKey = key;
              verifiedWcvTabKey = key;
            }
          });
        } catch {}
      }
      if (typeof wcv?.onCursorChanged === 'function') {
        try {
          unsubWcvCursor = wcv.onCursorChanged(evt => {
            const key = String(evt?.tabKey || '').trim();
            if (key) {
              wcvTabKey = key;
              verifiedWcvTabKey = key;
            }
          });
        } catch {}
      }
      if (typeof MutationObserver === 'function' && doc?.body && !nativeBarObserver) {
        try {
          nativeBarObserver = new MutationObserver(records => {
            if (disposed || !enabled || !lastPanelState.isBrowser || !lastPanelState.isOpen) return;
            if (records.every(r => r.target?.closest?.('[data-agy-powertools-root]'))) return;
            const prevHidden = hiddenNativeBars.size;
            syncNativeBrowserBarSuppression(true);
            if (hiddenNativeBars.size !== prevHidden) emitUi();
          });
          nativeBarObserver.observe(doc.body, { childList: true, subtree: true });
        } catch {}
      }
    }

    function removeListeners() {
      if (!listenersInstalled) return;
      listenersInstalled = false;
      clearHoleInteraction({ releasePress: false });
      doc?.removeEventListener?.('keydown', onGlobalKeyDown, true);
      doc?.removeEventListener?.('keyup', onHoleKeyUp, true);
      doc?.removeEventListener?.('paste', onHolePaste, true);
      doc?.removeEventListener?.('pointerdown', onHolePointerDown, true);
      doc?.removeEventListener?.('mousedown', onHoleMouseDown, true);
      doc?.removeEventListener?.('mousemove', onHoleMouseMove, true);
      doc?.removeEventListener?.('click', onHoleClickSuppress, true);
      doc?.removeEventListener?.('dblclick', onHoleClickSuppress, true);
      doc?.removeEventListener?.('auxclick', onHoleClickSuppress, true);
      doc?.removeEventListener?.('wheel', onHoleWheel, { capture: true, passive: false });
      doc?.removeEventListener?.('contextmenu', onHoleContextMenu, true);
      win?.removeEventListener?.('mouseup', onHoleMouseUp, true);
      win?.removeEventListener?.('blur', onWindowBlurPassthrough);
      win?.removeEventListener?.('pagehide', onWindowPageHide);
      win?.removeEventListener?.('resize', scheduleReconcile);
      try { nativeBarObserver?.disconnect?.(); } catch {}
      nativeBarObserver = null;
      try { unsubStore?.(); } catch {}
      unsubStore = null;
      try { unsubWcvZOrder?.(); } catch {}
      unsubWcvZOrder = null;
      try { unsubWcvGuest?.(); } catch {}
      unsubWcvGuest = null;
      try { unsubWcvCursor?.(); } catch {}
      unsubWcvCursor = null;
    }

    function sync(nextOpts = {}) {
      if (disposed) return;
      const nextEnabled = nextOpts.enabled === true;
      const nextAutoOpen = nextOpts.autoOpen !== false;
      enabled = nextEnabled;
      autoOpen = nextAutoOpen;
      if (!autoOpen) clearAutoOpenTimer();
      if (enabled) {
        installListeners();
        reconcileUi();
      } else {
        removeListeners();
        reconcileUi();
      }
    }

    return {
      sync,
      open: openPanel,
      close: closePanel,
      toggle: togglePanel,
      minimize: minimizeWindow,
      setMode: setWindowMode,
      submit: submitDraft,
      get windowMode() { return windowMode; },
      get openState() { return panelOpen; },
      get panelState() { return { ...lastPanelState }; },
      debugPassthrough() {
        const wcv = getWcvBrowser();
        return {
          isThreeLayerStack: wcv?.isThreeLayerStack === true,
          panelOpen,
          dragModalLocked,
          guestKeyFocus,
          verifiedWcvTabKey,
          wcvTabKey,
          overlayLockTabKey: overlayLock.tabKey,
          lastPanelTabKey: lastPanelState.tabKey,
          activeTabKey: activeTwoLayerTabKey(),
          ...passthroughDiag
        };
      },
      queueFor(cid = lastPanelState.cascadeId || String(env.currentId?.() || '')) {
        return [...getQueue(cid)];
      },
      attachmentsFor(cid = lastPanelState.cascadeId || String(env.currentId?.() || '')) {
        return [...getAttachments(cid)];
      },
      dispose() {
        disposed = true;
        enabled = false;
        autoOpen = false;
        clearAutoOpenTimer();
        clearFlushTimer();
        clearFeedPoll();
        clearWindowDrag();
        clearHoleInteraction({ releasePress: true });
        if (copiedCodeTimer) { clearTimeout(copiedCodeTimer); copiedCodeTimer = 0; }
        if (rafSyncId && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafSyncId);
          rafSyncId = 0;
        }
        stopDictation();
        panelOpen = false;
        clearHiddenNativeBars();
        applyWcvOverlay(false);
        removeListeners();
        unmountTrigger();
        unmountOverlay();
        unmountBottomPill();
        styleEl?.remove?.();
        styleEl = null;
        uiListeners.clear();
        liveSnapshotsByCid.clear();
        expandedTools.clear();
        expandedThinks.clear();
        draftsByCid.clear();
        for (const list of attachmentsByCid.values()) revokeMediaList(list);
        attachmentsByCid.clear();
        for (const q of queuedByCid.values()) {
          for (const item of q) revokeMediaList(item?.media);
        }
        queuedByCid.clear();
        awaitingTurnStartByCid.clear();
        seenSigByCid.clear();
        prevRunningByCid.clear();
        unreadCids.clear();
        dismissedTabSigs.clear();
        elevatedTabKeys.clear();
        wcvTabKey = '';
        verifiedWcvTabKey = '';
      }
    };
  };
})();
