import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, dirname, join, resolve } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import {
  CACHE_WINDOW_MS,
  KEEPALIVE_INTERVAL_MS,
  KEEPALIVE_MAX_PINGS,
  KEEPALIVE_MIN_CONTEXT_TOKENS,
  isLowQuotaForKeepAlive,
  normalizeCacheModelKey,
  verifyKeepAlivePingResult
} from './cache.mjs';
import {
  DEFAULT_PROXY_BYPASS,
  normalizeProxyBypass,
  openProxyTunnel,
  parseProxyUrl,
  shouldBypassProxy
} from './proxy.mjs';

export const DEFAULT_CLOUD_CODE_UPSTREAM = 'https://daily-cloudcode-pa.googleapis.com';
export const DEFAULT_RELAY_PORT = 47892;
export const RELAY_STATE_FILE = 'keepalive-relay.json';

const MAX_CAPTURE_BODY_BYTES = 16 * 1024 * 1024;
const MAX_TAIL_USAGE_BYTES = 65_536;
const MAX_PING_RESPONSE_BYTES = 512 * 1024;
const PING_TIMEOUT_MS = 25_000;
const BUSY_RETRY_MS = 5_000;
const MAX_ARMED_SESSIONS = 4;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

const CONVERSATION_ID_RE = /Conversation ID:\s*([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/;
const V1_MODEL_PATH_RE = /\/v1internal:(streamGenerateContent|generateContent)(?:$|\?)/;

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

function safeTokenMatch(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readJsonSafe(filePath, fallback = null) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic600(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, filePath);
  try { chmodSync(filePath, 0o600); } catch {}
}

function systemInstructionText(si) {
  if (typeof si === 'string') return si;
  if (si && typeof si === 'object' && !Array.isArray(si) && Array.isArray(si.parts)) {
    return si.parts
      .map(p => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
      .join('\n');
  }
  return '';
}

export function extractV1ConversationId(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
  if (typeof parsed.requestType === 'string' && parsed.requestType !== 'agent') return '';
  const inner = parsed.request;
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return '';
  const match = CONVERSATION_ID_RE.exec(systemInstructionText(inner.systemInstruction));
  return match ? match[1] : '';
}

export function buildV1KeepAlivePingBody(rawBody, { convId = '' } = {}) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.request || typeof parsed.request !== 'object') {
    throw new Error('Invalid v1internal request envelope');
  }
  const inner = parsed.request;
  const genCfg = inner.generationConfig && typeof inner.generationConfig === 'object' && !Array.isArray(inner.generationConfig)
    ? { ...inner.generationConfig }
    : {};
  const thinkingCfg = genCfg.thinkingConfig;
  const budget = Number(thinkingCfg?.thinkingBudget);
  if (Number.isFinite(budget) && budget > 0) {
    const origMax = Number(genCfg.maxOutputTokens);
    genCfg.maxOutputTokens = Number.isFinite(origMax) && origMax > budget
      ? Math.min(origMax, budget + 8)
      : budget + 8;
  } else if (thinkingCfg && typeof thinkingCfg === 'object') {
    genCfg.maxOutputTokens = 16;
  } else {
    genCfg.maxOutputTokens = 1;
  }
  const suffix = `keepalive-${randomUUID().slice(0, 8)}`;
  return JSON.stringify({
    ...parsed,
    requestId: convId ? `agent/${convId}/${suffix}` : suffix,
    request: {
      ...inner,
      generationConfig: genCfg
    }
  });
}

function extractUsageObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const u = (obj.response && typeof obj.response === 'object' ? obj.response.usageMetadata : null) || obj.usageMetadata;
  if (!u || typeof u !== 'object') return null;
  const prompt = Number(u.promptTokenCount) || 0;
  const cached = Number(u.cachedContentTokenCount) || 0;
  const candidates = Number(u.candidatesTokenCount) || 0;
  const thoughts = Number(u.thoughtsTokenCount) || 0;
  const totalPromptTokens = Math.max(prompt, cached);
  if (totalPromptTokens <= 0 && candidates <= 0 && thoughts <= 0) return null;
  const uncachedInput = Math.max(0, totalPromptTokens - cached);
  const hitPercent = totalPromptTokens > 0 ? Math.round((cached / totalPromptTokens) * 1000) / 10 : null;
  return {
    totalPromptTokens,
    inputTokens: uncachedInput,
    cacheReadTokens: cached,
    outputTokens: candidates + thoughts,
    hitPercent
  };
}

export function extractV1UsageFromPayload(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        for (let i = parsed.length - 1; i >= 0; i--) {
          const hit = extractUsageObject(parsed[i]);
          if (hit) return hit;
        }
      } else {
        const hit = extractUsageObject(parsed);
        if (hit) return hit;
      }
    } catch { /* Fall through to line scan for multi-frame SSE text. */ }
  }
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const hit = extractUsageObject(JSON.parse(payload));
      if (hit) return hit;
    } catch {}
  }
  return null;
}

export function computeRelayCadenceMs(windowMs = CACHE_WINDOW_MS) {
  const w = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : CACHE_WINDOW_MS;
  if (w === CACHE_WINDOW_MS) return KEEPALIVE_INTERVAL_MS;
  return Math.max(60_000, w - Math.min(180_000, Math.max(45_000, Math.round(w * 0.12))));
}

function validateRelayUpstream(rawUpstream, { allowHttpLoopback = false, selfPort = 0 } = {}) {
  const target = new URL(String(rawUpstream || DEFAULT_CLOUD_CODE_UPSTREAM).trim());
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (target.protocol === 'https:') {
    if (!host || isLoopback || host === '0.0.0.0' || host.endsWith('.metadata.google.internal') || host === '169.254.169.254') {
      throw new Error('Invalid CloudCode upstream host');
    }
  } else if (target.protocol === 'http:' && allowHttpLoopback && isLoopback) {
    if (selfPort > 0 && Number(target.port || 80) === selfPort) {
      throw new Error('Upstream cannot point to relay itself');
    }
  } else {
    throw new Error('CloudCode upstream must use https://');
  }
  return `${target.origin}${target.pathname.replace(/\/+$/, '')}`;
}

function resolveOutboundProxy(settings = {}, env = process.env, selfPort = 0) {
  const cfgUrl = settings?.proxyEnabled && typeof settings.proxyUrl === 'string' ? settings.proxyUrl.trim() : '';
  const envUrl = env?.AGY_UPSTREAM_HTTPS_PROXY || env?.HTTPS_PROXY || env?.https_proxy || env?.ALL_PROXY || env?.all_proxy || env?.HTTP_PROXY || env?.http_proxy || '';
  const raw = cfgUrl || (typeof envUrl === 'string' ? envUrl.trim() : '');
  if (!raw) return null;
  try {
    const parsed = parseProxyUrl(raw);
    const pHost = parsed.url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const pPort = Number(parsed.url.port) || (parsed.url.protocol === 'https:' ? 443 : (parsed.socks ? 1080 : 80));
    if ((pHost === '127.0.0.1' || pHost === 'localhost' || pHost === '::1') && selfPort > 0 && pPort === selfPort) {
      return null;
    }
    const bypass = normalizeProxyBypass(cfgUrl ? settings?.proxyBypass : (env?.NO_PROXY || env?.no_proxy || DEFAULT_PROXY_BYPASS)) || DEFAULT_PROXY_BYPASS;
    return { raw, parsed, bypass };
  } catch {
    return null;
  }
}

async function openUpstreamRequest(targetUrl, { method = 'POST', headers = {}, proxySpec = null, timeoutMs = 60_000, signal = null } = {}) {
  const target = new URL(targetUrl);
  const isHttps = target.protocol === 'https:';
  const targetPort = Number(target.port) || (isHttps ? 443 : 80);
  const targetHost = target.hostname.replace(/^\[|\]$/g, '');
  const useProxy = Boolean(proxySpec && !shouldBypassProxy(target, proxySpec.bypass));

  if (!useProxy) {
    const client = isHttps ? https : http;
    return client.request({
      protocol: target.protocol,
      hostname: targetHost,
      port: targetPort,
      method,
      path: `${target.pathname}${target.search}`,
      headers: { ...headers, host: target.host },
      timeout: timeoutMs,
      ...(signal ? { signal } : {})
    });
  }

  const { parsed } = proxySpec;
  if (parsed.socks || isHttps) {
    const rawSocket = await openProxyTunnel(parsed, { targetHost, targetPort, timeoutMs: Math.min(timeoutMs, 15_000), signal });
    const streamSocket = isHttps ? tls.connect({ socket: rawSocket, servername: targetHost }) : rawSocket;
    const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: false });
    agent.createConnection = () => streamSocket;
    const client = isHttps ? https : http;
    return client.request({
      protocol: target.protocol,
      hostname: targetHost,
      port: targetPort,
      method,
      path: `${target.pathname}${target.search}`,
      headers: { ...headers, host: target.host },
      agent,
      timeout: timeoutMs,
      ...(signal ? { signal } : {})
    });
  }

  const proxyClient = parsed.url.protocol === 'https:' ? https : http;
  const proxyHost = parsed.url.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = Number(parsed.url.port) || (parsed.url.protocol === 'https:' ? 443 : 80);
  const proxyHeaders = { ...headers, host: target.host };
  if (parsed.authentication) proxyHeaders['Proxy-Authorization'] = parsed.authentication;
  return proxyClient.request({
    hostname: proxyHost,
    port: proxyPort,
    method,
    path: target.href,
    headers: proxyHeaders,
    agent: false,
    timeout: timeoutMs,
    ...(signal ? { signal } : {})
  });
}

function cleanForwardHeaders(inHeaders = {}) {
  const out = {};
  for (const [k, v] of Object.entries(inHeaders)) {
    if (v === undefined) continue;
    const lk = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lk) || lk === 'host' || lk === 'x-agy-relay-token') continue;
    out[k] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

function appendTailBuffer(prevBuf, chunk, maxBytes = MAX_TAIL_USAGE_BYTES) {
  const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  if (next.length >= maxBytes) return next.subarray(next.length - maxBytes);
  if (!prevBuf || prevBuf.length === 0) return next;
  if (prevBuf.length + next.length <= maxBytes) return Buffer.concat([prevBuf, next]);
  const keepPrev = maxBytes - next.length;
  return Buffer.concat([prevBuf.subarray(prevBuf.length - keepPrev), next]);
}

export function relayStateFilePath(dataDir) {
  return dataDir ? join(resolve(dataDir), RELAY_STATE_FILE) : '';
}

export function readRelayRecord(dataDir, { isAlive = isProcessAlive } = {}) {
  const file = relayStateFilePath(dataDir);
  const rec = readJsonSafe(file, null);
  if (!rec || typeof rec !== 'object') return null;
  const port = Number(rec.port);
  const pid = Number(rec.pid);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof rec.token !== 'string' || !rec.token) return null;
  const alive = isAlive(pid);
  return {
    pid,
    port,
    origin: `http://127.0.0.1:${port}`,
    token: rec.token,
    upstream: typeof rec.upstream === 'string' ? rec.upstream : DEFAULT_CLOUD_CODE_UPSTREAM,
    startedAt: Number(rec.startedAt) || 0,
    alive
  };
}

export function inspectKeepAliveRelayRuntime({ settings = {}, dataDir = '', env = process.env, isAlive = isProcessAlive } = {}) {
  const rec = dataDir ? readRelayRecord(dataDir, { isAlive }) : null;
  const rawCloudUrl = typeof env?.CLOUD_CODE_URL === 'string' ? env.CLOUD_CODE_URL.trim().replace(/\/+$/, '') : '';
  const managedUrl = typeof env?.AGY_KEEPALIVE_RELAY_URL === 'string' ? env.AGY_KEEPALIVE_RELAY_URL.trim().replace(/\/+$/, '') : '';
  const daemonAlive = Boolean(rec?.alive);
  const relayOrigin = rec?.origin || managedUrl || '';
  const routed = Boolean(
    rawCloudUrl
    && ((rec?.origin && rawCloudUrl === rec.origin) || (managedUrl && rawCloudUrl === managedUrl))
  );
  const enabled = Boolean(settings?.enabled !== false && settings?.cacheKeepAlive === true);
  return {
    enabled,
    routed: Boolean(routed && daemonAlive),
    configuredInEnv: routed,
    daemonAlive,
    daemonPort: rec?.port || null,
    relayOrigin,
    needsRelaunch: Boolean(enabled && !routed)
  };
}

export async function startKeepAliveRelayServer({
  port = 'preferred',
  host = '127.0.0.1',
  upstream = DEFAULT_CLOUD_CODE_UPSTREAM,
  dataDir = '',
  env = process.env,
  initialSettings = null,
  allowHttpUpstreamForTest = false,
  clock = Date.now,
  schedule = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  cancelSchedule = id => clearTimeout(id)
} = {}) {
  const token = randomBytes(24).toString('hex');
  let runtimeSettings = initialSettings || (dataDir ? readJsonSafe(join(dataDir, 'settings.json'), {}) : {}) || {};
  let modelTtls = {};
  let quotaByPool = {};
  let defaultQuotaInfo = null;
  let forwardedRequests = 0;
  let latestAuth = { header: '', atMs: 0 };
  const sessions = new Map();

  const readJsonBody = req => new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 1024 * 1024) {
        rejectBody(new Error('Control payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks, size).toString('utf8').trim();
        resolveBody(raw ? JSON.parse(raw) : {});
      } catch (e) {
        rejectBody(e);
      }
    });
    req.on('error', rejectBody);
  });

  function resolveWindowMsForModel(model = '') {
    const key = normalizeCacheModelKey(model);
    const entry = key ? modelTtls[key] : null;
    if (entry && Number.isFinite(entry.windowMs) && entry.windowMs > 0) return entry.windowMs;
    if (Number.isFinite(entry) && entry > 0) return entry;
    return CACHE_WINDOW_MS;
  }

  function resolveQuotaForModel(model = '') {
    const raw = String(model || '');
    if (/claude|gpt/i.test(raw) && quotaByPool.claude) return quotaByPool.claude;
    if (/argon/i.test(raw) && quotaByPool.argon) return quotaByPool.argon;
    if (/gemini|orchestrator/i.test(raw) && quotaByPool.gemini) return quotaByPool.gemini;
    return defaultQuotaInfo;
  }

  function disarmSession(convId, tripReason = '') {
    const entry = sessions.get(convId);
    if (!entry) return;
    if (entry.timerId !== undefined) {
      cancelSchedule(entry.timerId);
      entry.timerId = undefined;
    }
    if (entry.pingAbort) {
      try { entry.pingAbort.abort(); } catch {}
      entry.pingAbort = null;
    }
    entry.pingInFlight = false;
    if (tripReason) {
      entry.tripReason = tripReason;
      entry.armed = false;
    } else {
      sessions.delete(convId);
    }
  }

  function scheduleNextPing(entry, delayMs = entry.cadenceMs) {
    if (entry.timerId !== undefined) cancelSchedule(entry.timerId);
    entry.timerId = schedule(() => fireSilentPing(entry), Math.max(50, delayMs));
  }

  async function fireSilentPing(entry) {
    if (sessions.get(entry.convId) !== entry || !entry.armed) return;
    entry.timerId = undefined;

    if (runtimeSettings?.enabled === false || runtimeSettings?.cacheKeepAlive !== true) {
      disarmSession(entry.convId, '');
      return;
    }
    if (entry.pausedForTurn) return;
    if (entry.realInFlight > 0 || entry.pingInFlight) {
      scheduleNextPing(entry, BUSY_RETRY_MS);
      return;
    }
    const maxPings = Number.isInteger(Number(runtimeSettings?.cacheKeepAliveMaxPings)) && Number(runtimeSettings.cacheKeepAliveMaxPings) >= 1
      ? Number(runtimeSettings.cacheKeepAliveMaxPings)
      : KEEPALIVE_MAX_PINGS;
    if (entry.pingCount >= maxPings) {
      entry.armed = false;
      return;
    }
    const quotaInfo = resolveQuotaForModel(entry.model);
    if (isLowQuotaForKeepAlive(quotaInfo)) {
      disarmSession(entry.convId, 'low_quota');
      return;
    }
    const now = clock();
    if (now - entry.lastTouchAtMs >= entry.windowMs + 30_000) {
      disarmSession(entry.convId, 'expired_sleep');
      return;
    }

    let pingBody;
    try {
      pingBody = buildV1KeepAlivePingBody(entry.rawBody, { convId: entry.convId });
    } catch {
      disarmSession(entry.convId, 'error');
      return;
    }

    const headers = { ...entry.headers };
    if (latestAuth.header && latestAuth.atMs >= entry.armedAtMs) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'authorization') delete headers[k];
      }
      headers.authorization = latestAuth.header;
    }
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === 'content-length') delete headers[k];
    }
    const bodyBuf = Buffer.from(pingBody, 'utf8');
    headers['content-length'] = String(bodyBuf.length);

    const abortCtrl = new AbortController();
    entry.pingInFlight = true;
    entry.pingAbort = abortCtrl;
    entry.lastPingAtMs = now;

    try {
      const proxySpec = resolveOutboundProxy(runtimeSettings, env, boundPort);
      const targetUrl = `${validatedUpstream}${entry.requestPath}`;
      const upReq = await openUpstreamRequest(targetUrl, {
        method: 'POST',
        headers,
        proxySpec,
        timeoutMs: PING_TIMEOUT_MS,
        signal: abortCtrl.signal
      });

      const resp = await new Promise((resolveResp, rejectResp) => {
        let settled = false;
        const done = (fn, val) => { if (settled) return; settled = true; fn(val); };
        upReq.on('response', res => {
          const status = res.statusCode || 0;
          const chunks = [];
          let total = 0;
          res.on('data', chunk => {
            const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += b.length;
            if (total <= MAX_PING_RESPONSE_BYTES) chunks.push(b);
            else {
              try { res.destroy(); } catch {}
              done(resolveResp, { status, body: Buffer.concat(chunks).toString('utf8') });
            }
          });
          res.on('end', () => done(resolveResp, { status, body: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', err => done(rejectResp, err));
        });
        upReq.on('timeout', () => {
          const err = new Error('Keepalive ping timeout');
          upReq.destroy(err);
          done(rejectResp, err);
        });
        upReq.on('error', err => done(rejectResp, err));
        upReq.end(bodyBuf);
      });

      if (sessions.get(entry.convId) !== entry || !entry.armed) return;

      if (resp.status === 429 || resp.status === 401 || resp.status === 403 || resp.status === 400) {
        disarmSession(entry.convId, 'error');
        return;
      }
      if (resp.status < 200 || resp.status >= 300) {
        entry.failStreak = (entry.failStreak || 0) + 1;
        if (entry.failStreak >= 2) disarmSession(entry.convId, 'error');
        else scheduleNextPing(entry, BUSY_RETRY_MS);
        return;
      }

      const usage = extractV1UsageFromPayload(resp.body);
      const check = verifyKeepAlivePingResult({
        pingRequest: usage
          ? { inputTokens: usage.inputTokens, cacheReadTokens: usage.cacheReadTokens, error: '' }
          : { inputTokens: 0, cacheReadTokens: 0, error: '' },
        quotaInfo: resolveQuotaForModel(entry.model)
      });

      if (!check.ok || !usage || usage.cacheReadTokens <= 0) {
        disarmSession(entry.convId, check.tripReason || 'low_hit');
        return;
      }

      entry.failStreak = 0;
      entry.pingCount += 1;
      entry.lastTouchAtMs = clock();
      entry.lastHitPercent = check.hitPercent ?? usage.hitPercent;
      if (entry.pingCount < maxPings && !entry.pausedForTurn) {
        scheduleNextPing(entry, entry.cadenceMs);
      } else {
        entry.armed = false;
      }
    } catch {
      if (sessions.get(entry.convId) === entry && entry.armed && !abortCtrl.signal.aborted) {
        entry.failStreak = (entry.failStreak || 0) + 1;
        if (entry.failStreak >= 2) disarmSession(entry.convId, 'error');
        else scheduleNextPing(entry, BUSY_RETRY_MS);
      }
    } finally {
      entry.pingInFlight = false;
      if (entry.pingAbort === abortCtrl) entry.pingAbort = null;
    }
  }

  function armSessionFromCompletedTurn({ convId, model, project, requestPath, headers, rawBody, usage }) {
    const now = clock();
    const minTokens = Number(runtimeSettings?.cacheKeepAliveMinTokens) > 0
      ? Number(runtimeSettings.cacheKeepAliveMinTokens)
      : KEEPALIVE_MIN_CONTEXT_TOKENS;
    const totalTokens = Number(usage?.totalPromptTokens) || 0;
    const windowMs = resolveWindowMsForModel(model);
    const cadenceMs = computeRelayCadenceMs(windowMs);
    const authScope = String(project || 'default');
    const prev = sessions.get(convId);
    if (prev?.timerId !== undefined) cancelSchedule(prev.timerId);
    if (prev?.pingAbort) {
      try { prev.pingAbort.abort(); } catch {}
    }

    const shouldArm = Boolean(
      runtimeSettings?.enabled !== false
      && runtimeSettings?.cacheKeepAlive === true
      && totalTokens >= minTokens
      && windowMs > 0
    );

    if (!sessions.has(convId) && shouldArm) {
      const armedEntries = [...sessions.values()].filter(e => e.armed);
      if (armedEntries.length >= MAX_ARMED_SESSIONS) {
        armedEntries.sort((a, b) => a.lastTouchAtMs - b.lastTouchAtMs);
        disarmSession(armedEntries[0].convId, '');
      }
    }

    const entry = {
      convId,
      model: model || '',
      authScope,
      requestPath,
      headers,
      rawBody: shouldArm ? rawBody : null,
      windowMs,
      cadenceMs,
      totalPromptTokens: totalTokens,
      armedAtMs: now,
      lastRealAtMs: now,
      lastTouchAtMs: now,
      lastPingAtMs: 0,
      lastHitPercent: usage?.hitPercent ?? null,
      pingCount: 0,
      failStreak: 0,
      pausedForTurn: false,
      tripReason: '',
      armed: shouldArm,
      pingInFlight: false,
      pingAbort: null,
      realInFlight: 0,
      timerId: undefined
    };
    sessions.set(convId, entry);
    if (shouldArm) {
      scheduleNextPing(entry, cadenceMs);
    }
  }

  function serializeSessionState(entry) {
    const maxPings = Number.isInteger(Number(runtimeSettings?.cacheKeepAliveMaxPings)) && Number(runtimeSettings.cacheKeepAliveMaxPings) >= 1
      ? Number(runtimeSettings.cacheKeepAliveMaxPings)
      : KEEPALIVE_MAX_PINGS;
    return {
      conversationId: entry.convId,
      model: entry.model,
      armed: Boolean(entry.armed),
      windowMs: entry.windowMs,
      cadenceMs: entry.cadenceMs,
      pingCount: entry.pingCount,
      maxPings,
      totalPromptTokens: entry.totalPromptTokens,
      armedAtMs: entry.armedAtMs,
      lastRealAtMs: entry.lastRealAtMs,
      lastTouchAtMs: entry.lastTouchAtMs,
      lastPingAtMs: entry.lastPingAtMs || null,
      lastHitPercent: entry.lastHitPercent,
      pausedForTurn: Boolean(entry.pausedForTurn),
      tripReason: entry.tripReason || '',
      inFlight: Boolean(entry.pingInFlight),
      realInFlight: entry.realInFlight || 0
    };
  }

  let boundPort = 0;
  let validatedUpstream = '';

  const server = http.createServer(async (req, res) => {
    const reqUrl = req.url || '/';

    // Local control plane
    if (reqUrl === '/__agy_keepalive/health' && req.method === 'GET') {
      const armedCount = [...sessions.values()].filter(s => s.armed).length;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, id: 'agy-keepalive-relay', pid: process.pid, port: boundPort, upstream: validatedUpstream, armedCount }));
      return;
    }

    if (reqUrl.startsWith('/__agy_keepalive/')) {
      if (!safeTokenMatch(req.headers['x-agy-relay-token'], token)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden' }));
        return;
      }
      if (reqUrl === '/__agy_keepalive/status' && req.method === 'GET') {
        const outSessions = {};
        for (const [cid, entry] of sessions.entries()) {
          outSessions[cid] = serializeSessionState(entry);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pid: process.pid, port: boundPort, upstream: validatedUpstream, forwardedRequests, sessions: outSessions }));
        return;
      }
      if (reqUrl === '/__agy_keepalive/sync' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          if (body.settings && typeof body.settings === 'object') {
            runtimeSettings = { ...runtimeSettings, ...body.settings };
            if (runtimeSettings.enabled === false || runtimeSettings.cacheKeepAlive !== true) {
              for (const cid of [...sessions.keys()]) disarmSession(cid, '');
            }
          }
          if (body.modelTtls && typeof body.modelTtls === 'object') {
            modelTtls = body.modelTtls;
          }
          if (body.quotaByPool && typeof body.quotaByPool === 'object') {
            quotaByPool = body.quotaByPool;
          }
          if (body.quotaInfo !== undefined) {
            defaultQuotaInfo = body.quotaInfo;
          }
          const outSessions = {};
          for (const [cid, entry] of sessions.entries()) {
            outSessions[cid] = serializeSessionState(entry);
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, sessions: outSessions }));
        } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
        }
        return;
      }
      if (reqUrl === '/__agy_keepalive/session-action' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const cid = String(body.conversationId || '').trim();
          const action = String(body.action || '').trim();
          const entry = cid ? sessions.get(cid) : null;
          if (entry) {
            if (action === 'pause') {
              entry.pausedForTurn = true;
              if (entry.timerId !== undefined) { cancelSchedule(entry.timerId); entry.timerId = undefined; }
            } else if (action === 'resume') {
              entry.pausedForTurn = false;
              entry.tripReason = '';
              if (entry.rawBody && entry.pingCount < (Number(runtimeSettings?.cacheKeepAliveMaxPings) || KEEPALIVE_MAX_PINGS)) {
                entry.armed = true;
                const elapsed = Math.max(0, clock() - entry.lastTouchAtMs);
                scheduleNextPing(entry, Math.max(1000, entry.cadenceMs - elapsed));
              }
            } else if (action === 'reset') {
              entry.tripReason = '';
              entry.pausedForTurn = false;
              if (entry.rawBody) {
                entry.armed = true;
                const elapsed = Math.max(0, clock() - entry.lastTouchAtMs);
                scheduleNextPing(entry, Math.max(1000, entry.cadenceMs - elapsed));
              }
            } else if (action === 'disarm') {
              disarmSession(cid, '');
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, session: entry && sessions.has(cid) ? serializeSessionState(entry) : null }));
        } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
        }
        return;
      }
      if (reqUrl === '/__agy_keepalive/stop' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        void close();
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      return;
    }

    // Transparent CloudCode / v1internal streaming forwarder
    forwardedRequests += 1;
    const isModelPost = req.method === 'POST' && V1_MODEL_PATH_RE.test(reqUrl);
    const outHeaders = cleanForwardHeaders(req.headers);
    const inAuth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const targetUrl = `${validatedUpstream}${reqUrl.startsWith('/') ? reqUrl : `/${reqUrl}`}`;
    const proxySpec = resolveOutboundProxy(runtimeSettings, env, boundPort);

    let captureChunks = isModelPost ? [] : null;
    let captureSize = 0;
    let captureOverflow = false;
    let trackedConvId = '';
    let upReq = null;

    try {
      upReq = await openUpstreamRequest(targetUrl, {
        method: req.method || 'GET',
        headers: outHeaders,
        proxySpec,
        timeoutMs: 300_000
      });
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 502, message: `Relay upstream connection failed: ${err?.message || err}` } }));
      }
      return;
    }

    const abortUpstream = () => {
      if (upReq && !upReq.destroyed) {
        try { upReq.destroy(); } catch {}
      }
    };
    res.on('close', () => {
      if (!res.writableEnded) abortUpstream();
    });

    upReq.on('error', err => {
      if (trackedConvId) {
        const st = sessions.get(trackedConvId);
        if (st && st.realInFlight > 0) st.realInFlight -= 1;
      }
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 502, message: `Relay upstream error: ${err?.message || err}` } }));
      } else if (!res.writableEnded) {
        try { res.destroy(err); } catch {}
      }
    });

    upReq.on('response', upRes => {
      const status = upRes.statusCode || 502;
      const respHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers)) {
        if (v === undefined || HOP_BY_HOP_HEADERS.has(k.toLowerCase())) continue;
        respHeaders[k] = v;
      }
      res.writeHead(status, respHeaders);

      let tailBuf = isModelPost && status === 200 ? Buffer.alloc(0) : null;
      upRes.on('data', chunk => {
        if (tailBuf !== null) {
          tailBuf = appendTailBuffer(tailBuf, chunk, MAX_TAIL_USAGE_BYTES);
        }
        if (!res.writableEnded) res.write(chunk);
      });

      upRes.on('end', () => {
        if (!res.writableEnded) res.end();
        if (inAuth && status >= 200 && status < 300) {
          latestAuth = { header: inAuth, atMs: clock() };
        }
        if (trackedConvId) {
          const st = sessions.get(trackedConvId);
          if (st && st.realInFlight > 0) st.realInFlight -= 1;
        }
        if (isModelPost && status === 200 && captureChunks && !captureOverflow && tailBuf) {
          try {
            const fullReqBuf = Buffer.concat(captureChunks, captureSize);
            const parsedReq = JSON.parse(fullReqBuf.toString('utf8'));
            const cid = extractV1ConversationId(parsedReq);
            const scope = String(parsedReq?.project || 'default');
            if (cid) {
              const usage = extractV1UsageFromPayload(tailBuf.toString('utf8'));
              if (usage && usage.totalPromptTokens > 0) {
                armSessionFromCompletedTurn({
                  convId: cid,
                  model: typeof parsedReq.model === 'string' ? parsedReq.model : '',
                  project: scope,
                  requestPath: reqUrl,
                  headers: outHeaders,
                  rawBody: fullReqBuf.toString('utf8'),
                  usage
                });
              }
            }
          } catch { /* Non-JSON or unrecognized body: pure passthrough. */ }
        }
        captureChunks = null;
      });

      upRes.on('error', err => {
        if (trackedConvId) {
          const st = sessions.get(trackedConvId);
          if (st && st.realInFlight > 0) st.realInFlight -= 1;
        }
        if (!res.writableEnded) {
          try { res.destroy(err); } catch {}
        }
      });
    });

    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (captureChunks && !captureOverflow) {
        captureSize += buf.length;
        if (captureSize <= MAX_CAPTURE_BODY_BYTES) {
          captureChunks.push(buf);
        } else {
          captureOverflow = true;
          captureChunks = null;
        }
      }
      upReq.write(buf);
    });

    req.on('end', () => {
      if (captureChunks && !captureOverflow && captureSize > 0) {
        try {
          const parsedReq = JSON.parse(Buffer.concat(captureChunks, captureSize).toString('utf8'));
          const cid = extractV1ConversationId(parsedReq);
          if (cid) {
            trackedConvId = cid;
            const existing = sessions.get(cid);
            if (existing) {
              existing.realInFlight = (existing.realInFlight || 0) + 1;
              if (existing.timerId !== undefined) {
                cancelSchedule(existing.timerId);
                existing.timerId = undefined;
              }
              if (existing.pingAbort) {
                try { existing.pingAbort.abort(); } catch {}
              }
            }
          }
        } catch {}
      }
      upReq.end();
    });

    req.on('error', () => abortUpstream());
  });

  const listenOn = targetPort => new Promise((resolveListen, rejectListen) => {
    const onError = err => {
      server.removeListener('listening', onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolveListen(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(targetPort, host);
  });

  if (port === 'preferred') {
    const savedPort = Number(readRelayRecord(dataDir)?.port);
    const firstTry = Number.isInteger(savedPort) && savedPort > 0 ? savedPort : DEFAULT_RELAY_PORT;
    try {
      boundPort = await listenOn(firstTry);
    } catch {
      boundPort = await listenOn(0);
    }
  } else {
    boundPort = await listenOn(Number(port) || 0);
  }

  try {
    validatedUpstream = validateRelayUpstream(upstream, { allowHttpLoopback: allowHttpUpstreamForTest, selfPort: boundPort });
  } catch (err) {
    await new Promise(r => server.close(r));
    throw err;
  }

  const stateFile = relayStateFilePath(dataDir);
  if (stateFile) {
    writeJsonAtomic600(stateFile, {
      id: 'agy-keepalive-relay',
      pid: process.pid,
      port: boundPort,
      origin: `http://127.0.0.1:${boundPort}`,
      token,
      upstream: validatedUpstream,
      startedAt: clock()
    });
  }

  let closed = false;
  async function close({ preserveRecord = false } = {}) {
    if (closed) return;
    closed = true;
    for (const cid of [...sessions.keys()]) disarmSession(cid, '');
    sessions.clear();
    if (stateFile && !preserveRecord) {
      const cur = readJsonSafe(stateFile, null);
      if (cur?.pid === process.pid) {
        try { unlinkSync(stateFile); } catch {}
      }
    }
    await new Promise(r => server.close(() => r()));
  }

  return {
    port: boundPort,
    origin: `http://127.0.0.1:${boundPort}`,
    token,
    upstream: validatedUpstream,
    close
  };
}

export function relayHttpRequest({ port, path, method = 'GET', token = '', body = null, timeoutMs = 2500 } = {}) {
  return new Promise((resolveReq, rejectReq) => {
    let settled = false;
    const finish = (fn, val) => { if (settled) return; settled = true; fn(val); };
    const payload = body != null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {
      ...(token ? { 'x-agy-relay-token': token } : {}),
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {})
    };
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers, agent: false, timeout: timeoutMs }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const status = res.statusCode || 0;
        finish(resolveReq, {
          ok: status >= 200 && status < 300,
          status,
          text,
          json: () => JSON.parse(text || '{}')
        });
      });
      res.on('error', err => finish(rejectReq, err));
    });
    req.on('timeout', () => {
      const err = new Error('Relay control request timed out');
      req.destroy(err);
      finish(rejectReq, err);
    });
    req.on('error', err => finish(rejectReq, err));
    if (payload) req.write(payload);
    req.end();
  });
}

export async function ensureKeepAliveRelayDaemon({
  dataDir,
  upstream = DEFAULT_CLOUD_CODE_UPSTREAM,
  env = process.env,
  execPath = process.execPath,
  spawnProcess = spawn,
  timeoutMs = 4000
} = {}) {
  if (!dataDir) throw new Error('Missing dataDir for keepalive relay');
  const existing = readRelayRecord(dataDir);
  if (existing?.alive) {
    try {
      const health = await relayHttpRequest({ port: existing.port, path: '/__agy_keepalive/health', timeoutMs: 900 });
      if (health.ok && health.json()?.id === 'agy-keepalive-relay') {
        return existing;
      }
    } catch {}
  }

  const daemonEnv = { ...env };
  const rawCloud = typeof env?.CLOUD_CODE_URL === 'string' ? env.CLOUD_CODE_URL.trim() : '';
  const rawManaged = typeof env?.AGY_KEEPALIVE_RELAY_URL === 'string' ? env.AGY_KEEPALIVE_RELAY_URL.trim() : '';
  let resolvedUpstream = upstream;
  if (rawCloud && rawCloud !== rawManaged && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(rawCloud)) {
    resolvedUpstream = rawCloud;
  }
  delete daemonEnv.CLOUD_CODE_URL;
  delete daemonEnv.AGY_KEEPALIVE_RELAY_URL;
  if (!/^node(?:\.exe)?$/i.test(basename(execPath))) {
    daemonEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  const selfScript = fileURLToPath(import.meta.url);
  const child = spawnProcess(execPath, [selfScript, '--daemon', '--data-dir', resolve(dataDir), '--upstream', resolvedUpstream], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: daemonEnv
  });
  child.unref?.();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rec = readRelayRecord(dataDir);
    if (rec?.alive) {
      try {
        const health = await relayHttpRequest({ port: rec.port, path: '/__agy_keepalive/health', timeoutMs: 600 });
        if (health.ok && health.json()?.id === 'agy-keepalive-relay') return rec;
      } catch {}
    }
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('后台无痕保活通道启动超时');
}

export async function stopKeepAliveRelayDaemon(dataDir, { preserveRecord = false } = {}) {
  const rec = readRelayRecord(dataDir);
  if (!rec) return false;
  if (rec.alive) {
    try {
      await relayHttpRequest({ port: rec.port, path: '/__agy_keepalive/stop', method: 'POST', token: rec.token, timeoutMs: 1500 });
      const deadline = Date.now() + 1500;
      while (isProcessAlive(rec.pid) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 60));
      }
    } catch {
      try { process.kill(rec.pid, 'SIGTERM'); } catch {}
    }
  }
  if (!preserveRecord) {
    const file = relayStateFilePath(dataDir);
    if (file) {
      try { unlinkSync(file); } catch {}
    }
  }
  return true;
}

function isMainModule() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  if (!process.argv[1]) return false;
  return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
}

if (isMainModule() && process.argv.includes('--daemon')) {
  const args = process.argv.slice(2);
  let dataDir = '';
  let upstream = DEFAULT_CLOUD_CODE_UPSTREAM;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) dataDir = args[++i];
    else if (args[i] === '--upstream' && args[i + 1]) upstream = args[++i];
  }
  startKeepAliveRelayServer({ port: 'preferred', dataDir, upstream }).then(srv => {
    const onStop = () => {
      void srv.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', onStop);
    process.on('SIGTERM', onStop);
  }).catch(() => {
    process.exit(1);
  });
}
