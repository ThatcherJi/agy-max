import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const clientSource = readFileSync(new URL('../lib/native-client.js', import.meta.url), 'utf8');
const drawersSource = readFileSync(new URL('../packages/workspace-nav/sidebar-drawers.js', import.meta.url), 'utf8');

function makeMiniDom() {
  const listenersByNode = new WeakMap();

  const matchesSingle = (el, rawSel) => {
    const s = rawSel.trim();
    if (!s) return false;
    let rest = s;
    const tagMatch = rest.match(/^[a-zA-Z0-9-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!el.className.split(/\s+/).includes(m[1])) return false;
    }
    for (const m of rest.matchAll(/\[([^\]=*^]+)(?:="([^"]*)")?\]/g)) {
      if (!el.hasAttribute(m[1])) return false;
      if (m[2] !== undefined && el.getAttribute(m[1]) !== m[2]) return false;
    }
    return true;
  };

  const matches = (el, selList) =>
    String(selList || '')
      .split(',')
      .some(part => {
        const tokens = part.trim().split(/\s+/).filter(Boolean);
        if (!tokens.length || !matchesSingle(el, tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i--) {
          let found = false;
          while (cur) {
            if (matchesSingle(cur, tokens[i])) {
              found = true;
              cur = cur.parentElement;
              break;
            }
            cur = cur.parentElement;
          }
          if (!found) return false;
        }
        return true;
      });

  const walk = (root, out = []) => {
    for (const ch of root.children || []) {
      out.push(ch);
      walk(ch, out);
    }
    return out;
  };

  const makeEl = (tag, doc) => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      className: '',
      _text: '',
      title: '',
      type: '',
      style: {},
      ownerDocument: doc,
      parentElement: null,
      parentNode: null,
      children: [],
      get firstChild() { return el.children[0] || null; },
      get firstElementChild() { return el.children[0] || null; },
      get textContent() {
        return el.children.length ? el._text + el.children.map(c => c.textContent).join('') : el._text;
      },
      set textContent(v) {
        el._text = String(v ?? '');
        el.children.length = 0;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); if (k === 'class') el.className = ''; },
      appendChild(c) {
        if (c.parentElement) c.parentElement.removeChild(c);
        c.parentElement = c.parentNode = el;
        el.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (!ref) return el.appendChild(c);
        if (c.parentElement) c.parentElement.removeChild(c);
        const idx = el.children.indexOf(ref);
        c.parentElement = c.parentNode = el;
        if (idx < 0) el.children.push(c);
        else el.children.splice(idx, 0, c);
        return c;
      },
      removeChild(c) {
        const idx = el.children.indexOf(c);
        if (idx >= 0) el.children.splice(idx, 1);
        c.parentElement = c.parentNode = null;
        return c;
      },
      remove() { if (el.parentElement) el.parentElement.removeChild(el); },
      matches(sel) { return matches(el, sel); },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matches(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) {
        for (const n of walk(el)) if (matches(n, sel)) return n;
        return null;
      },
      querySelectorAll(sel) {
        return walk(el).filter(n => matches(n, sel));
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      click() {
        const ev = {
          type: 'click',
          target: el,
          defaultPrevented: false,
          _stopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this._stopped = true; }
        };
        let cur = el;
        while (cur) {
          const set = listenersByNode.get(cur)?.get('click');
          if (set) for (const fn of [...set]) fn(ev);
          if (ev._stopped) break;
          cur = cur.parentElement;
        }
      }
    };
    listenersByNode.set(el, listeners);
    return el;
  };

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) { return makeEl(tag, doc); },
    createElementNS(_ns, tag) { return makeEl(tag, doc); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); }
  };
  doc.documentElement = makeEl('html', doc);
  doc.head = makeEl('head', doc);
  doc.body = makeEl('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  return { doc, makeEl };
}

test('native-client setSidebarFoldState collapses and expands all projects including pinned workspaces and /btw children', () => {
  const nativeSidebarItems = args => {
    const out = [];
    out.push({ type: 'section-header', id: 'section-pinned', title: 'Pinned' });
    for (const cid of args.sortedPinnedIds || []) {
      out.push({ type: 'row', id: cid, cascadeId: cid, isIndented: false, groupId: 'pinned' });
    }
    for (const w of args.pinnedWorkspaces || []) {
      out.push({ type: 'header', id: `header-${w.id}`, label: w.label, isCollapsed: false });
      for (const it of w.items.slice(0, 5)) {
        out.push({ type: 'row', id: it.cascadeId, cascadeId: it.cascadeId, isIndented: true, groupId: w.id, folderId: w.id });
      }
      if (w.items.length > 5) {
        out.push({ type: 'show-more', id: `show-more-${w.id}`, label: `Show ${w.items.length - 5} More`, groupId: w.id, isIndented: true });
      }
    }
    out.push({ type: 'section-header', id: 'section-projects', title: 'Projects' });
    for (const g of args.groups || []) {
      if (g.nativeCollapsed) {
        out.push({ type: 'header', id: `header-${g.id}`, label: g.label, isCollapsed: true });
        continue;
      }
      out.push({ type: 'header', id: `header-${g.id}`, label: g.label });
      const trunc = args.onlyShowFirstFewConvos?.[g.id] ?? true;
      const slice = trunc ? g.items.slice(0, 6) : g.items;
      for (const it of slice) {
        out.push({ type: 'row', id: it.cascadeId, cascadeId: it.cascadeId, isIndented: true, groupId: g.id });
      }
      if (g.items.length > 6) {
        out.push({ type: 'show-more', id: `show-more-${g.id}`, label: trunc ? `See all (${g.items.length})` : 'See less', groupId: g.id, isIndented: true });
      }
    }
    return out;
  };

  const summaries = {
    a0: { annotations: { sideQuestionCascadeIds: ['sq-a0'] } },
    'sq-a0': { trajectoryType: 'SIDE_QUESTION', annotations: {} }
  };
  const rootEl = {
    __reactFiber$test: {
      tag: 10,
      memoizedProps: { value: { store: { getState: () => ({ trajectorySummaries: { summaries } }), dispatch: () => {} } } },
      return: null
    }
  };

  const context = vm.createContext({
    document: { querySelector: sel => (sel === '#root' ? { firstElementChild: rootEl } : null) },
    __agyNativeBindings: { names: { resolve: 'sjc', segment: 'Yyc', menu: 'lHc', sidebarItems: 'VWc' } },
    VWc: nativeSidebarItems
  });
  vm.runInContext(clientSource, context);
  const adapter = context.__agyNativeAdapter;
  adapter.setBtwSubtree(true);
  adapter.setBtwTreeState({ btwMeta: { 'sq-a0': { parentId: 'a0', title: 'Child Chat' } } });
  adapter.setSidebarDrawers(true);

  const pinnedWorkspaces = [{ id: 'proj-pin', label: 'ccsandbox-dsh', items: Array.from({ length: 7 }, (_, i) => ({ cascadeId: `p${i}` })) }];
  const groups = [
    { id: 'proj-main', label: 'agy-max', items: Array.from({ length: 8 }, (_, i) => ({ cascadeId: `a${i}` })) },
    { id: 'proj-closed', label: 'nanfeng', nativeCollapsed: true, items: [{ cascadeId: 'nf0' }, { cascadeId: 'nf1' }] }
  ];
  const runItems = (extra = {}) => context.VWc({
    groups,
    pinnedWorkspaces,
    sortedPinnedIds: ['loose-1', 'loose-2'],
    groupBy: 'project',
    onlyShowFirstFewConvos: {},
    ...extra
  });

  // 1. Expand all shows all 7 pinnedWorkspace rows + all 8 group rows + 1 /btw child, with no show-more rows
  adapter.setSidebarFoldState({ collapsedProjectIds: [], expandAll: true });
  const expanded = runItems();
  assert.equal(expanded.some(x => x.type === 'show-more'), false);
  assert.equal(expanded.filter(x => x.type === 'row' && x.groupId === 'proj-pin').length, 7);
  assert.equal(expanded.filter(x => x.type === 'row' && x.groupId === 'proj-main').length, 9);
  assert.equal(expanded.filter(x => x.type === 'row' && x.groupId === 'proj-closed').length, 2);
  assert.equal(expanded.find(x => x.id === 'header-proj-closed').isCollapsed, false);

  const snap = adapter.sidebarDrawerSnapshot();
  assert.equal(snap.countsByProject['proj-pin'], 7);
  assert.equal(snap.countsByProject['proj-main'], 9);
  assert.equal(snap.loosePinnedCount, 2);

  // 2. Collapse all hides project rows and show-more rows while keeping loose pinned chats and marking headers collapsed
  adapter.setSidebarFoldState({ collapsedProjectIds: ['proj-pin', 'proj-main', 'proj-closed'], expandedProjectIds: [], expandAll: false });
  const collapsed = runItems();
  assert.deepEqual(
    Array.from(collapsed, x => x.id),
    ['section-pinned', 'loose-1', 'loose-2', 'header-proj-pin', 'section-projects', 'header-proj-main', 'header-proj-closed']
  );
  assert.equal(collapsed.find(x => x.id === 'header-proj-pin').isCollapsed, true);
  assert.equal(collapsed.find(x => x.id === 'header-proj-main').isCollapsed, true);

  // 3. archivedOnly view is never suppressed by collapsed project IDs
  const archivedView = runItems({ archivedOnly: true });
  assert.ok(archivedView.filter(x => x.type === 'row').length > 2);

  adapter.setBtwSubtree(false);
  adapter.setSidebarDrawers(false);
  assert.equal(context.VWc, nativeSidebarItems);
});

test('sidebar-drawers renders Scheme B cards, supports all 5 i18n languages, toggles global/single fold, and preserves virtualizer positioning', () => {
  // Regression guard: never override @tanstack/react-virtual inline position:absolute
  assert.equal(/\[data-agy-drawer-vrow\][^{]*\{\s*position:\s*relative\s*!important/.test(drawersSource), false);
  // Windows 2.37: both root and nested dark markers must override the light drawer palette.
  assert.ok(drawersSource.includes('html:is(.dark,.theme-dark,[data-theme="dark"],[data-agy-optics-mode="dark"])[${ROOT_ATTR}="1"]'));
  assert.ok(drawersSource.includes('html[${ROOT_ATTR}="1"] :is(.dark,.theme-dark,[data-theme="dark"]) {'));

  const { doc } = makeMiniDom();
  const prioPanel = doc.createElement('section');
  prioPanel.className = 'agy-priority-panel';
  const prioHead = doc.createElement('div');
  prioHead.className = 'agy-priority-head';
  const prioSpan = doc.createElement('span');
  prioSpan.textContent = '优先事项';
  prioHead.appendChild(prioSpan);
  prioPanel.appendChild(prioHead);
  doc.body.appendChild(prioPanel);

  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'conversation-list-sidebar');
  doc.body.appendChild(sidebar);
  const virtualInner = doc.createElement('div');
  sidebar.appendChild(virtualInner);

  const addVRow = (y, inner) => {
    const wrap = doc.createElement('div');
    wrap.setAttribute('style', `position: absolute; top: 0px; transform: translateY(${y}px);`);
    wrap.style.transform = `translateY(${y}px)`;
    wrap.appendChild(inner);
    virtualInner.appendChild(wrap);
    return wrap;
  };

  // Section: Pinned
  const pinSec = doc.createElement('div');
  pinSec.setAttribute('data-testid', 'pinned-section-header');
  const pinH2 = doc.createElement('h2');
  pinH2.textContent = 'Pinned';
  pinSec.appendChild(pinH2);
  addVRow(0, pinSec);

  // 2 loose pinned chats
  const makeConvRow = (cid, secId, extraAttrs = {}) => {
    const r = doc.createElement('div');
    r.setAttribute('data-sidebar-row-id', cid);
    r.setAttribute('data-sidebar-section-id', secId);
    for (const [k, v] of Object.entries(extraAttrs)) r.setAttribute(k, v);
    const inner = doc.createElement('div');
    inner.setAttribute('data-testid', 'conversation-row-sidebar');
    inner.textContent = cid;
    r.appendChild(inner);
    return r;
  };
  const vPin1 = addVRow(28, makeConvRow('pin-1', 'pinned'));
  const vPin2 = addVRow(58, makeConvRow('pin-2', 'pinned'));

  // Section: Projects
  const projSec = doc.createElement('div');
  projSec.setAttribute('data-testid', 'section-header');
  projSec.setAttribute('data-title', 'Projects');
  const projH2 = doc.createElement('h2');
  projH2.textContent = 'Projects';
  const newProjBtn = doc.createElement('button');
  newProjBtn.setAttribute('aria-label', 'New Project');
  projSec.appendChild(projH2);
  projSec.appendChild(newProjBtn);
  addVRow(96, projSec);

  // Project 1: agy-max (open with parent + /btw child + real Antigravity [⋮, +] action bar)
  const hdrWrap1 = doc.createElement('div');
  hdrWrap1.setAttribute('data-sidebar-section-drop-id', 'proj-1');
  hdrWrap1.style.transform = 'translateY(126px)';
  const groupHdr1 = doc.createElement('div');
  groupHdr1.className = 'group/header';
  groupHdr1.setAttribute('data-testid', 'project-header-container');
  const hdrInner1 = doc.createElement('div');
  const hdrBtn1 = doc.createElement('button');
  hdrBtn1.setAttribute('data-testid', 'project-header');
  hdrBtn1.textContent = 'agy-max';
  hdrInner1.appendChild(hdrBtn1);
  const actBar1 = doc.createElement('div');
  actBar1.className = 'absolute right-1 flex items-center gap-1';
  const moreSlot1 = doc.createElement('span');
  const moreBtn1 = doc.createElement('button');
  moreBtn1.setAttribute('aria-label', '项目选项');
  moreBtn1.setAttribute('data-agy-original-aria-label', 'Project options');
  moreSlot1.appendChild(moreBtn1);
  const newSlot1 = doc.createElement('span');
  const newBtn1 = doc.createElement('button');
  newBtn1.setAttribute('aria-label', '在项目中新建会话');
  newBtn1.setAttribute('data-agy-original-aria-label', 'New Conversation in Project');
  newSlot1.appendChild(newBtn1);
  // Native Antigravity renders [⋮, +] in DOM order; sidebar-drawers must normalize slots to [new, more]
  actBar1.appendChild(moreSlot1);
  actBar1.appendChild(newSlot1);
  groupHdr1.appendChild(hdrInner1);
  groupHdr1.appendChild(actBar1);
  hdrWrap1.appendChild(groupHdr1);
  virtualInner.appendChild(hdrWrap1);

  const rParent = makeConvRow('c-parent', 'proj-1', { 'data-agy-btw-parent': '1', 'data-agy-btw-folded': '0' });
  const vParent = addVRow(158, rParent);
  const rChild = makeConvRow('c-child', 'proj-1', { 'data-agy-btw-child': '1' });
  const vChild = addVRow(188, rChild);

  // Project 2: remote-gpu-train (empty / closed)
  const hdrWrap2 = doc.createElement('div');
  hdrWrap2.setAttribute('data-sidebar-section-drop-id', 'proj-2');
  hdrWrap2.style.transform = 'translateY(224px)';
  const hdrBtn2 = doc.createElement('button');
  hdrBtn2.setAttribute('data-testid', 'project-header');
  hdrBtn2.textContent = 'remote-gpu-train';
  hdrWrap2.appendChild(hdrBtn2);
  virtualInner.appendChild(hdrWrap2);

  let curLang = 'zh-CN';
  let foldCalls = [];
  let btwFoldCalls = [];
  let adapterCollapsed = [];
  const storageMap = new Map();

  const adapter = {
    sidebarDrawerSnapshot: () => ({
      projectIds: ['proj-1', 'proj-2'],
      countsByProject: { 'proj-1': 8, 'proj-2': 2 },
      loosePinnedCount: 2,
      collapsedProjectIds: adapterCollapsed,
      forceExpandAll: false
    }),
    sidebarProjects: () => [
      { id: 'proj-1', projectId: 'proj-1', label: 'agy-max', conversationIds: ['c-parent'] },
      { id: 'proj-2', projectId: 'proj-2', label: 'remote-gpu-train', conversationIds: [] }
    ],
    conversationProjectId: cid => (cid === 'c-parent' ? 'proj-1' : ''),
    btwTreeSnapshot: () => ({ childrenByParent: { 'c-parent': ['c-child'] }, parentByChild: { 'c-child': 'c-parent' } }),
    setSidebarDrawers: () => {},
    setSidebarFoldState: state => {
      foldCalls.push(state);
      adapterCollapsed = state.collapsedProjectIds || [];
    }
  };

  const ctx = vm.createContext({ globalThis: {} });
  ctx.globalThis = ctx;
  vm.runInContext(drawersSource, ctx);

  const ctrl = ctx.__agyCreateSidebarDrawers({
    doc,
    win: { requestAnimationFrame: fn => { fn(); return 1; }, cancelAnimationFrame: () => {} },
    storage: {
      getItem: k => storageMap.get(k) || null,
      setItem: (k, v) => storageMap.set(k, String(v))
    },
    adapter,
    options: () => ({ language: curLang }),
    currentId: () => 'c-parent',
    chatTree: () => ({
      toggleParentFolded: (pid, folded) => { btwFoldCalls.push([pid, folded]); }
    })
  });

  ctrl.sync({ enabled: true });

  // Verify card & pocket framing roles
  assert.equal(doc.documentElement.getAttribute('data-agy-sidebar-drawers'), '1');
  assert.equal(vPin1.getAttribute('data-agy-drawer-vrow'), 'pin-head');
  assert.equal(vPin2.getAttribute('data-agy-drawer-vrow'), 'pin-tail');
  assert.equal(hdrWrap1.getAttribute('data-agy-drawer-vrow'), 'head');
  assert.equal(vParent.getAttribute('data-agy-drawer-vrow'), 'mid');
  assert.equal(vChild.getAttribute('data-agy-drawer-vrow'), 'tail');
  assert.equal(rParent.getAttribute('data-agy-pocket'), 'head');
  assert.equal(rChild.getAttribute('data-agy-pocket'), 'tail');
  assert.equal(hdrWrap2.getAttribute('data-agy-drawer-vrow'), 'closed');

  // Verify native [⋮, +] action bar is anchored inside card and reordered to [+ (new), ⋮ (more)]
  assert.equal(groupHdr1.getAttribute('data-agy-drawer-proj-wrap'), '1');
  assert.equal(actBar1.getAttribute('data-agy-drawer-action-bar'), '1');
  assert.equal(newBtn1.getAttribute('data-agy-drawer-act'), 'new');
  assert.equal(moreBtn1.getAttribute('data-agy-drawer-act'), 'more');
  assert.equal(newSlot1.getAttribute('data-agy-drawer-act-slot'), 'new');
  assert.equal(moreSlot1.getAttribute('data-agy-drawer-act-slot'), 'more');

  // Verify all 5 i18n languages and confirm project count badge is omitted so native action buttons never collide
  const expectedByLocale = [
    ['zh-CN', '优先事项', '置顶', '项目', '展开', '收起'],
    ['zh-TW', '優先事項', '置頂', '專案', '展開', '收起'],
    ['yue', '優先事項', '置頂', '項目', '展開', '收埋'],
    ['en', 'Priority', 'Pinned', 'Projects', 'Expand', 'Collapse'],
    ['ja', '優先事項', 'ピン留め', 'プロジェクト', '展開', '収納']
  ];

  for (const [lang, prioLbl, pinLbl, projLbl, expLbl, colLbl] of expectedByLocale) {
    curLang = lang;
    ctrl.decorate();
    assert.equal(prioSpan.getAttribute('data-agy-drawer-sec-title'), prioLbl, `priority title for ${lang}`);
    assert.equal(pinH2.getAttribute('data-agy-drawer-sec-title'), pinLbl, `pinned title for ${lang}`);
    assert.equal(projH2.getAttribute('data-agy-drawer-sec-title'), projLbl, `projects title for ${lang}`);
    assert.equal(projSec.querySelector('[data-testid="agy-sidebar-expand-all"]').textContent, expLbl, `expand btn for ${lang}`);
    assert.equal(projSec.querySelector('[data-testid="agy-sidebar-collapse-all"]').textContent, colLbl, `collapse btn for ${lang}`);
    assert.equal(hdrBtn1.querySelector('[data-testid="agy-project-drawer-count"]'), null);
    assert.equal(hdrBtn2.querySelector('[data-testid="agy-project-drawer-count"]'), null);
  }

  // Test global Collapse All button click
  curLang = 'zh-CN';
  ctrl.decorate();
  projSec.querySelector('[data-testid="agy-sidebar-collapse-all"]').click();
  assert.deepEqual(Array.from(adapterCollapsed).sort(), ['proj-1', 'proj-2']);
  assert.deepEqual(btwFoldCalls.at(-1), ['c-parent', true]);
  assert.equal(hdrWrap1.getAttribute('data-agy-drawer-vrow'), 'closed');
  // Active conversation's collapsed project gets active highlight
  assert.equal(hdrWrap1.getAttribute('data-agy-drawer-active-proj'), '1');

  // Test clicking single closed drawer header opens just proj-1
  hdrBtn1.click();
  assert.deepEqual(Array.from(adapterCollapsed), ['proj-2']);
  assert.equal(hdrWrap1.getAttribute('data-agy-drawer-vrow'), 'head');

  // Test global Expand All button click
  projSec.querySelector('[data-testid="agy-sidebar-expand-all"]').click();
  assert.deepEqual(Array.from(adapterCollapsed), []);
  assert.equal(foldCalls.at(-1).expandAll, true);
  assert.deepEqual(btwFoldCalls.at(-1), ['c-parent', false]);

  // Clean teardown
  ctrl.dispose();
  assert.equal(doc.documentElement.getAttribute('data-agy-sidebar-drawers'), null);
  assert.equal(actBar1.getAttribute('data-agy-drawer-action-bar'), null);
  assert.equal(newBtn1.getAttribute('data-agy-drawer-act'), null);
  assert.equal(moreBtn1.getAttribute('data-agy-drawer-act'), null);
  assert.equal(newSlot1.getAttribute('data-agy-drawer-act-slot'), null);
  assert.equal(moreSlot1.getAttribute('data-agy-drawer-act-slot'), null);
  assert.equal(projSec.querySelector('[data-testid="agy-sidebar-fold-toggle"]'), null);
  assert.equal(pinH2.getAttribute('data-agy-drawer-sec-title'), null);
});
