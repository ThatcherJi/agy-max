import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const AUTO_CONSOLE_CLEAN_INTERVAL_MS = 5 * 60 * 1000;
const DETAILS_SAMPLE_AGE_MS = 15_000;
const INDICATOR_SAMPLE_AGE_MS = 60_000;
const MANUAL_SAMPLE_AGE_MS = 1_000;

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { collectMemoryResources, collectMemorySnapshot, restartLanguageServerSafely, runSafeMemoryBoost, setLsCooldownFile },
    { pruneDatabaseCache },
    { isRemoteSshEnvironment }
  ] = await Promise.all([
    importCoreLib('memory-booster.mjs'),
    importCoreLib('database.mjs'),
    importCoreLib('launcher.mjs')
  ]);
  if (ctx.dataDir) setLsCooldownFile(join(ctx.dataDir, 'memory-guard-ls-restart.txt'));

  let resources, sampling, generation = 0;
  function invalidateSnapshot() {
    generation++;
    resources = undefined;
    sampling = undefined;
  }
  function sample(maxAgeMs) {
    if (sampling) return sampling;
    if (resources && Date.now() - resources.updatedAtMs < maxAgeMs) return resources;
    const sampleGeneration = generation;
    const pending = collectMemoryResources({ appDir: ctx.appDir }).then(result => {
      if (generation === sampleGeneration) resources = result;
      return result;
    }).finally(() => { if (sampling === pending) sampling = undefined; });
    sampling = pending;
    return pending;
  }

  bus.registerRpc('memory-guard', 'memory.snapshot', async (request, rpcCtx) => {
    const activeConversationId = typeof request?.conversationId === 'string' ? request.conversationId.trim() : '';
    const maxAgeMs = request?.force === true ? MANUAL_SAMPLE_AGE_MS
      : request?.details === true ? DETAILS_SAMPLE_AGE_MS : INDICATOR_SAMPLE_AGE_MS;
    return collectMemorySnapshot({
      resources: await sample(maxAgeMs),
      activeConversationId,
      isRemoteSsh: rpcCtx?.sshKind === 'ssh' || isRemoteSshEnvironment()
    });
  });

  bus.registerRpc('memory-guard', 'memory.boost', async (request, rpcCtx) => {
    const activeConversationId = typeof request?.conversationId === 'string' ? request.conversationId.trim() : '';
    const result = await runSafeMemoryBoost({
      appDir: ctx.appDir,
      activeConversationId,
      isRemoteSsh: rpcCtx?.sshKind === 'ssh' || isRemoteSshEnvironment(),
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
    invalidateSnapshot();
    return result;
  });

  let restarting = false;
  bus.registerRpc('memory-guard', 'memory.restartLs', async (request, rpcCtx) => {
    if (restarting) throw new Error('语言管家正在重启，请稍候');
    restarting = true;
    try {
      const result = await restartLanguageServerSafely({
        isBusy: Boolean(request?.isBusy),
        isRemoteSsh: rpcCtx?.sshKind === 'ssh' || isRemoteSshEnvironment(),
        checkActivity: async () => {
          const busy = await ctx.localLanguageServerBusy?.();
          return rpcCtx?.clientSignal?.aborted ? null : busy;
        }
      });
      invalidateSnapshot();
      return result;
    } finally {
      restarting = false;
    }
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
