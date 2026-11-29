(() => {
  globalThis.__agyCreateProjectPartitions = function createProjectPartitions(env) {
    const doc = typeof document !== 'undefined' ? document : null;
    const uiText = env.uiText || ((zh, en) => en);
    const OPTIONS_SEL = 'button[aria-label="Project options"],button[data-agy-original-aria-label="Project options"],button[aria-label="项目选项"]';
    const MENU_ITEM_TEST_ID = 'agy-partition-menu-item';
    let enabled = false;
    let partitions = [];
    let observer = null;
    let scheduled = false;
    let styleEl = null;
    let managerRoot = null;
    let menuProjectId = '';
    let menuProjectUntil = 0;

    const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

    // Partitions sit where their first member sits in the sidebar; members keep their sidebar order, other projects are untouched.
    function layout(projectIds) {
      const memberOf = Object.create(null);
      for (const part of partitions) for (const pid of part.projectIds) memberOf[pid] = part;
      const groups = Object.create(null);
      const out = [];
      for (const pid of projectIds) {
        const part = memberOf[pid];
        if (!part) {
          out.push({ projectId: pid });
          continue;
        }
        if (!groups[part.id]) {
          groups[part.id] = { partition: part, projectIds: [] };
          out.push(groups[part.id]);
        }
        groups[part.id].projectIds.push(pid);
      }
      return out;
    }

    function headerFor(part) {
      let el = doc.querySelector(`[data-agy-partition-id="${part.id}"]`);
      if (!el) {
        el = doc.createElement('button');
        el.setAttribute('type', 'button');
        el.setAttribute('data-agy-partition-id', part.id);
        el.setAttribute('data-testid', 'agy-partition-header');
        el.className = 'agy-pp-header';
        for (const cls of ['agy-pp-chevron', 'agy-pp-name', 'agy-pp-count']) {
          const span = doc.createElement('span');
          span.className = cls;
          el.appendChild(span);
        }
        // Read the current state on click: this closure keeps the partition object from when the header was created.
        el.addEventListener('click', () => setCollapsed(part.id, !partitions.find(item => item.id === part.id)?.collapsed));
      }
      // Write only on change: each DOM write re-triggers the observer, so unconditional writes would loop.
      const count = String(part.projectIds.length);
      const collapsed = String(part.collapsed);
      if (el.getAttribute('data-agy-collapsed') !== collapsed) {
        el.setAttribute('data-agy-collapsed', collapsed);
        el.setAttribute('aria-expanded', String(!part.collapsed));
        el.children[0].textContent = part.collapsed ? '▸' : '▾';
      }
      if (el.getAttribute('data-agy-name') !== part.name) {
        el.setAttribute('data-agy-name', part.name);
        el.children[1].textContent = part.name;
      }
      if (el.getAttribute('data-agy-count') !== count) {
        el.setAttribute('data-agy-count', count);
        el.children[2].textContent = count;
      }
      return el;
    }

    function apply() {
      if (!enabled || !doc) return;
      const blockById = new Map();
      for (const hdr of doc.querySelectorAll('[data-testid="project-header"]')) {
        const pid = env.adapter?.projectIdFromElement?.(hdr) || '';
        const block = hdr.closest?.('[data-sidebar-section-drop-id]');
        if (!pid || !block || blockById.has(pid)) continue;
        blockById.set(pid, block);
      }
      const plan = layout([...blockById.keys()]);
      const activeIds = new Set();
      const members = new Set();
      for (const entry of plan) {
        if (!entry.partition) continue;
        const { partition, projectIds } = entry;
        const first = blockById.get(projectIds[0]);
        const header = headerFor(partition);
        activeIds.add(partition.id);
        if (header.nextSibling !== first) first.parentNode.insertBefore(header, first);
        let cursor = header;
        for (const pid of projectIds) {
          const block = blockById.get(pid);
          members.add(block);
          if (block.parentNode === cursor.parentNode && cursor.nextSibling !== block) {
            cursor.parentNode.insertBefore(block, cursor.nextSibling);
          }
          cursor = block;
          block.setAttribute('data-agy-partition-member', partition.id);
          const display = partition.collapsed ? 'none' : '';
          if (block.style.display !== display) block.style.display = display;
        }
      }
      // Drop headers and member marks left over from partitions that are gone or now empty.
      for (const el of [...doc.querySelectorAll('[data-agy-partition-id]')]) {
        if (!activeIds.has(el.getAttribute('data-agy-partition-id'))) el.remove();
      }
      for (const block of [...doc.querySelectorAll('[data-agy-partition-member]')]) {
        if (members.has(block)) continue;
        block.removeAttribute('data-agy-partition-member');
        if (block.style.display) block.style.display = '';
      }
    }

    function scheduleApply() {
      if (!enabled || scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        apply();
        injectMenu();
      }, 0);
    }

    function commit(next) {
      partitions = next;
      apply();
      if (managerRoot) renderManager();
      return env.request('partitions.save', { partitions: next })
        .then(res => {
          partitions = Array.isArray(res?.partitions) ? res.partitions : partitions;
          apply();
          if (managerRoot) renderManager();
        })
        .catch(error => {
          env.notify?.({ title: uiText('项目分区保存失败', 'Could not save project partitions'), message: String(error?.message || error), tag: 'agy-project-partitions-error' });
          void load();
        });
    }

    const mutate = fn => commit(fn(partitions.map(part => ({ ...part, projectIds: [...part.projectIds] }))));
    const setCollapsed = (id, collapsed) => mutate(list => list.map(part => (part.id === id ? { ...part, collapsed } : part)));
    const createPartition = name => mutate(list => [...list, { id: newId(), name, collapsed: false, projectIds: [] }]);
    const renamePartition = (id, name) => mutate(list => list.map(part => (part.id === id ? { ...part, name } : part)));
    const deletePartition = id => mutate(list => list.filter(part => part.id !== id));
    const moveProject = (pid, targetId) => mutate(list => {
      for (const part of list) part.projectIds = part.projectIds.filter(id => id !== pid);
      const target = list.find(part => part.id === targetId);
      if (target) target.projectIds.push(pid);
      return list;
    });

    function load() {
      return env.request('partitions.get')
        .then(res => {
          partitions = Array.isArray(res?.partitions) ? res.partitions : [];
          apply();
          if (managerRoot) renderManager();
        })
        .catch(() => {});
    }

    // The native "Project options" button opens a menu after a click or pointerdown; remember which project it belongs to for a short window.
    function onOptionsEvent(event) {
      if (!enabled) return;
      const btn = event.target?.closest?.(OPTIONS_SEL);
      if (!btn) return;
      menuProjectId = env.adapter?.projectIdFromElement?.(btn) || '';
      menuProjectUntil = Date.now() + 1500;
    }

    function menuItem(cls, label, testId, onSelect) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'menuitem');
      el.setAttribute('tabindex', '-1');
      el.setAttribute('data-testid', testId);
      el.className = cls;
      el.textContent = label;
      el.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        onSelect();
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      return el;
    }

    function injectMenu() {
      if (!menuProjectId || Date.now() > menuProjectUntil) return;
      const pid = menuProjectId;
      const menu = [...doc.querySelectorAll('[role="menu"]')].find(el => !el.querySelector(`[data-testid="${MENU_ITEM_TEST_ID}"]`));
      if (!menu) return;
      menuProjectId = '';
      const cls = menu.querySelector('[role="menuitem"]')?.className || '';
      const current = partitions.find(part => part.projectIds.includes(pid));
      const items = [];
      for (const part of partitions) {
        if (part === current) continue;
        items.push(menuItem(cls, uiText(`移到分区「${part.name}」`, `Move to "${part.name}"`), `${MENU_ITEM_TEST_ID}-move`, () => moveProject(pid, part.id)));
      }
      if (current) items.push(menuItem(cls, uiText(`移出分区「${current.name}」`, `Remove from "${current.name}"`), `${MENU_ITEM_TEST_ID}-remove`, () => moveProject(pid, null)));
      items.push(menuItem(cls, uiText('管理分区…', 'Manage partitions…'), `${MENU_ITEM_TEST_ID}-manage`, () => openManager()));
      for (const item of items) menu.appendChild(item);
    }

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function closeManager() {
      managerRoot?.remove();
      managerRoot = null;
    }

    function openManager() {
      if (managerRoot) return;
      managerRoot = el('div', 'agy-pp-backdrop');
      managerRoot.setAttribute('data-testid', 'agy-partition-manager');
      managerRoot.addEventListener('click', event => { if (event.target === managerRoot) closeManager(); });
      doc.body.appendChild(managerRoot);
      renderManager();
    }

    function renderManager() {
      if (!managerRoot) return;
      managerRoot.textContent = '';
      const dialog = el('div', 'agy-pp-dialog');
      dialog.appendChild(el('div', 'agy-pp-title', uiText('管理项目分区', 'Manage project partitions')));
      const list = el('div', 'agy-pp-list');
      for (const part of partitions) {
        const row = el('div', 'agy-pp-row');
        const input = doc.createElement('input');
        input.className = 'agy-pp-input';
        input.value = part.name;
        input.setAttribute('aria-label', uiText('分区名称', 'Partition name'));
        input.addEventListener('change', () => { if (input.value.trim() && input.value.trim() !== part.name) void renamePartition(part.id, input.value.trim()); });
        const del = el('button', 'agy-pp-btn', uiText('删除', 'Delete'));
        del.setAttribute('type', 'button');
        del.setAttribute('data-testid', 'agy-partition-delete');
        del.addEventListener('click', () => { void deletePartition(part.id); });
        row.appendChild(input);
        row.appendChild(del);
        list.appendChild(row);
      }
      if (!partitions.length) list.appendChild(el('div', 'agy-pp-empty', uiText('还没有分区', 'No partitions yet')));
      dialog.appendChild(list);
      const addRow = el('div', 'agy-pp-row');
      const addInput = doc.createElement('input');
      addInput.className = 'agy-pp-input';
      addInput.setAttribute('placeholder', uiText('新分区名称', 'New partition name'));
      addInput.setAttribute('data-testid', 'agy-partition-new-name');
      const add = el('button', 'agy-pp-btn agy-pp-primary', uiText('新建', 'Create'));
      add.setAttribute('type', 'button');
      add.setAttribute('data-testid', 'agy-partition-create');
      add.addEventListener('click', () => {
        const name = addInput.value.trim();
        if (name) void createPartition(name);
      });
      addRow.appendChild(addInput);
      addRow.appendChild(add);
      dialog.appendChild(addRow);
      const done = el('button', 'agy-pp-btn agy-pp-done', uiText('完成', 'Done'));
      done.setAttribute('type', 'button');
      done.addEventListener('click', closeManager);
      dialog.appendChild(done);
      managerRoot.appendChild(dialog);
    }

    function installStyle() {
      if (!doc?.head || styleEl) return;
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-agy-project-partitions-style', '1');
      styleEl.textContent = `
        .agy-pp-header{display:flex;align-items:center;gap:6px;width:100%;padding:6px 10px 4px;border:0;background:transparent;color:var(--muted-foreground);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;text-align:left}
        .agy-pp-header:hover{color:var(--foreground)}
        .agy-pp-chevron{width:10px;flex-shrink:0}
        .agy-pp-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .agy-pp-count{font-weight:400;opacity:.7}
        .agy-pp-backdrop{position:fixed;inset:0;z-index:2147482800;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;padding:20px}
        .agy-pp-dialog{width:min(420px,94vw);display:flex;flex-direction:column;gap:12px;padding:16px 18px;border-radius:12px;border:1px solid var(--border);background:var(--background);color:var(--foreground);font-size:13px;box-shadow:0 16px 48px rgba(0,0,0,.3)}
        .agy-pp-title{font-size:14px;font-weight:600}
        .agy-pp-list{display:flex;flex-direction:column;gap:8px;max-height:50vh;overflow-y:auto}
        .agy-pp-row{display:flex;gap:8px;align-items:center}
        .agy-pp-input{flex:1;min-width:0;height:30px;padding:0 8px;border:1px solid var(--border);border-radius:7px;background:transparent;color:var(--foreground);font:inherit}
        .agy-pp-btn{height:30px;padding:0 12px;border:1px solid var(--border);border-radius:7px;background:var(--background);color:var(--foreground);font:inherit;cursor:pointer}
        .agy-pp-primary{background:var(--primary);color:var(--primary-foreground);border-color:transparent}
        .agy-pp-done{align-self:flex-end}
        .agy-pp-empty{color:var(--muted-foreground);padding:6px 0}`;
      doc.head.appendChild(styleEl);
    }

    function teardown() {
      observer?.disconnect();
      observer = null;
      doc.removeEventListener('pointerdown', onOptionsEvent, true);
      doc.removeEventListener('click', onOptionsEvent, true);
      closeManager();
      for (const node of [...doc.querySelectorAll('[data-agy-partition-id]')]) node.remove();
      for (const block of [...doc.querySelectorAll('[data-agy-partition-member]')]) {
        block.removeAttribute('data-agy-partition-member');
        if (block.style.display) block.style.display = '';
      }
      styleEl?.remove();
      styleEl = null;
      partitions = [];
      menuProjectId = '';
    }

    return {
      sync({ enabled: next } = {}) {
        if (!doc) return;
        if (next === true && !enabled) {
          enabled = true;
          installStyle();
          doc.addEventListener('pointerdown', onOptionsEvent, true);
          doc.addEventListener('click', onOptionsEvent, true);
          observer = new MutationObserver(scheduleApply);
          observer.observe(doc.body, { childList: true, subtree: true });
          void load();
        } else if (next !== true && enabled) {
          enabled = false;
          teardown();
        }
      }
    };
  };
})();
