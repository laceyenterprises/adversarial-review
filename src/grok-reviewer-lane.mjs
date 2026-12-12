import { loadConfigCached } from './config-loader.mjs';
import { GROK_LANE_FLAGS, grokLaneEnabled } from './config-grok.mjs';

// Fail closed for a lane only when CFG cannot be read.
export function grokCfgLaneEnabled(lane, { env = process.env, loaderImpl = loadConfigCached } = {}) {
  const hasLaneFlag = GROK_LANE_FLAGS.includes(lane);
  if (!hasLaneFlag && lane !== 'builder') return grokLaneEnabled({}, lane);
  let grok;
  try {
    const cfg = loaderImpl({ env });
    grok = { enabled: cfg.get('grok.enabled', false) };
    if (hasLaneFlag) grok[lane] = { enabled: cfg.get(`grok.${lane}.enabled`, false) };
  } catch {
    return false;
  }
  return grokLaneEnabled({ grok }, lane);
}

export const grokReviewerLaneEnabled = options => grokCfgLaneEnabled('reviewer', options);

// The remediator lane (`remediator-grok`) is the only Grok lane that acts as
// the `grok-agent` GitHub identity.
export const grokRemediatorLaneEnabled = options => grokCfgLaneEnabled('remediator', options);
