# SEV3 — One Gemini reviewer seat went down without a page

## Summary

The Gemini lane had two configured accounts, one for the service owner and
one for an added reviewer. After the macOS 27.3 update at 05:17 UTC on
December 19, 2026, the added reviewer stopped reviewing. The update reset its primary
group ID to 20, preventing it from reading its settings file. Watcher logs
repeated `identity=<added-reviewer> not ready: settings file invalid`.
The seat had no surviving review processes, and no page named it.

The December 21 incident probe counted Gemini passes by
`reviewerAttribution.holderRef` in `reviews.db`. Both holders completed
passes on each day from December 12 through December 18. The December 19,
20, and 21 counts were 70, 149, and 136 respectively, all from the service owner.
The lane lost half its configured capacity. The demand alerts required
zero ready seats or a queue in which every candidate needed more ready seats.
One ready seat could still serve ordinary work. The drain alert covers
process and cleanup holds. Host repair is operator-owned, and host-side
group reset detection is tracked by OSUPDATEPGIDPAGE-01.

## Interface changes

`reviewer.agy_identity_down` covers a qualifying fault in a multi-seat
pool after 60 minutes, repeats at most every 24 hours, and re-arms on
recovery. The account, elapsed time, and reason are reported in a bounded
summary. Invalid settings and unreadable reasons include a primary-group
check. The first-fault and last-page timestamps survive restart in the
existing holder state directory. A ready observation clears the clock even
when the pool has one seat, and a readiness probe repairs malformed alert
timestamp records.

## Readiness reason audit

Dynamic values are represented by angle brackets.

| Treatment | Reason text |
| --- | --- |
| Suppress startup and normal probe holds | `no readiness pass yet`, `authenticated holder probe required`, `holder declaration changed during authenticated probe` |
| Suppress lease and occupancy holds | `holder leased by another watcher`, `holder release pending`, `holder occupancy could not be cleared`, `review <id> from a previous watcher still runs as <user>` |
| Suppress drain holds | `a readiness helper is running as <user>; survivor check deferred to the next pass`, `workspace cleanup for <id> failed; not leased until cleanup succeeds`, `<n> review process(es) still running as <user> (<processes>); not leased until they exit`, `cannot tell whether review processes still run as <user>: <error>` |
| Count settings, token, and keychain faults | `keychain status` or `settings` followed by `timed out` or `exited <result>[: <detail>]`, `login keychain missing`, `agy token file <state>`, `agy token owner <state> (expected yes)`, `agy token mode <mode> (expected 600)`, `agy home mode <mode> (expected 700)`, `agy keychain item <state>`, `settings file invalid`, `settings drift: <differences>`, `readiness check threw: <error>` |
| Count authenticated readiness faults | `readiness probe failed`, `agy auth probe failed (<reason>)`, `agy authenticated probe timed out` or `agy authenticated probe exited <result>[: <detail>]` with optional `(probe.reason=<reason>)`, `readiness probe threw: <error>`, `holder probe state unreadable: <error>`, `keychain bootstrap isolated it` with optional details, `review <id> failed` with optional reason while outside lease/drain holds |
| Count state and acquisition faults | `cannot read the reviewer run records to tell whether a review from a previous watcher still runs here` with optional record identifiers, `holder state unreadable: <error>`, `holder lease unavailable: <error>` |

Quota cooldown affects available capacity separately from readiness.
Configuration refusals (`refusing identity <user>`, including invalid
local names, root, and dispatch-worker accounts) exclude the account
from the active holder plan.

## Verification

The offline `test/agy-reviewer-identities.test.mjs` regression reproduced
the missed page with one ready seat and fitting demand. The fixture advances
an injected clock and captures alerts with an injected delivery function.
It covers 59 and 61 minutes, a watcher restart before the first page and
during the repeat window, recovery, drain and single-seat behavior, and the
bounded unreadable diagnostic.
