// A local observation window, never a server expiry or a cache-validity claim.
export const CACHE_WINDOW_MS = 300_000;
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

export function cacheObservation(requests = [], now = Date.now(), conversationId = '') {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  const scoped = cid
    ? requests.filter(r => String(r?.conversationId || r?.cascadeId || '').trim() === cid)
    : requests;
  const pool = cid && !scoped.length ? [] : (cid ? scoped : requests);
  const latest=pool.filter(r=>Number.isFinite(r.timestampMs)&&r.timestampMs>0&&(Number(r.inputTokens)||0)+(Number(r.cacheReadTokens)||0)>0&&!r.error).reduce((last,r)=>!last||r.timestampMs>last.timestampMs?r:last,null);
  if(!latest)return null;
  const ageMs=now-latest.timestampMs;
  if(ageMs<0)return null;
  const total=(Number(latest.inputTokens)||0)+(Number(latest.cacheReadTokens)||0);
  const windowMs=/gemini|claude/i.test(latest.model||'')?CACHE_WINDOW_MS:null;
  return{model:latest.model,lastRequestAtMs:latest.timestampMs,ageMs,
    totalInputTokens:total,
    hitPercent:Math.round((Number(latest.cacheReadTokens)||0)/total*1000)/10,
    assumedWindowMs:windowMs,remainingMs:windowMs==null?null:Math.max(0,windowMs-ageMs),
    serverExpiresAtMs:null,estimated:true};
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
  if (!tripReason && keepAliveEnabled && pingCount > 0 && pingCount < resolvedMaxPings && sinceLastTouchMs >= CACHE_WINDOW_MS) {
    tripReason = 'expired_sleep';
  }

  let stage = 'cold';
  if (inFlight) stage = 'warming';
  else if (tripReason) stage = 'tripped';
  else if (remainingMs != null && remainingMs > CACHE_EXPIRING_MS) stage = 'warm';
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
    && sinceLastTouchMs < CACHE_WINDOW_MS
  );

  let action = 'none';
  if (eligible) {
    const typingActive = Number.isFinite(lastTypingAtMs) && lastTypingAtMs > 0 && (now - lastTypingAtMs) < KEEPALIVE_TYPING_GUARD_MS;
    const compactReady = sinceLastTouchMs >= KEEPALIVE_INTERVAL_MS
      || totalIdleMs >= (resolvedMaxPings * KEEPALIVE_INTERVAL_MS + 180_000);
    if (canCompact && compactReady) {
      action = typingActive && sinceLastTouchMs < KEEPALIVE_DEADLINE_MS ? 'defer_typing' : 'compact';
    } else if (canPing && sinceLastTouchMs >= KEEPALIVE_INTERVAL_MS) {
      action = typingActive && sinceLastTouchMs < KEEPALIVE_DEADLINE_MS ? 'defer_typing' : 'ping';
    }
  }

  return {
    stage,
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
