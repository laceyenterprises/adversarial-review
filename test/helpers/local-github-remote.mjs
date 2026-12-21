import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;

// Exercise Git's normal SSH transport and porcelain against a disposable
// receiver while keeping a GitHub destination visible to custody admission.
export function localGitHubRemote(root, receiver) {
  const ssh = join(root, 'fixture-ssh');
  const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  const quotedReceiver = shellQuote(receiver);
  writeFileSync(ssh, `#!/bin/sh
[ "$1" = git@github.com ] || exit 78
case "$2" in
  "git-upload-pack 'fixture/repo.git'") exec ${shellQuote(join(gitExecPath, 'git-upload-pack'))} ${quotedReceiver} ;;
  "git-receive-pack 'fixture/repo.git'") exec ${shellQuote(join(gitExecPath, 'git-receive-pack'))} ${quotedReceiver} ;;
  *) exit 78 ;;
esac
`, { mode: 0o700 });
  return { ssh, url: 'git@github.com:fixture/repo.git' };
}

export function allowFixtureCustody(deploy) {
  const bin = join(deploy, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'hq'), `#!${process.execPath}
const [group, noun, action, target] = process.argv.slice(2);
const repository = /^--repo=([a-z0-9-]+\\/[a-z0-9_.-]+)$/.exec(target)?.[1];
if (group !== 'factory' || noun !== 'custody' || action !== 'check' || !repository) process.exit(78);
console.log(JSON.stringify({ repository, generation: '${'a'.repeat(64)}', allowed: true, reason: 'agent-os-custody' }));
`, { mode: 0o700 });
}
