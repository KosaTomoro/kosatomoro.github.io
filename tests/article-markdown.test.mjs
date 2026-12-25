// The console's and the publish function's reading of articles (src/lib/article-markdown.ts, src/lib/article-files.ts),
// held to what the build does: the Markdown rendered as Sätteri, Astro's processor, renders it, on every construct the
// site allows (tests/article-markdown-cases.json and the fixture article below); every document the build's own check
// (scripts/check-article-html.mjs) would refuse, on thousands of random ones, refused here too; and the frontmatter read
// and written as the yaml package, Astro's parser, reads it, a file saved without a change kept byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { markdownToHtml } from 'satteri';
import { parseDocument } from 'yaml';
import { renderMarkdown } from '../src/lib/article-markdown.ts';
import { articleProblems, englishTag, newEnFile, newZhFile, readFile, setZhFields, zhFields } from '../src/lib/article-files.ts';
import { check } from '../scripts/check-article-html.mjs';
import { fixtureBody as fixture } from './article-fixture.mjs';

const satteri = async (markdown) => (await markdownToHtml(markdown, { features: { gfm: true, smartPunctuation: true } })).html;
// What Astro's Shiki step makes of Sätteri's plain code blocks (math blocks it leaves alone), to run the build's check.
const highlighted = (html) => html.replace(/<pre><code(?: class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g, (whole, language = '', code) => (language === 'math' ? whole
  : `<pre class="astro-code css-variables" style="background-color:var(--astro-code-background);color:var(--astro-code-foreground); overflow-x: auto;" tabindex="0" data-language="${/^[\w+#.-]+$/.test(language) ? language : 'plaintext'}"><code>${code.replace(/\n$/, '').split('\n').map((line) => `<span class="line">${line}</span>`).join('\n')}</code></pre>`));

// An article using every construct the site allows, in both languages (tests/article-fixture.mjs).
const images = { webp: '0123456789ab.webp', jpg: 'ba9876543210.jpg', gif: 'abcdefabcdef.gif' };
const fixtureBody = fixture('fixture-post', images, 'en');
const fixtureZh = fixture('fixture-post', images, 'zh');

test('the preview renders every construct the site allows as Sätteri does', async () => {
  const cases = [...JSON.parse(readFileSync('tests/article-markdown-cases.json', 'utf8')), fixtureBody, fixtureZh];
  for (const markdown of cases) {
    assert.equal(renderMarkdown(markdown, { plain: true }).html, await satteri(markdown), JSON.stringify(markdown));
  }
});

test('the site form: heading ids as Astro gives them, code in Shiki\'s wrapper, the fixture without problems', () => {
  const rendered = renderMarkdown(fixtureBody, { slug: 'fixture-post' });
  assert.deepEqual(rendered.headings.map((heading) => [heading.depth, heading.id]), [[2, 'a-second-level-heading'], [3, 'a-third-level-heading'], [4, 'a-fourth-level-heading']]);
  const chinese = renderMarkdown(fixtureZh, { slug: 'fixture-post' });
  assert.deepEqual(chinese.headings.map((heading) => heading.id), ['二级标题', '三级标题', '四级标题']);
  assert.deepEqual(chinese.problems, [], 'the Chinese fixture too');
  assert.match(rendered.html, /<pre class="astro-code css-variables" [^>]*data-language="js"><code><span class="line">const answer = 42;<\/span>/);
  assert.deepEqual(rendered.problems, [], 'the fixture is all allowed Markdown');
  assert.equal(rendered.footnotes, 2);
  assert.deepEqual(check(rendered.html, 'fixture-post'), [], 'and the build\'s check accepts what the preview shows');
  const same = renderMarkdown('## 中文 标题\n\n## 中文 标题\n\n## Héllo, *World*!', { slug: 'x' });
  assert.deepEqual(same.headings.map((heading) => heading.id), ['中文-标题', '中文-标题-1', 'héllo-world'], 'github-slugger, as Astro uses it');
});

test('the build\'s check takes task lists of every kind, and a checkbox nowhere else', () => {
  const accepted = [
    '<ul class="contains-task-list">\n<li class="task-list-item"><input type="checkbox" disabled> a</li>\n</ul>',
    '<ol class="contains-task-list" start="2">\n<li class="task-list-item"><input type="checkbox" checked disabled> a</li>\n</ol>',
    '<ul class="contains-task-list">\n<li class="task-list-item">\n<p><input type="checkbox" disabled> a</p>\n</li>\n</ul>',
  ];
  for (const html of accepted) assert.deepEqual(check(html, 's'), [], html);
  const refused = [
    '<ul>\n<li><input type="checkbox" disabled> a</li>\n</ul>',
    '<p><input type="checkbox" disabled></p>',
    '<ul class="contains-task-list">\n<li class="task-list-item"><blockquote><p><input type="checkbox" disabled></p></blockquote></li>\n</ul>',
    '<ul class="contains-task-list">\n<li class="task-list-item"><input type="text"> a</li>\n</ul>',
    '<ul class="contains-task-list">\n<li class="task-list-item"><input type="checkbox" onclick="x"> a</li>\n</ul>',
    '<ol class="list">\n<li>a</li>\n</ol>',
  ];
  for (const html of refused) assert.ok(check(html, 's').length > 0, html);
});

// Random documents from pieces of Markdown, raw HTML included: whatever the build would refuse in Sätteri's rendering,
// the console's check refuses too, with a line.
function documents(seed, count) {
  let state = seed;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const words = ['a', 'foo', '中文', "it's", '"q"', '--', '...', 'www.x.com', 'https://e.com/p', 'a@b.co', '&amp;', '&copy;', '\\*', '1.', '+', '#', '|', '!', '(', ')', '[', ']', '`', '*', '**', '_', '~~', '<', '>', '&', '\\', '😀'];
  const html = ['<b>', '</b>', '<div>', '<!-- c -->', '<span class="x">', '<img src=x onerror=y>', '<a href="javascript:x">', '<?p?>', '<!X>', '<![CDATA[x]]>', '<script>', '<style>'];
  const inline = () => Array.from({ length: 1 + Math.floor(random() * 6) }, () => {
    const r = random();
    if (r < 0.35) return pick(words);
    if (r < 0.45) return `*${pick(words)}*`;
    if (r < 0.52) return `\`${pick(words)}\``;
    if (r < 0.62) return `[${pick(words)}](${pick(['/a', 'https://e.com', '#x', 'rel.html', 'javascript:x', '</a b>', 'mailto:a@b.c', 'jav&#97;script:x', 'https://a.com/中', '//e.com/x', '/\\\\e.com', 'https://e.com/&bogus;', 'https&colon;//e.com'])})`;
    if (r < 0.70) return `![${pick(['', 'alt', '*a*'])}](${pick(['/images/posts/s/a.webp', '/images/x.png', 'https://e.com/a.png', '/images/posts/s/../a.png', '/images/posts/s/a.svg?x'])})`;
    if (r < 0.74) return `[^${pick(['1', 'n', '注'])}]`;
    if (r < 0.78) return `<${pick(['https://e.com', 'a@b.co', 'javascript:x', 'b', '/x'])}>`;
    if (r < 0.86) return pick(html);
    return pick(words);
  }).join(pick([' ', '', '  ']));
  const block = (depth = 0) => {
    const r = random();
    if (r < 0.25) return inline() + (random() < 0.3 ? `\n${inline()}` : '');
    if (r < 0.32) return `${'#'.repeat(1 + Math.floor(random() * 6))} ${inline()}`;
    if (r < 0.38) return `\`\`\`${pick(['', 'js', 'math', '中'])}\n${inline()}\n\`\`\``;
    if (r < 0.40) return `    ${inline()}`;
    if (r < 0.48 && depth < 2) return block(depth + 1).split('\n').map((line) => `> ${line}`).join('\n');
    if (r < 0.62 && depth < 2) return Array.from({ length: 1 + Math.floor(random() * 3) }, (_, index) => `${random() < 0.4 ? `${index + 1}.` : '-'} ${random() < 0.2 ? '[ ] ' : ''}${block(depth + 1).split('\n').join('\n   ')}`).join(random() < 0.3 ? '\n\n' : '\n');
    if (r < 0.70) return `| ${inline().replace(/\|/g, '')} | b |\n|---|:-:|\n| ${inline().replace(/\|/g, '')} | c |`;
    if (r < 0.76) return `[^${pick(['1', 'n', '注'])}]: ${inline()}`;
    if (r < 0.80) return `[${pick(['r', 'R'])}]: ${pick(['/x', 'https://e.com', 'javascript:y'])}`;
    if (r < 0.88) return pick(['<div>\nx\n</div>', '<!-- c -->', '<script>\nx\n</script>', '<b>x</b>', '  <p>', '<?x?>']);
    return inline();
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 5) }, () => block()).join(pick(['\n\n', '\n'])));
}

test('whatever the build would refuse, the console refuses too, with a line: 2,000 random documents', async () => {
  let refusedByBuild = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    for (const markdown of documents(seed, 400)) {
      const html = await satteri(markdown);
      const buildRefuses = check(highlighted(html), 's').length > 0 || /<h[156][\s>]/.test(html);
      const mine = renderMarkdown(markdown, { slug: 's' });
      if (buildRefuses) {
        refusedByBuild += 1;
        assert.ok(mine.problems.length > 0, `the build refuses, the console accepted: ${JSON.stringify(markdown)}`);
        assert.ok(mine.problems.every((problem) => Number.isInteger(problem.line) && problem.line >= 1), 'each problem names its line');
      }
    }
  }
  assert.ok(refusedByBuild > 500, `the random documents exercise the refusals (${refusedByBuild})`);
});

test('a file saved without a change stays byte for byte; one field changed rewrites only its lines', () => {
  for (const path of ['src/content/blog/what-i-learned-under-pressure.md', 'templates/post.md']) {
    const text = readFileSync(path, 'utf8');
    const parsed = readFile(text);
    assert.ok(parsed.ok, path);
    assert.equal(setZhFields(parsed.file, zhFields(parsed.file).fields, parsed.file.body), text, `${path} unchanged`);
    const edited = setZhFields(parsed.file, { ...zhFields(parsed.file).fields, description: 'A new: description #1' }, parsed.file.body);
    const before = text.split('\n');
    const changed = edited.split('\n').filter((line, index) => line !== before[index]);
    assert.deepEqual(changed, ['description: "A new: description #1"'], path);
  }
});

test('what the frontmatter says is what the build reads, for values a title, a tag or a date could hold', () => {
  const astro = (front) => parseDocument(front, { customTags: ['timestamp'], merge: true, schema: 'core' }).toJS();
  const samples = ['plain', 'a: b', 'a #b', '#x', '- x', '"q"', "it's", 'true', 'null', '123', '1e3', '2026-01-01', 'tab\tx', 'line\u2028sep',
    '中文：冒号', 'x:y', '[a]', '{a}', '@x', '`x', 'a\\b', '😀', 'yes', 'on', '0x1F', '.inf', '~', 'a,b', '  spaced  ', '\u0007bell'];
  for (const value of samples) {
    const tag = value.replace(/[/\\#?%]/g, '').trim() || 't';
    const text = newZhFile({ title: value, description: value, date: '2026-01-02', updated: '2026-02-03', category: '技术', tags: [tag], draft: false }, '\nbody\n');
    const front = text.slice(4, text.indexOf('\n---\n'));
    const read = readFile(text);
    assert.ok(read.ok, JSON.stringify(value));
    const mine = zhFields(read.file).fields;
    const theirs = astro(front);
    assert.deepEqual([mine.title, mine.description, mine.date, mine.updated, mine.tags], [theirs.title, theirs.description, theirs.date, theirs.updated, theirs.tags.map((item) => item.trim())], JSON.stringify(value));
  }
  // A frontmatter this module cannot read safely is refused rather than read differently from the build.
  for (const front of ['title: |\n  folded', 'title: &a x', 'title: "x" # comment', 'tags:\n  - a\n   - b', 'title: x\ntitle: y', ' title: x', 'title: [a, b']) {
    assert.equal(readFile(`---\n${front}\n---\n\nText\n`).ok, false, front);
  }
});

test('an English version is whole or offline, with as many headings as the Chinese one, and English names for its tags', () => {
  const zh = newZhFile({ title: '标题', description: '简介', date: '2026-01-02', updated: null, category: '技术', tags: ['中文标签', 'AI'], draft: false }, '\n正文。\n\n## 小标题\n\n正文[^1]。\n\n[^1]: 脚注。\n');
  const en = (body) => newEnFile({ title: 'Title', description: 'About', draft: false }, body);
  const context = { published: new Set(), translated: new Set(), tags: new Set(), englishTags: new Set(), images: new Set() };
  const codes = (article) => articleProblems(article, context, {}).map((problem) => problem.code);
  assert.deepEqual(codes({ slug: 'post', zh, en: en('\nText.\n\n## Heading\n\nText[^1].\n\n[^1]: Note.\n') }), ['tag_name'], 'the Chinese tag needs an English name');
  assert.deepEqual(codes({ slug: 'post', zh, en: en('\nText.\n\n## Heading\n\nText[^1].\n\n[^1]: Note.\n'), tags: { 中文标签: { name: 'Chinese tag', slug: 'chinese-tag' } } }), []);
  assert.deepEqual(codes({ slug: 'post', zh, en: en('\nText without the heading or the note.\n'), tags: { 中文标签: { name: 'Chinese tag', slug: 'chinese-tag' } } }), ['headings']);
  assert.deepEqual(codes({ slug: 'post', zh, en: en('\nText.\n\n## Heading\n\nText without the note.\n'), tags: { 中文标签: { name: 'Chinese tag', slug: 'chinese-tag' } } }), ['headings'], 'the footnotes\' hidden heading counts on its own');
  assert.deepEqual(englishTag('AI', {}), { name: 'AI', slug: 'ai' });
  assert.equal(englishTag('C++', {}), null, 'a tag whose address would drop characters needs a name');
});
