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
    let data = { currentHost: '', localOpen: true, tabs: [], availableHosts: [] };

    let popoverOpen = false;
    let popoverAnchorRect = null;
    let contextMenu = null; // { x, y, tab }
    let barLayout = { left: env.isMac ? 220 : 160, maxWidth: 560, visible: true };

    let overlayRoot = null;
    let overlayMount = null;
    let layoutRaf = 0;
    let resizeObs = null;
    const listeners = new Set();
    const emit = () => { for (const fn of listeners) { try { fn(); } catch {} } };

    const styleEl = doc?.createElement ? doc.createElement('style') : null;
    if (styleEl && doc?.head) {
      styleEl.setAttribute('data-agy-ssh-tabs-style', '1');
      styleEl.textContent = `
        @keyframes agy-ssh-tab-spin { to { transform: rotate(360deg); } }
        .agy-ssh-tabbar-wrap {
          position: fixed;
          top: 6px;
          z-index: 60;
          display: inline-flex;
          align-items: center;
          max-width: 60vw;
          pointer-events: auto;
          -webkit-app-region: no-drag;
          app-region: no-drag;
          user-select: none;
        }
        .agy-ssh-tabbar {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          height: 27px;
          padding: 2px;
          border-radius: 9px;
          border: 1px solid var(--border);
          background: color-mix(in srgb, var(--secondary) 72%, var(--background));
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
          overflow-x: auto;
          scrollbar-width: none;
          max-width: 100%;
        }
        .agy-ssh-tabbar::-webkit-scrollbar { display: none; }
        .agy-ssh-tab {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 21px;
          padding: 0 8px;
          border: 0;
          border-radius: 6.5px;
          background: transparent;
          color: var(--muted-foreground);
          font: inherit;
          font-size: 12px;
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
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
        }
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
          width: 15px;
          height: 15px;
          margin-left: 1px;
          margin-right: -3px;
          border-radius: 4px;
          color: var(--muted-foreground);
          opacity: 0.55;
          font-size: 11px;
          line-height: 1;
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

    function measureHeaderGap() {
      if (!doc || !win) return;
      const vw = win.innerWidth || 1280;
      if (vw < 520) {
        barLayout = { left: 160, maxWidth: 200, visible: false };
        return;
      }
      let leftBound = env.isMac ? 204 : 148;
      const sidebar = doc.querySelector('[data-testid="sidebar-split"] > div:first-child, aside:has([data-testid="conversation-list-sidebar"]), [role="navigation"][aria-label="Sidebar"]');
      if (sidebar) {
        const sbRect = sidebar.getBoundingClientRect();
        if (sbRect.width > 40 && sbRect.right > 0 && sbRect.right < vw * 0.55) {
          leftBound = Math.max(leftBound, Math.round(sbRect.right) + 12);
        }
      }

      let rightBound = vw - (env.isMac ? 118 : 230);
      // Scan top header strip elements to avoid covering left breadcrumb or right toolbar buttons.
      const topEls = doc.querySelectorAll('header *, [data-testid*="header"] *, button, a');
      for (const el of topEls) {
        if (!el.isConnected || el.closest('[data-agy-powertools-root="ssh-tabs-overlay"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom <= 0 || r.top > 38 || r.height <= 4 || r.width <= 4 || r.width > vw * 0.5) continue;
        const midX = (r.left + r.right) / 2;
        if (r.left >= leftBound - 8 && midX < vw * 0.46 && r.right < vw * 0.52) {
          // Breadcrumb or back/forward control on the left of center header
          const tag = el.tagName;
          if (tag === 'BUTTON' || tag === 'A' || tag === 'SPAN' || el.childElementCount === 0) {
            leftBound = Math.max(leftBound, Math.round(r.right) + 12);
          }
        } else if (midX > vw * 0.65 && r.left > leftBound + 120) {
          if (tagIsAction(el)) {
            rightBound = Math.min(rightBound, Math.round(r.left) - 10);
          }
        }
      }

      const avail = rightBound - leftBound;
      barLayout = {
        left: leftBound,
        maxWidth: Math.max(150, avail),
        visible: avail >= 145
      };
    }

    function tagIsAction(el) {
      const tag = el.tagName;
      return tag === 'BUTTON' || tag === 'A' || el.getAttribute('role') === 'button';
    }

    function scheduleMeasure() {
      if (disposed || !win) return;
      if (layoutRaf) return;
      layoutRaf = win.requestAnimationFrame(() => {
        layoutRaf = 0;
        const prev = `${barLayout.left}|${barLayout.maxWidth}|${barLayout.visible}`;
        measureHeaderGap();
        const next = `${barLayout.left}|${barLayout.maxWidth}|${barLayout.visible}`;
        if (prev !== next) emit();
      });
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
            tabs: Array.isArray(res.tabs) ? res.tabs : [],
            availableHosts: Array.isArray(res.availableHosts) ? res.availableHosts : []
          };
          hydrated = true;
          scheduleMeasure();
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

    function AddHostPopover({ anchorRect, onClose }) {
      const uiText = env.uiText;
      const [rawInput, setRawInput] = R.useState('');
      const [submitting, setSubmitting] = R.useState(false);
      const [errMsg, setErrMsg] = R.useState('');
      const inputRef = R.useRef(null);

      R.useEffect(() => {
        const t = setTimeout(() => inputRef.current?.focus?.(), 20);
        return () => clearTimeout(t);
      }, []);

      const parsedCmd = R.useMemo(() => {
        if (typeof parseSshCommand !== 'function') return null;
        return parseSshCommand(rawInput);
      }, [rawInput]);

      const query = rawInput.trim().toLowerCase();
      const filteredHosts = R.useMemo(() => {
        if (!query || parsedCmd) return data.availableHosts;
        return data.availableHosts.filter(item =>
          item.host.toLowerCase().includes(query) || (item.detail && item.detail.toLowerCase().includes(query))
        );
      }, [query, parsedCmd]);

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
            if (needSaveConfig) {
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
              ref: inputRef,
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
            `已解析 ${parsedCmd.user ? `${parsedCmd.user}@` : ''}${parsedCmd.host}${parsedCmd.port ? `:${parsedCmd.port}` : ''}${parsedCmd.hadTrailing ? '（已自动忽略末尾密码）' : ''}`,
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

    function TopBarHost() {
      const [, force] = R.useState(0);
      R.useEffect(() => {
        const fn = () => force(n => n + 1);
        listeners.add(fn);
        return () => listeners.delete(fn);
      }, []);

      if (!enabled || !barLayout.visible) return null;

      const uiText = env.uiText;
      const curHost = data.currentHost || currentSshHostFromWindow();
      const isLocalActive = !curHost;

      return h(R.Fragment, null,
        h('div', {
          className: 'agy-ssh-tabbar-wrap',
          'data-testid': 'agy-ssh-server-tabbar',
          style: { left: `${barLayout.left}px`, maxWidth: `${barLayout.maxWidth}px` }
        },
          h('div', { className: 'agy-ssh-tabbar', role: 'tablist', 'aria-label': uiText('服务器窗口标签栏', 'SSH Server Tabs') },
            h('button', {
              type: 'button',
              role: 'tab',
              className: 'agy-ssh-tab',
              'data-testid': 'agy-ssh-tab-local',
              'data-active': String(isLocalActive),
              'aria-selected': String(isLocalActive),
              disabled: switchingHost !== null,
              title: uiText('切换到本机窗口（同坐标无感切换）', 'Switch to local window'),
              onClick: () => void handleSwitch('')
            },
              switchingHost === ''
                ? h('span', { className: 'agy-ssh-tab-spinner' })
                : h('span', { style: { fontSize: 11.5 } }, '💻'),
              h('span', null, uiText('本机', 'Local'))
            ),
            data.tabs.map(tab => {
              const active = curHost === tab.host;
              const busy = Boolean(tab.connecting || switchingHost === tab.host);
              return h('button', {
                key: tab.host,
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
                  : uiText(`${tab.host}（本地窗口已关，远端继续运行；点击秒重连）`, `${tab.host} (Window closed; click to reconnect)`),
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
                  contextMenu = { x: ev.clientX, y: ev.clientY, tab };
                  emit();
                }
              },
                busy
                  ? h('span', { className: 'agy-ssh-tab-spinner' })
                  : h('span', { className: 'agy-ssh-tab-dot', 'data-state': tab.open ? 'open' : 'closed' }),
                h('span', { style: { maxWidth: 132, overflow: 'hidden', textOverflow: 'ellipsis' } }, tab.host),
                h('span', {
                  className: 'agy-ssh-tab-close',
                  role: 'button',
                  'aria-label': uiText(`关闭 ${tab.host} 本地窗口`, `Close ${tab.host} window`),
                  title: uiText('仅关闭本地窗口（远端对话照常继续跑）', 'Close local window (remote keeps running)'),
                  onClick: ev => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    void handleCloseTab(tab.host, 'window', false);
                  }
                }, '×')
              );
            }),
            h('button', {
              type: 'button',
              className: 'agy-ssh-tab',
              'data-testid': 'agy-ssh-tab-add',
              title: uiText('连接新 SSH 服务器（同位置打开）', 'Connect to SSH host'),
              onClick: ev => {
                contextMenu = null;
                popoverAnchorRect = ev.currentTarget.getBoundingClientRect();
                popoverOpen = !popoverOpen;
                if (popoverOpen) void refreshData();
                emit();
              }
            }, data.tabs.length === 0 ? '+ SSH' : '＋')
          )
        ),
        popoverOpen && h(AddHostPopover, {
          anchorRect: popoverAnchorRect,
          onClose: () => { popoverOpen = false; emit(); }
        }),
        contextMenu && h(TabContextMenu, {
          menu: contextMenu,
          onClose: () => { contextMenu = null; emit(); }
        })
      );
    }

    function ensureOverlay() {
      if (!doc || !doc.body || !globalThis.ReactDOM?.createRoot) return;
      if (!overlayMount || !overlayMount.isConnected) {
        overlayMount = doc.createElement('div');
        overlayMount.setAttribute('data-agy-powertools-root', 'ssh-tabs-overlay');
        doc.body.appendChild(overlayMount);
        overlayRoot = globalThis.ReactDOM.createRoot(overlayMount);
        overlayRoot.render(h(TopBarHost));
      }
    }

    const onWindowFocus = () => { void refreshData(); scheduleMeasure(); };
    const onWindowResize = () => scheduleMeasure();

    if (win) {
      win.addEventListener('focus', onWindowFocus);
      win.addEventListener('resize', onWindowResize);
      if (typeof ResizeObserver === 'function' && doc?.body) {
        resizeObs = new ResizeObserver(() => scheduleMeasure());
        try { resizeObs.observe(doc.body); } catch {}
      }
    }
    globalThis.__agySshTabsRefresh = () => { void refreshData(); };

    function sync(nextOpts = {}) {
      if (disposed) return;
      const curSettings = typeof env.options === 'function' ? env.options() : {};
      const modEnabled = typeof nextOpts.enabled === 'boolean' ? nextOpts.enabled : true;
      enabled = Boolean(modEnabled && curSettings?.sshServerTabs !== false);
      if (!enabled) {
        popoverOpen = false;
        contextMenu = null;
        emit();
        return;
      }
      ensureOverlay();
      measureHeaderGap();
      if (!hydrated && !loading) void refreshData();
      emit();
    }

    function dispose() {
      disposed = true;
      enabled = false;
      if (globalThis.__agySshTabsRefresh) delete globalThis.__agySshTabsRefresh;
      if (win) {
        win.removeEventListener('focus', onWindowFocus);
        win.removeEventListener('resize', onWindowResize);
        if (layoutRaf) win.cancelAnimationFrame(layoutRaf);
      }
      try { resizeObs?.disconnect?.(); } catch {}
      resizeObs = null;
      try { overlayRoot?.unmount?.(); } catch {}
      overlayMount?.remove?.();
      overlayRoot = null;
      overlayMount = null;
      styleEl?.remove?.();
      listeners.clear();
    }

    return { sync, refresh: refreshData, dispose, get state() { return data; } };
  };
})();
