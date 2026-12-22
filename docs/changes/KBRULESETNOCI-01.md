# No-CI proof for ruleset-protected branches

GitHub can report a branch as protected when its protection comes from
repository rulesets. The shared no-CI proof accepts `Branch not protected
(HTTP 404)` from the classic protection endpoint as evidence that classic
protection is absent. The proof still requires complete ruleset and head CI
evidence. An ambiguous 404 or a permission error still causes refusal.
