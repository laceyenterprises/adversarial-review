# STRAYRECEIPT-01: remove a stray runtime receipt and make its writer hermetic

PR #2321 carried a hammer-progress receipt under `synthetic/dispatch/` that a
test wrote into the checkout while it ran inside a worker session. The commit
removes it.

The writer was `test/hammer-scratch.test.mjs`. It maps every `<<PLACEHOLDER>>`
in the hammer templates to the literal `synthetic`, so `HAM_HQ_ROOT` became the
relative path `synthetic`. It then spawned `bin/hammer-procedure.mjs` with
`...process.env`, inheriting the worker's launch and run ids. The deliberate
refusal render in the HAMTMP-02 root-guard test reports
`procedure-render-failed`, and `recordHammerPhase` wrote `last-phase.json`
under that relative root, inside the checkout.

The test now builds the render env through `hermeticRenderEnv`: it drops
`HQ_LAUNCH_REQUEST_ID`, `LAUNCH_REQUEST_ID` and `HQ_WORKER_RUN_ID` and points
`HAM_HQ_ROOT` at an absolute temporary directory. Production
`hammer-progress.mjs` and `hammer-outcome.mjs` are unchanged.
