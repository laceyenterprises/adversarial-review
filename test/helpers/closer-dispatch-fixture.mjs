import { tmpdir } from 'node:os';
import { maybeDispatchAmaCloser as dispatch } from '../../src/ama/dispatch-closer.mjs';

// Put the closer's command temp root under the same fixture as its evidence.
export function maybeDispatchAmaCloser(args) {
  return dispatch({ ...args, scratchBase: args.scratchBase ?? args.dispatchContext?.rootDir ?? tmpdir() });
}
