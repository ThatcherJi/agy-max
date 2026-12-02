import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSshTabsStore, createWindowRelay } from './window-relay.mjs';

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { saveHostToSshConfig },
    { parseSshTarget, resolveSshWindowConfig, validateSshDestination },
    { antigravityUserDataDir },
    { collectPackage, encodePackage },
    { checkForUpdates, compareVersions },
    { fetchVerifiedUpdatePackage },
    { createRemoteMaxInstaller }
  ] = await Promise.all([
    importCoreLib('ssh-config.mjs'),
    importCoreLib('ssh-remote.mjs'),
    importCoreLib('paths.mjs'),
    importCoreLib('package.mjs'),
    importCoreLib('updates.mjs'),
    importCoreLib('update-manager.mjs'),
    import('./remote-max.mjs')
  ]);

  const userDataDir = antigravityUserDataDir();
  let installedBundle;
  const syncRemote = createRemoteMaxInstaller({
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
  const tabsStore = createSshTabsStore({ filePath: join(ctx.dataDir, 'ssh-tabs.json') });
  const relay = createWindowRelay({
    hubWindows: ctx.hubWindows,
    tabsStore,
    validateDestination: validateSshDestination,
    home: ctx.home,
    userDataDir,
    syncRemote
  });

  const provisioned = new Set();
  bus.on('hubWindows.changed', 'ssh-remote', () => {
    relay.broadcastRefresh();
    for (const { sshHost, targetId } of ctx.hubWindows?.list() || []) {
      if (!sshHost || provisioned.has(sshHost)) continue;
      provisioned.add(sshHost);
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
      return relay.snapshot(callerHost);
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
    if (request.method === 'sshTabs.upgrade') {
      if (rpcCtx.sshKind === 'ssh' && (!callerHost || callerHost !== request.host)) throw Error('只能从远端窗口升级当前连接');
      return relay.upgrade(request.host);
    }
    throw new Error('不支持的顶栏服务器标签操作');
  });

  bus.registerRpc('ssh-remote', 'ssh.saveConfigHost', async (request) => {
    if (!ctx.settings.get().sshCommandPaste) throw new Error('SSH 命令识别已关闭');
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
