import { hammerScratchEnvironmentForTests as buildEnvironment,
  maybeDispatchAmaCloser as dispatch } from '../../src/ama/dispatch-closer.mjs';

// Put the closer's command temp root under the same fixture as its evidence.
export async function hammerScratchEnvironment(scratchDir, env, scratchBase) {
  if (!scratchBase) throw new Error('fixture scratch base is required');
  return buildEnvironment(scratchDir, env, scratchBase);
}

export async function maybeDispatchAmaCloser(args = {}) {
  const scratchBase = args.scratchBase ?? (args.dispatchContext?.rootDir || args.rootDir);
  return dispatch({ hammerScratchEnvironmentImpl: hammerScratchEnvironment, ...args, scratchBase });
}
