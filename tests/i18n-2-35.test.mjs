import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { toZhTw } from '../lib/zh-tw.mjs';

function createI18nEnv({ withJa = true } = {}) {
  const els = [];
  const textNodes = [];
  const makeEl = (attrs = {}, text = '', inControl = true) => {
    const map = new Map(Object.entries(attrs));
    const el = {
      nodeType: 1,
      isConnected: true,
      closest: sel => (inControl && sel.includes('button') ? el : null),
      matches: () => false,
      getAttribute: k => (map.has(k) ? map.get(k) : null),
      hasAttribute: k => map.has(k),
      setAttribute: (k, v) => { map.set(k, String(v)); },
      removeAttribute: k => { map.delete(k); }
    };
    els.push(el);
    if (text) {
      textNodes.push({ nodeType: 3, nodeValue: text, isConnected: true, parentElement: el });
    }
    return el;
  };
  const body = {
    nodeType: 1,
    isConnected: true,
    closest: () => null,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute() {},
    removeAttribute() {},
    querySelectorAll: () => els
  };
  const document = {
    nodeType: 9,
    body,
    createTreeWalker: () => {
      let idx = 0;
      return { nextNode: () => textNodes[idx++] || null };
    },
    querySelectorAll: () => els
  };
  const context = vm.createContext({
    document,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class { observe() {} disconnect() {} },
    __agyToZhTw: toZhTw
  });
  context.globalThis = context;
  if (withJa) {
    vm.runInContext(readFileSync(join(import.meta.dirname, '..', 'packages', 'i18n', 'ja-locale.js'), 'utf8'), context);
  }
  vm.runInContext(readFileSync(join(import.meta.dirname, '..', 'packages', 'i18n', 'native-i18n.js'), 'utf8'), context);
  return { context, i18n: context.__agyI18n, loc: context.__agyLocalization, makeEl, textNodes };
}

test('Antigravity 2.35/2.36 strings, Create Project wizard, and unified 5-locale i18n engine work across zh-CN, zh-TW, yue, en, and ja', () => {
  const { i18n, loc, makeEl, textNodes } = createI18nEnv({ withJa: true });
  const { t, uiText } = i18n;

  const expectedZh = {
    'Search shortcuts...': '搜索快捷键...',
    'Search shortcuts…': '搜索快捷键…',
    'Settings for conversations outside of projects': '未关联项目的会话设置',
    'Hide breakdown': '隐藏明细',
    'Notification settings': '通知设置',
    'Automatic check for updates': '自动检查更新',
    'New Conversation in Project': '在项目中新建会话',
    'Select Folder(s)': '选择文件夹',
    'Add Folder': '增加文件夹',
    '+ Add Folder': '+ 增加文件夹',
    'Skip': '跳过',
    'Next': '继续'
  };

  for (const [en, zh] of Object.entries(expectedZh)) {
    assert.equal(t(en, 'zh-CN'), zh, `zh-CN for ${en}`);
    assert.equal(t(en, 'en'), en, `en passthrough for ${en}`);
    const tw = t(en, 'zh-TW');
    assert.notEqual(tw, en, `zh-TW translated for ${en}`);
  }

  assert.equal(t('Add Folder', 'zh-TW'), '增加資料夾');
  assert.equal(t('Skip', 'zh-TW'), '跳過');
  assert.equal(t('Next', 'zh-TW'), '繼續');
  assert.equal(t('Next', 'yue'), '繼續');
  assert.equal(t('New Conversation in Project', 'zh-TW'), '在專案中新增會話');

  // Japanese locale pack translates both host strings and uiText
  assert.equal(t('Settings', 'ja'), '設定');
  assert.equal(t('New Conversation in Project', 'ja'), 'プロジェクト内で新しい会話');
  assert.equal(t('Select Folder(s)', 'ja'), 'フォルダを選択');
  assert.equal(t('Add Folder', 'ja'), 'フォルダを追加');
  assert.equal(t('Skip', 'ja'), 'スキップ');
  assert.equal(t('Next', 'ja'), '続行');
  assert.equal(uiText('优先事项', 'Priority', 'ja'), '優先事項');

  // Verify aria-label, title, and dialog button textNode localization + clean restore
  const newChatInProjBtn = makeEl({ 'aria-label': 'New Conversation in Project', title: 'New Conversation in Project' });
  makeEl({}, 'Skip', true);
  makeEl({}, 'Add Folder', true);
  makeEl({}, 'Next', true);

  loc.dispose();
  const freshLoc = i18n.localizer();
  assert.equal(newChatInProjBtn.getAttribute('aria-label'), '在项目中新建会话');
  assert.equal(newChatInProjBtn.getAttribute('data-agy-original-aria-label'), 'New Conversation in Project');
  assert.equal(newChatInProjBtn.getAttribute('title'), '在项目中新建会话');
  assert.deepEqual(textNodes.map(n => n.nodeValue), ['跳过', '增加文件夹', '继续']);

  freshLoc.apply('ja');
  assert.equal(newChatInProjBtn.getAttribute('aria-label'), 'プロジェクト内で新しい会話');
  assert.deepEqual(textNodes.map(n => n.nodeValue), ['スキップ', 'フォルダを追加', '続行']);

  freshLoc.apply('en');
  assert.equal(newChatInProjBtn.getAttribute('aria-label'), 'New Conversation in Project');
  assert.deepEqual(textNodes.map(n => n.nodeValue), ['Skip', 'Add Folder', 'Next']);

  freshLoc.dispose();
  assert.equal(newChatInProjBtn.hasAttribute('data-agy-original-aria-label'), false);
  loc.dispose();
});
