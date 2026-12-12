/**
 * HI-17: POSIX shell quoting for the remote side. ADE never builds shell strings on the local side (rule 10), but
 * `ssh` hands its command to the remote user's shell as one string, so every argument that crosses is quoted here.
 *
 * Single quotes keep every byte literal in POSIX `sh` (no `$`, backtick, backslash or newline expansion); a single
 * quote inside is written as `'\''` (close, escaped quote, reopen). NUL cannot be passed in an argument at all.
 */
export function shQuote(arg: string): string {
  if (arg.includes('\0')) throw new Error('An argument for the remote machine cannot contain a NUL character.');
  // Plain words need no quotes (a leading dash is an option to the program, not to the shell).
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Quotes and joins an argument array into one POSIX command line. */
export function shJoin(argv: readonly string[]): string {
  return argv.map(shQuote).join(' ');
}
