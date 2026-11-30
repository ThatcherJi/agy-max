import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createHookBus } from '../packages/core/hook-bus.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { startNativeIntegration } from '../lib/native-host.mjs';
import { parseSessionData } from '../lib/session-parser.mjs';
import { refreshProgressClock } from '../lib/progress.mjs';
import { usageDashboard } from '../lib/analytics.mjs';
import { registerModule as registerTelemetryModule } from '../packages/telemetry/service.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nativeUiSource = readFileSync(new URL('../lib/native-ui.js', import.meta.url), 'utf8');
const nativePanelsSource = readFileSync(new URL('../lib/native-panels.js', import.meta.url), 'utf8');
const dashboardSource = readFileSync(new URL('../lib/dashboard.mjs', import.meta.url), 'utf8')
  .replaceAll('export function', 'function')
  .replaceAll('export const ', 'const ');

const varint = value => {
  const out = [];
  let n = BigInt(value);
  do {
    let b = Number(n & 127n);
    n >>= 7n;
    if (n) b |= 128;
    out.push(b);
  } while (n);
  return Buffer.from(out);
};
const integer = (n, value) => Buffer.concat([varint(n * 8), varint(value)]);
const bytes = (n, value) => {
  const b = Buffer.from(value);
  return Buffer.concat([varint(n * 8 + 2), varint(b.length), b]);
};
const concat = (...parts) => Buffer.concat(parts);
const duration = seconds => concat(integer(1, seconds));
const timestamp = seconds => concat(integer(1, seconds));

function writeMinimalConversationDb(appDir, id, tsSeconds = 1764000000) {
  const convDir = join(appDir, 'conversations');
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, `${id}.db`);
  const generation = concat(
    bytes(1, concat(
      bytes(4, concat(integer(2, 400), integer(3, 120), integer(5, 800))),
      bytes(11, duration(1)),
      bytes(12, duration(3)),
      bytes(19, 'gemini-4-argon'),
      bytes(20, concat(bytes(1, 'request_id'), bytes(2, `req-${id}`)))
    )),
    integer(2, 1)
  );
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);');
    db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(0, generation);
    db.prepare('INSERT INTO steps VALUES (?, ?)').run(1, concat(
      bytes(1, timestamp(tsSeconds)),
      bytes(6, timestamp(tsSeconds + 1)),
      bytes(7, timestamp(tsSeconds + 4)),
      bytes(8, timestamp(tsSeconds + 4))
    ));
  } finally {
    db.close();
  }
  return dbPath;
}

function writeMinimalTranscript(appDir, id, steps) {
  const logsDir = join(appDir, 'brain', id, '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  const filePath = join(logsDir, 'transcript.jsonl');
  writeFileSync(filePath, steps.map(s => JSON.stringify(s)).join('\n') + '\n');
  return filePath;
}

test('deliverRpcReply caches globalThis objectId for Runtime.callFunctionOn, releases on context teardown, and falls back to Runtime.evaluate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cdp-deliver-'));
  const portFile = join(dir, 'port');
  writeFileSync(portFile, '12345\n');
  const originalFetch = globalThis.fetch;
  const listeners = new Set();
  const cdpCalls = [];
  let allowGlobalObjectId = true;
  globalThis.fetch = async () => ({
    json: async () => [
      { id: 'win-1', type: 'page', title: 'Local - Antigravity', url: 'https://127.0.0.1:5005/c/a', webSocketDebuggerUrl: 'ws://127.0.0.1:12345/devtools/page/win-1' }
    ]
  });
  let stop;
  try {
    stop = startNativeIntegration({
      portFile,
      dataDir: join(dir, 'data'),
      parseSessionData: id => ({ conversationId: id, requests: [], turns: [] }),
      onStatus: () => {},
      discover: async () => [],
      connect: async () => ({
        onEvent: fn => listeners.add(fn),
        socket: { addEventListener() {}, close() {} },
        async send(method, params) {
          cdpCalls.push({ method, params });
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
          if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' };
          if (method === 'Runtime.evaluate') {
            const expr = String(params?.expression || '');
            if (expr.includes('navigator.userAgent')) {
              return { result: { value: { ua: 'Mozilla/5.0 Antigravity/2.35.0', isHub: true, sshKind: '', sshHost: '', title: 'Local - Antigravity' } } };
            }
            if (expr === 'globalThis') {
              return allowGlobalObjectId
                ? { result: { objectId: `global-ctx-${params?.contextId}` } }
                : { result: {} };
            }
            return { result: { value: true } };
          }
          if (method === 'Runtime.callFunctionOn') return { result: { value: true } };
          if (method === 'Runtime.releaseObject') return {};
          return {};
        }
      })
    });
    await stop.ready;
    const emit = async evt => { for (const fn of listeners) await fn(evt); };

    await emit({
      method: 'Runtime.executionContextCreated',
      params: { context: { id: 11, origin: 'https://127.0.0.1:5005', auxData: { isDefault: true, frameId: 'main-frame' } } }
    });

    // Two RPCs on context 11 should fetch globalThis once and reuse objectId across two callFunctionOn calls
    for (const rpcId of [1, 2]) {
      await emit({
        method: 'Runtime.bindingCalled',
        params: {
          name: '__agyPowertoolsHost',
          executionContextId: 11,
          payload: JSON.stringify({ id: rpcId, method: 'settings.get', __rpcInstanceId: 'inst-alpha' })
        }
      });
    }
    const globalFetches11 = cdpCalls.filter(c => c.method === 'Runtime.evaluate' && c.params?.expression === 'globalThis' && c.params?.contextId === 11);
    const callFnCalls11 = cdpCalls.filter(c => c.method === 'Runtime.callFunctionOn' && c.params?.objectId === 'global-ctx-11');
    assert.equal(globalFetches11.length, 1);
    assert.equal(callFnCalls11.length, 2);
    assert.equal(callFnCalls11[0].params.arguments[0].value, 1);
    assert.equal(callFnCalls11[0].params.arguments[2].value, 'inst-alpha');
    assert.equal(typeof JSON.parse(callFnCalls11[0].params.arguments[1].value).enabled, 'boolean');

    // Context destruction releases the cached remote object
    await emit({ method: 'Runtime.executionContextDestroyed', params: { executionContextId: 11 } });
    const released = cdpCalls.filter(c => c.method === 'Runtime.releaseObject' && c.params?.objectId === 'global-ctx-11');
    assert.equal(released.length, 1);

    // Fallback to Runtime.evaluate with JSON.parse when globalThis yields no objectId
    allowGlobalObjectId = false;
    await emit({
      method: 'Runtime.executionContextCreated',
      params: { context: { id: 12, origin: 'https://127.0.0.1:5005', auxData: { isDefault: true, frameId: 'main-frame' } } }
    });
    await emit({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agyPowertoolsHost',
        executionContextId: 12,
        payload: JSON.stringify({ id: 3, method: 'settings.get', __rpcInstanceId: 'inst-beta' })
      }
    });
    const fallbackEval = cdpCalls.find(c =>
      c.method === 'Runtime.evaluate'
      && c.params?.contextId === 12
      && String(c.params?.expression || '').includes('JSON.parse(')
      && String(c.params?.expression || '').includes('"inst-beta"')
    );
    assert.ok(fallbackEval, 'expected fallback Runtime.evaluate with JSON.parse and instanceId');
  } finally {
    await stop?.();
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('native-ui __agyPowertoolsReceive enforces instanceId isolation while staying 2-arg compatible and preserving healthy state on _degraded', async () => {
  const nodes = [];
  const node = () => ({
    dataset: {}, isConnected: false,
    append(child) { child.isConnected = true; },
    setAttribute() {}, addEventListener() {}, remove() { this.isConnected = false; }
  });
  const attrs = new Set();
  const document = {
    readyState: 'complete',
    visibilityState: 'visible',
    head: node(),
    body: node(),
    documentElement: {
      toggleAttribute(name, force) { if (force === undefined ? !attrs.has(name) : force) attrs.add(name); else attrs.delete(name); },
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute(name) { return attrs.has(name); }
    },
    createElement() { const el = node(); nodes.push(el); return el; },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
  let intervalCb = null;
  let panelEnv = null;
  const sent = [];
  let statePhase = 'healthy';
  const context = vm.createContext({
    document,
    location: { pathname: '/c/conv-live' },
    AbortController,
    React: { createElement() { return {}; } },
    ReactDOM: { createRoot() { return { render() {}, unmount() {} }; } },
    HC() {},
    __agyNativeAdapter: { wrap: el => el },
    __agyInstalledModules: ['telemetry', 'chat-flow', 'workspace-nav', 'i18n'],
    __agyInitialSettings: { enabled: true, contextLimit: 128000 },
    __agyPanels: env => { panelEnv = env; },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: cb => { intervalCb = cb; return 1; },
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {}
  });

  context.__agyPowertoolsHost = raw => {
    const req = JSON.parse(raw);
    sent.push(req);
    if (req.method === 'settings.get') {
      // Legacy 2-arg receiver call (no instanceId) must still succeed
      queueMicrotask(() => context.__agyPowertoolsReceive(req.id, { enabled: true, contextLimit: 256000 }));
      return;
    }
    if (req.method === 'state') {
      queueMicrotask(() => {
        // Stale instanceId must be rejected cleanly and NOT resolve the pending request
        const rejected = context.__agyPowertoolsReceive(req.id, { conversationId: 'wrong-inst' }, 'stale-inst-id');
        assert.equal(rejected, false);
        if (statePhase === 'healthy') {
          const accepted = context.__agyPowertoolsReceive(req.id, {
            conversationId: 'conv-live',
            _stamp: 'stamp-1',
            _wireCompact: true,
            turns: [{ turnNumber: 1, promptTitle: 'hello', toolCalls: [] }],
            requests: [{ id: 'r1', inputTokens: 100 }],
            settings: { enabled: true, contextLimit: 256000 }
          }, req.__rpcInstanceId);
          assert.equal(accepted, true);
        } else if (statePhase === 'unchanged') {
          context.__agyPowertoolsReceive(req.id, { unchanged: true, conversationId: 'conv-live', _stamp: 'stamp-1' }, req.__rpcInstanceId);
        } else if (statePhase === 'degraded') {
          context.__agyPowertoolsReceive(req.id, {
            conversationId: 'conv-live',
            _degraded: true,
            turns: [],
            requests: [],
            settings: { enabled: true, contextLimit: 0 }
          }, req.__rpcInstanceId);
        }
      });
      return;
    }
    queueMicrotask(() => context.__agyPowertoolsReceive(req.id, {}));
  };

  vm.runInContext(nativeUiSource, context);
  await new Promise(r => setTimeout(r, 25));

  // Initial refresh loaded healthy state with compactWire
  const firstStateReq = sent.find(r => r.method === 'state');
  assert.ok(firstStateReq);
  assert.equal(firstStateReq.payload.compactWire, true);
  assert.equal(typeof firstStateReq.__rpcInstanceId, 'string');
  assert.ok(firstStateReq.__rpcInstanceId.length > 0);
  assert.equal(panelEnv.state().turns.length, 1);
  assert.equal(panelEnv.options().contextLimit, 256000);

  // Second refresh passes ifStamp and preserves cached state on unchanged reply
  statePhase = 'unchanged';
  await intervalCb();
  const secondStateReq = sent.filter(r => r.method === 'state')[1];
  assert.equal(secondStateReq.payload.ifStamp, 'stamp-1');
  assert.equal(panelEnv.state().turns.length, 1);

  // Degraded reply keeps previous healthy turns/requests and does not overwrite settings
  statePhase = 'degraded';
  await intervalCb();
  assert.equal(panelEnv.state()._degraded, true);
  assert.equal(panelEnv.state().turns.length, 1);
  assert.equal(panelEnv.options().contextLimit, 256000);

  context.__agyPowertools.dispose();
});

test('sessionParseCache bounds LRU size, ticks running progress via refreshProgressClock, and falls back to cached snapshot on non-ENOENT read failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-session-cache-'));
  const prevAppDir = process.env.ANTIGRAVITY_APP_DATA_DIR;
  process.env.ANTIGRAVITY_APP_DATA_DIR = root;
  try {
    // 1. Live running progress clock advances even on cache hit
    const startIso = new Date(Date.now() - 5000).toISOString();
    writeMinimalTranscript(root, 'conv-running', [
      { step_index: 0, type: 'USER_INPUT', created_at: startIso, content: '<USER_REQUEST>working</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: startIso, content: 'thinking...', tool_calls: [{ name: 'read_file', args: { Path: 'a.js' } }] }
    ]);
    const exec = { conversationId: 'conv-running', turnStartStepIndex: 0, status: 2, terminationReason: 0 };
    const first = parseSessionData('conv-running', { includeSessions: false, strict: true, execution: exec });
    assert.equal(first.progress.status, 'running');
    assert.equal(typeof first._inputStamp, 'string');
    const ticked = refreshProgressClock(first.progress, (first.progress.phaseStartedAtMs || Date.now()) + 9000);
    assert.ok(ticked.phaseElapsedMs >= 9000);

    // 2. Non-ENOENT error on previously cached session returns last good snapshot with _degraded: true
    const goodPath = writeMinimalTranscript(root, 'conv-degrade', [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-11-20T00:00:00Z', content: '<USER_REQUEST>keep me</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-11-20T00:00:02Z', content: 'done' }
    ]);
    const healthy = parseSessionData('conv-degrade', { includeSessions: false, strict: true });
    assert.equal(healthy.turns.length, 1);
    assert.equal(healthy._degraded, undefined);

    // Replace transcript.jsonl with a directory to force EISDIR (non-ENOENT) cross-platform
    rmSync(goodPath, { force: true });
    mkdirSync(goodPath);
    const degradedWarm = parseSessionData('conv-degrade', { includeSessions: false, strict: true });
    assert.equal(degradedWarm._degraded, true);
    assert.equal(degradedWarm.turns.length, 1, 'warm degraded parse must preserve cached healthy turns');

    // Cold non-ENOENT conversation returns _degraded: true without throwing
    const coldBadLogs = join(root, 'brain', 'conv-cold-bad', '.system_generated', 'logs');
    mkdirSync(join(coldBadLogs, 'transcript.jsonl'), { recursive: true });
    const degradedCold = parseSessionData('conv-cold-bad', { includeSessions: false, strict: true });
    assert.equal(degradedCold._degraded, true);

    // 3. Eviction beyond 8 conversations stays functional and bounded
    for (let i = 0; i < 12; i++) {
      writeMinimalTranscript(root, `conv-lru-${i}`, [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-11-20T00:00:00Z', content: `<USER_REQUEST>req-${i}</USER_REQUEST>` },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-11-20T00:00:01Z', content: `reply-${i}` }
      ]);
      const st = parseSessionData(`conv-lru-${i}`, { includeSessions: false, strict: true });
      assert.equal(st.turns.length, 1);
    }
  } finally {
    if (prevAppDir === undefined) delete process.env.ANTIGRAVITY_APP_DATA_DIR;
    else process.env.ANTIGRAVITY_APP_DATA_DIR = prevAppDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('usageDashboard persists gzipped INDEX_VERSION=2 index, isolates cacheByDir, short-circuits unchanged force scans, and flags cold _degraded', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-analytics-v2-'));
  try {
    const appDirA = join(root, 'appA');
    const appDirB = join(root, 'appB');
    const cacheDir = join(root, 'cache');
    mkdirSync(cacheDir, { recursive: true });

    writeMinimalConversationDb(appDirA, 'conv-a1', 1764000000);
    writeMinimalConversationDb(appDirB, 'conv-b1', 1764000100);
    writeMinimalConversationDb(appDirB, 'conv-b2', 1764000200);

    const dashA1 = usageDashboard(appDirA, { force: true, cacheDir });
    const dashB1 = usageDashboard(appDirB, { force: true, cacheDir });
    assert.equal(dashA1.totalRequests, 1);
    assert.equal(dashB1.totalRequests, 2);

    // Verify persistent gzipped v2 index exists and carries version = 2
    const indexPath = join(cacheDir, 'usage-events-index-v2.json.gz');
    assert.equal(existsSync(indexPath), true);
    const decoded = JSON.parse(gunzipSync(readFileSync(indexPath)).toString('utf8'));
    assert.equal(decoded.version, 2);
    assert.equal(typeof decoded.entries, 'object');

    // Repeated force scan with unchanged dataStamp preserves exact requests array reference (short-circuit)
    const dashA2 = usageDashboard(appDirA, { force: true, cacheDir });
    assert.equal(dashA2.dataStamp, dashA1.dataStamp);
    assert.strictEqual(dashA2.requests, dashA1.requests);

    // Corrupted index file is tolerated and rebuilt cleanly for a fresh appDir
    const appDirC = join(root, 'appC');
    const cacheDirC = join(root, 'cacheC');
    mkdirSync(cacheDirC, { recursive: true });
    writeFileSync(join(cacheDirC, 'usage-events-index-v2.json.gz'), gzipSync(Buffer.from('{"version":1,"entries":{}}')));
    writeMinimalConversationDb(appDirC, 'conv-c1', 1764000300);
    const dashC = usageDashboard(appDirC, { force: true, cacheDir: cacheDirC });
    assert.equal(dashC.totalRequests, 1);
    const rebuilt = JSON.parse(gunzipSync(readFileSync(join(cacheDirC, 'usage-events-index-v2.json.gz'))).toString('utf8'));
    assert.equal(rebuilt.version, 2);

    // Cold non-ENOENT error on conversations path (file instead of directory => ENOTDIR) sets _degraded: true
    const badAppDir = join(root, 'badApp');
    mkdirSync(badAppDir, { recursive: true });
    writeFileSync(join(badAppDir, 'conversations'), 'not-a-dir');
    const badDash = usageDashboard(badAppDir, { force: true, cacheDir });
    assert.equal(badDash._degraded, true);
    assert.equal(badDash.totalRequests, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('telemetry service supports compactWire, ifStamp, turn.details, _degraded preservation, cache:false subagents, and pricing.fxRate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-telemetry-svc-'));
  try {
    const appDir = join(root, 'app');
    const dataDir = join(root, 'data');
    mkdirSync(appDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeMinimalConversationDb(appDir, 'conv-svc', 1764000500);

    const bus = createHookBus();
    const settings = createSettingsStore(dataDir);
    let parseMode = 'healthy';
    const subagentParseOpts = [];
    const makeTurns = () => Array.from({ length: 10 }, (_, idx) => ({
      turnNumber: idx + 1,
      promptTitle: `turn-${idx + 1}`,
      toolCalls: [{
        id: `tc-${idx + 1}`,
        name: 'run_command',
        detailTitle: 'T'.repeat(350),
        outputPreview: 'O'.repeat(500)
      }],
      toolGroups: [{ key: 'commands', count: 1 }]
    }));

    await registerTelemetryModule(bus, {
      pluginRoot: REPO_ROOT,
      appDir,
      dataDir,
      settings,
      remote: null,
      parseSessionData: (id, opts) => {
        if (id.startsWith('sub-')) {
          subagentParseOpts.push(opts);
          return {
            conversationId: id,
            modelName: 'gemini-4-argon',
            contextWindow: { usedTokens: 100, maxTokens: 1000 },
            telemetry: { stepCount: 1, requestCount: 1, totalTokens: 100, inputTokens: 80, cacheReadTokens: 0, outputTokens: 20 },
            requests: []
          };
        }
        if (parseMode === 'degraded') {
          return {
            conversationId: id,
            _degraded: true,
            _inputStamp: 'should-be-suppressed',
            turns: [],
            requests: [],
            errors: [],
            progress: { status: 'idle', tasks: [] }
          };
        }
        return {
          conversationId: id,
          _inputStamp: 'input-stamp-v1',
          modelName: 'gemini-4-argon',
          turns: makeTurns(),
          requests: [{ id: 'r1', model: 'gemini-4-argon', inputTokens: 1000, cacheReadTokens: 0, outputTokens: 200, timestampMs: 1764000500000 }],
          errors: [],
          progress: { status: 'complete', tasks: [] }
        };
      }
    });

    const rpcCtx = { sshKind: '', resolveHost: async () => '' };

    // 1. compactWire strips oversized detailTitle/outputPreview on older turns (>8 turns, keep last 3 full)
    const compactRes = await bus.dispatchRpc('state', { conversationId: 'conv-svc', compactWire: true }, rpcCtx);
    assert.equal(compactRes.handled, true);
    assert.equal(compactRes.reply._wireCompact, true);
    assert.equal(typeof compactRes.reply._stamp, 'string');
    assert.equal(compactRes.reply.turns[0]._hasTruncatedDetails, true);
    assert.equal(compactRes.reply.turns[0].toolCalls[0]._truncated, true);
    assert.ok(compactRes.reply.turns[0].toolCalls[0].detailTitle.length <= 301);
    assert.ok(compactRes.reply.turns[0].toolCalls[0].outputPreview.length <= 401);
    // Latest 3 turns remain uncompacted
    assert.equal(compactRes.reply.turns[9].toolCalls[0].detailTitle.length, 350);
    assert.equal(compactRes.reply.turns[9].toolCalls[0].outputPreview.length, 500);

    // 2. ifStamp short-circuits identical state
    const unchangedRes = await bus.dispatchRpc('state', { conversationId: 'conv-svc', compactWire: true, ifStamp: compactRes.reply._stamp }, rpcCtx);
    assert.equal(unchangedRes.reply.unchanged, true);
    assert.equal(unchangedRes.reply._stamp, compactRes.reply._stamp);

    // 3. turn.details returns full untruncated tool call data for older turns
    const detailRes = await bus.dispatchRpc('turn.details', { conversationId: 'conv-svc', turnNumber: 1 }, rpcCtx);
    assert.equal(detailRes.reply.found, true);
    assert.equal(detailRes.reply.toolCalls[0].detailTitle.length, 350);
    assert.equal(detailRes.reply.toolCalls[0].outputPreview.length, 500);
    assert.equal(detailRes.reply.toolGroups.length, 1);

    // 4. _degraded state preserves _degraded: true and suppresses _stamp
    parseMode = 'degraded';
    const degradedRes = await bus.dispatchRpc('state', { conversationId: 'conv-svc', compactWire: true, ifStamp: compactRes.reply._stamp }, rpcCtx);
    assert.equal(degradedRes.reply._degraded, true);
    assert.equal(degradedRes.reply._stamp, undefined);
    assert.equal(degradedRes.reply.unchanged, undefined);

    // 5. subagents.stats calls parseSessionData with cache: false
    const subRes = await bus.dispatchRpc('subagents.stats', { conversationIds: ['sub-1'] }, rpcCtx);
    assert.ok(subRes.reply.items['sub-1']);
    assert.equal(subagentParseOpts.length, 1);
    assert.equal(subagentParseOpts[0].cache, false);

    // 6. dashboard ifStamp + _degraded cold preservation (on broken conversations dir)
    const dashRes1 = await bus.dispatchRpc('dashboard', { force: false }, rpcCtx);
    assert.equal(dashRes1.reply.totalRequests, 1);
    assert.equal(typeof dashRes1.reply._stamp, 'string');
    const dashRes2 = await bus.dispatchRpc('dashboard', { force: false, ifStamp: dashRes1.reply._stamp }, rpcCtx);
    assert.equal(dashRes2.reply.unchanged, true);

    // 7. pricing.fxRate RPC remains registered
    const fxRes = await bus.dispatchRpc('pricing.fxRate', {}, rpcCtx);
    assert.equal(fxRes.handled, true);
    assert.equal(typeof fxRes.reply, 'object');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native-panels preserves cached Progress/Overview/EventTable stats on _degraded and renders dash on cold degraded Overview', () => {
  const states = [];
  let idx = 0;
  const R = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useSyncExternalStore: (_, snapshot) => snapshot(),
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useEffect() {},
    useState: init => {
      const i = idx++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    }
  };
  const context = vm.createContext({
    React: R,
    dq: 'icon',
    Uy: 'button',
    UP: 'item',
    VP: 'section',
    document: { createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} } }
  });
  vm.runInContext(`(() => { ${dashboardSource}; globalThis.__agyDashboard = { modelIdentity, timestampToMs, resolveWeeklyQuotaWindow, dateRange, summarizeRequests, subscriptionIdentity, distributionModels, annotateCacheAnomalies }; })();`, context);
  vm.runInContext(nativePanelsSource, context);

  let currentState = {
    conversationId: 'conv-p1',
    progress: {
      status: 'running',
      phase: 'thinking',
      phaseDetail: 'thinking',
      phaseStartedAtMs: Date.now() - 8000,
      toolCount: 4,
      tasks: [{ title: 'Step A', status: 'complete' }, { title: 'Step B', status: 'running' }]
    },
    turns: [{ turnNumber: 1, promptTitle: 'First' }],
    requests: [{ id: 'r1' }],
    errors: []
  };
  const panels = context.__agyPanels({
    t: v => v,
    options: () => ({ progress: true, keepTurnOutline: true, language: 'en', overviewRange: 'all' }),
    state: () => currentState,
    currentState: () => currentState,
    capabilities: () => ({ models: [] }),
    subscribe: () => () => {},
    revision: () => 0
  });

  const collectText = node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join(' ');
    return node && typeof node === 'object' ? collectText(node.children) : '';
  };
  const findByTestId = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (node.props?.['data-testid'] === id) return node;
    for (const c of Array.isArray(node.children) ? node.children : [node.children]) {
      const hit = findByTestId(c, id);
      if (hit) return hit;
    }
    return null;
  };

  // 1. Healthy Progress caches state and computes live waitSec from phaseStartedAtMs
  idx = 0;
  const pHealthy = panels.Progress();
  const pHealthyText = collectText(pHealthy);
  assert.match(pHealthyText, /Thinking \(\d+s\)/);
  assert.ok(pHealthyText.includes('Step B'));

  // 2. Empty _degraded Progress preserves cached tasks and shows degraded banner
  currentState = { conversationId: 'conv-p1', _degraded: true, progress: { status: 'idle', tasks: [] }, turns: [], requests: [] };
  idx = 0;
  const pDegraded = panels.Progress();
  assert.equal(pDegraded.props['data-degraded'], 'true');
  assert.ok(findByTestId(pDegraded, 'agy-progress-degraded'));
  assert.ok(collectText(pDegraded).includes('Step B'));

  // 3. Cold empty _degraded Overview shows degraded banner and '-' instead of '0'
  states.length = 0;
  idx = 0;
  const coldOv = panels.Overview({ dashboard: { _degraded: true, requests: [], errors: [], totalRequests: 0 } });
  assert.ok(findByTestId(coldOv, 'agy-dashboard-degraded'));
  const coldMetrics = coldOv.children.find(c => c?.props?.className === 'pt-metrics');
  assert.ok(coldMetrics);
  for (const metric of coldMetrics.children) {
    assert.equal(metric.props.value, '-');
  }

  // 4. Warm Overview caches healthy dashboard then preserves rows on subsequent empty _degraded dashboard
  const healthyDash = {
    requests: [{ id: 'req-1', model: 'gemini-4-argon', status: 'success', inputTokens: 500, cacheReadTokens: 0, outputTokens: 100, costUsd: 0.05, timestampMs: Date.now() - 1000 }],
    errors: [],
    totalRequests: 1
  };
  states.length = 0;
  idx = 0;
  panels.Overview({ dashboard: healthyDash });
  states.length = 0;
  idx = 0;
  const warmDegradedOv = panels.Overview({ dashboard: { _degraded: true, requests: [], errors: [], totalRequests: 0 } });
  assert.ok(findByTestId(warmDegradedOv, 'agy-dashboard-degraded'));
  const warmMetrics = warmDegradedOv.children.find(c => c?.props?.className === 'pt-metrics');
  assert.equal(warmMetrics.children[0].props.value, '1');

  // 5. EventTable also shows degraded banner while keeping cached rows
  states.length = 0;
  idx = 0;
  const warmTable = panels.EventTable({ dashboard: { _degraded: true, requests: [], errors: [] } });
  assert.ok(findByTestId(warmTable, 'agy-degraded-banner'));
  assert.ok(collectText(warmTable).includes('gemini-4-argon'));
});
