/**
 * Patterns for secrets, shared by the terminal guard rails (SM-14) and the audit export (HI-07). Pure.
 * The last pattern keeps the key name and hides only the value.
 */
const SECRETS: [RegExp, string][] = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/, 'a private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{60,}\b/, 'a GitHub token'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, 'an API key'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}\b/, 'a Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\b((?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?)([^\s"']{8,})/i, 'a password or key'],
];

/** Kinds of secret found in a text. */
export function findSecrets(text: string): string[] {
  return [...new Set(SECRETS.filter(([re]) => re.test(text)).map(([, what]) => what))];
}

/**
 * RV-18: each secret in a text with a masked form (its first four characters, then an ellipsis), for showing where a
 * secret is without showing it. For `key = value` only the value is masked. The secret itself is never returned.
 */
export function maskedSecrets(text: string): { what: string; masked: string; index: number }[] {
  const out: { what: string; masked: string; index: number }[] = [];
  for (const [re, what] of SECRETS) {
    const m = re.exec(text);
    if (!m) continue;
    const key = typeof m[1] === 'string' && typeof m[2] === 'string' ? m[1] : '';
    const value = key ? m[2]! : m[0];
    out.push({ what, masked: maskSecret(value), index: m.index + key.length });
  }
  return out;
}

/** The first four characters of a secret followed by an ellipsis; shorter values are hidden entirely. */
export function maskSecret(value: string): string {
  return value.length > 8 ? `${value.slice(0, 4)}…` : '…';
}

/** The text with every secret replaced by `[redacted]`. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re] of SECRETS) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    out = out.replace(global, (match, key?: string) => (typeof key === 'string' && /[:=]/.test(key) ? `${key}[redacted]` : '[redacted]'));
  }
  return out;
}
