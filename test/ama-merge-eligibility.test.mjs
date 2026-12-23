import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  evaluateMergeEligibility,
  ELIGIBLE_MERGE_VERDICTS,
  MERGE_ELIGIBILITY_REASONS,
  __testables__,
} from '../src/ama/merge-eligibility.mjs';

const HEAD = 'd1c064df0f16dff999adeb51484fcd0a8a0747b6';
const ROOT = fileURLToPath(new URL('..', import.meta.url));

// A fully-eligible snapshot: settled-success verdict, two green check-runs, an
// open MERGEABLE / non-BEHIND PR, matching heads, lease held. Every table case
// below starts from this and knocks out exactly one precondition.
function eligibleState(overrides = {}) {
  return {
    verdict: 'settled-success',
    requiredChecks: [
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    prState: 'OPEN',
    branchProtectionRequired: true,
    requiredGateContext: 'agent-os/adversarial-gate',
    branchProtectionRequiredContexts: ['agent-os/adversarial-gate'],
    candidateHead: HEAD,
    validatedHead: HEAD,
    leaseHeld: true,
    labels: [],
    ...overrides,
  };
}

test('fully-eligible input → { eligible: true, reasons: [] }', () => {
  assert.deepEqual(evaluateMergeEligibility(eligibleState()), {
    eligible: true,
    reasons: [],
  });
});

test('#3123 reason set (settled-success + green + mergeable + head-match) → eligible', () => {
  // The canonical "everything the merge daemon cares about is satisfied" row.
  const result = evaluateMergeEligibility(eligibleState());
  assert.equal(result.eligible, true);
  assert.deepEqual(result.reasons, []);
});

test('ham_terminal_remediation_validated verdict is also eligible', () => {
  const result = evaluateMergeEligibility(
    eligibleState({ verdict: 'ham_terminal_remediation_validated' }),
  );
  assert.deepEqual(result, { eligible: true, reasons: [] });
});

test('the live HAM gate accepts only the authorized pair and fresh review proof', () => {
  const reviewedHead = 'e'.repeat(40);
  const state = eligibleState({
    reviewedHead,
    verdict: 'ham_terminal_remediation_validated',
    terminalReviewProof: { ok: true },
    terminalHeadAuthority: { reviewedHead, headSha: HEAD },
  });
  assert.deepEqual(evaluateMergeEligibility(state), { eligible: true, reasons: [] });
  for (const change of [
    { terminalHeadAuthority: undefined },
    { terminalReviewProof: null },
    { verdict: 'settled-success' },
    { reviewedHead: 'c'.repeat(40) },
    { candidateHead: 'b'.repeat(40), validatedHead: 'b'.repeat(40) },
  ]) assert.ok(evaluateMergeEligibility({ ...state, ...change }).reasons.includes('stale-review-head'));
  assert.deepEqual(evaluateMergeEligibility({ ...state, requiredChecks: false }).reasons, ['ci-not-green']);
});

test('current-head operator approval authorizes an older request-changes review', () => {
  const currentHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const evidence = {
    applied: true,
    observedRevisionRef: currentHead,
    actor: 'operator',
    eventId: 'label-1',
    observedAt: '2026-09-26T19:03:00Z',
  };
  const state = eligibleState({
    verdict: 'request-changes',
    candidateHead: currentHead,
    validatedHead: currentHead,
    labels: ['operator-approved'],
    operatorApprovedEvidence: evidence,
    operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
  });
  assert.deepEqual(evaluateMergeEligibility(state), { eligible: true, reasons: [] });
  assert.deepEqual(evaluateMergeEligibility({
    ...state,
    validatedHead: 'cccccccccccccccccccccccccccccccccccccccc',
  }).reasons, ['stale-head']);
  assert.deepEqual(evaluateMergeEligibility({
    ...state,
    candidateHead: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  }).reasons, ['verdict-not-eligible', 'stale-head']);
  assert.deepEqual(evaluateMergeEligibility({
    ...state,
    operatorApprovedEvidence: { ...evidence, actor: 'merge-bot' },
  }).reasons, ['verdict-not-eligible']);
});

// Table-driven: each single missing precondition → exactly the expected reason.
const SINGLE_MISS_CASES = [
  {
    name: 'permanent issuer gap refuses otherwise eligible merge',
    overrides: { terminalReviewProof: { ok: false, reason: 'terminal-review-issuer-unverifiable', needsOperator: true } },
    reason: 'terminal-review-issuer-unverifiable',
  },
  {
    name: 'standing operator review veto → operator-review-changes-requested',
    overrides: { terminalReviewProof: { ok: false, reason: 'operator-review-changes-requested' } },
    reason: 'operator-review-changes-requested',
  },
  {
    name: 'ineligible verdict → verdict-not-eligible',
    overrides: { verdict: 'request-changes' },
    reason: 'verdict-not-eligible',
  },
  {
    name: 'empty verdict → verdict-not-eligible',
    overrides: { verdict: '' },
    reason: 'verdict-not-eligible',
  },
  {
    name: 'a failing required check → ci-not-green',
    overrides: {
      requiredChecks: [
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
      ],
    },
    reason: 'ci-not-green',
  },
  {
    name: 'a pending required check → ci-not-green',
    overrides: {
      requiredChecks: [
        { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: null },
      ],
    },
    reason: 'ci-not-green',
  },
  {
    name: 'no required checks reported → ci-not-green (fail closed)',
    overrides: { requiredChecks: [] },
    reason: 'ci-not-green',
  },
  {
    name: 'a red StatusContext → ci-not-green',
    overrides: {
      requiredChecks: [{ __typename: 'StatusContext', context: 'ci/legacy', state: 'FAILURE' }],
    },
    reason: 'ci-not-green',
  },
  {
    name: 'CONFLICTING mergeable → pr-not-mergeable',
    overrides: { mergeable: 'CONFLICTING' },
    reason: 'pr-not-mergeable',
  },
  {
    name: 'BEHIND mergeStateStatus → pr-not-mergeable',
    overrides: { mergeStateStatus: 'BEHIND' },
    reason: 'pr-not-mergeable',
  },
  {
    name: 'closed PR → pr-not-mergeable',
    overrides: { prState: 'MERGED' },
    reason: 'pr-not-mergeable',
  },
  {
    name: 'required branch protection missing the gate → branch-protection-missing-gate',
    overrides: { branchProtectionRequiredContexts: ['ci/test'] },
    reason: 'branch-protection-missing-gate',
  },
  {
    name: 'candidate head drifted off validated head → stale-head',
    overrides: { candidateHead: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
    reason: 'stale-head',
  },
  {
    name: 'missing validated head → stale-head (fail closed)',
    overrides: { validatedHead: '' },
    reason: 'stale-head',
  },
  {
    name: 'lease not held → lease-not-held',
    overrides: { leaseHeld: false },
    reason: 'lease-not-held',
  },
  {
    name: 'lease flag missing → lease-not-held',
    overrides: { leaseHeld: undefined },
    reason: 'lease-not-held',
  },
];

for (const { name, overrides, reason } of SINGLE_MISS_CASES) {
  test(`single miss: ${name}`, () => {
    const result = evaluateMergeEligibility(eligibleState(overrides));
    assert.equal(result.eligible, false, `${name} should be ineligible`);
    assert.deepEqual(
      result.reasons,
      [reason],
      `${name} should produce exactly [${reason}]`,
    );
  });
}

test('reasons are emitted in the stable documented order', () => {
  // Knock out every precondition at once; the reasons must appear in exactly
  // MERGE_ELIGIBILITY_REASONS order regardless of how the state is built.
  const result = evaluateMergeEligibility({
    externalContributionBlock: 'external-contribution',
    terminalReviewProof: { ok: false, reason: 'operator-review-changes-requested' },
    verdict: 'request-changes',
    requiredChecks: [],
    mergeable: 'CONFLICTING',
    mergeStateStatus: 'BEHIND',
    prState: 'CLOSED',
    candidateHead: 'aaaa',
    validatedHead: 'bbbb',
    reviewedHead: 'bbbb',
    leaseHeld: false,
    labels: ['duplicate-family-hold'],
  });
  assert.equal(result.eligible, false);
  // `pr-mergeability-unknown` and `pr-not-mergeable` are mutually exclusive.
  assert.deepEqual(result.reasons, MERGE_ELIGIBILITY_REASONS.filter(
    (reason) => !['external-author-unverified', 'external-contribution-config-unavailable', 'review-changed-since-validation', 'terminal-review-evidence-unavailable', 'terminal-review-issuer-unverifiable'].includes(reason) && !reason.startsWith('primary-change-') && reason !== 'history-read-failed' && !reason.startsWith('ci-cost-') && reason !== 'labels-unavailable' && reason !== 'pr-mergeability-unknown',
  ));
});

test('empty/no state → fail closed with labels-unavailable rather than a false duplicate claim', () => {
  const result = evaluateMergeEligibility();
  assert.equal(result.eligible, false);
  assert.deepEqual(result.reasons, MERGE_ELIGIBILITY_REASONS.filter(
    (reason) => !['external-contribution', 'external-author-unverified', 'external-contribution-config-unavailable', 'operator-review-changes-requested', 'review-changed-since-validation', 'terminal-review-evidence-unavailable', 'terminal-review-issuer-unverifiable'].includes(reason) && !reason.startsWith('primary-change-') && reason !== 'history-read-failed' && !reason.startsWith('ci-cost-') && reason !== 'stale-review-head' && reason !== 'duplicate-family-unresolved' && reason !== 'pr-mergeability-unknown',
  ));
});

test('open PR with mergeable=UNKNOWN is the transient pr-mergeability-unknown, not a conflict', () => {
  assert.deepEqual(
    evaluateMergeEligibility(eligibleState({ mergeable: 'UNKNOWN' })).reasons,
    ['pr-mergeability-unknown'],
  );
  for (const conflict of [{ mergeable: 'CONFLICTING' },
    { mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY' }, { mergeStateStatus: 'DIRTY' }]) {
    assert.deepEqual(evaluateMergeEligibility(eligibleState(conflict)).reasons, ['pr-not-mergeable']);
  }
});

test('requiredChecks accepts a pre-derived boolean', () => {
  assert.equal(
    evaluateMergeEligibility(eligibleState({ requiredChecks: true })).eligible,
    true,
  );
  assert.deepEqual(
    evaluateMergeEligibility(eligibleState({ requiredChecks: false })).reasons,
    ['ci-not-green'],
  );
});

test('mergeable accepts a boolean', () => {
  assert.equal(evaluateMergeEligibility(eligibleState({ mergeable: true })).eligible, true);
  assert.deepEqual(
    evaluateMergeEligibility(eligibleState({ mergeable: false })).reasons,
    ['pr-not-mergeable'],
  );
});

test('branchProtectionRequired=false waives ONLY the branch-protection gate', () => {
  const result = evaluateMergeEligibility(eligibleState({
    branchProtectionRequired: false,
    branchProtectionRequiredContexts: [],
  }));
  assert.deepEqual(result, { eligible: true, reasons: [] });
});

test('omitted prState skips the open check (mergeable flag alone governs)', () => {
  const result = evaluateMergeEligibility(eligibleState({ prState: undefined }));
  assert.equal(result.eligible, true);
});

test('a missing mergeStateStatus does not block when MERGEABLE', () => {
  const result = evaluateMergeEligibility(eligibleState({ mergeStateStatus: undefined }));
  assert.equal(result.eligible, true);
});

test('BEHIND blocks by default (requiresUpToDateBranch unresolved → fail closed)', () => {
  // Omitting the flag must preserve the historical block: an unresolved
  // up-to-date requirement is treated as required.
  const result = evaluateMergeEligibility(eligibleState({ mergeStateStatus: 'BEHIND' }));
  assert.equal(result.eligible, false);
  assert.deepEqual(result.reasons, ['pr-not-mergeable']);
});

test('BEHIND still blocks when requiresUpToDateBranch is explicitly true', () => {
  const result = evaluateMergeEligibility(
    eligibleState({ mergeStateStatus: 'BEHIND', requiresUpToDateBranch: true }),
  );
  assert.equal(result.eligible, false);
  assert.deepEqual(result.reasons, ['pr-not-mergeable']);
});

test('BEHIND does NOT block when requiresUpToDateBranch is false (no strict up-to-date rule)', () => {
  // A base that advanced under a MERGEABLE PR is fine to merge when the target
  // branch has no strict up-to-date requirement — GitHub merges it with a merge
  // commit, so chasing main with repeated rebases only re-runs CI on identical
  // code. Every other precondition is satisfied, so the PR is fully eligible.
  const result = evaluateMergeEligibility(
    eligibleState({ mergeStateStatus: 'BEHIND', requiresUpToDateBranch: false }),
  );
  assert.deepEqual(result, { eligible: true, reasons: [] });
});

test('requiresUpToDateBranch:false does not rescue a genuinely un-MERGEABLE (DIRTY) PR', () => {
  // The escape is scoped to BEHIND only. A real conflict (mergeable !=
  // MERGEABLE, e.g. DIRTY) still fails the mergeable check regardless of the
  // up-to-date flag.
  const result = evaluateMergeEligibility(
    eligibleState({
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
      requiresUpToDateBranch: false,
    }),
  );
  assert.equal(result.eligible, false);
  assert.deepEqual(result.reasons, ['pr-not-mergeable']);
});

test('verdict comparison is case/space-insensitive', () => {
  assert.equal(
    evaluateMergeEligibility(eligibleState({ verdict: '  Settled-Success  ' })).eligible,
    true,
  );
});

// The predicate must be pure: no network call, no local CI run, no clock, no
// randomness. We assert by construction — patch every global side-effect channel
// to throw, and confirm the predicate still returns from the passed state alone.
test('performs NO I/O, NO CI run, NO clock, NO randomness — reads only state', () => {
  const originalFetch = globalThis.fetch;
  const originalRandom = Math.random;
  const originalNow = Date.now;
  globalThis.fetch = () => { throw new Error('predicate must not perform network I/O'); };
  Math.random = () => { throw new Error('predicate must not use randomness'); };
  Date.now = () => { throw new Error('predicate must not read the clock'); };
  try {
    const eligible = evaluateMergeEligibility(eligibleState());
    assert.deepEqual(eligible, { eligible: true, reasons: [] });
    const ineligible = evaluateMergeEligibility(eligibleState({ leaseHeld: false }));
    assert.deepEqual(ineligible.reasons, ['lease-not-held']);
  } finally {
    globalThis.fetch = originalFetch;
    Math.random = originalRandom;
    Date.now = originalNow;
  }
});

test('does not mutate the passed state object', () => {
  const state = eligibleState();
  const snapshot = JSON.parse(JSON.stringify(state));
  evaluateMergeEligibility(state);
  assert.deepEqual(state, snapshot);
});

test('exported vocabulary is stable and frozen', () => {
  assert.ok(ELIGIBLE_MERGE_VERDICTS.includes('settled-success'));
  assert.ok(ELIGIBLE_MERGE_VERDICTS.includes('ham_terminal_remediation_validated'));
  // A frozen Set is still mutable via .add(); a frozen array truly is not (blocking finding #509).
  assert.throws(() => ELIGIBLE_MERGE_VERDICTS.push('request-changes'));
  assert.deepEqual(MERGE_ELIGIBILITY_REASONS, [
    'external-contribution',
    'external-author-unverified',
    'external-contribution-config-unavailable',
    'operator-review-changes-requested',
    'review-changed-since-validation',
    'terminal-review-evidence-unavailable',
    'terminal-review-issuer-unverifiable',
    'ci-cost-read-failed',
    'ci-cost-check-failed',
    'ci-cost-unauthorized',
    'history-read-failed',
    'stale-review-head',
    'verdict-not-eligible',
    'ci-not-green',
    'pr-mergeability-unknown',
    'pr-not-mergeable',
    'branch-protection-missing-gate',
    'stale-head',
    'lease-not-held',
    'labels-unavailable',
    'duplicate-family-unresolved',
  ]);
  assert.throws(() => MERGE_ELIGIBILITY_REASONS.push('nope'));
});

test('runtime merge-eligibility snapshots pass live labels into the shared predicate', () => {
  for (const relativePath of [
    'bin/hammer-merge.sh',
    'src/ama-closure-orchestration.mjs',
  ]) {
    const source = readFileSync(`${ROOT}/${relativePath}`, 'utf8');
    const callStart = source.indexOf('evaluateMergeEligibility({');
    assert.notEqual(callStart, -1, `${relativePath} should call evaluateMergeEligibility with an object snapshot`);
    const resultUseEnd = source.indexOf('}).eligible', callStart);
    const statementEnd = source.indexOf('});', callStart);
    const callEnd = resultUseEnd === -1
      ? statementEnd
      : statementEnd === -1
        ? resultUseEnd
        : Math.min(resultUseEnd, statementEnd);
    assert.notEqual(callEnd, -1, `${relativePath} should use the merge-eligibility result`);
    assert.match(
      source.slice(callStart, callEnd),
      /\blabels\s*:/,
      `${relativePath} must provide labels so duplicate-family hold evaluation is explicit`,
    );
  }
});

test('hammer live gate carries the exact-head branch protection decision', () => {
  const source = readFileSync(`${ROOT}/bin/hammer-merge.sh`, 'utf8');
  assert.match(source, /\.trace\.branchProtection\.required/);
  assert.match(source, /HAM_BRANCH_PROTECTION_REQUIRED="\$HAM_BRANCH_PROTECTION_REQUIRED"/);
  assert.match(source, /branchProtectionRequired: process\.env\.HAM_BRANCH_PROTECTION_REQUIRED === 'true'/);
  assert.doesNotMatch(source, /cat \/tmp\/ham-<<PR_NUMBER>>-verdict\.json/);
  assert.match(source, /--argjson eligibilityTrace "\$\(cat "\$HAM_VERDICT_FILE"\)"/);
});

// The hammer inline gate (MSM-01) required at least one check AND all green;
// the extracted classifier must reproduce that exactly.
test('classifier mirrors the hammer inline check rules', () => {
  const { requiredChecksGreen } = __testables__;
  assert.equal(requiredChecksGreen([]), false, 'empty rollup is not green');
  assert.equal(
    requiredChecksGreen([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'NEUTRAL' }]),
    true,
    'NEUTRAL conclusion counts as green',
  );
  assert.equal(
    requiredChecksGreen([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' }]),
    true,
    'SKIPPED conclusion counts as green',
  );
  assert.equal(
    requiredChecksGreen([{ __typename: 'CheckRun', status: 'QUEUED', conclusion: null }]),
    false,
    'a non-COMPLETED check-run is not green',
  );
  assert.equal(
    requiredChecksGreen([{ __typename: 'StatusContext', state: 'SUCCESS' }]),
    true,
    'a SUCCESS StatusContext is green',
  );
});

// The daemon clean-merge route now feeds `fetchPullRequestRollup`'s NORMALIZED
// `checks` field into this classifier. Those objects are flattened to
// `{ name, conclusion, completedAt }` — no `__typename`, no `status`/`state` —
// so greenness must resolve purely from `conclusion`. Guards the field-contract
// fix that stopped clean PRs parking on a spurious `ci-not-green`.
test('classifier accepts the normalized fetchPullRequestRollup `checks` shape', () => {
  const { requiredChecksGreen } = __testables__;
  assert.equal(
    requiredChecksGreen([{ name: 'repo-guards', conclusion: 'SUCCESS' }]),
    true,
    'a normalized SUCCESS check (no __typename/status) is green',
  );
  assert.equal(
    requiredChecksGreen([
      { name: 'repo-guards', conclusion: 'SUCCESS' },
      { name: 'shellcheck', conclusion: 'SUCCESS' },
    ]),
    true,
    'all-green normalized checks are green',
  );
  assert.equal(
    requiredChecksGreen([{ name: 'ci', conclusion: 'FAILURE' }]),
    false,
    'a normalized FAILURE check is not green',
  );
  assert.equal(
    // A pending check-run flattens to conclusion = its status ('IN_PROGRESS').
    requiredChecksGreen([{ name: 'ci', conclusion: 'IN_PROGRESS' }]),
    false,
    'a normalized pending check is not green',
  );
  assert.equal(requiredChecksGreen([]), false, 'no checks is still not green');
});

test('classifier enforces required check contexts when specified', () => {
  const { requiredChecksGreen } = __testables__;
  
  // Empty list preserves today's behavior
  assert.equal(
    requiredChecksGreen([{ __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' }], []),
    true,
    'empty required contexts list allows green'
  );

  // All present and successful -> green
  assert.equal(
    requiredChecksGreen(
      [
        { __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/lint', state: 'SUCCESS' },
      ],
      ['ci/test', 'ci/lint']
    ),
    true,
    'all required contexts present and successful is green'
  );

  assert.equal(
    requiredChecksGreen(
      [
        { __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'ci/lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ],
      ['ci/test', 'ci/lint']
    ),
    true,
    'GitHub Actions CheckRun names satisfy required contexts'
  );

  assert.equal(
    requiredChecksGreen(
      [
        { __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'ci/lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ],
      ['ci/test', '', '  ', 'ci/lint']
    ),
    true,
    'empty required contexts are ignored consistently with checks-summary'
  );

  // Absent listed context -> not green (pending)
  assert.equal(
    requiredChecksGreen(
      [{ __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' }],
      ['ci/test', 'ci/lint']
    ),
    false,
    'missing required context is not green'
  );

  // Pending listed context -> not green
  assert.equal(
    requiredChecksGreen(
      [
        { __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/lint', state: 'PENDING' },
      ],
      ['ci/test', 'ci/lint']
    ),
    false,
    'pending required context is not green'
  );
  
  // Failed -> not green
  assert.equal(
    requiredChecksGreen(
      [
        { __typename: 'StatusContext', context: 'ci/test', state: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/lint', state: 'FAILURE' },
      ],
      ['ci/test', 'ci/lint']
    ),
    false,
    'failed required context is not green'
  );
});

test('hammer in-lease merge reads CI-cost evidence once checks are green', () => {
  const source = readFileSync(new URL('../bin/hammer-merge.sh', import.meta.url), 'utf8');
  assert.match(source, /await fetchCiCost\(\{/);
  assert.match(source, /headSha: expectedHead/);
  assert.match(source, /checksConclusion === 'SUCCESS' \|\| \(missing && ciCostMode\(\) === 'blocking'\) \? await fetchCiCost\(/);
  assert.match(source, /ciCost,\s*reviewedHead: '<<REVIEWED_SHA>>'/);
});
