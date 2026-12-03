import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const execFileAsync = promisify(execFile);
const settingsDiffer = (remote, local) => Boolean(remote) && Object.entries(local)
  .some(([key, value]) => Object.hasOwn(remote, key) && JSON.stringify(remote[key]) !== JSON.stringify(value));

export function createRemoteMaxInstaller({
  targetOf, configOf, installedBundle, latestBundle, compareVersions, execute = execFileAsync, env = process.env
}) {
  const pending = new Map();
  const ssh = env.ANTIGRAVITY_SSH_BIN || (process.platform === 'win32' ? 'ssh.exe' : 'ssh');

  async function run(host, mode, pkg, payload = {}) {
    const { host: destination, port } = targetOf(host);
    const { configFile } = configOf(host);
    const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
      '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
      ...(port ? ['-p', port] : []), ...(configFile ? ['-F', configFile] : []), '--', destination];
    const command = 'exec node -e ' + quote('(' + remoteRuntime.toString() + ')(...process.argv.slice(1)).catch(e=>{console.error(String(e?.message||e));process.exitCode=1})')
      + ' ' + mode + ' ' + quote(pkg?.version || '') + ' ' + quote(Buffer.from(JSON.stringify(payload)).toString('base64'));
    const query = execute(ssh, [...args, command], { timeout: mode === 'install' ? 240000 : mode === 'settings' ? 60000 : 12000, maxBuffer: 96 * 1024, windowsHide: true });
    if (query.child?.stdin) {
      query.child.stdin.on('error', () => {});
      query.child.stdin.end(pkg?.bytes);
    }
    let stdout;
    try { ({ stdout } = await query); }
    catch (error) {
      const stderr = String(error.stderr || '').trim().split('\n').find(line => /permission denied|host key|node: not found|安装失败|checksum/i.test(line));
      throw Error(stderr || (error.killed ? '等待远端 Antigravity Max 安装结果超时' : '无法通过 SSH 同步 Antigravity Max，请检查免交互登录及远端 Node.js 22.13+'));
    }
    const result = String(stdout).split('\n').find(line => line.startsWith('AGY_MAX_REMOTE='));
    if (!result) throw Error('无法核对远端 Antigravity Max 的安装状态');
    return JSON.parse(result.slice('AGY_MAX_REMOTE='.length));
  }

  return async function syncRemoteMax(host, { upgrade = false, settings = null } = {}) {
    const active = pending.get(host);
    if (active) {
      if (!upgrade) return active;
      await active.catch(() => {});
      return syncRemoteMax(host, { upgrade, settings });
    }
    const payload = settings ? { keys: Object.keys(settings) } : {};
    const ensureInstalled = async () => {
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
  };
}
