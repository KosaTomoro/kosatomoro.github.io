// Publishing right after typing in List100, 没用的小玩意 and 关于: the publish waits until everything typed is saved
// (in List100, a status switched in a row too), and text whose save failed or was refused is never published as an
// older version. Each check runs on a fresh page
// with no drafts. scripts/test-browser-articles.mjs runs them after its own steps; `c` is that group's page and
// stand-ins, and `c.holds` delays or fails the console's requests to Supabase: { match(path, body), ms } or
// { match, fail: true }.
import assert from 'node:assert/strict';

const saving = (path) => path.endsWith('/rpc/save_console_draft');
const draftOf = (c, item) => c.consoleDatabase.drafts.find((draft) => draft.kind === item.kind && draft.item_key === item.key && !draft.deleted_at);
const onMain = (c, file) => JSON.parse(c.appGitHub.head().tree.get(`src/data/${file}`));
const leavingAsks = "(() => { const event = new Event('beforeunload', { cancelable: true }); dispatchEvent(event); return event.defaultPrevented; })()";

/**
 * One item in each editor: goal #2, fact #2 and the profile's Chinese welcome line. `saved` says, in the page, that its
 * last save came back; `draft` and `published` read the text from the database and from main.
 */
const items = [
  {
    name: 'List100', section: 'list100', editor: '[data-list100-editor]', kind: 'list100', key: '2', box: '#console-publish-2',
    sheet: '[data-goal-sheet]', row: '[data-goal-key="2"] .console-goal-open', field: '#goal-title-zh', close: '[data-goal-close]',
    saved: "document.querySelector('[data-goal-key=\"2\"] .console-meta')?.textContent.includes('有未发布的修改')",
    words: '第二个目标', draft: (draft) => draft?.data.title.zh,
    published: (c) => onMain(c, 'list100.json').find((goal) => goal.id === 2).title.zh,
  },
  {
    name: '没用的小玩意', section: 'curiosities', editor: '[data-curiosities-editor]', kind: 'fact', key: '2', box: '#console-publish-fact-2',
    sheet: '[data-fact-sheet]', row: '[data-fact-key="2"] .console-item-open', field: '#fact-title-zh', close: '[data-fact-sheet] [data-item-close]',
    saved: "document.querySelector('[data-fact-key=\"2\"] .console-meta')?.textContent.includes('有未发布的修改')",
    words: '浏览器小知识 2', draft: (draft) => draft?.data.zh.title,
    published: (c) => onMain(c, 'curiosities.json').find((fact) => fact.id === 2).zh.title,
  },
  {
    name: '关于', section: 'about', editor: '[data-about-editor]', kind: 'profile', key: 'profile', box: '#console-publish-profile-profile',
    sheet: null, field: '[data-about-input="welcome.zh"]',
    saved: "document.querySelector('[data-about-state]').textContent.includes('已自动保存')",
    words: '欢迎来到夹具', draft: (draft) => draft?.data.welcome.zh,
    published: (c) => onMain(c, 'profile.json').welcome.zh,
  },
];

async function fresh(c, item) {
  c.holds.length = 0;
  c.consoleDatabase.drafts.length = 0;
  await c.open(`/ideas/admin/#${item.section}`);
  await c.until(c.shown(item.editor), item.name);
}
/** The item's section, on the page already open. */
async function show(c, item) {
  await c.evaluate(`location.hash = '#${item.section}'`);
  await c.until(c.shown(item.editor), item.name);
}
/** Types into the item, opening its sheet first (关于 is edited in place). */
async function edit(c, item, words) {
  const sheetOpen = `document.querySelector('${item.sheet}').open`;
  if (item.sheet && !(await c.evaluate(sheetOpen))) {
    await c.click(item.row);
    await c.until(sheetOpen, `${item.name}'s sheet`);
  }
  await c.type(item.field, words);
}
/** Closes the item's sheet, which saves what it holds at once. */
async function close(c, item) {
  if (!item.sheet) return;
  await c.click(item.close);
  await c.until(`!document.querySelector('${item.sheet}').open`, `${item.name}'s sheet closed`);
}
/** The publish list opened from the top bar, with `count` changes. */
async function openList(c, count) {
  await c.click('[data-publish-open]');
  await c.until(`document.querySelector('[data-publish-sheet]').open && document.querySelectorAll('[data-publish-items] li > label').length === ${count}`, 'the publish list');
}
const publishChosen = (c) => c.click('[data-publish-actions] .btn-prominent');
const checksOf = (item) => `document.querySelector('${item.box}')?.closest('li').querySelector('small').textContent`;
const closeList = (c) => c.evaluate("document.querySelector('[data-publish-sheet]').open && document.querySelector('[data-publish-close]').click()");

export const flushChecks = [
  ...items.map((item) => [`${item.name}: publishing right after typing sends the newest text`, async (c) => {
    const [first, second, last] = ['第一版', '第二版', '第三版，发布前最后写的'].map((words) => `${item.words}，${words}`);
    await fresh(c, item);
    await edit(c, item, first);
    await close(c, item);
    await c.until(item.saved, 'the first version saved', 10_000);
    // A slow network: the second version's autosave is still on its way when the last is typed and published.
    let held = 0;
    c.holds.push({ match: (path) => saving(path) && ++held > 0, ms: 2000 });
    await edit(c, item, second);
    await c.waitFor(() => held > 0, 'the second version\'s autosave under way', 5000);
    await edit(c, item, last);
    await close(c, item);
    const before = c.appGitHub.commits.length;
    await openList(c, 1);
    await publishChosen(c);
    await c.waitFor(() => c.appGitHub.commits.length > before, 'published', 20_000);
    assert.equal(item.published(c), last, 'the text on the screen, not an older save');
    await closeList(c);
  }]),

  ['List100: publishing right after switching a status in a row sends the new status', async (c) => {
    const [goal] = items;
    const statusOnMain = () => onMain(c, 'list100.json').find((item) => item.id === 2).status;
    await fresh(c, goal);
    await edit(c, goal, `${goal.words}，行内切换之前`);
    await close(c, goal);
    await c.until(goal.saved, 'a draft to begin with', 10_000);
    // The switch is saved outside any sheet; its save is still on its way when the list is published.
    const next = statusOnMain() === 'doing' ? 'todo' : 'doing';
    let held = 0;
    c.holds.push({ match: (path) => saving(path) && ++held > 0, ms: 2000 });
    await c.click(`[data-goal-key="2"] [role="radio"][value="${next}"]`);
    await c.waitFor(() => held > 0, 'the switch\'s save under way', 5000);
    const before = c.appGitHub.commits.length;
    await openList(c, 1);
    await publishChosen(c);
    await c.waitFor(() => c.appGitHub.commits.length > before, 'published', 20_000);
    assert.equal(statusOnMain(), next, 'the status switched just before, not the draft before it');
    await closeList(c);
  }],

  ['a save that failed is not published as an older version, in each editor', async (c) => {
    const [goal, fact, profile] = items;
    const unsaved = '✗ 这一项有改动还没存上（保存失败或在别处更新过），先回去处理好再发布。';
    await fresh(c, goal);
    for (const item of items) {
      await show(c, item);
      await edit(c, item, `${item.words}，存上了`);
      await close(c, item);
      await c.until(item.saved, `${item.name} saved`, 10_000);
    }
    // The network goes. Closing a sheet saves at once, so the goal's and the fact's saves fail before the list opens.
    let failed = 0;
    c.holds.push({ match: (path) => saving(path) && ++failed > 0, fail: true });
    for (const item of [goal, fact]) {
      await show(c, item);
      await edit(c, item, `${item.words}，没有网络时写的`);
      await close(c, item);
    }
    await c.waitFor(() => failed >= 2, 'their saves failed');
    // 关于 is typed in and published at once: its save is tried by the publish, and fails.
    await show(c, profile);
    await edit(c, profile, `${profile.words}，没有网络时写的`);
    const before = c.appGitHub.commits.length;
    await openList(c, items.length);
    for (const item of [goal, fact]) assert.equal(await c.evaluate(checksOf(item)), unsaved, `${item.name}: what was typed last is not in its draft`);
    for (const item of [goal, fact]) await c.click(item.box);
    await c.until(`!document.querySelector('[data-publish-actions] .btn-prominent').disabled || ${checksOf(profile)}?.startsWith('✗')`, '关于 alone chosen');
    await publishChosen(c);
    await c.until(`${checksOf(profile)}?.startsWith('✗') || !document.querySelector('[data-publish-progress]').hidden`, 'the publish refused, or under way');
    assert.equal(await c.evaluate(checksOf(profile)), unsaved, '关于: the save the publish tried failed');
    assert.equal(await c.evaluate("document.querySelector('[data-publish-actions] .btn-prominent').disabled"), true, 'the publish button waits');
    assert.equal(c.appGitHub.commits.length, before, 'nothing published');
    await closeList(c);
    c.holds.length = 0;
    await c.until(`!${leavingAsks}`, 'everything saved once the network is back', 10_000);
    for (const item of items) assert.equal(item.draft(draftOf(c, item)), `${item.words}，没有网络时写的`, `${item.name}: the text typed last, saved`);
  }],
];
