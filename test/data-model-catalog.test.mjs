import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const catalog = 'docs/data-model/catalog.json';
const fragment = 'docs/data-model/catalog.d/example.json';
const validator = 'scripts/validate-data-model-catalog.mjs';
const entry = {
  id: 'review-latency',
  title: 'Review latency events',
  path: 'docs/data-model/review-latency-events.md',
  store: 'review-latency.jsonl',
  schemaSurface: 'src/review-latency-event-writer.mjs',
  owner: 'watcher',
  relatedSchemaSurfaces: ['src/review-latency-report.mjs'],
};

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ar-catalog-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [validator, entry.path, entry.schemaSurface, ...entry.relatedSchemaSurfaces]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    copyFileSync(new URL(`../${file}`, import.meta.url), join(cwd, file));
  }
  const write = (file, text) => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const json = (file, value) => write(file, JSON.stringify(value));
  json(catalog, { version: 1, entries: [entry] });
  return { cwd, write, json };
}

test('validator accepts partial patches, new entries and legacy domain fragments with an older projection', t => {
  const { cwd, json } = fixture(t);
  json(fragment, { version: 1, entries: [{ id: entry.id, description: 'updated' }, { ...entry, id: 'new-store' }] });
  const { id, ...domain } = entry;
  json('docs/data-model/catalog.d/legacy.json', { domains: [domain] });
  json('docs/data-model/catalog.d/patch.json', { entries: [{ id, description: 'another patch' }] });

  const output = execFileSync(process.execPath, [validator], { cwd, encoding: 'utf8' });
  assert.match(output, /1 data-model catalog entries and 3 fragments/);
});

test('validator rejects malformed fragments with the source filename', t => {
  const { cwd, write } = fixture(t);
  const cases = [
    ['{', /catalog\.d\/example\.json:/],
    ['null', /must be an object/],
    ['{"version":2,"entries":[]}', /version must be 1/],
    ['{"entry":[]}', /expected an entries or domains array/],
    ['{"entries":{}}', /entries must be an array/],
    ['{"entries":[null]}', /entries\[0\] must be an object/],
    ['{"entries":[{"id":" "}]}', /id must not be empty/],
    ['{"entries":[{"id":"x"},{"id":"x"}]}', /duplicate id x/],
    ['{"entries":[{"id":"x","schemaSurface":7}]}', /schemaSurface must be a string/],
    ['{"entries":[{"id":"x","relatedSchemaSurfaces":[false]}]}', /relatedSchemaSurfaces entry must be a string/],
    ['{"domains":[{"title":"example"}]}', /path must be a string/],
  ];
  for (const [text, diagnostic] of cases) {
    write(fragment, text);
    const result = spawnSync(process.execPath, [validator], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1, text);
    assert.match(result.stderr, /catalog\.d\/example\.json/);
    assert.match(result.stderr, diagnostic);
  }
});

test('PR test step validates direct catalog inputs once and preserves the npm test call', t => {
  const { cwd, write, json } = fixture(t);
  const workflow = load(readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8'));
  const step = workflow.jobs.test.steps.find(({ name }) => name === 'Run kernel + adapter test suite');
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const commit = (...files) => {
    git('add', '--', ...files);
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  };
  const run = (shard = '0', base = 'HEAD^1') => spawnSync('bash', ['-e', '-c',
    `npm() { printf 'npm %s\\n' "$*"; }\n${step.run}`], {
    cwd, encoding: 'utf8', env: { ...process.env, AR_TEST_PR_BASE: base, AR_TEST_PR_SHARD: shard },
  });
  git('init', '-q');
  commit(validator, catalog, entry.path, entry.schemaSurface, ...entry.relatedSchemaSurfaces);

  json(catalog, { version: 1, entries: [{ ...entry, description: 'updated projection' }] });
  commit(catalog);
  const validCatalog = run();
  assert.equal(validCatalog.status, 0, validCatalog.stderr);
  assert.match(validCatalog.stdout, /validated .* 0 fragments\nnpm test\n/);

  json(fragment, { entries: [{ id: entry.id, description: 'catalog-only patch' }] });
  commit(fragment);
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /validated .* 1 fragments\nnpm test\n/);
  assert.equal(run('1').stdout, 'npm test\n');
  assert.equal(run('', '').stdout, 'npm test\n');

  write(fragment, '{');
  commit(fragment);
  const malformed = run();
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /catalog\.d\/example\.json/);
  assert.equal(malformed.stdout, '');

  write('docs/data-model/unrelated.json', '{}');
  commit('docs/data-model/unrelated.json');
  const unrelated = run();
  assert.equal(unrelated.status, 0, unrelated.stderr);
  assert.equal(unrelated.stdout, 'npm test\n');

  rmSync(join(cwd, fragment));
  commit(fragment);
  assert.match(run().stdout, /validated .* 0 fragments\nnpm test\n/);

  json(catalog, { version: 1, entries: [{ ...entry, schemaSurface: 'src/missing.mjs' }] });
  commit(catalog);
  const brokenCatalog = run();
  assert.equal(brokenCatalog.status, 1);
  assert.match(brokenCatalog.stderr, /schemaSurface does not exist/);
});
