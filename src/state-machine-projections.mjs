// Development tooling for the projection CLI and tests. Runtime modules do not import this.
import { parse } from 'acorn';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
export const digest = value => createHash('sha256').update(value).digest('hex');
// Hash only state writers/guards/enums. Unrelated functions and comments may change.
export function stateProjection(source) {
  const clean = node => JSON.parse(JSON.stringify(node, (key, value) => ['start', 'end', 'raw'].includes(key) ? undefined : value));
  const property = node => node?.type === 'Identifier' ? node.name : node?.value;
  const field = node => node?.type === 'MemberExpression' && /^(state|status|owner|review_status)$/.test(property(node.property));
  const rows = [];
  function walk(node, guards = []) {
    if (!node || typeof node !== 'object') return;
    const sql = node.type === 'TemplateLiteral' && node.quasis.some(q => /review_status/.test(q.value.raw))
      || node.type === 'Literal' && typeof node.value === 'string' && /review_status/.test(node.value);
    const write = node.type === 'Property' && /^(state|status|owner|review_status)$/.test(property(node.key))
      || node.type === 'AssignmentExpression' && field(node.left)
      || node.type === 'CallExpression' && node.callee?.name === 'action'
      || node.type === 'VariableDeclarator' && /(?:STATE|STATES|STATUS|STATUSES|PENDING|DISPATCHED|TERMINAL|HANDED_TO_REVIEW)$/.test(node.id?.name || '')
      || node.type === 'CallExpression' && ['has', 'includes'].includes(property(node.callee?.property)) && /state|status/i.test(JSON.stringify(clean(node)))
      || node.type === 'BinaryExpression' && (field(node.left) || field(node.right));
    if (sql || write) rows.push({ node: clean(node), guards: guards.map(clean) });
    for (const [key, value] of Object.entries(node)) {
      if (key === 'start' || key === 'end') continue;
      const nested = ['IfStatement', 'ConditionalExpression', 'SwitchCase'].includes(node.type) && key !== 'test'
        ? [...guards, { branch: key, test: node.test }] : guards;
      if (Array.isArray(value)) for (const child of value) walk(child, nested);
      else if (value && typeof value === 'object') walk(value, nested);
    }
  }
  walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
  return JSON.stringify(rows);
}
export function checkSourceProjections(map, readSource) {
  const projections = map?.sourceProjectionSha256;
  assert.ok(projections && typeof projections === 'object' && !Array.isArray(projections)
    && Object.keys(projections).length > 0, 'state-machines.json requires reviewed source projections');
  const drifted = [];
  for (const [file, hash] of Object.entries(projections)) {
    if (digest(stateProjection(readSource(file))) !== hash) drifted.push(file);
  }
  assert.ok(drifted.length === 0,
    `source drift: ${drifted.join(', ')}. Document the reviewed state and transition evidence (including any unchanged edges) in the PR before refreshing the fingerprints in state-machines.json.`);
}
