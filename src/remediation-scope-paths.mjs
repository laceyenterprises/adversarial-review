import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

export const safeScopePath = path => Boolean(path) && !/^(?:\.github|\.githooks|\.gitleaks\.toml)(?:\/|$)/iu.test(path)
  && !/[\r\n\0]/u.test(path) && path.split('/').every(part => !['', '.', '..'].includes(part));

const plausible = path => /^[\w.@+ -]+(?:\/[\w.@+ -]+)+$/u.test(path)
  || /^[\w.+-]+\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sh|bash|fish|ps1|sql|vue|svelte|css|scss|html|svg|md|mdx|rst|txt|jsonc?|ya?ml|toml|ini|xml|csv|lock)$/iu.test(path);

export const normalizeScopePath = path => path.trim().replace(/:\d+(?:[-–:]\d+)?$/u, '').replace(/^\.\//u, '');
export const plausibleScopePath = path => plausible(path) && safeScopePath(path);

// Preserve whole tokens so URLs, absolute paths and traversal cannot grant a
// repository-relative suffix. Explicit quoting also permits spaces.
export function scopePathTokens(text) {
  if (typeof text !== 'string') return [];
  return Array.from(text.matchAll(/(?:https?|file):\/\/[^\s<>"'`]+|`([^`\r\n]+)`|(?<!\w)"([^"\r\n]+)"|(?<!\w)'([^'\r\n]+)'|[^\s`"'(),;<>\[\]{}|]+/giu),
    ([token, ...quoted]) => (quoted.find(value => value !== undefined)
      ?? token.replace(/^(\*{1,2})([^*]+)\1$/u, '$2').replace(/[.!?:]+$/u, ''))
      .replace(/^--[\w-]+=/u, ''));
}

export function isScopeTestPath(path) {
  if (!safeScopePath(path)) return false;
  const parts = path.split('/');
  const name = parts.pop();
  return /(?:\.test\..+|^test_.+\.py|_test\.go)$/iu.test(name)
    || parts.some(part => /^(?:tests?|__tests__|fixtures?|__fixtures__|goldens?|snapshots?|__snapshots__|testdata)$/iu.test(part));
}

export function validationScopePaths(text, { root, cwd = '.' } = {}) {
  const paths = scopePathTokens(typeof text === 'string' ? stripVTControlCharacters(text) : text);
  return [...new Set(paths.flatMap(token => {
    let path = normalizeScopePath(token.split('::')[0]);
    if (root && path.startsWith('file:///')) {
      try { path = fileURLToPath(path); } catch { return []; }
    }
    if (path.startsWith('/')) return root ? [relative(root, path)] : [];
    if (!safeScopePath(path) || !/^[\w .@+/-]+$/u.test(path)) return [];
    return [!root || cwd === '.' ? path : relative(root, resolve(root, cwd, path))];
  }).filter(isScopeTestPath))];
}
