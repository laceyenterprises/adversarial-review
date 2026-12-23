// Synthetic GitHub and exact-head gate boundaries for the rendered shell phases.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

// The shell starts this program for every fake gh read. Load production policy
// only in modes that exercise it, so a JSON field read does not initialize the
// eligibility graph and native lane store in a fresh Node process.

const dir = process.env.FIXTURE_DIR;
const path = join(dir, 'state.json');
const state = JSON.parse(readFileSync(path));
const save = () => writeFileSync(path, JSON.stringify(state));
const log = (kind, value) => appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ kind, value }) + '\n');
const git = (...args) => execFileSync(process.env.REAL_GIT, args, { encoding: 'utf8' }).trim();
const localHead = () => git('rev-parse', 'HEAD');
const args = process.argv.slice(2);
const retryScenario = process.env.SCENARIO.startsWith('ci-') || process.env.SCENARIO === 'prepredicate-base-retry';

if (args[0] === 'advance-base') {
  git('--git-dir', join(dir, 'remote.git'), 'update-ref', 'refs/heads/main', state.nextBase, state.base);
  save();
} else if (args[0] === 'legacy') {
  const { legacyLaneWriteMain } = await import('../../bin/legacy-lane-write.mjs');
  const { runLegacyLaneWrite } = await import('../../src/finalization/legacy-lane-write.mjs');
  const { runCommandKeepingOutput } = await import('../../src/run-command-keeping-output.mjs');
  // The rendered shell and real lane writer must share the advancing fixture
  // clock; mixing the synthetic shell deadline with wall time expires it.
  const laneArgs = args.slice(1);
  laneArgs[laneArgs.indexOf('--root') + 1] = dir;
  process.exitCode = await legacyLaneWriteMain(laneArgs, {
    run: options => runLegacyLaneWrite({ ...options,
      now: () => new Date(Number(readFileSync(join(dir, 'clock'), 'utf8')) * 1000).toISOString(),
      // Server refusals need real spawn evidence before the shell can classify
      // their transport result. Other scenarios keep the lightweight gh shim.
      ...(process.env.SCENARIO.startsWith('server-') ? { exec: (_command, argv, opts) =>
        runCommandKeepingOutput(process.execPath, argv, opts) } : {}),
    }),
  });
} else if (args[0] === 'pushed') {
  const { publishPushedHammerAttestation } = await import('../../src/ama/hammer-pushed-attestation.mjs');
  const [baseHead, pushedHead] = args.slice(-2);
  assert.equal(pushedHead, state.head);
  await publishPushedHammerAttestation({ repo: 'fixture/repo', prNumber: 42, baseHead, pushedHead,
    api: async (endpoint, input) => {
      if (endpoint === 'graphql') return { data: { viewer: { login: 'hammer-worker' } } };
      if (!input) return [];
      assert.ok(!input.body.includes('HAM-Validated-Head:'));
      appendFileSync(join(dir, 'pushed-comments'), input.body + '\n');
      log('pushed-edge', { baseHead, pushedHead });
      return { id: 42 };
    } });
} else if (args[0] === 'gate') {
  const { classifyCheckRollup } = await import('../../src/checks-summary.mjs');
  const { evaluateMergeEligibility } = await import('../../src/ama/merge-eligibility.mjs');
  const expected = process.env.POST_REMEDIATION_SHA;
  assert.equal(expected, state.retried ? state.nextRebased : state.rebased);
  assert.equal(localHead(), expected);
  if (!state.retried) assert.equal(readFileSync(join(dir, 'validated-head'), 'utf8').trim(), expected);
  state.checkReads = (state.checkReads || 0) + 1;
  // A stale BEHIND snapshot settles independently of update-branch.
  if (process.env.SCENARIO === 'no-op' && state.checkReads >= 2) state.behind = false;
  if (retryScenario && state.checkReads === 1) {
    assert.equal(existsSync(join(dir, 'lease-held')), false);
    // A synthetic daemon finishes during the lease-free wait and advances main.
    git('--git-dir', join(dir, 'remote.git'), 'update-ref', 'refs/heads/main', state.nextBase, state.base);
    state.behind = true;
  }
  const now = Number(readFileSync(join(dir, 'clock'), 'utf8'));
  const pending = (process.env.SCENARIO === 'prepredicate-timeout') ||
    (process.env.SCENARIO === 'prepredicate-green' && now < 1700000060) ||
    (['pending', 'ci-clean-pending'].includes(process.env.SCENARIO) && state.checkReads === 1);
  if (process.env.SCENARIO === 'ci-absent-conflict-moved') state.head = state.foreign;
  const absentConflict = process.env.SCENARIO.startsWith('ci-absent-conflict');
  let checks = absentConflict || process.env.SCENARIO === 'initial-unknown' ? [] : [{ name: 'fixture-test', status: pending ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion: pending ? null : 'SUCCESS' }];
  const outcome = process.env.SCENARIO === 'workflow-new' ? 'green'
    : process.env.SCENARIO.startsWith('workflow-') ? process.env.SCENARIO.slice('workflow-'.length) : null;
  const requiredContexts = outcome ? ['unit-tests'] : [];
  if (outcome) {
    checks = [{ name: 'leak-scan', conclusion: 'SUCCESS' }];
    if (outcome === 'reported') checks.push({ name: 'unit-tests', status: 'QUEUED' });
    if (state.dispatchHead && outcome === 'moved') state.head = state.foreign;
    if (state.dispatchHead && ['green', 'red'].includes(outcome)) {
      checks.push({ name: 'unit-tests', conclusion: outcome === 'green' ? 'SUCCESS' : 'FAILURE' });
    }
  }
  const mergeStateStatus = process.env.SCENARIO === 'initial-unknown' ? 'UNKNOWN' : process.env.SCENARIO.startsWith('ci-clean-') ? 'CLEAN' : state.behind ? 'BEHIND' : 'CLEAN';
  const mergeable = process.env.SCENARIO === 'initial-unknown' ? 'UNKNOWN' : !state.retried && (process.env.SCENARIO === 'ci-disjoint-conflict' || absentConflict) ? 'CONFLICTING' : 'MERGEABLE';
  const verdict = evaluateMergeEligibility({ verdict: 'settled-success', leaseHeld: true,
    requiredChecks: checks, requiredCheckContexts: requiredContexts, branchProtectionRequired: process.env.HAM_BRANCH_PROTECTION_REQUIRED === 'true', mergeable,
    requiresUpToDateBranch: process.env.HAM_REQUIRES_UP_TO_DATE !== '0',
    mergeStateStatus, prState: 'OPEN', labels: [], candidateHead: state.head, validatedHead: expected });
  log('checks', { at: Number(readFileSync(join(dir, 'clock'), 'utf8')), head: expected, held: existsSync(join(dir, 'lease-held')), conclusion: classifyCheckRollup(checks) });
  // Model a slow final read without scheduling a real Node child under a
  // one-second alarm. Production still observes the same absolute deadline.
  if (['prepredicate-timeout', 'initial-unknown'].includes(process.env.SCENARIO) && state.checkReads === 2) {
    const latency = Number(process.env.FIXTURE_FINAL_READ_LEAD_SECONDS) - 1;
    assert.ok(Number.isInteger(latency) && latency > 0);
    writeFileSync(join(dir, 'clock'), String(now + latency));
    log('gate-latency', { seconds: latency, completedAt: now + latency });
  }
  save();
  console.log(JSON.stringify({ ok: verdict.eligible, reasons: verdict.reasons, state: 'OPEN',
    headMatches: state.head === expected, liveHead: state.head, expectedHead: expected,
    checksConclusion: classifyCheckRollup(checks, { requiredContexts }), mergeable, mergeStateStatus,
    ...(outcome && { requiredContexts, baseSha: state.base,
      ...(!checks.some(check => check.name === 'unit-tests') && { dispatchRollup: checks }) }),
    reviewValidatedAt: '2026-01-01T00:00:00Z' }));
} else if (args[0] === 'initial-predicate') {
  const at = Number(readFileSync(join(dir, 'clock'), 'utf8'));
  if (process.env.SCENARIO === 'prepredicate-green') assert.ok(at >= 1700000060);
  assert.ok(existsSync(join(dir, 'lease-held')));
  log('initial-predicate', { at, head: state.head });
  const workflowPending = process.env.SCENARIO.startsWith('workflow-') && !state.dispatchHead;
  console.log(JSON.stringify({ eligible: !workflowPending, ...(workflowPending && { reasons: ['ci-not-green'] }),
    trace: { headMatch: { current: state.head }, branchProtection: { required: false } } }));
} else if (args[0] === 'predicate') {
  const { hammerRangeMatches } = await import('../../src/ama/hammer-head-validation.mjs');
  const claim = JSON.parse(readFileSync(args[args.indexOf('--ham-terminal-remediation') + 1]));
  assert.equal(claim.commit.sha, state.nextRebased);
  assert.deepEqual(claim.auditComment.findings, JSON.parse(readFileSync(join(dir, 'terminal-remediation.json'))).auditComment.findings,
    'retry must preserve the original blocking and non-blocking source findings');
  assert.equal(claim.auditComment.body, state.publishedBody,
    'retry predicate must use the audit body produced by retry publication');
  assert.ok(state.publishedBody.includes(state.nextRebased));
  const range = JSON.parse(readFileSync(args[args.indexOf('--ham-range') + 1]));
  assert.equal(hammerRangeMatches(range, state.reviewed, state.nextRebased), true,
    'retry predicate must receive fresh exact-head range evidence');
  assert.ok(range.commits.includes(state.nextRebased));
  log('predicate', state.nextRebased);
  console.log(JSON.stringify({ eligible: true,
    trace: { headMatch: { current: state.nextRebased }, branchProtection: { required: false } } }));
} else if (args[0] === 'range') {
  assert.deepEqual(args.slice(2), ['fixture/repo', state.reviewed, state.head, '--pr', 'https://github.com/fixture/repo/pull/42']);
  log('range', state.head);
  console.log(JSON.stringify({ verified: true, reviewedHead: state.reviewed, currentHead: state.head,
    baseSha: state.reviewed, commits: state.reviewed === state.head ? [] : [state.head] }));
} else if (args[0] === 'gh') {
  args.shift();
  log('gh', args);
  if (args[0] === 'api' && args.includes('--hostname') && process.env.SCENARIO.startsWith('workflow-')) {
    const { requiredWorkflowGitHub, workflowFile } = await import('../helpers/required-workflow-fixture.mjs');
    const gh = requiredWorkflowGitHub({ repo: 'fixture/repo', head: state.head, baseSha: state.base });
    if (process.env.SCENARIO === 'workflow-fork') gh.fork = true;
    if (process.env.SCENARIO === 'workflow-missing') gh.files = [];
    if (process.env.SCENARIO === 'workflow-ambiguous') gh.files.push(workflowFile('other.yml'));
    const { stdout } = await gh.execFileImpl('gh', args);
    if (gh.posts.length) {
      assert.ok(existsSync(join(dir, 'lease-held')));
      state.dispatchHead = gh.posts[0];
      log('required-workflow', state.dispatchHead);
      save();
    }
    console.log(stdout);
  } else if (args[0] === 'api' && args[1] === 'graphql' && args.some(arg => arg.includes('updatePullRequestBranch'))) {
    assert.ok(args.some(arg => arg.includes('updateMethod: REBASE')));
    assert.ok(args.includes(`head=${state.head}`));
    assert.ok(args.includes('id=synthetic-pr'));
    assert.equal(localHead(), state.head);
    assert.ok(existsSync(join(dir, 'lease-held')));
    if (['conflict', 'initial-absent-conflict', 'initial-dirty-conflict'].includes(process.env.SCENARIO) || (state.checkReads && ['ci-conflict', 'ci-disjoint-conflict', 'ci-absent-conflict'].includes(process.env.SCENARIO))) {
      console.error('synthetic rebase conflict: resolve conflicts');
      process.exit(1);
    }
    const target = state.checkReads ? state.nextRebased : state.rebased;
    git('--git-dir', join(dir, 'remote.git'), 'update-ref', 'refs/heads/topic', target, state.head);
    const previous = state.head;
    state.head = target;
    state.updateAcknowledged = true;
    state.visibilityReads = 0;
    if (state.checkReads) state.retried = true;
    state.behind = false;
    save();
    console.log(JSON.stringify({ data: { updatePullRequestBranch: { pullRequest: { headRefOid: process.env.SCENARIO.includes('old-reply') ? previous : target } } } }));
  } else if (args[0] === 'pr' && args[1] === 'view') {
    if (args.includes('body,headRefOid,state,isDraft,labels,statusCheckRollup') &&
      (process.env.SCENARIO === 'lease-probe-exhausted' ||
        (process.env.SCENARIO === 'prepredicate-probe-exhausted' && state.checkReads))) {
      state.leaseProbeFailures = (state.leaseProbeFailures || 0) + 1;
      save();
      console.error('HTTP 502: synthetic lease probe failure');
      process.exit(1);
    }
    if (args.includes('id') && args.includes('--jq')) {
      state.idReads = (state.idReads || 0) + 1;
      if (state.checkReads && process.env.SCENARIO === 'ci-id-deadline') writeFileSync(join(dir, 'clock'), '1700000900');
      save();
      if (process.env.SCENARIO === 'id-exhausted' || process.env.SCENARIO === 'id-permanent' ||
        (process.env.SCENARIO === 'id-transient' && state.idReads === 1)) {
        console.error(process.env.SCENARIO === 'id-permanent' ? 'HTTP 403: Forbidden' : 'HTTP 502: Bad Gateway');
        process.exit(1);
      }
      console.log('synthetic-pr'); process.exit(0);
    }
    if (args.includes('number,headRefOid,state,isDraft,mergeable,mergeStateStatus,labels,statusCheckRollup,author,baseRefName') &&
      ((process.env.SCENARIO.startsWith('snapshot-') && process.env.SCENARIO !== 'snapshot-lag' && state.head === state.rebased) ||
        (process.env.SCENARIO.startsWith('ci-snapshot-') && state.retried))) {
      state.snapshotReads = (state.snapshotReads || 0) + 1;
      save();
      if (!process.env.SCENARIO.endsWith('transient') || state.snapshotReads === 1) {
        state.snapshotFailures = (state.snapshotFailures || 0) + 1;
        save();
        console.error(process.env.SCENARIO.endsWith('permanent')
          ? 'HTTP 403: Forbidden' : 'HTTP 502: synthetic post-rebase snapshot failure');
        process.exit(1);
      }
    }
    if (state.updateAcknowledged && args.includes('number,headRefOid,state,isDraft,mergeable,mergeStateStatus,labels,statusCheckRollup,author,baseRefName') &&
      (process.env.SCENARIO.includes('old-reply') || process.env.SCENARIO === 'snapshot-lag')) {
      state.visibilityReads = (state.visibilityReads || 0) + 1;
      save();
      if (process.env.SCENARIO === 'old-reply-never' || state.visibilityReads === 1) {
        console.log(JSON.stringify({ headRefOid: state.retried ? state.rebased : state.original, baseRefName: 'main', state: 'OPEN' }));
        process.exit(0);
      }
      if (process.env.SCENARIO === 'old-reply-foreign') { state.head = state.foreign; save(); }
    }
    if (process.env.SCENARIO === 'foreign-after-rebase' && state.behind === false) {
      state.head = state.foreign; save();
    }
    if (args.includes('headRefOid') && args.includes('--jq')) {
      state.headReads = (state.headReads || 0) + 1;
      if (process.env.SCENARIO === 'foreign-recovery' && state.headReads > 1) state.head = state.foreign;
      save();
      console.log(state.head);
    } else if (args.includes('body')) console.log('Synthetic change.');
    else if (args.includes('reviews')) console.log('{"reviews":[]}');
    else if (args.includes('title')) console.log('Repair synthetic surface');
    else console.log(JSON.stringify({ number: 42, headRefOid: state.head, baseRefName: 'main',
      state: state.merged ? 'MERGED' : state.checkReads && process.env.SCENARIO === 'ci-closed' ? 'CLOSED' : 'OPEN', isDraft: false, mergeable: process.env.SCENARIO === 'initial-unknown' ? 'UNKNOWN' : process.env.SCENARIO === 'initial-absent-conflict' ? 'CONFLICTING' : 'MERGEABLE',
      mergeStateStatus: ['initial-unknown', 'initial-absent-conflict'].includes(process.env.SCENARIO) ? 'UNKNOWN' : process.env.SCENARIO === 'initial-dirty-conflict' ? 'DIRTY' : state.behind ? 'BEHIND' : 'CLEAN', labels: state.checkReads && ['ci-canceled', 'ci-absent-conflict-canceled'].includes(process.env.SCENARIO) ? [{ name: 'no-merge-hold' }] : [], statusCheckRollup: [],
      mergedAt: state.merged ? '2026-01-01T00:00:00Z' : null, mergeCommit: { oid: state.base } }));
  } else if (args[0] === 'api' && args.includes('graphql')) {
    console.log(JSON.stringify({ login: 'hammer-worker', databaseId: 77 }));
  } else if (args[0] === 'api' && args.some(arg => arg.endsWith('required_status_checks'))) {
    console.log(JSON.stringify({ strict: !['initial-disjoint', 'ci-disjoint', 'ci-disjoint-conflict', 'ci-disjoint-lease-delay'].includes(process.env.SCENARIO) }));
  } else if (args[0] === 'api' && args.some(arg => arg.includes('/commits/'))) {
    console.log(JSON.stringify({ sha: state.head, parents: [{ sha: state.nextBase }] }));
  } else if (args[0] === 'api' && args.includes('repos/fixture/repo/pulls/42')) {
    console.log(JSON.stringify({ state: 'open', head: { sha: state.head } }));
  } else if (args[0] === 'api' && args.some(arg => arg.startsWith('repos/fixture/repo/pulls/42/reviews?'))) {
    console.log('[]');
  } else if (args[0] === 'api' && args.includes('--paginate')) {
    console.log('[]');
  } else if (args[0] === 'pr' && args[1] === 'comment') {
    if (process.env.SCENARIO === 'ci-absent-conflict-publish-failed') {
      console.error('synthetic publication failure');
      process.exit(1);
    }
    if (process.env.SCENARIO.startsWith('capped-')) {
      assert.equal(existsSync(join(dir, 'lease-held')), false);
      assert.match(args[args.indexOf('--body') + 1], /HAM closing status/);
      process.exit(0);
    }
    assert.equal(localHead(), state.head);
    assert.ok(existsSync(join(dir, 'lease-held')));
    const body = args[args.indexOf('--body') + 1];
    assert.ok(body.includes(`HAM-Validated-Head: ${state.head}`));
    appendFileSync(join(dir, 'comments'), body + '\n');
    state.publishedBody = body;
    save();
  } else if (args[0] === 'pr' && args[1] === 'merge') {
    assert.ok(!state.retried, 'a new head published during CI requires independent review');
    assert.equal(args[args.indexOf('--match-head-commit') + 1], state.rebased);
    assert.ok(state.checkReads >= (process.env.SCENARIO === 'pending' ? 2 : 1), 'must read exact-head checks');
    assert.ok(existsSync(join(dir, 'lease-held')));
    if (['server-base-conflict', 'server-stable-conflict', 'server-base-auth'].includes(process.env.SCENARIO)) {
      if (process.env.SCENARIO !== 'server-stable-conflict') {
        git('--git-dir', join(dir, 'remote.git'), 'update-ref', 'refs/heads/main', state.nextBase, state.base);
      }
      console.error(process.env.SCENARIO === 'server-base-auth' ? 'HTTP 403: Forbidden' : 'Pull request is not mergeable: server rebase conflict');
      process.exit(1);
    }
    state.merged = true;
    save();
  } else throw new Error(`unexpected fake gh call: ${JSON.stringify(args)}`);
} else throw new Error(`unexpected fixture mode: ${args[0]}`);
