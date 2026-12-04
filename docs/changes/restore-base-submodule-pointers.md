Agent OS gitlink repairs use the base pointer during managed remediation and
hammer conflict replay. The closer resumes across successive gitlink-only
conflicts after staging each repair and hands back any remaining source
conflicts. Remediation publication reports the repair receipts in
`gitlinkReceipt`. The closer hands a repaired replay to independent review at
the new head.
Required CI still evaluates that exact head. Declared forward changes retain
the existing pointer CI validation.
When gitlink repair fails, the closer records the existing
`conflict-gitlink-repair-failed` stop as a world fact.

Submodule pointer check failures leave the operator-label hold registry.
Persisted mixed holds continue to track their active gates. The closer owns
repair while operators retain the existing CI override for an intentional
forward bump.
