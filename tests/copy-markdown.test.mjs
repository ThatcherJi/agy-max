import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { writeSystemClipboard } from '../lib/native-host.mjs';
import { parseSessionData, formatConversationMarkdown } from '../lib/session-parser.mjs';
import { createRemoteTelemetryBridge } from '../lib/ssh-remote.mjs';

const nativeUiSource = readFileSync(new URL('../lib/native-ui.js', import.meta.url), 'utf8');

const varint = value => {
  const bytes = [];
  let n = BigInt(value);
  do {
    let b = Number(n & 127n);
    n >>= 7n;
    if (n) b |= 128;
    bytes.push(b);
  } while (n);
  return Buffer.from(bytes);
};
const integer = (n, value) => Buffer.concat([varint(n * 8), varint(value)]);
const bytesField = (n, value) => {
  const buf = Buffer.from(value);
  return Buffer.concat([varint(n * 8 + 2), varint(buf.length), buf]);
};
const concat = (...parts) => Buffer.concat(parts);

function makeFakeChild({ exitCode = 0, stderrText = '', spawnError = null, delayMs = 0, hang = false } = {}) {
  const child = new EventEmitter();
  const chunks = [];
  child.stdin = new PassThrough();
  child.stdin.on('data', chunk => chunks.push(Buffer.from(chunk)));
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.getWritten = () => Buffer.concat(chunks).toString('utf8');
  if (!hang) {
    const emitResult = () => {
      if (spawnError) {
        child.emit('error', spawnError);
        return;
      }
      if (stderrText) child.stderr.end(stderrText);
      else child.stderr.end();
      child.emit('close', exitCode);
    };
    if (delayMs > 0) setTimeout(emitResult, delayMs);
    else queueMicrotask(emitResult);
  }
  return child;
}

test('writeSystemClipboard pipes UTF-8 via stdin with zero shell interpolation across platforms', async () => {
  const payload = '# 会话标题 `$(whoami)` $env:PATH\n\nEmoji: 🚀\n"quotes" & \'single\'';

  // Windows: PowerShell -STA reads UTF-8 from stdin, payload never enters argv
  const winCalls = [];
  let winChild;
  await writeSystemClipboard(payload, {
    platform: 'win32',
    spawnProcess: (cmd, args) => {
      winCalls.push({ cmd, args });
      winChild = makeFakeChild({ exitCode: 0 });
      return winChild;
    }
  });
  assert.equal(winCalls.length, 1);
  assert.match(winCalls[0].cmd, /powershell\.exe$/i);
  assert.ok(winCalls[0].args.includes('-STA'));
  assert.ok(!winCalls[0].args.join(' ').includes('$(whoami)'), 'payload must never be interpolated into argv');
  assert.equal(winChild.getWritten(), payload);

  // macOS: pbcopy with UTF-8 locale
  const macCalls = [];
  let macChild;
  await writeSystemClipboard(payload, {
    platform: 'darwin',
    spawnProcess: (cmd, args, opts) => {
      macCalls.push({ cmd, args, opts });
      macChild = makeFakeChild({ exitCode: 0 });
      return macChild;
    }
  });
  assert.equal(macCalls[0].cmd, 'pbcopy');
  assert.equal(macCalls[0].opts.env.LC_CTYPE, 'UTF-8');
  assert.equal(macChild.getWritten(), payload);

  // Linux: wl-copy ENOENT falls back to xclip
  const linuxCmds = [];
  let xclipChild;
  await writeSystemClipboard(payload, {
    platform: 'linux',
    spawnProcess: (cmd, args) => {
      linuxCmds.push([cmd, ...args]);
      if (cmd === 'wl-copy') {
        const err = new Error('spawn wl-copy ENOENT');
        err.code = 'ENOENT';
        return makeFakeChild({ spawnError: err });
      }
      xclipChild = makeFakeChild({ exitCode: 0 });
      return xclipChild;
    }
  });
  assert.deepEqual(linuxCmds, [['wl-copy'], ['xclip', '-selection', 'clipboard']]);
  assert.equal(xclipChild.getWritten(), payload);

  // Rejects invalid input, oversized text, and timeouts
  await assert.rejects(() => writeSystemClipboard(null), /无效/);
  await assert.rejects(() => writeSystemClipboard('x'.repeat(24 * 1024 * 1024 + 1)), /过大/);
  let hungChild;
  await assert.rejects(() => writeSystemClipboard('hello', {
    platform: 'darwin',
    timeoutMs: 30,
    spawnProcess: () => {
      hungChild = makeFakeChild({ hang: true });
      return hungChild;
    }
  }), /超时/);
  assert.equal(hungChild.killed, true);
});

test('formatConversationMarkdown handles non-USER_INPUT sessions, typed tool pairing across SYSTEM_MESSAGE, thinking, checkpoints, and SYSTEM_MESSAGE caps/dedup', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-md-rich-'));
  try {
    // 1. Non-USER_INPUT system-triggered / swarm-worker session
    const workerLogs = join(root, 'brain', 'worker-conv', '.system_generated', 'logs');
    mkdirSync(workerLogs, { recursive: true });
    writeFileSync(join(workerLogs, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', content: 'You have just started. Audit copy-markdown.' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Audit complete with zero gaps.' })
    ].join('\n') + '\n');
    const workerMd = formatConversationMarkdown('worker-conv', { appDataDir: root });
    assert.equal(workerMd.turnCount, 1);
    assert.match(workerMd.markdown, /^# You have just started\. Audit copy-markdown\.\n/);
    assert.ok(!workerMd.markdown.includes('## 用户'), 'implicit turn must not emit an empty User heading');
    assert.ok(workerMd.markdown.includes('Audit complete with zero gaps.'));

    // Truly empty session still throws
    const emptyLogs = join(root, 'brain', 'empty-conv', '.system_generated', 'logs');
    mkdirSync(emptyLogs, { recursive: true });
    writeFileSync(join(emptyLogs, 'transcript.jsonl'), JSON.stringify({ step_index: 0, type: 'EPHEMERAL_MESSAGE', content: 'ephemeral' }) + '\n');
    assert.throws(() => formatConversationMarkdown('empty-conv', { appDataDir: root }), /暂无可复制/);

    // 2. Interleaved SYSTEM_MESSAGE, typed tool steps, thinking, CHECKPOINT, CONVERSATION_HISTORY, SYSTEM_MESSAGE dedup + bounds
    const richLogs = join(root, 'brain', 'rich-conv', '.system_generated', 'logs');
    mkdirSync(richLogs, { recursive: true });
    const longThinking = 'T'.repeat(4500);
    const longSys = 'S'.repeat(2500);
    const repeatedSys = 'Duplicate notification payload.';
    const steps = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Inspect legacy steps</USER_REQUEST>' },
      { step_index: 1, type: 'CONVERSATION_HISTORY', content: 'Carried-over summary block' },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        thinking: longThinking,
        content: 'Inspecting files now.',
        tool_calls: [
          { name: 'list_dir', args: { DirectoryPath: '/workspace' } },
          { name: 'run_command', args: { CommandLine: 'npm test' } }
        ]
      },
      { step_index: 3, type: 'SYSTEM_MESSAGE', content: repeatedSys },
      { step_index: 4, type: 'LIST_DIRECTORY', content: 'index.mjs\nREADME.md' },
      { step_index: 5, type: 'SYSTEM_MESSAGE', content: repeatedSys },
      { step_index: 6, type: 'RUN_COMMAND', content: 'all tests green', exit_code: 0 },
      { step_index: 7, type: 'VIEW_FILE', content: 'orphan file view output' },
      { step_index: 8, type: 'CHECKPOINT', content: 'Compacted checkpoint summary' },
      { step_index: 9, type: 'SYSTEM_MESSAGE', content: longSys }
    ];
    // Add 25 distinct system notifications to exercise per-turn head+tail cap (20)
    for (let k = 0; k < 25; k++) {
      steps.push({ step_index: 10 + k, type: 'SYSTEM_MESSAGE', content: `Unique notice #${k}` });
    }
    writeFileSync(join(richLogs, 'transcript.jsonl'), steps.map(s => JSON.stringify(s)).join('\n') + '\n');

    const res = formatConversationMarkdown('rich-conv', { appDataDir: root });
    assert.equal(res.turnCount, 1);
    assert.ok(res.markdown.includes('<summary>思考过程</summary>'));
    assert.ok(res.markdown.includes('已截断, 4500 字符'), 'thinking should be bounded at 4000 chars');
    assert.ok(res.markdown.includes('index.mjs\nREADME.md'), 'LIST_DIRECTORY paired across interleaved SYSTEM_MESSAGE');
    assert.ok(res.markdown.includes('Exit code: 0\nall tests green'), 'RUN_COMMAND paired with exit_code');
    assert.ok(res.markdown.includes('<summary>工具结果: <code>VIEW_FILE</code></summary>') && res.markdown.includes('orphan file view output'));
    assert.ok(res.markdown.includes('<summary>上下文摘要 (Checkpoint)</summary>') && res.markdown.includes('Compacted checkpoint summary'));
    assert.ok(res.markdown.includes('<summary>历史上下文</summary>') && res.markdown.includes('Carried-over summary block'));
    assert.equal(res.markdown.split(repeatedSys).length - 1, 1, 'duplicate SYSTEM_MESSAGE deduped');
    assert.ok(res.markdown.includes('已截断, 2500 字符'), 'long SYSTEM_MESSAGE capped at 2000 chars');
    assert.ok(res.markdown.includes('已省略') && !res.markdown.includes('Unique notice #12'), 'middle SYSTEM_MESSAGE entries capped per turn');
    assert.ok(res.markdown.includes('Unique notice #24'), 'tail SYSTEM_MESSAGE preserved');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parseSessionData resolves historical trailing SYSTEM_MESSAGE, pre-step failure, idle execution, and stale db turns while keeping fresh non-db turns running', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-stuck-'));
  try {
    mkdirSync(join(root, 'conversations'), { recursive: true });

    // 1. Trailing SYSTEM_MESSAGE after finished turn with dbExecutions matching last non-system step
    const sysTrailLogs = join(root, 'brain', 'sys-trail', '.system_generated', 'logs');
    mkdirSync(sysTrailLogs, { recursive: true });
    writeFileSync(join(sysTrailLogs, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'run tool' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'calling', tool_calls: [{ name: 'read_file', args: { Path: 'a.js' } }] }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'ok' }),
      JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', content: 'trailing system info' })
    ].join('\n') + '\n');
    const db1 = new DatabaseSync(join(root, 'conversations', 'sys-trail.db'));
    db1.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE executor_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);');
    // field 1 terminationReason=2 (stopped), field 3 stepIndex=2
    db1.prepare('INSERT INTO executor_metadata VALUES (?, ?)').run(0, concat(integer(1, 2), integer(3, 2)));
    db1.close();
    const s1 = parseSessionData('sys-trail', { includeSessions: false, appDataDir: root });
    assert.equal(s1.turns[0].status, 'stopped');

    // 1b. Pre-step failure (stepIndex === -1, terminationReason: 3) on turn 1 resolves to error
    const preFailLogs = join(root, 'brain', 'pre-fail', '.system_generated', 'logs');
    mkdirSync(preFailLogs, { recursive: true });
    writeFileSync(join(preFailLogs, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'trigger failure' })
    ].join('\n') + '\n');
    const dbPre = new DatabaseSync(join(root, 'conversations', 'pre-fail.db'));
    dbPre.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE executor_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);');
    // field 1 terminationReason=3 (error), field 3 omitted -> defaults to -1
    dbPre.prepare('INSERT INTO executor_metadata VALUES (?, ?)').run(0, integer(1, 3));
    dbPre.close();
    const sPre = parseSessionData('pre-fail', { includeSessions: false, appDataDir: root });
    assert.equal(sPre.turns[0].status, 'error');

    // 2. Stale db-backed transcript (>10m old) without executions row resolves to complete
    const staleLogs = join(root, 'brain', 'stale-db', '.system_generated', 'logs');
    mkdirSync(staleLogs, { recursive: true });
    const staleTx = join(staleLogs, 'transcript.jsonl');
    const staleDbPath = join(root, 'conversations', 'stale-db.db');
    writeFileSync(staleTx, [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'old prompt' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'partial reply', tool_calls: [{ name: 'read_file', args: { Path: 'b.js' } }] })
    ].join('\n') + '\n');
    const db2 = new DatabaseSync(staleDbPath);
    db2.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);');
    db2.close();
    const oldTime = new Date(Date.now() - 15 * 60 * 1000);
    utimesSync(staleTx, oldTime, oldTime);
    utimesSync(staleDbPath, oldTime, oldTime);
    const now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now - 12 * 60 * 1000);
    const stillRunning = parseSessionData('stale-db', { includeSessions: false, appDataDir: root });
    assert.equal(stillRunning.turns[0].status, 'running');
    clock.mock.restore();
    const s2 = parseSessionData('stale-db', { includeSessions: false, appDataDir: root });
    assert.equal(s2.turns[0].status, 'complete');
    assert.notEqual(s2._inputStamp, stillRunning._inputStamp);

    // 3. Fresh non-db transcript stays running; live idle execution resolves it
    const freshLogs = join(root, 'brain', 'fresh-turn', '.system_generated', 'logs');
    mkdirSync(freshLogs, { recursive: true });
    writeFileSync(join(freshLogs, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'active prompt' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'working...', tool_calls: [{ name: 'read_file', args: { Path: 'c.js' } }] })
    ].join('\n') + '\n');
    const s3Running = parseSessionData('fresh-turn', { includeSessions: false, appDataDir: root });
    assert.equal(s3Running.turns[0].status, 'running');
    const s3Idle = parseSessionData('fresh-turn', {
      includeSessions: false,
      appDataDir: root,
      execution: { conversationId: 'fresh-turn', status: 1, terminationReason: 4, notFullyIdle: false }
    });
    assert.equal(s3Idle.turns[0].status, 'complete');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createRemoteTelemetryBridge grants markdown at least 35s timeout while preserving short requestTimeoutMs for other calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ssh-md-timeout-'));
  try {
    let activeChild = null;
    const bridge = createRemoteTelemetryBridge({
      userDataDir: dir,
      connectTimeoutMs: 2000,
      requestTimeoutMs: 120,
      spawnProcess: () => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => { child.emit('close', 0); };
        activeChild = child;

        let stage = 0;
        let buf = '';
        child.stdin.setEncoding('utf8');
        child.stdin.on('data', chunk => {
          buf += chunk;
          while (true) {
            const idx = buf.indexOf('\n');
            if (idx < 0) break;
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (stage === 0) {
              if (line.includes('exec "$NODE"')) {
                stage = 1;
                child.stdout.write('__AGY_PT__:{"type":"boot"}\n');
              }
            } else if (stage === 1) {
              if (line.trim()) {
                stage = 2;
                child.stdout.write('__AGY_PT__:{"type":"ready"}\n');
              }
            } else if (line.trim().startsWith('{')) {
              const req = JSON.parse(line);
              setTimeout(() => {
                if (req.method === 'markdown') {
                  child.stdout.write('__AGY_PT__:' + JSON.stringify({
                    type: 'res',
                    id: req.id,
                    result: { ok: true, conversationId: req.params.conversationId, turnCount: 1, markdown: '# Remote MD\n' }
                  }) + '\n');
                }
              }, 220);
            }
          }
        });
        return child;
      }
    });

    try {
      const md = await bridge.markdown('devbox', { conversationId: 'conv-1' });
      assert.equal(md.markdown, '# Remote MD\n');
      await assert.rejects(() => bridge.search('devbox', { query: 'slow' }), /超时/);
    } finally {
      await bridge.close();
      assert.ok(activeChild);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('native-ui gates sidebar copy-markdown on chat-flow, wires ToastBridge without telemetry, falls back to host clipboard.write when unfocused, and mounts ResponseActions on multi-response turns', async () => {
  class FakeEl {
    constructor(tag, attrs = {}, children = []) {
      this.tag = tag;
      this.attrs = { ...attrs };
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentElement = null;
      this.isConnected = false;
      this.value = '';
      for (const c of children) this.appendChild(c);
    }
    get firstChild() { return this.children[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] || null) : null;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    append(child) { return this.appendChild(child); }
    appendChild(child) {
      if (child.parentElement) {
        const prev = child.parentElement.children.indexOf(child);
        if (prev >= 0) child.parentElement.children.splice(prev, 1);
      }
      child.parentElement = this;
      child.isConnected = true;
      this.children.push(child);
      return child;
    }
    insertBefore(child, before) {
      if (child.parentElement) {
        const prev = child.parentElement.children.indexOf(child);
        if (prev >= 0) child.parentElement.children.splice(prev, 1);
      }
      child.parentElement = this;
      child.isConnected = true;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      }
      this.isConnected = false;
    }
    addEventListener() {}
    focus() {}
    select() {}
    setSelectionRange() {}
    matches(sel) {
      return sel.split(',').some(part => {
        part = part.trim();
        let rest = part;
        const tagM = rest.match(/^([a-z]+)/i);
        if (tagM) {
          if (this.tag.toLowerCase() !== tagM[1].toLowerCase()) return false;
          rest = rest.slice(tagM[1].length);
        }
        const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
        let am;
        let anyAttr = false;
        while ((am = attrRe.exec(rest))) {
          anyAttr = true;
          const val = this.attrs[am[1]];
          if (am[2] !== undefined ? val !== am[2] : val === undefined) return false;
        }
        return Boolean(tagM || anyAttr);
      });
    }
    closest(sel) {
      for (let el = this; el; el = el.parentElement) if (el.matches(sel)) return el;
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  function createHarness({ modules, focused = false, hostClipboardReply = { ok: true }, webClipboardImpl = null, execCopyResult = false }) {
    const head = new FakeEl('head');
    const body = new FakeEl('body');
    head.isConnected = true;
    body.isConnected = true;
    const rootDiv = body.appendChild(new FakeEl('div', { id: 'root' }));
    const appShell = rootDiv.appendChild(new FakeEl('div', { class: 'app-shell' }));
    appShell.appendChild(new FakeEl('a', { href: '/customizations' }));

    // Historical multi-response conversation DOM without data-turn-content
    const convView = appShell.appendChild(new FakeEl('div', { 'data-testid': 'conversation-view' }));
    const turn1Wrap = convView.appendChild(new FakeEl('div'));
    turn1Wrap.appendChild(new FakeEl('div', { 'data-testid': 'user-input-step' }));
    const resp1a = turn1Wrap.appendChild(new FakeEl('div', { 'data-testid': 'agent-response' }, [
      new FakeEl('div', { 'data-markdown-root': '' }, [new FakeEl('button', { 'aria-label': 'Copy' })])
    ]));
    const resp1b = turn1Wrap.appendChild(new FakeEl('div', { 'data-testid': 'agent-response' }));
    const toolbar1 = turn1Wrap.appendChild(new FakeEl('div', { 'data-testid': 'cascade-system-message-toolbar' }));
    const btnRow1 = toolbar1.appendChild(new FakeEl('div'));
    btnRow1.appendChild(new FakeEl('button', { 'aria-label': '差评', 'data-agy-original-aria-label': 'Bad response' }));

    const turn2Wrap = convView.appendChild(new FakeEl('div'));
    turn2Wrap.appendChild(new FakeEl('div', { 'data-testid': 'user-input-step' }));
    const resp2 = turn2Wrap.appendChild(new FakeEl('div', { 'data-testid': 'agent-response' }, [
      new FakeEl('div', { 'data-markdown-root': '' }, [new FakeEl('button', { 'aria-label': 'Copy' })])
    ]));

    const attrs = new Set();
    const document = {
      readyState: 'complete',
      head,
      body,
      activeElement: null,
      documentElement: {
        style: { setProperty() {}, removeProperty() {} },
        toggleAttribute(name, force) { if (force === undefined ? !attrs.has(name) : force) attrs.add(name); else attrs.delete(name); },
        removeAttribute(name) { attrs.delete(name); },
        hasAttribute(name) { return attrs.has(name); }
      },
      hasFocus: () => focused,
      execCommand: () => execCopyResult,
      createElement: tag => new FakeEl(tag),
      addEventListener() {},
      querySelector: sel => body.querySelector(sel),
      querySelectorAll: sel => body.querySelectorAll(sel)
    };

    const toasts = [];
    const rpcCalls = [];
    const mountedKinds = [];
    const reactEffects = [];
    const baseMenu = () => [{ id: 'copy', label: 'Copy', items: [{ id: 'copy-id', label: 'Copy ID' }] }];

    const context = vm.createContext({
      document,
      location: { pathname: '/c/conv-hist' },
      navigator: {
        clipboard: {
          writeText: webClipboardImpl || (async () => { throw new Error('NotAllowedError: Document is not focused.'); })
        }
      },
      AbortController,
      React: {
        Fragment: Symbol('Fragment'),
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useEffect: fn => { reactEffects.push(fn); },
        useState: init => [typeof init === 'function' ? init() : init, () => {}],
        useLayoutEffect: () => {}
      },
      ReactDOM: {
        createRoot(mount) {
          mountedKinds.push(mount.dataset.agyPowertoolsRoot);
          return {
            render(tree) {
              if (typeof tree?.type === 'function') {
                tree.type(tree.props || {});
                while (reactEffects.length) reactEffects.shift()();
              }
            },
            unmount() {}
          };
        }
      },
      HC() {},
      dq() { return null; },
      um: () => payload => { toasts.push(payload); },
      HU: meta => meta?.stepIndex,
      lHc: baseMenu,
      __agyInstalledModules: modules,
      __agyInitialSettings: { enabled: true, copySessionMarkdown: true, responseBranch: true },
      __agyNativeAdapter: {
        wrap: el => el,
        fiber: el => {
          if (el === resp1a || el === resp1b) return { memoizedProps: { container: { steps: [{ step: { case: 'userInput' }, metadata: { stepIndex: 0 } }] } }, return: null };
          if (el === resp2) return { memoizedProps: { container: { steps: [{ step: { case: 'userInput' }, metadata: { stepIndex: 3 } }] } }, return: null };
          return null;
        },
        conversationDirectory: () => ({ byId: { 'conv-hist': { title: 'Hist Chat' } } })
      },
      __agyPowertoolsHost: raw => {
        const req = JSON.parse(raw);
        rpcCalls.push(req);
        if (req.method === 'settings.get') {
          queueMicrotask(() => context.__agyPowertoolsReceive?.(req.id, { enabled: true, copySessionMarkdown: true, responseBranch: true }));
        } else if (req.method === 'state') {
          queueMicrotask(() => context.__agyPowertoolsReceive?.(req.id, {
            conversationId: 'conv-hist',
            turns: [
              { turnNumber: 1, stepIndexStart: 0, stepIndexEnd: 2, status: 'complete' },
              { turnNumber: 2, stepIndexStart: 3, stepIndexEnd: 4, status: 'complete' }
            ]
          }));
        } else if (req.method === 'sessions.markdown') {
          queueMicrotask(() => context.__agyPowertoolsReceive?.(req.id, {
            ok: true,
            conversationId: req.payload.conversationId,
            turnCount: 2,
            markdown: '# Hist Chat\n\nBody\n'
          }));
        } else if (req.method === 'clipboard.write') {
          queueMicrotask(() => context.__agyPowertoolsReceive?.(req.id, hostClipboardReply));
        } else {
          queueMicrotask(() => context.__agyPowertoolsReceive?.(req.id, {}));
        }
      },
      MutationObserver: class { observe() {} disconnect() {} },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout,
      clearTimeout
    });

    vm.runInContext(nativeUiSource, context);
    return { context, toasts, rpcCalls, mountedKinds, btnRow1, turn2Wrap };
  }

  // 1. chat-flow disabled -> extendedMenu must NOT inject agy-copy-session-md or agy-native-fork
  {
    const h = createHarness({ modules: ['telemetry', 'workspace-nav', 'i18n'] });
    const items = h.context.lHc('conv-hist', {});
    const copySub = items.find(i => i.id === 'copy');
    assert.ok(!copySub.items.some(sub => sub.id === 'agy-copy-session-md'), 'copy-session-md must be gated on chat-flow');
    assert.ok(!items.some(i => i.id === 'agy-native-fork'), 'native-fork must be gated on chat-flow');
    h.context.__agyPowertools.dispose();
  }

  // 2. chat-flow enabled WITHOUT telemetry/workspace-nav + unfocused -> ToastBridge wires notify, host clipboard.write succeeds
  {
    const h = createHarness({ modules: ['chat-flow'], focused: false, hostClipboardReply: { ok: true } });
    assert.ok(h.mountedKinds.includes('toast-bridge'), 'ToastBridge must mount even without telemetry/workspace-nav');
    const items = h.context.lHc('conv-hist', {});
    const copySub = items.find(i => i.id === 'copy');
    const mdItem = copySub.items.find(sub => sub.id === 'agy-copy-session-md');
    assert.ok(mdItem, 'copy-session-md should appear when chat-flow is active');
    mdItem.onClick();
    await new Promise(r => setTimeout(r, 30));
    const clipReq = h.rpcCalls.find(c => c.method === 'clipboard.write');
    assert.ok(clipReq, 'unfocused copy must invoke clipboard.write RPC');
    assert.equal(clipReq.payload.text, '# Hist Chat\n\nBody\n');
    assert.ok(h.toasts.some(t => t.tag === 'agy-copy-md-ok'), 'ToastBridge must deliver success toast');
    h.context.__agyPowertools.dispose();
  }

  // 3. Unfocused + mock host returns {} (not { ok: true }) -> falls back to navigator.clipboard.writeText
  {
    const written = [];
    const h = createHarness({
      modules: ['chat-flow'],
      focused: false,
      hostClipboardReply: {},
      webClipboardImpl: async text => { written.push(text); }
    });
    const mdItem = h.context.lHc('conv-hist', {}).find(i => i.id === 'copy').items.find(s => s.id === 'agy-copy-session-md');
    mdItem.onClick();
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(written, ['# Hist Chat\n\nBody\n']);
    assert.ok(h.toasts.some(t => t.tag === 'agy-copy-md-ok'));
    h.context.__agyPowertools.dispose();
  }

  // 4. Historical multi-response turn mounts ResponseActions once on toolbar1 and does NOT mount on turn2 (no toolbar)
  {
    const h = createHarness({ modules: ['telemetry', 'chat-flow'], focused: true });
    await new Promise(r => setTimeout(r, 40));
    const mountedInRow1 = h.btnRow1.children.filter(c => c.dataset?.agyPowertoolsRoot === 'response-actions');
    const mountedInTurn2 = h.turn2Wrap.querySelectorAll('[data-agy-powertools-root="response-actions"]');
    assert.equal(mountedInRow1.length, 1, 'multi-response turn must mount exactly one ResponseActions in toolbar');
    assert.equal(mountedInTurn2.length, 0, 'turn without toolbar must not match markdown Copy or steal turn 1 toolbar');
    h.context.__agyPowertools.dispose();
  }
});
