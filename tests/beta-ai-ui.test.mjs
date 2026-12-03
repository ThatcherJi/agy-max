import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import { evaluateCacheKeepAliveState } from '../lib/cache.mjs';

const betaAiSource = readFileSync(new URL('../packages/chat-flow/native-beta-ai.js', import.meta.url), 'utf8');
const panelsSource = readFileSync(new URL('../lib/native-panels.js', import.meta.url), 'utf8');
const prismPanelsSource = readFileSync(new URL('../lib/prism-panels.js', import.meta.url), 'utf8');
const nativeUiSource = readFileSync(new URL('../lib/native-ui.js', import.meta.url), 'utf8');

function createMiniDom() {
  const listeners = new Map();
  const makeEl = (tag = 'div', attrs = {}) => {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: {},
      className: attrs.class || '',
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: true,
      _text: '',
      get textContent() {
        if (this.childNodes.length === 0) return this._text;
        return this.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children.length = 0;
        this.childNodes.length = 0;
      },
      get firstChild() { return this.childNodes[0] || null; },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.childNodes.indexOf(this);
        return idx >= 0 ? (this.parentElement.childNodes[idx + 1] || null) : null;
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? (this.parentElement.children[idx + 1] || null) : null;
      },
      setAttribute(k, v) {
        if (k === 'class') this.className = String(v);
        attrMap.set(k, String(v));
      },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      hasAttribute(k) { return attrMap.has(k); },
      removeAttribute(k) { attrMap.delete(k); },
      appendChild(child) {
        if (child.parentElement) child.remove();
        child.parentElement = this;
        child.ownerDocument = doc;
        child.isConnected = this.isConnected;
        this.childNodes.push(child);
        if (child.nodeType === 1) this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!ref) return this.appendChild(child);
        if (child.parentElement) child.remove();
        child.parentElement = this;
        child.ownerDocument = doc;
        child.isConnected = this.isConnected;
        const cIdx = this.childNodes.indexOf(ref);
        if (cIdx >= 0) this.childNodes.splice(cIdx, 0, child);
        else this.childNodes.push(child);
        if (child.nodeType === 1) {
          const eIdx = this.children.indexOf(ref);
          if (eIdx >= 0) this.children.splice(eIdx, 0, child);
          else this.children.push(child);
        }
        return child;
      },
      removeChild(child) {
        const ci = this.childNodes.indexOf(child);
        if (ci >= 0) this.childNodes.splice(ci, 1);
        const ei = this.children.indexOf(child);
        if (ei >= 0) this.children.splice(ei, 1);
        child.parentElement = null;
        child.isConnected = false;
        return child;
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
        this.isConnected = false;
      },
      contains(other) {
        for (let cur = other; cur; cur = cur.parentElement) {
          if (cur === this) return true;
        }
        return false;
      },
      matches(sel) {
        return String(sel).split(',').map(s => s.trim()).filter(Boolean).some(part => matchSingle(this, part));
      },
      closest(sel) {
        for (let cur = this; cur; cur = cur.parentElement) {
          if (cur.nodeType === 1 && cur.matches(sel)) return cur;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = node => {
          for (const ch of node.children) {
            if (ch.matches(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn) {
        if (!this._ev) this._ev = new Map();
        if (!this._ev.has(type)) this._ev.set(type, []);
        this._ev.get(type).push(fn);
      },
      dispatchEvent(evt) {
        const list = this._ev?.get(evt.type) || [];
        for (const fn of list) fn(evt);
        return true;
      }
    };
    return el;
  };

  function matchSimpleAtom(el, atom) {
    if (!atom) return false;
    if (atom === '*') return true;
    let rest = atom;
    const tagMatch = rest.match(/^[a-zA-Z0-9-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    for (const cls of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      const classes = String(el.className || '').split(/\s+/);
      if (!classes.includes(cls[1])) return false;
    }
    for (const attr of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:(\*=|=)"([^"]*)")?\]/g)) {
      const [, name, op, val] = attr;
      if (!op) {
        if (!el.hasAttribute(name)) return false;
      } else if (op === '=') {
        if (el.getAttribute(name) !== val) return false;
      } else if (op === '*=') {
        if (!String(el.getAttribute(name) || '').includes(val)) return false;
      }
    }
    return true;
  }

  function matchSingle(el, part) {
    if (part.includes(' ')) {
      const segs = part.split(/\s+/).filter(Boolean);
      if (!matchSimpleAtom(el, segs.at(-1))) return false;
      let cur = el.parentElement;
      for (let i = segs.length - 2; i >= 0; i--) {
        while (cur && !matchSimpleAtom(cur, segs[i])) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    return matchSimpleAtom(el, part);
  }

  const head = makeEl('head');
  const body = makeEl('body');
  const doc = {
    head,
    body,
    documentElement: makeEl('html'),
    activeElement: null,
    createElement: tag => makeEl(tag),
    createTextNode: value => ({ nodeType: 3, nodeValue: String(value ?? ''), parentElement: null, remove() {} }),
    querySelectorAll: sel => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    querySelector: sel => head.querySelector(sel) || body.querySelector(sel),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    fire(type, evt) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    }
  };
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  return { doc, makeEl };
}

test('native-beta-ai translates thinking blocks without touching responses, and suppresses ghost text when inline image chips or convo-drop are active', async () => {
  const { doc, makeEl } = createMiniDom();
  const ctx = vm.createContext({ document: doc, console, setTimeout, clearTimeout });
  vm.runInContext(betaAiSource, ctx);

  // Build conversation view with 1 user turn, 1 agent response + thinking collapsible, and 1 composer
  const convView = makeEl('div', { 'data-testid': 'conversation-view' });
  const userStep = makeEl('div', { 'data-testid': 'user-input-step' });
  const userBubble = makeEl('div', { 'data-testid': 'user-message-bubble' });
  userBubble.textContent = '帮我检查代理模块';
  userStep.appendChild(userBubble);

  const agentResp = makeEl('div', { 'data-testid': 'agent-response' });
  const thinkWrap = makeEl('div');
  const thinkTrigger = makeEl('button', { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' });
  thinkTrigger.textContent = 'Thought for 3s';
  const thinkBody = makeEl('div');
  const thinkMd = makeEl('div', { 'data-markdown-root': 'true' });
  const thinkP = makeEl('p');
  thinkP.textContent = 'Checking proxy socket state before retrying.';
  thinkMd.appendChild(thinkP);
  thinkBody.appendChild(thinkMd);
  thinkWrap.appendChild(thinkTrigger);
  thinkWrap.appendChild(thinkBody);

  const answerText = makeEl('div', { 'data-testid': 'planner-response-text' });
  answerText.textContent = '代理模块检查完毕。';
  agentResp.appendChild(thinkWrap);
  agentResp.appendChild(answerText);

  const composerCard = makeEl('div', { class: 'surface-composer-card' });
  const editorWrap = makeEl('div', { 'data-testid': 'agent-input-box' });
  const editor = makeEl('div', { contenteditable: 'true', role: 'textbox' });
  editorWrap.appendChild(editor);
  composerCard.appendChild(editorWrap);

  convView.appendChild(userStep);
  convView.appendChild(agentResp);
  convView.appendChild(composerCard);
  doc.body.appendChild(convView);

  let opts = {
    enabled: true,
    language: 'zh-CN',
    betaThinkingTranslate: true,
    betaThinkingEngine: 'free',
    betaThinkingDisplay: 'replace',
    betaThinkingTrigger: 'auto',
    betaComposerPredict: true,
    betaAiModel: 'prov_1::gpt-4o-mini'
  };
  let running = true;
  let insertedByAdapter = '';
  const rpcCalls = [];

  const ctrl = ctx.__agyBetaAi.mountBetaAi({
    document: doc,
    window: { getComputedStyle: () => ({ display: 'block', fontSize: '14px' }), setTimeout, clearTimeout },
    adapter: { setComposerText(_target, text) { insertedByAdapter = text; editor.textContent = text; } },
    options: () => opts,
    currentId: () => 'conv-1',
    isTurnRunning: () => running,
    request: async (method, payload) => {
      rpcCalls.push({ method, payload });
      if (method === 'beta.translateThinking') {
        ctx.__agyBetaTranslateDelta?.(payload.reqId, '正在检查代理嵌套状态…');
        return { ok: true, text: '正在重试前检查代理套接字状态。', engineUsed: 'free' };
      }
      if (method === 'beta.predictIntent') {
        return { ok: true, suggestion: '顺便把单元测试跑一下' };
      }
      return { ok: true };
    }
  });

  // Wait for async translation RPC
  await new Promise(r => setTimeout(r, 25));

  // Stylesheet includes studio placeholder suppression rule
  const styleText = doc.head.children[0]?.textContent || '';
  assert.ok(styleText.includes('[data-placeholder]::after{opacity:0!important;content:none!important}'));

  // Thinking block is translated, while agent final response is completely untouched
  const translatedRoot = thinkBody.querySelector('[data-agy-translate-root="thinking"]');
  assert.ok(translatedRoot, 'expected thinking translation root');
  assert.ok(translatedRoot.textContent.includes('正在重试前检查代理套接字状态。'));
  assert.equal(thinkBody.children[0], translatedRoot, 'translation must sit above the host-capped original');
  assert.equal(translatedRoot.children[0].className, 'agy-beta-translate-bar', 'controls stay visible at the top');
  assert.equal(answerText.textContent, '代理模块检查完毕。');

  // Guard 1: If an inline image chip is inside editor, finishing turn MUST NOT show ghost text
  const chip = makeEl('span', { class: 'agy-inline-img-chip' });
  chip.textContent = '图片 1';
  editor.appendChild(chip);
  running = false;
  ctrl.sync();
  await new Promise(r => setTimeout(r, 25));
  assert.equal(doc.body.querySelector('[data-testid="agy-composer-ghost-text"]'), null);

  // Guard 2: Remove chip, trigger user-focus prediction -> mounts ghost text -> Tab accepts via adapter without auto-sending
  chip.remove();
  doc.activeElement = editor;
  doc.fire('pointerdown', { button: 0, target: editor, isTrusted: true });
  await new Promise(r => setTimeout(r, 25));
  const ghost = doc.body.querySelector('[data-testid="agy-composer-ghost-text"]');
  assert.ok(ghost, 'expected ghost overlay on empty composer');
  assert.equal(ghost.getAttribute('data-agy-ghost-phase'), 'ready');
  assert.ok(ghost.textContent.includes('顺便把单元测试跑一下'));

  let prevented = false;
  doc.fire('keydown', {
    key: 'Tab',
    target: editor,
    isTrusted: true,
    preventDefault() { prevented = true; },
    stopPropagation() {}
  });
  assert.equal(prevented, true);
  assert.equal(insertedByAdapter, '顺便把单元测试跑一下');
  assert.equal(doc.body.querySelector('[data-testid="agy-composer-ghost-text"]'), null);

  ctrl.dispose();
  assert.equal(thinkBody.querySelector('[data-agy-translate-root="thinking"]'), null);
});

test('activity rows translate in one batch, stay idle without new text, and restore when the sub-toggle is off', async () => {
  const { doc, makeEl } = createMiniDom();
  const ctx = vm.createContext({ document: doc, console, setTimeout, clearTimeout });
  vm.runInContext(betaAiSource, ctx);

  const convView = makeEl('div', { 'data-testid': 'conversation-view' });
  const stepPlan = makeEl('div', { 'data-testid': 'step-plan' });
  const stepItem = makeEl('div', { 'data-testid': 'step-plan-item' });
  const stepSpan = makeEl('span', { title: 'Run the unit tests' });
  stepSpan.textContent = 'Run the unit tests';
  stepItem.appendChild(stepSpan);
  stepPlan.appendChild(stepItem);
  const cmdBtn = makeEl('button', { 'aria-expanded': 'false' });
  const cmdSpan = makeEl('span', { class: 'truncate', title: 'npm test' });
  cmdSpan.textContent = 'Ran npm test';
  cmdBtn.appendChild(cmdSpan);
  convView.appendChild(stepPlan);
  convView.appendChild(cmdBtn);
  doc.body.appendChild(convView);

  const opts = {
    enabled: true,
    language: 'zh-CN',
    betaThinkingTranslate: true,
    betaActivityTranslate: true,
    betaThinkingEngine: 'free',
    betaThinkingDisplay: 'replace',
    betaThinkingTrigger: 'auto',
    betaComposerPredict: false
  };
  const batchCalls = [];
  const ctrl = ctx.__agyBetaAi.mountBetaAi({
    document: doc,
    window: { getComputedStyle: () => ({ display: 'block' }), setTimeout, clearTimeout },
    options: () => opts,
    currentId: () => 'conv-1',
    isTurnRunning: () => false,
    request: async (method, payload) => {
      if (method === 'beta.translateBatch') {
        batchCalls.push(payload.texts);
        return { ok: true, results: payload.texts.map(t => ({ text: `zh:${t}`, cached: false, skipped: false })) };
      }
      return { ok: true };
    }
  });
  const settle = () => new Promise(r => setTimeout(r, 25));
  await settle();

  assert.equal(stepSpan.textContent, 'zh:Run the unit tests');
  assert.equal(cmdSpan.textContent, 'zh:Ran npm test');
  assert.equal(JSON.stringify(batchCalls), JSON.stringify([['Run the unit tests', 'Ran npm test']]), 'both rows share one batch');

  ctrl.sync();
  await settle();
  assert.equal(batchCalls.length, 1, 'nothing new appeared, so no request');

  opts.betaActivityTranslate = false;
  ctrl.sync();
  await settle();
  assert.equal(stepSpan.textContent, 'Run the unit tests', 'original text restored when the sub-toggle is off');
  assert.equal(cmdSpan.textContent, 'Ran npm test');
  assert.equal(stepSpan.getAttribute('data-agy-activity-src'), null);

  opts.betaActivityTranslate = true;
  ctrl.sync();
  await settle();
  assert.equal(stepSpan.textContent, 'zh:Run the unit tests', 're-enabling reuses the memo without a request');
  assert.equal(batchCalls.length, 1);

  opts.betaThinkingTranslate = false;
  cmdSpan.textContent = 'Ran git status';
  ctrl.sync();
  await settle();
  assert.equal(batchCalls.length, 1, 'thinking translation off means zero requests');

  ctrl.dispose();
  assert.equal(stepSpan.getAttribute('data-agy-activity-src'), null);
});

test('Settings & Page persist tab memory in localStorage, render 4-protocol AI provider settings with zero middle dots, and native-ui pins Overview & renders Md3WavyBar', async () => {
  const storage = new Map();
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };

  // State-capable mini React harness for panels testing
  let states = [];
  let cursor = 0;
  const h = (type, props, ...children) => ({
    type,
    props: props || {},
    children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false)
  });
  const R = {
    Fragment: Symbol('Fragment'),
    createElement: h,
    useState(init) {
      const idx = cursor++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      const set = next => { states[idx] = typeof next === 'function' ? next(states[idx]) : next; };
      return [states[idx], set];
    },
    useEffect() {},
    useRef: v => ({ current: v }),
    useMemo: fn => fn(),
    useId: () => 'id-1',
    useSyncExternalStore: (_sub, get) => get()
  };
  const renderTree = (Comp, props = {}) => {
    cursor = 0;
    const node = Comp(props);
    return expand(node);
  };
  const expand = node => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      return expand(node.type({ ...(node.props || {}), children: node.children }));
    }
    return { ...node, children: (node.children || []).map(expand) };
  };
  const collectText = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join(' ');
    return (node.children || []).map(collectText).join(' ');
  };
  const findByTestId = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) { const f = findByTestId(item, id); if (f) return f; }
      return null;
    }
    if (node.props?.['data-testid'] === id) return node;
    for (const ch of node.children || []) {
      const f = findByTestId(ch, id);
      if (f) return f;
    }
    return null;
  };

  const SimpleWrap = ({ children, ...rest }) => h('div', rest, ...(Array.isArray(children) ? children : [children]));
  const panelCtx = vm.createContext({
    React: R,
    localStorage,
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, style: {}, setAttribute() {}, remove() {} }) },
    HC: SimpleWrap, IC: SimpleWrap, JC: SimpleWrap, KC: SimpleWrap, GC: SimpleWrap,
    Uy: ({ children, ...p }) => h('button', p, ...(Array.isArray(children) ? children : [children])),
    XP: p => h('input', { type: 'checkbox', ...p }),
    UP: ({ label, description, rightElement, ...p }) => h('div', p, label, description, rightElement),
    TP: SimpleWrap, VP: SimpleWrap,
    dq: ({ name }) => h('span', null, name),
    k0: SimpleWrap, Sy: SimpleWrap,
    kT: SimpleWrap, lT: SimpleWrap, mT: SimpleWrap, nT: SimpleWrap
  });
  vm.runInContext(prismPanelsSource, panelCtx);
  vm.runInContext(panelsSource, panelCtx);

  let curOpts = {
    enabled: true,
    language: 'zh-CN',
    sessionSearch: true,
    composerQuota: true,
    composerQuotaWindow: 'auto',
    composerIndicatorTone: 'muted',
    composerIndicatorCompact: true,
    pinOverview: true,
    betaThinkingTranslate: true,
    betaThinkingEngine: 'free',
    betaThinkingDisplay: 'bilingual',
    betaThinkingTrigger: 'auto',
    betaComposerPredict: true
  };
  const changes = [];
  const makePanels = () => panelCtx.__agyPanels({
    t: s => s,
    version: '1.4.3',
    defaults: curOpts,
    hasModuleCenter: true,
    hasModule: () => true,
    activeModuleCount: () => 8,
    modules: () => [],
    options: () => curOpts,
    state: () => ({ contextWindow: { maxTokens: 200000 } }),
    dashboard: () => null,
    account: () => null,
    estimates: () => [],
    settingsError: () => '',
    change: patch => { changes.push(patch); curOpts = { ...curOpts, ...patch }; },
    loadDashboard: async () => {},
    betaProviders: () => [{ id: 'prov_1', name: 'My Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', models: ['claude-3-5-haiku'] }],
    subscribe: () => () => {},
    revision: () => 1
  });

  // 1. Page & Settings remember last active tab across fresh instances via localStorage
  storage.set('agy-max:page-tab', 'settings');
  storage.set('agy-max:settings-cat', 'thought');
  states = [];
  const p1 = makePanels();
  const pageTree = renderTree(p1.Page);
  assert.ok(findByTestId(pageTree, 'agy-beta-ai-settings'), 'restored settings -> thought (AI Assist) directly from localStorage');
  assert.ok(findByTestId(pageTree, 'agy-ai-providers-list'), 'rendered saved Anthropic provider row');
  assert.equal(collectText(pageTree).includes('\u00b7'), false, 'must never contain middle dot separator');

  // Telemetry category exposes quiet/compact composer controls & quota window selector (cache moved to 'context')
  storage.set('agy-max:settings-cat', 'telemetry');
  states = [];
  const p2 = makePanels();
  const telTree = renderTree(p2.Settings);
  assert.ok(findByTestId(telTree, 'agy-setting-row-composerIndicatorTone'));
  assert.ok(findByTestId(telTree, 'agy-setting-row-composerIndicatorCompact'));
  assert.ok(findByTestId(telTree, 'agy-setting-row-composerQuota'));
  assert.ok(findByTestId(telTree, 'agy-setting-row-composerQuotaWindow'));
  assert.equal(findByTestId(telTree, 'agy-setting-row-composerCachePill'), null);

  // Dedicated 'context' category ('上下文与缓存') unifies cache warmth, Page-1 prefixLock, keep-alive thresholds, and contextLimit
  storage.set('agy-max:settings-cat', 'context');
  states = [];
  const pCtx = makePanels();
  const ctxCatTree = renderTree(pCtx.Settings);
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-composerCachePill'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-prefixLock'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheKeepAlive'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheKeepAliveMinTokens'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheKeepAliveMaxPings'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheKeepAliveMaxSessions'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheHotCompactMinTokens'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-cacheHotCompactMaxSessions'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-contextLimit'));
  assert.ok(findByTestId(ctxCatTree, 'agy-setting-row-actualMaxTokens'));
  assert.equal(collectText(ctxCatTree).includes('\u00b7'), false);

  // Numeric inputs pre-fill defaults and commit custom values (including 0 for off).
  const quotaInput = findByTestId(ctxCatTree, 'agy-cache-keepalive-min-quota-percent');
  assert.equal(quotaInput.props.defaultValue, '15');
  quotaInput.props.onBlur({ target: { value: '0' } });
  assert.equal(curOpts.cacheKeepAliveMinQuotaPercent, 0);
  const minInput = findByTestId(ctxCatTree, 'agy-cache-keepalive-min-tokens');
  const pingsInput = findByTestId(ctxCatTree, 'agy-cache-keepalive-max-pings');
  const maxSessInput = findByTestId(ctxCatTree, 'agy-cache-keepalive-max-sessions');
  const compactInput = findByTestId(ctxCatTree, 'agy-cache-hot-compact-min-tokens');
  const compactSessInput = findByTestId(ctxCatTree, 'agy-cache-hot-compact-max-sessions');
  assert.equal(minInput.props.defaultValue, '150');
  assert.equal(pingsInput.props.defaultValue, '3');
  assert.equal(maxSessInput.props.defaultValue, '5');
  assert.equal(compactInput.props.defaultValue, '280');
  assert.equal(compactSessInput.props.defaultValue, '5');
  minInput.props.onBlur({ target: { value: '185' } });
  assert.equal(curOpts.cacheKeepAliveMinTokens, 185000);
  pingsInput.props.onBlur({ target: { value: '4' } });
  assert.equal(curOpts.cacheKeepAliveMaxPings, 4);
  maxSessInput.props.onBlur({ target: { value: '8' } });
  assert.equal(curOpts.cacheKeepAliveMaxSessions, 8);
  compactInput.props.onBlur({ target: { value: '0' } });
  assert.equal(curOpts.cacheHotCompactMinTokens, 0);
  compactSessInput.props.onBlur({ target: { value: '60' } });
  assert.equal(curOpts.cacheHotCompactMaxSessions, 60);
  compactSessInput.props.onBlur({ target: { value: '0' } });
  assert.equal(curOpts.cacheHotCompactMaxSessions, 0);

  // Renamed 'beta' category ('数据') no longer holds contextLimit
  storage.set('agy-max:settings-cat', 'beta');
  states = [];
  const pBeta = makePanels();
  const betaCatTree = renderTree(pBeta.Settings);
  assert.equal(findByTestId(betaCatTree, 'agy-setting-row-contextLimit'), null);

  // 2. Verify native-ui.js pinOverview narrow-window breakpoint override & Md3WavyBar quota trigger
  let overviewBp = 'small';
  const callbacks = new Map();
  const mounted = [];
  const customizeTrigger = { isConnected: true, parentElement: { insertBefore(m) { m.isConnected = true; } } };
  const overviewPanel = {
    isConnected: true,
    insertBefore() {},
    querySelector: s => (s === '[data-testid="overview-panel-customize-trigger"]' ? customizeTrigger : null)
  };
  const composerCard = { isConnected: true, parentElement: { insertBefore(m) { m.isConnected = true; } }, nextSibling: null, querySelector: () => null };
  const modelTrigger = { isConnected: true, textContent: 'Gemini 4 Carbon', closest: s => (s === '.surface-composer-card' ? composerCard : null) };
  const uiDoc = {
    readyState: 'complete',
    title: 'Antigravity',
    head: { append() {} },
    body: {},
    documentElement: {
      style: { setProperty() {}, removeProperty() {} },
      toggleAttribute() {},
      removeAttribute() {}
    },
    createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    addEventListener(type, fn) {
      if (!callbacks.has(type)) callbacks.set(type, []);
      callbacks.get(type).push(fn);
    },
    querySelector(sel) {
      if (sel === '[data-testid="overview-panel"]') return overviewPanel;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-testid="model-selector-trigger"]') return [modelTrigger];
      return [];
    }
  };
  const uiCtx = vm.createContext({
    document: uiDoc,
    window: { addEventListener() {} },
    location: { pathname: '/c/conv-pin', search: '' },
    navigator: { userAgent: 'Antigravity/2.35.2' },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController, URL, URLSearchParams, queueMicrotask, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    React: { createElement: h, Fragment: R.Fragment, useState: v => [typeof v === 'function' ? v() : v, () => {}], useEffect() {}, useId: () => 'id-1', useSyncExternalStore: (_s, g) => g() },
    __agyDashboard: {
      cacheObservation: () => ({
        model: 'Gemini 4 Carbon',
        lastRequestAtMs: Date.now() - 40_000,
        ageMs: 40_000,
        totalInputTokens: 90_000,
        hitPercent: 96.5,
        assumedWindowMs: 900_000,
        remainingMs: 860_000,
        ttlSource: 'learned',
        ttlSamples: 4,
        dropAttribution: {
          cause: 'prefix_changed',
          gapMs: 45_000,
          prevHit: 95,
          curHit: 0,
          prevModel: 'Gemini 4 Carbon',
          curModel: 'Gemini 4 Carbon'
        },
        estimated: true
      }),
      evaluateCacheKeepAliveState: () => ({
        stage: 'warm',
        windowMs: 900_000,
        ttlSource: 'learned',
        dropAttribution: {
          cause: 'prefix_changed',
          gapMs: 45_000,
          prevHit: 95,
          curHit: 0,
          prevModel: 'Gemini 4 Carbon',
          curModel: 'Gemini 4 Carbon'
        },
        remainingMs: 860_000,
        percent: 95.6,
        hitPercent: 96.5,
        pingCount: 2,
        maxPings: 5,
        compactedDone: false,
        pausedForTurn: false,
        tripReason: '',
        eligible: true,
        action: 'none'
      }),
      verifyKeepAlivePingResult: () => ({ ok: true, tripReason: '', hitPercent: 96.5 })
    },
    ReactDOM: {
      createRoot(mount) {
        const rec = { mount, tree: null };
        mounted.push(rec);
        return { render(el) { rec.tree = el; }, unmount() {} };
      }
    },
    HC: SimpleWrap, IC: SimpleWrap, JC: SimpleWrap, KC: SimpleWrap, GC: SimpleWrap,
    Uy: ({ children, ...p }) => h('button', p, ...(Array.isArray(children) ? children : [children])),
    dq: ({ name }) => h('span', null, name),
    k0: SimpleWrap, Sy: SimpleWrap,
    __agyNativeDefaults: DEFAULT_SETTINGS,
    __agyInitialSettings: {
      enabled: true,
      pinOverview: true,
      composerQuota: true,
      composerQuotaWindow: 'auto',
      composerIndicatorTone: 'muted',
      composerIndicatorCompact: true
    },
    __agyNativeAdapter: {
      wrap: el => el,
      installPage: () => true,
      composerCascadeId: () => 'conv-pin',
      overview: () => ({
        cascadeId: 'conv-pin',
        hostMounted: true,
        presentation: 'docked',
        breakpoint: overviewBp,
        isPanelVisible: false,
        setBreakpoint(nextBp) { overviewBp = nextBp; }
      }),
      service: () => ({
        retrieveUserQuotaSummary: async () => ({
          response: {
            groups: [{
              displayName: 'Gemini Models',
              buckets: [
                { bucketId: 'gemini-5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.72 } },
                { bucketId: 'gemini-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0.18 } }
              ]
            }]
          }
        })
      })
    },
    __agyPowertoolsHost(raw) {
      const req = JSON.parse(raw);
      queueMicrotask(() => uiCtx.__agyPowertoolsReceive(req.id, req.method === 'settings.get'
        ? uiCtx.__agyInitialSettings
        : { conversationId: 'conv-pin', contextWindow: { usedPercent: 91, categories: [], usedTokens: 185000 }, telemetry: { latestTps: 88, tps: 60, totalTokens: 123456 }, costUsd: 1, turns: [],
            requests: [{ tps: 40, model: 'Gemini 4 Carbon', timestampMs: 1 }, { tps: null }, { tps: 52 }, { tps: 88 }] }));
    }
  });
  vm.runInContext(nativeUiSource, uiCtx);
  await new Promise(r => setTimeout(r, 30));

  // pinOverview promoted narrow 'small' breakpoint to 'medium' and mounted OverviewPinButton
  assert.equal(overviewBp, 'medium');
  const pinMount = mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'overview-pin');
  assert.ok(pinMount, 'expected overview-pin button root');
  const pinRendered = expand(pinMount.tree);
  assert.equal(findByTestId(pinRendered, 'agy-overview-pin-btn')?.props['aria-pressed'], true);

  // Composer strip rendered muted + compact indicators AND auto-selected lower weekly quota (18%) with Md3WavyBar
  const ringMount = mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'ring');
  assert.ok(ringMount, 'expected composer under-strip root');
  const stripTree = expand(ringMount.tree);
  assert.ok(findByTestId(stripTree, 'agy-cache-pill-trigger'), 'rendered composer thermal cache pill');
  assert.ok(findByTestId(stripTree, 'agy-cache-popover'), 'rendered cache warmth popover');
  assert.ok(findByTestId(stripTree, 'agy-cache-pop-desc'), 'rendered plain-language implicit cache explanation');
  const ttlMeta = findByTestId(stripTree, 'agy-cache-ttl-meta');
  assert.ok(ttlMeta, 'rendered calibrated TTL metadata row');
  assert.equal(ttlMeta.props['data-ttl-source'], 'learned');
  const dropCard = findByTestId(stripTree, 'agy-cache-drop-attribution');
  assert.ok(dropCard, 'rendered cache-drop attribution notice');
  assert.equal(dropCard.props['data-drop-cause'], 'prefix_changed');
  assert.equal(findByTestId(stripTree, 'agy-cache-keepalive-status'), null, 'no keep-alive status when cacheKeepAlive is disabled');
  assert.equal(findByTestId(stripTree, 'agy-cache-keepalive-toggle'), null, 'no settings toggle inside status popover');
  assert.equal(findByTestId(stripTree, 'agy-cache-pop-config'), null, 'no settings selects inside status popover');
  const ctxTrigger = findByTestId(stripTree, 'agy-context-ring-trigger');
  assert.equal(ctxTrigger.props['data-indicator-tone'], 'muted');
  assert.equal(ctxTrigger.props['data-indicator-compact'], 'true');
  assert.equal(ctxTrigger.props.style.color, undefined, 'muted mode suppresses red/yellow warning color');

  const quotaTrigger = findByTestId(stripTree, 'agy-composer-quota-trigger');
  assert.ok(quotaTrigger, 'expected composer quota trigger');
  assert.equal(quotaTrigger.props['data-window'], 'weekly');
  assert.equal(quotaTrigger.props['data-percent'], '18');
  assert.ok(findByTestId(stripTree, 'agy-md3-wavy-bar'), 'expected Material 3 wavy quota bar inside popover');
  assert.ok(findByTestId(stripTree, 'agy-composer-quota-win-picker'), 'expected independent window picker inside popover');
  assert.ok(findByTestId(stripTree, 'agy-throughput-sparkline'), 'expected recent speed sparkline in session stats');
  assert.ok(findByTestId(stripTree, 'agy-spark-avg-line'), 'expected dashed average line');

  uiCtx.__agyPowertools.dispose();

  // Dual-ring window: one trigger shows 5h (outer) and weekly (inner) with both percentages.
  delete uiCtx.__agyPowertools;
  mounted.length = 0;
  uiCtx.__agyDashboard.evaluateCacheKeepAliveState = evaluateCacheKeepAliveState;
  const manualCompacts = [];
  uiCtx.__agyNativeAdapter.isConversationIdleForKeepAlive = () => true;
  uiCtx.__agyNativeAdapter.sendBackgroundCompact = async cid => { manualCompacts.push(cid); return { ok: true }; };
  uiCtx.__agyInitialSettings = { ...uiCtx.__agyInitialSettings, cacheKeepAlive: true, cacheKeepAliveMinQuotaPercent: 25, composerQuotaWindow: 'both', composerIndicatorTone: 'semantic', composerIndicatorCompact: false, tokenUnit: 'zh', currency: 'CNY' };
  vm.runInContext(nativeUiSource, uiCtx);
  await new Promise(r => setTimeout(r, 30));
  const dualStrip = expand(mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'ring').tree);
  assert.ok(findByTestId(dualStrip, 'agy-cache-keepalive-status'), 'rendered foreground keep-alive status when cacheKeepAlive is enabled');
  assert.equal(findByTestId(dualStrip, 'agy-cache-relay-relaunch-btn'), null, 'no relay relaunch button: keep-alive never reroutes the client');
  const dualTrigger = findByTestId(dualStrip, 'agy-composer-quota-trigger');
  assert.equal(dualTrigger.props['data-window'], 'both');
  assert.equal(dualTrigger.props['data-percent'], '18', 'percent stays the lower window for compatibility');
  assert.match(dualTrigger.props['aria-label'], /72% \/ 18%/);
  assert.ok(findByTestId(dualStrip, 'agy-dual-quota-ring'), 'expected concentric dual ring');
  const allText = node => node == null || node === false ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(allText).join(' ') : allText(node.children);
  const statsText = allText(dualStrip);
  assert.equal(findByTestId(dualStrip, 'agy-cache-pill-trigger').props['data-cache-stage'], 'warm');
  assert.match(findByTestId(dualStrip, 'agy-cache-pill-trigger').props.style.color, /--success/);
  assert.match(allText(findByTestId(dualStrip, 'agy-cache-status-banner')), /25%/);
  const manual = findByTestId(dualStrip, 'agy-cache-compact-now-btn');
  assert.equal(manual.props.disabled, false);
  manual.props.onClick();
  assert.deepEqual(manualCompacts, ['conv-pin']);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(statsText, /12\.3万/, 'Chinese token unit');
  assert.match(statsText, /¥6\.70/, 'CNY at the fallback rate until the live rate arrives');
  uiCtx.__agyPowertools.dispose();

});

test('Settings enforces two-step confirmation on reset and supports cross-category keyword search', () => {
  const storage = new Map([['agy-max:settings-cat', 'telemetry']]);
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v))
  };
  let states = [];
  let cursor = 0;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(c => c != null && c !== false) });
  const R = {
    createElement: h,
    Fragment: ({ children }) => children,
    useState(init) {
      const idx = cursor++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], v => { states[idx] = typeof v === 'function' ? v(states[idx]) : v; }];
    },
    useSyncExternalStore: (_s, g) => g(),
    useEffect() {},
    useRef: v => ({ current: v })
  };
  const expand = node => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type({ ...(node.props || {}), children: node.children }));
    return { ...node, children: (node.children || []).map(expand) };
  };
  const renderTree = (Comp, props = {}) => { cursor = 0; return expand(Comp(props)); };
  const findByTestId = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) { const f = findByTestId(item, id); if (f) return f; }
      return null;
    }
    if (node.props?.['data-testid'] === id) return node;
    for (const ch of node.children || []) { const f = findByTestId(ch, id); if (f) return f; }
    return null;
  };
  const SimpleWrap = ({ children, ...rest }) => h('div', rest, ...(Array.isArray(children) ? children : [children]));
  const panelCtx = vm.createContext({
    React: R,
    localStorage,
    setTimeout,
    clearTimeout,
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, style: {}, setAttribute() {}, remove() {} }) },
    HC: SimpleWrap, IC: SimpleWrap, JC: SimpleWrap, KC: SimpleWrap, GC: SimpleWrap,
    Uy: ({ children, ...p }) => h('button', p, ...(Array.isArray(children) ? children : [children])),
    XP: p => h('input', { type: 'checkbox', ...p }),
    UP: ({ label, description, rightElement, ...p }) => h('div', p, label, description, rightElement),
    TP: SimpleWrap, VP: SimpleWrap,
    dq: ({ name }) => h('span', null, name),
    k0: SimpleWrap, Sy: SimpleWrap,
    kT: SimpleWrap, lT: SimpleWrap, mT: SimpleWrap, nT: SimpleWrap
  });
  vm.runInContext(prismPanelsSource, panelCtx);
  vm.runInContext(panelsSource, panelCtx);

  const defaults = { enabled: true, language: 'zh-CN', keepOverviewOpen: true, proxyEnabled: false, composerQuota: false };
  let curOpts = { ...defaults, composerQuota: true };
  const changes = [];
  const panels = panelCtx.__agyPanels({
    t: s => s,
    version: '1.4.3',
    defaults,
    hasModuleCenter: true,
    hasModule: () => true,
    activeModuleCount: () => 8,
    modules: () => [],
    options: () => curOpts,
    state: () => ({ contextWindow: { maxTokens: 200000 } }),
    dashboard: () => null,
    account: () => null,
    estimates: () => [],
    settingsError: () => '',
    change: patch => { changes.push(patch); curOpts = { ...curOpts, ...patch }; },
    loadDashboard: async () => {},
    betaProviders: () => [],
    subscribe: () => () => {},
    revision: () => 1
  });

  // 1. Two-step reset confirmation prevents accidental one-click wipe
  let tree = renderTree(panels.Settings);
  const resetBtn1 = findByTestId(tree, 'agy-settings-reset-btn');
  assert.ok(resetBtn1);
  assert.equal(resetBtn1.props['data-confirm'], undefined);
  resetBtn1.props.onClick();
  assert.equal(changes.length, 0, 'first click must only arm confirmation');

  tree = renderTree(panels.Settings);
  assert.equal(findByTestId(tree, 'agy-settings-reset-btn').props['data-confirm'], 'true');
  const cancelBtn = findByTestId(tree, 'agy-settings-reset-cancel');
  assert.ok(cancelBtn, 'armed state should show cancel button');
  cancelBtn.props.onClick();
  assert.equal(changes.length, 0, 'canceling reset must not apply defaults');

  tree = renderTree(panels.Settings);
  assert.equal(findByTestId(tree, 'agy-settings-reset-btn').props['data-confirm'], undefined);
  findByTestId(tree, 'agy-settings-reset-btn').props.onClick();
  tree = renderTree(panels.Settings);
  findByTestId(tree, 'agy-settings-reset-btn').props.onClick();
  assert.equal(changes.length, 1, 'second click confirms and restores defaults');
  assert.deepEqual(JSON.parse(JSON.stringify(changes[0])), defaults);

  // 2. Typing into settings search expands across categories (excluding About release notes)
  tree = renderTree(panels.Settings);
  const searchInput = findByTestId(tree, 'agy-settings-search');
  assert.ok(searchInput);
  searchInput.props.onChange({ target: { value: '代理' } });
  tree = renderTree(panels.Settings);
  assert.equal(findByTestId(tree, 'agy-settings-sections').props['data-searching'], 'true');
  assert.ok(findByTestId(tree, 'agy-setting-row-proxyEnabled'), 'cross-category search exposes proxy section');
  assert.ok(findByTestId(tree, 'agy-setting-row-keepOverviewOpen'), 'cross-category search exposes display section');
  assert.equal(findByTestId(tree, 'agy-setting-row-project'), null, 'search excludes About updates card');
  const findNode = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const item of node) { const f = findNode(item, pred); if (f) return f; } return null; }
    if (pred(node)) return node;
    for (const ch of node.children || []) { const f = findNode(ch, pred); if (f) return f; }
    return null;
  };
  const providersWrap = findNode(tree, n => String(n.props?.['data-agy-settings-section'] || '').includes('自定义供应商'));
  assert.ok(providersWrap && findByTestId(providersWrap, 'agy-ai-providers-section'), 'providers block is a searchable section so search can hide it');
  assert.ok(findByTestId(tree, 'agy-settings-search-clear'));

  // Escape clears search back to active category
  findByTestId(tree, 'agy-settings-search').props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  tree = renderTree(panels.Settings);
  assert.equal(findByTestId(tree, 'agy-settings-sections').props['data-searching'], undefined);
  assert.equal(findByTestId(tree, 'agy-setting-row-proxyEnabled'), null);

  // 3. DOM search filter accurately matches multi-token queries, hides non-matching rows/sections, and resets cleanly
  const makeEl = (attrs = {}, textContent = '', children = []) => {
    const map = new Map(Object.entries(attrs));
    return {
      children,
      textContent,
      getAttribute: k => map.get(k) ?? null,
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: k => map.delete(k),
      querySelector: sel => {
        if (sel === '.agy-card') return children.find(c => c.getAttribute('class') === 'agy-card') || null;
        if (sel === '[data-testid^="agy-setting-row-"]') return children.find(c => String(c.getAttribute('data-testid') || '').startsWith('agy-setting-row-')) || null;
        return null;
      }
    };
  };
  const rowBell = makeEl({ 'data-testid': 'agy-setting-row-sidebarFocusBell' }, '侧栏运行中会话铃铛 展开优先事项');
  const rowTint = makeEl({ 'data-testid': 'agy-setting-row-userBubbleTint' }, '用户消息气泡着色 气泡底色');
  const cardDisplay = makeEl({ class: 'agy-card' }, '', [rowBell, rowTint]);
  const secDisplay = makeEl({ 'data-agy-settings-section': '界面与显示' }, '', [cardDisplay]);

  const rowProxy = makeEl({ 'data-testid': 'agy-setting-row-proxyEnabled' }, '启用本地代理 HTTP SOCKS5');
  const cardProxy = makeEl({ class: 'agy-card' }, '', [rowProxy]);
  const secProxy = makeEl({ 'data-agy-settings-section': '网络代理' }, '', [cardProxy]);

  const allNodes = [secDisplay, cardDisplay, rowBell, rowTint, secProxy, cardProxy, rowProxy];
  const mockRoot = {
    querySelectorAll: sel => {
      if (sel === '[data-agy-search-hidden="1"]') return allNodes.filter(n => n.getAttribute('data-agy-search-hidden') === '1');
      if (sel === '[data-agy-settings-section]') return [secDisplay, secProxy];
      return [];
    }
  };

  assert.equal(panels.applySettingsSearchDom(mockRoot, '侧栏 铃铛'), 1);
  assert.equal(rowBell.getAttribute('data-agy-search-hidden'), null);
  assert.equal(rowTint.getAttribute('data-agy-search-hidden'), '1');
  assert.equal(secDisplay.getAttribute('data-agy-search-hidden'), null);
  assert.equal(secProxy.getAttribute('data-agy-search-hidden'), '1');

  assert.equal(panels.applySettingsSearchDom(mockRoot, '不存在的关键词xyz'), 0);
  assert.equal(secDisplay.getAttribute('data-agy-search-hidden'), '1');
  assert.equal(secProxy.getAttribute('data-agy-search-hidden'), '1');

  assert.equal(panels.applySettingsSearchDom(mockRoot, ''), null);
  assert.equal(allNodes.every(n => n.getAttribute('data-agy-search-hidden') == null), true);
});

test('Inline Codex-style quota ring mounts beside model-selector-trigger with pure SVG ring, portal tooltip, and no duplicate under-strip trigger', async () => {
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(c => c != null && c !== false) });
  const R = { createElement: h, Fragment: ({ children }) => children };
  const SimpleWrap = ({ children, ...p }) => h('div', p, ...(Array.isArray(children) ? children : [children]));
  const expand = node => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type({ ...(node.props || {}), children: node.children }));
    return { ...node, children: (node.children || []).map(expand) };
  };
  const findByTestId = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) { const f = findByTestId(item, id); if (f) return f; }
      return null;
    }
    if (node.props?.['data-testid'] === id) return node;
    return findByTestId(node.children || [], id);
  };
  const collectNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const item of node) collectNodes(item, pred, out); return out; }
    if (pred(node)) out.push(node);
    for (const c of node.children || []) collectNodes(c, pred, out);
    return out;
  };
  const collectText = node => {
    if (node == null || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join(' ');
    return collectText(node.children || []);
  };

  const mounted = [];
  const leftControls = {
    isConnected: true,
    children: [],
    insertBefore(m) { m.isConnected = true; this.children.push(m); },
    contains: el => el === modelTrigger
  };
  const composerCard = {
    isConnected: true,
    parentElement: { insertBefore(m) { m.isConnected = true; } },
    nextSibling: null,
    querySelector: () => null
  };
  leftControls.parentElement = composerCard;
  const modelTrigger = {
    isConnected: true,
    textContent: 'Gemini 4 Neon Extra High',
    parentElement: leftControls,
    nextSibling: null,
    closest: s => (s === '.surface-composer-card' ? composerCard : null)
  };
  const uiDoc = {
    readyState: 'complete',
    title: 'Antigravity',
    head: { append() {} },
    body: {},
    documentElement: {
      style: { setProperty() {}, removeProperty() {} },
      toggleAttribute() {},
      removeAttribute() {}
    },
    createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: sel => (sel === '[data-testid="model-selector-trigger"]' ? [modelTrigger] : [])
  };
  const resetFutureSec = Math.floor((Date.now() + 2 * 3600 * 1000) / 1000);
  const uiCtx = vm.createContext({
    document: uiDoc,
    window: { addEventListener() {} },
    getComputedStyle: el => (el === leftControls ? { display: 'flex', flexDirection: 'row' } : { display: 'block', flexDirection: 'column' }),
    location: { pathname: '/c/conv-inline-quota', search: '' },
    navigator: { userAgent: 'Antigravity/2.36.0' },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController, URL, URLSearchParams, queueMicrotask, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    React: { createElement: h, Fragment: R.Fragment, useState: v => [typeof v === 'function' ? v() : v, () => {}], useEffect() {}, useId: () => 'q1', useSyncExternalStore: (_s, g) => g() },
    __agyDashboard: { cacheObservation: () => null },
    ReactDOM: {
      createRoot(mount) {
        const rec = { mount, tree: null };
        mounted.push(rec);
        return { render(el) { rec.tree = el; }, unmount() {} };
      }
    },
    HC: SimpleWrap, IC: SimpleWrap, JC: SimpleWrap, KC: SimpleWrap, GC: SimpleWrap,
    Uy: ({ children, ...p }) => h('button', p, ...(Array.isArray(children) ? children : [children])),
    dq: ({ name }) => h('span', null, name),
    k0: SimpleWrap, Sy: SimpleWrap,
    __agyNativeDefaults: DEFAULT_SETTINGS,
    __agyInitialSettings: {
      enabled: true,
      composerQuota: true,
      composerQuotaWindow: 'auto',
      composerIndicatorTone: 'semantic'
    },
    __agyNativeAdapter: {
      wrap: el => el,
      installPage: () => true,
      composerCascadeId: () => 'conv-inline-quota',
      service: () => ({
        retrieveUserQuotaSummary: async () => ({
          response: {
            groups: [{
              displayName: 'Gemini Models',
              buckets: [
                { bucketId: 'gemini-5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.78 }, resetTime: { seconds: resetFutureSec, nanos: 0 } },
                { bucketId: 'gemini-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0.92 } }
              ]
            }, {
              displayName: 'Claude/GPT Models',
              buckets: [
                { bucketId: 'claude-5h', window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
                { bucketId: 'claude-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0.95 } }
              ]
            }]
          }
        })
      })
    },
    __agyPowertoolsHost(raw) {
      const req = JSON.parse(raw);
      queueMicrotask(() => uiCtx.__agyPowertoolsReceive?.(req.id, req.method === 'settings.get'
        ? uiCtx.__agyInitialSettings
        : { conversationId: 'conv-inline-quota', contextWindow: { usedPercent: 35, categories: [] }, telemetry: { latestTps: 65 }, turns: [] }));
    }
  });
  vm.runInContext(nativeUiSource, uiCtx);
  await new Promise(r => setTimeout(r, 30));

  const inlineMount = mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'composer-quota');
  assert.ok(inlineMount, 'expected inline composer-quota root beside model-selector-trigger');
  assert.ok(leftControls.children.includes(inlineMount.mount), 'inline quota mount must insert into left flex controls');

  const inlineTree = expand(inlineMount.tree);
  const trigger = findByTestId(inlineTree, 'agy-composer-quota-trigger');
  assert.ok(trigger, 'expected inline quota trigger button');
  assert.equal(trigger.props['data-placement'], 'composer-inline');
  assert.equal(trigger.props['data-percent'], '78');
  assert.equal(trigger.props['data-window'], '5h');
  assert.equal(trigger.props['data-tone-level'], 'normal');
  assert.equal(trigger.props['data-tooltip-id'], 'agy-quota-tip-q1');
  assert.ok(String(trigger.props['data-tip'] || '').includes('78%'), 'tooltip data-tip should include remaining %');

  // Verify pure Codex Kc0j SVG ring geometry (2 circles with pathLength=100, no inner lightning path)
  const svgs = collectNodes(trigger, n => n.type === 'svg');
  assert.equal(svgs.length, 1);
  const circles = collectNodes(svgs[0], n => n.type === 'circle');
  const paths = collectNodes(svgs[0], n => n.type === 'path');
  assert.equal(circles.length, 2, 'Codex ring uses exactly track + progress circles');
  assert.equal(paths.length, 0, 'Codex ring omits inner lightning path');
  assert.equal(circles[1].props.pathLength, 100);
  assert.equal(circles[1].props.strokeDashoffset, 22);

  // Portal tooltip & animated Bezier wavy bar popover are rendered cleanly
  const tipNode = findByTestId(inlineTree, 'agy-composer-quota-tooltip');
  assert.ok(tipNode, 'expected portal tooltip content');
  assert.ok(collectText(tipNode).includes('78%'));

  const activeGroup = findByTestId(inlineTree, 'agy-composer-quota-group-0');
  const inactiveGroup = findByTestId(inlineTree, 'agy-composer-quota-group-1');
  assert.equal(activeGroup?.props['data-active'], 'true');
  assert.equal(inactiveGroup?.props['data-active'], 'false');

  const trackedBucket = findByTestId(inlineTree, 'agy-composer-quota-bucket-0-5h');
  const secondaryBucket = findByTestId(inlineTree, 'agy-composer-quota-bucket-0-weekly');
  assert.equal(trackedBucket?.props['data-tracked'], 'true', 'auto mode should mark the tracked lower bucket');
  assert.equal(secondaryBucket?.props['data-tracked'], undefined);

  const trackedBar = findByTestId(trackedBucket, 'agy-md3-wavy-bar');
  assert.equal(trackedBar?.props['data-percent'], '78');
  assert.equal(trackedBar?.props['data-active'], 'true');
  assert.equal(trackedBar?.props['data-animated'], 'true');
  assert.equal(trackedBar?.props['data-tracked'], 'true');
  const trackedSvg = collectNodes(trackedBar, n => n.type === 'svg')[0];
  assert.equal(trackedSvg?.props.preserveAspectRatio, 'xMinYMid meet', 'wave SVG must preserve exact aspect ratio');
  const trackedPath = collectNodes(trackedSvg, n => n.type === 'path')[0];
  assert.ok(String(trackedPath?.props.d || '').includes(' Q ') && String(trackedPath?.props.d || '').includes(' T '), 'wave should use smooth periodic Bezier curves');
  assert.equal(collectNodes(trackedBar, n => n.type === 'circle').length, 0, 'must not render colliding end stop-dot');
  assert.equal(collectNodes(trackedBar, n => n.props?.className === 'agy-wavy-rest').length, 1);

  const fullInactiveBar = findByTestId(findByTestId(inlineTree, 'agy-composer-quota-bucket-1-5h'), 'agy-md3-wavy-bar');
  assert.equal(fullInactiveBar?.props['data-percent'], '100');
  assert.equal(fullInactiveBar?.props['data-active'], 'false');
  assert.equal(fullInactiveBar?.props['data-animated'], 'false');
  assert.equal(collectNodes(fullInactiveBar, n => n.props?.className === 'agy-wavy-rest').length, 0, '100% bar should omit remainder track');

  const highInactiveBar = findByTestId(findByTestId(inlineTree, 'agy-composer-quota-bucket-1-weekly'), 'agy-md3-wavy-bar');
  assert.equal(highInactiveBar?.props['data-percent'], '95');
  assert.equal(collectNodes(highInactiveBar, n => n.props?.className === 'agy-wavy-rest').length, 1);
  assert.equal(collectNodes(highInactiveBar, n => n.type === 'circle').length, 0);

  // Bottom action row removes accidental underline and uses full-row pill styling
  const openBtn = findByTestId(inlineTree, 'agy-composer-quota-open-tab');
  assert.ok(String(openBtn?.props.className || '').includes('agy-qpop-footer-btn'));
  assert.equal(openBtn?.props.style?.textDecoration, 'none');

  // Under-strip must NOT render a duplicate quota trigger when inline ring is mounted
  const underMount = mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'ring');
  assert.ok(underMount);
  const underTree = expand(underMount.tree);
  assert.equal(findByTestId(underTree, 'agy-composer-quota-trigger'), null, 'must not duplicate quota trigger in under-strip');

  uiCtx.__agyPowertools.dispose();

  // Dual-ring window also applies to the inline ring.
  delete uiCtx.__agyPowertools;
  mounted.length = 0;
  uiCtx.__agyInitialSettings = { ...uiCtx.__agyInitialSettings, composerQuotaWindow: 'both' };
  vm.runInContext(nativeUiSource, uiCtx);
  await new Promise(r => setTimeout(r, 30));
  const dualInline = expand(mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'composer-quota').tree);
  const dualInlineTrigger = findByTestId(dualInline, 'agy-composer-quota-trigger');
  assert.equal(dualInlineTrigger.props['data-window'], 'both');
  assert.ok(findByTestId(dualInline, 'agy-dual-quota-ring'), 'inline dual ring');
  assert.match(String(dualInlineTrigger.props['data-tip']), /5h 78% · /);
  uiCtx.__agyPowertools.dispose();
});

test('composer quota popover automatically force-refreshes each time it opens and deduplicates in-flight refreshes', async () => {
  const h = (type, props, ...children) => {
    const flat = children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined);
    return { type, props: { ...(props || {}), children: flat }, children: flat };
  };
  const Fragment = Symbol('Fragment');
  const SimpleWrap = ({ children }) => children;
  const hookStore = new Map();
  let curHooks = [];
  let hookIdx = 0;
  let capturedHcProps = [];
  const expandStateful = (node, pathKey = 'root') => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((c, idx) => expandStateful(c, `${pathKey}[${idx}]`));
    if (typeof node.type === 'function') {
      const key = `${pathKey}:${node.type.name || 'anon'}`;
      if (!hookStore.has(key)) hookStore.set(key, []);
      curHooks = hookStore.get(key);
      hookIdx = 0;
      return expandStateful(node.type(node.props || {}), key);
    }
    return { ...node, children: (node.children || []).map((c, idx) => expandStateful(c, `${pathKey}.${idx}`)) };
  };
  const findByTestId = (n, id) => {
    if (!n || typeof n !== 'object') return null;
    if (Array.isArray(n)) return n.map(c => findByTestId(c, id)).find(Boolean) || null;
    if (n.props?.['data-testid'] === id) return n;
    return (n.children || []).map(c => findByTestId(c, id)).find(Boolean) || null;
  };

  const quotaCalls = [];
  let quotaFraction = 0.86;
  let holdNext = false;
  let releasePending = null;
  const mounted = [];
  const leftControls = {
    isConnected: true,
    children: [],
    insertBefore(m) { m.isConnected = true; this.children.push(m); },
    contains: el => el === modelTrigger
  };
  const composerCard = {
    isConnected: true,
    parentElement: { insertBefore(m) { m.isConnected = true; } },
    nextSibling: null,
    querySelector: () => null
  };
  leftControls.parentElement = composerCard;
  const modelTrigger = {
    isConnected: true,
    textContent: 'Gemini 4 Neon',
    parentElement: leftControls,
    nextSibling: null,
    closest: s => (s === '.surface-composer-card' ? composerCard : null)
  };
  const uiDoc = {
    readyState: 'complete',
    title: 'Antigravity',
    head: { append() {} },
    body: {},
    documentElement: {
      style: { setProperty() {}, removeProperty() {} },
      toggleAttribute() {},
      removeAttribute() {}
    },
    createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: sel => (sel === '[data-testid="model-selector-trigger"]' ? [modelTrigger] : [])
  };
  const uiCtx = vm.createContext({
    document: uiDoc,
    window: { addEventListener() {}, removeEventListener() {} },
    getComputedStyle: el => (el === leftControls ? { display: 'flex', flexDirection: 'row' } : { display: 'block', flexDirection: 'column' }),
    location: { pathname: '/c/conv-quota-auto', search: '' },
    navigator: { userAgent: 'Antigravity/2.36.0' },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController, URL, URLSearchParams, queueMicrotask, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    React: {
      createElement: h,
      Fragment,
      useState(init) {
        const i = hookIdx++;
        if (!(i in curHooks)) curHooks[i] = typeof init === 'function' ? init() : init;
        const hooks = curHooks;
        return [hooks[i], v => { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; }];
      },
      useRef(init) {
        const i = hookIdx++;
        if (!(i in curHooks)) curHooks[i] = { current: init };
        return curHooks[i];
      },
      useEffect(fn) {
        const i = hookIdx++;
        if (!(i in curHooks)) { curHooks[i] = true; fn(); }
      },
      useId: () => 'qauto',
      useSyncExternalStore: (_s, g) => g()
    },
    __agyDashboard: { cacheObservation: () => null },
    ReactDOM: {
      createRoot(mount) {
        const rec = { mount, tree: null };
        mounted.push(rec);
        return { render(el) { rec.tree = el; }, unmount() {} };
      }
    },
    HC: props => { capturedHcProps.push(props); return props.children; },
    IC: SimpleWrap, JC: SimpleWrap, KC: SimpleWrap, GC: SimpleWrap,
    Uy: ({ children, ...p }) => h('button', p, ...(Array.isArray(children) ? children : [children])),
    dq: ({ name, className }) => h('span', { className }, name),
    k0: SimpleWrap, Sy: SimpleWrap,
    __agyNativeDefaults: DEFAULT_SETTINGS,
    __agyInitialSettings: { enabled: true, composerQuota: true, composerQuotaWindow: 'auto', composerIndicatorTone: 'semantic' },
    __agyNativeAdapter: {
      wrap: el => el,
      installPage: () => true,
      composerCascadeId: () => 'conv-quota-auto',
      service: () => ({
        retrieveUserQuotaSummary: arg => {
          quotaCalls.push({ forceRefresh: Boolean(arg?.forceRefresh) });
          const buildReply = () => ({
            response: {
              groups: [{
                displayName: 'Gemini Models',
                buckets: [{ bucketId: 'gemini-5h', window: '5h', remaining: { case: 'remainingFraction', value: quotaFraction } }]
              }]
            }
          });
          if (holdNext) {
            holdNext = false;
            return new Promise(resolve => { releasePending = () => resolve(buildReply()); });
          }
          return Promise.resolve(buildReply());
        }
      })
    },
    __agyPowertoolsHost(raw) {
      const req = JSON.parse(raw);
      queueMicrotask(() => uiCtx.__agyPowertoolsReceive?.(req.id, req.method === 'settings.get'
        ? uiCtx.__agyInitialSettings
        : { conversationId: 'conv-quota-auto', contextWindow: { usedPercent: 20, categories: [] }, telemetry: {}, turns: [] }));
    }
  });

  vm.runInContext(nativeUiSource, uiCtx);
  await new Promise(r => setTimeout(r, 30));
  const inlineMount = mounted.find(m => m.mount.dataset.agyPowertoolsRoot === 'composer-quota');
  assert.ok(inlineMount);

  capturedHcProps = [];
  let tree = expandStateful(inlineMount.tree);
  const baseCalls = quotaCalls.length;
  assert.equal(quotaCalls.filter(c => c.forceRefresh).length, 0, 'closed popover must not force-refresh');
  assert.equal(capturedHcProps[0].open, false);

  // Opening the popover immediately force-refreshes, spins icon, and deduplicates overlapping opens
  quotaFraction = 0.72;
  holdNext = true;
  capturedHcProps[0].onOpenChange(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(quotaCalls.length, baseCalls + 1);
  assert.equal(quotaCalls.at(-1).forceRefresh, true);

  capturedHcProps = [];
  tree = expandStateful(inlineMount.tree);
  const busyBtn = findByTestId(tree, 'agy-composer-quota-refresh');
  assert.equal(busyBtn.props.disabled, true);
  assert.equal(busyBtn.children[0].props.className, 'animate-spin');
  capturedHcProps[0].onOpenChange(true);
  await Promise.resolve();
  assert.equal(quotaCalls.length, baseCalls + 1, 'in-flight refresh must deduplicate');

  releasePending();
  await new Promise(r => setTimeout(r, 30));
  capturedHcProps = [];
  tree = expandStateful(inlineMount.tree);
  assert.equal(findByTestId(tree, 'agy-composer-quota-refresh').props.disabled, false);
  assert.equal(findByTestId(tree, 'agy-composer-quota-trigger').props['data-percent'], '72');

  // Closing does not refresh; reopening triggers another fresh forceRefresh
  capturedHcProps[0].onOpenChange(false);
  await Promise.resolve();
  assert.equal(quotaCalls.length, baseCalls + 1);

  quotaFraction = 0.64;
  capturedHcProps = [];
  expandStateful(inlineMount.tree);
  capturedHcProps[0].onOpenChange(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(quotaCalls.length, baseCalls + 2);
  assert.equal(quotaCalls.at(-1).forceRefresh, true);
  tree = expandStateful(inlineMount.tree);
  assert.equal(findByTestId(tree, 'agy-composer-quota-trigger').props['data-percent'], '64');

  uiCtx.__agyPowertools.dispose();
});

test('native-beta-ai pauses doc.body MutationObserver when betaThinkingTranslate is off and gates wasRunningByConv on betaComposerPredict', () => {
  const { doc } = createMiniDom();
  let observeCount = 0;
  let disconnectCount = 0;
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; }
    observe() { observeCount++; }
    disconnect() { disconnectCount++; }
  }
  const ctx = vm.createContext({
    document: doc,
    MutationObserver: FakeMutationObserver,
    console,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(betaAiSource, ctx);

  let opts = {
    enabled: true,
    language: 'zh-CN',
    betaThinkingTranslate: false,
    betaComposerPredict: false
  };
  let isTurnRunningCalls = 0;
  const ctrl = ctx.__agyBetaAi.mountBetaAi({
    document: doc,
    window: { MutationObserver: FakeMutationObserver, getComputedStyle: () => ({ display: 'block' }), setTimeout, clearTimeout },
    options: () => opts,
    currentId: () => 'conv-idle',
    isTurnRunning: () => { isTurnRunningCalls++; return true; },
    request: async () => ({ ok: true })
  });

  // With both features off: observer must NOT attach and isTurnRunning must NOT be polled
  assert.equal(observeCount, 0);
  assert.equal(isTurnRunningCalls, 0);

  // Turning on betaComposerPredict only: still does NOT attach doc.body MutationObserver, DOES poll running state
  opts = { ...opts, betaComposerPredict: true };
  ctrl.sync();
  assert.equal(observeCount, 0);
  assert.equal(isTurnRunningCalls, 1);

  // Turning on betaThinkingTranslate attaches observer; turning it back off disconnects it
  opts = { ...opts, betaThinkingTranslate: true };
  ctrl.sync();
  assert.equal(observeCount, 1);
  assert.equal(disconnectCount, 0);

  opts = { ...opts, betaThinkingTranslate: false };
  ctrl.sync();
  assert.equal(disconnectCount, 1);

  // Dead betaAiProvider option must be absent from native-beta-ai source
  assert.equal(betaAiSource.includes('betaAiProvider'), false);

  ctrl.dispose();
});
