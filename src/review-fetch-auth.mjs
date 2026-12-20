import { githubTokenForTarget } from './github-owner-token.mjs';

export async function reviewFetchAuth({ repo, env = process.env, gitEnv = env, selectToken = githubTokenForTarget }) {
  const sourceToken = [env?.GH_TOKEN, env?.GITHUB_TOKEN].find(token => token?.startsWith('ghs_')) || env?.GH_TOKEN || env?.GITHUB_TOKEN;
  if (!sourceToken || !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo || '') || /\/\.{1,2}$/.test(repo)) return null;
  const token = await selectToken({ token: sourceToken, env, target: `repos/${repo}` }).catch(() => null);
  // The selector returns the source credential for the home owner and
  // rejects on cross-owner mint failure.
  if (!token?.startsWith('ghs_')) return null;

  const url = `https://github.com/${repo}.git`;
  // Git matches insteadOf rules against the explicit helper form, leaving
  // ordinary https://github.com/ rewrites in place for other commands.
  const remote = `https::${url}`;
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  const config = [
    ['credential.helper', ''],
    ['credential.interactive', 'false'],
    ['core.askPass', ''],
    ['http.extraHeader', ''],
    [`http.${url}.extraHeader`, ''],
    [`http.${url}.extraHeader`, `Authorization: Basic ${basic}`],
    [`http.${url}.followRedirects`, 'false'],
    [`http.${url}.sslVerify`, 'true'],
  ];
  const childEnv = { ...gitEnv, GIT_ALLOW_PROTOCOL: 'https', GIT_TERMINAL_PROMPT: '0' };
  for (const key of Object.keys(childEnv)) {
    if (/^GIT_(?:CONFIG_(?:COUNT$|PARAMETERS$|KEY_|VALUE_)|TRACE|CURL_VERBOSE$|SSL_NO_VERIFY$|ASKPASS$)/.test(key)) {
      delete childEnv[key];
    }
  }
  for (const [i, [key, value]] of config.entries()) {
    childEnv[`GIT_CONFIG_KEY_${i}`] = key;
    childEnv[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  childEnv.GIT_CONFIG_COUNT = String(config.length);
  return { remote, env: childEnv, redact: detail => String(detail).replaceAll(token, '[redacted]').replaceAll(basic, '[redacted]') };
}
