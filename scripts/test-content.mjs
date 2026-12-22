// Exercise the actual static routes using an isolated copy; never mutate real posts.
import { mkdtempSync, mkdirSync, cpSync, symlinkSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { checkLinks } from '../tests/links.mjs';

const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-content-test-'));
const rowCount = (html) => (html.match(/class="post-row"/g) ?? []).length;
const env = { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' };
// The project's own build script, so a step dropped from it (image sizing, Pagefind) fails here.
const npm = process.env.npm_execpath;
const siteBuild = () => spawnSync(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', 'build'], { cwd: work, encoding: 'utf8', env });
// Content the build refuses stops Astro itself, so the refusal checks skip the steps after it.
const astroBuild = () => spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], { cwd: work, encoding: 'utf8', env });
// Replace the first match in a copied file and return a function that puts the file back.
const edit = (file, from, to) => {
  const before = readFileSync(file, 'utf8');
  assert.ok(typeof from === 'string' ? before.includes(from) : from.test(before), `${file} should contain ${from}`);
  writeFileSync(file, before.replace(from, to));
  return () => writeFileSync(file, before);
};
try {
  for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json', 'pagefind.yml']) cpSync(join(root, file), join(work, file), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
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
  // Tags named like utility pages must still reach the sitemap. fixture-life is translated, so its
  // tags need English addresses: plain lower-case words are their own.
  post('fixture-life', '生活', false, '2026-02-01', 'fixture-tag, search, not-found');
  post('fixture-book', '书评', false, '2025-06-01');
  // Post images in every accepted format get their real size and lazy loading from the build. The files carry
  // only a header with a non-square size, which is all the build reads; alt and title text contain '>'.
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const le = (n, bytes) => { const b = Buffer.alloc(bytes); b.writeUIntLE(n, 0, bytes); return b; };
  const fixtureImages = {
    'wide.png': [Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from('IHDR'), u32(500), u32(300), Buffer.alloc(5)]), 500, 300],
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
  // The real List100 may link real articles, which this site does not have. Link two fixtures
  // instead: one translated, one whose translation is still a draft.
  const listFile = join(work, 'src/data/list100.ts');
  writeFileSync(listFile, readFileSync(listFile, 'utf8').replace(/\bpost:\s*(['"])[^'"]*\1,?/g, ''));
  edit(listFile, /\bid: 1,/, "id: 1, post: 'fixture-life',");
  edit(listFile, /\bid: 2,/, "id: 2, post: 'fixture-tech-11',");
  const build = siteBuild();
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const read = (path) => readFileSync(join(work, 'dist', path), 'utf8');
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
  const search = JSON.parse(read('pagefind/pagefind-entry.json'));
  assert.equal(search.languages['zh-cn'].page_count,14);
  assert.equal(search.languages.en.page_count,3);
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

  // Content the build must refuse, each with a message that says what to fix.
  const refuses = (label, change, message) => {
    const undo = change();
    try {
      const result = astroBuild();
      assert.notEqual(result.status, 0, `${label} should stop the build`);
      assert.match(result.stdout + result.stderr, message, `${label}: unexpected error output`);
    } finally { undo(); }
  };
  const blogPath = (path) => join(work, 'src/content/blog', path);
  refuses('A tag containing #', () => {
    post('fixture-bad-tag', '技术', false, '2026-02-01', '"C#"');
    return () => rmSync(blogPath('fixture-bad-tag.md'));
  }, /标签不能包含/);
  refuses('A published post in a subfolder', () => {
    mkdirSync(blogPath('nested'));
    post('nested/deep', '技术');
    return () => rmSync(blogPath('nested'), { recursive: true });
  }, /Move src\/content\/blog\/nested\/deep\.md to the top level/);
  refuses('A curiosity on a day that does not exist', () => edit(join(work, 'src/data/curiosities.ts'), /date: '\d{4}-\d{2}-\d{2}'/, "date: '2026-02-30'"),
    /needs a real YYYY-MM-DD date, got "2026-02-30"/);
  // A whole link pasted where the video's ID belongs would embed a player that cannot load.
  const videoFile = join(work, 'src/data/videos.ts');
  if (/youtube: '[\w-]{11}'/.test(readFileSync(videoFile, 'utf8'))) {
    refuses('A video without its YouTube ID', () => edit(videoFile, /youtube: '([\w-]{11})'/, "youtube: 'https://youtu.be/$1'"),
      /needs the 11-character YouTube ID from its link/);
  }
  refuses('A List100 link to a missing article', () => edit(listFile, "post: 'fixture-life'", "post: 'no-such-post'"),
    /List100 #1 links to "no-such-post", which is not a published post/);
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
  console.log('Content integration passed: 14 Chinese and 3 English posts; every category, sorting, article return links, translation fallback, orphan/draft exclusion, image sizes, tag slugs, link and anchor integrity, separate search indexes, reading time without code, sitemap exclusions, List100 article links, and refused tags, subfolders, impossible dates, videos without a YouTube ID, missing List100 articles and tags without a usable English address.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
