import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMergeAgentPrompt, FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER } from '../src/merge-agent-prompt.mjs';
import { composeCloserPrompt, composeCloserReference } from '../src/ama/dispatch-closer.mjs';

import {
  BRANCH_NOT_PROTECTED_STDERR,
  BRANCH_NOT_PROTECTED_STDOUT,
  GITHUB_PLAN_UNAVAILABLE_STDERR,
  runHammerProtectionFetch,
} from './helpers/hammer-protection-fetch.mjs';

test('Appendix D continues the stopped replay before publication and advisory remediation', () => {
  const appendix = readFileSync(new URL('../templates/hammer-prompt.md', import.meta.url), 'utf8')
    .split('\n## Appendix D')[1].split('\n## Appendix E')[0];
  assert.match(appendix, /Stage only edits needed to resolve the\ncurrent conflict/);
  assert.doesNotMatch(appendix, /include advisory repairs.*staged resolution/);
  const steps = ['Stage only edits', '`--continue`', 'Rerun the close command directly',
    'independent review before merge', 'Apply Appendix A to remaining advisories', 'provenance trailers'];
  const offsets = steps.map(step => appendix.indexOf(step));
  assert.ok(offsets.every((offset, index) => offset >= 0 && (index === 0 || offset > offsets[index - 1])), offsets);
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const BOOTSTRAP = readFileSync(join(REPO_ROOT, 'templates', 'hammer-bootstrap.sh'), 'utf8');
const HAMMER_TEMPLATE = readFileSync(join(REPO_ROOT, 'templates', 'hammer-prompt.md'), 'utf8');
// Structural merge-protocol assertions inspect the extracted versioned procedures
// at their call sites, while the dispatched prompt remains small.
const HAMMER_PROMPT_PHASES = HAMMER_TEMPLATE.replace(
  // HAMCONTROLLERSCRIPT-01: the shipped close command sources each phase.
  /(?:The close command then sources|Under the lease, the close command sources) `(hammer-[a-z-]+)\.sh`[^\n]*\n/g,
  (_, phase) => `\`\`\`bash\n${readFileSync(join(REPO_ROOT, 'bin', `${phase}.sh`), 'utf8')}\`\`\`\n`,
);
// HAMCONFLICTSYNC-01: Appendix D invokes the shipped conflict repair; inline it
// at its call site so the conflict assertions read the procedure that runs.
const CONFLICT_REPAIR = readFileSync(join(REPO_ROOT, 'bin', 'hammer-conflict-repair.sh'), 'utf8');
const HAMMER_PROMPT = HAMMER_PROMPT_PHASES.replace(
  /^\/bin\/bash "<<ROOT_DIR>>\/bin\/hammer-conflict-repair\.sh" "<<RUN_DIR>>\/inputs\.sh"$/m,
  () => CONFLICT_REPAIR.trimEnd(),
);

test('HAMPROMPT-01: rendered operating core directs execution, observable state and bounded stopping', () => {
  const inputs = { templateBody: HAMMER_TEMPLATE,
    repo: 'fixture/repo', prNumber: 42, prUrl: 'https://example.invalid/pull/42',
    reviewedSha: 'a'.repeat(40), rootDir: '/fixture/deployed', scratchDir: '/fixture/run',
    hqRoot: '/fixture/hq', hqOwnerUser: 'fixture', auditPath: '/fixture/audit.json',
    riskClass: 'low', mergeMethod: 'squash', amaTrailers: 'Worker-Class: hammer' };
  const prompt = composeCloserPrompt(inputs);
  const reference = composeCloserReference(inputs);
  const core = prompt.split('## Appendix A —')[0];
  assert.ok(core.split('\n').length <= 150, 'the operating core must fit the first ~150 lines');
  assert.match(core, /Run phase scripts as instructed; follow exit codes and stderr/);
  assert.match(core, /Never inspect their source/);
  assert.match(core, /\/bin\/bash "\/fixture\/run\/hammer-bootstrap\.sh"/);
  assert.match(core, /test -f "\/fixture\/run\/inputs.sh"/);
  assert.match(core, /hammer-lease-state.mjs.*--pr "42".*--head/);
  // HAMCONTROLLERSCRIPT-01: phases run inside the one shipped close command;
  // its result stage/status select the next action.
  assert.ok(core.includes('| any | 0 |'));
  assert.ok(core.includes('| verify-head | 20 |'));
  assert.match(core, /verify-head \/ merge \| 21 \| Run \*\*Appendix D — Resolving merge conflicts\*\*.*rerun the close command/);
  assert.match(core, /publish \| nonzero/);
  assert.match(core, /local-validation \| 1 \(`validation-failed`\) \| End the attempt/);
  assert.match(core, /merge \| 20 \/ 75 \/ other nonzero/);
  assert.match(core, /other \| nonzero/);
  assert.match(prompt, /\/bin\/bash "\/fixture\/deployed\/bin\/hammer-close\.sh" "\/fixture\/run\/close-plan\.json"/);
  assert.doesNotMatch(prompt, /close-controller\.sh|hammer-controller\.mjs" run/);
  assert.match(core, /same next step twice without executing it, execute it\nnow/);
  assert.match(core, /hammer-terminal-audit.mjs.*procedure-stalled/s);
  assert.doesNotMatch(prompt, /check phase scripts/);
  assert.match(prompt, /committed-generated-files registry/);
  assert.match(prompt, /both sides only ADD keys/);
  assert.match(prompt, /take the union of keys/);
  assert.match(prompt, /Different values for the\nsame key/);
  assert.match(prompt, /Validate JSON \(including unique object\nkeys\)/);
  assert.match(prompt, /sources verify-head again/);
  assert.ok(Buffer.byteLength(prompt) <= 60 * 1024);
  assert.doesNotMatch(prompt + reference, /<<[A-Z_]+>>|<!-- \/?hammer-reference:/);
  for (const name of ['B1', 'B2', 'B3', 'B4', 'E1']) {
    assert.ok(prompt.includes(`Read **Appendix ${name}** in \`/fixture/run/hammer-reference.md\``));
    const original = HAMMER_TEMPLATE.match(new RegExp(`<!-- hammer-reference:${name} -->\\n([\\s\\S]*?)\\n<!-- /hammer-reference:${name} -->`))[1];
    // Every safety rule in the extracted source still renders byte-for-byte,
    // with dispatch placeholders substituted, in its named reference appendix.
    const expected = composeCloserPrompt({ ...inputs, templateBody: original });
    assert.ok(reference.includes(expected), `lost reference content for ${name}`);
  }
  assert.match(reference, /may not|Only exit 0 records withdrawal/);
  assert.match(reference, /update the affected declarations/);
  assert.match(reference, /At most one re-author per run/);
  assert.match(reference, /strict-non-blocking lane/);
  assert.match(reference, /No silent red exits/);
});

test('HAMPROMPT-01: conflict preflight executes only after observed release and reports named refusals', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-conflict-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helper = join(dir, 'node');
  writeFileSync(helper, `#!/bin/sh
case "$1" in
  */hammer-lease-state.mjs) if [ "$QUERY_FAIL" = 1 ]; then exit 1; fi; cat "$STATE_FILE" ;;
  */hammer-terminal-audit.mjs) echo "AUDIT:$2" ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const section = HAMMER_TEMPLATE.slice(HAMMER_TEMPLATE.indexOf('## Resolving merge conflicts'));
  const block = section.match(/```bash\n([\s\S]*?)\n```/)[1];
  const stateFile = join(dir, 'state');
  for (const [state, own, queryFail, expected, reason] of [
    ['none', false, false, 0, 'CONFLICT_ALLOWED'],
    ['released', false, false, 0, 'CONFLICT_ALLOWED'],
    ['held', false, false, 1, 'AUDIT:merge-lease-owner-shell-required'],
    ['held', true, false, 0, 'CONFLICT_ALLOWED'],
    ['none', false, true, 1, 'AUDIT:lease-state-unavailable'],
  ]) {
    writeFileSync(stateFile, `${state}\n`);
    const setup = `ham_pr() { echo main; }\n${own ? `HAM_MERGE_LEASE_HELD=1 HAM_MERGE_LEASE_ID=fixture\nham_release_merge_lease() { echo released > "$STATE_FILE"; }\n` : ''}`;
    const result = spawnSync('/bin/bash', ['-c', `${setup}${block}\necho CONFLICT_ALLOWED`], {
      encoding: 'utf8', timeout: 5000, env: {
        ...process.env, HAM_NODE_BIN: helper, STATE_FILE: stateFile, QUERY_FAIL: queryFail ? '1' : '0',
        HAM_MERGE_LEASE_HELD: '0', HAM_MERGE_LEASE_ID: '',
      },
    });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stdout, new RegExp(reason));
    if (expected) assert.doesNotMatch(result.stdout, /CONFLICT_ALLOWED/);
  }
});

test('HAMPROMPT-01: synthetic append-only map conflict preserves both additions through a real rebase', t => {
  const fixture = JSON.parse(readFileSync(join(REPO_ROOT, 'test/fixtures/hammer-append-only-map.json'), 'utf8'));
  const example = HAMMER_TEMPLATE.match(/Synthetic example \(alphabetical keys\):\n\n```json\n([\s\S]*?)\n```/);
  assert.ok(example);
  assert.deepEqual(JSON.parse(example[1]), fixture, 'the executable fixture and prompt example agree');
  const dir = mkdtempSync(join(tmpdir(), 'hammer-map-rebase-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, GIT_EDITOR: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    assert.ifError(result.error);
    return result;
  };
  const ok = (...args) => {
    const result = git(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const write = value => writeFileSync(join(dir, 'catalog.json'), `${JSON.stringify(value, null, 2)}\n`);
  ok('init', '-b', 'main');
  ok('config', 'user.name', 'Synthetic Fixture');
  ok('config', 'user.email', 'fixture@example.invalid');
  write(fixture.base);
  ok('add', 'catalog.json');
  ok('commit', '-m', 'Synthetic base');
  ok('checkout', '-b', 'feature');
  write(fixture.ours);
  ok('commit', '-am', 'Synthetic alpha addition');
  ok('checkout', 'main');
  write(fixture.theirs);
  ok('commit', '-am', 'Synthetic beta addition');
  ok('checkout', 'feature');
  assert.equal(git('rebase', 'main').status, 1);
  assert.match(readFileSync(join(dir, 'catalog.json'), 'utf8'), /<<<<<<< /);
  // Apply the prompt's manual playbook to the actual unmerged stage blobs.
  const [base, ours, theirs] = [1, 2, 3].map(stage => JSON.parse(ok('show', `:${stage}:catalog.json`)));
  for (const side of [ours, theirs]) {
    for (const [key, value] of Object.entries(base)) assert.deepEqual(side[key], value);
  }
  const union = { ...ours };
  for (const [key, value] of Object.entries(theirs)) {
    if (Object.hasOwn(union, key)) assert.deepEqual(union[key], value, 'same-key values cannot be overwritten');
    union[key] = value;
  }
  write(Object.fromEntries(Object.entries(union).sort(([a], [b]) => a.localeCompare(b))));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')), fixture.resolved);
  ok('add', 'catalog.json');
  ok('rebase', '--continue');
  assert.equal(ok('status', '--porcelain'), '');
  assert.deepEqual(JSON.parse(ok('show', 'HEAD:catalog.json')), fixture.resolved);
  assert.deepEqual(JSON.parse(ok('show', 'main:catalog.json')), fixture.theirs);
});

test('merge-agent controller setup and launch blocks execute without prose or path punctuation', t => {
  const root = mkdtempSync(join(tmpdir(), 'merge-controller-prompt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prompt = buildMergeAgentPrompt({ repo: 'fixture/repo', prNumber: 42, baseBranch: 'main' },
    { trigger: FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER });
  const blocks = [...prompt.matchAll(/```bash\n([\s\S]*?)\n```/g)].map(match => match[1]);
  const setup = blocks.find(block => block.startsWith('export HAM_REPO='));
  const launch = blocks.find(block => /^node [^\n]*hammer-controller\.mjs[^\n]* run /.test(block));
  assert.ok(setup, 'directory setup must be executable fenced Bash');
  assert.ok(launch, 'controller launch must be executable fenced Bash');
  // HAMCONTROLLERSCRIPT-01: no controller shell body; one shipped command.
  assert.doesNotMatch(prompt, /set -euo pipefail|close-controller\.sh"/);
  assert.ok(prompt.indexOf(setup) < prompt.indexOf(launch));
  const result = spawnSync('/bin/bash', ['-euc', `
mktemp() { command mktemp "$@" "$TMPDIR/run.XXXXXX"; }
node() { test -f "$1" && test -f "$3"; printf '%s\\n' "$@" "$HAM_REPO" "$HAM_PR_NUMBER" "$HAM_ROOT_DIR"; }
${setup}
${launch}
`], { encoding: 'utf8', timeout: 5000, env: { ...process.env, TMPDIR: root } });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const [helper, action, script, ...rest] = result.stdout.trim().split('\n');
  assert.equal(helper, join(REPO_ROOT, 'bin/hammer-controller.mjs'));
  assert.equal(action, 'run');
  assert.equal(script, join(REPO_ROOT, 'bin/merge-agent-close-controller.sh'));
  const [repoFlag, repo, baseFlag, base, prFlag, pr, commandsFlag, commands, envRepo, envPr, deployedRoot] = rest;
  assert.deepEqual([repoFlag, repo, baseFlag, base, prFlag, pr, commandsFlag],
    ['--repo', 'fixture/repo', '--base', 'main', '--pr', '42', '--commands']);
  assert.ok(commands.startsWith(`${root}/`) && commands.endsWith('/close-commands.json'));
  assert.equal(envRepo, 'fixture/repo');
  assert.equal(envPr, '42');
  assert.equal(deployedRoot, `${REPO_ROOT}/`);
});

test('HAMCONTROLLERSCRIPT-01: the hammer prompt closes with one shipped command and no controller shell', () => {
  const launch = HAMMER_TEMPLATE.match(/```bash\n([^\n]*hammer-close\.sh[^\n]*)\n```/)?.[1];
  assert.equal(launch, '/bin/bash "<<ROOT_DIR>>/bin/hammer-close.sh" "<<RUN_DIR>>/close-plan.json"');
  assert.doesNotMatch(HAMMER_TEMPLATE, /close-controller\.sh|Write `<<RUN_DIR>>\/[^`]*\.sh`/);
  assert.doesNotMatch(HAMMER_TEMPLATE, /set -euo pipefail|trap [^\n]*EXIT\n[\s\S]*hammer-controller\.mjs[^\n]* run/);
  assert.match(HAMMER_TEMPLATE, /never write controller\s+shell, read `\/dev\/tty` or stdin/);
  // No bash block in the prompt sources a phase script any more.
  for (const [, block] of HAMMER_TEMPLATE.matchAll(/```bash\n([\s\S]*?)\n```/g)) {
    assert.doesNotMatch(block, /source "?<<RUN_DIR>>\/hammer-(?:verify-head|publish|merge)\.sh/);
  }
});

test('the prompt binds outside-lease validation to the saved head and base', () => {
  const flow = HAMMER_TEMPLATE.slice(HAMMER_TEMPLATE.indexOf('If `HAM_NEEDS_REVALIDATION=true`'));
  // HAMCONFLICTSYNC-01: the close command performs this; the closer's shell
  // has no lease helpers, so the prose names no function for it to call.
  assert.match(flow, /before its lease owner yields \(`--yield local-validation`\)/);
  assert.match(flow, /Only on success with local HEAD unchanged/);
  assert.match(flow, /HAM_LOCALLY_VALIDATED_HEAD[\s\S]*?HAM_LOCALLY_VALIDATED_BASE_SHA/);
  assert.match(flow, /sources verify-head again[\s\S]*?HAM_NEEDS_REVALIDATION=false/);
  assert.doesNotMatch(HAMMER_TEMPLATE, /Keep the lease held and continue/);
});

test('the prompt delegates published head handoff to the close controller', () => {
  assert.match(HAMMER_TEMPLATE, /HAM_COMMIT_PUBLICATION_ONLY=1/);
  assert.match(HAMMER_TEMPLATE, /tree IDs/);
  assert.match(HAMMER_TEMPLATE, /HAM_BASE_HEAD=<<REVIEWED_SHA>>/);
  assert.match(HAMMER_TEMPLATE, /Failed tests require repair or release for another hammer pass/);
  assert.match(HAMMER_TEMPLATE, /The controller hands a published head to independent review/);
  assert.match(HAMMER_TEMPLATE, /`exact-head-review-required` means an independent review owns the new head/);
  assert.doesNotMatch(HAMMER_TEMPLATE, /90 "\$HAM_NODE_BIN"[^\n]*hammer-head-context\.mjs/,
    'the prompt must reuse the range published under lease');
});

test('a strict BEHIND rebase published by verify-head yields the merge lease before exact-head review', t => {
  const runDir = mkdtempSync(join(tmpdir(), 'hammer-behind-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const reviewedHead = 'a'.repeat(40);
  const rebasedHead = 'b'.repeat(40);
  writeFileSync(join(runDir, 'inputs.sh'), `
export HAM_NODE_BIN="$HAM_RUN_DIR/node-fixture" HAM_REVIEWED_SHA=${reviewedHead}
export HAM_REPO=fixture/repo HAM_PR_NUMBER=1 HAM_REVIEWER=claude HAM_RISK_CLASS=low
git() {
  [ "$1" = rev-parse ] || return 99
  printf '%s\\n' "$HAM_REVIEWED_SHA"
}
ham_release_merge_lease() { export HAM_MERGE_LEASE_HELD=0; }
`);
  writeFileSync(join(runDir, 'node-fixture'), `#!/bin/sh
case "\${1##*/}:\${3:-}" in
  hammer-helper-step.mjs:close-live-head) printf '{"headRefOid":"%s"}\\n' "$HAM_REVIEWED_SHA" ;;
  hammer-controller.mjs:*|hammer-close-plan.mjs:*|hammer-claim-head.mjs:*) ;;
  hammer-review-handoff.mjs:fixture/repo)
    [ "$HAM_MERGE_LEASE_HELD" = 0 ] && [ "$5" = ${rebasedHead} ] && [ "$6" = --exact-head ] && [ "$7" = ${reviewedHead} ] || exit 99
    ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(runDir, 'hammer-verify-head.sh'), `
export HAM_MERGE_LEASE_HELD=1 HAM_NEEDS_REVALIDATION=false
export HAM_PUSHED_FROM_HEAD="$HAM_REVIEWED_SHA" HAM_PUSHED_HEAD=${rebasedHead}
export POST_REMEDIATION_SHA="$HAM_PUSHED_HEAD"
HAM_PHASE_OUTCOME=verified
`);
  writeFileSync(join(runDir, 'hammer-publish.sh'), `
[ "$HAM_MERGE_LEASE_HELD" = 1 ] && [ "$POST_REMEDIATION_SHA" = ${rebasedHead} ] || return 99
HAM_PHASE_OUTCOME=published
`);
  writeFileSync(join(runDir, 'hammer-merge.sh'), 'exit 99\n');
  const result = spawnSync('/bin/bash', [join(REPO_ROOT, 'bin/hammer-close-controller.sh'), 'close-plan.json'],
    { env: { PATH: process.env.PATH, HAM_RUN_DIR: runDir }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 20, `${result.stdout}\n${result.stderr}`);
  const receipt = JSON.parse(readFileSync(join(runDir, 'close-result.json'), 'utf8'));
  assert.equal(receipt.outcome, 'exact-head-review-required');
  assert.equal(receipt.postRemediationSha, rebasedHead);
  assert.equal(receipt.leaseHeld, false);
});

test('hammer terminal evidence producers and predicate inputs use the private run directory', () => {
  for (const suffix of ['terminal-remediation', 'commit', 'range']) {
    assert.ok(HAMMER_TEMPLATE.includes(`--ham-${suffix} "$HAM_RUN_DIR/${suffix}.json"`));
    assert.ok(!HAMMER_TEMPLATE.includes(`/tmp/ham-<<PR_NUMBER>>-${suffix}.json`));
  }
  // CLOSERGATES-01: the deployed helper writes commit.json (and the other
  // predicate inputs) into the run directory.
  assert.match(HAMMER_TEMPLATE, /bin\/hammer-predicate-inputs\.mjs" \|\| exit \$\?/);
  assert.ok(HAMMER_TEMPLATE.includes('`commit.json` for `$POST_REMEDIATION_SHA`'));
  assert.ok(HAMMER_TEMPLATE.includes('Write `$HAM_RUN_DIR/terminal-remediation.json`'));
});

test('ordinary remediation validates locally before publishing and verifying the live head', () => {
  const ordinary = HAMMER_TEMPLATE.slice(HAMMER_TEMPLATE.indexOf('Commit the remediation:'),
    HAMMER_TEMPLATE.indexOf('## Resolving merge conflicts'));
  assert.match(ordinary, /HAM_COMMIT_PUBLICATION_ONLY=1/);
  // HAMCONTROLLERSCRIPT-01: the shipped close command runs the publication.
  assert.match(ordinary, /The close command runs local validation before publishing a new remediation\s+commit or completed Appendix D rebase \(`HAM_COMMIT_PUBLICATION_ONLY=1` with\s+`hammer-publish\.sh`\)/);
  assert.ok(ordinary.indexOf('HAM_COMMIT_PUBLICATION_ONLY=1') < ordinary.indexOf('Refresh and validate the live head'));
  assert.match(HAMMER_TEMPLATE, /Only an explicit pre-mutation `git-fallback` result permits the owned Git publisher/);
  assert.match(HAMMER_TEMPLATE, /API errors stop without Git fallback/);
});

test('HAMHELPERTIMEOUT-01 helpers declare bounded read retries separately from mutations', () => {
  const merge = readFileSync(new URL('../bin/hammer-merge.sh', import.meta.url), 'utf8');
  const publish = readFileSync(new URL('../bin/hammer-publish.sh', import.meta.url), 'utf8');
  const verify = readFileSync(new URL('../bin/hammer-verify-head.sh', import.meta.url), 'utf8');
  assert.match(BOOTSTRAP, /hammer-helper-step.mjs" read:report base-head 90 540/);
  assert.match(BOOTSTRAP, /ham_read\(\) \{ ham_step read:report "\$1" 90 540/);
  for (const step of ['context', 'review-read']) {
    assert.match(HAMMER_TEMPLATE, new RegExp(`ham_read ${step}`));
  }
  assert.match(publish, /hammer-helper-step.mjs" read head-context 90 540/);
  assert.match(verify, /hammer-helper-step.mjs" read rebase-result 90 540/);
  assert.match(verify, /hammer-helper-step.mjs" mutation submodule-sync 120 720/);
  assert.match(publish, /hammer-helper-step.mjs" mutation api-publish 1800 7200/);
  assert.match(publish, /hammer-helper-step.mjs" mutation git-publish 1800 7200.*hammer-owned-publication.mjs/);
  assert.match(merge, /hammer-helper-step.mjs" mutation merge-action-receipt 60 360/);
  for (const source of [publish, verify]) {
    assert.match(source, /hammer-helper-step.mjs" mutation pushed-attestation 90 540/);
    assert.doesNotMatch(source, /hammer-helper-step.mjs" read (api-publish|git-publish|pushed-attestation)/);
  }
  assert.match(HAMMER_TEMPLATE, /alarm shift; exec @ARGV' 15 git rev-parse HEAD/);
  assert.match(merge, /alarm shift; exec @ARGV' 20.*record-merge-signal/);
});

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      ...(options.env ?? {}),
    },
  });
  assert.ifError(result.error);
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  return result;
}

function git(cwd, args) {
  return run('git', args, { cwd });
}

function configureGitIdentity(cwd) {
  git(cwd, ['config', 'user.name', 'Hammer Prompt Test']);
  git(cwd, ['config', 'user.email', 'hammer-prompt-test@example.invalid']);
}

function createSuperprojectWithSpaceSubmodule(t) {
  const root = mkdtempSync(join(tmpdir(), 'hammer-gitlink-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const upstream = join(root, 'upstream module');
  mkdirSync(upstream, { recursive: true });
  git(upstream, ['init', '-q']);
  configureGitIdentity(upstream);
  writeFileSync(join(upstream, 'README.md'), 'one\n');
  git(upstream, ['add', 'README.md']);
  git(upstream, ['commit', '-q', '-m', 'initial upstream']);

  const superproject = join(root, 'super project');
  mkdirSync(superproject, { recursive: true });
  git(superproject, ['init', '-q']);
  configureGitIdentity(superproject);
  git(superproject, [
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'add',
    '-q',
    upstream,
    'modules/review module',
  ]);
  git(superproject, ['commit', '-q', '-m', 'add submodule']);

  return {
    upstream,
    superproject,
    submodulePath: join(superproject, 'modules', 'review module'),
  };
}

function hammerStagedGitlinkGuardScript() {
  const commitBlockStart = HAMMER_PROMPT.indexOf('Commit the remediation:');
  assert.notEqual(commitBlockStart, -1, 'expected commit block in hammer prompt');
  const guardStart = HAMMER_PROMPT.indexOf('ham_staged_gitlinks()', commitBlockStart);
  assert.notEqual(guardStart, -1, 'expected staged gitlink guard in hammer prompt');
  const guardEnd = HAMMER_PROMPT.indexOf('# HSC-01:', guardStart);
  assert.notEqual(guardEnd, -1, 'expected HSC-01 marker after staged gitlink guard');
  return HAMMER_PROMPT.slice(guardStart, guardEnd).trim();
}

function runHammerStagedGitlinkGuard(cwd) {
  return run('bash', ['-lc', hammerStagedGitlinkGuardScript()], { cwd });
}

function stagedGitlinkPaths(cwd) {
  const raw = git(cwd, ['diff', '--cached', '--raw', '-z', '--ignore-submodules=none']).stdout;
  const fields = raw.split('\0');
  const paths = [];
  for (let index = 0; index < fields.length;) {
    const meta = fields[index++];
    if (!meta) {
      continue;
    }
    const match = meta.match(/^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/);
    const path = fields[index++] ?? '';
    let newPath = path;
    if (match?.[3] === 'R' || match?.[3] === 'C') {
      newPath = fields[index++] ?? '';
    }
    if (!match || (match[1] !== '160000' && match[2] !== '160000')) {
      continue;
    }
    paths.push(path);
    if (newPath && newPath !== path) {
      paths.push(newPath);
    }
  }
  return paths;
}

test('hammer prompt enforces the lease guarded GitHub-required-gate merge protocol (no local battery)', () => {
  assert.match(HAMMER_PROMPT, /do not\s+restart remediation/i);
  assert.match(HAMMER_PROMPT, /Retain a CLEAN head/);
  assert.doesNotMatch(HAMMER_PROMPT, /overlap require rebase even with CLEAN/);
  assert.match(HAMMER_PROMPT, /complete the merge\/closing-comment sequence idempotently/);
  assert.match(HAMMER_PROMPT, /final rebase→remote-CI→merge window/);
  assert.match(HAMMER_PROMPT, /HAM_MERGE_LEASE_WAIT_SECONDS="\$\{HAM_MERGE_LEASE_WAIT_SECONDS:-900\}"/);
  assert.match(HAMMER_PROMPT, /source "<<ROOT_DIR>>\/bin\/hammer-node-runtime\.sh"/);
  assert.match(HAMMER_PROMPT, /hammer-validate\.mjs --canonical -- <changed repository-relative files>/);
  assert.match(HAMMER_PROMPT, /idle ceiling scales from 120 seconds/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort\(\)/);
  assert.match(HAMMER_PROMPT, /--retryable-abort "\$\{HAM_MERGE_LEASE_RETRYABLE_ABORT_REASON:-retryable-abort\}"/);
  assert.match(HAMMER_PROMPT, /local ham_release_retryable_args=\(\)/);
  assert.ok(HAMMER_PROMPT.includes('"${ham_release_retryable_args[@]+"${ham_release_retryable_args[@]}"}"'));
  assert.match(HAMMER_PROMPT, /local ham_writer_wait=merge-writer-deferred/);
  assert.match(HAMMER_PROMPT, /ham_writer_wait=merge-queue-pending/);
  assert.match(HAMMER_PROMPT, /ham_append_terminal_audit deferred "\$ham_writer_wait"/);
  assert.doesNotMatch(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort (?:merge-writer-deferred|merge-retry-budget-exhausted)/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort github-gate-read-failed/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort required-checks-pending/);
  assert.match(HAMMER_PROMPT, /ham_required_gate_pending_only\(\)/);
  assert.match(HAMMER_PROMPT, /\.checksConclusion == "PENDING" and/);
  assert.match(HAMMER_PROMPT, /const checksConclusion = classifyCheckRollup\(checks, \{ requiredContexts \}\)/);
  assert.match(HAMMER_PROMPT, /classifyCheckRollup\(\[check\]\) !== 'SUCCESS'/);
  assert.match(HAMMER_PROMPT, /\.checksConclusion != "PENDING"/);
  assert.doesNotMatch(HAMMER_PROMPT, /const badChecks = latestCheckRollupItems\(checks\)\.filter\(\(check\) => \{/);
  assert.match(HAMMER_PROMPT, /--required-checks-green/);
  assert.match(HAMMER_PROMPT, /\.closingStatus \/\/ empty/);
  assert.match(HAMMER_PROMPT, /merge lease head is not a full SHA/);
  assert.match(HAMMER_PROMPT, /--arg closingStatus "\$HAM_GATE_CAP_CLOSING_STATUS"/);
  assert.match(HAMMER_PROMPT, /HAM_GATE_CAP_COMMENT=[\s\S]*?\$HAM_GATE_CAP_CLOSING_STATUS/);
  assert.match(HAMMER_PROMPT, /ham_gate_cap_gh_transient\(\)/);
  assert.match(HAMMER_PROMPT, /ham_gate_cap_gh "\$HAM_GATE_CAP_OUT" "\$HAM_GATE_CAP_ERR" api --paginate/);
  assert.match(HAMMER_PROMPT, /ham_gate_cap_gh "\$HAM_GATE_CAP_OUT" "\$HAM_GATE_CAP_ERR" api --method PATCH/);
  assert.match(HAMMER_PROMPT, /ham_gate_cap_gh "\$HAM_GATE_CAP_OUT" "\$HAM_GATE_CAP_ERR" pr comment/);
  assert.match(HAMMER_PROMPT, /HAM_GATE_CAP_AUDIT_EXIT" -eq 65/);
  assert.match(HAMMER_PROMPT, /contains\("HAM-Terminal-Remediation-Head: " \+ \$head\)/);
  assert.match(HAMMER_PROMPT, /pre-acquire-checks\.json/);
  assert.doesNotMatch(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort merge-confirmation-read-failed/);
  assert.match(HAMMER_PROMPT, /ham_fire_watcher_merge_wake\(\)/);
  assert.match(HAMMER_PROMPT, /bin\/watcher-wake\.mjs/);
  assert.match(HAMMER_PROMPT, /--reason hammer-pr-eligible/);
  assert.match(HAMMER_PROMPT, /HAM_CAPTURED_BASE_SHA=\$\(git rev-parse --verify "\$ham_base_ref\^\{commit\}"/);
  assert.match(HAMMER_PROMPT, /current_base_sha="\$HAM_CAPTURED_BASE_SHA"/);
  assert.doesNotMatch(HAMMER_PROMPT, /base_files=\$\(git diff/);
  assert.ok(HAMMER_PROMPT.includes('[ "${3:-}" = BEHIND ] || return 1'));
  assert.ok(HAMMER_PROMPT.includes('[ "${HAM_REQUIRES_UP_TO_DATE:-1}" -ne 0 ] || return 1'));
  assert.match(HAMMER_PROMPT, /Never use retryable-abort for red/);
  assert.match(HAMMER_PROMPT, /trap ham_release_merge_lease EXIT/);
  // SEV1: the hammer no longer runs a local test battery or the PPH pre-push CI
  // mirror as a merge gate; GitHub required checks are the sole CI authority.
  assert.doesNotMatch(HAMMER_PROMPT, /ham_run_pph_ci_mirror_with_timeout/);
  assert.doesNotMatch(HAMMER_PROMPT, /ham_run_local_battery_with_timeout/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_LOCAL_BATTERY_COMMAND/);
  assert.match(HAMMER_PROMPT, /GitHub required checks are the SOLE CI authority/);
  assert.match(
    HAMMER_PROMPT,
    /HAM_LOCAL_CI_STATUS=local-battery-skipped-github-required-gate-authoritative/,
  );
  assert.match(HAMMER_PROMPT, /HAM_REMOTE_CI_WAIT_SECONDS="\$\{HAM_REMOTE_CI_WAIT_SECONDS:-900\}"/);
  assert.match(HAMMER_PROMPT, /HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT="\$\{HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT:-3\}"/);
  assert.match(HAMMER_PROMPT, /HAM_REMOTE_CI_GATE_READ_FAILURES=\$\(\(HAM_REMOTE_CI_GATE_READ_FAILURES \+ 1\)\)/);
  assert.match(HAMMER_PROMPT, /const checks = Array\.isArray\(rollup\.checks\)/);
  assert.match(HAMMER_PROMPT, /Array\.isArray\(rollup\.statusCheckRollup\)[\s\S]*rollup\.statusCheckRollup/);
  assert.doesNotMatch(
    HAMMER_PROMPT,
    /const checks = Array\.isArray\(rollup\.statusCheckRollup\) \? rollup\.statusCheckRollup : \[\];/,
  );
  assert.match(HAMMER_PROMPT, /transient GitHub gate read failure/);
  assert.match(HAMMER_PROMPT, /github-gate-red/);
  assert.match(HAMMER_PROMPT, /github-gate-timeout/);
  assert.match(
    HAMMER_PROMPT,
    /Do not parse this boolean with a jq fallback such as[\s\S]*\.needsRevalidation \/\/ true/,
  );
  assert.match(
    HAMMER_PROMPT,
    /jq -er 'if \(\.needsRevalidation \| type\) == "boolean" then \.needsRevalidation else true end'/,
  );
  assert.doesNotMatch(HAMMER_PROMPT, /jq[^\n]*\.needsRevalidation\s*\/\/\s*true/);
  // CLOSERGATES-01: protection classification lives in the deployed helper;
  // the prompt runs it verbatim and never re-types its reads.
  assert.doesNotMatch(HAMMER_PROMPT, /protection_plan_unavailable_re=|repos\/[^"]*\/branches\/\$base_enc\/protection/);
  assert.match(HAMMER_PROMPT, /The close command runs this block; never run or re-type it\./);
  assert.match(HAMMER_PROMPT, /trap 'ham_release_merge_lease' EXIT\n"\$\{HAM_NODE_BIN:-node\}" "[^"]*\/bin\/hammer-predicate-inputs\.mjs"/);
  assert.doesNotMatch(HAMMER_PROMPT, /\|\s*IN\(/);
  assert.match(HAMMER_PROMPT, /summarizeChecksConclusion\(pr\.statusCheckRollup\) === 'SUCCESS'/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_PPH_REMOTE_SHA=\$\(printf '%040d' 0\)/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_PPH_REMOTE_SHA="\$HAM_REBASED_ONTO_BASE_SHA"/);
  assert.doesNotMatch(HAMMER_PROMPT, /--stdin < "\$HAM_PPH_STDIN"/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_PPH_FILES=\(\)/);
  assert.doesNotMatch(HAMMER_PROMPT, /ham_changed_files_for_local_ci/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_PPH_CI_ARGS\+=\(--files/);
  assert.doesNotMatch(HAMMER_PROMPT, /tr '\\n' ' '/);
  assert.doesNotMatch(HAMMER_PROMPT, /--files \$HAM_PPH_FILES/);
  assert.match(HAMMER_PROMPT, /HAM_PROTECTIVE_PREDECESSORS=/);
  assert.match(HAMMER_PROMPT, /\/\^\[\[:space:\]\]\*Protects-Against-Unsafe-Merge-Until-PR/);
  assert.match(HAMMER_PROMPT, /ham_read_protective_predecessor_value\(\)/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort protective-predecessor-read-failed/);
  assert.doesNotMatch(
    HAMMER_PROMPT,
    /HAM_PROTECTIVE_PREDECESSORS=\$\(gh pr view <<PR_URL>> --json body --jq '\.body \/\/ ""' \| awk/,
  );
  assert.match(HAMMER_PROMPT, /protective-predecessor-open/);
  assert.match(HAMMER_PROMPT, /--match-head-commit "\$POST_REMEDIATION_SHA"/);
  assert.match(HAMMER_PROMPT, /rebasedOntoBase: \$rebasedOntoBase/);
  assert.match(HAMMER_PROMPT, /localCiStatus: \$localCiStatus/);
  assert.match(HAMMER_PROMPT, /remoteCiStatus: \$remoteCiStatus/);
  assert.match(HAMMER_PROMPT, /Closed-By: hammer \(adversarial-pipe-mode\)/);
});

test('hammer prompt keeps every step in the foreground and never ends with a command running (HAMBG-02)', () => {
  const mandate = HAMMER_TEMPLATE.slice(
    HAMMER_TEMPLATE.indexOf('## Mandate'),
    HAMMER_TEMPLATE.indexOf('\n1. Read the FINAL'),
  );
  assert.match(mandate, /0c\. \*\*Run every step in the foreground \(HAMBG-02\)\.\*\*/);
  assert.match(mandate, /If a step can exceed your tool's timeout, split it into repeated\s+foreground polls/);
  assert.match(mandate, /Never end\s+your final message while a command you started is still running\./);
  assert.match(mandate, /`hammer-exited-without-close`/);
  assert.doesNotMatch(HAMMER_TEMPLATE, /run_in_background/);
});

test('the no-merge closing status carries the line the closer reads (HAMBG-02)', () => {
  const mandate = HAMMER_TEMPLATE.slice(
    HAMMER_TEMPLATE.indexOf('0b. **A run that does not merge'),
    HAMMER_TEMPLATE.indexOf('0c. **Run every step'),
  );
  assert.match(mandate, /the comment must contain the line `HAM closing status — no merge\.`/);
  // The gate-cap park writes the same line.
  assert.match(HAMMER_PROMPT, /HAM closing status — no merge\. The lease admission cap/);
});

test('hammer protection fetch writes the github_plan sentinel for the free-plan 403 (HAMBG-02, agent-os)', () => {
  const result = runHammerProtectionFetch({ stderr: GITHUB_PLAN_UNAVAILABLE_STDERR });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.protectionBody), {
    branchProtectionUnavailable: true,
    reason: 'github_plan',
  });
});

test('hammer protection fetch writes a 404 status for an unprotected branch (HAMBG-02, adversarial-review)', () => {
  // `gh api` prints GitHub's JSON body on stdout as well; the loop replaces it.
  const result = runHammerProtectionFetch({
    stdout: BRANCH_NOT_PROTECTED_STDOUT,
    stderr: BRANCH_NOT_PROTECTED_STDERR,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.protectionBody), {
    status: '404',
    message: 'Branch not protected',
  });
});

test('hammer protection fetch still fails closed on any other error', () => {
  for (const stderr of [
    'gh: Branch not found (HTTP 404)',
    'gh: Resource not accessible by integration (HTTP 403)',
    'gh: Bad credentials (HTTP 401)',
  ]) {
    const result = runHammerProtectionFetch({ stderr });
    assert.equal(result.status, 1, stderr);
    assert.match(result.stderr, new RegExp(stderr.replace(/[()]/g, '\\$&')));
  }
});

test('hammer protection fetch keeps a readable protection object as-is', () => {
  const body = '{"required_status_checks":{"contexts":["agent-os/adversarial-gate"]}}';
  const result = runHammerProtectionFetch({ stdout: body, exitCode: 0 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.protectionBody, body);
});

test('hammer prompt requires bounded post-rebase sync and one truthful no-merge comment', () => {
  assert.match(HAMMER_PROMPT, /ham_bounded_git_sync\(\)/);
  assert.match(
    HAMMER_PROMPT,
    /load-aware-timeout\.mjs "\$HAM_GIT_SYNC_NOMINAL_SECONDS"/,
  );
  assert.match(HAMMER_PROMPT, /while \[ "\$ham_git_sync_attempt" -le 2 \]/);
  assert.match(HAMMER_PROMPT, /ham_bounded_git_sync "\$BASE_BRANCH" "\$HEAD_BRANCH"/);
  assert.match(HAMMER_PROMPT, /Do not wrap `git fetch`[\s\S]*in your own fixed alarm/);
  assert.match(HAMMER_PROMPT, /A run that does not merge must say so exactly once on the PR/);
  assert.match(
    HAMMER_PROMPT,
    /report completed work, blocker, stop point, lease release and next actor/,
  );
  assert.match(HAMMER_PROMPT, /Only green exact-head CI permits `HAM-Validated-Head`; keep one in-lease audit/);
  assert.match(HAMMER_PROMPT, /Edit an existing audit in place/);
  assert.match(HAMMER_PROMPT, /Preserve App publication comments[\s\S]*`HAM-Base-Head` \/ `HAM-Pushed-Head`[\s\S]*CI unvalidated/);
});

test('hammer fires watcher wake only after durable eligible audit append', () => {
  const wakeFunctionIdx = HAMMER_PROMPT.indexOf('ham_fire_watcher_merge_wake()');
  const remoteGreenIdx = HAMMER_PROMPT.indexOf('HAM_REMOTE_CI_STATUS=remote-ci-green');
  const eligibleIdx = HAMMER_PROMPT.indexOf('HAM_PRE_MERGE_ELIGIBLE=1', remoteGreenIdx);
  const preMergeAuditIdx = HAMMER_PROMPT.indexOf('--outcome in_progress', eligibleIdx);
  const wakeCallIdx = HAMMER_PROMPT.indexOf('ham_fire_watcher_merge_wake', preMergeAuditIdx);
  const writerIntentIdx = HAMMER_PROMPT.indexOf('ham_append_terminal_audit in_progress merge-writer-intent');
  const mergeIdx = HAMMER_PROMPT.indexOf('exec-hammer pr merge <<PR_URL>>');

  assert.ok(wakeFunctionIdx > 0, 'watcher wake helper must exist');
  assert.ok(remoteGreenIdx > 0, 'remote CI green gate must exist');
  assert.ok(eligibleIdx > remoteGreenIdx, 'pre-merge eligibility is set after remote CI green');
  assert.ok(preMergeAuditIdx > eligibleIdx, 'eligible audit append must follow eligibility');
  assert.ok(wakeCallIdx > preMergeAuditIdx, 'wake fires after durable eligible audit append');
  assert.ok(wakeCallIdx < writerIntentIdx, 'wake fires before writer intent');
  assert.ok(writerIntentIdx < mergeIdx, 'the merge command follows durable writer intent');
});

test('hammer CI timeout refunds a pending serialized retry', () => {
  const start = HAMMER_PROMPT.indexOf('ham_ci_timeout()');
  const end = HAMMER_PROMPT.indexOf('ham_merge_error_retryable()', start);
  const timeoutBranch = HAMMER_PROMPT.slice(start, end);
  assert.match(timeoutBranch, /if ham_required_gate_pending_only/);
  assert.match(timeoutBranch, /failed-without-merge github-gate-timeout/);
  assert.match(timeoutBranch, /ham_release_merge_lease/);
  assert.match(timeoutBranch, /ham_mark_merge_lease_retryable_abort required-checks-pending/);
});

test('hammer merge capability shell fallback mirrors JS token-class discovery', () => {
  for (const name of [
    'AGENT_OS_GITHUB_TOKEN_CLASS',
    'AGENT_OS_MERGE_TOKEN_CLASS',
    'GITHUB_TOKEN_CLASS',
    'GH_TOKEN_CLASS',
    'HQ_GITHUB_TOKEN_CLASS',
    'OAUTH_BROKER_TOKEN_CLASS',
    'OAUTH_BROKER_PROVIDER',
    'OAUTH_BROKER_GITHUB_APP_PROVIDER',
    'OAUTH_BROKER_MERGE_AGENT_PROVIDER',
    'OAUTH_BROKER_HAMMER_PROVIDER',
    'OAUTH_BROKER_CODEX_PROVIDER',
    'OAUTH_BROKER_CLAUDE_PROVIDER',
    'OAUTH_BROKER_GEMINI_PROVIDER',
    'OAUTH_BROKER_CODEX_REVIEWER_PROVIDER',
    'OAUTH_BROKER_CLAUDE_REVIEWER_PROVIDER',
    'OAUTH_BROKER_GEMINI_REVIEWER_PROVIDER',
  ]) {
    assert.match(HAMMER_PROMPT, new RegExp(`\\$\\{${name}:-\\}`), `missing ${name}`);
  }

  assert.ok(
    HAMMER_PROMPT.includes(
      "printf '%s' \"$1\" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr '[:upper:]_' '[:lower:]-'",
    ),
  );
  assert.match(HAMMER_PROMPT, /ham_first_nonempty_merge_token_class/);
  assert.match(HAMMER_PROMPT, /ham_first_known_merge_provider_class/);
  assert.match(
    HAMMER_PROMPT,
    /builder\|builder-class\|codex\|claude-code\|gemini\|clio-agent[\s\S]*merge-agent\|hammer\|hammer-claude\|the-hammer/,
  );
  assert.match(HAMMER_PROMPT, /case "\$HAM_MERGE_TOKEN_CLASS" in/);
  assert.doesNotMatch(HAMMER_PROMPT, /case "\$\(printf '%s' "\$HAM_MERGE_TOKEN_CLASS" \| tr/);
});

test('hammer audit comment payload reads caller-supplied findings without prompt instructions', () => {
  assert.match(HAMMER_TEMPLATE, /write the complete audit markdown to/);
  assert.match(HAMMER_PROMPT, /HAM_AUDIT_COMMENT_DETAILS="\$\(sed [^\n]* "\$HAM_AUDIT_DETAILS_FILE"\)"/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_AUDIT_COMMENT_DETAILS="\$\(cat <<'EOF'/);
});

test('hammer audit comment keeps model-authored markdown out of shell expansion', () => {
  assert.match(HAMMER_PROMPT, /HAM_AUDIT_COMMENT_DETAILS="\$\(sed [^\n]* "\$HAM_AUDIT_DETAILS_FILE"\)"/);
  assert.match(
    HAMMER_PROMPT,
    /HAM_AUDIT_COMMENT_BODY=\$\(printf[\s\S]*"\$HAM_AUDIT_COMMENT_DETAILS"[\s\S]*"\$POST_REMEDIATION_SHA"[\s\S]*"\$HAM_AUDIT_REMEDIATED_TOTAL"[\s\S]*"\$HAM_AUDIT_REMEDIATED_BLOCKING"[\s\S]*"\$HAM_AUDIT_REMEDIATED_NON_BLOCKING"\)/,
  );
});

test('hammer audit comment composes footer from validated inputs', () => {
  const bodyComposer = HAMMER_PROMPT.match(
    /HAM_AUDIT_COMMENT_BODY=\$\(printf[\s\S]*?"\$HAM_AUDIT_REMEDIATED_NON_BLOCKING"\)/,
  )?.[0];

  assert.ok(bodyComposer, 'expected to find the hammer audit comment composer');
  assert.doesNotMatch(bodyComposer, /<n>|<b>|<nb>/);
  assert.match(
    bodyComposer,
    /<sub>\\nHAM-Terminal-Remediation-Head: %s\\nHAM-Base-Head: %s\\nHAM-Validated-Head: %s\\nRemediated-Findings: %s addressed \(%s blocking, %s non-blocking\)\\nClosed-By: hammer \(adversarial-pipe-mode\)\\n<\/sub>/,
  );
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_AUDIT_REMEDIATED_TOTAL='<n>'/);
  assert.match(HAMMER_PROMPT, /ham_audit_is_nonnegative_int "\$\{HAM_AUDIT_REMEDIATED_TOTAL:-\}"/);
  assert.match(HAMMER_PROMPT, /HAM_AUDIT_REMEDIATED_BLOCKING \+ HAM_AUDIT_REMEDIATED_NON_BLOCKING/);
});

test('hammer audit deduplicates exact edges and preserves earlier App attestations', () => {
  // A single hammer that rebases the same terminal remediation onto an advancing
  // main must refresh ONE audit comment, not post a look-alike per rebase — which
  // read as several separate hammers. The dedup lookup keys on the STABLE marker
  // alone, never the per-rebase head sha.
  const lookup = HAMMER_PROMPT.match(
    /ham_existing_terminal_audit_comment_id\(\)\s*\{[\s\S]*?\n\}/,
  )?.[0];
  assert.ok(lookup, 'expected the audit-comment lookup function');
  assert.match(lookup, /hammer-audit-comment-id\.mjs/);
  // No longer keyed on the per-rebase head sha (that caused the duplicate posts):
  assert.match(lookup, /HAM_AUDIT_BASE_HEAD/);
  assert.match(lookup, /POST_REMEDIATION_SHA/);
  assert.doesNotMatch(HAMMER_PROMPT, /HAM_AUDIT_COMMENT_HEAD=/);
  // An existing audit is refreshed IN PLACE (PATCH edit), not skipped or duplicated:
  assert.match(HAMMER_PROMPT, /ham_entitled_gh api --method PATCH/);
  assert.match(HAMMER_PROMPT, /issues\/comments\/\$existing/);
  assert.match(HAMMER_PROMPT, /hammer audit comment refreshed in place/);
});

test('terminal-remediation audit is written under the merge lease at the settled head (agent-os#4090)', () => {
  // The audit must be written AFTER the rebase window settles (lease held, head
  // settled) and BEFORE the ama-check predicate + merge — not before the rebase,
  // where each re-entry re-posted it at a new head.
  const auditIdx = HAMMER_PROMPT.indexOf('Post the PR audit comment');
  const rebaseLoopIdx = HAMMER_PROMPT.indexOf('= "BEHIND"');
  const leaseAcquireIdx = HAMMER_PROMPT.indexOf('ham_acquire_merge_lease');
  const predicateIdx = HAMMER_PROMPT.indexOf('ama-check.mjs');
  const capabilityIdx = HAMMER_PROMPT.indexOf('merge_capability_enforcement');
  const mergeIdx = HAMMER_PROMPT.indexOf('exec-hammer pr merge <<PR_URL>>');
  assert.ok(auditIdx > 0, 'audit block present');
  assert.ok(rebaseLoopIdx > 0 && leaseAcquireIdx > 0, 'rebase window + lease acquire present');
  assert.ok(predicateIdx > 0 && capabilityIdx > 0 && mergeIdx > 0, 'predicate + capability guard + merge present');
  // Rebase window and lease acquisition come BEFORE the audit:
  assert.ok(rebaseLoopIdx < auditIdx, 'audit must follow the rebase window');
  assert.ok(leaseAcquireIdx < auditIdx, 'audit must follow lease acquisition');
  // Audit comes BEFORE the predicate and the merge:
  assert.ok(auditIdx < predicateIdx, 'audit must precede the ama-check predicate');
  assert.ok(predicateIdx < capabilityIdx, 'capability guard must follow the ama-check predicate');
  assert.ok(capabilityIdx < mergeIdx, 'capability guard must precede the merge');
  assert.ok(auditIdx < mergeIdx, 'audit must precede the merge');
  // And it fails closed unless the merge lease is currently held:
  assert.match(
    HAMMER_PROMPT,
    /terminal-remediation audit must be written while holding the merge lease/,
  );
});

test('hammer prompt delegates entitled credential refresh to the shared helper', () => {
  assert.match(HAMMER_PROMPT, /refresh and retry once on a credential rejection/);
  assert.match(HAMMER_PROMPT, /Never read or print raw token/);
  for (const phase of ['hammer-publish', 'hammer-verify-head', 'hammer-merge']) {
    const source = readFileSync(new URL(`../bin/${phase}.sh`, import.meta.url), 'utf8');
    assert.match(source, /bin\/metered-gh\.mjs exec/);
    assert.doesNotMatch(source, /HAM_GH_TOKEN=/);
    assert.doesNotMatch(source, /GH_TOKEN="\$HAM_GH_TOKEN"/);
  }
});

test('hammer never moves a submodule pointer: re-syncs checkouts and unstages gitlinks (SUBSYNC-01, agent-os#7092)', () => {
  // A rebase/update-branch moves the gitlink but not the submodule checkout, and
  // `.gitmodules` `ignore = all` hides the stale checkout; agent-os#7092 carried
  // two HAM commits that rewound tools/adversarial-review that way.
  const commitBlock = HAMMER_PROMPT.slice(
    HAMMER_PROMPT.indexOf('Commit the remediation:'),
    HAMMER_PROMPT.indexOf('git commit -m "HAM remediate final adversarial findings"'),
  );
  assert.match(commitBlock, /ham_step mutation submodule-sync 120 720 git submodule update --recursive/);
  assert.match(commitBlock, /git status --short --ignore-submodules=none/);
  assert.match(commitBlock, /git diff --cached --raw -z --ignore-submodules=none/);
  assert.match(commitBlock, /\$old_mode eq "160000" \|\| \$new_mode eq "160000"/);
  assert.match(
    commitBlock,
    /git restore --staged --pathspec-from-file="\$HAM_STAGED_GITLINKS_FILE" --pathspec-file-nul/,
  );
  assert.match(commitBlock, /staged submodule gitlink change\(s\) remain after unstage attempt/);
  assert.doesNotMatch(commitBlock, /awk '\$2 == "160000"/);
  assert.doesNotMatch(commitBlock, /print \$NF/);
  assert.ok(
    commitBlock.indexOf('git submodule update --recursive') < commitBlock.indexOf('git add <changed files>'),
    'submodules must be re-synced before staging',
  );

  const conflictBlock = HAMMER_PROMPT.slice(HAMMER_PROMPT.indexOf('## Resolving merge conflicts'));
  const rebaseAt = conflictBlock.indexOf('git rebase "${ham_public_rebase[@]}" "$HAM_CONFLICT_BASE" ); then');
  const bindingAt = conflictBlock.indexOf('> "$HAM_CONFLICT_PUBLISH"');
  // CONFLICTSUBMODULE-01: the sync is the shared helper's explicit checkout of the moved gitlinks.
  const syncAt = conflictBlock.indexOf('ham_sync_replayed_submodules "$HAM_CONFLICT_CHECKOUT_HEAD" HEAD ham_step mutation submodule-sync 120 720 git');
  assert.ok(rebaseAt >= 0 && syncAt > rebaseAt && syncAt < bindingAt, 'conflict repair must re-sync submodules before authorizing publication');
  assert.doesNotMatch(CONFLICT_REPAIR, /^\s*git push /m);
  assert.match(conflictBlock, /HAM_CONFLICT_SUBMODULE_SYNC_ATTEMPT=1/);
  // The conflict block may run in a fresh shell: the retry cap must default locally.
  assert.match(conflictBlock, /HAM_CONFLICT_SUBMODULE_SYNC_CAP="\$\{HAM_UPDATE_BRANCH_RETRY_CAP:-3\}"/);
  assert.match(conflictBlock, /-ge "\$HAM_CONFLICT_SUBMODULE_SYNC_CAP"/);
  assert.match(conflictBlock, /submodule update failed after conflict rebase; refusing force-push/);

  assert.match(HAMMER_PROMPT, /No submodule gitlink changes in HAM commits \(SUBSYNC-01, agent-os#7092\)/);
});

test('hammer staged gitlink guard unstages a staged submodule deletion with real git', (t) => {
  const { superproject } = createSuperprojectWithSpaceSubmodule(t);

  git(superproject, ['update-index', '--force-remove', '--', 'modules/review module']);

  assert.deepEqual(stagedGitlinkPaths(superproject), ['modules/review module']);

  runHammerStagedGitlinkGuard(superproject);

  assert.deepEqual(stagedGitlinkPaths(superproject), []);
  assert.equal(
    git(superproject, ['diff', '--cached', '--name-only', '--', 'modules/review module']).stdout,
    '',
  );
});

test('hammer staged gitlink guard preserves a staged submodule path containing spaces', (t) => {
  const { upstream, superproject, submodulePath } = createSuperprojectWithSpaceSubmodule(t);

  writeFileSync(join(upstream, 'README.md'), 'two\n');
  git(upstream, ['commit', '-q', '-am', 'second upstream']);
  const nextSha = git(upstream, ['rev-parse', 'HEAD']).stdout.trim();
  git(submodulePath, ['fetch', '-q', 'origin']);
  git(submodulePath, ['checkout', '-q', nextSha]);
  git(superproject, ['add', '--', 'modules/review module']);

  assert.deepEqual(stagedGitlinkPaths(superproject), ['modules/review module']);

  runHammerStagedGitlinkGuard(superproject);

  assert.deepEqual(stagedGitlinkPaths(superproject), []);
  assert.equal(
    git(superproject, ['diff', '--cached', '--name-only', '--', 'modules/review module']).stdout,
    '',
  );
});

test('HAMIDENT-02: bounded unlinked identity repair requires own HAM trailers and held lease', () => {
  const step = HAMMER_TEMPLATE.split('### Bounded repair')[1].split('Do not merge unless')[0];
  for (const required of [
    'ham-commit-identity-unlinked', 'only failing', 'Worker-Class: hammer',
    'Worker-Ticket: HAM', 'Reviewed-Head:', 'both author and committer logins null',
    // HAMCONTROLLERSCRIPT-01: the refusal must come from this run's close
    // command holding its lease for the exact head; the rerun reacquires it.
    "this run's close command for this exact head, holding its merge lease", 'close-result.json',
    'At most one re-author per run', 'git commit --amend --no-edit --reset-author',
    'Rerun the native close controller', 'captured source', 'byte-identical',
    'rewrite-requires-native-publication', 'hands a published head to independent review', 'Never re-author a',
  ]) assert.ok(step.includes(required), `missing repair guard: ${required}`);
  assert.doesNotMatch(HAMMER_TEMPLATE, /ham_git push/);
});

test('HAMATTESTRETRY-01 prompt preserves the audit delivery recovery cause', () => {
  assert.match(HAMMER_PROMPT, /Preserve `HAM_NO_MERGE_NOTE` for audit delivery or scratch-sync failures/);
  assert.match(HAMMER_PROMPT, /do not request source re-review for either failure/);
  assert.match(HAMMER_PROMPT, /Something went wrong while executing your query/);
});

test('HAMCIWAKE-01 pending-only terminal audit records exact-head resume intent', () => {
  assert.match(HAMMER_PROMPT, /resumeOwed: \(\$reason == "required-checks-pending"\)/);
  assert.match(HAMMER_PROMPT, /resumeHead:.*\$validatedHead/);
  assert.match(HAMMER_PROMPT, /hammer-ci-pending-resume-owed head=\$POST_REMEDIATION_SHA/);
  assert.match(HAMMER_PROMPT, /if ham_append_terminal_audit deferred required-checks-pending; then/);
});

for (const [pendingOnly, auditFails] of [[false, false], [false, true], [true, false], [true, true]]) {
  test(`CI timeout releases the retry lease with conditional refund, pending-only=${pendingOnly}, audit fails=${auditFails}`, () => {
    const source = readFileSync(join(REPO_ROOT, 'bin', 'hammer-merge.sh'), 'utf8');
    const start = source.indexOf('ham_ci_timeout()');
    const end = source.indexOf('ham_merge_error_retryable()', start);
    assert.ok(start > 0 && end > start);
    const script = `
      ham_refresh_github_gate() {
        [ "$HAM_MERGE_LEASE_HELD" -eq 0 ] || exit 99
        echo gate-read
        return 0
      }
      ham_already_merged_validated_head() { return 1; }
      ham_live_head_moved() { return 1; }
      ham_required_gate_ok() { return 1; }
      ham_required_gate_red() { return 1; }
      ham_required_gate_mergeability_unknown() { return 1; }
      ham_required_gate_pending_only() { return ${pendingOnly ? 0 : 1}; }
      jq() { return 0; }
      ham_append_terminal_audit() { echo audit:$1:$2; return ${auditFails ? 1 : 0}; }
      ham_mark_merge_lease_retryable_abort() { marker="$1"; echo marker:$marker; }
      ham_release_merge_lease() { HAM_MERGE_LEASE_HELD=0; echo release:\${marker:-none}; }
      HAM_MERGE_LEASE_HELD=1
      HAM_REMOTE_CI_DEADLINE=0
      HAM_GATE_JSON=/dev/null
      POST_REMEDIATION_SHA=validated-head
      ${source.slice(start, end)}
      ham_ci_timeout
      exit 20
    `;
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 20, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), [
      ...(pendingOnly ? ['marker:required-checks-pending'] : []),
      pendingOnly ? 'audit:deferred:required-checks-pending' : 'audit:failed-without-merge:github-gate-timeout',
      pendingOnly ? 'release:required-checks-pending' : 'release:none',
    ]);
    assert.equal(result.stderr.includes('hammer-ci-pending-resume-owed head=validated-head'), pendingOnly && !auditFails);
  });
}

// A guard-preserving reversion is an authorized review repair, even when the
// unchanged guarded delta would need an operator override.
test('LABELGATE-01: hammer can restore review-flagged guarded changes before deferring', () => {
  const section = HAMMER_TEMPLATE.split('## Operator-label gates (LABELGATE-01)')[1]
    .split('## Preserve intended behavior')[0];
  assert.match(section, /cited review finding may authorize guarded non-CI base restoration/);
  assert.match(section, /pack files/);
  assert.doesNotMatch(section, /remove an unintended workflow cost delta/);
  assert.match(section, /without weakening scope rules and guards/);
  assert.match(section, /HAM cannot change gitlinks/);
  assert.match(section, /Report pointer restoration for review remediation, not an override/);
  assert.match(section, /repair and validate/);
  assert.match(section, /If the remaining refusal requires an operator override, stop/);
});


test('GENCONFLICT-01: hammer regenerates committed generated conflicts after source merges', () => {
  const block = HAMMER_PROMPT.slice(HAMMER_PROMPT.indexOf('## Resolving merge conflicts'));
  const helperAt = block.indexOf('/bin/hammer-conflict-resume.py');
  const rebaseAt = block.indexOf('git rebase "${ham_public_rebase[@]}" "$HAM_CONFLICT_BASE" ); then');
  assert.ok(rebaseAt >= 0 && helperAt > rebaseAt);
  assert.ok(helperAt < block.indexOf('git submodule update --recursive'));
  assert.match(block, /resolver owns generated outputs for its own repository/);
  assert.match(block, /ham_conflict_stop 22 conflict-markers-pending/);
  assert.doesNotMatch(block, /git add <resolved files> && git rebase --continue/);
});

test('GATECAPBASE-01: prompt preserves recovery ownership after merge-lease caps', () => {
  assert.match(HAMMER_TEMPLATE, /Never require an operator to reset the attempt counter/);
  assert.match(HAMMER_PROMPT, /--base-sha "\$HAM_CAPTURED_BASE_SHA"/);
  assert.match(HAMMER_PROMPT, /bin\/merge-lease\.mjs recover-cap/);
  assert.match(HAMMER_PROMPT, /HAM_PHASE_OUTCOME=rebase-conflict\n      return 21/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort server-rebase-conflict/);
  assert.match(HAMMER_PROMPT, /ham_mark_merge_lease_retryable_abort base-advanced-during-server-rebase/);
});

// CLOSERCIWAIT-01: the executable pre-predicate wait is visible in both the
// operating instructions and the detailed predicate appendix.
test('published-head CI settles before Appendix E predicate evaluation', () => {
  const appendix = HAMMER_TEMPLATE.slice(HAMMER_TEMPLATE.indexOf('## Appendix E'));
  assert.match(appendix, /the close command runs `hammer-merge\.sh --wait-ci`/);
  assert.ok(appendix.indexOf('--wait-ci') < appendix.indexOf('bin/ama-check.mjs'));
  assert.match(appendix, /bin\/hammer-claim-head\.mjs/);
  assert.match(HAMMER_TEMPLATE, /HAM_PROCEDURE_STEP=claim-build/);
});


test('hammer documentation currency accepts ticket fragments without shared append edits', () => {
  const normalized = HAMMER_TEMPLATE.replace(/\s+/g, ' ');
  assert.match(normalized, /<module dir>\/changes\/<TICKET-ID>\.md/);
  assert.match(normalized, /needed in-place walkthrough\/README section edits satisfies walkthrough currency/);
  assert.match(normalized, /walkthrough need not change when its existing text needs no correction/);
  assert.match(normalized, /non-blocking style note, never a blocking finding/);
  assert.match(normalized, /This adds no blocking condition/);
  const dispatched = buildMergeAgentPrompt({ repo: 'fixture/repo', prNumber: 42, baseBranch: 'main' });
  for (const prompt of [normalized, dispatched]) {
    assert.match(prompt, /Create the fragment when the author omitted it, or update the existing fragment/);
    assert.match(prompt, /If that guide is absent, include Summary, Interface changes \(or none\), and/);
    assert.match(prompt, /Verification with (?:the )?commands/);
    assert.match(prompt, /observed results/);
    assert.match(prompt, /Resolve `<TICKET-ID>` from the PR body’s `## Ticket` section, falling back to an unambiguous ticket identifier in the PR title or head branch/);
    assert.match(prompt, /Never use the closer’s own `Worker-Ticket: HAM` as the fragment ticket/);
    assert.match(prompt, /record the missing identifier in the audit rather than inventing one/);
  }
});


test('HAMMERNOCI-01: rendered hammer policy declines CI work and records follow-up-only findings', () => {
  for (const strictNonBlockingRemediation of [true, false]) {
    const prompt = composeCloserPrompt({ templateBody: HAMMER_TEMPLATE,
      repo: 'fixture/repo', prNumber: 42, reviewedSha: 'a'.repeat(40),
      strictNonBlockingRemediation });
    assert.match(prompt, /scope rules take precedence over all-findings and CI-repair mandates/i);
    assert.match(prompt, /Never edit `\.github\/workflows\/` or add CI checks, CI suites, ci-mirror manifest entries, required checks, gates, ratchets, guards or override labels/);
    assert.match(prompt, /Record "declined: CI changes are operator-only" in the HAM audit comment; make no change/);
    assert.match(prompt, /Name requested dedicated-ticket or follow-up work in the HAM audit comment; do not implement it here/);
  }
});

test('Appendix B keeps the live-pack prohibition and adds the non-live spec rebind rule', () => {
  const appendixStart = HAMMER_TEMPLATE.indexOf('## Appendix B');
  const appendixEnd = HAMMER_TEMPLATE.indexOf('## Operator-label gates');
  assert.ok(appendixStart >= 0, 'Appendix B heading exists');
  assert.ok(appendixEnd > appendixStart, 'Operator-label gates follows Appendix B');
  const text = HAMMER_TEMPLATE.slice(appendixStart, appendixEnd).replace(/\s+/g, ' ');
  assert.match(HAMMER_TEMPLATE, /with each planned remediation path to `projects\/<slug>\/SPEC\.md` or `projects\/<slug>\/SPEC\.meta\.json` as a separate trailing argument/);
  assert.match(HAMMER_TEMPLATE, /Rerun with any newly planned spec paths before editing them/);
  assert.match(HAMMER_TEMPLATE, /For Appendix B's non-live pack rebind, use this uncited CI repair shape for\s+each author-introduced `plan\.json` or `prompts\/\*\*` pin range/);
  // Live-pack prohibition: unchanged.
  assert.ok(text.includes(
    "Never edit a live build pack's `projects/<slug>/plan.json`, `SPEC.md`, `SPEC.meta.json` or `prompts/**`, "
    + "even this PR's own; the guard helper's instructions keep those findings operator-owned. "
    + 'If the helper fails, treat every such path as live.'));
  // Non-live rebind rule (CLOSERSPECREBIND-01).
  assert.match(text, /edits `SPEC\.md` or `SPEC\.meta\.json` of a pack the guard reports as not live/);
  assert.match(text, /in the same commit: set the plan's `specRef` \(`<slug>@<hash>`\) and every prompt pin of the old identity/);
  assert.match(text, /identity the repository's truth gate reports for the edited spec, or its documented lock-identity command prints/);
  assert.match(text, /Change nothing else in those files, then re-run canonical validation/);
  assert.match(text, /truth-gate failure caused by your own spec edit is yours to fix, not an operator item/);
  assert.equal(HAMMER_TEMPLATE.split('specRef').length - 1, 1, 'the rule is stated once in the template');
});
