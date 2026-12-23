import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, loadConfigRuntime } from '../src/config-loader.mjs';
import { CFG_JSON_SCHEMA, schemaForConfig, schemaV1 } from '../src/config-schema.mjs';

test('OAuth account emails default empty and validate after the cascade', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oauth-email-'));
  try {
    const topPath = join(dir, 'config.yaml');
    const localPath = join(dir, 'config.local.yaml');
    const contractDir = join(dir, 'platform', 'contracts', 'generated');
    const contractPath = join(contractDir, 'config.schema.json');
    const options = { topPath, env: { AGENT_OS_ROOT: dir } };
    const load = () => loadConfig(options);
    const bundledOAuth = schemaV1().__keys.oauth.__keys;
    assert.equal(Object.hasOwn(bundledOAuth, 'account_email'),
      Object.hasOwn(CFG_JSON_SCHEMA.properties.oauth.properties, 'account_email'));
    const legacyContract = structuredClone(CFG_JSON_SCHEMA);
    delete legacyContract.properties.oauth.properties.account_email;
    mkdirSync(contractDir, { recursive: true });
    writeFileSync(contractPath, JSON.stringify(legacyContract));
    writeFileSync(topPath, JSON.stringify({ version: 1 }));
    assert.deepEqual(load().get('oauth.account_email'), {});
    const account = { family: 'codex', broker_provider: 'codex', allowed_models: ['example/model'], concurrency: 1, account_email: 'codex@example.com' };
    const addresses = { 'claude-code': 'claude@example.com', 'gemini/seat-1': '' };
    const write = (accountEmail, authPaths) => writeFileSync(localPath, JSON.stringify({ oauth: {
      token_accounts: { 'example-account': { ...account, account_email: accountEmail } }, account_email: authPaths,
    } }));
    writeFileSync(topPath, JSON.stringify({ version: 1, oauth: { account_email: { 'claude-code-corp': 'corp@example.com' } } }));
    write(account.account_email, addresses);
    assert.deepEqual(load().get('oauth.token_accounts'), { 'example-account': account });
    assert.deepEqual(load().get('oauth.account_email'), addresses);
    write('codex@example.com\n', addresses);
    assert.throws(load, /example-account\.account_email: expected email/);
    write(account.account_email, { 'gemini/seat-1': 'private-marker' });
    for (const read of [load, () => loadConfigRuntime(options)]) {
      assert.throws(read, error => error.key === 'oauth.account_email.gemini/seat-1'
        && error.message.includes('oauth.account_email.gemini/seat-1: expected email')
        && error.source === localPath
        && !error.message.includes('private-marker'));
    }
    write(account.account_email, { 'private-marker@example.com': '' });
    assert.throws(load, error => error.key === 'oauth.account_email'
      && error.message.includes('unknown auth path')
      && !error.message.includes('private-marker'));

    legacyContract.properties.oauth.properties.account_email = { type: 'object', additionalProperties: { type: 'string' } };
    writeFileSync(contractPath, JSON.stringify(legacyContract));
    assert.equal(schemaForConfig(contractPath).__keys.oauth.__keys.account_email.__type, 'dict');
    write(account.account_email, addresses);
    assert.deepEqual(load().get('oauth.account_email'), addresses);
    write(account.account_email, { 'gemini/seat-1': ['private-marker@example.com'] });
    assert.throws(load, error => error.message.includes('oauth.account_email')
      && !error.message.includes('private-marker'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
