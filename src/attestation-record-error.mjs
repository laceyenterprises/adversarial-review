import { redactPathlikeText, redactSensitiveText } from './adapters/comms/github-pr-comments/redaction.mjs';
import { envKeys } from './env-keys.mjs';

export function attestationRecordErrorDetails(error, env = process.env) {
  const redact = value => {
    let text = String(value ?? '');
    for (const key of envKeys(env)) {
      if (!/token|secret|password|credential|private.?key|hmac|dsn/i.test(key)) continue;
      const secret = env[key];
      if (typeof secret === 'string' && secret.length >= 8) text = text.split(secret).join('[REDACTED]');
    }
    text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@/gi, '[REDACTED]@')
      .replace(/(["']?(?:[\w-]*(?:token|secret|password|hmac[_-]?key)|digest)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}]+)/gi, '$1[REDACTED]');
    return redactPathlikeText(redactSensitiveText(text)).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  };
  const tail = value => {
    const text = redact(value);
    return text.length > 2000 ? `…${text.slice(-1999)}` : text;
  };
  const exitCode = typeof error?.code === 'number' ? error.code : null;
  const code = redact(error?.code).slice(0, 80) || 'unknown';
  const signal = redact(error?.signal).slice(0, 80) || null;
  const stderrTail = tail(error?.stderr);
  const suffix = `; exitCode=${code}${signal ? ` signal=${signal}` : ''}${stderrTail ? `; stderr=${stderrTail}` : ''}`;
  const rawMessage = redact(error?.message || error);
  // The record boundary already redacts errors for callers that persist only
  // their message. Reformatting that error in the daemon must not duplicate it.
  const message = tail(rawMessage.endsWith(suffix) ? rawMessage.slice(0, -suffix.length) : rawMessage);
  return { exitCode, signal, stderrTail,
    error: `${message}${suffix}` };
}
