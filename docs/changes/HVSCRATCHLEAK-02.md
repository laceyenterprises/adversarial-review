# Closer validation scratch follow-up

- Resolve the reaper's temp parent before locking and scanning so aliases
  preserve closer custody links and live process references.
- Apply the socket path budget to explicit closer bases. Treat an absent or
  null base as the default. Only the closer test fixture bypasses the budget.
  It requires a fixture-owned base for cleanup.
- Verify that an unreadable process census retains the batch and still
  starts the hourly cooldown.
