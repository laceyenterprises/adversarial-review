# RDXIDENTITY-01

Public-hygiene remediation uses the configured class's bot identity for the
workspace and worker process. Managed Git publication verifies author and
committer for every outgoing commit and refuses `public-identity-refused`
before push. The hammer uses a local, identity-checked Git path for these
repositories because GitHub selects commit attribution for API writes. Public
squash messages retain only configured bot `Co-authored-by` trailers.
