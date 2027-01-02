// Exercise the actual static routes using an isolated copy; never mutate real posts or data.
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { resolve, join, relative, dirname } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { builtLimits } from '../src/lib/built-schema.ts';
import { checkLinks } from '../tests/links.mjs';
import { avatarName, createConsoleDatabase, createGitHubStandIn, gif, jpeg, postImageName, webp } from '../tests/console-stand-ins.mjs';
import { fixtureBody } from '../tests/article-fixture.mjs';
import { linkNodeModules } from './link-node-modules.mjs';

const root = resolve('.');
// The fixture site. The refusal builds below point it at their own copies while they apply their change.
let work = mkdtempSync(join(tmpdir(), 'kosa-content-test-'));
const rowCount = (html) => (html.match(/class="post-row"/g) ?? []).length;
const env = { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' };
// The project's own build script, so a step dropped from it (article check, image sizing, search index) fails here.
const npm = process.env.npm_execpath;
const siteBuild = () => spawnSync(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', 'build'], { cwd: work, encoding: 'utf8', env });
// Content the build refuses stops Astro itself, so the refusal checks skip the steps after it.
const nodeIn = (cwd, args) => new Promise((done) => {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  child.on('close', (status) => done({ status, ...output }));
});
// The artifact tests again, on this fixture site: they read what to expect from the content, so they must pass
// whatever the content is, an empty site included. The CLI, publish function and console guard tests read no
// content, and this copy holds neither the function nor the workflow; the article rules' tests read the real article
// and the build's own script, and the card drawing's only titles of their own; npm test runs them once.
const siteless = new Set(['admin.test.mjs', 'comments.test.mjs', 'console-publish.test.mjs', 'console-guard.test.mjs', 'console-guard-images.test.mjs', 'console-guard-articles.test.mjs', 'article-markdown.test.mjs', 'cards.test.mjs']);
const artifactTests = (label) => {
  const files = readdirSync(join(work, 'tests')).filter((name) => name.endsWith('.test.mjs') && !siteless.has(name)).map((name) => join('tests', name));
  const result = spawnSync(process.execPath, ['--test', ...files], { cwd: work, encoding: 'utf8', env });
  assert.equal(result.status, 0, `The artifact tests fail on ${label}:\n${result.stdout.slice(-6000)}${result.stderr}`);
};
// Replace the first match in a copied file and return a function that puts the file back.
const edit = (file, from, to) => {
  const before = readFileSync(file, 'utf8');
  assert.ok(typeof from === 'string' ? before.includes(from) : from.test(before), `${file} should contain ${from}`);
  writeFileSync(file, before.replace(from, to));
  return () => writeFileSync(file, before);
};
// Change a copied JSON file through a function and return a function that puts it back.
const editJson = (file, change) => {
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, `${JSON.stringify(change(JSON.parse(before)), null, 2)}\n`);
  return () => writeFileSync(file, before);
};
const dataFile = (name) => join(work, 'src/data', `${name}.json`);
try {
  for (const file of ['src', 'public', 'scripts', 'tests', 'package.json', 'astro.config.mjs', 'tsconfig.json']) cpSync(join(root, file), join(work, file), { recursive: true });
  // The packages, but not the checkout's Astro cache: the fixture builds neither read the real site's content
  // store nor leave theirs behind.
  linkNodeModules(root, work);
  // Keep these scenarios stable as real articles are added in the future.
  rmSync(join(work, 'src/content/blog'), { recursive: true });
  mkdirSync(join(work, 'src/content/blog'), { recursive: true });
  const post = (id, category, draft = false, date = '2026-02-01', tags = draft ? 'draft-only-tag' : 'fixture-tag', body = '') => {
    writeFileSync(join(work, 'src/content/blog', `${id}.md`), `---\ntitle: "${id}"\ndescription: "Integration fixture"\ndate: "${date}"\ncategory: ${category}\ntags: [${tags}]\ndraft: ${draft}\n---\n\n${id} integration fixture body.\n${body}`);
  };
  post('fixture-baseline', '技术', false, '2025-03-16');
  // fixture-tech-11 stays untranslated, so its extra tag exists in Chinese only.
  for (let i = 1; i <= 11; i++) post(`fixture-tech-${i}`, '技术', false, `2026-01-${String(i).padStart(2, '0')}`, i === 11 ? 'fixture-tag, zh-only-tag' : undefined);
  // Code does not count towards reading time: an indented ~~~ fence inside a list item and a
  // ```` fence that contains a shorter ``` one. Counted, their 600 words would make 3 minutes.
  const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  post('fixture-tech-1', '技术', false, '2026-01-01', undefined,
    `\n- A step\n\n  ~~~text\n  ${words(300)}\n  ~~~\n\n\`\`\`\`markdown\n\`\`\`js\n\`\`\`\n${words(300)}\n\`\`\`\`\n`);
  // Everything Markdown produces here must pass the build's article check: a code block with syntax colours, a
  // table with aligned columns, a task list, footnotes, a smaller heading, a rule, a quote and struck text.
  post('fixture-tech-2', '技术', false, '2026-01-02', undefined, [
    '', '## Markdown', '', '### Code', '', '```js', 'const answer = 42; // the answer', 'console.log(`${answer}`);', '```', '',
    '#### Lists', '', '3. three', '4. four', '   - nested', '', '- [x] done', '- [ ] open', '',
    '| Left | Centre | Right |', '|:-----|:------:|------:|', '| a | b | c |', '',
    '> A quote with ~~struck~~ text, `code` and a [link](https://example.com/ "Example").', '', '---', '',
    'A note[^note] and a line  ', 'break, then an [anchor](#markdown) and a [site link](/blog/).', '',
    '[^note]: The footnote, with a [link](mailto:someone@example.com).', '',
  ].join('\n'));
  // Tags named like utility pages must still reach the sitemap. fixture-life is translated, so its
  // tags need English addresses: plain lower-case words are their own.
  post('fixture-life', '生活', false, '2026-02-01', 'fixture-tag, search, not-found');
  post('fixture-book', '书评', false, '2025-06-01');
  // Post images in every accepted format get their real size and lazy loading from the build. The files carry
  // only a header with a non-square size, which is all the build reads; alt and title text contain '>'.
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const le = (n, bytes) => { const b = Buffer.alloc(bytes); b.writeUIntLE(n, 0, bytes); return b; };
  const png = (width, height) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from('IHDR'), u32(width), u32(height), Buffer.alloc(5)]);
  const fixtureImages = {
    'wide.png': [png(500, 300), 500, 300],
    'tall.gif': [Buffer.concat([Buffer.from('GIF89a'), le(120, 2), le(340, 2), Buffer.alloc(4)]), 120, 340],
    'wide.webp': [Buffer.concat([Buffer.from('RIFF'), le(24, 4), Buffer.from('WEBPVP8X'), le(10, 4), Buffer.alloc(4), le(639, 3), le(359, 3), Buffer.alloc(2)]), 640, 360],
    'wide.jpg': [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 200, 0x01, 0x2c]), Buffer.alloc(16)]), 300, 200],
    'wide.avif': [Buffer.concat([u32(16), Buffer.from('ftypavif'), u32(0), u32(20), Buffer.from('ispe'), u32(0), u32(720), u32(480)]), 720, 480],
    'wide.svg': [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"></svg>'), 800, 450],
  };
  mkdirSync(join(work, 'public/images/posts/fixture-life'), { recursive: true });
  for (const [name, [bytes]] of Object.entries(fixtureImages)) writeFileSync(join(work, 'public/images/posts/fixture-life', name), bytes);
  writeFileSync(join(work, 'src/content/blog/fixture-life.md'), readFileSync(join(work, 'src/content/blog/fixture-life.md'), 'utf8') + Object.keys(fixtureImages)
    .map((name) => name === 'wide.png' ? `\n![Wide A > B](/images/posts/fixture-life/${name})\n` : name === 'tall.gif' ? `\n![Tall](/images/posts/fixture-life/${name} "Title with > sign")\n` : `\n![${name}](/images/posts/fixture-life/${name})\n`).join(''));
  post('draft-never-publish', '技术', true);
  rmSync(join(work, 'src/content/en'), { recursive: true });
  mkdirSync(join(work, 'src/content/en'), { recursive: true });
  const translate = (id, draft = false) => writeFileSync(join(work, 'src/content/en', id + '.md'),
    '---\ntitle: "English ' + id + '"\ndescription: "Translated integration fixture"\ndraft: ' + draft + '\n---\n\nEnglish translated fixture body.\n');
  translate('fixture-baseline');
  translate('fixture-life');
  translate('fixture-book');
  translate('draft-never-publish'); // A published translation cannot expose a draft source.
  translate('orphan-translation'); // A translation without a source cannot become a page.
  translate('fixture-tech-11', true);

  // Data fixtures, added to whatever the real files hold. Each list gets entries of its own, so no check depends on
  // the real content, and a hidden entry that must not reach any page.
  const hiddenText = ['隐藏的示例视频', 'Hidden fixture video', 'hiddenVid01', '隐藏的小知识', 'Hidden fixture fact', '隐藏的目标', 'Hidden fixture goal'];
  writeFileSync(join(work, 'public/images/videos/fixture-video.png'), png(1280, 720));
  editJson(dataFile('videos'), (videos) => [...videos,
    { youtube: 'fixtureVid1', date: '2026-02-04', duration: '1:05', cover: '/images/videos/fixture-video.png', zh: { tag: '夹具', title: '示例视频' }, en: { tag: 'Fixture', title: 'Fixture video' } },
    { youtube: 'hiddenVid01', date: '2026-02-05', duration: '2:00', cover: '/images/videos/hidden.png', zh: { tag: '夹具', title: '隐藏的示例视频' }, en: { tag: 'Fixture', title: 'Hidden fixture video' }, hidden: true }]);
  const factIds = JSON.parse(readFileSync(dataFile('curiosities'), 'utf8')).map((entry) => entry.id);
  const fixtureFact = Math.max(0, ...factIds) + 1;
  editJson(dataFile('curiosities'), (facts) => [...facts,
    { id: fixtureFact, date: '2026-02-03', zh: { topic: '夹具', title: '示例小知识', body: '第一段。\n\n第二段。' }, en: { topic: 'Fixture', title: 'Fixture fact', body: 'One paragraph.\n\nAnother.' } },
    { id: fixtureFact + 1, date: '2026-02-03', zh: { topic: '夹具', title: '隐藏的小知识', body: '不应出现。' }, en: { topic: 'Fixture', title: 'Hidden fixture fact', body: 'Must not appear.' }, hidden: true }]);
  // The real List100 may link real articles, which this site does not have, so those links go. Three free IDs from
  // the top: one goal links a translated article, one an article whose translation is still a draft, one is hidden.
  const used = new Set(JSON.parse(readFileSync(dataFile('list100'), 'utf8')).map((item) => item.id));
  const [lifeId, techId, hiddenId] = Array.from({ length: 100 }, (_, index) => 100 - index).filter((id) => !used.has(id));
  editJson(dataFile('list100'), (items) => [...items.map(({ post: _link, ...item }) => item),
    { id: lifeId, status: 'done', title: { zh: '示例目标', en: 'Fixture goal' }, description: { zh: '示例说明', en: 'A fixture description' }, completed: '2026-02-02', post: 'fixture-life' },
    { id: techId, status: 'doing', title: { zh: '进行中的示例目标', en: 'Fixture goal in progress' }, post: 'fixture-tech-11' },
    { id: hiddenId, status: 'done', title: { zh: '隐藏的目标', en: 'Hidden fixture goal' }, hidden: true }]);

  // The console edits the profile, so the site must take any profile the rules accept: other texts, a new avatar with
  // no AVIF, and from one job to six. Every text holds markup characters and a closing script tag, which must reach
  // the pages, their meta tags, structured data and feeds as text.
  const avatarBytes = { jpg: jpeg(400, 400, 900), webp: webp(400, 400, { length: 700 }) };
  const avatarFiles = Object.fromEntries(Object.entries(avatarBytes).map(([type, bytes]) => [type, `/images/${avatarName(bytes, type)}`]));
  for (const [type, path] of Object.entries(avatarFiles)) writeFileSync(join(work, `public${path}`), avatarBytes[type]);
  const raw = `</script><x-raw a="1">'&`;
  const job = (index) => ({
    start: `20${10 + index}-0${index + 1}`, end: `20${11 + index}-0${index + 1}`,
    company: `夹具公司 </b><x-raw> ${index + 1}`, status: `"实习" & 'x' <x-raw>`, role: `</li></ol><x-raw> 角色 ${index + 1}`,
  });
  const fixtureProfile = {
    tagline: { zh: `</s><x-raw>"`, en: `</script><x-raw>"'&` },
    description: { zh: `${raw} 夹具简介`, en: `${raw} A fixture description` },
    motto: `${raw} motto`,
    personalLine: { zh: `</h1><x-raw>"'&`, en: `${raw} personal` },
    welcome: { zh: `</div><x-raw>"欢迎"`, en: `${raw} welcome` },
    intro: { zh: [`${raw} <!-- 注释 --> <iframe src="//evil.example"></iframe>`], en: [`${raw} <!-- note --> <iframe src="//evil.example"></iframe>`, `${raw} second`] },
    avatar: { ...avatarFiles, size: 400 },
    birth: '2001-02',
    experience: [job(0)],
  };
  editJson(dataFile('profile'), () => fixtureProfile);
  // The same for the works on the home pages and the Now pages, whose own content is the owner's (now.json may be
  // empty). One book links a translated article, one an article without a translation and one no article at all.
  const marked = (zh, en) => ({ zh: `${zh} </p><x-raw>`, en: `${en} </p><x-raw>"'&` });
  editJson(dataFile('built'), () => ['one', 'two'].map((name) => ({ title: marked('示例作品', `Work ${name}`), summary: marked('示例说明', 'A sample'), parts: name === 'one' ? [marked('示例', 'Sample')] : [], link: `https://example.com/${name}?a=1&b="2"` })));
  const shelved = (status, name, post) => ({ status, title: marked(`示例书名 ${name}`, `Sample book ${name}`), author: marked('示例作者', 'Sample author'), ...(name === 'D' ? {} : { note: marked('示例短评', 'A sample note') }), ...(post ? { post } : {}) });
  editJson(dataFile('now'), () => ({ updated: '2026-02', focus: [marked('示例近况', 'A sample focus'), marked('另一件', 'Another')],
    shelf: [shelved('finished', 'A', 'fixture-life'), shelved('reading', 'B', 'fixture-tech-11'), shelved('finished', 'C', 'no-such-post'), shelved('reading', 'D')] }));

  const build = siteBuild();
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const read = (path) => readFileSync(join(work, 'dist', path), 'utf8');
  // Inside a quoted attribute value `<` is only text to a browser, so those values are blanked, in start tags, before
  // looking for markup.
  const noValues = (html) => html.replace(/<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g, (tag) => tag.replace(/"[^"]*"|'[^']*'/g, '""'));
  const noRawText = () => {
    const walkAll = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walkAll(join(dir, entry.name)) : [join(dir, entry.name)]);
    for (const file of walkAll(join(work, 'dist')).filter((name) => /\.(?:html|xml)$/.test(name))) {
      const found = noValues(readFileSync(file, 'utf8')).match(/<\/?x-raw|<iframe|<!-- (?:注释|note)/i);
      assert.equal(found, null, `${file.slice(work.length)} carries profile text as markup: ${found?.input.slice(found.index - 200, found.index + 100)}`);
    }
    for (const page of ['en/index.html', 'zh/index.html']) {
      assert.match(read(page), /&lt;x-raw a=&quot;1&quot;&gt;/, `${page} shows the markup as text`);
      assert.doesNotMatch(read(page), /type="image\/avif"/, `${page}: a new avatar has no AVIF`);
    }
  };
  noRawText();
  const first = read('blog/index.html');
  assert.equal(rowCount(first), 14);
  assert.equal(existsSync(join(work, 'dist/blog/2/index.html')), false);
  assert.doesNotMatch(first, /class="pagination"|rel="next"|rel="prev"/);
  const lifePosition = first.indexOf('href="/blog/fixture-life/"');
  const techPosition = first.indexOf('href="/blog/fixture-tech-11/"');
  assert.ok(lifePosition >= 0 && techPosition > lifePosition, 'Posts should be newest first');
  assert.equal(rowCount(read('blog/category/tech/index.html')), 12);
  assert.equal(existsSync(join(work, 'dist/blog/category/tech/2/index.html')), false);
  assert.equal(rowCount(read('blog/category/life/index.html')), 1);
  // Every category in src/lib/categories.ts reaches its page with its label, in both locales.
  const book = read('blog/category/book-notes/index.html');
  assert.equal(rowCount(book), 1);
  assert.match(book, /href="\/blog\/fixture-book\/"/);
  assert.match(book, /class="post-category">书评</);
  assert.equal(existsSync(join(work, 'dist/blog/draft-never-publish')), false);
  assert.equal(existsSync(join(work, 'dist/tags/draft-only-tag')), false);
  for (const path of ['zh/index.html', 'blog/index.html', 'archive/index.html', 'tags/index.html', 'rss.xml', 'sitemap-0.xml']) assert.doesNotMatch(read(path), /draft-never-publish|draft-only-tag/);
  const article = read('blog/fixture-tech-11/index.html');
  assert.doesNotMatch(article, /fixture-life|fixture-tech-10|class="post-navigation"/);
  assert.equal((article.match(/返回文章列表/g) ?? []).length, 1);
  assert.equal(rowCount(read('en/blog/index.html')), 3);
  assert.equal(rowCount(read('en/blog/category/tech/index.html')), 1);
  assert.equal(rowCount(read('en/blog/category/life/index.html')), 1);
  const englishBook = read('en/blog/category/book-notes/index.html');
  assert.equal(rowCount(englishBook), 1);
  assert.match(englishBook, /href="\/en\/blog\/fixture-book\/"/);
  assert.match(englishBook, /class="post-category">Book reviews</);
  // The root serves the English home, so it lists the recent English posts like /en/: all three.
  assert.equal(rowCount(read('index.html')), 3);
  assert.equal(rowCount(read('en/index.html')), 3);
  for (const id of ['draft-never-publish','orphan-translation','fixture-tech-11']) {
    assert.equal(existsSync(join(work,'dist/en/blog',id)),false);
    for (const path of ['index.html','en/index.html','en/blog/index.html','en/archive/index.html','en/tags/index.html','en/rss.xml','sitemap-0.xml']) {
      if (path === 'sitemap-0.xml' && id === 'fixture-tech-11') continue;
      assert.ok(!read(path).includes(id), path + ' leaked ' + id);
    }
  }
  assert.doesNotMatch(read('blog/fixture-tech-11/index.html'), /hreflang="en"/);
  assert.match(read('blog/fixture-tech-11/index.html'), /暂时没有英文版本/);
  const englishArticle = read('en/blog/fixture-life/index.html');
  assert.doesNotMatch(englishArticle, /fixture-baseline|class="post-navigation"/);
  assert.equal((englishArticle.match(/Back to all posts/g) ?? []).length, 1);
  // Attributes are read quote-aware, so a tag broken by a '>' in its alt text cannot pass.
  const images = Object.fromEntries([...read('blog/fixture-life/index.html').matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)]
    .map(([tag]) => Object.fromEntries([...tag.matchAll(/\s([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])))
    .map((attributes) => [attributes.src, attributes]));
  for (const [name, [, width, height]] of Object.entries(fixtureImages)) {
    const image = images[`/images/posts/fixture-life/${name}`];
    assert.deepEqual([image?.width, image?.height, image?.loading, image?.decoding], [String(width), String(height), 'lazy', 'async'], name);
  }
  assert.match(images['/images/posts/fixture-life/wide.png'].alt, /^Wide A (?:>|&gt;) B$/);
  assert.match(images['/images/posts/fixture-life/tall.gif'].title, /^Title with (?:>|&gt;) sign$/);
  assert.ok(existsSync(join(work, 'dist/en/tags/fixture-tag/index.html')), 'English tag pages use English slugs');
  const visibleFacts = JSON.parse(readFileSync(dataFile('curiosities'), 'utf8')).filter(fact => !fact.hidden).length;
  const search = JSON.parse(read('pagefind/pagefind-entry.json'));
  assert.equal(search.languages['zh-cn'].page_count, 14 + visibleFacts);
  assert.equal(search.languages.en.page_count, 3 + visibleFacts);
  // After the whole build script, because the search pages load /pagefind/ files.
  checkLinks(join(work, 'dist'));
  // A tag carried only by untranslated posts has no English page to switch to.
  assert.ok(existsSync(join(work, 'dist/tags/zh-only-tag/index.html')));
  assert.equal(existsSync(join(work, 'dist/en/tags/zh-only-tag')), false);
  assert.doesNotMatch(read('tags/zh-only-tag/index.html'), /hreflang="en"/);
  assert.doesNotMatch(read('en/tags/index.html'), /zh-only-tag/);
  const codePost = read('blog/fixture-tech-1/index.html');
  assert.match(codePost, /约 1 分钟/, 'code blocks should not count towards reading time');
  assert.doesNotMatch(codePost, /约 [2-9]\d* 分钟/);
  // The Markdown fixture passed the article check with each of its constructs in place.
  const markdown = read('blog/fixture-tech-2/index.html');
  for (const construct of ['<pre class="astro-code', 'style="color:var(--astro-code-', '<th style="text-align: center">', 'class="contains-task-list"', 'data-footnotes', '<h4 id=', '<hr>', '<del>', '<ol start="3">']) {
    assert.ok(markdown.includes(construct), `the Markdown fixture should render ${construct}`);
  }
  // Utility pages leave the sitemap because they are noindex, not by name, so tag pages that share
  // their name stay listed.
  const sitemap = read('sitemap-0.xml');
  const listed = (path) => sitemap.includes(`<loc>https://kosatomoro.space${path}</loc>`);
  for (const path of ['/tags/search/', '/en/tags/search/', '/tags/not-found/', '/en/tags/not-found/']) assert.ok(listed(path), `the sitemap should list ${path}`);
  for (const path of ['/', '/search/', '/en/search/', '/not-found/', '/en/not-found/', '/ideas/admin/']) assert.ok(!listed(path), `the sitemap should leave out ${path}`);
  // List100 links an article in each locale only where that locale publishes it.
  const list = read('list-100/index.html');
  assert.match(list, /href="\/blog\/fixture-life\/"/);
  assert.match(list, /href="\/blog\/fixture-tech-11\/"/);
  const englishList = read('en/list-100/index.html');
  assert.match(englishList, /href="\/en\/blog\/fixture-life\/"/);
  assert.doesNotMatch(englishList, /fixture-tech-11/, 'the English List100 must not link an article whose translation is a draft');
  // Hidden entries reach no page, feed, index, script or stylesheet; their IDs stay taken (tested below).
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
  for (const file of walk(join(work, 'dist')).filter((name) => /\.(?:html|xml|json|txt|js|css)$/.test(name))) {
    const text = readFileSync(file, 'utf8');
    for (const hidden of hiddenText) assert.ok(!text.includes(hidden), `${file.slice(work.length)} shows the hidden fixture "${hidden}"`);
  }
  assert.match(read('curiosities/index.html'), /示例视频/, 'the visible fixture video is shown');
  assert.match(read('en/curiosities/index.html'), /Fixture fact/, 'the visible fixture fact is shown');
  artifactTests('the fixture site');

  // Content the build must refuse, each with a message that says what to fix. The builds take most of this script's
  // time, and verify makes the owner wait for it, so they run side by side, each in a copy of the site of its own
  // (with caches of its own, as compare-dist's two builds have).
  const refusals = [];
  const refuses = (label, change, message, check = false) => refusals.push({ label, change, message, check });
  async function runRefusals() {
    const site = work;
    const copies = refusals.map((refusal) => {
      const copy = mkdtempSync(join(tmpdir(), 'kosa-refusal-'));
      for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) cpSync(join(site, file), join(copy, file), { recursive: true });
      linkNodeModules(root, copy);
      work = copy;
      try { refusal.change(); } finally { work = site; }
      return { ...refusal, copy };
    });
    const results = [];
    let next = 0;
    const worker = async () => {
      while (next < copies.length) {
        const index = next++;
        const { copy, check } = copies[index];
        let result = await nodeIn(copy, ['node_modules/astro/bin/astro.mjs', 'build']);
        // The article check runs on Astro's output, so it needs a build that succeeded first.
        if (check && result.status === 0) result = await nodeIn(copy, ['scripts/check-article-html.mjs', 'dist']);
        results[index] = result;
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(copies.length, availableParallelism()) }, worker));
      copies.forEach(({ label, message }, index) => {
        const result = results[index];
        assert.notEqual(result.status, 0, `${label} should stop the build`);
        for (const expected of [message].flat()) assert.match(result.stdout + result.stderr, expected, `${label}: unexpected error output`);
      });
    } finally {
      for (const { copy } of copies) rmSync(copy, { recursive: true, force: true });
    }
  }
  const blogPath = (path) => join(work, 'src/content/blog', path);
  refuses('A tag containing #', () => {
    post('fixture-bad-tag', '技术', false, '2026-02-01', '"C#"');
    return () => rmSync(blogPath('fixture-bad-tag.md'));
  }, /标签不能包含/);
  refuses('A post with more than eight tags', () => {
    post('fixture-many-tags', '技术', false, '2026-02-01', 'a, b, c, d, e, f, g, h, i');
    return () => rmSync(blogPath('fixture-many-tags.md'));
  }, /标签不能超过 8 个/);
  refuses('A published post in a subfolder', () => {
    mkdirSync(blogPath('nested'));
    post('nested/deep', '技术');
    return () => rmSync(blogPath('nested'), { recursive: true });
  }, /Move src\/content\/blog\/nested\/deep\.md to the top level/);
  refuses('A post whose file name cannot be its address', () => {
    post('Fixture_Name', '技术');
    return () => rmSync(blogPath('Fixture_Name.md'));
  }, /Rename src\/content\/blog\/Fixture_Name\.md: an article's file name is its address/);
  refuses('Raw HTML and a javascript: link in an article', () => {
    post('fixture-raw-html', '技术', false, '2026-02-01', undefined,
      '\n# A second title\n\n<div style="position:fixed;inset:0">x</div>\n\n<p style="font-size:80px">big</p>\n\n<style>body{display:none}</style>\n\n<script>alert(1)</script>\n\nText <img src="/images/posts/fixture-raw-html/a.png" alt="a" onerror="alert(2)"> and [a link](javascript:alert(3)).\n\n<iframe src="https://example.com/"></iframe>\n');
    return () => rmSync(blogPath('fixture-raw-html.md'));
  }, [/Articles may contain only what Markdown produces/, /src\/content\/blog\/fixture-raw-html\.md: <div>/, /<style>/, /<script>/, /the style attribute on <p>/, /the onerror attribute on <img>/, /the link "javascript:alert\(3\)"/, /<iframe>/, /<h1>/], true);
  refuses('A fact on a day that does not exist', () => editJson(dataFile('curiosities'), (facts) => facts.map((fact) => fact.id === fixtureFact ? { ...fact, date: '2026-02-30' } : fact)),
    /needs a real YYYY-MM-DD date, got "2026-02-30"/);
  // A whole link pasted where the video's ID belongs would embed a player that cannot load.
  refuses('A video without its YouTube ID', () => editJson(dataFile('videos'), (videos) => videos.map((video) => video.youtube === 'fixtureVid1' ? { ...video, youtube: 'https://youtu.be/fixtureVid1' } : video)),
    /needs the 11-character YouTube ID from its link/);
  refuses('A List100 goal without its English title', () => editJson(dataFile('list100'), (items) => items.map((item) => item.id === techId ? { ...item, title: { zh: item.title.zh } } : item)),
    new RegExp(`List100 #${techId} needs an English title`));
  refuses('A List100 goal that reuses a hidden goal\'s ID', () => editJson(dataFile('list100'), (items) => [...items, { id: hiddenId, status: 'todo', title: { zh: '新目标', en: 'A new goal' } }]),
    /List100 IDs must be unique integers from 1 to 100/);
  refuses('A List100 link to a missing article', () => editJson(dataFile('list100'), (items) => items.map((item) => item.id === lifeId ? { ...item, post: 'no-such-post' } : item)),
    new RegExp(`List100 #${lifeId} links to "no-such-post", which is not a published post`));
  refuses('A personal line over its limit', () => editJson(dataFile('profile'), (profile) => ({ ...profile, personalLine: { ...profile.personalLine, zh: '长'.repeat(25) } })),
    /The profile \(src\/data\/profile\.json\) needs a Chinese personalLine in 24 characters or fewer, not 25/);
  // A tag on a translated post needs an English address of its own that keeps every character.
  const translatedPost = (id, tags) => {
    post(id, '技术', false, '2026-02-01', tags);
    translate(id);
    return () => { rmSync(blogPath(`${id}.md`)); rmSync(join(work, 'src/content/en', `${id}.md`)); };
  };
  refuses('A translated tag whose English address would drop characters', () => translatedPost('fixture-lossy-tag', 'C++'),
    /The tag "C\+\+" needs an English name and URL slug/);
  refuses('Two tags that share an English address', () => translatedPost('fixture-shared-tag', 'Fixture Tag'),
    /share the English address \/en\/tags\/fixture-tag\//);
  await runRefusals();

  // Six jobs, the most the rules allow, for the builds below.
  editJson(dataFile('profile'), (profile) => ({ ...profile, experience: Array.from({ length: 6 }, (_, index) => job(index)) }));
  // Taking articles offline never breaks the build: first every translation, then every article.
  for (const name of readdirSync(join(work, 'src/content/en'))) {
    const file = join(work, 'src/content/en', name);
    if (/^draft: false$/m.test(readFileSync(file, 'utf8'))) edit(file, /^draft: false$/m, 'draft: true');
  }
  const noTranslations = siteBuild();
  assert.equal(noTranslations.status, 0, noTranslations.stdout + noTranslations.stderr);
  assert.equal(JSON.parse(read('pagefind/pagefind-entry.json')).languages.en.page_count, visibleFacts, 'with no translation the English index contains only facts');
  assert.match(read('en/blog/index.html'), /class="empty-state"/);
  artifactTests('the fixture site with every translation offline');
  assert.equal((read('zh/index.html').match(/class="experience-period"/g) ?? []).length, 6, 'six jobs');
  noRawText();
  for (const name of readdirSync(join(work, 'src/content/blog'))) {
    const file = join(work, 'src/content/blog', name);
    if (/^draft: false$/m.test(readFileSync(file, 'utf8'))) edit(file, /^draft: false$/m, 'draft: true');
  }
  // Their List100 links go with them: a goal may only link a published article.
  editJson(dataFile('list100'), (items) => items.map(({ post: _link, ...item }) => item));
  // With no work and an empty now.json either: no section, and no way to the Now pages.
  editJson(dataFile('built'), () => []);
  editJson(dataFile('now'), () => ({ focus: [], shelf: [] }));
  // With all facts hidden as well, the index must be empty even though other pages remain.
  const savedFacts = readFileSync(dataFile('curiosities'));
  editJson(dataFile('curiosities'), facts => facts.map(fact => ({ ...fact, hidden: true })));
  const noArticles = siteBuild();
  assert.equal(noArticles.status, 0, noArticles.stdout + noArticles.stderr);
  assert.deepEqual(JSON.parse(read('pagefind/pagefind-entry.json')).languages, {}, 'with no article the search index is empty, not the whole site');
  assert.ok(existsSync(join(work, 'dist/pagefind/pagefind.js')), 'the search page still finds its script');
  assert.equal(rowCount(read('blog/index.html')), 0);
  assert.equal((read('rss.xml').match(/<item>/g) ?? []).length, 0);
  artifactTests('the fixture site with no published article, no work and nothing under Now');

  writeFileSync(dataFile('curiosities'), savedFacts);
  const resetArticles = () => {
    for (const folder of ['src/content/blog', 'src/content/en', 'public/images/posts']) { rmSync(join(work, folder), { recursive: true, force: true }); mkdirSync(join(work, folder), { recursive: true }); }
  };
  {
  // --- An article published from the console, then built with the longest content the rules allow ------------------
  // The publish function itself (supabase/functions/console-publish, from this checkout) on stand-ins for Supabase and
  // GitHub, whose main starts as this site's files: one publish adds an article with every construct, images of each
  // type, an English version and a new tag's English name, takes another article offline and deletes one that is
  // offline already. Its commit's files are then built beside the longest content the rules allow (one build for
  // both): three articles with every text at its limit in both languages (bodies of 60,000 and 120,000 characters),
  // the profile at every limit and a hundred goals with the longest titles and descriptions, in four-byte characters
  // drawn at random, which compress worst. The artifact tests, budgets and ceilings included, must pass; the new
  // article reaches every list, page, feed, index and structured data; the two others reach none.
  resetArticles();
  const article = (slug, { draft = false, title = slug, tags = '[fixture-tag]', category = '技术', date = '2026-03-01', body = `${slug} body.` } = {}) =>
    `---\ntitle: "${title}"\ndescription: "Integration fixture"\ndate: "${date}"\ncategory: ${category}\ntags: ${tags}\ndraft: ${draft}\n---\n\n${body}\n`;
  writeFileSync(blogPath('kept-post.md'), article('kept-post'));
  writeFileSync(blogPath('linked-post.md'), article('linked-post', { title: 'Soon offline', tags: '[soon-gone]' }));
  writeFileSync(blogPath('gone-post.md'), article('gone-post', { draft: true, title: 'Gone for good' }));
  mkdirSync(join(work, 'public/images/posts/gone-post'), { recursive: true });
  writeFileSync(join(work, 'public/images/posts/gone-post/figure.png'), png(40, 30));
  const walkFiles = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walkFiles(join(dir, entry.name)) : [join(dir, entry.name)]) : []);
  const tracked = () => Object.fromEntries(['src/content', 'src/data', 'public/images/posts'].flatMap((folder) => walkFiles(join(work, folder)))
    .map((file) => [relative(work, file), /\.(?:png|jpe?g|gif|webp|avif)$/.test(file) ? readFileSync(file) : readFileSync(file, 'utf8')]));
  const appKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const github = createGitHubStandIn({ repository: 'KosaTomoro/kosatomoro.github.io', appId: '42', publicKey: appKey.publicKey, files: tracked() });
  const db = createConsoleDatabase();
  const owner = (hours) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'owner', amr: [{ method: 'oauth', timestamp: Math.floor(Date.now() / 1000) - hours * 3600 }] })).toString('base64url')}.signature`;
  const token = owner(1);
  const supabase = async (url, init = {}) => {
    const reply = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/auth/v1/user') return reply(200, { id: 'owner' });
    if (url.pathname.startsWith('/storage/v1/')) {
      const answer = db.storage(init.method ?? 'GET', url.pathname, { owner: true, body: init.body ? JSON.parse(init.body) : undefined });
      return answer.bytes ? new Response(answer.bytes, { status: 200 }) : reply(answer.status, answer.body);
    }
    if (url.pathname === '/rest/v1/rpc/is_site_owner') return reply(200, true);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const answer = db.rpc(url.pathname.slice('/rest/v1/rpc/'.length), JSON.parse(init.body ?? '{}'));
      return reply(answer.status, answer.body);
    }
    return reply(200, db.select(url.pathname.slice('/rest/v1/'.length), url.searchParams).body);
  };
  const { createHandler } = await import(pathToFileURL(join(root, 'supabase/functions/console-publish/handler.ts')).href);
  const handler = createHandler({
    env: (name) => ({ SUPABASE_URL: 'https://supabase.test', SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_fixture"}', CONSOLE_GITHUB_APP_ID: '42', CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey })[name],
    fetch: (input, init) => { const url = new URL(typeof input === 'string' ? input : input.url); return url.origin === 'https://github.test' ? github.fetch(url.href, init) : supabase(url, init); },
    githubApi: 'https://github.test', log: () => {},
  });
  const call = async (body) => (await handler(new Request('https://supabase.test/functions/v1/console-publish', {
    method: 'POST', headers: { origin: 'https://kosatomoro.space', authorization: `Bearer ${token}`, apikey: 'sb_publishable_fixture', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))).json();
  const pictures = { webp: webp(800, 600, { length: 2000 }), jpg: jpeg(640, 480, 1800), gif: gif(40, 30, 600) };
  const names = Object.fromEntries(Object.entries(pictures).map(([type, bytes]) => [type, postImageName(bytes, type)]));
  for (const [type, bytes] of Object.entries(pictures)) db.uploads.set(`posts/console-fixture/${names[type]}`, { bytes, type: `image/${type === 'jpg' ? 'jpeg' : type}` });
  const fixture = {
    slug: 'console-fixture',
    zh: `---\ntitle: "控制台夹具"\ndescription: "从控制台发布的夹具文章。"\ndate: "2026-03-05"\ncategory: 生活\ntags:\n  - fixture-tag\n  - 控制台标签\ndraft: false\n---\n${fixtureBody('console-fixture', names, 'zh')}`,
    en: `---\ntitle: "Console fixture"\ndescription: "A fixture article published from the console."\ndraft: false\n---\n${fixtureBody('console-fixture', names, 'en')}`,
    tags: { 控制台标签: { name: 'Console tag', slug: 'console-tag' } },
  };
  const main = (slug) => ({ slug, zh: github.head().tree.get(`src/content/blog/${slug}.md`) ?? null, en: github.head().tree.get(`src/content/en/${slug}.md`) ?? null });
  const draft = (data, base) => db.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: 'article', p_key: data.slug, p_data: data, p_base: base, p_revision: null }).body;
  const linked = main('linked-post');
  const drafts = [draft(fixture, null), draft({ ...linked, zh: linked.zh.replace('draft: false', 'draft: true') }, linked), draft({ slug: 'gone-post', zh: null, en: null }, main('gone-post'))];
  const published = await call({ action: 'publish', publishId: crypto.randomUUID(), drafts: drafts.map(({ id, revision }) => ({ id, revision })) });
  assert.equal(published.ok, true, JSON.stringify(published));
  const commit = github.head();
  assert.match(commit.message, /^Publish from console: 3 changes\n\n- Article console-fixture: add\n- Article gone-post: delete\n- Article linked-post: take offline\n/);
  // The commit's files, as main has them now, written into this site.
  for (const path of commit.paths) {
    const value = commit.tree.get(path);
    if (value === undefined) rmSync(join(work, path), { force: true });
    else { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), value); }
  }
  assert.ok(!existsSync(join(work, 'public/images/posts/gone-post/figure.png')), 'the deleted article\'s folder went with it');
  // The longest content the rules allow, beside it.
  let seed = 7;
  const random = (count) => Array.from({ length: count }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return String.fromCodePoint(0x20000 + (seed % 42000)); }).join('');
  // Paragraphs of 398 characters and their blank line, `count` characters in all.
  const paragraphs = (count) => {
    const parts = [];
    for (let left = count; left > 0; left -= 400) parts.push(random(Math.min(398, left - (left > 398 ? 2 : 0))));
    return parts.join('\n\n');
  };
  const longTags = Array.from({ length: 8 }, () => random(20));
  const longNames = Object.fromEntries(longTags.map((tag, index) => [tag, { name: `${'N'.repeat(28)}${String(index).padStart(2, '0')}`, slug: `long-tag-${index}` }]));
  editJson(dataFile('tags'), (names) => ({ ...names, ...longNames }));
  for (const [index, slug] of ['longest-one', 'longest-two', 'longest-three'].entries()) {
    writeFileSync(blogPath(`${slug}.md`), `---\ntitle: "${random(60)}"\ndescription: "${random(140)}"\ndate: "2026-04-0${index + 1}"\ncategory: 技术\ntags:\n${longTags.map((tag) => `  - ${tag}`).join('\n')}\ndraft: false\n---\n\n${paragraphs(59_990)}\n`);
    writeFileSync(join(work, 'src/content/en', `${slug}.md`), `---\ntitle: "${random(120)}"\ndescription: "${random(300)}"\ndraft: false\n---\n\n${paragraphs(119_990)}\n`);
  }
  editJson(dataFile('list100'), () => Array.from({ length: 100 }, (_, index) => ({
    id: index + 1, status: ['done', 'doing', 'todo'][index % 3], title: { zh: random(50), en: random(160) }, description: { zh: random(200), en: random(400) },
    ...(index % 3 === 0 ? { completed: '2026-01-01' } : {}),
  })));
  editJson(dataFile('profile'), (profile) => ({
    ...profile, tagline: { zh: random(12), en: random(32) }, description: { zh: random(80), en: random(160) }, motto: random(60),
    personalLine: { zh: random(24), en: random(60) }, welcome: { zh: random(40), en: random(100) },
    intro: { zh: [random(240), random(240), random(240)], en: [random(600), random(600), random(600)] },
    experience: Array.from({ length: 6 }, (_, index) => ({ start: `20${10 + index}-01`, end: `20${10 + index}-12`, company: random(40), status: random(20), role: random(60) })),
  }));
  const both = (limit) => ({ zh: random(limit.zh), en: random(limit.en) });
  editJson(dataFile('built'), () => Array.from({ length: builtLimits.works }, (_, index) => ({
    title: both(builtLimits.title), summary: both(builtLimits.summary), parts: Array.from({ length: builtLimits.parts }, () => both(builtLimits.part)), link: `https://example.com/${index}`,
  })));
  const afterConsole = siteBuild();
  assert.equal(afterConsole.status, 0, afterConsole.stdout + afterConsole.stderr);
  artifactTests('the fixture site after a publish from the console, with the longest content the rules allow');
  for (const [path, needle] of [
    ['blog/index.html', 'href="/blog/console-fixture/"'], ['en/blog/index.html', 'href="/en/blog/console-fixture/"'],
    ['blog/category/life/index.html', 'href="/blog/console-fixture/"'], ['en/blog/category/life/index.html', 'href="/en/blog/console-fixture/"'],
    ['tags/控制台标签/index.html', 'href="/blog/console-fixture/"'], ['en/tags/console-tag/index.html', 'href="/en/blog/console-fixture/"'],
    ['archive/index.html', 'href="/blog/console-fixture/"'], ['en/archive/index.html', 'href="/en/blog/console-fixture/"'],
    ['rss.xml', 'https://kosatomoro.space/blog/console-fixture/'], ['en/rss.xml', 'https://kosatomoro.space/en/blog/console-fixture/'],
    ['sitemap-0.xml', '<loc>https://kosatomoro.space/blog/console-fixture/</loc>'], ['sitemap-0.xml', '<loc>https://kosatomoro.space/en/blog/console-fixture/</loc>'],
    ['blog/console-fixture/index.html', '"@type":"BlogPosting"'], ['en/blog/console-fixture/index.html', '"headline":"Console fixture"'],
  ]) assert.ok(read(path).includes(needle), `${path} should show the article published from the console (${needle})`);
  const page = read('blog/console-fixture/index.html');
  for (const construct of ['<pre class="astro-code', '<table>', 'class="contains-task-list"', 'data-footnotes', '<h4 id=', '<del>', '<blockquote>', `src="/images/posts/console-fixture/${names.gif}"`, 'loading="lazy"']) assert.ok(page.includes(construct), `the console's article shows ${construct}`);
  for (const type of Object.keys(names)) assert.ok(existsSync(join(work, 'dist/images/posts/console-fixture', names[type])), `its ${type} image is on the site`);
  const index = JSON.parse(read('pagefind/pagefind-entry.json'));
  assert.equal(index.languages['zh-cn'].page_count, 5 + visibleFacts, 'the search index holds the new article, the one kept, the three longest and visible facts');
  assert.equal(index.languages.en.page_count, 4 + visibleFacts, 'and their English versions');
  for (const file of walkFiles(join(work, 'dist')).filter((name) => /\.(?:html|xml|json)$/.test(name))) {
    const text = readFileSync(file, 'utf8');
    for (const gone of ['linked-post', 'Soon offline', 'soon-gone', 'gone-post', 'Gone for good']) assert.ok(!text.includes(gone), `${relative(work, file)} still shows "${gone}", which went offline or was deleted`);
  }
  const weigh = (path) => gzipSync(readFileSync(join(work, 'dist', path))).length;
  console.log(`The longest content: ${['blog/longest-one/index.html', 'en/blog/longest-one/index.html', 'en/list-100/index.html', 'index.html', 'zh/index.html', 'en/blog/index.html'].map((path) => `${path} ${weigh(path)} B gzip (HTML)`).join(', ')}.`);
  }

  console.log('Content integration passed: 14 Chinese and 3 English posts; every category, sorting, article return links, translation fallback, orphan/draft exclusion, image sizes, tag slugs, link and anchor integrity, separate search indexes, reading time without code, sitemap exclusions, List100 article links, Markdown that passes the article check, hidden entries that reach no page, the artifact tests on this site with all its articles, without translations and without articles, and refused tags, tag counts, subfolders, file names, raw HTML, impossible dates, videos without a YouTube ID, goals without English or reusing a hidden ID, missing List100 articles, an over-long profile line and tags without a usable English address; a fixture profile with a new avatar, one job and six, whose markup characters reach every page, feed and structured data as text; an article with every construct, its images and a new tag published through the publish function, with another taken offline and one deleted, built; and the longest content the rules allow within every budget and ceiling.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
