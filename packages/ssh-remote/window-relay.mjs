import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    renameSync(tmp, filePath);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function parseSshConfigHosts(content = '') {
  const lines = String(content || '').split(/\r?\n/);
  const hosts = [];
  let current = null;
  const flush = () => {
    if (current && current.aliases.length) {
      for (const alias of current.aliases) {
        if (!alias || /[*?!]/.test(alias)) continue;
        hosts.push({
          alias,
          host: current.hostName || alias,
          user: current.user || '',
          port: current.port || 22
        });
      }
    }
    current = null;
  };
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^"(.*)"$/, '$1');
    if (key === 'host') {
      flush();
      current = { aliases: val.split(/\s+/).filter(Boolean), hostName: '', user: '', port: 0 };
      continue;
    }
    if (key === 'match') {
      flush();
      continue;
    }
    if (!current) continue;
    if (key === 'hostname' && !current.hostName) current.hostName = val;
    else if (key === 'user' && !current.user) current.user = val;
    else if (key === 'port' && !current.port) {
      const p = Number(val);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) current.port = p;
    }
  }
  flush();
  const seen = new Set();
  return hosts.filter(item => {
    if (seen.has(item.alias)) return false;
    seen.add(item.alias);
    return true;
  });
}

export function listLocalSshConfigHosts({ home = homedir() } = {}) {
  const cfgPath = join(home, '.ssh', 'config');
  try {
    const st = lstatSync(cfgPath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return [];
    return parseSshConfigHosts(readFileSync(cfgPath, 'utf8'));
  } catch {
    return [];
  }
}

export function readRecentAppSshHosts(userDataDir) {
  if (!userDataDir) return [];
  const out = [];
  const seen = new Set();
  const pushHost = (host, configFile = '') => {
    const h = typeof host === 'string' ? host.trim() : '';
    if (!h || h.length > 255 || seen.has(h)) return;
    seen.add(h);
    out.push({
      host: h,
      configFile: typeof configFile === 'string' ? configFile.trim() : ''
    });
  };

  const winState = readJsonSafe(join(userDataDir, 'ssh_windows.json'), null);
  for (const w of Array.isArray(winState?.windows) ? winState.windows : []) {
    pushHost(w?.host, w?.configFile);
  }

  const storage = readJsonSafe(join(userDataDir, 'app_storage.json'), null);
  if (storage && typeof storage === 'object') {
    let recent = storage['ssh.recentConnections'];
    if (typeof recent === 'string') {
      try { recent = JSON.parse(recent); } catch { recent = null; }
    }
    for (const item of Array.isArray(recent) ? recent : []) {
      pushHost(item?.host, item?.configFile);
    }
    let legacyHosts = storage['ssh.recentHosts'];
    if (typeof legacyHosts === 'string') {
      try { legacyHosts = JSON.parse(legacyHosts); } catch { legacyHosts = null; }
    }
    for (const h of Array.isArray(legacyHosts) ? legacyHosts : []) {
      pushHost(h, '');
    }
  }
  return out;
}

export function createSshTabsStore({ filePath }) {
  function loadRaw() {
    const parsed = readJsonSafe(filePath, { format: 1, tabs: [] });
    return Array.isArray(parsed?.tabs) ? parsed.tabs : [];
  }

  function sanitizeTabs(list) {
    const seen = new Set();
    const clean = [];
    for (const item of Array.isArray(list) ? list : []) {
      const host = typeof item?.host === 'string' ? item.host.trim() : '';
      if (!host || host.length > 255 || seen.has(host)) continue;
      seen.add(host);
      clean.push({
        host,
        configFile: typeof item?.configFile === 'string' ? item.configFile.trim() : '',
        pinned: Boolean(item?.pinned),
        updatedAtMs: Number(item?.updatedAtMs) || Date.now()
      });
    }
    return clean;
  }

  function list() {
    return sanitizeTabs(loadRaw());
  }

  function save(tabs) {
    const clean = sanitizeTabs(tabs);
    writeJsonAtomic(filePath, { format: 1, tabs: clean });
    return clean;
  }

  function upsert(host, { configFile, pinned } = {}) {
    const cleanHost = String(host || '').trim();
    if (!cleanHost) return list();
    const cur = list();
    const idx = cur.findIndex(t => t.host === cleanHost);
    if (idx >= 0) {
      cur[idx] = {
        ...cur[idx],
        ...(typeof configFile === 'string' && configFile ? { configFile: configFile.trim() } : {}),
        ...(typeof pinned === 'boolean' ? { pinned } : {}),
        updatedAtMs: Date.now()
      };
    } else {
      cur.push({
        host: cleanHost,
        configFile: typeof configFile === 'string' ? configFile.trim() : '',
        pinned: Boolean(pinned),
        updatedAtMs: Date.now()
      });
    }
    return save(cur);
  }

  function setPinned(host, pinned) {
    return upsert(host, { pinned: Boolean(pinned) });
  }

  function remove(host, { forceUnpin = false } = {}) {
    const cleanHost = String(host || '').trim();
    const cur = list();
    const next = cur.filter(t => {
      if (t.host !== cleanHost) return true;
      return !forceUnpin && t.pinned;
    });
    return save(next);
  }

  return { list, save, upsert, setPinned, remove };
}

export function createWindowRelay({
  hubWindows,
  tabsStore,
  validateDestination,
  home = homedir(),
  userDataDir = '',
  sleep = ms => new Promise(r => setTimeout(r, ms))
}) {
  const connectingHosts = new Set();
  const closedUnpinnedHosts = new Set();

  function getHubList() {
    return typeof hubWindows?.list === 'function' ? hubWindows.list() : [];
  }

  function findLocalWindow(list = getHubList()) {
    return list.find(w => !w.sshHost && w.sshKind !== 'ssh') || null;
  }

  function findHostWindow(host, list = getHubList()) {
    return list.find(w => w.sshHost === host) || null;
  }

  function broadcastRefresh() {
    const list = getHubList();
    for (const win of list) {
      void hubWindows.evalIn?.(win.targetId, 'globalThis.__agySshTabsRefresh?.()', { awaitPromise: false }).catch(() => {});
    }
  }

  async function readWindowBounds(targetId) {
    if (!targetId) return null;
    try {
      const info = await hubWindows.cdpSend(targetId, 'Browser.getWindowForTarget', { targetId });
      if (info?.bounds && typeof info.bounds === 'object') {
        return {
          left: info.bounds.left,
          top: info.bounds.top,
          width: info.bounds.width,
          height: info.bounds.height,
          windowState: info.bounds.windowState || 'normal'
        };
      }
    } catch { /* BaseWindow or older target: fall back to DOM metrics. */ }
    try {
      const dom = await hubWindows.evalIn(targetId, `(async()=>{const max=Boolean(await globalThis.electronNative?.isMaximized?.().catch(()=>false));return{left:Math.round(window.screenX||0),top:Math.round(window.screenY||0),width:Math.round(window.outerWidth||0),height:Math.round(window.outerHeight||0),windowState:max?'maximized':'normal'};})()`);
      if (dom && typeof dom === 'object' && dom.width >= 320 && dom.height >= 240) return dom;
    } catch {}
    return null;
  }

  async function applyWindowBounds(targetId, bounds) {
    if (!targetId || !bounds || bounds.windowState === 'fullscreen') return false;
    try {
      const info = await hubWindows.cdpSend(targetId, 'Browser.getWindowForTarget', { targetId });
      const windowId = info?.windowId;
      if (Number.isInteger(windowId)) {
        if (info.bounds?.windowState === 'minimized') {
          await hubWindows.cdpSend(targetId, 'Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        }
        if (bounds.windowState === 'maximized') {
          await hubWindows.cdpSend(targetId, 'Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
        } else if (bounds.width >= 320 && bounds.height >= 240) {
          await hubWindows.cdpSend(targetId, 'Browser.setWindowBounds', {
            windowId,
            bounds: {
              left: Math.round(bounds.left),
              top: Math.round(bounds.top),
              width: Math.round(bounds.width),
              height: Math.round(bounds.height),
              windowState: 'normal'
            }
          });
        }
        return true;
      }
    } catch { /* BaseWindow fallback below. */ }
    try {
      if (bounds.windowState === 'maximized') {
        await hubWindows.evalIn(targetId, 'globalThis.electronNative?.maximize?.()');
      } else {
        const isMax = await hubWindows.evalIn(targetId, 'globalThis.electronNative?.isMaximized?.()').catch(() => false);
        if (isMax) await hubWindows.evalIn(targetId, 'globalThis.electronNative?.unmaximize?.()');
      }
    } catch {}
    return false;
  }

  async function minimizeWindow(targetId, sourceBounds) {
    if (!targetId || sourceBounds?.windowState === 'fullscreen') return;
    try {
      const info = await hubWindows.cdpSend(targetId, 'Browser.getWindowForTarget', { targetId });
      if (Number.isInteger(info?.windowId)) {
        await hubWindows.cdpSend(targetId, 'Browser.setWindowBounds', { windowId: info.windowId, bounds: { windowState: 'minimized' } });
        return;
      }
    } catch {}
    await hubWindows.evalIn(targetId, 'globalThis.electronNative?.minimize?.()').catch(() => {});
  }

  function buildTabsSnapshot(callerHost = '') {
    const windows = getHubList();
    const openHosts = new Set(windows.map(w => w.sshHost).filter(Boolean));
    for (const h of openHosts) {
      if (!closedUnpinnedHosts.has(h)) {
        tabsStore.upsert(h);
      } else {
        // User reopened this host natively; welcome it back to the tab strip.
        closedUnpinnedHosts.delete(h);
        tabsStore.upsert(h);
      }
    }

    const saved = tabsStore.list();
    // Keep pinned tabs, currently open tabs, and any connecting tabs in the strip.
    const visibleSaved = saved.filter(t => t.pinned || openHosts.has(t.host) || connectingHosts.has(t.host));
    const seen = new Set(visibleSaved.map(t => t.host));
    for (const h of connectingHosts) {
      if (!seen.has(h)) {
        visibleSaved.push({ host: h, configFile: '', pinned: false });
        seen.add(h);
      }
    }

    const tabs = visibleSaved.map(t => ({
      host: t.host,
      configFile: t.configFile || '',
      pinned: Boolean(t.pinned),
      open: openHosts.has(t.host),
      connecting: connectingHosts.has(t.host)
    }));

    const configHosts = listLocalSshConfigHosts({ home });
    const recentHosts = readRecentAppSshHosts(userDataDir);
    const candidateMap = new Map();
    for (const r of recentHosts) {
      candidateMap.set(r.host, {
        host: r.host,
        detail: '',
        configFile: r.configFile || '',
        source: 'recent',
        open: openHosts.has(r.host)
      });
    }
    for (const c of configHosts) {
      const detail = `${c.user ? `${c.user}@` : ''}${c.host}${c.port && c.port !== 22 ? `:${c.port}` : ''}`;
      const existing = candidateMap.get(c.alias);
      candidateMap.set(c.alias, {
        host: c.alias,
        detail: detail !== c.alias ? detail : (existing?.detail || ''),
        configFile: existing?.configFile || '',
        source: existing ? 'recent' : 'config',
        open: openHosts.has(c.alias)
      });
    }

    return {
      ok: true,
      currentHost: callerHost || '',
      localOpen: Boolean(findLocalWindow(windows)),
      tabs,
      availableHosts: [...candidateMap.values()]
    };
  }

  async function waitForHostWindow(host, timeoutMs = 4500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await hubWindows.pollNow?.().catch(() => {});
      const found = findHostWindow(host);
      if (found) return found;
      await sleep(80);
    }
    return null;
  }

  async function waitForLocalWindow(timeoutMs = 3500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await hubWindows.pollNow?.().catch(() => {});
      const found = findLocalWindow();
      if (found) return found;
      await sleep(80);
    }
    return null;
  }

  async function switchTo({ sourceTargetId, callerHost = '', targetHost = '', configFile = '' }) {
    const wantLocal = !targetHost || targetHost === 'local';
    const destHost = wantLocal ? '' : validateDestination(targetHost);
    if (callerHost === destHost && sourceTargetId) {
      return { ok: true, noop: true, host: destHost };
    }

    const sourceBounds = await readWindowBounds(sourceTargetId);

    if (wantLocal) {
      let localWin = findLocalWindow();
      if (localWin) {
        await applyWindowBounds(localWin.targetId, sourceBounds);
      }
      if (sourceTargetId && callerHost) {
        await hubWindows.evalIn(sourceTargetId, 'globalThis.sshRemote?.openLocalWindow?.()').catch(() => {});
      }
      if (!localWin) {
        localWin = await waitForLocalWindow(3000);
        if (localWin) await applyWindowBounds(localWin.targetId, sourceBounds);
      }
      if (localWin) {
        await hubWindows.cdpSend(localWin.targetId, 'Page.bringToFront').catch(() => {});
      }
      if (sourceTargetId && (!localWin || localWin.targetId !== sourceTargetId)) {
        await minimizeWindow(sourceTargetId, sourceBounds);
      }
      broadcastRefresh();
      return { ok: true, host: '' };
    }

    closedUnpinnedHosts.delete(destHost);
    const savedEntry = tabsStore.list().find(t => t.host === destHost);
    const resolvedConfigFile = configFile || savedEntry?.configFile || '';
    tabsStore.upsert(destHost, { configFile: resolvedConfigFile });

    let destWin = findHostWindow(destHost);
    let localWin = findLocalWindow();

    if (destWin) {
      await applyWindowBounds(destWin.targetId, sourceBounds);
      if (localWin) {
        void hubWindows.evalIn(
          localWin.targetId,
          `globalThis.sshRemote?.connect?.(${JSON.stringify(destHost)},${JSON.stringify(resolvedConfigFile ? { configFile: resolvedConfigFile } : {})})`
        ).catch(() => {});
      }
      await hubWindows.cdpSend(destWin.targetId, 'Page.bringToFront').catch(() => {});
      if (sourceTargetId && sourceTargetId !== destWin.targetId) {
        await minimizeWindow(sourceTargetId, sourceBounds);
      }
      broadcastRefresh();
      return { ok: true, host: destHost, reused: true };
    }

    connectingHosts.add(destHost);
    broadcastRefresh();
    try {
      if (!localWin && sourceTargetId && callerHost) {
        await hubWindows.evalIn(sourceTargetId, 'globalThis.sshRemote?.openLocalWindow?.()').catch(() => {});
        localWin = await waitForLocalWindow(3000);
      }
      if (!localWin) {
        throw new Error('未找到本地主窗口以发起原生 SSH 连接，请先点击「本机」打开主窗口');
      }

      const connectRes = await hubWindows.evalIn(
        localWin.targetId,
        `globalThis.sshRemote?.connect?.(${JSON.stringify(destHost)},${JSON.stringify(resolvedConfigFile ? { configFile: resolvedConfigFile } : {})})`
      );
      if (connectRes && connectRes.ok === false) {
        // If user cancelled or connection failed, drop unpinned newly-added tab if it never opened.
        if (!savedEntry?.pinned) tabsStore.remove(destHost, { forceUnpin: false });
        throw new Error(connectRes.message || `无法连接到 ${destHost}`);
      }

      destWin = await waitForHostWindow(destHost, 4500);
      if (destWin) {
        await applyWindowBounds(destWin.targetId, sourceBounds);
        await hubWindows.cdpSend(destWin.targetId, 'Page.bringToFront').catch(() => {});
      }
      if (sourceTargetId && (!destWin || sourceTargetId !== destWin.targetId)) {
        await minimizeWindow(sourceTargetId, sourceBounds);
      }
      return { ok: true, host: destHost, reused: false };
    } finally {
      connectingHosts.delete(destHost);
      broadcastRefresh();
    }
  }

  async function closeTab({ sourceTargetId, callerHost = '', host, mode = 'window', keepPinnedTab = false }) {
    const targetHost = validateDestination(host);
    const targetWin = findHostWindow(targetHost);

    if (mode === 'stopServer') {
      if (!targetWin) {
        tabsStore.remove(targetHost, { forceUnpin: true });
        closedUnpinnedHosts.add(targetHost);
        broadcastRefresh();
        return { ok: true, stopped: false, closed: true };
      }
      // stopServer opens Antigravity's native confirmation sheet on that SSH window, so bring it forward first.
      if (sourceTargetId && sourceTargetId !== targetWin.targetId) {
        await switchTo({ sourceTargetId, callerHost, targetHost });
      }
      await hubWindows.evalIn(targetWin.targetId, 'globalThis.sshRemote?.stopServer?.()', { awaitPromise: false }).catch(() => {});
      return { ok: true, stoppingPrompted: true };
    }

    // Default mode === 'window': close local window ONLY, leaving remote language_server & agents running!
    const wasActive = callerHost === targetHost;
    const savedBefore = tabsStore.list();
    if (!keepPinnedTab) {
      tabsStore.remove(targetHost, { forceUnpin: true });
      closedUnpinnedHosts.add(targetHost);
    }

    if (wasActive && targetWin) {
      const remainingOpen = savedBefore
        .filter(t => t.host !== targetHost && Boolean(findHostWindow(t.host)))
        .map(t => t.host);
      const fallbackHost = remainingOpen[remainingOpen.length - 1] || '';
      await switchTo({ sourceTargetId: targetWin.targetId, callerHost: targetHost, targetHost: fallbackHost }).catch(() => {});
    }

    if (targetWin) {
      await hubWindows.evalIn(targetWin.targetId, 'globalThis.electronNative?.close?.()', { awaitPromise: false }).catch(() => {});
      await sleep(120);
      await hubWindows.pollNow?.().catch(() => {});
    }

    broadcastRefresh();
    return { ok: true, closedWindow: Boolean(targetWin), remoteKeptRunning: true };
  }

  function pinTab(host, pinned = true) {
    const targetHost = validateDestination(host);
    closedUnpinnedHosts.delete(targetHost);
    tabsStore.setPinned(targetHost, Boolean(pinned));
    broadcastRefresh();
    return { ok: true, host: targetHost, pinned: Boolean(pinned) };
  }

  return {
    snapshot: buildTabsSnapshot,
    switchTo,
    closeTab,
    pinTab,
    broadcastRefresh
  };
}
