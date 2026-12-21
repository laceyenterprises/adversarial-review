The Node config loader accepts optional `account_email` on token accounts and
an `oauth.account_email` map for Claude auth paths and Gemini seats. The map
defaults to empty and replaces prior layers as a whole. Validation errors omit
address values.
