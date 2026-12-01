(() => {
  globalThis.__agyCreateChatTree = function createChatTree(env) {
    const h = globalThis.React?.createElement;
    const OUTSIDE = 'outside-of-project';
    const doc = typeof document !== 'undefined' ? document : null;
    const win = typeof window !== 'undefined' ? window : null;
    let disposed = false;
    let enabledMove = false;
    let enabledBtw = false;
    let enabledConvoDrop = false;
    let hydrated = false;
    let loading = false;
    let projectOverrides = {};
    let foldedSet = new Set();
    let detachedSet = new Set();
    const detaching = new Set();
    let archivedSet = new Set();
    let deletedSet = new Set();
    let btwMetaMap = {};
    let knownSideQuestions = new Set();
    let seededInitialSideQuestions = false;
    let unsubStore = null;
    let observer = null;
    let listenersInstalled = false;
    let rafId = 0;
    let autoScrollRaf = 0;
    let titleRefreshTimers = new Set();
    let styleEl = null;
    let dragPillEl = null;
    let highlightedComposerCard = null;
    let dragState = null;
    let suppressClickUntil = 0;
    let suppressOwnEscape = false;
    let inStoreSync = false;
    const mergingIds = new Set();

    const ui = (zh, en) => (typeof env.uiText === 'function' ? env.uiText(zh, en) : zh);

    function svgIcon(paths, { size = 16, className = 'shrink-0 text-secondary-foreground' } = {}) {
      if (!h) return undefined;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.75,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          className,
          'aria-hidden': 'true'
        },
        ...paths.map((d, idx) => h('path', { key: idx, d }))
      );
    }

    const detachBranchIcon = (size = 16) => svgIcon([
      'M6 3v12',
      'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      'M18 9a9 9 0 0 1-9 9'
    ], { size });

    const backParentIcon = (size = 16) => svgIcon([
      'M9 14l-4-4 4-4',
      'M5 10h10a4 4 0 0 1 4 4v5'
    ], { size });

    const mergeToParentIcon = (size = 16) => svgIcon([
      'M18 20V10',
      'M18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
      'M6 4v12',
      'M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
      'M6 8a6 6 0 0 0 6 6h6',
      'M15 11l3 3-3 3'
    ], { size });

    const removeFromProjectIcon = (size = 16) => svgIcon([
      'M2 7.5V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1',
      'M2 13h10',
      'M5 10l-3 3 3 3'
    ], { size });

    const moveToProjectIcon = (size = 16) => svgIcon([
      'M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1',
      'M2 13h10',
      'M9 10l3 3-3 3'
    ], { size });

    function ensureStyle() {
      if (styleEl || !doc?.head) return;
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-agy-chat-tree-style', '1');
      styleEl.textContent = `
        /* BaoCode-style /btw child conversation row:
           Main conversation stays 100% unchanged; /btw child sits directly below it,
           indented +16px further right than its parent row's title! */
        [data-sidebar-row-id][data-agy-btw-child="1"]:not(.pl-5)[data-agy-btw-project-row="1"] .agy-sidebar-row {
          margin-left: 22px !important;
          width: calc(100% - 22px) !important;
          padding-left: 24px !important;
        }
        [data-sidebar-row-id].pl-5[data-agy-btw-child="1"] .agy-sidebar-row {
          margin-left: 16px !important;
          width: calc(100% - 16px) !important;
          padding-left: 10px !important;
        }
        [data-sidebar-row-id][data-agy-btw-child="1"]:not(.pl-5):not([data-agy-btw-project-row="1"]) .agy-sidebar-row {
          margin-left: 16px !important;
          width: calc(100% - 16px) !important;
          padding-left: 8px !important;
        }
        [data-sidebar-row-id][data-agy-btw-child="1"] [data-testid="conversation-pin-button"] {
          display: none !important;
        }
        [data-sidebar-row-id][data-agy-btw-parent="1"]:not([style*="position"]) {
          position: relative;
        }
        [data-sidebar-row-id][data-agy-btw-parent="1"]:not([data-agy-btw-project-parent="1"]) .agy-sidebar-row {
          padding-left: 26px !important;
        }
        .agy-btw-fold-btn {
          position: absolute;
          left: 7px;
          top: 50%;
          transform: translateY(-50%);
          z-index: 4;
          width: 18px;
          height: 18px;
          padding: 0;
          border: 0;
          border-radius: 5px;
          background: transparent;
          color: var(--muted-foreground);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          pointer-events: auto;
          opacity: 0.56;
          transition: opacity 140ms ease, background-color 140ms ease, color 140ms ease;
        }
        [data-sidebar-row-id][data-agy-btw-parent="1"]:not([data-agy-btw-project-parent="1"]) .agy-btw-fold-btn {
          left: 5px;
        }
        [data-sidebar-row-id][data-agy-btw-parent="1"]:hover .agy-btw-fold-btn,
        .agy-btw-fold-btn[data-folded="1"] {
          opacity: 0.88;
        }
        .agy-btw-fold-btn:hover,
        .agy-btw-fold-btn:focus-visible {
          opacity: 1 !important;
          color: var(--foreground);
          background: color-mix(in srgb, var(--foreground) 8%, transparent);
          outline: none;
        }
        .agy-btw-fold-chev {
          width: 12px;
          height: 12px;
          flex-shrink: 0;
          transition: transform 150ms cubic-bezier(.22, 1, .36, 1);
        }
        .agy-sq-merge-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 26px;
          padding: 0 9px;
          border-radius: 7px;
          border: 1px solid color-mix(in srgb, var(--border, currentColor) 75%, transparent);
          background: color-mix(in srgb, var(--background, #ffffff) 92%, transparent);
          color: var(--foreground, inherit);
          font-size: 12px;
          font-weight: 500;
          line-height: 1;
          white-space: nowrap;
          cursor: pointer;
          transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
        }
        .agy-sq-merge-btn:hover:not(:disabled) {
          background: color-mix(in srgb, var(--primary, #2563eb) 10%, var(--background, #ffffff));
          border-color: color-mix(in srgb, var(--primary, #2563eb) 42%, transparent);
        }
        .agy-sq-merge-btn:disabled {
          opacity: 0.55;
          cursor: wait;
        }
        .agy-sq-merge-btn.agy-sq-merge-floating {
          position: absolute;
          top: 10px;
          right: 16px;
          z-index: 25;
          box-shadow: 0 2px 10px -3px rgba(0, 0, 0, 0.14);
          backdrop-filter: blur(8px);
        }
        .agy-btw-fold-btn[data-folded="1"] .agy-btw-fold-chev {
          transform: rotate(-90deg);
        }

        /* Sidebar Cross-Project & Composer Reference Drag Highlight & Cursor Pill */
        [data-agy-project-drop-target="1"] {
          box-shadow: inset 0 0 0 1.5px var(--primary) !important;
          background: color-mix(in srgb, var(--primary) 12%, var(--sidebar, transparent)) !important;
          color: var(--foreground) !important;
          border-radius: 8px !important;
          transition: background 90ms ease, box-shadow 90ms ease;
        }
        .surface-composer-card[data-agy-convo-drop-target="1"],
        [data-testid="agent-input-box"][data-agy-convo-drop-target="1"] {
          border-color: var(--primary, #3b82f6) !important;
          box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary, #3b82f6) 36%, transparent), 0 10px 28px -8px color-mix(in srgb, var(--primary, #3b82f6) 24%, transparent) !important;
          transition: border-color 90ms ease, box-shadow 90ms ease !important;
        }
        .agy-drag-move-pill {
          position: fixed;
          z-index: 10002;
          pointer-events: none;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          max-width: 260px;
          padding: 5px 10px;
          border-radius: 999px;
          background: var(--popover, var(--card));
          color: var(--foreground);
          border: 1px solid color-mix(in srgb, var(--primary) 50%, var(--border));
          box-shadow: 0 8px 22px rgba(0, 0, 0, 0.22);
          font-size: 12px;
          font-weight: 500;
          line-height: 1.25;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .agy-drag-move-pill-dot {
          width: 6px;
          height: 6px;
          border-radius: 999px;
          background: var(--primary);
          flex-shrink: 0;
        }
      `;
      doc.head.appendChild(styleEl);
    }

    function pushAdapterState() {
      const prevSync = inStoreSync;
      inStoreSync = true;
      try {
        env.adapter?.setBtwPersistenceHooks?.({
          onArchiveAside: (sqId, archived) => {
            if (archived) archivedSet.add(sqId);
            else archivedSet.delete(sqId);
            return env.request?.('chatTree.setAsideArchived', { conversationId: sqId, archived: Boolean(archived) });
          },
          onDeleteAside: (sqId, parentId) => {
            deletedSet.add(sqId);
            archivedSet.delete(sqId);
            delete btwMetaMap[sqId];
            return env.request?.('chatTree.deleteAside', { conversationId: sqId, parentConversationId: parentId || '' });
          }
        });
        env.adapter?.setBtwTreeState?.({
          foldedIds: [...foldedSet],
          detachedIds: [...detachedSet],
          archivedIds: [...archivedSet],
          deletedIds: [...deletedSet],
          btwMeta: btwMetaMap
        });
        if (enabledBtw) {
          env.adapter?.hydrateBtwSummaries?.(btwMetaMap);
        }
        if (enabledMove) {
          env.adapter?.applyProjectOverrides?.(projectOverrides);
        }
      } finally {
        inStoreSync = prevSync;
      }
    }

    async function toggleParentFolded(parentId, explicitFolded) {
      if (!parentId) return false;
      const nextFolded = typeof explicitFolded === 'boolean' ? explicitFolded : !foldedSet.has(parentId);
      if (nextFolded) foldedSet.add(parentId);
      else foldedSet.delete(parentId);
      pushAdapterState();
      decorateSidebarRows();
      try {
        await env.request?.('chatTree.setFolded', { parentConversationId: parentId, folded: nextFolded });
      } catch {}
      return nextFolded;
    }

    async function refreshBtwMetadataFromBackend() {
      if (disposed || !enabledBtw || typeof env.request !== 'function') return;
      try {
        const res = await env.request('chatTree.btwMeta', {});
        if (disposed || !res?.btwMeta) return;
        const nextMeta = {};
        for (const [k, v] of Object.entries({ ...btwMetaMap, ...res.btwMeta })) {
          if (!deletedSet.has(k) && !detachedSet.has(k)) nextMeta[k] = v;
        }
        btwMetaMap = nextMeta;
        env.adapter?.setBtwTreeState?.({ btwMeta: btwMetaMap });
        env.adapter?.hydrateBtwSummaries?.(btwMetaMap);
        scheduleDecorate();
      } catch {}
    }

    function scheduleBackendTitlePoll() {
      if (typeof setTimeout !== 'function') return;
      for (const delay of [1800, 4500, 9000]) {
        const timer = setTimeout(() => {
          titleRefreshTimers.delete(timer);
          void refreshBtwMetadataFromBackend();
        }, delay);
        titleRefreshTimers.add(timer);
      }
    }

    async function hydrate() {
      if (hydrated || loading || disposed || typeof env.request !== 'function') return;
      loading = true;
      try {
        const res = await env.request('chatTree.get', {});
        if (disposed) return;
        projectOverrides = res?.projectOverrides && typeof res.projectOverrides === 'object' ? { ...res.projectOverrides } : {};
        foldedSet = new Set(Array.isArray(res?.foldedAsides) ? res.foldedAsides : []);
        detachedSet = new Set(Array.isArray(res?.detachedAsides) ? res.detachedAsides : []);
        archivedSet = new Set(Array.isArray(res?.archivedAsides) ? res.archivedAsides : []);
        deletedSet = new Set(Array.isArray(res?.deletedAsides) ? res.deletedAsides : []);
        btwMetaMap = res?.btwMeta && typeof res.btwMeta === 'object' ? { ...res.btwMeta } : {};
        for (const id of deletedSet) delete btwMetaMap[id];
        for (const id of Object.keys(btwMetaMap)) knownSideQuestions.add(id);
        hydrated = true;
        pushAdapterState();
        scheduleDecorate();
        if (Object.values(btwMetaMap).some(m => !m?.hasBackendSummary)) {
          scheduleBackendTitlePoll();
        }
      } catch {
        hydrated = true;
      } finally {
        loading = false;
      }
    }

    function closeRightSideQuestionTab(sqId, parentId = '') {
      const st = env.adapter?.store?.();
      if (!st?.dispatch || !sqId) return;
      const state = st.getState?.() || {};
      const parents = new Set([parentId, env.currentId?.()].filter(Boolean));
      for (const key of Object.keys(state.sidePanelV2?.viewsByTreeKey || {})) {
        if (key.startsWith('cascadeId:')) parents.add(key.slice(10));
      }
      const tabId = `side_question__${sqId}`;
      for (const pid of parents) {
        const panelScope = { kind: 'cascadeId', cascadeId: pid };
        const view = state.sidePanelV2?.viewsByTreeKey?.[`cascadeId:${pid}`];
        const tabs = Array.isArray(view?.tabs) ? view.tabs : [];
        const hasSqTab = tabs.some(t => t?.id === tabId || t?.content?.sideQuestionView?.cascadeId === sqId);
        if (!hasSqTab) continue;
        const onlyTab = tabs.filter(t => t?.id !== tabId && t?.id !== 'side_question__draft').length === 0;
        try { st.dispatch({ type: 'sidePanelV2/closeTabs', payload: { panelScope, tabIds: [tabId] } }); } catch {}
        try { st.dispatch({ type: 'sidePanel/closeTabs', payload: { panelScope, tabIds: [tabId] } }); } catch {}
        if (onlyTab) {
          try { st.dispatch({ type: 'auxPane/setOpen', payload: { panelScope, isOpen: false } }); } catch {}
          try { st.dispatch({ type: 'sidePanel/setOpen', payload: { panelScope, isOpen: false } }); } catch {}
        }
      }
    }

    function handleStoreChange() {
      if (disposed || inStoreSync) return;
      inStoreSync = true;
      try {
        if (enabledMove && Object.keys(projectOverrides).length > 0) {
          env.adapter?.applyProjectOverrides?.(projectOverrides);
        }
        if (!enabledBtw) {
          scheduleDecorate();
          return;
        }
        env.adapter?.hydrateBtwSummaries?.(btwMetaMap);
        const snap = env.adapter?.btwTreeSnapshot?.();
        if (!snap) return;
        const allIds = Object.keys(snap.parentByChild || {});
        if (!seededInitialSideQuestions) {
          for (const id of allIds) knownSideQuestions.add(id);
          seededInitialSideQuestions = true;
          scheduleDecorate();
          return;
        }
        let newestChild = '';
        let newestParent = '';
        for (const id of allIds) {
          if (!knownSideQuestions.has(id)) {
            knownSideQuestions.add(id);
            const pid = snap.parentByChild[id] || '';
            if (pid) closeRightSideQuestionTab(id, pid);
            newestChild = id;
            newestParent = pid;
          }
        }
        if (newestChild && newestParent) {
          if (foldedSet.has(newestParent)) {
            void toggleParentFolded(newestParent, false);
          }
          scheduleBackendTitlePoll();
          const parentExec = env.adapter?.executionState?.(newestParent);
          const parentBusy = Boolean(parentExec && [2, 4].includes(parentExec.status));
          if (!parentBusy && env.currentId?.() === newestParent) {
            const pid = env.adapter?.conversationProjectId?.(newestParent) || '';
            void env.navigateToConversation?.(newestChild, pid && pid !== OUTSIDE ? pid : '');
          }
        }
        scheduleDecorate();
      } finally {
        inStoreSync = false;
      }
    }

    function ensureStoreSubscription() {
      if (unsubStore) return;
      const st = env.adapter?.store?.();
      if (typeof st?.subscribe === 'function') {
        unsubStore = st.subscribe(handleStoreChange);
      }
    }

    function createFoldChevronElement() {
      const ns = 'http://www.w3.org/2000/svg';
      if (typeof doc?.createElementNS === 'function') {
        const svg = doc.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 12 12');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', 'agy-btw-fold-chev');
        const p = doc.createElementNS(ns, 'path');
        p.setAttribute('d', 'M3 4.5L6 7.5L9 4.5');
        p.setAttribute('stroke', 'currentColor');
        p.setAttribute('stroke-width', '1.65');
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(p);
        return svg;
      }
      const fallback = doc.createElement('span');
      fallback.className = 'agy-btw-fold-chev';
      fallback.textContent = '▾';
      return fallback;
    }

    function clearParentFoldMarker(wrap) {
      wrap.removeAttribute('data-agy-btw-parent');
      wrap.removeAttribute('data-agy-btw-project-parent');
      wrap.removeAttribute('data-agy-btw-folded');
      const oldBtn = wrap.querySelector?.('[data-agy-btw-fold-btn="1"]');
      oldBtn?.remove?.();
    }

    function decorateSidebarRows() {
      if (!doc) return;
      const wrappers = doc.querySelectorAll('[data-sidebar-row-id]');
      if (!enabledBtw) {
        for (const wrap of wrappers) {
          wrap.removeAttribute('data-agy-btw-child');
          wrap.removeAttribute('data-agy-btw-project-row');
          clearParentFoldMarker(wrap);
        }
        return;
      }
      const snap = env.adapter?.btwTreeSnapshot?.() || { parentByChild: {}, childrenByParent: {} };
      for (const wrap of wrappers) {
        const cid = wrap.getAttribute('data-sidebar-row-id') || '';
        const parentId = cid ? snap.parentByChild?.[cid] : '';
        const secId = wrap.getAttribute('data-sidebar-section-id') || '';
        const folderId = wrap.getAttribute('data-sidebar-row-folder-id') || '';
        const isProjectRow = Boolean(folderId || (secId && secId !== 'standalone' && secId !== 'pinned' && secId !== 'all' && secId !== 'main-section-header' && !secId.startsWith('convgroup:')));
        if (parentId) {
          clearParentFoldMarker(wrap);
          wrap.setAttribute('data-agy-btw-child', '1');
          if (isProjectRow) wrap.setAttribute('data-agy-btw-project-row', '1');
          else wrap.removeAttribute('data-agy-btw-project-row');
          continue;
        }
        wrap.removeAttribute('data-agy-btw-child');
        wrap.removeAttribute('data-agy-btw-project-row');
        const children = cid ? snap.childrenByParent?.[cid] : null;
        if (Array.isArray(children) && children.length > 0) {
          const isFolded = foldedSet.has(cid);
          wrap.setAttribute('data-agy-btw-parent', '1');
          wrap.setAttribute('data-agy-btw-folded', isFolded ? '1' : '0');
          if (isProjectRow) wrap.setAttribute('data-agy-btw-project-parent', '1');
          else wrap.removeAttribute('data-agy-btw-project-parent');
          let btn = wrap.querySelector?.('[data-agy-btw-fold-btn="1"]');
          if (!btn) {
            btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'agy-btw-fold-btn';
            btn.setAttribute('data-agy-btw-fold-btn', '1');
            btn.setAttribute('data-testid', 'agy-btw-fold-btn');
            btn.append(createFoldChevronElement());
            btn.addEventListener('pointerdown', ev => { ev?.stopPropagation?.(); });
            btn.addEventListener('click', ev => {
              ev?.preventDefault?.();
              ev?.stopPropagation?.();
              const targetCid = wrap.getAttribute('data-sidebar-row-id') || cid;
              void toggleParentFolded(targetCid);
            });
            if (typeof wrap.appendChild === 'function') wrap.appendChild(btn);
            else wrap.append?.(btn);
          }
          const tip = isFolded
            ? ui(`展开 ${children.length} 条侧边对话`, `Expand ${children.length} side chats`)
            : ui(`收起 ${children.length} 条侧边对话`, `Collapse ${children.length} side chats`);
          btn.setAttribute('data-folded', isFolded ? '1' : '0');
          btn.setAttribute('aria-expanded', isFolded ? 'false' : 'true');
          btn.setAttribute('aria-label', tip);
          btn.title = tip;
        } else {
          clearParentFoldMarker(wrap);
        }
      }
    }

    function findSideQuestionParentFromStore(sqId) {
      if (!sqId) return '';
      const snap = env.adapter?.btwTreeSnapshot?.() || {};
      if (snap.parentByChild?.[sqId]) return snap.parentByChild[sqId];
      if (btwMetaMap[sqId]?.parentId) return btwMetaMap[sqId].parentId;
      const state = env.adapter?.store?.()?.getState?.() || {};
      const views = state.sidePanelV2?.viewsByTreeKey || {};
      for (const view of Object.values(views)) {
        const tabs = [...(view?.tabs || []), ...((view?.closedTabs || []).map(t => t?.tab))];
        for (const tab of tabs) {
          if (tab?.content?.type === 'sideQuestionView' && tab.content.sideQuestionView?.cascadeId === sqId) {
            return tab.content.sideQuestionView.parentCascadeId || '';
          }
        }
      }
      return '';
    }

    function findActiveSideQuestionInAuxPane() {
      const state = env.adapter?.store?.()?.getState?.() || {};
      const views = state.sidePanelV2?.viewsByTreeKey || {};
      const curId = env.currentId?.() || '';
      const keys = curId ? [`cascadeId:${curId}`, ...Object.keys(views)] : Object.keys(views);
      const seen = new Set();
      for (const key of keys) {
        if (seen.has(key)) continue;
        seen.add(key);
        const view = views[key];
        const tabs = Array.isArray(view?.tabs) ? view.tabs : [];
        if (!tabs.length) continue;
        const activeTab = tabs.find(t => t?.id && t.id === view.activeTabId)
          || tabs.find(t => t?.content?.type === 'sideQuestionView');
        if (activeTab?.content?.type === 'sideQuestionView') {
          const sq = activeTab.content.sideQuestionView || {};
          if (sq.cascadeId && sq.parentCascadeId) {
            return { sqId: sq.cascadeId, parentId: sq.parentCascadeId };
          }
        }
      }
      return null;
    }

    function isConversationRunning(conversationId) {
      if (!conversationId) return false;
      const exec = env.adapter?.executionState?.(conversationId);
      if (exec && [2, 4].includes(exec.status)) return true;
      const sum = env.adapter?.store?.()?.getState?.()?.trajectorySummaries?.summaries?.[conversationId];
      return Boolean(sum && !sum.killed && (sum.notFullyIdle || sum.status === 2 || sum.status === 4));
    }

    function createMergeButtonElement(sqId, parentId, { floating = false } = {}) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = floating ? 'agy-sq-merge-btn agy-sq-merge-floating' : 'agy-sq-merge-btn';
      btn.setAttribute('data-agy-sq-merge-btn', '1');
      btn.setAttribute('data-agy-sq-id', sqId);
      btn.setAttribute('data-agy-parent-id', parentId);
      btn.setAttribute('data-testid', 'agy-sq-merge-main-btn');
      const tip = ui('将当前侧边对话的问答内容合并发送给主对话', 'Merge this side question into the main conversation');
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
      const ns = 'http://www.w3.org/2000/svg';
      const svg = typeof doc.createElementNS === 'function' ? doc.createElementNS(ns, 'svg') : doc.createElement('svg');
      svg.setAttribute('width', '13');
      svg.setAttribute('height', '13');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      for (const d of ['M6 4v12', 'M6 8a6 6 0 0 0 6 6h6', 'M15 11l3 3-3 3']) {
        const p = typeof doc.createElementNS === 'function' ? doc.createElementNS(ns, 'path') : doc.createElement('path');
        p.setAttribute('d', d);
        svg.appendChild(p);
      }
      const label = doc.createElement('span');
      label.textContent = ui('合并到主对话', 'Merge to Main');
      btn.append(svg, label);
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const curSq = btn.getAttribute('data-agy-sq-id') || '';
        const curParent = btn.getAttribute('data-agy-parent-id') || '';
        if (!curSq || !curParent) return;
        btn.disabled = true;
        void mergeSideConversationToParent(curSq, curParent).finally(() => {
          btn.disabled = false;
        });
      });
      return btn;
    }

    function removeInjectedMergeButtons(keepSet = new Set()) {
      if (!doc?.querySelectorAll) return;
      for (const btn of doc.querySelectorAll('[data-agy-sq-merge-btn="1"]')) {
        if (!keepSet.has(btn)) btn.remove?.();
      }
    }

    function decorateSideQuestionMergeControls() {
      if (!doc || disposed) return;
      const keep = new Set();

      // 1. Native right-side Side Question panel (works even when btwSubtree is disabled)
      const auxSq = findActiveSideQuestionInAuxPane();
      if (auxSq?.sqId && auxSq?.parentId) {
        const sqPanel = doc.querySelector?.('[data-testid*="side-question"]')
          || [...(doc.querySelectorAll?.('button') || [])].find(b => {
            const lbl = `${b.getAttribute?.('aria-label') || ''} ${b.getAttribute?.('data-agy-original-aria-label') || ''} ${b.textContent || ''}`;
            return /Promote to [Cc]onversation|提升为正式会话|Stop [Ss]ide [Qq]uestion|停止侧边对话/.test(lbl);
          })?.parentElement
          || null;
        if (sqPanel) {
          const promoteBtn = [...(sqPanel.querySelectorAll?.('button') || [])].find(b => {
            const lbl = `${b.getAttribute?.('aria-label') || ''} ${b.getAttribute?.('data-agy-original-aria-label') || ''} ${b.textContent || ''}`;
            return /Promote to [Cc]onversation|提升为正式会话|Stop [Ss]ide [Qq]uestion|停止侧边对话/.test(lbl);
          });
          const host = promoteBtn?.parentElement || sqPanel;
          let btn = host.querySelector?.(':scope > [data-agy-sq-merge-btn="1"]') || host.querySelector?.('[data-agy-sq-merge-btn="1"]');
          if (!btn) {
            btn = createMergeButtonElement(auxSq.sqId, auxSq.parentId, { floating: !promoteBtn });
            if (promoteBtn && promoteBtn.parentElement === host && typeof host.insertBefore === 'function') {
              host.insertBefore(btn, promoteBtn);
            } else {
              host.appendChild?.(btn);
            }
          } else {
            btn.setAttribute('data-agy-sq-id', auxSq.sqId);
            btn.setAttribute('data-agy-parent-id', auxSq.parentId);
          }
          keep.add(btn);
        }
      }

      // 2. Full-screen /btw sub-chat opened in main conversation view
      const curId = env.currentId?.() || '';
      const curParent = curId ? findSideQuestionParentFromStore(curId) : '';
      if (curId && curParent && curParent !== curId && !detachedSet.has(curId)) {
        const view = doc.querySelector?.('[data-testid="conversation-view"]');
        if (view) {
          if (view.style && !view.style.position) view.style.position = 'relative';
          let btn = view.querySelector?.(':scope > [data-agy-sq-merge-btn="1"]');
          if (!btn) {
            btn = createMergeButtonElement(curId, curParent, { floating: true });
            view.appendChild?.(btn);
          } else {
            btn.setAttribute('data-agy-sq-id', curId);
            btn.setAttribute('data-agy-parent-id', curParent);
          }
          keep.add(btn);
        }
      }

      removeInjectedMergeButtons(keep);
    }

    function scheduleDecorate() {
      if (disposed || !doc || rafId) return;
      let ranSync = false;
      const sched = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
      const id = sched(() => {
        ranSync = true;
        rafId = 0;
        if (!disposed) {
          decorateSidebarRows();
          decorateSideQuestionMergeControls();
        }
      });
      if (!ranSync) rafId = id;
    }

    async function moveConversation(conversationId, targetProjectId) {
      if (!conversationId) return false;
      const normalized = !targetProjectId || targetProjectId === 'standalone' || targetProjectId === OUTSIDE
        ? OUTSIDE
        : String(targetProjectId).trim();
      const prev = env.adapter?.conversationProjectId?.(conversationId) || OUTSIDE;
      if (prev === normalized && projectOverrides[conversationId] === normalized) return true;

      if (isConversationRunning(conversationId)) {
        env.notify?.({
          title: ui('会话正在运行中', 'Conversation is running'),
          message: ui('请等待当前回复完成后再移出或切换项目。', 'Wait for the current response to finish before moving this conversation.'),
          tag: 'agy-move-project-busy'
        });
        return false;
      }

      const projects = env.adapter?.movableProjects?.() || [];
      const targetProject = normalized === OUTSIDE ? null : projects.find(p => p.id === normalized);
      const targetFolderUri = targetProject?.kind === 'folder' && typeof targetProject?.folderUri === 'string' && targetProject.folderUri.startsWith('file://')
        ? targetProject.folderUri
        : '';

      const prevOverrides = projectOverrides;
      projectOverrides = { ...projectOverrides, [conversationId]: normalized };
      try {
        env.adapter?.applySingleProjectMove?.(conversationId, normalized);
      } catch {}

      if (env.currentId?.() === conversationId) {
        const r = env.adapter?.router?.();
        if (typeof r?.navigate === 'function') {
          try {
            await r.navigate({
              to: '/c/$cascadeId',
              params: { cascadeId: conversationId },
              search: normalized === OUTSIDE ? {} : { project: normalized },
              replace: true
            });
          } catch {}
        }
      }

      try {
        const rpcPayload = { conversationId, projectId: normalized };
        if (targetFolderUri) rpcPayload.folderUri = targetFolderUri;
        await env.request?.('chatTree.moveProject', rpcPayload);
        const targetLabel = normalized === OUTSIDE
          ? ui('不属于任何项目', 'No Project')
          : (targetProject?.name || normalized);
        env.notify?.({
          title: normalized === OUTSIDE
            ? ui('已移出项目', 'Removed from project')
            : ui(`已移动到「${targetLabel}」`, `Moved to "${targetLabel}"`),
          message: normalized === OUTSIDE
            ? ui('已移到独立「会话」区并解除本地工作区绑定（如原工作区仍在缓存中，重启后彻底生效）。', 'Moved to standalone Conversations and unbound local workspace (restart if old workspace remains cached).')
            : '',
          tag: 'agy-move-project-ok'
        });
        return true;
      } catch (err) {
        projectOverrides = prevOverrides;
        try { env.adapter?.applySingleProjectMove?.(conversationId, prev); } catch {}
        if (env.currentId?.() === conversationId) {
          const r = env.adapter?.router?.();
          if (typeof r?.navigate === 'function') {
            try {
              await r.navigate({
                to: '/c/$cascadeId',
                params: { cascadeId: conversationId },
                search: prev === OUTSIDE ? {} : { project: prev },
                replace: true
              });
            } catch {}
          }
        }
        env.notify?.({
          title: ui('移动会话失败', 'Failed to move conversation'),
          message: err?.message || '',
          tag: 'agy-move-project-err'
        });
        return false;
      }
    }

    async function archiveSideConversation(sqId, archived = true) {
      if (!sqId) return false;
      const snap = env.adapter?.btwTreeSnapshot?.() || {};
      const parentId = snap.parentByChild?.[sqId] || btwMetaMap[sqId]?.parentId || '';
      const nextArch = Boolean(archived), wasArchived = archivedSet.has(sqId);
      try {
        if (nextArch) archivedSet.add(sqId);
        else archivedSet.delete(sqId);
        await env.adapter?.archiveBtwConversation?.(sqId, nextArch);
        if (nextArch) closeRightSideQuestionTab(sqId, parentId);
        pushAdapterState();
        await env.request?.('chatTree.setAsideArchived', { conversationId: sqId, archived: nextArch }).catch(() => {});
        scheduleDecorate();
        env.notify?.({
          title: nextArch
            ? ui('已归档侧边对话', 'Archived side chat')
            : ui('已恢复侧边对话', 'Restored side chat'),
          tag: 'agy-btw-archive-ok'
        });
        return true;
      } catch (err) {
        if (wasArchived) archivedSet.add(sqId);
        else archivedSet.delete(sqId);
        pushAdapterState();
        env.notify?.({
          title: nextArch
            ? ui('归档侧边对话失败', 'Failed to archive side chat')
            : ui('恢复侧边对话失败', 'Failed to restore side chat'),
          message: err?.message || '',
          tag: 'agy-btw-archive-err'
        });
        return false;
      }
    }

    async function deleteSideConversation(sqId) {
      if (!sqId) return false;
      const snap = env.adapter?.btwTreeSnapshot?.() || {};
      const parentId = snap.parentByChild?.[sqId] || btwMetaMap[sqId]?.parentId || '';
      try {
        closeRightSideQuestionTab(sqId, parentId);
        deletedSet.add(sqId);
        archivedSet.delete(sqId);
        delete btwMetaMap[sqId];
        await env.adapter?.deleteBtwConversation?.(sqId, parentId);
        pushAdapterState();
        await env.request?.('chatTree.deleteAside', { conversationId: sqId, parentConversationId: parentId }).catch(() => {});
        scheduleDecorate();
        env.notify?.({
          title: ui('已删除侧边对话', 'Deleted side chat'),
          tag: 'agy-btw-delete-ok'
        });
        return true;
      } catch (err) {
        env.notify?.({
          title: ui('删除侧边对话失败', 'Failed to delete side chat'),
          message: err?.message || '',
          tag: 'agy-btw-delete-err'
        });
        return false;
      }
    }

    function formatMergePayload(title, turns, { truncated = false } = {}) {
      const safeTitle = String(title || '').replace(/\s+/g, ' ').trim();
      const header = safeTitle
        ? ui(`[来自侧边对话「${safeTitle}」的讨论结果]`, `[Merged from Side Question "${safeTitle}"]`)
        : ui('[来自侧边对话的讨论结果]', '[Merged from Side Question]');
      const blocks = [];
      for (const turn of turns) {
        const text = String(turn?.text || '').trim();
        if (!text) continue;
        const label = turn.role === 'user'
          ? ui('**提问**', '**Question**')
          : ui('**结论 / 回复**', '**Answer / Findings**');
        blocks.push(`${label}\n${text}`);
      }
      if (truncated) {
        blocks.push(ui('（注：侧边对话较长，以上仅保留最近的核心问答内容）', '(Note: side question was long; only the most recent core turns are included above)'));
      }
      const footer = ui(
        '请直接结合以上侧边对话中的信息与结论继续主对话。',
        'Please incorporate the side question findings above and continue the main conversation.'
      );
      return `${header}\n\n${blocks.join('\n\n')}\n\n${footer}`;
    }

    async function mergeSideConversationToParent(sqId, explicitParentId = '') {
      const cid = String(sqId || '').trim();
      if (!cid || mergingIds.has(cid)) return false;
      const parentId = String(explicitParentId || findSideQuestionParentFromStore(cid) || '').trim();
      if (!parentId || parentId === cid) {
        env.notify?.({
          title: ui('未找到对应的主对话', 'Parent main conversation not found'),
          tag: 'agy-btw-merge-err'
        });
        return false;
      }
      if (isConversationRunning(cid)) {
        env.notify?.({
          title: ui('侧边对话仍在生成中', 'Side question is still running'),
          message: ui('请等回复完成后再合并到主对话。', 'Wait for the side question to finish before merging.'),
          tag: 'agy-btw-merge-busy'
        });
        return false;
      }
      mergingIds.add(cid);
      try {
        const snap = env.adapter?.btwTreeSnapshot?.() || {};
        const summaries = env.adapter?.store?.()?.getState?.()?.trajectorySummaries?.summaries || {};
        const title = String(
          summaries[cid]?.annotations?.title
          || snap.titlesByChild?.[cid]
          || btwMetaMap[cid]?.title
          || summaries[cid]?.summary
          || ''
        ).replace(/\s+/g, ' ').trim();

        let turns = [];
        let truncated = false;
        try {
          const res = await env.request?.('chatTree.readMergeContext', { conversationId: cid, maxChars: 12000 });
          if (Array.isArray(res?.turns) && res.turns.length) {
            turns = res.turns;
            truncated = Boolean(res.truncated);
          }
        } catch {}

        if (!turns.length && typeof env.adapter?.fetchConversationSnapshot === 'function') {
          try {
            const liveSnap = await env.adapter.fetchConversationSnapshot(cid);
            const entries = Array.isArray(liveSnap?.entries) ? liveSnap.entries : [];
            const qa = [];
            for (const entry of entries) {
              if (entry?.kind === 'user' && entry.text) qa.push({ role: 'user', text: String(entry.text).trim() });
              else if (entry?.kind === 'assistant' && entry.text) qa.push({ role: 'assistant', text: String(entry.text).trim() });
            }
            if (qa.length) turns = qa.slice(-6);
          } catch {}
        }

        if (!turns.length) {
          env.notify?.({
            title: ui('侧边对话暂无可合并内容', 'No side question content to merge'),
            tag: 'agy-btw-merge-empty'
          });
          return false;
        }

        const payload = formatMergePayload(title, turns, { truncated });
        const sent = await env.adapter?.sendChatMessage?.(parentId, payload);
        if (!sent) {
          throw new Error(ui('向主对话发送合并消息失败', 'Could not send merged message to main conversation'));
        }

        closeRightSideQuestionTab(cid, parentId);
        const parentPid = env.adapter?.conversationProjectId?.(parentId) || '';
        try {
          await env.navigateToConversation?.(parentId, parentPid && parentPid !== OUTSIDE ? parentPid : '');
        } catch {}
        env.notify?.({
          title: ui('已合并到主对话', 'Merged into main chat'),
          message: ui(`已将 ${turns.filter(t => t.role === 'user').length || 1} 轮侧边问答发送至主对话`, 'Sent side question context to main conversation'),
          tag: 'agy-btw-merge-ok'
        });
        return true;
      } catch (err) {
        env.notify?.({
          title: ui('合并到主对话失败', 'Failed to merge into main chat'),
          message: err?.message || '',
          tag: 'agy-btw-merge-err'
        });
        return false;
      } finally {
        mergingIds.delete(cid);
      }
    }

    async function detachSideConversation(sqId) {
      if (disposed || !enabledBtw || detachedSet.has(sqId) || detaching.has(sqId)) return;
      const snap = env.adapter?.btwTreeSnapshot?.() || {};
      const parentId = snap.parentByChild?.[sqId] || '';
      const parentProjectId = parentId ? env.adapter?.conversationProjectId?.(parentId) : '';
      const projectId = parentProjectId && parentProjectId !== OUTSIDE ? parentProjectId : '';
      detaching.add(sqId);
      try {
        const res = await env.adapter?.detachBtwConversation?.(sqId, parentId);
        const newConversationId = res?.newConversationId;
        if (!newConversationId) throw new Error(ui('未能创建独立会话', 'No conversation was detached'));
        detachedSet.add(sqId);
        pushAdapterState();
        const saved = await env.request('chatTree.detachAside', {
          conversationId: sqId,
          ...(projectId ? { newConversationId, projectId } : {})
        });
        if (saved?.projectId) {
          projectOverrides = { ...projectOverrides, [newConversationId]: saved.projectId };
          try { env.adapter?.applySingleProjectMove?.(newConversationId, saved.projectId); } catch {}
        }
        await env.navigateToConversation?.(newConversationId, saved?.projectId || '');
        scheduleDecorate();
        env.notify?.({
          title: ui('已独立为主对话', 'Detached as standalone conversation'),
          tag: 'agy-btw-detach-ok'
        });
      } catch (err) {
        env.notify?.({
          title: ui('独立侧边对话失败', 'Failed to detach side chat'),
          message: err?.message || '',
          tag: 'agy-btw-detach-err'
        });
      } finally {
        detaching.delete(sqId);
      }
    }

    // --- Geometry-based Sidebar Cross-Project Drag-and-Drop ---
    // Antigravity mounts a fullscreen <div data-testid="pointer-drag-shield" style="z-index:9999">
    // and sets pointer-events:none on the virtual list during drag, so hit-testing uses pure bounding boxes.
    function hideDragPill() {
      dragPillEl?.remove?.();
      dragPillEl = null;
    }

    function showDragPill(x, y, text) {
      if (!doc?.body) return;
      if (!dragPillEl) {
        dragPillEl = doc.createElement('div');
        dragPillEl.className = 'agy-drag-move-pill';
        dragPillEl.setAttribute('data-testid', 'agy-drag-move-pill');
        const dot = doc.createElement('span');
        dot.className = 'agy-drag-move-pill-dot';
        const label = doc.createElement('span');
        label.setAttribute('data-agy-pill-text', '1');
        label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        dragPillEl.append(dot, label);
        doc.body.appendChild(dragPillEl);
      }
      const labelEl = dragPillEl.querySelector?.('[data-agy-pill-text="1"]');
      if (labelEl && labelEl.textContent !== text) labelEl.textContent = text;
      const vw = win?.innerWidth || 1280;
      const vh = win?.innerHeight || 800;
      const left = Math.min(Math.max(8, x + 14), Math.max(8, vw - 248));
      const top = Math.min(Math.max(8, y - 16), Math.max(8, vh - 40));
      dragPillEl.style.left = `${Math.round(left)}px`;
      dragPillEl.style.top = `${Math.round(top)}px`;
    }

    function setComposerDropHighlight(card) {
      if (highlightedComposerCard === card) return;
      if (highlightedComposerCard) {
        highlightedComposerCard.removeAttribute?.('data-agy-convo-drop-target');
      }
      highlightedComposerCard = card || null;
      if (highlightedComposerCard) {
        highlightedComposerCard.setAttribute?.('data-agy-convo-drop-target', '1');
      }
    }

    function clearDropHighlight() {
      setComposerDropHighlight(null);
      if (doc) {
        for (const el of doc.querySelectorAll('[data-agy-project-drop-target="1"]')) {
          el.removeAttribute('data-agy-project-drop-target');
        }
      }
      hideDragPill();
    }

    function stopAutoScroll() {
      if (autoScrollRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(autoScrollRaf);
        else clearTimeout(autoScrollRaf);
        autoScrollRaf = 0;
      }
    }

    function resolveDropTargetByGeometry(x, y, state) {
      if (!doc) return null;
      const sidebarEl = state.scrollEl
        || doc.querySelector?.('[data-testid="conversation-list-sidebar"]')
        || doc.querySelector?.('[role="navigation"][aria-label="Sidebar"], [role="navigation"][data-agy-original-aria-label="Sidebar"]');
      if (sidebarEl?.getBoundingClientRect) {
        const sb = sidebarEl.getBoundingClientRect();
        if (sb.width > 0 && sb.height > 0) {
          if (x < sb.left - 20 || x > sb.right + 28 || y < sb.top - 8 || y > sb.bottom + 8) {
            return null;
          }
        }
      }

      const projects = env.adapter?.movableProjects?.() || [];
      const projNameById = new Map(projects.map(p => [p.id, p.name || p.id]));
      const esc = val => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(val) : val.replace(/["\\]/g, '\\$&'));

      for (const hdr of doc.querySelectorAll('[data-testid="project-header"]')) {
        const r = hdr.getBoundingClientRect?.();
        if (!r || r.width <= 0 || r.height <= 0 || y < r.top || y > r.bottom) continue;
        const pid = env.adapter?.projectIdFromElement?.(hdr)
          || hdr.closest?.('[data-sidebar-section-drop-id]')?.getAttribute?.('data-sidebar-section-drop-id')
          || '';
        if (!pid || pid === 'standalone' || pid === 'pinned' || pid === 'all' || pid === 'main-section-header') continue;
        if (pid === state.sourceProjectId) return null;
        const label = projNameById.get(pid) || hdr.getAttribute?.('data-project-label') || hdr.textContent?.trim() || pid;
        return { projectId: pid, highlightEl: hdr, label };
      }

      for (const sh of doc.querySelectorAll('[data-section-id="standalone"], [data-sidebar-section-drop-id="standalone"]')) {
        const r = sh.getBoundingClientRect?.();
        if (!r || r.width <= 0 || r.height <= 0 || y < r.top || y > r.bottom) continue;
        if (state.sourceProjectId === OUTSIDE) return null;
        return { projectId: OUTSIDE, highlightEl: sh, label: ui('不属于任何项目', 'No Project') };
      }

      for (const dropEl of doc.querySelectorAll('[data-sidebar-section-drop-id]')) {
        const r = dropEl.getBoundingClientRect?.();
        if (!r || r.width <= 0 || r.height <= 0 || y < r.top || y > r.bottom) continue;
        const dropId = dropEl.getAttribute?.('data-sidebar-section-drop-id') || '';
        if (!dropId || dropId === 'pinned' || dropId === 'all' || dropId === 'main-section-header' || dropId.startsWith('convgroup:') || dropId === 'section-coordinator') continue;
        if (dropId === 'standalone') {
          if (state.sourceProjectId === OUTSIDE) return null;
          return { projectId: OUTSIDE, highlightEl: dropEl, label: ui('不属于任何项目', 'No Project') };
        }
        if (projNameById.has(dropId)) {
          if (dropId === state.sourceProjectId) return null;
          const hdr = doc.querySelector?.(`[data-sidebar-section-drop-id="${esc(dropId)}"] [data-testid="project-header"]`) || dropEl;
          return { projectId: dropId, highlightEl: hdr, label: projNameById.get(dropId) };
        }
      }

      for (const rowWrap of doc.querySelectorAll('[data-sidebar-row-id]')) {
        const rowCid = rowWrap.getAttribute?.('data-sidebar-row-id') || '';
        if (!rowCid || rowCid === state.cascadeId) continue;
        const r = rowWrap.getBoundingClientRect?.();
        if (!r || r.width <= 0 || r.height <= 0 || y < r.top - 3 || y > r.bottom + 3) continue;
        const secId = rowWrap.getAttribute?.('data-sidebar-section-id') || '';
        const folderId = rowWrap.getAttribute?.('data-sidebar-row-folder-id') || '';
        if ((secId === 'pinned' && !folderId) || secId.startsWith('convgroup:') || secId === 'section-coordinator') return null;
        if (secId === 'all' || secId === 'main-section-header') return null;
        const rawTarget = folderId || secId || env.adapter?.conversationProjectId?.(rowCid) || '';
        if (rawTarget === 'standalone' || rawTarget === OUTSIDE) {
          if (state.sourceProjectId === OUTSIDE) return null;
          const sh = doc.querySelector?.('[data-section-id="standalone"]') || rowWrap;
          return { projectId: OUTSIDE, highlightEl: sh, label: ui('不属于任何项目', 'No Project') };
        }
        if (rawTarget && (projNameById.has(rawTarget) || env.adapter?.conversationProjectId?.(rowCid) === rawTarget)) {
          if (rawTarget === state.sourceProjectId) return null;
          const hdr = doc.querySelector?.(`[data-sidebar-section-drop-id="${esc(rawTarget)}"] [data-testid="project-header"]`) || rowWrap;
          return { projectId: rawTarget, highlightEl: hdr, label: projNameById.get(rawTarget) || rawTarget };
        }
      }

      return null;
    }

    function extractSidebarConversation(target) {
      if (!target?.closest) return null;
      if (target.closest('input, select, textarea, [role="menuitem"], [role="menu"], .agy-row-actions, [data-agy-btw-fold-btn], [data-agy-chat-assign]')) return null;
      const btn = target.closest('button');
      if (btn && !btn.matches?.('[data-testid="conversation-row-sidebar"], .agy-sidebar-row, [data-sidebar-row-id]')) return null;
      const row = target.closest('[data-sidebar-row-id]')
        || target.closest('[data-testid="conversation-row-sidebar"], .agy-sidebar-row')
        || target.closest('a[href^="/c/"]');
      if (!row) return null;
      if (row.closest?.('.surface-composer-card, [data-testid="conversation-view"], [data-agy-management-page]')) return null;
      const rowWithId = row.matches?.('[data-sidebar-row-id]') ? row : row.closest?.('[data-sidebar-row-id]');
      let id = rowWithId?.getAttribute?.('data-sidebar-row-id') || '';
      if (!id) {
        const link = row.matches?.('a[href^="/c/"]') ? row : row.querySelector?.('a[href^="/c/"]');
        const href = link?.getAttribute?.('href') || '';
        const m = href.match(/^\/c\/([^/?#]+)/);
        if (m) id = decodeURIComponent(m[1]);
      }
      if (!id) {
        id = row.getAttribute?.('data-conversation-id') || row.dataset?.conversationId || row.getAttribute?.('data-id') || '';
      }
      id = String(id || '').trim();
      if (!id) return null;
      const dirTitle = env.adapter?.conversationDirectory?.()?.byId?.[id]?.title
        || env.adapter?.store?.()?.getState?.()?.trajectorySummaries?.summaries?.[id]?.annotations?.title
        || env.adapter?.store?.()?.getState?.()?.trajectorySummaries?.summaries?.[id]?.summary
        || '';
      const titleNode = row.querySelector?.('[data-testid="conversation-title"], span.truncate') || row.querySelector?.('a[href^="/c/"]');
      const domTitle = String(titleNode?.textContent || row.textContent || '').trim();
      const title = String(dirTitle || domTitle || id.slice(0, 8)).trim();
      return { id, title, row, rowWrap: rowWithId || row };
    }

    function findComposerCardAt(x, y) {
      if (!doc) return null;
      let candidates = [...(doc.querySelectorAll?.('.surface-composer-card') || [])];
      if (!candidates.length) candidates = [...(doc.querySelectorAll?.('[data-testid="agent-input-box"]') || [])];
      let best = null;
      let bestArea = Infinity;
      for (const card of candidates) {
        const rect = card.getBoundingClientRect?.();
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        if (x < rect.left - 12 || x > rect.right + 12 || y < rect.top - 12 || y > rect.bottom + 12) continue;
        const area = rect.width * rect.height;
        if (area < bestArea) {
          best = card;
          bestArea = area;
        }
      }
      return best;
    }

    function attachDroppedConversation(id, title, card) {
      void Promise.resolve(env.adapter?.attachConversationToComposer?.({ id, title }, card)).catch(err => {
        env.notify?.({
          title: ui('引用对话失败', 'Failed to reference conversation'),
          message: err?.message || '',
          tag: 'agy-convo-drop-err'
        });
      });
    }

    function updateDragAtPointer(x, y) {
      if (!dragState || !dragState.active) return;
      clearDropHighlight();
      const composerCard = dragState.canDropComposer ? findComposerCardAt(x, y) : null;
      if (composerCard) {
        dragState.targetComposerCard = composerCard;
        dragState.targetProjectId = null;
        dragState.targetLabel = '';
        setComposerDropHighlight(composerCard);
        showDragPill(x, y, ui(`松手引用「${dragState.title}」`, `Drop to reference "${dragState.title}"`));
        return;
      }
      dragState.targetComposerCard = null;
      const target = dragState.canMove ? resolveDropTargetByGeometry(x, y, dragState) : null;
      dragState.targetProjectId = target ? target.projectId : null;
      dragState.targetLabel = target ? target.label : '';
      if (target) {
        target.highlightEl?.setAttribute?.('data-agy-project-drop-target', '1');
        const pillText = target.projectId === OUTSIDE
          ? ui('移出当前项目', 'Move out of project')
          : ui(`移动到「${target.label}」`, `Move to "${target.label}"`);
        showDragPill(x, y, pillText);
      }
    }

    function stepAutoScroll() {
      autoScrollRaf = 0;
      if (!dragState || !dragState.active || !dragState.scrollEl?.getBoundingClientRect) return;
      const sc = dragState.scrollEl;
      const rect = sc.getBoundingClientRect();
      const edge = 42;
      let delta = 0;
      if (dragState.lastY >= rect.top && dragState.lastY < rect.top + edge) {
        delta = -Math.ceil(((rect.top + edge - dragState.lastY) / edge) * 9);
      } else if (dragState.lastY <= rect.bottom && dragState.lastY > rect.bottom - edge) {
        delta = Math.ceil(((dragState.lastY - (rect.bottom - edge)) / edge) * 9);
      }
      if (delta !== 0 && typeof sc.scrollTop === 'number') {
        const prev = sc.scrollTop;
        sc.scrollTop += delta;
        if (sc.scrollTop !== prev) {
          updateDragAtPointer(dragState.lastX, dragState.lastY);
          const sched = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
          autoScrollRaf = sched(stepAutoScroll);
        }
      }
    }

    function hasOrphanedDragShield() {
      return Boolean(
        doc?.querySelector?.('[data-testid="pointer-drag-shield"]')
        || doc?.body?.style?.cursor === 'grabbing'
      );
    }

    function abortNativeSidebarDrag() {
      const hadShield = hasOrphanedDragShield();
      if (win && typeof KeyboardEvent === 'function') {
        try {
          suppressOwnEscape = true;
          win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        } catch {} finally {
          suppressOwnEscape = false;
        }
      }
      if ((hadShield || hasOrphanedDragShield()) && doc) {
        for (const shield of doc.querySelectorAll?.('[data-testid="pointer-drag-shield"]') || []) {
          shield.remove?.();
        }
        if (doc.body?.style?.cursor === 'grabbing') doc.body.style.cursor = '';
        if (doc.body?.style?.userSelect === 'none') doc.body.style.userSelect = '';
      }
    }

    function cancelActiveDrag(releaseNative = true) {
      const wasActive = Boolean(dragState?.active);
      dragState = null;
      stopAutoScroll();
      clearDropHighlight();
      if (releaseNative && (wasActive || hasOrphanedDragShield())) {
        abortNativeSidebarDrag();
      }
    }

    function finishActiveDrag(forceAbortNative = false) {
      if (!dragState) {
        if (forceAbortNative && hasOrphanedDragShield()) abortNativeSidebarDrag();
        return;
      }
      const finished = dragState;
      dragState = null;
      stopAutoScroll();
      clearDropHighlight();
      if (finished.active && finished.targetComposerCard) {
        abortNativeSidebarDrag();
        suppressClickUntil = Date.now() + 280;
        attachDroppedConversation(finished.cascadeId, finished.title, finished.targetComposerCard);
      } else if (finished.active && finished.targetProjectId) {
        abortNativeSidebarDrag();
        void moveConversation(finished.cascadeId, finished.targetProjectId);
      } else if (forceAbortNative && (finished.active || hasOrphanedDragShield())) {
        abortNativeSidebarDrag();
      }
    }

    function onPointerDown(e) {
      if (disposed) return;
      if (!dragState && hasOrphanedDragShield()) {
        abortNativeSidebarDrag();
      }
      if ((!enabledMove && !enabledConvoDrop) || e.button !== 0) return;
      const info = extractSidebarConversation(e.target);
      if (!info) return;
      const cid = info.id;
      const canMove = enabledMove && Boolean(env.adapter?.isMovableConversation?.(cid));
      const canDropComposer = enabledConvoDrop;
      if (!canMove && !canDropComposer) return;
      const sourceProjectId = env.adapter?.conversationProjectId?.(cid) || OUTSIDE;
      const scrollEl = info.rowWrap?.closest?.('[data-sidebar-scroll-container]')
        || doc?.querySelector?.('[data-testid="conversation-list-sidebar"]')
        || null;
      dragState = {
        cascadeId: cid,
        title: info.title,
        canMove,
        canDropComposer,
        isHtml5Draggable: info.row?.getAttribute?.('draggable') === 'true',
        sourceProjectId,
        scrollEl,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        active: false,
        targetProjectId: null,
        targetLabel: '',
        targetComposerCard: null
      };
    }

    function onPointerMove(e) {
      if (!dragState) return;
      if (typeof e.buttons === 'number' && e.buttons === 0) {
        cancelActiveDrag(true);
        return;
      }
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
        dragState.active = true;
      }
      updateDragAtPointer(e.clientX, e.clientY);
      if (!autoScrollRaf && dragState.canMove && !dragState.targetComposerCard && dragState.scrollEl) {
        stepAutoScroll();
      }
    }

    function onPointerUp() {
      finishActiveDrag(false);
    }

    function onMouseUp() {
      if (dragState || hasOrphanedDragShield()) finishActiveDrag(true);
    }

    function onPointerCancel() {
      cancelActiveDrag(true);
    }

    function onDragStart(e) {
      if (disposed || (!enabledMove && !enabledConvoDrop)) return;
      const draggableRow = e.target?.closest?.('[data-testid="conversation-row-sidebar"], .agy-sidebar-row, [data-sidebar-row-id]');
      if (draggableRow?.getAttribute?.('draggable') === 'true' || dragState?.isHtml5Draggable) {
        cancelActiveDrag(false);
        return;
      }
      if (dragState || e.target?.closest?.('[data-sidebar-row-id]')) {
        e.preventDefault?.();
      }
    }

    function hasConvoDragType(e) {
      const types = e?.dataTransfer?.types;
      return Boolean(types && [...types].includes('text/agy-conversation-id'));
    }

    function onComposerDragOver(e) {
      if (disposed || !enabledConvoDrop || !hasConvoDragType(e)) return;
      const card = findComposerCardAt(e.clientX, e.clientY);
      if (card) {
        e.preventDefault?.();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        setComposerDropHighlight(card);
      } else {
        setComposerDropHighlight(null);
      }
    }

    function onComposerDrop(e) {
      if (disposed || !enabledConvoDrop || !hasConvoDragType(e)) return;
      const card = findComposerCardAt(e.clientX, e.clientY);
      clearDropHighlight();
      if (!card) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      const cid = String(e.dataTransfer?.getData?.('text/agy-conversation-id') || '').trim();
      if (!cid) return;
      const dirTitle = env.adapter?.conversationDirectory?.()?.byId?.[cid]?.title
        || env.adapter?.store?.()?.getState?.()?.trajectorySummaries?.summaries?.[cid]?.annotations?.title
        || cid.slice(0, 8);
      attachDroppedConversation(cid, dirTitle, card);
    }

    function onWindowBlur() {
      if (dragState || hasOrphanedDragShield()) cancelActiveDrag(true);
    }

    function onVisibilityChange() {
      if (doc?.hidden && (dragState || hasOrphanedDragShield())) cancelActiveDrag(true);
    }

    function onKeyDown(e) {
      if (suppressOwnEscape) return;
      if (e.key === 'Escape' && dragState) {
        cancelActiveDrag(false);
      }
    }

    function onSidebarClick(e) {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault?.();
        e.stopPropagation?.();
        e.stopImmediatePropagation?.();
        return;
      }
      if (disposed || !enabledBtw) return;
      const anyRowWrap = e.target?.closest?.('[data-sidebar-row-id]');
      if (anyRowWrap) {
        const rawRowId = anyRowWrap.getAttribute('data-sidebar-row-id') || '';
        const sqCid = rawRowId.endsWith('__pinned') ? rawRowId.slice(0, -8) : rawRowId;
        const snap = env.adapter?.btwTreeSnapshot?.() || {};
        const isBtwRow = anyRowWrap.getAttribute('data-agy-btw-child') === '1'
          || Boolean(sqCid && (snap.parentByChild?.[sqCid] || archivedSet.has(sqCid) || btwMetaMap[sqCid]));
        if (isBtwRow && sqCid) {
          const archBtn = e.target?.closest?.('[data-testid="conversation-archive-button"]');
          if (archBtn) {
            e.preventDefault?.();
            e.stopPropagation?.();
            e.stopImmediatePropagation?.();
            void archiveSideConversation(sqCid, true);
            return;
          }
          const restoreBtn = e.target?.closest?.('[data-testid="conversation-restore-button"]');
          if (restoreBtn) {
            e.preventDefault?.();
            e.stopPropagation?.();
            e.stopImmediatePropagation?.();
            void archiveSideConversation(sqCid, false);
            return;
          }
          const delBtn = e.target?.closest?.('[data-testid="conversation-delete-button"]');
          if (delBtn) {
            e.preventDefault?.();
            e.stopPropagation?.();
            e.stopImmediatePropagation?.();
            void deleteSideConversation(sqCid);
            return;
          }
        }
      }
      const rowWrap = e.target?.closest?.('[data-sidebar-row-id][data-agy-btw-child="1"]');
      if (!rowWrap || e.target?.closest?.('.agy-row-actions, [role="menu"]')) return;
      const rawId = rowWrap.getAttribute('data-sidebar-row-id') || '';
      const sqId = rawId.endsWith('__pinned') ? rawId.slice(0, -8) : rawId;
      if (!sqId) return;
      const snap = env.adapter?.btwTreeSnapshot?.() || {};
      const parentId = snap.parentByChild?.[sqId] || '';
      closeRightSideQuestionTab(sqId, parentId);
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && (e.button == null || e.button === 0)) {
        env.adapter?.activateConversationPane?.(sqId);
      }
    }

    function installDomListeners() {
      if (!doc || listenersInstalled) return;
      listenersInstalled = true;
      const target = win || doc;
      target.addEventListener('pointerdown', onPointerDown, true);
      target.addEventListener('pointermove', onPointerMove, true);
      target.addEventListener('pointerup', onPointerUp, true);
      target.addEventListener('mouseup', onMouseUp, true);
      target.addEventListener('pointercancel', onPointerCancel, true);
      target.addEventListener('dragstart', onDragStart, true);
      target.addEventListener('dragend', onPointerCancel, true);
      target.addEventListener('contextmenu', onPointerCancel, true);
      target.addEventListener('blur', onWindowBlur);
      target.addEventListener('keydown', onKeyDown, true);
      doc.addEventListener('visibilitychange', onVisibilityChange);
      doc.addEventListener('click', onSidebarClick, true);
      doc.addEventListener('dragover', onComposerDragOver, true);
      doc.addEventListener('drop', onComposerDrop, true);
      if (typeof MutationObserver === 'function' && doc.body) {
        observer = new MutationObserver(() => scheduleDecorate());
        observer.observe(doc.body, { childList: true, subtree: true });
      }
    }

    function removeDomListeners() {
      if (!doc || !listenersInstalled) return;
      listenersInstalled = false;
      const target = win || doc;
      target.removeEventListener('pointerdown', onPointerDown, true);
      target.removeEventListener('pointermove', onPointerMove, true);
      target.removeEventListener('pointerup', onPointerUp, true);
      target.removeEventListener('mouseup', onMouseUp, true);
      target.removeEventListener('pointercancel', onPointerCancel, true);
      target.removeEventListener('dragstart', onDragStart, true);
      target.removeEventListener('dragend', onPointerCancel, true);
      target.removeEventListener('contextmenu', onPointerCancel, true);
      target.removeEventListener('blur', onWindowBlur);
      target.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      doc.removeEventListener('click', onSidebarClick, true);
      doc.removeEventListener('dragover', onComposerDragOver, true);
      doc.removeEventListener('drop', onComposerDrop, true);
      observer?.disconnect?.();
      observer = null;
      stopAutoScroll();
      clearDropHighlight();
    }

    // Only /btw child conversations get extra menu actions ("独立为主对话" / "回到主对话")
    // and override native Archive / Restore / Delete (since Antigravity omits SIDE_QUESTION from conversation_summaries.db).
    function extendConversationMenu(id, menuOptions, items) {
      if (!id || !Array.isArray(items)) return items;
      const snap = enabledBtw ? (env.adapter?.btwTreeSnapshot?.() || {}) : {};
      const parentId = enabledBtw ? (snap.parentByChild?.[id] || btwMetaMap[id]?.parentId || '') : '';
      const isBtw = Boolean(enabledBtw && (parentId || archivedSet.has(id)));

      if (menuOptions?.isArchived) {
        if (!isBtw) return items;
        return items.map(it => {
          if (it?.id === 'restore') return { ...it, onClick: () => { void archiveSideConversation(id, false); } };
          if (it?.id === 'delete') return { ...it, onClick: () => { void deleteSideConversation(id); } };
          return it;
        });
      }

      let result = enabledMove ? items.filter(it => it?.id !== 'move-to-project') : items;

      if (!isBtw && enabledMove && env.adapter?.isMovableConversation?.(id)) {
        const curPid = env.adapter?.conversationProjectId?.(id) || OUTSIDE;
        const inProject = Boolean(curPid && curPid !== OUTSIDE);
        const otherProjects = (env.adapter?.movableProjects?.(curPid) || [])
          .filter(p => p && !p.archived && p.id !== curPid);
        const moveItems = [];
        if (inProject && !result.some(it => it?.id === 'agy-remove-from-project')) {
          moveItems.push({
            id: 'agy-remove-from-project',
            label: ui('移出项目', 'Remove from project'),
            icon: removeFromProjectIcon(16),
            testId: 'agy-remove-from-project-menu-item',
            onClick: () => { void moveConversation(id, OUTSIDE); }
          });
        }
        if (otherProjects.length > 0 && !result.some(it => it?.id === 'agy-move-to-project')) {
          moveItems.push({
            id: 'agy-move-to-project',
            type: 'submenu',
            label: inProject
              ? ui('移动到其他项目', 'Move to another project')
              : ui('移入项目', 'Move to project'),
            icon: moveToProjectIcon(16),
            testId: 'agy-move-to-project-menu-item',
            items: otherProjects.map(proj => ({
              id: `agy-move-to-project-${proj.id}`,
              label: proj.name || proj.id,
              testId: `agy-move-to-project-item-${proj.id}`,
              onClick: () => { void moveConversation(id, proj.id); }
            }))
          });
        }
        if (moveItems.length) {
          const anchorIds = ['agy-pin-project', 'pin-workspace', 'pin', 'rename'];
          let insertAt = -1;
          for (const aid of anchorIds) {
            const idx = result.findIndex(it => it?.id === aid);
            if (idx >= 0) { insertAt = idx + 1; break; }
          }
          if (insertAt < 0) insertAt = 0;
          result = [...result.slice(0, insertAt), ...moveItems, ...result.slice(insertAt)];
        }
      }

      if (isBtw) {
        result = result
          .filter(it => it?.id !== 'pin')
          .map(it => {
            if (it?.id === 'archive') return { ...it, onClick: () => { void archiveSideConversation(id, true); } };
            if (it?.id === 'restore') return { ...it, onClick: () => { void archiveSideConversation(id, false); } };
            if (it?.id === 'delete') return { ...it, onClick: () => { void deleteSideConversation(id); } };
            return it;
          });
        if (parentId) {
          const btwItems = [];
          if (!result.some(it => it?.id === 'agy-btw-merge-parent')) {
            btwItems.push({
              id: 'agy-btw-merge-parent',
              label: ui('合并到主对话', 'Merge into main chat'),
              icon: mergeToParentIcon(16),
              testId: 'agy-btw-merge-parent-menu-item',
              onClick: () => { void mergeSideConversationToParent(id, parentId); }
            });
          }
          if (!result.some(it => it?.id === 'agy-btw-detach')) {
            btwItems.push({
              id: 'agy-btw-detach',
              label: ui('独立为主对话', 'Detach as standalone chat'),
              icon: detachBranchIcon(16),
              testId: 'agy-btw-detach-menu-item',
              onClick: () => detachSideConversation(id)
            });
          }
          if (!result.some(it => it?.id === 'agy-btw-open-parent')) {
            btwItems.push({
              id: 'agy-btw-open-parent',
              label: ui('回到主对话', 'Back to main chat'),
              icon: backParentIcon(16),
              testId: 'agy-btw-parent-menu-item',
              onClick: () => {
                const pid = env.adapter?.conversationProjectId?.(parentId) || '';
                return env.navigateToConversation?.(parentId, pid && pid !== OUTSIDE ? pid : '');
              }
            });
          }
          if (btwItems.length) {
            const renameIdx = result.findIndex(it => it?.id === 'rename');
            const pos = renameIdx >= 0 ? renameIdx + 1 : 0;
            result = [...result.slice(0, pos), ...btwItems, ...result.slice(pos)];
          }
        }
      }

      return result;
    }

    function sync({ enabled, moveEnabled = false, btwEnabled = false, composerDropEnabled } = {}) {
      if (disposed) return;
      enabledMove = Boolean(moveEnabled);
      enabledBtw = Boolean(btwEnabled);
      enabledConvoDrop = composerDropEnabled !== undefined
        ? Boolean(composerDropEnabled)
        : (enabled !== undefined ? Boolean(enabled) : Boolean(enabledMove || enabledBtw));
      env.adapter?.setBtwSubtree?.(enabledBtw);
      if (enabledMove || enabledBtw || enabledConvoDrop) {
        ensureStyle();
        installDomListeners();
        if (enabledMove || enabledBtw) {
          ensureStoreSubscription();
          void hydrate();
          pushAdapterState();
          handleStoreChange();
        } else {
          ensureStoreSubscription();
          decorateSidebarRows();
          decorateSideQuestionMergeControls();
        }
      } else {
        cancelActiveDrag(false);
        decorateSidebarRows();
        removeInjectedMergeButtons();
        clearDropHighlight();
        removeDomListeners();
      }
    }

    return {
      sync,
      toggleParentFolded,
      moveConversation,
      archiveSideConversation,
      deleteSideConversation,
      detachSideConversation,
      mergeSideConversationToParent,
      extendConversationMenu,
      dispose() {
        disposed = true;
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        rafId = 0;
        for (const timer of titleRefreshTimers) clearTimeout(timer);
        titleRefreshTimers.clear();
        removeDomListeners();
        removeInjectedMergeButtons();
        try { unsubStore?.(); } catch {}
        unsubStore = null;
        styleEl?.remove?.();
        styleEl = null;
        env.adapter?.setBtwPersistenceHooks?.(null);
        env.adapter?.setBtwSubtree?.(false);
      }
    };
  };
})();
