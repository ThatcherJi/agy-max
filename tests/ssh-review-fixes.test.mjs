import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSshCredentialVault } from '../lib/ssh-vault.mjs';
import { createCredentialVault } from '../lib/credential-vault.mjs';
import { collectSavedCredentialIds, purgeSavedCredentials } from '../lib/ssh-uninstall-credentials.mjs';

test('keychain deletes report failure; exit 44 / secret-tool 1 mean already absent', () => {
  const statusSpawn = status => () => ({ status, stdout: '', stderr: '' });
  const macAccounts = code => createCredentialVault({ platform: 'darwin', wsl: false, runSpawn: statusSpawn(code) });
  assert.deepEqual(macAccounts(0).removeSaved('acc-1'), { ok: true });
  assert.deepEqual(macAccounts(44).removeSaved('acc-1'), { ok: true, status: 'missing' });
  const failed = macAccounts(51).removeSaved('acc-1');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /51/);

  const macSsh = code => createSshCredentialVault({ platform: 'darwin', runSpawn: statusSpawn(code) });
  assert.equal(macSsh(44).removePassword('host-1').ok, true);
  assert.equal(macSsh(51).removePassword('host-1').ok, false);
  const linuxSsh = code => createSshCredentialVault({ platform: 'linux', runSpawn: statusSpawn(code) });
  assert.equal(linuxSsh(1).removePassword('host-1').ok, true);
  assert.equal(linuxSsh(2).removePassword('host-1').ok, false);
});

test('full CLI uninstall removes saved account backups, legacy SSH passwords, and AI provider keys, best effort', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-uninstall-creds-'));
  try {
    mkdirSync(join(tmp, 'ssh-projects'), { recursive: true });
    writeFileSync(join(tmp, 'accounts.json'), JSON.stringify({ activeId: 'a1', accounts: [{ id: 'a1' }, { id: 'a2' }] }));
    writeFileSync(join(tmp, 'ssh-projects', 'hosts.json'), JSON.stringify({ format: 1, hosts: { 'host-1': {}, 'host-2': {} } }));
    writeFileSync(join(tmp, 'ai-providers.json'), JSON.stringify({
      version: 1,
      providers: [
        { id: 'prov_1', keyInVault: true },
        { id: 'prov_2', keyInVault: true },
        { id: 'prov_local', keyInVault: false }
      ]
    }));
    const ids = collectSavedCredentialIds(tmp);
    assert.deepEqual(ids, { accounts: ['a1', 'a2'], sshHosts: ['host-1', 'host-2'], aiProviders: ['prov_1', 'prov_2'] });

    const gone = [];
    const accountsVault = {
      removeSaved: id => { if (id === 'a2') throw new Error('locked'); gone.push(id); return { ok: true }; },
      deleteSecret: scope => (scope === 'ai-provider:prov_2' ? { ok: false, error: 'vault busy' } : (gone.push(scope), { ok: true }))
    };
    const sshVault = { removePassword: id => (id === 'host-2' ? { ok: false, error: 'denied' } : (gone.push(id), { ok: true })) };
    const res = await purgeSavedCredentials(ids, { accountsVault, sshVault });
    assert.deepEqual(gone, ['a1', 'host-1', 'ai-provider:prov_1']);
    assert.equal(res.removed, 3);
    assert.deepEqual(
      res.failures.map(x => `${x.kind}:${x.id}:${x.error}`),
      ['account:a2:locked', 'ssh-host:host-2:denied', 'ai-provider:prov_2:vault busy']
    );

    assert.deepEqual(collectSavedCredentialIds(join(tmp, 'nothing-here')), { accounts: [], sshHosts: [], aiProviders: [] });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
