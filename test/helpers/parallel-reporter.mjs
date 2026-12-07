import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tap } from 'node:test/reporters';

const VALIDATION_ENVIRONMENT_FAILED = 'validation-environment-failed';

function nativeLoadFailure(message) {
  const abi = /NODE_MODULE_VERSION (\d{1,5})\. This version of Node\.js requires\s+NODE_MODULE_VERSION (\d{1,5})\./.exec(message);
  if (abi && abi[1] !== abi[2]) return `runtime ABI ${abi[2]} cannot load native addon ABI ${abi[1]}`;
}

function observeNativeFailures(names) {
  const startup = new Map();
  const nativeFiles = new Set();
  const aliases = new Map();
  for (const [path, name] of names) {
    try {
      const real = realpathSync(path);
      aliases.set(real, aliases.has(real) ? null : name);
    } catch { /* The regular suite result covers unreadable test files. */ }
  }
  const reasons = new Set();
  let nativeOnly = true, ranCase = false;
  return {
    observe({ type, data }) {
      if (!['test:stderr', 'test:pass', 'test:fail'].includes(type)) return;
      const file = names.get(data.entryFile ?? data.file) ?? aliases.get(data.file);
      if (type === 'test:stderr') {
        if (file) startup.set(file, ((startup.get(file) || '') + data.message).slice(-8192));
        return;
      }
      const error = data.details?.error;
      const fileExit = data.name === data.file;
      ranCase ||= !fileExit;
      if (type === 'test:pass') return;
      // Parent failures summarize their child failures, which are observed separately.
      if (error?.failureType === 'subtestsFailed' && nativeFiles.has(file)) return;
      const stderr = startup.get(file) || '';
      // A top-level import can terminate the file before Node emits any case events.
      const importFailed = fileExit && [1, 7].includes(error?.exitCode) && !error.signal
        && /^\s*code: '(?:ERR_DLOPEN_FAILED|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)'/m.test(stderr);
      const loaderError = error?.cause?.code === 'ERR_DLOPEN_FAILED';
      const reason = (loaderError || importFailed) && nativeLoadFailure(loaderError ? error.cause.message : stderr)
        || (importFailed && VALIDATION_ENVIRONMENT_FAILED);
      if (file && reason) {
        nativeFiles.add(file);
        if (reasons.size < 16 || reason === VALIDATION_ENVIRONMENT_FAILED) reasons.add(reason);
      } else {
        nativeOnly = false;
      }
    },
    result(results) {
      const complete = names.size === results.size && [...results.values()].every(row =>
        row.status === 0 || (row.status === 1 && nativeFiles.has(row.file)));
      return nativeOnly && complete && reasons.size && !(ranCase && reasons.has(VALIDATION_ENVIRONMENT_FAILED))
        ? [...reasons] : null;
    },
  };
}

export function trackNativeFiles(names) {
  const workers = new Map();
  return ({ type, data }) => {
    if (type !== 'test:enqueue' && type !== 'test:dequeue' && type !== 'test:complete') return;
    // Node 26 tags forwarded events with entryFile. Node 22 forwards them
    // untagged, so a case declared at 1:1 can duplicate the file event schema.
    if (data.entryFile !== undefined || data.nesting !== 0 || data.name !== data.file
      || data.line !== 1 || data.column !== 1) return;
    const file = names.get(data.file);
    if (!file) return;

    const worker = workers.get(file);
    if (worker?.finished) return;
    if (type === 'test:enqueue') {
      // The coordinator enqueues the file before its process can emit events.
      if (!worker) workers.set(file, { started: false, finished: false, matchingCases: 0 });
      else worker.matchingCases += 1;
      return;
    }
    if (!worker) return;
    if (type === 'test:dequeue') {
      if (worker.started) return;
      worker.started = true;
      return file;
    }
    if (!worker.started) return;
    if (worker.matchingCases > 0 && Object.getPrototypeOf(data) !== null) {
      // On Node 22 a process can exit with an unfinished matching case.
      // In that ambiguity, preserve native completion for the current runtime.
      worker.matchingCases -= 1;
      return;
    }
    worker.finished = true;
    return file;
  };
}

// Only the native coordinator loads a reporter. Test-file workers retain the
// normal node:test process isolation and the runner's existing preloads.
export default async function* parallelReporter(source) {
  const config = JSON.parse(readFileSync(process.env.AR_TEST_SHARD_CONFIG, 'utf8'));
  const names = new Map(Object.entries(config.paths).map(([name, file]) => [file, name]));
  const nativeFileName = trackNativeFiles(names);
  const results = new Map();
  const nativeReport = process.env.AR_TEST_NATIVE_ADDON_REPORT;
  delete process.env.AR_TEST_NATIVE_ADDON_REPORT;
  const nativeFailures = nativeReport && observeNativeFailures(names);
  const started = performance.now();
  async function* measured() {
    for await (const event of source) {
      const data = event.data;
      if (nativeFailures) nativeFailures.observe(event);
      const file = nativeFileName(event);
      if (event.type === 'test:summary') {
        const summarizedFile = names.get(data?.file);
        if (summarizedFile) results.set(summarizedFile, {
          ...results.get(summarizedFile), file: summarizedFile, counts: data.counts });
      } else if (event.type === 'test:complete' && file) {
        results.set(file, { ...results.get(file), file,
          status: data.details.passed ? 0 : 1, durationMs: data.details.duration_ms });
      }
      yield event;
    }
    writeFileSync(config.reportPath, JSON.stringify({ wallMs: performance.now() - started,
      files: [...results.values()] }));
    const failures = nativeFailures && nativeFailures.result(results);
    if (failures) {
      try { writeFileSync(nativeReport, JSON.stringify(failures), { flag: 'wx', mode: 0o600 }); }
      catch { /* Missing environment evidence leaves the suite result authoritative. */ }
    }
  }
  const output = tap(measured());
  if (!config.compactPasses) { yield* output; return; }
  // Passing TAP diagnostics repeat four lines per case. Keep every assertion,
  // test identity, failure detail and summary, but avoid making slow CI log
  // consumers throttle the native event stream and its worker scheduling.
  let passed = false;
  for await (const chunk of output) {
    const text = String(chunk);
    if (/^\s*ok \d+/m.test(text)) passed = true;
    else if (/^\s*not ok \d+/m.test(text)) passed = false;
    if (passed && /^\s*---\n/.test(text)) continue;
    yield chunk;
  }
}
