import assert from 'node:assert/strict';

export function workflowFile(name, text = 'on: workflow_dispatch\njobs:\n  test:\n    name: unit-tests\n    runs-on: ubuntu-latest\n    steps: []\n') {
  return { name, type: 'blob', mode: 0o100644, object: { text, isTruncated: false } };
}

export function requiredWorkflowGitHub({ repo, head, baseSha, files = [workflowFile('unit.yml')] }) {
  const world = { head, baseSha, files, checks: [], labels: [], fork: false, posts: [], reads: [], fail: false, afterPreflight: null };
  const payload = repository => ({ stdout: JSON.stringify({ data: { repository } }) });
  world.execFileImpl = async (cmd, args) => {
    assert.equal(cmd, 'gh');
    if (args.includes('POST')) {
      const endpoint = args.find(arg => arg.endsWith('/dispatches'));
      assert.equal(endpoint, `repos/${repo}/actions/workflows/unit.yml/dispatches`);
      assert.equal(args.at(-1), 'ref=topic');
      world.posts.push(world.head);
      if (world.fail) throw new Error('synthetic connection reset');
      return { stdout: '' };
    }
    const expression = args.find(arg => arg.startsWith('expression=')).slice('expression='.length);
    world.reads.push(expression);
    if (expression.endsWith(':.github/workflows')) {
      return payload({ object: { __typename: 'Tree', entries: world.files } });
    }
    const data = payload({ pullRequest: { state: 'OPEN', isDraft: false, isCrossRepository: world.fork,
      headRefOid: world.head, headRefName: 'topic', baseRefName: 'main', baseRefOid: world.baseSha,
      mergeable: 'MERGEABLE', headRepository: { nameWithOwner: world.fork ? `fork/${repo.split('/')[1]}` : repo },
      labels: { nodes: world.labels, pageInfo: { hasNextPage: false } } },
    object: { oid: expression, statusCheckRollup: { contexts: { nodes: world.checks, pageInfo: { hasNextPage: false } } } } });
    world.afterPreflight?.();
    return data;
  };
  return world;
}
