import { publicGitIdentity } from '../src/public-git-identity.mjs';

try {
  process.stdout.write(JSON.stringify(publicGitIdentity(process.argv[2], process.env.WORKER_CLASS || 'hammer')));
} catch (error) {
  const refused = error.code === 'public-identity-refused';
  process.stderr.write(`${refused ? error.message : 'public-identity-unavailable: public hygiene configuration unavailable'}\n`);
  process.exitCode = refused ? 65 : 75;
}
