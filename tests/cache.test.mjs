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
import { evaluateCacheKeepAliveHook } from '../lib/cache-keepalive-hook.mjs';
import { runKeepAliveHook } from '../scripts/cache-keepalive-hook.mjs';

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

test('keep-alive state machine enforces >=50K foreground idle gate, typing deferral, 5-ping cap, 25m compact, and fuses', () => {
  const baseReq = { timestampMs: 10_000, model: 'Gemini 4 Neon', inputTokens: 5_000, cacheReadTokens: 95_000 };

  // Warm -> Expiring -> Ping at 4m15s
  const warmObs = cacheObservation([baseReq], 10_000 + 60_000);
  const sWarm = evaluateCacheKeepAliveState({
    observation: warmObs, contextTokens: 100_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: 10_000 + 60_000
  });
  assert.equal(sWarm.stage, 'warm');
  assert.equal(sWarm.action, 'none');

  // Below 50K never fires ping
  const atPingTime = 10_000 + KEEPALIVE_INTERVAL_MS;
  const expObs = cacheObservation([baseReq], atPingTime);
  const sSmall = evaluateCacheKeepAliveState({
    observation: expObs, contextTokens: 32_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, now: atPingTime
  });
  assert.equal(sSmall.stage, 'expiring');
  assert.equal(sSmall.eligible, false);
  assert.equal(sSmall.action, 'none');

  // Typing within last 15s defers before 4m50s deadline, then fires at deadline
  const sDefer = evaluateCacheKeepAliveState({
    observation: expObs, contextTokens: 80_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, lastTypingAtMs: atPingTime - 5_000, now: atPingTime
  });
  assert.equal(sDefer.action, 'defer_typing');

  const atDeadline = 10_000 + KEEPALIVE_DEADLINE_MS;
  const sForce = evaluateCacheKeepAliveState({
    observation: cacheObservation([baseReq], atDeadline), contextTokens: 80_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true, lastTypingAtMs: atDeadline - 3_000, now: atDeadline
  });
  assert.equal(sForce.action, 'ping');

  // After 5 pings and >= 25m total idle -> triggers hot compact
  const after5At = 10_000 + HOT_COMPACT_TOTAL_MS;
  const lastTouch = after5At - 180_000;
  const obs5 = cacheObservation([{ ...baseReq, timestampMs: lastTouch }], after5At);
  const sCompact = evaluateCacheKeepAliveState({
    observation: obs5, contextTokens: 120_000, isForeground: true, isIdle: true,
    keepAliveEnabled: true,
    sessionState: { anchorAtMs: 10_000, lastTouchAtMs: lastTouch, pingCount: 5 },
    now: after5At
  });
  assert.equal(sCompact.action, 'compact');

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

test('PreToolUse cache keep-alive hook injects NotificationTimeoutSeconds=210 only on >=50K non-daemon run_command', () => {
  const payload = {
    hookEventName: 'PreToolUse',
    transcriptPath: '/tmp/fake-transcript.jsonl',
    toolCall: { name: 'run_command', args: { CommandLine: 'pytest -q', WaitMsBeforeAsync: 5000 } }
  };
  assert.deepEqual(
    evaluateCacheKeepAliveHook(payload, { settings: { enabled: true, cacheKeepAlive: true }, statSize: () => 180_000 }),
    { decision: 'allow', overwrite: { NotificationTimeoutSeconds: 210 } }
  );
  // Daemon process is untouched
  assert.deepEqual(
    evaluateCacheKeepAliveHook(
      { ...payload, toolCall: { name: 'run_command', args: { CommandLine: 'npm run dev', IsDaemon: true } } },
      { settings: { enabled: true, cacheKeepAlive: true }, statSize: () => 180_000 }
    ),
    { decision: 'allow' }
  );
  // Small session or disabled setting is untouched
  assert.deepEqual(
    evaluateCacheKeepAliveHook(payload, { settings: { enabled: true, cacheKeepAlive: true }, statSize: () => 12_000 }),
    { decision: 'allow' }
  );
  assert.deepEqual(
    runKeepAliveHook(JSON.stringify(payload), 'PreToolUse', { settings: { enabled: true, cacheKeepAlive: false }, statSize: () => 180_000 }),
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
  const service = {
    forkConversation() {},
    async getCascadeTrajectory() {
      return { trajectory: { steps: trajSteps, generatorMetadatas: genMetas } };
    },
    async sendUserCascadeMessage(p) {
      sentPayloads.push(structuredClone(p));
      if (p.items?.[0]?.chunk?.value === 'Reply OK only. Do not call any tools.') {
        trajSteps = [
          ...trajSteps,
          { metadata: { index: 2 }, step: { case: 'userInput' } },
          { metadata: { index: 3 }, step: { case: 'plannerResponse' } }
        ];
        genMetas = [{ usage: { inputTokens: 1500, cacheReadTokens: 88500 } }];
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
});
