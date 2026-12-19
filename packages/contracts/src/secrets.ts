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
  return redactSecretsCounted(text).text;
}

/** HI-21: `redactSecrets`, also saying how many secrets it replaced. */
export function redactSecretsCounted(text: string): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const [re] of SECRETS) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    out = out.replace(global, (match, key?: string) => {
      count += 1;
      return typeof key === 'string' && /[:=]/.test(key) ? `${key}[redacted]` : '[redacted]';
    });
  }
  return { text: out, count };
}

/** Text with every secret of a known form masked; unlike `redactSecrets` it leaves `key = value` alone, so code stays as it is. */
export function redactKnownSecrets(text: string): string {
  let out = text;
  for (const [re, what] of SECRETS) if (what !== 'a password or key') out = out.replace(new RegExp(re.source, `${re.flags}g`), '[redacted]');
  return out;
}

/** A value that only names where the secret is (`$TOKEN`, `${{ ... }}`, `%TOKEN%`, `<token>`) or is masked already. */
const REFERENCE = /^["']?(?:\$|%[A-Za-z_]|<|\[redacted\])/;
// The keyword may follow other letters with no separator (PGPASSWORD, CLIENTSECRET); `pass` only as a whole part
// (DB_PASS, --pass), so `bypass` or `compass` are not taken for one.
const SECRET_NAME =
  '(?:(?:[A-Za-z0-9]+[_-]){0,5}[A-Za-z0-9]{0,30}?(?:password|passwd|passphrase|pwd|secret|api[_-]?key|access[_-]?key|token|credentials?)|(?:[A-Za-z0-9]+[_-]){0,5}pass)(?:[_-][A-Za-z0-9]+){0,5}';
const VALUE = '("[^"]*"|\'[^\']*\'|[^\\s"\'&|;]+)';
const IN_COMMANDS: RegExp[] = [
  // TOKEN=value, $env:TOKEN = "value", password: value
  new RegExp(`(\\b${SECRET_NAME}\\s*[:=]\\s*)${VALUE}`, 'gi'),
  // --token value, --api-key=value
  new RegExp(`(--?${SECRET_NAME}(?:\\s+|=))(?!-)${VALUE}`, 'gi'),
  // Authorization: Bearer value
  /(\bauthorization\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?)([^\s"']+)/gi,
  /(\bbearer\s+)([^\s"']{8,})/gi,
  // https://user:value@host
  /(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,200}:)([^\s/@]+)(?=@)/gi,
  // -p<value> or -p <value>, only after programs where -p is the password (elsewhere it is a port, `mkdir -p`, `git log -p`).
  new RegExp(`(\\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump|sshpass|(?:docker|podman|nerdctl|helm\\s+registry)\\s+login|az\\s+login)\\b[^|;&\\n]{0,500}?\\s-p\\s*)(?!-)${VALUE}`, 'g'),
  // curl -u user:value, --user user:value
  /(\bcurl\b[^|;&\n]{0,500}?\s(?:-u\s*|--user[=\s]\s*)["']?[^\s:"']*:)([^\s"']+)/g,
];

/**
 * Rule 7: a command with its secrets masked, for everything ADE keeps (events, approvals, the audit log, history).
 * Wider than `redactSecrets`, because a command line has few other words that look like one.
 */
export function redactCommand(text: string): string {
  let out = redactKnownSecrets(text);
  for (const re of IN_COMMANDS) out = out.replace(re, (all, before: string, value: string) => (REFERENCE.test(value) ? all : `${before}[redacted]`));
  return out;
}

/** The same for an argument array, where a flag and its value are two arguments. */
export function redactArgs(args: readonly string[]): string[] {
  const flag = new RegExp(`^--?${SECRET_NAME}$`, 'i');
  return args.map((a, i) => (i > 0 && flag.test(args[i - 1]!) && !a.startsWith('-') && !REFERENCE.test(a) ? '[redacted]' : redactCommand(a)));
}

/** `redactCommand` on every text inside a value (the detail of an audit entry). */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactCommand(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  return value;
}
