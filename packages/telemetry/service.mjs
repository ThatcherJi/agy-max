import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const shortHash = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 16);

function compactTurnsForWire(turns) {
  if (!Array.isArray(turns)) return turns;
  const trimOld = turns.length > 8;
  const keepFullFrom = turns.length - 3;
  return turns.map((turn, idx) => {
    const isOld = trimOld && idx < keepFullFrom;
    const rawCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    let hasTruncated = false;
    const toolCalls = isOld
      ? rawCalls.map(call => {
          const titleCut = typeof call.detailTitle === 'string' && call.detailTitle.length > 300;
          const outCut = typeof call.outputPreview === 'string' && call.outputPreview.length > 400;
          if (!titleCut && !outCut) return call;
          hasTruncated = true;
          return {
            ...call,
            detailTitle: titleCut ? call.detailTitle.slice(0, 300) + '…' : call.detailTitle,
            outputPreview: outCut ? call.outputPreview.slice(0, 400) + '…' : call.outputPreview,
            _truncated: true
          };
        })
      : rawCalls;
    const { toolGroups: _omitGroups, ...rest } = turn;
    return { ...rest, toolCalls, ...(hasTruncated ? { _hasTruncatedDetails: true } : {}) };
  });
}

function stableProgressForHash(progress) {
  if (!progress || typeof progress !== 'object') return null;
  if (Number.isFinite(progress.phaseStartedAtMs) || Number.isFinite(progress.startedAtMs)) {
    const { elapsedMs: _e, phaseElapsedMs: _pe, ...stable } = progress;
    return stable;
  }
  return progress;
}

function computeRemoteStateStamp(parsed, goal, rates, curSettings, compactWire, pricingDateKey) {
  if (!parsed || typeof parsed !== 'object' || parsed._degraded) return '';
  try {
    return shortHash(JSON.stringify([
      'ssh',
      parsed.conversationId || '',
      parsed.modelName || '',
      parsed.hookEventsCount || 0,
      parsed.contextWindow || null,
      parsed.telemetry || null,
      parsed.turns || [],
      parsed.executions || [],
      parsed.requests || [],
      parsed.errors || [],
      parsed.transcriptGoal ?? null,
      stableProgressForHash(parsed.progress),
      goal ?? null,
      rates,
      curSettings,
      Boolean(compactWire),
      pricingDateKey
    ]));
  } catch {
    return '';
  }
}

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { usageDashboard },
    { buildModelCacheTtlMap },
    {
      ensureKeepAliveRelayDaemon,
      inspectKeepAliveRelayRuntime,
      readRelayRecord,
      relayHttpRequest,
      stopKeepAliveRelayDaemon
    },
    { isRemoteSshEnvironment },
    { createPricingStore, estimateCost },
    { createQuotaTracker },
    { estimateRequestsCost, summarizeSubagentSession },
    { computeSessionInputStamp, readConversationState }
  ] = await Promise.all([
    importCoreLib('analytics.mjs'),
    importCoreLib('cache.mjs'),
    importCoreLib('keepalive-relay.mjs'),
    importCoreLib('launcher.mjs'),
    importCoreLib('pricing.mjs'),
    importCoreLib('quota.mjs'),
    importCoreLib('subagents.mjs'),
    importCoreLib('session-parser.mjs')
  ]);

  const pricing = createPricingStore(ctx.dataDir);
  const quota = createQuotaTracker(ctx.dataDir);
  const knownAccountCount = () => bus.runSync('accounts.knownCount', 0);
  const SUBAGENT_CACHE_LIMIT = 64;
  const subagentSummaryCache = new Map();
  let lastDashboardCache = null;
  let lastTtlMapCache = { stamp: '', map: {} };
  let lastObservedQuotaByPool = {};
  let lastRelaySync = { atMs: 0, configStamp: '', sessions: {}, spawnCooldownUntil: 0 };

  const extractQuotaPoolsFromGroups = groups => {
    const pools = {};
    if (!Array.isArray(groups)) return pools;
    for (const g of groups) {
      const gName = String(g?.displayName || '');
      for (const b of g?.buckets || []) {
        const bId = String(b?.bucketId || '');
        const combined = `${gName} ${bId}`;
        const key = /argon/i.test(combined) ? 'argon' : (/claude|gpt|\b3p\b/i.test(combined) ? 'claude' : (/gemini/i.test(combined) ? 'gemini' : ''));
        if (!key) continue;
        const rawFrac = b?.remaining?.case === 'remainingFraction' ? b.remaining.value : b?.remainingFraction;
        if (typeof rawFrac !== 'number' || !Number.isFinite(rawFrac)) continue;
        const cur = pools[key] || {};
        if (b?.window === '5h' || /5h/i.test(bId)) cur.fiveH = rawFrac;
        else if (b?.window === 'weekly' || /weekly/i.test(bId)) cur.weekly = rawFrac;
        else cur.fraction = rawFrac;
        pools[key] = cur;
      }
    }
    return pools;
  };

  const resolveRelayStatusForSession = async (conversationId, curSettings, modelCacheTtls, sshHost) => {
    if (sshHost || isRemoteSshEnvironment()) {
      return { supported: false, routed: false, daemonAlive: false, needsRelaunch: false, relaunching: false, relayOrigin: '', session: null };
    }
    const runtime = inspectKeepAliveRelayRuntime({ settings: curSettings, dataDir: ctx.dataDir, env: process.env });
    const wantDaemon = Boolean(curSettings?.enabled !== false && (curSettings?.cacheKeepAlive === true || runtime.configuredInEnv));
    const now = Date.now();
    if (wantDaemon && !runtime.daemonAlive && now >= lastRelaySync.spawnCooldownUntil) {
      lastRelaySync.spawnCooldownUntil = now + 5000;
      void ensureKeepAliveRelayDaemon({ dataDir: ctx.dataDir, env: process.env }).catch(() => {});
    } else if (!wantDaemon && runtime.daemonAlive && !runtime.configuredInEnv) {
      void stopKeepAliveRelayDaemon(ctx.dataDir, { preserveRecord: true }).catch(() => {});
    }

    let session = null;
    if (runtime.daemonAlive) {
      const rec = readRelayRecord(ctx.dataDir);
      if (rec?.alive) {
        const cfgStamp = shortHash(JSON.stringify([
          Boolean(curSettings?.enabled !== false),
          Boolean(curSettings?.cacheKeepAlive),
          curSettings?.cacheKeepAliveMinTokens,
          curSettings?.cacheKeepAliveMaxPings,
          curSettings?.proxyEnabled,
          curSettings?.proxyUrl,
          curSettings?.proxyBypass,
          modelCacheTtls,
          lastObservedQuotaByPool
        ]));
        if (cfgStamp !== lastRelaySync.configStamp || now - lastRelaySync.atMs >= 1500) {
          try {
            const resp = await relayHttpRequest({
              port: rec.port,
              path: '/__agy_keepalive/sync',
              method: 'POST',
              token: rec.token,
              body: { settings: curSettings, modelTtls: modelCacheTtls, quotaByPool: lastObservedQuotaByPool },
              timeoutMs: 800
            });
            if (resp.ok) {
              const data = resp.json();
              lastRelaySync = {
                ...lastRelaySync,
                atMs: now,
                configStamp: cfgStamp,
                sessions: data?.sessions || {}
              };
            }
          } catch {}
        }
        session = conversationId ? (lastRelaySync.sessions[conversationId] || null) : null;
      }
    }

    return {
      supported: true,
      routed: runtime.routed,
      configuredInEnv: runtime.configuredInEnv,
      daemonAlive: runtime.daemonAlive,
      relayOrigin: runtime.relayOrigin,
      needsRelaunch: runtime.needsRelaunch,
      relaunching: Boolean(ctx.isRelaunchPending?.()),
      session
    };
  };

  const resolveLocalModelCacheTtls = () => {
    try {
      const dash = usageDashboard(ctx.appDir, { force: false, cacheDir: ctx.dataDir });
      if (!dash || dash._degraded || !Array.isArray(dash.requests) || dash.requests.length < 2) {
        return lastTtlMapCache.map;
      }
      const timeline = quota.timeline();
      const stamp = shortHash(JSON.stringify([dash.dataStamp || dash.totalRequests || 0, timeline]));
      if (stamp && lastTtlMapCache.stamp === stamp) return lastTtlMapCache.map;
      const annotated = timeline?.length
        ? dash.requests.map(r => ({ ...r, accountEmail: quota.emailAt(r.timestampMs) }))
        : dash.requests;
      const map = buildModelCacheTtlMap(annotated);
      lastTtlMapCache = { stamp, map };
      return map;
    } catch {
      return lastTtlMapCache.map;
    }
  };

  const ensureResolvedHost = async rpcCtx => {
    const sshHost = await rpcCtx.resolveHost();
    if (rpcCtx.sshKind === 'ssh' && !sshHost) {
      throw new Error('SSH 远端主机解析中，请稍候重试');
    }
    return sshHost;
  };

  bus.on('quota.recordAccount', 'telemetry', (_val, { email, atMs, count }) => {
    if (email) {
      quota.recordAccount(email, atMs || Date.now(), { knownAccountCount: count || knownAccountCount() });
    }
    return true;
  });

  bus.registerRpc('telemetry', 'state', async (request, rpcCtx) => {
    const sshHost = await ensureResolvedHost(rpcCtx);
    const parsed = await readConversationState(bus, ctx, request, sshHost);
    const { goal, settings: curSettings } = parsed;
    const rates = pricing.get().rates;
    const hasUndatedReq = Array.isArray(parsed?.requests) && parsed.requests.some(r => !Number.isFinite(r?.timestampMs));
    const hasScheduledRate = Array.isArray(rates) && rates.some(r => Boolean(r?.until));
    const pricingDateKey = hasUndatedReq && hasScheduledRate ? new Date().toISOString().slice(0, 10) : '';
    const accountTimeline = sshHost ? [] : quota.timeline();
    const modelCacheTtls = sshHost ? {} : resolveLocalModelCacheTtls();
    const keepAliveRelay = await resolveRelayStatusForSession(parsed?.conversationId || '', curSettings, modelCacheTtls, sshHost);
    const stateStamp = parsed?._degraded
      ? ''
      : !sshHost && parsed?._inputStamp
        ? shortHash(JSON.stringify([parsed._inputStamp, parsed.conversationId || '', goal, rates, curSettings, Boolean(request.compactWire), pricingDateKey, accountTimeline, lastTtlMapCache.stamp, keepAliveRelay]))
        : sshHost
          ? computeRemoteStateStamp(parsed, goal, rates, curSettings, request.compactWire, pricingDateKey)
          : '';
    if (stateStamp && request.ifStamp && request.ifStamp === stateStamp) {
      return { unchanged: true, conversationId: parsed.conversationId, _stamp: stateStamp };
    }
    const { _inputStamp: _dropInputStamp, _degraded: _dropDegraded, ...cleanParsed } = parsed;
    const annotatedRequests = !sshHost && Array.isArray(cleanParsed.requests) && accountTimeline?.length
      ? cleanParsed.requests.map(r => (r?.accountEmail ? r : { ...r, accountEmail: quota.emailAt(r.timestampMs) }))
      : cleanParsed.requests;
    return {
      ...cleanParsed,
      requests: annotatedRequests,
      modelCacheTtls,
      keepAliveRelay,
      ...(request.compactWire ? { turns: compactTurnsForWire(cleanParsed.turns), _wireCompact: true } : {}),
      costUsd: estimateRequestsCost(parsed.requests, rates),
      ...(parsed?._degraded ? { _degraded: true } : {}),
      ...(stateStamp ? { _stamp: stateStamp } : {})
    };
  });

  bus.registerRpc('telemetry', 'turn.details', async (request, rpcCtx) => {
    const cid = typeof request.conversationId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(request.conversationId) ? request.conversationId : '';
    const turnNumber = Number(request.turnNumber);
    if (!cid || !Number.isInteger(turnNumber) || turnNumber < 1) throw new Error('无效的轮次参数');
    const sshHost = await ensureResolvedHost(rpcCtx);
    const parsed = sshHost
      ? await ctx.remote.state(sshHost, { conversationId: cid })
      : ctx.parseSessionData(cid, { includeSessions: false, strict: true });
    const turn = (parsed?.turns || []).find(t => t.turnNumber === turnNumber);
    if (parsed?._degraded || !turn) {
      return { found: false, degraded: Boolean(parsed?._degraded), conversationId: cid, turnNumber, toolCalls: [], toolGroups: [] };
    }
    return {
      found: true,
      conversationId: cid,
      turnNumber,
      toolCalls: Array.isArray(turn.toolCalls) ? turn.toolCalls : [],
      toolGroups: Array.isArray(turn.toolGroups) ? turn.toolGroups : []
    };
  });

  bus.registerRpc('telemetry', 'subagents.stats', async (request, rpcCtx) => {
    const ids = Array.isArray(request.conversationIds)
      ? [...new Set(request.conversationIds.filter(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)))].slice(0, 32)
      : [];
    const rates = pricing.get().rates;
    const ratesStamp = shortHash(JSON.stringify(rates));
    const items = {};
    const sshHost = await ensureResolvedHost(rpcCtx);
    const remoteSessions = sshHost && ids.length ? (await ctx.remote.subagents(sshHost, { conversationIds: ids }))?.sessions || {} : null;
    for (const id of ids) {
      try {
        let summary = null;
        if (remoteSessions) {
          summary = summarizeSubagentSession(remoteSessions[id], rates);
        } else {
          const inputStamp = computeSessionInputStamp(ctx.appDir, id, null);
          const cacheKey = `${ctx.appDir}\0${id}`;
          const fullStamp = `${inputStamp}|${ratesStamp}`;
          const cached = inputStamp ? subagentSummaryCache.get(cacheKey) : null;
          if (cached && cached.stamp === fullStamp) {
            subagentSummaryCache.delete(cacheKey);
            subagentSummaryCache.set(cacheKey, cached);
            summary = cached.summary;
          } else {
            const parsed = ctx.parseSessionData(id, { includeSessions: false, strict: true, cache: false });
            summary = summarizeSubagentSession(parsed, rates);
            if (!parsed?._degraded && inputStamp) {
              subagentSummaryCache.delete(cacheKey);
              subagentSummaryCache.set(cacheKey, { stamp: fullStamp, summary });
              if (subagentSummaryCache.size > SUBAGENT_CACHE_LIMIT) {
                subagentSummaryCache.delete(subagentSummaryCache.keys().next().value);
              }
            }
          }
        }
        if (summary && (summary.telemetry?.stepCount > 0 || summary.telemetry?.requestCount > 0 || summary.contextWindow?.usedTokens > 0)) {
          items[id] = summary;
        }
      } catch { /* Skip unreadable or uninitialized subagent. */ }
    }
    return { items };
  });

  bus.registerRpc('telemetry', 'dashboard', async (request, rpcCtx) => {
    const sshHost = await ensureResolvedHost(rpcCtx);
    const activeEmail = typeof request.accountKey === 'string' ? request.accountKey.trim().toLowerCase() : '';
    if (!sshHost && activeEmail) {
      quota.recordAccount(activeEmail, Date.now(), { knownAccountCount: knownAccountCount() });
    }
    const force = request.force === true;
    const data = sshHost
      ? await ctx.remote.dashboard(sshHost, { force })
      : usageDashboard(ctx.appDir, { force, cacheDir: ctx.dataDir });
    const prices = pricing.get();
    const quotaSamples = quota.samples(activeEmail);
    const accountEmails = sshHost ? [] : quota.accounts();
    const accountTimeline = sshHost ? [] : quota.timeline();
    const hasUndatedReq = Array.isArray(data?.requests) && data.requests.some(r => !Number.isFinite(r?.timestampMs));
    const hasScheduledRate = Array.isArray(prices?.rates) && prices.rates.some(r => Boolean(r?.until));
    const pricingDateKey = hasUndatedReq && hasScheduledRate ? new Date().toISOString().slice(0, 10) : '';
    const dashStamp = data?._degraded
      ? ''
      : shortHash(JSON.stringify([
          sshHost || 'local',
          data.dataStamp || data.updatedAtMs || 0,
          data.totalRequests || 0,
          data.totalErrors || 0,
          activeEmail,
          prices,
          quotaSamples,
          accountTimeline,
          accountEmails,
          pricingDateKey
        ]));
    if (!force && dashStamp && request.ifStamp && request.ifStamp === dashStamp) {
      return { unchanged: true, _stamp: dashStamp, updatedAtMs: data.updatedAtMs };
    }
    if (!force && dashStamp && lastDashboardCache && lastDashboardCache.stamp === dashStamp) {
      return { ...lastDashboardCache.reply, updatedAtMs: data.updatedAtMs };
    }
    const { _degraded: _dropDegraded, ...cleanData } = data || {};
    const annotate = item => (!sshHost ? { ...item, accountEmail: quota.emailAt(item.timestampMs) } : item);
    const reply = {
      ...cleanData,
      pricing: prices,
      quotaSamples,
      accountEmails,
      activeAccountEmail: activeEmail,
      requests: (cleanData.requests || []).map(r => ({ ...annotate(r), costUsd: estimateCost(r, prices.rates) })),
      errors: (cleanData.errors || []).map(annotate),
      ...(data?._degraded ? { _degraded: true } : {}),
      ...(dashStamp ? { _stamp: dashStamp } : {})
    };
    if (dashStamp) lastDashboardCache = { stamp: dashStamp, reply };
    return reply;
  });

  bus.registerRpc('telemetry', 'pricing.refresh', () => pricing.refresh());
  bus.registerRpc('telemetry', 'pricing.fxRate', () => pricing.fxRate());

  bus.registerRpc('telemetry', 'keepalive.status', async () => {
    const curSettings = ctx.settings.get();
    const modelCacheTtls = resolveLocalModelCacheTtls();
    return resolveRelayStatusForSession('', curSettings, modelCacheTtls, '');
  });

  bus.registerRpc('telemetry', 'keepalive.sessionAction', async request => {
    const cid = typeof request?.conversationId === 'string' ? request.conversationId.trim() : '';
    const action = typeof request?.action === 'string' ? request.action.trim() : '';
    if (!cid || !['pause', 'resume', 'reset', 'disarm'].includes(action)) {
      return { ok: false, error: '无效的保活会话操作' };
    }
    const rec = readRelayRecord(ctx.dataDir);
    if (!rec?.alive) return { ok: false, error: '后台无痕通道尚未启动' };
    const resp = await relayHttpRequest({
      port: rec.port,
      path: '/__agy_keepalive/session-action',
      method: 'POST',
      token: rec.token,
      body: { conversationId: cid, action },
      timeoutMs: 1200
    });
    lastRelaySync.atMs = 0;
    if (!resp.ok) return { ok: false, error: '会话状态同步失败' };
    const payload = resp.json();
    if (payload?.session) {
      lastRelaySync.sessions = { ...lastRelaySync.sessions, [cid]: payload.session };
    } else {
      const next = { ...lastRelaySync.sessions };
      delete next[cid];
      lastRelaySync.sessions = next;
    }
    return { ok: true, session: payload?.session || null };
  });

  bus.registerRpc('telemetry', 'keepalive.relaunch', async () => {
    if (isRemoteSshEnvironment()) throw new Error('SSH 远端模式不支持重启本地客户端');
    const cur = ctx.settings.get();
    let relayOrigin = '';
    if (cur.enabled !== false && cur.cacheKeepAlive === true) {
      const rec = await ensureKeepAliveRelayDaemon({ dataDir: ctx.dataDir, env: process.env });
      relayOrigin = rec.origin;
    } else {
      await stopKeepAliveRelayDaemon(ctx.dataDir, { preserveRecord: true }).catch(() => {});
    }
    const launched = ctx.triggerRelaunch({ relayOrigin });
    return { ok: true, relaunching: Boolean(launched?.scheduled), relayActive: Boolean(relayOrigin), relayOrigin };
  });

  bus.registerRpc('telemetry', 'quota.observe', request => {
    const pools = extractQuotaPoolsFromGroups(request?.groups);
    if (Object.keys(pools).length > 0) lastObservedQuotaByPool = pools;
    return quota.observe(
      request.groups,
      usageDashboard(ctx.appDir, { force: true, cacheDir: ctx.dataDir }).requests,
      pricing.get().rates,
      Date.now(),
      request.accountKey,
      { knownAccountCount: knownAccountCount() }
    );
  });
}
