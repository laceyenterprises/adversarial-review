# Defer findings in live build packs

Findings batches now use the hammer's pack liveness resolver before assigning
findings that cite paths under `projects/<slug>/`. A finding stays pending when
any cited pack is live or unclassified. A later claim can pick it up after the
resolver confirms all cited packs are inactive, including after the normal
merge-age window. The prepare and publication prompts carry the deferred
findings so the PR body can list them.

Root-level `projects/` findings can be claimed without a pack liveness probe.
Plan and tree reads use the batch caller’s GitHub environment and
logger, and liveness read failures include a bounded diagnostic.

The read-only investigation used `resolveSpecEditPackLiveness` in
`src/live-pack-cross-edit.mjs`, which the hammer calls from
`bin/guard-forbidden-paths.mjs`. The worker's scoped observation was disabled,
so the investigation supplied the same resolver with run states from
`hq dag run list`, using the recorded PR base and head and the full paginated
file lists. The observed run states reflect the investigation time.

| Batch | Live-pack findings by source PR and cited file |
|---|---|
| `e20f2ad5…` | `tokens-per-goal` #12918 `SPEC.md` (auto-stop noise, failure finalization, stale republication, token comparability), `plan.json` (quota conflict, coverage gaps), `prompts/tpg-06-prompt.md` (snapshot readers), and `prompts/tpg-10-prompt.md` (rollout and rollback). #12935 `activation/tpg-05.yaml` and #12941 `activation/tpg-02.yaml` (duplicate probes). |
| `e20f2ad5…` | `pool-native-bench` #12909 `SPEC.md` (rerun salting, model pin, token invariant), `prompts/pnb-02-prompt.md` (sign-in hold), `prompts/pnb-06-prompt.md` (replay docs), `prompts/pnb-11-prompt.md` (receipt and flags), and `prompts/pnb-13-prompt.md` (fixture setup). #12930 `SPEC.md` (worker class, model change reason, spot-check synopsis). |
| `e3727eec…` | `rundix-live-shadow` #12768 `SPEC.meta.json` (stale acceptance criteria). `lacey-blog-publishing` #12770 `SPEC.md` (scheduled write guard and publish review reminder). The PR also changed the live `rundix-credential-issuer` pack, which had no finding citing it as the File. |

Both PR bases' generated-path configuration listed `docs/INDEX.md` and
`projects/INDEX.md`. It did not cover `projects/fleet-control-board/design/APPROVED.md`.

After deployment, SRE will check that the next daily batch lists deferred
findings and reaches the hammer without a live-pack stop.
