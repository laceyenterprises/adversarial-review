import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const VALIDATION_ENVIRONMENT_FAILED = 'validation-environment-failed';
export const nativeLoadFailure = failure => typeof failure === 'string'
  && /^runtime ABI \d{1,5} cannot load native addon ABI \d{1,5}$/.test(failure);
export function nativeAbiMismatch(message) {
  const abi = /NODE_MODULE_VERSION (\d{1,5})\. This version of Node\.js requires\s+NODE_MODULE_VERSION (\d{1,5})\./.exec(message);
  if (abi && abi[1] !== abi[2]) return `runtime ABI ${abi[2]} cannot load native addon ABI ${abi[1]}`;
}

export function declaredValidationDependencies(root) {
  const names = new Set();
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const entries = manifest?.[field];
      if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
        for (const name of Object.keys(entries)) names.add(name);
      }
    }
  } catch { /* A missing declaration cannot establish a dependency provisioning fault. */ }
  return names;
}

export function missingDependencyError(line, dependencies) {
  const esm = /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package '([^']+)' imported from /.exec(line);
  const cjs = /^Error: Cannot find module '([^']+)'$/.exec(line);
  const specifier = (esm || cjs)?.[1];
  const barePackage = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/;
  if (!barePackage.test(specifier ?? '')) return;
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  if (cjs && specifier !== name) return;
  if (dependencies.has(name)) return esm ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND';
}

export function startupLoaderFailure(stderr, dependencies) {
  // Use the terminal uncaught Node diagnostic, not a code printed earlier.
  const crash = /^(Error[^\r\n]*)(?:\r?\n(?!Error\b)[^\r\n]*)*?\r?\n[ \t]+code: '([A-Z_]+)'(?:,\r?\n[ \t]+requireStack: \[[\s\S]*?\])?\r?\n}(?:\r?\n){1,2}Node\.js v[\d.]+[ \t\r\n]*(?![\s\S])/m.exec(stderr);
  if (!crash) return;
  const [, header, code] = crash;
  if (code === 'ERR_DLOPEN_FAILED') return nativeAbiMismatch(crash[0]);
  if (missingDependencyError(header, dependencies) === code) return VALIDATION_ENVIRONMENT_FAILED;
}

export function zeroTestModuleLoadFailure(output, dependencies, beforeTap = false) {
  if (typeof output !== 'string') return false;
  if (beforeTap) return Boolean(startupLoaderFailure(output, dependencies));
  if (!/^# tests 0\r?$/m.test(output)) return false;
  const crashes = [...output.matchAll(/^(?:# ?)(?:Error[^\r\n]*)(?:\r?\n#(?: |$)[^\r\n]*)*?\r?\n# Node\.js v[\d.]+\r?$/gm)];
  const failed = Number(/^# fail (\d+)\r?$/m.exec(output)?.[1]);
  return failed > 0 && crashes.length === failed
    && crashes.every(([crash]) => startupLoaderFailure(crash.replace(/^# ?/gm, ''), dependencies));
}
