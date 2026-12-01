import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { publishPushedHammerAttestation } from '../src/ama/hammer-pushed-attestation.mjs';
import { exactHammerValidation, fetchHammerHeadRange, hammerAttestationChain } from '../src/ama/hammer-head-validation.mjs';
import { closerAuthoredStaleEligible, proveCloserAuthoredStaleHead } from '../src/closer-authored-stale.mjs';
import { decideClosureOwner } from './helpers/closure-owner-fixture.mjs';
import classifyRescue from '../src/merge-agent-rescue-classifier.mjs';

const baseHead = 'a'.repeat(40), pushedHead = 'b'.repeat(40), nextHead = 'c'.repeat(40);

for (const credential of ['HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN',
  'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND', 'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND',
  'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND', 'missing']) {
  test(`pushed attestation CLI authenticates every API call with ${credential}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'pushed-attestation-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'commonjs' }));
    const calls = join(dir, 'calls.jsonl');
    writeFileSync(join(dir, 'gh'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (process.env.GH_TOKEN !== 'synthetic-hammer-token') throw new Error('wrong API identity');
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[1] === 'graphql') console.log(JSON.stringify({ data: { viewer: { login: 'hammer-worker' } } }));
else if (args.includes('-f')) console.log(JSON.stringify({ id: 7 }));
else console.log('[]');
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`,
      HAMMER_LACEY_GH_TOKEN: '', MERGE_AGENT_GH_TOKEN: '',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: '', MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND: '',
      HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: '', HAM_ROOT_DIR: '',
      GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json'),
      GITHUB_TOKEN: 'synthetic-runner-token', GH_TOKEN: 'synthetic-builder-token' };
    if (credential !== 'missing') env[credential] = credential.endsWith('_REFRESH_COMMAND')
      ? "printf '%s' synthetic-hammer-token" : 'synthetic-hammer-token';
    env.HAM_ATTESTATION_SCOPE_ADMISSIONS = credential === 'HAMMER_LACEY_GH_TOKEN'
      ? JSON.stringify([{ path: 'docs/published.md', source: 'review' }]) : '';
    const result = spawnSync(process.execPath,
      [resolve(import.meta.dirname, '../bin/hammer-pushed-attestation.mjs'), 'fixture/repo', '42', baseHead, pushedHead],
      { env, encoding: 'utf8', timeout: 30000 });
    if (credential === 'missing') {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no entitled hammer token/);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { published: true, commentId: 7 });
      const requests = readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(requests.length, 3, 'viewer, existing comments and publication all use the entitled token');
      assert.ok(requests.at(-1).some(arg => arg.includes(`HAM-Pushed-Head: ${pushedHead}`)));
      if (env.HAM_ATTESTATION_SCOPE_ADMISSIONS) {
        assert.ok(requests.at(-1).some(arg => arg.includes('docs/published.md — cited in the final review')));
      }
    }
  });
}

function fixture(author = 'hammer-worker') {
  const comments = [], writes = [];
  const api = async (path, input) => {
    if (path === 'graphql') return { data: { viewer: { login: author } } };
    if (!input) return comments;
    writes.push(input);
    const comment = { id: writes.length, body: input.body, user: { login: author } };
    comments.push(comment);
    return comment;
  };
  return { comments, writes, args: { repo: 'example/repo', prNumber: 42, baseHead, pushedHead, api } };
}

test('remediation comments disclose each admitted path and its specific reason', async () => {
  const scopeAdmissions = [
    { path: 'tests/sample.test.mjs', source: 'local', check: 'Focused suite', via: 'command' },
    { path: 'fixtures/sample.txt', source: 'ci', check: 'Required tests', via: 'failure location' },
    { path: 'docs/sample.md', source: 'review' },
  ];
  for (const scopeOnly of [false, true]) {
    const f = fixture();
    await publishPushedHammerAttestation({ ...f.args, scopeAdmissions, scopeOnly });
    const [{ body }] = f.comments;
    assert.doesNotMatch(body, /tests\/sample\.test\.mjs/u);
    assert.match(body, /fixtures\/sample\.txt — required CI check Required tests named it in its failure location/u);
    assert.match(body, /docs\/sample\.md — cited in the final review/u);
    assert.equal(Boolean(hammerAttestationChain(f.comments, baseHead, pushedHead)), !scopeOnly);
    assert.equal((await publishPushedHammerAttestation({ ...f.args, scopeAdmissions, scopeOnly })).duplicate, true);
  }
});

test('HAMATTEST-02: pushed provenance survives an unvalidated no-merge exit and all readers agree', async () => {
  const f = fixture();
  assert.equal((await publishPushedHammerAttestation(f.args)).published, true);
  const comment = f.comments[0];
  comment.body += '\nHAM closing status — no merge. CI unavailable. Stopped before lease.\n';
  assert.match(comment.body, /HAM-CI-Validated: false/);
  assert.equal(exactHammerValidation(comment, pushedHead), false);
  const headProof = await proveCloserAuthoredStaleHead({ reviewedHead: baseHead, currentHead: pushedHead, comments: f.comments });
  assert.equal(headProof.proven, true);
  const range = await fetchHammerHeadRange({ repo: 'example/repo', reviewedHead: baseHead,
    currentHead: pushedHead, comments: f.comments, env: {},
    get: () => assert.fail('App provenance needs no commit-author fallback') });
  assert.equal(range.proof, 'hammer-app-attestation-chain');
  for (const [checksConclusion, decision] of [['PENDING', 'retry'], ['FAILURE', 'not-eligible'],
    [null, 'not-eligible'], ['SUCCESS', 'eligible']]) {
    const result = closerAuthoredStaleEligible({ headProof, verdict: 'settled-success',
      blockingFindingState: 'known', blockingFindingCount: 0, checksConclusion, mergeability: 'MERGEABLE' });
    assert.equal(result.carryForward, true);
    assert.equal(result.decision, decision);
    assert.equal(result.eligible, checksConclusion === 'SUCCESS');
    const closureOwner = decideClosureOwner({ closerAuthoredStale: result,
      reviewState: { headSha: baseHead, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
        nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      currentHead: pushedHead, checks: checksConclusion, mergeable: 'MERGEABLE' });
    assert.notEqual(closureOwner.owner, 'review', 'ownership and rescue honor the same carried verdict');
    assert.notEqual(classifyRescue({ closureOwner }).decision, 'rereview-eligible');
  }
  assert.equal((await publishPushedHammerAttestation(f.args)).duplicate, true);
  assert.equal(f.writes.length, 1);
});

test('HAMATTEST-02: foreign pushed edges and ambiguous pairs confer no provenance', async () => {
  const f = fixture('builder');
  await assert.rejects(publishPushedHammerAttestation(f.args), /entitled hammer App/);
  assert.equal(f.writes.length, 0);
  const body = `HAM-Base-Head: ${baseHead}\nHAM-Pushed-Head: ${pushedHead}\n`;
  for (const comment of [
    { author: 'builder', body }, { author: 'untrusted-operator', body },
    { author: 'hammer-worker', body: body + `HAM-Base-Head: ${nextHead}\n` },
    { author: 'hammer-worker', body: body + `HAM-Pushed-Head: ${nextHead}\n` },
    { author: 'hammer-worker', body: body + `HAM-Validated-Head: ${nextHead}\n` },
  ]) assert.equal(hammerAttestationChain([comment], baseHead, pushedHead), null);
});

test('HAMATTEST-02: mixed pushed/validated chains preserve validated behavior and exclude later foreign heads', () => {
  const comments = [
    { author: 'hammer-worker', body: `HAM-Base-Head: ${pushedHead}\nHAM-Validated-Head: ${nextHead}` },
    { author: { login: 'hammer-worker' }, body: `HAM-Base-Head: ${baseHead}\nHAM-Pushed-Head: ${pushedHead}` },
  ];
  assert.equal(exactHammerValidation(comments[0], nextHead), true);
  assert.deepEqual(hammerAttestationChain(comments, baseHead, nextHead), [pushedHead, nextHead]);
  assert.equal(hammerAttestationChain(comments, baseHead, 'd'.repeat(40)), null);
});

test('HAMATTEST-02: unchanged publication writes nothing; read and credential failures never claim success', async () => {
  const f = fixture();
  assert.equal((await publishPushedHammerAttestation({ ...f.args, pushedHead: baseHead })).published, false);
  assert.equal(f.writes.length, 0);
  await assert.rejects(publishPushedHammerAttestation({ ...f.args, baseHead: '' }), /invalid/);
  await assert.rejects(publishPushedHammerAttestation({ ...f.args, api: async () => { throw new Error('credentials unavailable'); } }), /credentials unavailable/);
});


test('CEILINGOWNER-01: ownership and rescue retain the final hammer for an unproven head at the ceiling', async () => {
  const headProof = await proveCloserAuthoredStaleHead({ reviewedHead: baseHead, currentHead: pushedHead, comments: [] });
  const closerAuthoredStale = closerAuthoredStaleEligible({ headProof });
  const closureOwner = decideClosureOwner({ closerAuthoredStale, attested: true,
    reviewState: { headSha: baseHead, verdict: 'approved' }, currentHead: pushedHead,
    roundsLeft: false, reviewCeilingReached: true });
  assert.equal(closureOwner.action, 'hammer');
  assert.equal(closureOwner.actor, 'hammer');
  assert.equal(closureOwner.reason, 'review-ceiling');
  assert.equal(classifyRescue({ closureOwner }).decision, 'hammer-eligible');
});
