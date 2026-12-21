import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config-loader.mjs';

test('OAuth account emails default empty and validate after the cascade', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oauth-email-'));
  try {
    const topPath = join(dir, 'config.yaml');
    const localPath = join(dir, 'config.local.yaml');
    const load = () => loadConfig({ topPath, env: {} });
    writeFileSync(topPath, JSON.stringify({ version: 1 }));
    assert.deepEqual(load().get('oauth.account_email'), {});
    const account = { family: 'codex', broker_provider: 'codex', allowed_models: ['example/model'], concurrency: 1, account_email: 'codex@example.com' };
    const addresses = { 'claude-code': 'claude@example.com', 'gemini/seat-1': '' };
    const write = (accountEmail, authPaths) => writeFileSync(localPath, JSON.stringify({ oauth: {
      token_accounts: { 'example-account': { ...account, account_email: accountEmail } }, account_email: authPaths,
    } }));
    write(account.account_email, addresses);
    assert.deepEqual(load().get('oauth.token_accounts'), { 'example-account': account });
    assert.deepEqual(load().get('oauth.account_email'), addresses);
    write('codex@example.com\n', addresses);
    assert.throws(load, /example-account\.account_email: expected email/);
    write(account.account_email, { 'gemini/seat-1': 'private-marker' });
    assert.throws(load, error => error.message.includes('oauth.account_email: expected email')
      && !error.message.includes('private-marker'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
