import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const AUTO_CONSOLE_CLEAN_INTERVAL_MS = 5 * 60 * 1000;

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { collectMemorySnapshot, restartLanguageServerSafely, runSafeMemoryBoost, setLsCooldownFile },
    { pruneDatabaseCache },
    { isRemoteSshEnvironment }
  ] = await Promise.all([
    importCoreLib('memory-booster.mjs'),
    importCoreLib('database.mjs'),
    importCoreLib('launcher.mjs')
  ]);
  if (ctx.dataDir) setLsCooldownFile(join(ctx.dataDir, 'memory-guard-ls-restart.txt'));

  bus.registerRpc('memory-guard', 'memory.snapshot', async request => {
    const activeConversationId = typeof request?.conversationId === 'string' ? request.conversationId.trim() : '';
    return collectMemorySnapshot({
      appDir: ctx.appDir,
      activeConversationId,
      isRemoteSsh: isRemoteSshEnvironment()
    });
  });

  bus.registerRpc('memory-guard', 'memory.boost', async request => {
    const activeConversationId = typeof request?.conversationId === 'string' ? request.conversationId.trim() : '';
    return runSafeMemoryBoost({
      appDir: ctx.appDir,
      activeConversationId,
      isRemoteSsh: isRemoteSshEnvironment(),
      onDiscardCaches: async ({ activeConversationId: keepCid }) => {
        const dbCachePruned = pruneDatabaseCache({
          appDataDir: ctx.appDir,
          keepConversationId: keepCid
        });
        const consoleCleared = typeof ctx.discardConsoleEntries === 'function'
          ? await ctx.discardConsoleEntries()
          : 0;
        return { consoleCleared, dbCachePruned };
      }
    });
  });

  bus.registerRpc('memory-guard', 'memory.restartLs', async request => {
    return restartLanguageServerSafely({
      isBusy: Boolean(request?.isBusy),
      isRemoteSsh: isRemoteSshEnvironment()
    });
  });

  const consoleTimer = setInterval(() => {
    try {
      const cur = ctx.settings?.get?.();
      if (cur && cur.enabled !== false && cur.memoryAutoCleanConsole !== false) {
        void ctx.discardConsoleEntries?.()?.catch?.(() => {});
      }
    } catch {}
  }, AUTO_CONSOLE_CLEAN_INTERVAL_MS);
  consoleTimer.unref?.();

  bus.onUnload('memory-guard', () => {
    clearInterval(consoleTimer);
  });
}
