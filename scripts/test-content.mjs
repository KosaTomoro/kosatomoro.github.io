// Exercise the actual static routes using an isolated copy; never mutate real posts.
import { mkdtempSync, mkdirSync, cpSync, symlinkSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-content-test-'));
const rowCount = (html) => (html.match(/class="post-row"/g) ?? []).length;
try {
  for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json', 'pagefind.yml']) cpSync(join(root, file), join(work, file), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  // Keep these scenarios stable as real articles are added in the future.
  rmSync(join(work, 'src/content/blog'), { recursive: true });
  mkdirSync(join(work, 'src/content/blog'), { recursive: true });
  const post = (id, category, draft = false, date = '2026-02-01') => {
    writeFileSync(join(work, 'src/content/blog', `${id}.md`), `---\ntitle: "${id}"\ndescription: "Integration fixture"\ndate: "${date}"\ncategory: ${category}\ntags: [${draft ? 'draft-only-tag' : 'fixture-tag'}]\ndraft: ${draft}\n---\n\n${id} integration fixture body.\n`);
  };
  post('fixture-baseline', '技术', false, '2025-03-16');
  for (let i = 1; i <= 11; i++) post(`fixture-tech-${i}`, '技术', false, `2026-01-${String(i).padStart(2, '0')}`);
  post('fixture-life', '生活');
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
  translate('draft-never-publish'); // A published translation cannot expose a draft source.
  translate('orphan-translation'); // A translation without a source cannot become a page.
  translate('fixture-tech-11', true);
  // The project's own build script, so a step dropped from it (image sizing, Pagefind) fails here.
  const npm = process.env.npm_execpath;
  const build = spawnSync(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', 'build'], { cwd: work, encoding: 'utf8', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const read = (path) => readFileSync(join(work, 'dist', path), 'utf8');
  const first = read('blog/index.html');
  assert.equal(rowCount(first), 13);
  assert.equal(existsSync(join(work, 'dist/blog/2/index.html')), false);
  assert.doesNotMatch(first, /class="pagination"|rel="next"|rel="prev"/);
  const lifePosition = first.indexOf('href="/blog/fixture-life/"');
  const techPosition = first.indexOf('href="/blog/fixture-tech-11/"');
  assert.ok(lifePosition >= 0 && techPosition > lifePosition, 'Posts should be newest first');
  assert.equal(rowCount(read('blog/category/tech/index.html')), 12);
  assert.equal(existsSync(join(work, 'dist/blog/category/tech/2/index.html')), false);
  assert.equal(rowCount(read('blog/category/life/index.html')), 1);
  assert.equal(existsSync(join(work, 'dist/blog/draft-never-publish')), false);
  assert.equal(existsSync(join(work, 'dist/tags/draft-only-tag')), false);
  for (const path of ['zh/index.html', 'blog/index.html', 'archive/index.html', 'tags/index.html', 'rss.xml', 'sitemap-0.xml']) assert.doesNotMatch(read(path), /draft-never-publish|draft-only-tag/);
  const article = read('blog/fixture-tech-11/index.html');
  assert.doesNotMatch(article, /fixture-life|fixture-tech-10|class="post-navigation"/);
  assert.equal((article.match(/← 返回文章列表/g) ?? []).length, 1);
  assert.equal(rowCount(read('en/blog/index.html')), 2);
  assert.equal(rowCount(read('en/blog/category/tech/index.html')), 1);
  assert.equal(rowCount(read('en/blog/category/life/index.html')), 1);
  // The root serves the English home, so it lists the published English posts like /en/.
  assert.equal(rowCount(read('index.html')), 2);
  assert.equal(rowCount(read('en/index.html')), 2);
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
  assert.equal((englishArticle.match(/← Back to all posts/g) ?? []).length, 1);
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
  assert.equal(search.languages['zh-cn'].page_count,13);
  assert.equal(search.languages.en.page_count,2);
  console.log('Content integration passed: 13 Chinese and 2 English posts; sorting, article return links, translation fallback, orphan/draft exclusion, image sizes, tag slugs, and separate search indexes.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
