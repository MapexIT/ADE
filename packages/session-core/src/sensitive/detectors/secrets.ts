import { maskedSecrets, redactSecrets } from '@ade/contracts';
import { basename, isLockfile, lineChanges, normalise, type Detector, type RawFinding } from '../model.ts';

/**
 * RV-18 Secrets: the shared secret patterns (`findSecrets` in contracts) over added lines only, plus new environment
 * and key files. A finding shows the secret masked (its first four characters) and its id is built from the redacted
 * line, so no secret value is ever stored, not even as a hash.
 */

const KEY_FILE = /(?:\.pem|\.key|\.p12|\.pfx|\.jks|\.keystore|\.ppk|^id_(?:rsa|dsa|ecdsa|ed25519))$/i;
const ENV_FILE = /^\.env(?:\..+)?$/i;
const ENV_TEMPLATE = /\.(?:example|sample|template|dist|defaults?)$/i;

export const secretsDetector: Detector = {
  category: 'secrets',
  detect(ctx) {
    const out: RawFinding[] = [];
    for (const file of ctx.files) {
      const name = basename(file.path);
      if (file.status === 'added' || (file.status === 'renamed' && file.oldPath && basename(file.oldPath) !== name)) {
        const env = ENV_FILE.test(name) && !ENV_TEMPLATE.test(name);
        if (env || KEY_FILE.test(name)) {
          out.push({
            category: 'secrets',
            kind: env ? 'env-file' : 'key-file',
            weight: 'close',
            path: file.path,
            line: null,
            title: env ? `Adds the environment file ${name}` : `Adds the key file ${name}`,
            detail: env ? 'Environment files often hold passwords and tokens. Check that it belongs in the repository.' : 'Key files usually hold private keys. Check that it belongs in the repository.',
            subject: name,
            content: file.newSha,
            terms: [name],
          });
        }
      }
      if (file.newText === null || isLockfile(file.path)) continue;
      for (const { line, text } of lineChanges(file).added) {
        for (const s of maskedSecrets(text)) {
          out.push({
            category: 'secrets',
            kind: 'secret',
            weight: 'close',
            path: file.path,
            line,
            title: `Adds ${s.what} (${s.masked}) in ${name}`,
            detail: 'Shown masked. ADE never stores the value.',
            subject: s.what,
            content: normalise(redactSecrets(text)),
            terms: [],
          });
        }
      }
    }
    return out;
  },
};
