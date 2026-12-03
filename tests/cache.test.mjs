import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  cacheObservation,
  buildModelCacheTtlMap,
  calibrateModelCacheTtl,
  attributeCacheDrop,
  normalizeCacheModelKey,
  evaluateCacheKeepAliveState,
  selectActiveCacheSessionPools,
  verifyKeepAlivePingResult,
  KEEPALIVE_INTERVAL_MS,
  KEEPALIVE_DEADLINE_MS,
  KEEPALIVE_MAX_SESSIONS,
  HOT_COMPACT_MAX_SESSIONS,
  HOT_COMPACT_TOTAL_MS
} from '../lib/cache.mjs';
import { evaluateCacheKeepAliveHook, readTranscriptLatestTokens } from '../lib/cache-keepalive-hook.mjs';
import { runKeepAliveHook } from '../scripts/cache-keepalive-hook.mjs';
import { normalizeSettings } from '../lib/settings.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('cache observation countdown is explicitly estimated and never invents server expiration', () => {
  const request = { timestampMs: 1000, model: 'Gemini 4 Neon', inputTokens: 10, cacheReadTokens: 90, conversationId: 'c-1' };
  const first = cacheObservation([request], 61000);
  assert.equal(first.remainingMs, 240000);
  assert.equal(first.hitPercent, 90);
  assert.equal(first.estimated, true);
  assert.equal(first.serverExpiresAtMs, null);
  assert.equal(cacheObservation([request], 61000, 'c-1').remainingMs, 240000);
  assert.equal(cacheObservation([{ ...request, model: 'Gemini 4 Carbon' }], 31000).remainingMs, 90000);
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

test('low quota pauses automatic actions without changing cache warmth, and lowering the threshold resumes them', () => {
  const base = { observation: { lastRequestAtMs: 10_000, assumedWindowMs: 300_000, remainingMs: 186_000 }, now: 124_000, contextTokens: 200_000, isForeground: true, isIdle: true, keepAliveEnabled: true, quotaInfo: { fiveH: 0.8, weekly: 0.14 } };
  const paused = evaluateCacheKeepAliveState(base);
  assert.equal(paused.stage, 'warm');
  assert.equal(paused.quotaPaused, true);
  assert.equal(paused.tripReason, '');
  assert.equal(paused.eligible, false);
  const due = { ...base, now: 265_000, observation: { ...base.observation, remainingMs: 45_000 } };
  assert.equal(evaluateCacheKeepAliveState(due).action, 'none');
  const candidate = { contextTokens: 200_000, lastTouchAtMs: 10_000, assumedWindowMs: 300_000, isVisible: true };
  const { keepAlivePool } = selectActiveCacheSessionPools([{ ...candidate, cid: 'paused', isForeground: true, quotaPaused: true }, { ...candidate, cid: 'other' }], { now: 265_000, maxKeepAliveSessions: 2 });
  assert.deepEqual([...keepAlivePool], ['other']);
  assert.equal(evaluateCacheKeepAliveState({ ...due, minQuotaPercent: 14 }).action, 'ping');
  assert.equal(evaluateCacheKeepAliveState({ ...due, minQuotaPercent: 100, quotaInfo: { fraction: 1 } }).action, 'ping');
  assert.equal(evaluateCacheKeepAliveState({ ...due, minQuotaPercent: 0, quotaInfo: { fraction: 0 } }).action, 'ping');
  assert.equal(evaluateCacheKeepAliveState({ ...due, minQuotaPercent: 0, sessionState: { tripReason: 'error' } }).action, 'none');
  assert.equal(normalizeSettings({cacheKeepAliveMinQuotaPercent: 0}).cacheKeepAliveMinQuotaPercent, 0);
  assert.equal(normalizeSettings({cacheKeepAliveMinQuotaPercent: 101}).cacheKeepAliveMinQuotaPercent, 15);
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
        SlashCommandInfoSchema: {},
        SlashCommandScopeItemSchema: { field: { info: { message: { $kind: 'info-nested' } } } },
        ContextScopeItemSchema: {
          field: {
            slashCommand: {
              message: {
                $kind: 'slash-nested',
                field: { info: { message: { $kind: 'info-nested' } } }
              }
            }
          }
        },
        TextOrScopeItemSchema: {}
      }
    },
    HU: m => m.index,
    I: {
      CascadeConfigSchema: {},
      CascadePlannerConfigSchema: {},
      PromptSectionCustomizationConfigSchema: {},
      PromptSectionSchema: {},
      TextOrScopeItemSchema: {}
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
  const turn1Planner = sentPayloads[0].cascadeConfig.plannerConfig;
  assert.equal(turn1Planner.noToolExplanation, false);
  assert.equal(turn1Planner.promptSectionCustomizationConfig, undefined, 'stage/IO/coding rules ship as plugin rule files');
  assert.equal(sentPayloads[0].items.length, 2);
  assert.equal(sentPayloads[0].items[1].chunk.value.scopeItem.value.providerLabel, '__agy_tail_ctx__');
  assert.ok(sentPayloads[0].items[1].chunk.value.scopeItem.value.itemValue.includes('- [ ] Step A'));

  // Hidden tail scope pill renders null in UI while normal pills render through Original
  assert.equal(context.pillSym({ item: sentPayloads[0].items[1].chunk.value }), null);
  assert.ok(context.pillSym({ item: { scopeItem: { case: 'dynamicContext', value: { providerLabel: 'other' } } } }).renderedPill);

  // Turn 2: toggle stageUpdates OFF + check off [x] Step A -> frozen Page-1 planner config stays 100% identical!
  adapter.setStageUpdates(false);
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
  assert.deepEqual(sentPayloads[1].cascadeConfig.plannerConfig, turn1Planner);
  const turn2Tail = sentPayloads[1].items[1].chunk.value.scopeItem.value.itemValue;
  assert.ok(turn2Tail.includes('- [x] Step A'));

  // Keep-alive ping sends minimal message, reads usage, and reverts conversationOnly to step 1
  const pingRes = await adapter.sendKeepAlivePing('conv-lock', { pollMs: 10, timeoutMs: 1000 });
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.revertedTo, 1);
  assert.equal(pingRes.cacheReadTokens, 88500);
  assert.deepEqual(JSON.parse(JSON.stringify(reverted)), [{ cid: 'conv-lock', idx: 1, opts: { conversationOnly: true } }]);

  // Background hot compact sends native ContextScopeItem(slashCommand -> SlashCommandScopeItem) without touching composer
  const compactRes = await adapter.sendBackgroundCompact('conv-lock');
  assert.equal(compactRes.ok, true);
  assert.equal(compactRes.method, 'slashCommand');
  const compactItem = sentPayloads.at(-1).items[0];
  assert.equal(compactItem.chunk.case, 'item');
  assert.equal(compactItem.chunk.value.scopeItem.case, 'slashCommand');
  assert.equal(compactItem.chunk.value.scopeItem.value.info.name, 'compact');
  assert.equal(compactItem.chunk.value.scopeItem.value.info.type, 1);
  assert.equal(compactItem.chunk.value.scopeItem.value.info.icon, 'collapse_all');

  // Prefer live SlashCommandInfo from getSlashCommands when available, and work even if top-level schema exports are absent
  const savedTopSlash = context.__agyNativeBindings.commonSchemas.SlashCommandScopeItemSchema;
  const savedTopInfo = context.__agyNativeBindings.commonSchemas.SlashCommandInfoSchema;
  delete context.__agyNativeBindings.commonSchemas.SlashCommandScopeItemSchema;
  delete context.__agyNativeBindings.commonSchemas.SlashCommandInfoSchema;
  service.getSlashCommands = async () => ({
    commands: [{ info: { name: 'compact', type: 1, icon: 'collapse_all', displayName: 'Compact' } }]
  });
  const liveCompactRes = await adapter.sendBackgroundCompact('conv-lock');
  assert.equal(liveCompactRes.ok, true);
  assert.equal(sentPayloads.at(-1).items[0].chunk.value.scopeItem.value.info.displayName, 'Compact');
  delete service.getSlashCommands;
  context.__agyNativeBindings.commonSchemas.SlashCommandScopeItemSchema = savedTopSlash;
  context.__agyNativeBindings.commonSchemas.SlashCommandInfoSchema = savedTopInfo;

  // Manual native /compact slash command must not receive __agy_tail_ctx__
  await service.sendUserCascadeMessage({
    cascadeId: 'conv-lock',
    items: [
      { chunk: { case: 'item', value: { scopeItem: { case: 'slashCommand', value: { info: { name: 'compact', type: 1, icon: 'collapse_all' } } } } } },
      { chunk: { case: 'text', value: ' ' } }
    ]
  });
  assert.equal(sentPayloads.at(-1).items.length, 2, 'native /compact slash command must not append hidden tail context');

  // Missing slashCommand schema must abort safely instead of sending plain text "/compact" to the LLM
  const savedCsi = context.__agyNativeBindings.commonSchemas.ContextScopeItemSchema;
  delete context.__agyNativeBindings.commonSchemas.ContextScopeItemSchema;
  delete context.__agyNativeBindings.commonSchemas.SlashCommandScopeItemSchema;
  const beforeMissingSchema = sentPayloads.length;
  const missingSchemaRes = await adapter.sendBackgroundCompact('conv-lock');
  assert.equal(missingSchemaRes.ok, false);
  assert.equal(missingSchemaRes.reason, 'no_compact_schema');
  assert.equal(sentPayloads.length, beforeMissingSchema, 'must never fall back to sending plain text /compact');
  context.__agyNativeBindings.commonSchemas.ContextScopeItemSchema = savedCsi;
  context.__agyNativeBindings.commonSchemas.SlashCommandScopeItemSchema = savedTopSlash;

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
  assert.equal(defaults.cacheKeepAliveMaxSessions, 5);
  assert.equal(defaults.cacheHotCompactMinTokens, 280_000);
  assert.equal(defaults.cacheHotCompactMaxSessions, 5);

  const custom = normalizeSettings({
    cacheKeepAliveMinTokens: 200_000,
    cacheKeepAliveMaxPings: 5,
    cacheKeepAliveMaxSessions: 8,
    cacheHotCompactMinTokens: 0,
    cacheHotCompactMaxSessions: 120
  });
  assert.equal(custom.cacheKeepAliveMinTokens, 200_000);
  assert.equal(custom.cacheKeepAliveMaxPings, 5);
  assert.equal(custom.cacheKeepAliveMaxSessions, 8);
  assert.equal(custom.cacheHotCompactMinTokens, 0);
  assert.equal(custom.cacheHotCompactMaxSessions, 120);

  const customZeroCompact = normalizeSettings({ cacheHotCompactMaxSessions: 0 });
  assert.equal(customZeroCompact.cacheHotCompactMaxSessions, 0);

  const invalid = normalizeSettings({
    cacheKeepAliveMinTokens: 500,
    cacheKeepAliveMaxPings: 99,
    cacheKeepAliveMaxSessions: 0,
    cacheHotCompactMinTokens: -10,
    cacheHotCompactMaxSessions: -1
  });
  assert.equal(invalid.cacheKeepAliveMinTokens, 150_000);
  assert.equal(invalid.cacheKeepAliveMaxPings, 3);
  assert.equal(invalid.cacheKeepAliveMaxSessions, 5);
  assert.equal(invalid.cacheHotCompactMinTokens, 280_000);
  assert.equal(invalid.cacheHotCompactMaxSessions, 5);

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

test('calibrateModelCacheTtl learns per-model TTL bidirectionally, caps probabilistic Gemini LRU tails, and filters poisoned/error chains', () => {
  assert.equal(normalizeCacheModelKey('Gemini 4 Neon (XHigh)'), 'gemini-4-neon');
  assert.equal(normalizeCacheModelKey('Orchestrator Gemini 4 Neon Extra High'), 'gemini-4-neon');
  assert.equal(normalizeCacheModelKey('Claude Sonnet 4.6 (Thinking)'), 'claude-sonnet-4-6');

  const base = 1_700_000_000_000;
  // Carbon defaults to 2m (120s) and triggers keep-alive ping at 90s
  const carbonReq = { id: 'cb1', conversationId: 'cb', model: 'Gemini 4 Carbon (High)', timestampMs: base, inputTokens: 5_000, cacheReadTokens: 195_000 };
  const carbonObsAt90s = cacheObservation([carbonReq], base + 90_000, 'cb');
  assert.equal(carbonObsAt90s.assumedWindowMs, 120_000);
  const carbonEvalAt90s = evaluateCacheKeepAliveState({
    observation: carbonObsAt90s, contextTokens: 200_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: base + 90_000
  });
  assert.equal(carbonEvalAt90s.stage, 'expiring');
  assert.equal(carbonEvalAt90s.action, 'ping');

  // Consistent 12m warm hits on Claude 1h tier promote to 15m (900_000ms), ignoring non-TTL drops
  const crossHistory = [
    { id: 'h1', conversationId: 'old-1', model: 'Claude Sonnet 4.6', timestampMs: base, inputTokens: 20_000, cacheReadTokens: 0 },
    { id: 'h2', conversationId: 'old-1', model: 'Claude Sonnet 4.6 (Thinking)', timestampMs: base + 720_000, inputTokens: 2_000, cacheReadTokens: 19_000 },
    { id: 'h2b', conversationId: 'old-1b', model: 'Claude Sonnet 4.6', timestampMs: base + 800_000, inputTokens: 20_000, cacheReadTokens: 0 },
    { id: 'h2c', conversationId: 'old-1b', model: 'Claude Sonnet 4.6', timestampMs: base + 1_530_000, inputTokens: 2_000, cacheReadTokens: 19_000 },
    // Compaction + short drop + account switch must NOT tighten TTL
    { id: 'h3', conversationId: 'old-2', model: 'Claude Sonnet 4.6', timestampMs: base + 1_600_000, inputTokens: 2_000, cacheReadTokens: 50_000, accountEmail: 'a@test.com' },
    { id: 'h4', conversationId: 'old-2', model: 'Claude Sonnet 4.6', timestampMs: base + 1_800_000, inputTokens: 55_000, cacheReadTokens: 0, accountEmail: 'b@test.com' },
    { id: 'h5', conversationId: 'old-3', model: 'Claude Sonnet 4.6', timestampMs: base + 2_000_000, inputTokens: 2_000, cacheReadTokens: 50_000 },
    { id: 'h5c', conversationId: 'old-3', model: 'Claude Sonnet 4.6', kind: 'compaction', timestampMs: base + 2_100_000, inputTokens: 50_000, cacheReadTokens: 0 },
    { id: 'h6', conversationId: 'old-3', model: 'Claude Sonnet 4.6', timestampMs: base + 2_200_000, inputTokens: 20_000, cacheReadTokens: 0 },
    // Short 45s prefix drop (<60s) must NOT tighten TTL
    { id: 'h7', conversationId: 'old-4', model: 'Claude Sonnet 4.6', timestampMs: base + 3_000_000, inputTokens: 2_000, cacheReadTokens: 50_000 },
    { id: 'h8', conversationId: 'old-4', model: 'Claude Sonnet 4.6', timestampMs: base + 3_045_000, inputTokens: 52_000, cacheReadTokens: 0 }
  ];
  const learned = calibrateModelCacheTtl(crossHistory, 'Claude Sonnet 4.6');
  assert.equal(learned.windowMs, 900_000);
  assert.equal(learned.source, 'learned');
  assert.equal(learned.warmSamples, 2);
  assert.equal(learned.coldSamples, 0);

  // Current session leverages cross-session calibration and scales keep-alive timing to 15m window
  const activeReq = { id: 'c1', conversationId: 'live-1', model: 'Claude Sonnet 4.6', timestampMs: base + 5_000_000, inputTokens: 5_000, cacheReadTokens: 195_000 };
  const obsAt6m = cacheObservation([activeReq], activeReq.timestampMs + 360_000, 'live-1', crossHistory);
  assert.equal(obsAt6m.assumedWindowMs, 900_000);
  assert.equal(obsAt6m.ttlSource, 'learned');
  assert.equal(obsAt6m.remainingMs, 540_000);

  const ttlMap1 = buildModelCacheTtlMap(crossHistory);
  const ttlMap2 = buildModelCacheTtlMap(crossHistory);
  assert.strictEqual(ttlMap1, ttlMap2);
  const obsFromMap = cacheObservation([activeReq], activeReq.timestampMs + 360_000, 'live-1', ttlMap1);
  assert.equal(obsFromMap.assumedWindowMs, 900_000);
  assert.equal(obsFromMap.ttlSource, 'learned');
  assert.equal(obsFromMap.remainingMs, 540_000);

  const stateAt6m = evaluateCacheKeepAliveState({
    observation: obsAt6m, contextTokens: 200_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: activeReq.timestampMs + 360_000
  });
  assert.equal(stateAt6m.stage, 'warm', '6m idle inside a 15m learned window stays warm and does not prematurely ping');
  assert.equal(stateAt6m.action, 'none');

  const at13m20s = activeReq.timestampMs + 800_000;
  const obsAt13m20s = cacheObservation([activeReq], at13m20s, 'live-1', crossHistory);
  const stateAt13m20s = evaluateCacheKeepAliveState({
    observation: obsAt13m20s, contextTokens: 200_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: at13m20s
  });
  assert.equal(stateAt13m20s.stage, 'expiring');
  assert.equal(stateAt13m20s.action, 'ping');

  // Probabilistic Gemini LRU: lucky 40m tail hits, reverted-ping artifacts (cacheRead > prevTotal),
  // and intervening errors never inflate Neon/Carbon past safe survival cliff (4m / 2m)
  const lruHistory = [
    // Old >7d stale outage event ignored by 7-day sliding window
    { id: 'old0', conversationId: 'stale', model: 'Gemini 4 Neon (XHigh)', timestampMs: base - 9 * 86_400_000, inputTokens: 30_000, cacheReadTokens: 0 },
    { id: 'old1', conversationId: 'stale', model: 'Gemini 4 Neon (XHigh)', timestampMs: base - 9 * 86_400_000 + 70_000, inputTokens: 32_000, cacheReadTokens: 0 },
    // Intervening error breaks chain (must not treat e1->e3 as 50m warm hit)
    { id: 'e1', conversationId: 'err-c', model: 'Claude Opus 4.6', timestampMs: base, inputTokens: 40_000, cacheReadTokens: 0 },
    { id: 'e2', conversationId: 'err-c', model: 'Claude Opus 4.6', timestampMs: base + 2_980_000, inputTokens: 42_000, cacheReadTokens: 0, error: 'stream broken', status: 'error' },
    { id: 'e3', conversationId: 'err-c', model: 'Claude Opus 4.6', timestampMs: base + 3_000_000, inputTokens: 2_000, cacheReadTokens: 40_000 },
    // Reverted keep-alive ping artifact (cacheRead > prev.totalIn + 16) ignored
    { id: 'p1', conversationId: 'ping-c', model: 'Claude Opus 4.6', timestampMs: base + 4_000_000, inputTokens: 40_000, cacheReadTokens: 0 },
    { id: 'p2', conversationId: 'ping-c', model: 'Claude Opus 4.6', timestampMs: base + 6_400_000, inputTokens: 2_000, cacheReadTokens: 40_800 },
    // Neon: 5 hits in 3-4m (100%), 3/5 (60% < 88%) in 4-5m, plus lucky 40m tail hits -> stops at 4m (240_000ms)
    ...Array.from({ length: 5 }, (_, i) => ([
      { id: `nw3a-${i}`, conversationId: `nw3-${i}`, model: 'Gemini 4 Neon (XHigh)', timestampMs: base + i * 10_000, inputTokens: 30_000, cacheReadTokens: 0 },
      { id: `nw3b-${i}`, conversationId: `nw3-${i}`, model: 'Gemini 4 Neon (XHigh)', timestampMs: base + i * 10_000 + 200_000, inputTokens: 2_000, cacheReadTokens: 29_000 }
    ])).flat(),
    ...Array.from({ length: 5 }, (_, i) => ([
      { id: `nw4a-${i}`, conversationId: `nw4-${i}`, model: 'Gemini 4 Neon (XHigh)', timestampMs: base + 500_000 + i * 10_000, inputTokens: 30_000, cacheReadTokens: 0 },
      { id: `nw4b-${i}`, conversationId: `nw4-${i}`, model: 'Gemini 4 Neon (XHigh)', timestampMs: base + 500_000 + i * 10_000 + 260_000, inputTokens: i < 3 ? 2_000 : 32_000, cacheReadTokens: i < 3 ? 29_000 : 0 }
    ])).flat(),
    { id: 'tail1', conversationId: 'tail-1', model: 'Gemini 4 Neon (XHigh)', timestampMs: base + 1_000_000, inputTokens: 30_000, cacheReadTokens: 0 },
    { id: 'tail2', conversationId: 'tail-1', model: 'Gemini 4 Neon (XHigh)', timestampMs: base + 3_400_000, inputTokens: 2_000, cacheReadTokens: 29_000 }
  ];
  const lruMap = buildModelCacheTtlMap(lruHistory);
  assert.equal(lruMap['gemini-4-neon'].windowMs, 240_000);
  assert.equal(lruMap['gemini-4-neon'].source, 'tightened');
  assert.equal(lruMap['claude-opus-4-6'], undefined);

  // Downward tightening: cold idle expiry at 3m30s (210s) tightens default 5m down to 3m (180_000ms)
  const coldReqs = [
    { id: 't1', conversationId: 'c-tight', model: 'Claude Sonnet 4.6', timestampMs: base, inputTokens: 5_000, cacheReadTokens: 45_000 },
    { id: 't2', conversationId: 'c-tight', model: 'Claude Sonnet 4.6', timestampMs: base + 210_000, inputTokens: 52_000, cacheReadTokens: 0 }
  ];
  const tightened = calibrateModelCacheTtl(coldReqs, 'Claude Sonnet 4.6');
  assert.equal(tightened.windowMs, 180_000);
  assert.equal(tightened.source, 'tightened');
  assert.equal(tightened.coldSamples, 1);
});

test('attributeCacheDrop accurately classifies all five drop causes and ignores dilution/healthy turns', () => {
  const base = 1_700_000_000_000;
  const warmPrev = { id: 'p1', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u1@test.com', timestampMs: base, inputTokens: 5_000, cacheReadTokens: 95_000 };

  // 1. Healthy hit -> null
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u1@test.com', timestampMs: base + 30_000, inputTokens: 4_000, cacheReadTokens: 98_000 }
  ]), null);

  // 2. Large new file dilution (old cache still hit >= 50%) -> null
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u1@test.com', timestampMs: base + 30_000, inputTokens: 250_000, cacheReadTokens: 90_000 }
  ]), null);

  // 3. Explicit compaction event -> compacted
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'cp', conversationId: 'c1', model: 'Gemini 4 Carbon', kind: 'compaction', timestampMs: base + 20_000, inputTokens: 100_000, cacheReadTokens: 0 },
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', timestampMs: base + 40_000, inputTokens: 25_000, cacheReadTokens: 0 }
  ])?.cause, 'compacted');

  // 4. Account switch -> account_switch
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u2@test.com', timestampMs: base + 30_000, inputTokens: 102_000, cacheReadTokens: 0 }
  ])?.cause, 'account_switch');

  // 5. Model switch -> model_switch
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Claude Sonnet 4.6', accountEmail: 'u1@test.com', timestampMs: base + 30_000, inputTokens: 102_000, cacheReadTokens: 0 }
  ])?.cause, 'model_switch');

  // 6. Idle TTL expiry -> ttl_expired
  assert.equal(attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u1@test.com', timestampMs: base + 320_000, inputTokens: 102_000, cacheReadTokens: 0 }
  ], { windowMs: 300_000 })?.cause, 'ttl_expired');

  // 7. Short gap same model/account without shrink -> prefix_changed
  const prefixDrop = attributeCacheDrop([
    warmPrev,
    { id: 'p2', conversationId: 'c1', model: 'Gemini 4 Carbon', accountEmail: 'u1@test.com', timestampMs: base + 45_000, inputTokens: 102_000, cacheReadTokens: 0 }
  ], { windowMs: 300_000 });
  assert.equal(prefixDrop?.cause, 'prefix_changed');
  assert.equal(prefixDrop?.prevHit, 95);
  assert.equal(prefixDrop?.curHit, 0);

  // Unknown non-caching model never produces dropAttribution via cacheObservation
  const unknownObs = cacheObservation([
    { id: 'u1', conversationId: 'c-u', model: 'Unknown', timestampMs: base, inputTokens: 5_000, cacheReadTokens: 50_000 },
    { id: 'u2', conversationId: 'c-u', model: 'Unknown', timestampMs: base + 30_000, inputTokens: 55_000, cacheReadTokens: 0 }
  ], base + 40_000, 'c-u');
  assert.equal(unknownObs.dropAttribution, null);

  // Hygiene guard: cache.mjs never contains the middle-dot separator (U+00B7)
  assert.equal(readFileSync(new URL('../lib/cache.mjs', import.meta.url), 'utf8').includes('\u00B7'), false);
});

test('selectActiveCacheSessionPools prioritizes foreground + LRU warm chats and enforces separate keep-alive & compact session caps', () => {
  assert.equal(KEEPALIVE_MAX_SESSIONS, 5);
  assert.equal(HOT_COMPACT_MAX_SESSIONS, 5);
  const now = 1_000_000;
  const items = [
    // Cold chat (> window) never steals a slot even with newest timestamp
    { cid: 'cold-new', contextTokens: 350_000, pingCount: 0, lastTouchAtMs: now - 400_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 1_000 },
    // Exhausted pings (3/3) frees its keep-alive slot, while staying eligible for compactPool (>=280k)
    { cid: 'exhausted-big', contextTokens: 320_000, pingCount: 3, lastTouchAtMs: now - 260_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 2_000 },
    // Warm background chats ordered by lastActiveAtMs (LRU)
    { cid: 'bg-1', contextTokens: 200_000, pingCount: 1, lastTouchAtMs: now - 100_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 10_000 },
    { cid: 'bg-2', contextTokens: 300_000, pingCount: 0, lastTouchAtMs: now - 100_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 20_000 },
    { cid: 'bg-3', contextTokens: 310_000, pingCount: 0, lastTouchAtMs: now - 100_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 30_000 },
    // Foreground chat always wins slot #1 even if older lastActiveAtMs
    { cid: 'fg-main', contextTokens: 180_000, pingCount: 0, lastTouchAtMs: now - 260_000, assumedWindowMs: 300_000, lastActiveAtMs: now - 90_000, isForeground: true }
  ];

  const capped2 = selectActiveCacheSessionPools(items, { maxKeepAliveSessions: 2, maxCompactSessions: 2, now });
  assert.deepEqual([...capped2.keepAlivePool], ['fg-main', 'bg-1']);
  assert.deepEqual([...capped2.compactPool], ['exhausted-big']);

  const fgOnly = selectActiveCacheSessionPools(items, { maxKeepAliveSessions: 1, maxCompactSessions: 1, now });
  assert.deepEqual([...fgOnly.keepAlivePool], ['fg-main']);
  assert.deepEqual([...fgOnly.compactPool], []);

  const compactOff = selectActiveCacheSessionPools(items, { maxKeepAliveSessions: 5, maxCompactSessions: 0, now });
  assert.equal(compactOff.keepAlivePool.size, 4);
  assert.equal(compactOff.compactPool.size, 0);

  const uncappedCompact = selectActiveCacheSessionPools(items, { maxKeepAliveSessions: 5, maxCompactSessions: 100, now });
  assert.equal(uncappedCompact.compactLimit, 100);
  assert.equal(uncappedCompact.compactPool.size, 3);

  // Background session in pool triggers ping even when isForeground === false
  const bgObs = { lastRequestAtMs: now - 260_000, assumedWindowMs: 300_000, remainingMs: 40_000 };
  const bgState = evaluateCacheKeepAliveState({
    observation: bgObs, contextTokens: 200_000, isForeground: false,
    inKeepAlivePool: true, inCompactPool: false, isIdle: true, keepAliveEnabled: true, now
  });
  assert.equal(bgState.action, 'ping');

  const outOfPoolState = evaluateCacheKeepAliveState({
    observation: bgObs, contextTokens: 200_000, isForeground: false,
    inKeepAlivePool: false, inCompactPool: false, isIdle: true, keepAliveEnabled: true, now
  });
  assert.equal(outOfPoolState.action, 'none');
});
