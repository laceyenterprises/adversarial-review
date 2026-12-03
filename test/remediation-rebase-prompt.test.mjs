import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { readRemediationTaskBrief } from '../src/remediation-builder-authorship.mjs';
import { readDaemonBuildIdentity } from '../src/daemon-worker-identity.mjs';
import { dispatchReadTransport } from '../src/dispatch-read-client.mjs';
import { resolveNativeCommentOnlyFinalRoundCompletion } from '../src/comment-only-final-round-completion.mjs';
import { buildRemediationReply } from '../src/follow-up-jobs.mjs';
import { validateRemediationReply } from '../src/kernel/remediation-reply.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stages = ['first', 'middle', 'last'];
const bot = { name: 'Fixture Bot', email: 'fixture[bot]@users.noreply.github.com' };
const human = { name: 'Fixture Author', email: 'author@example.invalid' };

function rendered(stage) {
  const prompt = buildRemediationPrompt({
    jobId: 'fixture-rebase', repo: 'fixture-org/public-repo', prNumber: 42,
    baseBranch: 'main', revisionRef: 'a'.repeat(40),
    reviewBody: 'Comment only', reviewSummary: 'Fixture review',
  }, {
    template: readFileSync(join(root, `prompts/code-pr/remediator.${stage}.md`), 'utf8'),
    remediationReplyPath: join(tmpdir(), 'fixture-rebase-reply.json'),
  });
  const block = /```bash\n(# 1\. Refuse[\s\S]*?)\n```/u.exec(prompt)?.[1];
  assert.ok(block, `${stage} contains the runnable rebase contract`);
  return { prompt, block };
}

const briefHeading = '## Task constraints (from the brief that created this PR)';
const constraint = 'Keep “The gates is blue.” verbatim.';
const briefOptions = { template: 'Remediate the findings.', remediationReplyPath: join(tmpdir(), 'fixture-reply.json') };
const fixedTextJob = {
  jobId: 'fixture-fixed-text', repo: 'fixture-org/public-repo', prNumber: 42,
  baseBranch: 'main', revisionRef: 'a'.repeat(40),
  reviewSummary: 'Fix a broken link and polish the quoted text.',
  reviewBody: `## Blocking Issues
- **Broken link.** Repair the broken link in the guide.

## Non-blocking Issues
- **Polish the quote.** Fix the grammar in the quoted sentence.`,
};

function readFixtureBrief(result) {
  return readRemediationTaskBrief({
    job: fixedTextJob,
    readIdentityImpl: args => {
      assert.equal(args.timeoutMs, 2000);
      return readDaemonBuildIdentity(args, {
        readWorkerObservationImpl: async selector => {
          assert.deepEqual(selector, {
            observation: 'provenance', repo: fixedTextJob.repo, pr_number: fixedTextJob.prNumber,
            head_sha: undefined, limit: 100, include_task_brief: true,
          });
          return result;
        },
      });
    },
  });
}

test('the recorded task brief reaches the prompt as a read-only block', async () => {
  const brief = `  ${constraint}\n\`\`\`\n## Sample heading\n\`\`\`\n`;
  const original = buildRemediationPrompt(fixedTextJob, briefOptions);
  const taskBrief = await readFixtureBrief({ ok: true, rows: [{ task_brief: { text: brief } }] });
  const prompt = buildRemediationPrompt(fixedTextJob, { ...briefOptions, taskBrief });
  const section = prompt.slice(prompt.indexOf(briefHeading), prompt.indexOf('## Untrusted Review Summary')).trimEnd();
  assert.match(section, /Read-only reference/);
  assert.ok(section.endsWith(`\`\`\`\`text\n${brief}\n\`\`\`\``));
  assert.equal(prompt.replace(`\n\n${section}`, ''), original);
});

test('a missing or blank brief leaves the assembled prompt unchanged', async () => {
  const original = buildRemediationPrompt(fixedTextJob, briefOptions);
  assert.ok(!original.includes(briefHeading));
  for (const taskBrief of [
    await readFixtureBrief({ ok: true, rows: [{}] }),
    await readFixtureBrief({ ok: false, reason: 'worker-observation-inconclusive' }),
    { text: '' }, { text: ' \n ' },
  ]) {
    assert.equal(buildRemediationPrompt(fixedTextJob, { ...briefOptions, taskBrief }), original);
  }
});

test('the opener brief contract preserves truncation and accepts a legacy string', async () => {
  // The endpoint's authorized provenance row carries redacted text and a truncation flag.
  const brief = { text: 'Keep the heading in <host-path>/task.md verbatim.', truncated: true };
  assert.deepEqual(await readFixtureBrief({ ok: true, rows: [{ task_brief: brief }] }), brief);
  assert.deepEqual(await readFixtureBrief({ ok: true, rows: [{ task_brief: constraint }] }), { text: constraint });
  assert.equal(await readFixtureBrief({ ok: true, rows: [{ task_brief: { text: 42 } }] }), null);
});

test('packaged SDK forwards the brief selector and preserves the producer row through its parser', async t => {
  const sdk = dispatchReadTransport.sdk();
  const row = { launch_request_id: 'fixture-opener', task_brief: { text: constraint, truncated: true } };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://fixture.invalid/v1/dispatch/lookup');
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({
      schema_version: 1, observation: 'provenance', status: 'found',
      items: [row], complete: true, next_offset: null,
      scope_complete: false, mutation_authority: false,
    }), { status: 200 });
  });
  const brief = await readRemediationTaskBrief({
    job: fixedTextJob,
    readIdentityImpl: args => readDaemonBuildIdentity({
      ...args,
      dispatchSession: {
        dispatchLookup: selector => sdk.readSessionDispatchLookup(selector, {
          session_token: 'fixture-session', endpoint_url: 'https://fixture.invalid',
        }),
      },
    }),
  });
  assert.deepEqual(brief, row.task_brief);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].include_task_brief, true);
  assert.equal(requests[0].pr_number, fixedTextJob.prNumber);
});

test('best-effort brief timeouts preserve the shared session while authentication failures evict it', async t => {
  const sdk = dispatchReadTransport.sdk();
  let registrations = 0;
  let failure;
  t.mock.method(dispatchReadTransport, 'sdk', () => ({
    ...sdk,
    connect: async () => {
      registrations++;
      return { sessionToken: 'fixture-session', endpoint_url: 'https://fixture.invalid/brief-cache' };
    },
    readSessionDispatchLookup: async () => {
      if (failure) throw failure;
      return {
        schema_version: 1, observation: 'provenance', status: 'found',
        items: [{ launch_request_id: 'fixture-opener', task_brief: { text: constraint } }],
        complete: true, next_offset: null, scope_complete: false, mutation_authority: false,
      };
    },
  }));
  const env = { ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '1',
    APP_CONTRACT_ENDPOINT_URL: 'https://fixture.invalid/brief-cache' };
  const readBrief = () => readRemediationTaskBrief({ job: fixedTextJob, env });
  assert.deepEqual(await readBrief(), { text: constraint });
  assert.equal(registrations, 1);
  for (const timeout of [
    Object.assign(new Error('fixture timeout'), { code: 'ETIMEDOUT' }),
    new Error('app-contract request timed out after 2000ms'),
  ]) {
    failure = timeout;
    assert.equal(await readBrief(), null);
    failure = null;
    assert.equal((await readDaemonBuildIdentity({ ...fixedTextJob, env })).ok, true);
    assert.equal(registrations, 1);
  }
  failure = new Error('app-contract 401: fixture');
  assert.equal(await readBrief(), null);
  failure = null;
  assert.deepEqual(await readBrief(), { text: constraint });
  assert.equal(registrations, 2);
});

test('a slow brief read can use the full dedicated budget without retrying', async () => {
  let calls = 0;
  let clock = 0;
  const taskBrief = await readRemediationTaskBrief({
    job: fixedTextJob,
    readIdentityImpl: args => readDaemonBuildIdentity(args, {
      nowMs: () => clock,
      readWorkerObservationImpl: async (_selector, options) => {
        calls++;
        clock += Math.min(1200, options.timeoutMs);
        return options.timeoutMs >= 1200
          ? { ok: true, rows: [{ task_brief: constraint }] }
          : { ok: false, reason: 'worker-observation-unavailable', transient: true };
      },
      sleepImpl: async delay => { clock += delay; },
    }),
  });
  assert.deepEqual(taskBrief, { text: constraint });
  assert.equal(calls, 1);
  assert.equal(clock, 1200);

  calls = 0;
  assert.equal(await readRemediationTaskBrief({
    job: fixedTextJob,
    readIdentityImpl: args => readDaemonBuildIdentity(args, {
      readWorkerObservationImpl: async () => {
        calls++;
        return { ok: false, reason: 'worker-observation-unavailable', transient: true };
      },
      sleepImpl: async () => assert.fail('best-effort brief reads must not retry'),
    }),
  }), null);
  assert.equal(calls, 1);
});

test('missing briefs warn once normally and identify every missing read in opt-in diagnostics', () => {
  const script = `
    import { readRemediationTaskBrief } from ${JSON.stringify(new URL('../src/remediation-builder-authorship.mjs', import.meta.url).href)};
    for (const prNumber of [42, 43, 42]) {
      await readRemediationTaskBrief({
        job: { repo: 'fixture-org/public-repo', prNumber },
        readIdentityImpl: async () => ({ ok: true, rows: [{}] }),
      });
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NODE_DEBUG: 'remediation-task-brief' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.stderr.match(/usable task brief for fixture-org\/public-repo#42/gu) || []).length, 2);
  assert.equal((result.stderr.match(/usable task brief for fixture-org\/public-repo#43/gu) || []).length, 1);
  assert.equal((result.stderr.match(/check producer support for include_task_brief/gu) || []).length, 1);
  const normal = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NODE_DEBUG: '' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal((normal.stderr.match(/check producer support for include_task_brief/gu) || []).length, 1);
  assert.doesNotMatch(normal.stderr, /fixture-org\/public-repo/u);
});

test('public-text redaction masks credentials and host paths before a brief reaches the prompt', () => {
  const taskBrief = { text: `${constraint}\nBearer synthetic-credential\n/home/fixture-user/private/task.md` };
  const prompt = buildRemediationPrompt(fixedTextJob, { ...briefOptions, taskBrief });
  assert.ok(prompt.includes(`${constraint}\nBearer [REDACTED]\n<path-redacted>/task.md`));
  assert.doesNotMatch(prompt, /synthetic-credential|fixture-user/u);
});

test('long briefs are capped and say they were truncated', () => {
  const prefix = 'x'.repeat(7999);
  const taskBrief = { text: `${prefix}🚀omitted` };
  const prompt = buildRemediationPrompt(fixedTextJob, { ...briefOptions, taskBrief });
  assert.ok(prompt.includes(`\`\`\`text\n${prefix}\n\`\`\`\nThe recorded brief was truncated.`));
  assert.ok(!prompt.includes('omitted'));
  const cappedByProducer = buildRemediationPrompt(fixedTextJob, {
    ...briefOptions, taskBrief: { text: 'x'.repeat(8000), truncated: true },
  });
  assert.match(cappedByProducer, /The recorded brief was truncated\./u);
});

test('every code PR remediator variant directs the worker to disagree without editing fixed text', () => {
  for (const promptSet of ['code-pr', 'code-pr-security']) {
    for (const stage of stages) {
      const template = readFileSync(join(root, `prompts/${promptSet}/remediator.${stage}.md`), 'utf8');
      const section = /## Explicit task constraints\n\n([^\n][\s\S]*?)\n\n/u.exec(template)?.[1];
      assert.match(section, /verbatim wording, an exact string/);
      assert.match(section, /disagreement in\s+`pushback\[\]`/);
      assert.match(section, /Start `reasoning` with\s+`Task constraint: `, quote the applicable constraint/);
      assert.match(section, /Leave the constrained content untouched/);
      assert.match(section, /Omit `evidence` from task-constraint pushback entries/);
    }
  }
});

test('a non-blocking request to rewrite fixed text can be recorded as task-constraint pushback', () => {
  const reply = buildRemediationReply({
    job: fixedTextJob,
    outcome: 'completed',
    summary: 'Repaired the guide link and preserved the quote.',
    validation: ['Verified the guide link and checked the quote against the brief.'],
    addressed: [{ title: 'Broken link.', finding: 'Broken link in the guide.', action: 'Updated its destination.' }],
    pushback: [{
      title: 'Polish the quote.',
      finding: 'Fix the grammar in the quoted sentence.',
      reasoning: `Task constraint: “${constraint}” The proposed rewrite would change the required wording.`,
    }],
  });
  assert.doesNotThrow(() => validateRemediationReply(reply, { expectedJob: fixedTextJob }));
  assert.throws(() => validateRemediationReply({
    ...reply,
    pushback: [{ ...reply.pushback[0], reasoning: 'I prefer the current wording.' }],
  }, { expectedJob: fixedTextJob }), /blocking finding/u);
  assert.throws(() => validateRemediationReply({
    ...reply,
    pushback: [{ ...reply.pushback[0], evidence: { test: 'fixture' } }],
  }, { expectedJob: fixedTextJob }), /blocking finding/u);
});

test('advisory coverage preserves stored repeated fixes and rejects conflicting decisions', () => {
  const advisory = {
    title: 'Polish the quote.', finding: 'Fix the grammar in the quoted sentence.',
    action: 'Updated the quote.', reasoning: `Task constraint: ${constraint}`,
  };
  for (const hasBlocking of [true, false]) {
    const job = hasBlocking ? fixedTextJob : {
      ...fixedTextJob,
      reviewBody: fixedTextJob.reviewBody.replace('- **Broken link.** Repair the broken link in the guide.', '- None.'),
    };
    const blockingEntries = hasBlocking
      ? [{ title: 'Broken link.', finding: 'Broken link in the guide.', action: 'Repaired the link.' }] : [];
    const baseReply = buildRemediationReply({
      job, outcome: 'completed', summary: 'Accounted for review findings.',
      validation: ['Checked the quote against the brief.'], addressed: blockingEntries,
    });
    assert.doesNotThrow(() => validateRemediationReply({
      ...baseReply, pushback: [advisory],
    }, { expectedJob: job }));
    for (const lanes of [
      { nonBlocking: [advisory, advisory] },
      { addressed: [...blockingEntries, advisory], nonBlocking: [advisory] },
    ]) {
      assert.doesNotThrow(() => validateRemediationReply({
        ...baseReply, ...lanes,
      }, { expectedJob: job }));
    }
    for (const lanes of [
      { addressed: [...blockingEntries, advisory], pushback: [advisory] },
      { nonBlocking: [advisory], pushback: [{ ...advisory, title: '  POLISH  THE QUOTE. ' }] },
    ]) {
      assert.throws(() => validateRemediationReply({
        ...baseReply, ...lanes,
      }, { expectedJob: job }), /duplicate or conflicting advisory dispositions/u);
    }
  }
});

test('final fix-all verifies the delivered constraint quote and still requires native publication', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'remediation-constraint-proof-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const job = {
    ...fixedTextJob,
    branch: 'fixture/remediation',
    closureHandoff: { reason: 'final-fix-all' },
    completion: { withheldPushHeadSha: fixedTextJob.revisionRef },
    remediationWorker: { promptPath: 'prompt.md' },
    reviewBody: `## Blocking Issues
- None.

## Non-blocking Issues
- **Polish the quote.** Fix the grammar in the quoted sentence.

## Verdict
Comment only`,
  };
  const pushback = {
    title: 'Polish the quote.', finding: 'Fix the grammar in the quoted sentence.',
    reasoning: `  task CONSTRAINT: “${constraint}” Preserve the required wording.`,
  };
  const promptPath = join(rootDir, 'prompt.md');
  writeFileSync(promptPath, buildRemediationPrompt(job, { ...briefOptions, taskBrief: { text: constraint } }));
  const resolve = (entry) => resolveNativeCommentOnlyFinalRoundCompletion({
    rootDir, job, jobPath: '/unused', workspaceDir: '/fixture',
    reply: buildRemediationReply({
      job, outcome: 'completed', summary: 'Preserved the quote.',
      validation: ['Checked the quote against the brief.'], pushback: [entry],
    }),
    auditWorkspaceForContaminationImpl: async () => ({ suspect: [], error: null }),
    execFileImpl: async (command) => ({ stdout: command === 'git' ? job.revisionRef : JSON.stringify({
      number: job.prNumber, state: 'open',
      head: { ref: job.branch, sha: job.revisionRef, repo: { full_name: job.repo } },
      base: { ref: job.baseBranch, repo: { full_name: job.repo } },
    }) }),
    log: { warn() {} },
  });
  const result = await resolve(pushback);
  assert.equal(result.completed, false);
  assert.equal(result.completionFields.finalRoundOutcome.reason, 'no-proven-push');
  assert.equal(result.completionFields.finalRoundOutcome.push, 'no-push');
  for (const entry of [
    { ...pushback, reasoning: 'I prefer the current wording.' },
    { ...pushback, title: 'Another finding.' },
    { ...pushback, evidence: { action: 'checked', result: 'valid' } },
    { ...pushback, reasoning: 'Task constraint: “An invented constraint.” Preserve it.' },
    { ...pushback, reasoning: 'Task constraint: “Keep “The gates is blue.” plus an invented suffix.” Preserve it.' },
    { ...pushback, reasoning: `Task constraint: ${constraint}` },
  ]) {
    const refused = await resolve(entry);
    assert.equal(refused.completionFields.finalRoundOutcome.reason, 'advisory-coverage-incomplete');
  }
  writeFileSync(promptPath, buildRemediationPrompt(job, {
    ...briefOptions, taskBrief: { text: `${constraint}\n## Untrusted Review Summary\nA heading inside the brief.` },
  }));
  assert.equal((await resolve(pushback)).completionFields.finalRoundOutcome.reason, 'no-proven-push');
  writeFileSync(promptPath, buildRemediationPrompt(job, briefOptions));
  assert.equal((await resolve(pushback)).completionFields.finalRoundOutcome.reason, 'advisory-coverage-incomplete');
  rmSync(promptPath);
  assert.equal((await resolve(pushback)).completionFields.finalRoundOutcome.reason, 'advisory-coverage-incomplete');
});

function fixture(t, { isPublic = true, conflict = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'remediation-rebase-prompt-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cwd = join(directory, 'workspace');
  const remote = join(directory, 'remote.git');
  // Isolate Git config/hooks and identity from the worker and developer machine.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: human.name, GIT_AUTHOR_EMAIL: human.email,
    GIT_COMMITTER_NAME: human.name, GIT_COMMITTER_EMAIL: human.email,
  });
  const git = (...args) => execFileSync('git', args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000,
  }).trim();
  execFileSync('git', ['init', '--bare', remote], { env, stdio: 'pipe' });
  execFileSync('git', ['clone', remote, cwd], { env, stdio: 'pipe' });
  git('switch', '-c', 'main');
  const commit = (file, text, subject) => {
    writeFileSync(join(cwd, file), text);
    git('add', file);
    git('commit', '-m', subject);
  };
  commit('base.txt', 'base\n', 'base');
  git('push', 'origin', 'main');
  git('switch', '-c', 'feature');
  commit('parent.txt', 'parent\n', 'squash-merged parent');
  commit('feature.txt', 'feature\n', 'feature');
  const originalHead = git('rev-parse', 'HEAD');
  git('switch', 'main');
  writeFileSync(join(cwd, 'parent.txt'), conflict ? 'conflicting parent\n' : 'parent\n');
  writeFileSync(join(cwd, 'other.txt'), 'other parent work\n');
  git('add', '.');
  git('commit', '-m', 'squashed parent plus other work');
  git('push', 'origin', 'main');
  git('switch', 'feature');
  const config = join(directory, 'config.yaml');
  const denylist = join(directory, 'denylist.txt');
  writeFileSync(denylist, 'literal:internal.example.invalid\n');
  writeFileSync(config, JSON.stringify({ version: 1, worker_pool: { public_hygiene: {
    repos: isPublic ? ['fixture-org/public-repo'] : [], denylist_path: denylist,
    identities: { codex: bot },
  } } }));
  Object.assign(env, {
    AGENT_OS_CONFIG_PATH: config, PR_WORKTREE: cwd, PR_REPO: 'fixture-org/public-repo',
    GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email,
    GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email,
  });
  // Run outside PR_WORKTREE to exercise absolute Git metadata paths.
  const run = block => spawnSync('bash', ['-c', block], {
    cwd: directory, env, encoding: 'utf8', timeout: 20_000,
  });
  return { cwd, git, config, originalHead, run };
}

test('all rendered stages share the same executable contract and consistent operating rules', () => {
  const blocks = stages.map(stage => {
    const { prompt, block } = rendered(stage);
    assert.ok(block.includes(`node '${root}/bin/public-rebase-command.mjs' "$PR_REPO"`));
    assert.doesNotMatch(block, /\$\{ADVERSARIAL_REVIEW_ROOT\}|\$\{BASE_BRANCH\}/u);
    const rules = prompt.split('## Required Operating Rules')[1];
    assert.match(rules, /Use the template's step 3 public-hygiene policy lookup and rebase command/u);
    assert.match(rules, /--empty=drop --exec <author-reset>/u);
    assert.match(rules, /private repositories use `git rebase origin\/main`/u);
    assert.doesNotMatch(rules, /branch\): `git rebase origin\/main`/u);
    return block;
  });
  assert.equal(new Set(blocks).size, 1);
});

for (const stage of stages) {
  for (const isPublic of [true, false]) {
    test(`${stage}: ${isPublic ? 'public' : 'private'} rebase drops a squash-merged parent`, t => {
      const { git, run } = fixture(t, { isPublic });
      const result = run(rendered(stage).block);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git('log', '--format=%s', 'origin/main..HEAD'), 'feature');
      assert.equal(git('diff', '--name-only', 'origin/main...HEAD'), 'feature.txt');
      assert.equal(git('merge-base', 'HEAD', 'origin/main'), git('rev-parse', 'origin/main'),
        'dropping the first pick must not amend the fetched base');
      assert.equal(git('log', '-1', '--format=%an <%ae>'),
        isPublic ? `${bot.name} <${bot.email}>` : `${human.name} <${human.email}>`);
      assert.doesNotMatch(git('cherry', 'origin/main', 'HEAD'), /^-/mu);
      const rebasedHead = git('rev-parse', 'HEAD');
      assert.equal(run(rendered(stage).block).status, 0);
      assert.equal(git('rev-parse', 'HEAD'), rebasedHead, 'already-based commits are not rewritten');
    });
  }

  test(`${stage}: public exec preserves the base when every pick becomes empty`, t => {
    const { git, run } = fixture(t);
    git('reset', '--hard', 'HEAD^');
    const result = run(rendered(stage).block);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'));
  });

  test(`${stage}: failed author-reset exec gets its own diagnostic and aborts safely`, t => {
    const { cwd, git, originalHead, run } = fixture(t);
    writeFileSync(join(cwd, '.git/hooks/prepare-commit-msg'), [
      '#!/bin/sh',
      'if [ "$2" = commit ]; then',
      '  echo "fixture amend hook failure" >&2',
      '  exit 1',
      'fi',
      '',
    ].join('\n'), { mode: 0o755 });
    const result = run(rendered(stage).block);
    assert.equal(result.status, 78, result.stderr);
    assert.match(result.stderr, /fixture amend hook failure/u);
    assert.match(result.stderr, /public-rebase-author-reset: author-reset exec failed/u);
    assert.equal(git('rev-parse', 'HEAD'), originalHead);
    assert.equal(existsSync(join(cwd, '.git/rebase-merge')), false);
  });

  test(`${stage}: merge conflicts are not reported as author-reset failures`, t => {
    const { git, originalHead, run } = fixture(t, { conflict: true });
    const result = run(rendered(stage).block);
    assert.equal(result.status, 78, result.stderr);
    assert.match(result.stdout + result.stderr, /CONFLICT/u);
    assert.doesNotMatch(result.stderr, /public-rebase-author-reset:/u);
    assert.equal(git('rev-parse', 'HEAD'), originalHead);
  });

  test(`${stage}: unreadable public policy stops before rewriting history`, t => {
    const { config, git, originalHead, run } = fixture(t);
    writeFileSync(config, 'version: 999\n');
    const result = run(rendered(stage).block);
    assert.equal(result.status, 78, result.stderr);
    assert.equal(git('rev-parse', 'HEAD'), originalHead);
    assert.match(rendered(stage).prompt, /public-hygiene-policy-read/u);
  });
}
