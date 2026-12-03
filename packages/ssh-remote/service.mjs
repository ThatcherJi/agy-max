import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSshTabsStore, createWindowRelay } from './window-relay.mjs';
import { createEgressTunnels, startEgressProxy } from './remote-egress.mjs';
import { installSshKey } from './ssh-key.mjs';

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { saveHostToSshConfig, isValidProxyJump },
    { parseSshTarget, resolveSshWindowConfig, validateSshDestination },
    { antigravityUserDataDir },
    { collectPackage, encodePackage },
    { checkForUpdates, compareVersions },
    { fetchVerifiedUpdatePackage },
    { createRemoteMaxInstaller },
    { PORTABLE_SETTINGS_KEYS }
  ] = await Promise.all([
    importCoreLib('ssh-config.mjs'),
    importCoreLib('ssh-remote.mjs'),
    importCoreLib('paths.mjs'),
    importCoreLib('package.mjs'),
    importCoreLib('updates.mjs'),
    importCoreLib('update-manager.mjs'),
    import('./remote-max.mjs'),
    importCoreLib('prism-service.mjs')
  ]);

  // Settings that change what Max does on the server (prompt rules, hooks) on top of the exportable UI ones.
  const remoteSettingKeys = [...PORTABLE_SETTINGS_KEYS, 'enabled', 'stageUpdates', 'efficientIO', 'pragmaticCoding'];
  const localRemoteSettings = () => {
    const current = ctx.settings?.get?.() || {};
    return Object.fromEntries(remoteSettingKeys.filter(key => Object.hasOwn(current, key)).map(key => [key, current[key]]));
  };

  const userDataDir = antigravityUserDataDir();
  let installedBundle;
  const installRemoteMax = createRemoteMaxInstaller({
    targetOf: parseSshTarget,
    configOf: host => resolveSshWindowConfig(host, { userDataDir }),
    installedBundle: () => {
      if (!installedBundle) {
        const bundle = collectPackage(ctx.pluginRoot);
        installedBundle = { version: bundle.version, bytes: encodePackage(bundle) };
      }
      return installedBundle;
    },
    latestBundle: async currentVersion => {
      const release = await checkForUpdates({ currentVersion });
      if (release.status === 'current') return null;
      if (release.status !== 'available' || !release.canInstall) throw Error('无法获取可校验的 Antigravity Max 最新发行包');
      const { bytes } = await fetchVerifiedUpdatePackage(release.asset, release.version);
      return { version: release.version, bytes };
    },
    compareVersions
  });
  // shortcut: settings are pushed when a server window opens, not on every local change; push on settings change if users ask.
  const syncRemote = (host, options = {}) => installRemoteMax(host, { ...options, settings: localRemoteSettings() });

  // Hosts that cannot reach Google directly borrow this desktop's network: the local Antigravity can, by definition.
  const sshTargetArgs = host => {
    const { host: destination, port } = parseSshTarget(host);
    const { configFile } = resolveSshWindowConfig(host, { userDataDir });
    return [...(port ? ['-p', port] : []), ...(configFile ? ['-F', configFile] : []), '--', destination];
  };
  let egress = null;
  const tunnels = createEgressTunnels({
    sshArgsFor: sshTargetArgs,
    localPort: () => egress.port,
    ssh: process.env.ANTIGRAVITY_SSH_BIN || (process.platform === 'win32' ? 'ssh.exe' : 'ssh')
  });
  const stopTunnels = () => tunnels.stopAll();
  process.once('exit', stopTunnels);
  bus.onUnload('ssh-remote', () => {
    process.off('exit', stopTunnels);
    stopTunnels();
    egress?.close();
  });
  const prepareRemote = async host => {
    const prep = await installRemoteMax.prepare(host);
    if (prep.google === 0) {
      egress ||= await startEgressProxy();
      const fresh = !tunnels.active(host);
      tunnels.ensure(host);
      // ExitOnForwardFailure ends the tunnel at once if the port is taken; give it a moment to come up.
      if (fresh) await new Promise(resolve => setTimeout(resolve, 2500));
    }
    return prep;
  };
  const tabsStore = createSshTabsStore({ filePath: join(ctx.dataDir, 'ssh-tabs.json') });
  // The window the user is looking at changes mid-connection (source, then the new server window), so tell all of them.
  let currentProgress = null;
  const reportProgress = (host, stage) => {
    if (stage !== 'done') currentProgress = { host, stage };
    else if (currentProgress?.host === host) currentProgress = null;
    const call = `globalThis.__agySshTabsProgress?.(${JSON.stringify({ host, stage })})`;
    for (const { targetId } of ctx.hubWindows?.list() || []) void ctx.hubWindows.evalIn(targetId, call, { awaitPromise: false }).catch(() => {});
  };
  const relay = createWindowRelay({
    hubWindows: ctx.hubWindows,
    tabsStore,
    validateDestination: validateSshDestination,
    home: ctx.home,
    userDataDir,
    syncRemote,
    prepareRemote,
    restartStaleServer: host => installRemoteMax.prepare(host, 'restart'),
    onProgress: reportProgress
  });

  // Keyed by window: a reconnect after an upgrade opens a new window and is checked again.
  const provisioned = new Set();
  bus.on('hubWindows.changed', 'ssh-remote', () => {
    relay.broadcastRefresh();
    for (const { sshHost, targetId } of ctx.hubWindows?.list() || []) {
      if (!sshHost || provisioned.has(targetId)) continue;
      provisioned.add(targetId);
      void relay.provision(sshHost, targetId).catch(error => {
        const message = String(error?.message || error).split('\n')[0];
        void ctx.hubWindows.evalIn(targetId, `globalThis.__agySshTabsUpgradeResult?.(${JSON.stringify({ error: message })})`).catch(() => {});
      });
    }
  });

  bus.registerRpc('ssh-remote', 'sshTabs.', async (request, rpcCtx) => {
    const callerHost = (await rpcCtx.resolveHost()) || '';
    const sourceTargetId = rpcCtx.clientId || '';

    if (request.method === 'sshTabs.list') {
      return { ...relay.snapshot(callerHost), progress: currentProgress };
    }
    if (request.method === 'sshTabs.switch') {
      return relay.switchTo({
        sourceTargetId,
        callerHost,
        targetHost: request.host || '',
        configFile: request.configFile || ''
      });
    }
    if (request.method === 'sshTabs.close') {
      return relay.closeTab({
        sourceTargetId,
        callerHost,
        host: request.host || '',
        mode: request.mode || 'window',
        keepPinnedTab: request.keepPinnedTab === true
      });
    }
    if (request.method === 'sshTabs.pin') {
      return relay.pinTab(request.host || '', request.pinned !== false);
    }
    if (request.method === 'sshTabs.upgrade' || request.method === 'sshTabs.relogin') {
      if (rpcCtx.sshKind === 'ssh' && (!callerHost || callerHost !== request.host)) throw Error('只能从本机窗口或该服务器自己的窗口操作');
      return request.method === 'sshTabs.upgrade' ? relay.upgrade(request.host) : relay.relogin(request.host);
    }
    if (request.method === 'sshTabs.ignoreAccount') {
      return relay.ignoreAccount(request.host || '', request.ignore !== false);
    }
    throw new Error('不支持的顶栏服务器标签操作');
  });

  bus.registerRpc('ssh-remote', 'ssh.installKey', async (request, rpcCtx) => {
    if (rpcCtx.sshKind === 'ssh') throw Error('只能在本机窗口配置免密登录');
    // The setting switches off recognising pasted commands; the add-server form is an explicit request.
    if (request.source !== 'form' && !ctx.settings.get().sshCommandPaste) throw new Error('SSH 命令识别已关闭');
    const user = String(request.user || '').trim();
    const host = String(request.host || '').trim();
    const port = Number(request.port) || 0;
    const destination = validateSshDestination(`${user ? `${user}@` : ''}${host}`);
    if (port && (!Number.isInteger(port) || port < 1 || port > 65535)) throw Error('无效的 SSH 端口');
    const proxyJump = String(request.proxyJump || '').trim();
    if (proxyJump && !isValidProxyJump(proxyJump)) throw Error('无效的 ProxyJump 参数');
    const targetArgs = [...(port ? ['-p', String(port)] : []), ...(proxyJump ? ['-J', proxyJump] : []), '--', destination];
    const { identityFile } = await installSshKey({ targetArgs, password: request.password, home: ctx.home });
    const saved = saveHostToSshConfig({ alias: request.alias, host, user, port, identityFile, proxyJump });
    relay.broadcastRefresh();
    return saved;
  });

  bus.registerRpc('ssh-remote', 'ssh.saveConfigHost', async (request) => {
    if (request.source !== 'form' && !ctx.settings.get().sshCommandPaste) throw new Error('SSH 命令识别已关闭');
    const saved = saveHostToSshConfig({
      alias: request.alias,
      host: request.host,
      user: request.user,
      port: request.port,
      identityFile: request.identityFile,
      proxyJump: request.proxyJump,
      forwardAgent: request.forwardAgent
    });
    relay.broadcastRefresh();
    return saved;
  });
}
