import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import vm from 'node:vm';
import { startNativeIntegration } from '../lib/native-host.mjs';
import { createSettingsStore, DEFAULT_SETTINGS } from '../lib/settings.mjs';

const CID = '9d3bc4a0-6e49-4605-96b6-29aadb8bc7d0';
const ORIGIN = 'https://127.0.0.1:5005';
const ROOT = resolve(import.meta.dirname, '..');
const load = path => readFileSync(join(ROOT, path), 'utf8');

function png(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const chunk = (kind, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(kind, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height), { level: 0 })), chunk('IEND', Buffer.alloc(0))
  ]);
}

async function pasteWindow(t, { title = 'Local - Antigravity', ssh = false, beforeStart, rejectBegin = false, switchChatOnSave = false } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'agy-hd-paste-'));
  const portFile = join(dataDir, 'port');
  const settings = createSettingsStore(dataDir);
  writeFileSync(portFile, '12345\n');
  const origFetch = globalThis.fetch;
  let stop, context, onEvent, panel, inserted = true;
  const rpc = [], pending = new Set(), media = [], nodes = [], sent = [], mentionAttempts = [], compacted = [];
  t.after(async () => {
    await stop?.();
    globalThis.fetch = origFetch;
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeStart?.(dataDir);
  const activeIds = ['chat-flow', 'telemetry'];
  globalThis.fetch = async () => ({ json: async () => [{
    id: 'win-1', type: 'page', title, url: `${ORIGIN}/`, webSocketDebuggerUrl: 'ws://127.0.0.1:12345/devtools/page/1'
  }] });
  stop = startNativeIntegration({
    dataDir, portFile, discover: async () => [], onStatus() {}, parseSessionData: () => ({}), vault: null,
    moduleRegistryOverride: {
      activeIds: () => activeIds, isActive: id => activeIds.includes(id), listModules: () => [], moduleDir: () => ''
    },
    connect: async () => ({
      onEvent(fn) { onEvent = fn; }, socket: { addEventListener() {}, close() {} },
      async send(method, params) {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          assert.ok(params.source.includes('__agyHdImagePaste'));
          return { identifier: 'test-script' };
        }
        const expression = params?.expression || '';
        if (expression.startsWith('(async()=>{const ua=')) {
          return { result: { value: { isHub: true, ua: 'Antigravity/2.35.1', title, sshKind: ssh ? 'ssh' : '' } } };
        }
        if (expression === 'globalThis') return { result: { objectId: 'window-1' } };
        if (method === 'Runtime.callFunctionOn') {
          const receive = vm.runInContext('(' + params.functionDeclaration + ')', context);
          return { result: { value: receive(...params.arguments.map(arg => arg.value)) } };
        }
        if (expression === 'globalThis.__agyPowertools?.dispose()') {
          vm.runInContext(expression, context);
        }
        return { result: { value: true } };
      }
    })
  });
  await stop.ready;
  assert.equal(typeof onEvent, 'function');
  await onEvent({ method: 'Runtime.executionContextCreated', params: {
    context: { id: 1, origin: ORIGIN, auxData: { isDefault: true, frameId: 'main' } }
  } });

  const listeners = new Map();
  const element = () => ({ dataset: {}, append() {}, setAttribute() {}, remove() {}, addEventListener() {} });
  const doc = {
    title, readyState: 'complete', head: element(), body: element(), documentElement: {
      toggleAttribute() {}, setAttribute() {}, removeAttribute() {}, style: { removeProperty() {} }
    },
    createElement: element, querySelector: sel => sel.startsWith('[aria-label="Message input"]') ? editable : null,
    querySelectorAll: () => [],
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); }
  };
  const editor = {
    getRootElement: () => editable,
    getEditorState: () => ({ toJSON: () => ({ root: { children: [{ type: 'paragraph', children: [...nodes] }] } }) }),
    focus() {}
  };
  const mediaHook = () => context.composerMediaHook(null, media.length, null, null, 5);
  const box = { lexicalRef: { current: editor }, getMediaAttachments: () => media, attachFiles: files => mediaHook().handleMediaFiles(files) };
  const service = { forkConversation() {}, async sendUserCascadeMessage(payload) { sent.push(payload); return payload; } };
  const fiber = value => ({ tag: 10, memoizedProps: { value } });
  const composerContext = { inputBoxRef: { current: box }, getLexicalEditor: () => editor, cascadeId: CID };
  const editable = {
    nodeType: 1, isConnected: true,
    closest: sel => /contenteditable|surface-composer-card/.test(sel) ? editable : null,
    '__reactFiber$fixture': {
      ...fiber(composerContext), return: fiber(service)
    }
  };
  const dispatch = raw => {
    const envelope = JSON.parse(raw);
    rpc.push({ ...envelope, bytes: Buffer.byteLength(raw) });
    if (rejectBegin && envelope.method === 'chatFlow.beginHdImage') {
      queueMicrotask(() => context.__agyPowertoolsReceive(envelope.id, { error: 'Save unavailable' }));
      return;
    }
    if (switchChatOnSave && envelope.method === 'chatFlow.saveHdImage') composerContext.cascadeId = 'next-conversation';
    const flight = onEvent({ method: 'Runtime.bindingCalled', params: {
      name: '__agyPowertoolsHost', executionContextId: 1, payload: raw
    } });
    pending.add(flight);
    void flight.finally(() => pending.delete(flight));
  };
  const react = { createElement() { return {}; } };
  context = vm.createContext({
    document: doc, location: { pathname: '/' }, AbortController, TextEncoder, B: react, btoa, File,
    React: react, ReactDOM: { createRoot() { throw new Error('unexpected component mount'); } }, HC() {},
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
    I: { CascadeConfigSchema: {} }, Wb: (_schema, value) => value, tc: (_schema, value) => value,
    MUa: (_editor, uri) => {
      mentionAttempts.push(uri);
      if (inserted) nodes.push({ type: 'contextScopeItemMention', data: { data: JSON.stringify({ file: { absoluteUri: uri } }) } });
    },
    createImageBitmap: async file => {
      const header = Buffer.from(await file.slice(0, 24).arrayBuffer());
      return { width: header.readUInt32BE(16), height: header.readUInt32BE(20), close() {} };
    },
    __agyNativeBindings: { names: { composerMediaHandler: 'composerMediaHook' } },
    composerMediaHook: () => ({
      handleMediaFiles: async files => { media.push(...files); }, handleMediaPaste: async item => { media.push(item.getAsFile()); }
    }),
    __agyInlineImages: { compactAttachment: async file => { compacted.push(file.name); return file; } },
    __agyNativeDefaults: DEFAULT_SETTINGS,
    __agyInstalledModules: activeIds,
    __agyPanels: env => { panel = env; },
    __agyPowertoolsHost: dispatch
  });
  for (const file of ['lib/native-client.js', 'packages/chat-flow/native-long-paste.js', 'packages/chat-flow/native-hd-image-paste.js', 'lib/native-ui.js']) {
    vm.runInContext(load(file), context, { filename: file });
  }
  await Promise.all(pending);

  return {
    dataDir, settings, context, rpc, panel, media, nodes, sent, mentionAttempts, compacted,
    omitMention() { inserted = false; },
    async paste(files, text = '') {
      const items = files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file }));
      if (text) items.unshift({ kind: 'string', type: 'text/plain' });
      const event = {
        type: 'paste', target: editable, isTrusted: true, defaultPrevented: false,
        clipboardData: { types: text ? ['text/plain', 'Files'] : ['Files'], files, items, getData: type => type === 'text/plain' ? text : '' },
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }
      };
      for (const listener of listeners.get('paste') || []) await listener(event);
      if (!event.defaultPrevented) {
        if (text) nodes.push({ type: 'text', text });
        for (const item of items.filter(item => item.kind === 'file')) await mediaHook().handleMediaPaste(item);
      }
      await Promise.all(pending);
      return event;
    },
    async sendDraft() {
      const items = context.__agyLongPaste.editorItems(editor);
      await service.sendUserCascadeMessage({ cascadeId: CID, items, media: [] });
    }
  };
}

test('turning on HD paste sends an original >2 MiB through the composer, bridge and native file mention', async t => {
  const window = await pasteWindow(t);
  assert.equal(window.settings.get().hdImagePaste, false);
  await window.panel.change({ hdImagePaste: true });
  assert.equal(window.settings.get().hdImagePaste, true);
  assert.equal(window.settings.get().imageCompact, true);
  assert.equal(window.settings.get().docCompact, true);
  assert.equal(window.settings.get().longPasteMode, 'chip');
  const original = png(1400, 720);
  assert.ok(original.length > 2 * 1024 * 1024);
  const image = new File([original], 'desktop.png', { type: 'image/png' });
  assert.equal((await window.paste([image])).defaultPrevented, true);
  const hdRpcs = window.rpc.filter(item => item.method.includes('HdImage'));
  const chunks = hdRpcs.filter(item => item.method === 'chatFlow.appendHdImageChunk');
  assert.equal(chunks.length, 4);
  assert.ok(hdRpcs.every(item => item.bytes < 2 * 1024 * 1024));
  assert.deepEqual(chunks.map(item => item.payload.offset), [0, 960 * 1024, 1920 * 1024, 2880 * 1024]);
  assert.equal(hdRpcs.at(-1).payload.keep, true);
  assert.deepEqual(window.media, []);
  assert.deepEqual(window.compacted, []);
  const [uri] = window.mentionAttempts;
  const path = fileURLToPath(uri);
  assert.equal(dirname(path), join(realpathSync.native(window.dataDir), 'hd-paste', `conv-${CID}`));
  assert.deepEqual(readFileSync(path), original);
  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  }
  await window.sendDraft();
  assert.equal(window.sent[0].items[0].chunk.value.scopeItem.value.absoluteUri, uri);
  assert.equal(window.sent[0].media.length, 0);
});

test('disabled, mixed text and images, and remote-window pastes retain text and native images', async t => {
  const window = await pasteWindow(t);
  const image = new File([png(1050, 4)], 'desktop.png', { type: 'image/png' });
  assert.equal((await window.paste([image])).defaultPrevented, false);
  await window.panel.change({ hdImagePaste: true });
  assert.equal((await window.paste([image], 'keep this text')).defaultPrevented, false);
  assert.equal(window.nodes[0].text, 'keep this text');
  window.context.document.title = 'Antigravity (SSH: dev-box)';
  assert.equal((await window.paste([image])).defaultPrevented, false);
  assert.deepEqual(window.media, [image, image, image]);
  assert.equal(window.rpc.some(item => item.method.includes('HdImage')), false);
});

test('oversized images stay on the native path and the host also disallows HD paste in SSH', async t => {
  const window = await pasteWindow(t, { ssh: true });
  await window.panel.change({ hdImagePaste: true });
  const oversized = new File([png(1400, 5000)], 'oversized.png', { type: 'image/png' });
  assert.ok(oversized.size > 20 * 1024 * 1024);
  assert.equal((await window.paste([oversized])).defaultPrevented, false);
  assert.equal(window.rpc.some(item => item.method.includes('HdImage')), false);
  const image = new File([png(1050, 4)], 'desktop.png', { type: 'image/png' });
  assert.equal((await window.paste([image])).defaultPrevented, true);
  assert.deepEqual(window.media, [oversized, image]);
  assert.deepEqual(window.mentionAttempts, []);
  assert.equal(existsSync(join(window.dataDir, 'hd-paste')), false);
});

test('small images and failed native file insertion fall back, and an unused saved original is released', async t => {
  const window = await pasteWindow(t);
  await window.panel.change({ hdImagePaste: true });
  window.omitMention();
  const small = new File([png(1024, 4)], 'small.png', { type: 'image/png' });
  const large = new File([png(1050, 4)], 'large.png', { type: 'image/png' });
  assert.equal((await window.paste([small, large])).defaultPrevented, true);
  assert.deepEqual(window.media, [small, large]);
  assert.deepEqual(window.compacted, ['small.png', 'large.png']);
  assert.equal(window.mentionAttempts.length, 1);
  assert.equal(window.nodes.length, 0);
  assert.equal(existsSync(fileURLToPath(window.mentionAttempts[0])), false);
  assert.equal(window.rpc.find(item => item.method === 'chatFlow.releaseHdImage').payload.keep, false);
});

test('an unavailable save route falls back with the same original File', async t => {
  const window = await pasteWindow(t, { rejectBegin: true });
  await window.panel.change({ hdImagePaste: true });
  const image = new File([png(1050, 4)], 'desktop.png', { type: 'image/png' });
  assert.equal((await window.paste([image])).defaultPrevented, true);
  assert.deepEqual(window.media, [image]);
  assert.deepEqual(window.mentionAttempts, []);
  assert.equal(existsSync(join(window.dataDir, 'hd-paste')), false);
});

test('switching conversations during a save releases the original without attaching into the next chat', async t => {
  const window = await pasteWindow(t, { switchChatOnSave: true });
  await window.panel.change({ hdImagePaste: true });
  const image = new File([png(1050, 4)], 'desktop.png', { type: 'image/png' });
  assert.equal((await window.paste([image])).defaultPrevented, true);
  assert.deepEqual(window.mentionAttempts, []);
  assert.deepEqual(window.media, []);
  assert.equal(window.rpc.find(item => item.method === 'chatFlow.releaseHdImage').payload.keep, false);
  assert.deepEqual(readdirSync(join(window.dataDir, 'hd-paste', `conv-${CID}`)), []);
});

test('startup prunes generated originals older than 14 days across conversations', async t => {
  const oldName = 'hd_20261001_000000_1050x4_abcdef.png';
  const freshName = 'hd_20261130_000000_1050x4_abcdef.png';
  const prior = ['conv-previous', `conv-${'a'.repeat(128)}`];
  const window = await pasteWindow(t, { beforeStart(dataDir) {
    for (const conversation of prior) {
      const dir = join(dataDir, 'hd-paste', conversation);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const now = new Date();
      const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
      for (const [name, date] of [[oldName, old], [freshName, now], ['notes.txt', old]]) {
        const path = join(dir, name);
        writeFileSync(path, name.endsWith('.png') ? png(1050, 4) : 'keep');
        utimesSync(path, date, date);
      }
    }
  } });
  for (const conversation of prior) {
    assert.deepEqual(readdirSync(join(window.dataDir, 'hd-paste', conversation)).sort(), [freshName, 'notes.txt']);
  }
});
