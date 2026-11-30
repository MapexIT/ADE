import type { SensitiveWeight } from '@ade/contracts';
import { globToRegExp } from '../../fence.ts';
import { basename, findLine, type Detector, type RawFinding } from '../model.ts';
import { manifestSides } from './dependencies.ts';

/**
 * RV-18 Automation: files that make something run by itself: CI workflows and pipelines, container builds, Git hooks,
 * Git attributes and submodules, and npm scripts (install scripts are reported with the dependencies).
 */

interface Rule {
  globs: string[];
  weight: SensitiveWeight;
  why: string;
}

const RULES: Rule[] = [
  { globs: ['.github/workflows/**', '.github/actions/**'], weight: 'close', why: 'It runs in GitHub Actions, where it can read the repository’s secrets.' },
  {
    globs: ['.gitlab-ci.yml', '.circleci/**', 'azure-pipelines.yml', '.azure-pipelines/**', 'Jenkinsfile', '.travis.yml', 'bitbucket-pipelines.yml', '.buildkite/**', '.drone.yml'],
    weight: 'close',
    why: 'It runs in CI, where it can read the repository’s secrets.',
  },
  { globs: ['.husky/**', '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yml'], weight: 'close', why: 'It runs on your machine when you commit or push.' },
  { globs: ['.gitmodules'], weight: 'close', why: 'It changes the other repositories this one pulls in.' },
  { globs: ['**/Dockerfile', '**/Dockerfile.*', '**/*.Dockerfile', '**/docker-compose*.yml', '**/docker-compose*.yaml', '**/compose.yml', '**/compose.yaml'], weight: 'look', why: 'It changes how the container image is built or run.' },
  { globs: ['.gitattributes', '**/.gitattributes'], weight: 'look', why: 'It changes how Git treats files: line endings, filters and merge drivers.' },
];

const INSTALL_SCRIPTS = new Set(['preinstall', 'install', 'postinstall', 'prepare', 'prepublish']);

/** The automation rule a path falls under, or null. Case follows Git, which is case-sensitive here on every platform. */
export function automationRule(path: string): Rule | null {
  return RULES.find((r) => r.globs.some((g) => globToRegExp(g, false).test(path))) ?? null;
}

export const automationDetector: Detector = {
  category: 'automation',
  detect(ctx) {
    const out: RawFinding[] = [];
    for (const file of ctx.files) {
      const rule = automationRule(file.path);
      if (rule) {
        const verb = file.status === 'added' ? 'Adds' : file.status === 'deleted' ? 'Deletes' : 'Changes';
        out.push({
          category: 'automation',
          kind: 'automation-file',
          weight: file.status === 'deleted' ? 'look' : rule.weight,
          path: file.path,
          line: null,
          title: `${verb} ${file.path}`,
          detail: rule.why,
          subject: file.path,
          content: `${file.status}|${file.newSha}`,
          terms: [basename(file.path), file.path],
        });
      }
      if (basename(file.path) !== 'package.json') continue;
      const { old, now } = manifestSides(file);
      if (!now?.ok) continue;
      const before = old?.ok ? old.manifest.scripts : new Map<string, string>();
      const after = now.manifest.scripts;
      for (const [name, cmd] of after) {
        if (INSTALL_SCRIPTS.has(name) || before.get(name) === cmd) continue;
        out.push({
          category: 'automation',
          kind: 'npm-script',
          weight: 'look',
          path: file.path,
          line: findLine(file.newText, (l) => l.includes(`"${name}"`) && /:/.test(l)),
          title: `${before.has(name) ? 'Changes' : 'Adds'} the ${name} script in package.json`,
          detail: `It now runs: ${cmd.length > 160 ? `${cmd.slice(0, 159)}…` : cmd}`,
          subject: name,
          content: cmd,
          terms: [name],
        });
      }
      for (const name of before.keys()) {
        if (INSTALL_SCRIPTS.has(name) || after.has(name)) continue;
        out.push({
          category: 'automation',
          kind: 'npm-script',
          weight: 'look',
          path: file.path,
          line: null,
          title: `Removes the ${name} script from package.json`,
          detail: null,
          subject: name,
          content: 'removed',
          terms: [name],
        });
      }
    }
    return out;
  },
};
