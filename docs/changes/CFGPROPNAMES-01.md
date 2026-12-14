# CFGPROPNAMES-01: config reader accepts and enforces `propertyNames`

## Summary

`fromJsonSchema` rejected the `propertyNames` keyword, so a contract schema
using it was refused as invalid and `schemaForConfig` fell back to the bundled
schema. The reader now accepts `propertyNames` on an object schema only in the
form `{"pattern": <string>}`, records it as `__key_pattern`, and refuses dict
keys that do not match it (JSON Schema search semantics). Any other
`propertyNames` shape, or `propertyNames` on a non-object schema, and any other
unknown keyword still throw "unsupported CFG JSON Schema keyword(s)".
The pattern must compile as a JavaScript regular expression during schema
translation. An invalid contract pattern triggers the bundled-schema fallback.

## Interface changes

Schema nodes may carry `__key_pattern`. Invalid keys report
`<path>.<key>: key does not match <pattern>` as an `AgentOSConfigError`.

## Verification

`npm test -- test/config-schema-source.test.mjs`: 15 pass, 0 fail.
`npm run lint`: 0 errors.
