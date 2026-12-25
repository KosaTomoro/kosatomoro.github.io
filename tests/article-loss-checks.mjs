// What a review of 文章 found could lose the owner's writing or pictures, each checked on a fresh page with no drafts or
// uploads. scripts/test-browser-articles.mjs runs them after its own steps; `c` is that group's page and stand-ins, and
// `c.holds` delays or fails the console's requests to Supabase: { match(path, body), ms } or { match, fail: true }.
import assert from 'node:assert/strict';

const sheetOpen = "document.querySelector('[data-article-sheet]').open";
const bodyField = '#article-body-zh';
const draftOf = (c, slug) => c.consoleDatabase.drafts.find((draft) => draft.kind === 'article' && draft.item_key === slug && !draft.deleted_at);
const committed = (c, slug) => c.appGitHub.head().tree.get(`src/content/blog/${slug}.md`);
const saving = (path) => path.endsWith('/rpc/save_console_draft');
const tab = (c, name) => c.click(`[data-article-tabs] [value="${name}"]`);
const saved = (c) => c.until("document.querySelector('[data-article-state]').textContent.includes('已自动保存')", 'the draft saved', 10_000);
const listed = (key) => `document.querySelector('[data-article-list] li[data-article-key="${key}"]')`;

/** A page with no drafts, no uploads and nothing held back. */
export async function freshPage(c) {
  c.holds.length = 0;
  c.consoleDatabase.drafts.length = 0;
  c.consoleDatabase.uploads.clear();
  await c.open('/ideas/admin/#articles');
  await c.until(c.shown('[data-articles-editor]'), '文章');
}
async function close(c) {
  await c.click('[data-article-close]');
  await c.until(`!${sheetOpen}`, 'the sheet closed');
}
async function openRow(c, slug) {
  await c.click(`[data-article-key="${slug}"] .console-item-open`);
  await c.until(`${sheetOpen} && ${c.shown('[data-article-form]')} && document.querySelector('#article-slug').value === '${slug}'`, `${slug} open`);
}
async function write(c, title, body) {
  await tab(c, 'zh');
  await c.type('#article-title-zh', title);
  await c.type('#article-description-zh', '检查丢字丢图用的文章。');
  await c.type(bodyField, body);
}
async function newArticle(c, slug, body, title = '检查文章') {
  await c.click('[data-article-add]');
  await c.until(sheetOpen, 'a new article');
  await c.type('#article-slug', slug);
  await write(c, title, body);
}
/** A picture from a file, added at the end of the Chinese body; its path in the article. */
async function addPicture(c, slug) {
  const bytes = await c.picture(600, 400, 'image/png');
  await c.evaluate(`(() => {
    const area = document.querySelector('${bodyField}');
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    document.querySelector('[data-article-toolbar="zh"] [data-md="image"]').click();
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(bytes)}), (char) => char.charCodeAt(0))], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector('[data-article-image-file]');
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await c.until(c.text('[data-article-image-status]') + "?.startsWith('图片已保存（约 ')", 'the picture saved', 15_000);
  const path = (await c.value(bodyField)).match(new RegExp(`/images/posts/${slug}/[0-9a-f]{12}\\.webp`))[0];
  await c.waitFor(() => draftOf(c, slug)?.data.zh.includes(path), 'the draft names the picture');
  await saved(c);
  return path;
}
/** The publish list opened from the top bar, its items shown. */
async function openList(c) {
  await c.click('[data-publish-open]');
  await c.until("document.querySelector('[data-publish-sheet]').open && !!document.querySelector('[data-publish-items] li > label')", 'the publish list');
}
const publishChosen = (c) => c.click('[data-publish-actions] .btn-prominent');
/** 发布这一项… once the checks have run, and its list. */
async function publishThis(c) {
  await c.until("!document.querySelector('[data-article-publish]').disabled", '发布这一项 ready');
  await c.click('[data-article-publish]');
  await c.until("document.querySelector('[data-publish-sheet]').open && !!document.querySelector('[data-publish-items] li > label')", 'the publish list');
}
const checksOf = (c, slug) => c.evaluate(`document.querySelector('#console-publish-article-${slug}').closest('li').querySelector('small').textContent`);
const closeList = (c) => c.evaluate("document.querySelector('[data-publish-sheet]').open && document.querySelector('[data-publish-close]').click()");

export const lossChecks = [
  ['an undone new article keeps its pictures: previewed, and published again', async (c) => {
    await newArticle(c, 'undone-post', '第一段。');
    const path = await addPicture(c, 'undone-post');
    await publishThis(c);
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'undone-post') && c.consoleDatabase.uploads.size === 0, 'published, the upload gone from the bucket');
    const bytes = Buffer.from(c.appGitHub.head().tree.get(`public${path}`));
    await c.undoNewest('the new article\'s undo');
    await c.waitFor(() => !committed(c, 'undone-post') && !!draftOf(c, 'undone-post'), 'undone, back as a draft');
    await c.open('/ideas/admin/#articles');
    await c.until(c.shown('[data-articles-editor]'), '文章');
    await openRow(c, 'undone-post');
    await c.click('[data-article-preview]');
    await c.until("!!document.querySelector('[data-article-preview-frame]')?.contentDocument?.querySelector('.prose img')?.src?.startsWith('data:image/webp')", 'the preview shows the picture');
    await c.click('[data-article-preview-close]');
    await publishThis(c);
    assert.match(await checksOf(c, 'undone-post'), /^✓/);
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'undone-post'), 'published again');
    assert.ok(Buffer.from(c.appGitHub.head().tree.get(`public${path}`)).equals(bytes), 'the same picture');
  }],

  ['the sweep keeps an article\'s pictures while it has a draft, or an undo of it is under way', async (c) => {
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const upload = (slug) => c.consoleDatabase.uploads.set(`posts/${slug}/aaaaaaaaaaaa.webp`, { bytes: Buffer.from('stand-in'), type: 'image/webp', id: crypto.randomUUID(), created: old });
    c.consoleDatabase.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: 'article', p_key: 'drafted-post', p_data: { slug: 'drafted-post', zh: '---\ntitle: "A draft"\n---\n\nIts picture line is cut just now.\n', en: null }, p_base: null, p_revision: null });
    // An undo whose answer was lost: the draft it brings back does not exist yet.
    const head = c.appGitHub.head().oid;
    const undoing = {
      id: crypto.randomUUID(), status: 'undo_unknown', drafts: [], base_sha: head, commit_sha: head, revert_sha: null, undo_base_sha: head, reason: null, rerun_at: null,
      items: [{ kind: 'article', key: 'undoing-post', change: 'add', before: null, after: { slug: 'undoing-post', zh: 'x', en: null } }],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    c.consoleDatabase.publishes.push(undoing);
    try {
      for (const slug of ['drafted-post', 'undoing-post', 'nobody-post']) upload(slug);
      await c.open('/ideas/admin/#articles');
      await c.until(c.shown('[data-articles-editor]'), '文章');
      await c.waitFor(() => !c.consoleDatabase.uploads.has('posts/nobody-post/aaaaaaaaaaaa.webp'), 'a picture no draft can want is swept');
      assert.ok(c.consoleDatabase.uploads.has('posts/drafted-post/aaaaaaaaaaaa.webp'), 'kept while the article has a draft');
      assert.ok(c.consoleDatabase.uploads.has('posts/undoing-post/aaaaaaaaaaaa.webp'), 'kept while an undo of it is under way');
    } finally {
      c.consoleDatabase.publishes.splice(c.consoleDatabase.publishes.indexOf(undoing), 1);
    }
  }],

  ['a picture\'s line cut, saved and pasted back keeps the picture', async (c) => {
    await newArticle(c, 'moved-post', '第一段。\n\n第二段。');
    const path = await addPicture(c, 'moved-post');
    const whole = await c.value(bodyField);
    await c.type(bodyField, whole.replace(/!\[[^\]]*\]\([^)]*\)/, ''));
    await c.waitFor(() => !draftOf(c, 'moved-post').data.zh.includes(path), 'the draft saved without the line');
    await saved(c);
    await c.evaluate('new Promise((done) => setTimeout(done, 500))');
    assert.ok(c.consoleDatabase.uploads.has(path.replace('/images/', '')), 'the upload stays while the line can come back');
    await c.type(bodyField, whole);
    await c.waitFor(() => draftOf(c, 'moved-post').data.zh.includes(path), 'the line pasted back');
    await close(c);
    await openList(c);
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'moved-post'), 'published');
    assert.ok(c.appGitHub.head().tree.has(`public${path}`), 'with its picture');
    await closeList(c);
  }],

  ['不写英文版 asks before it drops English text', async (c) => {
    await newArticle(c, 'english-post', '第一段。');
    await tab(c, 'en');
    await c.click('[data-article-english-toggle]');
    await c.type('#article-title-en', 'An English title');
    await c.type('#article-body-en', 'Hours of English writing.');
    await c.waitFor(() => draftOf(c, 'english-post')?.data.en?.includes('Hours of English writing.'), 'saved with its English');
    await c.click('[data-article-english-toggle]');
    await c.until("document.querySelector('[data-confirm-dialog]').open", 'the question first', 3000);
    assert.match(await c.evaluate(c.text('[data-confirm-question]')), /用「英文版下线」，文字会保留/);
    await c.answer('no', 'keeping the English version');
    assert.equal(await c.value('#article-body-en'), 'Hours of English writing.');
    await c.click('[data-article-english-toggle]');
    await c.answer('yes', 'dropping the English version');
    await c.waitFor(() => draftOf(c, 'english-post')?.data.en === null, 'dropped once confirmed');
  }],

  ['text that could not be saved stays when another article is opened, and is not published as an older version', async (c) => {
    await openRow(c, 'browser-fixture');
    const start = await c.value(bodyField);
    await c.type(bodyField, `${start}\n第一次写的。`);
    await c.waitFor(() => draftOf(c, 'browser-fixture')?.data.zh.includes('第一次写的。'), 'a draft');
    c.holds.push({ match: saving, fail: true });
    await c.type(bodyField, `${start}\n第二次写的，这时没有网络。`);
    await c.until("document.querySelector('[data-article-state]').textContent.includes('保存没有完成')", 'the save failed', 10_000);
    await close(c);
    await openRow(c, 'offline-fixture');
    await close(c);
    await c.until(`${listed('browser-fixture')}?.textContent.includes('有改动还没存上')`, 'the list says which article');
    await openList(c);
    assert.match(await checksOf(c, 'browser-fixture'), /^✗ 这篇文章有改动还没存上/);
    await closeList(c);
    await openRow(c, 'browser-fixture');
    assert.ok((await c.value(bodyField)).includes('第二次写的，这时没有网络。'), 'the text as it was left');
    c.holds.length = 0;
    await c.waitFor(() => draftOf(c, 'browser-fixture')?.data.zh.includes('第二次写的'), 'saved once the network is back');
    await close(c);
  }],

  ['a new article without an address is still there after closing it, and after 写新文章', async (c) => {
    await c.click('[data-article-add]');
    await c.until(sheetOpen, 'a new article');
    await write(c, '没有地址的文章', '还没填地址时写的正文。');
    await close(c);
    await c.click('[data-article-add]');
    await c.until(`${sheetOpen} && document.querySelector('#article-title-zh').value === '没有地址的文章'`, '写新文章 brings it back', 3000);
    await close(c);
    await c.until("!!document.querySelector('[data-article-list] li[data-article-kept]')", 'it has a row of its own');
    await c.click('[data-article-list] li[data-article-kept] .console-item-open');
    await c.until(`${sheetOpen} && document.activeElement === document.querySelector('#article-slug')`, 'its row opens it at the address');
    // Closed while that first save is on its way: the list catches up once it lands.
    c.holds.push({ match: saving, ms: 1500 });
    await c.type('#article-slug', 'addressed-later');
    await c.evaluate('new Promise((done) => setTimeout(done, 2300))');
    await close(c);
    await c.waitFor(() => draftOf(c, 'addressed-later')?.data.zh.includes('还没填地址时写的正文。'), 'saved once it has an address');
    await c.until(`!document.querySelector('[data-article-list] li[data-article-kept]') && !!${listed('addressed-later')} && !${listed('addressed-later')}.textContent.includes('有改动还没存上')`, 'and then a row like any other', 5000);
  }],

  ['an article that loads late does not replace the one opened after it', async (c) => {
    c.holds.push({ match: (path, body) => path.endsWith('/console-publish') && body.includes('"action":"article"') && body.includes('browser-fixture'), ms: 2500 });
    await c.click('[data-article-key="browser-fixture"] .console-item-open');
    await c.evaluate('new Promise((done) => setTimeout(done, 300))');
    await close(c);
    await openRow(c, 'offline-fixture');
    await c.type(bodyField, '在第二篇里刚写的字。');
    await c.evaluate('new Promise((done) => setTimeout(done, 2800))');
    assert.deepEqual([await c.value('#article-slug'), await c.value(bodyField)], ['offline-fixture', '在第二篇里刚写的字。']);
    c.holds.length = 0;
    await c.waitFor(() => draftOf(c, 'offline-fixture')?.data.zh.includes('在第二篇里刚写的字。'), 'saved');
    await close(c);
  }],

  ['a link to an article is no problem once that article is published', async (c) => {
    await newArticle(c, 'linked-target', '目标文章。', '被链接的文章');
    await saved(c);
    await close(c);
    await openRow(c, 'browser-fixture');
    await c.type(bodyField, `${await c.value(bodyField)}\n见[新文章](/blog/linked-target/)。`);
    await saved(c);
    await close(c);
    await openList(c);
    assert.match(await checksOf(c, 'browser-fixture'), /^✗.*linked-target/, 'its target is not on the site yet');
    await c.evaluate("(() => { const box = document.querySelector('#console-publish-article-browser-fixture'); if (box.checked) box.click(); })()");
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'linked-target'), 'the target published');
    await c.until(c.text('[data-publish-title]') + " === '已上线'", 'the target live', 20_000);
    await closeList(c);
    await c.until("!document.querySelector('[data-publish-sheet]').open", 'closed');
    await openList(c);
    await c.until(`document.querySelector('#console-publish-article-browser-fixture')?.closest('li').querySelector('small').textContent.startsWith('✓')`, 'the link is fine now', 8_000);
    await closeList(c);
  }],

  ['publishing right after ticking 更新于 takes the tick with it', async (c) => {
    await openRow(c, 'browser-fixture');
    await c.type(bodyField, `${await c.value(bodyField)}\n更新于要跟着这次发布。`);
    await saved(c);
    await close(c);
    await openList(c);
    c.holds.push({ match: saving, ms: 1500 });
    await c.evaluate("document.querySelector('[data-publish-updated=\"browser-fixture\"]').click()");
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'browser-fixture')?.includes('更新于要跟着这次发布。'), 'published', 20_000);
    assert.match(committed(c, 'browser-fixture'), /^updated: "\d{4}-\d{2}-\d{2}"$/m, 'with the date ticked just before');
  }],

  ['publishing right after typing sends the newest text', async (c) => {
    await newArticle(c, 'slow-post', '第一版。');
    await saved(c);
    c.holds.push({ match: saving, ms: 2500 });
    await c.type(bodyField, '第二版。');
    await c.evaluate('new Promise((done) => setTimeout(done, 2300))');
    await c.type(bodyField, '第三版，发布前最后写的。');
    await close(c);
    await openList(c);
    await publishChosen(c);
    await c.waitFor(() => !!committed(c, 'slow-post'), 'published', 20_000);
    assert.ok(committed(c, 'slow-post').includes('第三版，发布前最后写的。'), 'the text on the screen, not an older save');
    await closeList(c);
  }],
];
