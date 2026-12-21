# Closer validation shares host capacity with builders

The shipped closer controllers use Agent OS validation admission before
starting the suite timers or acquiring the merge lease. Candidate validation
and any base replay run serially under one admission. The existing wait
ceiling still allows validation to proceed without a slot.

Local validation receipts include `validationSlot` with the admission result
and wait in seconds. See the incident timeline and causal trace in the
[SEV2 report](../postmortems/SEV2-closer-validation-host-saturation-2026-12-21.md).
