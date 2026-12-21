import { hammerScratchEnvironment as buildEnvironment,
  maybeDispatchAmaCloser as dispatch } from '../../src/ama/dispatch-closer.mjs';

// Put the closer's command temp root under the same fixture as its evidence.
export function hammerScratchEnvironment(scratchDir, env, scratchBase) {
  if (!scratchBase) throw new Error('fixture scratch base is required');
  return buildEnvironment(scratchDir, env, scratchBase, { skipSocketBudget: true });
}

export function maybeDispatchAmaCloser(args) {
  const scratchBase = args.scratchBase ?? args.dispatchContext?.rootDir;
  if (!scratchBase) throw new Error('fixture scratch base is required');
  return dispatch({ hammerScratchEnvironmentImpl: hammerScratchEnvironment, ...args, scratchBase });
}
