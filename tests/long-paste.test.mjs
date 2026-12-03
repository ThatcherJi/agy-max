import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { importSanitizedSettings, normalizeSettings } from '../lib/settings.mjs';

const load = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const client = load('../lib/native-client.js');
const module = load('../packages/chat-flow/native-long-paste.js');
const LEXICAL = 'application/x-lexical-editor';
const plain = value => ({ chunk: { case: 'text', value } });
const scope = value => ({ chunk: { case: 'item', value } });
const json = v => JSON.parse(JSON.stringify(v));
const mention = item => ({ type: 'contextScopeItemMention', data: { data: JSON.stringify({ dynamicContext: item.scopeItem.value }) } });
const toItem = node => node.type === 'text' ? plain(node.text) : scope({ scopeItem: { case: 'dynamicContext', value: JSON.parse(node.data.data).dynamicContext } });

function harness({ mode = 'chip', threshold, language = 'en', attach, send, revert, insert = true, existing = [] } = {}) {
  const listeners = new Map(), dialogs = [], calls = [];
  let media = [...existing], cursor = 0, state;
  const doc = {
    title: '', addEventListener(type, fn) { listeners.set(type, fn); }, removeEventListener(type) { listeners.delete(type); },
    querySelector: sel => /listbox|menu/.test(sel) ? null : editable, querySelectorAll: () => [editable],
    body: { append: dialog => dialogs.push(dialog) },
    createElement(type) {
      return { type, dataset: {}, handlers: {}, style: {}, children: [], append(...children) { this.children.push(...children); }, setAttribute() {}, addEventListener(type, fn, capture) { if (capture) this.handlers[type] = fn; }, showModal() {}, close() {}, select() {} };
    }
  };
  const service = { forkConversation() {}, async sendUserCascadeMessage(payload) { calls.push(payload); return send ? send(payload) : payload; } };
  const box = {
    getMediaAttachments: () => media, setMediaAttachments: next => { media = [...next]; },
    attachFiles: async ([file]) => {
      const part = attach ? await attach(file) : file.size <= 1024 * 1024 ? { description: file.name, file } : null;
      if (part) media = [...media, part];
    }
  };
  const fiber = value => ({ tag: 10, type: {}, memoizedProps: { value } });
  const editable = {
    nodeType: 1,
    closest(sel) { return sel.includes('contenteditable') || sel.includes('surface-composer-card') ? this : null; },
    dispatchEvent(event) {
      listeners.get('paste')?.({ ...event, isTrusted: false });
      splice(...JSON.parse(event.clipboardData.getData(LEXICAL)).nodes);
    },
    __reactFiber$fixture: { ...fiber({ inputBoxRef: { current: box }, getLexicalEditor: () => editor }), return: fiber(service) }
  };
  const docState = nodes => ({ toJSON: () => ({ root: { children: [{ type: 'paragraph', children: nodes }] } }) });
  const nodes = () => state.toJSON().root.children[0].children;
  function splice(...newNodes) { const list = [...nodes()]; list.splice(cursor, 0, ...newNodes); cursor += newNodes.length; state = docState(list); }
  const editor = {
    getRootElement: () => editable, getEditorState: () => state, setEditorState: next => { state = next; },
    update(fn) {
      const list = nodes();
      editor._pendingEditorState = { _nodeMap: new Map(list.map((node, i) => [i, {
        getData: () => node.data, setData: data => { node.data = data; }, getIndexWithinParent: () => i,
        getParent: () => ({ select: (a, b) => ({ insertRawText: text => { const next = [...list]; next.splice(a, b - a, { type: 'text', text }); state = docState(next); } }) })
      }])) };
      try { fn(); } finally { editor._pendingEditorState = null; }
    }
  };
  state = docState([]);
  const copied = [];
  const ctx = vm.createContext({
    document: doc, navigator: { clipboard: { writeText: async value => copied.push(value) } }, File, TextEncoder, crypto: { randomUUID },
    DataTransfer: class { data = {}; setData(key, value) { this.data[key] = value; } getData(key) { return this.data[key] || ''; } },
    ClipboardEvent: class { constructor(_type, opts) { Object.assign(this, opts); } },
    B: { createElement: (type, props, ...children) => ({ type, props, children }) }, pill: () => 'native',
    __agyNativeBindings: {
      names: { contextScopePill: 'pill' }, Gy(_editor, item) { if (insert) splice(mention(item)); }
    }
  });
  vm.runInContext(client, ctx);
  vm.runInContext(module, ctx);
  ctx.__agyLongPaste.setOptions({ mode, threshold, language });
  const paste = (text, { extra, ...mods } = {}) => {
    const e = { target: editable, clipboardData: { getData: key => key === 'text/plain' ? text : extra?.lexical || '', files: extra?.files, items: extra?.items },
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...mods };
    listeners.get('paste')?.(e);
    return e;
  };
  const type = text => splice({ type: 'text', text });
  const payload = () => ({ cascadeId: 'conv', items: nodes().map(toItem), media: [...media] });
  const sendDraft = () => service.sendUserCascadeMessage(payload());
  return { ctx, doc, dialogs, calls, copied, paste, type, nodes, payload, sendDraft, service, editor, key: event => listeners.get('keydown')?.(event), getMedia: () => media, remove: index => { const list = [...nodes()]; list.splice(index, 1); state = docState(list); }, mention: data => splice({ type: 'contextScopeItemMention', data: { data: JSON.stringify(data) } }) };
}

const multi = n => Array(n).fill('x').join('\n');
const appendix = (ref, text) => `\n\n---\n${ref}\n${text}`;

 test('legacy settings migrate explicitly without overriding a valid new mode', () => {
  assert.equal(normalizeSettings().longPasteMode, 'chip');
  assert.equal(normalizeSettings().longPasteThreshold, 1000);
  assert.equal(normalizeSettings({ longPasteAttach: false }).longPasteMode, 'off');
  assert.equal(normalizeSettings({ longPasteMode: 'invalid', longPasteAttach: true }).longPasteMode, 'attachment');
  assert.equal(normalizeSettings({ longPasteAttach: true, longPasteMode: 'chip' }).longPasteMode, 'chip');
  assert.deepEqual(importSanitizedSettings({ settings: { longPasteAttach: true, longPasteThreshold: 8000 } }), { longPasteMode: 'attachment', longPasteThreshold: 4000 });
  assert.throws(() => importSanitizedSettings({ settings: { longPasteMode: 'broken' } }));
});

test('thresholds, plain-paste shortcut, off and file clipboard keep native behavior', () => {
  const h = harness({ threshold: 500 });
  assert.equal(h.paste('x'.repeat(499)).prevented, undefined);
  assert.equal(h.paste(multi(20)).prevented, undefined);
  assert.equal(h.paste(multi(21)).prevented, true);
  assert.equal(h.paste('x'.repeat(500)).prevented, true);
  h.key({ key: 'V', ctrlKey: true, shiftKey: true });
  assert.equal(h.paste('x'.repeat(500)).prevented, undefined);
  assert.equal(h.paste('x'.repeat(500)).prevented, true);
  assert.equal(h.paste('x'.repeat(1000), { metaKey: true, shiftKey: true }).prevented, undefined);
  assert.equal(h.paste('x'.repeat(1000), { extra: { files: [{}] } }).prevented, undefined);
  assert.equal(h.paste('x'.repeat(1000), { extra: { items: [{ kind: 'file' }] } }).prevented, undefined);
  h.ctx.__agyLongPaste.setOptions({ mode: 'off' });
  assert.equal(h.paste('x'.repeat(5000)).prevented, undefined);
  assert.equal(harness({ insert: false }).paste('x'.repeat(1000)).prevented, undefined);
});

test('mixed native mention nodes send ordered anchors and exact appendices; deletion omits the chip', async () => {
  const h = harness({ existing: Array(5).fill({ description: 'media' }) });
  const a = 'a'.repeat(998) + '\r\n', b = 'b'.repeat(1000), c = multi(21);
  h.type('before '); h.paste(a); h.type(' then '); h.paste(b); h.paste(c); h.type(' after');
  assert.equal(h.nodes()[1].data.resolving, 'true');
  h.remove(3);
  const sent = await h.sendDraft();
  assert.deepEqual(json(sent.items.map(i => i.chunk.value)), [
    'before ', '[Pasted text #1 +2 lines]', ' then ', '[Pasted text #3 +21 lines]', ' after',
    appendix('[Pasted text #1 +2 lines]', a) + appendix('[Pasted text #3 +21 lines]', c)
  ]);
  assert.equal(sent.media.length, 5);
  assert.equal(h.ctx.__agyLongPaste.hasDrafts, false);
});

for (const joined of [false, true]) test(`a bare chip ID ${joined ? 'joined to' : 'separate from'} the question still renders the original paste after reopening`, async () => {
  const h = harness();
  const text = multi(21);
  h.paste(text); h.type(' 继续');
  // 2.37 flattens resolving mentions to text; the UUID may share a chunk with the question (#87).
  const [chip, question] = h.nodes();
  assert.equal(chip.data.resolving, 'true');
  const id = JSON.parse(chip.data.data).dynamicContext.itemValue;
  const items = joined ? [plain(id + question.text)] : [plain(id), plain(question.text)];
  const sent = await h.service.sendUserCascadeMessage({ cascadeId: 'conv', items, media: [] });
  const ref = '[Pasted text #1 +21 lines]';
  assert.deepEqual(json(sent.items.map(i => i.chunk.value)), [ref, ' 继续', appendix(ref, text)]);
  const reopened = harness().ctx.__agyLongPaste.renderMessageItems(json(sent.items));
  assert.equal(reopened[0].chunk.value.scopeItem.value.itemValue, text);
  assert.equal(reopened[1].chunk.value, ' 继续');
  assert.equal(reopened.length, 2);
});

test('native clipboard round-trip renumbers each copied chip and preserves surrounding nodes', async () => {
  const h = harness();
  const text = 'y'.repeat(1000);
  h.type('begin '); h.paste(text); h.type(' end');
  const lexical = JSON.stringify({ namespace: 'composer', nodes: h.nodes() });
  assert.equal(h.paste('begin mention end', { extra: { lexical } }).prevented, true);
  const sent = await h.sendDraft();
  assert.deepEqual(json(sent.items.slice(0, 6).map(i => i.chunk.value)), ['begin ', '[Pasted text #1]', ' end', 'begin ', '[Pasted text #2]', ' end']);
  assert.ok(sent.items[6].chunk.value.endsWith(appendix('[Pasted text #2]', text)));
});

test('Lexical linebreak nodes become newline text items in direct edit payloads', () => {
  const h = harness();
  h.paste('x'.repeat(1000));
  const chip = h.nodes()[0];
  h.editor.setEditorState({ toJSON: () => ({ root: { children: [{ type: 'paragraph', children: [{ type: 'text', text: 'before' }, { type: 'linebreak' }, chip, { type: 'text', text: 'after' }] }] } }) });
  const items = h.ctx.__agyLongPaste.editorItems(h.editor);
  assert.deepEqual(json(items.map(item => item.chunk.case)), ['text', 'text', 'item', 'text']);
  assert.deepEqual(json(items.slice(0, 2).map(item => item.chunk.value)), ['before', '\n']);
});

test('direct edit-send adapter preserves chip order, whitespace and other native mentions', async () => {
  const h = harness();
  const pasted = ` raw ${'x'.repeat(1000)} `;
  h.type(' start '); h.paste(pasted); h.type('\n'); h.mention({ dynamicContext: { providerLabel: 'native-file', itemValue: 'file:///workspace/a.txt', itemLabel: 'a.txt' } }); h.type(' end ');
  const items = h.ctx.__agyLongPaste.editorItems(h.editor);
  assert.deepEqual(json(items.map(item => item.chunk.case)), ['text', 'item', 'text', 'item', 'text']);
  assert.equal(items[0].chunk.value, ' start ');
  assert.equal(items[2].chunk.value, '\n');
  assert.equal(items[3].chunk.value.scopeItem.value.providerLabel, 'native-file');
  assert.equal(items[4].chunk.value, ' end ');
  const sent = await h.ctx.__agyLongPaste.prepareOutgoingPayload({ cascadeId: 'conv', items, media: [] }).build();
  assert.deepEqual(json(sent.items.slice(0, 5).map(item => item.chunk.value)), [' start ', '[Pasted text #1]', '\n', { scopeItem: { case: 'dynamicContext', value: { providerLabel: 'native-file', itemValue: 'file:///workspace/a.txt', itemLabel: 'a.txt' } } }, ' end ']);
  assert.ok(sent.items.at(-1).chunk.value.endsWith(appendix('[Pasted text #1]', pasted)));
});

const findText = (node, text) => node?.textContent === text ? node : (node?.children || []).map(child => findText(child, text)).find(Boolean);

test('pill previews the first eight lines, copies and expands the exact input', async () => {
  const h = harness({ language: 'zh-CN' });
  const text = Array.from({ length: 21 }, (_, i) => `line${i}`).join('\n');
  h.type('before'); h.paste(text); h.type('after');
  const pill = h.ctx.pill({ item: h.payload().items[1].chunk.value });
  assert.deepEqual(pill.children, ['≡ 粘贴的文本 #1 +21 行']);
  assert.equal(pill.props.title.trimEnd(), text.split('\n').slice(0, 8).join('\n'));
  pill.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const input = h.dialogs[0].children[1];
  assert.equal(input.value, text);
  assert.notEqual(input.readOnly, true);
  await findText(h.dialogs[0], '复制全文').onclick();
  assert.deepEqual(h.copied, [text]);
  findText(h.dialogs[0], '展开回输入框').onclick();
  assert.deepEqual(json(h.nodes()), [ { type: 'text', text: 'before' }, { type: 'text', text }, { type: 'text', text: 'after' } ]);
});

test('pill expands into the remounted composer when the original editor is stale', () => {
  const h = harness();
  h.paste('x'.repeat(1000));
  const [entry] = h.ctx.__agyLongPasteDrafts.pool.values();
  entry.editor = { update(fn) { fn(); } };
  h.ctx.pill({ item: h.payload().items[0].chunk.value }).props.onClick({ preventDefault() {}, stopPropagation() {} });
  findText(h.dialogs[0], 'Expand into input').onclick();
  assert.deepEqual(json(h.nodes()), [{ type: 'text', text: 'x'.repeat(1000) }]);
});

test('cancel discards changes and save updates the chip in place until explicitly sent', async () => {
  const h = harness();
  h.paste(multi(21));
  const open = () => {
    h.ctx.pill({ item: h.payload().items[0].chunk.value }).props.onClick({ preventDefault() {}, stopPropagation() {} });
    return h.dialogs.at(-1);
  };
  const cancelled = open();
  cancelled.children[1].value = 'unsaved';
  cancelled.children[1].oninput();
  findText(cancelled, 'Cancel').onclick();
  const dialog = open(), input = dialog.children[1];
  assert.equal(input.value, multi(21));
  input.value = 'fixed\ntext';
  input.oninput();
  assert.ok(findText(dialog, '2 lines, 10 chars'), 'counter follows edits');
  await findText(dialog, 'Save').onclick();
  assert.equal(h.calls.length, 0);
  assert.equal(h.nodes()[0].type, 'contextScopeItemMention');
  assert.equal(open().children[1].value, 'fixed\ntext');
  const sent = await h.sendDraft();
  assert.deepEqual(json(sent.items.map(i => i.chunk.value)), ['[Pasted text #1 +2 lines]', appendix('[Pasted text #1 +2 lines]', 'fixed\ntext')]);
});

test('sent bubbles show compact chips for both pasted blocks, even with inline images off', async () => {
  const h = harness();
  // A pasted block can itself contain a line that looks like a second appendix header.
  const a = 'first\r\n\n---\n[Pasted text #2 +21 lines]\n' + multi(21), b = multi(21);
  h.type('before '); h.paste(a); h.type(' then '); h.paste(b); h.type(' after');
  const sent = await h.sendDraft();
  const tail = scope({ scopeItem: { case: 'dynamicContext', value: { providerLabel: '__agy_tail_ctx__', itemValue: 'hidden' } } });
  const items = [plain(sent.items.map(item => item.chunk.value).join('')), tail];
  const { ctx } = h;
  const nativeRender = () => 'native bubble';
  Object.assign(ctx.__agyNativeBindings.names, { userMessageItems: 'messageItems' });
  Object.assign(ctx.B, { useSyncExternalStore() {}, useMemo: fn => fn() });
  ctx.messageItems = nativeRender;
  vm.runInContext(load('../packages/chat-flow/native-inline-images.js'), ctx);
  ctx.__agyInlineImages.setEnabled(false);
  const wrapped = ctx.messageItems({ items });
  const rendered = wrapped.type(wrapped.props);
  assert.equal(rendered.type, nativeRender);
  const display = rendered.props.items;
  assert.deepEqual(json(display.filter(item => item.chunk.case === 'text').map(item => item.chunk.value)), ['before ', ' then ', ' after']);
  assert.equal(display.at(-1), tail);
  assert.equal(display[1].chunk.value.scopeItem.value.itemValue, a);
  assert.equal(display[3].chunk.value.scopeItem.value.itemValue, b);
  assert.ok(items[0].chunk.value.endsWith(b), 'display never mutates the sent payload');
});

test('editing a sent chip creates a draft with the new text without changing history or sending', async () => {
  const h = harness();
  const pasted = multi(21);
  h.paste(pasted); h.type(' question');
  const sent = await h.sendDraft();
  const bridge = h.ctx.__agyLongPaste;
  const chipItem = bridge.renderMessageItems(sent.items)[0];
  const composer = h.editor.getRootElement().__reactFiber$fixture;
  let rewinds = 0;
  const step = { __reactFiber$fixture: {
    tag: 0, memoizedProps: { cascadeId: 'conv', metadata: { index: 1 }, step: sent },
    return: { tag: 10, type: {}, memoizedProps: { value: { stepHandler: { revertToIndex() { rewinds++; } } } }, return: composer }
  } };
  Object.assign(h.ctx, {
    HU: metadata => metadata.index,
    LN: items => items.map(({ chunk }) => chunk.case === 'text' ? { type: 'text', text: chunk.value } : mention(chunk.value)),
    IJ: (_editor, children) => ({ toJSON: () => ({ root: { children: [{ type: 'paragraph', children }] } }) })
  });
  bridge.setOptions({ language: 'en', messageEdit: true });
  const chip = h.ctx.pill({ item: chipItem.chunk.value });
  const openSent = () => chip.type(chip.props).props.onClick({ currentTarget: { closest: () => step }, preventDefault() {}, stopPropagation() {} });
  openSent();
  const dialog = h.dialogs[0], input = dialog.children[1];
  assert.equal(input.readOnly, false);
  assert.equal(input.value, pasted);
  input.value = 'updated\ntext'; input.oninput();
  await findText(dialog, 'Save to message draft').onclick();
  assert.equal(h.calls.length, 1, 'applying an edit must not resend');
  assert.ok(sent.items.at(-1).chunk.value.endsWith(pasted));
  assert.equal(h.ctx.__agyNativeAdapter.pendingEdit?.element, step);
  const rebuilt = await bridge.prepareOutgoingPayload({ items: bridge.editorItems(h.editor), media: [] }).build();
  assert.deepEqual(json(rebuilt.items.map(item => item.chunk.value)), ['[Pasted text #2 +2 lines]', ' question', appendix('[Pasted text #2 +2 lines]', 'updated\ntext')]);
  assert.equal(h.ctx.__agyNativeAdapter.cancelEdit(), true);
  openSent();
  const next = h.dialogs.at(-1);
  assert.equal(next.children[1].value, pasted);
  next.children[1].value = 'explicit resend';
  next.children[1].oninput();
  await findText(next, 'Save to message draft').onclick();
  assert.equal(rewinds, 0);
  assert.equal(h.calls.length, 1);
  const resent = await h.sendDraft();
  assert.equal(rewinds, 1);
  assert.equal(h.calls.length, 2);
  assert.ok(resent.items.at(-1).chunk.value.endsWith('\nexplicit resend'));
  assert.ok(!resent.items.at(-1).chunk.value.includes(pasted));
  const unmatched = [plain('A literal [Pasted text #1]\n\n---\n[Pasted text #1]\nnot\na match')];
  assert.equal(bridge.renderMessageItems(unmatched), unmatched);
});

test('40k/1000-line boundaries do not attach; 3500-line paste defers native attachment until send', async t => {
  const h = harness({ existing: [{ description: 'PASTED-1.TXT' }] });
  const a = 'x'.repeat(40000), b = multi(1000), c = multi(3500), d = 'z'.repeat(40001);
  h.paste(a); h.paste(b);
  const started = performance.now();
  assert.equal(h.paste(c).prevented, true);
  t.diagnostic(`3500-line paste in VM: ${(performance.now() - started).toFixed(2)} ms (not a client render benchmark)`);
  h.paste(d);
  assert.equal(h.getMedia().length, 1);
  const sent = await h.sendDraft();
  assert.deepEqual(json(sent.items.slice(0, 4).map(i => i.chunk.value)), ['[Pasted text #1]', '[Pasted text #2 +1000 lines]', '[Pasted text #3 +3500 lines] (pasted-2.txt)', '[Pasted text #4] (pasted-3.txt)']);
  assert.equal(sent.items[4].chunk.value, appendix('[Pasted text #1]', a) + appendix('[Pasted text #2 +1000 lines]', b));
  assert.equal(await sent.media[1].file.text(), c);
  assert.equal(await sent.media[2].file.text(), d);
  assert.equal(h.getMedia().length, 1);
});

test('SSH, no-op, rejection, oversize and slot-limit fall back to an exact appendix', async () => {
  for (const [opts, ssh, text] of [
    [{}, true, multi(1001)], [{ attach: () => undefined }, false, multi(1001)],
    [{ attach: () => { throw new Error('failed'); } }, false, multi(1001)],
    [{ existing: Array(5).fill({ description: 'busy' }) }, false, multi(1001)]
  ]) {
    const h = harness(opts);
    if (ssh) h.doc.title = 'Project (SSH: host)';
    h.paste(text);
    const sent = await h.sendDraft();
    const ref = sent.items[0].chunk.value;
    assert.ok(!ref.includes('.txt'));
    assert.equal(sent.items[1].chunk.value, appendix(ref, text));
  }
  const h = harness();
  const text = '中'.repeat(400000);
  h.paste(text);
  const sent = await h.sendDraft();
  assert.equal(sent.items[0].chunk.value, '[Pasted text #1]');
  assert.ok(sent.items[1].chunk.value.endsWith(text));
  const accepted = harness({ attach: file => ({ description: file.name, file }) });
  accepted.paste(text);
  const attached = await accepted.sendDraft();
  assert.equal(attached.items[0].chunk.value, '[Pasted text #1] (pasted-1.txt)');
  assert.equal(await attached.media[0].file.text(), text);
  assert.equal(attached.items.length, 1, 'accepted native attachment replaces the appendix');
});

test('failed native send exposes the entire original and turning the feature off does not drop prior chips', async () => {
  const h = harness({ send() { throw new Error('send failed'); } });
  const text = multi(1001);
  h.type('before '); h.paste(text); h.type(' after');
  h.ctx.__agyLongPaste.setOptions({ mode: 'off' });
  h.ctx.__agyNativeAdapter.setEnabled(false);
  await assert.rejects(h.sendDraft(), /send failed/);
  assert.equal(h.dialogs[0].children[1].value, `before ${text} after`);
  assert.ok(h.calls[0].media.length > 0);
});

test('missing chip data blocks the entire send rather than sending an unusable placeholder', async () => {
  const h = harness();
  h.ctx.__agyNativeAdapter.ensureRequestHook();
  const item = scope({ scopeItem: { case: 'dynamicContext', value: { providerLabel: '__agy_inline_paste__', itemValue: 'expired' } } });
  await assert.rejects(h.service.sendUserCascadeMessage({ items: [plain('keep '), item] }), /unavailable/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.dialogs[0].children[1].value, 'keep [Original unavailable]');
});

test('new chat-flow module accepts the previous core longPasteAttach bridge', async () => {
  const h = harness({ mode: 'off', threshold: 2000 });
  h.ctx.__agyLongPaste.setOptions({ enabled: true, threshold: 2000 });
  assert.equal(h.paste('x'.repeat(2000)).prevented, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.getMedia()[0].description, 'pasted-1.txt');
});

test('legacy attachment mode uses the next filename and offers recovery on no-op or rejected upload', async () => {
  const text = 'x'.repeat(1000);
  const done = () => new Promise(resolve => setImmediate(resolve));
  const h = harness({ mode: 'attachment', existing: [{ description: 'pasted-1.txt' }] });
  assert.equal(h.paste(text).prevented, true);
  await done();
  assert.equal(h.getMedia()[1].description, 'pasted-2.txt');
  assert.equal(await h.getMedia()[1].file.text(), text);
  assert.equal(h.nodes().length, 0);
  for (const attach of [() => undefined, () => { throw new Error('broken'); }]) {
    const failed = harness({ mode: 'attachment', attach });
    failed.paste(text); await done();
    assert.equal(failed.dialogs[0].children[1].value, text);
  }
  const restored = harness({ mode: 'attachment', attach: () => undefined });
  let restoredText = '';
  restored.doc.execCommand = (command, _ui, value) => { assert.equal(command, 'insertText'); restoredText = value; return true; };
  restored.paste(text); await done();
  assert.equal(restoredText, text);
  assert.equal(restored.dialogs.length, 0);
  h.doc.title = '(SSH: server)';
  assert.equal(h.paste(text).prevented, undefined);
  h.doc.title = '';
  const oversize = harness({ mode: 'attachment' });
  assert.equal(oversize.paste('中'.repeat(400000)).prevented, undefined);
  h.ctx.__agyLongPaste.dispose();
  assert.equal(h.paste(text).prevented, undefined);
});

test('attachment mode handles exact UTF-8 limits, native bypass and file recovery', async () => {
  const { mkdtempSync, rmSync, existsSync, readFileSync: readFs } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { createOversizedPasteStore } = await import('../packages/chat-flow/oversized-paste-store.mjs');

  const dataDir = mkdtempSync(join(tmpdir(), 'agy-oversized-paste-'));
  const store = createOversizedPasteStore(dataDir);
  const owner = { clientId: 'c1', clientSignal: new AbortController().signal };
  const routeRpc = async (method, req) => {
    if (method === 'chatFlow.beginPasteText') return store.begin(req, owner);
    if (method === 'chatFlow.appendPasteTextChunk') return store.append(req, owner);
    if (method === 'chatFlow.savePasteText') return store.save(req, owner);
    if (method === 'chatFlow.releasePasteText') return store.release(req, owner);
    throw new Error(`unexpected ${method}`);
  };
  try {
    const attachedRefs = [];
    const h = harness({ mode: 'attachment' });
    h.ctx.btoa = str => Buffer.from(str, 'binary').toString('base64');
    h.ctx.__agyNativeAdapter.attachFileToComposer = async ref => { attachedRefs.push(ref); return { ok: true, mode: 'mention' }; };
    h.ctx.__agyLongPaste.setOptions({ mode: 'attachment', threshold: 1000, language: 'zh-CN', request: routeRpc });

    const MiB = 1024 * 1024;
    const tail = '\nTAIL-' + randomUUID();
    const sample = size => {
      const room = size - Buffer.byteLength(tail);
      return '中'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3) + tail;
    };
    const nativeText = sample(MiB);
    assert.equal(h.paste(nativeText).prevented, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await h.getMedia()[0].file.text(), nativeText);
    assert.equal(attachedRefs.length, 0);
    const bigText = sample(MiB + 1);
    for (const text of [bigText, sample(32 * MiB)]) {
      assert.equal(h.paste(text).prevented, true);
      await new Promise(resolve => setImmediate(resolve));
      const ref = attachedRefs.at(-1);
      assert.equal(ref.mode, 'mention');
      const savedPath = fileURLToPath(ref.uri);
      assert.ok(savedPath.endsWith('.txt'));
      assert.equal(readFs(savedPath, 'utf8'), text);
    }
    assert.equal(attachedRefs.length, 2);
    assert.equal(h.paste(sample(32 * MiB + 1)).prevented, undefined);
    h.doc.title = 'Test (SSH: host)';
    assert.equal(h.paste(bigText).prevented, undefined);
    h.doc.title = '';
    for (const mod of ['metaKey', 'ctrlKey']) {
      h.key({key: 'V', [mod]: true, shiftKey: true});
      assert.equal(h.paste(bigText).prevented, undefined);
    }
    assert.equal(attachedRefs.length, 2);

    // Failed attach rolls back saved file and opens recovery dialog
    const failH = harness({ mode: 'attachment' });
    failH.ctx.btoa = str => Buffer.from(str, 'binary').toString('base64');
    let failedUri = '';
    failH.ctx.__agyNativeAdapter.attachFileToComposer = async ref => { failedUri = ref.uri; return { ok: false }; };
    failH.ctx.__agyLongPaste.setOptions({ mode: 'attachment', threshold: 1000, language: 'zh-CN', request: routeRpc });
    assert.equal(failH.paste(bigText).prevented, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(existsSync(fileURLToPath(failedUri)), false);
    assert.equal(failH.dialogs.length, 1);
    await findText(failH.dialogs[0], '复制全文').onclick();
    assert.deepEqual(failH.copied, [bigText]);
  } finally {
    store.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
