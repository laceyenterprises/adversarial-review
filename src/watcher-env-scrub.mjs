// The launcher's shell config exporter leaves one variable per resolved config
// leaf (about 1,900) in the environment it hands to this daemon. This process
// reads config from files and its own canonical names, never from that tree,
// yet every native environment lookup scans all of it and every config load
// enumerates it. Drop the tree once at start-up; spawned children then inherit
// a small environment, and each of them resolves config from files itself.
const EXPORTED_TREE_PREFIX = 'AGENT_OS_CFG_';

// Loader controls, not exported leaves: the module list is read by every
// loader, and the validation event log is a Python loader control.
const KEPT = new Set(['AGENT_OS_CFG_MODULES', 'AGENT_OS_CFG_VALIDATION_EVENT_LOG']);

export function dropExportedConfigTree(env = process.env) {
  // Read names without a per-key native lookup (see env-keys.mjs).
  const names = env === process.env ? Object.getOwnPropertyNames(env) : Object.keys(env);
  let dropped = 0;
  for (const name of names) {
    if (!name.startsWith(EXPORTED_TREE_PREFIX) || KEPT.has(name)) continue;
    delete env[name];
    dropped += 1;
  }
  return dropped;
}
