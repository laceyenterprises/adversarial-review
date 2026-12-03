// Legacy compact titles remain readable in stored reviews and remediation proofs.
const PREFIX = '[live_pack_cross_edit] Cross-pack edit of live build pack `';

export function isLivePackCrossEditFindingTitle(title) {
  return typeof title === 'string' && title.startsWith(PREFIX) && title.endsWith('`')
    && title.length > PREFIX.length + 1 && !/[`\r\n]/.test(title.slice(PREFIX.length, -1));
}
