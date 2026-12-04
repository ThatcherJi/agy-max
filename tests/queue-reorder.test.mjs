import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const settle = () => new Promise(resolve => setImmediate(resolve));
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const CLIENT = read('../lib/native-client.js');
const SCRIPT = read('../packages/chat-flow/native-queue-reorder.js');

// ---------- UI script (fake DOM) ----------

function uiHarness({ rowCount = 3 } = {}) {
  const listeners = new Map();
  const calls = [];
  const notes = [];
  const rootAttrs = new Map();
  const styles = [];
  const head = { append: el => styles.push(el) };
  const bodyChildren = [];
  const makeEl = () => ({ style: {}, className: '', remove() { this.removed = true; }, append() {}, setAttribute() {}, removeAttribute() {} });
  const card = { nodeType: 1, isConnected: true, rows: [], getBoundingClientRect: () => ({ left: 0, right: 400, top: 0, bottom: rowCount * 30 }), querySelectorAll() { return this.rows; } };
  const rows = Array.from({ length: rowCount }, (_, index) => {
    const attrs = new Map();
    const row = {
      nodeType: 1, isConnected: true, dataset: { queuedMsgId: `m${index}` },
      getBoundingClientRect: () => ({ left: 0, right: 400, width: 400, top: index * 30, bottom: index * 30 + 28, height: 28 }),
      setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k), hasAttribute: k => attrs.has(k), getAttribute: k => attrs.get(k),
      closest(sel) {
        if (sel.includes('button,a,input')) return null;
        if (sel === '[data-queued-msg-id]') return row;
        if (sel === '[data-testid="queued-messages-card"]') return card;
        return null;
      },
      querySelector: () => null
    };
    return row;
  });
  card.rows = rows;
  rows[0].querySelector = () => ({ focus() {} });
  const button = { nodeType: 1, dataset: { queuedAction: 'delete' }, closest: sel => (sel.includes('button,a,input') ? button : sel === '[data-queued-msg-id]' ? rows[1] : sel.startsWith('button[data-queued-action]') ? button : null) };
  const document = {
    head, body: { append: el => bodyChildren.push(el) },
    documentElement: { setAttribute: (k, v) => rootAttrs.set(k, v), removeAttribute: k => rootAttrs.delete(k), hasAttribute: k => rootAttrs.has(k) },
    createElement: makeEl,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); }
  };
  const adapter = { async reorderQueuedMessages(c, args) { calls.push(args); return { ok: true }; } };
  const context = vm.createContext({ document, setTimeout, clearTimeout, Math, Array, Number, String });
  context.__agyNativeAdapter = adapter;
  vm.runInContext(SCRIPT, context);
  const api = context.__agyQueueReorder;
  const count = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  const fire = (type, event) => {
    const e = { button: 0, buttons: 1, isTrusted: true, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...event };
    for (const fn of [...(listeners.get(type) || [])]) fn(e);
    return e;
  };
  const enable = (enabled = true) => api.setOptions({ enabled, uiText: (zh, en) => en, notify: d => notes.push(d) });
  return { api, calls, notes, rows, card, button, rootAttrs, styles, bodyChildren, listeners, count, fire, enable, context, adapter };
}

test('pure reorder helpers move an index, find the gap and map it to the final index', () => {
  const { api } = uiHarness();
  assert.deepEqual(Array.from(api.moveItem(['a', 'b', 'c', 'd'], 3, 0)), ['d', 'a', 'b', 'c']);
  assert.deepEqual(Array.from(api.moveItem(['a', 'b', 'c', 'd'], 0, 2)), ['b', 'c', 'a', 'd']);
  assert.deepEqual(Array.from(api.moveItem(['a', 'b'], 1, 1)), ['a', 'b']);
  assert.deepEqual(Array.from(api.moveItem(['a', 'b'], 5, 0)), ['a', 'b']);
  const input = ['a', 'b', 'c'];
  api.moveItem(input, 0, 2);
  assert.deepEqual(input, ['a', 'b', 'c']);
  assert.equal(api.slotFor(5, [14, 44, 74]), 0);
  assert.equal(api.slotFor(50, [14, 44, 74]), 2);
  assert.equal(api.slotFor(500, [14, 44, 74]), 3);
  assert.equal(api.targetIndex(2, 0), 0);
  assert.equal(api.targetIndex(0, 3), 2);
  assert.equal(api.targetIndex(1, 2), 1);
});

test('setting off installs nothing and turning it off removes every handler, style and attribute', () => {
  const h = uiHarness();
  h.enable(false);
  assert.equal(h.count(), 0);
  assert.equal(h.styles.length, 0);
  assert.equal(h.rootAttrs.size, 0);
  h.enable(true);
  assert.equal(h.listeners.get('pointerdown').size, 1);
  assert.equal(h.listeners.get('keydown').size, 1);
  assert.equal(h.styles.length, 1);
  assert.equal(h.rootAttrs.has('data-agy-queue-reorder'), true);
  h.enable(true);
  assert.equal(h.count(), 2);
  h.enable(false);
  assert.equal(h.count(), 0);
  assert.equal(h.rootAttrs.size, 0);
  assert.equal(h.styles[0].removed, true);
  h.enable(true);
  h.api.dispose();
  assert.equal(h.count(), 0);
  h.api.setOptions({ enabled: true });
  assert.equal(h.count(), 0);
});

test('dragging a row from its grip drops it above another row and calls the adapter once', async () => {
  const h = uiHarness();
  h.enable(true);
  h.fire('pointerdown', { target: h.rows[2], clientX: 6, clientY: 75 });
  assert.equal(h.listeners.get('pointermove').size, 1);
  h.fire('pointermove', { clientX: 6, clientY: 40 });
  assert.equal(h.rows[2].getAttribute('data-agy-queue-dragged'), '');
  assert.equal(h.rootAttrs.has('data-agy-queue-dragging'), true);
  assert.equal(h.bodyChildren.length, 1);
  h.fire('pointermove', { clientX: 6, clientY: 4 });
  assert.equal(h.bodyChildren[0].style.top, '-1px');
  const up = h.fire('pointerup', { clientX: 6, clientY: 4 });
  assert.equal(up.prevented, true);
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ from: 2, to: 0, ids: ['m0', 'm1', 'm2'] }]);
  assert.equal(h.rows[2].hasAttribute('data-agy-queue-dragged'), false);
  assert.equal(h.rootAttrs.has('data-agy-queue-dragging'), false);
  assert.equal(h.bodyChildren[0].removed, true);
  assert.equal(h.listeners.get('pointermove').size, 0);
});

test('Escape, a drop outside the card and a drop on the same slot all cancel without reordering', async () => {
  const h = uiHarness();
  h.enable(true);
  h.fire('pointerdown', { target: h.rows[0], clientX: 5, clientY: 10 });
  h.fire('pointermove', { clientX: 5, clientY: 70 });
  const esc = h.fire('keydown', { key: 'Escape' });
  assert.equal(esc.prevented, true);
  h.fire('pointerup', { clientX: 5, clientY: 70 });
  h.fire('pointerdown', { target: h.rows[0], clientX: 5, clientY: 10 });
  h.fire('pointermove', { clientX: 900, clientY: 70 });
  h.fire('pointerup', { clientX: 900, clientY: 70 });
  h.fire('pointerdown', { target: h.rows[1], clientX: 5, clientY: 45 });
  h.fire('pointermove', { clientX: 5, clientY: 50 });
  h.fire('pointerup', { clientX: 5, clientY: 50 });
  await Promise.resolve();
  assert.equal(h.calls.length, 0);
  assert.equal(h.rootAttrs.has('data-agy-queue-dragging'), false);
  assert.equal(h.listeners.get('pointerup').size, 0);
});

test('only the grip zone starts a drag, so buttons and text selection keep working', async () => {
  const h = uiHarness();
  h.enable(true);
  h.fire('pointerdown', { target: h.button, clientX: 5, clientY: 10 });
  h.fire('pointerdown', { target: h.rows[0], clientX: 120, clientY: 10 });
  h.fire('pointerdown', { target: h.rows[0], clientX: 5, clientY: 10, button: 2 });
  h.fire('pointerdown', { target: h.rows[0], clientX: 5, clientY: 10, isTrusted: false });
  assert.equal(h.listeners.get('pointermove')?.size || 0, 0);
  assert.equal(h.calls.length, 0);
  const single = uiHarness({ rowCount: 1 });
  single.enable(true);
  single.fire('pointerdown', { target: single.rows[0], clientX: 5, clientY: 10 });
  assert.equal(single.listeners.get('pointermove')?.size || 0, 0);
});

test('Alt+Arrow on a focused row moves it by one and ignores the edges', async () => {
  const h = uiHarness();
  h.enable(true);
  const e = h.fire('keydown', { key: 'ArrowUp', altKey: true, target: h.button });
  assert.equal(e.prevented, true);
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ from: 1, to: 0, ids: ['m0', 'm1', 'm2'] }]);
  h.fire('keydown', { key: 'ArrowDown', altKey: true, target: h.button });
  await settle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].to, 2);
  h.fire('keydown', { key: 'ArrowUp', altKey: false, target: h.button });
  assert.equal(h.calls.length, 2);
  h.enable(false);
  h.fire('keydown', { key: 'ArrowUp', altKey: true, target: h.button });
  assert.equal(h.calls.length, 2);
});

test('adapter failures are reported to the user with the reason and lost text', async () => {
  const h = uiHarness();
  h.enable(true);
  h.adapter.reorderQueuedMessages = async () => ({ ok: false, reason: 'send_failed', lostText: ['keep me'] });
  h.fire('keydown', { key: 'ArrowUp', altKey: true, target: h.button });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0].message, /could not be queued again/);
  assert.match(h.notes[0].message, /keep me/);
  h.adapter.reorderQueuedMessages = async () => ({ ok: false, reason: 'stale' });
  h.fire('keydown', { key: 'ArrowUp', altKey: true, target: h.button });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.notes[1].message, /queue changed/);
});

// ---------- Adapter (fake React fibers) ----------

function adapterHarness({ ids = ['m0', 'm1', 'm2', 'm3'], failDelete = new Set(), failSend = new Map(), unsent = new Set() } = {}) {
  const log = [];
  const entries = ids.map((id, index) => ({
    msgId: id, deliveryStrategy: 1,
    step: { items: [{ chunk: { case: 'text', value: `text-${id}` } }], media: index === 1 ? [{ uri: 'a.png' }] : [], artifactComments: [], fileDiffComments: [], fileComments: index === 2 ? [{ c: 1 }] : [], tags: [] },
    metadata: {}
  }));
  const hides = [];
  const opt = {
    applyOptimisticRemoveQueuedMessage(cid, id) { log.push(['hide', id]); const h = { id, disposed: false, dispose() { h.disposed = true; log.push(['unhide', id]); } }; hides.push(h); return h; },
    resolveAgentMsgId: id => Promise.resolve(id),
    cancelUnsentQueuedMessage: id => unsent.has(id)
  };
  const svc = { async deleteAgentMessage(arg) { log.push(['delete', arg.messageId, arg.recipient]); if (failDelete.has(arg.messageId)) throw new Error('already sent'); } };
  let sendCount = new Map();
  const chat = {
    stepHandler: {}, cascadeContext: { state: { conversationId: 'c1' } },
    async sendMessage(payload) {
      const text = payload.items[0].chunk.value;
      const n = (sendCount.get(text) || 0) + 1;
      sendCount.set(text, n);
      log.push(['send', text, payload.source, payload.deliveryStrategy, n]);
      const failTimes = failSend.get(text) || 0;
      if (n <= failTimes) return { status: 'failed', error: new Error('boom') };
      return { status: 'sent' };
    }
  };
  const provider = value => ({ tag: 10, type: {}, memoizedProps: { value } });
  const rows = entries.map(entry => ({ dataset: { queuedMsgId: entry.msgId } }));
  const card = {
    querySelectorAll: () => rows,
    '__reactFiber$x': {
      tag: 5, memoizedProps: {},
      return: {
        tag: 0, memoizedProps: { pendingUserInputs: entries, cascadeId: 'c1' },
        return: { ...provider(opt), return: { ...provider(svc), return: { ...provider(chat), return: null } } }
      }
    }
  };
  const context = vm.createContext({ document: { querySelector: () => null, querySelectorAll: () => [] }, setTimeout, clearTimeout });
  vm.runInContext(CLIENT, context);
  return { adapter: context.__agyNativeAdapter, card, log, entries, hides, chat, context };
}

const sends = log => log.filter(item => item[0] === 'send').map(item => item[1]);
const deletes = log => log.filter(item => item[0] === 'delete').map(item => item[1]);

test('reorder removes the affected tail from the end and re-enqueues it in the new order', async () => {
  const h = adapterHarness();
  const res = await h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 1, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(res.ok, true);
  assert.deepEqual(deletes(h.log), ['m3', 'm2', 'm1']);
  assert.deepEqual(sends(h.log), ['text-m3', 'text-m1', 'text-m2']);
  const first = h.log.find(item => item[0] === 'send');
  assert.equal(first[2], 'inlineCard');
  assert.equal(first[3], 1);
  assert.equal(h.log.findIndex(item => item[0] === 'send') > h.log.findLastIndex(item => item[0] === 'delete'), true);
  assert.equal(h.context.__agyNativeAdapter.keepAliveInFlight, '');
});

test('reorder keeps media and comments of every re-enqueued message', async () => {
  const h = adapterHarness();
  const payloads = [];
  const send = h.chat.sendMessage;
  h.chat.sendMessage = async payload => { payloads.push(payload); return send(payload); };
  const res = await h.adapter.reorderQueuedMessages(h.card, { from: 0, to: 2, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(res.ok, true);
  assert.deepEqual(deletes(h.log), ['m3', 'm2', 'm1', 'm0']);
  assert.equal(payloads.length, 4);
  const byText = Object.fromEntries(payloads.map(p => [p.items[0].chunk.value, p]));
  assert.equal(byText['text-m1'].media.length, 1);
  assert.equal(byText['text-m2'].commentOverrides.fileComments.length, 1);
  assert.deepEqual(payloads.map(p => p.items[0].chunk.value), ['text-m1', 'text-m2', 'text-m0', 'text-m3']);
});

test('delete failure restores the already removed tail in the original order and reports it', async () => {
  const h = adapterHarness({ failDelete: new Set(['m1']) });
  const res = await h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 0, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'delete_failed');
  assert.equal(res.restored, true);
  assert.equal(res.lost, 0);
  assert.deepEqual(deletes(h.log), ['m3', 'm2', 'm1']);
  assert.deepEqual(sends(h.log), ['text-m2', 'text-m3']);
  assert.equal(h.hides.find(item => item.id === 'm1').disposed, true);
  assert.equal(h.hides.find(item => item.id === 'm2').disposed, false);
});

test('a transient enqueue failure is retried once and a permanent one is reported with its text', async () => {
  const transient = adapterHarness({ failSend: new Map([['text-m2', 1]]) });
  const ok = await transient.adapter.reorderQueuedMessages(transient.card, { from: 3, to: 2, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(ok.ok, true);
  assert.deepEqual(sends(transient.log).sort(), ['text-m2', 'text-m2', 'text-m3']);
  const permanent = adapterHarness({ failSend: new Map([['text-m2', 5]]) });
  const bad = await permanent.adapter.reorderQueuedMessages(permanent.card, { from: 3, to: 2, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'send_failed');
  assert.equal(bad.lost, 1);
  assert.deepEqual(Array.from(bad.lostText), ['text-m2']);
  assert.equal(sends(permanent.log).includes('text-m3'), true);
});

test('unsent optimistic messages are cancelled locally without a server delete', async () => {
  const h = adapterHarness({ unsent: new Set(['m3']) });
  const res = await h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 2, ids: ['m0', 'm1', 'm2', 'm3'] });
  assert.equal(res.ok, true);
  assert.deepEqual(deletes(h.log), ['m2']);
  assert.deepEqual(sends(h.log), ['text-m3', 'text-m2']);
});

test('stale ids, bad indexes, missing contexts and concurrent runs never touch the queue', async () => {
  const h = adapterHarness();
  assert.equal((await h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 0, ids: ['m0', 'm1', 'mX', 'm3'] })).reason, 'stale');
  assert.equal((await h.adapter.reorderQueuedMessages(h.card, { from: 9, to: 0 })).reason, 'invalid');
  assert.equal((await h.adapter.reorderQueuedMessages(h.card, { from: 1, to: 1 })).noop, true);
  assert.equal((await h.adapter.reorderQueuedMessages({ querySelectorAll: () => [] }, { from: 0, to: 1 })).reason, 'stale');
  assert.equal(h.log.length, 0);
  const first = h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 2 });
  const second = await h.adapter.reorderQueuedMessages(h.card, { from: 3, to: 2 });
  assert.equal(second.reason, 'busy');
  assert.equal((await first).ok, true);
  const noChat = adapterHarness();
  noChat.card['__reactFiber$x'].return.return.return.return = null;
  assert.equal((await noChat.adapter.reorderQueuedMessages(noChat.card, { from: 3, to: 2 })).reason, 'unsupported');
  assert.equal(noChat.log.length, 0);
});
