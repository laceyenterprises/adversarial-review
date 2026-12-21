# Closer validation shares host capacity with builders

The shipped closer controllers use Agent OS validation admission before
starting the suite timers or acquiring the merge lease. Candidate validation
and any base replay run serially under one admission. The existing wait
ceiling still allows validation to proceed without a slot.

Local validation receipts include `validationSlot` with the admission result
and wait in seconds when present. Slot admission alone does not create a receipt.
The runner and its CI-mirror checks inherit the lock on descriptor 9 after
verifying its device and inode. A missing or mismatched descriptor is logged,
and its slot markers are removed from the child environment.
Admission setup failures are logged and fall back to running without a slot.
The closer's offline gitlink fixture delegates admission to the Python shim
and stubs only the gitlink helper, covering the shared interpreter pin.
See the incident timeline and causal trace in the
[SEV2 report](../postmortems/SEV2-closer-validation-host-saturation-2026-12-21.md).
