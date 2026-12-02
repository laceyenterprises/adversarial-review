import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';

test('Test workflow cancels stale runs by PR number for pull requests and by ref for full runs', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8'));

  // Pin the scheduler expression so a delayed PR carrying a base ref stays
  // isolated while pushes to the same ref still supersede each other.
  assert.deepEqual(workflow.concurrency, {
    group: [
      "test-${{ github.workflow }}-${{ github.event_name == 'pull_request'",
      "&& (github.event.number && format('pr-{0}', github.event.number) || format('pr-run-{0}', github.run_id))",
      '|| github.ref }}',
    ].join(' '),
    'cancel-in-progress': true,
  });
});
