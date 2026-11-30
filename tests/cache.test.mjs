import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  cacheObservation,
  evaluateCacheKeepAliveState,
  verifyKeepAlivePingResult,
  KEEPALIVE_INTERVAL_MS,
  KEEPALIVE_DEADLINE_MS,
  HOT_COMPACT_TOTAL_MS
} from '../lib/cache.mjs';
import { evaluateCacheKeepAliveHook, readTranscriptLatestTokens } from '../lib/cache-keepalive-hook.mjs';
import { runKeepAliveHook } from '../scripts/cache-keepalive-hook.mjs';
import { normalizeSettings } from '../lib/settings.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('cache observation countdown is explicitly estimated and never invents server expiration', () => {
  const request = { timestampMs: 1000, model: 'Gemini 4 Carbon', inputTokens: 10, cacheReadTokens: 90, conversationId: 'c-1' };
  const first = cacheObservation([request], 61000);
  assert.equal(first.remainingMs, 240000);
  assert.equal(first.hitPercent, 90);
  assert.equal(first.estimated, true);
  assert.equal(first.serverExpiresAtMs, null);
  assert.equal(cacheObservation([request], 61000, 'c-1').remainingMs, 240000);
  assert.equal(cacheObservation([request], 61000, 'c-other'), null);
  const elapsed = cacheObservation([request], 401000);
  assert.equal(elapsed.remainingMs, 0);
  assert.equal(elapsed.serverExpiresAtMs, null);
  assert.equal(cacheObservation([request], 500), null);
  assert.equal(cacheObservation([], 61000), null);
  assert.equal(cacheObservation([{ ...request, error: 'failed' }], 61000), null);
  assert.equal(cacheObservation([{ ...request, model: 'Unknown' }], 61000).remainingMs, null);
  assert.equal(cacheObservation([request, { ...request, timestampMs: 2000, cacheReadTokens: 0 }], 61000).hitPercent, 0);
});

test('keep-alive state machine enforces configurable minContextTokens, maxPings, hotCompactMinTokens, typing deferral, and fuses', () => {
  const baseReq = { timestampMs: 10_000, model: 'Gemini 4 Neon', inputTokens: 5_000, cacheReadTokens: 195_000 };

  // Warm -> Expiring -> Ping at 4m15s
  const warmObs = cacheObservation([baseReq], 10_000 + 60_000);
  const sWarm = evaluateCacheKeepAliveState({
    observation: warmObs, contextTokens: 200_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: 10_000 + 60_000
  });
  assert.equal(sWarm.stage, 'warm');
  assert.equal(sWarm.action, 'none');

  // Below default 150K (e.g. 87K) never fires ping unless custom minContextTokens is lowered
  const atPingTime = 10_000 + KEEPALIVE_INTERVAL_MS;
  const expObs = cacheObservation([baseReq], atPingTime);
  const sSmall = evaluateCacheKeepAliveState({
    observation: expObs, contextTokens: 87_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: atPingTime
  });
  assert.equal(sSmall.stage, 'expiring');
  assert.equal(sSmall.eligible, false);
  assert.equal(sSmall.action, 'none');

  const sCustomMin = evaluateCacheKeepAliveState({
    observation: expObs, contextTokens: 87_000, minContextTokens: 50_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: atPingTime
  });
  assert.equal(sCustomMin.eligible, true);
  assert.equal(sCustomMin.action, 'ping');

  // Typing within last 15s defers before 4m50s deadline, then fires at deadline
  const sDefer = evaluateCacheKeepAliveState({
    observation: expObs, contextTokens: 180_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, lastTypingAtMs: atPingTime - 5_000, now: atPingTime
  });
  assert.equal(sDefer.action, 'defer_typing');

  const atDeadline = 10_000 + KEEPALIVE_DEADLINE_MS;
  const sForce = evaluateCacheKeepAliveState({
    observation: cacheObservation([baseReq], atDeadline), contextTokens: 180_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, lastTypingAtMs: atDeadline - 3_000, now: atDeadline
  });
  assert.equal(sForce.action, 'ping');

  // Mid-band (180K >= 150K keep-alive, but < 280K hot-compact): stops after 3 pings without auto-compacting
  const after3At = 10_000 + HOT_COMPACT_TOTAL_MS;
  const lastTouch = after3At - KEEPALIVE_INTERVAL_MS;
  const obs3 = cacheObservation([{ ...baseReq, timestampMs: lastTouch }], after3At);
  const sMidNoCompact = evaluateCacheKeepAliveState({
    observation: obs3, contextTokens: 180_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 3 },
    now: after3At
  });
  assert.equal(sMidNoCompact.eligible, false);
  assert.equal(sMidNoCompact.action, 'none');

  // Large context (>= 280K) after 3 pings triggers hot compact (unless hotCompactMinTokens === 0)
  const sCompact = evaluateCacheKeepAliveState({
    observation: obs3, contextTokens: 320_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 3 },
    now: after3At
  });
  assert.equal(sCompact.action, 'compact');

  const sCompactOff = evaluateCacheKeepAliveState({
    observation: obs3, contextTokens: 320_000, hotCompactMinTokens: 0, isForeground: true, isIdle: true,
    keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 3 },
    now: after3At
  });
  assert.equal(sCompactOff.action, 'none');

  // Window expiring after the last allowed ping is a normal cool-down; only a missed ping (pings left) trips the sleep fuse.
  const cooledAt = lastTouch + 310_000;
  const cooledObs = cacheObservation([{ ...baseReq, timestampMs: lastTouch }], cooledAt);
  const sCooled = evaluateCacheKeepAliveState({
    observation: cooledObs, contextTokens: 180_000, isForeground: true, isIdle: true, keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 3 }, now: cooledAt
  });
  assert.equal(sCooled.stage, 'cold');
  assert.equal(sCooled.tripReason, '');
  const sMissed = evaluateCacheKeepAliveState({
    observation: cooledObs, contextTokens: 180_000, isForeground: true, isIdle: true, keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 1 }, now: cooledAt
  });
  assert.equal(sMissed.tripReason, 'expired_sleep');

  // Fuse checks: <50% hit rate and <15% quota
  assert.deepEqual(
    verifyKeepAlivePingResult({ pingRequest: { inputTokens: 80_000, cacheReadTokens: 20_000 } }),
    { ok: false, tripReason: 'low_hit', hitPercent: 20 }
  );
  assert.deepEqual(
    verifyKeepAlivePingResult({ pingRequest: { inputTokens: 2_000, cacheReadTokens: 98_000 }, quotaInfo: { fiveH: 0.12, weekly: 0.8 } }),
    { ok: false, tripReason: 'low_quota', hitPercent: null }
  );
  assert.deepEqual(
    verifyKeepAlivePingResult({ pingRequest: { inputTokens: 2_000, cacheReadTokens: 98_000 }, quotaInfo: { fiveH: 0.6, weekly: 0.5 } }),
    { ok: true, tripReason: '', hitPercent: 98 }
  );
});

test('byte pressure can trigger hot compaction without lowering the ping threshold or bypassing safety gates', () => {
  const lastTouchAtMs = 10_000;
  const observation = { lastRequestAtMs: lastTouchAtMs, assumedWindowMs: 300_000, remainingMs: 45_000 };
  const now = lastTouchAtMs + KEEPALIVE_INTERVAL_MS;
  const opts = { observation, now, contextTokens: 80_000, payloadOverLimit: true, isForeground: true, isIdle: true, keepAliveEnabled: true };
  const action = overrides => evaluateCacheKeepAliveState({ ...opts, ...overrides }).action;
  assert.equal(action(), 'compact');
  assert.equal(action({ now: now - 1 }), 'none');
  assert.equal(action({ lastTypingAtMs: now - 5_000 }), 'defer_typing');
  assert.equal(action({ now: lastTouchAtMs + KEEPALIVE_DEADLINE_MS, lastTypingAtMs: now + 30_000 }), 'compact');
  assert.equal(action({ contextTokens: 180_000 }), 'ping');
  assert.equal(action({ contextTokens: 180_000, sessionState: { pingCount: 3 } }), 'compact');
  for (const gate of [
    { payloadOverLimit: false }, { observation: null }, { now: lastTouchAtMs + 300_000 },
    { hotCompactMinTokens: 0 }, { keepAliveEnabled: false }, { isIdle: false }, { isForeground: false },
    { isCompactedTail: true }, { pausedForTurn: true }, { inFlight: true }, { quotaInfo: { fraction: .14 } },
    { sessionState: { tripReason: 'low_hit' } }
  ]) assert.equal(action(gate), 'none', JSON.stringify(gate));
});

test('PreToolUse cache keep-alive hook honors configurable cacheKeepAliveMinTokens and post-compact transcript token counts', () => {
  const payload = {
    hookEventName: 'PreToolUse',
    transcriptPath: '/tmp/fake-transcript.jsonl',
    toolCall: { name: 'run_command', args: { CommandLine: 'pytest -q', WaitMsBeforeAsync: 5000 } }
  };
  assert.deepEqual(
    evaluateCacheKeepAliveHook(payload, {
      settings: { enabled: true, cacheKeepAlive: true, cacheKeepAliveMinTokens: 150_000 },
      readLatestTokens: () => 185_000
    }),
    { decision: 'allow', overwrite: { NotificationTimeoutSeconds: 210 } }
  );
  // Post-compact short context (e.g. 62K < 150K) is skipped even if old transcript file is huge on disk
  assert.deepEqual(
    evaluateCacheKeepAliveHook(payload, {
      settings: { enabled: true, cacheKeepAlive: true, cacheKeepAliveMinTokens: 150_000 },
      statSize: () => 950_000,
      readLatestTokens: () => 62_000
    }),
    { decision: 'allow' }
  );
  // Custom lowered threshold (50K) activates for 62K
  assert.deepEqual(
    evaluateCacheKeepAliveHook(payload, {
      settings: { enabled: true, cacheKeepAlive: true, cacheKeepAliveMinTokens: 50_000 },
      readLatestTokens: () => 62_000
    }),
    { decision: 'allow', overwrite: { NotificationTimeoutSeconds: 210 } }
  );
  // Daemon process is untouched
  assert.deepEqual(
    evaluateCacheKeepAliveHook(
      { ...payload, toolCall: { name: 'run_command', args: { CommandLine: 'npm run dev', IsDaemon: true } } },
      { settings: { enabled: true, cacheKeepAlive: true }, readLatestTokens: () => 250_000 }
    ),
    { decision: 'allow' }
  );
  assert.deepEqual(
    runKeepAliveHook(JSON.stringify(payload), 'PreToolUse', { settings: { enabled: true, cacheKeepAlive: false }, readLatestTokens: () => 250_000 }),
    { decision: 'allow' }
  );
});

test('prefixLock freezes Turn-1 plannerConfig and moves dynamic /goal + mid-session toggles to hidden tail item, and sendKeepAlivePing reverts cleanly', async () => {
  const sentPayloads = [];
  const reverted = [];
  let trajSteps = [
    { metadata: { index: 0 }, step: { case: 'userInput' } },
    { metadata: { index: 1 }, step: { case: 'plannerResponse' } }
  ];
  let genMetas = [];
  let beforeTrajectoryReturns;
  const service = {
    forkConversation() {},
    async getCascadeTrajectory() {
      await beforeTrajectoryReturns?.();
      return { trajectory: { steps: trajSteps, generatorMetadata: genMetas } };
    },
    async sendUserCascadeMessage(p) {
      sentPayloads.push(structuredClone(p));
      if (p.items?.[0]?.chunk?.value === 'Reply OK only. Do not call any tools.') {
        trajSteps = [
          ...trajSteps,
          { metadata: { index: 2 }, step: { case: 'userInput' } },
          { metadata: { index: 3 }, step: { case: 'plannerResponse' } }
        ];
        // Shape captured from the live client's getCascadeTrajectory (usage counts are BigInt).
        genMetas = [{ metadata: { case: 'chatModel', value: { usage: { inputTokens: 1500n, cacheReadTokens: 88500n } } }, error: '' }];
      }
      return p;
    }
  };
  const chatCtx = {
    cascadeContext: { state: { conversationId: 'conv-lock' } },
    stepHandler: {
      async revertToIndex(cid, idx, opts) {
        reverted.push({ cid, idx, opts });
        trajSteps = trajSteps.slice(0, idx + 1);
      }
    }
  };
  const pillOriginal = props => ({ renderedPill: props });
  const element = {
    '__reactFiber$fixture': {
      tag: 10, type: {}, memoizedProps: { value: chatCtx },
      return: { tag: 10, type: {}, memoizedProps: { value: service }, return: null }
    }
  };
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    document: { querySelector: () => element, querySelectorAll: () => [element] },
    sjc: () => ({ plannerConfig: {}, checkpointConfig: {} }),
    pillSym: pillOriginal,
    __agyNativeBindings: {
      names: { resolve: 'sjc', segment: 'Yyc', menu: 'lHc', contextScopePill: 'pillSym' },
      commonSchemas: {
        DynamicContextScopeItemSchema: {},
        ContextScopeItemSchema: {},
        TextOrScopeItemSchema: {}
      }
    },
    HU: m => m.index,
    I: {
      CascadeConfigSchema: {},
      CascadePlannerConfigSchema: {},
      PromptSectionCustomizationConfigSchema: {},
      PromptSectionSchema: {},
      TextOrScopeItemSchema: {},
      SlashCommandSchema: {}
    },
    tc: (_, v) => structuredClone(v || {}),
    Wb: (_, v) => v
  });
  vm.runInContext(readFileSync(new URL('../lib/native-client.js', import.meta.url), 'utf8'), context);
  const adapter = context.__agyNativeAdapter;
  adapter.setStageUpdates(true);
  adapter.setGoalBar(true);
  adapter.setPrefixLock(true);

  // Turn 1: snapshots [stageUpdates] only; /goal goes to tail dynamicContext
  adapter.setConversationGoal('conv-lock', {
    text: 'Keep prefix frozen',
    status: 'active',
    checklist: [{ id: '1', text: 'Step A', done: false }],
    guardrails: []
  });
  await service.sendUserCascadeMessage({
    cascadeId: 'conv-lock',
    items: [{ chunk: { case: 'text', value: 'hello turn 1' } }]
  });
  const turn1Sections = sentPayloads[0].cascadeConfig.plannerConfig.promptSectionCustomizationConfig.appendPromptSections;
  assert.deepEqual(Array.from(turn1Sections, s => s.title), ['powertools_stage_updates']);
  assert.equal(sentPayloads[0].items.length, 2);
  assert.equal(sentPayloads[0].items[1].chunk.value.scopeItem.value.providerLabel, '__agy_tail_ctx__');
  assert.ok(sentPayloads[0].items[1].chunk.value.scopeItem.value.itemValue.includes('- [ ] Step A'));

  // Hidden tail scope pill renders null in UI while normal pills render through Original
  assert.equal(context.pillSym({ item: sentPayloads[0].items[1].chunk.value }), null);
  assert.ok(context.pillSym({ item: { scopeItem: { case: 'dynamicContext', value: { providerLabel: 'other' } } } }).renderedPill);

  // Turn 2: toggle pragmaticCoding ON + check off [x] Step A -> Page-1 appendPromptSections stays 100% identical!
  adapter.setPragmaticCoding(true);
  adapter.setConversationGoal('conv-lock', {
    text: 'Keep prefix frozen',
    status: 'active',
    checklist: [{ id: '1', text: 'Step A', done: true }],
    guardrails: []
  });
  await service.sendUserCascadeMessage({
    cascadeId: 'conv-lock',
    items: [{ chunk: { case: 'text', value: 'hello turn 2' } }]
  });
  const turn2Sections = sentPayloads[1].cascadeConfig.plannerConfig.promptSectionCustomizationConfig.appendPromptSections;
  assert.deepEqual(turn2Sections, turn1Sections);
  const turn2Tail = sentPayloads[1].items[1].chunk.value.scopeItem.value.itemValue;
  assert.ok(turn2Tail.includes('- [x] Step A'));
  assert.ok(turn2Tail.includes('surgical, high-signal engineering'));

  // Keep-alive ping sends minimal message, reads usage, and reverts conversationOnly to step 1
  const pingRes = await adapter.sendKeepAlivePing('conv-lock', { pollMs: 10, timeoutMs: 1000 });
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.revertedTo, 1);
  assert.equal(pingRes.cacheReadTokens, 88500);
  assert.deepEqual(JSON.parse(JSON.stringify(reverted)), [{ cid: 'conv-lock', idx: 1, opts: { conversationOnly: true } }]);

  // Background hot compact sends slashCommand compact without touching composer
  const compactRes = await adapter.sendBackgroundCompact('conv-lock');
  assert.equal(compactRes.ok, true);
  assert.equal(sentPayloads.at(-1).items[0].chunk.case, 'slashCommand');
  assert.equal(sentPayloads.at(-1).items[0].chunk.value.name, 'compact');

  // Native chatCtx.sendMessage path is preferred when mounted on conversation context
  let nativeSent = null;
  chatCtx.sendMessage = async req => {
    nativeSent = req;
    await service.sendUserCascadeMessage({
      metadata: { apiKey: 'test-token' },
      cascadeId: req.cascadeId,
      items: req.items
    });
  };
  const pingViaCtx = await adapter.sendKeepAlivePing('conv-lock', { pollMs: 10, timeoutMs: 1000 });
  assert.equal(pingViaCtx.ok, true);
  assert.equal(nativeSent?.cascadeId, 'conv-lock');
  assert.equal(nativeSent?.resend, 'edit');
  assert.equal(sentPayloads.at(-1).metadata?.apiKey, 'test-token');

  // Regression guards: ALL non-idle mid-execution states MUST block keep-alive and NEVER call revertToIndex!
  const prevRevertCount = reverted.length;
  const busyTrajectories = [
    // 1. Model streaming / generating (GENERATING=8 or RUNNING=2)
    [
      { metadata: { index: 0 }, status: 3, step: { case: 'userInput' } },
      { metadata: { index: 1 }, status: 8, step: { case: 'plannerResponse' } }
    ],
    // 2. User sent message, waiting on slow cold-start TTFT (tail is userInput)
    [
      { metadata: { index: 0 }, status: 3, step: { case: 'userInput' } }
    ],
    // 3. Model emitted tool call (status=3 DONE), waiting 5+ minutes for slow command/MCP tool to finish
    [
      { metadata: { index: 0 }, status: 3, step: { case: 'userInput' } },
      { metadata: { index: 1 }, status: 3, step: { case: 'plannerResponse', value: { toolCalls: [{ name: 'run_command' }] } } }
    ],
    // 4. Tool result step ('generic') just landed, waiting for next LLM turn (exact Image #1 bug!)
    [
      { metadata: { index: 0 }, status: 3, step: { case: 'userInput' } },
      { metadata: { index: 1 }, status: 3, step: { case: 'plannerResponse', value: { toolCalls: [{ name: 'apply_edits' }] } } },
      { metadata: { index: 2 }, status: 3, step: { case: 'generic' } }
    ],
    // 5. Step waiting on user permission/approval (WAITING=9) or PENDING=1
    [
      { metadata: { index: 0 }, status: 3, step: { case: 'userInput' } },
      { metadata: { index: 1 }, status: 9, step: { case: 'runCommand' } }
    ]
  ];
  for (const stepsCase of busyTrajectories) {
    trajSteps = stepsCase;
    const blocked = await adapter.sendKeepAlivePing('conv-lock', { pollMs: 10, timeoutMs: 200 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'busy');
    assert.equal(reverted.length, prevRevertCount, 'must NEVER call revertToIndex while any step or tool loop is in progress');
  }

  // Live client snapshot: an idle conversation keeps executorMetadata at its proto default (terminationReason 0)
  // and a user-stopped turn ends on a CANCELED (6) plannerResponse. Both must count as idle.
  let liveStatus = 1;
  chatCtx.cascadeContext.state.agentStateProvider = {
    getState: () => ({
      conversationId: 'conv-lock', status: liveStatus, turns: [{ startStepIndex: 0 }],
      executorMetadata: { terminationReason: 0 },
      trajectorySlice: { stepsInSlice: [
        { status: 3, step: { case: 'userInput' } },
        { status: 6, step: { case: 'plannerResponse', value: { response: 'partial' } } }
      ] }
    })
  };
  assert.equal(adapter.isConversationIdleForKeepAlive('conv-lock'), true);
  liveStatus = 2;
  assert.equal(adapter.isConversationIdleForKeepAlive('conv-lock'), false);

  const sentBeforeCompactRace = sentPayloads.length;
  let compactRpcCalls = 0;
  service.compactConversation = async () => { compactRpcCalls++; };
  liveStatus = 1;
  trajSteps = busyTrajectories[1];
  assert.equal((await adapter.sendBackgroundCompact('conv-lock')).reason, 'busy');
  assert.equal(compactRpcCalls, 0, 'trajectory tail alone must block the RPC');

  trajSteps = [{ metadata: { index: 1 }, step: { case: 'plannerResponse' } }];
  let releaseTrajectory;
  beforeTrajectoryReturns = () => new Promise(resolve => { releaseTrajectory = resolve; });
  const pendingCompact = adapter.sendBackgroundCompact('conv-lock');
  liveStatus = 2;
  releaseTrajectory();
  assert.equal((await pendingCompact).reason, 'busy');
  assert.equal(compactRpcCalls, 0, 'live state changed while the trajectory was loading');
  assert.equal(sentPayloads.length, sentBeforeCompactRace);

  liveStatus = 1;
  beforeTrajectoryReturns = undefined;
  service.compactConversation = async () => {
    liveStatus = 2;
    throw new Error('compact RPC failed');
  };
  assert.equal((await adapter.sendBackgroundCompact('conv-lock')).reason, 'busy');
  assert.equal(sentPayloads.length, sentBeforeCompactRace, 'a failed RPC must not fall back to /compact mid-turn');
});

test('normalizeSettings and readTranscriptLatestTokens validate configurable thresholds and post-compact transcripts', () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.cacheKeepAliveMinTokens, 150_000);
  assert.equal(defaults.cacheKeepAliveMaxPings, 3);
  assert.equal(defaults.cacheHotCompactMinTokens, 280_000);

  const custom = normalizeSettings({
    cacheKeepAliveMinTokens: 200_000,
    cacheKeepAliveMaxPings: 5,
    cacheHotCompactMinTokens: 0
  });
  assert.equal(custom.cacheKeepAliveMinTokens, 200_000);
  assert.equal(custom.cacheKeepAliveMaxPings, 5);
  assert.equal(custom.cacheHotCompactMinTokens, 0);

  const invalid = normalizeSettings({
    cacheKeepAliveMinTokens: 500,
    cacheKeepAliveMaxPings: 99,
    cacheHotCompactMinTokens: -10
  });
  assert.equal(invalid.cacheKeepAliveMinTokens, 150_000);
  assert.equal(invalid.cacheKeepAliveMaxPings, 3);
  assert.equal(invalid.cacheHotCompactMinTokens, 280_000);

  const dir = mkdtempSync(join(tmpdir(), 'agy-tx-'));
  try {
    const tx = join(dir, 'transcript.jsonl');
    writeFileSync(tx, [
      JSON.stringify({ step_index: 10, type: 'PLANNER_RESPONSE', input_tokens: 4000, cache_read_tokens: 210000 }),
      JSON.stringify({ step_index: 11, type: 'GENERIC', content: 'ok' })
    ].join('\n') + '\n');
    assert.equal(readTranscriptLatestTokens(tx), 214_000);

    writeFileSync(tx, [
      JSON.stringify({ step_index: 10, type: 'PLANNER_RESPONSE', input_tokens: 4000, cache_read_tokens: 210000 }),
      JSON.stringify({ step_index: 12, type: 'CHECKPOINT', status: 'DONE' })
    ].join('\n') + '\n');
    assert.equal(readTranscriptLatestTokens(tx), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
