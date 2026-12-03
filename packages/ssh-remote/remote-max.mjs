import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { REMOTE_EGRESS_PORT } from './remote-egress.mjs';

// Runs on the SSH host via `node -e`, so it must stay self-contained.
async function remoteRuntime(mode, expectedVersion, payloadB64) {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { pathToFileURL } = require('node:url');
  const { execFileSync } = require('node:child_process');
  const home = os.homedir();
  const installedDir = path.join(home, '.gemini', 'config', 'plugins', 'agy-max');
  const dataDir = path.join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-max');
  const manifest = path.join(installedDir, 'plugin.json');
  const payload = payloadB64 ? JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8')) : {};
  const read = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
  };
  const pluginLib = rel => import(pathToFileURL(path.join(installedDir, rel)).href);
  // Versions of the Antigravity hub servers this user is running (the SSH window's page comes from one of them).
  const serverVersions = () => {
    try {
      const out = execFileSync('ps', ['xww', '-o', 'args='], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
      return [...new Set(out.split('\n')
        .filter(line => /language_server/.test(line) && /--subclient_type hub\b/.test(line))
        .map(line => line.match(/--override_ide_version (\d+(?:\.\d+)+)/)?.[1])
        .filter(Boolean))];
    } catch { return []; }
  };
  const readStatus = async () => {
    const plugin = read(manifest, {});
    const config = read(path.join(home, '.gemini', 'config', 'config.json'), {});
    const version = plugin.name === 'agy-max' ? plugin.version : '';
    const status = { version, enabled: config.plugins?.['agy-max']?.enabled === true, serverVersions: serverVersions() };
    if (version && Array.isArray(payload.keys)) {
      try {
        const current = (await pluginLib('lib/settings.mjs')).createSettingsStore(dataDir).get();
        status.settings = Object.fromEntries(payload.keys.filter(key => Object.hasOwn(current, key)).map(key => [key, current[key]]));
      } catch {}
    }
    return status;
  };
  const report = async () => console.log('AGY_MAX_REMOTE=' + JSON.stringify(await readStatus()));
  if (mode === 'status') return report();
  if (mode === 'settings') {
    const plugin = read(manifest, {});
    if (plugin.name !== 'agy-max') throw Error('Antigravity Max is not installed');
    const store = (await pluginLib('lib/settings.mjs')).createSettingsStore(dataDir);
    const current = store.get();
    const patch = Object.fromEntries(Object.entries(payload.settings || {}).filter(([key]) => Object.hasOwn(current, key)));
    let value = current;
    try { value = store.set(patch); }
    catch { for (const [key, item] of Object.entries(patch)) try { value = store.set({ [key]: item }); } catch {} }
    // Same call the installer makes, so prompt rules and hooks follow the new settings.
    (await pluginLib('packages/core/module-registry.mjs')).createModuleRegistry({
      home, pluginRoot: installedDir, installedPluginDir: installedDir, dataDir, defaultSettings: value, version: plugin.version, syncIntegrations: true
    }).ensureInitialized();
    return report();
  }
  const { gunzipSync } = require('node:zlib');
  const { createHash } = require('node:crypto');
  const bundle = JSON.parse(gunzipSync(fs.readFileSync(0), { maxOutputLength: 72 * 1024 * 1024 }));
  if (bundle.id !== 'agy-max' || bundle.version !== expectedVersion || !Array.isArray(bundle.files)) throw Error('Invalid Antigravity Max package');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-max-ssh-'));
  try {
    for (const file of bundle.files) {
      const parts = file.path.split('/');
      if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) throw Error('Invalid Antigravity Max package path');
      const out = path.join(stage, ...parts);
      const bytes = Buffer.from(file.data, 'base64');
      if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw Error('Antigravity Max file checksum did not match');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, bytes, { flag: 'wx', mode: 0o600 });
    }
    execFileSync(process.execPath, [path.join(stage, 'scripts/install.mjs'), '--json'], { timeout: 75000, stdio: ['ignore', 'pipe', 'pipe'] });
    const result = await readStatus();
    if (result.version !== expectedVersion || !result.enabled) throw Error('Could not verify the installed Antigravity Max version');
    console.log('AGY_MAX_REMOTE=' + JSON.stringify(result));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Runs with plain `sh` before Node is guaranteed on the host. Args: <egress port> <prepare|restart|node>.
export const REMOTE_PREP_SCRIPT = String.raw`set -u
port=$1; action=$2
dir="$HOME/.gemini/antigravity"; mkdir -p "$dir"
envf="$dir/agy-max-remote-env.sh"; nodedir="$dir/agy-max-node"
proxy="http://127.0.0.1:$port"
ls_pids() { ps -eo pid=,args= 2>/dev/null | awk '/[.]antigravity-hub-server\/bin\/[^ ]*\/language_server/ {print $1}'; }
listening() { awk -v port="$(printf '%04X' "$1" 2>/dev/null)" '$2 ~ ":"port"$" && $4 == "0A"' /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -q .; }
# Our proxy, or the user's own one while its port is still up: leave the server alone. A dead proxy port means a stale server.
proxied() {
  _pv=$(tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | sed -n 's/^[Hh][Tt][Tt][Pp][Ss]_[Pp][Rr][Oo][Xx][Yy]=//p' | head -1)
  [ -n "$_pv" ] || return 1; [ "$_pv" = "$proxy" ] && return 0
  _pp=${'${'}_pv##*:}; _pp=${'${'}_pp%%/*}; case $_pp in ''|*[!0-9]*) return 0 ;; esac; listening "$_pp"
}
needs_proxy() { grep -q https_proxy "$envf" 2>/dev/null; }
# The Antigravity server finds plugin sidecars' "node" on its own PATH, read from the login shell.
path_has_node() { tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | grep '^PATH=' | grep -q 'agy-max-node/bin'; }
stale() { { needs_proxy && ! proxied "$1"; } || { [ -x "$nodedir/bin/node" ] && ! path_has_node "$1"; }; }
# Only for the Antigravity server's environment (it sets ANTIGRAVITY_RESOLVING_ENVIRONMENT); plain logins are untouched.
write_env() {
  umask 077
  { echo '# Written by Antigravity Max for the Antigravity server on this host.'
    echo 'if [ -n "${'${'}ANTIGRAVITY_RESOLVING_ENVIRONMENT:-}" ]; then'
    echo '  [ -x "$HOME/.gemini/antigravity/agy-max-node/bin/node" ] && export PATH="$HOME/.gemini/antigravity/agy-max-node/bin:$PATH"'
    if [ "$1" = 1 ]; then
      echo "  export http_proxy=$proxy https_proxy=$proxy HTTP_PROXY=$proxy HTTPS_PROXY=$proxy"
      echo '  export no_proxy=localhost,127.0.0.1,::1 NO_PROXY=localhost,127.0.0.1,::1'
    fi
    echo 'fi'; } > "$envf"
  shell=$(basename "$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)" 2>/dev/null); [ -n "$shell" ] || shell=$(basename "${'${'}SHELL:-sh}")
  case $shell in
    zsh) rc="$HOME/.zshenv" ;;
    bash) rc="$HOME/.profile"; for _rcf in "$HOME/.bash_profile" "$HOME/.bash_login"; do [ -f "$_rcf" ] && { rc=$_rcf; break; }; done ;;
    *) rc="$HOME/.profile" ;;
  esac
  grep -qF agy-max-remote-env.sh "$rc" 2>/dev/null || printf '\n%s\n' '[ -f "$HOME/.gemini/antigravity/agy-max-remote-env.sh" ] && . "$HOME/.gemini/antigravity/agy-max-remote-env.sh"  # Antigravity Max' >> "$rc"
}
if [ "$action" = restart ]; then
  for p in $(ls_pids); do stale "$p" && kill -TERM "$p" 2>/dev/null; done
  i=0; while [ $i -lt 20 ]; do left=0; for p in $(ls_pids); do stale "$p" && left=1; done; [ $left = 0 ] && break; sleep 0.5; i=$((i+1)); done
  echo "AGY_MAX_PREP={\"restarted\":true}"; exit 0
fi
if [ "$action" = node ]; then
  ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)' 2>/dev/null; }
  done_node() { if [ -x "$nodedir/bin/node" ]; then needs_proxy && write_env 1 || write_env 0; fi; echo "AGY_MAX_PREP={\"node\":\"$1\"${'${'}2:-}}"; exit 0; }
  if command -v node >/dev/null 2>&1 && ok node; then done_node system; fi
  if [ -x "$nodedir/bin/node" ] && ok "$nodedir/bin/node"; then done_node private; fi
  case "$(uname -s)-$(uname -m)" in Linux-x86_64) arch=linux-x64 ;; Linux-aarch64|Linux-arm64) arch=linux-arm64 ;; *) echo "AGY_MAX_PREP={\"node\":\"unsupported\"}"; exit 0 ;; esac
  command -v curl >/dev/null 2>&1 || { echo "AGY_MAX_PREP={\"node\":\"no-curl\"}"; exit 0; }
  for via in "" "$proxy"; do
    for base in https://npmmirror.com/mirrors/node https://nodejs.org/dist; do
      v=$(https_proxy=$via curl -fsSL -m 20 "$base/index.json" 2>/dev/null | grep -o '"version":"v22\.[0-9]*\.[0-9]*"' | head -1 | cut -d'"' -f4)
      [ -n "$v" ] || continue
      f="node-$v-$arch.tar.gz"; t=$(mktemp -d)
      if https_proxy=$via curl -fsSL -m 600 -o "$t/$f" "$base/$v/$f" && https_proxy=$via curl -fsSL -m 30 -o "$t/sums" "$base/$v/SHASUMS256.txt" \
        && (cd "$t" && grep "  $f\$" sums | sha256sum -c - >/dev/null 2>&1) && mkdir -p "$t/x" && tar -xzf "$t/$f" -C "$t/x" --strip-components=1 \
        && ok "$t/x/bin/node"; then
        rm -rf "$nodedir" && mv "$t/x" "$nodedir"; rm -rf "$t"; done_node installed ",\"version\":\"$v\""
      fi
      rm -rf "$t"
    done
  done
  echo "AGY_MAX_PREP={\"node\":\"failed\"}"; exit 0
fi
google=0
if command -v curl >/dev/null 2>&1; then
  curl -s -o /dev/null -m 6 --noproxy '*' https://oauth2.googleapis.com/ && google=1
elif command -v wget >/dev/null 2>&1; then
  wget -q -T 6 --no-proxy -O /dev/null https://oauth2.googleapis.com/ 2>/dev/null; rc=$?; { [ $rc -eq 0 ] || [ $rc -eq 8 ]; } && google=1
else google=1; fi
if [ $google = 0 ]; then write_env 1; elif [ -x "$nodedir/bin/node" ]; then write_env 0; else rm -f "$envf"; fi
running=0; stale_count=0
for p in $(ls_pids); do running=$((running+1)); stale "$p" && stale_count=$((stale_count+1)); done
echo "AGY_MAX_PREP={\"google\":$google,\"running\":$running,\"stale\":$stale_count}"
`;

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const execFileAsync = promisify(execFile);
const settingsDiffer = (remote, local) => Boolean(remote) && Object.entries(local)
  .some(([key, value]) => Object.hasOwn(remote, key) && JSON.stringify(remote[key]) !== JSON.stringify(value));

export function createRemoteMaxInstaller({
  targetOf, configOf, installedBundle, latestBundle, compareVersions, execute = execFileAsync, env = process.env, egressPort = REMOTE_EGRESS_PORT
}) {
  const pending = new Map();
  const ssh = env.ANTIGRAVITY_SSH_BIN || (process.platform === 'win32' ? 'ssh.exe' : 'ssh');

  async function run(host, mode, pkg, payload = {}, script = null) {
    const { host: destination, port } = targetOf(host);
    const { configFile } = configOf(host);
    const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
      '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', '-o', 'ClearAllForwardings=yes',
      ...(port ? ['-p', port] : []), ...(configFile ? ['-F', configFile] : []), '--', destination];
    const command = 'n="$HOME/.gemini/antigravity/agy-max-node/bin/node"; [ -x "$n" ] || n=node; exec "$n" -e ' + quote('(' + remoteRuntime.toString() + ')(...process.argv.slice(1)).catch(e=>{console.error(String(e?.message||e));process.exitCode=1})')
      + ' ' + mode + ' ' + quote(pkg?.version || '') + ' ' + quote(Buffer.from(JSON.stringify(payload)).toString('base64'));
    const remoteCommand = script ? `sh -s -- ${Number(payload.port)} ${mode}` : command;
    const timeout = mode === 'install' || mode === 'node' ? 900000 : mode === 'settings' || mode === 'restart' ? 60000 : script ? 30000 : 12000;
    const query = execute(ssh, [...args, remoteCommand], { timeout, maxBuffer: 96 * 1024, windowsHide: true });
    if (query.child?.stdin) {
      query.child.stdin.on('error', () => {});
      query.child.stdin.end(script ?? pkg?.bytes);
    }
    let stdout;
    try { ({ stdout } = await query); }
    catch (error) {
      const stderr = String(error.stderr || '').trim().split('\n').find(line => /permission denied|host key|node: not found|安装失败|checksum/i.test(line));
      throw Error(stderr || (error.killed ? '等待远端 Antigravity Max 安装结果超时' : '无法通过 SSH 同步 Antigravity Max，请检查免交互登录及远端 Node.js 22.13+'));
    }
    const marker = script ? 'AGY_MAX_PREP=' : 'AGY_MAX_REMOTE=';
    const result = String(stdout).split('\n').find(line => line.startsWith(marker));
    if (!result) throw Error(script ? '无法在远端完成网络与 Node.js 检查' : '无法核对远端 Antigravity Max 的安装状态');
    return JSON.parse(result.slice(marker.length));
  }

  const prepare = (host, action = 'prepare') => run(host, action, null, { port: egressPort }, REMOTE_PREP_SCRIPT);
  const NODE_ERRORS = {
    unsupported: '远端系统不支持自动安装 Node.js（仅支持 Linux x64 / arm64），请手动安装 Node.js 22.13+',
    'no-curl': '远端缺少 curl，无法自动安装 Node.js 22.13+',
    failed: '远端下载 Node.js 22 失败，请检查服务器网络'
  };

  async function syncRemoteMax(host, { upgrade = false, settings = null } = {}) {
    const active = pending.get(host);
    if (active) {
      if (!upgrade) return active;
      await active.catch(() => {});
      return syncRemoteMax(host, { upgrade, settings });
    }
    const payload = settings ? { keys: Object.keys(settings) } : {};
    const ensureInstalled = async () => {
      const { node } = await prepare(host, 'node');
      if (NODE_ERRORS[node]) throw Error(NODE_ERRORS[node]);
      const current = await run(host, 'status', null, payload);
      if (!upgrade && current.version) return current;
      const local = installedBundle();
      const published = upgrade ? await latestBundle(local.version) : null;
      const selected = published || local;
      if (current.version && compareVersions(current.version, selected.version) > 0) {
        if (current.enabled) return current;
        throw Error('远端已有更新版本的 Antigravity Max，请在远端启用该版本');
      }
      if (current.enabled && current.version === selected.version) return current;
      try { return await run(host, 'install', selected, payload); }
      catch (error) {
        const after = await run(host, 'status', null, payload).catch(() => null);
        if (after?.version === selected.version && after?.enabled) return after;
        throw error;
      }
    };
    const task = (async () => {
      const status = await ensureInstalled();
      if (!settings || !settingsDiffer(status.settings, settings)) return status;
      return run(host, 'settings', null, { ...payload, settings });
    })();
    pending.set(host, task);
    try { return await task; }
    finally { if (pending.get(host) === task) pending.delete(host); }
  }
  syncRemoteMax.prepare = prepare;
  return syncRemoteMax;
}
