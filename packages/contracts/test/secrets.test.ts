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
    // Hunt 7: a keyword with no separator before it, and pass/pwd parts.
    ['PGPASSWORD=hunter22 psql -h db', 'PGPASSWORD=[redacted] psql -h db'],
    ['DB_PASS=hunter22 npm start', 'DB_PASS=[redacted] npm start'],
    ['MYSQL_PWD=hunter22 mysql', 'MYSQL_PWD=[redacted] mysql'],
    ['$env:CLIENTSECRET="hunter22"; az ad', '$env:CLIENTSECRET=[redacted]; az ad'],
    ['tool --pass hunter22', 'tool --pass [redacted]'],
    ['export AWS_SECRETACCESSKEY=abc123xyz', 'export AWS_SECRETACCESSKEY=[redacted]'],
    // -p after programs that take a password with it.
    ['mysql -u root -phunter22 app', 'mysql -u root -p[redacted] app'],
    ['mysql -h db -u root -p hunter22', 'mysql -h db -u root -p [redacted]'],
    ['sshpass -p hunter22 ssh me@box', 'sshpass -p [redacted] ssh me@box'],
    ['docker login -u me -p hunter22 registry.example', 'docker login -u me -p [redacted] registry.example'],
    ['az login --service-principal -u app -p hunter22 --tenant t', 'az login --service-principal -u app -p [redacted] --tenant t'],
    ['curl -u me:hunter22 https://api.example', 'curl -u me:[redacted] https://api.example'],
    ['curl --user "me:hunter22" https://api.example', 'curl --user "me:[redacted]" https://api.example'],
  ])('%s', (command, kept) => {
    expect(redactCommand(command)).toBe(kept);
    expect(redactCommand(kept)).toBe(kept);
  });

  it.each(['npm test -- token.test.ts', 'deploy --token $DEPLOY_TOKEN', 'TOKEN=${TOKEN} npm start', 'deploy --token %TOKEN%', 'git commit -m "Rename the token parser"', 'rg "api key" src', 'git clone https://github.com/o/r', 'ssh://git@host:22/repo', 'cat src/password-field.tsx', 'mkdir -p dir/sub', 'cp -p a b', 'git log -p -3', 'ssh -p 2222 me@box', 'mysql -P 3306 -h db', 'bypass=true make', 'compass=north', 'docker run -p 8080:80 app', 'curl -u me https://api.example', 'echo $PWD', 'git stash list --format=%gs'])('leaves %s alone', (command) => {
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
