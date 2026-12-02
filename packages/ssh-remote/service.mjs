import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSshTabsStore, createWindowRelay } from './window-relay.mjs';

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { saveHostToSshConfig },
    { validateSshDestination },
    { antigravityUserDataDir }
  ] = await Promise.all([
    importCoreLib('ssh-config.mjs'),
    importCoreLib('ssh-remote.mjs'),
    importCoreLib('paths.mjs')
  ]);

  const tabsStore = createSshTabsStore({ filePath: join(ctx.dataDir, 'ssh-tabs.json') });
  const relay = createWindowRelay({
    hubWindows: ctx.hubWindows,
    tabsStore,
    validateDestination: validateSshDestination,
    home: ctx.home,
    userDataDir: antigravityUserDataDir()
  });

  bus.on('hubWindows.changed', 'ssh-remote', () => {
    relay.broadcastRefresh();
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
