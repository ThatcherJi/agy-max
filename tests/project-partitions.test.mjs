import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createProjectPartitionStore, sanitizePartitions } from '../lib/project-partitions.mjs';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import { WORKSPACE_NAV_DEFAULTS } from '../packages/workspace-nav/settings.mjs';

const clientSource = readFileSync(new URL('../packages/workspace-nav/native-project-partitions.js', import.meta.url), 'utf8');

test('partition settings default to off in both settings lists', () => {
  assert.equal(DEFAULT_SETTINGS.sidebarProjectPartitions, false);
  assert.equal(WORKSPACE_NAV_DEFAULTS.sidebarProjectPartitions, false);
});

test('partition store saves atomically and reads back the same shape', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pp-'));
  try {
    const store = createProjectPartitionStore(dir);
    assert.deepEqual(store.get(), { partitions: [] });
    const saved = store.save([{ id: 'work-1', name: ' Work ', collapsed: true, projectIds: ['p-a', 'p-b'] }]);
    assert.deepEqual(saved, { partitions: [{ id: 'work-1', name: 'Work', collapsed: true, projectIds: ['p-a', 'p-b'] }] });
    assert.deepEqual(store.get(), saved);
    assert.equal(readdirSync(dir).filter(name => name.endsWith('.tmp')).length, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, 'project-partitions.json'), 'utf8')).format, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('partition save rejects malformed input and keeps the first partition of a duplicated project', () => {
  assert.throws(() => sanitizePartitions({}, { strict: true }), /格式无效/);
  assert.throws(() => sanitizePartitions([{ id: '../x', name: 'A', projectIds: [] }], { strict: true }), /ID 或名称无效/);
  assert.throws(() => sanitizePartitions([{ id: 'a', name: '   ', projectIds: [] }], { strict: true }), /ID 或名称无效/);
  assert.throws(() => sanitizePartitions([{ id: 'a', name: 'bad\u0007', projectIds: [] }], { strict: true }), /ID 或名称无效/);
  assert.throws(() => sanitizePartitions([{ id: 'a', name: 'A', projectIds: 'p1' }], { strict: true }), /项目列表无效/);
  assert.throws(() => sanitizePartitions([{ id: 'a', name: 'A', projectIds: [] }, { id: 'a', name: 'B', projectIds: [] }], { strict: true }), /ID 重复/);
  const out = sanitizePartitions([
    { id: 'a', name: 'A', projectIds: ['p1', 'p2'] },
    { id: 'b', name: 'B', projectIds: ['p2', 'p3'] }
  ], { strict: true });
  assert.deepEqual(out.map(p => p.projectIds), [['p1', 'p2'], ['p3']]);
});

test('partition store handles prototype-like ids without touching Object.prototype', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pp-proto-'));
  try {
    const store = createProjectPartitionStore(dir);
    const saved = store.save([{ id: 'x', name: 'X', projectIds: ['__proto__', 'constructor'] }]);
    assert.deepEqual(saved.partitions[0].projectIds, ['__proto__', 'constructor']);
    assert.equal(Object.prototype.polluted, undefined);
    // Valid id characters; stored as a plain record and only ever used as a key of Object.create(null) maps.
    assert.deepEqual(store.save([{ id: '__proto__', name: 'P', projectIds: [] }]).partitions[0].id, '__proto__');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('partition load drops stale or invalid entries and quarantines an unreadable file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pp-load-'));
  try {
    const store = createProjectPartitionStore(dir);
    writeFileSync(join(dir, 'project-partitions.json'), JSON.stringify({
      format: 1,
      partitions: [
        { id: 'ok', name: 'Ok', collapsed: 'yes', projectIds: ['p1', 7, ''] },
        { id: '../bad', name: 'Bad', projectIds: [] },
        null,
        { id: 'empty', name: '', projectIds: [] }
      ]
    }));
    assert.deepEqual(store.get().partitions, [{ id: 'ok', name: 'Ok', collapsed: false, projectIds: ['p1'] }]);

    writeFileSync(join(dir, 'project-partitions.json'), '{not json');
    assert.deepEqual(store.get(), { partitions: [] });
    assert.equal(existsSync(join(dir, 'project-partitions.json')), false);
    assert.ok(readdirSync(dir).some(name => name.startsWith('project-partitions.json.corrupt-')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Minimal DOM: just the calls the partition script makes (tree ops, attributes, a few selectors, events).
function createMiniDom() {
  class Node {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.style = { display: '' };
      this.listeners = new Map();
      this.className = '';
      this.value = '';
      this.text = '';
    }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; this.text = String(v); }
    get nextSibling() { const arr = this.parentNode?.children; return arr ? arr[arr.indexOf(this) + 1] || null : null; }
    detach() { if (this.parentNode) { const arr = this.parentNode.children; arr.splice(arr.indexOf(this), 1); this.parentNode = null; } }
    appendChild(node) { return this.insertBefore(node, null); }
    insertBefore(node, ref) {
      node.detach();
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (ref && idx < 0) throw new Error('NotFoundError');
      node.parentNode = this;
      if (idx < 0) this.children.push(node); else this.children.splice(idx, 0, node);
      return node;
    }
    remove() { this.detach(); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    matches(selector) {
      return selector.split(',').some(part => {
        const m = part.trim().match(/^([a-z]*)((?:\[[^\]]+\])*)$/);
        if (!m) throw new Error(`unsupported selector ${part}`);
        if (m[1] && this.tagName.toLowerCase() !== m[1]) return false;
        for (const [, name, value] of m[2].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
          if (value === undefined ? this.getAttribute(name) === null : this.getAttribute(name) !== value) return false;
        }
        return true;
      });
    }
    closest(selector) { for (let n = this; n; n = n.parentNode) if (n.matches?.(selector)) return n; return null; }
    descendants(out = []) { for (const c of this.children) { out.push(c); c.descendants(out); } return out; }
    querySelectorAll(selector) { return this.descendants().filter(n => n.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    removeEventListener(type, fn) { const list = this.listeners.get(type) || []; this.listeners.set(type, list.filter(f => f !== fn)); }
    emit(type, event = {}) { const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...event }; for (const fn of [...(this.listeners.get(type) || [])]) fn(ev); }
  }
  const doc = new Node('document');
  doc.body = doc.appendChild(new Node('body'));
  doc.head = doc.appendChild(new Node('head'));
  doc.createElement = tag => new Node(tag);
  doc.dispatchEvent = ev => doc.emit(ev.type, ev);
  return doc;
}

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
}

function mountPartitions({ projectIds, partitions, savedFails = false }) {
  const doc = createMiniDom();
  const list = doc.createElement('div');
  doc.body.appendChild(list);
  for (const pid of projectIds) {
    const block = doc.createElement('div');
    block.setAttribute('data-sidebar-section-drop-id', pid);
    const header = doc.createElement('div');
    header.setAttribute('data-testid', 'project-header');
    const options = doc.createElement('button');
    options.setAttribute('aria-label', 'Project options');
    header.appendChild(options);
    block.appendChild(header);
    block.appendChild(doc.createElement('div'));
    list.appendChild(block);
  }
  const observers = [];
  const calls = [];
  let stored = partitions;
  const context = vm.createContext({
    document: doc,
    KeyboardEvent: class { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } },
    MutationObserver: class { constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); } observe() {} disconnect() { this.disconnected = true; } },
    setTimeout,
    console
  });
  vm.runInContext(clientSource, context);
  const env = {
    adapter: { projectIdFromElement: el => el.closest('[data-sidebar-section-drop-id]')?.getAttribute('data-sidebar-section-drop-id') || '' },
    uiText: (zh, en) => en,
    notify: () => {},
    request: async (name, payload) => {
      calls.push({ name, payload });
      if (name === 'partitions.get') return { partitions: stored };
      if (name === 'partitions.save') {
        if (savedFails) throw new Error('disk full');
        stored = payload.partitions;
        return { partitions: payload.partitions };
      }
      throw new Error(`unexpected ${name}`);
    }
  };
  const api = context.__agyCreateProjectPartitions(env);
  const sequence = () => list.children.map(c => c.getAttribute('data-agy-partition-id')
    ? `[${c.getAttribute('data-agy-name')}]`
    : c.getAttribute('data-sidebar-section-drop-id'));
  return { doc, list, api, observers, calls, sequence, env };
}

test('sidebar groups members under a partition header at their first member, others unchanged', async () => {
  const ui = mountPartitions({
    projectIds: ['a', 'b', 'c', 'd'],
    partitions: [{ id: 'w', name: 'Work', collapsed: false, projectIds: ['d', 'b'] }]
  });
  ui.api.sync({ enabled: true });
  await flush();
  assert.deepEqual(ui.sequence(), ['a', '[Work]', 'b', 'd', 'c']);
  const header = ui.doc.querySelector('[data-agy-partition-id="w"]');
  assert.equal(header.getAttribute('aria-expanded'), 'true');
  assert.equal(header.children[2].textContent, '2');
});

test('collapsing a partition hides its projects and persists the flag', async () => {
  const ui = mountPartitions({
    projectIds: ['a', 'b', 'c'],
    partitions: [{ id: 'w', name: 'Work', collapsed: false, projectIds: ['b'] }]
  });
  ui.api.sync({ enabled: true });
  await flush();
  ui.doc.querySelector('[data-testid="agy-partition-header"]').emit('click');
  await flush();
  const block = ui.doc.querySelector('[data-sidebar-section-drop-id="b"]');
  assert.equal(block.style.display, 'none');
  const save = ui.calls.filter(c => c.name === 'partitions.save').at(-1);
  assert.equal(save.payload.partitions[0].collapsed, true);
  assert.equal(ui.doc.querySelector('[data-agy-partition-id="w"]').getAttribute('aria-expanded'), 'false');
});

test('turning the setting off removes headers, unhides projects and disconnects the observer', async () => {
  const ui = mountPartitions({
    projectIds: ['a', 'b'],
    partitions: [{ id: 'w', name: 'Work', collapsed: true, projectIds: ['b'] }]
  });
  ui.api.sync({ enabled: true });
  await flush();
  assert.equal(ui.doc.querySelector('[data-sidebar-section-drop-id="b"]').style.display, 'none');
  ui.api.sync({ enabled: false });
  assert.equal(ui.doc.querySelectorAll('[data-agy-partition-id]').length, 0);
  assert.equal(ui.doc.querySelector('[data-sidebar-section-drop-id="b"]').style.display, '');
  assert.equal(ui.observers[0].disconnected, true);
  assert.equal(ui.doc.head.querySelectorAll('[data-agy-project-partitions-style]').length, 0);
  assert.equal(ui.doc.listeners.get('pointerdown').length, 0);
});

test('project options menu gets move, remove and manage items for the clicked project', async () => {
  const ui = mountPartitions({
    projectIds: ['a', 'b'],
    partitions: [{ id: 'w', name: 'Work', collapsed: false, projectIds: ['b'] }, { id: 'h', name: 'Home', collapsed: false, projectIds: [] }]
  });
  ui.api.sync({ enabled: true });
  await flush();
  const optionsOfA = ui.doc.querySelector('[data-sidebar-section-drop-id="a"]').querySelector('button');
  ui.doc.emit('click', { target: optionsOfA });

  const menu = ui.doc.createElement('div');
  menu.setAttribute('role', 'menu');
  const native = ui.doc.createElement('div');
  native.setAttribute('role', 'menuitem');
  native.textContent = 'Archive';
  menu.appendChild(native);
  ui.doc.body.appendChild(menu);
  ui.observers[0].cb();
  await flush();

  const labels = menu.descendants().filter(n => n.getAttribute('data-testid')?.startsWith('agy-partition-menu-item')).map(n => n.textContent);
  assert.deepEqual(labels, ['Move to "Work"', 'Move to "Home"', 'Manage partitions…']);
  menu.descendants().find(n => n.textContent === 'Move to "Home"').emit('click');
  await flush();
  const save = ui.calls.filter(c => c.name === 'partitions.save').at(-1);
  // Compare as JSON: objects from the vm context have another Array prototype, which deepStrictEqual rejects.
  assert.equal(JSON.stringify(save.payload.partitions.map(p => [p.id, p.projectIds])), JSON.stringify([['w', ['b']], ['h', ['a']]]));
  assert.deepEqual(ui.sequence(), ['[Home]', 'a', '[Work]', 'b']);
});

test('a failed save reports the error and reloads the stored partitions', async () => {
  const ui = mountPartitions({
    projectIds: ['a'],
    partitions: [{ id: 'w', name: 'Work', collapsed: false, projectIds: ['a'] }],
    savedFails: true
  });
  let notified = null;
  ui.env.notify = payload => { notified = payload; };
  ui.api.sync({ enabled: true });
  await flush();
  ui.doc.querySelector('[data-testid="agy-partition-header"]').emit('click');
  await flush();
  assert.equal(notified?.tag, 'agy-project-partitions-error');
  assert.ok(ui.calls.some(c => c.name === 'partitions.get'));
});
