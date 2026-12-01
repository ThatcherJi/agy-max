import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`无法读取凭据索引 ${path}，请检查文件后重试`, { cause: error });
  }
}

export function collectSavedCredentialIds(dataDir) {
  const accounts = readJson(join(dataDir, 'accounts.json'))?.accounts;
  const hosts = readJson(join(dataDir, 'ssh-projects', 'hosts.json'))?.hosts;
  const rawProviders = readJson(join(dataDir, 'ai-providers.json'));
  const providers = Array.isArray(rawProviders) ? rawProviders : rawProviders?.providers;
  return {
    accounts: Array.isArray(accounts) ? accounts.map(a => a?.id).filter(id => typeof id === 'string' && id) : [],
    sshHosts: hosts && typeof hosts === 'object' && !Array.isArray(hosts) ? Object.keys(hosts) : [],
    aiProviders: Array.isArray(providers)
      ? providers.filter(p => p?.keyInVault && typeof p.id === 'string' && p.id).map(p => p.id)
      : []
  };
}

// Best effort: every id is tried, failures are reported, nothing throws.
export async function purgeSavedCredentials(ids, { accountsVault, sshVault, secretsVault, home } = {}) {
  const failures = [];
  let removed = 0;
  const run = (kind, id, fn) => {
    try {
      const res = fn();
      if (res?.ok || res?.status === 'missing' || (res?.reason === 'missing' && res.available !== false)) removed++;
      else failures.push({ kind, id, error: res?.error || 'delete failed' });
    } catch (error) {
      failures.push({ kind, id, error: error?.message || String(error) });
    }
  };
  let sharedCredVault = null;
  const getCredVault = async () => {
    sharedCredVault ??= (await import('./credential-vault.mjs')).createCredentialVault({ home });
    return sharedCredVault;
  };
  if (ids.accounts?.length) {
    try {
      const vault = accountsVault || await getCredVault();
      for (const id of ids.accounts) run('account', id, () => vault.removeSaved(id));
    } catch (error) {
      for (const id of ids.accounts) failures.push({ kind: 'account', id, error: error?.message || String(error) });
    }
  }
  if (ids.sshHosts?.length) {
    try {
      const vault = sshVault || (await import('./ssh-vault.mjs')).createSshCredentialVault();
      for (const id of ids.sshHosts) run('ssh-host', id, () => vault.removePassword(id));
    } catch (error) {
      for (const id of ids.sshHosts) failures.push({ kind: 'ssh-host', id, error: error?.message || String(error) });
    }
  }
  if (ids.aiProviders?.length) {
    try {
      const vault = secretsVault || accountsVault || await getCredVault();
      for (const id of ids.aiProviders) run('ai-provider', id, () => vault.deleteSecret(`ai-provider:${id}`));
    } catch (error) {
      for (const id of ids.aiProviders) failures.push({ kind: 'ai-provider', id, error: error?.message || String(error) });
    }
  }
  return { removed, failures };
}
