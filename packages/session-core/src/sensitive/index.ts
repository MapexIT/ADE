import { SENSITIVE_LIMITS, type SensitiveCategory, type SensitiveFinding, type SensitiveSeen, type SessionEvent } from '@ade/contracts';
import { agentConfigDetector } from './detectors/agent-config.ts';
import { automationDetector } from './detectors/automation.ts';
import { dependenciesDetector } from './detectors/dependencies.ts';
import { filesDetector } from './detectors/files.ts';
import { guardsDetector } from './detectors/guards.ts';
import { secretsDetector } from './detectors/secrets.ts';
import { webDetector } from './detectors/web.ts';
import { lineChanges, shortHash, type Detector, type DetectorContext, type RawFinding } from './model.ts';
import { findMention, routeFor, type SensitiveFacts } from './provenance.ts';

/**
 * RV-18 Sensitive changes: runs one detector per category over a session's changed files, then adds who mentioned
 * each finding, how it came about and whether the user has seen it as it is now. Pure; the host's
 * `SensitiveService` reads Git and the event log and caches the result per worktree snapshot.
 */

export { lineChanges, lockfileEcosystem, shortHash, wordRe, type Detector, type DetectorContext, type RawFinding, type SensitiveFile } from './model.ts';
export { manifestEcosystem, parseManifest, pythonName, type Dependency, type Ecosystem, type Manifest } from './manifests.ts';
export { titleCommand, findMention, isInstallCommand, routeFor, sensitiveFacts, type SensitiveFacts } from './provenance.ts';
export { dependencyKey, manifestSides } from './detectors/dependencies.ts';
export { automationRule } from './detectors/automation.ts';
export { agentConfigReason } from './detectors/agent-config.ts';
export { linkLeavesRepo } from './detectors/files.ts';
export { candidateHosts, hostsIn, isPlaceholderHost } from './detectors/web.ts';

/** Every detector, in the order the section lists their categories. */
export const SENSITIVE_DETECTORS: readonly Detector[] = [
  dependenciesDetector,
  secretsDetector,
  automationDetector,
  agentConfigDetector,
  guardsDetector,
  filesDetector,
  webDetector,
];

export const CATEGORY_ORDER: readonly SensitiveCategory[] = SENSITIVE_DETECTORS.map((d) => d.category);

export type IdentifiedFinding = RawFinding & { id: string };

/** `<slot>.<content>`: the slot stays while the finding's lines change, the content part changes with them. */
export function findingId(raw: Pick<RawFinding, 'category' | 'kind' | 'path' | 'subject' | 'content'>, occurrence = 0): string {
  const slot = shortHash(`${raw.category}\n${raw.kind}\n${raw.path}\n${raw.subject}\n${occurrence}`);
  return `${slot}.${shortHash(raw.content)}`;
}

/** The slot part of an id. */
export const idSlot = (id: string) => id.slice(0, id.indexOf('.'));

/**
 * Runs the detectors of every category that is switched on, gives whole-file findings the first added line so they
 * open the diff where the change starts, and identifies each finding. Repeats of one finding in a file (the same
 * marker on two identical lines) get their own slot by order.
 */
export function detectSensitive(ctx: DetectorContext, off: ReadonlySet<SensitiveCategory> = new Set()): IdentifiedFinding[] {
  const byPath = new Map(ctx.files.map((f) => [f.path, f]));
  const raws = SENSITIVE_DETECTORS.filter((d) => !off.has(d.category)).flatMap((d) => d.detect(ctx));
  const seen = new Map<string, number>();
  const out: IdentifiedFinding[] = [];
  for (const raw of raws) {
    let line = raw.line;
    if (line === null && raw.oldLine === undefined) {
      const file = byPath.get(raw.path);
      if (file && file.newText !== null) line = lineChanges(file).added[0]?.line ?? null;
    }
    const base = `${raw.category}\n${raw.kind}\n${raw.path}\n${raw.subject}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({ ...raw, line, id: findingId(raw, n) });
  }
  return out;
}

/** Every id the user marked as seen in this session. */
export function seenIdsFrom(events: readonly SessionEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const e of events) if (e.type === 'sensitive.seen') for (const id of e.ids) ids.add(id);
  return ids;
}

/** Seen as it is now, seen before its lines changed, or not seen. */
export function seenState(id: string, seen: ReadonlySet<string>, seenSlots: ReadonlySet<string>): SensitiveSeen {
  if (seen.has(id)) return 'yes';
  return seenSlots.has(idSlot(id)) ? 'changed' : 'no';
}

export interface FinishInput {
  facts: SensitiveFacts;
  /** What Trace says about the finding's line: its turn and whether the agent or the user wrote it. */
  origin: (f: IdentifiedFinding) => { turnIndex: number | null; kind: string } | null;
  seen: ReadonlySet<string>;
  /** True for paths the workspace marked as expected. */
  expected: (path: string) => boolean;
}

const WEIGHT_ORDER = { close: 0, look: 1 } as const;

/** The findings as the Review section shows them: sorted by weight, then category, path and line. */
export function finishFindings(found: readonly IdentifiedFinding[], input: FinishInput): SensitiveFinding[] {
  const slots = new Set([...input.seen].map(idSlot));
  const out = found.map((f): SensitiveFinding => {
    const origin = input.origin(f);
    return {
      id: f.id,
      category: f.category,
      kind: f.kind,
      weight: f.weight,
      path: f.path,
      line: f.line,
      title: f.title,
      detail: f.detail,
      turnIndex: origin?.turnIndex ?? null,
      mention: findMention(f.terms, input.facts.prompts),
      route: routeFor(f, input.facts, origin),
      seen: seenState(f.id, input.seen, slots),
      expected: input.expected(f.path),
      lookup: f.lookup ?? null,
    };
  });
  out.sort(
    (a, b) =>
      WEIGHT_ORDER[a.weight] - WEIGHT_ORDER[b.weight] ||
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
      a.path.localeCompare(b.path) ||
      (a.line ?? 0) - (b.line ?? 0),
  );
  return out.slice(0, SENSITIVE_LIMITS.findings);
}

/** Findings that count: not seen as they are now and not on an expected path. */
export const countedFindings = (findings: readonly Pick<SensitiveFinding, 'seen' | 'expected'>[]) => findings.filter((f) => f.seen !== 'yes' && !f.expected).length;
