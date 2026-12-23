import test from 'node:test';
import assert from 'node:assert/strict';
import { readPublicHammerPublication } from '../src/ama/public-hammer-publication.mjs';

const subject = { repo: 'example/widgets', prNumber: 577, branch: 'work-public-fixture' };
const opener = { repo: subject.repo, pr_number: subject.prNumber, branch: subject.branch, launch_request_id: 'lrq_opener' };
const launch = { launch_request_id: opener.launch_request_id, target_repo: subject.repo,
  ticket_identity: { version: 1, state: 'present' }, ticket_ref: 'FIXTURE-01' };

function readers(openerRow = opener, launchRow = launch) {
  return {
    readOpener: async (selector) => {
      assert.deepEqual(selector, { repo: subject.repo, prNumber: subject.prNumber });
      return { ok: true, rows: [openerRow] };
    },
    readLaunches: async (selector) => {
      assert.deepEqual(selector, { launch_request_ids: [opener.launch_request_id] });
      return { ok: true, rows: [launchRow] };
    },
    readPublicIdentity: (_, workerClass) => workerClass === 'hammer'
      ? { name: 'Public publisher', email: '123+fixture-publisher[bot]@users.noreply.github.com' } : null,
  };
}

test('private PR-open evidence verifies a public publisher without returning its ticket', async () => {
  for (const receipt of [launch, { ...launch, tenureId: 'fixture-tenure' }]) {
    assert.deepEqual(await readPublicHammerPublication(subject, readers(opener, receipt)), {
      ticketVerified: true, publisherLogins: ['fixture-publisher[bot]'],
    });
  }
});

test('public publication falls closed on foreign or missing receipt evidence', async () => {
  for (const deps of [
    readers({ ...opener, branch: 'different-branch' }),
    readers({ ...opener, repo: 'other/widgets' }),
    readers(opener, { ...launch, launch_request_id: 'lrq_other' }),
    readers(opener, { ...launch, ticket_identity: { version: 1, state: 'conflicting' } }),
    readers(opener, { ...launch, ticket_identity: { version: 2, state: 'present' } }),
    readers(opener, { ...launch, ticket_ref: '' }),
    { ...readers(), readPublicIdentity: () => null },
    { ...readers(), readOpener: async () => ({ ok: false }) },
  ]) assert.equal(await readPublicHammerPublication(subject, deps), null);
});
