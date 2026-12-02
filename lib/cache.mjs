// A local observation window, never a server expiry or a cache-validity claim.
export const CACHE_WINDOW_MS = 300_000;
export const CACHE_TTL_TIERS_MS = [300_000, 480_000, 900_000, 1_800_000, 3_600_000];
export const CACHE_EXPIRING_MS = 90_000;
export const KEEPALIVE_INTERVAL_MS = 255_000;
export const KEEPALIVE_DEADLINE_MS = 290_000;
export const KEEPALIVE_TYPING_GUARD_MS = 15_000;
export const KEEPALIVE_MAX_PINGS = 3;
export const HOT_COMPACT_TOTAL_MS = 1_020_000;
export const KEEPALIVE_MIN_CONTEXT_TOKENS = 150_000;
export const HOT_COMPACT_MIN_CONTEXT_TOKENS = 280_000;
export const KEEPALIVE_MIN_HIT_PERCENT = 50;
export const KEEPALIVE_MIN_QUOTA_FRACTION = 0.15;

const CACHE_TIGHTEN_TIERS_MS = [120_000, 180_000, 240_000, 300_000, 480_000, 900_000, 1_800_000, 3_600_000];
const CACHE_TTL_POOL_MEMO = typeof WeakMap === 'function' ? new WeakMap() : null;

export function normalizeCacheModelKey(label = '') {
  const raw = String(label || '').trim();
  if (!raw) return '';
  let id = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-(?:low|medium|high|xhigh|extra-high|max|minimal|thinking|fast)$/i, '');
  id = id.replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
  id = id.replace(/^orchestrator-/, '');
  return id;
}

function isCacheCompactionEvent(r) {
  return Boolean(r && (r.kind === 'compaction' || r.role === 'compaction'));
}

function isCacheAuxiliaryEvent(r) {
  return Boolean(r && (r.kind === 'checkpoint' || r.role === 'checkpoint'));
}

function isUsableCacheRequest(r) {
  if (!r || typeof r !== 'object' || r.error || r.status === 'error') return false;
  if (!Number.isFinite(r.timestampMs) || r.timestampMs <= 0) return false;
  return (Number(r.inputTokens) || 0) + (Number(r.cacheReadTokens) || 0) > 0;
}

function cacheRequestAccount(r) {
  return String(r?.accountEmail || r?.accountKey || '').trim().toLowerCase();
}

function cacheConversationId(r) {
  return String(r?.conversationId || r?.cascadeId || '').trim();
}

function resolveEffectiveCacheTtlWindow(resolvedBase, warmGaps, coldGaps, prior = null) {
  const priorWarm = Number(prior?.maxWarmGapMs) || 0;
  const priorCold = Number(prior?.minColdGapMs) || 0;
  const maxWarm = warmGaps.length || priorWarm > 0 ? Math.max(priorWarm, ...warmGaps) : 0;
  const allColds = [...(priorCold > 0 ? [priorCold] : []), ...coldGaps];
  const minCold = allColds.length ? Math.min(...allColds) : 0;
  let effectiveMs = resolvedBase;
  let source = 'default';

  if (maxWarm > effectiveMs * 1.05) {
    const promoted = CACHE_TTL_TIERS_MS.find(t => t >= maxWarm);
    effectiveMs = promoted ?? Math.min(7_200_000, Math.round(maxWarm * 1.08));
    source = 'learned';
  }
  if (minCold > 0 && minCold < effectiveMs * 0.92 && (maxWarm === 0 || minCold > maxWarm)) {
    const floorSafe = maxWarm > 0 ? Math.max(120_000, maxWarm * 1.05) : 120_000;
    const snapped = CACHE_TIGHTEN_TIERS_MS.filter(t => t >= floorSafe && t <= minCold * 0.92);
    effectiveMs = snapped.length ? snapped[snapped.length - 1] : Math.round(Math.max(floorSafe, minCold * 0.88));
    source = 'tightened';
  }

  return {
    windowMs: effectiveMs,
    baseWindowMs: resolvedBase,
    source,
    warmSamples: warmGaps.length + (Number(prior?.warmSamples) || 0),
    coldSamples: coldGaps.length + (Number(prior?.coldSamples) || 0),
    maxWarmGapMs: Math.round(maxWarm),
    minColdGapMs: Math.round(minCold)
  };
}

export function buildModelCacheTtlMap(requests = []) {
  if (!Array.isArray(requests) || requests.length < 2) return {};
  if (CACHE_TTL_POOL_MEMO?.has(requests)) return CACHE_TTL_POOL_MEMO.get(requests);
  const ordered = requests
    .filter(r => r && Number.isFinite(r.timestampMs) && r.timestampMs > 0 && (isCacheCompactionEvent(r) || isUsableCacheRequest(r)))
    .slice()
    .sort((a, b) => a.timestampMs - b.timestampMs || String(a.id || '').localeCompare(String(b.id || '')));

  const buckets = new Map();
  const lastByConv = new Map();
  for (const r of ordered) {
    const convKey = cacheConversationId(r) || '__single__';
    if (isCacheCompactionEvent(r)) {
      lastByConv.delete(convKey);
      continue;
    }
    if (isCacheAuxiliaryEvent(r)) continue;
    const modelKey = normalizeCacheModelKey(r.model);
    const account = cacheRequestAccount(r);
    const inTok = Number(r.inputTokens) || 0;
    const cacheTok = Number(r.cacheReadTokens) || 0;
    const totalIn = inTok + cacheTok;
    const hitPercent = (cacheTok / totalIn) * 100;
    const prev = lastByConv.get(convKey);
    if (prev && modelKey && prev.modelKey === modelKey && /gemini|claude/i.test(r.model || '')) {
      const gapMs = r.timestampMs - prev.timestampMs;
      const sameAccount = !prev.account || !account || prev.account === account;
      if (sameAccount && gapMs >= 10_000 && gapMs <= 7_200_000) {
        let b = buckets.get(modelKey);
        if (!b) {
          b = { warmGaps: [], coldGaps: [] };
          buckets.set(modelKey, b);
        }
        if (totalIn >= 4_000 && prev.totalIn >= 4_000 && hitPercent >= 70 && cacheTok >= 2_000) {
          b.warmGaps.push(gapMs);
        } else if (prev.totalIn >= 8_000 && prev.hitPercent >= 50 && totalIn >= prev.totalIn * 0.65 && hitPercent < 35 && gapMs >= 120_000) {
          b.coldGaps.push(gapMs);
        }
      }
    }
    lastByConv.set(convKey, { timestampMs: r.timestampMs, modelKey, account, totalIn, cacheRead: cacheTok, hitPercent });
  }

  const out = {};
  for (const [modelKey, b] of buckets.entries()) {
    out[modelKey] = resolveEffectiveCacheTtlWindow(CACHE_WINDOW_MS, b.warmGaps, b.coldGaps);
  }
  CACHE_TTL_POOL_MEMO?.set(requests, out);
  return out;
}

export function calibrateModelCacheTtl(requests = [], model = '', { baseWindowMs = null, prior = null } = {}) {
  const resolvedBase = Number.isFinite(baseWindowMs) && baseWindowMs > 0
    ? baseWindowMs
    : (/gemini|claude/i.test(model || '') ? CACHE_WINDOW_MS : null);
  if (resolvedBase == null) {
    return { windowMs: null, baseWindowMs: null, source: 'unknown', warmSamples: 0, coldSamples: 0, maxWarmGapMs: 0, minColdGapMs: 0 };
  }
  const targetKey = normalizeCacheModelKey(model);
  if (!targetKey) {
    return { windowMs: resolvedBase, baseWindowMs: resolvedBase, source: 'default', warmSamples: 0, coldSamples: 0, maxWarmGapMs: 0, minColdGapMs: 0 };
  }
  if (!Array.isArray(requests) || requests.length < 2) {
    return prior
      ? resolveEffectiveCacheTtlWindow(resolvedBase, [], [], prior)
      : { windowMs: resolvedBase, baseWindowMs: resolvedBase, source: 'default', warmSamples: 0, coldSamples: 0, maxWarmGapMs: 0, minColdGapMs: 0 };
  }
  if (!prior && resolvedBase === CACHE_WINDOW_MS && CACHE_TTL_POOL_MEMO?.has(requests)) {
    const cached = CACHE_TTL_POOL_MEMO.get(requests)[targetKey];
    return cached || { windowMs: resolvedBase, baseWindowMs: resolvedBase, source: 'default', warmSamples: 0, coldSamples: 0, maxWarmGapMs: 0, minColdGapMs: 0 };
  }
  const ordered = requests
    .filter(r => r && Number.isFinite(r.timestampMs) && r.timestampMs > 0 && (isCacheCompactionEvent(r) || isUsableCacheRequest(r)))
    .slice()
    .sort((a, b) => a.timestampMs - b.timestampMs || String(a.id || '').localeCompare(String(b.id || '')));

  const warmGaps = [];
  const coldGaps = [];
  const lastByConv = new Map();
  for (const r of ordered) {
    const convKey = cacheConversationId(r) || '__single__';
    if (isCacheCompactionEvent(r)) {
      lastByConv.delete(convKey);
      continue;
    }
    if (isCacheAuxiliaryEvent(r)) continue;
    const modelKey = normalizeCacheModelKey(r.model);
    const account = cacheRequestAccount(r);
    const inTok = Number(r.inputTokens) || 0;
    const cacheTok = Number(r.cacheReadTokens) || 0;
    const totalIn = inTok + cacheTok;
    const hitPercent = (cacheTok / totalIn) * 100;
    const prev = lastByConv.get(convKey);
    if (prev) {
      const gapMs = r.timestampMs - prev.timestampMs;
      const sameModel = prev.modelKey === targetKey && modelKey === targetKey;
      const sameAccount = !prev.account || !account || prev.account === account;
      if (sameModel && sameAccount && gapMs >= 10_000 && gapMs <= 7_200_000) {
        if (totalIn >= 4_000 && prev.totalIn >= 4_000 && hitPercent >= 70 && cacheTok >= 2_000) {
          warmGaps.push(gapMs);
        } else if (prev.totalIn >= 8_000 && prev.hitPercent >= 50 && totalIn >= prev.totalIn * 0.65 && hitPercent < 35 && gapMs >= 120_000) {
          coldGaps.push(gapMs);
        }
      }
    }
    lastByConv.set(convKey, { timestampMs: r.timestampMs, modelKey, account, totalIn, cacheRead: cacheTok, hitPercent });
  }

  return resolveEffectiveCacheTtlWindow(resolvedBase, warmGaps, coldGaps, prior);
}

export function attributeCacheDrop(requests = [], { conversationId = '', windowMs = CACHE_WINDOW_MS } = {}) {
  if (!Array.isArray(requests) || requests.length < 2) return null;
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  const scoped = cid ? requests.filter(r => cacheConversationId(r) === cid) : requests;
  if (scoped.length < 2) return null;

  const ordered = scoped
    .filter(r => r && Number.isFinite(r.timestampMs) && r.timestampMs > 0 && (isCacheCompactionEvent(r) || (isUsableCacheRequest(r) && !isCacheAuxiliaryEvent(r))))
    .slice()
    .sort((a, b) => a.timestampMs - b.timestampMs || String(a.id || '').localeCompare(String(b.id || '')));

  let cur = null;
  let prev = null;
  let sawCompaction = false;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const item = ordered[i];
    if (isCacheCompactionEvent(item)) {
      if (cur && !prev) sawCompaction = true;
      continue;
    }
    if (!cur) cur = item;
    else {
      prev = item;
      break;
    }
  }
  if (!cur || !prev) return null;

  const curIn = Number(cur.inputTokens) || 0;
  const curCache = Number(cur.cacheReadTokens) || 0;
  const curTotal = curIn + curCache;
  const curHit = Math.round((curCache / curTotal) * 1000) / 10;

  const prevIn = Number(prev.inputTokens) || 0;
  const prevCache = Number(prev.cacheReadTokens) || 0;
  const prevTotal = prevIn + prevCache;
  const prevHit = Math.round((prevCache / prevTotal) * 1000) / 10;
  const gapMs = Math.max(0, cur.timestampMs - prev.timestampMs);

  if (curHit >= 50) return null;
  if (!sawCompaction && curTotal < 4_000) return null;
  if (!sawCompaction && prevCache >= 4_000 && curCache >= prevCache * 0.5) return null;

  const isDrop = Boolean(
    (sawCompaction && curHit < 50)
    || (prevTotal >= 8_000 && prevHit >= 50 && curHit < 35 && curCache < prevCache * 0.5)
    || (prevCache >= 4_000 && curCache === 0)
    || (prevTotal >= 16_000 && curCache === 0 && curTotal >= 4_000)
  );
  if (!isDrop) return null;

  const prevModelKey = normalizeCacheModelKey(prev.model);
  const curModelKey = normalizeCacheModelKey(cur.model);
  const prevAccount = cacheRequestAccount(prev);
  const curAccount = cacheRequestAccount(cur);
  const effWindow = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : CACHE_WINDOW_MS;
  const ttlThresholdMs = Math.max(120_000, Math.round(effWindow * 0.85));

  let cause = 'prefix_changed';
  if (sawCompaction || (prevTotal >= 8_000 && curTotal < prevTotal * 0.65)) {
    cause = 'compacted';
  } else if (prevAccount && curAccount && prevAccount !== curAccount) {
    cause = 'account_switch';
  } else if (prevModelKey && curModelKey && prevModelKey !== curModelKey) {
    cause = 'model_switch';
  } else if (gapMs >= ttlThresholdMs) {
    cause = 'ttl_expired';
  }

  return {
    cause,
    gapMs,
    prevHit,
    curHit,
    prevCache,
    curCache,
    prevTotalIn: prevTotal,
    curTotalIn: curTotal,
    prevModel: prev.model || '',
    curModel: cur.model || '',
    prevAccount,
    curAccount,
    timestampMs: cur.timestampMs
  };
}

export function cacheObservation(requests = [], now = Date.now(), conversationId = '', calibrationRequests = null) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  const scoped = cid
    ? requests.filter(r => cacheConversationId(r) === cid)
    : requests;
  const pool = cid && !scoped.length ? [] : (cid ? scoped : requests);
  const latest = pool
    .filter(r => isUsableCacheRequest(r) && !isCacheCompactionEvent(r) && !isCacheAuxiliaryEvent(r))
    .reduce((last, r) => !last || r.timestampMs > last.timestampMs ? r : last, null)
    || pool.filter(isUsableCacheRequest).reduce((last, r) => !last || r.timestampMs > last.timestampMs ? r : last, null);
  if (!latest) return null;
  const ageMs = now - latest.timestampMs;
  if (ageMs < 0) return null;
  const total = (Number(latest.inputTokens) || 0) + (Number(latest.cacheReadTokens) || 0);
  let ttl;
  if (Array.isArray(calibrationRequests) && calibrationRequests.length) {
    const map = buildModelCacheTtlMap(calibrationRequests);
    const prior = map[normalizeCacheModelKey(latest.model)] || null;
    ttl = calibrateModelCacheTtl(pool, latest.model, { prior });
  } else if (calibrationRequests && typeof calibrationRequests === 'object' && !Array.isArray(calibrationRequests)) {
    const prior = calibrationRequests[normalizeCacheModelKey(latest.model)] || null;
    ttl = calibrateModelCacheTtl(pool, latest.model, { prior });
  } else {
    ttl = calibrateModelCacheTtl(requests, latest.model);
  }
  const windowMs = ttl.windowMs;
  const dropAttribution = windowMs == null ? null : attributeCacheDrop(pool, { conversationId: cid, windowMs });
  return {
    model: latest.model,
    lastRequestAtMs: latest.timestampMs,
    ageMs,
    totalInputTokens: total,
    hitPercent: Math.round((Number(latest.cacheReadTokens) || 0) / total * 1000) / 10,
    assumedWindowMs: windowMs,
    remainingMs: windowMs == null ? null : Math.max(0, windowMs - ageMs),
    ttlSource: ttl.source,
    ttlSamples: ttl.warmSamples + ttl.coldSamples,
    maxWarmGapMs: ttl.maxWarmGapMs,
    minColdGapMs: ttl.minColdGapMs,
    dropAttribution,
    serverExpiresAtMs: null,
    estimated: true
  };
}

export function isLowQuotaForKeepAlive(quotaInfo) {
  if (!quotaInfo || typeof quotaInfo !== 'object') return false;
  const checks = [quotaInfo.fraction, quotaInfo.fiveH, quotaInfo.weekly].filter(v => Number.isFinite(v));
  return checks.some(v => v < KEEPALIVE_MIN_QUOTA_FRACTION);
}

export function verifyKeepAlivePingResult({ pingRequest = null, quotaInfo = null } = {}) {
  if (isLowQuotaForKeepAlive(quotaInfo)) return { ok: false, tripReason: 'low_quota', hitPercent: null };
  if (!pingRequest || typeof pingRequest !== 'object') return { ok: true, tripReason: '', hitPercent: null };
  if (pingRequest.error) return { ok: false, tripReason: 'error', hitPercent: null };
  const input = Number(pingRequest.inputTokens) || 0;
  const cached = Number(pingRequest.cacheReadTokens) || 0;
  const total = input + cached;
  if (total <= 0) return { ok: true, tripReason: '', hitPercent: null };
  const hitPercent = Math.round((cached / total) * 1000) / 10;
  if (total >= 4096 && hitPercent < KEEPALIVE_MIN_HIT_PERCENT) {
    return { ok: false, tripReason: 'low_hit', hitPercent };
  }
  return { ok: true, tripReason: '', hitPercent };
}

export function evaluateCacheKeepAliveState({
  observation = null,
  contextTokens = 0,
  minContextTokens = KEEPALIVE_MIN_CONTEXT_TOKENS,
  hotCompactMinTokens = HOT_COMPACT_MIN_CONTEXT_TOKENS,
  payloadOverLimit = false,
  maxPings = KEEPALIVE_MAX_PINGS,
  isForeground = false,
  isIdle = false,
  isCompactedTail = false,
  keepAliveEnabled = false,
  pausedForTurn = false,
  inFlight = false,
  sessionState = null,
  quotaInfo = null,
  lastTypingAtMs = 0,
  now = Date.now()
} = {}) {
  const resolvedMinTokens = Number.isFinite(Number(minContextTokens)) && Number(minContextTokens) > 0
    ? Math.round(Number(minContextTokens))
    : KEEPALIVE_MIN_CONTEXT_TOKENS;
  const resolvedCompactMinTokens = Number.isFinite(Number(hotCompactMinTokens)) && Number(hotCompactMinTokens) >= 0
    ? Math.round(Number(hotCompactMinTokens))
    : HOT_COMPACT_MIN_CONTEXT_TOKENS;
  const resolvedMaxPings = Number.isInteger(Number(maxPings)) && Number(maxPings) >= 1
    ? Number(maxPings)
    : KEEPALIVE_MAX_PINGS;
  const windowMs = Number.isFinite(observation?.assumedWindowMs) && observation.assumedWindowMs > 0
    ? observation.assumedWindowMs
    : CACHE_WINDOW_MS;
  const expiringMs = windowMs === CACHE_WINDOW_MS
    ? CACHE_EXPIRING_MS
    : Math.min(300_000, Math.max(Math.min(CACHE_EXPIRING_MS, Math.round(windowMs * 0.3)), Math.round(windowMs * 0.15)));
  const intervalMs = windowMs === CACHE_WINDOW_MS
    ? KEEPALIVE_INTERVAL_MS
    : Math.max(60_000, windowMs - Math.min(180_000, Math.max(45_000, Math.round(windowMs * 0.12))));
  const deadlineMs = windowMs === CACHE_WINDOW_MS
    ? KEEPALIVE_DEADLINE_MS
    : Math.max(intervalMs + 10_000, windowMs - 10_000);
  const remainingMs = observation?.remainingMs ?? null;
  const percent = observation?.assumedWindowMs > 0 && remainingMs != null
    ? Math.max(0, Math.min(100, Math.round((remainingMs / observation.assumedWindowMs) * 1000) / 10))
    : 0;
  const pingCount = Math.max(0, Number(sessionState?.pingCount) || 0);
  const anchorAtMs = Number.isFinite(sessionState?.anchorAtMs) && sessionState.anchorAtMs > 0
    ? sessionState.anchorAtMs
    : (observation?.lastRequestAtMs || 0);
  const lastTouchAtMs = Number.isFinite(sessionState?.lastTouchAtMs) && sessionState.lastTouchAtMs > 0
    ? sessionState.lastTouchAtMs
    : (observation?.lastRequestAtMs || 0);
  const totalIdleMs = anchorAtMs > 0 ? Math.max(0, now - anchorAtMs) : 0;
  const sinceLastTouchMs = lastTouchAtMs > 0 ? Math.max(0, now - lastTouchAtMs) : 0;

  let tripReason = typeof sessionState?.tripReason === 'string' ? sessionState.tripReason : '';
  if (!tripReason && keepAliveEnabled && isLowQuotaForKeepAlive(quotaInfo)) {
    tripReason = 'low_quota';
  }
  // Only a missed ping (pings left but window gone) is a fuse; cooling after the last ping is the normal end.
  if (!tripReason && keepAliveEnabled && pingCount > 0 && pingCount < resolvedMaxPings && sinceLastTouchMs >= windowMs) {
    tripReason = 'expired_sleep';
  }

  let stage = 'cold';
  if (inFlight) stage = 'warming';
  else if (tripReason) stage = 'tripped';
  else if (remainingMs != null && remainingMs > expiringMs) stage = 'warm';
  else if (remainingMs != null && remainingMs > 0) stage = 'expiring';

  const compactedDone = Boolean(sessionState?.compacted || isCompactedTail);
  const hasMinContext = Number(contextTokens) >= resolvedMinTokens;
  const canAutoCompact = resolvedCompactMinTokens > 0 && (payloadOverLimit || Number(contextTokens) >= resolvedCompactMinTokens);
  const canPing = hasMinContext && pingCount < resolvedMaxPings;
  // A large payload below the ping minimum can compact at the first idle deadline without sending pings.
  const canCompact = canAutoCompact && (hasMinContext ? pingCount >= resolvedMaxPings : payloadOverLimit);
  const eligible = Boolean(
    keepAliveEnabled
    && !pausedForTurn
    && !tripReason
    && !compactedDone
    && (canPing || canCompact)
    && isForeground
    && isIdle
    && !inFlight
    && observation?.assumedWindowMs > 0
    && lastTouchAtMs > 0
    && sinceLastTouchMs < windowMs
  );

  let action = 'none';
  if (eligible) {
    const typingActive = Number.isFinite(lastTypingAtMs) && lastTypingAtMs > 0 && (now - lastTypingAtMs) < KEEPALIVE_TYPING_GUARD_MS;
    const compactReady = sinceLastTouchMs >= intervalMs
      || totalIdleMs >= (resolvedMaxPings * intervalMs + 180_000);
    if (canCompact && compactReady) {
      action = typingActive && sinceLastTouchMs < deadlineMs ? 'defer_typing' : 'compact';
    } else if (canPing && sinceLastTouchMs >= intervalMs) {
      action = typingActive && sinceLastTouchMs < deadlineMs ? 'defer_typing' : 'ping';
    }
  }

  return {
    stage,
    windowMs,
    ttlSource: observation?.ttlSource || 'default',
    dropAttribution: observation?.dropAttribution || null,
    remainingMs,
    percent,
    hitPercent: observation?.hitPercent ?? null,
    pingCount,
    maxPings: resolvedMaxPings,
    minContextTokens: resolvedMinTokens,
    hotCompactMinTokens: resolvedCompactMinTokens,
    canAutoCompact,
    compactedDone,
    pausedForTurn: Boolean(pausedForTurn),
    tripReason,
    eligible,
    action,
    totalIdleMs,
    sinceLastTouchMs
  };
}
