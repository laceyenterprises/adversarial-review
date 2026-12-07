# AMA-PR-2249

A standalone Hammer validation with uncommitted edits reports a deferred result
when its Node pin is unavailable or it hits a Unix socket path fault. The
committed head’s existing receipt stays intact.

A test failure during teardown invalidates the deferral owned by the current
validation, even if the test dirties the checkout. The validator records the
first failure and newly observed test names during teardown, then saves the
final output tail with the finished verdict.
