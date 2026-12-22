# External contribution routing receipts

The watcher creates `external_contribution_routes` in `data/reviews.db` on
first use of external contribution intake. Its primary key is GitHub
repository, PR number, head SHA and label event ID. Repository names are
case-insensitive. The empty event ID identifies an `external` observation.
An `advisory` receipt records a verified maintainer's label application on the
head. Both routes have `merge_eligible = 0`, enforced by the table constraint.
The watcher does not write a fleet review row from these receipts. A first
external receipt is written once the intake label is present or has been
added. An unsuccessful label write leaves the first intake eligible to retry.

One conditional insert reserves each advisory event before reviewer launch.
The insert allows two distinct events per head and deduplicates across
watchers and restarts. A reservation survives an interrupted or unsuccessful
review, so replay cannot spend model tokens twice for the same application.
The existing `comment_deliveries` store deduplicates the welcome with a
PR-wide delivery key and advisory comments with a head and event key. An
advisory failure notice also carries that head and event in its body so remote
receipt recovery distinguishes distinct failed requests.
