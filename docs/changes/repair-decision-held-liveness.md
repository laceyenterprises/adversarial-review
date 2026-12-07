# Separate repair decision custody from worker liveness

An unresolved repair decision keeps its reservation and publication provenance
after the worker exits. The repair observation records `decision-held` with a
separate `ownerLive` result, and closure and TTM report operator custody. A
matched complete process observation can report a closed worker. Unreadable
evidence leaves liveness unknown. A current queued or running continuation
keeps ordinary repair ownership.

Synthetic fixtures cover closed, live, incomplete and mismatched process
observations, a resumed retry, and the reservation fence at a verified
publication. They verify that replacement, expiry and a matching final fix-all
handoff preserve decision custody.

The closer still declines dispatch while the reservation owns the PR.
The under-lock refusal reports the held custody and its process observation.
Dispatch record and lease transitions are unchanged.
