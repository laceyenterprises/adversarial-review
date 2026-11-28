import { publicGitIdentity } from '../src/public-git-identity.mjs';

try {
  process.stdout.write(JSON.stringify(publicGitIdentity(process.argv[2], process.env.WORKER_CLASS || 'hammer')));
} catch {
  process.stderr.write('public-identity-refused: configured hammer bot identity unavailable\n');
  process.exitCode = 1;
}
