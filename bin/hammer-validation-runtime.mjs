import { resolveAgentOsPython } from '../src/agent-os-python.mjs';
import { resolveDeployRoot } from '../src/deploy-root.mjs';

const root = resolveDeployRoot();
if (root) {
  const { python, env } = resolveAgentOsPython({ root });
  console.log(python);
  console.log(env.PYTHONPATH);
}
