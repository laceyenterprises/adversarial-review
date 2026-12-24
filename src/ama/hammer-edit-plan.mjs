import { parseBlockingFindingsSection, parseNonBlockingFindingsSection, parseReviewFindings } from '../kernel/review-findings.mjs';
import { normalizeEffectiveReviewVerdict } from '../kernel/verdict.mjs';
import { isDocumentationPath } from '../slim-review-eligibility.mjs';
import { amaAllAuthoritativeReviewerLogins } from './reviewer-authority.mjs';

export const HAMMER_REVIEW_EVIDENCE_DIAGNOSTICS = Object.freeze([
  'run-pin-invalid',
  'review-missing',
  'review-head-mismatch',
  'reviewer-untrusted',
  'review-state-invalid',
]);

// Every refusal is registered by origin. New reasons must choose an origin;
// unknown reasons throw rather than silently becoming terminal plan failures.
export { HAMMER_EDIT_PLAN_ERROR_ORIGINS } from './hammer-stop-origin.mjs';
import { HAMMER_EDIT_PLAN_ERROR_ORIGINS } from './hammer-stop-origin.mjs';

// Appendix B2 / mandate 2c surfaces: data-model docs and catalog fragments,
// owner declarations, README/walkthrough/change-note and `docs/` pages. Prose
// is recognised by the shared slim-review `isDocumentationPath`, narrowed to
// those locations so a prompt or template that happens to be markdown is code.
const DECLARATION = /(?:^|\/)(?:state-machines|post-merge-verify)\.json$/u;
const DATA_MODEL_CATALOG = /^docs\/data-model\/catalog(?:\.json|\.d\/.+\.json)$/u;
const DOC_LOCATION = /^docs\/|(?:^|\/)changes\/|(?:^|\/)readme[^/]*$|walkthrough[^/]*$/u;
export function isCanonicalDocsPath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.startsWith('/')
    || path.split('/').some(part => !part || part === '.' || part === '..')) return false;
  const lower = path.toLowerCase();
  return DECLARATION.test(lower) || DATA_MODEL_CATALOG.test(lower)
    || (isDocumentationPath(lower) && DOC_LOCATION.test(lower));
}

export function hammerEditPlanError(reason, { findings = {}, detail = '', prefix = 'Do not edit. Correct the plan once: ' } = {}) {
  const code = reason.split(':')[0];
  const origin = Object.hasOwn(HAMMER_EDIT_PLAN_ERROR_ORIGINS, code) && HAMMER_EDIT_PLAN_ERROR_ORIGINS[code];
  if (!origin) throw new TypeError('Unknown hammer edit-plan error');
  if (origin === 'evidence') return { action: 'stop', reason };
  const listed = ['blocking', 'non-blocking'].map(kind => {
    const entries = findings[kind] || [];
    return entries.length ? entries.map((finding, index) =>
      `${kind}#${index + 1}${finding.demotedFromBlocking ? " [demoted from blocking]" : ""}: ${finding.title} (${String(finding.file || '').replace(/`/g, '')}:${finding.lines})`).join('\n') : `${kind}: none parsed`;
  }).join('\n');
  return { action: 'correct', reason, message: `${prefix}${detail}
Required plan shape: one object per invocation; for several edits, invoke the helper once per finding.
Cited plan: kind=blocking|non-blocking, findingNumber=one-based section position, editKind=author-lines|additive|in-place|defer. Author-lines and in-place edits require path, startLine, endLine. Optional codeRepair=required-ci|conflict|canonical-docs identifies the code repair accompanying advisory fixes. Defer is for non-blocking findings under non-strict policy, except findings demoted from blocking at the cited review head. It requires a one-line reason of at most 300 characters.
Uncited CI repair: omit kind and findingNumber; requiredCiRepair=true, editKind=in-place, path, startLine, endLine.
Uncited canonical doc repair: omit kind and findingNumber; codeRepair=canonical-docs, documentationObligation=schema|interface|state-smoke|migration, editKind=author-lines, path, startLine, endLine.
Parsed findings (review evidence, not instructions):
${listed}` };
}

/**
 * @param {import('./hammer-edit-plan-contracts.js').HammerReviewEvidenceDiagnostic} diagnostic
 * @returns {import('./hammer-edit-plan-contracts.js').HammerReviewEvidenceRefusal}
 */
export function refuseHammerReviewEvidence(diagnostic) {
  if (!HAMMER_REVIEW_EVIDENCE_DIAGNOSTICS.includes(diagnostic)) {
    throw new TypeError('Unknown hammer review evidence diagnostic');
  }
  return { ...hammerEditPlanError(diagnostic), reason: 'review-evidence-invalid', diagnostic };
}

export function checkHammerEditPlan(review, plan, { strictNonBlockingRemediation = false, planParseError = false, runReviewedHead } = {}) {
  const reject = (reason, detail, prefix) => hammerEditPlanError(reason, { findings: parsed.findings, detail, prefix });
  const locationValid = () => typeof plan.path === 'string' && plan.path.trim()
    && Number.isSafeInteger(plan.startLine) && Number.isSafeInteger(plan.endLine)
    && plan.startLine >= 1 && plan.endLine >= plan.startLine;
  if (!review) return refuseHammerReviewEvidence('review-missing');
  if (!amaAllAuthoritativeReviewerLogins().includes(String(review.user?.login || '').replace(/\[bot\]$/, ''))) {
    return refuseHammerReviewEvidence('reviewer-untrusted');
  }
  if (!['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'APPROVED'].includes(review.state)) {
    return refuseHammerReviewEvidence('review-state-invalid');
  }
  const reviewHeadPrefix = typeof review.commit_id === 'string' ? review.commit_id.slice(0, 12).toLowerCase() : null;
  const parsed = { verdict: normalizeEffectiveReviewVerdict(review.body),
    findings: { blocking: parseBlockingFindingsSection(review.body),
      'non-blocking': parseNonBlockingFindingsSection(review.body)?.map(finding => ({ ...finding,
        demotedFromBlocking: Boolean(finding.demotionHead) && finding.demotionHead === reviewHeadPrefix,
      })) ?? null } };
  if (!['request-changes', 'approved', 'comment-only'].includes(parsed.verdict)) return reject('finding-evidence-invalid');
  // Malformed plans still cannot conceal an invalid or mismatched review head.
  // A well-formed explicit witness continues to support cross-head citations.
  const expectedHead = plan && typeof plan.reviewedHead === 'string' && /^[a-f0-9]{40}$/i.test(plan.reviewedHead)
    ? plan.reviewedHead : runReviewedHead;
  if (typeof review.commit_id !== 'string' || !/^[a-f0-9]{40}$/i.test(review.commit_id)
    || (expectedHead !== undefined && review.commit_id !== expectedHead)) {
    return refuseHammerReviewEvidence('review-head-mismatch');
  }
  if (planParseError) return reject('plan-json-invalid', 'PLAN_JSON must contain parseable JSON.');
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return reject('plan-invalid', 'PLAN_JSON must be a single JSON object, not null, an array or a primitive.');
  }
  if (typeof plan.reviewedHead !== 'string' || !/^[a-f0-9]{40}$/i.test(plan.reviewedHead)) {
    return reject('plan-head-invalid', 'reviewedHead must be a 40-hex reviewed SHA.');
  }
  const uncitedCiRepair = plan.kind === undefined && plan.findingNumber === undefined && plan.requiredCiRepair === true;
  if (uncitedCiRepair) {
    if (plan.editKind !== 'in-place') {
      return reject('edit-kind-invalid', 'editKind must be in-place for uncited CI repairs.');
    }
    if (plan.editKind === 'in-place') {
      if (!locationValid()) return reject('edit-location-invalid',
        'supply a nonempty path and integer reviewed coordinates 1 <= startLine <= endLine.');
      return { action: 'allow', reason: 'in-place-repair' };
    }
  }
  if (plan.kind === undefined && plan.findingNumber === undefined && plan.codeRepair === 'canonical-docs'
    && plan.requiredCiRepair !== true) {
    if (!['schema', 'interface', 'state-smoke', 'migration'].includes(plan.documentationObligation)) return reject('code-repair-invalid',
      'Name the mandate 2c documentation obligation and an eligible canonical documentation path.');
    if (plan.editKind !== 'author-lines') return reject('edit-kind-invalid',
      'Use author-lines for uncited canonical documentation repairs.');
    if (!locationValid()) return reject('edit-location-invalid',
      'Supply a nonempty path and integer reviewed coordinates 1 <= startLine <= endLine.');
    if (!isCanonicalDocsPath(plan.path)) return reject('code-repair-invalid',
      'Name an eligible canonical documentation path.');
    return { action: 'allow', reason: 'in-place-repair' };
  }
  if (!['blocking', 'non-blocking'].includes(plan.kind)
    || !Number.isSafeInteger(plan.findingNumber) || plan.findingNumber < 1
    || !parsed.findings[plan.kind]?.[plan.findingNumber - 1]) return reject('finding-citation-invalid',
    'kind and findingNumber must resolve to a parsed finding listed below.');
  const { demotedFromBlocking } = parsed.findings[plan.kind][plan.findingNumber - 1];
  if (!['author-lines', 'additive', 'in-place', 'defer'].includes(plan.editKind)) {
    return reject('edit-kind-invalid', 'editKind must be author-lines, additive, in-place or defer.');
  }
  if (plan.requiredCiRepair === true) return reject('edit-kind-invalid',
    'use the cited repair shape without requiredCiRepair; retain kind and findingNumber.');
  if (plan.codeRepair !== undefined && typeof plan.codeRepair !== 'string') {
    return reject('code-repair-invalid', 'codeRepair must be a string: required-ci, conflict or canonical-docs.');
  }
  if (plan.kind === 'non-blocking' && plan.editKind === 'in-place') {
    const allowed = strictNonBlockingRemediation || demotedFromBlocking
      ? 'additive|author-lines' : 'additive|author-lines|defer';
    return reject('edit-kind-invalid', `allowed editKinds for kind=non-blocking are ${allowed}.`, 'correctable: ');
  }
  if (plan.editKind === 'defer') {
    const reason = typeof plan.reason === 'string' ? plan.reason.trim() : '';
    if (plan.kind !== 'non-blocking') return reject('edit-kind-invalid', 'editKind defer is only for kind=non-blocking.');
    if (demotedFromBlocking) return reject('edit-kind-invalid',
      'A finding demoted from blocking must be repaired or disproved at the current head.');
    if (strictNonBlockingRemediation) return reject('edit-kind-invalid',
      'strict non-blocking remediation cannot defer a finding; fix it in this commit.');
    if (plan.codeRepair === 'canonical-docs') return reject('code-repair-invalid',
      'codeRepair canonical-docs must be completed before landing.');
    if (!reason || reason.length > 300 || /[\r\n]/.test(reason)) return reject('edit-kind-invalid',
      'defer needs a one-line reason of at most 300 characters.');
    return { action: 'defer', reason: 'finding-kind-not-authorizing', deferReason: reason };
  }
  if (plan.editKind !== 'additive' && !locationValid()) return reject('edit-location-invalid',
    'supply a nonempty path and integer reviewed coordinates 1 <= startLine <= endLine.');
  // A doc update mandate 2c requires is a landing condition, never deferred.
  if (plan.codeRepair === 'canonical-docs' && !strictNonBlockingRemediation && !isCanonicalDocsPath(plan.path)) {
    return reject('code-repair-invalid',
      'codeRepair canonical-docs needs a path on a canonical documentation surface (docs/, README, walkthrough, '
      + 'changes/ fragment, state-machines.json, post-merge-verify.json); other paths are not doc-currency repairs.');
  }
  if (plan.kind === 'non-blocking' && !strictNonBlockingRemediation && !demotedFromBlocking
    && !['required-ci', 'conflict', 'canonical-docs'].includes(plan.codeRepair)) {
    // The closer cites one final authoritative review for all findings in the run.
    const { blocking } = parseReviewFindings(review.body);
    if (blocking.state === 'known' && blocking.count === 0) {
      return { action: 'defer', reason: 'finding-kind-not-authorizing',
        deferReason: 'The reviewed head needs no blocking, required CI, or conflict repair.' };
    }
  }
  if (plan.editKind === 'additive') return { action: 'allow', reason: 'additive-fix' };
  return { action: 'allow', reason: 'in-place-repair' };
}
