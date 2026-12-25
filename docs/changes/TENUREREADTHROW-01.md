# Daemon tenure read refusals

Daemon refusal reasons include the tenure read error code. AMA closure tracks
these in a dedicated bounded wait and includes the code in the operator page.
An opener provenance scope denial requires access through the existing
provenance grant. Closure retries the tenure check on subsequent daemon passes.
