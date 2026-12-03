import { execFile as execFileCb } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const defaultExecFile = promisify(execFileCb);

let DatabaseSync = null;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
    || (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
      ? createRequire(import.meta.url)('node:sqlite')
      : (typeof require === 'function' ? require('node:sqlite') : {})));
} catch { /* Older Node runtimes skip SQLite WAL checkpointing gracefully. */ }

export const LS_RESTART_COOLDOWN_MS = 10 * 60 * 1000;
export const STALE_WAL_MIN_BYTES = 1024 * 1024;
export const STALE_WAL_IDLE_MS = 5 * 60 * 1000;
export const HEALTHY_CAP_MB = 5500;
const LS_RESTART_MIN_MB = 600;
export const WARM_THRESHOLD_MB = 2200;
export const BLOATED_THRESHOLD_MB = 4000;

let lastLsRestartAtMs = 0;
// Killing the hub language_server also restarts this sidecar, so the cooldown must survive on disk.
let lsCooldownFile = '';

export function setLsCooldownFile(path = '') {
  lsCooldownFile = path;
}

export function resetMemoryBoosterStateForTests() {
  lastLsRestartAtMs = 0;
}

function lsCooldownRemainingMs(now) {
  let last = lastLsRestartAtMs;
  if (lsCooldownFile) {
    try { last = Math.max(last, Number(readFileSync(lsCooldownFile, 'utf8')) || 0); } catch {}
  }
  return Math.min(LS_RESTART_COOLDOWN_MS, Math.max(0, LS_RESTART_COOLDOWN_MS - (now - last)));
}

export function parsePosixPsOutput(stdout = '') {
  const list = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const m = rawLine.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const rssKb = Number(m[3]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    list.push({
      pid,
      ppid: Number.isInteger(ppid) ? ppid : 0,
      rssMb: Math.max(0, rssKb / 1024),
      etime: m[4] || '',
      cmd: (m[5] || '').trim()
    });
  }
  return list;
}

export function parseWindowsCimOutput(stdout = '') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const list = [];
  for (const row of rows) {
    const pid = Number(row?.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const ppid = Number(row?.ParentProcessId) || 0;
    const wsBytes = Number(row?.WorkingSetSize) || 0;
    const exe = String(row?.ExecutablePath || '').trim();
    const cmd = String(row?.CommandLine || exe || '').trim();
    if (!cmd) continue;
    list.push({
      pid,
      ppid,
      rssMb: Math.max(0, wsBytes / (1024 * 1024)),
      etime: '',
      cmd
    });
  }
  return list;
}

export async function listSystemProcesses({
  platform = process.platform,
  execFile = defaultExecFile,
  env = process.env
} = {}) {
  if (platform === 'win32') {
    const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
    const { stdout } = await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 5000,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
      env
    });
    return parseWindowsCimOutput(stdout);
  }
  const { stdout } = await execFile('ps', ['-axo', 'pid=,ppid=,rss=,etime=,command='], {
    timeout: 3500,
    maxBuffer: 12 * 1024 * 1024,
    env: { ...env, LC_ALL: 'C' }
  });
  return parsePosixPsOutput(stdout);
}

function normalizeCmd(cmd) {
  return String(cmd || '').replace(/\\/g, '/');
}

function isElectronMainCmd(cmd) {
  const norm = normalizeCmd(cmd);
  const lower = norm.toLowerCase();
  if (lower.includes('--type=') || lower.includes('sidecar_sdk') || lower.includes('shipit')) return false;
  if (norm.includes('/Antigravity.app/Contents/MacOS/Antigravity')) return true;
  if (/\/antigravity(?:\.exe)?(?:["\s]|$)/i.test(norm) && !lower.includes('antigravity-cli') && !lower.includes('language_server')) {
    return true;
  }
  return false;
}

function isHubLanguageServerCmd(cmd) {
  const norm = normalizeCmd(cmd);
  const lower = norm.toLowerCase();
  if (!lower.includes('language_server')) return false;
  if (lower.includes('multicall') || lower.includes('--persistent_mode') || lower.includes('-persistent_mode')) return false;
  return lower.includes('--subclient_type hub') || lower.includes('--override_ide_name antigravity');
}

function isPersistentRemoteLsCmd(cmd) {
  const lower = normalizeCmd(cmd).toLowerCase();
  return lower.includes('language_server') && (lower.includes('--persistent_mode') || lower.includes('-persistent_mode'));
}

function classifyOrphanSignature(cmd) {
  const norm = normalizeCmd(cmd);
  const lower = norm.toLowerCase();
  if (isPersistentRemoteLsCmd(norm)) return null;
  if (lower.includes('sidecar_sdk/register_loader.js') || (lower.includes('agy-node.cmd') && lower.includes('sidecar_sdk'))) {
    let detail = '插件 Sidecar';
    if (lower.includes('swarm_board')) detail = 'Swarm 面板残留 Sidecar';
    else if (lower.includes('agy-max')) detail = 'Antigravity Max 旧残留 Sidecar';
    return { role: 'orphan-sidecar', label: detail };
  }
  if (lower.includes('language_server') && lower.includes('multicall') && lower.includes('schedule')) {
    return { role: 'orphan-schedule', label: '旧会话残留定时任务进程' };
  }
  if (
    lower.includes('/.gemini/config/plugins/')
    || lower.includes('/.gemini/antigravity/plugin_data/')
  ) {
    if (lower.includes('mcp') || lower.includes('context-provider') || lower.includes('sidecar')) {
      return { role: 'orphan-plugin', label: '无主插件 / MCP 残留进程' };
    }
  }
  return null;
}

function classifyActiveProcess(p, { isFirstElectronProc = false, platform = process.platform } = {}) {
  const norm = normalizeCmd(p.cmd);
  const lower = norm.toLowerCase();

  let bucket = 'pluginsMcp';
  let role = '后台辅助进程';
  let isElectronFamily = false;

  if (lower.includes('sidecar_sdk/register_loader.js')) {
    bucket = 'pluginsMcp';
    role = lower.includes('swarm_board') ? 'Swarm Sidecar' : '插件 Sidecar';
    isElectronFamily = lower.includes('antigravity helper') || lower.includes('antigravity.exe');
  } else if (lower.includes('language_server')) {
    bucket = 'languageServer';
    role = lower.includes('multicall') ? '自动化定时守护 (schedule)' : '核心语言管家 (language_server)';
  } else if (lower.includes('--type=renderer')) {
    bucket = 'renderer';
    role = '界面与内置网页渲染 (Renderer)';
    isElectronFamily = true;
  } else if (lower.includes('--type=gpu-process')) {
    bucket = 'renderer';
    role = '图形合成加速 (GPU)';
    isElectronFamily = true;
  } else if (lower.includes('--type=utility')) {
    bucket = 'renderer';
    role = '网络与媒体服务 (Utility)';
    isElectronFamily = true;
  } else if (isElectronMainCmd(norm)) {
    bucket = 'renderer';
    role = '桌面端主进程 (Electron Main)';
    isElectronFamily = true;
  } else if (lower.includes('mcp') || lower.includes('context-provider') || lower.includes('magpie')) {
    bucket = 'pluginsMcp';
    role = 'MCP 工具服务';
  }

  // macOS ps RSS counts shared Chromium Framework pages on every Electron helper;
  // deduct a conservative shared baseline on extra helpers so total aligns with Activity Monitor Memory.
  let calibratedMb = p.rssMb;
  if (platform === 'darwin' && isElectronFamily && !isFirstElectronProc) {
    calibratedMb = Math.max(Math.min(p.rssMb, 14), Math.max(p.rssMb - 46, p.rssMb * 0.68));
  }

  return { bucket, role, calibratedMb };
}

function summarizeCmdName(cmd) {
  const norm = normalizeCmd(cmd).trim();
  if (!norm) return 'process';
  if (norm.includes('swarm_board')) return 'swarm_board (sidecar)';
  if (norm.includes('agy-max') && norm.includes('inspector')) return 'agy-max/inspector (sidecar)';
  if (norm.includes('sidecar_sdk')) return 'plugin sidecar';
  if (norm.includes('language_server') && norm.includes('multicall')) return 'language_server (schedule)';
  if (norm.includes('language_server')) return 'language_server (hub)';
  if (norm.includes('--type=renderer')) {
    const idMatch = norm.match(/--renderer-client-id=(\d+)/);
    return idMatch ? `Antigravity Renderer #${idMatch[1]}` : 'Antigravity Renderer';
  }
  if (norm.includes('--type=gpu-process')) return 'Antigravity GPU';
  if (norm.includes('--type=utility')) {
    const sub = norm.match(/--utility-sub-type=([A-Za-z0-9_.]+)/)?.[1]?.split('.').pop() || 'Utility';
    return `Antigravity ${sub}`;
  }
  if (isElectronMainCmd(norm)) return 'Antigravity Main';
  const mcpMatch = norm.match(/([A-Za-z0-9_-]*mcp[A-Za-z0-9_-]*|agy-fast|magpie\s+mcp\s+\S+|gdrive[^\s]*)/i);
  if (mcpMatch) return mcpMatch[1];
  const firstToken = norm.split(/\s+/)[0] || norm;
  return firstToken.split('/').pop() || firstToken;
}

export function analyzeProcessTable(processes, {
  platform = process.platform,
  selfPid = process.pid
} = {}) {
  const byPid = new Map();
  const children = new Map();
  for (const p of processes || []) {
    byPid.set(p.pid, p);
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p.pid);
  }

  const protectedAncestors = new Set();
  let cursor = selfPid;
  let guard = 0;
  while (cursor && cursor > 1 && guard++ < 32) {
    protectedAncestors.add(cursor);
    const proc = byPid.get(cursor);
    if (!proc || proc.ppid === cursor) break;
    cursor = proc.ppid;
  }

  const activeRoots = new Set();
  for (const p of byPid.values()) {
    if (isElectronMainCmd(p.cmd) || isHubLanguageServerCmd(p.cmd)) {
      activeRoots.add(p.pid);
    }
  }
  // If launched in an environment where only ancestor language_server is visible, anchor at highest Antigravity ancestor.
  for (const ancPid of protectedAncestors) {
    const anc = byPid.get(ancPid);
    if (anc && (isElectronMainCmd(anc.cmd) || isHubLanguageServerCmd(anc.cmd))) {
      activeRoots.add(anc.pid);
    }
  }

  const activeTreePids = new Set();
  const queue = [...activeRoots];
  while (queue.length > 0) {
    const cur = queue.pop();
    if (activeTreePids.has(cur)) continue;
    activeTreePids.add(cur);
    for (const ch of children.get(cur) || []) {
      if (!activeTreePids.has(ch)) queue.push(ch);
    }
  }

  // Exclude short-lived self inspection child commands (`ps`, `powershell`) from inflating pluginsMcp bucket.
  const transientSelfChildren = new Set();
  if (activeTreePids.has(selfPid)) {
    for (const ch of children.get(selfPid) || []) {
      const chProc = byPid.get(ch);
      if (chProc && /^(?:ps|powershell)/i.test(summarizeCmdName(chProc.cmd))) {
        transientSelfChildren.add(ch);
      }
    }
  }

  const orphans = [];
  const orphanPids = new Set();

  for (const p of byPid.values()) {
    if (activeTreePids.has(p.pid) || protectedAncestors.has(p.pid) || p.pid === selfPid) continue;
    const sig = classifyOrphanSignature(p.cmd);
    if (!sig) continue;

    const parentProc = byPid.get(p.ppid);
    const parentDeadOrInit = p.ppid <= 1 || !parentProc;
    const parentIsOrphanCmdWrapper = Boolean(
      platform === 'win32'
      && parentProc
      && !activeTreePids.has(parentProc.pid)
      && (parentProc.ppid <= 1 || !byPid.has(parentProc.ppid))
      && /cmd\.exe/i.test(parentProc.cmd)
    );

    if (parentDeadOrInit || parentIsOrphanCmdWrapper) {
      orphanPids.add(p.pid);
      orphans.push({
        pid: p.pid,
        ppid: p.ppid,
        rssMb: +p.rssMb.toFixed(1),
        etime: p.etime || '',
        role: sig.role,
        label: sig.label,
        name: summarizeCmdName(p.cmd)
      });
    }
  }

  const buckets = {
    rendererMb: 0,
    languageServerMb: 0,
    pluginsMcpMb: 0,
    orphansMb: 0
  };

  let rawRssMb = 0;
  let calibratedActiveMb = 0;
  let seenFirstElectron = false;
  let hubLsProc = null;
  const activeDetailed = [];

  const sortedActivePids = [...activeTreePids]
    .filter(pid => !transientSelfChildren.has(pid) && byPid.has(pid))
    .sort((a, b) => (byPid.get(b)?.rssMb || 0) - (byPid.get(a)?.rssMb || 0));

  for (const pid of sortedActivePids) {
    const p = byPid.get(pid);
    const isMain = isElectronMainCmd(p.cmd);
    const isFirstElec = !seenFirstElectron && (isMain || normalizeCmd(p.cmd).toLowerCase().includes('antigravity'));
    if (isFirstElec) seenFirstElectron = true;

    const info = classifyActiveProcess(p, { isFirstElectronProc: isFirstElec, platform });
    rawRssMb += p.rssMb;
    calibratedActiveMb += info.calibratedMb;

    if (info.bucket === 'renderer') buckets.rendererMb += info.calibratedMb;
    else if (info.bucket === 'languageServer') buckets.languageServerMb += info.calibratedMb;
    else buckets.pluginsMcpMb += info.calibratedMb;

    if (!hubLsProc && isHubLanguageServerCmd(p.cmd)) {
      hubLsProc = p;
    }

    activeDetailed.push({
      pid: p.pid,
      ppid: p.ppid,
      rssMb: +info.calibratedMb.toFixed(1),
      rawRssMb: +p.rssMb.toFixed(1),
      etime: p.etime || '',
      bucket: info.bucket,
      role: info.role,
      name: summarizeCmdName(p.cmd)
    });
  }

  for (const orph of orphans) {
    buckets.orphansMb += orph.rssMb;
    rawRssMb += orph.rssMb;
  }
  orphans.sort((a, b) => b.rssMb - a.rssMb);

  const totalMb = +(calibratedActiveMb + buckets.orphansMb).toFixed(1);
  let tone = 'healthy';
  if (totalMb >= BLOATED_THRESHOLD_MB || orphans.length >= 2) tone = 'bloated';
  else if (totalMb >= WARM_THRESHOLD_MB || orphans.length > 0) tone = 'warm';

  return {
    totalMb,
    rawRssMb: +rawRssMb.toFixed(1),
    healthyCapMb: HEALTHY_CAP_MB,
    tone,
    processCount: activeDetailed.length + orphans.length,
    activeProcessCount: activeDetailed.length,
    buckets: {
      rendererMb: +buckets.rendererMb.toFixed(1),
      languageServerMb: +buckets.languageServerMb.toFixed(1),
      pluginsMcpMb: +buckets.pluginsMcpMb.toFixed(1),
      orphansMb: +buckets.orphansMb.toFixed(1)
    },
    orphans,
    topProcesses: activeDetailed.slice(0, 10),
    lsPid: hubLsProc?.pid || 0,
    lsMb: hubLsProc ? +hubLsProc.rssMb.toFixed(1) : 0
  };
}

export function inspectConversationWals(appDir, {
  activeConversationId = '',
  now = Date.now(),
  minWalBytes = STALE_WAL_MIN_BYTES,
  minIdleMs = STALE_WAL_IDLE_MS
} = {}) {
  const convDir = appDir ? join(appDir, 'conversations') : '';
  if (!convDir || !existsSync(convDir)) {
    return { totalWalFiles: 0, totalWalMb: 0, staleCount: 0, staleWalMb: 0, candidates: [] };
  }
  let entries = [];
  try {
    entries = readdirSync(convDir);
  } catch {
    return { totalWalFiles: 0, totalWalMb: 0, staleCount: 0, staleWalMb: 0, candidates: [] };
  }

  let totalWalFiles = 0;
  let totalWalBytes = 0;
  let staleBytes = 0;
  const candidates = [];

  for (const name of entries) {
    if (!name.endsWith('.db-wal')) continue;
    const id = name.slice(0, -7);
    if (!/^[\w-]+$/.test(id)) continue;
    const walPath = join(convDir, name);
    const dbPath = join(convDir, `${id}.db`);
    try {
      const walStat = statSync(walPath);
      if (!walStat.isFile() || walStat.size <= 0) continue;
      totalWalFiles++;
      totalWalBytes += walStat.size;
      if (id === activeConversationId) continue;
      if (walStat.size < minWalBytes) continue;
      const dbStat = existsSync(dbPath) ? statSync(dbPath) : null;
      if (!dbStat || !dbStat.isFile()) continue;
      const newestMtime = Math.max(walStat.mtimeMs || 0, dbStat.mtimeMs || 0);
      if (now - newestMtime < minIdleMs) continue;
      staleBytes += walStat.size;
      candidates.push({ id, dbPath, walPath, walBytes: walStat.size });
    } catch {}
  }

  candidates.sort((a, b) => b.walBytes - a.walBytes);
  return {
    totalWalFiles,
    totalWalMb: +(totalWalBytes / (1024 * 1024)).toFixed(1),
    staleCount: candidates.length,
    staleWalMb: +(staleBytes / (1024 * 1024)).toFixed(1),
    candidates
  };
}

export function checkpointIdleConversationWals(appDir, {
  activeConversationId = '',
  now = Date.now(),
  maxFiles = 24,
  minWalBytes = STALE_WAL_MIN_BYTES,
  minIdleMs = STALE_WAL_IDLE_MS,
  openSqlite = DatabaseSync ? path => new DatabaseSync(path) : null
} = {}) {
  const summary = inspectConversationWals(appDir, { activeConversationId, now, minWalBytes, minIdleMs });
  if (!openSqlite || !summary.candidates.length) {
    return { checkpointedCount: 0, reclaimedDiskMb: 0 };
  }
  let checkpointedCount = 0;
  let reclaimedBytes = 0;

  for (const item of summary.candidates.slice(0, maxFiles)) {
    let db = null;
    try {
      db = openSqlite(item.dbPath);
      db.exec('PRAGMA busy_timeout = 40;');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();
      db = null;
      const afterBytes = existsSync(item.walPath) ? statSync(item.walPath).size : 0;
      if (afterBytes < item.walBytes) {
        checkpointedCount++;
        reclaimedBytes += (item.walBytes - afterBytes);
      }
    } catch {
      try { db?.close?.(); } catch {}
    }
  }

  return {
    checkpointedCount,
    reclaimedDiskMb: +(reclaimedBytes / (1024 * 1024)).toFixed(1)
  };
}

export async function collectMemoryResources({
  appDir = '',
  platform = process.platform,
  selfPid = process.pid,
  listProcesses = () => listSystemProcesses({ platform }),
  now = Date.now()
} = {}) {
  const procs = await listProcesses();
  const analyzed = analyzeProcessTable(procs, { platform, selfPid });
  const walInfo = inspectConversationWals(appDir, { now });
  return { analyzed, walInfo, updatedAtMs: now };
}

export async function collectMemorySnapshot({
  activeConversationId = '',
  isRemoteSsh = false,
  now = Date.now(),
  resources,
  ...scanOptions
} = {}) {
  const { analyzed, walInfo, updatedAtMs } = resources ?? await collectMemoryResources({ ...scanOptions, now });
  const activeWal = activeConversationId && walInfo.candidates.find(item => item.id === activeConversationId);
  const staleWalBytes = walInfo.candidates.reduce((bytes, item) => bytes + item.walBytes, 0) - (activeWal?.walBytes || 0);
  const cooldownRemainingMs = lsCooldownRemainingMs(now);

  return {
    ok: true,
    updatedAtMs,
    ...analyzed,
    walSummary: {
      totalWalFiles: walInfo.totalWalFiles,
      totalWalMb: walInfo.totalWalMb,
      staleCount: walInfo.staleCount - Number(Boolean(activeWal)),
      staleWalMb: +(staleWalBytes / (1024 * 1024)).toFixed(1)
    },
    canRestartLs: Boolean(!isRemoteSsh && analyzed.lsPid > 0 && analyzed.lsMb >= LS_RESTART_MIN_MB && cooldownRemainingMs === 0),
    lsCooldownRemainingMs: cooldownRemainingMs
  };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function terminateOrphanProcess(pid, {
  platform = process.platform,
  execFile = defaultExecFile,
  killFn = process.kill.bind(process)
} = {}) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (platform === 'win32') {
    try {
      await execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 3000, windowsHide: true });
      return true;
    } catch {
      try { killFn(pid, 'SIGTERM'); return true; } catch { return false; }
    }
  }
  try {
    killFn(pid, 'SIGTERM');
  } catch (err) {
    return err?.code === 'ESRCH';
  }
  await sleep(160);
  try {
    killFn(pid, 0);
    killFn(pid, 'SIGKILL');
  } catch {}
  return true;
}

export async function runSafeMemoryBoost({
  appDir = '',
  activeConversationId = '',
  platform = process.platform,
  selfPid = process.pid,
  isRemoteSsh = false,
  listProcesses = () => listSystemProcesses({ platform }),
  terminateOrphan = pid => terminateOrphanProcess(pid, { platform }),
  onDiscardCaches = null,
  checkpointWals = opts => checkpointIdleConversationWals(appDir, opts),
  settleMs = 240,
  now = () => Date.now()
} = {}) {
  const before = await collectMemorySnapshot({
    appDir,
    activeConversationId,
    platform,
    selfPid,
    isRemoteSsh,
    listProcesses,
    now: now()
  });

  let killedOrphansCount = 0;
  let killedOrphansMb = 0;
  for (const orphan of before.orphans) {
    const ok = await terminateOrphan(orphan.pid);
    if (ok) {
      killedOrphansCount++;
      killedOrphansMb += orphan.rssMb;
    }
  }

  let cachesResult = { consoleCleared: 0, dbCachePruned: 0 };
  if (typeof onDiscardCaches === 'function') {
    try {
      cachesResult = { ...cachesResult, ...(await onDiscardCaches({ activeConversationId })) };
    } catch {}
  }

  const walResult = checkpointWals({ activeConversationId, now: now() });

  if (settleMs > 0) await sleep(settleMs);

  const after = await collectMemorySnapshot({
    appDir,
    activeConversationId,
    platform,
    selfPid,
    isRemoteSsh,
    listProcesses,
    now: now()
  });

  const sampledDeltaMb = +(after.totalMb - before.totalMb).toFixed(1);

  return {
    ok: true,
    sampledDeltaMb,
    killedOrphansCount,
    killedOrphansMb: +killedOrphansMb.toFixed(1),
    checkpointedWalCount: walResult.checkpointedCount || 0,
    reclaimedWalDiskMb: walResult.reclaimedDiskMb || 0,
    consoleClearedCount: cachesResult.consoleCleared || 0,
    dbCachePrunedCount: cachesResult.dbCachePruned || 0,
    beforeTotalMb: before.totalMb,
    afterTotalMb: after.totalMb,
    snapshot: after
  };
}

export async function restartLanguageServerSafely({
  isBusy = false,
  checkActivity,
  isRemoteSsh = false,
  platform = process.platform,
  selfPid = process.pid,
  listProcesses = () => listSystemProcesses({ platform }),
  signalProcess = pid => process.kill(pid, 'SIGTERM'),
  scheduleRestart = restart => setTimeout(restart, 160).unref(),
  now = Date.now()
} = {}) {
  if (isRemoteSsh) {
    throw new Error('SSH 远端环境不支持热重启本地语言服务');
  }
  if (isBusy) {
    throw new Error('当前有 AI 会话正在回复中，请等本轮结束后再执行深度回血');
  }
  const cooldownRemainingMs = lsCooldownRemainingMs(now);
  if (cooldownRemainingMs > 0) {
    const mins = Math.max(1, Math.ceil(cooldownRemainingMs / 60000));
    throw new Error(`刚刚执行过深度回血，为避免触发客户端连续重启熔断，请 ${mins} 分钟后再试`);
  }

  const procs = await listProcesses();
  const analyzed = analyzeProcessTable(procs, { platform, selfPid });
  if (!analyzed.lsPid) {
    throw new Error('未找到可安全重启的本地 language_server 进程');
  }
  if (procs.filter(proc => isHubLanguageServerCmd(proc.cmd)).length !== 1) {
    throw new Error('检测到多个本地语言管家，暂时无法确定重启目标');
  }
  if (analyzed.lsMb < LS_RESTART_MIN_MB) throw new Error('语言管家当前占用低于重启阈值');

  async function requireIdle() {
    if (!checkActivity) return;
    const busy = await checkActivity();
    if (busy === true) throw new Error('仍有会话或后台任务正在运行，请全部结束后再试');
    if (busy !== false) throw new Error('暂时无法确认所有会话已空闲，请稍后再试');
  }
  await requireIdle();
  if (lsCooldownRemainingMs(now) > 0) throw new Error('语言管家已进入重启冷却，请稍后再试');

  const previousRestart = lastLsRestartAtMs;
  if (lsCooldownFile) writeFileSync(lsCooldownFile, String(now));
  lastLsRestartAtMs = now;
  // Leave time to return the RPC reply, then check again before signaling the shared process.
  scheduleRestart(async () => {
    try {
      await requireIdle();
      signalProcess(analyzed.lsPid);
    } catch {
      lastLsRestartAtMs = previousRestart;
      if (lsCooldownFile) {
        try { writeFileSync(lsCooldownFile, String(previousRestart)); } catch {}
      }
    }
  });

  return {
    ok: true,
    restarting: true,
    lsPid: analyzed.lsPid,
    beforeLsMb: analyzed.lsMb,
    cooldownMs: LS_RESTART_COOLDOWN_MS
  };
}
