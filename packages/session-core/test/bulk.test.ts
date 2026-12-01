import { describe, expect, it } from 'vitest';
import {
  acceptanceOf,
  BRANCH_NAME,
  DEFAULT_BULK_TEMPLATE,
  parseTaskList,
  renderTemplate,
  taskBranch,
  templatePlaceholders,
  uniqueBranches,
  unknownPlaceholders,
  workItemBranch,
  workItemValues,
} from '../src/bulk.ts';

describe('CO-15 prompt templates', () => {
  const item = { ref: 'sc-42', title: 'Fix login', description: 'The form fails.\n\n## Acceptance criteria\n- Logs in\n- Shows errors\n\n## Notes\nNone', url: 'https://example.invalid/42' };

  it('fills every work item placeholder', () => {
    const out = renderTemplate('{id}: {title}\n{url}\n\nDone when:\n{acceptance}', workItemValues(item));
    expect(out).toBe('sc-42: Fix login\nhttps://example.invalid/42\n\nDone when:\n- Logs in\n- Shows errors');
  });

  it('defaults to what a single start sends', () => {
    expect(renderTemplate(DEFAULT_BULK_TEMPLATE['work-items'], workItemValues({ ...item, description: 'Body' }))).toBe('Fix login\n\nBody');
    expect(renderTemplate(DEFAULT_BULK_TEMPLATE.tasks, { task: 'Rename the helper' })).toBe('Rename the helper');
  });

  it('collapses the blank lines an empty field leaves and trims', () => {
    expect(renderTemplate('{title}\n\n{description}\n\n\n{url}', { title: 'T', description: '', url: '' })).toBe('T');
  });

  it('flags placeholders the source does not fill, and leaves them in the text', () => {
    expect(templatePlaceholders('{title} {title} {owner}')).toEqual(['title', 'owner']);
    expect(unknownPlaceholders('{title} {owner} {task}', 'work-items')).toEqual(['owner', 'task']);
    expect(unknownPlaceholders('{task} {title}', 'tasks')).toEqual(['title']);
    expect(unknownPlaceholders('Use {} and {"a": 1} freely', 'tasks')).toEqual([]);
    expect(renderTemplate('{task} for {owner}', { task: 'X' })).toBe('X for {owner}');
  });

  it('finds acceptance criteria written in several ways', () => {
    expect(acceptanceOf(item.description)).toBe('- Logs in\n- Shows errors');
    expect(acceptanceOf('**Acceptance criteria:**\n1. A\n2. B')).toBe('1. A\n2. B');
    expect(acceptanceOf('Acceptance criteria: it works')).toBe('it works');
    expect(acceptanceOf('No criteria here')).toBe('');
  });
});

describe('CO-15 task list', () => {
  it('takes one task per line and ignores blank lines and list markers', () => {
    expect(parseTaskList('  Fix the login\n\n- Add a test\r\n* Rename X\n2. Update docs\n   \n')).toEqual(['Fix the login', 'Add a test', 'Rename X', 'Update docs']);
    expect(parseTaskList('\n \n')).toEqual([]);
  });
});

describe('CO-15 branch names', () => {
  it('names branches the way a single start does', () => {
    expect(workItemBranch('sc-42', 'Fix login!')).toBe('agent/sc-42-fix-login');
    expect(workItemBranch('MapexIT/ADE#7', 'Docs')).toBe('agent/mapexit-ade-7-docs');
    expect(taskBranch('Rename the helper in utils.ts')).toBe('agent/rename-the-helper-in-utils-ts');
    expect(taskBranch('!!!')).toBe('agent/session');
    for (const b of [workItemBranch('sc-1', 'Ünïcode títle'), taskBranch('x'.repeat(200))]) expect(b).toMatch(BRANCH_NAME);
  });

  it('gives two items with the same name distinct branches', () => {
    expect(uniqueBranches(['agent/fix', 'agent/fix', 'agent/other', 'agent/fix'])).toEqual(['agent/fix', 'agent/fix-2', 'agent/other', 'agent/fix-3']);
  });

  it('steps around names already taken by sessions or branches', () => {
    expect(uniqueBranches(['agent/fix', 'agent/fix'], ['agent/fix', 'agent/fix-2'])).toEqual(['agent/fix-3', 'agent/fix-4']);
    // A suffixed name that collides with a later plain one still ends up unique.
    expect(uniqueBranches(['agent/a', 'agent/a', 'agent/a-2'])).toEqual(['agent/a', 'agent/a-2', 'agent/a-2-2']);
  });
});
