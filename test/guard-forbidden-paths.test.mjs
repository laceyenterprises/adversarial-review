import test from 'node:test';
import assert from 'node:assert/strict';
import { packLivenessInstructions, loadGuardForbiddenPaths, guardOnlyRemedy, filterGuardForbiddenFindings, resolveGuardForbiddenNonBlocking } from '../src/guard-forbidden-paths.mjs';
import { resolvePackLiveness, resolveSpecEditPackLiveness } from '../src/live-pack-cross-edit.mjs';
import { parseBlockingFindingsSection, parseNonBlockingFindingsSection } from '../src/kernel/review-findings.mjs';
import { extractReviewVerdict } from '../src/kernel/verdict.mjs';

const GUARDS = [{ check: 'Reject generated catalog edits', path: 'docs/CATALOG.md' }];
const CARD = '- **Missing generated catalog**\n  - **File:** `docs/CATALOG.md`\n  - **Problem:** The added document is absent from the generated catalog.\n  - **Recommended fix:** Commit the regenerated `docs/CATALOG.md`.';
const REVIEW = `## Summary\nDocumentation addition.\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n${CARD}\n\n## Verdict\nComment only\n`;

const workflow = 'jobs:\n  guards:\n    steps:\n      - name: Reject generated catalog edits\n        run: |\n          python3 scripts/check-generated-index-pr-diff.py --base BASE --head HEAD\n';

test('guard configuration comes from the repository base, with the workflow check name', async () => {
  const calls = [];
  const guards = await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'b'.repeat(40),
    fetchFileImpl: async (repo, path, ref) => {
      calls.push({ repo, path, ref });
      return path.endsWith('.yml') ? workflow : 'GENERATED_PATHS = ("docs/CATALOG.md",)\n';
    } });
  assert.deepEqual(guards, GUARDS);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.repo === 'example/manual' && call.ref === 'b'.repeat(40)));
});

test('unknown, computed, advisory or unreadable guards cannot suppress findings', async () => {
  for (const script of ['GENERATED_PATHS = compute_paths()', 'GENERATED_PATHS = ("../outside.md",)', 'GENERATED_PATHS = ("docs/CATALOG.md",) + EXTRA',
    'GENERATED_PATHS = ("docs/CATALOG.md")', 'GENERATED_PATHS = ("docs/CATALOG.md" "other.md")', 'GENERATED_PATHS = ("docs/CATALOG.md",]']) {
    assert.deepEqual(await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'b'.repeat(40),
      fetchFileImpl: async (repo, path) => path.endsWith('.yml') ? workflow : script }), []);
  }
  assert.deepEqual(await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'b'.repeat(40),
    fetchFileImpl: async () => { throw new Error('HTTP 404'); } }), []);
  assert.deepEqual(await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'b'.repeat(40),
    fetchFileImpl: async () => workflow.replace('        run:', '        continue-on-error: true\n        run:') }), []);
  const warnings = [];
  assert.deepEqual(await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'b'.repeat(40),
    fetchFileImpl: async () => { throw new Error('unavailable'); }, log: { warn: message => warnings.push(message) } }), []);
  assert.equal(warnings.length, 1);
});

test('base branch resolution pins both configuration reads to the same commit', async () => {
  const seen = [];
  const guards = await loadGuardForbiddenPaths({ repo: 'example/manual', baseRef: 'docs-base',
    resolveRefImpl: async (repo, ref) => { seen.push([repo, ref]); return 'c'.repeat(40); },
    fetchFileImpl: async (repo, path, ref) => {
      seen.push([repo, ref]);
      return path.endsWith('.yml') ? workflow : 'GENERATED_PATHS = ["docs/CATALOG.md"]\n';
    } });
  assert.deepEqual(guards, GUARDS);
  assert.deepEqual(seen, [['example/manual', 'docs-base'], ['example/manual', 'c'.repeat(40)], ['example/manual', 'c'.repeat(40)]]);
});

test('only a complete guard-path edit remedy matches; unrelated and mixed fixes remain', () => {
  assert.deepEqual(guardOnlyRemedy({ recommendedFix: 'Commit the regenerated `docs/CATALOG.md`.' }, GUARDS), GUARDS);
  for (const recommendedFix of [
    'Update `docs/guide.md`.', 'Update the generator.', 'Do not commit `docs/CATALOG.md`.',
    'Commit `docs/CATALOG.md` and fix the generator.', 'Commit `docs/CATALOG.md` or update `docs/guide.md`.',
    'Update `docs/CATALOG.md.backup`.', 'Disable the guard for `docs/CATALOG.md`.',
    'Update `docs/CATALOG.md` and add tests.', '',
    'Commit `docs/CATALOG.md` and update documentation.',
    'Commit `docs/CATALOG.md` with changes for the documentation.',
  ]) assert.equal(guardOnlyRemedy({ file: 'docs/CATALOG.md', recommendedFix }, GUARDS), null, recommendedFix);
});

test('plain paths, multiple guarded paths, H3 and flat-field cards are filtered', () => {
  assert.deepEqual(guardOnlyRemedy({ recommendedFix: 'Commit docs/CATALOG.md.' }, GUARDS), GUARDS);
  assert.deepEqual(guardOnlyRemedy({ recommendedFix: 'Regenerate and commit the generated `docs/CATALOG.md`.' }, GUARDS), GUARDS);
  const guards = [...GUARDS, { check: 'Reject generated catalog edits', path: 'plans/CATALOG.md' }];
  assert.equal(guardOnlyRemedy({ recommendedFix: 'Regenerate `docs/CATALOG.md` and `plans/CATALOG.md` and commit them.' }, guards).length, 2);
  for (const card of [CARD.replace('- **Missing generated catalog**', '### Missing generated catalog'),
    CARD.replaceAll('  - **', '- **')]) {
    const filtered = filterGuardForbiddenFindings(REVIEW.replace(CARD, card), GUARDS, { log: {} });
    assert.deepEqual(parseNonBlockingFindingsSection(filtered), []);
  }
});

test('filter drops solely forbidden findings once and retains normal remediation', () => {
  const logs = [];
  const mixed = REVIEW.replace(CARD, CARD + '\n' + CARD.replaceAll('Missing generated catalog', 'Broken link').replaceAll('docs/CATALOG.md', 'docs/guide.md'));
  const filtered = filterGuardForbiddenFindings(mixed, GUARDS, { log: { info: message => logs.push(message) } });
  assert.deepEqual(parseNonBlockingFindingsSection(filtered).map(finding => finding.title), ['Broken link']);
  assert.equal(logs.length, 1);
  assert.equal(filterGuardForbiddenFindings(filtered, GUARDS, { log: { info: message => logs.push(message) } }), filtered);
  assert.equal(logs.length, 1);
  assert.equal(filterGuardForbiddenFindings(REVIEW, [], { log: {} }), REVIEW);
});

test('filter repairs empty sections and verdicts, retains malformed and mixed-remedy cards', () => {
  const blocking = REVIEW.replace('## Blocking issues\n- None.', `## Blocking issues\n${CARD}`)
    .replace(`## Non-blocking issues\n${CARD}`, '## Non-blocking issues\n- None.').replace('Comment only', 'Request changes');
  const filtered = filterGuardForbiddenFindings(blocking, GUARDS, { log: {} });
  assert.deepEqual(parseBlockingFindingsSection(filtered), []);
  assert.match(filtered, /Comment only/);
  for (const body of [REVIEW.replace('Commit the regenerated `docs/CATALOG.md`.', 'Commit `docs/CATALOG.md` and fix the generator.'),
    REVIEW.replace('  - **Recommended fix:** Commit the regenerated `docs/CATALOG.md`.', '')]) {
    assert.equal(filterGuardForbiddenFindings(body, GUARDS, { log: {} }), body);
  }
});

test('quoted headings and unparsed extra remedies cannot suppress findings', () => {
  const quoted = `## Summary\n\`\`\`markdown\n${REVIEW}\`\`\`\n`;
  assert.equal(filterGuardForbiddenFindings(quoted, GUARDS, { log: {} }), quoted);
  const extra = REVIEW.replace(CARD, CARD + '\n  - Also fix the guide link.');
  assert.equal(filterGuardForbiddenFindings(extra, GUARDS, { log: {} }), extra);
  const duplicate = REVIEW.replace(CARD, CARD + '\n  - **Recommended fix:** Fix the guide link.');
  assert.equal(filterGuardForbiddenFindings(duplicate, GUARDS, { log: {} }), duplicate);
});

test('retaining an ordinary blocking finding preserves Request changes', () => {
  const blocking = REVIEW.replace('## Blocking issues\n- None.', `## Blocking issues\n${CARD}\n${CARD.replaceAll('Missing generated catalog', 'Broken guide').replaceAll('docs/CATALOG.md', 'docs/guide.md')}`)
    .replace(`## Non-blocking issues\n${CARD}`, '## Non-blocking issues\n- None.').replace('Comment only', 'Request changes');
  const filtered = filterGuardForbiddenFindings(blocking, GUARDS, { log: {} });
  assert.deepEqual(parseBlockingFindingsSection(filtered).map(finding => finding.title), ['Broken guide']);
  assert.match(filtered, /Request changes/);
});

test('empty blocking findings normalize a verdict with trailing notes in LF and CRLF reviews', () => {
  for (const newline of ['\n', '\r\n']) {
    const body = REVIEW.replace('## Blocking issues\n- None.', `## Blocking issues\n${CARD}`)
      .replace('Comment only', 'Request changes\n\nPlease address the catalog regeneration before merge.')
      .replaceAll('\n', newline);
    const filtered = filterGuardForbiddenFindings(body, GUARDS, { log: {} });
    assert.deepEqual(parseBlockingFindingsSection(filtered), []);
    assert.deepEqual(parseNonBlockingFindingsSection(filtered), []);
    assert.equal(extractReviewVerdict(filtered), 'Comment only');
    assert.equal(filterGuardForbiddenFindings(filtered, GUARDS, { log: {} }), filtered);
  }
});

test('fenced cards do not disable filtering or policy resolution of clean neighbouring cards', () => {
  for (const marker of ['```', '~~~', '````']) {
    for (const snippet of ['example()', '### Quoted heading\n- Title: Quoted legacy title',
      CARD.replace('Missing generated catalog', 'Quoted finding'), '```\n~~~\nexample()']) {
      // Use a longer fence for the snippet containing shorter/mismatched fences.
      if (snippet.startsWith('```') && marker !== '````') continue;
      const fenced = CARD.replace('Missing generated catalog', 'Fenced finding')
        .replace('The added document is absent from the generated catalog.',
          `The added document is absent from the generated catalog.\n    ${marker}markdown\n${snippet}\n    ${marker}`);
      for (const cards of [fenced + '\n' + CARD, CARD + '\n' + fenced]) {
        const body = REVIEW.replace(CARD, cards);
        const filtered = filterGuardForbiddenFindings(body, GUARDS, { log: {} });
        assert.deepEqual(parseNonBlockingFindingsSection(filtered), parseNonBlockingFindingsSection(REVIEW.replace(CARD, fenced)));
        assert.ok(filtered.includes(fenced));
        const policy = resolveGuardForbiddenNonBlocking(body, GUARDS, { strictNonBlockingRemediation: true });
        assert.deepEqual(policy.resolved.map(finding => finding.title), ['Missing generated catalog']);
        assert.deepEqual(policy.remaining, parseNonBlockingFindingsSection(REVIEW.replace(CARD, fenced)));
        assert.ok(policy.resolved.every(finding => finding.blocking === false));
        const blocking = body.replace('## Blocking issues\n- None.\n\n## Non-blocking issues', '## Blocking issues')
          .replace('Comment only', 'Request changes');
        const filteredBlocking = filterGuardForbiddenFindings(blocking, GUARDS, { log: {} });
        assert.ok(filteredBlocking.includes(fenced));
        assert.ok(!filteredBlocking.includes('- **Missing generated catalog**'));
        assert.equal(extractReviewVerdict(filteredBlocking), 'Request changes');
      }
    }
  }
});

test('an unclosed code fence cannot expose a later card for policy resolution', () => {
  const fenced = CARD + '\n    ```markdown\n' + CARD;
  const body = REVIEW.replace(CARD, fenced);
  assert.equal(filterGuardForbiddenFindings(body, GUARDS, { log: {} }), body);
  assert.deepEqual(resolveGuardForbiddenNonBlocking(body, GUARDS).resolved, []);
});

// CLOSERSPECREBIND-02: pack liveness for spec edits, with synthetic readers.
function packFixture({ plans = { 'projects/demo-pack/plan.json': { planId: 'plan-demo', specRef: 'demo-pack@h1' } },
  runs = [], ledger, listing = async () => ({ ref: 'base-commit', paths: Object.keys(plans) }) } = {}) {
  const reads = [];
  return { reads, options: {
    repo: 'example/manual', prNumber: 1, baseRef: 'b'.repeat(40), sleepImpl: async () => {},
    changedPaths: ['projects/demo-pack/SPEC.md', 'projects/demo-pack/notes.md', 'docs/other.md'],
    listBasePlanPathsImpl: listing,
    fetchFileAtRefImpl: async (_repo, path) => {
      if (!plans[path]) throw new Error('HTTP 404');
      return JSON.stringify(plans[path]);
    },
    readActiveDagRunsImpl: ledger || (async ({ planId }) => { reads.push(planId); return { ok: true, runs: runs.filter(run => run.planId === planId) }; }),
  } };
}

test('a spec edit with no DAG run reports the pack as not live', async () => {
  const { options } = packFixture();
  assert.deepEqual(await resolveSpecEditPackLiveness(options),
    [{ slug: 'demo-pack', live: false, reason: 'no-non-terminal-dag-runs', planPaths: ['projects/demo-pack/plan.json'] }]);
  assert.deepEqual(await resolveSpecEditPackLiveness({ ...options, changedPaths: ['projects/demo-pack/prompts/a.md'] }), []);
});

test('a non-terminal DAG run reports the pack as live', async () => {
  const { options } = packFixture({ runs: [{ planId: 'plan-demo', run_id: 'dagrun_A1', state: 'running' }] });
  const [verdict] = await resolveSpecEditPackLiveness(options);
  assert.equal(verdict.live, true);
  assert.equal(verdict.reason, 'non-terminal-dag-runs');
});

test('a remediation-only spec uses the same pack verdict as a spec in the PR diff', async () => {
  const { options } = packFixture();
  const [verdict] = await resolveSpecEditPackLiveness({
    ...options,
    changedPaths: ['src/code.mjs'],
    plannedSpecPaths: ['projects/demo-pack/SPEC.md', 'projects/demo-pack/SPEC.meta.json'],
  });
  assert.equal(verdict.slug, 'demo-pack');
  assert.equal(verdict.live, false);
});

test('the canonical plan falls back to the reviewed head and checks a base plan ID collision', async () => {
  const { options } = packFixture();
  const reads = [];
  const basePlan = 'projects/existing/plan.json';
  const canonicalPlan = 'projects/demo-pack/plan.json';
  const read = async (_repo, path, ref) => {
    reads.push([path, ref]);
    if ((path === canonicalPlan && ref === 'reviewed-head') || (path === basePlan && ref === 'base-commit')) {
      return JSON.stringify({ planId: 'shared-plan' });
    }
    throw new Error('HTTP 404');
  };
  const input = {
    ...options,
    headRef: 'reviewed-head',
    fetchFileAtRefImpl: read,
    listBasePlanPathsImpl: async () => ({ ref: 'base-commit', paths: [basePlan] }),
    readActiveDagRunsImpl: async ({ planId }) => {
      assert.equal(planId, 'shared-plan');
      return { ok: true, runs: [{ run_id: 'dagrun_shared', state: 'running' }] };
    },
  };
  const [active] = await resolveSpecEditPackLiveness(input);
  assert.equal(active.live, true);
  assert.deepEqual(reads, [[canonicalPlan, options.baseRef], [canonicalPlan, input.headRef], [basePlan, 'base-commit']]);
  const [unknown] = await resolveSpecEditPackLiveness({
    ...input,
    fetchFileAtRefImpl: async (repo, path, ref) => {
      if (ref === input.headRef) throw new Error('HTTP 502');
      return read(repo, path, ref);
    },
  });
  assert.equal(unknown.live, null);
  assert.equal(unknown.reason, 'plan-read-failed');
});

test('a live canonical plan skips the candidate listing', async () => {
  let listed = false;
  const { options } = packFixture({
    runs: [{ planId: 'plan-demo', run_id: 'dagrun_A1', state: 'running' }],
    listing: async () => { listed = true; return { ref: 'base-commit', paths: [] }; },
  });
  assert.equal((await resolveSpecEditPackLiveness(options))[0].live, true);
  assert.equal(listed, false);
});

test('candidate scans report an incomplete plan count as inconclusive', async () => {
  const { options } = packFixture();
  const candidates = Array.from({ length: 100 }, (_, index) => `projects/demo-pack/settings-${index}.json`);
  let reads = 0;
  const [verdict] = await resolveSpecEditPackLiveness({
    ...options,
    listBasePlanPathsImpl: async () => ({ ref: 'base-commit', paths: candidates }),
    fetchFileAtRefImpl: async (_repo, path) => {
      reads++;
      return candidates.includes(path) ? '{"enabled":true}' : '{"planId":"plan-demo"}';
    },
  });
  assert.equal(reads, 65);
  assert.equal(verdict.live, null);
  assert.equal(verdict.reason, 'plan-scan-limit');
});

test('a scan deadline stops further reads and leaves unverified packs inconclusive', async () => {
  const { options } = packFixture();
  const controller = new AbortController();
  let listingReads = 0;
  const verdicts = await resolveSpecEditPackLiveness({
    ...options,
    changedPaths: [...options.changedPaths, 'projects/second/SPEC.md'],
    scanSignal: controller.signal,
    readActiveDagRunsImpl: async () => {
      controller.abort();
      return { ok: true, runs: [] };
    },
    listBasePlanPathsImpl: async () => { listingReads++; return { ref: 'base-commit', paths: [] }; },
  });
  assert.deepEqual(verdicts.map(({ live, reason }) => [live, reason]), [
    [null, 'plan-scan-deadline'], [null, 'plan-scan-deadline'],
  ]);
  assert.equal(listingReads, 0);
});

test('a scan cursor rotates sorted packs and wraps to the beginning', async () => {
  const { options } = packFixture();
  const verdicts = await resolveSpecEditPackLiveness({ ...options, startAfterSlug: 'demo',
    changedPaths: ['projects/second/SPEC.md', 'projects/first/SPEC.md', 'projects/demo/SPEC.md'] });
  assert.deepEqual(verdicts.map(verdict => verdict.slug), ['first', 'second', 'demo']);
});

test('an unreadable ledger is inconclusive, never not live', async () => {
  const { options } = packFixture({ ledger: async () => ({ ok: false, reason: 'ledger-read-failed' }) });
  const [verdict] = await resolveSpecEditPackLiveness(options);
  assert.equal(verdict.live, null);
  assert.match(verdict.reason, /live-pack-read-unavailable/);
  const failedListing = packFixture({ listing: async () => { throw new Error('tree unavailable'); } });
  assert.equal((await resolveSpecEditPackLiveness(failedListing.options))[0].live, null);
});

test('a plan file other than plan.json that pins the slug is checked', async () => {
  const plans = {
    'projects/demo-pack/plan.json': { planId: 'plan-old', specRef: 'demo-pack@h1' },
    'projects/demo-pack/plan-b.json': { planId: 'plan-b', specRef: 'demo-pack@h1' },
    'projects/demo-pack/unrelated.json': { planId: 'plan-x', specRef: 'other-pack@h9' },
    'projects/demo-pack/SPEC.meta.json': { planId: 'plan-meta', specRef: 'demo-pack@h1' },
  };
  const { options, reads } = packFixture({ plans, runs: [{ planId: 'plan-b', run_id: 'dagrun_B2', state: 'running' },
    { planId: 'plan-x', run_id: 'dagrun_X3', state: 'running' }] });
  const [verdict] = await resolveSpecEditPackLiveness(options);
  assert.equal(verdict.live, true);
  assert.deepEqual(verdict.planPaths, ['projects/demo-pack/plan.json', 'projects/demo-pack/plan-b.json']);
  assert.ok(!reads.includes('plan-x') && !reads.includes('plan-meta'));
});

test('a listed JSON object without a planId is silently ignored', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const plans = {
    'projects/demo-pack/real-plan.json': { planId: 'plan-real', specRef: 'demo-pack@h1' },
    'projects/demo-pack/real-plan.json.mapping.json': { specRef: 'demo-pack@h1', mapping: { 'T-1': 'ext-1' } },
  };
  const idle = packFixture({ plans });
  const [notLive] = await resolveSpecEditPackLiveness(idle.options);
  assert.equal(notLive.live, false);
  assert.deepEqual(notLive.planPaths, ['projects/demo-pack/real-plan.json']);
  const active = packFixture({ plans, runs: [{ planId: 'plan-real', run_id: 'dagrun_R1', state: 'running' }] });
  assert.equal((await resolveSpecEditPackLiveness(active.options))[0].live, true);
  const sidecarOnly = packFixture({ plans: { 'projects/demo-pack/side.json': { specRef: 'demo-pack@h1' } } });
  assert.equal((await resolveSpecEditPackLiveness(sidecarOnly.options))[0].live, false);
  assert.equal(warnings.mock.callCount(), 0);
});

test('an absent ID is malformed in a canonical or explicitly requested plan', async () => {
  const path = 'projects/demo-pack/plan.json';
  const { options } = packFixture({ plans: { [path]: {} } });
  const [verdict] = await resolveSpecEditPackLiveness(options);
  assert.equal(verdict.live, null);
  assert.equal(verdict.reason, 'plan-malformed');
  const direct = await resolvePackLiveness({ ...options, slug: 'demo-pack', planPath: path });
  assert.equal(direct.inconclusive, true);
  assert.equal(direct.reason, 'plan-malformed');
});

test('invalid JSON, arrays and explicitly empty IDs make a listed plan inconclusive', async () => {
  const path = 'projects/demo-pack/alternate.json';
  for (const text of ['{invalid', '[]', ...['', '  ', null].map((planId) =>
    JSON.stringify({ planId, specRef: 'demo-pack@h1' }))]) {
    const { options } = packFixture({
      listing: async () => ({ ref: 'base-commit', paths: [path] }),
    });
    const [verdict] = await resolveSpecEditPackLiveness({
      ...options,
      fetchFileAtRefImpl: async (repo, file, ref) => file === path ? text : options.fetchFileAtRefImpl(repo, file, ref),
    });
    assert.equal(verdict.live, null, text);
    assert.equal(verdict.reason, 'plan-malformed', text);
  }
});

test('a listed candidate whose fetch fails stays inconclusive', async () => {
  const { options } = packFixture({
    plans: { 'projects/demo-pack/real-plan.json': { planId: 'plan-real', specRef: 'demo-pack@h1' } },
    listing: async () => ({ ref: 'base-commit', paths: ['projects/demo-pack/real-plan.json', 'projects/demo-pack/broken.json'] }),
  });
  const base = options.fetchFileAtRefImpl;
  const [verdict] = await resolveSpecEditPackLiveness({ ...options, fetchFileAtRefImpl: async (repo, path, ref) => {
    if (path.endsWith('broken.json')) throw new Error('HTTP 502');
    return base(repo, path, ref);
  } });
  assert.equal(verdict.live, null);
  assert.match(verdict.reason, /plan-read-failed/);
});

test('pack liveness instructions use the words the closer prompt keys on', () => {
  assert.match(packLivenessInstructions([{ slug: 'demo-pack', live: false }]), /reports a pack as not live only when its entry has live: false/);
  assert.match(packLivenessInstructions(null), /treat every pack path as live/);
  assert.equal(packLivenessInstructions([]), '');
});
