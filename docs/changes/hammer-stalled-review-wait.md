# Yield review-only CI waits on stalled conflicting publications

## Summary

The review-only CI phase could spend its full deadline polling pending
checks on a newly published repair that conflicted with the current base.
That kept the closer assigned to the old head and delayed independent review
of the published head.

## Interface changes

Two minutes of unchanged check and base evidence on a confirmed conflicting
published head ends the review-only wait and proceeds to the existing
exact-head review handoff. Check progress restarts this interval and the
existing absolute CI deadline still bounds the phase.

## Verification

Clock-controlled fixtures exercise the rendered CI gate and shell wait.
Against the original phase, the stalled case consumed all 16 fixture polls.
With the fix, it yielded on poll five and the advancing control reached green
on poll eight. The fixtures also cover changes in the base, unreadable
observations and old or foreign heads. The close-controller fixture
exercises publication, required-CI observation and independent review
handoff on the published SHA.
