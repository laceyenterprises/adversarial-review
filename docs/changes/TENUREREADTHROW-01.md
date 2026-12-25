# Daemon tenure read refusals

Daemon refusal reasons include the tenure read error code. AMA closure tracks
these in a dedicated bounded wait within daemon merge lanes and includes the code
in the operator page. When current approval is absent, review and findings routing
take precedence over a retained refusal. Cancellation propagates to the caller.
An opener provenance scope denial emits the existing once-per-repository grant
notice. Closure retries the tenure check on subsequent daemon passes.
Only tenure refusals override the observer's wait class. Pending final-round CI
retains its `final-round` wait class and existing deadline anchor.
