Agent OS gitlink repairs use the base pointer during managed remediation and
hammer conflict replay. A gitlink conflict is staged before the closer handles
any remaining source conflicts. The repair receipt records the restored paths,
and the closer hands a repaired replay to independent review at the new head.
Required CI still evaluates that exact head. Declared forward changes retain
the existing pointer CI validation.

Submodule pointer check failures leave the operator-label hold registry. The
closer owns repair while operators retain the existing CI override for an
intentional forward bump.
