import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildV1KeepAlivePingBody,
  ensureKeepAliveRelayDaemon,
  extractV1ConversationId,
  extractV1UsageFromPayload,
  inspectKeepAliveRelayRuntime,
  relayHttpRequest,
  startKeepAliveRelayServer,
  stopKeepAliveRelayDaemon
} from '../lib/keepalive-relay.mjs';
import { stopRuntimes } from '../lib/runtime-control.mjs';

const CONV_A = '3f9c1a6e-4b2d-4e8a-9c1f-2d5e8b7a6c4d';
const CONV_B = '8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

function makeV1Body({ convId = CONV_A, requestType = 'agent', model = 'gemini-4-neon-xhigh', thinkingConfig = null, maxOutputTokens = 8192, marker = 'alpha' } = {}) {
  return {
    project: 'aicode-consumers',
    requestId: `agent/${convId}/turn-1`,
    model,
    userAgent: 'antigravity',
    requestType,
    request: {
      systemInstruction: {
        parts: [{ text: `<user_information>\nConversation ID: ${convId}\n</user_information>` }]
      },
      tools: [{ functionDeclarations: [{ name: 'read_file' }] }],
      contents: [
        { role: 'user', parts: [{ text: `Prompt ${marker}` }] }
      ],
      generationConfig: {
        maxOutputTokens,
        ...(thinkingConfig ? { thinkingConfig } : {})
      },
      sessionId: -3750763034362895579
    }
  };
}

function makeSseResponse(text, { promptTokenCount = 200_000, cachedContentTokenCount = 190_000, candidatesTokenCount = 12 } = {}) {
  const frame1 = {
    response: {
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] } }]
    },
    traceId: 't-1',
    metadata: {}
  };
  const frame2 = {
    response: {
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '' }] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount,
        cachedContentTokenCount,
        candidatesTokenCount,
        totalTokenCount: promptTokenCount + candidatesTokenCount
      }
    },
    traceId: 't-1',
    metadata: {}
  };
  return `data: ${JSON.stringify(frame1)}\n\ndata: ${JSON.stringify(frame2)}\n\n`;
}

test('v1internal helpers extract conversation ID, preserve byte-identical prompt prefix on ping body, and parse inclusive Google usage', () => {
  const agentReq = makeV1Body({ convId: CONV_A });
  assert.equal(extractV1ConversationId(agentReq), CONV_A);
  assert.equal(extractV1ConversationId(makeV1Body({ convId: CONV_A, requestType: 'checkpoint' })), '');
  assert.equal(extractV1ConversationId({ contents: [] }), '');

  // Standard non-thinking request -> maxOutputTokens = 1, prefix untouched
  const rawStandard = JSON.stringify(agentReq);
  const pingStandard = JSON.parse(buildV1KeepAlivePingBody(rawStandard, { convId: CONV_A }));
  assert.equal(pingStandard.request.generationConfig.maxOutputTokens, 1);
  assert.notEqual(pingStandard.requestId, agentReq.requestId);
  assert.deepEqual(pingStandard.request.contents, agentReq.request.contents);
  assert.deepEqual(pingStandard.request.systemInstruction, agentReq.request.systemInstruction);
  assert.deepEqual(pingStandard.request.tools, agentReq.request.tools);

  // Numeric thinkingBudget -> maxOutputTokens = thinkingBudget + 8 (avoids Vertex/Claude 400)
  const rawBudget = JSON.stringify(makeV1Body({ thinkingConfig: { includeThoughts: true, thinkingBudget: 1024 } }));
  const pingBudget = JSON.parse(buildV1KeepAlivePingBody(rawBudget, { convId: CONV_A }));
  assert.equal(pingBudget.request.generationConfig.maxOutputTokens, 1032);
  assert.deepEqual(pingBudget.request.generationConfig.thinkingConfig, { includeThoughts: true, thinkingBudget: 1024 });

  // Thinking level without numeric budget -> maxOutputTokens = 16
  const rawLevel = JSON.stringify(makeV1Body({ thinkingConfig: { thinkingLevel: 'HIGH' } }));
  const pingLevel = JSON.parse(buildV1KeepAlivePingBody(rawLevel, { convId: CONV_A }));
  assert.equal(pingLevel.request.generationConfig.maxOutputTokens, 16);

  // SSE usage extraction treats promptTokenCount as inclusive of cachedContentTokenCount
  const usage = extractV1UsageFromPayload(makeSseResponse('ok', { promptTokenCount: 200_000, cachedContentTokenCount: 190_000, candidatesTokenCount: 4 }));
  assert.deepEqual(usage, {
    totalPromptTokens: 200_000,
    inputTokens: 10_000,
    cacheReadTokens: 190_000,
    outputTokens: 4,
    hitPercent: 95
  });

  // Hygiene guard: keepalive-relay.mjs contains no middle-dot character (U+00B7)
  assert.equal(readFileSync(new URL('../lib/keepalive-relay.mjs', import.meta.url), 'utf8').includes('\u00B7'), false);
});

test('keepalive relay streams v1internal traffic transparently, refreshes OAuth token from control-plane calls, fires silent pings, and enforces fuses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-relay-test-'));
  const upstreamCalls = [];
  let nextPingCachedTokens = 195_000;
  let nextPingStatus = 200;

  const upstreamServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      try { parsed = JSON.parse(bodyText); } catch {}
      const isPing = Boolean(parsed?.requestId && String(parsed.requestId).includes('/keepalive-'));
      upstreamCalls.push({
        url: req.url,
        auth: req.headers.authorization || '',
        isPing,
        parsed,
        bodyText
      });
      if (req.url.includes(':retrieveUserQuotaSummary')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (isPing && nextPingStatus !== 200) {
        res.writeHead(nextPingStatus, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream rejected' }));
        return;
      }
      const cached = isPing ? nextPingCachedTokens : 190_000;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.end(makeSseResponse(isPing ? 'K' : 'Hello streamed world', {
        promptTokenCount: 200_000,
        cachedContentTokenCount: cached,
        candidatesTokenCount: isPing ? 1 : 10
      }));
    });
  });
  await new Promise(r => upstreamServer.listen(0, '127.0.0.1', r));
  const upstreamOrigin = `http://127.0.0.1:${upstreamServer.address().port}`;

  let fakeNow = 1_700_000_000_000;
  const scheduled = new Map();
  let nextTimerId = 1;
  const relay = await startKeepAliveRelayServer({
    port: 0,
    upstream: upstreamOrigin,
    dataDir: dir,
    allowHttpUpstreamForTest: true,
    initialSettings: {
      enabled: true,
      cacheKeepAlive: true,
      cacheKeepAliveMinTokens: 150_000,
      cacheKeepAliveMaxPings: 2
    },
    clock: () => fakeNow,
    schedule: (fn, delayMs) => {
      const id = nextTimerId++;
      scheduled.set(id, { fn, delayMs });
      return id;
    },
    cancelSchedule: id => {
      scheduled.delete(id);
    }
  });

  try {
    // Control endpoints reject missing/bad token
    const unauth = await relayHttpRequest({ port: relay.port, path: '/__agy_keepalive/status' });
    assert.equal(unauth.status, 403);

    // Sync learned 15m TTL for Gemini 4 Neon (cadence = 792_000ms)
    const syncRes = await relayHttpRequest({
      port: relay.port,
      path: '/__agy_keepalive/sync',
      method: 'POST',
      token: relay.token,
      body: {
        modelTtls: { 'gemini-4-neon': { windowMs: 900_000 } }
      }
    });
    assert.equal(syncRes.ok, true);

    // 1. Real user turn streams through verbatim and arms CONV_A with 15m cadence
    const origReq = makeV1Body({ convId: CONV_A, model: 'gemini-4-neon-xhigh', marker: 'turn1' });
    const chatResp = await fetch(`${relay.origin}/v1internal:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer oauth-old-token' },
      body: JSON.stringify(origReq)
    });
    assert.equal(chatResp.status, 200);
    const chatSse = await chatResp.text();
    assert.ok(chatSse.includes('Hello streamed world'));
    assert.equal(scheduled.size, 1);
    const firstTimer = [...scheduled.values()][0];
    assert.equal(firstTimer.delayMs, 792_000);

    // 2. Background quota check rotates OAuth Bearer token -> relay captures fresh token!
    const quotaResp = await fetch(`${relay.origin}/v1internal:retrieveUserQuotaSummary`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer oauth-fresh-token' },
      body: '{}'
    });
    assert.equal(quotaResp.status, 200);

    // 3. Fire silent ping #1 -> uses fresh OAuth token, maxOutputTokens=1, byte-identical contents
    fakeNow += 792_000;
    const [timerId1, timer1] = [...scheduled.entries()][0];
    scheduled.delete(timerId1);
    await timer1.fn();

    const pingCall = upstreamCalls.at(-1);
    assert.equal(pingCall.isPing, true);
    assert.equal(pingCall.auth, 'Bearer oauth-fresh-token');
    assert.equal(pingCall.parsed.request.generationConfig.maxOutputTokens, 1);
    assert.deepEqual(pingCall.parsed.request.contents, origReq.request.contents);

    const stAfterPing1 = (await relayHttpRequest({ port: relay.port, path: '/__agy_keepalive/status', token: relay.token })).json();
    assert.equal(stAfterPing1.sessions[CONV_A].pingCount, 1);
    assert.equal(stAfterPing1.sessions[CONV_A].lastHitPercent, 97.5);
    assert.equal(stAfterPing1.sessions[CONV_A].armed, true);
    assert.equal(JSON.stringify(stAfterPing1).includes('oauth-'), false, 'status never leaks auth tokens');

    // 4. Pause & resume via session-action
    await relayHttpRequest({
      port: relay.port,
      path: '/__agy_keepalive/session-action',
      method: 'POST',
      token: relay.token,
      body: { conversationId: CONV_A, action: 'pause' }
    });
    assert.equal(scheduled.size, 0);
    await relayHttpRequest({
      port: relay.port,
      path: '/__agy_keepalive/session-action',
      method: 'POST',
      token: relay.token,
      body: { conversationId: CONV_A, action: 'resume' }
    });
    assert.equal(scheduled.size, 1);

    // 5. Fire silent ping #2 (reaches maxPings = 2) -> disarms cleanly without tripReason
    fakeNow += 792_000;
    const [timerId2, timer2] = [...scheduled.entries()][0];
    scheduled.delete(timerId2);
    await timer2.fn();
    const stAfterMax = (await relayHttpRequest({ port: relay.port, path: '/__agy_keepalive/status', token: relay.token })).json();
    assert.equal(stAfterMax.sessions[CONV_A].pingCount, 2);
    assert.equal(stAfterMax.sessions[CONV_A].armed, false);
    assert.equal(stAfterMax.sessions[CONV_A].tripReason, '');
    assert.equal(scheduled.size, 0);

    // 6. Fuse check: low cache hit (<50%) on CONV_B disarms immediately with low_hit
    await fetch(`${relay.origin}/v1internal:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer oauth-fresh-token' },
      body: JSON.stringify(makeV1Body({ convId: CONV_B }))
    });
    nextPingCachedTokens = 20_000; // 10% hit < 50%
    fakeNow += 792_000;
    const [timerIdB, timerB] = [...scheduled.entries()][0];
    scheduled.delete(timerIdB);
    await timerB.fn();
    const stLowHit = (await relayHttpRequest({ port: relay.port, path: '/__agy_keepalive/status', token: relay.token })).json();
    assert.equal(stLowHit.sessions[CONV_B].armed, false);
    assert.equal(stLowHit.sessions[CONV_B].tripReason, 'low_hit');

    // 7. Fuse check: low quota (<15%) blocks ping without calling upstream
    nextPingCachedTokens = 195_000;
    await relayHttpRequest({
      port: relay.port,
      path: '/__agy_keepalive/session-action',
      method: 'POST',
      token: relay.token,
      body: { conversationId: CONV_B, action: 'reset' }
    });
    await relayHttpRequest({
      port: relay.port,
      path: '/__agy_keepalive/sync',
      method: 'POST',
      token: relay.token,
      body: { quotaByPool: { gemini: { fiveH: 0.11, weekly: 0.8 } } }
    });
    const callsBeforeLowQuota = upstreamCalls.length;
    const [timerIdQ, timerQ] = [...scheduled.entries()][0];
    scheduled.delete(timerIdQ);
    await timerQ.fn();
    assert.equal(upstreamCalls.length, callsBeforeLowQuota, 'low quota trips before sending upstream ping');
    const stLowQuota = (await relayHttpRequest({ port: relay.port, path: '/__agy_keepalive/status', token: relay.token })).json();
    assert.equal(stLowQuota.sessions[CONV_B].tripReason, 'low_quota');
  } finally {
    await relay.close();
    await new Promise(r => upstreamServer.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureKeepAliveRelayDaemon spawns detached loopback process and stopRuntimes cleans it up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-relay-daemon-'));
  try {
    const rec = await ensureKeepAliveRelayDaemon({ dataDir: dir });
    assert.ok(rec.port > 0);
    assert.equal(rec.alive, true);
    const statePath = join(dir, 'keepalive-relay.json');
    assert.equal(existsSync(statePath), true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(statePath).mode & 0o777, 0o600);
    }

    const unrouted = inspectKeepAliveRelayRuntime({
      settings: { enabled: true, cacheKeepAlive: true },
      dataDir: dir,
      env: {}
    });
    assert.equal(unrouted.daemonAlive, true);
    assert.equal(unrouted.routed, false);
    assert.equal(unrouted.needsRelaunch, true);

    const routed = inspectKeepAliveRelayRuntime({
      settings: { enabled: true, cacheKeepAlive: true },
      dataDir: dir,
      env: { CLOUD_CODE_URL: rec.origin, AGY_KEEPALIVE_RELAY_URL: rec.origin }
    });
    assert.equal(routed.routed, true);
    assert.equal(routed.needsRelaunch, false);

    await stopRuntimes(join(dir, 'runtime'), { purge: true });
    assert.equal(existsSync(statePath), false);
  } finally {
    await stopKeepAliveRelayDaemon(dir).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
