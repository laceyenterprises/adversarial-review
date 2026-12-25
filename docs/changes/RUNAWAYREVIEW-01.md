# Bound hammer publication and re-review cycles

Exact-head hammer handoffs share the PR's existing remediation-round budget across heads. The limit counts accepted requests, including those superseded before launch. A replay of an accepted head adds no charge. The next request after the limit parks the PR before another review can launch. The watcher pages once with the PR, the count, and recorded reviewer tokens. A fresh `retrigger-review` label event from a configured operator releases the park and starts a fresh budget.
