import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { interceptWorkbenchMainScript, patchWorkbenchScript } from '../lib/workbench-resource.mjs';
import { contextSnapshot, normalizeLiveContextUsage } from '../lib/context.mjs';
import {
  COLD_START_WINDOW_MS,
  markColdStartConnected,
  maybeReopenColdStart,
  parseDarwinPsOutput,
  parseWin32CimJson
} from '../lib/cold-start-reopen.mjs';
import { readDatabase } from '../lib/database.mjs';
import { toZhTw } from '../lib/zh-tw.mjs';

test('workbench-resource patches /main.js menu serializer, Appearance seeds, and live summary, with continueRequest fallback', async () => {
  const sampleBundle = [
    'const dSeed={background:"#070708",foreground:"#FFFFFF",primary:"#2F71E3"};',
    'const lSeed={background:"#FFFFFF",foreground:"#0A0A0C",primary:"#2F75C3"};',
    'function applyTheme(m,custom){let vals=presets[m].includes(sel[m]??"")?buildPreset(custom,m):custom??{};commitTheme(a,b,c,vals);}',
    'function ser(a,b,c="cmi"){return a.map((d,f)=>{f=d.id||`${c}-${f}`;d.onClick&&b.set(f,d.onClick);var g={id:f,label:d.label,enabled:true};return g;})}',
    'const row=e("span",{className:"text-muted-foreground truncate min-w-0"},children),dataTestId:"worked-for-collapsible",defaultExpanded:ex,isActive:running;'
  ].join('\n');

  const patched = patchWorkbenchScript(sampleBundle);
  assert.equal(patched.menuPatched, true);
  assert.equal(patched.darkPresetPatched, true);
  assert.equal(patched.liveSummaryPatched, true);
  assert.ok(patched.body.includes('globalThis.__agyLocalization?.menuLabel?.(d.id,d.label)??d.label'));
  assert.ok(patched.body.includes('globalThis.__agyOpticsPaletteCanvas?.[0]'));
  assert.ok(patched.body.includes('globalThis.__agyOpticsPaletteCanvas?.[1]'));
  assert.ok(patched.body.includes('"data-agy-live-summary":running?"":void 0'));

  // Graceful skip when bundle signatures do not match a future client version
  const unknown = patchWorkbenchScript('console.log("future bundle");');
  assert.equal(unknown.body, 'console.log("future bundle");');
  assert.equal(unknown.menuPatched, false);
  assert.equal(unknown.darkPresetPatched, false);

  // interceptWorkbenchMainScript fulfills patched script with Cache-Control: no-store
  const calls = [];
  const okClient = {
    async send(method, params) {
      calls.push({ method, params });
      if (method === 'Fetch.getResponseBody') {
        return { body: Buffer.from(sampleBundle, 'utf8').toString('base64'), base64Encoded: true };
      }
      return {};
    }
  };
  const fulfilled = await interceptWorkbenchMainScript(okClient, {
    requestId: 'req-1',
    request: { url: 'https://127.0.0.1:51234/main.js', method: 'GET' },
    responseStatusCode: 200,
    responseHeaders: [{ name: 'Content-Length', value: '999' }, { name: 'Content-Type', value: 'application/javascript' }]
  }, 'https://127.0.0.1:51234/main.js');
  assert.equal(fulfilled, true);
  const fulfillCall = calls.find(c => c.method === 'Fetch.fulfillRequest');
  assert.ok(fulfillCall);
  assert.equal(fulfillCall.params.responseHeaders.some(h => /content-length/i.test(h.name)), false);
  assert.equal(fulfillCall.params.responseHeaders.some(h => h.name === 'Cache-Control' && h.value === 'no-store'), true);
  assert.equal(calls.some(c => c.method === 'Fetch.continueRequest'), false);

  // Error or unchanged script MUST call Fetch.continueRequest so page load never hangs
  const fallbackCalls = [];
  const errClient = {
    async send(method, params) {
      fallbackCalls.push({ method, params });
      if (method === 'Fetch.getResponseBody') throw new Error('body unavailable');
      return {};
    }
  };
  await assert.rejects(() => interceptWorkbenchMainScript(errClient, {
    requestId: 'req-2',
    request: { url: 'https://127.0.0.1:51234/main.js', method: 'GET' },
    responseStatusCode: 200
  }, 'https://127.0.0.1:51234/main.js'));
  assert.equal(fallbackCalls.some(c => c.method === 'Fetch.continueRequest' && c.params.requestId === 'req-2'), true);
});

test('opens the Max inspector in the native pane when the sidebar starts closed', () => {
  const actions = [];
  const reduxState = { sidePanel: {}, sidePanelV2: {} };
  const store = { getState: () => reduxState, dispatch: action => actions.push(action) };
  let visibleSlot = false;
  const config = { uiConfig: { views: [{ entrypoint: 3, path: '/sidebar' }, { entrypoint: 1, path: '/', title: 'Antigravity Max' }] } };
  const ext = {
    provider: { getState: () => [{ sidecarId: 'agy-max/inspector', baseUrl: 'http://127.0.0.1:5000', config }] },
    resolveSidecarUrl: (url, path) => `plugin://agy-max--inspector${new URL(path, url).pathname}`
  };
  let redesigned = true;
  const get = key => key === 'extensibility' ? ext : key === 'auxPaneComponent' ? { redesignEnabled: redesigned } : undefined;
  const source = { __reactFiber$fixture: { tag: 10, memoizedProps: { value: { getCache: new Map(), get } }, return: {
    tag: 10, memoizedProps: { value: { store } }
  } } };
  const context = vm.createContext({
    Map,
    location: { pathname: '/c/test-conversation' },
    document: { querySelector: selector => {
      if (selector.includes('Message input')) return source;
      if (selector.startsWith(':is(') && selector.endsWith(')[data-visible="true"]')) return visibleSlot ? {} : null;
      return null;
    } }
  });
  vm.runInContext(readFileSync(new URL('../lib/native-client.js', import.meta.url), 'utf8'), context);
  const open = context.__agyNativeAdapter.openMaxSidecarPane;
  assert.equal(open(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [
    { type: 'sidePanelV2/setContent', payload: { panelScope: { kind: 'cascadeId', cascadeId: 'test-conversation' },
      content: { type: 'sidecarView', sidecarView: { sidecarId: 'agy-max/inspector', path: '/', url: 'plugin://agy-max--inspector/', title: 'Antigravity Max' } },
      tabId: 'sidecar__agy-max/inspector__/', keepOpen: true } },
    { type: 'sidePanel/setSidePanelOpen', payload: { panelScope: { kind: 'cascadeId', cascadeId: 'test-conversation' }, isOpen: true } }
  ]);
  visibleSlot = true;
  assert.equal(open(), true);
  assert.equal(actions.length, 2);
  visibleSlot = false;
  redesigned = false;
  assert.equal(open(), true);
  assert.equal(actions[2].type, 'sidePanel/setContent');
  context.location.pathname = '/';
  assert.equal(open(), false, 'the caller can open the management page from Home');
});

test('native-i18n menuLabel allowlist, user-project submenu protection, Fiber slash-command descriptions, and Korean pack', () => {
  const styles = [];
  const descEl = {
    nodeType: 1,
    isConnected: true,
    attrs: new Map(),
    parentElement: null,
    closest: sel => (sel.includes('[role="option"]') ? optionRow : null),
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    hasAttribute(k) { return this.attrs.has(k); },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); }
  };
  const customSkillEl = {
    nodeType: 1,
    isConnected: true,
    attrs: new Map(),
    parentElement: null,
    closest: sel => (sel.includes('[role="option"]') ? customOptionRow : null),
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    hasAttribute(k) { return this.attrs.has(k); },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); }
  };
  const optionRow = {};
  const builtInFiber = {
    stateNode: null,
    memoizedProps: {
      item: {
        customDescription: 'Compact the conversation now (summarize history to free up the context window).',
        item: { scopeItem: { case: 'slashCommand', value: { info: { name: 'compact', type: 1 } } } }
      }
    },
    return: { stateNode: optionRow }
  };
  descEl.__reactFiber$abc = builtInFiber;
  descEl.parentElement = {};
  descEl.matches = sel => sel.includes('menu-option-description');
  const closest = descEl.closest;
  descEl.closest = sel => descEl.matches(sel) ? descEl : closest(sel);

  const customOptionRow = { __reactFiber$abc: null };
  const userSkillFiber = {
    stateNode: null,
    memoizedProps: {
      item: {
        customDescription: 'Compact the conversation now (summarize history to free up the context window).',
        item: { scopeItem: { case: 'slashCommand', value: { info: { name: 'compact', type: 1, definitionPath: '/Users/dev/.gemini/skills/custom/SKILL.md' } } } }
      }
    },
    return: { stateNode: customOptionRow }
  };
  customSkillEl.parentElement = { __reactFiber$abc: userSkillFiber };

  // User-named project inside context menu ("Archive") must NOT be translated
  const userProjMenuNode = {
    nodeType: 3,
    nodeValue: 'Archive',
    isConnected: true,
    parentElement: {
      nodeType: 1,
      isConnected: true,
      closest(sel) {
        if (sel.includes('context-menu-popup') || sel.includes('conversation-project-')) return this;
        return null;
      }
    }
  };

  const document = {
    nodeType: 9,
    head: { appendChild(el) { styles.push(el); } },
    body: {
      nodeType: 1,
      isConnected: true,
      closest: () => null,
      getAttribute: () => null,
      hasAttribute: () => false,
      setAttribute() {},
      removeAttribute() {},
      querySelectorAll: sel => (sel.includes('menu-option-description') ? [descEl, customSkillEl] : [])
    },
    createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
    createTreeWalker: () => {
      let done = false;
      return { nextNode: () => (done ? null : ((done = true), userProjMenuNode)) };
    },
    querySelectorAll: sel => (sel.includes('data-agy-command-description') ? [descEl, customSkillEl] : [])
  };

  let onMutations;
  const ctx = vm.createContext({
    document,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class { constructor(callback) { onMutations = callback; } observe() {} disconnect() {} },
    __agyToZhTw: toZhTw
  });
  ctx.globalThis = ctx;
  vm.runInContext(readFileSync(new URL('../packages/i18n/ja-locale.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(readFileSync(new URL('../packages/i18n/ko-locale.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(readFileSync(new URL('../packages/i18n/native-i18n.js', import.meta.url), 'utf8'), ctx);

  const loc = ctx.__agyLocalization;
  assert.equal(loc.menuLabel('copy', 'Copy'), '复制');
  assert.equal(loc.menuLabel('copy-image-address', 'Copy Image Address'), '复制图片地址');
  assert.equal(loc.menuLabel('message-timestamp', '3m ago'), '3 分钟前');
  assert.equal(loc.menuLabel('user-project-subitem-1', 'Open'), 'Open');
  assert.equal(loc.menuLabel('user-project-subitem-1', 'Archive'), 'Archive', 'Non-allowlisted menu item IDs must stay verbatim');
  assert.equal(userProjMenuNode.nodeValue, 'Archive', 'DOM menu item inside conversation-project-* must stay verbatim');

  assert.equal(descEl.getAttribute('data-agy-command-description'), '将会话历史压缩为摘要，腾出上下文空间。');
  assert.equal(customSkillEl.getAttribute('data-agy-command-description'), null, 'User skill with definitionPath must not be overwritten');

  descEl.removeAttribute('data-agy-command-description');
  onMutations([{ type: 'childList', target: {}, addedNodes: [descEl] }]);
  assert.equal(descEl.getAttribute('data-agy-command-description'), '将会话历史压缩为摘要，腾出上下文空间。');
  builtInFiber.pendingProps = { item: { item: { scopeItem: { case: 'recipe', value: {
    recipeId: 'btw', title: 'btw', description: 'New wording for a quick side question', systemPrompt: ''
  } } } } };
  onMutations([{ type: 'childList', target: descEl, addedNodes: [] }]);
  assert.equal(descEl.getAttribute('data-agy-command-description'), '发起侧边对话，不打断主对话。');
  descEl.removeAttribute('data-agy-command-description');
  const pickerInConversation = {
    nodeType: 1, getAttribute: () => null,
    closest: selector => selector.includes('[data-testid="conversation-view"]') ? {} : null,
    querySelectorAll: () => [descEl]
  };
  onMutations([{ type: 'childList', target: {}, addedNodes: [pickerInConversation] }]);
  assert.equal(descEl.getAttribute('data-agy-command-description'), '发起侧边对话，不打断主对话。');

  loc.apply('ko', false);
  assert.equal(loc.menuLabel('copy', 'Copy'), '복사');
  assert.equal(loc.menuLabel('message-timestamp', 'just now'), '방금');
  assert.equal(descEl.getAttribute('data-agy-command-description'), '기존 대화를 중단하지 않고 별도로 질문합니다.');
  assert.equal(ctx.__agyI18n.uiText('主题与排版', 'Theme & typography', 'ko'), '테마 및 글꼴');
  loc.apply('en', false);
  assert.equal(descEl.getAttribute('data-agy-command-description'), null);
});

test('contextSnapshot incorporates live contextWindowUsage.tokenGroups on Turn 0 and apportions against providerInputTokens', () => {
  const live = {
    estimatedTokensUsed: 50000,
    maxContextTokens: 200000,
    tokenGroups: [
      { name: 'System Prompt', numTokens: 12000 },
      { name: 'Skills', numTokens: 8000 },
      { name: 'Plugins', numTokens: 5000 },
      { name: 'Rules', numTokens: 3000 },
      { name: 'Tools', numTokens: 15000 },
      { name: 'Subagents', numTokens: 2000 },
      { name: 'Chat Messages', numTokens: 4000 }
    ]
  };
  const norm = normalizeLiveContextUsage(live);
  assert.equal(norm.categories.length, 8, '7 reported groups + 1 Unspecified remainder (1000 tok)');

  // Turn 0 (no generation row yet)
  const turn0 = contextSnapshot(null, 0, live);
  assert.equal(turn0.usedTokens, 50000);
  assert.equal(turn0.maxTokens, 200000);
  assert.equal(turn0.usedPercent, 25);
  assert.equal(turn0.source, 'client-estimate');
  assert.equal(turn0.categories.filter(c => c.key !== 'free').reduce((s, c) => s + c.tokens, 0), 50000);

  // Completed turn with authoritative providerInputTokens (e.g. 60,000)
  const gen = {
    providerInputTokens: 60000,
    context: { usedTokens: 48000, maxTokens: 200000, categories: [{ key: 'g0', label: 'System Prompt', tokens: 20000 }] }
  };
  const merged = contextSnapshot(gen, 0, live);
  assert.equal(merged.usedTokens, 60000);
  assert.equal(merged.source, 'provider-usage');
  const activeCats = merged.categories.filter(c => c.key !== 'free');
  assert.equal(activeCats.length, 8);
  assert.equal(activeCats.reduce((s, c) => s + c.tokens, 0), 60000);
});

test('cold-start-reopen enforces 12s window, argument safety, -psn stripping, and anti-loop cooldown stamp', () => {
  const bundles = ['/Applications/Antigravity.app'];
  const psPlain = '  4321 Wed Dec  2 03:00:05 2026 /Applications/Antigravity.app/Contents/MacOS/Antigravity -psn_0_123456';
  const hostPlain = parseDarwinPsOutput(psPlain, bundles);
  assert.equal(hostPlain.pid, 4321);
  assert.equal(hostPlain.debug, false);
  assert.equal(hostPlain.hasArguments, false, 'macOS LaunchServices -psn_0_* must not count as user arguments');

  const psWithFile = '  4322 Wed Dec  2 03:00:05 2026 /Applications/Antigravity.app/Contents/MacOS/Antigravity /Users/dev/project';
  assert.equal(parseDarwinPsOutput(psWithFile, bundles).hasArguments, true);

  const winHost = parseWin32CimJson(JSON.stringify({
    ProcessId: 888,
    ExecutablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe',
    CommandLine: '"C:\\Apps\\Antigravity\\Antigravity.exe"',
    StartedAtMs: 1_000_000
  }), 'C:\\Apps\\Antigravity\\Antigravity.exe');
  assert.equal(winHost.hasArguments, false);
  assert.equal(winHost.debug, false);

  const dir = mkdtempSync(join(tmpdir(), 'agy-cold-reopen-'));
  try {
    const dataDir = join(dir, 'data');
    const installDir = join(dir, 'install');
    mkdirSync(installDir, { recursive: true });
    const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999' };
    const startedAt = 1_000_000;
    let relaunchCalls = [];

    // Outside 12s window (>= 12_000ms) -> untouched
    const late = maybeReopenColdStart({
      dataDir,
      installDir,
      env,
      now: startedAt + COLD_START_WINDOW_MS + 50,
      inspectHost: () => ({ pid: 101, startedAt, key: '101/t0', debug: false, hasArguments: false }),
      relaunch: opts => { relaunchCalls.push(opts); return { scheduled: true }; }
    });
    assert.equal(late.reopened, false);
    assert.equal(late.reason, 'outside-cold-start-window');
    assert.equal(relaunchCalls.length, 0);

    // Within 12s plain cold start -> schedules gracefulOnly relaunch
    const ok = maybeReopenColdStart({
      dataDir,
      installDir,
      env,
      now: startedAt + 3500,
      inspectHost: () => ({ pid: 101, startedAt, key: '101/t0', debug: false, hasArguments: false }),
      relaunch: opts => { relaunchCalls.push(opts); return { scheduled: true }; }
    });
    assert.equal(ok.reopened, true);
    assert.equal(relaunchCalls.length, 1);
    assert.equal(relaunchCalls[0].gracefulOnly, true);
    assert.equal(relaunchCalls[0].expectedPid, 101);

    // Immediate repeat for same key or within blockedUntil cooldown -> suppressed
    const repeat = maybeReopenColdStart({
      dataDir,
      installDir,
      env,
      now: startedAt + 5000,
      inspectHost: () => ({ pid: 102, startedAt: startedAt + 4500, key: '102/t1', debug: false, hasArguments: false }),
      relaunch: opts => { relaunchCalls.push(opts); return { scheduled: true }; }
    });
    assert.equal(repeat.reopened, false);
    assert.equal(repeat.reason, 'cooldown');

    // markColdStartConnected clears blockedUntil while preserving last key
    markColdStartConnected(dataDir);
    const saved = JSON.parse(readFileSync(join(dataDir, 'cold-start-reopen.json'), 'utf8'));
    assert.equal(saved.key, '101/t0');
    assert.equal('blockedUntil' in saved, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readDatabase falls back to ?mode=ro&immutable=1 on checkpointed WAL database in read-only directory', async t => {
  if (process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)) {
    t.skip('POSIX non-root directory mode 0555 required');
    return;
  }
  const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite') || await import('node:sqlite');
  const root = mkdtempSync(join(tmpdir(), 'agy-ro-wal-'));
  // Older node:sqlite (e.g. 22.13.0) treats file: URIs as literal names, so the immutable fallback can't apply.
  const probePath = join(root, 'uri-probe.db');
  new DatabaseSync(probePath).close();
  try {
    new DatabaseSync(`${pathToFileURL(probePath).href}?mode=ro`, { readOnly: true }).close();
  } catch {
    rmSync(root, { recursive: true, force: true });
    t.skip('node:sqlite on this Node version does not accept file: URIs');
    return;
  }
  const convDir = join(root, 'conversations');
  mkdirSync(convDir, { recursive: true });
  const cid = '11111111-2222-3333-4444-555555555555';
  const dbPath = join(convDir, `${cid}.db`);
  try {
    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
      PRAGMA wal_checkpoint(TRUNCATE);
    `);
    seedDb.close();
    chmodSync(dbPath, 0o444);
    chmodSync(convDir, 0o555);

    // Confirm raw DatabaseSync fails without immutable=1 when reading page 1 on this exact setup
    assert.throws(() => {
      const raw = new DatabaseSync(dbPath, { readOnly: true });
      try { raw.prepare('SELECT idx, data FROM gen_metadata').all(); } finally { raw.close(); }
    }, /readonly database/i);

    let unavailableReason = '';
    const parsed = readDatabase(root, cid, { onUnavailable: r => { unavailableReason = r; } });
    assert.equal(unavailableReason, '');
    assert.ok(parsed && Array.isArray(parsed.generations));
  } finally {
    try { chmodSync(convDir, 0o755); } catch {}
    try { chmodSync(dbPath, 0o644); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

test('prism-optics supports Codex/Claude light-dark() palettes, fontSmoothing, composerBeamGlow, and canvas sync', () => {
  const styleNodes = [];
  const rootAttrs = new Map();
  const rootVars = new Map();
  const docEl = {
    nodeType: 1,
    classList: { contains: c => c === 'dark' },
    style: {
      setProperty(k, v) { rootVars.set(k, String(v)); },
      getPropertyValue(k) { return rootVars.get(k) || ''; },
      removeProperty(k) { rootVars.delete(k); }
    },
    setAttribute(k, v) { rootAttrs.set(k, String(v)); },
    getAttribute(k) { return rootAttrs.get(k) ?? null; },
    removeAttribute(k) { rootAttrs.delete(k); }
  };
  const doc = {
    documentElement: docEl,
    body: { nodeType: 1, classList: { contains: () => false }, matches: () => false, addEventListener() {} },
    head: { appendChild(el) { styleNodes.push(el); } },
    createElement: tag => ({
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {},
      setAttribute() {},
      remove() { this.removed = true; },
      textContent: ''
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController,
    setTimeout,
    clearTimeout
  });
  ctx.globalThis = ctx;
  vm.runInContext(readFileSync(new URL('../packages/optics/prism-optics.js', import.meta.url), 'utf8'), ctx);
  const optics = ctx.__agyCreateOptics({
    document: doc,
    window: ctx.window,
    options: () => ({
      enabled: true,
      themePalette: 'codex',
      fontSmoothing: false,
      motionLevel: 'standard',
      composerBeamGlow: true
    })
  });
  assert.deepEqual(Array.from(ctx.__agyOpticsPaletteCanvas), ['#FFFFFF', '#181818']);
  assert.equal(optics.getThemeVars()['--background'], '#181818');
  assert.equal(rootAttrs.get('data-agy-font-smoothing'), 'off');
  assert.equal(rootAttrs.get('data-agy-composer-glow'), '1');
  assert.ok(styleNodes[0].textContent.includes('light-dark(#FFFFFF,#181818)'));
  assert.ok(styleNodes[0].textContent.includes('-webkit-font-smoothing:auto!important'));
  assert.ok(styleNodes[0].textContent.includes('conic-gradient(from var(--agy-beam-angle) in oklab'));

  optics.sync({ enabled: true, themePalette: 'claude', fontSmoothing: true, motionLevel: 'off', composerBeamGlow: false });
  assert.deepEqual(Array.from(ctx.__agyOpticsPaletteCanvas), ['#F9F9F7', '#0B0B0B']);
  assert.equal(rootAttrs.has('data-agy-font-smoothing'), false);
  assert.equal(rootAttrs.has('data-agy-composer-glow'), false);

  optics.dispose();
  assert.equal(ctx.__agyOpticsPaletteCanvas, undefined);
});

