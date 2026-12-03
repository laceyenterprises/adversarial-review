# Scoped fenced repair retirement

Adversarial Review can now verify and retire an exact abandoned same-head
in-place or final-fix reservation after HQ commits both canonical enqueue
fences. Retirement preserves the original epoch and its spend history, and
refuses if custody or the live PR head changed before the committed reread.
