import assert from 'node:assert/strict';
import { checkSourceProjections, digest } from '../../src/state-machine-projections.mjs';

export { digest, stateProjection } from '../../src/state-machine-projections.mjs';

export function checkMap(map, readSource, graphHash) {
  assert.equal(map.version, 1);
  assert.equal(digest(JSON.stringify(map.objects)), graphHash, 'independently reviewed graph changed');
  assert.equal(new Set(map.objects.map(o => o.id)).size, 8);
  for (const object of map.objects) {
    assert.ok(object.owner && object.codeSources.length);
    const states = new Set(object.states.map(s => s.name));
    assert.equal(states.size, object.states.length);
    for (const state of object.states) {
      assert.equal(typeof state.terminal, 'boolean');
      if (!state.terminal) {
        assert.ok(state.exitOwner && state.overdueRecipient && state.maxDurationSeconds > 0);
        assert.ok(['present', 'missing'].includes(state.enforcement));
        if (state.enforcement === 'missing') assert.ok(state.deadEndEvidence);
      }
    }
    assert.equal(new Set(object.transitions.map(e => e.id)).size, object.transitions.length);
    for (const edge of object.transitions) {
      assert.ok((states.has(edge.from) || edge.from === '[*]') && (states.has(edge.to) || edge.to === '[*]'));
      assert.ok(edge.trigger && map.sourceProjectionSha256[edge.codeSource]);
      assert.ok(object.codeSources.includes(edge.codeSource), `missing code source: ${object.id}: ${edge.codeSource}`);
    }
  }
  checkSourceProjections(map, readSource);
  // An independent producer inventory: persisted SQL writes, not diagram data.
  const row = map.objects.find(o => o.id === 'review-row');
  const writes = [...readSource('src/review-state-statements.mjs').matchAll(/SET review_status = '([^'$]+)'/g)].map(m => m[1]);
  for (const state of writes) assert.ok(row.states.some(s => s.name === state), `unmapped SQL state ${state}`);
}
export function diagrams(map) {
  return map.objects.map(object => {
    const alias = new Map(object.states.map((s, i) => [s.name, `s${i}`])); alias.set('[*]', '[*]');
    return `\n### ${object.id}\n\n${object.description ? `${object.description}\n\n` : ""}\`\`\`mermaid\nstateDiagram-v2\n`
      + object.states.map(s => `    state "${s.name}" as ${alias.get(s.name)}`).join('\n') + '\n'
      + object.transitions.map(e => `    ${alias.get(e.from)} --> ${alias.get(e.to)}: ${e.id} ${e.trigger}`).join('\n') + '\n'
      + object.states.filter(s => s.terminal).map(s => `    ${alias.get(s.name)} --> [*]`).join('\n') + '\n```\n';
  }).join('');
}
