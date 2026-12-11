// CONFLICTSUBMODULE-01: a synthetic superproject whose second commit moves the
// gitlink of a populated submodule. The gitlinks are recorded directly in the
// index, so no submodule repository or network is involved.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function movedGitlinkRepo(dir, { path = 'sub', populated = true } = {}) {
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'file.txt'), 'one\n');
  git('add', 'file.txt');
  git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},${path}`);
  git('commit', '-qm', 'Synthetic base');
  const old = git('rev-parse', 'HEAD');
  git('update-index', '--cacheinfo', `160000,${'2'.repeat(40)},${path}`);
  git('commit', '-qm', 'Synthetic gitlink move');
  if (populated) {
    mkdirSync(join(dir, path), { recursive: true });
    writeFileSync(join(dir, path, '.git'), 'gitdir: synthetic\n');
  }
  return { old, new: git('rev-parse', 'HEAD'), git };
}
