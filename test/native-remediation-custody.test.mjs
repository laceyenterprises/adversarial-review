import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimNextFollowUpJob, createFollowUpJob, markFollowUpJobSpawned } from '../src/follow-up-jobs.mjs';
import { reconcileFollowUpJob } from '../src/follow-up-reconcile.mjs';

for (const failureClass of [null, 'branch_push_unverified', 'exited_without_deliverable']) {
  test(`reconcileFollowUpJob reports ${failureClass || 'generic failure'} after HQ settles`, async (t) => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
    const hqRoot = path.join(rootDir, 'hq');
    mkdirSync(hqRoot);
    const previousHqRoot = process.env.HQ_ROOT;
    process.env.HQ_ROOT = hqRoot;
    t.after(() => {
      if (previousHqRoot === undefined) delete process.env.HQ_ROOT;
      else process.env.HQ_ROOT = previousHqRoot;
      rmSync(rootDir, { recursive: true, force: true });
    });
    createFollowUpJob({
      rootDir,
      repo: 'example/widgets',
      prNumber: 17,
      reviewerModel: 'claude',
      branch: 'fixture/remediation',
      reviewBody: '## Summary\nCheck the retry path.',
      reviewPostedAt: '2026-04-21T08:00:00.000Z',
      critical: true,
    });
    const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
    const promptPath = path.join(rootDir, 'data', 'follow-up-jobs', 'workspaces', claimed.job.jobId, '.adversarial-follow-up', 'prompt.md');
    mkdirSync(path.dirname(promptPath), { recursive: true });
    writeFileSync(promptPath, 'prompt\n', 'utf8');

    const spawned = markFollowUpJobSpawned({
      jobPath: claimed.jobPath,
      spawnedAt: '2026-04-21T10:01:00.000Z',
      worker: {
        model: 'codex',
        state: 'spawned',
        dispatchMode: 'hq',
        completionShape: 'branch-push',
        launchRequestId: 'fixture-launch',
        dispatchId: 'fixture-dispatch',
        hqRoot,
        workspaceDir: path.join(hqRoot, 'adversarial-review', 'follow-up-workspaces', claimed.job.jobId),
        promptPath,
        replyPath: path.join(hqRoot, 'dispatch', 'remediation-replies', claimed.job.jobId, 'remediation-reply.json'),
        outputPath: null,
        logPath: null,
      },
    });

    const args = {
      rootDir,
      jobPath: spawned.jobPath,
      now: () => '2026-04-21T10:25:00.000Z',
      postCommentImpl: async () => ({ posted: false, reason: 'fixture' }),
      execFileImpl: async (command, args) => {
        if (args[0] === 'dispatch' && args[1] === 'status') {
          assert.ok(args.includes('--json'), 'status probes must request JSON');
          if (statusPayload instanceof Error) throw statusPayload;
          return {
            stdout: JSON.stringify({
              ...statusPayload,
              workspacePath: spawned.job.remediationWorker.workspaceDir,
            }),
            stderr: '',
          };
        }
        throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
      },
      resolvePRLifecycleImpl: async () => null,
    };
    let statusPayload;
    for (const [custody, expected] of [
      ['live', 'hq-dispatch-running'],
      ['unknown', 'hq-dispatch-running'],
      ['dead', 'hq-dispatch-publication-pending'],
    ]) {
      statusPayload = { status: 'running', executionCustody: custody, publicationPending: custody === 'dead' };
      const active = await reconcileFollowUpJob(args);
      assert.equal(active.reconciled, false);
      assert.equal(active.reason, expected);
      assert.equal(active.job.remediationWorker.hqLaunch.terminal, false);
      assert.equal(active.job.remediationWorker.hqLaunch.publicationPending, custody === 'dead' ? true : undefined);
      assert.equal(existsSync(spawned.jobPath), true);
    }
    statusPayload = new Error('ledger socket not found');
    const unreadable = await reconcileFollowUpJob(args);
    assert.equal(unreadable.reconciled, false);
    assert.equal(unreadable.reason, 'hq-dispatch-status-unavailable');
    statusPayload = { status: 'failed', failureClass, failureDetail: 'Fixture terminal outcome.' };
    const result = await reconcileFollowUpJob(args);
    assert.equal(result.reconciled, true);
    assert.equal(result.outcome, 'failed');
    if (failureClass) assert.equal(result.reason, failureClass);
    assert.equal(result.job.status, 'failed');
    assert.equal(result.job.failure.code, failureClass || 'hq-dispatch-failed');
    assert.match(result.job.failure.message, /fixture terminal outcome/i);
    assert.equal(result.job.remediationWorker.hqLaunch.terminal, true);
    assert.equal(result.job.remediationWorker.hqLaunch.failureClass, failureClass || undefined);
    assert.equal(existsSync(spawned.jobPath), false);
    assert.equal(existsSync(result.jobPath), true);
  });
}
