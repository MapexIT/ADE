import type { SensitiveFinding } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { askWhyPrompt, mentionText, routeText, seenText, sensitiveLandWarning, turnText, weightLabel, whereText } from '../src/renderer/src/lib/sensitive.ts';

const finding = (over: Partial<SensitiveFinding> = {}): SensitiveFinding => ({
  id: 'a.b',
  category: 'dependencies',
  kind: 'dependency-added',
  weight: 'close',
  path: 'package.json',
  line: 4,
  title: 'Adds dependency left-pad 1.3.0, new to this repository',
  detail: null,
  turnIndex: 2,
  mention: null,
  route: { kind: 'none' },
  seen: 'no',
  expected: false,
  lookup: 'left-pad',
  ...over,
});

describe('RV-18 sensitive changes wording', () => {
  it('says weight, turn, mention, place and seen state in words', () => {
    expect(weightLabel('close')).toBe('Look closely');
    expect(weightLabel('look')).toBe('Worth a look');
    expect(turnText(finding())).toBe('Turn 3');
    expect(turnText(finding({ turnIndex: null }))).toBe('Turn unknown');
    expect(mentionText(finding({ mention: { turnIndex: 1 } }))).toBe('You mentioned it in turn 2');
    expect(mentionText(finding())).toBe('Not mentioned in any prompt');
    expect(whereText(finding())).toBe('package.json:4');
    expect(whereText(finding({ line: null }))).toBe('package.json');
    expect(seenText(finding({ seen: 'changed' }))).toBe('Changed since seen');
    expect(seenText(finding())).toBeNull();
  });

  it('describes each route', () => {
    expect(routeText(finding({ route: { kind: 'approved', command: 'npm install left-pad', turnIndex: 2 } }))).toBe('You approved `npm install left-pad` in turn 3');
    expect(routeText(finding({ route: { kind: 'rule', command: 'pnpm add x', turnIndex: 0 } }))).toBe('Answered by a workspace rule: `pnpm add x` in turn 1');
    expect(routeText(finding({ route: { kind: 'profile' } }))).toBe('Answered by the permission profile');
    expect(routeText(finding({ route: { kind: 'user' } }))).toBe('You edited this file in ADE');
    expect(routeText(finding({ route: { kind: 'none', command: 'npm i x', turnIndex: 0 } }))).toBe('Ran `npm i x` in turn 1 without asking you');
    expect(routeText(finding())).toBe('No install command seen');
    expect(routeText(finding({ category: 'guards' }))).toBe('No approval was asked');
  });

  it('lists unseen findings of the selected files in the land confirmation', () => {
    const list = [
      finding(),
      finding({ id: 'c.d', path: 'AGENTS.md', title: 'Changes AGENTS.md' }),
      finding({ id: 'e.f', path: 'src/a.ts', title: 'Seen one', seen: 'yes' }),
      finding({ id: 'g.h', path: 'src/a.ts', title: 'Expected one', expected: true }),
    ];
    expect(sensitiveLandWarning(list, ['package.json', 'AGENTS.md', 'src/a.ts'])).toBe(
      '2 sensitive changes are not marked as seen: Adds dependency left-pad 1.3.0, new to this repository (package.json). Changes AGENTS.md (AGENTS.md).',
    );
    expect(sensitiveLandWarning(list, ['AGENTS.md'])).toBe('1 sensitive change is not marked as seen: Changes AGENTS.md (AGENTS.md).');
    expect(sensitiveLandWarning(list, ['src/a.ts'])).toBe('');
  });

  it('asks the agent why with the finding and its place', () => {
    expect(askWhyPrompt(finding())).toBe(
      'Why did you make this change in turn 3? Adds dependency left-pad 1.3.0, new to this repository (package.json:4). Explain why it is needed and whether there is a safer way. Do not change anything else yet.',
    );
  });
});
