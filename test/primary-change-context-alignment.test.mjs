import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPrimaryChange } from '../src/ama/primary-change.mjs';
import { primaryChangeFixture } from './helpers/primary-change.mjs';

const head = 'c'.repeat(40);

function contextAlignedFence(finalPatch) {
  const primaryPatch = `@@ -10,8 +10,14 @@
         if owns_drain(
             active,
         ):
             return
+        fence = active if expected is None else expected
+        if expected is not None and (
+            "epoch" not in expected
+            or expected["epoch"] != active["epoch"]
+        ):
+            return
         resume(
             db,
-            epoch=active["epoch"],
+            epoch=fence["epoch"],
         )`;
  const file = patch => ({
    filename: 'src/drain.py', status: 'modified', patch,
    additions: (patch.match(/^\+/gm) || []).length,
    deletions: (patch.match(/^-/gm) || []).length,
  });
  return {
    ...primaryChangeFixture(head), completeFileLists: true,
    primaryFiles: [file(primaryPatch)], finalFiles: [file(finalPatch)],
    reversalAuthorizations: [],
  };
}

// Myers matches the base condition's closing lines to the inserted fence's
// tail after the preceding custody check is replaced.
const contextAlignedHead = `@@ -10,8 +10,12 @@
-        if owns_drain(
-            active,
+        if not owns_expected_drain(active, expected):
+            return
+        fence = active if expected is None else expected
+        if expected is not None and (
+            "epoch" not in expected
+            or expected["epoch"] != active["epoch"]
         ):
             return
         resume(
             db,
-            epoch=active["epoch"],
+            epoch=fence["epoch"],
         )`;

test('an exact fence whose tail aligns with base context preserves its original anchor', () => {
  assert.deepEqual(checkPrimaryChange(contextAlignedFence(contextAlignedHead), head),
    { ok: true, applicable: true, testRegionsChanged: [] });
});

test('an unchanged copy exposed by another hunk does not compete with the context-aligned fence', () => {
  const unrelatedHunk = `
@@ -30,7 +34,7 @@
         fence = active if expected is None else expected
         if expected is not None and (
             "epoch" not in expected
             or expected["epoch"] != active["epoch"]
         ):
             return
-        finish()
+        finish(active)`;
  assert.deepEqual(checkPrimaryChange(contextAlignedFence(contextAlignedHead + unrelatedHunk), head),
    { ok: true, applicable: true, testRegionsChanged: [] });
});

test('a context-aligned fence still needs exact, unique, stationary source and complete history', () => {
  const otherLocation = `\n@@ -30,4 +30,8 @@
-        if another_check(
-            active,
+        if not alternate_check(active):
+            return
+        fence = active if expected is None else expected
+        if expected is not None and (
+            "epoch" not in expected
+            or expected["epoch"] != active["epoch"]
         ):
             return`;
  const duplicate = `\n@@ -30 +34,7 @@
+        fence = active if expected is None else expected
+        if expected is not None and (
+            "epoch" not in expected
+            or expected["epoch"] != active["epoch"]
+        ):
+            return
         finish()`;
  const mixedDuplicate = `\n@@ -30,6 +34,6 @@
         fence = active if expected is None else expected
         if expected is not None and (
             "epoch" not in expected
             or expected["epoch"] != active["epoch"]
         ):
-            pass
+            return`;
  const withoutFence = contextAlignedHead.replace('+10,12 @@', '+10,8 @@')
    .replace(/^\+.*(?:fence =|expected is not None and|"epoch" not in|or expected\[).*\n/gm, '');
  for (const [scenario, patch] of [
    ['removed', withoutFence],
    ['moved', withoutFence + otherLocation],
    ['duplicated', contextAlignedHead + duplicate],
    ['duplicate with unchanged prefix', contextAlignedHead + mixedDuplicate],
    ['different bytes', contextAlignedHead.replace('or expected["epoch"]', 'or  expected["epoch"]')],
  ]) {
    const evidence = contextAlignedFence(patch);
    const result = checkPrimaryChange(evidence, head);
    assert.equal(result.reason, 'primary-change-reverted', scenario);
    assert.deepEqual(result.missingEvidence.regions, [{ start: 14, end: 14 }], scenario);
  }
  const missing = contextAlignedFence(contextAlignedHead);
  delete missing.completeFileLists;
  assert.equal(checkPrimaryChange(missing, head).reason, 'primary-change-reverted');
  assert.equal(checkPrimaryChange({ ...missing, hasHammerCommits: null }, head).reason, 'primary-change-unknown');
  const removed = contextAlignedFence(withoutFence);
  removed.reversalAuthorizations = [{
    commit: { sha: 'd'.repeat(40), commit: { message: 'Reversal-Authorized-By: PRR_forged finding=1 kind=blocking' } },
    review: { body: '## Verdict\nApproved', user: { login: 'untrusted' } },
  }];
  assert.equal(checkPrimaryChange(removed, head).reason, 'primary-change-reverted');
});

test('a retained context-aligned fence cannot cover a separate restored deletion', () => {
  const evidence = contextAlignedFence(contextAlignedHead.replace(
    '-            epoch=active["epoch"],\n+            epoch=fence["epoch"],', '             epoch=active["epoch"],'));
  const result = checkPrimaryChange(evidence, head);
  assert.equal(result.reason, 'primary-change-reverted');
  assert.deepEqual(result.missingEvidence.regions, [{ start: 16, end: 17 }]);
});

test('a context-aligned fence cannot share the replacement span with a separate primary edit', () => {
  // The second copy could satisfy normalized move matching, but differs in bytes.
  const alternate = `
@@ -50,0 +55,6 @@
+        fence  = active if expected is None else expected
+        if expected is not None and (
+            "epoch" not in expected
+            or expected["epoch"] != active["epoch"]
+        ):
+            return`;
  const evidence = contextAlignedFence(contextAlignedHead + alternate);
  const [primary] = evidence.primaryFiles;
  primary.patch = primary.patch.replace('         if owns_drain(\n',
    '-        if owns_drain(\n+        if owns_active_drain(\n');
  primary.additions++;
  primary.deletions++;

  const result = checkPrimaryChange(evidence, head);
  assert.equal(result.reason, 'primary-change-reverted');
  assert.deepEqual(result.missingEvidence.regions, [{ start: 14, end: 14 }]);
});

test('a context-aligned fence cannot reuse a prefix line reserved by a longer move', () => {
  const moved = `+        record_attempt()
+        verify_owner()
+        record_owner()
+        verify_epoch()
+        record_epoch()
+        record_fence()
+        fence = active if expected is None else expected`;
  const headWithMove = contextAlignedHead.replace('+10,12 @@', '+10,18 @@')
    .replace('+        fence = active if expected is None else expected', moved);
  const evidence = contextAlignedFence(headWithMove);
  const [primary] = evidence.primaryFiles;
  primary.patch += `\n@@ -30,0 +37,7 @@\n${moved}`;
  primary.additions += 7;

  const result = checkPrimaryChange(evidence, head);
  assert.equal(result.reason, 'primary-change-reverted');
  assert.equal(result.missingEvidence.path, 'src/drain.py');
  assert.deepEqual(result.missingEvidence.regions, [{ start: 14, end: 14 }]);
});
