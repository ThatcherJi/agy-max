import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  ALL_MODULE_IDS,
  DEFAULT_MODULE_IDS,
  MODULE_BY_ID,
  MODULE_CATALOG,
  coreRangeSatisfied,
  detectLegacyUsedOptionalModules,
  isKnownModuleId
} from './catalog.mjs';
import {
  collectModuleBundle,
  decodeModuleBundle,
  moduleReleaseName,
  moduleSeedName,
  sha256Hex,
  writeModuleBundle
} from './module-bundle.mjs';

// Prompt toggles ship as official plugin rule files so Antigravity loads them itself instead of agy-max editing the request.
const PROMPT_RULE_FILES = Object.freeze({
  stageUpdates: { file: 'agy-max-stage-updates.md', text: 'During this task, communicate brief visible progress updates in the user-facing response alongside tool calls. Before the first substantial tool action, write one concise sentence explaining the immediate next action and its purpose. After a meaningful finding, change of direction, or a few execution steps, write one or two concise sentences stating the result and next action. These are intermediate updates, not final answers: continue executing the task after each update. Do not narrate every command. Do not put updates only in private thinking, tool summaries, task artifacts, or notify_user. Use the user language. Never invent progress or expose private reasoning.' },
  efficientIO: { file: 'agy-max-efficient-io.md', text: 'Reduce unnecessary model round trips while respecting the task and platform permissions. Locate relevant files and symbols with available purpose-built search tools first; otherwise prefer rg when available, respect ignore rules, and use commands appropriate to the operating system. Batch already-known, independent searches and file reads in the same tool round when supported. Keep dependent operations sequential and honor any user-requested sequence. Read sufficient surrounding code once; read small relevant files whole and bounded regions of large files. Reuse unchanged information. Prefer focused edits that preserve unrelated work. Run the checks appropriate to the change and avoid redundant checks after they pass. Report meaningful milestones rather than narrating every command. Lead the final response with the result; keep detail proportional to the task and honor explicit requests for detailed explanations. Do not assume any fixed command allowlist or promised performance gain.' },
  pragmaticCoding: { file: 'agy-max-pragmatic-coding.md', text: 'Honor all user-defined rules and explicit instructions first. Practice surgical, high-signal engineering: diagnose root causes in the existing code before editing; make the smallest complete change that solves the task while matching local conventions, types, and abstractions; never refactor unrelated code, add speculative abstractions, introduce silent error-swallowing fallbacks, or write redundant comments explaining obvious lines. After modifying code, run focused verification appropriate to the touched area (such as targeted unit tests or syntax checks) and fix regressions caused by your changes. Keep responses concise and direct: lead with the outcome or answer, cite modified files clearly, and avoid filler preambles or repetitive closing summaries unless detailed explanation is requested.' }
});

function writeAtomicJson(filePath, value, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = join(dirname(filePath), `.agy-mod-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode });
    renameSync(tmp, filePath);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

// Windows AV/indexers briefly lock files; retry the rename a few times before giving up.
function renameWithRetry(from, to, attempts = 5) {
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (i >= attempts - 1 || !RETRYABLE_RENAME_CODES.has(err?.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1));
    }
  }
}

function bundleManifest(bundle) {
  const file = bundle?.files?.find(f => f.path === 'module.json');
  try { return file ? JSON.parse(Buffer.from(file.data, 'base64').toString('utf8')) : {}; } catch { return {}; }
}

function assertSafeChild(root, target) {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error('模块目录路径越界');
  }
  return resolvedTarget;
}

function directoryByteSize(dir) {
  let total = 0;
  try {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return 0;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      const child = lstatSync(p, { throwIfNoEntry: false });
      if (!child || child.isSymbolicLink()) continue;
      if (child.isDirectory()) total += directoryByteSize(p);
      else if (child.isFile()) total += child.size;
    }
  } catch {}
  return total;
}

function hasNonEmptyArrayInJson(filePath, key) {
  const data = readJsonSafe(filePath, null);
  if (!data || typeof data !== 'object') return false;
  if (Array.isArray(data)) return data.length > 0;
  const value = data[key];
  // ssh-projects stores hosts/projects as id-keyed objects, accounts.json as an array.
  return Array.isArray(value) ? value.length > 0 : Boolean(value && typeof value === 'object' && Object.keys(value).length > 0);
}

async function downloadVerifiedBundle(id, version, githubUrl, fetcher) {
  if (!githubUrl || typeof fetcher !== 'function') return null;
  let parsedRepo;
  try { parsedRepo = new URL(githubUrl); } catch { return null; }
  if (parsedRepo.protocol !== 'https:' || parsedRepo.hostname !== 'github.com') return null;
  const repoPath = parsedRepo.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoPath)) return null;

  const assetName = moduleReleaseName(id, version);
  const baseUrl = `https://github.com/${repoPath}/releases/download/v${version}`;
  const sumRes = await fetcher(`${baseUrl}/${assetName}.sha256`, { signal: AbortSignal.timeout(6000), redirect: 'follow' });
  if (!sumRes?.ok) throw new Error(`HTTP ${sumRes?.status || 0}`);
  const sumText = (await sumRes.text()).trim();
  const match = sumText.match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)$/i);
  if (!match || match[2].trim() !== assetName) throw new Error('模块远程校验清单无效');
  const expectedSha = match[1].toLowerCase();

  const bundleRes = await fetcher(`${baseUrl}/${assetName}`, { signal: AbortSignal.timeout(12000), redirect: 'follow' });
  if (!bundleRes?.ok) throw new Error(`HTTP ${bundleRes?.status || 0}`);
  if (bundleRes.url) {
    const finalHost = new URL(bundleRes.url).hostname.toLowerCase();
    if (finalHost !== 'github.com' && !finalHost.endsWith('.githubusercontent.com')) {
      throw new Error('模块下载重定向域名不受信任');
    }
  }
  const MAX_MODULE_BYTES = 16 * 1024 * 1024;
  if (Number(bundleRes.headers?.get?.('content-length') || 0) > MAX_MODULE_BYTES) throw new Error('模块下载包过大');
  let buf;
  if (bundleRes.body && typeof bundleRes.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let size = 0;
    for await (const chunk of bundleRes.body) {
      size += chunk.length;
      if (size > MAX_MODULE_BYTES) throw new Error('模块下载包过大');
      chunks.push(Buffer.from(chunk));
    }
    buf = Buffer.concat(chunks);
  } else {
    buf = Buffer.from(await bundleRes.arrayBuffer());
    if (buf.length > MAX_MODULE_BYTES) throw new Error('模块下载包过大');
  }
  if (sha256Hex(buf) !== expectedSha) throw new Error('模块下载包 SHA-256 校验失败');
  return decodeModuleBundle(buf, { expectedId: id, expectedVersion: version });
}

export function isSshModuleInstalled({ home = homedir() } = {}) {
  const root = join(resolve(home), '.gemini');
  const devManifest = join(root, 'config', 'plugins', 'agy-ssh-remote', 'module.json');
  const hostCfg = readJsonSafe(join(root, 'config', 'config.json'), {});
  if (existsSync(devManifest) && hostCfg?.plugins?.['agy-ssh-remote']?.enabled !== false) return true;
  const manifestPath = join(root, 'antigravity', 'plugin_data', 'agy-max', 'modules-manifest.json');
  const manifest = readJsonSafe(manifestPath, null);
  if (!manifest || !Array.isArray(manifest.installed)) {
    // Before the manifest is initialized, keep SSH tools for users upgrading with saved SSH projects.
    const sshData = join(root, 'antigravity', 'plugin_data', 'agy-max', 'ssh-projects');
    return hasNonEmptyArrayInJson(join(sshData, 'projects.json'), 'projects')
      || hasNonEmptyArrayInJson(join(sshData, 'hosts.json'), 'hosts');
  }
  return manifest.installed.includes('ssh-remote')
    && existsSync(join(root, 'antigravity', 'plugin_data', 'agy-max', 'modules', 'ssh-remote', 'module.json'));
}

export function syncRuntimeModuleIntegrations({ installedPluginDir, promptRules = {}, keepAliveHookActive = false, imageCompactHookActive = false }) {
  if (!installedPluginDir || !existsSync(join(installedPluginDir, 'plugin.json'))) return;
  try {
    const mcpPath = join(installedPluginDir, 'mcp_config.json');
    if (existsSync(mcpPath) && !lstatSync(mcpPath).isSymbolicLink()) {
      const want = { mcpServers: {} };
      const cur = readJsonSafe(mcpPath, null);
      if (JSON.stringify(cur) !== JSON.stringify(want)) {
        writeAtomicJson(mcpPath, want, 0o644);
      }
    }
    const hooksPath = join(installedPluginDir, 'hooks.json');
    if (existsSync(hooksPath) && !lstatSync(hooksPath).isSymbolicLink()) {
      const cur = readJsonSafe(hooksPath, null);
      if (cur && typeof cur === 'object') {
        let nextHooks = null;
        if ('agy-max-ssh-boundary' in cur) {
          const copy = { ...(nextHooks || cur) };
          delete copy['agy-max-ssh-boundary'];
          nextHooks = copy;
        }
        if (cur['agy-max/cache-keepalive']) {
          const nextKeepAlive = Boolean(keepAliveHookActive);
          if (cur['agy-max/cache-keepalive'].enabled !== nextKeepAlive) {
            nextHooks = { ...(nextHooks || cur), 'agy-max/cache-keepalive': { ...cur['agy-max/cache-keepalive'], enabled: nextKeepAlive } };
          }
        }
        const imageHook = 'agy-max/image-compact';
        if (cur[imageHook] && cur[imageHook].enabled !== imageCompactHookActive) {
          nextHooks = { ...(nextHooks || cur), [imageHook]: { ...cur[imageHook], enabled: imageCompactHookActive } };
        }
        if (nextHooks) writeAtomicJson(hooksPath, nextHooks, 0o644);
      }
    }
    const rulesDir = join(installedPluginDir, 'rules');
    if (existsSync(rulesDir) && !lstatSync(rulesDir).isSymbolicLink()) {
      for (const [key, rule] of Object.entries(PROMPT_RULE_FILES)) {
        const rulePath = join(rulesDir, rule.file);
        const want = `---\ntrigger: always_on\n---\n\n${rule.text}\n`;
        if (promptRules[key]) {
          let cur = null;
          try { cur = readFileSync(rulePath, 'utf8'); } catch {}
          if (cur !== want) writeFileSync(rulePath, want, { mode: 0o644 });
        } else if (existsSync(rulePath)) {
          unlinkSync(rulePath);
        }
      }
    }
  } catch { /* Never fail sidecar boot if installed dir is read-only. */ }
}

export function createModuleRegistry({
  home = homedir(),
  pluginRoot,
  installedPluginDir = '',
  dataDir = join(resolve(home), '.gemini', 'antigravity', 'plugin_data', 'agy-max'),
  settingsStore = null,
  defaultSettings = {},
  version = '1.4.6',
  githubUrl = '',
  fetcher = globalThis.fetch,
  syncIntegrations = false,
  onModulesChanged = null,
  vaults = null
} = {}) {
  const resolvedHome = resolve(home);
  const resolvedPluginRoot = resolve(pluginRoot || join(resolvedHome, '.gemini', 'config', 'plugins', 'agy-max'));
  const resolvedDataDir = resolve(dataDir);
  const modulesRoot = join(resolvedDataDir, 'modules');
  const moduleDataRoot = join(resolvedDataDir, 'module_data');
  const manifestPath = join(resolvedDataDir, 'modules-manifest.json');
  const pluginsParentDir = join(resolvedHome, '.gemini', 'config', 'plugins');
  const hostConfigPath = join(resolvedHome, '.gemini', 'config', 'config.json');

  function loadBundleFromSeedOrPackage(id) {
    const seedPath = join(resolvedPluginRoot, 'vendor', 'seeds', moduleSeedName(id));
    if (existsSync(seedPath)) {
      const st = lstatSync(seedPath);
      if (!st.isSymbolicLink() && st.isFile()) {
        return decodeModuleBundle(readFileSync(seedPath), { expectedId: id });
      }
    }
    const pkgDir = join(resolvedPluginRoot, 'packages', id);
    if (existsSync(join(pkgDir, 'module.json'))) {
      return collectModuleBundle(pkgDir, version);
    }
    throw new Error(`未找到模块 ${id} 的本地种子或源码包`);
  }

  const seedDigestCache = new Map();
  function seedDigest(id) {
    const seedPath = join(resolvedPluginRoot, 'vendor', 'seeds', moduleSeedName(id));
    let fd;
    try {
      fd = openSync(seedPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const st = fstatSync(fd);
      // On platforms without O_NOFOLLOW, verify the directory entry matches the open regular file.
      const entry = constants.O_NOFOLLOW ? st : lstatSync(seedPath);
      if (st.isFile() && entry.isFile() && entry.dev === st.dev && entry.ino === st.ino) {
        const key = `${st.mtimeMs}:${st.size}:${st.ctimeMs}:${st.ino || 0}`;
        const cached = seedDigestCache.get(seedPath);
        if (cached && cached.key === key) return cached.sha;
        const sha = sha256Hex(readFileSync(fd));
        seedDigestCache.set(seedPath, { key, sha });
        return sha;
      }
    } catch {
      // A missing or unreadable seed has no usable digest.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    seedDigestCache.delete(seedPath);
    return '';
  }

  function extractBundleAtomically(id, bundle, sourceSeedSha = '') {
    mkdirSync(modulesRoot, { recursive: true });
    const targetDir = assertSafeChild(modulesRoot, join(modulesRoot, id));
    const stageDir = assertSafeChild(modulesRoot, join(modulesRoot, `.stage-${id}-${randomUUID().slice(0, 8)}`));
    try {
      const receipt = writeModuleBundle(bundle, stageDir);
      if (sourceSeedSha) {
        writeAtomicJson(join(stageDir, '.agy-module-receipt.json'), { ...receipt, seedSha256: sourceSeedSha });
      }
      // Swap via a backup so a failed rename (locked file on Windows) can put the old module back.
      const backupDir = assertSafeChild(modulesRoot, join(modulesRoot, `.backup-${id}-${randomUUID().slice(0, 8)}`));
      const hadOld = Boolean(lstatSync(targetDir, { throwIfNoEntry: false }));
      if (hadOld) renameWithRetry(targetDir, backupDir);
      try {
        renameWithRetry(stageDir, targetDir);
      } catch (err) {
        if (hadOld) { try { renameWithRetry(backupDir, targetDir); } catch {} }
        throw err;
      }
      if (hadOld) { try { rmSync(backupDir, { recursive: true, force: true }); } catch {} }
      return receipt;
    } finally {
      if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
    }
  }

  function resolveDevLocalDir(id) {
    const candidate = join(pluginsParentDir, `agy-${id}`);
    try {
      const st = lstatSync(candidate, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return '';
      const modJson = readJsonSafe(join(candidate, 'module.json'), null);
      if (modJson?.id !== id) return '';
      const hostCfg = readJsonSafe(hostConfigPath, {});
      if (hostCfg?.plugins?.[`agy-${id}`]?.enabled === false) return '';
      return candidate;
    } catch {
      return '';
    }
  }

  // { manifest } when valid, { missing: true } only on ENOENT, { error } when it exists but cannot be read or parsed.
  function readManifestFile() {
    let raw;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      return err?.code === 'ENOENT' ? { missing: true } : { error: err };
    }
    if (!raw || raw.format !== 1 || !Array.isArray(raw.installed)) return { error: new Error('模块清单格式无效') };
    return { manifest: {
      format: 1,
      initializedVersion: String(raw.initializedVersion || version),
      migratedFromLegacy: Boolean(raw.migratedFromLegacy),
      installed: [...new Set(raw.installed.filter(isKnownModuleId))],
      explicitlyUninstalled: [...new Set((Array.isArray(raw.explicitlyUninstalled) ? raw.explicitlyUninstalled : []).filter(isKnownModuleId))]
    } };
  }

  function readManifest() {
    return readManifestFile().manifest || null;
  }

  function saveManifest(next) {
    writeAtomicJson(manifestPath, {
      format: 1,
      initializedVersion: next.initializedVersion || version,
      migratedFromLegacy: Boolean(next.migratedFromLegacy),
      installed: [...new Set(next.installed.filter(isKnownModuleId))],
      explicitlyUninstalled: [...new Set((next.explicitlyUninstalled || []).filter(isKnownModuleId))],
      updatedAt: Date.now()
    });
  }

  let initializingManifest = null;

  function syncIntegrationsIfNeeded(manifest) {
    if (!syncIntegrations || !manifest) return;
    const targetDir = installedPluginDir || resolvedPluginRoot;
    const curOpts = settingsStore?.get?.() || defaultSettings || {};
    const telemetryActive = Boolean(resolveModuleState('telemetry', manifest)?.active);
    const chatFlowOn = curOpts.enabled !== false && Boolean(resolveModuleState('chat-flow', manifest)?.active);
    syncRuntimeModuleIntegrations({
      installedPluginDir: targetDir,
      promptRules: {
        stageUpdates: chatFlowOn && curOpts.stageUpdates === true,
        efficientIO: chatFlowOn && curOpts.efficientIO === true,
        pragmaticCoding: chatFlowOn && curOpts.pragmaticCoding === true
      },
      keepAliveHookActive: Boolean(curOpts.enabled !== false && curOpts.cacheKeepAlive === true && telemetryActive),
      imageCompactHookActive: telemetryActive && curOpts.enabled !== false && curOpts.imageCompactDedupRead !== false
    });
  }

  function ensureInitialized() {
    if (initializingManifest) return initializingManifest;
    const read = readManifestFile();
    let manifest = read.manifest || null;
    if (read.error) {
      // The manifest exists but is unreadable (AV lock, partial write): keep what is on disk instead of
      // re-running first install, which would bring back modules the user uninstalled. Nothing is saved here.
      const installed = ALL_MODULE_IDS.filter(id => existsSync(join(modulesRoot, id, 'module.json')));
      manifest = {
        format: 1,
        initializedVersion: version,
        migratedFromLegacy: false,
        installed,
        explicitlyUninstalled: ALL_MODULE_IDS.filter(id => !installed.includes(id)),
        readError: String(read.error?.message || read.error)
      };
    } else if (!manifest) {
      // Upgraders from v1.4.x keep the optional modules they were using; fresh installs get the defaults only.
      const settingsPath = join(resolvedDataDir, 'settings.json');
      const legacyExtra = existsSync(settingsPath)
        ? detectLegacyUsedOptionalModules(readJsonSafe(settingsPath, {}), {
          hasSavedAccounts: hasNonEmptyArrayInJson(join(resolvedDataDir, 'accounts.json'), 'accounts'),
          hasSavedSsh: hasSavedSshProjects(),
          defaults: defaultSettings
        })
        : [];
      const initialInstalled = [...new Set([...DEFAULT_MODULE_IDS, ...legacyExtra])];
      for (const id of initialInstalled) {
        const modDir = join(modulesRoot, id);
        const curSeedSha = seedDigest(id);
        const curReceipt = readJsonSafe(join(modDir, '.agy-module-receipt.json'), null);
        if (!existsSync(join(modDir, 'module.json')) || (curSeedSha && curReceipt?.seedSha256 && curReceipt.seedSha256 !== curSeedSha)) {
          try {
            extractBundleAtomically(id, loadBundleFromSeedOrPackage(id), curSeedSha);
          } catch {}
        }
      }
      manifest = {
        format: 1,
        initializedVersion: version,
        migratedFromLegacy: legacyExtra.length > 0,
        installed: initialInstalled,
        explicitlyUninstalled: []
      };
      saveManifest(manifest);
    } else {
      // Auto-enroll newly introduced default modules on upgrade unless the user explicitly uninstalled them
      let manifestDirty = false;
      for (const defId of DEFAULT_MODULE_IDS) {
        if (!manifest.installed.includes(defId) && !manifest.explicitlyUninstalled.includes(defId)) {
          manifest.installed.push(defId);
          manifestDirty = true;
        }
      }
      // Heal missing or outdated seed-backed module directories on version upgrade
      for (const id of manifest.installed) {
        const modDir = join(modulesRoot, id);
        const curSeedSha = seedDigest(id);
        const curReceipt = readJsonSafe(join(modDir, '.agy-module-receipt.json'), null);
        // Online installs carry no seed hash, so refresh them from the bundled seed once the core version moves on.
        const needsRefresh = !existsSync(join(modDir, 'module.json'))
          || (curReceipt?.onlineInstalled
            ? curReceipt.version !== version
            : Boolean(curSeedSha && curReceipt?.seedSha256 !== curSeedSha));
        if (needsRefresh) {
          try {
            extractBundleAtomically(id, loadBundleFromSeedOrPackage(id), curSeedSha);
          } catch {}
        }
      }
      if (manifestDirty) saveManifest(manifest);
    }
    initializingManifest = manifest;
    try {
      syncIntegrationsIfNeeded(manifest);
    } finally {
      initializingManifest = null;
    }
    return manifest;
  }

  function resolveModuleState(id, manifest = ensureInitialized()) {
    const meta = MODULE_BY_ID.get(id);
    if (!meta) return null;
    const devDir = resolveDevLocalDir(id);
    if (devDir) {
      const error = coreRangeError(devDir);
      return {
        ...meta,
        installed: true,
        active: !error,
        error,
        source: 'dev-local',
        dir: devDir,
        bytes: directoryByteSize(devDir),
        hasSavedData: hasSavedModuleData(id)
      };
    }
    const storeDir = join(modulesRoot, id);
    const inManifest = manifest.installed.includes(id) && existsSync(join(storeDir, 'module.json'));
    const receipt = inManifest ? readJsonSafe(join(storeDir, '.agy-module-receipt.json'), null) : null;
    const error = inManifest ? coreRangeError(storeDir) : '';
    return {
      ...meta,
      installed: inManifest,
      active: inManifest && !error,
      error,
      source: inManifest ? 'store' : 'none',
      dir: inManifest ? storeDir : '',
      installedVersion: receipt?.version || '',
      bytes: inManifest ? (receipt?.totalBytes || directoryByteSize(storeDir)) : 0,
      hasSavedData: hasSavedModuleData(id)
    };
  }

  function coreRangeMessage(range) {
    return `模块要求核心版本 ${range}，当前核心为 ${version}，请先更新 Antigravity Max`;
  }

  function coreRangeError(dir) {
    const range = readJsonSafe(join(dir, 'module.json'), {})?.coreRange;
    return coreRangeSatisfied(range, version) ? '' : coreRangeMessage(range);
  }

  function assertBundleCompatible(bundle) {
    const range = bundleManifest(bundle).coreRange;
    if (!coreRangeSatisfied(range, version)) throw new Error(coreRangeMessage(range));
    return bundle;
  }

  function hasSavedModuleData(id) {
    const modDataDir = join(moduleDataRoot, id);
    if (existsSync(join(modDataDir, 'settings.snapshot.json'))) return true;
    if (id === 'accounts' && hasNonEmptyArrayInJson(join(resolvedDataDir, 'accounts.json'), 'accounts')) return true;
    if (id === 'chat-flow' && hasNonEmptyArrayInJson(join(resolvedDataDir, 'ai-providers.json'), 'providers')) return true;
    if (id === 'ssh-remote' && hasSavedSshProjects()) return true;
    return false;
  }

  function hasSavedSshProjects() {
    const sshDir = join(resolvedDataDir, 'ssh-projects');
    return hasNonEmptyArrayInJson(join(resolvedDataDir, 'ssh-tabs.json'), 'tabs')
      || hasNonEmptyArrayInJson(join(sshDir, 'projects.json'), 'projects')
      || hasNonEmptyArrayInJson(join(sshDir, 'hosts.json'), 'hosts');
  }

  function listModules() {
    const manifest = ensureInitialized();
    return MODULE_CATALOG.map(meta => {
      const st = resolveModuleState(meta.id, manifest);
      return {
        id: st.id,
        order: st.order,
        defaultInstalled: st.defaultInstalled,
        category: st.category,
        displayName: st.displayName,
        description: st.description,
        installed: st.installed,
        active: st.active,
        source: st.source,
        localPath: st.source === 'dev-local' ? st.dir : '',
        installedVersion: st.installedVersion || (st.installed ? readJsonSafe(join(st.dir, 'module.json'), {})?.version : '') || '',
        bytes: st.bytes,
        hasSavedData: st.hasSavedData,
        error: st.error || ''
      };
    });
  }

  function activeIds() {
    const manifest = ensureInitialized();
    return ALL_MODULE_IDS.filter(id => resolveModuleState(id, manifest)?.active);
  }

  function isActive(id) {
    if (!isKnownModuleId(id)) return false;
    return Boolean(resolveModuleState(id)?.active);
  }

  function moduleDir(id) {
    if (!isKnownModuleId(id)) return '';
    return resolveModuleState(id)?.dir || '';
  }

  async function installModule(id, { preferSeed = false } = {}) {
    if (!isKnownModuleId(id)) throw new Error(`未知的模块标识: ${id}`);
    const manifest = ensureInitialized();
    const current = resolveModuleState(id, manifest);
    if (current.source === 'dev-local') {
      return { ok: true, id, delivery: 'dev-local', modules: listModules() };
    }
    let bundle = null;
    let delivery = 'seed';
    if (!preferSeed && githubUrl) {
      try {
        bundle = await downloadVerifiedBundle(id, version, githubUrl, fetcher);
        if (bundle) {
          assertBundleCompatible(bundle);
          delivery = 'online';
        }
      } catch {
        bundle = null;
      }
    }
    if (!bundle) {
      bundle = assertBundleCompatible(loadBundleFromSeedOrPackage(id));
      delivery = 'seed';
    }
    const extractedReceipt = extractBundleAtomically(id, bundle, delivery === 'seed' ? seedDigest(id) : '');
    if (delivery === 'online') {
      writeAtomicJson(join(modulesRoot, id, '.agy-module-receipt.json'), { ...extractedReceipt, onlineInstalled: true });
    }

    // Restore previously saved module settings snapshot if available
    const snapPath = join(moduleDataRoot, id, 'settings.snapshot.json');
    const savedPatch = readJsonSafe(snapPath, null);
    if (savedPatch && typeof savedPatch === 'object' && settingsStore?.set) {
      const meta = MODULE_BY_ID.get(id);
      const allowed = new Set(meta?.settingsKeys || []);
      const cleanPatch = {};
      for (const [k, v] of Object.entries(savedPatch)) {
        if (allowed.has(k)) cleanPatch[k] = v;
      }
      if (id === 'chat-flow') {
        if (cleanPatch.longPasteThreshold === 8000) cleanPatch.longPasteThreshold = 4000;
        if (!['chip', 'attachment', 'off'].includes(cleanPatch.longPasteMode) && typeof savedPatch.longPasteAttach === 'boolean') {
          cleanPatch.longPasteMode = savedPatch.longPasteAttach ? 'attachment' : 'off';
        }
      }
      if (Object.keys(cleanPatch).length) settingsStore.set(cleanPatch);
    }

    // Re-read: another install/uninstall may have saved the manifest while this one was downloading.
    const latest = readManifest() || manifest;
    const nextInstalled = [...new Set([...latest.installed, id])];
    const nextUninstalled = latest.explicitlyUninstalled.filter(x => x !== id);
    const nextManifest = { ...latest, installed: nextInstalled, explicitlyUninstalled: nextUninstalled };
    saveManifest(nextManifest);
    syncIntegrationsIfNeeded(nextManifest);
    if (typeof onModulesChanged === 'function') await onModulesChanged({ action: 'install', id, activeIds: activeIds() });
    return { ok: true, id, delivery, modules: listModules() };
  }

  // Saved account and SSH secrets live in the OS keychain, keyed by ids that only the files deleted on purge remember.
  // Returns the ids whose secret could not be removed; their index file is then kept so the secrets are not orphaned.
  const CREDENTIAL_INDEX_FILE = Object.freeze({ accounts: 'accounts.json', 'ssh-remote': 'ssh-projects', 'chat-flow': 'ai-providers.json' });

  async function purgeModuleCredentials(id) {
    let ids = [];
    let openVault;
    let removeOne;
    if (id === 'accounts') {
      ids = (readJsonSafe(join(resolvedDataDir, 'accounts.json'), {})?.accounts || []).map(a => a?.id).filter(x => typeof x === 'string' && x);
      openVault = async () => vaults?.accounts || (await import('../../lib/credential-vault.mjs')).createCredentialVault({ home: resolvedHome });
      removeOne = (vault, accountId) => vault.removeSaved(accountId);
    } else if (id === 'ssh-remote') {
      const hosts = readJsonSafe(join(resolvedDataDir, 'ssh-projects', 'hosts.json'), {})?.hosts;
      ids = hosts && typeof hosts === 'object' ? Object.keys(hosts) : [];
      openVault = async () => vaults?.ssh || (await import('../../lib/ssh-vault.mjs')).createSshCredentialVault();
      removeOne = (vault, hostId) => vault.removePassword(hostId);
    } else if (id === 'chat-flow') {
      ids = (readJsonSafe(join(resolvedDataDir, 'ai-providers.json'), {})?.providers || [])
        .filter(p => p?.keyInVault && typeof p.id === 'string' && p.id)
        .map(p => p.id);
      openVault = async () => vaults?.secrets || vaults?.accounts || (await import('../../lib/credential-vault.mjs')).createCredentialVault({ home: resolvedHome });
      removeOne = (vault, providerId) => vault.deleteSecret(`ai-provider:${providerId}`);
    }
    if (!ids.length) return [];
    let vault;
    try {
      vault = await openVault();
    } catch (err) {
      return ids.map(x => ({ id: x, error: String(err?.message || err) }));
    }
    const failures = [];
    for (const x of ids) {
      try {
        const res = await removeOne(vault, x);
        if (res?.ok !== true && res?.status !== 'missing') failures.push({ id: x, error: String(res?.error || '凭据删除失败') });
      } catch (err) {
        failures.push({ id: x, error: String(err?.message || err) });
      }
    }
    return failures;
  }

  async function uninstallModule(id, { purgeData = false } = {}) {
    if (!isKnownModuleId(id)) throw new Error(`未知的模块标识: ${id}`);
    const manifest = ensureInitialized();
    const current = resolveModuleState(id, manifest);
    if (current.source === 'dev-local') {
      throw new Error(`该模块当前以本地开发目录挂载 (${current.dir})，请移出或禁用对应目录后再卸载`);
    }
    const meta = MODULE_BY_ID.get(id);
    const modDataDir = assertSafeChild(moduleDataRoot, join(moduleDataRoot, id));

    if (!purgeData && settingsStore?.get && meta?.settingsKeys?.length) {
      const curSettings = settingsStore.get();
      const snapshot = {};
      for (const key of meta.settingsKeys) {
        if (key in curSettings) snapshot[key] = curSettings[key];
      }
      writeAtomicJson(join(modDataDir, 'settings.snapshot.json'), snapshot);
    }

    const credentialFailures = purgeData ? await purgeModuleCredentials(id) : [];
    const storeDir = assertSafeChild(modulesRoot, join(modulesRoot, id));
    rmSync(storeDir, { recursive: true, force: true });

    if (purgeData) {
      const keepFile = credentialFailures.length ? CREDENTIAL_INDEX_FILE[id] : '';
      rmSync(modDataDir, { recursive: true, force: true });
      if (settingsStore?.set && meta?.settingsKeys?.length) {
        const resetPatch = {};
        for (const key of meta.settingsKeys) {
          if (key in defaultSettings) resetPatch[key] = defaultSettings[key];
        }
        if (Object.keys(resetPatch).length) settingsStore.set(resetPatch);
      }
      for (const name of meta?.dataFiles || []) {
        if (name === keepFile) continue;
        rmSync(assertSafeChild(resolvedDataDir, join(resolvedDataDir, name)), { recursive: true, force: true });
      }
    }

    const latest = readManifest() || manifest;
    const nextInstalled = latest.installed.filter(x => x !== id);
    const nextUninstalled = [...new Set([...latest.explicitlyUninstalled, id])];
    const nextManifest = { ...latest, installed: nextInstalled, explicitlyUninstalled: nextUninstalled };
    saveManifest(nextManifest);
    syncIntegrationsIfNeeded(nextManifest);
    if (typeof onModulesChanged === 'function') await onModulesChanged({ action: 'uninstall', id, purgeData: Boolean(purgeData), activeIds: activeIds() });
    return {
      ok: true,
      id,
      purged: Boolean(purgeData),
      ...(credentialFailures.length ? { credentialFailures } : {}),
      modules: listModules()
    };
  }

  return {
    ensureInitialized,
    syncIntegrations: () => syncIntegrationsIfNeeded(ensureInitialized()),
    listModules,
    activeIds,
    isActive,
    moduleDir,
    resolveModuleState,
    installModule,
    uninstallModule
  };
}
