import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { load } from 'js-yaml';

const workflow = load(readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8'));

function concurrencyGroup({ eventName, ref, number, runId }) {
  // This expression uses the JS-compatible subset of Actions expressions:
  // &&, ||, == on canonical event names, and format with string/number args.
  // Missing event.number is falsy in both runtimes. Evaluate the YAML itself
  // so whitespace edits do not fail and cases assert event/ref behavior.
  return workflow.concurrency.group.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) => runInNewContext(expression, {
    github: {
      workflow: workflow.name,
      event_name: eventName,
      ref,
      event: number === undefined ? {} : { number },
      run_id: runId,
    },
    format: (template, ...args) => template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])),
  }, { timeout: 1000 }));
}

test('Test workflow cancels stale runs in the same concurrency group', () => {
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
});

const cases = [
  { name: 'push to main', eventName: 'push', ref: 'refs/heads/main', runId: 701, expected: 'test-Test-refs/heads/main' },
  { name: 'next push to main shares the group', eventName: 'push', ref: 'refs/heads/main', runId: 702, expected: 'test-Test-refs/heads/main' },
  { name: 'normal PR', eventName: 'pull_request', ref: 'refs/pull/2147/merge', number: 2147, runId: 703, expected: 'test-Test-pr-2147' },
  { name: 'next run of the same PR shares the group', eventName: 'pull_request', ref: 'refs/pull/2147/merge', number: 2147, runId: 704, expected: 'test-Test-pr-2147' },
  { name: 'delayed PR carrying main ref', eventName: 'pull_request', ref: 'refs/heads/main', number: 2147, runId: 705, expected: 'test-Test-pr-2147' },
  { name: 'another delayed PR has its own group', eventName: 'pull_request', ref: 'refs/heads/main', number: 2148, runId: 706, expected: 'test-Test-pr-2148' },
  { name: 'delayed PR without number', eventName: 'pull_request', ref: 'refs/heads/main', runId: 707, expected: 'test-Test-pr-run-707' },
  { name: 'another PR run without number has its own group', eventName: 'pull_request', ref: 'refs/heads/main', runId: 708, expected: 'test-Test-pr-run-708' },
  { name: 'PR with null number', eventName: 'pull_request', ref: 'refs/heads/main', number: null, runId: 709, expected: 'test-Test-pr-run-709' },
  { name: 'manual on main', eventName: 'workflow_dispatch', ref: 'refs/heads/main', runId: 710, expected: 'test-Test-refs/heads/main' },
  { name: 'manual on topic', eventName: 'workflow_dispatch', ref: 'refs/heads/topic', runId: 711, expected: 'test-Test-refs/heads/topic' },
  { name: 'scheduled on main', eventName: 'schedule', ref: 'refs/heads/main', runId: 712, expected: 'test-Test-refs/heads/main' },
];

for (const scenario of cases) {
  test(`Test workflow concurrency: ${scenario.name}`, () => {
    assert.equal(concurrencyGroup(scenario), scenario.expected);
  });
}
