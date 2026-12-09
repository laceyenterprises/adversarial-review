import { classifyTerminalTransition } from '../pr-terminal-reconcile.mjs';
import { readDaemonMergeLeaseWaiters, removeMergeLeaseWaiter } from './merge-lease.mjs';

function waiterIsObsolete(waiter, live) {
  if (!live || live.baseRefName !== waiter.base) return false;
  if (classifyTerminalTransition(live)) return live.prIdentityVerified === true && live.headRefOid === waiter.head;
  const currentHead = live.headRefOid;
  return live.state === 'OPEN' && live.openHeadVerified === true
    && typeof currentHead === 'string' && /^[a-f0-9]{40}$/i.test(currentHead)
    && currentHead.toLowerCase() !== waiter.head.toLowerCase();
}

// Lifecycle polling also sees reservations whose PR never reaches the
// posted-review candidate wrapper. Both proofs use the same queue mutation.
export async function reconcileDaemonWaiters({ rootDir, fetchLiveState, logger = console }) {
  const snapshots = readDaemonMergeLeaseWaiters({ rootDir });
  const liveByPr = new Map();
  let removed = 0;
  for (const waiter of snapshots) {
    try {
      const key = `${waiter.repo}#${waiter.pr}`;
      if (!liveByPr.has(key)) {
        liveByPr.set(key, await fetchLiveState(waiter.repo, waiter.pr));
      }
      if (!waiterIsObsolete(waiter, liveByPr.get(key))) continue;
      const result = removeMergeLeaseWaiter({
        rootDir, repo: waiter.repo, base: waiter.base, waiterId: waiter.waiterId,
        expectedWaiter: waiter,
      });
      if (result.removed) removed += 1;
    } catch (error) {
      // Preserve unreadable or contended requests and retry independently of
      // the lifecycle mirror, including after it has become terminal.
      logger.warn?.(`[watcher] daemon waiter unverified ${waiter.repo}#${waiter.pr}: ${error.message}`);
    }
  }
  return { checked: snapshots.length, removed };
}
