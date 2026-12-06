import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../atomic-write.mjs';

const disclosurePath = (runDir, head) => join(runDir, `remediation-scope-published-${head}.json`);
const isHead = head => /^[a-f0-9]{40}$/u.test(head ?? '');

function readRegularText(path, maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (stat.isFile() && stat.size <= maxBytes) return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
export function recordHammerScopeDisclosure(runDir, head, admissions = [], { excludedProtectedPaths, reducedFrom } = {}) {
  if (!runDir || !isHead(head) || !(admissions.length || excludedProtectedPaths?.length)) return;
  try {
    writeFileAtomic(disclosurePath(runDir, head), JSON.stringify({ head, admissions, excludedProtectedPaths, reducedFrom }), { mode: 0o600 });
  } catch { /* The publication response still carries the admissions. */ }
}

export function readHammerPublicationDisclosure(runDir, head) {
  if (!runDir || !isHead(head)) return {};
  try {
    const receipt = JSON.parse(readRegularText(disclosurePath(runDir, head), 4 * 1024 * 1024));
    if (receipt.head === head) return receipt;
  } catch { /* Legacy runs and candidates with no widened scope have no receipt. */ }
  return {};
}
