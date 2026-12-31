// List100's completion date in the console: a goal marked done gets no date of its own, in its row or in its sheet, as
// the finished goals on the site have none; a date the owner types into the sheet is kept; and a goal that leaves done
// loses its date and does not get it back. scripts/test-browser-articles.mjs runs this after the flush checks, on a
// fresh page with no drafts; `c` is that group's page and stand-ins.
import assert from 'node:assert/strict';

const draftOf = (c, key) => c.consoleDatabase.drafts.find((draft) => draft.kind === 'list100' && draft.item_key === key && !draft.deleted_at);
const onMain = (c, id) => JSON.parse(c.appGitHub.head().tree.get('src/data/list100.json')).find((goal) => goal.id === id);
const sheetOpen = "document.querySelector('[data-goal-sheet]').open";
const dateField = "document.querySelector('#goal-completed').value";
const row = '[data-goal-key="3"]';
// The row is drawn again once a save of the goal has come back: what it shows is what the page holds.
const rowShows = (status) => `document.querySelector('${row}')?.dataset.goalStatus === '${status}'`;
const rowMeta = `(document.querySelector('${row} .console-meta')?.textContent ?? '')`;

export const dateChecks = [
  ['List100: a goal marked done gets no date of its own, and one typed in is kept until the goal leaves done', async (c) => {
    c.holds.length = 0;
    c.consoleDatabase.drafts.length = 0;
    await c.open('/ideas/admin/#list100');
    await c.until(c.shown('[data-list100-editor]'), 'List100');
    // Goal 3 is under way on main. Marked done in its row, it is saved with no date.
    const main = onMain(c, 3);
    assert.deepEqual([main.status, main.completed], ['doing', undefined]);
    const done = { ...main, status: 'done' };
    await c.click(`${row} [role="radio"][value="done"]`);
    await c.until(rowShows('done'), 'the switch in its row saved');
    assert.deepEqual(draftOf(c, '3').data, done, 'marked done in its row: no date');
    assert.ok(!(await c.evaluate(rowMeta)).includes('完成于'), 'and none shown');

    // In its sheet: under way, then done again. The date field stays empty, and so does the draft.
    await c.click(`${row} .console-goal-open`);
    await c.until(`${sheetOpen} && ${dateField} === ''`, 'the goal sheet, with no date');
    await c.click('[data-goal-sheet] [data-goal-status] [value="doing"]');
    await c.waitFor(() => !draftOf(c, '3'), 'back to what main has, so no draft');
    await c.click('[data-goal-sheet] [data-goal-status] [value="done"]');
    await c.waitFor(() => draftOf(c, '3')?.data.status === 'done', 'the switch in its sheet saved');
    assert.equal(await c.evaluate(dateField), '', 'marked done in its sheet: the date field stays empty');
    assert.deepEqual(draftOf(c, '3').data, done, 'and the draft has no date');

    // A date the owner picks is kept: the sheet saves it on closing.
    await c.evaluate(`(() => {
      const field = document.querySelector('#goal-completed');
      field.value = '2026-12-30';
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await c.click('[data-goal-close]');
    await c.until(`!${sheetOpen} && ${rowMeta}.includes('完成于 2026年12月30日')`, 'the date picked, saved and shown');
    assert.deepEqual(draftOf(c, '3').data, { ...done, completed: '2026-12-30' });

    // Moved away from done in its row, the goal loses the date; marked done again, it gets none back.
    await c.click(`${row} [role="radio"][value="todo"]`);
    await c.until(rowShows('todo'), 'the goal moved to 想做');
    assert.deepEqual(draftOf(c, '3').data, { ...main, status: 'todo' }, 'leaving done drops the date');
    await c.click(`${row} [role="radio"][value="done"]`);
    await c.until(rowShows('done'), 'the goal done again');
    assert.deepEqual(draftOf(c, '3').data, done, 'done again: no date');
  }],
];
