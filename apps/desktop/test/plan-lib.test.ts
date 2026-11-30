import { PlanFile } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { pageForShiftKey, pageShortcut } from '../src/renderer/src/lib/pages.ts';
import { addTask, byWave, draftIssues, linesOf, moveCard, nextTaskId, overlapText, planFileName, planHeadline, removeTask, runFirst, updateTask } from '../src/renderer/src/lib/plan.ts';

const plan = PlanFile.parse({
  version: 1,
  title: 'Checkout',
  tasks: [
    { id: 'T1', title: 'One' },
    { id: 'T2', title: 'Two', after: ['T1'] },
    { id: 'T3', title: 'Three', after: ['T1', 'T2'] },
  ],
});

describe('PL-08 Plan page helpers', () => {
  it('says the header line with only the parts that are not zero', () => {
    expect(planHeadline({ total: 9, landed: 3, working: 2, needsYou: 1, toReview: 0, queued: 0, ready: 0, blocked: 3 })).toBe('3 of 9 landed · 2 working · 1 needs you · 3 blocked');
    expect(planHeadline({ total: 0, landed: 0, working: 0, needsYou: 0, toReview: 0, queued: 0, ready: 0, blocked: 0 })).toBe('No tasks yet');
    expect(overlapText(4, 'T3')).toBe('Shares 4 files with T3');
    expect(overlapText(1, 'T3')).toBe('Shares 1 file with T3');
  });

  it('names new plan files from the title without clashing', () => {
    expect(planFileName('Rebuild the Checkout!')).toBe('rebuild-the-checkout.yaml');
    expect(planFileName('Café', ['cafe.yaml', 'cafe-2.yaml'])).toBe('cafe-3.yaml');
    expect(planFileName('***')).toBe('plan.yaml');
  });

  it('adds, renames, removes and reorders tasks', () => {
    expect(nextTaskId(plan)).toBe('T4');
    expect(nextTaskId(removeTask(plan, 'T2'))).toBe('T2');
    const added = addTask(plan, ['T3']);
    expect(added.id).toBe('T4');
    expect(added.plan.tasks.at(-1)).toMatchObject({ id: 'T4', title: 'Task T4', after: ['T3'] });
    const renamed = updateTask(plan, 'T1', { id: 'Setup' });
    expect(renamed.tasks.map((t) => [t.id, t.after])).toEqual([
      ['Setup', []],
      ['T2', ['Setup']],
      ['T3', ['Setup', 'T2']],
    ]);
    expect(removeTask(plan, 'T1').tasks.map((t) => t.after)).toEqual([[], ['T2']]);
    expect(runFirst(plan, 'T1', 'T3').tasks[0]!.after).toEqual(['T3']);
    expect(runFirst(runFirst(plan, 'T1', 'T3'), 'T1', 'T3').tasks[0]!.after).toEqual(['T3']);
  });

  it('reads textarea lines and says what is wrong with an edited plan', () => {
    expect(linesOf(' src/** \n\nsrc/**\ndocs\n')).toEqual(['src/**', 'docs']);
    expect(draftIssues(plan)).toEqual([]);
    const bad = { ...plan, title: '', tasks: [{ ...plan.tasks[0]!, paths: ['../x'] }] };
    expect(draftIssues(bad)).toEqual(['title: Too small: expected string to have >=1 characters', 'T1 paths.0: stay inside the repository']);
  });

  it('groups by wave with "No wave" last and moves between cards with the arrow keys', () => {
    expect(byWave([{ wave: 2 }, { wave: 0 }, { wave: 1 }, { wave: 1 }]).map((g) => [g.wave, g.items.length])).toEqual([
      [1, 2],
      [2, 1],
      [0, 1],
    ]);
    const cols = [['T1', 'T2'], ['T3']];
    expect(moveCard(cols, 'T1', 'ArrowDown', 'waves')).toBe('T2');
    expect(moveCard(cols, 'T2', 'ArrowRight', 'waves')).toBe('T3');
    expect(moveCard(cols, 'T3', 'ArrowLeft', 'waves')).toBe('T1');
    expect(moveCard(cols, 'T3', 'ArrowRight', 'waves')).toBe('T3');
    expect(moveCard([['T1', 'T2', 'T3']], 'T3', 'ArrowUp', 'list')).toBe('T2');
    expect(moveCard(cols, 'T2', 'End', 'waves')).toBe('T3');
    expect(moveCard(cols, 'gone', 'ArrowDown', 'waves')).toBe('T1');
  });

  it('opens Plan with Ctrl Shift P', () => {
    expect(pageShortcut('plan')).toBe('Ctrl Shift P');
    expect(pageForShiftKey({ ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: 'P' })?.tab).toBe('plan');
    expect(pageForShiftKey({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, key: 'p' })).toBeUndefined();
  });
});
