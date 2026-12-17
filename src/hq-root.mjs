import { homedir } from 'node:os';
import { join } from 'node:path';

// Audit writers must use a configured state root, even across OS users.
export function resolveHammerAuditRoot(env = process.env) {
  const activeEnv = env ?? process.env;
  return activeEnv.HAM_HQ_ROOT || activeEnv.HQ_ROOT || activeEnv.AGENT_OS_HQ_ROOT || null;
}

// Resolve at call time so callers can supply their own environment.
export function resolveHqRoot(env = process.env) {
  const activeEnv = env ?? process.env;
  return activeEnv.HQ_ROOT || activeEnv.AGENT_OS_HQ_ROOT || join(homedir(), 'agent-os-hq');
}
