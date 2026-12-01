import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { writeFileAtomic } from '../atomic-write.mjs';
import { validationScopePaths } from '../remediation-scope-paths.mjs';

const evidencePath = (runDir, head) => join(runDir, `remediation-scope-validation-${head}.json`);
const disclosurePath = (runDir, head) => join(runDir, `remediation-scope-published-${head}.json`);
const isHead = head => /^[a-f0-9]{40}$/u.test(head ?? '');

function readRegularText(path, maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (stat.isFile() && stat.size <= maxBytes) return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function readLocalScopeEvidence(runDir, head) {
  if (!runDir || !isHead(head)) return [];
  try {
    const receipt = JSON.parse(readRegularText(evidencePath(runDir, head), 4 * 1024 * 1024));
    if (receipt.head === head && Array.isArray(receipt.admissions)) return receipt.admissions.filter(item =>
      item?.source === 'local' && typeof item.path === 'string' && typeof item.check === 'string'
      && ['command', 'output'].includes(item.via));
  } catch { /* Unavailable evidence grants no scope. */ }
  return [];
}

export function recordLocalScopeEvidence({ runDir, head, root, receiptPath, failedChecks }) {
  const admissions = new Map();
  for (const row of failedChecks) {
    const remember = (text, via) => {
      for (const path of validationScopePaths(text, { root, cwd: row.cwd || '.' })) {
        if (!admissions.has(path)) admissions.set(path, { path, source: 'local', check: row.name, via });
      }
    };
    for (const path of row.scopeCommandPaths ?? []) remember(JSON.stringify(path), 'command');
    remember(row.output, 'output');
    for (const diagnostic of row.diagnostics ?? []) {
      const log = diagnostic.path;
      if (typeof log !== 'string' || diagnostic.unavailable || resolve(dirname(log)) !== resolve(dirname(receiptPath))
        || !basename(log).startsWith(`${basename(receiptPath)}.check-`)) continue;
      try { remember(readRegularText(log, 4 * 1024 * 1024), 'output'); }
      catch { /* The command can still supply independent evidence. */ }
    }
  }
  if (!admissions.size) return;
  for (const entry of readLocalScopeEvidence(runDir, head)) {
    if (!admissions.has(entry.path)) admissions.set(entry.path, entry);
  }
  writeFileAtomic(evidencePath(runDir, head), JSON.stringify({ head, admissions: [...admissions.values()] }), { mode: 0o600 });
}

export function recordHammerScopeDisclosure(runDir, head, admissions) {
  if (!runDir || !isHead(head) || !admissions?.length) return;
  try {
    writeFileAtomic(disclosurePath(runDir, head), JSON.stringify({ head, admissions }), { mode: 0o600 });
  } catch { /* The publication response still carries the admissions. */ }
}

export function readHammerScopeDisclosure(runDir, head) {
  if (!runDir || !isHead(head)) return [];
  try {
    const receipt = JSON.parse(readRegularText(disclosurePath(runDir, head), 4 * 1024 * 1024));
    if (receipt.head === head && Array.isArray(receipt.admissions)) return receipt.admissions;
  } catch { /* Legacy runs and candidates with no widened scope have no receipt. */ }
  return [];
}
