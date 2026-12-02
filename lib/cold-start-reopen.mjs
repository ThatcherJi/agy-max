// Guarded 12-second cold-start reopen for plain Antigravity icon launches.
// Only acts when the host process started < 12s ago, lacks --remote-debugging-*,
// carries no user file/folder/URI arguments, and is not in cooldown.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeAtomicFile } from './settings.mjs';
import { readPostUpdateMode, resolveAntigravityExecutable, scheduleRelaunchWithDebugPort } from './launcher.mjs';

export const COLD_START_WINDOW_MS = 12_000;
export const COLD_START_QUIT_TIMEOUT_MS = 30_000;
const FRESH_INSTALL_GRACE_MS = 20_000;
const STAMP_FILE = 'cold-start-reopen.json';

function readStamp(dataDir) {
  if (!dataDir) return null;
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, STAMP_FILE), 'utf8'));
    if (typeof raw === 'string') return { key: raw };
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function saveStamp(dataDir, value) {
  if (!dataDir) return;
  try {
    mkdirSync(dataDir, { recursive: true });
    writeAtomicFile(join(dataDir, STAMP_FILE), JSON.stringify(value) + '\n', 0o600);
  } catch {}
}

export function extractTrailingHostArgs(command, binaryPrefix) {
  const rest = command.slice(binaryPrefix.length).trim();
  if (!rest) return [];
  return rest
    .split(/\s+/)
    .filter(Boolean)
    // macOS LaunchServices may pass a Process Serial Number token on Dock/Finder clicks.
    .filter(arg => !/^-psn_\d+_\d+$/.test(arg));
}

export function parseDarwinPsOutput(rows, appBundles) {
  if (typeof rows !== 'string' || !rows.trim()) return null;
  for (const line of rows.trim().split('\n')) {
    const match = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/.exec(line);
    if (!match) continue;
    const [, pid, started, command] = match;
    const app = appBundles.find(bundlePath => {
      const binary = `${bundlePath}/Contents/MacOS/Antigravity`;
      return command === binary || command.startsWith(`${binary} `);
    });
    if (!app) continue;
    const binary = `${app}/Contents/MacOS/Antigravity`;
    const startedAt = Date.parse(`${started} GMT`);
    if (!Number.isFinite(startedAt)) continue;
    const debug = /\s--remote-debugging-(?:port|pipe)\b/.test(command);
    const extraArgs = extractTrailingHostArgs(command, binary);
    return {
      pid: Number(pid),
      startedAt,
      key: `${pid}/${started}`,
      app,
      debug,
      hasArguments: extraArgs.length > 0
    };
  }
  return null;
}

export function parseWin32CimJson(rawJson, expectedExe = '') {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  let list;
  try {
    const parsed = JSON.parse(rawJson);
    list = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
  } catch {
    return null;
  }
  const normExpected = String(expectedExe || '').trim().toLowerCase();
  for (const rec of list) {
    const pid = Number(rec?.ProcessId);
    const exe = String(rec?.ExecutablePath || '').trim();
    const cmd = String(rec?.CommandLine || '').trim();
    const startedAt = Number(rec?.StartedAtMs);
    if (!Number.isInteger(pid) || pid <= 0 || !exe || !cmd || !Number.isFinite(startedAt)) continue;
    if (normExpected && exe.toLowerCase() !== normExpected) continue;
    if (/(?:^|\s)"?--(?:type|import)=/i.test(cmd)) continue;
    const debug = /(?:^|\s)"?--remote-debugging-(?:port|pipe)\b/i.test(cmd);
    let tail = '';
    if (cmd.startsWith('"')) {
      const endQuote = cmd.indexOf('"', 1);
      tail = endQuote > 0 ? cmd.slice(endQuote + 1).trim() : '';
    } else {
      const firstSpace = cmd.indexOf(' ');
      tail = firstSpace > 0 ? cmd.slice(firstSpace + 1).trim() : '';
    }
    return {
      pid,
      startedAt,
      key: `${pid}/${startedAt}`,
      app: exe,
      debug,
      hasArguments: Boolean(tail)
    };
  }
  return null;
}

export function inspectRunningColdStartHost({
  platform = process.platform,
  home = homedir(),
  env = process.env,
  uid = typeof process.getuid === 'function' ? process.getuid() : 0,
  execSyncFn = execFileSync
} = {}) {
  if (platform === 'darwin') {
    const appBundles = [
      '/Applications/Antigravity.app',
      join(home, 'Applications', 'Antigravity.app')
    ];
    let pidsOut = '';
    try {
      pidsOut = String(execSyncFn('/usr/bin/pgrep', ['-x', '-u', String(uid), 'Antigravity'], {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore']
      }) || '').trim();
    } catch {
      return null;
    }
    if (!pidsOut) return null;
    const pidCsv = pidsOut.split(/\s+/).filter(Boolean).join(',');
    if (!pidCsv) return null;
    try {
      const rows = String(execSyncFn('/bin/ps', ['-ww', '-p', pidCsv, '-o', 'pid=,lstart=,command='], {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...env, LC_ALL: 'C', TZ: 'UTC0' }
      }) || '');
      return parseDarwinPsOutput(rows, appBundles);
    } catch {
      return null;
    }
  }

  if (platform === 'win32') {
    const exe = resolveAntigravityExecutable({ platform, env, home }) || '';
    const script = [
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      '$sid = (Get-Process -Id $PID).SessionId',
      "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe' AND SessionId = $sid\" -ErrorAction SilentlyContinue | ForEach-Object {",
      '  if ($_.CreationDate) {',
      '    [PSCustomObject]@{ ProcessId = $_.ProcessId; ExecutablePath = $_.ExecutablePath; CommandLine = $_.CommandLine; StartedAtMs = [int64]([DateTimeOffset]$_.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() }',
      '  }',
      '} | ConvertTo-Json -Compress'
    ].join('\n');
    try {
      const raw = String(execSyncFn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', script
      ], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) || '');
      return parseWin32CimJson(raw, exe);
    } catch {
      return null;
    }
  }

  return null;
}

export function isEligibleColdStart(host, now = Date.now(), windowMs = COLD_START_WINDOW_MS) {
  if (!host || host.debug || host.hasArguments || !Number.isFinite(host.startedAt)) return false;
  const age = now - host.startedAt;
  return age >= 0 && age < windowMs;
}

export function markColdStartConnected(dataDir) {
  const prev = readStamp(dataDir);
  if (prev?.blockedUntil) {
    saveStamp(dataDir, prev.key ? { key: prev.key } : {});
  }
}

export function maybeReopenColdStart({
  dataDir,
  installDir,
  enabled = true,
  coldStartReopen = true,
  platform = process.platform,
  env = process.env,
  home = homedir(),
  now = Date.now(),
  inspectHost = inspectRunningColdStartHost,
  relaunch = scheduleRelaunchWithDebugPort
} = {}) {
  if (!enabled || !coldStartReopen) {
    return { reopened: false, reason: 'disabled' };
  }
  if (!env.ANTIGRAVITY_LS_ADDRESS || env.ELECTRON_OZONE_PLATFORM_HINT === 'headless' || env.AGY_POWERTOOLS_NO_PROMPT === '1') {
    return { reopened: false, reason: 'non-interactive' };
  }
  if (readPostUpdateMode(dataDir) === 'silent') {
    return { reopened: false, reason: 'suppressed-by-config' };
  }
  if (installDir) {
    try {
      const mtimeMs = statSync(join(installDir, '.agy-install.json')).mtimeMs;
      if (Number.isFinite(mtimeMs) && now - mtimeMs > -5000 && now - mtimeMs < FRESH_INSTALL_GRACE_MS) {
        return { reopened: false, reason: 'fresh-install' };
      }
    } catch {}
  }

  const host = inspectHost({ platform, home, env });
  if (!host) return { reopened: false, reason: 'host-not-found' };
  if (host.debug) return { reopened: false, reason: 'already-debug' };
  if (host.hasArguments) return { reopened: false, reason: 'has-arguments' };
  if (!isEligibleColdStart(host, now)) return { reopened: false, reason: 'outside-cold-start-window' };

  const prev = readStamp(dataDir);
  if (prev && (prev.key === host.key || (Number.isFinite(prev.blockedUntil) && (now < prev.blockedUntil || host.startedAt <= prev.blockedUntil)))) {
    return { reopened: false, reason: 'cooldown' };
  }

  saveStamp(dataDir, {
    key: host.key,
    blockedUntil: now + COLD_START_QUIT_TIMEOUT_MS + COLD_START_WINDOW_MS
  });

  try {
    const res = relaunch({
      dataDir,
      home,
      platform,
      env,
      gracefulOnly: true,
      expectedPid: host.pid
    });
    return { reopened: Boolean(res?.scheduled !== false), reason: 'scheduled', hostKey: host.key };
  } catch (error) {
    return { reopened: false, reason: error?.message || 'relaunch-failed' };
  }
}
