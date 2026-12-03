(() => {
  const STORAGE_KEY = 'agy-sidebar-drawers-state-v2';
  const ROOT_ATTR = 'data-agy-sidebar-drawers';
  const PT_ATTR = 'data-agy-powertools-root';
  const PT_VAL = 'sidebar-drawers';

  const I18N = Object.freeze({
    'zh-CN': Object.freeze({
      priorityTitle: '优先事项',
      pinnedTitle: '置顶',
      pinnedCount: n => `${n} 项`,
      projectsTitle: '项目',
      expand: '展开',
      collapse: '收起',
      expandTip: '一键展开所有项目的所有对话',
      collapseTip: '一键折叠所有项目的所有对话',
      openCount: n => `${n} 条`,
      closedCount: n => `${n} 条对话`,
      expandProjTip: '展开此项目对话',
      collapseProjTip: '收起此项目对话'
    }),
    'zh-TW': Object.freeze({
      priorityTitle: '優先事項',
      pinnedTitle: '置頂',
      pinnedCount: n => `${n} 項`,
      projectsTitle: '專案',
      expand: '展開',
      collapse: '收起',
      expandTip: '一鍵展開所有專案的所有對話',
      collapseTip: '一鍵摺疊所有專案的所有對話',
      openCount: n => `${n} 則`,
      closedCount: n => `${n} 則對話`,
      expandProjTip: '展開此專案對話',
      collapseProjTip: '收起此專案對話'
    }),
    yue: Object.freeze({
      priorityTitle: '優先事項',
      pinnedTitle: '置頂',
      pinnedCount: n => `${n} 項`,
      projectsTitle: '項目',
      expand: '展開',
      collapse: '收埋',
      expandTip: '一鍵展開晒所有項目嘅對話',
      collapseTip: '一鍵摺埋晒所有項目嘅對話',
      openCount: n => `${n} 條`,
      closedCount: n => `${n} 條對話`,
      expandProjTip: '展開呢個項目嘅對話',
      collapseProjTip: '收埋呢個項目嘅對話'
    }),
    en: Object.freeze({
      priorityTitle: 'Priority',
      pinnedTitle: 'Pinned',
      pinnedCount: n => `${n} ${n === 1 ? 'item' : 'items'}`,
      projectsTitle: 'Projects',
      expand: 'Expand',
      collapse: 'Collapse',
      expandTip: 'Expand all conversations in all projects',
      collapseTip: 'Collapse all conversations in all projects',
      openCount: n => `${n} ${n === 1 ? 'chat' : 'chats'}`,
      closedCount: n => `${n} ${n === 1 ? 'chat' : 'chats'}`,
      expandProjTip: 'Expand project conversations',
      collapseProjTip: 'Collapse project conversations'
    }),
    ja: Object.freeze({
      priorityTitle: '優先事項',
      pinnedTitle: 'ピン留め',
      pinnedCount: n => `${n} 件`,
      projectsTitle: 'プロジェクト',
      expand: '展開',
      collapse: '収納',
      expandTip: 'すべてのプロジェクトの会話を一括展開',
      collapseTip: 'すべてのプロジェクトの会話を一括収納',
      openCount: n => `${n} 件`,
      closedCount: n => `${n} 件の会話`,
      expandProjTip: 'プロジェクトの会話を展開',
      collapseProjTip: 'プロジェクトの会話を折りたたむ'
    })
  });

  const PINNED_LABELS = new Set(['pinned', '置顶', '置頂', 'ピン留め', '置顶收纳盒', '置頂收納盒']);
  const PROJECTS_LABELS = new Set(['projects', 'project', '项目', '專案', '項目', 'プロジェクト', '项目抽屉', '專案抽屜', '項目抽屜']);

  const PIN_SVG_HTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="#E11D48" stroke="#BE123C" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/></svg>';
  const PROJ_PLUS_MASK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 5v14M5 12h14'/%3E%3C/svg%3E")`;
  const PROJ_MORE_MASK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='black'%3E%3Ccircle cx='12' cy='5' r='2.35'/%3E%3Ccircle cx='12' cy='12' r='2.35'/%3E%3Ccircle cx='12' cy='19' r='2.35'/%3E%3C/svg%3E")`;
  const ACT_NEW_BTN_SEL = [
    'button[data-agy-drawer-act="new"]',
    'button[aria-label="New Conversation in Project" i]',
    'button[data-agy-original-aria-label="New Conversation in Project" i]',
    'button[aria-label="Start new conversation in project" i]',
    'button[data-agy-original-aria-label="Start new conversation in project" i]',
    'button[aria-label="New chat in project" i]',
    'button[data-agy-original-aria-label="New chat in project" i]'
  ].join(', ');
  const ACT_MORE_BTN_SEL = [
    'button[data-agy-drawer-act="more"]',
    'button[aria-label="Project options" i]',
    'button[data-agy-original-aria-label="Project options" i]',
    'button[aria-label="Pinned Actions" i]',
    'button[data-agy-original-aria-label="Pinned Actions" i]'
  ].join(', ');

  const STYLE_CSS = `
    html[${ROOT_ATTR}="1"] {
      --agy-sb-canvas: #eef1f6;
      --agy-drawer-bg: #ffffff;
      --agy-drawer-hdr-bg: #fafbfd;
      --agy-drawer-border: #dce2ec;
      --agy-drawer-div: #edf1f7;
      --agy-drawer-active-bg: #eff6ff;
      --agy-drawer-active-border: #93c5fd;
      --agy-pocket-bg: #f6f9fc;
      --agy-pocket-border: #e6ecf5;
      --agy-seg-track: #dfe4ec;
      --agy-seg-thumb: #ffffff;
      --agy-seg-text: #475569;
      --agy-seg-active-text: #0f172a;
      --agy-sec-fg: #64748b;
      --agy-proj-fg: #0f172a;
      --agy-folder-open: #2563eb;
      --agy-folder-closed: #475569;
      --agy-row-fg: #334155;
      --agy-row-meta: #94a3b8;
      --agy-row-hover: #f3f6fb;
      --agy-proj-btn-hover: rgba(15, 23, 42, 0.065);
      --agy-row-sel-bg: #eff6ff;
      --agy-row-sel-fg: #1d4ed8;
    }
    /* Dark mode: Antigravity may mark dark on <html> or on an ancestor (Windows 2.37 puts it below <html>), issue #72 */
    html:is(.dark,.theme-dark,[data-theme="dark"],[data-agy-optics-mode="dark"])[${ROOT_ATTR}="1"],
    html[${ROOT_ATTR}="1"] :is(.dark,.theme-dark,[data-theme="dark"]) {
      --agy-sb-canvas: var(--sidebar, #0c0d11);
      --agy-drawer-bg: color-mix(in srgb, var(--card, #181a20) 92%, #ffffff 8%);
      --agy-drawer-hdr-bg: color-mix(in srgb, var(--card, #181a20) 96%, #ffffff 11%);
      --agy-drawer-border: rgba(255, 255, 255, 0.10);
      --agy-drawer-div: rgba(255, 255, 255, 0.06);
      --agy-drawer-active-bg: color-mix(in srgb, var(--primary, #3b82f6) 16%, var(--agy-drawer-bg));
      --agy-drawer-active-border: color-mix(in srgb, var(--primary, #3b82f6) 50%, rgba(255, 255, 255, 0.14));
      --agy-pocket-bg: rgba(255, 255, 255, 0.035);
      --agy-pocket-border: rgba(255, 255, 255, 0.075);
      --agy-seg-track: rgba(255, 255, 255, 0.09);
      --agy-seg-thumb: rgba(255, 255, 255, 0.16);
      --agy-seg-text: #94a3b8;
      --agy-seg-active-text: #f8fafc;
      --agy-sec-fg: #94a3b8;
      --agy-proj-fg: #f1f5f9;
      --agy-folder-open: #60a5fa;
      --agy-folder-closed: #94a3b8;
      --agy-row-fg: #cbd5e1;
      --agy-row-meta: #64748b;
      --agy-row-hover: rgba(255, 255, 255, 0.05);
      --agy-proj-btn-hover: rgba(255, 255, 255, 0.095);
      --agy-row-sel-bg: rgba(59, 130, 246, 0.17);
      --agy-row-sel-fg: #60a5fa;
    }

    /* 1. Seamless full-height sidebar canvas (eliminates two-tone top/bottom background seam) */
    html[${ROOT_ATTR}="1"] :is(
      [data-testid="sidebar-split"] > div:first-child,
      aside:has([data-testid="conversation-list-sidebar"]),
      [role="navigation"][aria-label="Sidebar"],
      [role="navigation"][data-agy-original-aria-label="Sidebar"],
      [role="navigation"][aria-label="侧边栏"],
      [role="navigation"][aria-label="側邊欄"],
      [data-testid="conversation-list-sidebar"]
    ) {
      background-color: var(--agy-sb-canvas) !important;
      background-image: none !important;
    }
    html[${ROOT_ATTR}="1"] [data-testid="sidebar-split"] > div:first-child > div {
      background-color: transparent !important;
    }
    html[${ROOT_ATTR}="1"] [data-testid="new-conversation-button"] {
      background-color: var(--agy-drawer-bg) !important;
      border: 1px solid var(--agy-drawer-border) !important;
      border-radius: 10px !important;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04) !important;
      min-height: 35px !important;
      height: 35px !important;
      color: var(--agy-proj-fg) !important;
      font-weight: 500 !important;
    }

    /* 2. Section headers: bold 14.5px chapter titles (larger than 13px project names), single horizontal row */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec-row="1"] {
      display: flex !important;
      flex-direction: row !important;
      align-items: center !important;
      justify-content: space-between !important;
      flex-wrap: nowrap !important;
      gap: 6px !important;
      width: 100% !important;
      min-height: 32px !important;
      padding: 6px 12px 3px 12px !important;
      background: transparent !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec-row="1"] > [data-agy-drawer-sec="1"]:not(:only-child) {
      width: auto !important;
      flex: 0 1 auto !important;
      padding: 0 !important;
      min-height: 0 !important;
      background: transparent !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec="1"]:not([data-agy-drawer-sec-row="1"]) {
      display: inline-flex !important;
      align-items: center !important;
      gap: 4px !important;
      background: transparent !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec-row="1"] > :first-child:not([${PT_ATTR}="${PT_VAL}"]) {
      width: auto !important;
      flex: 0 1 auto !important;
      min-width: 0 !important;
      display: inline-flex !important;
      align-items: center !important;
      gap: 4px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec-title] {
      font-size: 0 !important;
      line-height: 1 !important;
      display: inline-flex !important;
      align-items: center !important;
      width: auto !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-sec-title]::before {
      content: attr(data-agy-drawer-sec-title);
      font-size: 14.5px;
      font-weight: 700;
      line-height: 20px;
      color: var(--agy-proj-fg);
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    html[${ROOT_ATTR}="1"] .agy-drawer-sec-meta {
      margin-left: auto !important;
      font-size: 11.5px !important;
      font-weight: 600 !important;
      font-variant-numeric: tabular-nums !important;
      color: var(--agy-sec-fg) !important;
      white-space: nowrap !important;
      flex-shrink: 0 !important;
    }

    /* 3. Segmented [Expand | Collapse] toggle aligned cleanly on the right */
    html[${ROOT_ATTR}="1"] .agy-sidebar-fold-seg {
      display: inline-flex !important;
      align-items: center !important;
      padding: 2px !important;
      gap: 1px !important;
      border-radius: 8px !important;
      background: var(--agy-seg-track) !important;
      margin-left: auto !important;
      margin-right: 4px !important;
      flex-shrink: 0 !important;
    }
    html[${ROOT_ATTR}="1"] .agy-sidebar-fold-seg-btn {
      appearance: none !important;
      border: 0 !important;
      margin: 0 !important;
      padding: 2px 8px !important;
      border-radius: 6px !important;
      background: transparent !important;
      color: var(--agy-seg-text) !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      line-height: 16px !important;
      cursor: pointer !important;
      white-space: nowrap !important;
      transition: background-color 130ms ease, color 130ms ease, box-shadow 130ms ease !important;
    }
    html[${ROOT_ATTR}="1"] .agy-sidebar-fold-seg-btn:hover {
      color: var(--agy-seg-active-text) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-sidebar-fold-seg-btn[data-active="1"] {
      background: var(--agy-seg-thumb) !important;
      color: var(--agy-seg-active-text) !important;
      box-shadow: 0 1px 2.5px rgba(15, 23, 42, 0.10) !important;
    }

    /* 4. Virtualizer-safe Drawer Card shells: zero-specificity fallback never overrides .absolute */
    :where([data-agy-drawer-vrow]) {
      position: relative;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] {
      box-sizing: border-box !important;
      background-color: transparent !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] > :not(.agy-btw-fold-btn) {
      position: relative;
      z-index: 1;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]::before {
      content: "";
      position: absolute;
      pointer-events: none;
      z-index: 0;
      box-sizing: border-box;
    }

    /* Strip native bg-sidebar / sticky backgrounds inside project header wrappers so white card shines through */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(
      [data-testid="project-header-container"],
      .group\\/header,
      [data-testid="project-header"],
      div
    ):not([${PT_ATTR}]) {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      border-color: transparent !important;
    }

    /* Open Drawer: Head + Mid + Tail */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="head"] {
      padding-top: 5px !important;
      padding-bottom: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="head"]::before {
      inset: 5px 9px -0.5px 9px;
      background: var(--agy-drawer-hdr-bg);
      border: 1px solid var(--agy-drawer-border);
      border-bottom: 1px solid var(--agy-drawer-div);
      border-radius: 12px 12px 0 0;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="mid"] {
      padding-top: 0 !important;
      padding-bottom: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="mid"]::before {
      inset: -0.5px 9px -0.5px 9px;
      background: var(--agy-drawer-bg);
      border-left: 1px solid var(--agy-drawer-border);
      border-right: 1px solid var(--agy-drawer-border);
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="tail"] {
      padding-top: 0 !important;
      padding-bottom: 7px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="tail"]::before {
      inset: -0.5px 9px 7px 9px;
      background: var(--agy-drawer-bg);
      border: 1px solid var(--agy-drawer-border);
      border-top: 0;
      border-radius: 0 0 12px 12px;
      box-shadow: 0 2px 5px rgba(15, 23, 42, 0.03);
    }

    /* Closed Project Drawer Pill: airy 36px height + crisp 7px gap between cards */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="closed"] {
      padding-top: 3.5px !important;
      padding-bottom: 3.5px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="closed"]::before {
      inset: 3.5px 9px 3.5px 9px;
      background: var(--agy-drawer-bg);
      border: 1px solid var(--agy-drawer-border);
      border-radius: 11px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="closed"][data-agy-drawer-active-proj="1"]::before {
      background: var(--agy-drawer-active-bg);
      border-color: var(--agy-drawer-active-border);
      box-shadow: 0 1px 4px rgba(37, 99, 235, 0.08);
    }

    /* Pinned Loose Conversations Box */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-single"] {
      padding-top: 3px !important;
      padding-bottom: 8px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-single"]::before {
      inset: 3px 9px 8px 9px;
      background: var(--agy-drawer-bg);
      border: 1px solid var(--agy-drawer-border);
      border-radius: 12px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-head"] {
      padding-top: 3px !important;
      padding-bottom: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-head"]::before {
      inset: 3px 9px -0.5px 9px;
      background: var(--agy-drawer-bg);
      border: 1px solid var(--agy-drawer-border);
      border-bottom: 0;
      border-radius: 12px 12px 0 0;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-mid"] {
      padding-top: 0 !important;
      padding-bottom: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-mid"]::before {
      inset: -0.5px 9px -0.5px 9px;
      background: var(--agy-drawer-bg);
      border-left: 1px solid var(--agy-drawer-border);
      border-right: 1px solid var(--agy-drawer-border);
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-tail"] {
      padding-top: 0 !important;
      padding-bottom: 8px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="pin-tail"]::before {
      inset: -0.5px 9px 8px 9px;
      background: var(--agy-drawer-bg);
      border: 1px solid var(--agy-drawer-border);
      border-top: 0;
      border-radius: 0 0 12px 12px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
    }

    /* 5. Project Header typography, accent folder icon, chevron, and unified [+ | ⋮] action buttons */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-proj-outer="1"] {
      width: 100% !important;
      padding-inline: 0 !important;
      margin-inline: 0 !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-proj-wrap="1"] {
      position: relative !important;
      width: 100% !important;
      margin-inline: 0 !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-proj-wrap="1"]:not([data-testid="project-header"]) {
      padding-inline: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-inline-row="1"] {
      display: flex !important;
      flex-direction: row !important;
      align-items: center !important;
      width: 100% !important;
      padding-right: 16px !important;
      gap: 4px !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-hdr-grow="1"] {
      flex: 1 1 0% !important;
      min-width: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] [data-testid="project-header"] {
      width: 100% !important;
      min-height: 35px !important;
      height: 35px !important;
      font-size: 13px !important;
      font-weight: 600 !important;
      color: var(--agy-proj-fg) !important;
      padding-left: 18px !important;
      padding-right: 74px !important;
      display: flex !important;
      align-items: center !important;
      gap: 5px !important;
      text-align: left !important;
      white-space: nowrap !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-inline-row="1"] [data-testid="project-header"] {
      padding-right: 8px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] [data-testid="project-header"] .truncate {
      min-width: 0 !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
      text-align: left !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="closed"] [data-testid="project-header"] {
      min-height: 36px !important;
      height: 36px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-action-bar="1"] {
      position: absolute !important;
      right: 16px !important;
      left: auto !important;
      top: 50% !important;
      bottom: auto !important;
      transform: translateY(-50%) !important;
      display: inline-flex !important;
      flex-direction: row !important;
      align-items: center !important;
      gap: 4px !important;
      margin: 0 !important;
      padding: 0 !important;
      z-index: 3 !important;
      opacity: 1 !important;
      visibility: visible !important;
      pointer-events: auto !important;
    }
    html[${ROOT_ATTR}="1"] :is([data-agy-drawer-act-slot], [data-agy-drawer-act-mid]) {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      position: relative !important;
      inset: auto !important;
      transform: none !important;
      margin: 0 !important;
      padding: 0 !important;
      background: transparent !important;
      box-shadow: none !important;
      opacity: 1 !important;
      visibility: visible !important;
      pointer-events: auto !important;
      flex-shrink: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-act-slot="extra"] {
      order: 5 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-act-slot="new"],
    html[${ROOT_ATTR}="1"] [data-agy-drawer-action-bar="1"] > :is(${ACT_NEW_BTN_SEL}),
    html[${ROOT_ATTR}="1"] [data-agy-drawer-action-bar="1"] > :not(button):has(${ACT_NEW_BTN_SEL}):not(:has(${ACT_MORE_BTN_SEL})) {
      order: 10 !important;
      display: inline-flex !important;
      opacity: 1 !important;
      visibility: visible !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-act-slot="more"],
    html[${ROOT_ATTR}="1"] [data-agy-drawer-action-bar="1"] > :is(${ACT_MORE_BTN_SEL}),
    html[${ROOT_ATTR}="1"] [data-agy-drawer-action-bar="1"] > :not(button):has(${ACT_MORE_BTN_SEL}):not(:has(${ACT_NEW_BTN_SEL})) {
      order: 20 !important;
      display: inline-flex !important;
      opacity: 1 !important;
      visibility: visible !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) button:not([data-testid="project-header"]):not([${PT_ATTR}]) {
      width: 24px !important;
      height: 24px !important;
      min-width: 24px !important;
      min-height: 24px !important;
      padding: 0 !important;
      margin: 0 !important;
      border: 0 !important;
      border-radius: 6px !important;
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      color: var(--agy-proj-fg) !important;
      font-weight: 700 !important;
      opacity: 1 !important;
      visibility: visible !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      flex-shrink: 0 !important;
      position: relative !important;
      inset: auto !important;
      transform: none !important;
      cursor: pointer !important;
      transition: background-color 120ms ease, color 120ms ease !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) button:not([data-testid="project-header"]):not([${PT_ATTR}]):is(:hover, :focus-visible, [aria-expanded="true"], [data-state="open"]) {
      background-color: var(--agy-proj-btn-hover) !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) button:not([data-testid="project-header"]):not([${PT_ATTR}]) svg {
      color: var(--agy-proj-fg) !important;
      stroke-width: 2.2 !important;
      opacity: 1 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(${ACT_NEW_BTN_SEL}, ${ACT_MORE_BTN_SEL}) {
      font-size: 0 !important;
      line-height: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(${ACT_NEW_BTN_SEL}, ${ACT_MORE_BTN_SEL}) > * {
      display: none !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(${ACT_NEW_BTN_SEL}, ${ACT_MORE_BTN_SEL})::after {
      content: "";
      display: block;
      width: 14px;
      height: 14px;
      background-color: currentColor;
      -webkit-mask-repeat: no-repeat;
      -webkit-mask-position: center;
      -webkit-mask-size: 14px 14px;
      mask-repeat: no-repeat;
      mask-position: center;
      mask-size: 14px 14px;
      pointer-events: none;
      flex-shrink: 0;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(${ACT_NEW_BTN_SEL})::after {
      -webkit-mask-image: ${PROJ_PLUS_MASK};
      mask-image: ${PROJ_PLUS_MASK};
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-vrow="closed"]) :is(${ACT_MORE_BTN_SEL})::after {
      -webkit-mask-image: ${PROJ_MORE_MASK};
      mask-image: ${PROJ_MORE_MASK};
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="head"], [data-agy-drawer-active-proj="1"]) [data-testid="project-header-icon"] svg:not([data-agy-ssh-cloud-icon] svg) {
      color: var(--agy-folder-open) !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="closed"]:not([data-agy-drawer-active-proj="1"]) [data-testid="project-header-icon"] svg:not([data-agy-ssh-cloud-icon] svg) {
      color: var(--agy-folder-closed) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-drawer-proj-chev {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 15px !important;
      height: 15px !important;
      margin-right: 2px !important;
      border-radius: 4px !important;
      color: var(--agy-sec-fg) !important;
      flex-shrink: 0 !important;
      cursor: pointer !important;
      transition: transform 150ms cubic-bezier(.22, 1, .36, 1), color 130ms ease !important;
    }
    html[${ROOT_ATTR}="1"] .agy-drawer-proj-chev:hover {
      color: var(--agy-proj-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-drawer-proj-chev[data-collapsed="1"] svg {
      transform: rotate(-90deg);
    }

    /* 6. Conversation Rows inside Project Drawers & Pinned Box */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="mid"], [data-agy-drawer-vrow="tail"], [data-agy-drawer-vrow^="pin-"]) [data-sidebar-row-id] {
      padding-left: 0 !important;
      padding-right: 0 !important;
      background: transparent !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow^="pin-"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      margin-left: 15px !important;
      margin-right: 15px !important;
      margin-top: 1px !important;
      margin-bottom: 1px !important;
      width: calc(100% - 30px) !important;
      min-height: 29px !important;
      padding: 4px 10px 4px 12px !important;
      border-radius: 7px !important;
      border: 0 !important;
      background: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      color: var(--agy-row-fg) !important;
      font-size: 12.8px !important;
      font-weight: 450 !important;
      box-sizing: border-box !important;
      align-items: center !important;
    }
    /* Project conversations indent rightward under the project folder so rows with & without > align on one vertical axis */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="mid"], [data-agy-drawer-vrow="tail"]) :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      margin-left: 15px !important;
      margin-right: 15px !important;
      margin-top: 1px !important;
      margin-bottom: 1px !important;
      width: calc(100% - 30px) !important;
      min-height: 29px !important;
      padding: 4px 10px 4px 28px !important;
      border-radius: 7px !important;
      border: 0 !important;
      background: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      color: var(--agy-row-fg) !important;
      font-size: 12.8px !important;
      font-weight: 450 !important;
      box-sizing: border-box !important;
      align-items: center !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow]:is([data-agy-drawer-vrow="mid"], [data-agy-drawer-vrow="tail"], [data-agy-drawer-vrow^="pin-"]) :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):hover:not([data-selected="true"]):not([aria-current="page"]) {
      background-color: var(--agy-row-hover) !important;
      color: var(--agy-proj-fg) !important;
    }

    /* Luminous soft-blue selected pill (replaces muddy grey bar) */
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):is([data-selected="true"], [aria-current="page"]) {
      background-color: var(--agy-row-sel-bg) !important;
      background-image: none !important;
      box-shadow: none !important;
      color: var(--agy-row-sel-fg) !important;
      font-weight: 600 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):is([data-selected="true"], [aria-current="page"]) :is(span, div, a) {
      color: var(--agy-row-sel-fg) !important;
      font-weight: 600 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):is([data-selected="true"], [aria-current="page"])::before,
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):is([data-selected="true"], [aria-current="page"])::after {
      display: none !important;
      content: none !important;
    }

    /* Single-line Pinned Box items: hide 2nd-line project subtitle and show crisp pushpin icon */
    html[${ROOT_ATTR}="1"] [data-agy-pin-subline="1"],
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow^="pin-"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) [data-project-glyph],
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow^="pin-"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) :is(span, div):not([data-testid="conversation-row-sidebar"]):not(.agy-sidebar-row):has(> svg[data-project-glyph]) {
      display: none !important;
    }
    html[${ROOT_ATTR}="1"] .agy-drawer-pin-glyph {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      margin-right: 6px !important;
      flex-shrink: 0 !important;
      transform: rotate(-18deg);
    }

    /* 7. Parent + /btw Child Thread Pocket & Folded Parent Padding (zero chevron-on-letter overlap!) */
    html[${ROOT_ATTR}="1"] .absolute[data-sidebar-row-id][data-agy-btw-parent="1"] {
      position: absolute !important;
    }
    html[${ROOT_ATTR}="1"] [data-sidebar-row-id][data-agy-btw-parent="1"] .agy-btw-fold-btn {
      position: absolute !important;
      left: 23px !important;
      top: 50% !important;
      transform: translateY(-50%) !important;
      width: 16px !important;
      height: 16px !important;
      padding: 0 !important;
      line-height: 1 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      z-index: 6 !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="tail"] [data-sidebar-row-id][data-agy-btw-parent="1"] .agy-btw-fold-btn,
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow="tail"][data-sidebar-row-id][data-agy-btw-parent="1"] .agy-btw-fold-btn {
      top: calc(50% - 3.5px) !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow] [data-sidebar-row-id][data-agy-btw-parent="1"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row),
    html[${ROOT_ATTR}="1"] [data-agy-drawer-vrow][data-sidebar-row-id][data-agy-btw-parent="1"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      padding-left: 28px !important;
    }

    html[${ROOT_ATTR}="1"] [data-sidebar-row-id][data-agy-btw-parent="1"][data-agy-pocket="head"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      margin-left: 15px !important;
      margin-right: 15px !important;
      margin-top: 2px !important;
      margin-bottom: 0 !important;
      width: calc(100% - 30px) !important;
      background-color: var(--agy-pocket-bg) !important;
      border: 1px solid var(--agy-pocket-border) !important;
      border-bottom: 0 !important;
      border-radius: 8px 8px 0 0 !important;
      padding-left: 27px !important;
    }
    html[${ROOT_ATTR}="1"] [data-sidebar-row-id][data-agy-btw-parent="1"][data-agy-pocket="head"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row):is([data-selected="true"], [aria-current="page"]) {
      background-color: var(--agy-row-sel-bg) !important;
      border-color: var(--agy-drawer-active-border) !important;
    }
    html[${ROOT_ATTR}="1"] [data-sidebar-row-id][data-agy-btw-child="1"][data-agy-pocket="mid"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      margin-left: 15px !important;
      margin-right: 15px !important;
      margin-top: 0 !important;
      margin-bottom: 0 !important;
      width: calc(100% - 30px) !important;
      padding-left: 40px !important;
      font-size: 12px !important;
      color: var(--agy-sec-fg) !important;
      background-color: var(--agy-pocket-bg) !important;
      border-left: 1px solid var(--agy-pocket-border) !important;
      border-right: 1px solid var(--agy-pocket-border) !important;
      border-radius: 0 !important;
    }
    html[${ROOT_ATTR}="1"] [data-sidebar-row-id][data-agy-btw-child="1"][data-agy-pocket="tail"] :is([data-testid="conversation-row-sidebar"], .agy-sidebar-row) {
      margin-left: 15px !important;
      margin-right: 15px !important;
      margin-top: 0 !important;
      margin-bottom: 2px !important;
      width: calc(100% - 30px) !important;
      padding-left: 40px !important;
      font-size: 12px !important;
      color: var(--agy-sec-fg) !important;
      background-color: var(--agy-pocket-bg) !important;
      border: 1px solid var(--agy-pocket-border) !important;
      border-top: 0 !important;
      border-radius: 0 0 8px 8px !important;
    }
    html[${ROOT_ATTR}="1"] [data-agy-btw-child="1"] :is([data-testid="conversation-title"], a[href^="/c/"] .truncate, [data-testid="conversation-row-sidebar"] .truncate)::before {
      content: "↳ ";
      color: var(--agy-row-meta);
      font-weight: 500;
    }

    /* 8. Priority (优先事项) Panel unified into the exact same Drawer Card design */
    html[${ROOT_ATTR}="1"] .agy-priority-panel {
      padding: 4px 0 2px 0 !important;
      margin: 2px 0 2px 0 !important;
      border-bottom: 0 !important;
      background: transparent !important;
      gap: 4px !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-head {
      padding: 4px 12px 2px 12px !important;
      min-height: 30px !important;
      font-size: 14.5px !important;
      font-weight: 700 !important;
      color: var(--agy-proj-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-opt-btn {
      color: var(--agy-sec-fg) !important;
      border-radius: 7px !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-opt-btn:hover,
    html[${ROOT_ATTR}="1"] .agy-priority-opt-btn:focus-visible,
    html[${ROOT_ATTR}="1"] .agy-priority-opt-btn[data-open="true"] {
      background: var(--agy-seg-track) !important;
      color: var(--agy-proj-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-list,
    html[${ROOT_ATTR}="1"] [data-testid="agy-sidebar-focus-empty"] {
      margin: 0 9px 4px 9px !important;
      padding: 5px !important;
      background-color: var(--agy-drawer-bg) !important;
      border: 1px solid var(--agy-drawer-border) !important;
      border-radius: 12px !important;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03) !important;
      box-sizing: border-box !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-list {
      display: block !important;
      --agy-priority-row-height: 73px;
      max-block-size: calc(var(--agy-priority-visible-rows, 5) * var(--agy-priority-row-height) + 12px) !important;
    }
    html[${ROOT_ATTR}="1"] [data-testid="agy-sidebar-focus-empty"] {
      padding: 12px 14px !important;
      color: var(--agy-sec-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item {
      height: auto !important;
      min-height: 0 !important;
      flex: 0 0 auto !important;
      padding: 8px 10px !important;
      border-radius: 8px !important;
      gap: 3px !important;
      background: transparent !important;
      transition: background-color 120ms ease, color 120ms ease !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item + .agy-priority-item {
      margin-top: 2px !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item:hover:not([data-current="true"]),
    html[${ROOT_ATTR}="1"] .agy-priority-item:focus-visible:not([data-current="true"]) {
      background-color: var(--agy-row-hover) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item[data-current="true"] {
      background-color: var(--agy-row-sel-bg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-title {
      flex: 1 1 0% !important;
      min-width: 0 !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
      font-size: 12.8px !important;
      font-weight: 500 !important;
      color: var(--agy-proj-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item[data-current="true"] .agy-priority-title {
      color: var(--agy-row-sel-fg) !important;
      font-weight: 600 !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-proj {
      padding: 1px 6px !important;
      border-radius: 5px !important;
      background-color: var(--agy-pocket-bg) !important;
      border: 1px solid var(--agy-pocket-border) !important;
      font-size: 10.5px !important;
      font-weight: 500 !important;
      line-height: 15px !important;
      color: var(--agy-sec-fg) !important;
      max-width: 96px !important;
      flex-shrink: 0 !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item[data-current="true"] .agy-priority-proj {
      background-color: color-mix(in srgb, var(--agy-row-sel-fg) 10%, transparent) !important;
      border-color: color-mix(in srgb, var(--agy-row-sel-fg) 22%, transparent) !important;
      color: var(--agy-row-sel-fg) !important;
      font-weight: 600 !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-preview {
      font-size: 11.5px !important;
      line-height: 16px !important;
      max-height: 32px !important;
      color: var(--agy-sec-fg) !important;
      display: -webkit-box !important;
      -webkit-box-orient: vertical !important;
      -webkit-line-clamp: 2 !important;
      line-clamp: 2 !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      word-break: break-word !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-item[data-current="true"] .agy-priority-spinner {
      color: var(--agy-row-sel-fg) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-menu {
      right: 10px !important;
      border-radius: 12px !important;
      border: 1px solid var(--agy-drawer-border) !important;
      background: var(--agy-drawer-bg) !important;
      box-shadow: 0 12px 28px rgba(15, 23, 42, 0.12) !important;
    }
    html[${ROOT_ATTR}="1"] .agy-priority-pill[aria-pressed="true"] {
      background: var(--agy-row-sel-bg) !important;
      border-color: var(--agy-drawer-active-border) !important;
      color: var(--agy-row-sel-fg) !important;
      font-weight: 600 !important;
    }
  `;

  globalThis.__agyCreateSidebarDrawers = function createSidebarDrawers(env = {}) {
    const doc = env.doc || (typeof document !== 'undefined' ? document : null);
    const win = env.win || (typeof window !== 'undefined' ? window : null);
    const storage = env.storage || (() => {
      try { return globalThis.localStorage || null; } catch { return null; }
    })();

    let enabled = false;
    let disposed = false;
    let styleEl = null;
    let observer = null;
    let unsubStore = null;
    let rafId = 0;
    let hydrated = false;
    let collapsedSet = new Set();
    let expandedSet = new Set();
    let expandAllFlag = false;

    function resolveLang() {
      const lang = env.options?.()?.language || 'zh-CN';
      return Object.prototype.hasOwnProperty.call(I18N, lang) ? lang : 'zh-CN';
    }

    function dict() {
      return I18N[resolveLang()];
    }

    function loadPersisted() {
      if (hydrated) return;
      hydrated = true;
      try {
        const raw = storage?.getItem?.(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.collapsedProjectIds)) {
            collapsedSet = new Set(parsed.collapsedProjectIds.filter(x => typeof x === 'string' && x.trim()));
          }
          if (Array.isArray(parsed.expandedProjectIds)) {
            expandedSet = new Set(parsed.expandedProjectIds.filter(x => typeof x === 'string' && x.trim()));
          }
          expandAllFlag = Boolean(parsed.expandAll);
        }
      } catch {}
    }

    function savePersisted() {
      try {
        storage?.setItem?.(STORAGE_KEY, JSON.stringify({
          collapsedProjectIds: [...collapsedSet],
          expandedProjectIds: [...expandedSet],
          expandAll: expandAllFlag
        }));
      } catch {}
    }

    function pushFoldStateToAdapter() {
      env.adapter?.setSidebarDrawers?.(enabled);
      if (enabled) {
        env.adapter?.setSidebarFoldState?.({
          collapsedProjectIds: [...collapsedSet],
          expandedProjectIds: [...expandedSet],
          expandAll: expandAllFlag
        });
      }
    }

    function collectAllKnownProjectIds() {
      const ids = new Set();
      const snap = env.adapter?.sidebarDrawerSnapshot?.();
      if (Array.isArray(snap?.projectIds)) {
        for (const id of snap.projectIds) if (id && id !== 'standalone') ids.add(id);
      }
      const list = env.adapter?.sidebarProjects?.();
      if (Array.isArray(list)) {
        for (const p of list) {
          const pid = p?.projectId || p?.id;
          if (pid && pid !== 'standalone' && !String(pid).startsWith('name:')) ids.add(pid);
        }
      }
      if (doc) {
        for (const hdr of doc.querySelectorAll?.('[data-testid="project-header"]') || []) {
          const pid = resolveProjectIdFromHeader(hdr);
          if (pid) ids.add(pid);
        }
      }
      return [...ids];
    }

    function syncAllBtwThreads(folded) {
      const ct = typeof env.chatTree === 'function' ? env.chatTree() : env.chatTree;
      if (!ct || typeof ct.toggleParentFolded !== 'function') return;
      const snap = env.adapter?.btwTreeSnapshot?.();
      const parentIds = Object.keys(snap?.childrenByParent || {});
      for (const pid of parentIds) {
        void ct.toggleParentFolded(pid, folded);
      }
    }

    function expandAllProjects() {
      const ids = collectAllKnownProjectIds();
      collapsedSet.clear();
      expandedSet = new Set(ids);
      expandAllFlag = true;
      savePersisted();
      pushFoldStateToAdapter();
      syncAllBtwThreads(false);
      scheduleDecorate();
    }

    function collapseAllProjects() {
      const ids = collectAllKnownProjectIds();
      expandedSet.clear();
      collapsedSet = new Set(ids);
      expandAllFlag = false;
      savePersisted();
      pushFoldStateToAdapter();
      syncAllBtwThreads(true);
      scheduleDecorate();
    }

    function toggleSingleProject(projectId, currentlyClosed) {
      const pid = typeof projectId === 'string' ? projectId.trim() : '';
      if (!pid) return;
      const isClosedNow = typeof currentlyClosed === 'boolean'
        ? currentlyClosed
        : collapsedSet.has(pid);
      if (isClosedNow) {
        collapsedSet.delete(pid);
        expandedSet.add(pid);
      } else {
        expandedSet.delete(pid);
        collapsedSet.add(pid);
        expandAllFlag = false;
      }
      savePersisted();
      pushFoldStateToAdapter();
      scheduleDecorate();
    }

    function parseTranslateY(el) {
      const tf = el?.style?.transform || el?.getAttribute?.('style') || '';
      const m = String(tf).match(/translate(?:3d)?\(\s*[^,)]*,\s*(-?\d+(?:\.\d+)?)px/i)
        || String(tf).match(/translateY\(\s*(-?\d+(?:\.\d+)?)px/i);
      return m ? Number(m[1]) : null;
    }

    function resolveProjectIdFromHeader(hdr) {
      if (!hdr) return '';
      const viaAdapter = env.adapter?.projectIdFromElement?.(hdr);
      if (viaAdapter) return viaAdapter;
      const dropWrap = hdr.closest?.('[data-sidebar-section-drop-id]');
      if (dropWrap) {
        const dropId = dropWrap.getAttribute?.('data-sidebar-section-drop-id') || '';
        if (dropId) return dropId;
      }
      const attrId = hdr.getAttribute?.('data-project-id') || '';
      if (attrId) return attrId;
      const rawLabel = (hdr.getAttribute?.('data-project-label') || hdr.textContent || '').trim();
      if (rawLabel) {
        const match = (env.adapter?.sidebarProjects?.() || []).find(p => p?.label === rawLabel);
        if (match?.projectId || match?.id) return match.projectId || match.id;
      }
      return '';
    }

    function classifySectionHeader(secEl) {
      if (!secEl) return '';
      if (secEl.matches?.('[data-testid="pinned-section-header"]')) return 'pinned';
      const dataTitle = String(secEl.getAttribute?.('data-title') || '').trim().toLowerCase();
      if (PINNED_LABELS.has(dataTitle)) return 'pinned';
      if (PROJECTS_LABELS.has(dataTitle)) return 'projects';
      const titleNode = secEl.querySelector?.('[data-agy-orig-sec-text], h2, [data-testid="section-header-title"]') || secEl.firstElementChild || secEl;
      const origTitle = titleNode.getAttribute?.('data-agy-orig-sec-text')
        ?? String(titleNode.textContent || '').trim();
      const lower = origTitle.toLowerCase();
      if (PINNED_LABELS.has(lower)) return 'pinned';
      if (PROJECTS_LABELS.has(lower)) return 'projects';
      if (secEl.querySelector?.('button[aria-label*="Project" i], button[aria-label*="项目"], button[aria-label*="專案"]')) {
        return 'projects';
      }
      return '';
    }

    function resolveSectionRowHost(secEl, vRow) {
      if (!secEl) return secEl;
      const parent = secEl.parentElement;
      if (parent && parent !== vRow && parent.children?.length > 1) {
        return parent;
      }
      if (parent && parent === vRow && vRow.children?.length > 1) {
        return vRow;
      }
      return secEl;
    }

    function findSectionLabelElement(secEl) {
      let labelEl = secEl.querySelector?.('[data-agy-drawer-sec-title]')
        || secEl.querySelector?.('h2, [data-testid="section-header-title"]');
      if (!labelEl) {
        // Prefer leaf text spans so we never hide a sibling chevron <svg> inside a collapsible <button>
        const spans = [...(secEl.querySelectorAll?.('span') || [])].filter(el => {
          if (el.closest?.(`[${PT_ATTR}="${PT_VAL}"]`)) return false;
          if (el.querySelector?.('svg')) return false;
          return Boolean(String(el.textContent || '').trim());
        });
        if (spans.length) return spans[0];
        const buttons = [...(secEl.querySelectorAll?.('button') || [])].filter(el => {
          if (el.closest?.(`[${PT_ATTR}="${PT_VAL}"]`)) return false;
          if (el.querySelector?.('svg') && !String(el.textContent || '').trim()) return false;
          return Boolean(String(el.textContent || '').trim());
        });
        labelEl = buttons[0] || null;
      }
      return labelEl;
    }

    function applySectionHeaderTitle(secEl, rowHost, localizedText) {
      secEl.setAttribute('data-agy-drawer-sec', '1');
      if (rowHost) rowHost.setAttribute('data-agy-drawer-sec-row', '1');
      const labelEl = findSectionLabelElement(secEl);
      if (labelEl) {
        if (!labelEl.hasAttribute?.('data-agy-orig-sec-text')) {
          labelEl.setAttribute?.('data-agy-orig-sec-text', String(labelEl.textContent || '').trim());
        }
        if (labelEl.getAttribute?.('data-agy-drawer-sec-title') !== localizedText) {
          labelEl.setAttribute?.('data-agy-drawer-sec-title', localizedText);
        }
        return labelEl;
      }
      let gen = secEl.querySelector?.('[data-agy-drawer-gen-title="1"]');
      if (!gen) {
        gen = doc.createElement('span');
        gen.setAttribute(PT_ATTR, PT_VAL);
        gen.setAttribute('data-agy-drawer-gen-title', '1');
        gen.style.fontSize = '14.5px';
        gen.style.fontWeight = '700';
        secEl.insertBefore(gen, secEl.firstChild || null);
      }
      if (gen.textContent !== localizedText) gen.textContent = localizedText;
      return gen;
    }

    function ensureProjectsSegmentedToggle(rowHost, secEl, d, { allExpanded, allCollapsed, labelEl }) {
      const host = rowHost || secEl;
      const labelRoot = labelEl?.closest?.('button') || labelEl;
      const rightActionBtns = [...(host.querySelectorAll?.('button') || [])].filter(b =>
        b !== labelRoot
        && !labelRoot?.contains?.(b)
        && b !== secEl
        && !secEl?.contains?.(b)
        && !b.closest?.(`[${PT_ATTR}="${PT_VAL}"]`)
      );
      const fallbackInnerBtns = rightActionBtns.length
        ? rightActionBtns
        : [...(host.querySelectorAll?.('button') || [])].filter(b =>
          b !== labelRoot
          && !labelRoot?.contains?.(b)
          && !b.closest?.(`[${PT_ATTR}="${PT_VAL}"]`)
        );
      const firstRightBtn = fallbackInnerBtns[0] || null;

      let seg = host.querySelector?.('[data-testid="agy-sidebar-fold-toggle"]');
      if (!seg) {
        seg = doc.createElement('div');
        seg.className = 'agy-sidebar-fold-seg';
        seg.setAttribute(PT_ATTR, PT_VAL);
        seg.setAttribute('data-testid', 'agy-sidebar-fold-toggle');
        seg.setAttribute('role', 'group');

        const btnExpand = doc.createElement('button');
        btnExpand.type = 'button';
        btnExpand.className = 'agy-sidebar-fold-seg-btn';
        btnExpand.setAttribute('data-testid', 'agy-sidebar-expand-all');
        btnExpand.addEventListener('pointerdown', e => e?.stopPropagation?.());
        btnExpand.addEventListener('click', e => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          expandAllProjects();
        });

        const btnCollapse = doc.createElement('button');
        btnCollapse.type = 'button';
        btnCollapse.className = 'agy-sidebar-fold-seg-btn';
        btnCollapse.setAttribute('data-testid', 'agy-sidebar-collapse-all');
        btnCollapse.addEventListener('pointerdown', e => e?.stopPropagation?.());
        btnCollapse.addEventListener('click', e => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          collapseAllProjects();
        });

        seg.appendChild(btnExpand);
        seg.appendChild(btnCollapse);
      }

      if (firstRightBtn) {
        const rightParent = firstRightBtn.parentElement;
        if (rightParent && rightParent !== host && rightParent !== secEl) {
          rightParent.style.marginLeft = 'auto';
          rightParent.style.display = 'inline-flex';
          rightParent.style.alignItems = 'center';
          if (seg.parentElement !== rightParent || seg.nextSibling !== firstRightBtn) {
            rightParent.insertBefore(seg, firstRightBtn);
          }
        } else if (seg.parentElement !== host || seg.nextSibling !== firstRightBtn) {
          host.insertBefore(seg, firstRightBtn);
        }
      } else if (seg.parentElement !== host) {
        host.appendChild(seg);
      }

      const [btnExpand, btnCollapse] = seg.children;
      if (btnExpand) {
        if (btnExpand.textContent !== d.expand) btnExpand.textContent = d.expand;
        btnExpand.setAttribute('data-active', allExpanded ? '1' : '0');
        btnExpand.setAttribute('aria-pressed', allExpanded ? 'true' : 'false');
        btnExpand.setAttribute('aria-label', d.expandTip);
        btnExpand.title = d.expandTip;
      }
      if (btnCollapse) {
        if (btnCollapse.textContent !== d.collapse) btnCollapse.textContent = d.collapse;
        btnCollapse.setAttribute('data-active', allCollapsed ? '1' : '0');
        btnCollapse.setAttribute('aria-pressed', allCollapsed ? 'true' : 'false');
        btnCollapse.setAttribute('aria-label', d.collapseTip);
        btnCollapse.title = d.collapseTip;
      }
    }

    function ensurePinnedCountMeta(rowHost, d, count) {
      let badge = rowHost.querySelector?.('[data-testid="agy-pinned-drawer-count"]');
      if (count <= 0) {
        badge?.remove?.();
        return;
      }
      if (!badge) {
        badge = doc.createElement('span');
        badge.className = 'agy-drawer-sec-meta';
        badge.setAttribute(PT_ATTR, PT_VAL);
        badge.setAttribute('data-testid', 'agy-pinned-drawer-count');
        rowHost.appendChild(badge);
      }
      const label = d.pinnedCount(count);
      if (badge.textContent !== label) badge.textContent = label;
    }

    function decoratePinnedItemRow(rowWrap) {
      if (!rowWrap) return;
      const glyph = rowWrap.querySelector?.('[data-project-glyph]');
      const subParent = glyph?.parentElement;
      if (subParent && subParent !== rowWrap && !subParent.matches?.('[data-testid="conversation-row-sidebar"], .agy-sidebar-row')) {
        subParent.setAttribute('data-agy-pin-subline', '1');
      }
      const rowEl = rowWrap.querySelector?.('[data-testid="conversation-row-sidebar"], .agy-sidebar-row') || rowWrap;
      const titleEl = rowEl.querySelector?.('[data-testid="conversation-title"], .truncate');
      if (titleEl && titleEl.parentElement && !rowEl.querySelector?.('[data-agy-pin-icon="1"]')) {
        const pinSpan = doc.createElement('span');
        pinSpan.className = 'agy-drawer-pin-glyph';
        pinSpan.setAttribute(PT_ATTR, PT_VAL);
        pinSpan.setAttribute('data-agy-pin-icon', '1');
        if ('innerHTML' in pinSpan) pinSpan.innerHTML = PIN_SVG_HTML;
        else pinSpan.textContent = '📌';
        titleEl.parentElement.insertBefore(pinSpan, titleEl);
      }
    }

    function makeChevronSvg() {
      if (typeof doc.createElementNS === 'function') {
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '12');
        svg.setAttribute('height', '12');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'm6 9 6 6 6-6');
        svg.appendChild(path);
        return svg;
      }
      const fallback = doc.createElement('span');
      fallback.textContent = '▾';
      return fallback;
    }

    function decorateProjectHeader(hdr, vRow, pid, isClosed, count, d) {
      if (!hdr) return;
      hdr.setAttribute('data-agy-drawer-pid', pid);
      hdr.setAttribute('data-agy-drawer-closed', isClosed ? '1' : '0');

      let chev = hdr.querySelector?.('[data-testid="agy-project-drawer-chevron"]');
      if (!chev) {
        chev = doc.createElement('span');
        chev.className = 'agy-drawer-proj-chev';
        chev.setAttribute(PT_ATTR, PT_VAL);
        chev.setAttribute('data-testid', 'agy-project-drawer-chevron');
        chev.setAttribute('role', 'button');
        chev.setAttribute('tabindex', '0');
        chev.appendChild(makeChevronSvg());
        chev.addEventListener('pointerdown', e => e?.stopPropagation?.());
        chev.addEventListener('click', e => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          const curPid = hdr.getAttribute?.('data-agy-drawer-pid') || resolveProjectIdFromHeader(hdr);
          const closedNow = hdr.getAttribute?.('data-agy-drawer-closed') === '1';
          toggleSingleProject(curPid, closedNow);
        });
        chev.addEventListener('keydown', e => {
          if (e?.key === 'Enter' || e?.key === ' ') {
            e.preventDefault?.();
            e.stopPropagation?.();
            const curPid = hdr.getAttribute?.('data-agy-drawer-pid') || resolveProjectIdFromHeader(hdr);
            const closedNow = hdr.getAttribute?.('data-agy-drawer-closed') === '1';
            toggleSingleProject(curPid, closedNow);
          }
        });
        hdr.insertBefore(chev, hdr.firstChild || null);
      }
      const tip = isClosed ? d.expandProjTip : d.collapseProjTip;
      chev.setAttribute('data-collapsed', isClosed ? '1' : '0');
      chev.setAttribute('aria-expanded', isClosed ? 'false' : 'true');
      chev.setAttribute('aria-label', tip);
      chev.title = tip;

      if (!hdr.hasAttribute?.('data-agy-drawer-hdr-bound')) {
        hdr.setAttribute('data-agy-drawer-hdr-bound', '1');
        hdr.addEventListener('click', e => {
          if (!enabled) return;
          const hitBtn = e?.target?.closest?.('button');
          if (hitBtn && hitBtn !== hdr) return;
          if (e?.target?.closest?.(`[${PT_ATTR}="${PT_VAL}"], [aria-haspopup], [data-testid="project-header-actions"], [data-agy-drawer-action-bar], [data-agy-drawer-act]`)) return;
          const curPid = hdr.getAttribute?.('data-agy-drawer-pid') || resolveProjectIdFromHeader(hdr);
          const closedNow = hdr.getAttribute?.('data-agy-drawer-closed') === '1';
          if (curPid && closedNow) {
            e?.preventDefault?.();
            e?.stopPropagation?.();
            toggleSingleProject(curPid, true);
          }
        });
      }

      hdr.querySelector?.('[data-testid="agy-project-drawer-count"]')?.remove?.();
      decorateProjectHeaderActions(hdr, vRow);
    }

    function classifyProjectActionButton(btn) {
      if (!btn) return '';
      if (btn.getAttribute?.('data-testid') === 'agy-ssh-project-settings-btn') return 'extra';
      const raw = [
        btn.getAttribute?.('data-agy-original-aria-label'),
        btn.getAttribute?.('aria-label'),
        btn.getAttribute?.('data-agy-original-title'),
        btn.getAttribute?.('title')
      ].filter(Boolean).join(' | ');
      if (/new\s+(?:conversation|chat)|start\s+new|新建会话|新增會話|新しい会話/i.test(raw)) return 'new';
      if (/project\s+options|pinned\s+actions|more\s+options|项目选项|專案選項|置顶选项|置頂選項|オプション/i.test(raw)) return 'more';
      const txt = String(btn.textContent || '').trim();
      if (txt === '+' || txt === 'add') return 'new';
      if (txt === 'more_vert' || txt === 'more_horiz' || btn.hasAttribute?.('aria-haspopup')) return 'more';
      return '';
    }

    function nodeContains(anc, desc) {
      if (!anc || !desc) return false;
      if (anc === desc) return true;
      if (typeof anc.contains === 'function') return Boolean(anc.contains(desc));
      let cur = desc.parentElement || null;
      while (cur) {
        if (cur === anc) return true;
        cur = cur.parentElement || null;
      }
      return false;
    }

    function findCommonAncestorWithin(nodes, boundary) {
      if (!nodes.length) return null;
      const ancestorsOfFirst = [];
      let cur = nodes[0];
      while (cur) {
        ancestorsOfFirst.push(cur);
        if (cur === boundary) break;
        cur = cur.parentElement || null;
      }
      for (const el of ancestorsOfFirst) {
        if (nodes.every(n => nodeContains(el, n))) return el;
      }
      return boundary || null;
    }

    function markSlotChain(btn, container, role) {
      let slot = btn;
      while (slot.parentElement && slot.parentElement !== container) {
        slot.setAttribute?.('data-agy-drawer-act-mid', '1');
        slot = slot.parentElement;
      }
      if (slot && slot.parentElement === container) {
        slot.removeAttribute?.('data-agy-drawer-act-mid');
        slot.setAttribute?.('data-agy-drawer-act-slot', role);
      }
    }

    function markWrapAncestors(wrap, vRow) {
      if (!wrap || wrap === vRow) return;
      wrap.setAttribute?.('data-agy-drawer-proj-wrap', '1');
      let anc = wrap.parentElement;
      while (anc && anc !== vRow) {
        anc.setAttribute?.('data-agy-drawer-proj-outer', '1');
        anc = anc.parentElement;
      }
    }

    function decorateProjectHeaderActions(hdr, vRow) {
      if (!hdr || !vRow) return;
      const allBtns = [...(vRow.querySelectorAll?.('button') || [])].filter(b => (
        b !== hdr
        && b.getAttribute?.(PT_ATTR) !== PT_VAL
      ));
      if (!allBtns.length) return;

      const classified = allBtns.map(btn => ({ btn, role: classifyProjectActionButton(btn) }));
      const unlabeled = classified.filter(x => !x.role);
      if (unlabeled.length === 1 && classified.length === 2) {
        const otherRole = classified.find(x => x.role)?.role;
        unlabeled[0].role = otherRole === 'new' ? 'more' : otherRole === 'more' ? 'new' : 'extra';
      }
      for (const item of classified) {
        if (!item.role) item.role = 'extra';
        if (item.role === 'new' || item.role === 'more') {
          item.btn.setAttribute?.('data-agy-drawer-act', item.role);
        }
      }

      const titleAnchor = hdr.querySelector?.('[data-testid="project-header-icon"]')
        || hdr.querySelector?.('.truncate')
        || hdr;
      const containsTitle = el => nodeContains(el, titleAnchor);

      const explicitBar = vRow.querySelector?.('[data-testid="project-header-actions"]');
      if (explicitBar && !containsTitle(explicitBar) && allBtns.every(b => nodeContains(explicitBar, b))) {
        explicitBar.setAttribute?.('data-agy-drawer-action-bar', '1');
        markWrapAncestors(explicitBar.parentElement, vRow);
        for (const item of classified) markSlotChain(item.btn, explicitBar, item.role);
        return;
      }

      const lca = findCommonAncestorWithin(allBtns, vRow);
      if (!lca) return;

      if (!containsTitle(lca)) {
        let bar = lca;
        while (
          bar.parentElement
          && bar.parentElement !== vRow
          && !containsTitle(bar.parentElement)
        ) {
          bar = bar.parentElement;
        }
        const isInlineSpanOnly = allBtns.length === 1 && bar.tagName === 'SPAN' && containsTitle(bar.parentElement);
        if (!isInlineSpanOnly && bar !== allBtns[0]) {
          bar.setAttribute?.('data-agy-drawer-action-bar', '1');
          markWrapAncestors(bar.parentElement, vRow);
          for (const item of classified) markSlotChain(item.btn, bar, item.role);
          return;
        }
        if (containsTitle(bar.parentElement)) {
          const row = bar.parentElement;
          row.setAttribute?.('data-agy-drawer-inline-row', '1');
          let hdrSlot = titleAnchor;
          while (hdrSlot.parentElement && hdrSlot.parentElement !== row) {
            hdrSlot = hdrSlot.parentElement;
          }
          if (hdrSlot.parentElement === row) hdrSlot.setAttribute?.('data-agy-drawer-hdr-grow', '1');
          for (const item of classified) markSlotChain(item.btn, row, item.role);
          return;
        }
      }

      lca.setAttribute?.('data-agy-drawer-inline-row', '1');
      let hdrSlot = titleAnchor;
      while (hdrSlot.parentElement && hdrSlot.parentElement !== lca) {
        hdrSlot = hdrSlot.parentElement;
      }
      if (hdrSlot.parentElement === lca) hdrSlot.setAttribute?.('data-agy-drawer-hdr-grow', '1');
      for (const item of classified) markSlotChain(item.btn, lca, item.role);
    }

    function clearRowDecorations(root) {
      if (!root) return;
      for (const el of root.querySelectorAll?.('[data-agy-drawer-vrow]') || []) {
        el.removeAttribute('data-agy-drawer-vrow');
        el.removeAttribute('data-agy-drawer-active-proj');
      }
      for (const el of root.querySelectorAll?.('[data-agy-pocket]') || []) {
        el.removeAttribute('data-agy-pocket');
      }
      for (const el of root.querySelectorAll?.('[data-agy-pin-subline]') || []) {
        el.removeAttribute('data-agy-pin-subline');
      }
      for (const el of root.querySelectorAll?.('[data-agy-drawer-sec], [data-agy-drawer-sec-row]') || []) {
        el.removeAttribute('data-agy-drawer-sec');
        el.removeAttribute('data-agy-drawer-sec-row');
      }
      for (const el of root.querySelectorAll?.('[data-agy-drawer-proj-outer], [data-agy-drawer-proj-wrap], [data-agy-drawer-inline-row], [data-agy-drawer-hdr-grow], [data-agy-drawer-action-bar], [data-agy-drawer-act-slot], [data-agy-drawer-act-mid], [data-agy-drawer-act]') || []) {
        el.removeAttribute('data-agy-drawer-proj-outer');
        el.removeAttribute('data-agy-drawer-proj-wrap');
        el.removeAttribute('data-agy-drawer-inline-row');
        el.removeAttribute('data-agy-drawer-hdr-grow');
        el.removeAttribute('data-agy-drawer-action-bar');
        el.removeAttribute('data-agy-drawer-act-slot');
        el.removeAttribute('data-agy-drawer-act-mid');
        el.removeAttribute('data-agy-drawer-act');
      }
    }

    function findVirtualListContainer(sidebar) {
      if (!sidebar) return null;
      const firstChild = sidebar.firstElementChild;
      if (firstChild && firstChild.children?.length > 0 && !firstChild.hasAttribute?.('data-testid') && !firstChild.hasAttribute?.('data-sidebar-row-id')) {
        return firstChild;
      }
      return sidebar;
    }

    function decorate() {
      if (!doc || disposed || !enabled) return;
      const sidebar = doc.querySelector?.('[data-testid="conversation-list-sidebar"]');
      if (!sidebar) return;

      const d = dict();
      const prioHead = doc.querySelector?.('.agy-priority-head');
      const prioHeadLabel = prioHead?.firstElementChild?.tagName === 'SPAN'
        ? prioHead.firstElementChild
        : prioHead?.querySelector?.('span');
      if (prioHeadLabel) {
        if (!prioHeadLabel.hasAttribute?.('data-agy-orig-sec-text')) {
          prioHeadLabel.setAttribute?.('data-agy-orig-sec-text', String(prioHeadLabel.textContent || '').trim());
        }
        if (prioHeadLabel.getAttribute?.('data-agy-drawer-sec-title') !== d.priorityTitle) {
          prioHeadLabel.setAttribute?.('data-agy-drawer-sec-title', d.priorityTitle);
        }
      }
      const snap = env.adapter?.sidebarDrawerSnapshot?.() || { projectIds: [], countsByProject: {}, loosePinnedCount: 0 };
      const countsByProject = { ...(snap.countsByProject || {}) };
      const fallbackProjects = env.adapter?.sidebarProjects?.() || [];
      for (const p of fallbackProjects) {
        const pid = p?.projectId || p?.id;
        if (pid && !(pid in countsByProject) && Array.isArray(p.conversationIds)) {
          countsByProject[pid] = p.conversationIds.length;
        }
      }

      const knownIds = collectAllKnownProjectIds();
      const activeCid = env.currentId?.() || '';
      const activeConvProjId = activeCid ? (env.adapter?.conversationProjectId?.(activeCid) || '') : '';

      const container = findVirtualListContainer(sidebar);
      const rawChildren = [...(container?.children || [])];
      const ordered = rawChildren
        .map((node, idx) => ({ node, idx, y: parseTranslateY(node) }))
        .sort((a, b) => (a.y !== null && b.y !== null && a.y !== b.y ? a.y - b.y : a.idx - b.idx))
        .map(entry => entry.node);

      const entries = ordered.map(vRow => {
        const secEl = vRow.matches?.('[data-testid="section-header"], [data-testid="pinned-section-header"]')
          ? vRow
          : vRow.querySelector?.('[data-testid="section-header"], [data-testid="pinned-section-header"]');
        if (secEl) {
          return { vRow, kind: 'section', secEl, secType: classifySectionHeader(secEl) };
        }
        const projHdr = vRow.matches?.('[data-testid="project-header"]')
          ? vRow
          : vRow.querySelector?.('[data-testid="project-header"]');
        if (projHdr) {
          const pid = resolveProjectIdFromHeader(projHdr);
          return { vRow, kind: 'project-header', projHdr, pid };
        }
        const rowWrap = vRow.matches?.('[data-sidebar-row-id]')
          ? vRow
          : vRow.querySelector?.('[data-sidebar-row-id]');
        if (rowWrap) {
          const secId = rowWrap.getAttribute?.('data-sidebar-section-id') || '';
          const folderId = rowWrap.getAttribute?.('data-sidebar-row-folder-id') || '';
          const isLoosePinned = !folderId && (secId === 'pinned' || (rowWrap.getAttribute?.('data-sidebar-row-id') || '').endsWith('__pinned'));
          const ownerPid = folderId || (secId && secId !== 'pinned' && secId !== 'standalone' && secId !== 'all' && secId !== 'main-section-header' && !secId.startsWith('convgroup:') ? secId : '');
          const isBtwParent = rowWrap.getAttribute?.('data-agy-btw-parent') === '1' && rowWrap.getAttribute?.('data-agy-btw-folded') === '0';
          const isBtwChild = rowWrap.getAttribute?.('data-agy-btw-child') === '1';
          return { vRow, kind: 'conv', rowWrap, isLoosePinned, ownerPid, isBtwParent, isBtwChild };
        }
        const hasShowMoreBtn = Boolean(vRow.querySelector?.('button') && !vRow.querySelector?.('[data-testid]'));
        if (hasShowMoreBtn) {
          return { vRow, kind: 'show-more' };
        }
        return { vRow, kind: 'other' };
      });

      // Pre-compute open/closed state of rendered project headers so segmented [Expand | Collapse] reflects real state
      let renderedProjCount = 0;
      let closedProjCount = 0;
      for (let i = 0; i < entries.length; i++) {
        const cur = entries[i];
        if (cur.kind !== 'project-header') continue;
        renderedProjCount += 1;
        const pid = cur.pid;
        const next = entries[i + 1];
        const nextBelongsHere = Boolean(
          next && (
            (next.kind === 'conv' && !next.isLoosePinned && (!next.ownerPid || !pid || next.ownerPid === pid))
            || next.kind === 'show-more'
          ) && !(pid && collapsedSet.has(pid))
        );
        const totalForProj = pid && pid in countsByProject ? countsByProject[pid] : 0;
        const isClosed = Boolean(pid && collapsedSet.has(pid)) || (!nextBelongsHere && (totalForProj > 0 || !expandAllFlag));
        cur.isClosed = isClosed;
        if (isClosed) closedProjCount += 1;
      }

      const allCollapsed = renderedProjCount > 0
        ? closedProjCount === renderedProjCount
        : (knownIds.length > 0 && knownIds.every(id => collapsedSet.has(id)));
      const allExpanded = expandAllFlag || (renderedProjCount > 0 && closedProjCount === 0 && collapsedSet.size === 0);

      let inPinnedSection = false;
      let activeDrawerPid = '';
      let projectsSecEntry = null;

      for (let i = 0; i < entries.length; i++) {
        const cur = entries[i];
        cur.vRow.removeAttribute('data-agy-drawer-active-proj');
        if (cur.rowWrap) cur.rowWrap.removeAttribute('data-agy-pocket');

        if (cur.kind === 'section') {
          activeDrawerPid = '';
          inPinnedSection = cur.secType === 'pinned';
          cur.vRow.removeAttribute('data-agy-drawer-vrow');
          const rowHost = resolveSectionRowHost(cur.secEl, cur.vRow);
          if (cur.secType === 'pinned') {
            applySectionHeaderTitle(cur.secEl, rowHost, d.pinnedTitle);
            const pinTotal = snap.loosePinnedCount || entries.filter(e => e.kind === 'conv' && e.isLoosePinned).length;
            ensurePinnedCountMeta(rowHost, d, pinTotal);
          } else if (cur.secType === 'projects') {
            const labelEl = applySectionHeaderTitle(cur.secEl, rowHost, d.projectsTitle);
            projectsSecEntry = { rowHost, secEl: cur.secEl, labelEl };
          }
          continue;
        }

        if (cur.kind === 'project-header') {
          const pid = cur.pid;
          const isClosed = Boolean(cur.isClosed);
          activeDrawerPid = isClosed ? '' : (pid || '__open__');
          cur.vRow.setAttribute('data-agy-drawer-vrow', isClosed ? 'closed' : 'head');
          if (pid && activeConvProjId === pid) {
            cur.vRow.setAttribute('data-agy-drawer-active-proj', '1');
          }
          const count = pid && pid in countsByProject ? countsByProject[pid] : undefined;
          decorateProjectHeader(cur.projHdr, cur.vRow, pid, isClosed, count, d);
          continue;
        }

        if (cur.kind === 'conv' && (cur.isLoosePinned || (inPinnedSection && !cur.ownerPid && !activeDrawerPid))) {
          const prev = entries[i - 1];
          const next = entries[i + 1];
          const prevIsPin = Boolean(prev && prev.kind === 'conv' && (prev.isLoosePinned || (inPinnedSection && !prev.ownerPid)));
          const nextIsPin = Boolean(next && next.kind === 'conv' && (next.isLoosePinned || (inPinnedSection && !next.ownerPid)));
          const role = !prevIsPin && !nextIsPin
            ? 'pin-single'
            : !prevIsPin
              ? 'pin-head'
              : !nextIsPin
                ? 'pin-tail'
                : 'pin-mid';
          cur.vRow.setAttribute('data-agy-drawer-vrow', role);
          decoratePinnedItemRow(cur.rowWrap);
          continue;
        }

        if ((cur.kind === 'conv' && (cur.ownerPid || activeDrawerPid)) || (cur.kind === 'show-more' && activeDrawerPid)) {
          const groupPid = cur.ownerPid || activeDrawerPid;
          activeDrawerPid = groupPid;
          const next = entries[i + 1];
          const nextInSameDrawer = Boolean(
            next && (
              (next.kind === 'conv' && !next.isLoosePinned && (next.ownerPid === groupPid || (!next.ownerPid && activeDrawerPid)))
              || next.kind === 'show-more'
            )
          );
          cur.vRow.setAttribute('data-agy-drawer-vrow', nextInSameDrawer ? 'mid' : 'tail');
          if (!nextInSameDrawer) activeDrawerPid = '';

          if (cur.kind === 'conv' && cur.rowWrap) {
            if (cur.isBtwParent && entries[i + 1]?.isBtwChild) {
              cur.rowWrap.setAttribute('data-agy-pocket', 'head');
            } else if (cur.isBtwChild) {
              cur.rowWrap.setAttribute('data-agy-pocket', entries[i + 1]?.isBtwChild ? 'mid' : 'tail');
            }
          }
          continue;
        }

        activeDrawerPid = '';
        cur.vRow.removeAttribute('data-agy-drawer-vrow');
      }

      if (projectsSecEntry && (knownIds.length > 0 || renderedProjCount > 0)) {
        ensureProjectsSegmentedToggle(projectsSecEntry.rowHost, projectsSecEntry.secEl, d, {
          allExpanded,
          allCollapsed,
          labelEl: projectsSecEntry.labelEl
        });
      }
    }

    function scheduleDecorate() {
      if (disposed || !doc || !enabled || rafId) return;
      let ranSync = false;
      const sched = typeof win?.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame.bind(win)
        : fn => setTimeout(fn, 16);
      const id = sched(() => {
        ranSync = true;
        rafId = 0;
        if (!disposed && enabled) decorate();
      });
      if (!ranSync) rafId = id;
    }

    function ensureMounted() {
      if (!doc) return;
      if (!styleEl && doc.head) {
        styleEl = doc.createElement('style');
        styleEl.setAttribute('data-agy-sidebar-drawers-style', '1');
        styleEl.textContent = STYLE_CSS;
        doc.head.appendChild(styleEl);
      }
      doc.documentElement?.setAttribute?.(ROOT_ATTR, '1');
      if (!observer && typeof MutationObserver === 'function' && doc.body) {
        observer = new MutationObserver(records => {
          if (records.every(r => r.target?.closest?.(`[${PT_ATTR}="${PT_VAL}"]`))) return;
          scheduleDecorate();
        });
        observer.observe(doc.body, { childList: true, subtree: true });
      }
      if (!unsubStore) {
        const st = env.adapter?.store?.();
        if (typeof st?.subscribe === 'function') {
          unsubStore = st.subscribe(() => scheduleDecorate());
        }
      }
    }

    function teardownDom() {
      if (rafId) {
        if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(rafId);
        else clearTimeout(rafId);
        rafId = 0;
      }
      observer?.disconnect?.();
      observer = null;
      try { unsubStore?.(); } catch {}
      unsubStore = null;
      styleEl?.remove?.();
      styleEl = null;
      if (doc) {
        doc.documentElement?.removeAttribute?.(ROOT_ATTR);
        clearRowDecorations(doc);
        for (const el of doc.querySelectorAll?.(`[${PT_ATTR}="${PT_VAL}"]`) || []) {
          el.remove?.();
        }
        for (const el of doc.querySelectorAll?.('[data-agy-drawer-sec-title]') || []) {
          el.removeAttribute('data-agy-drawer-sec-title');
          el.removeAttribute('data-agy-orig-sec-text');
        }
        for (const el of doc.querySelectorAll?.('[data-agy-drawer-pid], [data-agy-drawer-hdr-bound], [data-agy-drawer-closed]') || []) {
          el.removeAttribute('data-agy-drawer-pid');
          el.removeAttribute('data-agy-drawer-hdr-bound');
          el.removeAttribute('data-agy-drawer-closed');
        }
      }
    }

    function sync({ enabled: nextEnabled } = {}) {
      if (disposed) return;
      const boolNext = Boolean(nextEnabled);
      const changed = enabled !== boolNext;
      enabled = boolNext;
      if (enabled) {
        loadPersisted();
        ensureMounted();
        pushFoldStateToAdapter();
        decorate();
      } else {
        env.adapter?.setSidebarDrawers?.(false);
        if (changed) teardownDom();
      }
    }

    return {
      sync,
      decorate,
      expandAllProjects,
      collapseAllProjects,
      toggleSingleProject,
      isAllCollapsed: () => {
        const ids = collectAllKnownProjectIds();
        return ids.length > 0 && ids.every(id => collapsedSet.has(id));
      },
      dispose() {
        disposed = true;
        enabled = false;
        env.adapter?.setSidebarDrawers?.(false);
        teardownDom();
      }
    };
  };
})();
