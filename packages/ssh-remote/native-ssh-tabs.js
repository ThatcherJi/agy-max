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
          emit();
        }
      } catch {
        data = { ...data, currentHost: data.currentHost || currentSshHostFromWindow() };
      } finally {
        loading = false;
      }
      return data;
    }

    async function handleSwitch(targetHost, configFile = '') {
      const normTarget = String(targetHost || '').trim();
      const curHost = data.currentHost || currentSshHostFromWindow();
      if (normTarget === curHost || switchingHost !== null) return;
      switchingHost = normTarget;
      popoverOpen = false;
      contextMenu = null;
      emit();
      try {
        await env.request('sshTabs.switch', { host: normTarget, configFile }, 45000);
        await refreshData();
      } catch (err) {
        env.notify?.({
          title: env.uiText('切换服务器失败', 'Failed to switch SSH host'),
          message: err?.message || String(err)
        });
      } finally {
        switchingHost = null;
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
          h('div', { style: { fontWeight: 600, fontSize: 12.5 } },
            uiText('连接远程 SSH 服务器（同位置切窗）', 'Open SSH Server Tab')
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

      if (!enabled) return null;

      const uiText = env.uiText;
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
          }, svg(ICON.plus, 13), 'SSH')
        ),
        globalThis.ReactDOM.createPortal(h(R.Fragment, null,
          popoverOpen && h(AddHostPopover, {
            anchorRect: popoverAnchorRect,
            onClose: () => { popoverOpen = false; emit(); }
          }),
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
