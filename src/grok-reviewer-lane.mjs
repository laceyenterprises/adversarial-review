import { loadConfigCached } from './config-loader.mjs';
import { grokLaneEnabled } from './config-grok.mjs';

// Fail closed for a lane only when CFG cannot be read.
export function grokCfgLaneEnabled(lane, { env = process.env, loaderImpl = loadConfigCached } = {}) {
  try {
    const cfg = loaderImpl({ env });
    return grokLaneEnabled({
      grok: {
        enabled: cfg.get('grok.enabled', false),
        [lane]: { enabled: cfg.get(`grok.${lane}.enabled`, false) },
      },
    }, lane);
  } catch {
    return false;
  }
}

export const grokReviewerLaneEnabled = options => grokCfgLaneEnabled('reviewer', options);

// The remediator lane (`remediator-grok`) is the only Grok lane that acts as
// the `grok-agent` GitHub identity.
export const grokRemediatorLaneEnabled = options => grokCfgLaneEnabled('remediator', options);
