# BOOTPAGELANE-01: boot identity proof follows the enabled lanes

## Summary

`checkReviewServiceIdentityAtBoot` proves each GitHub identity the service can
act as and pages `adversarial_review.github_identity_boot_failed` for each one
it cannot prove. The reviewer roles already honoured the Grok reviewer lane
switch, but the follow-up worker roles added every `WORKER_ROLES` value
unconditionally. On a host with the Grok master switch on, every Grok acting
lane off and no GitHub App id for the Grok agent identity, each follow-up boot
failed `grok-agent` with `github-app-id-not-configured` and paged once per
owner about an identity nothing on that host could act as.

## Change

- `src/grok-reviewer-lane.mjs` reads a Grok lane through one helper,
  `grokCfgLaneEnabled(lane)`, over the existing `grokLaneEnabled` policy. It
  treats an unreadable CFG as the lane being off. `grokReviewerLaneEnabled`
  keeps its behaviour; `grokRemediatorLaneEnabled` is new.
- The boot check proves `grok-agent` only when the Grok remediator lane is
  enabled (master switch and `grok.remediator.enabled`). That is the only lane
  that acts as `grok-agent` (`remediator-grok`); the Grok hammer lane acts as
  its own worker class and does not use this identity.
- Every other worker role is proven exactly as before. When the remediator lane
  is enabled and `grok-agent` cannot be proven, the page has the same event,
  payload shape and text as before.

No knob, config key, alert-delivery, identity-check adapter, `WORKER_ROLES` or
credential path changed.

## Tests

`test/github-identity-boot.test.mjs` covers: all Grok lanes off (no check, no
page), remediator lane enabled with a missing app id (same page), master switch
off, non-Grok worker roles still paging, and unreadable CFG.
