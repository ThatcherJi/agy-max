(() => {
  globalThis.__agyCreateSshProjects = function createSshServerTabs(env) {
    const R = globalThis.React;
    const h = R.createElement;
    const doc = typeof document !== 'undefined' ? document : null;
    const win = typeof window !== 'undefined' ? window : null;

    let disposed = false;
    let enabled = true;
    let loading = false;
    let hydrated = false;
    let switchingHost = null; // '' for local, '<host>' for ssh, null when idle
    let data = { currentHost: '', localOpen: true, localEmail: '', tabs: [], availableHosts: [] };

    let popoverOpen = false;
    let addDialogOpen = false;
    let progress = null; // { host, stage, startedAt } while a server is connecting or being set up
    let popoverAnchorRect = null;
    let contextMenu = null; // { x, y, tab }
    let card = null; // { host, kind: 'upgrade' | 'account', rect }

    const STRIP_H = 36; // Mac traffic lights sit at y=12, so 36px keeps them centred in the strip.
    const NATIVE_CAPTION_H = 30; // Antigravity's default Windows caption-button height.
    const appVersion = (typeof navigator !== 'undefined' && navigator.userAgent?.match(/Antigravity\/(\d+(?:\.\d+)+)/)?.[1]) || '';
    const maxVersion = () => String(globalThis.__agyNativeAdapter?.version || '');
    const olderThan = (a, b) => {
      const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d < 0;
      }
      return false;
    };
    const maskEmail = email => String(email || '').replace(/^(.{1,3})[^@]*(@.*)$/, '$1•••$2');
    // Account first: models follow the signed-in account, so it explains more than an old server.
    const tabIssue = tab => {
      if (!tab.open) return '';
      if (tab.email && data.localEmail && tab.email !== data.localEmail && !tab.ignoreAccount) return 'account';
      if (tab.serverVersion && appVersion && olderThan(tab.serverVersion, appVersion)) return 'upgrade';
      // An older Max on the server lacks newer prompt rules and hooks, so it no longer matches the local setup.
      if (tab.maxVersion && maxVersion() && olderThan(tab.maxVersion, maxVersion())) return 'upgrade';
      return '';
    };

    let overlayRoot = null;
    let overlayMount = null;
    const listeners = new Set();
    const emit = () => { for (const fn of listeners) { try { fn(); } catch {} } };

    const styleEl = doc?.createElement ? doc.createElement('style') : null;
    if (styleEl && doc?.head) {
      styleEl.setAttribute('data-agy-ssh-tabs-style', '1');
      styleEl.textContent = `
        @keyframes agy-ssh-tab-spin { to { transform: rotate(360deg); } }
        @keyframes agy-ssh-progress-slide { to { background-position: 28px 0; } }
        .agy-ssh-progress {
          position: fixed;
          top: ${STRIP_H - 2}px;
          left: 0;
          right: 0;
          z-index: 31;
          height: 2px;
          background: color-mix(in srgb, var(--primary, #3b82f6) 18%, transparent);
          pointer-events: none;
        }
        .agy-ssh-progress-bar {
          height: 100%;
          background: repeating-linear-gradient(90deg, var(--primary, #3b82f6) 0 14px, color-mix(in srgb, var(--primary, #3b82f6) 55%, transparent) 14px 28px);
          background-size: 28px 100%;
          animation: agy-ssh-progress-slide 0.7s linear infinite;
          transition: width 0.4s ease;
        }
        .agy-ssh-progress-label {
          flex-shrink: 1;
          min-width: 0;
          margin-left: 6px;
          overflow: hidden;
          font-size: 11.5px;
          color: var(--muted-foreground);
          white-space: nowrap;
          text-overflow: ellipsis;
        }
        @media (prefers-reduced-motion: reduce) { .agy-ssh-progress-bar { animation: none; } }
        /* shortcut: only the app's top container is resized; other 100vh/dvh descendants (none in 2.37) would overflow by the strip height. */
        html[data-agy-ssh-strip] #root { height: 100dvh; padding-top: ${STRIP_H}px; box-sizing: border-box; }
        html[data-agy-ssh-strip] #root > div:first-of-type { height: 100% !important; }
        .agy-ssh-strip {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 30;
          height: ${STRIP_H}px;
          box-sizing: border-box;
          display: flex;
          align-items: center;
          gap: 2px;
          min-width: 0;
          /* Windows/Linux: leave room for the native caption buttons via the window-controls-overlay area. */
          padding: 0 calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px) 0 8px;
          background: linear-gradient(var(--secondary), var(--secondary)), var(--background);
          border-bottom: 1px solid var(--border);
          color: var(--foreground);
          -webkit-app-region: drag;
          app-region: drag;
          user-select: none;
        }
        .agy-ssh-strip[data-mac="true"] { padding-left: 84px; }
        .agy-ssh-strip button { -webkit-app-region: no-drag; app-region: no-drag; }
        .agy-ssh-tab-scroll {
          display: flex;
          align-items: center;
          gap: 2px;
          min-width: 0;
          overflow-x: auto;
          scrollbar-width: none;
        }
        .agy-ssh-tab-scroll::-webkit-scrollbar { display: none; }
        .agy-ssh-sep { width: 1px; height: 16px; background: var(--border); margin: 0 3px; flex: none; }
        .agy-ssh-tab {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 28px;
          padding: 0 10px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: var(--muted-foreground);
          font: inherit;
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1;
          cursor: pointer;
          white-space: nowrap;
          flex-shrink: 0;
          transition: background 110ms ease, color 110ms ease;
        }
        .agy-ssh-tab:hover:not(:disabled) {
          background: color-mix(in srgb, var(--background) 58%, transparent);
          color: var(--foreground);
        }
        .agy-ssh-tab[data-active="true"] {
          background: var(--background);
          color: var(--foreground);
          font-weight: 600;
          box-shadow: 0 0 0 1px var(--border), 0 1px 2px rgba(0, 0, 0, 0.06);
        }
        .agy-ssh-tab:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
        .agy-ssh-tab-add { gap: 4px; padding-inline: 9px; }
        .agy-ssh-tab-group { display: inline-flex; align-items: center; flex: none; border-radius: 7px; }
        .agy-ssh-tab-group:has(> .agy-ssh-tab[data-active="true"]) { background: var(--background); box-shadow: 0 0 0 1px var(--border), 0 1px 2px rgba(0, 0, 0, 0.06); }
        .agy-ssh-tab-group > .agy-ssh-tab[data-active="true"] { box-shadow: none; }
        .agy-ssh-tab-group > .agy-ssh-tab { padding-right: 4px; }
        .agy-ssh-tab-name { max-width: 140px; overflow: hidden; text-overflow: ellipsis; }
        .agy-ssh-tab-pin { display: inline-flex; color: var(--muted-foreground); opacity: 0.7; }
        .agy-ssh-badge {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          height: 17px;
          padding: 0 6px;
          border: 0;
          border-radius: 999px;
          font: inherit;
          font-size: 10.5px;
          font-weight: 600;
          cursor: pointer;
          -webkit-app-region: no-drag;
          app-region: no-drag;
        }
        .agy-ssh-badge[data-kind="upgrade"] { color: var(--warning, #ac830b); background: color-mix(in srgb, var(--warning, #ac830b) 14%, transparent); }
        .agy-ssh-badge[data-kind="account"] { color: var(--error, #ef4444); background: color-mix(in srgb, var(--error, #ef4444) 14%, transparent); }
        .agy-ssh-card-kv { display: grid; grid-template-columns: 52px 1fr; gap: 4px 8px; color: var(--muted-foreground); }
        .agy-ssh-card-kv b { color: var(--foreground); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
        .agy-ssh-card-note { color: var(--muted-foreground); font-size: 11.5px; line-height: 1.5; }
        .agy-ssh-tab:disabled { opacity: 0.65; cursor: default; }
        .agy-ssh-tab-dot {
          width: 6.5px;
          height: 6.5px;
          border-radius: 999px;
          flex-shrink: 0;
        }
        .agy-ssh-tab-dot[data-state="open"] { background: var(--success, #22c55e); }
        .agy-ssh-tab-dot[data-state="closed"] {
          background: transparent;
          border: 1.5px solid var(--muted-foreground);
          opacity: 0.65;
        }
        .agy-ssh-tab-spinner {
          width: 9px;
          height: 9px;
          border-radius: 999px;
          border: 1.5px solid color-mix(in srgb, var(--primary) 30%, transparent);
          border-top-color: var(--primary);
          animation: agy-ssh-tab-spin 0.75s linear infinite;
          flex-shrink: 0;
        }
        .agy-ssh-tab-close {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 17px;
          height: 20px;
          padding: 0;
          border: 0;
          background: transparent;
          cursor: pointer;
          border-radius: 4px;
          color: var(--muted-foreground);
          opacity: 0.55;
          font-size: 11px;
          line-height: 1;
        }
        @media (prefers-reduced-motion: reduce) {
          .agy-ssh-tab { transition: none; }
          .agy-ssh-tab-spinner { animation: none; }
        }
        .agy-ssh-tab:hover .agy-ssh-tab-close,
        .agy-ssh-tab[data-active="true"] .agy-ssh-tab-close { opacity: 0.85; }
        .agy-ssh-tab-close:hover {
          opacity: 1 !important;
          background: color-mix(in srgb, var(--foreground) 12%, transparent);
          color: var(--foreground);
        }
        .agy-ssh-popover-mask {
          position: fixed;
          inset: 0;
          z-index: 2147482600;
          background: transparent;
          -webkit-app-region: no-drag;
          app-region: no-drag;
        }
        .agy-ssh-popover {
          position: fixed;
          z-index: 2147482601;
          width: min(340px, 92vw);
          border-radius: 12px;
          border: 1px solid var(--border);
          background: var(--card, var(--background));
          color: var(--foreground);
          box-shadow: 0 14px 38px rgba(0, 0, 0, 0.24);
          padding: 10px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          font-size: 12.5px;
          -webkit-app-region: no-drag;
          app-region: no-drag;
        }
        .agy-ssh-pop-input {
          width: 100%;
          height: 31px;
          padding: 0 9px;
          border-radius: 7px;
          border: 1px solid var(--border);
          background: var(--background);
          color: var(--foreground);
          font: inherit;
          font-size: 12px;
          outline: none;
        }
        .agy-ssh-pop-input:focus { border-color: var(--primary); }
        .agy-ssh-pop-btn {
          height: 31px;
          padding: 0 11px;
          border-radius: 7px;
          border: 1px solid var(--primary);
          background: var(--primary);
          color: var(--primary-foreground);
          font: inherit;
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          white-space: nowrap;
        }
        .agy-ssh-pop-btn:disabled { opacity: 0.5; cursor: default; }
        .agy-ssh-host-list {
          display: flex;
          flex-direction: column;
          gap: 2px;
          max-height: 210px;
          overflow-y: auto;
        }
        .agy-ssh-host-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: 100%;
          padding: 6px 8px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: var(--foreground);
          font: inherit;
          font-size: 12px;
          text-align: left;
          cursor: pointer;
        }
        .agy-ssh-host-row:hover { background: var(--secondary); }
        .agy-ssh-link-btn {
          padding: 2px 6px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--primary);
          font: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .agy-ssh-link-btn:hover { background: var(--secondary); }
        .agy-ssh-dialog-mask {
          position: fixed;
          inset: 0;
          z-index: 2147482700;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(0, 0, 0, 0.38);
          -webkit-app-region: no-drag;
          app-region: no-drag;
        }
        .agy-ssh-dialog {
          width: min(560px, 94vw);
          max-height: 92vh;
          overflow-y: auto;
          border-radius: 14px;
          border: 1px solid var(--border);
          background: var(--card, var(--background));
          color: var(--foreground);
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.32);
          font-size: 12.5px;
        }
        .agy-ssh-dialog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 18px 4px; }
        .agy-ssh-dialog-title { margin: 0; font-size: 15px; font-weight: 600; }
        .agy-ssh-dialog-sub { margin: 3px 0 0; color: var(--muted-foreground); font-size: 12px; }
        .agy-ssh-dialog-body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px 14px; padding: 12px 18px 16px; }
        .agy-ssh-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
        .agy-ssh-dialog .agy-ssh-pop-input { box-sizing: border-box; }
        .agy-ssh-field[data-wide] { grid-column: 1 / -1; }
        .agy-ssh-field > label, .agy-ssh-field-label { font-weight: 500; }
        .agy-ssh-field-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .agy-ssh-hint { color: var(--muted-foreground); font-size: 11.5px; }
        .agy-ssh-host-port { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) 92px; gap: 14px; }
        .agy-ssh-seg { display: inline-flex; padding: 2px; border: 1px solid var(--border); border-radius: 8px; background: var(--background); }
        .agy-ssh-seg > button {
          height: 26px;
          padding: 0 14px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--foreground);
          font: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .agy-ssh-seg > button[aria-checked="true"] { background: var(--primary); color: var(--primary-foreground); }
        .agy-ssh-seg > button:focus-visible, .agy-ssh-link-btn:focus-visible, .agy-ssh-btn-ghost:focus-visible { outline: 2px solid var(--primary); outline-offset: 1px; }
        .agy-ssh-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 18px; border-top: 1px solid var(--border); }
        .agy-ssh-btn-ghost {
          height: 31px;
          padding: 0 13px;
          border-radius: 7px;
          border: 1px solid var(--border);
          background: var(--secondary);
          color: var(--foreground);
          font: inherit;
          font-size: 12px;
          cursor: pointer;
          white-space: nowrap;
        }
        .agy-ssh-btn-ghost:disabled { opacity: 0.5; cursor: default; }
        .agy-ssh-ctx-menu {
          position: fixed;
          z-index: 2147482650;
          min-width: 196px;
          padding: 4px;
          border-radius: 10px;
          border: 1px solid var(--border);
          background: var(--card, var(--background));
          color: var(--foreground);
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
          display: flex;
          flex-direction: column;
          gap: 1px;
          font-size: 12px;
          -webkit-app-region: no-drag;
          app-region: no-drag;
        }
        .agy-ssh-ctx-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: 100%;
          padding: 6px 9px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--foreground);
          font: inherit;
          font-size: 12px;
          text-align: left;
          cursor: pointer;
        }
        .agy-ssh-ctx-item:hover:not(:disabled) { background: var(--secondary); }
        .agy-ssh-ctx-item:disabled { opacity: 0.45; cursor: default; }
        .agy-ssh-ctx-danger { color: var(--error, #ef4444); }
      `;
      doc.head.appendChild(styleEl);
    }

    function currentSshHostFromWindow() {
      const title = doc?.title || '';
      const m = title.replace(/^\(\d+\)\s+/, '').trim().match(/\((?:SSH|ssh):\s*([^)]+)\)\s*$/)
        || title.replace(/^\(\d+\)\s+/, '').trim().match(/\[(?:SSH|ssh):\s*([^\]]+)\]\s*$/);
      return m ? m[1].trim() : '';
    }

    async function refreshData() {
      if (loading || disposed || !enabled) return data;
      loading = true;
      try {
        const res = await env.request('sshTabs.list', {}, 10000);
        if (res?.ok) {
          data = {
            currentHost: typeof res.currentHost === 'string' ? res.currentHost : currentSshHostFromWindow(),
            localOpen: res.localOpen !== false,
            localEmail: typeof res.localEmail === 'string' ? res.localEmail : '',
            tabs: Array.isArray(res.tabs) ? res.tabs : [],
            availableHosts: Array.isArray(res.availableHosts) ? res.availableHosts : []
          };
          hydrated = true;
          // A window that loaded mid-connection missed the pushed steps; one that missed the end drops the bar here.
          if (res.progress?.host) setProgress(String(res.progress.host), String(res.progress.stage));
          else if (progress && PROGRESS_STAGES[progress.stage][0] === 4) progress = null;
          emit();
        }
      } catch {
        data = { ...data, currentHost: data.currentHost || currentSshHostFromWindow() };
      } finally {
        loading = false;
      }
      return data;
    }

    // step, bar width in percent, zh, en
    const PROGRESS_STAGES = {
      prepare: [1, 12, '检查服务器网络和环境', 'Checking the server network and environment'],
      connect: [2, 45, '连接服务器并启动远端服务', 'Connecting and starting the remote service'],
      window: [3, 75, '打开远端窗口', 'Opening the remote window'],
      sync: [4, 90, '检查并同步远端的 Antigravity Max', 'Checking and syncing Antigravity Max on the server'],
      restart: [4, 95, '重启远端服务并重新连接', 'Restarting the remote service and reconnecting']
    };
    function setProgress(host, stage) {
      if (!Object.hasOwn(PROGRESS_STAGES, stage)) {
        if (progress?.host !== host) return;
        progress = null;
      } else {
        progress = { host, stage, startedAt: progress?.host === host ? progress.startedAt : Date.now() };
      }
      emit();
    }

    async function handleSwitch(targetHost, configFile = '') {
      const normTarget = String(targetHost || '').trim();
      const curHost = data.currentHost || currentSshHostFromWindow();
      if (normTarget === curHost || switchingHost !== null) return;
      switchingHost = normTarget;
      // A server whose window is not open yet takes a while: show the bar at once, the host reports the later steps.
      if (normTarget && !data.tabs.some(tab => tab.host === normTarget && tab.open)) setProgress(normTarget, 'prepare');
      popoverOpen = false;
      contextMenu = null;
      emit();
      try {
        // The host allows 20 s of network setup, 40 s for the native connection and 4.5 s for the window.
        await env.request('sshTabs.switch', { host: normTarget, configFile }, 90000);
        await refreshData();
      } catch (err) {
        env.notify?.({
          title: env.uiText('切换服务器失败', 'Failed to switch SSH host'),
          message: err?.message || String(err)
        });
      } finally {
        switchingHost = null;
        // Setting up the server after its window opens ('sync', 'restart') is ended by the host, not by this request.
        if (progress?.host === normTarget && PROGRESS_STAGES[progress.stage]?.[0] < 4) progress = null;
        emit();
      }
    }

    async function handleCloseTab(host, mode = 'window', keepPinnedTab = false) {
      contextMenu = null;
      emit();
      try {
        const res = await env.request('sshTabs.close', { host, mode, keepPinnedTab }, 20000);
        if (mode === 'window' && res?.closedWindow) {
          env.notify?.({
            title: env.uiText(`已关闭 ${host} 本地窗口`, `Closed ${host} window`),
            message: env.uiText('远端 Antigravity 对话仍在服务器后台继续运行', 'Remote Antigravity sessions keep running on the server')
          });
        }
        await refreshData();
      } catch (err) {
        env.notify?.({
          title: env.uiText('关闭服务器标签失败', 'Failed to close tab'),
          message: err?.message || String(err)
        });
      }
    }

    async function handleTogglePin(tab) {
      contextMenu = null;
      emit();
      try {
        await env.request('sshTabs.pin', { host: tab.host, pinned: !tab.pinned }, 10000);
        await refreshData();
      } catch (err) {
        env.notify?.({ title: env.uiText('操作失败', 'Operation failed'), message: err?.message || '' });
      }
    }

    // shortcut: the password is the second line or the last token after the destination; extend if users paste other layouts.
    function pastedPassword(text, parsed) {
      if (!parsed?.valid || !parsed.hadTrailing || parsed.proxyJump || parsed.identityFile) return '';
      const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const tokens = (lines[0] || '').split(/\s+/);
      const candidate = lines.length > 1 ? lines[1] : tokens.at(-1);
      return candidate && !candidate.includes(parsed.host) && !/\s/.test(candidate) ? candidate : '';
    }

    function AddHostPopover({ anchorRect, onClose }) {
      const uiText = env.uiText;
      const [rawInput, setRawInput] = R.useState('');
      const [submitting, setSubmitting] = R.useState(false);
      const [errMsg, setErrMsg] = R.useState('');

      const parsedCmd = R.useMemo(() => {
        if (typeof parseSshCommand !== 'function') return null;
        return parseSshCommand(rawInput);
      }, [rawInput]);

      const query = rawInput.trim().toLowerCase();
      const filteredHosts = R.useMemo(() => {
        const known = new Map(data.availableHosts.map(item => [item.host, item]));
        for (const item of data.tabs) if (!known.has(item.host)) known.set(item.host, item);
        const hosts = [...known.values()];
        if (!query || parsedCmd) return hosts;
        return hosts.filter(item =>
          item.host.toLowerCase().includes(query) || (item.detail && item.detail.toLowerCase().includes(query))
        );
      }, [query, parsedCmd, data]);

      const submitConnect = async () => {
        const trimmed = rawInput.trim();
        if (!trimmed || submitting) return;
        setSubmitting(true);
        setErrMsg('');
        try {
          let targetHost = trimmed;
          if (parsedCmd) {
            if (!parsedCmd.valid) {
              throw new Error(uiText('SSH 命令格式有误，请检查端口与主机地址', 'Invalid SSH command format'));
            }
            const needSaveConfig = Boolean(parsedCmd.port && parsedCmd.port !== 22)
              || Boolean(parsedCmd.identityFile)
              || Boolean(parsedCmd.proxyJump)
              || Boolean(parsedCmd.forwardAgent);
            const password = pastedPassword(trimmed, parsedCmd);
            let keyed = null;
            if (password) {
              // Used once to install Max's SSH key; never stored. Later setup (network, Node, Max) needs a password-free login.
              keyed = await env.request('ssh.installKey', {
                alias: parsedCmd.suggestedAlias,
                host: parsedCmd.host,
                user: parsedCmd.user,
                port: parsedCmd.port || 22,
                password
              }, 60000).catch(err => {
                env.notify?.({ title: uiText('未能自动配置免密登录', 'Could not set up key login'), message: err?.message || '' });
                return null;
              });
            }
            if (keyed) {
              targetHost = keyed.alias || parsedCmd.suggestedAlias;
            } else if (needSaveConfig) {
              const saved = await env.request('ssh.saveConfigHost', {
                alias: parsedCmd.suggestedAlias,
                host: parsedCmd.host,
                user: parsedCmd.user,
                port: parsedCmd.port || 22,
                identityFile: parsedCmd.identityFile || '',
                proxyJump: parsedCmd.proxyJump || '',
                forwardAgent: Boolean(parsedCmd.forwardAgent)
              }, 10000);
              targetHost = saved?.alias || parsedCmd.suggestedAlias;
            } else {
              targetHost = `${parsedCmd.user ? `${parsedCmd.user}@` : ''}${parsedCmd.host}`;
            }
          }
          onClose();
          await handleSwitch(targetHost);
        } catch (err) {
          setErrMsg(err?.message || uiText('连接失败', 'Connection failed'));
          setSubmitting(false);
        }
      };

      const top = Math.min((win?.innerHeight || 800) - 290, (anchorRect?.bottom || 34) + 6);
      const left = Math.min(Math.max(12, anchorRect?.left || 220), Math.max(12, (win?.innerWidth || 1280) - 356));

      return h(R.Fragment, null,
        h('div', { className: 'agy-ssh-popover-mask', onClick: onClose }),
        h('div', {
          className: 'agy-ssh-popover',
          'data-testid': 'agy-ssh-tab-popover',
          style: { top: `${top}px`, left: `${left}px` },
          onKeyDown: ev => { if (ev.key === 'Escape') onClose(); }
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
            h('span', { style: { fontWeight: 600, fontSize: 12.5 } }, uiText('连接远程 SSH 服务器（同位置切窗）', 'Open SSH Server Tab')),
            h('button', {
              type: 'button',
              className: 'agy-ssh-link-btn',
              'data-testid': 'agy-ssh-add-server',
              onClick: () => { onClose(); addDialogOpen = true; emit(); }
            }, uiText('+ 新增服务器', '+ New server'))
          ),
          h('form', {
            style: { display: 'flex', gap: 6 },
            onSubmit: ev => { ev.preventDefault(); void submitConnect(); }
          },
            h('input', {
              autoFocus: true,
              className: 'agy-ssh-pop-input',
              value: rawInput,
              onChange: ev => { setRawInput(ev.target.value); setErrMsg(''); },
              placeholder: uiText('输入别名 / user@host，或粘贴 ssh -p ... 命令', 'Alias, user@host, or paste ssh -p ...')
            }),
            h('button', {
              type: 'submit',
              className: 'agy-ssh-pop-btn',
              disabled: !rawInput.trim() || submitting
            }, submitting ? uiText('连接中', '...') : uiText('连接', 'Open'))
          ),
          parsedCmd?.valid && h('div', {
            style: { fontSize: 11.5, color: 'var(--success, #16a34a)' }
          }, uiText(
            `已解析 ${parsedCmd.user ? `${parsedCmd.user}@` : ''}${parsedCmd.host}${parsedCmd.port ? `:${parsedCmd.port}` : ''}${pastedPassword(rawInput.trim(), parsedCmd) ? '（将用末尾密码配置免密登录，密码不保存）' : ''}`,
            `Parsed ${parsedCmd.user ? `${parsedCmd.user}@` : ''}${parsedCmd.host}${parsedCmd.port ? `:${parsedCmd.port}` : ''}`
          )),
          errMsg && h('div', { style: { fontSize: 11.5, color: 'var(--error, #ef4444)' } }, errMsg),
          filteredHosts.length > 0 && h('div', { className: 'agy-ssh-host-list' },
            filteredHosts.map(item => h('button', {
              key: item.host,
              type: 'button',
              className: 'agy-ssh-host-row',
              onClick: () => { onClose(); void handleSwitch(item.host, item.configFile || ''); }
            },
              h('span', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' } },
                h('span', {
                  className: 'agy-ssh-tab-dot',
                  'data-state': item.open ? 'open' : 'closed'
                }),
                h('span', { style: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.host),
                item.detail && h('span', { style: { color: 'var(--muted-foreground)', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.detail)
              ),
              h('span', { style: { fontSize: 11, color: item.open ? 'var(--success, #16a34a)' : 'var(--muted-foreground)', flexShrink: 0 } },
                item.open ? uiText('已打开', 'Open') : (item.source === 'recent' ? uiText('最近', 'Recent') : 'config')
              )
            ))
          ),
          filteredHosts.length === 0 && !parsedCmd && h('div', {
            style: { padding: '6px 4px', fontSize: 11.5, color: 'var(--muted-foreground)' }
          }, uiText('未找到 ~/.ssh/config 主机，可直接输入或粘贴 ssh 命令连接。', 'No ~/.ssh/config hosts found. Paste an ssh command above.'))
        )
      );
    }

    // The add-server form. A password is used once to install Max's key and is never stored; the remote side is always Antigravity's own service.
    function AddServerDialog({ onClose }) {
      const uiText = env.uiText;
      const [form, setForm] = R.useState({ host: '', port: '22', user: 'root', name: '', auth: 'password', password: '', keyPath: '', jump: '' });
      const [busy, setBusy] = R.useState(''); // '' | 'save' | 'connect'
      const [errMsg, setErrMsg] = R.useState('');
      const set = patch => { setForm(prev => ({ ...prev, ...patch })); setErrMsg(''); };

      const knownHosts = R.useMemo(() => {
        const known = new Map(data.availableHosts.map(item => [item.host, item]));
        for (const item of data.tabs) if (!known.has(item.host)) known.set(item.host, item);
        return [...known.values()];
      }, [data]);

      // Pasting "user@host:port" or a whole ssh command into the host field fills the other fields.
      const onHostPaste = ev => {
        const text = String(ev.clipboardData?.getData('text/plain') || '').trim();
        const command = typeof parseSshCommand === 'function' ? parseSshCommand(text) : null;
        if (command?.valid) {
          ev.preventDefault();
          const password = pastedPassword(text, command);
          set({
            host: command.host,
            ...(command.user ? { user: command.user } : {}),
            ...(command.port ? { port: String(command.port) } : {}),
            ...(command.identityFile ? { auth: 'key', keyPath: command.identityFile } : {}),
            ...(command.proxyJump ? { jump: command.proxyJump } : {}),
            ...(password ? { auth: 'password', password } : {})
          });
          return;
        }
        const m = text.match(/^(?:([A-Za-z0-9_][\w.-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?$/);
        if (!m || (!m[1] && !m[3])) return;
        ev.preventDefault();
        set({ host: m[2], ...(m[1] ? { user: m[1] } : {}), ...(m[3] ? { port: m[3] } : {}) });
      };

      const submit = async connect => {
        if (busy) return;
        const host = form.host.trim();
        const user = form.user.trim();
        const port = Number(form.port);
        const fail = (zh, en) => setErrMsg(uiText(zh, en));
        if (!host) return fail('请填写主机', 'Enter a host');
        if (!Number.isInteger(port) || port < 1 || port > 65535) return fail('端口要在 1 到 65535 之间', 'The port must be between 1 and 65535');
        const suggested = typeof parseSshCommand === 'function' ? parseSshCommand(`ssh -p ${port} ${user ? `${user}@` : ''}${host}`) : null;
        const alias = form.name.trim() || suggested?.suggestedAlias || '';
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(alias)) return fail('名称只能用字母、数字、点、横线和下划线', 'Use letters, digits, dots, hyphens and underscores in the name');
        if (knownHosts.some(item => item.host === alias)) return fail(`已有名为 ${alias} 的服务器，请换一个名称`, `A server named ${alias} already exists; choose another name`);
        if (form.auth === 'password' && !form.password) return fail('请填写密码，或把登录方式改成私钥或自动', 'Enter the password, or switch to key or automatic login');
        if (form.auth === 'key' && !form.keyPath.trim()) return fail('请填写私钥文件的路径', 'Enter the path of the private key file');

        setBusy(connect ? 'connect' : 'save');
        setErrMsg('');
        try {
          const entry = { alias, host, user, port, proxyJump: form.jump, source: 'form' };
          if (form.auth === 'password') await env.request('ssh.installKey', { ...entry, password: form.password }, 60000);
          else await env.request('ssh.saveConfigHost', { ...entry, identityFile: form.auth === 'key' ? form.keyPath.trim() : '' }, 10000);
          await refreshData();
          onClose();
          if (connect) void handleSwitch(alias);
          else env.notify?.({
            title: uiText(`已保存服务器 ${alias}`, `Saved server ${alias}`),
            message: uiText('在「+ SSH」的列表里点一下就能连接', 'Pick it from the + SSH list to connect')
          });
        } catch (err) {
          setErrMsg(err?.message || uiText('保存失败', 'Could not save the server'));
          setBusy('');
        }
      };

      const field = (id, label, control, { wide = false, hint = '' } = {}) => h('div', { className: 'agy-ssh-field', 'data-wide': wide ? '' : undefined },
        h('label', { htmlFor: id }, label),
        control,
        hint && h('span', { className: 'agy-ssh-hint' }, hint)
      );
      const input = (id, key, props = {}) => h('input', {
        id,
        className: 'agy-ssh-pop-input',
        value: form[key],
        autoComplete: 'off',
        spellCheck: false,
        onChange: ev => set({ [key]: ev.target.value }),
        ...props
      });
      const authModes = [
        ['password', uiText('密码', 'Password')],
        ['key', uiText('私钥', 'Private key')],
        ['auto', uiText('自动', 'Automatic')]
      ];

      return h('div', {
        className: 'agy-ssh-dialog-mask',
        'data-testid': 'agy-ssh-add-dialog',
        onMouseDown: ev => { if (ev.target === ev.currentTarget && !busy) onClose(); },
        onKeyDown: ev => { if (ev.key === 'Escape' && !busy) onClose(); }
      },
        h('form', {
          className: 'agy-ssh-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'agy-ssh-add-title',
          onSubmit: ev => { ev.preventDefault(); void submit(true); }
        },
          h('div', { className: 'agy-ssh-dialog-head' },
            h('div', null,
              h('h2', { id: 'agy-ssh-add-title', className: 'agy-ssh-dialog-title' }, uiText('新增 SSH 服务器', 'Add an SSH server')),
              h('p', { className: 'agy-ssh-dialog-sub' }, uiText(
                '保存后会出现在「+ SSH」的服务器列表里，点一下就能连接。远端使用 Antigravity 原生服务。',
                'Saved servers appear in the + SSH list. The server runs the native Antigravity service.'
              ))
            ),
            h('button', { type: 'button', className: 'agy-ssh-link-btn', style: { color: 'var(--muted-foreground)', fontSize: 16, lineHeight: 1 }, 'aria-label': uiText('关闭', 'Close'), disabled: Boolean(busy), onClick: onClose }, '×')
          ),
          h('div', { className: 'agy-ssh-dialog-body' },
            h('div', { className: 'agy-ssh-host-port' },
              field('agy-ssh-add-host', uiText('主机', 'Host'), input('agy-ssh-add-host', 'host', {
                autoFocus: true,
                placeholder: uiText('域名或 IP，粘贴 user@host:port 会自动拆开', 'Domain or IP; paste user@host:port to split it'),
                onPaste: onHostPaste
              })),
              field('agy-ssh-add-port', uiText('端口', 'Port'), input('agy-ssh-add-port', 'port', { inputMode: 'numeric' }))
            ),
            field('agy-ssh-add-user', uiText('用户名', 'User'), input('agy-ssh-add-user', 'user')),
            field('agy-ssh-add-name', uiText('名称（可选）', 'Name (optional)'), input('agy-ssh-add-name', 'name', { placeholder: uiText('如 prod-gpu', 'e.g. prod-gpu') })),
            h('div', { className: 'agy-ssh-field', 'data-wide': '' },
              h('div', { className: 'agy-ssh-field-row' },
                h('span', { className: 'agy-ssh-field-label', id: 'agy-ssh-add-auth-label' }, uiText('登录方式', 'Sign-in method')),
                h('div', { className: 'agy-ssh-seg', role: 'radiogroup', 'aria-labelledby': 'agy-ssh-add-auth-label' },
                  authModes.map(([mode, label]) => h('button', {
                    key: mode,
                    type: 'button',
                    role: 'radio',
                    'aria-checked': String(form.auth === mode),
                    'data-testid': `agy-ssh-add-auth-${mode}`,
                    onClick: () => set({ auth: mode })
                  }, label))
                )
              ),
              form.auth === 'password' && input('agy-ssh-add-password', 'password', {
                type: 'password',
                'aria-label': uiText('密码', 'Password'),
                placeholder: uiText('密码', 'Password')
              }),
              form.auth === 'key' && input('agy-ssh-add-key', 'keyPath', {
                'aria-label': uiText('私钥文件路径', 'Private key path'),
                placeholder: '~/.ssh/id_ed25519'
              }),
              h('span', { className: 'agy-ssh-hint' }, form.auth === 'password'
                ? uiText('只用一次，用来把公钥装到服务器上，之后免密登录。密码不会保存。', 'Used once to install a public key on the server for password-free login. It is never stored.')
                : form.auth === 'key'
                  ? uiText('填本机上私钥文件的路径。', 'The path of the private key file on this computer.')
                  : uiText('使用 ssh-agent 或 ~/.ssh 里的默认密钥。', 'Uses ssh-agent or the default keys in ~/.ssh.'))
            ),
            field('agy-ssh-add-jump', uiText('跳板机（可选）', 'Jump host (optional)'), h('select', {
              id: 'agy-ssh-add-jump',
              className: 'agy-ssh-pop-input',
              value: form.jump,
              onChange: ev => set({ jump: ev.target.value })
            },
              h('option', { value: '' }, uiText('不使用，直接连接', 'None, connect directly')),
              // A pasted command may name a jump host that is not in the list.
              form.jump && !knownHosts.some(item => item.host === form.jump) && h('option', { value: form.jump }, form.jump),
              knownHosts.map(item => h('option', { key: item.host, value: item.host }, item.detail ? `${item.host} (${item.detail})` : item.host))
            ), { wide: true }),
            errMsg && h('div', { className: 'agy-ssh-field', 'data-wide': '', role: 'alert', style: { color: 'var(--error, #ef4444)' } }, errMsg)
          ),
          h('div', { className: 'agy-ssh-dialog-foot' },
            h('button', { type: 'button', className: 'agy-ssh-btn-ghost', disabled: Boolean(busy), onClick: onClose }, uiText('取消', 'Cancel')),
            h('button', { type: 'button', className: 'agy-ssh-btn-ghost', 'data-testid': 'agy-ssh-add-save', disabled: Boolean(busy), onClick: () => void submit(false) },
              busy === 'save' ? uiText('保存中…', 'Saving…') : uiText('保存', 'Save')),
            h('button', { type: 'submit', className: 'agy-ssh-pop-btn', 'data-testid': 'agy-ssh-add-connect', disabled: Boolean(busy) },
              busy === 'connect' ? uiText('保存中…', 'Saving…') : uiText('保存并连接', 'Save and connect'))
          )
        )
      );
    }

    function TabContextMenu({ menu, onClose }) {
      const uiText = env.uiText;
      const tab = menu.tab;
      const left = Math.min(menu.x, Math.max(12, (win?.innerWidth || 1280) - 220));
      const top = Math.min(menu.y, Math.max(12, (win?.innerHeight || 800) - 160));
      return h(R.Fragment, null,
        h('div', { className: 'agy-ssh-popover-mask', onClick: onClose, onContextMenu: ev => { ev.preventDefault(); onClose(); } }),
        h('div', {
          className: 'agy-ssh-ctx-menu',
          'data-testid': 'agy-ssh-tab-context-menu',
          style: { left: `${left}px`, top: `${top}px` }
        },
          h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item',
            onClick: () => void handleSwitch(tab.host, tab.configFile)
          }, h('span', null, uiText('切换至此服务器', 'Switch to server'))),
          h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item',
            onClick: () => void handleTogglePin(tab)
          }, h('span', null, tab.pinned ? uiText('取消固定标签', 'Unpin tab') : uiText('固定到顶栏（关窗后保留入口）', 'Pin tab to bar'))),
          tab.open && h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item',
            onClick: () => { card = { host: tab.host, kind: 'upgrade', rect: { left: menu.x, bottom: menu.y } }; onClose(); }
          }, uiText('升级远端…', 'Upgrade remote…')),
          tab.open && tab.pinned && h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item',
            onClick: () => void handleCloseTab(tab.host, 'window', true)
          }, h('span', null, uiText('仅关闭本地窗口（保留固定标签）', 'Close window, keep pinned tab'))),
          h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item',
            onClick: () => void handleCloseTab(tab.host, 'window', false)
          }, h('span', null, tab.open ? uiText('关闭标签与本地窗口（远端继续跑）', 'Close tab & local window') : uiText('从顶栏移除此标签', 'Remove tab'))),
          tab.open && h('button', {
            type: 'button',
            className: 'agy-ssh-ctx-item agy-ssh-ctx-danger',
            onClick: () => void handleCloseTab(tab.host, 'stopServer', false)
          }, h('span', null, uiText('停止远端服务 (Stop SSH Server)…', 'Stop SSH Server…')))
        )
      );
    }

    const svg = (d, size = 13, strokeWidth = 2.2) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
    }, h('path', { d }));
    const ICON = {
      monitor: 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4',
      plus: 'M12 5v14M5 12h14',
      up: 'M12 19V5M5 12l7-7 7 7',
      alert: 'M12 7v6M12 17h.01',
      pin: 'M12 17v5M9 10.8V4h6v6.8l2 2.2v2H7v-2z'
    };

    function TopBarHost() {
      const [, force] = R.useState(0);
      R.useEffect(() => {
        const fn = () => force(n => n + 1);
        listeners.add(fn);
        return () => listeners.delete(fn);
      }, []);

      // Tick once a second while connecting so the elapsed time shows the window is not frozen.
      const connecting = Boolean(progress);
      R.useEffect(() => {
        if (!connecting) return undefined;
        const timer = setInterval(() => force(n => n + 1), 1000);
        return () => clearInterval(timer);
      }, [connecting]);

      if (!enabled) return null;

      const uiText = env.uiText;
      // shortcut: a step whose end was never reported is dropped after 5 minutes; no known step takes that long.
      const shown = progress && Date.now() - progress.startedAt < 300000 ? progress : null;
      const [step, percent, zhStep, enStep] = shown ? PROGRESS_STAGES[shown.stage] : [];
      const seconds = shown ? Math.max(0, Math.round((Date.now() - shown.startedAt) / 1000)) : 0;
      // Step 4 runs after the window is open, also for windows restored at startup.
      const progressText = shown && uiText(
        `${step < 4 ? '正在连接' : '正在设置'} ${shown.host}：${zhStep}（第 ${step}/4 步，已用 ${seconds} 秒）`,
        `${step < 4 ? 'Connecting to' : 'Setting up'} ${shown.host}: ${enStep} (step ${step} of 4, ${seconds}s)`
      );
      const curHost = data.currentHost || currentSshHostFromWindow();
      const isLocalActive = !curHost;
      const openCard = (ev, host, kind) => {
        ev.preventDefault();
        ev.stopPropagation();
        popoverOpen = false;
        contextMenu = null;
        card = { host, kind, rect: (ev.currentTarget.closest('.agy-ssh-tab-group') || ev.currentTarget).getBoundingClientRect() };
        emit();
      };

      return h(R.Fragment, null,
        h('div', {
          className: 'agy-ssh-strip',
          'data-testid': 'agy-ssh-server-tabbar',
          'data-mac': String(Boolean(env.isMac)),
          role: 'tablist',
          'aria-label': uiText('服务器窗口标签栏', 'SSH Server Tabs')
        },
          h('button', {
            type: 'button',
            role: 'tab',
            className: 'agy-ssh-tab',
            'data-testid': 'agy-ssh-tab-local',
            'data-active': String(isLocalActive),
            'aria-selected': String(isLocalActive),
            disabled: switchingHost !== null,
            title: uiText('切换到本机窗口', 'Switch to local window'),
            onClick: () => void handleSwitch('')
          },
            switchingHost === '' ? h('span', { className: 'agy-ssh-tab-spinner' }) : svg(ICON.monitor, 14, 2),
            h('span', null, uiText('本机', 'Local'))
          ),
          h('span', { className: 'agy-ssh-sep', 'aria-hidden': true }),
          h('div', { className: 'agy-ssh-tab-scroll', role: 'presentation' }, data.tabs.map(tab => {
            const active = curHost === tab.host;
            const busy = Boolean(tab.connecting || switchingHost === tab.host);
            const issue = tabIssue(tab);
            return h('div', { className: 'agy-ssh-tab-group', key: tab.host },
              h('button', {
                type: 'button',
                role: 'tab',
                className: 'agy-ssh-tab',
                'data-testid': 'agy-ssh-tab-item',
                'data-host': tab.host,
                'data-active': String(active),
                'aria-selected': String(active),
                disabled: switchingHost !== null && !active,
                title: tab.open
                  ? uiText(`${tab.host}（已连接，右键管理或点 × 仅关本地窗口）`, `${tab.host} (Connected; right-click for options)`)
                  : uiText(`${tab.host}（本地窗口已关，远端继续运行；点击重新连接）`, `${tab.host} (Window closed; click to reconnect)`),
                onClick: () => void handleSwitch(tab.host, tab.configFile),
                onAuxClick: ev => {
                  if (ev.button === 1) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    void handleCloseTab(tab.host, 'window', tab.pinned);
                  }
                },
                onContextMenu: ev => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  popoverOpen = false;
                  card = null;
                  contextMenu = { x: ev.clientX, y: ev.clientY, tab };
                  emit();
                }
              },
                busy
                  ? h('span', { className: 'agy-ssh-tab-spinner' })
                  : h('span', { className: 'agy-ssh-tab-dot', 'data-state': tab.open ? 'open' : 'closed' }),
                h('span', { className: 'agy-ssh-tab-name' }, tab.host),
                tab.pinned && h('span', { className: 'agy-ssh-tab-pin', title: uiText('已固定', 'Pinned') }, svg(ICON.pin, 11, 2))
              ),
              issue && h('button', {
                type: 'button',
                className: 'agy-ssh-badge',
                'data-kind': issue,
                'data-testid': 'agy-ssh-tab-badge',
                title: issue === 'account'
                  ? uiText('远端登录的 Google 账号和本机不同', 'The server is signed in to another Google account')
                  : uiText('远端的 Antigravity 服务或 Max 比本机旧', 'The server runs an older Antigravity or Max'),
                onClick: ev => openCard(ev, tab.host, issue)
              },
                svg(issue === 'account' ? ICON.alert : ICON.up, 10, 2.6),
                issue === 'account' ? uiText('账号不同', 'Account') : uiText('可升级', 'Update')
              ),
              tab.open && h('button', {
                type: 'button',
                className: 'agy-ssh-tab-close',
                'aria-label': uiText(`关闭 ${tab.host} 本地窗口`, `Close ${tab.host} window`),
                title: uiText('仅关闭本地窗口（远端对话照常继续跑）', 'Close local window (remote keeps running)'),
                onClick: ev => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  void handleCloseTab(tab.host, 'window', false);
                }
              }, '×')
            );
          })),
          h('button', {
            type: 'button',
            className: 'agy-ssh-tab agy-ssh-tab-add',
            'data-testid': 'agy-ssh-tab-add',
            title: uiText('连接新的 SSH 服务器', 'Connect to SSH host'),
            onClick: ev => {
              contextMenu = null;
              card = null;
              popoverAnchorRect = ev.currentTarget.getBoundingClientRect();
              popoverOpen = !popoverOpen;
              if (popoverOpen) void refreshData();
              emit();
            }
          }, svg(ICON.plus, 13), 'SSH'),
          shown && h('span', { className: 'agy-ssh-progress-label', 'data-testid': 'agy-ssh-progress-label', role: 'status' }, progressText)
        ),
        shown && h('div', {
          className: 'agy-ssh-progress',
          'data-testid': 'agy-ssh-progress',
          role: 'progressbar',
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'aria-valuenow': percent,
          'aria-valuetext': progressText
        }, h('div', { className: 'agy-ssh-progress-bar', style: { width: `${percent}%` } })),
        globalThis.ReactDOM.createPortal(h(R.Fragment, null,
          popoverOpen && h(AddHostPopover, {
            anchorRect: popoverAnchorRect,
            onClose: () => { popoverOpen = false; emit(); }
          }),
          addDialogOpen && h(AddServerDialog, { onClose: () => { addDialogOpen = false; emit(); } }),
          contextMenu && h(TabContextMenu, {
            menu: contextMenu,
            onClose: () => { contextMenu = null; emit(); }
          }),
          card && h(HostCard, { key: `${card.kind}:${card.host}`, info: card })
        ), doc.body)
      );
    }

    // Card behind a tab's badge (and the context menu's "Upgrade remote…").
    function HostCard({ info }) {
      const [working, setWorking] = R.useState(false);
      const [error, setError] = R.useState('');
      const { uiText } = env;
      const tab = data.tabs.find(item => item.host === info.host) || { host: info.host };
      const curHost = data.currentHost || currentSshHostFromWindow();
      // Server windows may only act on themselves (same rule the host enforces).
      const canAct = !curHost || curHost === info.host;
      const isAccount = info.kind === 'account';
      const close = () => { card = null; emit(); };
      const act = async (method, params, timeout) => {
        setError('');
        setWorking(true);
        try {
          const result = await env.request(method, params, timeout);
          if (!result?.ok) throw new Error(result?.error || uiText('操作未完成', 'The action did not finish'));
          close();
          return result;
        } catch (err) {
          setError(err?.message || String(err));
          return null;
        } finally {
          setWorking(false);
        }
      };
      const title = isAccount
        ? uiText(`${info.host} 登录的是另一个账号`, `${info.host} is signed in to another account`)
        : uiText(`${info.host} 和本机版本不一致`, `${info.host} is behind this desktop`);
      const rows = isAccount
        ? [[uiText('本机', 'Local'), maskEmail(data.localEmail) || '—'], [uiText('远端', 'Server'), maskEmail(tab.email) || '—']]
        : [[uiText('服务', 'Server'), `${tab.serverVersion || '—'} → ${appVersion || '—'}`], ['Max', `${tab.maxVersion || '—'} → ${maxVersion() || '—'}`]];
      const note = isAccount
        ? uiText('远端能用哪些模型由它登录的账号决定。点「在远端切换账号」会在那台服务器的窗口里打开 Google 登录，选本机这个账号即可；登录凭据不会被复制到服务器。',
          'The models a server offers follow its signed-in account. "Sign in on server" opens Google sign-in in that server\'s window; pick your local account. Credentials are never copied to the server.')
        : uiText('旧版本可能认不全新模型，也缺少本机已开启的规则。升级会先同步 Antigravity Max，再在系统弹窗确认重启远端服务；这台服务器上正在跑的任务会停止，完成后自动重新连上。只想同步 Max 的话，在系统弹窗里取消重启即可。',
          'Older servers may miss new models and the rules enabled here. Upgrading syncs Antigravity Max, then asks to restart the server; running remote tasks stop and the window reconnects. Cancel the restart to sync Max only.');
      const primary = !canAct
        ? [uiText('切换过去', 'Switch there'), () => { close(); void handleSwitch(info.host, tab.configFile); }]
        : isAccount
          ? [uiText('在远端切换账号', 'Sign in on server'), async () => {
            if (await act('sshTabs.relogin', { host: info.host }, 15000)) {
              env.notify?.({
                title: uiText('已打开 Google 登录', 'Google sign-in opened'),
                message: data.localEmail
                  ? uiText(`请在浏览器里选择 ${maskEmail(data.localEmail)}`, `Pick ${maskEmail(data.localEmail)} in the browser`)
                  : uiText('请在浏览器里选择本机使用的账号', 'Pick the account you use locally')
              });
            }
          }]
          : [working ? uiText('正在升级…', 'Upgrading…') : (appVersion ? uiText(`升级到 ${appVersion}`, `Upgrade to ${appVersion}`) : uiText('升级', 'Upgrade')),
            () => void act('sshTabs.upgrade', { host: info.host }, 480000)];
      const secondary = isAccount
        ? [uiText('忽略这台', 'Ignore'), () => void act('sshTabs.ignoreAccount', { host: info.host, ignore: true }, 10000)]
        : [uiText('稍后', 'Later'), close];
      const top = Math.min((win?.innerHeight || 800) - 260, (info.rect?.bottom || STRIP_H) + 8);
      const left = Math.min(Math.max(12, (info.rect?.left || 12) - 8), Math.max(12, (win?.innerWidth || 1280) - 356));
      return h(R.Fragment, null,
        h('div', { className: 'agy-ssh-popover-mask', onClick: working ? undefined : close }),
        h('div', {
          className: 'agy-ssh-popover',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': title,
          'data-testid': 'agy-ssh-host-card',
          style: { top: `${top}px`, left: `${left}px` },
          onKeyDown: event => { if (event.key === 'Escape' && !working) close(); }
        },
          h('strong', { style: { fontSize: 13 } }, title),
          h('div', { className: 'agy-ssh-card-kv' }, rows.flatMap(([label, value]) => [h('span', { key: `${label}k` }, label), h('b', { key: `${label}v` }, value)])),
          h('div', { className: 'agy-ssh-card-note' }, note),
          !canAct && h('div', { className: 'agy-ssh-card-note' }, uiText('请在本机窗口或这台服务器自己的窗口里操作。', 'Act from the local window or this server\'s own window.')),
          error && h('div', { role: 'alert', style: { color: 'var(--error, #ef4444)', fontSize: 11.5 } }, error),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
            h('button', { type: 'button', className: 'agy-ssh-tab', disabled: working, onClick: secondary[1] }, secondary[0]),
            h('button', { type: 'button', className: 'agy-ssh-pop-btn', autoFocus: true, disabled: working, onClick: primary[1] }, primary[0])
          )
        )
      );
    }

    // Windows/Linux paint native caption buttons over the page; match them to the strip.
    function setCaptionHeight(height) {
      const native = globalThis.electronNative;
      if (env.isMac || typeof native?.setTitleBarOverlay !== 'function' || native.customWindowControls === true) return;
      try { void Promise.resolve(native.setTitleBarOverlay({ height })).catch(() => {}); } catch {}
    }

    function ensureOverlay() {
      if (!doc?.body || !globalThis.ReactDOM?.createRoot || !globalThis.ReactDOM?.createPortal) return;
      if (!overlayMount) {
        overlayMount = doc.createElement('div');
        overlayMount.setAttribute('data-agy-powertools-root', 'ssh-tabs-overlay');
        overlayRoot = globalThis.ReactDOM.createRoot(overlayMount);
        overlayRoot.render(h(TopBarHost));
      }
      if (!overlayMount.isConnected) doc.body.appendChild(overlayMount);
      if (!doc.documentElement.hasAttribute('data-agy-ssh-strip')) {
        doc.documentElement.setAttribute('data-agy-ssh-strip', '');
        setCaptionHeight(STRIP_H);
      }
    }

    function removeOverlay() {
      overlayMount?.remove?.();
      if (doc?.documentElement?.hasAttribute('data-agy-ssh-strip')) {
        doc.documentElement.removeAttribute('data-agy-ssh-strip');
        setCaptionHeight(NATIVE_CAPTION_H);
      }
    }

    const onWindowFocus = () => { if (enabled) ensureOverlay(); void refreshData(); };
    win?.addEventListener('focus', onWindowFocus);
    globalThis.__agySshTabsRefresh = () => { void refreshData(); };
    globalThis.__agySshTabsProgress = update => setProgress(String(update?.host || ''), String(update?.stage || ''));
    globalThis.__agySshTabsUpgradeResult = result => env.notify?.({
      title: result.error
        ? env.uiText('远端安装或升级未完成', 'Remote installation or upgrade did not finish')
        : env.uiText('远端已重新连接', 'Reconnected to the SSH server'),
      message: result.error || `Antigravity Max ${result.version}`
    });

    function sync(nextOpts = {}) {
      if (disposed) return;
      const curSettings = typeof env.options === 'function' ? env.options() : {};
      const modEnabled = typeof nextOpts.enabled === 'boolean' ? nextOpts.enabled : true;
      enabled = Boolean(modEnabled && curSettings?.sshServerTabs !== false);
      if (!enabled) {
        popoverOpen = false;
        addDialogOpen = false;
        contextMenu = null;
        card = null;
        removeOverlay();
        emit();
        return;
      }
      ensureOverlay();
      if (!hydrated && !loading) void refreshData();
      emit();
    }

    function dispose() {
      disposed = true;
      enabled = false;
      if (globalThis.__agySshTabsRefresh) delete globalThis.__agySshTabsRefresh;
      delete globalThis.__agySshTabsUpgradeResult;
      delete globalThis.__agySshTabsProgress;
      win?.removeEventListener('focus', onWindowFocus);
      try { overlayRoot?.unmount?.(); } catch {}
      removeOverlay();
      overlayRoot = null;
      overlayMount = null;
      styleEl?.remove?.();
      listeners.clear();
    }

    return { sync, refresh: refreshData, dispose, get state() { return data; } };
  };
})();
