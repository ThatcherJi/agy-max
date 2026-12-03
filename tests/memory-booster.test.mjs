import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeProcessTable,
  checkpointIdleConversationWals,
  collectMemorySnapshot,
  inspectConversationWals,
  parsePosixPsOutput,
  parseWindowsCimOutput,
  resetMemoryBoosterStateForTests,
  restartLanguageServerSafely,
  runSafeMemoryBoost,
  setLsCooldownFile
} from '../lib/memory-booster.mjs';
import { registerModule as registerMemoryGuard } from '../packages/memory-guard/service.mjs';
import { pruneDatabaseCache, readDatabase } from '../lib/database.mjs';
import { createSettingsStore, DEFAULT_SETTINGS } from '../lib/settings.mjs';
import { createModuleRegistry } from '../packages/core/module-registry.mjs';
import { buildAllModuleSeeds } from '../scripts/build-seeds.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG_VERSION = JSON.parse(
  await import('node:fs/promises').then(m => m.readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
).version;

let DatabaseSync = null;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite') || createRequire(import.meta.url)('node:sqlite'));
} catch {}

test('analyzeProcessTable separates active Antigravity tree from true orphans and ignores external or persistent SSH processes', () => {
  const psText = [
    '71903     1 258048 13:18:02 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0',
    '71951 71903 677376 13:18:01 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer --renderer-client-id=7',
    '71914 71903 130048 13:18:02 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=gpu-process',
    '71937 71903 477184 13:18:02 /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --override_ide_name antigravity --subclient_type hub',
    '72043 71937  95130 13:17:57 /Applications/Antigravity.app/Contents/Resources/bin/language_server multicall schedule CRON_TZ=Asia/Shanghai 0 12 * * * agentapi new-conversation',
    '72042 71937 154624 13:17:57 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --import=file:///Users/demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs',
    '71999 71937  67584 13:17:58 node /Users/demo/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs',
    // True orphans (PPID=1)
    '50904     1  48538 03-23:27:13 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --import=file:///Users/demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js /Users/demo/.gemini/antigravity/builtin/plugins/swarm/sidecars/swarm_board/main.mjs',
    '41120     1  84992 02-04:11:00 /Applications/Antigravity.app/Contents/Resources/bin/language_server multicall schedule 0 9 * * * agentapi new-conversation',
    // Must NEVER be treated as orphans:
    '88001     1 320000 05-00:00:00 /home/ubuntu/.antigravity-server/bin/language_server --persistent_mode --https_server_port 0',
    '35474     1 665000 14:02:44 node /Users/demo/project/apps/backend/main.js',
    '90255     1 950000 22:10:00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].join('\n');

  const parsed = parsePosixPsOutput(psText);
  assert.equal(parsed.length, 12);

  const report = analyzeProcessTable(parsed, { platform: 'darwin', selfPid: 72042 });
  assert.equal(report.lsPid, 71937);
  assert.equal(report.orphans.length, 2);
  assert.deepEqual(report.orphans.map(o => o.pid).sort((a, b) => a - b), [41120, 50904]);
  assert.ok(report.buckets.rendererMb > 700);
  assert.ok(report.buckets.languageServerMb > 500);
  assert.ok(report.buckets.pluginsMcpMb > 120);
  assert.ok(report.buckets.orphansMb > 120);
  assert.ok(report.totalMb < report.rawRssMb, 'macOS shared framework calibration should be lower than raw RSS sum');
});

test('parseWindowsCimOutput detects cmd.exe wrapped sidecar_sdk orphans when original parent exited', () => {
  const winJson = JSON.stringify([
    {
      ProcessId: 1200,
      ParentProcessId: 400,
      WorkingSetSize: 220 * 1024 * 1024,
      ExecutablePath: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
      CommandLine: '"C:\\Users\\Demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --remote-debugging-port=0'
    },
    {
      ProcessId: 1250,
      ParentProcessId: 1200,
      WorkingSetSize: 410 * 1024 * 1024,
      ExecutablePath: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\Antigravity\\resources\\bin\\language_server_windows_x64.exe',
      CommandLine: 'language_server_windows_x64.exe --standalone --subclient_type hub'
    },
    // Orphaned cmd.exe wrapper whose parent 99999 exited, plus its child Antigravity.exe sidecar
    {
      ProcessId: 37016,
      ParentProcessId: 99999,
      WorkingSetSize: 6 * 1024 * 1024,
      ExecutablePath: 'C:\\Windows\\System32\\cmd.exe',
      CommandLine: 'cmd.exe /c ""C:\\Users\\Demo\\AppData\\Roaming\\Antigravity\\bin\\agy-node.cmd" --import=file:///C:/Users/Demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js"'
    },
    {
      ProcessId: 37088,
      ParentProcessId: 37016,
      WorkingSetSize: 96 * 1024 * 1024,
      ExecutablePath: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
      CommandLine: 'Antigravity.exe --import=file:///C:/Users/Demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs'
    }
  ]);

  const procs = parseWindowsCimOutput(winJson);
  const report = analyzeProcessTable(procs, { platform: 'win32', selfPid: 1299 });
  assert.deepEqual(report.orphans.map(o => o.pid).sort((a, b) => a - b), [37016, 37088]);
  assert.ok(report.topProcesses.some(p => p.pid === 1200), 'quoted Windows Antigravity.exe main must be counted');
});

test('runSafeMemoryBoost reaps verified orphans, checkpoints only idle WALs, and reports honest savings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-mem-boost-'));
  try {
    const convDir = join(dir, 'conversations');
    mkdirSync(convDir, { recursive: true });

    if (DatabaseSync) {
      for (const id of ['active-conv', 'idle-conv']) {
        const dbPath = join(convDir, `${id}.db`);
        const db = new DatabaseSync(dbPath);
        db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x TEXT);');
        const big = 'x'.repeat(32000);
        for (let i = 0; i < 6; i++) {
          db.prepare('INSERT INTO t VALUES (?)').run(big);
        }
        // Close via raw handle without checkpointing? Actually SQLite close() checkpoints if last connection closes!
        // Keep a simulated WAL or write extra bytes to test inspectConversationWals & checkpointing cleanly:
        db.close();
      }
      // Re-create a persistent uncheckpointed WAL scenario using a second connection pattern or synthetic WAL inspection
      const idleDbPath = join(convDir, 'idle-conv.db');
      const idleWalPath = `${idleDbPath}-wal`;
      const dbKeep = new DatabaseSync(idleDbPath);
      dbKeep.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
      for (let i = 0; i < 8; i++) {
        dbKeep.prepare('INSERT INTO t VALUES (?)').run('y'.repeat(24000));
      }
      assert.equal(existsSync(idleWalPath), true);
      const oldTime = new Date(Date.now() - 20 * 60 * 1000);
      utimesSync(idleDbPath, oldTime, oldTime);
      utimesSync(idleWalPath, oldTime, oldTime);

      const walInspect = inspectConversationWals(dir, {
        activeConversationId: 'active-conv',
        minWalBytes: 1024,
        minIdleMs: 5 * 60 * 1000
      });
      assert.equal(walInspect.staleCount, 1);
      assert.equal(walInspect.candidates[0].id, 'idle-conv');
      dbKeep.close();
    }

    let orphanAlive = true;
    const killed = [];
    const listProcesses = async () => {
      const base = [
        { pid: 100, ppid: 1, rssMb: 240, etime: '01:00', cmd: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
        { pid: 101, ppid: 100, rssMb: 520, etime: '01:00', cmd: '/Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --subclient_type hub' }
      ];
      if (orphanAlive) {
        base.push({
          pid: 9090,
          ppid: 1,
          rssMb: 112,
          etime: '12:00',
          cmd: '/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --import=file:///Users/u/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs'
        });
      }
      return base;
    };

    const boost1 = await runSafeMemoryBoost({
      appDir: dir,
      activeConversationId: 'active-conv',
      platform: 'darwin',
      selfPid: 101,
      listProcesses,
      terminateOrphan: async pid => {
        killed.push(pid);
        orphanAlive = false;
        return true;
      },
      onDiscardCaches: async () => ({ consoleCleared: 2, dbCachePruned: 3 }),
      checkpointWals: () => ({ checkpointedCount: 1, reclaimedDiskMb: 4.5 }),
      settleMs: 0
    });

    assert.deepEqual(killed, [9090]);
    assert.equal(boost1.killedOrphansCount, 1);
    assert.equal(boost1.sampledDeltaMb, -112);
    assert.equal(boost1.killedOrphansMb, 112);
    assert.equal(boost1.consoleClearedCount, 2);
    assert.equal(boost1.dbCachePrunedCount, 3);
    assert.equal(boost1.checkpointedWalCount, 1);

    // An unrelated RSS change must stay separate from cleanup counts.
    let scans = 0;
    const boost2 = await runSafeMemoryBoost({
      appDir: dir,
      activeConversationId: 'active-conv',
      platform: 'darwin',
      selfPid: 101,
      listProcesses: async () => (await listProcesses()).map(proc => proc.pid === 100
        ? { ...proc, rssMb: scans++ === 0 ? 440 : 240 }
        : proc),
      terminateOrphan: async () => false,
      checkpointWals: () => ({ checkpointedCount: 0, reclaimedDiskMb: 0 }),
      settleMs: 0
    });
    assert.equal(boost2.sampledDeltaMb, -200);
    assert.equal('freedMb' in boost2, false);
    assert.equal(boost2.killedOrphansCount, 0);
    assert.equal(boost2.reclaimedWalDiskMb, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restartLanguageServerSafely enforces busy lock, SSH guard, and 10-minute cooldown', async () => {
  resetMemoryBoosterStateForTests();
  const listProcesses = async () => [
    { pid: 200, ppid: 1, rssMb: 200, etime: '02:00', cmd: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
    { pid: 205, ppid: 200, rssMb: 2800, etime: '02:00', cmd: '/Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --subclient_type hub' }
  ];

  await assert.rejects(
    () => restartLanguageServerSafely({ isBusy: true, listProcesses, platform: 'darwin', selfPid: 299 }),
    /正在回复中/
  );
  await assert.rejects(
    () => restartLanguageServerSafely({ isRemoteSsh: true, listProcesses, platform: 'darwin', selfPid: 299 }),
    /SSH/
  );

  const signaled = [];
  let scheduledRestart;
  const baseNow = 1_700_000_000_000;
  const attempt = {
    listProcesses, platform: 'darwin', selfPid: 299, now: baseNow,
    signalProcess: pid => signaled.push(pid),
    scheduleRestart: callback => { scheduledRestart = callback; }
  };
  await assert.rejects(() => restartLanguageServerSafely({ ...attempt, checkActivity: async () => true }), /后台任务正在运行/);
  await assert.rejects(() => restartLanguageServerSafely({ ...attempt, checkActivity: async () => null }), /无法确认/);
  await assert.rejects(() => restartLanguageServerSafely({
    ...attempt,
    listProcesses: async () => {
      const procs = await listProcesses();
      return [...procs, { ...procs[1], pid: 301 }];
    }
  }), /多个本地语言管家/);
  assert.equal(scheduledRestart, undefined);
  let busy = false;
  await restartLanguageServerSafely({ ...attempt, checkActivity: async () => busy });
  busy = true;
  await scheduledRestart();
  assert.deepEqual(signaled, [], 'a task starting before the signal cancels the restart');

  const ok = await restartLanguageServerSafely({
    ...attempt, checkActivity: async () => false
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.lsPid, 205);
  assert.equal(ok.beforeLsMb, 2800);
  await scheduledRestart();
  assert.deepEqual(signaled, [205]);

  // Immediate retry within 10m cooldown is rejected
  await assert.rejects(
    () => restartLanguageServerSafely({
      isBusy: false,
      platform: 'darwin',
      selfPid: 299,
      listProcesses,
      scheduleRestart: () => {},
      now: baseNow + 60_000
    }),
    /冷却|分钟后再试/
  );
  resetMemoryBoosterStateForTests();
});

test('language_server restart cooldown survives a sidecar restart via the cooldown file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ls-cooldown-'));
  try {
    resetMemoryBoosterStateForTests();
    setLsCooldownFile(join(dir, 'ls-restart.txt'));
    const listProcesses = async () => [
      { pid: 205, ppid: 1, rssMb: 2800, etime: '02:00', cmd: '/Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --subclient_type hub' }
    ];
    const baseNow = 1_700_000_000_000;
    await restartLanguageServerSafely({ platform: 'darwin', selfPid: 299, listProcesses, scheduleRestart: () => {}, now: baseNow });
    resetMemoryBoosterStateForTests(); // simulates the sidecar process restarting with the language_server
    await assert.rejects(
      () => restartLanguageServerSafely({ platform: 'darwin', selfPid: 299, listProcesses, scheduleRestart: () => {}, now: baseNow + 60_000 }),
      /分钟后再试/
    );
    const snap = await collectMemorySnapshot({ platform: 'darwin', selfPid: 299, listProcesses, now: baseNow + 60_000 });
    assert.equal(snap.canRestartLs, false);
    assert.equal(snap.lsCooldownRemainingMs, 9 * 60_000);
  } finally {
    setLsCooldownFile('');
    resetMemoryBoosterStateForTests();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('memory snapshot RPC coalesces concurrent windows and caches ordinary refreshes', async () => {
  const routes = new Map();
  let dispose;
  await registerMemoryGuard({
    registerRpc(_module, name, handler) { routes.set(name, handler); },
    onUnload(_module, cleanup) { dispose = cleanup; }
  }, { pluginRoot: REPO_ROOT });
  try {
    const read = routes.get('memory.snapshot');
    const [local, remote] = await Promise.all([
      read({ conversationId: 'first', force: true }, { sshKind: 'local' }),
      read({ conversationId: 'second', force: true }, { sshKind: 'ssh' })
    ]);
    assert.equal(local.updatedAtMs, remote.updatedAtMs);
    assert.equal(local.rawRssMb, remote.rawRssMb);
    assert.equal(remote.canRestartLs, false);
    assert.equal((await read({ details: true })).updatedAtMs, local.updatedAtMs);
  } finally {
    dispose();
  }
});

test('pruneDatabaseCache keeps active conversation cached while freeing inactive entries', () => {
  if (!DatabaseSync) return;
  const dir = mkdtempSync(join(tmpdir(), 'agy-db-prune-'));
  try {
    mkdirSync(join(dir, 'conversations'), { recursive: true });
    for (const cid of ['c-keep', 'c-drop-1', 'c-drop-2']) {
      const db = new DatabaseSync(join(dir, 'conversations', `${cid}.db`));
      db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);');
      db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
      db.close();
      assert.ok(readDatabase(dir, cid));
    }
    const removed = pruneDatabaseCache({ appDataDir: dir, keepConversationId: 'c-keep' });
    assert.ok(removed >= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('existing manifest auto-enrolls memory-guard on upgrade unless explicitlyUninstalled', async () => {
  buildAllModuleSeeds(REPO_ROOT);
  const root = mkdtempSync(join(tmpdir(), 'agy-mem-upgrade-'));
  try {
    const home = join(root, 'home');
    const dataDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-max');
    mkdirSync(join(home, '.gemini', 'config', 'plugins'), { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    // Simulate pre-existing manifest from before memory-guard existed
    writeFileSync(join(dataDir, 'modules-manifest.json'), JSON.stringify({
      format: 1,
      initializedVersion: '1.4.4',
      migratedFromLegacy: false,
      installed: ['telemetry', 'chat-flow', 'workspace-nav', 'i18n'],
      explicitlyUninstalled: []
    }));

    const store = createSettingsStore(dataDir);
    const reg1 = createModuleRegistry({
      home,
      pluginRoot: REPO_ROOT,
      dataDir,
      settingsStore: store,
      defaultSettings: DEFAULT_SETTINGS,
      version: PKG_VERSION
    });
    assert.equal(reg1.isActive('memory-guard'), true);

    // If user explicitly uninstalls memory-guard, subsequent restarts respect that choice
    await reg1.uninstallModule('memory-guard', { purgeData: false });
    const reg2 = createModuleRegistry({
      home,
      pluginRoot: REPO_ROOT,
      dataDir,
      settingsStore: store,
      defaultSettings: DEFAULT_SETTINGS,
      version: PKG_VERSION
    });
    assert.equal(reg2.isActive('memory-guard'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('memory-orb client module renders dedicated Memory panel and settings rows cleanly', async () => {
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const code = readFileSync(join(REPO_ROOT, 'packages', 'memory-guard', 'memory-orb.js'), 'utf8');
  const sandbox = { globalThis: {}, setTimeout, clearTimeout, setInterval, clearInterval };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.equal(typeof sandbox.__agyCreateMemoryGuard, 'function');

  const sampleSnap = {
    ok: true,
    totalMb: 2840,
    rawRssMb: 3320,
    tone: 'warm',
    processCount: 24,
    lsPid: 71937,
    lsMb: 1920,
    canRestartLs: true,
    lsCooldownRemainingMs: 0,
    buckets: { rendererMb: 1100, languageServerMb: 1420, pluginsMcpMb: 240, orphansMb: 80 },
    orphans: [{ pid: 50904, rssMb: 80, etime: '03-23:00', label: 'Swarm 面板残留 Sidecar', name: 'swarm_board (sidecar)' }],
    topProcesses: [{ pid: 71951, rssMb: 640, etime: '13:00', role: '界面与内置网页渲染 (Renderer)', name: 'Antigravity Renderer #7' }],
    walSummary: { totalWalFiles: 12, totalWalMb: 28, staleCount: 3, staleWalMb: 14 }
  };

  let trimmed = 0;
  const guard = sandbox.__agyCreateMemoryGuard({
    document: null,
    window: {},
    options: () => ({ enabled: true, memoryOrb: true, memoryOrbMode: 'float', memoryOrbUnit: 'gb', memoryEcoCss: true, memoryAutoCleanConsole: true }),
    hasModule: id => id === 'memory-guard',
    currentId: () => 'conv-1',
    isLanguageServerBusy: () => false,
    uiText: zh => zh,
    trimClientCaches: () => { trimmed++; },
    request: async method => {
      if (method === 'memory.snapshot') return sampleSnap;
      if (method === 'memory.boost') {
        return {
          ok: true,
          sampledDeltaMb: -80,
          killedOrphansCount: 1,
          checkpointedWalCount: 3,
          reclaimedWalDiskMb: 12,
          snapshot: { ...sampleSnap, totalMb: 2760, orphans: [], buckets: { ...sampleSnap.buckets, orphansMb: 0 } }
        };
      }
      return null;
    }
  });

  await guard.refreshSnapshot(true);
  assert.equal(guard.getSnapshot().totalMb, 2840);
  const boostRes = await guard.triggerBoost();
  assert.equal(trimmed, 1);
  assert.equal(boostRes.sampledDeltaMb, -80);
  assert.equal(guard.getSnapshot().orphans.length, 0);

  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat().filter(Boolean) });
  const panelVdom = guard.renderPanel({
    R: {},
    h,
    t: s => s,
    text: zh => zh,
    card: (title, body, right) => h('section', { className: 'pt-card' }, title, right, body),
    Select: props => h('select', props),
    Uy: props => h('button', props),
    TP: (_p, ...ch) => h('div', null, ...ch),
    UP: props => h('div', { 'data-testid': props['data-testid'] }, props.label, props.rightElement),
    XP: props => h('input', props),
    toggle: (key, label) => h('div', { 'data-testid': `agy-setting-row-${key}` }, label)
  });
  const serialized = JSON.stringify(panelVdom);
  assert.match(serialized, /采样占用下降 80 MiB/);
  assert.match(serialized, /回收磁盘 12 MiB/);
  assert.doesNotMatch(serialized, /已释放|释放 80/);
  assert.equal(serialized.includes('agy-memory-panel'), true);
  assert.equal(serialized.includes('agy-memory-panel-boost'), true);
  assert.equal(serialized.includes('agy-memory-top-table'), true);
  assert.equal(serialized.includes('agy-setting-row-memoryOrb'), true);

  guard.dispose();
});

test('native-panels Page mounts the dedicated 内存优化 tab when memory-guard is active and hides it when uninstalled', async () => {
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const prismPanelsSrc = readFileSync(join(REPO_ROOT, 'lib', 'prism-panels.js'), 'utf8');
  const panelsSrc = readFileSync(join(REPO_ROOT, 'lib', 'native-panels.js'), 'utf8');
  const orbSrc = readFileSync(join(REPO_ROOT, 'packages', 'memory-guard', 'memory-orb.js'), 'utf8');

  let hookIdx = 0;
  let stateSlots = [];
  const h = (type, props, ...rawChildren) => {
    const flat = rawChildren.flat(Infinity).filter(v => v !== false && v != null);
    const mergedProps = { ...(props || {}), ...(flat.length ? { children: flat.length === 1 ? flat[0] : flat } : {}) };
    return { type, props: mergedProps, children: flat };
  };
  const R = {
    createElement: h,
    Fragment: 'fragment',
    useState(init) {
      const i = hookIdx++;
      if (!(i in stateSlots)) stateSlots[i] = typeof init === 'function' ? init() : init;
      return [stateSlots[i], v => { stateSlots[i] = typeof v === 'function' ? v(stateSlots[i]) : v; }];
    },
    useEffect() {},
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useRef: v => ({ current: v }),
    useSyncExternalStore: (_sub, get) => get()
  };

  const activeSet = new Set(['telemetry', 'chat-flow', 'workspace-nav', 'i18n', 'memory-guard']);
  let requestedTab = 'memory';

  const ctx = vm.createContext({
    React: R,
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    location: { pathname: '/powertools' },
    Intl,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __agyDashboard: {
      dateRange: () => ({ start: 0, end: 1 }),
      summarizeRequests: () => ({ requests: [], models: [], points: [] }),
      distributionModels: () => [],
      subscriptionIdentity: () => ({ family: 'pro', style: 'pro', label: 'Pro' })
    },
    Uy: p => h('button', p, p.children),
    UP: p => h('div', { 'data-testid': p['data-testid'] }, p.label, p.rightElement),
    TP: p => h('div', null, p.children),
    VP: p => h('section', null, p.title, p.children),
    XP: p => h('input', p),
    dq: p => h('span', p),
    kT: p => h('div', null, p.children),
    lT: p => h('div', null, p.children),
    mT: p => h('div', null, p.children),
    nT: p => h('div', null, p.children),
    Wz: p => h('div', { 'data-testid': 'modal' }, p.children)
  });
  ctx.globalThis = ctx;
  vm.runInContext(prismPanelsSrc, ctx);
  vm.runInContext(orbSrc, ctx);
  vm.runInContext(panelsSrc, ctx);

  const guard = ctx.__agyCreateMemoryGuard({
    document: null,
    window: {},
    options: () => ({ ...DEFAULT_SETTINGS, enabled: true }),
    hasModule: id => activeSet.has(id),
    currentId: () => '',
    isLanguageServerBusy: () => false,
    uiText: zh => zh,
    request: async () => ({ ok: true, totalMb: 1850, rawRssMb: 2200, tone: 'healthy', processCount: 18, buckets: {}, orphans: [], topProcesses: [], walSummary: {} })
  });
  await guard.refreshSnapshot(true);

  const panels = ctx.__agyPanels({
    t: s => s,
    version: PKG_VERSION,
    defaults: DEFAULT_SETTINGS,
    options: () => ({ ...DEFAULT_SETTINGS, enabled: true }),
    hasModuleCenter: true,
    hasModule: id => activeSet.has(id),
    renderMemoryPanel: api => guard.renderPanel(api),
    renderMemorySettings: api => guard.renderSettingsSection(api),
    consumeRequestedTab: () => { const next = requestedTab; requestedTab = ''; return next; },
    modules: () => [],
    loadModules: async () => [],
    loadDashboard: async () => ({}),
    settingsError: () => '',
    state: () => null,
    dashboard: () => ({ requests: [], errors: [], days: [] }),
    capabilities: () => ({}),
    subscribe: () => () => {},
    revision: () => 1
  });

  function renderTree(node) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return String(node || '');
    if (Array.isArray(node)) return node.map(renderTree).join(' ');
    if (typeof node.type === 'function') return renderTree(node.type(node.props || {}));
    return [node.props?.['data-testid'] || '', ...(node.children || []).map(renderTree)].join(' ');
  }

  // 1. Page opens directly on the new 内存优化 tab and renders agy-memory-panel
  hookIdx = 0; stateSlots = [];
  const pageWithMemory = renderTree(h(panels.Page));
  assert.equal(pageWithMemory.includes('内存优化'), true);
  assert.equal(pageWithMemory.includes('agy-memory-panel'), true);
  assert.equal(pageWithMemory.includes('1.81 GB'), true);

  // 2. Settings (telemetry category) includes Memory Booster settings
  hookIdx = 0; stateSlots = [false, 'telemetry'];
  const settingsWithMemory = renderTree(h(panels.Settings));
  assert.equal(settingsWithMemory.includes('agy-setting-row-memoryOrb'), true);
  assert.equal(settingsWithMemory.includes('agy-setting-row-memoryEcoCss'), true);

  // 3. Uninstalling memory-guard hides both the 内存优化 tab and settings rows
  activeSet.delete('memory-guard');
  hookIdx = 0; stateSlots = [];
  const pageWithoutMemory = renderTree(h(panels.Page));
  assert.equal(pageWithoutMemory.includes('内存优化'), false);
  assert.equal(pageWithoutMemory.includes('agy-memory-panel'), false);

  hookIdx = 0; stateSlots = [false, 'telemetry'];
  const settingsWithoutMemory = renderTree(h(panels.Settings));
  assert.equal(settingsWithoutMemory.includes('agy-setting-row-memoryOrb'), false);

  guard.dispose();
});

test('native-panels Page switches to and from 内存优化 without changing PageContent hook count', async () => {
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const prismPanelsSrc = readFileSync(join(REPO_ROOT, 'lib', 'prism-panels.js'), 'utf8');
  const panelsSrc = readFileSync(join(REPO_ROOT, 'lib', 'native-panels.js'), 'utf8');
  const orbSrc = readFileSync(join(REPO_ROOT, 'packages', 'memory-guard', 'memory-orb.js'), 'utf8');

  let currentFiber = null;
  const fibers = new Map();
  const h = (type, props, ...rawChildren) => {
    const flat = rawChildren.flat(Infinity).filter(v => v !== false && v != null);
    return { type, props: props || {}, children: flat };
  };
  const nextHook = kind => {
    const f = currentFiber;
    const i = f.idx++;
    if (f.mounted) {
      if (i >= f.hooks.length) throw new Error(`Rendered more hooks than during the previous render (${kind} at #${i} in ${f.name})`);
      if (f.hooks[i].kind !== kind) throw new Error(`Hook order mismatch at #${i}: ${f.hooks[i].kind} vs ${kind}`);
    } else {
      f.hooks.push({ kind, val: undefined });
    }
    return f.hooks[i];
  };
  const R = {
    createElement: h,
    Fragment: 'fragment',
    useState(init) {
      const slot = nextHook('useState');
      if (!currentFiber.mounted) slot.val = typeof init === 'function' ? init() : init;
      return [slot.val, v => { slot.val = typeof v === 'function' ? v(slot.val) : v; }];
    },
    useEffect() { nextHook('useEffect'); },
    useMemo(fn) { nextHook('useMemo'); return fn(); },
    useCallback(fn) { nextHook('useCallback'); return fn; },
    useRef(v) { const s = nextHook('useRef'); if (!currentFiber.mounted) s.val = { current: v }; return s.val; },
    useSyncExternalStore(_sub, get) { nextHook('useSyncExternalStore'); return get(); }
  };
  function renderComp(key, Comp, props = {}) {
    let f = fibers.get(key);
    if (!f) { f = { name: Comp.name || key, hooks: [], idx: 0, mounted: false }; fibers.set(key, f); }
    f.idx = 0;
    const prev = currentFiber;
    currentFiber = f;
    try {
      const out = Comp(props);
      if (f.mounted && f.idx < f.hooks.length) {
        throw new Error(`Rendered fewer hooks than expected (${f.idx} vs ${f.hooks.length} in ${f.name})`);
      }
      f.mounted = true;
      return out;
    } finally {
      currentFiber = prev;
    }
  }
  function findTabSetter(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.props?.testId === 'agy-page-tabs') return node.props.onChange;
    for (const c of node.children || []) {
      const found = findTabSetter(c);
      if (found) return found;
    }
    return null;
  }

  const ctx = vm.createContext({
    React: R,
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    location: { pathname: '/powertools' },
    Intl, setTimeout, clearTimeout, setInterval, clearInterval,
    __agyDashboard: {
      dateRange: () => ({ start: 0, end: 1 }),
      summarizeRequests: () => ({ requests: [], models: [], points: [] }),
      distributionModels: () => [],
      subscriptionIdentity: () => ({ family: 'pro', style: 'pro', label: 'Pro' })
    },
    Uy: p => h('button', p, p.children),
    UP: p => h('div', p),
    TP: p => h('div', null, p.children),
    VP: p => h('section', null, p.children),
    XP: p => h('input', p),
    dq: p => h('span', p),
    kT: p => h('div', null, p.children),
    lT: p => h('div', null, p.children),
    mT: p => h('div', null, p.children),
    nT: p => h('div', null, p.children),
    Wz: p => h('div', null, p.children)
  });
  ctx.globalThis = ctx;
  vm.runInContext(prismPanelsSrc, ctx);
  vm.runInContext(orbSrc, ctx);
  vm.runInContext(panelsSrc, ctx);

  const activeSet = new Set(['telemetry', 'chat-flow', 'workspace-nav', 'i18n', 'memory-guard']);
  const guard = ctx.__agyCreateMemoryGuard({
    document: null,
    window: {},
    options: () => ({ ...DEFAULT_SETTINGS, enabled: true }),
    hasModule: id => activeSet.has(id),
    currentId: () => '',
    isLanguageServerBusy: () => false,
    uiText: zh => zh,
    request: async () => ({ ok: true, totalMb: 2100, rawRssMb: 2400, tone: 'healthy', processCount: 16, buckets: {}, orphans: [], topProcesses: [], walSummary: {} })
  });

  let requestedTab = 'overview';
  const panels = ctx.__agyPanels({
    t: s => s,
    version: PKG_VERSION,
    defaults: DEFAULT_SETTINGS,
    options: () => ({ ...DEFAULT_SETTINGS, enabled: true }),
    hasModuleCenter: true,
    hasModule: id => activeSet.has(id),
    renderMemoryPanel: api => guard.renderPanel(api),
    renderMemorySettings: api => guard.renderSettingsSection(api),
    consumeRequestedTab: () => { const next = requestedTab; requestedTab = ''; return next; },
    modules: () => [],
    loadModules: async () => [],
    loadDashboard: async () => ({}),
    settingsError: () => '',
    state: () => null,
    dashboard: () => ({ requests: [], errors: [], days: [] }),
    capabilities: () => ({}),
    subscribe: () => () => {},
    revision: () => 1
  });

  const pageTree = renderComp('Page', panels.Page, {});
  const PageContent = pageTree.children[0].type;

  // Switching overview -> settings -> memory -> overview must keep PageContent's hook count constant
  const firstRender = renderComp('PageContent', PageContent, { active: true });
  const baseHooks = fibers.get('PageContent').hooks.length;
  const setTab = findTabSetter(firstRender);
  assert.equal(typeof setTab, 'function');

  setTab('settings');
  renderComp('PageContent', PageContent, { active: true });
  setTab('memory');
  const memoryTree = renderComp('PageContent', PageContent, { active: true });
  assert.equal(fibers.get('PageContent').hooks.length, baseHooks);
  // The memory panel must be mounted as its own React component element so its useEffect runs inside its own fiber
  const bodyEl = memoryTree.children.find(c => c?.props?.className === 'pt-body');
  assert.equal(typeof bodyEl?.children?.[0]?.type, 'function');
  const memPanelTree = renderComp('MemoryPanel', bodyEl.children[0].type, bodyEl.children[0].props);
  assert.equal(memPanelTree?.props?.['data-testid'], 'agy-memory-panel');

  setTab('overview');
  renderComp('PageContent', PageContent, { active: true });
  assert.equal(fibers.get('PageContent').hooks.length, baseHooks);

  // Fresh mount directly on memory tab -> switch to overview must also keep hook count constant
  fibers.delete('PageContent');
  requestedTab = 'memory';
  const memFirst = renderComp('PageContent', PageContent, { active: true });
  const setTabFromMem = findTabSetter(memFirst);
  setTabFromMem('overview');
  renderComp('PageContent', PageContent, { active: true });

  guard.dispose();
});

test('memory-orb marks injected DOM roots and avoids redundant DOM mutations or rAF wakeups on no-op sync', async () => {
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const orbSrc = readFileSync(join(REPO_ROOT, 'packages', 'memory-guard', 'memory-orb.js'), 'utf8');

  let textWrites = 0;
  let titleWrites = 0;
  let attrWrites = 0;
  let rafCallbacks = [];
  let rafCalls = 0;
  let sampleCount = 0;
  const timers = new Map();
  const docEvents = new Map();
  const options = { ...DEFAULT_SETTINGS, enabled: true, memoryOrb: true, memoryOrbMode: 'float' };

  function makeEl(tag) {
    let _text = '';
    let _title = '';
    const attrs = new Map();
    const styleProps = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {
        display: '',
        left: '',
        top: '',
        background: '',
        setProperty(k, v) { styleProps.set(k, v); },
        removeProperty(k) { styleProps.delete(k); }
      },
      children: [],
      parentElement: null,
      get textContent() { return _text; },
      set textContent(v) { textWrites++; _text = String(v); },
      get title() { return _title; },
      set title(v) { titleWrites++; _title = String(v); },
      setAttribute(k, v) { attrWrites++; attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrWrites++; attrs.delete(k); },
      appendChild(c) { c.parentElement = el; el.children.push(c); return c; },
      insertBefore(c) { c.parentElement = el; el.children.unshift(c); return c; },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      remove() {}
    };
    return el;
  }

  const body = makeEl('body');
  const head = makeEl('head');
  const documentElement = makeEl('html');
  const doc = {
    body,
    head,
    documentElement,
    visibilityState: 'visible',
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    querySelector: () => null,
    addEventListener(event, handler) { docEvents.set(event, handler); },
    removeEventListener(event) { docEvents.delete(event); }
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) {
      rafCalls++;
      rafCallbacks.push(fn);
      return rafCalls;
    },
    cancelAnimationFrame() { rafCallbacks = []; }
  };

  const ctx = vm.createContext({
    document: doc,
    window: win,
    location: { pathname: '/c/conv-1' },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    setInterval(handler, delay) { timers.set(handler, delay); return handler; },
    clearInterval(handler) { timers.delete(handler); }
  });
  ctx.globalThis = ctx;
  vm.runInContext(orbSrc, ctx);

  const guard = ctx.__agyCreateMemoryGuard({
    document: doc,
    window: win,
    options: () => options,
    hasModule: () => true,
    currentId: () => 'conv-1',
    isLanguageServerBusy: () => false,
    uiText: zh => zh,
    request: async () => (++sampleCount, {
      ok: true,
      updatedAtMs: 1000,
      totalMb: 3200,
      rawRssMb: 3500,
      tone: 'warm',
      processCount: 24,
      buckets: {},
      orphans: [],
      topProcesses: [],
      walSummary: {}
    })
  });

  guard.sync();
  await guard.refreshSnapshot(true);
  assert.equal(sampleCount, 1, 'manual and scheduled refresh share the in-flight request');
  assert.deepEqual([...timers.values()], [60_000]);

  // Let initial wave settle to 0% CPU
  let steps = 0;
  while (rafCallbacks.length && steps++ < 400) {
    const batch = rafCallbacks.splice(0);
    for (const fn of batch) fn();
  }
  assert.equal(rafCallbacks.length, 0, 'wave animation should settle to idle');

  // All floating roots must carry data-agy-powertools-root so MutationObserver ignores them
  for (const testId of ['agy-memory-orb', 'agy-memory-toast', 'agy-memory-popover']) {
    const el = body.children.find(c => c.dataset.testid === testId);
    assert.ok(el, `missing ${testId}`);
    assert.equal(el.getAttribute('data-agy-powertools-root'), 'memory-guard');
  }

  // A no-op sync() (as invoked by native-ui mount()) must perform zero DOM writes and zero rAF wakeups
  textWrites = 0;
  titleWrites = 0;
  attrWrites = 0;
  rafCalls = 0;
  guard.sync();
  assert.equal(textWrites, 0);
  assert.equal(titleWrites, 0);
  assert.equal(attrWrites, 0);
  assert.equal(rafCalls, 0);

  options.memoryOrb = false;
  guard.sync();
  assert.equal(timers.size, 0);
  assert.equal(sampleCount, 1);
  let closePanel;
  guard.renderPanel({
    active: true,
    R: { useEffect(effect) { closePanel = effect(); } },
    h: () => null, t: s => s, text: zh => zh, card: () => null
  });
  await guard.refreshSnapshot();
  assert.deepEqual([...timers.values()], [15_000]);
  assert.equal(sampleCount, 2, 'opening the panel refreshes immediately with the indicator hidden');
  doc.visibilityState = 'hidden';
  docEvents.get('visibilitychange')();
  assert.equal(timers.size, 0);
  doc.visibilityState = 'visible';
  docEvents.get('visibilitychange')();
  await guard.refreshSnapshot();
  assert.deepEqual([...timers.values()], [15_000]);
  assert.equal(sampleCount, 3);
  closePanel();
  assert.equal(timers.size, 0);

  guard.dispose();
  assert.equal(docEvents.has('visibilitychange'), false);
});
