# Re-review progress during CI

The watcher records its existing CI admission observation against the re-review
request and target head. The tracker allows up to 60 minutes from the request
for CI to settle or report its checks. An overdue CI hold reports its duration.
Once the watcher observes the hold end, the 30-minute reviewer progress clock
starts from that observation.
The overdue-admission pager defers to the tracker for these unanswered requests.
