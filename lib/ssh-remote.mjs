import { execFile, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { antigravityUserDataDir } from './paths.mjs';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const PROTOCOL_PREFIX = '__AGY_PT__:';
const WORKER_FILES = [
  './protobuf.mjs',
  './database.mjs',
  './context.mjs',
  './progress.mjs',
  './analytics.mjs',
  './dashboard.mjs',
  './goals.mjs',
  './session-parser.mjs',
  './transcript-search.mjs',
  './workspace-explorer.mjs'
];
const REMOTE_LOADER_JS =
  'const z=require("node:zlib");let b="";process.stdin.setEncoding("utf8");' +
  'function f(){const i=b.indexOf("\\n");if(i<0)return;process.stdin.removeListener("data",d);process.stdin.pause();' +
  'const l=b.slice(0,i).trim();globalThis.__agyBootRest=b.slice(i+1);b="";' +
  'try{const c=z.gunzipSync(Buffer.from(l,"base64")).toString("utf8");new Function("require",c)(require);}' +
  'catch(e){process.stdout.write("\\n__AGY_PT__:"+JSON.stringify({type:"error",code:"BOOT_FAILED",message:String(e&&e.message||e)})+"\\n");process.exit(1);}}' +
  'function d(c){b+=c;f();}' +
  'process.stdin.on("data",d);process.stdin.on("end",()=>{if(!globalThis.__agyBootRest&&b.indexOf("\\n")<0)process.exit(0);});' +
  'process.stdin.resume();process.stdout.write("\\n__AGY_PT__:{\\"type\\":\\"boot\\"}\\n");';

let cachedWorkerCode = '';

export function validateSshDestination(host) {
  if (typeof host !== 'string') throw new Error('无效的 SSH 主机标识');
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 255 || trimmed.startsWith('-') || /[\x00-\x20\x7f`'"\\;$|&<>]/.test(trimmed)) {
    throw new Error('无效的 SSH 主机标识');
  }
  return trimmed;
}

export function parseSshTarget(dest) {
  const valid = validateSshDestination(dest);
  if (/^ssh:\/\//i.test(valid)) return { host: valid, port: '' };
  const at = valid.lastIndexOf('@');
  const userPrefix = at > 0 ? valid.slice(0, at + 1) : '';
  const hostPart = at > 0 ? valid.slice(at + 1) : valid;

  if (hostPart.startsWith('[')) {
    const m = hostPart.match(/^\[([0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?)\](?::(\d{1,5}))?$/);
    if (m) {
      const bareHost = m[1];
      if (!m[2]) return { host: `${userPrefix}${bareHost}`, port: '' };
      const portNum = Number(m[2]);
      if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
        return { host: `${userPrefix}${bareHost}`, port: String(portNum) };
      }
    }
    return { host: valid, port: '' };
  }

  const colonIdx = hostPart.indexOf(':');
  if (colonIdx > 0 && colonIdx === hostPart.lastIndexOf(':')) {
    const bareHost = hostPart.slice(0, colonIdx);
    const rawPort = hostPart.slice(colonIdx + 1);
    if (bareHost && !bareHost.startsWith('-') && /^\d{1,5}$/.test(rawPort)) {
      const portNum = Number(rawPort);
      if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
        return { host: `${userPrefix}${bareHost}`, port: String(portNum) };
      }
    }
  }
  return { host: valid, port: '' };
}

export function parseSshWindowTitle(title = '') {
  const clean = String(title || '').replace(/^\(\d+\)\s+/, '').trim();
  const match = clean.match(/\((?:SSH|ssh):\s*([^)]+)\)\s*$/) || clean.match(/\[(?:SSH|ssh):\s*([^\]]+)\]\s*$/);
  if (!match) return '';
  try {
    return validateSshDestination(match[1]);
  } catch {
    return '';
  }
}

function isValidConfigFile(filePath) {
  if (typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\x00-\x1f\x7f]/.test(trimmed) || !isAbsolute(trimmed)) return '';
  return existsSync(trimmed) ? trimmed : '';
}

export function resolveSshWindowConfig(host, { userDataDir = antigravityUserDataDir() } = {}) {
  const validHost = validateSshDestination(host);
  try {
    const winState = JSON.parse(readFileSync(join(userDataDir, 'ssh_windows.json'), 'utf8'));
    const windows = Array.isArray(winState?.windows) ? winState.windows : [];
    for (const entry of windows) {
      if (typeof entry?.host === 'string' && entry.host.trim() === validHost) {
        const cfg = isValidConfigFile(entry.configFile);
        if (cfg) return { host: validHost, configFile: cfg };
      }
    }
  } catch { /* Optional ssh_windows.json metadata. */ }
  try {
    const storage = JSON.parse(readFileSync(join(userDataDir, 'app_storage.json'), 'utf8'));
    const rawRecent = storage?.['ssh.recentConnections'];
    const recent = typeof rawRecent === 'string' ? JSON.parse(rawRecent) : rawRecent;
    if (Array.isArray(recent)) {
      for (const entry of recent) {
        if (typeof entry?.host === 'string' && entry.host.trim() === validHost) {
          const cfg = isValidConfigFile(entry.configFile);
          if (cfg) return { host: validHost, configFile: cfg };
        }
      }
    }
  } catch { /* Optional app_storage.json metadata. */ }
  return { host: validHost, configFile: '' };
}

// Ported from agy-powertools v2.16.11 (PR #98, MIT): strip trailing :line[:col] from file links.
const COLON_LINE_SUFFIX_RE = /(?::|%3a)(\d+)(?:(?::|%3a)(\d+))?(?:-(\d+)(?:(?::|%3a)(\d+))?)?$/i;

function splitTrailingColonLineSuffix(uriWithoutFragment) {
  const queryIdx = uriWithoutFragment.indexOf('?');
  const pathPart = queryIdx >= 0 ? uriWithoutFragment.slice(0, queryIdx) : uriWithoutFragment;
  const queryPart = queryIdx >= 0 ? uriWithoutFragment.slice(queryIdx) : '';
  const slashIdx = Math.max(pathPart.lastIndexOf('/'), pathPart.lastIndexOf('\\'));
  const dirPart = slashIdx >= 0 ? pathPart.slice(0, slashIdx + 1) : '';
  const basePart = slashIdx >= 0 ? pathPart.slice(slashIdx + 1) : pathPart;
  const match = basePart.match(COLON_LINE_SUFFIX_RE);
  if (!match || match.index <= 0) {
    return { uri: uriWithoutFragment, line: null, column: null };
  }
  const line = Number(match[1]);
  const col = match[2] !== undefined ? Number(match[2]) : null;
  const endLine = match[3] !== undefined ? Number(match[3]) : null;
  const endCol = match[4] !== undefined ? Number(match[4]) : null;
  if (!(Number.isInteger(line) && line > 0)) {
    return { uri: uriWithoutFragment, line: null, column: null };
  }
  if (col !== null && !(Number.isInteger(col) && col > 0)) {
    return { uri: uriWithoutFragment, line: null, column: null };
  }
  if (endLine !== null && !(Number.isInteger(endLine) && endLine > 0)) {
    return { uri: uriWithoutFragment, line: null, column: null };
  }
  if (endCol !== null && !(Number.isInteger(endCol) && endCol > 0)) {
    return { uri: uriWithoutFragment, line: null, column: null };
  }
  const strippedBase = basePart.slice(0, match.index);
  return {
    uri: `${dirPart}${strippedBase}${queryPart}`,
    line,
    column: col
  };
}

function normalizeRemoteFileUri(uri) {
  let s = String(uri || '').trim();
  let hasHashLineAnchor = false;
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    const before = s.slice(0, hashIdx);
    const rawFrag = s.slice(hashIdx + 1);
    const decodedFragSep = rawFrag.replace(/%2f/gi, '/').replace(/%5c/gi, '/');
    let decodedForAnchor = rawFrag;
    try { decodedForAnchor = decodeURIComponent(rawFrag); } catch { /* Keep raw fragment. */ }
    const lineAnchorExactRe = /^(?:L\d+(?:(?:C|:)\d+)?(?:-L?\d+(?:(?:C|:)\d+)?)?|\d+(?:-\d+)?)$/i;
    const isLineAnchor = lineAnchorExactRe.test(decodedFragSep) || lineAnchorExactRe.test(decodedForAnchor);
    const beforeWithoutColon = splitTrailingColonLineSuffix(before).uri;
    const isDocHeading = /\.(?:md|markdown|html?|rst|adoc|pdf)$/i.test(beforeWithoutColon) && /^[^/\\#?.]+$/.test(decodedFragSep);
    if (isLineAnchor) {
      hasHashLineAnchor = true;
      s = before;
    } else if (isDocHeading) {
      s = before;
    } else {
      const lineAnchorRe = /(?:#|%23)(?:L\d+(?:(?:C|:|%3a)\d+)?(?:-L?\d+(?:(?:C|:|%3a)\d+)?)?|\d+(?:-\d+)?)$/i;
      const docHeadingRe = /(\.(?:md|markdown|html?|rst|adoc|pdf)(?:(?::|%3a)\d+(?:(?::|%3a)\d+)?(?:-\d+(?:(?::|%3a)\d+)?)?)?)(?:#|%23)[^/\\#?.]+$/i;
      let tail = decodedFragSep;
      if (lineAnchorRe.test(tail)) {
        hasHashLineAnchor = true;
        tail = tail.replace(lineAnchorRe, '');
      } else if (docHeadingRe.test(tail)) {
        tail = tail.replace(docHeadingRe, '$1');
      }
      s = `${before}%23${tail.replaceAll('#', '%23')}`;
    }
  }
  return hasHashLineAnchor ? s : splitTrailingColonLineSuffix(s).uri;
}

export function resolveRemotePosixPath(uri) {
  if (typeof uri !== 'string' || !uri.trim()) throw new Error('文件路径无效');
  let parsed;
  try {
    parsed = new URL(normalizeRemoteFileUri(uri));
  } catch {
    throw new Error('文件路径格式无效');
  }
  if (parsed.protocol !== 'file:') throw new Error('仅支持文件链接');
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') throw new Error('仅支持当前主机文件路径');
  parsed.hash = '';
  parsed.search = '';
  let decoded;
  try {
    decoded = decodeURIComponent(parsed.pathname || '');
  } catch {
    throw new Error('文件路径编码无效');
  }
  if (!decoded.startsWith('/') || decoded.includes('\0')) throw new Error('远端文件路径无效');
  return decoded;
}

function transformEsmToCjsFactory(source) {
  let code = String(source || '');
  code = code.replace(/\bimport\.meta(?:\?\.|\.)url\b/g, '""');
  code = code.replace(/^\s*import\s*\{([^}]+)\}\s*from\s*(['"][^'"]+['"])\s*;?/gm, (_, specifiers, mod) => {
    const mapped = specifiers.split(',').map(part => {
      const m = part.trim().match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      return m ? (m[2] ? `${m[1]}: ${m[2]}` : m[1]) : part.trim();
    }).filter(Boolean).join(', ');
    return `const { ${mapped} } = __req(${mod});`;
  });
  code = code.replace(/^\s*import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*(['"][^'"]+['"])\s*;?/gm,
    'const $1 = __req($2);');
  code = code.replace(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s*(['"][^'"]+['"])\s*;?/gm,
    'const $1 = __req($2).default ?? __req($2);');
  code = code.replace(/^\s*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm,
    'exports.$2 = $2; $1function $2(');
  code = code.replace(/^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm,
    '$1 $2 = exports.$2 =');
  code = code.replace(/^\s*export\s*\{([^}]+)\}\s*;?/gm, (_, specifiers) => {
    return specifiers.split(',').map(part => {
      const m = part.trim().match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      return m ? `exports.${m[2] || m[1]} = ${m[1]};` : '';
    }).filter(Boolean).join(' ');
  });
  return `((exports, __req) => {\n${code}\n})`;
}

export function buildRemoteWorkerCode() {
  if (cachedWorkerCode) return cachedWorkerCode;
  const entries = WORKER_FILES.map(spec => {
    const filePath = join(LIB_DIR, spec.slice(2));
    const source = readFileSync(filePath, 'utf8');
    return `${JSON.stringify(spec)}: ${transformEsmToCjsFactory(source)}`;
  });
  // The explorer needs only file:// -> path from launcher.mjs. The server side is POSIX, where node:url does exactly that.
  entries.push('"./launcher.mjs": ((exports) => { exports.resolveLocalFilePath = uri => require("node:url").fileURLToPath(String(uri)); })');

  cachedWorkerCode = `'use strict';
const __factories = {
${entries.join(',\n')}
};
const __loaded = Object.create(null);
function __req(spec) {
  if (spec.startsWith('./')) {
    if (!__loaded[spec]) {
      if (!__factories[spec]) throw new Error('Unknown worker module: ' + spec);
      const exports = {};
      __loaded[spec] = exports;
      __factories[spec](exports, __req);
    }
    return __loaded[spec];
  }
  return require(spec);
}
const PREFIX = ${JSON.stringify(PROTOCOL_PREFIX)};
const { getAppDataDir, parseSessionData, formatConversationMarkdown } = __req('./session-parser.mjs');
const { usageDashboard } = __req('./analytics.mjs');
const { searchTranscripts } = __req('./transcript-search.mjs');
const { createWorkspaceExplorer } = __req('./workspace-explorer.mjs');
const WORKSPACE_OPS = { recent: 'recentWorkspaces', mount: 'mountWorkspace', listDir: 'listDir', searchFiles: 'searchFiles', readFile: 'readFilePreview', writeFile: 'writeTextFile' };
let explorer = null;
const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const send = obj => {
  try {
    process.stdout.write(PREFIX + JSON.stringify(obj) + '\\n');
  } catch {
    process.exit(0);
  }
};
process.stdout.on('error', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch { return; }
  if (!req || (typeof req.id !== 'number' && typeof req.id !== 'string')) return;
  try {
    let result;
    const params = req.params && typeof req.params === 'object' ? req.params : {};
    if (req.method === 'ping') {
      result = { ok: true, node: process.versions.node, pid: process.pid };
    } else if (req.method === 'state') {
      result = parseSessionData(params.conversationId, {
        includeSessions: false,
        strict: true,
        execution: params.execution || null
      });
    } else if (req.method === 'subagents') {
      const ids = Array.isArray(params.conversationIds)
        ? [...new Set(params.conversationIds.filter(id => typeof id === 'string' && VALID_ID.test(id)))].slice(0, 32)
        : [];
      const sessions = {};
      for (const id of ids) {
        try {
          sessions[id] = parseSessionData(id, { includeSessions: false, strict: true, cache: false });
        } catch { /* Skip unreadable subagent session. */ }
      }
      result = { sessions };
    } else if (req.method === 'dashboard') {
      // Usage lives only in the .db files: without node:sqlite the dashboard would be silent zeros.
      try { require('node:sqlite'); } catch {
        throw new Error('远端 Node ' + process.versions.node + ' 不支持 node:sqlite，无法读取用量统计；请在远端安装 Node 22.13 或更高版本');
      }
      result = usageDashboard(getAppDataDir(), { force: params.force === true });
    } else if (req.method === 'search') {
      result = searchTranscripts(params.query, {
        appDataDir: getAppDataDir(),
        scope: params.scope,
        conversationIds: params.conversationIds,
        excludeIds: params.excludeIds,
        maxResults: params.maxResults
      });
    } else if (req.method === 'markdown') {
      result = formatConversationMarkdown(params.conversationId, {
        appDataDir: getAppDataDir(),
        upToTurn: params.upToTurn ?? null,
        title: params.title || '',
        language: params.language || 'zh-CN'
      });
    } else if (req.method === 'workspace') {
      // The file tree of an SSH window: same explorer as on the desktop, reading the server's own disk.
      const fn = Object.hasOwn(WORKSPACE_OPS, params.op) ? WORKSPACE_OPS[params.op] : '';
      if (!fn) throw new Error('不支持的远端文件操作: ' + String(params.op || ''));
      if (!explorer) explorer = createWorkspaceExplorer({ dataDir: '', appDir: getAppDataDir() });
      result = explorer[fn](params.args == null ? undefined : params.args);
    } else {
      throw new Error('不支持的远端操作: ' + String(req.method || ''));
    }
    send({ type: 'res', id: req.id, result });
  } catch (err) {
    send({ type: 'res', id: req.id, error: err?.message || String(err) });
  }
}
let buf = typeof globalThis.__agyBootRest === 'string' ? globalThis.__agyBootRest : '';
delete globalThis.__agyBootRest;
function drain() {
  for (;;) {
    const idx = buf.indexOf('\\n');
    if (idx < 0) break;
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    handleLine(line);
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { buf += chunk; drain(); });
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
process.stdin.resume();
send({ type: 'ready', node: process.versions.node, pid: process.pid });
if (buf) drain();
`;
  return cachedWorkerCode;
}

export function buildShellBootstrap() {
  const candidates = [
    '"$HOME"/.nvm/versions/node/*/bin/node',
    '"$HOME"/.volta/bin/node',
    '"$HOME"/.local/share/fnm/node-versions/*/installation/bin/node',
    '"$HOME"/.fnm/node-versions/*/installation/bin/node',
    '"$HOME"/.local/share/mise/installs/node/*/bin/node',
    '"$HOME"/.asdf/installs/nodejs/*/bin/node',
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node',
    '"$HOME"/.local/bin/node',
    '"$HOME"/.gemini/antigravity/agy-max-node/bin/node'
  ].join(' ');
  const probeJs =
    'require("node:zlib");const a=(process.versions.node||"").split(".");' +
    'process.stdout.write(String((parseInt(a[0],10)||0)*1000000+(parseInt(a[1],10)||0)*1000+(parseInt(a[2],10)||0)))';
  // First pass wants node:sqlite (usage databases); the second keeps zlib-only runtimes for transcripts.
  const sqliteProbeJs = `require("node:sqlite");${probeJs}`;
  return [
    'NODE=""',
    `pick() { BEST=0; if [ -x "$HOME/.gemini/antigravity/bin/agy-node" ] && "$HOME/.gemini/antigravity/bin/agy-node" -e "$1" >/dev/null 2>&1; then NODE="$HOME/.gemini/antigravity/bin/agy-node"; return; fi` +
      `; P=$(command -v node 2>/dev/null || true); if [ -n "$P" ] && [ -x "$P" ] && "$P" -e "$1" >/dev/null 2>&1; then NODE="$P"; return; fi` +
      `; for p in ${candidates}; do if [ -x "$p" ] && V=$("$p" -e "$1" 2>/dev/null); then case "$V" in ''|*[!0-9]*) ;; *) if [ "$V" -gt "$BEST" ]; then BEST="$V"; NODE="$p"; fi ;; esac; fi; done; }`,
    `pick '${sqliteProbeJs}'`,
    `if [ -z "$NODE" ]; then pick '${probeJs}'; fi`,
    `if [ -z "$NODE" ]; then printf '\\n${PROTOCOL_PREFIX}{"type":"error","code":"NO_NODE","message":"远端主机未找到 Node.js"}\\n'; exit 1; fi`,
    `exec "$NODE" --no-warnings -e '${REMOTE_LOADER_JS}'`
  ].join('; ') + '\n';
}

// ssh's stderr as a hint the panel can show; a changed host key starts with a line of '@'.
function sshFailureDetail(stderr) {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return '远端主机指纹已变化：确认主机确实重装过后，用 ssh-keygen -R 删除该主机的旧指纹再重试';
  if (/Host key verification failed/i.test(stderr)) return '远端主机指纹未被信任：请先在终端执行一次 ssh 连接该主机并确认指纹';
  if (/Permission denied \(/.test(stderr)) return 'SSH 认证失败：面板连接无法输入密码，请为该主机配置免密公钥';
  return stderr.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('@')) || '';
}

export function createRemoteTelemetryBridge({
  spawnProcess = spawn,
  execFileProcess = execFile,
  env = process.env,
  platform = process.platform,
  userDataDir,
  connectTimeoutMs = 10000,
  requestTimeoutMs = 8000,
  backoffMs = 15000,
  idleTimeoutMs = 300000,
  onStatus = () => {}
} = {}) {
  const sessions = new Map();
  const failures = new Map();
  let closed = false;
  let nextSeq = 0;

  const sshCommand = env.ANTIGRAVITY_SSH_BIN || (platform === 'win32' ? 'ssh.exe' : 'ssh');

  // BatchMode can't answer ssh's new-host prompt, so accept new keys, but only where the user's
  // config leaves the default "ask": an explicit yes/no (e.g. for rebuilt cloud hosts) stays theirs.
  function hostKeyArgs(host, configFile) {
    const target = parseSshTarget(host);
    const args = ['-G', ...(target.port ? ['-p', target.port] : []), ...(configFile ? ['-F', configFile] : []), '--', target.host];
    return new Promise(resolve => {
      try {
        execFileProcess(sshCommand, args, { windowsHide: true, timeout: 5000, env }, (error, stdout) => {
          resolve(!error && /^stricthostkeychecking ask\s*$/m.test(String(stdout)) ? ['-o', 'StrictHostKeyChecking=accept-new'] : []);
        });
      } catch {
        resolve([]);
      }
    });
  }

  function dropSession(key, session, error) {
    if (sessions.get(key) === session) sessions.delete(key);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = null; }
    if (session.connectTimer) { clearTimeout(session.connectTimer); session.connectTimer = null; }
    for (const entry of session.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    session.pending.clear();
  }

  function touchIdle(key, session) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (!(idleTimeoutMs > 0)) return;
    session.idleTimer = setTimeout(() => {
      void terminateSession(key, session);
    }, idleTimeoutMs);
    session.idleTimer.unref?.();
  }

  function terminateSession(key, session) {
    if (session.closingPromise) return session.closingPromise;
    session.closing = true;
    dropSession(key, session, new Error('SSH 远端连接已关闭'));
    session.closingPromise = new Promise(resolve => {
      const child = session.child;
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(endTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try { child.kill?.(); } catch {}
      }, 300);
      killTimer.unref?.();
      const endTimer = setTimeout(done, 1500);
      endTimer.unref?.();
      child.once?.('close', done);
      child.once?.('exit', done);
      try { child.stdin?.end?.(); } catch {}
    });
    return session.closingPromise;
  }

  // Non-interactive `sh -s` on the server; the script goes in on stdin, so the login shell never parses it.
  function sshArgs(host, configFile, extraArgs) {
    const target = parseSshTarget(host);
    return [
      '-T',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=8',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ForwardAgent=no',
      '-o', 'ForwardX11=no',
      '-o', 'ForwardX11Trusted=no',
      '-o', 'RemoteCommand=none',
      '-o', 'ControlMaster=no',
      '-o', 'ControlPath=none',
      '-o', 'LogLevel=ERROR',
      ...extraArgs,
      ...(target.port ? ['-p', target.port] : []),
      ...(configFile ? ['-F', configFile] : []),
      '--',
      target.host,
      'sh',
      '-s'
    ];
  }

  function ensureSession(key, host, configFile, { force = false, extraArgs = [] } = {}) {
    if (closed) return Promise.reject(new Error('SSH 远端桥接已关闭'));
    const existing = sessions.get(key);
    if (existing && !existing.closing) return existing.readyPromise;
    if (!force) {
      const failure = failures.get(key);
      if (failure && failure.until > Date.now()) {
        return Promise.reject(new Error(failure.message));
      }
    }

    const args = sshArgs(host, configFile, extraArgs);

    let child;
    try {
      child = spawnProcess(sshCommand, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env
      });
    } catch (error) {
      const message = `SSH 启动失败: ${error.message}`;
      failures.set(key, { until: Date.now() + backoffMs, message });
      return Promise.reject(new Error(message));
    }

    const session = {
      key,
      host,
      child,
      ready: false,
      closing: false,
      closingPromise: null,
      connectTimer: null,
      idleTimer: null,
      pending: new Map(),
      readyPromise: null
    };
    sessions.set(key, session);

    session.readyPromise = new Promise((resolveReady, rejectReady) => {
      let handshakeSettled = false;
      let stdoutBuf = '';
      let stderrText = '';

      const failHandshake = error => {
        if (handshakeSettled) return;
        handshakeSettled = true;
        if (!session.closing && !closed) {
          failures.set(key, { until: Date.now() + backoffMs, message: error.message });
          onStatus(`[ssh:${host}] ${error.message}`);
        }
        dropSession(key, session, error);
        try { child.stdin?.end?.(); } catch {}
        try { child.kill?.(); } catch {}
        rejectReady(error);
      };

      session.connectTimer = setTimeout(() => {
        failHandshake(new Error(`连接 ${host} 超时`));
      }, connectTimeoutMs);
      session.connectTimer.unref?.();

      child.stderr?.setEncoding?.('utf8');
      child.stderr?.on?.('data', chunk => {
        if (stderrText.length < 2048) stderrText += String(chunk);
      });
      child.stdin?.on?.('error', () => {});

      const handleProtocolLine = line => {
        if (!line.startsWith(PROTOCOL_PREFIX)) return;
        let msg;
        try {
          msg = JSON.parse(line.slice(PROTOCOL_PREFIX.length));
        } catch {
          return;
        }
        if (msg.type === 'boot') {
          try {
            const payload = gzipSync(Buffer.from(buildRemoteWorkerCode(), 'utf8')).toString('base64');
            child.stdin.write(`${payload}\n`);
          } catch (error) {
            failHandshake(new Error(`远端加载失败: ${error.message}`));
          }
          return;
        }
        if (msg.type === 'ready') {
          if (!handshakeSettled) {
            handshakeSettled = true;
            session.ready = true;
            failures.delete(key);
            if (session.connectTimer) { clearTimeout(session.connectTimer); session.connectTimer = null; }
            touchIdle(key, session);
            onStatus(`已接入 SSH 远端主机 (${host})`);
            resolveReady(session);
          }
          return;
        }
        if (msg.type === 'error') {
          failHandshake(new Error(msg.message || `SSH 远端错误 (${msg.code || 'ERROR'})`));
          return;
        }
        if (msg.type === 'res') {
          touchIdle(key, session);
          const pending = session.pending.get(msg.id);
          if (!pending) return;
          session.pending.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.error) pending.reject(new Error(msg.error));
          else pending.resolve(msg.result);
        }
      };

      child.stdout?.setEncoding?.('utf8');
      child.stdout?.on?.('data', chunk => {
        stdoutBuf += String(chunk);
        for (;;) {
          const idx = stdoutBuf.indexOf('\n');
          if (idx < 0) break;
          const line = stdoutBuf.slice(0, idx).replace(/\r$/, '');
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleProtocolLine(line);
        }
      });

      child.on?.('error', error => {
        const msg = new Error(`SSH 连接异常: ${error.message}`);
        if (!handshakeSettled) failHandshake(msg);
        else {
          if (!session.closing && !closed) failures.set(key, { until: Date.now() + backoffMs, message: msg.message });
          dropSession(key, session, msg);
        }
      });

      child.on?.('close', code => {
        const detail = sshFailureDetail(stderrText) || `exit ${code ?? 'unknown'}`;
        const msg = new Error(`SSH 远端会话已断开 (${detail})`);
        if (!handshakeSettled) failHandshake(msg);
        else {
          if (!session.closing && !closed) failures.set(key, { until: Date.now() + backoffMs, message: msg.message });
          dropSession(key, session, msg);
        }
      });

      try {
        child.stdin.write(buildShellBootstrap());
      } catch (error) {
        failHandshake(new Error(`无法写入 SSH 启动脚本: ${error.message}`));
      }
    });

    return session.readyPromise;
  }

  async function call(host, method, params = {}, { force = false, timeoutMs = requestTimeoutMs } = {}) {
    const { host: validHost, configFile } = resolveSshWindowConfig(host, { userDataDir });
    const key = `${validHost}\0${configFile}`;
    const live = sessions.get(key);
    const extraArgs = live && !live.closing ? [] : await hostKeyArgs(validHost, configFile);
    const session = await ensureSession(key, validHost, configFile, { force, extraArgs });
    if (closed || session.closing) throw new Error('SSH 远端连接已关闭');
    touchIdle(key, session);
    const id = ++nextSeq;
    const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : requestTimeoutMs;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`SSH 远端请求 ${method} 超时`));
      }, effectiveTimeoutMs);
      timer.unref?.();
      session.pending.set(id, { resolve, reject, timer });
      try {
        session.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      } catch (error) {
        session.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`SSH 远端发送失败: ${error.message}`));
      }
    });
  }

  return {
    state(host, params = {}) {
      return call(host, 'state', params);
    },
    subagents(host, params = {}) {
      return call(host, 'subagents', params);
    },
    dashboard(host, params = {}) {
      return call(host, 'dashboard', params, { force: params?.force === true, timeoutMs: Math.max(requestTimeoutMs, 35000) });
    },
    search(host, params = {}) {
      return call(host, 'search', params);
    },
    markdown(host, params = {}) {
      return call(host, 'markdown', params, { timeoutMs: Math.max(requestTimeoutMs, 35000) });
    },
    workspace(host, op, args = {}) {
      return call(host, 'workspace', { op, args }, { timeoutMs: Math.max(requestTimeoutMs, 35000) });
    },
    // A file, or a folder as .zip, into the local Downloads folder. Its own ssh streams the bytes, so a
    // multi-GB checkpoint neither blocks nor bloats the JSON worker session.
    async download(host, remotePath, { isDirectory = false, destDir = join(homedir(), 'Downloads') } = {}) {
      const { host: validHost, configFile } = resolveSshWindowConfig(host, { userDataDir });
      const parts = typeof remotePath === 'string' && remotePath.startsWith('/') ? remotePath.split('/').filter(Boolean) : [];
      if (!parts.length || parts.includes('..') || remotePath.includes('\0')) throw new Error('远端文件路径无效');
      // The name comes from the server: keep it one plain file name on every local OS.
      const base = parts.at(-1).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+$/, '_');
      const fileName = isDirectory ? `${base}.zip` : base;
      const dot = fileName.lastIndexOf('.') > 0 ? fileName.lastIndexOf('.') : fileName.length;
      mkdirSync(destDir, { recursive: true });
      // Claim the name atomically, so two downloads of the same file never share (or delete) one path.
      let dest = '';
      for (let n = 0; !dest; n++) {
        const candidate = join(destDir, n ? `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}` : fileName);
        try { writeFileSync(candidate, '', { flag: 'wx' }); dest = candidate; } catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      const quote = value => `'${value.replace(/'/g, `'\\''`)}'`;
      const script = isDirectory
        ? `cd ${quote(`/${parts.slice(0, -1).join('/')}`)} && exec tar -cf - -- ${quote(parts.at(-1))}\n`
        : `exec cat -- ${quote(remotePath)}\n`;
      const ssh = spawnProcess(sshCommand, sshArgs(validHost, configFile, await hostKeyArgs(validHost, configFile)), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
      // bsdtar ("tar" on macOS and Windows 10+) re-packs the tar stream as zip, no temp folder.
      const zipper = isDirectory
        ? spawnProcess(platform === 'linux' ? 'bsdtar' : 'tar', ['-c', '-f', dest, '--format', 'zip', '@-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'], env })
        : null;
      let aborted = false;
      const abort = () => { aborted = true; try { ssh.kill(); } catch {} try { zipper?.kill(); } catch {} };
      const exited = (child, label) => new Promise((resolve, reject) => {
        let stderr = '';
        child.stderr?.setEncoding?.('utf8');
        child.stderr?.on?.('data', chunk => { if (stderr.length < 2048) stderr += chunk; });
        child.on('error', error => reject(new Error(`${label}启动失败: ${error.message}`)));
        child.on('close', code => (code === 0 || aborted ? resolve() : reject(new Error(sshFailureDetail(stderr) || `${label}退出码 ${code}`))));
      });
      const errors = [];
      const step = (promise, index) => promise.catch(error => { errors[index] ??= error; abort(); });
      ssh.stdin.on('error', () => {});
      ssh.stdin.end(script);
      await Promise.all([
        step(exited(ssh, 'SSH '), 0),
        ...(zipper ? [step(exited(zipper, platform === 'linux' ? '本机 bsdtar（打包 zip 用）' : '本机 tar（打包 zip 用）'), 1)] : []),
        step(pipeline(ssh.stdout, zipper ? zipper.stdin : createWriteStream(dest)), 2)
      ]);
      // The server's own message (no such file, permission denied) beats the broken pipe it causes here.
      const error = errors.find(Boolean);
      if (error) { rmSync(dest, { force: true }); throw error; }
      return { ok: true, path: dest, bytes: statSync(dest).size };
    },
    async close() {
      closed = true;
      const active = [...sessions.entries()];
      await Promise.all(active.map(([key, session]) => terminateSession(key, session)));
      sessions.clear();
      failures.clear();
    }
  };
}
