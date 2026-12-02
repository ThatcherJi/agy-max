import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { CHAT_FLOW_DEFAULTS, CHAT_FLOW_KEYS } from './settings.mjs';
import {
  createChatTreeStore,
  OUTSIDE_OF_PROJECT,
  patchProtoStringField,
  readBtwMetadata
} from './conversation-tree-store.mjs';
import { registerModule } from './service.mjs';
import { fields, string } from '../../lib/protobuf.mjs';
import { DEFAULT_SETTINGS } from '../../lib/settings.mjs';
import { createHookBus } from '../core/hook-bus.mjs';

import { toZhTw } from '../../lib/zh-tw.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const nativeClientSource = readFileSync(join(REPO_ROOT, 'lib', 'native-client.js'), 'utf8');
const nativeUiSource = readFileSync(join(REPO_ROOT, 'lib', 'native-ui.js'), 'utf8');
const chatTreeSource = readFileSync(join(REPO_ROOT, 'packages', 'chat-flow', 'native-chat-tree.js'), 'utf8');
const browserComposerSource = readFileSync(join(REPO_ROOT, 'packages', 'chat-flow', 'native-browser-composer.js'), 'utf8');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite') || createRequire(import.meta.url)('node:sqlite'));
} catch {}

test('chat-flow package owns inline-images, workbench, chat-tree, beta-ai, long-paste, and browser-composer scripts', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'module.json'), 'utf8'));
  assert.equal(manifest.id, 'chat-flow');
  assert.equal(manifest.defaultInstalled, true);
  assert.deepEqual(manifest.clientScripts, ['native-inline-images.js', 'prism-workbench.js', 'native-chat-tree.js', 'native-beta-ai.js', 'native-long-paste.js', 'native-hd-image-paste.js', 'native-browser-composer.js']);
  assert.equal(existsSync(join(import.meta.dirname, 'native-inline-images.js')), true);
  assert.equal(existsSync(join(import.meta.dirname, 'prism-workbench.js')), true);
  assert.equal(existsSync(join(import.meta.dirname, 'native-chat-tree.js')), true);
  assert.equal(existsSync(join(import.meta.dirname, 'native-beta-ai.js')), true);
  assert.equal(existsSync(join(import.meta.dirname, 'native-long-paste.js')), true);
  assert.equal(CHAT_FLOW_DEFAULTS.longPasteMode, 'chip');
  assert.equal(CHAT_FLOW_DEFAULTS.longPasteThreshold, 1000);
  assert.equal(existsSync(join(import.meta.dirname, 'native-hd-image-paste.js')), true);
  assert.equal(CHAT_FLOW_DEFAULTS.hdImagePaste, false);
  assert.equal(existsSync(join(import.meta.dirname, 'native-browser-composer.js')), true);
  assert.equal(CHAT_FLOW_DEFAULTS.inlineImages, true);
  assert.equal(CHAT_FLOW_DEFAULTS.conversationMove, true);
  assert.equal(CHAT_FLOW_DEFAULTS.btwSubtree, true);
  assert.equal(CHAT_FLOW_DEFAULTS.browserFloatingComposer, true);
  assert.equal(CHAT_FLOW_DEFAULTS.pinOverview, false);
  assert.equal(CHAT_FLOW_DEFAULTS.betaThinkingTranslate, false);
  assert.equal(CHAT_FLOW_DEFAULTS.betaComposerPredict, false);
  assert.ok(CHAT_FLOW_KEYS.includes('goalBar'));
  assert.ok(CHAT_FLOW_KEYS.includes('conversationMove'));
  assert.ok(CHAT_FLOW_KEYS.includes('btwSubtree'));
  assert.ok(CHAT_FLOW_KEYS.includes('browserFloatingComposer'));
  assert.ok(CHAT_FLOW_KEYS.includes('pinOverview'));
  assert.ok(CHAT_FLOW_KEYS.includes('betaThinkingTranslate'));
  assert.ok(CHAT_FLOW_KEYS.includes('betaComposerPredict'));
});

test('chat-flow tree store & RPCs persist project moves, SQLite metadata field 18, fold state, and aside detach', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-chat-tree-'));
  try {
    const dataDir = join(root, 'data');
    const appDir = join(root, 'app');
    mkdirSync(join(appDir, 'conversations'), { recursive: true });
    mkdirSync(join(appDir, 'annotations'), { recursive: true });
    writeFileSync(
      join(appDir, 'annotations', 'conv-main.pbtxt'),
      'title:"主对话"  side_question_cascade_ids:"btw-disk"  side_question_titles:{key:"btw-disk"  value:"后台生成的侧边对话概述"}\n',
      'utf8'
    );

    if (DatabaseSync) {
      const convDb = new DatabaseSync(join(appDir, 'conversations', 'conv-main.db'));
      convDb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
      const initialBlob = Buffer.concat([
        patchProtoStringField(Buffer.alloc(0), 7, 'file:///workspace/demo'),
        patchProtoStringField(Buffer.alloc(0), 18, 'proj-old')
      ]);
      convDb.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', initialBlob);
      convDb.close();

      const sumDb = new DatabaseSync(join(appDir, 'conversation_summaries.db'));
      sumDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT "");');
      sumDb.prepare('INSERT INTO conversation_summaries (conversation_id, project_id) VALUES (?, ?)').run('conv-main', 'proj-old');
      sumDb.close();
    }

    const store = createChatTreeStore(dataDir, { appDir });
    const movedToProj = store.moveProject('conv-main', 'proj-new');
    assert.equal(movedToProj.projectId, 'proj-new');

    if (DatabaseSync) {
      const convDb = new DatabaseSync(join(appDir, 'conversations', 'conv-main.db'), { readOnly: true });
      const blob = convDb.prepare('SELECT data FROM trajectory_metadata_blob WHERE id = ?').get('main').data;
      const decoded = fields(blob);
      assert.equal(string(decoded, 7), 'file:///workspace/demo');
      assert.equal(string(decoded, 18), 'proj-new');
      convDb.close();

      const sumDb = new DatabaseSync(join(appDir, 'conversation_summaries.db'), { readOnly: true });
      const sumRow = sumDb.prepare('SELECT project_id FROM conversation_summaries WHERE conversation_id = ?').get('conv-main');
      assert.equal(sumRow.project_id, 'proj-new');
      sumDb.close();
    }

    // Move to outside-of-project (belongs to no project)
    const movedOutside = store.moveProject('conv-main', '');
    assert.equal(movedOutside.projectId, OUTSIDE_OF_PROJECT);
    store.setFolded('conv-main', true);
    store.detachAside('btw-1');

    // Reload from disk and verify via registered chat-flow RPCs
    const curSettings = { ...CHAT_FLOW_DEFAULTS };
    const bus = createHookBus();
    await registerModule(bus, {
      pluginRoot: REPO_ROOT,
      dataDir,
      appDir,
      settings: { get: () => curSettings },
      remote: { markdown: async () => '' }
    });

    const { handled, reply: loaded } = await bus.dispatchRpc('chatTree.get', { method: 'chatTree.get' }, {});
    assert.equal(handled, true);
    assert.equal(loaded.projectOverrides['conv-main'], OUTSIDE_OF_PROJECT);
    assert.deepEqual(loaded.foldedAsides, ['conv-main']);
    assert.deepEqual(loaded.detachedAsides, ['btw-1']);
    assert.equal(loaded.btwMeta['btw-disk']?.parentId, 'conv-main');
    assert.equal(loaded.btwMeta['btw-disk']?.title, '后台生成的侧边对话概述');

    // Archive, restore, and permanent delete of /btw side chats persist & prune parent .pbtxt
    writeFileSync(join(appDir, 'conversations', 'btw-disk.db'), 'sqlite-stub', 'utf8');
    const archRes = await bus.dispatchRpc('chatTree.setAsideArchived', { conversationId: 'btw-disk', archived: true }, {});
    assert.equal(archRes.reply.archived, true);
    assert.deepEqual(archRes.reply.archivedAsides, ['btw-disk']);

    const unarchRes = await bus.dispatchRpc('chatTree.setAsideArchived', { conversationId: 'btw-disk', archived: false }, {});
    assert.equal(unarchRes.reply.archived, false);
    assert.deepEqual(unarchRes.reply.archivedAsides, []);

    const delRes = await bus.dispatchRpc('chatTree.deleteAside', { conversationId: 'btw-disk', parentConversationId: 'conv-main' }, {});
    assert.equal(delRes.reply.ok, true);
    assert.deepEqual(delRes.reply.deletedAsides, ['btw-disk']);
    const afterMeta = await bus.dispatchRpc('chatTree.btwMeta', {}, {});
    assert.equal(afterMeta.reply.btwMeta['btw-disk'], undefined);
    const parentPbtxtAfter = readFileSync(join(appDir, 'annotations', 'conv-main.pbtxt'), 'utf8');
    assert.equal(parentPbtxtAfter.includes('btw-disk'), false);
    assert.equal(parentPbtxtAfter.includes('主对话'), true);

    curSettings.conversationMove = false;
    await assert.rejects(
      () => bus.dispatchRpc('chatTree.moveProject', { conversationId: 'conv-main', projectId: 'proj-2' }, {}),
      /已关闭/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sidebar /btw child conversation tree nests under parent, preserves active child when folded, and supports detach & Codex project moves', async () => {
  const dispatched = [];
  const annotationUpdates = [];
  const forkedCalls = [];
  const deletedIds = [];
  const storeSubscribers = new Set();
  let activePath = '/c/main-1';

  const reduxState = {
    sidebarProjects: {
      projects: [
        { id: 'proj-vps', name: 'ubuntu - tencent-vps', folderUris: ['file:///srv/vps'] },
        { id: 'proj-web', name: 'web-frontend', folderUris: ['file:///srv/web'] },
        { id: 'proj-sidecar-1', name: 'agy-max/inspector', folderUris: ['file:///Users/demo/.gemini/antigravity/sidecar_data/agy-max'] },
        { id: 'proj-sidecar-2', name: 'swarm/swarm_board', folderUris: ['file:///tmp/swarm'] }
      ]
    },
    trajectorySummaries: {
      summaries: {
        'main-1': {
          summary: '确认运行中服务的源码路径',
          trajectoryType: 4,
          annotations: {
            sideQuestionCascadeIds: ['btw-1', 'btw-2'],
            sideQuestionTitles: {
              'btw-1': '目前这个2api的限流逻辑是什么',
              'btw-2': '第二个顺便问的问题'
            }
          },
          trajectoryMetadata: { projectId: 'proj-vps' }
        },
        'btw-1': {
          summary: '',
          trajectoryType: 22,
          createdTime: { seconds: 100 },
          annotations: {},
          trajectoryMetadata: { projectId: 'proj-vps' }
        },
        'btw-2': {
          summary: '',
          trajectoryType: 22,
          createdTime: { seconds: 200 },
          annotations: { sideQuestionCascadeIds: ['btw-nested'] },
          trajectoryMetadata: { projectId: 'proj-vps' }
        },
        'btw-nested': {
          summary: '嵌套侧边追问',
          trajectoryType: 22,
          createdTime: { seconds: 250 },
          annotations: {},
          trajectoryMetadata: { projectId: 'proj-vps' }
        },
        'loose-1': {
          summary: '独立测试对话',
          trajectoryType: 4,
          annotations: {},
          trajectoryMetadata: { projectId: OUTSIDE_OF_PROJECT }
        }
      }
    },
    sidePanelV2: {
      viewsByTreeKey: {
        'cascadeId:main-1': {
          tabs: [{ id: 'side_question__btw-new', content: { type: 'sideQuestionView', sideQuestionView: { cascadeId: 'btw-new', parentCascadeId: 'main-1' } } }]
        }
      }
    }
  };

  const mockStore = {
    getState: () => reduxState,
    subscribe(fn) {
      storeSubscribers.add(fn);
      return () => storeSubscribers.delete(fn);
    },
    dispatch(action) {
      dispatched.push(action);
      if (action.type === 'trajectorySummaries/applyStreamBatch') {
        for (const [cid, summaryProto] of action.payload.updates) {
          assert.equal(Array.isArray(summaryProto.workspaces), true, 'summaryProto.workspaces must be an array for byWorkspaceUri index');
          reduxState.trajectorySummaries.summaries[cid] = summaryProto;
        }
        for (const delId of action.payload.deletes) {
          delete reduxState.trajectorySummaries.summaries[delId];
        }
      }
      if (action.type === 'trajectorySummaries/applyOptimisticAnnotationBatch') {
        const { cascadeIds, annotations } = action.payload;
        for (const cid of cascadeIds) {
          const entry = reduxState.trajectorySummaries.summaries[cid];
          if (!entry) continue;
          entry.annotations ||= {};
          if (annotations.title !== undefined) entry.annotations.title = annotations.title;
          if (annotations.projectId !== undefined) {
            entry.trajectoryMetadata ||= {};
            entry.trajectoryMetadata.projectId = annotations.projectId;
          }
          if (annotations.removeSideQuestionCascadeId) {
            entry.annotations.sideQuestionCascadeIds = (entry.annotations.sideQuestionCascadeIds || [])
              .filter(x => x !== annotations.removeSideQuestionCascadeId);
          }
        }
      }
      if (action.type === 'multiConvoLayout/setLayoutFromUrl' && Array.isArray(action.payload?.ids) && action.payload.ids[0]) {
        reduxState.multiConvoLayout = {
          rootNode: { type: 'pane', id: 'pane-1', cascadeId: action.payload.ids[0] },
          focusedPaneId: 'pane-1'
        };
      }
      if (action.type === 'conversation/setCascadeId' && action.payload?.cascadeId) {
        reduxState.conversation = { convoState: { type: 'active', cascadeId: action.payload.cascadeId } };
      }
      // Match real Redux: store.dispatch() synchronously invokes all subscribers before returning!
      for (const sub of [...storeSubscribers]) sub();
    }
  };

  const mockService = {
    forkConversation: async req => {
      forkedCalls.push(req);
      const newId = `promoted-${req.sourceCascadeId}`;
      reduxState.trajectorySummaries.summaries[newId] = {
        summary: '',
        trajectoryType: 4,
        annotations: {},
        trajectoryMetadata: { projectId: 'proj-vps' }
      };
      return { newCascadeId: newId };
    },
    updateConversationAnnotations: async (ids, ann, merge) => {
      annotationUpdates.push({ ids, ann, merge });
    },
    deleteCascadeTrajectory: async id => {
      deletedIds.push(id);
      delete reduxState.trajectorySummaries.summaries[id];
    }
  };

  const rootAnchor = {
    __reactFiber$1: {
      tag: 10,
      type: {},
      memoizedProps: { value: { store: mockStore } },
      return: {
        tag: 10,
        type: {},
        memoizedProps: { value: mockService },
        return: null
      }
    }
  };

  const nativeSidebarItems = args => {
    const out = [];
    for (const g of args.groups || []) {
      out.push({ type: 'header', id: `header-${g.id}`, label: g.label });
      const limit = (args.onlyShowFirstFewConvos?.[g.id] ?? false) ? 1 : g.items.length;
      for (const it of g.items.slice(0, limit)) {
        out.push({ type: 'row', id: it.cascadeId, cascadeId: it.cascadeId, isIndented: g.id !== 'standalone', groupId: g.id });
      }
      if (g.items.length > limit) {
        out.push({ type: 'show-more', id: `show-more-${g.id}`, groupId: g.id, isIndented: true });
      }
    }
    return out;
  };

  const listeners = new Map();
  const dispatchedKeys = [];
  const projHeaders = [];
  const appendedBodyNodes = [];
  const rowWrappers = new Map();
  function makeRowWrap(cid, secId = 'proj-vps', top = 0, bottom = 32) {
    const attrs = new Map([
      ['data-sidebar-row-id', cid],
      ['data-sidebar-section-id', secId]
    ]);
    const children = [];
    const titleParent = {
      firstChild: { name: 'title' },
      insertBefore(node) { children.unshift(node); }
    };
    const rowInner = {
      querySelector(sel) { return sel === '.truncate' ? { parentElement: titleParent } : null; }
    };
    return {
      classList: { contains: () => true },
      getBoundingClientRect: () => ({ left: 0, right: 240, top, bottom, width: 240, height: bottom - top }),
      getAttribute: k => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      querySelector(sel) {
        if (sel === '.agy-sidebar-row') return rowInner;
        if (sel === '[data-agy-btw-fold-btn="1"]') return children.find(c => !c.removed && c.attrs?.get('data-agy-btw-fold-btn') === '1') || null;
        return null;
      },
      appendChild(node) {
        children.push(node);
        return node;
      },
      closest(sel) {
        if (sel.includes('[data-sidebar-row-id]')) return this;
        return null;
      },
      _attrs: attrs,
      _children: children
    };
  }
  rowWrappers.set('main-1', makeRowWrap('main-1', 'proj-vps', 40, 72));
  rowWrappers.set('btw-1', makeRowWrap('btw-1', 'proj-vps', 74, 106));
  rowWrappers.set('btw-2', makeRowWrap('btw-2', 'proj-vps', 108, 140));
  rowWrappers.set('btw-nested', makeRowWrap('btw-nested', 'proj-vps', 142, 174));
  rowWrappers.set('loose-1', makeRowWrap('loose-1', 'standalone', 260, 292));

  const fakeDoc = {
    head: { appendChild() {} },
    body: { appendChild(el) { appendedBodyNodes.push(el); } },
    createElement(tag) {
      const attrs = new Map();
      const kids = [];
      const handlers = {};
      return {
        tag,
        attrs,
        style: {},
        textContent: '',
        className: '',
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: k => attrs.get(k) ?? null,
        removeAttribute: k => attrs.delete(k),
        append: (...nodes) => kids.push(...nodes),
        addEventListener: (ev, fn) => { handlers[ev] = fn; },
        querySelector: sel => {
          if (sel === '[data-agy-btw-count="1"]') return kids[1];
          if (sel === '[data-agy-pill-text="1"]') return kids[1];
          return null;
        },
        remove() {
          this.removed = true;
          const idx = appendedBodyNodes.indexOf(this);
          if (idx >= 0) appendedBodyNodes.splice(idx, 1);
        },
        _handlers: handlers
      };
    },
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
    dispatchEvent() {},
    // Simulate Antigravity's fullscreen pointer-drag-shield blocking elementFromPoint completely!
    elementFromPoint() { return { dataset: { testid: 'pointer-drag-shield' }, closest: () => null }; },
    querySelector(sel) {
      if (sel.includes('Message input')) return rootAnchor;
      if (sel === '[data-testid="pointer-drag-shield"]') {
        return appendedBodyNodes.find(n => n.getAttribute?.('data-testid') === 'pointer-drag-shield') || null;
      }
      if (sel.includes('conversation-list-sidebar')) {
        return { getBoundingClientRect: () => ({ left: 0, right: 260, top: 0, bottom: 600, width: 260, height: 600 }) };
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-sidebar-row-id]') return [...rowWrappers.values()];
      if (sel === '[data-testid="project-header"]') return projHeaders;
      if (sel === '[data-testid="pointer-drag-shield"]') {
        return appendedBodyNodes.filter(n => n.getAttribute?.('data-testid') === 'pointer-drag-shield');
      }
      if (sel === '[data-agy-project-drop-target="1"]') {
        return [...projHeaders, ...rowWrappers.values()].filter(el => el.getAttribute?.('data-agy-project-drop-target') === '1');
      }
      if (sel === '.surface-composer-card') {
        return composerCards;
      }
      return [];
    }
  };
  const composerCards = [];

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
    dispatchEvent(ev) { dispatchedKeys.push(ev.key); }
  };

  const rpcCalls = [];
  const navigations = [];
  const sandbox = vm.createContext({
    React: {
      Fragment: 'Fragment',
      useState: init => [init, () => {}],
      createElement: (type, props, ...ch) => ({ type, props, ch })
    },
    B: { createElement: (type, props, ...ch) => ({ type, props, ch }) },
    KeyboardEvent: class { constructor(type, init = {}) { this.type = type; this.key = init.key; } },
    YF: { ConversationAnnotationsSchema: { members: 1 } },
    Wb: (_schema, obj) => obj,
    I: {},
    tc: x => x,
    HU: () => 0,
    IJ: null,
    LN: null,
    VD: null,
    document: fakeDoc,
    window: fakeWin,
    location: { get pathname() { return activePath; }, search: '' },
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    CSS: { escape: s => s },
    __agyNativeBindings: {
      names: { resolve: 'sjc', segment: 'Yyc', menu: 'lHc', sidebarItems: 'VWc' },
      dq: 'Icon'
    },
    VWc: nativeSidebarItems
  });
  sandbox.globalThis = sandbox;

  vm.runInContext(nativeClientSource, sandbox);
  vm.runInContext(chatTreeSource, sandbox);

  const adapter = sandbox.__agyNativeAdapter;
  const chatTree = sandbox.__agyCreateChatTree({
    adapter,
    request: async (method, payload) => {
      rpcCalls.push({ method, payload });
      if (method === 'chatTree.get') {
        return {
          projectOverrides: {},
          detachedAsides: [],
          btwMeta: {
            'btw-from-pbtxt': {
              parentId: 'main-1',
              title: '后台自动概述的侧边标题',
              hasBackendSummary: true,
              updatedAtSec: 1700000500,
              createdAtSec: 1700000400,
              stepCount: 4
            }
          }
        };
      }
      return { ok: true };
    },
    options: () => ({ enabled: true, conversationMove: true, btwSubtree: true }),
    currentId: () => activePath.replace('/c/', ''),
    navigateToConversation: async (newId, projectId) => { navigations.push({ newId, projectId }); activePath = `/c/${newId}`; },
    notify() {},
    uiText: zh => zh
  });

  chatTree.sync({ moveEnabled: true, btwEnabled: true });
  await new Promise(r => setImmediate(r));

  // 1. Verify /btw child rows (including flattened nested /btw) render directly beneath main-1
  const groups = [
    { id: 'proj-vps', label: 'ubuntu - tencent-vps', items: [{ cascadeId: 'main-1' }] },
    { id: 'standalone', label: 'Conversations', items: [{ cascadeId: 'loose-1' }] }
  ];
  const flat1 = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  const rowIds1 = JSON.parse(JSON.stringify(
    flat1.filter(x => x.type === 'row').map(x => [x.cascadeId, Boolean(x.agyAside), x.agyParentId || ''])
  ));
  assert.deepEqual(rowIds1, [
    ['main-1', false, ''],
    ['btw-1', true, 'main-1'],
    ['btw-2', true, 'main-1'],
    ['btw-from-pbtxt', true, 'main-1'],
    ['btw-nested', true, 'main-1'],
    ['loose-1', false, '']
  ]);
  // Backend AI summary from pbtxt & sideQuestionTitles hydrated into Redux summaries with IDLE status (even when missing from summaries DB)
  assert.equal(reduxState.trajectorySummaries.summaries['btw-1'].annotations.title, '目前这个2api的限流逻辑是什么');
  assert.equal(reduxState.trajectorySummaries.summaries['btw-from-pbtxt'].summary, '后台自动概述的侧边标题');
  assert.equal(reduxState.trajectorySummaries.summaries['btw-from-pbtxt'].status, 1);
  assert.equal(reduxState.trajectorySummaries.summaries['btw-from-pbtxt'].notFullyIdle, false);
  // Regression guard: never override @tanstack/react-virtual's inline position:absolute on [data-sidebar-row-id]
  assert.equal(/\[data-sidebar-row-id\][^{]*\{\s*position:\s*relative\s*!important/.test(chatTreeSource), false);
  // Main conversation row mounts a left-gutter fold chevron (without shifting title), and child row gets right-indented project marker
  assert.equal(rowWrappers.get('main-1').getAttribute('data-agy-btw-parent'), '1');
  assert.equal(rowWrappers.get('main-1').getAttribute('data-agy-btw-project-parent'), '1');
  assert.equal(rowWrappers.get('main-1').getAttribute('data-agy-btw-folded'), '0');
  const foldBtn = rowWrappers.get('main-1').querySelector('[data-agy-btw-fold-btn="1"]');
  assert.ok(foldBtn, 'Expected fold toggle button on main-1');
  assert.equal(foldBtn.getAttribute('data-folded'), '0');
  assert.equal(foldBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(rowWrappers.get('btw-1').getAttribute('data-agy-btw-child'), '1');
  assert.equal(rowWrappers.get('btw-1').getAttribute('data-agy-btw-project-row'), '1');

  // Clicking the fold button folds all /btw child rows under main-1 and persists via chatTree.setFolded; clicking again unfolds them
  foldBtn._handlers.click({ preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setImmediate(r));
  assert.equal(foldBtn.getAttribute('data-folded'), '1');
  assert.equal(foldBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(rpcCalls.some(c => c.method === 'chatTree.setFolded' && c.payload.parentConversationId === 'main-1' && c.payload.folded === true));
  const flatFolded = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.deepEqual(
    JSON.parse(JSON.stringify(flatFolded.filter(x => x.type === 'row').map(x => x.cascadeId))),
    ['main-1', 'loose-1']
  );

  foldBtn._handlers.click({ preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setImmediate(r));
  assert.equal(foldBtn.getAttribute('data-folded'), '0');
  const flatUnfolded = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.equal(flatUnfolded.filter(x => x.type === 'row').length, 6);

  // 2. Sidecar internal projects (agy-max/inspector, swarm/swarm_board) are filtered out of movableProjects
  const movableIds = Array.from(adapter.movableProjects().map(p => p.id));
  assert.deepEqual(movableIds, ['proj-vps', 'proj-web']);

  // 3. Main conversation right-click menu stays clean without any "移动到项目" submenu (pure drag-and-drop!)
  const mainMenu = chatTree.extendConversationMenu('main-1', {}, [
    { id: 'rename', label: 'Rename' },
    { id: 'pin', label: 'Pin' },
    { id: 'agy-pin-project', label: 'Pin Entire Project' },
    { id: 'mark-read', label: 'Mark Unread' }
  ]);
  assert.deepEqual(Array.from(mainMenu.map(x => x.id)), ['rename', 'pin', 'agy-pin-project', 'mark-read']);

  // 4. Geometry-based sidebar drag-and-drop works even when pointer-drag-shield blocks elementFromPoint:
  //    - Dragging loose-1 over proj-vps header highlights header, shows cursor pill, dispatches Escape to cancel native reorder, and moves to proj-vps!
  const projHeaderBtn = {
    _attrs: new Map([['data-project-label', 'ubuntu - tencent-vps']]),
    __reactFiber$1: { memoizedProps: { projectId: 'proj-vps' }, return: null },
    getBoundingClientRect: () => ({ left: 4, right: 236, top: 8, bottom: 38, width: 232, height: 30 }),
    setAttribute(k, v) { this._attrs.set(k, v); },
    getAttribute(k) { return this._attrs.get(k) ?? null; },
    removeAttribute(k) { this._attrs.delete(k); }
  };
  projHeaders.push(projHeaderBtn);

  listeners.get('pointerdown')({ button: 0, clientX: 40, clientY: 270, target: rowWrappers.get('loose-1') });
  listeners.get('pointermove')({ buttons: 1, clientX: 45, clientY: 22 });
  assert.equal(projHeaderBtn.getAttribute('data-agy-project-drop-target'), '1');
  assert.equal(appendedBodyNodes.length, 1);
  assert.equal(appendedBodyNodes[0].getAttribute('data-testid'), 'agy-drag-move-pill');
  listeners.get('pointerup')({});
  await new Promise(r => setImmediate(r));
  assert.ok(dispatchedKeys.includes('Escape'));
  assert.equal(projHeaderBtn.getAttribute('data-agy-project-drop-target'), null);
  assert.equal(appendedBodyNodes.length, 0);
  assert.equal(adapter.conversationProjectId('loose-1'), 'proj-vps');

  //    - Dragging main-1 onto standalone row loose-1 (or standalone section) moves it to OUTSIDE_OF_PROJECT, then back onto proj-vps row!
  await chatTree.moveConversation('main-1', OUTSIDE_OF_PROJECT);
  assert.equal(adapter.conversationProjectId('main-1'), OUTSIDE_OF_PROJECT);
  listeners.get('pointerdown')({ button: 0, clientX: 40, clientY: 270, target: rowWrappers.get('main-1') });
  listeners.get('pointermove')({ buttons: 1, clientX: 42, clientY: 90 }); // hits btw-1 row inside proj-vps!
  listeners.get('pointerup')({});
  await new Promise(r => setImmediate(r));
  assert.equal(adapter.conversationProjectId('main-1'), 'proj-vps');

  // 4b. Anti-freeze guards:
  //     - HTML5 dragstart on sidebar row is prevented so browser never hijacks pointerup
  //     - Window blur mid-drag aborts native Vad shield, clears cursor:grabbing, and removes orphaned pointer-drag-shield
  //     - mouseup fallback commits move even when OS drops pointerup
  let dragPrevented = false;
  listeners.get('dragstart')({ target: rowWrappers.get('loose-1'), preventDefault() { dragPrevented = true; } });
  assert.equal(dragPrevented, true);

  await chatTree.moveConversation('loose-1', OUTSIDE_OF_PROJECT);
  assert.equal(adapter.conversationProjectId('loose-1'), OUTSIDE_OF_PROJECT);
  listeners.get('pointerdown')({ button: 0, clientX: 40, clientY: 270, target: rowWrappers.get('loose-1') });
  // Simulate Antigravity's Vad mounting pointer-drag-shield + cursor:grabbing once drag crosses threshold:
  const stuckShield = fakeDoc.createElement('div');
  stuckShield.setAttribute('data-testid', 'pointer-drag-shield');
  appendedBodyNodes.push(stuckShield);
  fakeDoc.body.style = { cursor: 'grabbing', userSelect: 'none' };
  listeners.get('pointermove')({ buttons: 1, clientX: 45, clientY: 22 });
  assert.equal(projHeaderBtn.getAttribute('data-agy-project-drop-target'), '1');
  listeners.get('blur')({});
  assert.equal(projHeaderBtn.getAttribute('data-agy-project-drop-target'), null);
  assert.equal(appendedBodyNodes.length, 0, 'Both drag pill and orphaned pointer-drag-shield must be cleaned up on blur');
  assert.equal(fakeDoc.body.style.cursor, '');

  listeners.get('pointerdown')({ button: 0, clientX: 40, clientY: 270, target: rowWrappers.get('loose-1') });
  listeners.get('pointermove')({ buttons: 1, clientX: 45, clientY: 22 });
  // Simulate macOS trackpad dropping pointerup and only firing mouseup:
  listeners.get('mouseup')({});
  await new Promise(r => setImmediate(r));
  assert.equal(adapter.conversationProjectId('loose-1'), 'proj-vps');

  // 4c. activateConversationPane dispatches multiConvoLayout/setLayoutFromUrl + conversation/setCascadeId
  //     EVEN AFTER projectOverrides is non-empty (regression guard against synchronous store.subscribe recursion!)
  assert.ok(rpcCalls.some(c => c.method === 'chatTree.moveProject' && c.payload.conversationId === 'loose-1' && c.payload.projectId === 'proj-vps'));
  assert.equal(adapter.activateConversationPane('btw-1'), true);
  assert.equal(reduxState.multiConvoLayout?.rootNode?.cascadeId, 'btw-1');
  assert.equal(reduxState.conversation?.convoState?.cascadeId, 'btw-1');
  assert.equal(adapter.activateConversationPane('main-1'), true);
  assert.equal(reduxState.multiConvoLayout?.rootNode?.cascadeId, 'main-1');
  assert.equal(reduxState.conversation?.convoState?.cascadeId, 'main-1');

  // 5. /btw child menu offers "独立为主对话" (detach) instead of top-level Move to Project
  const childMenu = chatTree.extendConversationMenu('btw-1', {}, [{ id: 'rename', label: 'Rename' }]);
  assert.equal(childMenu.some(x => x.id === 'agy-move-to-project'), false);
  const detachItem = childMenu.find(x => x.id === 'agy-btw-detach');
  assert.ok(detachItem);
  await detachItem.onClick();
  assert.equal(forkedCalls.length, 1);

  // 5b. /btw child Archive, Restore, and Delete override native broken handlers and never resurrect as zombies
  let nativeArchiveCalled = false, nativeDeleteCalled = false;
  const btw2Menu = chatTree.extendConversationMenu('btw-2', {}, [
    { id: 'rename', label: 'Rename' },
    { id: 'pin', label: 'Pin' },
    { id: 'archive', label: 'Archive', onClick: () => { nativeArchiveCalled = true; } },
    { id: 'delete', label: 'Delete', onClick: () => { nativeDeleteCalled = true; } }
  ]);
  assert.equal(btw2Menu.some(x => x.id === 'pin'), false, 'pin hidden on nested /btw row');
  const originalArchive = adapter.archiveBtwConversation;
  adapter.archiveBtwConversation = async () => { throw new Error('archive failed'); };
  assert.equal(await chatTree.archiveSideConversation('btw-2', true), false);
  adapter.archiveBtwConversation = originalArchive;
  const flatAfterFailedArchive = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.equal(flatAfterFailedArchive.some(x => x.cascadeId === 'btw-2'), true, 'failed side-chat archive restores local visibility');
  await btw2Menu.find(x => x.id === 'archive').onClick();
  await new Promise(r => setImmediate(r));
  assert.equal(nativeArchiveCalled, false, 'must intercept native archive so code=5 not-on-disk never fires');
  assert.ok(rpcCalls.some(c => c.method === 'chatTree.setAsideArchived' && c.payload.conversationId === 'btw-2' && c.payload.archived === true));
  const flatAfterArch = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.equal(flatAfterArch.some(x => x.cascadeId === 'btw-2'), false, 'archived /btw hidden from active sidebar');
  const flatArchivedView = sandbox.VWc({ groupBy: 'project', groups: [], archivedOnly: true, onlyShowFirstFewConvos: {} });
  assert.equal(flatArchivedView.some(x => x.cascadeId === 'btw-2'), true, 'archived /btw appears in archivedOnly view');

  const btw2ArchivedMenu = chatTree.extendConversationMenu('btw-2', { isArchived: true }, [
    { id: 'restore', label: 'Restore', onClick: () => { nativeArchiveCalled = true; } },
    { id: 'delete', label: 'Delete Permanently', onClick: () => { nativeDeleteCalled = true; } }
  ]);
  await btw2ArchivedMenu.find(x => x.id === 'restore').onClick();
  await new Promise(r => setImmediate(r));
  assert.equal(nativeArchiveCalled, false);
  const flatAfterRestore = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.equal(flatAfterRestore.some(x => x.cascadeId === 'btw-2'), true, 'restored /btw returns to active sidebar');

  await btw2Menu.find(x => x.id === 'delete').onClick();
  await new Promise(r => setImmediate(r));
  assert.equal(nativeDeleteCalled, false);
  assert.ok(rpcCalls.some(c => c.method === 'chatTree.deleteAside' && c.payload.conversationId === 'btw-2'));
  adapter.hydrateBtwSummaries();
  const flatAfterDelete = sandbox.VWc({ groupBy: 'project', groups, onlyShowFirstFewConvos: {} });
  assert.equal(flatAfterDelete.some(x => x.cascadeId === 'btw-2'), false, 'deleted /btw never resurrects after hydrate');
  assert.equal(forkedCalls[0].sourceCascadeId, 'btw-1');
  assert.ok(deletedIds.includes('btw-1'));
  assert.equal(navigations.at(-1)?.newId, 'promoted-btw-1');

  // 6. Newly created /btw conversation auto-closes cramped right sideQuestionView tab & navigates main pane when idle
  activePath = '/c/main-1';
  reduxState.trajectorySummaries.summaries['btw-new'] = {
    summary: '新发起的侧边对话',
    trajectoryType: 22,
    annotations: {},
    trajectoryMetadata: { projectId: OUTSIDE_OF_PROJECT }
  };
  reduxState.trajectorySummaries.summaries['main-1'].annotations.sideQuestionCascadeIds.push('btw-new');
  for (const sub of storeSubscribers) sub();
  await new Promise(r => setImmediate(r));
  assert.ok(dispatched.some(a => a.type === 'sidePanelV2/closeTabs' && a.payload.tabIds.includes('side_question__btw-new')));
  assert.equal(activePath, '/c/btw-new');

  // 7. Dragging any sidebar conversation (including /btw child rows, even with moveEnabled=false) into a composer card
  //    highlights the card, shows reference pill, attaches reference, suppresses click navigation, and supports HTML5 drop
  const attachedConvos = [];
  adapter.attachConversationToComposer = async (info, card) => {
    attachedConvos.push({ ...info, card });
    return { ok: true, mode: 'mention' };
  };
  const composerCard = fakeDoc.createElement('div');
  composerCard.getBoundingClientRect = () => ({ left: 360, right: 920, top: 580, bottom: 720, width: 560, height: 140 });
  composerCards.push(composerCard);

  chatTree.sync({ enabled: true, moveEnabled: false, btwEnabled: true });
  activePath = '/c/main-1';
  listeners.get('pointerdown')({ button: 0, clientX: 40, clientY: 120, target: rowWrappers.get('btw-2') });
  listeners.get('pointermove')({ buttons: 1, clientX: 520, clientY: 640 });
  assert.equal(composerCard.getAttribute('data-agy-convo-drop-target'), '1');
  assert.equal(appendedBodyNodes.length, 1);
  assert.match(appendedBodyNodes[0].querySelector('[data-agy-pill-text="1"]').textContent, /^松手引用「/);
  listeners.get('pointerup')({});
  await new Promise(r => setImmediate(r));
  assert.equal(composerCard.getAttribute('data-agy-convo-drop-target'), null);
  assert.equal(attachedConvos.length, 1);
  assert.equal(attachedConvos[0].id, 'btw-2');

  // Trailing click right after composer drop is swallowed and must not activate btw-2 pane
  let clickStopped = false;
  listeners.get('click')({
    target: rowWrappers.get('btw-2'),
    preventDefault() {},
    stopPropagation() { clickStopped = true; },
    stopImmediatePropagation() { clickStopped = true; }
  });
  assert.equal(clickStopped, true);
  assert.notEqual(reduxState.conversation?.convoState?.cascadeId, 'btw-2');

  // HTML5 draggable="true" row (chatModeBeta) is not blocked on dragstart and drops cleanly via text/agy-conversation-id
  rowWrappers.get('loose-1').setAttribute('draggable', 'true');
  let html5Prevented = false;
  listeners.get('dragstart')({ target: rowWrappers.get('loose-1'), preventDefault() { html5Prevented = true; } });
  assert.equal(html5Prevented, false);
  const dt = {
    types: ['text/agy-conversation-id'],
    dropEffect: 'none',
    getData: k => (k === 'text/agy-conversation-id' ? 'loose-1' : '')
  };
  listeners.get('dragover')({ clientX: 500, clientY: 640, dataTransfer: dt, preventDefault() {} });
  assert.equal(composerCard.getAttribute('data-agy-convo-drop-target'), '1');
  listeners.get('drop')({ clientX: 500, clientY: 640, dataTransfer: dt, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setImmediate(r));
  assert.equal(composerCard.getAttribute('data-agy-convo-drop-target'), null);
  assert.equal(attachedConvos.length, 2);
  assert.equal(attachedConvos[1].id, 'loose-1');

  // Disabling chat-flow unmounts listeners cleanly
  chatTree.sync({ enabled: false, moveEnabled: false, btwEnabled: false });
  assert.equal(listeners.has('pointerdown'), false);
  assert.equal(listeners.has('drop'), false);

  chatTree.dispose();
  adapter.dispose();
});

test('extendedMenu nests Copy Conversation as Markdown inside the native Copy submenu', () => {
  const nodes = [];
  const mkNode = () => ({
    dataset: {},
    isConnected: false,
    append(c) { c.isConnected = true; },
    setAttribute() {},
    addEventListener() {},
    remove() { this.isConnected = false; }
  });
  const doc = {
    readyState: 'complete',
    head: mkNode(),
    body: mkNode(),
    documentElement: { toggleAttribute() {}, removeAttribute() {}, hasAttribute: () => false },
    createElement() { const n = mkNode(); nodes.push(n); return n; },
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null
  };
  const ctx = vm.createContext({
    document: doc,
    location: { pathname: '/' },
    AbortController,
    React: { createElement: (t, p, ...c) => ({ t, p, c }) },
    ReactDOM: { createRoot() { throw new Error('unused'); } },
    HC() {},
    dq: ({ name }) => ({ icon: name }),
    lHc: () => [
      { id: 'rename', label: 'Rename' },
      {
        id: 'copy',
        type: 'submenu',
        label: 'Copy',
        items: [
          { id: 'copy-0', label: 'Conversation Name' },
          { id: 'copy-1', label: 'Conversation ID' }
        ]
      },
      { id: 'split', type: 'submenu', label: 'Split', items: [] }
    ],
    __agyNativeBindings: { names: { menu: 'lHc' } },
    __agyNativeAdapter: { wrap() {} },
    __agyNativeDefaults: DEFAULT_SETTINGS,
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {}
  });
  vm.runInContext(nativeUiSource, ctx);
  const menuItems = ctx.lHc('conv-123', {});
  // Top-level menu does NOT have duplicate agy-copy-session-md
  assert.equal(menuItems.some(it => it.id === 'agy-copy-session-md'), false);
  // Instead it is nested cleanly inside the Copy submenu!
  const copySub = menuItems.find(it => it.id === 'copy');
  assert.ok(copySub);
  assert.ok(copySub.items.some(it => it.id === 'agy-copy-session-md'));
  ctx.__agyPowertools.dispose();
});

test('corrupt state file is backed up and starts empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ct-corrupt-'));
  try {
    writeFileSync(join(dir, 'chat-flow-tree.json'), '{not json');
    const store = createChatTreeStore(dir);
    assert.deepEqual(store.get().projectOverrides, {});
    const backups = readdirSync(dir).filter(f => f.startsWith('chat-flow-tree.json.corrupt-'));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), '{not json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows sharing violations retry atomic chat-tree writes with no temporary files left', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ct-windows-'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const rename = fs.renameSync;
  const paths = [];
  const stub = mock.method(fs, 'renameSync', (from, to) => {
    paths.push(from);
    if (paths.length === 1) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    return rename(from, to);
  });
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    syncBuiltinESMExports();
    const store = createChatTreeStore(dir);
    store.setFolded('parent', true);
    store.detachAside('side');
    assert.equal(paths.length, 3);
    assert.equal(paths[0], paths[1]);
    assert.notEqual(paths[0], paths[2]);
    assert.deepEqual(readdirSync(dir), ['chat-flow-tree.json']);
    assert.deepEqual(createChatTreeStore(dir).get().detachedAsides, ['side']);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', platform);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unreadable state file does not wipe saved state on write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ct-ebusy-'));
  try {
    const filePath = join(dir, 'chat-flow-tree.json');
    // A directory where the file should be makes readFileSync fail with a non-ENOENT error (EISDIR), like EBUSY/EACCES.
    mkdirSync(filePath);
    const store = createChatTreeStore(dir);
    assert.deepEqual(store.get().projectOverrides, {});
    assert.throws(() => store.moveProject('conv-1', 'proj-1'));
    assert.throws(() => store.setFolded('conv-1', true));

    rmSync(filePath, { recursive: true, force: true });
    writeFileSync(filePath, JSON.stringify({ projectOverrides: { 'conv-1': 'proj-1' } }));
    // The failed read was not cached as an empty state, so the saved override is visible again.
    assert.equal(store.get().projectOverrides['conv-1'], 'proj-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed move save does not leak into the next save', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ct-rollback-'));
  try {
    const filePath = join(dir, 'chat-flow-tree.json');
    const store = createChatTreeStore(dir);
    store.moveProject('conv-1', 'proj-1');
    // A non-empty directory at the target path makes the atomic rename fail.
    rmSync(filePath);
    mkdirSync(join(filePath, 'blocker'), { recursive: true });
    assert.throws(() => store.moveProject('conv-2', 'proj-2'));
    assert.equal(store.projectOverride('conv-2'), '');
    rmSync(filePath, { recursive: true, force: true });
    store.setFolded('conv-1', true);
    const saved = JSON.parse(readFileSync(filePath, 'utf8'));
    assert.deepEqual(saved.projectOverrides, { 'conv-1': 'proj-1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBtwMetadata reuses parsed annotations until a file changes', () => {
  const appDir = mkdtempSync(join(tmpdir(), 'agy-ct-ann-'));
  try {
    const annDir = join(appDir, 'annotations');
    mkdirSync(annDir, { recursive: true });
    const file = join(annDir, 'main-1.pbtxt');
    const write = title => writeFileSync(file, `side_question_cascade_ids:"btw-1"  side_question_titles:{key:"btw-1"  value:"${title}"}\n`);
    const t0 = new Date('2026-01-01T00:00:00Z');
    write('AAAA');
    utimesSync(file, t0, t0);
    assert.equal(readBtwMetadata(appDir)['btw-1'].title, 'AAAA');
    // Same size and mtime: served from cache without re-reading.
    write('BBBB');
    utimesSync(file, t0, t0);
    assert.equal(readBtwMetadata(appDir)['btw-1'].title, 'AAAA');
    // A real change (new mtime) is picked up.
    write('CCCC');
    utimesSync(file, t0, new Date(t0.getTime() + 5000));
    assert.equal(readBtwMetadata(appDir)['btw-1'].title, 'CCCC');
    rmSync(file);
    assert.deepEqual(readBtwMetadata(appDir), {});
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});

test('patchProtoStringField rejects malformed blobs and keeps other fields intact', () => {
  // Field 18, wire type 2, claims 5 bytes but only 1 follows.
  assert.throws(() => patchProtoStringField(Buffer.from([0x92, 0x01, 0x05, 0x61]), 18, 'x'), /overruns/);
  // Truncated varint tag.
  assert.throws(() => patchProtoStringField(Buffer.from([0x80]), 18, 'x'), /truncated/);
  // Unsupported wire type 3 (start group).
  assert.throws(() => patchProtoStringField(Buffer.from([0x0b]), 18, 'x'), /wire type 3/);

  const base = Buffer.concat([
    Buffer.from([0x08, 0x2a]),
    patchProtoStringField(Buffer.alloc(0), 7, 'file:///workspace/demo'),
    patchProtoStringField(Buffer.alloc(0), 18, 'proj-old')
  ]);
  const patched = patchProtoStringField(base, 18, 'proj-new');
  assert.deepEqual(patched.subarray(0, 2), Buffer.from([0x08, 0x2a]));
  const decoded = fields(patched);
  assert.equal(string(decoded, 7), 'file:///workspace/demo');
  assert.equal(string(decoded, 18), 'proj-new');
});

test('detachSideConversation persists parent project via chatTree.detachAside when conversationMove is disabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ct-detach-nomove-'));
  try {
    const dataDir = join(root, 'data');
    const appDir = join(root, 'app');
    const curSettings = { ...CHAT_FLOW_DEFAULTS, conversationMove: false, btwSubtree: true };
    const bus = createHookBus();
    await registerModule(bus, {
      pluginRoot: REPO_ROOT,
      dataDir,
      appDir,
      settings: { get: () => curSettings },
      remote: { markdown: async () => '' }
    });

    const rpcLog = [];
    const movedLocally = [];
    const navigated = [];
    const notifications = [];
    let detachCalls = 0;

    const doc = {
      head: { appendChild() {} },
      body: { appendChild() {} },
      documentElement: { toggleAttribute() {} },
      createElement: () => ({ setAttribute() {}, remove() {}, dataset: {}, style: {} }),
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {}
    };
    const ctx = vm.createContext({
      document: doc,
      window: { addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({}) },
      AbortController,
      MutationObserver: class { observe() {} disconnect() {} },
      setTimeout,
      clearTimeout
    });
    vm.runInContext(chatTreeSource, ctx);

    const ctrl = ctx.__agyCreateChatTree({
      options: () => ({ enabled: true, conversationMove: false, btwSubtree: true }),
      adapter: {
        btwTreeSnapshot: () => ({ parentByChild: { 'btw-9': 'main-9' } }),
        detachBtwConversation: async id => {
          detachCalls++;
          if (id === 'btw-failed') throw new Error('native fork failed');
          return { newConversationId: 'promoted-9' };
        },
        conversationProjectId: id => (id === 'main-9' ? 'proj-keep' : OUTSIDE_OF_PROJECT),
        applySingleProjectMove: (cid, pid) => { movedLocally.push([cid, pid]); },
        setBtwSubtree() {},
        setChatTreeState() {}
      },
      request: async (method, payload) => {
        rpcLog.push({ method, payload });
        const dispatched = await bus.dispatchRpc(method, payload || {}, {});
        assert.equal(dispatched.handled, true);
        return dispatched.reply;
      },
      navigateToConversation: async (cid, pid) => { navigated.push([cid, pid]); },
      notify: note => { notifications.push(note); },
      t: s => s,
      uiText: (_zh, en) => en
    });

    ctrl.sync({ enabled: true, btwEnabled: true });
    await Promise.all([ctrl.detachSideConversation('btw-9'), ctrl.detachSideConversation('btw-9')]);
    assert.equal(detachCalls, 1);
    assert.equal(rpcLog.some(r => r.method === 'chatTree.moveProject'), false, 'must not call chatTree.moveProject when conversationMove is false');
    const detachCall = rpcLog.find(r => r.method === 'chatTree.detachAside');
    assert.deepEqual({ ...detachCall?.payload }, {
      conversationId: 'btw-9',
      newConversationId: 'promoted-9',
      projectId: 'proj-keep'
    });
    assert.deepEqual(movedLocally, [['promoted-9', 'proj-keep']]);
    assert.deepEqual(navigated, [['promoted-9', 'proj-keep']]);
    assert.equal(notifications.at(-1)?.tag, 'agy-btw-detach-ok');

    const loaded = (await bus.dispatchRpc('chatTree.get', {}, {})).reply;
    assert.equal(loaded.projectOverrides['promoted-9'], 'proj-keep');
    assert.ok(loaded.detachedAsides.includes('btw-9'));

    await ctrl.detachSideConversation('btw-failed');
    assert.equal(notifications.at(-1)?.tag, 'agy-btw-detach-err');
    assert.equal(rpcLog.filter(r => r.method === 'chatTree.detachAside').length, 1);
    await assert.rejects(() => bus.dispatchRpc('chatTree.detachAside', {
      conversationId: 'btw-other', newConversationId: 'promoted-other', projectId: ''
    }), /项目归属无效/);
    assert.deepEqual(createChatTreeStore(dataDir).get().detachedAsides, ['btw-9']);

    ctrl.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native-browser-composer.js obeys IIFE contract, zero middle dots, valid syntax, and clean toZhTw conversion', () => {
  assert.equal(/^\s*(?:import|export)\b/m.test(browserComposerSource), false, 'Must not use ESM import/export');
  assert.equal(browserComposerSource.includes('\u00b7'), false, 'Must never include middle dot character');
  assert.doesNotThrow(() => new Function(browserComposerSource));
  const simplifiedOnly = /[万与个为义于产仅从仓们价优会传体余侧关内写准减凑凭击划则刚创删务动区协单占却历压参发变号后听启周响唤围图圆场声处备头夹实审对导将尝尽层带帮并广库应开异强归当录径忆态总战执扩扬抢护报担拦择挂换据数断无旧时昵显暂机权条来栏树样档检汇没洁浅测浏滚满点热状独环现电监盘码确碍离积称稳筛签简类紧级线组细织终结给络绝统继续缓编缩网联脑范营补装观规视览触计订认让议记许设访证识诊试话询该详语误说请读调败账费资转轮软载较辅辑输边过运这进远违连迟适选遥邮采钟钥钮链销错键长闭问闲间阅队阶际险随隐静页顶项顺顿预频题额风馈驻验骤麦标彻]/;
  const leftover = toZhTw(browserComposerSource).match(simplifiedOnly);
  assert.equal(leftover, null, `Unexpected simplified glyph after toZhTw: ${leftover?.[0]}`);
});

test('native-client browserPanelState detects active browser tabs and sendChatMessage sends to main conversation', async () => {
  const sentMessages = [];
  const state = {
    auxPane: { openByScope: { 'cascadeId:main-1': true }, maximizedByScope: { 'cascadeId:main-1': true } },
    sidePanelV2: {
      viewsByTreeKey: {
        'cascadeId:main-1': {
          activeTabId: 'browser__tab_1',
          tabs: [
            { id: 'side_question__btw-1', content: { type: 'sideQuestionView', sideQuestionView: { cascadeId: 'btw-1', parentCascadeId: 'main-1' } } },
            { id: 'browser__tab_1', title: 'QQ Mail', content: { type: 'browserView', browserView: { url: 'https://wx.mail.qq.com/home/index', title: 'QQ邮箱', tabKey: 'cascadeId:main-1::browser__tab_1' } } }
          ]
        }
      }
    },
    trajectorySummaries: {
      summaries: {
        'main-1': { summary: '主会话任务', lastModifiedTime: { seconds: 1700 }, notFullyIdle: false, waitingSteps: [] }
      }
    }
  };
  const chatCtx = {
    cascadeContext: { state: { conversationId: 'main-1', agentStateProvider: { getState: () => ({ conversationId: 'main-1', status: 1, turns: [{ startStepIndex: 0 }] }) } } },
    async sendMessage(req) { sentMessages.push(req); }
  };
  const reduxStore = { getState: () => state, dispatch() {} };
  const fakeEl = {
    className: 'surface-composer-card',
    closest: sel => (sel.includes('.surface-composer-card') ? fakeEl : null),
    '__reactFiber$test': {
      tag: 10,
      type: {},
      memoizedProps: { value: { store: reduxStore } },
      return: { tag: 10, type: {}, memoizedProps: { value: chatCtx }, return: null }
    }
  };
  const context = vm.createContext({
    location: { pathname: '/c/main-1', search: '' },
    document: {
      querySelector: sel => (sel.includes('Message input') ? fakeEl : null),
      querySelectorAll: sel => (sel.includes('.surface-composer-card') ? [fakeEl] : [])
    }
  });
  vm.runInContext(nativeClientSource, context);
  const adapter = context.__agyNativeAdapter;

  const panel = adapter.browserPanelState();
  assert.equal(panel.isOpen, true);
  assert.equal(panel.isBrowser, true);
  assert.equal(panel.isMaximized, true);
  assert.equal(panel.cascadeId, 'main-1');
  assert.equal(panel.tabId, 'browser__tab_1');
  assert.equal(panel.tabKey, 'cascadeId:main-1::browser__tab_1');
  assert.equal(panel.url, 'https://wx.mail.qq.com/home/index');
  assert.equal(panel.title, 'QQ邮箱');
  assert.equal(panel.conversationTitle, '主会话任务');

  // Switching activeTabId to /btw hides browser state immediately
  state.sidePanelV2.viewsByTreeKey['cascadeId:main-1'].activeTabId = 'side_question__btw-1';
  assert.equal(adapter.browserPanelState().isBrowser, false);

  // Closing auxPane hides browser state even if activeTabId stays on browser__tab_1
  state.sidePanelV2.viewsByTreeKey['cascadeId:main-1'].activeTabId = 'browser__tab_1';
  state.auxPane.openByScope['cascadeId:main-1'] = false;
  assert.equal(adapter.browserPanelState().isOpen, false);

  const ok = await adapter.sendChatMessage('main-1', '请总结刚刚打开的邮件内容');
  assert.equal(ok, true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].cascadeId, 'main-1');
  assert.equal(sentMessages[0].items[0].chunk.value, '请总结刚刚打开的邮件内容');

  // Sending screenshot attachment (with or without text) populates MediaSchema inlineData payload
  const imgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const okMediaOnly = await adapter.sendChatMessage('main-1', '', [{ name: 'clip.png', mimeType: 'image/png', bytes: imgBytes }]);
  assert.equal(okMediaOnly, true);
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1].items.length, 0);
  assert.equal(sentMessages[1].media.length, 1);
  assert.equal(sentMessages[1].media[0].mimeType, 'image/png');
  assert.equal(sentMessages[1].media[0].payload.case, 'inlineData');
  assert.equal(sentMessages[1].media[0].payload.value.length, 8);

  assert.equal(await adapter.sendChatMessage('main-1', '   '), false);
});

test('browser floating composer mounts trigger in aux toolbar, manages WCV Z-order, saves drafts, guards IME, and unlocks cleanly', async () => {
  const wcvCalls = [];
  const sentPrompts = [];
  const docListeners = new Map();
  const storeListeners = new Set();
  let zOrderCb = null;

  let panelState = {
    isOpen: true,
    isBrowser: true,
    isMaximized: true,
    cascadeId: 'main-1',
    tabId: 'browser__1',
    tabKey: 'cascadeId:main-1::browser__1',
    url: 'https://github.com/ThatcherJi',
    title: 'GitHub Profile',
    conversationTitle: '检查 PR 状态',
    modifiedSec: 100,
    waitingStepsCount: 0,
    notFullyIdle: false,
    latestReply: '已完成修改，正在等待下一条指令。'
  };
  let execState = { conversationId: 'main-1', status: 1, live: { waiting: false, inFlightStep: false } };

  function makeEl(tag = 'div') {
    const el = {
      tagName: String(tag).toUpperCase(),
      dataset: {},
      attrs: new Map(),
      style: {},
      children: [],
      parentElement: null,
      isConnected: false,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      closest() { return null; },
      appendChild(child) {
        if (!child) return child;
        child.parentElement = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
        return child;
      },
      insertBefore(child, before) {
        if (!child) return child;
        child.parentElement = this;
        child.isConnected = this.isConnected;
        const idx = before ? this.children.indexOf(before) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(c => c !== this);
          this.parentElement = null;
        }
        this.isConnected = false;
      }
    };
    return el;
  }

  const head = makeEl('head');
  const body = makeEl('body');
  head.isConnected = true;
  body.isConnected = true;
  const auxToggleBtn = makeEl('button');
  auxToggleBtn.isConnected = true;
  const toolbarParent = makeEl('div');
  toolbarParent.isConnected = true;
  toolbarParent.appendChild(auxToggleBtn);

  function flatten(node) {
    if (!node || typeof node !== 'object') return [];
    const out = [node];
    for (const c of node.children || []) out.push(...flatten(c));
    return out;
  }

  const renderedRoots = new Map();
  let hookSlots = [];
  let hookIdx = 0;
  let pendingEffects = [];
  function renderVNodeTree(rootEl) {
    const entry = renderedRoots.get(rootEl);
    if (!entry?.vnode) return null;
    const expand = v => {
      if (v == null || typeof v !== 'object') return v;
      if (typeof v.type === 'function') {
        hookIdx = 0;
        const next = v.type(v.props || {});
        const expanded = expand(next);
        for (const fn of pendingEffects.splice(0)) {
          try { fn(); } catch {}
        }
        return expanded;
      }
      const children = (v.children || []).map(expand);
      return { ...v, children };
    };
    entry.tree = expand(entry.vnode);
    return entry.tree;
  }
  function findVNodeByTestId(tree, testId) {
    if (!tree || typeof tree !== 'object') return null;
    if (tree.props?.['data-testid'] === testId) return tree;
    for (const c of tree.children || []) {
      const hit = findVNodeByTestId(c, testId);
      if (hit) return hit;
    }
    return null;
  }

  const React = {
    createElement(type, props, ...children) {
      const flat = [];
      const push = item => {
        if (Array.isArray(item)) item.forEach(push);
        else if (item !== null && item !== undefined && item !== false) flat.push(item);
      };
      children.forEach(push);
      return { type, props: props || {}, children: flat };
    },
    useReducer(reducer, init) {
      const i = hookIdx++;
      if (!(i in hookSlots)) hookSlots[i] = init;
      return [hookSlots[i], action => { hookSlots[i] = reducer(hookSlots[i], action); }];
    },
    useRef(init) {
      const i = hookIdx++;
      if (!(i in hookSlots)) hookSlots[i] = { current: init };
      return hookSlots[i];
    },
    useEffect(fn, deps) {
      const i = hookIdx++;
      const prev = hookSlots[i];
      const changed = !Array.isArray(deps) || !Array.isArray(prev) || deps.length !== prev.length || deps.some((v, idx) => !Object.is(v, prev[idx]));
      hookSlots[i] = deps;
      if (changed) pendingEffects.push(fn);
    }
  };
  const ReactDOM = {
    createRoot(hostEl) {
      const state = { vnode: null, tree: null };
      renderedRoots.set(hostEl, state);
      return {
        render(vnode) { state.vnode = vnode; renderVNodeTree(hostEl); },
        unmount() { renderedRoots.delete(hostEl); }
      };
    }
  };

  const ctx = vm.createContext({
    React,
    ReactDOM,
    setTimeout,
    clearTimeout,
    document: {
      head,
      body,
      createElement: makeEl,
      querySelector: sel => (sel === '[data-testid="toggle-aux-sidebar"]' ? auxToggleBtn : null),
      addEventListener(ev, fn) { docListeners.set(ev, fn); },
      removeEventListener(ev, fn) { if (docListeners.get(ev) === fn) docListeners.delete(ev); }
    },
    window: {
      addEventListener() {},
      removeEventListener() {},
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: false,
          setPortalOverlayOpen: open => { wcvCalls.push(['portal', open]); return Promise.resolve(); },
          setOverlayActive: (tabKey, active) => { wcvCalls.push(['overlay', tabKey, active]); return Promise.resolve(); },
          focusHub: tabKey => { wcvCalls.push(['focusHub', tabKey]); return Promise.resolve(); },
          onZOrderChanged: cb => { zOrderCb = cb; return () => { zOrderCb = null; }; },
          onGuestEvent: () => () => {}
        }
      }
    }
  });
  vm.runInContext(browserComposerSource, ctx);

  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-1',
    adapter: {
      browserPanelState: () => panelState,
      executionState: () => execState,
      store: () => ({ subscribe: fn => { storeListeners.add(fn); return () => storeListeners.delete(fn); } }),
      sendChatMessage: async (cid, text) => { sentPrompts.push({ cid, text }); return true; }
    }
  });

  composer.sync({ enabled: true });

  // Collapsed trigger renders unoccluded beside toggle-aux-sidebar
  const triggerHost = toolbarParent.children.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-trigger');
  assert.ok(triggerHost, 'Trigger host must mount beside toggle-aux-sidebar');
  const triggerBtn = findVNodeByTestId(renderVNodeTree(triggerHost), 'agy-browser-chat-trigger');
  assert.ok(triggerBtn, 'Trigger button should render when browser tab is open');

  // Click trigger -> locks WCV overlay + renders Floating Composer dialog
  triggerBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, true);
  assert.deepEqual(wcvCalls, [
    ['portal', true],
    ['overlay', 'cascadeId:main-1::browser__1', true],
    ['focusHub', 'cascadeId:main-1::browser__1']
  ]);

  const styleTag = head.children.find(c => c.getAttribute?.('data-agy-browser-composer-style') === '1');
  assert.ok(styleTag, 'Browser composer style tag must be injected into head');
  assert.ok(styleTag.textContent.includes('.agy-bc-backdrop{position:fixed;inset:0;z-index:2147482900;background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none'));
  assert.ok(styleTag.textContent.includes('outline:none!important'));
  assert.ok(styleTag.textContent.includes('resize:none!important'));

  const overlayHost = flatten(body).find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  assert.ok(overlayHost, 'Floating composer overlay must mount in document.body');
  let overlayTree = renderVNodeTree(overlayHost);

  // @ Current page appends clean Markdown reference to draft
  findVNodeByTestId(overlayTree, 'agy-browser-attach-url').props.onClick();
  overlayTree = renderVNodeTree(overlayHost);
  let inputNode = findVNodeByTestId(overlayTree, 'agy-browser-composer-input');
  assert.ok(inputNode.props.value.includes('[GitHub Profile](https://github.com/ThatcherJi)'));

  // IME Enter does NOT send; draft persists across Esc close -> reopen
  let prevented = false;
  inputNode.props.onKeyDown({ key: 'Enter', isComposing: true, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, false);
  assert.equal(sentPrompts.length, 0);

  docListeners.get('keydown')({ key: 'Escape', isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, false);
  assert.deepEqual(wcvCalls.slice(-2), [
    ['overlay', 'cascadeId:main-1::browser__1', false],
    ['portal', false]
  ]);

  // Agent runs and completes while composer is closed -> unread dot flips on!
  execState = { conversationId: 'main-1', status: 2, live: { inFlightStep: true, toolName: 'search_web' } };
  composer.sync({ enabled: true });
  execState = { conversationId: 'main-1', status: 1, live: { inFlightStep: false } };
  panelState = { ...panelState, modifiedSec: 105, latestReply: '刚看完了 GitHub 主页，状态正常。' };
  composer.sync({ enabled: true });
  const unreadTrigger = findVNodeByTestId(renderVNodeTree(triggerHost), 'agy-browser-chat-trigger');
  assert.equal(unreadTrigger.props['data-tone'], 'unread');

  // Alt+/ toggles back open with saved draft intact, normal Enter sends to main chat
  docListeners.get('keydown')({ key: '/', code: 'Slash', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, true);
  const reopenedOverlayHost = flatten(body).find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  assert.ok(reopenedOverlayHost, 'Reopened floating composer overlay must mount in document.body');
  overlayTree = renderVNodeTree(reopenedOverlayHost);
  inputNode = findVNodeByTestId(overlayTree, 'agy-browser-composer-input');
  assert.ok(inputNode.props.value.includes('GitHub Profile'));

  inputNode.props.onInput({ target: { value: '帮我确认当前页面内容' } });
  overlayTree = renderVNodeTree(reopenedOverlayHost);
  await findVNodeByTestId(overlayTree, 'agy-browser-composer-input').props.onKeyDown({
    key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false,
    preventDefault() {}, stopPropagation() {}
  });
  assert.deepEqual(sentPrompts, [{ cid: 'main-1', text: '帮我确认当前页面内容' }]);

  // Three-layer stack renders bottom pill when collapsed and keeps webpage clickable (passthrough, no portal lock on open)
  ctx.window.electronNative.wcvBrowser.isThreeLayerStack = true;
  composer.close();
  const callsBeforeThreeLayerOpen = wcvCalls.length;
  const bottomHost = flatten(body).find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-bottom');
  assert.ok(bottomHost, 'Three-layer stack builds should mount bottom floating pill');
  const bottomPill = findVNodeByTestId(renderVNodeTree(bottomHost), 'agy-browser-floating-pill');
  assert.ok(bottomPill, 'Bottom floating pill should render when collapsed on three-layer stack');
  bottomPill.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, true);
  const threeLayerOpenCalls = wcvCalls.slice(callsBeforeThreeLayerOpen);
  assert.equal(threeLayerOpenCalls.some(c => c[0] === 'portal' && c[1] === true), false, 'Three-layer stack open must not lock WCV portal');
  assert.equal(threeLayerOpenCalls.at(-1)?.[0], 'focusHub', 'Manual open on three-layer stack focuses Hub cleanly');
  const threeLayerHost = flatten(body).find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  const threeLayerBd = findVNodeByTestId(renderVNodeTree(threeLayerHost), 'agy-browser-composer-backdrop');
  assert.equal(threeLayerBd.props['data-passthrough'], 'true', 'Three-layer stack backdrop uses pointer-events passthrough');

  // Closing the browser tab while composer is open closes cleanly with no portal lock held
  panelState = { ...panelState, isBrowser: false, isOpen: false };
  for (const sub of storeListeners) sub();
  assert.equal(composer.openState, false);
  assert.equal(wcvCalls.slice(callsBeforeThreeLayerOpen).some(c => c[0] === 'portal' && c[1] === true), false);

  assert.equal(typeof zOrderCb, 'function');
  composer.dispose();
  assert.equal(zOrderCb, null);
});

test('browser floating composer anchors over split browser pane when aux container rect is present', () => {
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const bodyChildren = [];
  const makeEl = tag => ({
    tag,
    attrs: {},
    dataset: {},
    children: [],
    style: {},
    isConnected: true,
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    insertBefore(c, ref) {
      c.parentElement = this;
      c.isConnected = true;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter(x => x !== this);
      }
    }
  });
  const body = {
    children: bodyChildren,
    appendChild(el) { el.parentElement = body; el.isConnected = true; bodyChildren.push(el); return el; }
  };
  const auxPane = makeEl('div');
  auxPane.getBoundingClientRect = () => ({ left: 500, top: 40, width: 700, height: 760, bottom: 800 });
  const toolbarParent = makeEl('div');
  const auxToggleBtn = makeEl('button');
  toolbarParent.appendChild(auxToggleBtn);

  const renderedRoots = new Map();
  let hookIdx = 0;
  const React = {
    createElement(type, props, ...children) {
      const flat = [];
      const push = item => {
        if (Array.isArray(item)) item.forEach(push);
        else if (item !== null && item !== undefined && item !== false) flat.push(item);
      };
      children.forEach(push);
      return { type, props: props || {}, children: flat };
    },
    useReducer(_r, init) { return [init, () => {}]; },
    useRef(init) { return { current: init }; },
    useEffect() { hookIdx++; }
  };
  const ReactDOM = {
    createRoot(hostEl) {
      const state = { vnode: null };
      renderedRoots.set(hostEl, state);
      return {
        render(vnode) { state.vnode = vnode; },
        unmount() { renderedRoots.delete(hostEl); }
      };
    }
  };
  const ctx = vm.createContext({
    React,
    ReactDOM,
    setTimeout,
    clearTimeout,
    document: {
      head,
      body,
      createElement: makeEl,
      querySelector: sel => (sel === '[data-testid="toggle-aux-sidebar"]' ? auxToggleBtn : sel === '[data-testid="aux-pane"]' ? auxPane : null),
      addEventListener() {},
      removeEventListener() {}
    },
    window: {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: false,
          setPortalOverlayOpen: () => Promise.resolve(),
          setOverlayActive: () => Promise.resolve(),
          focusHub: () => Promise.resolve(),
          onZOrderChanged: () => () => {},
          onGuestEvent: () => () => {}
        }
      }
    }
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-1',
    adapter: {
      browserPanelState: () => ({
        isOpen: true,
        isBrowser: true,
        isMaximized: false,
        cascadeId: 'main-1',
        tabId: 'browser__1',
        tabKey: 'cascadeId:main-1::browser__1',
        url: 'https://www.baidu.com/',
        title: 'Baidu'
      }),
      executionState: () => null,
      store: () => null
    }
  });
  composer.sync({ enabled: true });
  composer.open();
  const overlayHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  const tree = renderedRoots.get(overlayHost)?.vnode;
  const expand = v => (!v || typeof v !== 'object') ? v : (typeof v.type === 'function' ? expand(v.type(v.props)) : { ...v, children: (v.children || []).map(expand) });
  const expanded = expand(tree);
  const dock = expanded.children.find(c => c?.props?.className === 'agy-bc-dock');
  assert.deepEqual({ ...dock.props.style }, {
    left: '850px',
    bottom: '18px',
    width: '580px',
    transform: 'translateX(-50%)'
  });
  const pillStyleTag = head.children.find(c => c.attrs?.['data-agy-browser-composer-style'] === '1');
  assert.ok(pillStyleTag.textContent.includes('.agy-bc-pill{') && pillStyleTag.textContent.includes('border-radius:9999px'));
  composer.dispose();
});

test('browser floating composer supports clipboard screenshot paste, page capture, running queue auto-flush, and auto-open', async () => {
  const sentPrompts = [];
  const storeListeners = new Set();
  const docListeners = new Map();
  let panelState = {
    isOpen: true,
    isBrowser: true,
    isMaximized: true,
    cascadeId: 'main-1',
    tabId: 'browser__g1',
    tabKey: 'cascadeId:main-1::browser__g1',
    url: 'https://www.google.com/',
    title: 'Google',
    conversationTitle: '搜索确认'
  };
  let execState = { conversationId: 'main-1', status: 2, live: { inFlightStep: true, toolName: 'search_web' } };
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const makeEl = tag => ({
    tag,
    attrs: new Map(),
    dataset: {},
    children: [],
    style: {},
    isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    insertBefore(c, r) {
      c.parentElement = this; c.isConnected = true;
      const i = r ? this.children.indexOf(r) : -1;
      if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
      return c;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
    }
  });
  const body = {
    children: bodyChildren,
    appendChild(el) { el.parentElement = body; el.isConnected = true; bodyChildren.push(el); return el; }
  };
  const renderedRoots = new Map();
  let hookSlots = [];
  let hookIdx = 0;
  const expandTree = hostEl => {
    const entry = renderedRoots.get(hostEl);
    if (!entry?.vnode) return null;
    const expand = v => {
      if (v == null || typeof v !== 'object') return v;
      if (typeof v.type === 'function') {
        hookIdx = 0;
        return expand(v.type(v.props || {}));
      }
      return { ...v, children: (v.children || []).map(expand) };
    };
    return expand(entry.vnode);
  };
  const findById = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (node.props?.['data-testid'] === id) return node;
    for (const c of node.children || []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };
  const React = {
    createElement(type, props, ...children) {
      const flat = [];
      const push = x => Array.isArray(x) ? x.forEach(push) : (x != null && x !== false && flat.push(x));
      children.forEach(push);
      return { type, props: props || {}, children: flat };
    },
    useReducer(r, i) { const idx = hookIdx++; if (!(idx in hookSlots)) hookSlots[idx] = i; return [hookSlots[idx], a => { hookSlots[idx] = r(hookSlots[idx], a); }]; },
    useState(i) { const idx = hookIdx++; if (!(idx in hookSlots)) hookSlots[idx] = i; return [hookSlots[idx], v => { hookSlots[idx] = typeof v === 'function' ? v(hookSlots[idx]) : v; }]; },
    useRef(i) { const idx = hookIdx++; if (!(idx in hookSlots)) hookSlots[idx] = { current: i }; return hookSlots[idx]; },
    useEffect() { hookIdx++; }
  };
  const ReactDOM = {
    createRoot(el) {
      const st = { vnode: null };
      renderedRoots.set(el, st);
      return { render(v) { st.vnode = v; }, unmount() { renderedRoots.delete(el); } };
    }
  };
  // Tiny 1x1 PNG base64
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const scheduled = [];
  const ctx = vm.createContext({
    React,
    ReactDOM,
    atob,
    Uint8Array,
    setTimeout: (fn, ms) => { const id = scheduled.length + 1; scheduled.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: id => { const it = scheduled.find(s => s.id === id); if (it) it.cleared = true; },
    document: {
      head,
      body,
      createElement: makeEl,
      querySelector: () => null,
      addEventListener: (k, fn) => docListeners.set(k, fn),
      removeEventListener: k => docListeners.delete(k)
    },
    window: {
      addEventListener() {},
      removeEventListener() {},
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: false,
          setPortalOverlayOpen: () => Promise.resolve(),
          setOverlayActive: () => Promise.resolve(),
          focusHub: () => Promise.resolve(),
          capturePage: async () => `data:image/png;base64,${pngB64}`,
          onZOrderChanged: () => () => {},
          onGuestEvent: () => () => {}
        }
      }
    }
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: true }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-1',
    adapter: {
      browserPanelState: () => panelState,
      executionState: () => execState,
      store: () => ({ subscribe: fn => { storeListeners.add(fn); return () => storeListeners.delete(fn); } }),
      sendChatMessage: async (cid, text, media) => { sentPrompts.push({ cid, text, mediaCount: media?.length || 0 }); return true; }
    }
  });

  // Auto-open triggers after settle timer without manual click
  composer.sync({ enabled: true, autoOpen: true });
  assert.equal(composer.openState, false);
  const autoTimer = scheduled.find(s => !s.cleared && s.ms >= 80);
  assert.ok(autoTimer, 'Auto-open timer should be scheduled on entering browser tab');
  autoTimer.fn();
  assert.equal(composer.openState, true);

  let host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let tree = expandTree(host);

  assert.equal(findById(tree, 'agy-browser-composer-input').props.placeholder.includes('Ctrl+V'), false);

  // One-click webpage screenshot capture attaches image
  await findById(tree, 'agy-browser-capture-page').props.onClick();
  assert.equal(composer.attachmentsFor('main-1').length, 1);

  // Clipboard image paste attaches second image
  const imgFile = {
    name: 'pasted.png',
    type: 'image/png',
    size: 8,
    async arrayBuffer() { return new Uint8Array([1, 2, 3, 4]).buffer; }
  };
  let pastePrevented = false;
  findById(expandTree(host), 'agy-browser-composer-input').props.onPaste({
    clipboardData: {
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => imgFile }],
      getData: () => ''
    },
    preventDefault() { pastePrevented = true; },
    stopPropagation() {}
  });
  await new Promise(r => setImmediate(r));
  assert.equal(pastePrevented, true);
  assert.equal(composer.attachmentsFor('main-1').length, 2);

  // While running, Enter queues the message + both screenshots instead of immediate send
  findById(expandTree(host), 'agy-browser-composer-input').props.onInput({ target: { value: '帮我分析这两张图' } });
  await findById(expandTree(host), 'agy-browser-composer-input').props.onKeyDown({
    key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false,
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(sentPrompts.length, 0);
  assert.equal(composer.queueFor('main-1').length, 1);
  assert.equal(composer.queueFor('main-1')[0].media.length, 2);
  assert.ok(findById(expandTree(host), 'agy-browser-composer-queue'), 'Queue tray renders queued message');

  // When main conversation transitions back to idle, queued message + screenshots auto-flush!
  execState = { conversationId: 'main-1', status: 1, live: { inFlightStep: false } };
  for (const sub of storeListeners) sub();
  await new Promise(r => setImmediate(r));
  assert.equal(composer.queueFor('main-1').length, 0);
  assert.deepEqual(sentPrompts, [{ cid: 'main-1', text: '帮我分析这两张图', mediaCount: 2 }]);

  // Esc dismisses and keeps it dismissed on same tab even on sync
  docListeners.get('keydown')({ key: 'Escape', isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, false);
  composer.sync({ enabled: true, autoOpen: true });
  assert.equal(scheduled.filter(s => !s.cleared).length, 1); // no duplicate open timer on dismissed tab

  composer.dispose();
});

test('browser floating composer renders native dq icons, native queue UI, and ShadowTextarea focus isolation', async () => {
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const bodyChildren = [];
  const makeEl = tag => {
    const importantCalls = [];
    const listeners = new Map();
    return {
      tagName: String(tag).toUpperCase(),
      attrs: new Map(),
      dataset: {},
      children: [],
      style: {
        setProperty(k, v, prio) { importantCalls.push([k, v, prio]); }
      },
      importantCalls,
      listeners,
      isConnected: true,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      addEventListener(ev, fn) { listeners.set(ev, fn); },
      attachShadow() {
        this.shadowRoot = makeEl('shadow-root');
        return this.shadowRoot;
      },
      appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
      remove() {
        this.isConnected = false;
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
      }
    };
  };
  const body = {
    children: bodyChildren,
    appendChild(el) { el.parentElement = body; el.isConnected = true; bodyChildren.push(el); return el; }
  };
  const renderedRoots = new Map();
  const hookMap = new Map();
  let curCompSlots = null;
  let slotIdx = 0;
  const effects = [];
  const React = {
    createElement(type, props, ...children) {
      const flat = [];
      const push = x => Array.isArray(x) ? x.forEach(push) : (x != null && x !== false && flat.push(x));
      children.forEach(push);
      return { type, props: props || {}, children: flat };
    },
    useReducer(r, i) { const idx = slotIdx++; if (!(idx in curCompSlots)) curCompSlots[idx] = i; return [curCompSlots[idx], () => {}]; },
    useState(i) { const idx = slotIdx++; if (!(idx in curCompSlots)) curCompSlots[idx] = i; return [curCompSlots[idx], () => {}]; },
    useRef(i) { const idx = slotIdx++; if (!(idx in curCompSlots)) curCompSlots[idx] = { current: i }; return curCompSlots[idx]; },
    useEffect(fn, deps) { slotIdx++; effects.push(fn); }
  };
  const ReactDOM = {
    createRoot(el) {
      const st = { vnode: null };
      renderedRoots.set(el, st);
      return { render(v) { st.vnode = v; }, unmount() { renderedRoots.delete(el); } };
    }
  };
  const NativeDq = ({ name }) => ({ type: 'span', props: { className: 'google-symbols', 'data-icon': name }, children: [name] });
  const ctx = vm.createContext({
    React,
    ReactDOM,
    setTimeout: () => 1,
    clearTimeout() {},
    __agyNativeBindings: { dq: NativeDq },
    document: {
      documentElement: { classList: { contains: () => false } },
      head,
      body,
      createElement: makeEl,
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {}
    },
    window: { addEventListener() {}, removeEventListener() {} }
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-1',
    adapter: {
      browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: true, cascadeId: 'main-1', tabId: 'browser__1', tabKey: 'cascadeId:main-1::browser__1', url: 'https://www.google.com/', title: 'Google' }),
      executionState: () => ({ conversationId: 'main-1', status: 2, live: { inFlightStep: true } }),
      store: () => null
    }
  });
  composer.sync({ enabled: true, autoOpen: false });
  composer.open();

  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  assert.equal(host.shadowRoot, undefined, 'Outer overlay stays in Light DOM so native dq google-symbols work');
  const headStyle = head.children.find(c => c.getAttribute?.('data-agy-browser-composer-style') === '1');
  assert.ok(headStyle.textContent.includes('.agy-bc-queue-iconbtn'));

  // Enqueue a prompt so native queue UI renders with schedule / arrow_upward / close dq icons
  await composer.submit('原生排队验证');
  const expand = v => {
    if (!v || typeof v !== 'object') return v;
    if (typeof v.type === 'function') {
      if (!hookMap.has(v.type)) hookMap.set(v.type, []);
      curCompSlots = hookMap.get(v.type);
      slotIdx = 0;
      return expand(v.type(v.props || {}));
    }
    return { ...v, children: (v.children || []).map(expand) };
  };
  const tree = expand(renderedRoots.get(host)?.vnode);
  const collectIcons = n => (!n || typeof n !== 'object')
    ? []
    : [...(n.props?.['data-icon'] ? [n.props['data-icon']] : []), ...(n.children || []).flatMap(collectIcons)];
  const icons = collectIcons(tree);
  assert.ok(icons.includes('schedule'), 'Native schedule clock icon rendered in queue row');
  assert.ok(icons.includes('arrow_upward'), 'Native arrow_upward icon rendered for immediate send');
  assert.ok(icons.includes('close'), 'Native close icon rendered');
  for (const missingGlyph of ['add_photo_alternate', 'language', 'stop', 'schedule_send']) {
    assert.ok(!icons.includes(missingGlyph), `Missing ligature ${missingGlyph} must not be passed to native dq renderer`);
  }
  const findByTestId = (n, id) => (!n || typeof n !== 'object')
    ? null
    : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findByTestId(c, id)).find(Boolean) || null);
  const stopBtn = findByTestId(tree, 'agy-browser-composer-stop');
  const sendBtn = findByTestId(tree, 'agy-browser-composer-send');
  const attachImgBtn = findByTestId(tree, 'agy-browser-attach-image');
  const statusBtn = findByTestId(tree, 'agy-browser-composer-status');
  assert.equal(stopBtn?.children?.[0]?.type, 'svg', 'Stop button must render crisp inline SVG');
  assert.equal(sendBtn?.children?.[0]?.type, 'svg', 'Busy queue send button must render crisp inline SVG');
  assert.equal(attachImgBtn?.children?.[0]?.type, 'svg', 'Attach image button must render crisp inline SVG');
  assert.equal(statusBtn?.children?.length, 1, 'Status indicator stays minimalist with dot only');
  assert.equal(statusBtn?.props?.['aria-label'], '运行中', 'Status button preserves state label in aria-label');

  const findSlot = n => (!n || typeof n !== 'object')
    ? null
    : (n.props?.['data-testid'] === 'agy-browser-composer-input-slot' ? n : (n.children || []).map(findSlot).find(Boolean) || null);
  const slotVNode = findSlot(tree);
  assert.ok(slotVNode, 'Should render ShadowTextarea input slot when attachShadow exists');
  const fakeSlotEl = makeEl('div');
  slotVNode.props.ref.current = fakeSlotEl;
  for (const fn of effects) { try { fn(); } catch {} }
  assert.ok(fakeSlotEl.shadowRoot, 'Input slot must attach isolated ShadowRoot');
  const inputStyle = fakeSlotEl.shadowRoot.children.find(c => c.getAttribute?.('data-agy-browser-input-style') === '1');
  const innerTextarea = fakeSlotEl.shadowRoot.children.find(c => c.tagName === 'TEXTAREA');
  assert.ok(inputStyle && !inputStyle.textContent.includes('all:unset!important') && inputStyle.textContent.includes('max-height:220px!important'));
  assert.ok(innerTextarea && !innerTextarea.placeholder.includes('Ctrl+V'));
  assert.ok(innerTextarea.importantCalls.some(([k, val, prio]) => k === 'outline' && val.includes('none') && prio === 'important'));
  // Auto-grow: multi-line input expands smoothly, caps at 220px with overflow-y:auto, and shrinks back on clear
  innerTextarea.value = 'line 1\nline 2\nline 3\nline 4';
  innerTextarea.scrollHeight = 96;
  innerTextarea.listeners.get('input')?.({ target: innerTextarea });
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'height').at(-1), ['height', '96px', 'important']);
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'overflow-y').at(-1), ['overflow-y', 'hidden', 'important']);
  innerTextarea.scrollHeight = 320;
  innerTextarea.listeners.get('input')?.({ target: innerTextarea });
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'height').at(-1), ['height', '220px', 'important']);
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'overflow-y').at(-1), ['overflow-y', 'auto', 'important']);
  innerTextarea.value = '';
  innerTextarea.scrollHeight = 24;
  innerTextarea.listeners.get('input')?.({ target: innerTextarea });
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'height').at(-1), ['height', '24px', 'important']);
  assert.deepEqual(innerTextarea.importantCalls.filter(([k]) => k === 'overflow-y').at(-1), ['overflow-y', 'hidden', 'important']);
  composer.dispose();
});

test('browser floating chat window supports bottom-right dock, drag/resize persistence, 3 modes, and native markdown/tools', async () => {
  const storageMap = new Map();
  const winListeners = new Map();
  const wcvCalls = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const bodyChildren = [];
  const toolbarEl = {
    getBoundingClientRect: () => ({ left: 400, right: 1200, top: 0, bottom: 42, width: 800, height: 42 })
  };
  const paneEl = {
    getBoundingClientRect: () => ({ left: 400, right: 1200, top: 42, bottom: 800, width: 800, height: 758 })
  };
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(),
    attrs: new Map(),
    dataset: {},
    children: [],
    style: {},
    isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    insertBefore(c, r) {
      c.parentElement = this; c.isConnected = true;
      const i = r ? this.children.indexOf(r) : -1;
      if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
      return c;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
    }
  });
  const renderedRoots = new Map();
  const hookMap = new Map();
  let curSlots = [];
  let slotIdx = 0;
  const fakeDoc = {
    head,
    body: {
      children: bodyChildren,
      appendChild(el) { el.parentElement = this; el.isConnected = true; bodyChildren.push(el); return el; }
    },
    createElement: makeEl,
    querySelector(sel) {
      if (sel.includes('pane-titlebar-toolbar')) return toolbarEl;
      if (sel.includes('aux-pane') || sel.includes('side-panel')) return paneEl;
      return null;
    },
    addEventListener() {},
    removeEventListener() {}
  };
  const snapshot = {
    conversationId: 'main-w1',
    status: 1,
    isRunning: false,
    entries: [
      { kind: 'user', id: 'u1', text: '看看这个网页', media: [{ name: 'tab.png', mimeType: 'image/png' }] },
      { kind: 'thinking', id: 'th1', text: '分析用户截图与命令结果', status: 'done' },
      { kind: 'tool', id: 'tl1', name: 'run_command', caseName: 'runCommand', target: 'git status -sb', args: '{"CommandLine":"git status -sb"}', output: '## feat/browser-floating-composer', status: 'done' },
      { kind: 'assistant', id: 'a1', text: '### 完成\n已检查 [仓库](https://github.com) 与 [恶意链接](javascript:alert(1))。\n```js\nconsole.log(1)\n```', isUpdate: false, status: 'done' }
    ]
  };
  const createCtx = () => {
    renderedRoots.clear();
    hookMap.clear();
    bodyChildren.length = 0;
    head.children.length = 0;
    const ctx = vm.createContext({
      document: fakeDoc,
      localStorage: {
        getItem: k => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v))
      },
      window: {
        innerWidth: 1200,
        innerHeight: 800,
        addEventListener(type, fn) { winListeners.set(type, fn); },
        removeEventListener(type) { winListeners.delete(type); },
        electronNative: {
          wcvBrowser: {
            isThreeLayerStack: true,
            setPortalOverlayOpen: v => { wcvCalls.push(['portal', v]); return Promise.resolve(); },
            setOverlayActive: (k, v) => { wcvCalls.push(['overlay', k, v]); return Promise.resolve(); },
            focusHub: k => { wcvCalls.push(['focusHub', k]); return Promise.resolve(); },
            onZOrderChanged: () => () => {},
            onGuestEvent: () => () => {}
          }
        }
      },
      React: {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined) }),
        useReducer: (fn, init) => {
          if (!curSlots[slotIdx]) curSlots[slotIdx] = init;
          const idx = slotIdx++;
          return [curSlots[idx], () => { curSlots[idx] = fn(curSlots[idx]); }];
        },
        useState: init => {
          if (!curSlots[slotIdx]) curSlots[slotIdx] = init;
          const idx = slotIdx++;
          return [curSlots[idx], val => { curSlots[idx] = typeof val === 'function' ? val(curSlots[idx]) : val; }];
        },
        useRef: init => {
          if (!curSlots[slotIdx]) curSlots[slotIdx] = { current: init };
          return curSlots[slotIdx++];
        },
        useEffect: () => {}
      },
      ReactDOM: {
        createRoot: el => ({
          render: vnode => renderedRoots.set(el, { vnode }),
          unmount: () => renderedRoots.delete(el)
        })
      },
      setTimeout,
      clearTimeout,
      setInterval: () => 999,
      clearInterval: () => {}
    });
    vm.runInContext(browserComposerSource, ctx);
    return ctx.__agyCreateBrowserComposer({
      options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
      uiText: (zh, en) => zh || en,
      currentId: () => 'main-w1',
      adapter: {
        browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: false, cascadeId: 'main-w1', tabId: 'browser__1', tabKey: 'cascadeId:main-w1::browser__1', url: 'https://github.com/', title: 'GitHub', conversationTitle: '小窗验证' }),
        executionState: () => ({ conversationId: 'main-w1', status: 1 }),
        conversationSnapshotSync: () => snapshot,
        fetchConversationSnapshot: async () => snapshot,
        store: () => null
      }
    });
  };

  const expand = v => {
    if (!v || typeof v !== 'object') return v;
    if (typeof v.type === 'function') {
      if (!hookMap.has(v.type)) hookMap.set(v.type, []);
      curSlots = hookMap.get(v.type);
      slotIdx = 0;
      return expand(v.type(v.props || {}));
    }
    return { ...v, children: (v.children || []).map(expand) };
  };
  const findById = (n, id) => (!n || typeof n !== 'object')
    ? null
    : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findById(c, id)).find(Boolean) || null);
  const findAll = (n, pred, acc = []) => {
    if (!n || typeof n !== 'object') return acc;
    if (pred(n)) acc.push(n);
    for (const c of n.children || []) findAll(c, pred, acc);
    return acc;
  };

  const composer = createCtx();
  composer.sync({ enabled: true, autoOpen: false });

  // Bottom pill in 3-layer stack offers direct expand-to-window button while webpage stays unlocked
  const bottomHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-bottom');
  assert.ok(bottomHost);
  const expandPillBtn = findById(expand(renderedRoots.get(bottomHost)?.vnode), 'agy-browser-pill-expand');
  assert.ok(expandPillBtn, 'Collapsed bottom pill renders expand-to-window button');
  expandPillBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(composer.openState, true);
  assert.equal(composer.windowMode, 'normal');

  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let tree = expand(renderedRoots.get(host)?.vnode);
  const winNode = findById(tree, 'agy-browser-chat-window');
  assert.ok(winNode, 'Normal floating window must mount');
  assert.equal(winNode.props['data-mode'], 'normal');
  // Default dock sits at bottom-right corner of pane (400..1200 x 42..800), 18px inset:
  // width=420, height=540 -> left=1200-420-18=762, top=800-540-18=242
  assert.deepEqual({ ...winNode.props.style }, { left: '762px', top: '242px', width: '420px', height: '540px' });

  // Verify user message, tool call, expandable output, and XSS-safe Markdown (no javascript: link)
  assert.ok(findById(tree, 'agy-browser-win-msg-user'));
  const toolCard = findById(tree, 'agy-browser-win-msg-tool');
  assert.ok(toolCard);
  findAll(toolCard, n => n.type === 'button')[0].props.onClick();
  tree = expand(renderedRoots.get(host)?.vnode);
  const openedTool = findById(tree, 'agy-browser-win-msg-tool');
  assert.ok(findAll(openedTool, n => typeof n.children?.[0] === 'string' && n.children[0].includes('feat/browser-floating-composer')).length > 0);
  const styleNode = head.children.find(c => c.getAttribute?.('data-agy-browser-composer-style') === '1');
  assert.ok(styleNode?.textContent.includes('.agy-bc-win-body > *{flex-shrink:0}'), 'Message/tool items must never crush vertically when scrolling');
  assert.ok(styleNode?.textContent.includes('.agy-bc-think,.agy-bc-tool{flex-shrink:0;border:0;border-radius:8px;background:transparent}'), 'Tool/think rows stay borderless');
  const anchors = findAll(tree, n => n.type === 'a');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].props.href, 'https://github.com');

  // Drag header left by 80px and up by 60px (temporarily locks WCV portal only while dragging)
  assert.equal(wcvCalls.some(c => c[0] === 'portal' && c[1] === true), false);
  const callsBeforeDrag = wcvCalls.length;
  const header = findById(tree, 'agy-browser-win-header');
  header.props.onPointerDown({ button: 0, clientX: 900, clientY: 260, preventDefault() {}, stopPropagation() {} });
  assert.equal(wcvCalls.slice(callsBeforeDrag).some(c => c[0] === 'portal' && c[1] === true), true);
  winListeners.get('pointermove')({ clientX: 820, clientY: 200 });
  winListeners.get('pointerup')({});
  assert.deepEqual(wcvCalls.at(-1), ['portal', false]);
  tree = expand(renderedRoots.get(host)?.vnode);
  assert.deepEqual({ ...findById(tree, 'agy-browser-chat-window').props.style }, { left: '682px', top: '182px', width: '420px', height: '540px' });

  // Resize top-left (nw) corner left by 40px and up by 30px -> width 460, height 570
  const nwHandle = findById(tree, 'agy-browser-win-resize-nw');
  nwHandle.props.onPointerDown({ button: 0, clientX: 682, clientY: 182, preventDefault() {}, stopPropagation() {} });
  winListeners.get('pointermove')({ clientX: 642, clientY: 152 });
  winListeners.get('pointerup')({});
  tree = expand(renderedRoots.get(host)?.vnode);
  assert.deepEqual({ ...findById(tree, 'agy-browser-chat-window').props.style }, { left: '642px', top: '152px', width: '460px', height: '570px' });

  // Maximize fills browser region, then minimize collapses to bottom pill and releases WCV portal lock
  findById(tree, 'agy-browser-win-maximize').props.onClick();
  tree = expand(renderedRoots.get(host)?.vnode);
  assert.equal(findById(tree, 'agy-browser-chat-window').props['data-mode'], 'maximized');
  assert.deepEqual({ ...findById(tree, 'agy-browser-chat-window').props.style }, { left: '408px', top: '52px', width: '784px', height: '740px' });

  findById(tree, 'agy-browser-win-minimize').props.onClick();
  assert.equal(composer.windowMode, 'minimized');
  assert.equal(composer.openState, false);
  assert.equal(wcvCalls.at(-1)[0], 'portal');
  assert.equal(wcvCalls.at(-1)[1], false);
  composer.dispose();

  // Recreated instance remembers saved size and dragged right/bottom offsets, with passthrough enabled on three-layer stack!
  const callsBeforeReload = wcvCalls.length;
  const reloaded = createCtx();
  reloaded.sync({ enabled: true, autoOpen: false });
  reloaded.open({ mode: 'normal' });
  const reloadedHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  const reloadedWin = findById(expand(renderedRoots.get(reloadedHost)?.vnode), 'agy-browser-chat-window');
  assert.deepEqual({ ...reloadedWin.props.style }, { left: '642px', top: '152px', width: '460px', height: '570px' });
  assert.ok(styleNode?.textContent.includes('-webkit-app-region:no-drag'));
  assert.ok(styleNode?.textContent.includes('.agy-bc-backdrop[data-passthrough="true"]{pointer-events:none}'));

  // Three-layer stack backdrop uses passthrough without locking WCV portal, clicking window restores hub focus, and direct backdrop click still minimizes
  const bdNode = findById(expand(renderedRoots.get(reloadedHost)?.vnode), 'agy-browser-composer-backdrop');
  assert.equal(bdNode.props['data-passthrough'], 'true');
  assert.equal(wcvCalls.slice(callsBeforeReload).some(c => c[0] === 'portal' && c[1] === true), false);
  const callsBeforeWinFocus = wcvCalls.length;
  reloadedWin.props.onPointerDown();
  assert.ok(wcvCalls.slice(callsBeforeWinFocus).some(c => c[0] === 'focusHub'));
  const fakeBackdropEl = { dataset: { testid: 'agy-browser-composer-backdrop' } };
  bdNode.props.onClick({ target: fakeBackdropEl, currentTarget: fakeBackdropEl });
  assert.equal(reloaded.windowMode, 'minimized');
  assert.equal(reloaded.openState, false);
  reloaded.dispose();
});

test('maximized browser ignores narrow left toolbars so floating window sits bottom-right and drags across full viewport', () => {
  const winListeners = new Map();
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const leftNarrowToolbar = {
    getBoundingClientRect: () => ({ left: 0, right: 440, top: 0, bottom: 42, width: 440, height: 42 })
  };
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(), attrs: new Map(), dataset: {}, children: [], style: {}, isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k) ?? null; },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    remove() { this.isConnected = false; }
  });
  const renderedRoots = new Map();
  let curSlots = [], slotIdx = 0;
  const hookMap = new Map();
  const ctx = vm.createContext({
    document: {
      head,
      body: { children: bodyChildren, appendChild(el) { el.parentElement = this; el.isConnected = true; bodyChildren.push(el); return el; } },
      createElement: makeEl,
      querySelector: sel => (sel.includes('pane-titlebar-toolbar') ? leftNarrowToolbar : null),
      querySelectorAll: sel => (sel.includes('pane-titlebar-toolbar') ? [leftNarrowToolbar] : [])
    },
    window: {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener(type, fn) { winListeners.set(type, fn); },
      removeEventListener(type) { winListeners.delete(type); }
    },
    React: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined) }),
      useReducer: (fn, init) => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], () => { curSlots[i] = fn(curSlots[i]); }]; },
      useState: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], v => { curSlots[i] = typeof v === 'function' ? v(curSlots[i]) : v; }]; },
      useRef: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = { current: init }; return curSlots[slotIdx++]; },
      useEffect: () => {}
    },
    ReactDOM: { createRoot: el => ({ render: vnode => renderedRoots.set(el, { vnode }), unmount: () => renderedRoots.delete(el) }) },
    setTimeout, clearTimeout, setInterval: () => 99, clearInterval: () => {}
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-max',
    adapter: {
      browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: true, cascadeId: 'main-max', tabId: 'browser__1', tabKey: 'cascadeId:main-max::browser__1', url: 'https://github.com/', title: 'GitHub' }),
      executionState: () => ({ conversationId: 'main-max', status: 1 }),
      store: () => null
    }
  });
  const expand = v => (!v || typeof v !== 'object')
    ? v
    : (typeof v.type === 'function' ? (() => { if (!hookMap.has(v.type)) hookMap.set(v.type, []); curSlots = hookMap.get(v.type); slotIdx = 0; return expand(v.type(v.props || {})); })() : { ...v, children: (v.children || []).map(expand) });
  const findById = (n, id) => (!n || typeof n !== 'object') ? null : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findById(c, id)).find(Boolean) || null);

  composer.sync({ enabled: true, autoOpen: false });
  composer.open({ mode: 'normal' });
  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let tree = expand(renderedRoots.get(host)?.vnode);
  let winNode = findById(tree, 'agy-browser-chat-window');
  assert.equal(winNode.props.style.left, '762px', 'Must anchor on right side of full 1200px viewport instead of left 440px toolbar');

  // Drag 600px left across the screen -> moves freely!
  const header = findById(tree, 'agy-browser-win-header');
  header.props.onPointerDown({ button: 0, clientX: 900, clientY: 260, preventDefault() {}, stopPropagation() {} });
  winListeners.get('pointermove')({ clientX: 300, clientY: 260 });
  winListeners.get('pointerup')({});
  tree = expand(renderedRoots.get(host)?.vnode);
  winNode = findById(tree, 'agy-browser-chat-window');
  assert.equal(winNode.props.style.left, '162px', 'Floating window must drag freely across entire viewport width');
  composer.dispose();
});

test('browser floating capsule avoids native bottom-right bar on three-layer stack and supports free drag, persistence, and reset', () => {
  const storageMap = new Map();
  const winListeners = new Map();
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  let splitPaneRect = null;
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(), attrs: new Map(), dataset: {}, children: [], style: {}, isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k) ?? null; },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    remove() {
      this.isConnected = false;
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
    }
  });
  const renderedRoots = new Map();
  let curSlots = [], slotIdx = 0;
  const hookMap = new Map();
  const createInstance = (innerWidth = 1400, innerHeight = 800) => {
    renderedRoots.clear();
    hookMap.clear();
    bodyChildren.length = 0;
    head.children.length = 0;
    winListeners.clear();
    const ctx = vm.createContext({
      document: {
        head,
        body: { children: bodyChildren, appendChild(el) { el.parentElement = this; el.isConnected = true; bodyChildren.push(el); return el; } },
        createElement: makeEl,
        querySelector: sel => (sel === '[data-testid="aux-pane"]' && splitPaneRect ? { getBoundingClientRect: () => splitPaneRect } : null),
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {}
      },
      localStorage: {
        getItem: k => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v))
      },
      window: {
        innerWidth,
        innerHeight,
        addEventListener(type, fn) { winListeners.set(type, fn); },
        removeEventListener(type) { winListeners.delete(type); },
        electronNative: {
          wcvBrowser: {
            isThreeLayerStack: true,
            setPortalOverlayOpen: () => Promise.resolve(),
            setOverlayActive: () => Promise.resolve(),
            focusHub: () => Promise.resolve(),
            onZOrderChanged: () => () => {},
            onGuestEvent: () => () => {}
          }
        }
      },
      React: {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined) }),
        useReducer: (fn, init) => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], () => { curSlots[i] = fn(curSlots[i]); }]; },
        useState: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], v => { curSlots[i] = typeof v === 'function' ? v(curSlots[i]) : v; }]; },
        useRef: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = { current: init }; return curSlots[slotIdx++]; },
        useEffect: () => {}
      },
      ReactDOM: { createRoot: el => ({ render: vnode => renderedRoots.set(el, { vnode }), unmount: () => renderedRoots.delete(el) }) },
      setTimeout, clearTimeout, setInterval: () => 99, clearInterval: () => {}
    });
    vm.runInContext(browserComposerSource, ctx);
    return ctx.__agyCreateBrowserComposer({
      options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
      uiText: (zh, en) => zh || en,
      currentId: () => 'main-drag',
      adapter: {
        browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: !splitPaneRect, cascadeId: 'main-drag', tabId: 'browser__1', tabKey: 'cascadeId:main-drag::browser__1', url: 'https://github.com/', title: 'GitHub' }),
        executionState: () => ({ conversationId: 'main-drag', status: 1 }),
        store: () => null
      }
    });
  };
  const expand = v => (!v || typeof v !== 'object')
    ? v
    : (typeof v.type === 'function' ? (() => { if (!hookMap.has(v.type)) hookMap.set(v.type, []); curSlots = hookMap.get(v.type); slotIdx = 0; return expand(v.type(v.props || {})); })() : { ...v, children: (v.children || []).map(expand) });
  const findById = (n, id) => (!n || typeof n !== 'object') ? null : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findById(c, id)).find(Boolean) || null);

  // 1. Wide maximized three-layer browser: capsule stays left of the rightmost 400px native bar, collapsed pill anchors bottom-left
  const composer = createInstance(1400, 800);
  composer.sync({ enabled: true, autoOpen: false });
  const bottomHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-bottom');
  let bottomTree = expand(renderedRoots.get(bottomHost)?.vnode);
  const bottomRow = findById(bottomTree, 'agy-browser-bottom-pill-row');
  assert.equal(bottomRow.props.style.left, '20px', 'Collapsed bottom pill anchors bottom-left away from native bar');
  assert.equal(bottomRow.props.style.bottom, '20px');

  composer.open({ mode: 'minimized' });
  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let tree = expand(renderedRoots.get(host)?.vnode);
  let dock = tree.children.find(c => c?.props?.className === 'agy-bc-dock');
  const defaultLeft = parseFloat(dock.props.style.left);
  const defaultWidth = parseFloat(dock.props.style.width);
  assert.ok(defaultLeft + defaultWidth <= 1000, `Default capsule right edge (${defaultLeft + defaultWidth}) must stay clear of 400px native right bar`);
  assert.equal(dock.props.style.bottom, '18px');

  // 2. Drag capsule left/up via its drag handle -> updates left & bottom and persists across reload!
  const pill = findById(tree, 'agy-browser-floating-composer');
  const dragHandle = findById(tree, 'agy-browser-pill-drag-handle');
  assert.ok(dragHandle, 'Floating capsule must render a dedicated drag grip handle');
  pill.props.onPointerDown({
    type: 'pointerdown',
    button: 0,
    clientX: defaultLeft + 16,
    clientY: 750,
    target: { closest: sel => (sel.includes('data-drag-handle') ? {} : null) },
    preventDefault() {},
    stopPropagation() {}
  });
  winListeners.get('pointermove')({ clientX: defaultLeft - 84, clientY: 550 });
  winListeners.get('pointerup')({});
  tree = expand(renderedRoots.get(host)?.vnode);
  dock = tree.children.find(c => c?.props?.className === 'agy-bc-dock');
  assert.equal(dock.props.style.left, `${defaultLeft - 100}px`, 'Capsule must move horizontally by -100px');
  assert.equal(dock.props.style.bottom, '218px', 'Capsule must move vertically up by 200px');
  assert.equal(dock.props.style.transform, 'none');
  composer.dispose();

  // 3. Reload restores dragged capsule coordinates, and double-click on drag handle resets to smart default
  const reloaded = createInstance(1400, 800);
  reloaded.sync({ enabled: true, autoOpen: false });
  reloaded.open({ mode: 'minimized' });
  const reloadedHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let reloadedTree = expand(renderedRoots.get(reloadedHost)?.vnode);
  let reloadedDock = reloadedTree.children.find(c => c?.props?.className === 'agy-bc-dock');
  assert.equal(reloadedDock.props.style.left, `${defaultLeft - 100}px`);
  assert.equal(reloadedDock.props.style.bottom, '218px');

  findById(reloadedTree, 'agy-browser-pill-drag-handle').props.onDoubleClick({ preventDefault() {}, stopPropagation() {} });
  reloadedTree = expand(renderedRoots.get(reloadedHost)?.vnode);
  reloadedDock = reloadedTree.children.find(c => c?.props?.className === 'agy-bc-dock');
  assert.equal(reloadedDock.props.style.left, `${defaultLeft}px`, 'Double-click drag handle resets horizontal position');
  assert.equal(reloadedDock.props.style.bottom, '18px', 'Double-click drag handle resets vertical position');

  // 4. Dragging collapsed bottom pill moves it cleanly without accidentally triggering click-open
  reloaded.close();
  const collapsedHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-bottom');
  let collapsedTree = expand(renderedRoots.get(collapsedHost)?.vnode);
  const collapsedRow = findById(collapsedTree, 'agy-browser-bottom-pill-row');
  collapsedRow.props.onPointerDown({
    type: 'pointerdown',
    button: 0,
    clientX: 40,
    clientY: 760,
    target: { closest: () => null },
    preventDefault() {},
    stopPropagation() {}
  });
  winListeners.get('pointermove')({ clientX: 240, clientY: 660 });
  winListeners.get('pointerup')({});
  collapsedTree = expand(renderedRoots.get(collapsedHost)?.vnode);
  assert.equal(findById(collapsedTree, 'agy-browser-bottom-pill-row').props.style.left, '220px');
  assert.equal(findById(collapsedTree, 'agy-browser-bottom-pill-row').props.style.bottom, '120px');
  findById(collapsedTree, 'agy-browser-floating-pill').props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(reloaded.openState, false, 'Trailing click immediately after dragging bottom pill must not open overlay');
  reloaded.dispose();

  // 5. Narrow split pane on three-layer stack lifts default capsule cleanly above the native bottom bar
  storageMap.clear();
  splitPaneRect = { left: 560, right: 1200, top: 40, bottom: 800, width: 640, height: 760 };
  const splitComp = createInstance(1200, 800);
  splitComp.sync({ enabled: true, autoOpen: false });
  splitComp.open({ mode: 'minimized' });
  const splitHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  const splitTree = expand(renderedRoots.get(splitHost)?.vnode);
  const splitDock = splitTree.children.find(c => c?.props?.className === 'agy-bc-dock');
  assert.equal(splitDock.props.style.bottom, '80px', 'Narrow split pane lifts capsule cleanly above native bottom bar');
  splitComp.dispose();
});

test('browser floating composer hides native Ask anything / Unread message bar reversibly and drags via rAF GPU translate3d without React re-renders', () => {
  const winListeners = new Map();
  const rafQueue = [];
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const htmlEl = {
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    removeAttribute(k) { this.attrs.delete(k); }
  };
  const makeNode = (tag, opts = {}) => {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const el = {
      tagName: String(tag).toUpperCase(),
      attrs,
      dataset: {},
      children: [],
      style: {},
      textContent: opts.text || '',
      parentElement: null,
      isConnected: true,
      getBoundingClientRect: opts.rect ? () => opts.rect : undefined,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      hasAttribute(k) { return this.attrs.has(k); },
      removeAttribute(k) { this.attrs.delete(k); },
      appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
      insertBefore(c, r) {
        c.parentElement = this; c.isConnected = true;
        const i = r ? this.children.indexOf(r) : -1;
        if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
        return c;
      },
      remove() {
        this.isConnected = false;
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
      },
      contains(desc) {
        let cur = desc;
        while (cur) { if (cur === this) return true; cur = cur.parentElement; }
        return false;
      },
      matches(sel) {
        return sel.split(',').map(s => s.trim()).some(part => {
          if (part === '[data-browser-hole]:not([data-browser-hole="false"])') {
            return this.hasAttribute('data-browser-hole') && this.getAttribute('data-browser-hole') !== 'false';
          }
          const m = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (m) return m[2] !== undefined ? this.getAttribute(m[1]) === m[2] : this.hasAttribute(m[1]);
          return this.tagName.toLowerCase() === part.toLowerCase();
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => {
          for (const c of n.children || []) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    };
    return el;
  };

  const body = makeNode('body');
  body.appendChild = function (el) {
    el.parentElement = this;
    el.isConnected = true;
    this.children.push(el);
    bodyChildren.push(el);
    return el;
  };

  // Native main conversation composer (must NEVER be hidden)
  const mainConvView = makeNode('div', { attrs: { 'data-testid': 'conversation-view' }, rect: { left: 0, top: 44, right: 500, bottom: 800, width: 500, height: 756 } });
  const mainTextarea = makeNode('textarea', { attrs: { placeholder: 'Ask anything' }, rect: { left: 20, top: 720, right: 460, bottom: 780, width: 440, height: 60 } });
  mainConvView.appendChild(mainTextarea);
  body.appendChild(mainConvView);

  // Native browser pane containing [data-browser-hole] and native floating Ask anything / Unread message bubble
  const browserHost = makeNode('div', { attrs: { 'data-testid': 'aux-pane' }, rect: { left: 500, top: 44, right: 1400, bottom: 800, width: 900, height: 756 } });
  const browserHole = makeNode('div', { attrs: { 'data-browser-hole': 'true' }, rect: { left: 500, top: 44, right: 1400, bottom: 800, width: 900, height: 756 } });
  const nativeFloatingWrap = makeNode('div', { rect: { left: 770, top: 690, right: 1130, bottom: 784, width: 360, height: 94 } });
  const nativeUnread = makeNode('div', { text: 'Unread message', rect: { left: 780, top: 696, right: 1120, bottom: 726, width: 340, height: 30 } });
  const nativeAskInput = makeNode('textarea', { attrs: { placeholder: 'Ask anything' }, rect: { left: 780, top: 734, right: 1080, bottom: 774, width: 300, height: 40 } });
  nativeFloatingWrap.appendChild(nativeUnread);
  nativeFloatingWrap.appendChild(nativeAskInput);
  browserHost.appendChild(browserHole);
  browserHost.appendChild(nativeFloatingWrap);
  body.appendChild(browserHost);

  const renderedRoots = new Map();
  let renderCount = 0;
  let curSlots = [], slotIdx = 0;
  const hookMap = new Map();
  const fakeWinEl = makeNode('section', { attrs: { 'data-testid': 'agy-browser-chat-window' } });

  const ctx = vm.createContext({
    document: {
      documentElement: htmlEl,
      head,
      body,
      createElement: makeNode,
      querySelector: sel => (sel === '[data-testid="agy-browser-chat-window"]' ? fakeWinEl : body.querySelector(sel)),
      querySelectorAll: sel => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {}
    },
    window: {
      innerWidth: 1400,
      innerHeight: 800,
      requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
      cancelAnimationFrame() {},
      addEventListener(type, fn) { winListeners.set(type, fn); },
      removeEventListener(type) { winListeners.delete(type); },
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: true,
          setPortalOverlayOpen: () => Promise.resolve(),
          setOverlayActive: () => Promise.resolve(),
          focusHub: () => Promise.resolve(),
          onZOrderChanged: () => () => {},
          onGuestEvent: () => () => {}
        }
      }
    },
    React: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined) }),
      useReducer: (fn, init) => {
        if (!curSlots[slotIdx]) curSlots[slotIdx] = init;
        const i = slotIdx++;
        return [curSlots[i], () => { curSlots[i] = fn(curSlots[i]); renderCount++; }];
      },
      useState: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], v => { curSlots[i] = typeof v === 'function' ? v(curSlots[i]) : v; }]; },
      useRef: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = { current: init }; return curSlots[slotIdx++]; },
      useEffect: () => {}
    },
    ReactDOM: { createRoot: el => ({ render: vnode => renderedRoots.set(el, { vnode }), unmount: () => renderedRoots.delete(el) }) },
    setTimeout, clearTimeout, setInterval: () => 99, clearInterval: () => {}
  });
  vm.runInContext(browserComposerSource, ctx);

  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-gpu',
    adapter: {
      browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: false, cascadeId: 'main-gpu', tabId: 'browser__1', tabKey: 'cascadeId:main-gpu::browser__1', url: 'https://github.com/', title: 'GitHub' }),
      executionState: () => ({ conversationId: 'main-gpu', status: 1 }),
      store: () => null
    }
  });
  const expand = v => (!v || typeof v !== 'object')
    ? v
    : (typeof v.type === 'function' ? (() => { if (!hookMap.has(v.type)) hookMap.set(v.type, []); curSlots = hookMap.get(v.type); slotIdx = 0; return expand(v.type(v.props || {})); })() : { ...v, children: (v.children || []).map(expand) });
  const findById = (n, id) => (!n || typeof n !== 'object') ? null : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findById(c, id)).find(Boolean) || null);

  composer.sync({ enabled: true, autoOpen: false });

  // 1. Native floating browser bar is cleanly hidden while main conversation-view stays untouched
  assert.equal(htmlEl.getAttribute('data-agy-browser-composer'), '1');
  assert.equal(nativeFloatingWrap.getAttribute('data-agy-hidden-native-browser-bar'), '1', 'Native Ask anything / Unread message overlay must be hidden');
  assert.equal(mainConvView.getAttribute('data-agy-hidden-native-browser-bar'), null, 'Main conversation view must never be hidden');
  assert.equal(mainTextarea.getAttribute('data-agy-hidden-native-browser-bar'), null, 'Main conversation composer must never be hidden');
  assert.equal(browserHole.getAttribute('data-agy-hidden-native-browser-bar'), null, 'Browser hole must never be hidden');

  // Once native bar is hidden, our collapsed bottom pill cleanly takes center-bottom prime spot!
  const bottomHost = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer-bottom');
  const bottomRow = findById(expand(renderedRoots.get(bottomHost)?.vnode), 'agy-browser-bottom-pill-row');
  assert.equal(bottomRow.props.style.left, '950px', 'Collapsed pill centers over 500..1400 pane once native bar is hidden');
  assert.equal(bottomRow.props.style.transform, 'translateX(-50%)');

  // 2. Dragging floating window uses rAF + GPU translate3d with ZERO React re-renders during pointermove!
  composer.open({ mode: 'normal' });
  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  let tree = expand(renderedRoots.get(host)?.vnode);
  const header = findById(tree, 'agy-browser-win-header');
  const beforeRenders = renderCount;
  header.props.onPointerDown({ type: 'pointerdown', button: 0, clientX: 1100, clientY: 300, preventDefault() {}, stopPropagation() {} });
  winListeners.get('pointermove')({ clientX: 980, clientY: 240 });
  winListeners.get('pointermove')({ clientX: 950, clientY: 220 });
  assert.equal(renderCount, beforeRenders, 'Zero React re-renders allowed while dragging!');
  assert.equal(rafQueue.length, 1, 'Multiple pointermove events coalesce into a single rAF frame');
  rafQueue.shift()();
  assert.equal(fakeWinEl.style.transform, 'translate3d(-150px, -80px, 0)', 'Drag applies GPU translate3d directly');
  assert.equal(fakeWinEl.style.willChange, 'transform');

  // Releasing commits final position and clears transient GPU transform
  winListeners.get('pointerup')({});
  assert.equal(fakeWinEl.style.transform, '');
  assert.equal(fakeWinEl.style.willChange, '');
  tree = expand(renderedRoots.get(host)?.vnode);
  const winNode = findById(tree, 'agy-browser-chat-window');
  assert.equal(winNode.props.style.left, '812px');

  // 3. Disposing immediately restores native floating browser bar
  composer.dispose();
  assert.equal(htmlEl.getAttribute('data-agy-browser-composer'), null);
  assert.equal(nativeFloatingWrap.getAttribute('data-agy-hidden-native-browser-bar'), null);
});

test('two-layer stack keeps backdrop click-through for Hub UI and forwards browser-hole mouse, wheel, key, and paste via CDP', () => {
  const docListeners = new Map();
  const winListeners = new Map();
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(), attrs: new Map(), dataset: {}, children: [], style: {}, isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    removeAttribute(k) { this.attrs.delete(k); },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
    remove() { this.isConnected = false; }
  });
  const renderedRoots = new Map();
  const hookMap = new Map();
  let curSlots = [], slotIdx = 0;
  const wcvLog = [];
  let activeEl = null;
  const hole = {
    getBoundingClientRect: () => ({ left: 400, top: 50, right: 1200, bottom: 800, width: 800, height: 750 }),
    closest: sel => (sel.includes('data-browser-hole') ? hole : null),
    contains: () => true
  };
  const ctx = vm.createContext({
    document: {
      head,
      body: { children: bodyChildren, appendChild(el) { el.parentElement = this; el.isConnected = true; bodyChildren.push(el); return el; } },
      get activeElement() { return activeEl; },
      createElement: makeEl,
      querySelector: sel => (sel.includes('data-browser-hole') ? hole : null),
      querySelectorAll: () => [],
      addEventListener(type, fn) { docListeners.set(type, fn); },
      removeEventListener(type) { docListeners.delete(type); }
    },
    window: {
      innerWidth: 1200,
      innerHeight: 800,
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: false,
          setPortalOverlayOpen: open => wcvLog.push(['portal', open]),
          setOverlayActive: (k, a) => wcvLog.push(['overlay', k, a]),
          focusHub: k => wcvLog.push(['focusHub', k]),
          sendMouse: (k, params, space) => wcvLog.push(['sendMouse', k, params, space]),
          sendKey: (k, params) => wcvLog.push(['sendKey', k, params]),
          insertText: (k, text) => wcvLog.push(['insertText', k, text])
        }
      },
      getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)' }),
      addEventListener(type, fn) { winListeners.set(type, fn); },
      removeEventListener(type) { winListeners.delete(type); }
    },
    React: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x !== null && x !== undefined) }),
      useReducer: (fn, init) => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], () => { curSlots[i] = fn(curSlots[i]); }]; },
      useState: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = init; const i = slotIdx++; return [curSlots[i], v => { curSlots[i] = typeof v === 'function' ? v(curSlots[i]) : v; }]; },
      useRef: init => { if (!curSlots[slotIdx]) curSlots[slotIdx] = { current: init }; return curSlots[slotIdx++]; },
      useEffect: () => {}
    },
    ReactDOM: { createRoot: el => ({ render: vnode => renderedRoots.set(el, { vnode }), unmount: () => renderedRoots.delete(el) }) },
    setTimeout, clearTimeout, setInterval: () => 99, clearInterval: () => {}
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'main-2l',
    adapter: {
      browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: false, cascadeId: 'main-2l', tabId: 'browser__1', tabKey: 'cascadeId:main-2l::browser__1', url: 'https://example.com', title: 'Example' }),
      executionState: () => ({ conversationId: 'main-2l', status: 1 }),
      store: () => null
    }
  });
  const expand = v => (!v || typeof v !== 'object')
    ? v
    : (typeof v.type === 'function' ? (() => { if (!hookMap.has(v.type)) hookMap.set(v.type, []); curSlots = hookMap.get(v.type); slotIdx = 0; return expand(v.type(v.props || {})); })() : { ...v, children: (v.children || []).map(expand) });
  const findById = (n, id) => (!n || typeof n !== 'object') ? null : (n.props?.['data-testid'] === id ? n : (n.children || []).map(c => findById(c, id)).find(Boolean) || null);

  composer.sync({ enabled: true, autoOpen: false });
  composer.open({ mode: 'normal' });
  const host = bodyChildren.find(c => c.dataset?.agyPowertoolsRoot === 'browser-composer');
  const tree = expand(renderedRoots.get(host)?.vnode);
  assert.equal(findById(tree, 'agy-browser-composer-backdrop').props['data-passthrough'], 'true');
  assert.equal(findById(tree, 'agy-browser-chat-window').props.role, 'region');

  // Hub sidebar button clicks pass straight through natively
  let sidebarPrevented = false;
  const sidebarBtn = { closest: sel => (sel.includes('button') || sel.includes('aside') ? {} : null) };
  docListeners.get('mousedown')({ target: sidebarBtn, clientX: 60, clientY: 120, button: 0, preventDefault() { sidebarPrevented = true; } });
  assert.equal(sidebarPrevented, false);
  assert.equal(wcvLog.filter(x => x[0] === 'sendMouse').length, 0);

  // Clicking, dragging, scrolling, typing, and pasting on [data-browser-hole] forward cleanly to CDP
  let blurred = 0;
  activeEl = { blur() { blurred++; }, closest: sel => (sel.includes('.agy-bc-win') ? {} : null) };
  docListeners.get('mousedown')({ target: hole, clientX: 520, clientY: 200, button: 0, buttons: 1, detail: 1, preventDefault() {}, stopPropagation() {} });
  assert.equal(blurred, 1);
  docListeners.get('mousemove')({ target: hole, clientX: 580, clientY: 240, buttons: 1 });
  winListeners.get('mouseup')({ clientX: 580, clientY: 240, buttons: 0 });
  docListeners.get('wheel')({ target: hole, clientX: 580, clientY: 240, deltaX: 0, deltaY: 120, deltaMode: 0, preventDefault() {}, stopPropagation() {} });
  activeEl = null;
  docListeners.get('keydown')({ target: hole, key: 'x', code: 'KeyX', keyCode: 88, preventDefault() {}, stopPropagation() {} });
  docListeners.get('keyup')({ target: hole, key: 'x', code: 'KeyX', keyCode: 88 });
  docListeners.get('paste')({ clipboardData: { getData: () => 'code99' }, preventDefault() {}, stopPropagation() {} });

  const mouseCalls = wcvLog.filter(x => x[0] === 'sendMouse');
  assert.equal(mouseCalls[0][2].type, 'mousePressed');
  assert.equal(mouseCalls[0][2].x, 120);
  assert.equal(mouseCalls[0][2].y, 150);
  assert.equal(mouseCalls[0][3], 'hub-css');
  assert.equal(mouseCalls[1][2].type, 'mouseMoved');
  assert.equal(mouseCalls[2][2].type, 'mouseReleased');
  assert.equal(mouseCalls[3][2].type, 'mouseWheel');
  assert.equal(wcvLog.filter(x => x[0] === 'sendKey').length, 2);
  assert.equal(wcvLog.filter(x => x[0] === 'insertText')[0][2], 'code99');

  // Clicking back into floating window restores Hub keyboard focus
  const winEl = { closest: sel => (sel.includes('.agy-bc-win') ? {} : null) };
  docListeners.get('mousedown')({ target: winEl, clientX: 900, clientY: 500, button: 0 });
  const beforeKeys = wcvLog.filter(x => x[0] === 'sendKey').length;
  docListeners.get('keydown')({ target: winEl, key: 'y', code: 'KeyY', keyCode: 89 });
  assert.equal(wcvLog.filter(x => x[0] === 'sendKey').length, beforeKeys);

  composer.dispose();
});

test('two-layer passthrough captures real WCV tabKey from zOrder=0 / setOverlayActive probe and handles aside ancestors without data-browser-hole', async () => {
  const docListeners = new Map();
  const winListeners = new Map();
  const bodyChildren = [];
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(), attrs: new Map(), dataset: {}, children: [], style: {}, isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k) ?? null; }, removeAttribute(k) { this.attrs.delete(k); },
    appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; }, remove() { this.isConnected = false; }
  });
  let zOrderCb = null;
  const wcvLog = [];
  const holeEl = {
    getBoundingClientRect: () => ({ left: 500, top: 84, right: 1400, bottom: 900, width: 900, height: 816 }),
    closest: sel => (sel.includes('data-browser-hole') ? holeEl : null),
    contains: el => el === holeEl
  };
  const asideParent = {
    tagName: 'ASIDE',
    closest: sel => (sel.includes('aside') ? asideParent : null),
    contains: el => el === holeEl || el === asideParent,
    getBoundingClientRect: () => ({ left: 500, top: 0, right: 1400, bottom: 900, width: 900, height: 900 })
  };
  const ctx = vm.createContext({
    document: {
      head,
      body: { children: bodyChildren, appendChild(el) { el.parentElement = this; bodyChildren.push(el); return el; } },
      createElement: makeEl,
      querySelector: sel => (sel.includes('data-browser-hole') ? holeEl : null),
      querySelectorAll: sel => (sel.includes('data-browser-hole') ? [holeEl] : []),
      addEventListener(type, fn) { docListeners.set(type, fn); },
      removeEventListener(type) { docListeners.delete(type); }
    },
    window: {
      innerWidth: 1400, innerHeight: 900,
      electronNative: {
        wcvBrowser: {
          isThreeLayerStack: false,
          onZOrderChanged: cb => { zOrderCb = cb; return () => {}; },
          setPortalOverlayOpen: open => {
            wcvLog.push(['portal', open]);
            if (open && zOrderCb) zOrderCb({ tabKey: 'real-wcv-key-42', zOrder: 0, portalOverlayOpen: true, overlayActive: false });
          },
          setOverlayActive: (k, a) => {
            wcvLog.push(['overlay', k, a]);
            return Promise.resolve(k === 'real-wcv-key-42' ? { tabKey: 'real-wcv-key-42', zOrder: 0 } : null);
          },
          focusHub: k => wcvLog.push(['focusHub', k]),
          sendMouse: (k, p, sp) => { wcvLog.push(['sendMouse', k, p, sp]); return Promise.resolve(); }
        }
      },
      getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
      addEventListener(type, fn) { winListeners.set(type, fn); },
      removeEventListener(type) { winListeners.delete(type); }
    },
    React: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
      useReducer: (fn, init) => [init, () => {}], useState: init => [init, () => {}], useRef: init => ({ current: init }), useEffect: () => {}
    },
    ReactDOM: { createRoot: () => ({ render() {}, unmount() {} }) },
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}
  });
  vm.runInContext(browserComposerSource, ctx);
  const composer = ctx.__agyCreateBrowserComposer({
    options: () => ({ enabled: true, language: 'zh-CN', browserFloatingComposer: true, browserFloatingAutoOpen: false }),
    uiText: (zh, en) => zh || en,
    currentId: () => 'conv-real-key',
    adapter: {
      browserPanelState: () => ({ isOpen: true, isBrowser: true, isMaximized: false, cascadeId: 'conv-real-key', tabId: 'browser__1', tabKey: 'cascadeId:conv-real-key::browser__1', url: 'https://example.com', title: 'Ex' }),
      executionState: () => ({ conversationId: 'conv-real-key', status: 1 }),
      store: () => null
    }
  });
  composer.sync({ enabled: true, autoOpen: false });
  composer.open({ mode: 'normal' });
  await new Promise(r => setTimeout(r, 10));

  docListeners.get('mousedown')({ target: asideParent, clientX: 800, clientY: 300, button: 0, buttons: 1, detail: 1, preventDefault() {}, stopPropagation() {} });
  winListeners.get('mouseup')({ clientX: 800, clientY: 300, buttons: 0 });
  const sent = wcvLog.filter(x => x[0] === 'sendMouse');
  assert.equal(sent.length, 2);
  assert.equal(sent[0][1], 'real-wcv-key-42');
  assert.equal(sent[0][2].x, 300);
  assert.equal(sent[0][2].y, 216);
  assert.equal(composer.debugPassthrough().lastHitTier, 'tier2-hole-rect');
  composer.dispose();
});
