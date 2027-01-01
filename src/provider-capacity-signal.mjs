const PROVIDER_CONTEXT_RE = /\b(?:provider|model|backend|upstream|server|service|anthropic|claude|openai|codex|gemini|api)\b/i;
const OVERLOAD_FORWARD_RE = /\b(?:provider|model|backend|upstream|server|service|anthropic|claude|openai|codex|gemini|api)\b[\s\S]{0,160}\boverloaded\b/i;
const OVERLOAD_REVERSE_RE = /\boverloaded\b[\s\S]{0,160}\b(?:provider|model|backend|upstream|server|service|anthropic|claude|openai|codex|gemini|api)\b/i;
const CAPACITY_RE = /\b(?:api|service|server|backend|provider|model)\s+(?:is\s+)?(?:at|over)\s+capacity\b/i;
const STACK_FRAME_RE = /^[ \t]+at[ \t]+.+(?::\d+:\d+\)?|\(index \d+\)|\(native\)|<anonymous>\)?)\s*$/;

export function hasProviderCapacitySignal(value, { httpStatuses = [529], allowBare529 = true } = {}) {
  const text = String(value || '');
  const statusPattern = new RegExp(`(?:\\b(?:HTTP|status|API error)\\s*[:=]?\\s*|"(?:status|code)"\\s*:\\s*"?)(?:${httpStatuses.join('|')})\\b`, 'i');
  return statusPattern.test(text)
    || (allowBare529 && httpStatuses.includes(529) && /\b529\b/.test(text))
    || /\boverloaded[_ -]?error\b/i.test(text)
    || OVERLOAD_FORWARD_RE.test(text)
    || OVERLOAD_REVERSE_RE.test(text)
    || CAPACITY_RE.test(text)
    || (/\btemporarily\s+overloaded\b/i.test(text) && PROVIDER_CONTEXT_RE.test(text))
    || /\bover\s+capacity\b/i.test(text);
}

function parseProviderEvent(line) {
  try {
    const event = JSON.parse(line);
    return typeof event?.type === 'string' && event.type ? event : null;
  } catch {
    return null;
  }
}

// Worker logs are JSONL for Codex and may be plain stderr for Claude/Gemini.
// Examine the tail only so an earlier recovered turn does not control a later exit.
export function readTerminalProviderDiagnostic(logText) {
  const lines = String(logText || '').slice(-64 * 1024).split(/\r?\n/).slice(-100);
  const records = lines.map(line => ({ line, event: parseProviderEvent(line) }));
  const jsonl = records.some(({ event }) => event !== null);
  for (const { line, event } of records.reverse()) {
    if (!line.trim() || STACK_FRAME_RE.test(line)) continue;
    if (event) {
      if (event.type === 'turn.failed' || event.type === 'error'
        || (event.type === 'result' && event.is_error === true)) {
        const text = [event.message, typeof event.error === 'string' ? event.error : event.error?.message,
          event.error?.code,
          event.error?.status == null ? null : `status ${event.error.status}`,
          event.status == null ? null : `status ${event.status}`,
          event.code == null ? null : `code ${event.code}`]
          .filter((value) => value !== undefined && value !== null).join(' ');
        return { text, structured: true };
      }
      return null;
    } else {
      if (jsonl) continue;
      return { text: line, structured: false };
    }
  }
  return null;
}

export function isProviderCapacityDiagnostic(diagnostic) {
  if (!diagnostic) return false;
  const { text, structured = false } = diagnostic;
  return hasProviderCapacitySignal(text, { httpStatuses: [429, 503, 529], allowBare529: false })
    || (structured && /\b(?:at capacity|overloaded)\b/i.test(text));
}

export function hasTerminalProviderCapacitySignal(logText) {
  return isProviderCapacityDiagnostic(readTerminalProviderDiagnostic(logText));
}
