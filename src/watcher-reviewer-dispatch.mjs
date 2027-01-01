import { withAdmissionReadCache } from './watcher-admission-read-cache.mjs';
import { reviewerCredentialKey } from './claude-account-routing.mjs';
import { prepareQueueDepthSpillover, reviewWaitPressure } from './review-queue-depth.mjs';
import { compareReviewerDispatchCandidates, reviewerDispatchCandidateUsesGemini, reviewerSafetyPassKind, runBoundedReviewerDispatchQueue, sortReviewerDispatchCandidates } from './watcher-reviewer-pool.mjs';

function waitDecisionPressure(candidate) {
  const passKind = candidate.depthPassKind || reviewerSafetyPassKind(candidate);
  return { passKind, ...reviewWaitPressure({ ...candidate, depthPassKind: passKind }) };
}

function logReviewWaitDecision(logger, candidate, {
  admission, decision, reason = decision, pressure = waitDecisionPressure(candidate),
}) {
  const account = candidate.spawnClaudeAccountSelection || candidate.claudeAccountSelection;
  const claudeAccount = reviewerCredentialKey('claude', account?.provider) !== 'claude'
    ? 'corporate' : candidate.reviewerModel === 'claude' ? 'primary' : 'none';
  logger.log?.(`[watcher] review-wait-decision repo=${candidate.repoPath} pr=${candidate.prNumber} `
    + `admission=${JSON.stringify(admission)} pass_kind=${pressure.passKind} `
    + `wait_seconds=${pressure.waitSeconds} decision=${decision} reviewer=${candidate.reviewerModel} `
    + `reason=${reason} claude_account=${claudeAccount}`);
}

// Both poll and settlement admissions call this drain under the same mutex.
// Keep capacity, ordering and reservation settlement in one implementation.
export function createReviewerDispatchDrain({
  reviewerPoolConfig, reviewerDispatchCandidates, firstPassSpilloverController,
  detachedReviewerDispatchTracker, readWatcherDrainState,
  resolveGeminiCredentialConcurrencyForDispatchCandidates,
  singleWaveSettleGraceMs, splitPostReviewSettlement,
  logger = console,
  prepareSpillover = prepareQueueDepthSpillover,
  runQueue = runBoundedReviewerDispatchQueue,
  capacityFreedRetryDelay = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const preparing = new Set();
  const prepared = new WeakSet();
  let failedPreparations = new WeakSet();
  const awaitsPreparation = candidate => candidate.prepareForDispatch && !prepared.has(candidate);

  // Warm durable candidates independently of the launch wave. A pending
  // GitHub read never claims a reviewer seat or holds the admission mutex.
  function startPreparations(candidates, reason) {
    for (const candidate of sortReviewerDispatchCandidates(candidates)) {
      if (preparing.size >= reviewerPoolConfig.maxConcurrent) break;
      if (preparing.has(candidate)) continue;
      preparing.add(candidate);
      // Each preflight owns its read cache, including work started by a handoff.
      void withAdmissionReadCache(() => Promise.resolve().then(() => candidate.prepareForDispatch()))
        .then(result => {
          const index = reviewerDispatchCandidates.indexOf(candidate);
          if (index < 0) {
            candidate.discardPreparation?.();
            return;
          }
          if (result.refusal) {
            candidate.settlePreflightRefusal?.();
            reviewerDispatchCandidates.splice(index, 1);
            logReviewWaitDecision(logger, candidate, { admission: reason, decision: result.refusal });
          } else {
            candidate.promotePreparation?.();
            prepared.add(candidate);
          }
          return true;
        })
        .catch(error => {
          failedPreparations.add(candidate);
          candidate.discardPreparation?.();
          logger.warn?.(`[watcher] reviewer refill preflight failed for ${candidate.repoPath}#${candidate.prNumber}: ${error?.message || error}`);
        })
        .finally(() => {
          preparing.delete(candidate);
        })
        .then(async shouldWake => {
          if (shouldWake && candidate.onAdmissionReady) {
            try {
              await candidate.onAdmissionReady();
              return;
            } catch (error) {
              logger.error?.(`[watcher] reviewer refill preflight handoff failed: ${error?.message || error}`);
            }
          }
          if (!reviewerPoolConfig.enabled || reviewerDispatchCandidates.length === 0 || readWatcherDrainState().active) return;
          // Fill the released slot without retrying failed snapshots until a drain.
          startPreparations(reviewerDispatchCandidates.filter(queued => awaitsPreparation(queued)
            && !failedPreparations.has(queued) && !queued.admissionBlocked?.()), reason);
        })
        .catch(error => {
          logger.error?.(`[watcher] reviewer refill preflight handoff failed: ${error?.message || error}`);
        });
    }
  }

  const drainOnce = async (reason, waitNotices, queueRefusalNotice) => {
    if (!reviewerPoolConfig.enabled || reviewerDispatchCandidates.length === 0) {
      return { dispatched: 0, maxObservedConcurrency: 0 };
    }
    if (readWatcherDrainState().active) {
      for (const candidate of reviewerDispatchCandidates) waitNotices.set(candidate, 'watcher-drain-active');
      return { dispatched: 0, maxObservedConcurrency: 0 };
    }
    // Keep waiting candidates visible to discovery's in-place FIFO refresh
    // while capacity probes, spillover and the launch wave await. Only a
    // started snapshot leaves the queue; a refreshed snapshot stays eligible.
    const candidates = [...reviewerDispatchCandidates];
    failedPreparations = new WeakSet();
    const startedCandidates = new Set();
    const admissionResults = new Map();
    const waiting = new Set();
    // REVIEWSPILLSTALL-01: the pool's own reason for every unstarted
    // candidate. "Not started" is never reported as a pool-capacity signal.
    const deferredReasons = new Map();
    let drainCompleted = false;
    const notStartedReason = candidate => (candidate.admissionBlocked?.()
      ? candidate.admissionBlockReason?.() || 'admission-blocked'
      : deferredReasons.get(candidate) || 'not-started');
    const startedAt = process.hrtime.bigint();
    logger.log(
      `[watcher] Draining ${candidates.length} reviewer dispatch candidate(s) before ${reason}`
    );
    try {
      const eligible = candidates.filter(candidate => !candidate.admissionBlocked?.());
      const awaitingPreparation = eligible.filter(awaitsPreparation);
      startPreparations(awaitingPreparation, reason);
      for (const candidate of awaitingPreparation) {
        waiting.add(candidate);
        deferredReasons.set(candidate, 'reviewer-refill-preflight-pending');
      }
      const ready = eligible.filter(candidate => !waiting.has(candidate));
      // Unknown broker capacity uses the pool's conservative single-Gemini cap.
      const geminiCredentialConcurrency =
        await resolveGeminiCredentialConcurrencyForDispatchCandidates(ready);
      const orderedCandidates = await prepareSpillover(ready, { controller: firstPassSpilloverController, compareCandidates: compareReviewerDispatchCandidates, logger });
      let geminiReservationCounts;
      const activeReviewerCounts = detachedReviewerDispatchTracker.activeCounts({
        onGeminiCounts: counts => { geminiReservationCounts = counts; },
      });
      const drainResult = await runQueue(orderedCandidates, {
        maxConcurrent: reviewerPoolConfig.maxConcurrent,
        geminiCredentialConcurrency,
        activeReviewerCounts,
        geminiReservationCounts,
        usePersistentReviewerLaneState: true,
        singleWave: true,
        singleWaveSettleGraceMs,
        splitPostReviewSettlement,
        onCandidateStarted: (started) => {
          startedCandidates.add(started.candidate);
          waitNotices.delete(started.candidate);
          const settleAdmission = (result) => {
            admissionResults.set(started.candidate, result);
            if (result?.dispatched === false) started.candidate.refundDepthSpill?.(result.reason || 'admission-refused');
          };
          started.promise?.then(result => {
            settleAdmission(result);
            if (result?.dispatched === false && result.reason) queueRefusalNotice(started.candidate, result.reason);
          },
            () => settleAdmission({ dispatched: false, reason: 'admission-error' }));
          const index = reviewerDispatchCandidates.indexOf(started.candidate);
          if (index >= 0) reviewerDispatchCandidates.splice(index, 1);
          detachedReviewerDispatchTracker.track(started);
        },
        logger,
      }) ?? {};
      (drainResult.deferredCandidates || []).forEach((candidate, index) => {
        deferredReasons.set(candidate, drainResult.deferredReasons?.[index]?.reason || 'not-started');
      });
      drainCompleted = true;
      // Prepare the next bounded wave while the current reviewers use their
      // seats. This continuation owns no reviewer capacity and is observed.
      void Promise.allSettled(reviewerDispatchCandidates.filter(candidate => !candidate.admissionBlocked?.()
        && (!candidate.prepareForDispatch || prepared.has(candidate))).slice(0, reviewerPoolConfig.maxConcurrent)
        .map(candidate => candidate.prepareAdmission?.()));
      if (waiting.size) logger.log(`[watcher] reviewer refill preflight pending: waiting=${waiting.size} preparing=${preparing.size}`);
      if (drainResult.deferred > 0) {
        logger.log(
          `[watcher] reviewer dispatch drain yielded after one launch wave: ` +
          `dispatched=${drainResult.dispatched} deferred=${drainResult.deferred} ` +
          `max_observed_concurrency=${drainResult.maxObservedConcurrency}` +
          (drainResult.deferredReasonSummary ? ` deferred_reasons=${drainResult.deferredReasonSummary}` : '')
        );
      }
      return { ...drainResult, admissions: [...startedCandidates].map(candidate => candidate.admissionOutcome) };
    } finally {
      // Also settle reservations when the drain throws before returning its
      // deferred list. Started candidates own their spawn/refusal settlement.
      for (const candidate of candidates) {
        const retired = waiting.has(candidate) && !reviewerDispatchCandidates.includes(candidate);
        const pressure = waitDecisionPressure(candidate);
        const refused = admissionResults.get(candidate)?.dispatched === false;
        // A pending re-review refused before admission must name its filter on
        // every pass, not only once wait pressure engages.
        if (!retired && (pressure.engaged || (refused && candidate.current?.rereview_requested_at))) {
          const started = startedCandidates.has(candidate);
          const result = admissionResults.get(candidate);
          const spilled = started && result?.dispatched !== false && candidate.reviewerModel !== 'gemini';
          const decision = result?.dispatched === false ? result.reason || 'admission-refused'
            : spilled ? 'spilled' : candidate.admissionBlocked?.() ? candidate.admissionBlockReason?.() || 'admission-blocked'
            : candidate.pipelineGeminiSeats > 0 ? 'pipeline-requires-gemini'
            : started ? 'gemini-admitted' : candidate.spillDecisionReason || notStartedReason(candidate);
          logReviewWaitDecision(logger, candidate, {
            admission: reason, decision, reason: candidate.spillDecisionReason || decision, pressure,
          });
        }
        if (!startedCandidates.has(candidate)) {
          if (!retired) candidate.retainWakeForCapacity?.();
          // A spill the pool deferred keeps its alternate class and its
          // reservation, and retries there on the next drain; it never falls
          // back to a saturated Gemini lane. A thrown drain or a candidate no
          // longer queued still refunds, so no reservation outlives its queue.
          const notStarted = notStartedReason(candidate);
          if (!retired && drainCompleted) waitNotices.set(candidate, notStarted);
          if (!(drainCompleted && reviewerDispatchCandidates.includes(candidate)
            && candidate.retainDepthSpill?.(notStarted) === true)) {
            candidate.refundDepthSpill?.(drainCompleted ? notStarted : 'admission-error');
          }
        }
      }
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      if (elapsedMs >= 30_000) {
        logger.warn(
          `[watcher] reviewer dispatch drain exceeded SLA: ` +
          `elapsed_ms=${Math.round(elapsedMs)} candidates=${candidates.length} reason="${reason}"`
        );
      }
    }
  };

  const shouldRetry = (result) => {
    if (result.dispatched !== 0 || result.maxObservedConcurrency !== 0 || !(result.deferred > 0)) return false;
    if (result.deferredReasons?.length !== result.deferred) return false;
    const fittingDeferrals = result.deferredReasons.filter(row => row.reason !== 'gemini-panel-demand-exceeds-capacity');
    if (!fittingDeferrals.length || !fittingDeferrals.every(row => row.reason === 'gemini-credential-concurrency-saturated')) return false;
    // Missing liveness evidence is not proof of a freed credential. Include
    // inherited processes and pipeline reservations, even non-Gemini stages.
    if (typeof detachedReviewerDispatchTracker?.liveSpawnEntries !== 'function') return false;
    return !detachedReviewerDispatchTracker.liveSpawnEntries().some(reviewerDispatchCandidateUsesGemini);
  };

  return async (reason) => {
    const waitNotices = new Map();
    let draining = true;
    const queueRefusalNotice = (candidate, waitReason) => {
      if (draining) {
        waitNotices.set(candidate, waitReason);
        return;
      }
      // A detached admission can settle after the launch wave has returned.
      void Promise.resolve().then(() => candidate.observeExplicitWait?.(waitReason)).catch(error => {
        logger.warn?.(`[watcher] late review wait observation failed: ${error.message}`);
      });
    };
    const drainWave = () => withAdmissionReadCache(() => drainOnce(reason, waitNotices, queueRefusalNotice));
    let result;
    try {
      result = await drainWave();
      // A release from another watcher/runtime may become visible just after the
      // ordered handoff. Re-probe briefly under the admission mutex.
      for (let attempt = 1; reason === 'capacity-freed' && attempt <= 3 && shouldRetry(result); attempt++) {
        await capacityFreedRetryDelay(2000);
        logger.log(`[watcher] capacity-freed drain retried: attempt=${attempt}`);
        result = await drainWave();
      }
    } finally {
      draining = false;
    }
    for (const [candidate, waitReason] of waitNotices) await candidate.observeExplicitWait?.(waitReason);
    return result;
  };
}
