import { describe, expect, it } from 'vitest';
import { redactArgs, redactCommand, redactDeep, redactKnownSecrets } from '../src/index.ts';

// Made-up values in the forms real ones have, put together here so that no scanner takes them for real.
const GITHUB = `ghp_${'a1B2'.repeat(9)}`;

describe('rule 7: secrets in commands are masked before they are kept', () => {
  it.each([
    [`git clone https://x:${GITHUB}@github.com/o/r`, 'git clone https://x:[redacted]@github.com/o/r'],
    ['curl -H "Authorization: Bearer abc.def-123" https://api.example', 'curl -H "Authorization: Bearer [redacted]" https://api.example'],
    ['deploy --token hunter22 --dry-run', 'deploy --token [redacted] --dry-run'],
    ['deploy --api-key=hunter22', 'deploy --api-key=[redacted]'],
    ['DB_PASSWORD=hunter22 npm start', 'DB_PASSWORD=[redacted] npm start'],
    ['$env:MY_SECRET = "two words"; npm start', '$env:MY_SECRET = [redacted]; npm start'],
    ['psql postgres://me:hunter22@db/app', 'psql postgres://me:[redacted]@db/app'],
  ])('%s', (command, kept) => {
    expect(redactCommand(command)).toBe(kept);
    expect(redactCommand(kept)).toBe(kept);
  });

  it.each(['npm test -- token.test.ts', 'deploy --token $DEPLOY_TOKEN', 'TOKEN=${TOKEN} npm start', 'deploy --token %TOKEN%', 'git commit -m "Rename the token parser"', 'rg "api key" src', 'git clone https://github.com/o/r', 'ssh://git@host:22/repo', 'cat src/password-field.tsx'])('leaves %s alone', (command) => {
    expect(redactCommand(command)).toBe(command);
  });

  it('masks a value that follows its flag in an argument array', () => {
    expect(redactArgs(['deploy', '--token', 'hunter22', '--verbose'])).toEqual(['deploy', '--token', '[redacted]', '--verbose']);
    expect(redactArgs(['deploy', '--token', '--verbose'])).toEqual(['deploy', '--token', '--verbose']);
  });

  it('reaches into the detail of an audit entry and keeps everything else', () => {
    expect(redactDeep({ title: 'deploy --token hunter22', n: 1, list: [null, true] })).toEqual({ title: 'deploy --token [redacted]', n: 1, list: [null, true] });
  });

  it('keeps code in tool output as it is', () => {
    expect(redactKnownSecrets('const password = readPassword();')).toBe('const password = readPassword();');
    expect(redactKnownSecrets(`the token is ${GITHUB}`)).toBe('the token is [redacted]');
  });
});
