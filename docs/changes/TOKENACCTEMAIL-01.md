The Node config loader accepts optional `account_email` on token accounts and
an `oauth.account_email` map for Claude auth paths and Gemini seats. The map
defaults to empty where supported and replaces prior layers as a whole.
The map compatibility shim applies to external deploy-checkout schemas.
Bundled map support follows the published CFG schema. The descriptor allowance
is Node-specific until the ITP owner publishes the field. Validation errors
omit address values and name recognized bindings with invalid addresses.
