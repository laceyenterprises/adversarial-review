import { githubTokenForTarget } from './github-owner-token.mjs';

export async function reviewFetchAuth({ repo, env, gitEnv = env, selectToken = githubTokenForTarget }) {
  const sourceToken = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!sourceToken || !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo || '') || /\/\.{1,2}$/.test(repo)) return null;
  const token = await selectToken({ token: sourceToken, env, target: `repos/${repo}` }).catch(() => null);
  // The selector can return the original API credential for the home owner.
  if (!token?.startsWith('ghs_')) return null;

  // Use the repository's HTTPS endpoint even when its local origin uses SSH.
  const remote = `https://github.com/${repo}.git`;
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  const config = [
    ['credential.helper', ''],
    ['credential.interactive', 'false'],
    ['http.extraHeader', ''],
    [`http.${remote}.extraHeader`, ''],
    [`http.${remote}.extraHeader`, `Authorization: Basic ${basic}`],
    [`http.${remote}.followRedirects`, 'false'],
    [`http.${remote}.sslVerify`, 'true'],
  ];
  const childEnv = { ...gitEnv, GIT_ALLOW_PROTOCOL: 'https', GIT_TERMINAL_PROMPT: '0' };
  for (const key of Object.keys(childEnv)) {
    if (/^GIT_(?:CONFIG_PARAMETERS$|TRACE|CURL_VERBOSE$|SSL_NO_VERIFY$)/.test(key)) delete childEnv[key];
  }
  const count = Number(childEnv.GIT_CONFIG_COUNT || 0);
  for (const [i, [key, value]] of config.entries()) {
    childEnv[`GIT_CONFIG_KEY_${count + i}`] = key;
    childEnv[`GIT_CONFIG_VALUE_${count + i}`] = value;
  }
  childEnv.GIT_CONFIG_COUNT = String(count + config.length);
  return { remote, env: childEnv, redact: detail => String(detail).replaceAll(token, '[redacted]').replaceAll(basic, '[redacted]') };
}
