// 放弃修改 and the console's own clean-up of drafts, in List100, 没用的小玩意, 关于 and 文章: a draft is gone when the
// console says so, and one that could not be removed is said to be there. Each check runs on a fresh page with no drafts.
// scripts/test-browser-articles.mjs runs them after the flush checks; `c` is that group's page and stand-ins, and
// `c.holds` delays or fails the console's requests to Supabase: { match(path, body), ms, fail }. The page has the clock
// of tests/browser-clock.mjs, so nothing waits out the two seconds before an autosave or the five before a retry.
import assert from 'node:assert/strict';

const saving = (path) => path.endsWith('/rpc/save_console_draft');
const deleting = (path) => path.endsWith('/rpc/delete_console_draft');
const onMain = (c, file) => JSON.parse(c.appGitHub.head().tree.get(`src/data/${file}`));
const draftOf = (c, item) => c.consoleDatabase.drafts.find((draft) => draft.kind === item.kind && draft.item_key === item.key && !draft.deleted_at);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const warp = (c, ms) => c.evaluate(`window.__clock.warp(${ms})`);
/** Types, and lets the autosave's pause pass. */
async function typeAndSave(c, selector, value) {
  await c.type(selector, value);
  await warp(c, 2100);
}

const failed = '没有成功：这份草稿还在。检查网络后再试一次。';
const left = '别处（另一个标签页或设备）还存着这一项的一份草稿，现在显示的就是它。要放弃，请再点一次「放弃修改」。';
const stuck = '有一份和网站上一样的旧草稿没能自动删掉（多半是网络问题）。刷新页面会再试一次。';

/** One item in each editor that keeps a sheet or a form: goal #2, fact #2 and the profile's Chinese welcome line. */
const items = [
  {
    name: 'List100', section: 'list100', editor: '[data-list100-editor]', kind: 'list100', key: '2',
    sheet: '[data-goal-sheet]', row: '[data-goal-key="2"] .console-goal-open', field: '#goal-title-zh', discard: '[data-goal-discard]',
    alert: '[data-goal-alert-text]', notice: '[data-publishing-notice]', words: '第二个目标',
    main: (c) => onMain(c, 'list100.json').find((goal) => goal.id === 2),
    with: (value, words) => ({ ...value, title: { ...value.title, zh: words } }), text: (draft) => draft?.data.title.zh,
  },
  {
    name: '没用的小玩意', section: 'curiosities', editor: '[data-curiosities-editor]', kind: 'fact', key: '2',
    sheet: '[data-fact-sheet]', row: '[data-fact-key="2"] .console-item-open', field: '#fact-title-zh', discard: '[data-fact-sheet] [data-item-discard]',
    alert: '[data-fact-sheet] [data-item-alert-text]', notice: '[data-curiosities-notice]', words: '浏览器小知识',
    main: (c) => onMain(c, 'curiosities.json').find((fact) => fact.id === 2),
    with: (value, words) => ({ ...value, zh: { ...value.zh, title: words } }), text: (draft) => draft?.data.zh.title,
  },
  {
    name: '关于', section: 'about', editor: '[data-about-editor]', kind: 'profile', key: 'profile',
    sheet: null, row: null, field: '[data-about-input="welcome.zh"]', discard: '[data-about-discard]',
    alert: '[data-about-alert-text]', notice: '[data-about-notice]', words: '欢迎来到夹具',
    main: (c) => onMain(c, 'profile.json'),
    with: (value, words) => ({ ...value, welcome: { ...value.welcome, zh: words } }), text: (draft) => draft?.data.welcome.zh,
  },
];
const [goal, fact, profile] = items;
const mainText = (c, item) => item.text({ data: item.main(c) });

async function fresh(c, item) {
  c.holds.length = 0;
  c.consoleDatabase.drafts.length = 0;
  await c.open(`/ideas/admin/#${item.section}`);
  await c.until(c.shown(item.editor), item.name);
}
/** Opens the item (关于 is edited in place). */
async function openItem(c, item) {
  if (!item.sheet) return;
  await c.click(item.row);
  await c.until(`document.querySelector('${item.sheet}').open`, `${item.name}'s sheet`);
}
async function discard(c, item) {
  await c.click(item.discard);
  await c.answer('yes', `discarding in ${item.name}`);
}
const says = (c, selector, words) => c.until(`document.querySelector('${selector}')?.textContent.trim() === ${JSON.stringify(words)} && !document.querySelector('${selector}').closest('[hidden]')`, `${selector} saying ${words}`, 10_000);
const shows = (c, item, words) => c.until(`document.querySelector('${item.field}').value === ${JSON.stringify(words)}`, `${item.name} showing ${words}`, 10_000);
/** A draft of the item saved by another device: straight into the database, so this page hears nothing of it. */
function elsewhere(c, item, words) {
  const main = item.main(c);
  const answer = c.consoleDatabase.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: item.kind, p_key: item.key, p_data: item.with(main, words), p_base: main, p_revision: null });
  assert.equal(answer.status, 200, 'the other device\'s draft saved');
}

export const discardChecks = [
  ...items.map((item) => [`${item.name}: a discard that fails is said, and gives up nothing`, async (c) => {
    const [first, last] = ['存上的', '紧接着写的'].map((words) => `${item.words}，${words}`);
    await fresh(c, item);
    await openItem(c, item);
    await typeAndSave(c, item.field, first);
    await c.waitFor(() => item.text(draftOf(c, item)) === first, 'the first version saved', 10_000);
    c.holds.push({ match: deleting, fail: true });
    // Typed and discarded at once, before its autosave.
    await c.type(item.field, last);
    await discard(c, item);
    await says(c, item.alert, failed);
    await shows(c, item, last);
    await c.waitFor(() => item.text(draftOf(c, item)) === last, 'what was typed still saved', 10_000);
    c.holds.length = 0;
    await discard(c, item);
    await shows(c, item, mainText(c, item));
    assert.equal(draftOf(c, item), undefined, 'gone once the network is back');
  }]),

  ...[goal, profile].map((item) => [`${item.name}: what is typed while a discard is failing is kept, and a closed sheet's failure is still said`, async (c) => {
    const [first, later] = ['存上的', '删除还没回音时写的'].map((words) => `${item.words}，${words}`);
    await fresh(c, item);
    await openItem(c, item);
    await typeAndSave(c, item.field, first);
    await c.waitFor(() => item.text(draftOf(c, item)) === first, 'saved', 10_000);
    c.holds.push({ match: deleting, ms: 1500, fail: true });
    await discard(c, item);
    if (item.sheet) {
      await c.click(`${item.sheet} [data-goal-close]`);
      await says(c, item.notice, failed);
    } else {
      await c.type(item.field, later);
      await says(c, item.alert, failed);
      await c.waitFor(() => item.text(draftOf(c, item)) === later, 'what was typed meanwhile saved', 10_000);
    }
    assert.ok(draftOf(c, item), 'the draft stays');
  }]),

  ['关于: a delete whose answer is lost is still a discard', async (c) => {
    await fresh(c, profile);
    await typeAndSave(c, profile.field, `${profile.words}，要放弃的`);
    await c.waitFor(() => !!draftOf(c, profile), 'saved', 10_000);
    // The database removes it; the page hears nothing.
    c.holds.push({ match: (path, body) => deleting(path) && c.consoleDatabase.rpc('delete_console_draft', JSON.parse(body)).status < 300, fail: true });
    await discard(c, profile);
    await shows(c, profile, mainText(c, profile));
    await c.until("document.querySelector('[data-about-discard]').hidden", 'nothing left to discard');
  }],

  ...[goal, profile].map((item) => [`${item.name}: a draft whose save was never answered goes with the discard`, async (c) => {
    await fresh(c, item);
    await openItem(c, item);
    let saved = 0;
    c.holds.push({
      match: (path, body) => saving(path) && c.consoleDatabase.rpc('save_console_draft', JSON.parse(body)).status === 200 && ++saved > 0, fail: true,
    });
    await typeAndSave(c, item.field, `${item.words}，没有回音`);
    await c.waitFor(() => saved > 0, 'saved, unheard', 10_000);
    await discard(c, item);
    await shows(c, item, mainText(c, item));
    assert.equal(draftOf(c, item), undefined, 'not left in the database');
  }]),

  ...[goal, fact, profile].map((item) => [`${item.name}: a draft another device saved is shown, not left behind unseen`, async (c) => {
    const theirs = `${item.words}，另一台设备写的`;
    await fresh(c, item);
    await openItem(c, item);
    elsewhere(c, item, theirs);
    await typeAndSave(c, item.field, `${item.words}，这里写的`);
    await c.until(`!!document.querySelector('${item.alert}').textContent && !document.querySelector('${item.alert}').closest('[hidden]')`, 'the conflict', 10_000);
    await discard(c, item);
    await says(c, item.alert, left);
    await shows(c, item, theirs);
    assert.equal(item.text(draftOf(c, item)), theirs, 'the other device\'s draft stays');
    await discard(c, item);
    await shows(c, item, mainText(c, item));
    assert.equal(draftOf(c, item), undefined, 'and goes once it has been seen');
  }]),

  ...[goal, fact].map((item) => [`${item.name}: a discard during a save that then fails does not bring the draft back`, async (c) => {
    await fresh(c, item);
    await openItem(c, item);
    let held = 0;
    c.holds.push({ match: (path) => saving(path) && ++held === 1, ms: 1500, fail: true });
    await typeAndSave(c, item.field, `${item.words}，打错的`);
    await c.waitFor(() => held > 0, 'the save under way', 10_000);
    await discard(c, item);
    await shows(c, item, mainText(c, item));
    // A failed save is tried again five seconds later: that time passes, and a retry would reach the database.
    await warp(c, 5100);
    await wait(500);
    assert.equal(draftOf(c, item), undefined, 'nothing saved again');
  }]),

  ...[goal, fact, profile].map((item) => [`${item.name}: an automatic clean-up that fails is said`, async (c) => {
    await fresh(c, item);
    elsewhere(c, item, mainText(c, item));
    c.holds.push({ match: deleting, fail: true });
    await c.open(`/ideas/admin/#${item.section}`);
    await c.until(c.shown(item.editor), item.name);
    await says(c, item.notice, stuck);
    // 关于 is filled all the same, and can be told to let the draft go.
    if (item === profile) {
      await shows(c, item, mainText(c, item));
      c.holds.length = 0;
      await discard(c, item);
      await c.waitFor(() => !draftOf(c, item), 'gone', 10_000);
      await c.until(`document.querySelector('${item.notice}').textContent !== ${JSON.stringify(stuck)}`, 'the warning gone');
    }
  }]),

  ['文章: a discard that fails is said, and the sheet stays', async (c) => {
    await fresh(c, { section: 'articles', editor: '[data-articles-editor]', name: '文章' });
    await c.click('[data-article-add]');
    await c.until("document.querySelector('[data-article-sheet]').open", 'a new article');
    await c.type('#article-slug', 'discard-me');
    await typeAndSave(c, '#article-title-zh', '要删掉的草稿');
    const draft = () => c.consoleDatabase.drafts.find((row) => row.item_key === 'discard-me' && !row.deleted_at);
    await c.waitFor(() => !!draft(), 'saved', 10_000);
    c.holds.push({ match: deleting, fail: true });
    await discard(c, { discard: '[data-article-discard]', name: '文章' });
    await says(c, '[data-article-alert-text]', failed);
    assert.ok(draft() && await c.evaluate("document.querySelector('[data-article-sheet]').open"), 'still there, and on the screen');
    c.holds.length = 0;
    await discard(c, { discard: '[data-article-discard]', name: '文章' });
    await c.until("!document.querySelector('[data-article-sheet]').open", 'the sheet closed');
    assert.equal(draft(), undefined);
  }],
];
