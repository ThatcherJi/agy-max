import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../packages/chat-flow/native-long-paste.js', import.meta.url), 'utf8');

function createHarness({ attachFiles, existing = [], supportedMimeTypes, hasBox = true } = {}) {
  const listeners = [];
  const execCalls = [];
  const doc = {
    title: '',
    addEventListener(type, fn, opts) { listeners.push({ type, fn, capture: Boolean(opts?.capture) }); },
    removeEventListener(type, fn) {
      const i = listeners.findIndex(l => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    execCommand(cmd, _ui, value) { execCalls.push([cmd, value]); return true; },
    dispatch(event) {
      for (const l of listeners.filter(x => x.type === event.type && x.capture)) {
        l.fn(event);
        if (event._immediate) break;
      }
    }
  };
  const attached = [];
  const box = hasBox ? {
    attachFiles: attachFiles || (files => { attached.push(...files); return Promise.resolve(); }),
    getMediaAttachments: () => existing,
    supportedMimeTypes
  } : null;
  const editor = { focus() {} };
  const root = { closest: () => null };
  const editable = { closest: () => root, focus() {}, dispatchEvent() {} };
  const target = { nodeType: 1, closest: sel => (sel.includes('contenteditable') ? editable : null) };
  class FakeFile { constructor(parts, name) { this.parts = parts; this.name = name; } }
  const ctx = {
    document: doc,
    File: FakeFile,
    TextEncoder,
    setTimeout,
    console,
    __agyNativeAdapter: { findComposer: () => (hasBox ? { box, editor } : null) }
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  const paste = (text, extra = {}) => {
    const event = {
      type: 'paste',
      target,
      defaultPrevented: false,
      clipboardData: { getData: t => (t === 'text/plain' ? text : ''), files: [], items: [], ...extra },
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      stopImmediatePropagation() { this._immediate = true; this.immediateStopped = true; }
    };
    doc.dispatch(event);
    return event;
  };
  return { ctx, doc, attached, execCalls, paste, api: ctx.__agyLongPaste };
}

const enabled = (h, threshold = 2000) => h.api.setOptions({ enabled: true, threshold });

test('does nothing while the setting is off', () => {
  const h = createHarness();
  const ev = h.paste('x'.repeat(5000));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});

test('attaches a long plain-text paste as pasted-1.txt', async () => {
  const h = createHarness();
  enabled(h);
  const text = 'a'.repeat(2000);
  const ev = h.paste(text);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.propagationStopped, true);
  assert.equal(ev.immediateStopped, undefined, 'must not block native-beta-ai listeners on the same node');
  assert.equal(h.attached.length, 1);
  assert.equal(h.attached[0].name, 'pasted-1.txt');
  assert.equal(h.attached[0].parts[0], text);
});

test('respects the threshold and leaves shorter pastes alone', () => {
  const h = createHarness();
  enabled(h, 8000);
  assert.equal(h.paste('b'.repeat(4000)).defaultPrevented, false);
  assert.equal(h.paste('b'.repeat(8000)).defaultPrevented, true);
});

test('invalid threshold falls back to 2000', () => {
  const h = createHarness();
  h.api.setOptions({ enabled: true, threshold: 3000 });
  assert.equal(h.paste('c'.repeat(1999)).defaultPrevented, false);
  assert.equal(h.paste('c'.repeat(2000)).defaultPrevented, true);
});

test('skips a name already taken by an existing attachment', () => {
  const h = createHarness({ existing: [{ description: 'pasted-1.txt' }, { name: 'PASTED-2.TXT' }] });
  enabled(h);
  h.paste('d'.repeat(2000));
  assert.equal(h.attached[0].name, 'pasted-3.txt');
});

test('falls back to native paste when 5 attachments already exist', () => {
  const h = createHarness({ existing: [1, 2, 3, 4, 5].map(n => ({ description: `f${n}` })) });
  enabled(h);
  assert.equal(h.paste('e'.repeat(2000)).defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});

test('falls back to native paste for image or file clipboards', () => {
  const h = createHarness();
  enabled(h);
  assert.equal(h.paste('f'.repeat(2000), { files: [{}] }).defaultPrevented, false);
  assert.equal(h.paste('f'.repeat(2000), { items: [{ kind: 'file' }] }).defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});

test('falls back to native paste above 1 MB', () => {
  const h = createHarness();
  enabled(h);
  // 400k CJK characters are 1.2 MB in UTF-8
  assert.equal(h.paste('中'.repeat(400000)).defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});

test('falls back to native paste in SSH-restricted windows', () => {
  const h = createHarness();
  enabled(h);
  h.doc.title = 'Project (SSH: devbox)';
  assert.equal(h.paste('g'.repeat(2000)).defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});

test('falls back to native paste when the target has no composer box', () => {
  const h = createHarness({ hasBox: false });
  enabled(h);
  assert.equal(h.paste('h'.repeat(2000)).defaultPrevented, false);
});

test('puts the full text back when attachFiles rejects', async () => {
  const h = createHarness({ attachFiles: () => Promise.reject(new Error('boom')) });
  enabled(h);
  const text = 'i'.repeat(2500);
  h.paste(text);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(h.execCalls, [['insertText', text]]);
});

test('puts the full text back when attachFiles throws synchronously', () => {
  const h = createHarness({ attachFiles: () => { throw new Error('sync boom'); } });
  enabled(h);
  const text = 'j'.repeat(2500);
  h.paste(text);
  assert.deepEqual(h.execCalls, [['insertText', text]]);
});

test('disposing removes the paste listener', () => {
  const h = createHarness();
  enabled(h);
  h.api.dispose();
  assert.equal(h.paste('k'.repeat(2000)).defaultPrevented, false);
  assert.equal(h.attached.length, 0);
});
