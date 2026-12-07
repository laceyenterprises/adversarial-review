// CLOSERREARM-01: a closer budget spent by one revision of the closer's code
// gets one bounded re-arm when a different revision runs. Synthetic only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closerRevisionRearmKey, evaluateHammerRetryCap, readHammerRetryCapLedger,
  markHammerRetryCapExhausted, recordHammerRetryDispatch, rearmClosureOnCloserRevision } from '../src/ama/hammer-retry-cap.mjs';

const HEAD = 'c'.repeat(40);
const OTHER_HEAD = 'd'.repeat(40);
const REVISION_A = `git:${'1'.repeat(40)}`;
const REVISION_B = `git:${'2'.repeat(40)}`;
const REVISION_C = `git:${'3'.repeat(40)}`;
const identity = { repo: 'fixture/closer-rearm', prNumber: 77 };
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

function scratch(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'closerrearm-01-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}
const charge = (rootDir, launchRequestId, closerRevision, minute, extra = {}) => recordHammerRetryDispatch(rootDir,
  identity, { jobKey: HEAD, headSha: HEAD, launchRequestId, closerRevision, now: at(minute), ...extra });
function spend(rootDir, closerRevision) {
  charge(rootDir, 'lrq_spent_1', closerRevision, 1);
  charge(rootDir, 'lrq_spent_2', closerRevision, 2);
}
const cap = (rootDir, closerRevision, extra = {}) => evaluateHammerRetryCap(
  readHammerRetryCapLedger(rootDir, identity), { jobKey: HEAD, headSha: HEAD, closerRevision, ...extra });
const grant = (rootDir, closerRevision, extra = {}) => rearmClosureOnCloserRevision(rootDir, identity,
  { jobKey: HEAD, headSha: HEAD, closerRevision, now: at(10), ...extra });

test('every charge records the closer revision that made it', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  const charges = Object.values(readHammerRetryCapLedger(rootDir, identity).dispatchCharges);
  assert.deepEqual(charges.map(value => value.closerRevision), [REVISION_A, REVISION_A]);
});

test('exhausted at revision A, running B: one attempt is granted, recorded and consumed once', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(cap(rootDir, REVISION_B).capExhausted, true, 'fixture: exhausted before the grant');

  assert.deepEqual(grant(rootDir, REVISION_B), { granted: true, reason: 'closer-revision-changed' });
  const key = closerRevisionRearmKey(HEAD, REVISION_B);
  const receipt = readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key];
  assert.equal(receipt.state, 'pending');
  assert.deepEqual(receipt.spentRevisions, [REVISION_A]);
  const decision = cap(rootDir, REVISION_B);
  assert.equal(decision.capExhausted, false);
  assert.equal(decision.closerRevisionRearmApplied, true);
  assert.equal(cap(rootDir, REVISION_A).capExhausted, true, 'the grant is for revision B only');

  // A second evaluation grants nothing more, and the pending grant is not doubled.
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });

  // The attempt consumes the grant; the charge keeps the counters honest.
  charge(rootDir, 'lrq_rearmed', REVISION_B, 11);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.closerRevisionRearms[key].state, 'consumed');
  assert.equal(ledger.closerRevisionRearms[key].launchRequestId, 'lrq_rearmed');
  assert.equal(ledger.attemptCount, 3);
  assert.equal(ledger.lifetimeAttemptCount, 3);
  const after = cap(rootDir, REVISION_B);
  assert.equal(after.capExhausted, true, 'exactly one attempt');
  assert.equal(after.closerRevisionRearmApplied, undefined);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
});

test('exhausted at A, running A: unchanged', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.deepEqual(grant(rootDir, REVISION_A), { granted: false, reason: 'same-revision' });
  assert.equal(cap(rootDir, REVISION_A).capExhausted, true);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms, undefined);
});

test('a revision that already made a charge in the series has had its attempt', t => {
  const rootDir = scratch(t);
  charge(rootDir, 'lrq_old', REVISION_A, 1);
  charge(rootDir, 'lrq_new', REVISION_B, 2);
  assert.equal(cap(rootDir, REVISION_B).capExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'same-revision' });
  // The next revision is a different code version and gets its own attempt.
  assert.equal(grant(rootDir, REVISION_C).granted, true);
});

test('the lifetime cap still applies: no re-arm once it is spent', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  const lifetimeDispatchCeiling = 2;
  assert.equal(cap(rootDir, REVISION_B, { lifetimeDispatchCeiling }).lifetimeCapExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling }),
    { granted: false, reason: 'lifetime-ceiling-reached' });
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling: 0 }),
    { granted: false, reason: 'lifetime-ceiling-reached' });
  assert.equal(cap(rootDir, REVISION_B, { lifetimeDispatchCeiling }).capExhausted, true);
  // A grant made while lifetime budget remained cannot outlive the ceiling.
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  const spentLifetime = cap(rootDir, REVISION_B, { lifetimeDispatchCeiling });
  assert.equal(spentLifetime.capExhausted, true);
  assert.equal(spentLifetime.closerRevisionRearmApplied, undefined);
});

test('an unspent budget, an unknown revision and a different series grant nothing', t => {
  const rootDir = scratch(t);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'no-series' });
  charge(rootDir, 'lrq_one', REVISION_A, 1);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'cap-not-exhausted' });
  charge(rootDir, 'lrq_two', REVISION_A, 2);
  assert.equal(grant(rootDir, null).granted, false);
  assert.equal(grant(rootDir, '').granted, false);
  assert.deepEqual(rearmClosureOnCloserRevision(rootDir, identity,
    { jobKey: OTHER_HEAD, headSha: HEAD, closerRevision: REVISION_B }), { granted: false, reason: 'no-series' });
});

test('a head change keeps its reset semantics: the grant names its head only', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  // The same series on a different head is not covered by the first head's grant.
  const other = evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, identity),
    { jobKey: HEAD, headSha: OTHER_HEAD, closerRevision: REVISION_B });
  assert.equal(other.closerRevisionRearmApplied, undefined);
  // A fresh review (new job key) resets the series as before; the grant is not spent on it.
  const fresh = evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, identity),
    { jobKey: OTHER_HEAD, headSha: HEAD, closerRevision: REVISION_B });
  assert.equal(fresh.jobKeyChanged, true);
  assert.equal(fresh.closerRevisionRearmApplied, undefined);
});

test('a budget spent before charges recorded a revision re-arms once for the running revision', t => {
  const rootDir = scratch(t);
  spend(rootDir, null);
  const charges = Object.values(readHammerRetryCapLedger(rootDir, identity).dispatchCharges);
  assert.deepEqual(charges.map(value => value.closerRevision), [null, null]);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  assert.equal(grant(rootDir, REVISION_B).granted, false);
});

test('the receipt is permanent: suppression and later charges keep it', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  const key = closerRevisionRearmKey(HEAD, REVISION_B);
  markHammerRetryCapExhausted(rootDir, identity, { jobKey: HEAD, headSha: HEAD, attemptCount: 2, alertEmitted: true, now: at(12) });
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key].state, 'pending');
  charge(rootDir, 'lrq_rearmed', REVISION_B, 13);
  charge(rootDir, 'lrq_later', REVISION_B, 14);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key].state, 'consumed');
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
});
