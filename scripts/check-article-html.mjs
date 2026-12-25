// Articles are Markdown, and Astro passes any HTML written in a Markdown file through to the page unchanged: a
// <style> or an inline style could restyle the whole page, and a <script>, an onerror or a javascript: link would run.
// After the build this reads the body of every article page (the .prose block, before anything else touches it) and
// accepts only what Markdown itself produces here: paragraphs, h2 to h4, lists and task lists, quotes, rules, tables,
// code blocks with their syntax colours, images from the article's own /images/posts/<slug>/ folder, links to web,
// mail, site or in-page addresses, and footnotes. Anything else stops the build, with every problem listed.
// Usage: node scripts/check-article-html.mjs [dist directory, default ./dist]
// tests/article-markdown.test.mjs imports check() to hold the console's own Markdown checks to this one.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);

// Attribute values arrive HTML-encoded; a browser decodes them before it follows a link, so the check does too.
const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', sol: '/', bsol: '\\', period: '.', num: '#' };
const decode = (value) => value
  .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#(\d+);?/g, (_, digits) => String.fromCodePoint(Number(digits)))
  .replace(/&([a-z]+);/gi, (entity, name) => named[name.toLowerCase()] ?? entity);

function linkProblem(raw) {
  const value = decode(raw);
  if (/&[a-z]+;/i.test(value)) return 'uses an encoded character the check cannot read';
  const plain = value.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
  if (/^(?:https?:\/\/|mailto:)/.test(plain) || plain.startsWith('#')) return '';
  if (plain.startsWith('/') && !/^\/[/\\]/.test(plain)) return '';
  return 'is not a web (https:, http:), mail (mailto:), site (/…) or in-page (#…) address';
}

const shikiColour = /^(?:color|background-color):var\(--astro-code-[a-z-]+\)$/;
const tokenStyle = (declaration) => shikiColour.test(declaration) || /^(?:font-style:italic|font-weight:bold|text-decoration:(?:underline|line-through|underline line-through))$/.test(declaration);
const blockStyle = (declaration) => shikiColour.test(declaration) || declaration === 'overflow-x:auto';
/** True when every declaration of a style attribute passes `allowed` (spaces around : and ; are ignored). */
const styleOf = (value, allowed) => value.split(';').map((part) => part.trim().replace(/\s*:\s*/, ':')).filter(Boolean).every(allowed);

// For each element Markdown produces: the attributes it may carry and what their values may be. A function receives
// the value and the open elements, and returns true when the attribute is fine where it stands.
const any = () => true;
const empty = (value) => value === '';
const elements = {
  p: {}, strong: {}, em: {}, del: {}, br: {}, hr: {}, blockquote: {}, table: {}, thead: {}, tbody: {}, tr: {}, sup: {},
  h2: { id: any, class: (value, open) => value === 'sr-only' && open.includes('section') },
  h3: { id: any },
  h4: { id: any },
  ul: { class: (value) => value === 'contains-task-list' },
  ol: { start: (value) => /^\d+$/.test(value), class: (value) => value === 'contains-task-list' },
  li: { class: (value) => value === 'task-list-item', id: (value, open) => /^user-content-fn-[\w-]+$/.test(value) && open.includes('section') },
  input: { type: (value, _open, element) => value === 'checkbox' && element.inTask, checked: empty, disabled: empty },
  th: { style: (value) => /^text-align:\s*(?:left|center|right);?$/.test(value) },
  td: { style: (value) => /^text-align:\s*(?:left|center|right);?$/.test(value) },
  a: {
    href: any, title: any,
    id: (value) => /^user-content-fnref-[\w-]+$/.test(value),
    'data-footnote-ref': empty, 'aria-describedby': (value) => value === 'footnote-label',
    'data-footnote-backref': empty, 'aria-label': (value) => /^Back to reference [\w-]+$/.test(value), class: (value) => value === 'data-footnote-backref',
  },
  img: { src: any, alt: any, title: any },
  section: { 'data-footnotes': empty, class: (value) => value === 'footnotes' },
  pre: {
    class: (value) => /^astro-code(?: [\w-]+)*$/.test(value), style: (value) => styleOf(value, blockStyle),
    tabindex: (value) => value === '0', 'data-language': (value) => /^[\w+#.-]*$/.test(value),
  },
  code: {},
  span: { class: (value, open) => value === 'line' && open.includes('pre'), style: (value, open) => open.includes('pre') && styleOf(value, tokenStyle) },
};
const voids = new Set(['br', 'hr', 'img', 'input']);
const token = /<!--[\s\S]*?(?:-->|$)|<![^>]*>?|<\/?([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
const attribute = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export function check(body, slug) {
  const problems = [];
  const open = []; // names of the elements open at this point, outermost first
  const classes = []; // their class attributes, in the same order
  const refused = new Set(); // elements already reported, so their closing tags add nothing
  for (let at = body.indexOf('<'); at !== -1; at = body.indexOf('<', at + 1)) {
    token.lastIndex = at;
    const match = token.exec(body);
    if (!match) {
      if (/[A-Za-z/!?]/.test(body[at + 1] ?? '')) problems.push(`an unfinished tag: ${JSON.stringify(body.slice(at, at + 40))}`);
      continue;
    }
    const [whole, rawName, attributes = ''] = match;
    at += whole.length - 1;
    if (!rawName) { problems.push(whole.startsWith('<!--') ? 'an HTML comment' : `${JSON.stringify(whole.slice(0, 40))}`); continue; }
    const name = rawName.toLowerCase();
    const rules = elements[name];
    if (whole.startsWith('</')) {
      const index = open.lastIndexOf(name);
      if (!rules || index === -1) { if (!refused.has(name)) problems.push(`</${name}>`); }
      else { open.length = index; classes.length = index; }
      continue;
    }
    if (!rules) { problems.push(`<${name}>`); refused.add(name); continue; }
    // A task list's checkbox sits in its item, or in the item's first paragraph when the list has blank lines between items.
    const element = { inTask: classes.at(-1) === 'task-list-item' || (open.at(-1) === 'p' && classes.at(-2) === 'task-list-item') };
    let elementClass = '';
    for (const [, key, double, single, bare] of attributes.matchAll(attribute)) {
      const attr = key.toLowerCase();
      const value = double ?? single ?? bare ?? '';
      const allowed = Object.hasOwn(rules, attr) && rules[attr](value, open, element);
      if (!allowed) { problems.push(`the ${attr} attribute on <${name}>${attr === 'style' || attr.startsWith('on') ? '' : ` (${JSON.stringify(value.slice(0, 60))})`}`); continue; }
      if (attr === 'class') elementClass = value;
      if (attr === 'href') { const problem = linkProblem(value); if (problem) problems.push(`the link ${JSON.stringify(value.slice(0, 80))}, which ${problem}`); }
      if (name === 'img' && attr === 'src') {
        const path = decode(value);
        if (!path.startsWith(`/images/posts/${slug}/`) || /(?:^|\/)\.\.?(?:\/|$)|[?#\\]/.test(path) || !/\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(path)) {
          problems.push(`the image ${JSON.stringify(value)}: article images belong under /images/posts/${slug}/ (PNG, JPEG, GIF, WebP, AVIF or SVG)`);
        }
      }
      if (name === 'img' && attr === 'alt' && !value.trim()) problems.push(`an image without alternative text (write it between the brackets: ![…](…))`);
    }
    if (name === 'img' && !/\salt\s*=/.test(attributes)) problems.push('an image without alternative text');
    // Markdown makes these only in one place each: a <span> in a code block, a checkbox in a task-list item and a
    // <section> around the footnotes.
    if (name === 'span' && !open.includes('pre')) problems.push('<span> outside a code block');
    if (name === 'input' && !(/\stype\s*=\s*"checkbox"/.test(attributes) && element.inTask)) problems.push('<input> outside a task list');
    if (name === 'section' && elementClass !== 'footnotes') problems.push('<section> other than the footnotes');
    if (!voids.has(name) && !whole.endsWith('/>')) { open.push(name); classes.push(elementClass); }
  }
  return problems;
}

// Run as a script (the build's step), it checks every article page in the dist folder.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? 'dist');
  const pages = walk(dist).filter((file) => /^(?:en[\\/])?blog[\\/][^\\/]+[\\/]index\.html$/.test(relative(dist, file)) && !relative(dist, file).split(sep).includes('category'));
  const report = [];
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    const where = relative(dist, file).split(sep).join('/');
    const english = where.startsWith('en/');
    const slug = where.split('/').at(english ? 2 : 1);
    const source = `src/content/${english ? 'en' : 'blog'}/${slug}.md`;
    const start = html.indexOf('<div class="prose"');
    const end = html.lastIndexOf('<div class="article-bottom"');
    if (start === -1 || end === -1 || html.indexOf('<div class="article-bottom"') !== end) {
      report.push(`${where}: cannot find the article body exactly once; ${source} may contain HTML that closes it early.`);
      continue;
    }
    const opening = html.indexOf('>', start) + 1;
    const body = html.slice(opening, end).replace(/<\/div>\s*$/, '');
    for (const problem of [...new Set(check(body, slug))]) report.push(`${source}: ${problem}`);
  }

  if (report.length) {
    console.error(`Articles may contain only what Markdown produces. Write Markdown, not HTML: raw tags, inline styles, scripts, iframes, event handlers and javascript: links are refused.\n${report.map((line) => `  ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Checked the body of ${pages.length} article page${pages.length === 1 ? '' : 's'}: Markdown only.`);
}
