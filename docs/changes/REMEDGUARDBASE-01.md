# REMEDGUARDBASE-01

## Summary

The remediation prompt's local-guard bullet told workers to fix any failing
guard before pushing. A guard that fails identically on the clean base branch
(a pre-existing, full-tree finding CI never blocks on) therefore kept a correct
fix local. The bullet now says to run each guard the way the PR's CI runs it
(scoped to the merge-base when the guard supports it), to report a
base-identical failure in the reply without fixing, re-baselining or withholding
publication for it, and that only failures the PR's own diff introduces block
the push.

## Interface changes

None. Prompt text only; reply schema, round ledger, recovery and publisher are
unchanged. This is the only prompt the builder emits with the rule.

## Verification

`node --test test/follow-up-remediation-reply-path.test.mjs`: the new
base-identical assertion passes; 4 unrelated GitHub-token tests fail identically
on the clean base (offline, `github-owner-token-unavailable`).
