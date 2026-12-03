## Summary

Warm durable Gemini candidates before reserving a reviewer seat. Once ready,
the candidate enters the guarded launch wave with its resolved model, runtime
and panel demand. Existing live or unresolved owners retain their reservations.
Failed preflights clear cached preparation for a later drain. Refused
preflights settle and leave the queue before seat admission. Completed
preflights free their preparation slot before waking admission. A promoted
candidate retains its spill reservation if that wake fails.
Failed and superseded preflights free slots for queued preparations
immediately. Retired placeholders stop emitting wait decisions and retaining
capacity wakes. Non-Gemini durable runs fetch fresh subject state on retry.
Each preflight uses a fresh admission read cache. A missing or failed wake
allows other eligible placeholders to fill freed preparation slots.
Successful head rebinds update both the subject and the durable row snapshot
used during subsequent preparation and refusal settlement.

## Interface changes

Gemini credential deferrals report demand, the pool limit and the source of
charged seats. The watcher reports `gemini-panel-demand-exceeds-capacity`
when a panel exceeds its total credential limit. Oversized panels stay queued
while fitting candidates can use the bounded saturation retries.
Limits below one report `gemini-credential-concurrency-zero`.
Durable preflight refusals include the same wait-decision log fields as
drain-end decisions, including elapsed wait, Claude account and pass kind.

## Verification

The offline dispatch fixture reproduced five saturation deferrals with two
free identities and two incomplete durable preflights. With preflight outside
the launch wave, queued reviewers start while those preflights are still
pending. Additional fixtures exercise oversized panels and release after
registered, detached or unresolved persisted owners settle. The remediation
fixtures exercise retry after a transient preflight error following a head
rebind and retirement of both preflight refusal outcomes during saturation.
They check that a refusal after rebind stays settled on the next drain and
that a live standalone Gemini spawn reserves a seat when its adopted lease
is unconfirmed.
They also exercise cache isolation across chained preflights and preparation
progress after a missing, throwing or rejecting wake, including when a
candidate omits an optional preflight callback.

Run the regression through `npm test -- test/watcher-reviewer-dispatch.test.mjs`
and the native claim-loop fixture through
`npm test -- test/watcher-claim-loop.test.mjs`.
