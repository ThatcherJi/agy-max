(() => {
  globalThis.__agyCreatePrismIntegration = function createPrismIntegration(env) {
    let optics, workbench, optionKey, lastExecution = null, lastExecutionKey, attemptedHomeLoad = false;
    const opticsOptions = opts => ({ ...opts, contextStyle: 'ring' });
    const workbenchOptions = opts => ({ ...opts, thoughtTranslate: 'off', translateSessionTitles: false, omniViewer: false });
    const isModuleActive = id => {
      if (typeof env.hasModule === 'function') return Boolean(env.hasModule(id));
      if (typeof env.hasMod === 'function') return Boolean(env.hasMod(id));
      if (typeof globalThis.__agyModuleBus?.isActive === 'function') return Boolean(globalThis.__agyModuleBus.isActive(id));
      return true;
    };
    function syncSettings(refresh = false) {
      const opts = env.options();
      const opticsActive = isModuleActive('optics') && typeof globalThis.__agyCreateOptics === 'function';
      const workbenchActive = isModuleActive('chat-flow') && typeof globalThis.__agyCreateWorkbench === 'function';
      let opticsCreated = false;
      let workbenchCreated = false;
      if (!opticsActive && optics) {
        try { optics.dispose?.(); } catch {}
        optics = null;
      } else if (opticsActive && !optics) {
        optics = globalThis.__agyCreateOptics({ ...env, request: undefined, options: () => opticsOptions(env.options()) });
        opticsCreated = Boolean(optics);
      }
      if (!workbenchActive && workbench) {
        try { workbench.dispose?.(); } catch {}
        workbench = null;
      } else if (workbenchActive && !workbench) {
        workbench = globalThis.__agyCreateWorkbench({ ...env, options: () => workbenchOptions(env.options()) });
        workbenchCreated = Boolean(workbench);
      }
      const key = JSON.stringify(opts);
      const optionsChanged = optionKey !== key;
      if (optionsChanged) optionKey = key;
      if (optionsChanged || opticsCreated) optics?.sync(opticsOptions(opts), lastExecution);
      if (optionsChanged || workbenchCreated || refresh) workbench?.sync(workbenchOptions(opts));
      const home = opts.enabled && opts.homeStudio && location.pathname === '/';
      if (!home) attemptedHomeLoad = false;
      else if (!attemptedHomeLoad && !env.dashboard()) {
        attemptedHomeLoad = true;
        void env.loadDashboard().catch(() => {});
      }
    }

    function syncExecution(execution) {
      lastExecution = execution;
      const key = JSON.stringify([execution?.conversationId, execution?.status, execution?.live?.waiting, Boolean(execution?.live?.errorText || execution?.live?.genError), execution?.live?.lastCase]);
      if (key === lastExecutionKey) return;
      lastExecutionKey = key;
      optics?.sync(opticsOptions(env.options()), execution);
    }

    function vialProps(data, source) {
      const cw = data?.contextWindow || {}, stats = data?.telemetry || {};
      const compact = () => {
        const composer = source?.closest?.('.surface-composer-card');
        if (!composer || !env.adapter.getComposerText || !env.adapter.setComposerText) return;
        if (env.adapter.getComposerText(composer)?.trim()) {
          env.notify({ title: env.uiText('请先处理输入框草稿', 'Keep or clear your current draft first'), tag: 'agy-vial-draft' });
          return;
        }
        env.adapter.setComposerText(composer, '/compact');
      };
      const norm = value => String(value || '').trim().toLowerCase();
      const systemNames = new Set(['system', 'system prompt', 'rules', 'skills', 'memory', 'memories', 'memory files', '系统提示', '规则', '技能', '记忆文件']);
      const messageNames = new Set(['messages', 'chat messages', 'conversation', 'user', 'assistant', 'input', 'input context', '输入上下文', '消息']);
      const toolNames = new Set(['tools', 'tool', 'system tools', 'mcp', 'mcp tools', 'plugins', 'subagents', '工具', '系统工具', 'mcp 工具', '插件', '子智能体']);
      let systemTokens = 0, messageTokens = 0, toolTokens = 0;
      for (const row of cw.categories || []) {
        if (!row) continue;
        const key = norm(row.key), label = norm(row.label);
        if (key === 'free' || row.tone === 'free') continue;
        const count = Number(row.tokens) || 0;
        if (systemNames.has(key) || systemNames.has(label)) systemTokens += count;
        else if (messageNames.has(key) || messageNames.has(label)) messageTokens += count;
        else if (toolNames.has(key) || toolNames.has(label)) toolTokens += count;
      }
      return {
        usedTokens: cw.usedTokens, maxTokens: cw.maxTokens, percent: cw.usedPercent,
        streaming: lastExecution?.conversationId === data?.conversationId && [2, 4].includes(lastExecution?.status),
        systemTokens, messageTokens, toolTokens,
        tps: stats.latestTps ?? stats.tps, ttftMs: stats.avgTtftMs, onCompact: compact
      };
    }

    return {
      syncSettings, syncExecution, vialProps,
      openPickedMedia: file => workbench?.openPickedMedia(file),
      mountVial: (element, props) => optics?.mountPopoverVial(element, props),
      dispose() {
        try { workbench?.dispose(); } catch {}
        try { optics?.dispose(); } catch {}
        workbench = null;
        optics = null;
      }
    };
  };
})();
