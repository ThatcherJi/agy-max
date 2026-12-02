import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createChatTreeStore, OUTSIDE_OF_PROJECT } from './conversation-tree-store.mjs';
import { compactDocumentBytes, createDocUploadStore, readValidatedLocalDocFile } from './doc-compactor.mjs';
import { createHdImagePasteStore } from './hd-image-paste-store.mjs';
import { createOversizedPasteStore } from './oversized-paste-store.mjs';

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { createGoalsStore, resolveConversationGoal, syncConversationGoal },
    { formatConversationMarkdown },
    { createPrismService },
    { readDatabase },
    proto,
    { AI_PROTOCOLS, DEFAULT_BASE_URLS, listModels: listAiModels, testConnection: testAiConnection, validateAiEndpoint },
    { createAiProvidersStore },
    { createThinkingTranslator },
    { createIntentPredictor },
    { createCredentialVault }
  ] = await Promise.all([
    importCoreLib('goals.mjs'),
    importCoreLib('session-parser.mjs'),
    importCoreLib('prism-service.mjs'),
    importCoreLib('database.mjs'),
    importCoreLib('protobuf.mjs'),
    importCoreLib('ai-provider.mjs'),
    importCoreLib('ai-providers-store.mjs'),
    importCoreLib('translator.mjs'),
    importCoreLib('intent-predictor.mjs'),
    importCoreLib('credential-vault.mjs')
  ]);

  const goals = createGoalsStore(ctx.dataDir);
  const chatTree = createChatTreeStore(ctx.dataDir, { appDir: ctx.appDir, proto });
  const docUploads = createDocUploadStore(ctx.dataDir);
  const hdImages = createHdImagePasteStore(ctx.dataDir);
  const oversizedPastes = createOversizedPasteStore(ctx.dataDir);
  const prism = createPrismService({
    settings: ctx.settings,
    dataDir: ctx.dataDir,
    workspaceOf: id => {
      const movedPid = chatTree.projectOverride(id);
      if (movedPid === OUTSIDE_OF_PROJECT) return '';
      return readDatabase(ctx.appDir, id)?.workspaceUri;
    }
  });

  const secretVault = ctx.vault !== undefined ? ctx.vault : createCredentialVault({ home: ctx.home });
  const aiProviders = ctx.aiProvidersStore || createAiProvidersStore(ctx.dataDir, { vault: secretVault });
  const thinkingTranslator = ctx.translator || createThinkingTranslator({ dataDir: ctx.dataDir, home: ctx.home });
  const intentPredictor = ctx.intentPredictor || createIntentPredictor();
  const aiProvider = {
    validateAiEndpoint: ctx.aiProvider?.validateAiEndpoint || validateAiEndpoint,
    listModels: ctx.aiProvider?.listModels || listAiModels,
    testConnection: ctx.aiProvider?.testConnection || testAiConnection
  };

  const translateAbortsByClient = new Map();
  const predictAbortsByClient = new Map();

  const getClientMap = (outer, clientId = 'default') => {
    const key = String(clientId || 'default');
    let inner = outer.get(key);
    if (!inner) {
      inner = new Map();
      outer.set(key, inner);
    }
    return inner;
  };

  const abortAllInOuter = outer => {
    for (const inner of outer.values()) {
      for (const ctrl of inner.values()) {
        try { ctrl.abort(); } catch {}
      }
      inner.clear();
    }
    outer.clear();
  };

  const redactSecret = (msg, secret = '') => {
    let text = typeof msg === 'string' ? msg : String(msg || '');
    const key = typeof secret === 'string' ? secret.trim() : '';
    if (key && key.length >= 4) text = text.split(key).join('[REDACTED]');
    return text;
  };

  const resolveModelConfig = rawModelRef => {
    const found = aiProviders.resolveModel(rawModelRef);
    if (!found.ok) return { ok: false, code: found.code, error: found.error };
    const endpoint = aiProvider.validateAiEndpoint({
      protocol: found.protocol,
      baseUrl: found.baseUrl,
      apiKey: found.apiKey,
      requireKeyForRemote: true
    });
    if (!endpoint.ok) return { ok: false, code: endpoint.code, error: endpoint.error };
    const resolvedProtocol = endpoint.protocol || endpoint.provider || found.protocol;
    return {
      ok: true,
      provider: resolvedProtocol,
      protocol: resolvedProtocol,
      baseUrl: endpoint.baseUrl || DEFAULT_BASE_URLS[resolvedProtocol] || found.baseUrl,
      apiKey: found.apiKey,
      thinking: found.thinking,
      model: found.model
    };
  };

  // Shared by thinking and activity translation: engine name plus AI config when the engine is 'ai'.
  const resolveTranslateEngine = cur => {
    const engine = cur.betaThinkingEngine === 'ai' ? 'ai' : 'free';
    if (engine !== 'ai') return { ok: true, engine, aiConfig: null };
    const resolved = resolveModelConfig((cur.betaAiTranslateModel || cur.betaAiModel || '').trim());
    if (!resolved.ok) return { ok: false, engine, code: resolved.code, error: resolved.error };
    return {
      ok: true,
      engine,
      aiConfig: { provider: resolved.protocol, baseUrl: resolved.baseUrl, model: resolved.model, apiKey: resolved.apiKey, thinking: resolved.thinking }
    };
  };

  const resolveProviderEndpoint = request => {
    const providerId = typeof request?.providerId === 'string' ? request.providerId.trim() : '';
    let protocol;
    let baseUrl;
    let apiKey;
    let savedOrigin;
    let savedThinking = 'default';
    if (providerId) {
      const saved = aiProviders.get(providerId);
      if (!saved) return { ok: false, code: 'provider-not-found', error: `AI provider not found: ${providerId}` };
      protocol = (typeof request.protocol === 'string' && request.protocol.trim())
        ? request.protocol
        : ((typeof request.provider === 'string' && request.provider.trim()) ? request.provider : saved.protocol);
      baseUrl = request.baseUrl !== undefined ? request.baseUrl : saved.baseUrl;
      apiKey = request.apiKey !== undefined ? request.apiKey : saved.apiKey;
      if (saved.apiKey && request.apiKey === undefined) savedOrigin = new URL(saved.baseUrl).origin;
      savedThinking = saved.thinking === 'off' ? 'off' : 'default';
    } else {
      protocol = request?.protocol || request?.provider || '';
      baseUrl = request?.baseUrl;
      apiKey = typeof request?.apiKey === 'string' ? request.apiKey : '';
    }
    const thinking = request?.thinking === 'off' || request?.thinking === 'default' ? request.thinking : savedThinking;
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const endpoint = aiProvider.validateAiEndpoint({
      protocol,
      baseUrl,
      apiKey: cleanKey,
      requireKeyForRemote: true
    });
    if (!endpoint.ok) return { ok: false, code: endpoint.code, error: endpoint.error };
    if (savedOrigin && new URL(endpoint.baseUrl || baseUrl).origin !== savedOrigin) {
      return { ok: false, code: 'key-origin-changed', error: '供应商地址已更换，请重新输入密钥' };
    }
    const resolvedProtocol = endpoint.protocol || endpoint.provider || (AI_PROTOCOLS.includes(String(protocol).trim().toLowerCase()) ? String(protocol).trim().toLowerCase() : '');
    return {
      ok: true,
      provider: resolvedProtocol,
      protocol: resolvedProtocol,
      baseUrl: endpoint.baseUrl || DEFAULT_BASE_URLS[resolvedProtocol] || '',
      apiKey: cleanKey,
      thinking
    };
  };

  bus.on('settings.changed', 'chat-flow', (nextSettings, { prev, patch } = {}) => {
    if (!nextSettings?.enabled) {
      abortAllInOuter(translateAbortsByClient);
      abortAllInOuter(predictAbortsByClient);
      return nextSettings;
    }
    if (!nextSettings.betaThinkingTranslate && (prev?.betaThinkingTranslate || patch?.betaThinkingTranslate === false)) {
      abortAllInOuter(translateAbortsByClient);
      try { thinkingTranslator.purgeCache(); } catch {}
    }
    if (!nextSettings.betaComposerPredict && (prev?.betaComposerPredict || patch?.betaComposerPredict === false)) {
      abortAllInOuter(predictAbortsByClient);
    }
    return nextSettings;
  });

  bus.onUnload('chat-flow', () => {
    abortAllInOuter(translateAbortsByClient);
    abortAllInOuter(predictAbortsByClient);
    docUploads.dispose();
    hdImages.dispose();
    oversizedPastes.dispose();
  });

  bus.on('state.enrich', 'chat-flow', (acc, { parsed, conversationId, execution, curSettings }) => {
    const goal = curSettings.goalBar
      ? syncConversationGoal(conversationId, parsed.transcriptGoal, goals, {
          turns: parsed.turns,
          executions: parsed.executions,
          execution
        })
      : null;
    return { ...acc, goal };
  });

  bus.registerRpc('chat-flow', 'goal.save', request => {
    if (!ctx.settings.get().goalBar) throw new Error('目标栏功能已关闭');
    const saved = goals.save(request.conversationId, {
      text: request.text,
      checklist: request.checklist,
      guardrails: request.guardrails,
      sourceStepIndex: request.sourceStepIndex,
      currentStepIndex: request.currentStepIndex,
      startedAtMs: request.startedAtMs
    });
    return { ok: true, goal: resolveConversationGoal(null, saved) };
  });

  bus.registerRpc('chat-flow', 'goal.setStatus', request => {
    if (!ctx.settings.get().goalBar) throw new Error('目标栏功能已关闭');
    const saved = goals.setStatus(request.conversationId, request.status, {
      fallbackText: request.text,
      sourceStepIndex: request.sourceStepIndex,
      currentStepIndex: request.currentStepIndex,
      startedAtMs: request.startedAtMs
    });
    return {
      ok: true,
      goal: resolveConversationGoal(request.hadNativeGoal ? { status: 'active', stepIndex: -1 } : null, saved)
    };
  });

  bus.registerRpc('chat-flow', 'sessions.markdown', async (request, rpcCtx) => {
    if (!ctx.settings.get().copySessionMarkdown) throw new Error('复制会话为 Markdown 功能已关闭');
    const sshHost = await rpcCtx.resolveHost();
    const mdParams = {
      conversationId: typeof request.conversationId === 'string' ? request.conversationId : '',
      upToTurn: request.upToTurn ?? null,
      title: typeof request.title === 'string' ? request.title.slice(0, 160) : '',
      language: ctx.settings.get().language || 'zh-CN'
    };
    return sshHost
      ? ctx.remote.markdown(sshHost, mdParams)
      : formatConversationMarkdown(mdParams.conversationId, mdParams);
  });

  bus.registerRpc('chat-flow', new Set(['diff.inline', 'chatFolders.get', 'chatFolders.save']), async (request, rpcCtx) => {
    const remoteWindow = request.method === 'diff.inline' && (Boolean(await rpcCtx.resolveHost()) || rpcCtx.sshKind === 'ssh');
    return prism.request(request, { remoteWindow });
  });

  bus.registerRpc('chat-flow', 'chatTree.get', () => chatTree.get());

  bus.registerRpc('chat-flow', 'chatTree.btwMeta', () => chatTree.btwMeta());

  bus.registerRpc('chat-flow', 'chatTree.moveProject', request => {
    if (!ctx.settings.get().conversationMove) throw new Error('灵活移动会话项目功能已关闭');
    return chatTree.moveProject(request.conversationId, request.projectId, {
      folderUri: typeof request.folderUri === 'string' ? request.folderUri : '',
      isRunning: Boolean(request.isRunning)
    });
  });

  bus.registerRpc('chat-flow', 'chatTree.setFolded', request => {
    if (!ctx.settings.get().btwSubtree) throw new Error('侧边对话子会话树功能已关闭');
    return chatTree.setFolded(request.parentConversationId, request.folded);
  });

  bus.registerRpc('chat-flow', 'chatTree.detachAside', request => {
    if (!ctx.settings.get().btwSubtree) throw new Error('侧边对话子会话树功能已关闭');
    return chatTree.detachAside(request.conversationId, request);
  });

  bus.registerRpc('chat-flow', 'chatTree.setAsideArchived', request => {
    return chatTree.setAsideArchived(request.conversationId, request.archived);
  });

  bus.registerRpc('chat-flow', 'chatTree.deleteAside', request => {
    return chatTree.deleteAside(request.conversationId, request.parentConversationId);
  });

  bus.registerRpc('chat-flow', 'chatTree.readMergeContext', request => {
    return chatTree.readMergeContext(request.conversationId, {
      maxChars: Number(request.maxChars) || 12000
    });
  });

  bus.registerRpc('chat-flow', new Set([
    'chatFlow.beginHdImage', 'chatFlow.appendHdImageChunk', 'chatFlow.saveHdImage', 'chatFlow.releaseHdImage'
  ]), async (request, rpcCtx) => {
    if (rpcCtx.sshKind === 'ssh' || (await rpcCtx.resolveHost?.())) {
      throw new Error('SSH 远端窗口暂不支持本地高清原图粘贴');
    }
    rpcCtx.clientSignal?.throwIfAborted();
    if (request.method === 'chatFlow.releaseHdImage') return hdImages.release(request, rpcCtx);
    const settings = ctx.settings.get();
    if (settings.enabled === false || settings.hdImagePaste !== true) throw new Error('高清原图无损粘贴功能已关闭');
    if (request.method === 'chatFlow.beginHdImage') return hdImages.begin(request, rpcCtx);
    if (request.method === 'chatFlow.appendHdImageChunk') return hdImages.append(request, rpcCtx);
    return hdImages.save(request, rpcCtx);
  });

  bus.registerRpc('chat-flow', new Set([
    'chatFlow.beginPasteText', 'chatFlow.appendPasteTextChunk', 'chatFlow.savePasteText', 'chatFlow.releasePasteText'
  ]), async (request, rpcCtx) => {
    if (rpcCtx.sshKind === 'ssh' || (await rpcCtx.resolveHost?.())) {
      throw new Error('SSH 窗口不支持保存本地粘贴文本');
    }
    rpcCtx.clientSignal?.throwIfAborted?.();
    if (request.method === 'chatFlow.releasePasteText') return oversizedPastes.release(request, rpcCtx);
    const settings = ctx.settings.get();
    if (settings.enabled === false || settings.longPasteMode === 'off') throw new Error('长文本粘贴已关闭');
    if (request.method === 'chatFlow.beginPasteText') return oversizedPastes.begin(request, rpcCtx);
    if (request.method === 'chatFlow.appendPasteTextChunk') return oversizedPastes.append(request, rpcCtx);
    return oversizedPastes.save(request, rpcCtx);
  });

  bus.registerRpc('chat-flow', 'beta.', async (request, rpcCtx = {}) => {
    const clientKey = rpcCtx.clientId || 'default';
    const clientTranslateAborts = getClientMap(translateAbortsByClient, clientKey);
    const clientPredictAborts = getClientMap(predictAbortsByClient, clientKey);

    const registerClientAbort = (map, reqId) => {
      const prevCtrl = map.get(reqId);
      if (prevCtrl) { try { prevCtrl.abort(); } catch {} map.delete(reqId); }
      const ctrl = new AbortController();
      let onClientAbort = null;
      if (rpcCtx.clientSignal) {
        if (rpcCtx.clientSignal.aborted) {
          ctrl.abort(rpcCtx.clientSignal.reason);
        } else {
          onClientAbort = () => { try { ctrl.abort(rpcCtx.clientSignal.reason); } catch {} };
          rpcCtx.clientSignal.addEventListener('abort', onClientAbort, { once: true });
        }
      }
      map.set(reqId, ctrl);
      const release = () => {
        if (onClientAbort && rpcCtx.clientSignal) {
          rpcCtx.clientSignal.removeEventListener('abort', onClientAbort);
        }
        if (map.get(reqId) === ctrl) map.delete(reqId);
      };
      return { ctrl, release };
    };

    if (request.method === 'beta.ensureLoaded') {
      const customModDir = typeof rpcCtx.resolveModuleDir === 'function' ? rpcCtx.resolveModuleDir('chat-flow') : '';
      const candidates = [
        customModDir ? join(customModDir, 'native-beta-ai.js') : '',
        join(ctx.pluginRoot, 'packages', 'chat-flow', 'native-beta-ai.js'),
        join(ctx.pluginRoot, 'lib', 'native-beta-ai.js')
      ].filter(Boolean);
      const betaPath = candidates.find(p => existsSync(p));
      if (!betaPath) throw new Error('未找到 native-beta-ai.js 模块脚本');
      if (typeof rpcCtx.pushClientEval === 'function') {
        const betaCode = readFileSync(betaPath, 'utf8');
        const evalRes = await rpcCtx.pushClientEval(`if(!globalThis.__agyBetaAi){\n${betaCode}\n}true;`, { returnByValue: true });
        if (evalRes?.exceptionDetails) {
          throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || '加载 AI 增强模块失败');
        }
      }
      return { ok: true };
    }

    if (request.method === 'beta.providersList') {
      return { ok: true, providers: aiProviders.list() };
    }

    if (request.method === 'beta.providerSave') {
      const input = request.provider && typeof request.provider === 'object' && !Array.isArray(request.provider)
        ? request.provider
        : { ...request, id: typeof request.providerId === 'string' ? request.providerId : '' };
      const saved = aiProviders.upsert(input);
      if (saved.ok) {
        try { thinkingTranslator.purgeCache(); } catch {}
        try { intentPredictor.purgeCache(); } catch {}
      }
      return saved.ok
        ? { ok: true, provider: saved.provider, providers: saved.providers }
        : { ok: false, code: saved.code, error: saved.error };
    }

    if (request.method === 'beta.providerDelete') {
      const targetId = typeof request.providerId === 'string'
        ? request.providerId.trim()
        : (typeof request.id === 'string' ? request.id.trim() : '');
      const removedRes = aiProviders.remove(targetId);
      if (!removedRes.ok) return removedRes;
      let currentSettings = ctx.settings.get();
      if (removedRes.removed && targetId) {
        try { thinkingTranslator.purgeCache(); } catch {}
        try { intentPredictor.purgeCache(); } catch {}
        const prefix = `${targetId}::`;
        const patch = {};
        for (const key of ['betaAiModel', 'betaAiTranslateModel', 'betaAiPredictModel']) {
          if (typeof currentSettings[key] === 'string' && currentSettings[key].startsWith(prefix)) {
            patch[key] = '';
          }
        }
        if (Object.keys(patch).length > 0) {
          currentSettings = ctx.settings.set(patch);
        }
      }
      return {
        ok: true,
        removed: Boolean(removedRes.removed),
        providers: removedRes.providers,
        settings: currentSettings
      };
    }

    if (request.method === 'beta.aiListModels') {
      const resolved = resolveProviderEndpoint(request);
      if (!resolved.ok) return { ok: false, models: [], code: resolved.code, error: resolved.error };
      const listed = await aiProvider.listModels({
        protocol: resolved.protocol,
        provider: resolved.protocol,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        home: ctx.home,
        dataDir: ctx.dataDir
      });
      return {
        ok: Boolean(listed?.ok),
        models: Array.isArray(listed?.models) ? listed.models : [],
        ...(listed?.ok ? {} : { code: listed?.code, error: redactSecret(listed?.error || '获取模型列表失败', resolved.apiKey) })
      };
    }

    if (request.method === 'beta.aiTest') {
      const rawModel = typeof request.model === 'string' ? request.model.trim() : '';
      const useModelRef = !request.providerId && !request.protocol && !request.provider && rawModel.includes('::');
      const resolved = useModelRef ? resolveModelConfig(rawModel) : resolveProviderEndpoint(request);
      if (!resolved.ok) {
        return { ok: false, latencyMs: 0, model: '', code: resolved.code, error: resolved.error };
      }
      const targetModel = useModelRef ? resolved.model : rawModel;
      const tested = await aiProvider.testConnection({
        protocol: resolved.protocol,
        provider: resolved.protocol,
        baseUrl: resolved.baseUrl,
        model: targetModel,
        thinking: resolved.thinking,
        apiKey: resolved.apiKey,
        home: ctx.home,
        dataDir: ctx.dataDir
      });
      return {
        ok: Boolean(tested?.ok),
        latencyMs: Number(tested?.latencyMs) || 0,
        model: typeof tested?.model === 'string' ? tested.model : targetModel,
        ...(tested?.ok ? {} : { code: tested?.code, error: redactSecret(tested?.error || '连通性测试失败', resolved.apiKey) })
      };
    }

    if (request.method === 'beta.translateThinking') {
      const cur = ctx.settings.get();
      if (cur.betaThinkingTranslate !== true) {
        return { ok: false, text: '', cached: false, engineUsed: '', code: 'disabled', error: '思维过程翻译未启用' };
      }
      const reqId = typeof request.reqId === 'string' && request.reqId.trim() ? request.reqId.trim() : `tr-${Date.now()}`;
      const text = typeof request.text === 'string' ? request.text : '';
      const targetLang = typeof request.targetLang === 'string' && request.targetLang.trim()
        ? request.targetLang.trim()
        : (cur.language || 'zh-CN');
      const contextPrev = typeof request.contextPrev === 'string' ? request.contextPrev : '';
      const { ok: engineOk, engine, aiConfig, code, error } = resolveTranslateEngine(cur);
      if (!engineOk) {
        return { ok: false, text: '', cached: false, engineUsed: engine, code, error };
      }
      const { ctrl, release } = registerClientAbort(clientTranslateAborts, reqId);
      let pendingAcc = '';
      let deltaTimer = null;
      let lastPushAt = 0;
      const pushDelta = acc => {
        if (ctrl.signal.aborted || typeof rpcCtx.pushClientEval !== 'function') return;
        lastPushAt = Date.now();
        void rpcCtx.pushClientEval(`globalThis.__agyBetaTranslateDelta?.(${JSON.stringify(reqId)},${JSON.stringify(acc)})`).catch(() => {});
      };
      const onDelta = (_chunk, acc) => {
        if (ctrl.signal.aborted || typeof acc !== 'string') return;
        pendingAcc = acc;
        const elapsed = Date.now() - lastPushAt;
        if (elapsed >= 32) {
          if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
          pushDelta(pendingAcc);
        } else if (!deltaTimer) {
          deltaTimer = setTimeout(() => {
            deltaTimer = null;
            pushDelta(pendingAcc);
          }, 32 - elapsed);
        }
      };
      try {
        const res = await thinkingTranslator.translate({
          text,
          targetLang,
          engine,
          aiConfig,
          contextPrev,
          signal: ctrl.signal,
          onDelta
        });
        return {
          ok: Boolean(res?.ok !== false),
          text: typeof res?.text === 'string' ? res.text : '',
          cached: Boolean(res?.cached),
          engineUsed: typeof res?.engine === 'string' && res.engine ? res.engine : engine,
          ...(res?.skipped ? { skipped: true } : {}),
          ...(res?.transport ? { transport: res.transport } : {})
        };
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || ctrl.signal.aborted) {
          return { ok: false, aborted: true, text: '', cached: false, engineUsed: engine, error: 'Request aborted' };
        }
        return {
          ok: false,
          text: '',
          cached: false,
          engineUsed: engine,
          code: err?.code || 'translate-failed',
          error: redactSecret(err?.message || '翻译失败', aiConfig?.apiKey || '')
        };
      } finally {
        if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
        release();
      }
    }

    if (request.method === 'beta.abortTranslate') {
      const reqId = typeof request.reqId === 'string' ? request.reqId.trim() : '';
      let aborted = false;
      if (reqId && clientTranslateAborts.has(reqId)) {
        const ctrl = clientTranslateAborts.get(reqId);
        clientTranslateAborts.delete(reqId);
        try { ctrl.abort(); } catch {}
        aborted = true;
      }
      return { ok: true, aborted };
    }

    if (request.method === 'beta.translateBatch') {
      const cur = ctx.settings.get();
      if (cur.betaThinkingTranslate !== true || cur.betaActivityTranslate !== true) {
        return { ok: false, results: [], code: 'disabled', error: '同步翻译步骤与命令摘要未启用' };
      }
      // Trust boundary: the renderer sends at most 16 short rows per request.
      const texts = (Array.isArray(request.texts) ? request.texts : [])
        .slice(0, 16)
        .map(t => (typeof t === 'string' ? t.slice(0, 500) : ''));
      if (!texts.length) return { ok: true, results: [], engineUsed: '' };
      const reqId = typeof request.reqId === 'string' && request.reqId.trim() ? request.reqId.trim() : `trb-${Date.now()}`;
      const targetLang = typeof request.targetLang === 'string' && request.targetLang.trim()
        ? request.targetLang.trim()
        : (cur.language || 'zh-CN');
      const { ok: engineOk, engine, aiConfig, code, error } = resolveTranslateEngine(cur);
      if (!engineOk) return { ok: false, results: [], engineUsed: engine, code, error };
      const { ctrl, release } = registerClientAbort(clientTranslateAborts, reqId);
      try {
        const res = await thinkingTranslator.translateBatch({
          items: texts,
          targetLang,
          engine,
          aiConfig,
          signal: ctrl.signal
        });
        return {
          ok: true,
          results: (Array.isArray(res?.results) ? res.results : []).map(r => ({
            text: typeof r?.text === 'string' ? r.text : '',
            cached: Boolean(r?.cached),
            skipped: Boolean(r?.skipped)
          })),
          engineUsed: engine
        };
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || ctrl.signal.aborted) {
          return { ok: false, aborted: true, results: [], engineUsed: engine, error: 'Request aborted' };
        }
        return {
          ok: false,
          results: [],
          engineUsed: engine,
          code: err?.code || 'translate-failed',
          error: redactSecret(err?.message || '翻译失败', aiConfig?.apiKey || '')
        };
      } finally {
        release();
      }
    }

    if (request.method === 'beta.clearTranslateCache') {
      thinkingTranslator.purgeCache();
      return { ok: true };
    }

    if (request.method === 'beta.predictIntent') {
      const cur = ctx.settings.get();
      if (cur.betaComposerPredict !== true) {
        return { ok: false, suggestion: '', skipped: true, code: 'disabled', error: '输入框意图预测未启用' };
      }
      const reqId = typeof request.reqId === 'string' && request.reqId.trim() ? request.reqId.trim() : `pr-${Date.now()}`;
      const aiModelRef = (cur.betaAiPredictModel || cur.betaAiModel || '').trim();
      const resolved = resolveModelConfig(aiModelRef);
      if (!resolved.ok) {
        return { ok: false, suggestion: '', skipped: true, code: resolved.code, error: resolved.error };
      }
      const { ctrl, release } = registerClientAbort(clientPredictAborts, reqId);
      try {
        const res = await intentPredictor.predict({
          conversationId: typeof request.conversationId === 'string' ? request.conversationId : '',
          turnId: typeof request.turnId === 'string' ? request.turnId : '',
          turns: Array.isArray(request.turns) ? request.turns : [],
          language: typeof request.language === 'string' ? request.language : '',
          aiConfig: {
            provider: resolved.protocol,
            baseUrl: resolved.baseUrl,
            model: resolved.model,
            apiKey: resolved.apiKey,
            thinking: resolved.thinking
          },
          home: ctx.home,
          dataDir: ctx.dataDir,
          signal: ctrl.signal
        });
        return {
          ok: Boolean(res?.ok),
          suggestion: typeof res?.suggestion === 'string' ? res.suggestion : '',
          skipped: Boolean(res?.skipped),
          ...(res?.cached ? { cached: true } : {}),
          ...(res?.aborted ? { aborted: true } : {}),
          ...(!res?.ok && res?.error ? { code: res.code, error: redactSecret(res.error, resolved.apiKey) } : {})
        };
      } finally {
        release();
      }
    }

    if (request.method === 'beta.abortPredict') {
      const reqId = typeof request.reqId === 'string' ? request.reqId.trim() : '';
      let aborted = false;
      if (reqId && clientPredictAborts.has(reqId)) {
        const ctrl = clientPredictAborts.get(reqId);
        clientPredictAborts.delete(reqId);
        try { ctrl.abort(); } catch {}
        aborted = true;
      }
      return { ok: true, aborted };
    }

    throw new Error('不支持的操作');
  });

  bus.registerRpc('chat-flow', new Set([
    'docCompact.beginUpload',
    'docCompact.appendChunk',
    'docCompact.abortUpload',
    'docCompact.ingest'
  ]), async (request, rpcCtx) => {
    const cur = ctx.settings.get();
    if (request.method === 'docCompact.abortUpload') {
      return docUploads.abort(request.uploadId);
    }
    if (cur.enabled === false || cur.docCompact === false) {
      return { ok: true, delivery: 'fallback_native', reason: 'disabled' };
    }
    if (request.method === 'docCompact.beginUpload') {
      return docUploads.begin({
        fileName: request.fileName,
        mimeType: request.mimeType,
        totalSize: request.totalSize
      });
    }
    if (request.method === 'docCompact.appendChunk') {
      return docUploads.append({
        uploadId: request.uploadId,
        offset: request.offset,
        base64: request.base64
      });
    }
    if (request.method === 'docCompact.ingest') {
      let bytes;
      let fileName = typeof request.fileName === 'string' ? request.fileName : 'document';
      let mimeType = typeof request.mimeType === 'string' ? request.mimeType : '';
      if (typeof request.filePath === 'string' && request.filePath.trim()) {
        const local = readValidatedLocalDocFile(request.filePath.trim());
        bytes = local.bytes;
        fileName = fileName || local.fileName;
      } else if (typeof request.uploadId === 'string' && request.uploadId.trim()) {
        const staged = docUploads.consume(request.uploadId.trim());
        bytes = staged.bytes;
        fileName = staged.fileName || fileName;
        mimeType = staged.mimeType || mimeType;
      } else if (typeof request.base64 === 'string' && request.base64.length) {
        bytes = Buffer.from(request.base64, 'base64');
      } else {
        throw new Error('缺少文档内容');
      }
      const isRemoteSsh = Boolean(request.isRemoteSsh || rpcCtx.sshKind === 'ssh' || (await rpcCtx.resolveHost?.()));
      return compactDocumentBytes({
        bytes,
        fileName,
        mimeType,
        conversationId: typeof request.conversationId === 'string' ? request.conversationId : '',
        home: ctx.home,
        inlineCharLimit: cur.docCompactInlineChars,
        isRemoteSsh
      });
    }
    throw new Error('不支持的操作');
  });
}
