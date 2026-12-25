import { repository, site } from '../../src/config.ts';
import { monthLabel } from '../../src/lib/content-schema.ts';
import { categories } from '../../src/lib/categories.ts';
import { englishTag, readArticle } from '../../src/lib/article-files.ts';
import { renderMarkdown } from '../../src/lib/article-markdown.ts';
import { deployed, readLive, readProgress } from '../../src/lib/console-github.ts';
import { kindPaths } from '../../supabase/functions/console-publish/config.ts';
import { articlePaths } from '../../supabase/functions/console-publish/articles.ts';
import { same, keyOf } from './content.mjs';
import { digest } from './images.mjs';

const sha = /^[a-f0-9]{40}$/;
const page = '/ideas/admin/index.html';
const compact = text => text.replace(/\s+/g, ' ').trim();
const decodeText = text => text
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, digits) => String.fromCodePoint(Number(digits)))
  .replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const visible = html => compact(decodeText(html.replace(/<[^>]*>/g, '')));

async function read(url, headers) {
  const response = await fetch(url, { headers, cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('public_read');
  return response;
}

async function containsCommit(oid, live) {
  if (oid === live) return true;
  const result = await read('https://api.github.com/repos/' + repository + '/compare/' + oid + '...' + live + '?per_page=1');
  const comparison = await result.json();
  return comparison.status === 'ahead' && comparison.merge_base_commit?.sha === oid;
}

// A newer Pages build may have superseded this publish. Match the exact item,
// not just a title that might still appear elsewhere on the page.
async function matchSource(live, { kind, key, after }) {
  // The raw host can cache an error for one file for a while; GitHub's API then serves it, at one anonymous request.
  const source = path => read('https://raw.githubusercontent.com/' + repository + '/' + live + '/' + path)
    .catch(() => read('https://api.github.com/repos/' + repository + '/contents/' + path + '?ref=' + live,
      { accept: 'application/vnd.github.raw+json' }));
  if (kind === 'article') {
    const paths = articlePaths(key);
    for (const lang of ['zh', 'en']) {
      if (after[lang] && await (await source(paths[lang])).text() !== after[lang]) return null;
    }
    const names = after.en ? await (await source('src/data/tags.json')).json() : {};
    if (!Object.entries(after.tags ?? {}).every(([tag, value]) => same(value, englishTag(tag, names)))) return null;
    return { names };
  }
  const file = await (await source(kindPaths[kind])).json();
  const item = kind === 'profile' ? file : file.find(row => keyOf(kind, row) === key);
  return same(item, after) ? {} : null;
}

function listMatches(kind, item, lang, html) {
  const cls = { list100: 'life-item', video: 'video-card', fact: 'curiosity-item' }[kind];
  const rows = html.split('<li class="' + cls + '"').slice(1).map(row => row.split('</li>')[0]);
  return rows.some(row => {
    if (kind === 'list100') {
      const title = row.match(/<h2>([^<]*)/)?.[1] ?? '';
      const description = row.match(/<p>([^<]*)<\/p>/)?.[1] ?? '';
      const linked = row.match(/href="(?:\/en)?\/blog\/([^/]+)\/"/)?.[1];
      return row.includes('data-status="' + item.status + '"') && visible(title) === compact(item.title[lang])
        && visible(description) === compact(item.description?.[lang] ?? '')
        && row.match(/<time datetime="([^"]+)"/)?.[1] === item.completed
        && (linked === item.post || (lang === 'en' && !linked));
    }
    const fields = item[lang];
    const title = row.match(/<h3>([^<]*)<\/h3>/)?.[1] ?? '';
    const topic = row.match(/<span class="curiosity-topic">([^<]*)<\/span>/)?.[1] ?? '';
    if (!row.includes('datetime="' + item.date + '"') || visible(title) !== compact(fields.title)
      || visible(topic) !== compact(fields.topic ?? fields.tag)) return false;
    if (kind === 'video') return row.includes('/embed/' + item.youtube + '?') && row.includes('src="' + item.cover + '"')
      && row.includes('</span>' + item.duration + '</time>');
    const paragraphs = Array.from(row.matchAll(/<p>([^<]*)<\/p>/g), match => visible(match[1]));
    return same(paragraphs, fields.body.split(/\n{2,}/).map(compact));
  });
}

// Each part of the home page must hold exactly the profile's text, so that an
// old copy still in a cache cannot pass for an edit that only shortens or removes.
function profileMatches(item, lang, html) {
  const all = (pattern, source = html) => Array.from(source.matchAll(pattern), match => match.slice(1).map(visible));
  const one = pattern => all(pattern)[0]?.[0];
  const body = html.match(/<div class="about-body">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const jobs = [...item.experience].sort((a, b) => b.start.localeCompare(a.start)).map(job => [
    monthLabel(job.start) + ' — ' + monthLabel(job.end), job.company + ' (' + job.status + ')', '(' + job.role + ')',
  ].map(compact));
  return one(/<p class="home-motto">([^<]*)<\/p>/g) === compact(item.motto)
    && one(/<p class="intro-line">([^<]*)<\/p>/g) === compact(item.personalLine[lang])
    && same(all(/<p\b[^>]*>([\s\S]*?)<\/p>/g, body).flat(), [item.welcome[lang], ...item.intro[lang]].map(compact))
    && same(all(/<li><span class="experience-period">([^<]*)<\/span><strong class="experience-job">([^<]*)<\/strong><span class="experience-role">([^<]*)<\/span><\/li>/g), jobs)
    && html.includes('<time datetime="' + item.birth + '">')
    && html.includes('<img src="' + item.avatar.jpg + '"')
    && one(/<title>([^<]*)<\/title>/g)?.endsWith('· ' + compact(item.tagline[lang]))
    && one(/<meta name="description" content="([^"]*)"/g) === compact(item.description[lang]);
}

// The build adds syntax-colouring spans and changes whitespace between blocks.
// Keep the Markdown structure, checkbox states, word breaks and code indentation.
function bodyParts(html) {
  const parts = [];
  let pre = false;
  const plain = html.replace(/<\/?span\b[^>]*>/g, '');
  for (const [part, tag] of plain.matchAll(/<(\/?\w+)\b[^>]*>|[^<]+/g)) {
    if (tag) {
      if (tag === 'pre' || tag === '/pre') pre = tag === 'pre';
      parts.push(tag === 'input' && /\schecked\b/.test(part) ? 'checked' : tag);
    } else {
      const text = pre ? decodeText(part) : visible(part);
      if (text) parts.push([text]);
    }
  }
  return parts;
}

function postMatches(item, lang, html, images, names) {
  const { files } = readArticle(item);
  const rendered = renderMarkdown(files[lang].body, { slug: item.slug });
  const fields = files[lang + 'Fields'];
  const header = html.match(/<header class="article-header"[^>]*>([\s\S]*?)<\/header>/)?.[1];
  const body = html.match(/<div class="prose"[^>]*>([\s\S]*)<\/div>\s*<div class="article-bottom"/)?.[1];
  if (!header || !body) return false;
  const meta = files.zhFields;
  const category = lang === 'zh' ? meta.category : categories.find(entry => entry.name === meta.category)?.en;
  const dates = Array.from(header.matchAll(/<time datetime="([^"]+)"/g), match => match[1]);
  const title = header.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '';
  const description = header.match(/<p class="article-description"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
  const label = header.match(/<p class="eyebrow"[^>]*>([^<]*)<\/p>/)?.[1] ?? '';
  if (visible(title) !== compact(fields.title) || visible(description) !== compact(fields.description)
    || visible(label) !== category || !same(dates, [meta.date, meta.updated].filter(Boolean))) return false;
  const tags = Array.from(html.matchAll(/<a href="([^"]+)"><span class="tag-hash">#<\/span>([^<]*)<\/a>/g),
    match => [visible(match[1]), visible(match[2])]);
  if (!same(tags, meta.tags.map(tag => {
    if (lang === 'zh') return ['/tags/' + encodeURIComponent(tag) + '/', compact(tag)];
    const entry = englishTag(tag, names);
    return ['/en/tags/' + entry.slug + '/', compact(entry.name)];
  }))) return false;
  const pictures = Array.from(body.matchAll(/<img\b[^>]*>/g), ([img]) => [
    visible(img.match(/\bsrc="([^"]*)"/)?.[1] ?? ''), visible(img.match(/\balt="([^"]*)"/)?.[1] ?? ''),
  ]);
  if (!same(pictures, rendered.images.map(({ src, alt }) => [src, compact(alt)]))) return false;
  for (const { src } of rendered.images) images.add(src);
  const links = source => Array.from(source.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g), match => visible(match[1]));
  if (!same(links(rendered.html), links(body))) return false;
  return same(bodyParts(body), bodyParts(rendered.html));
}

async function pagesMatch({ kind, key, after }, { names }) {
  const images = new Set();
  const urls = [];
  if (kind === 'video') images.add(after.cover);
  if (kind === 'profile') images.add(after.avatar.jpg);
  for (const lang of ['zh', 'en']) {
    if (kind === 'article' && !after[lang]) continue;
    let path = kind === 'list100' ? '/list-100/' : '/curiosities/';
    if (kind === 'article') path = '/blog/' + key + '/';
    if (kind === 'profile') path = lang === 'en' ? '/' : '/zh/';
    const url = site.url + (lang === 'en' ? '/en' : '') + path;
    const html = await (await read(url)).text();
    const matches = kind === 'article' ? postMatches(after, lang, html, images, names)
      : kind === 'profile' ? profileMatches(after, lang, html) : listMatches(kind, after, lang, html);
    if (!matches) return null;
    urls.push(url);
  }
  if (kind === 'profile') {
    const root = site.url + '/';
    if (!profileMatches(after, 'en', await (await read(root)).text())) return null;
    urls.push(root);
  }
  for (const image of images) {
    if (!image.startsWith('/images/')) return null;
    const bytes = await (await read(site.url + image)).arrayBuffer();
    const hash = image.match(/(?:-|\/)([a-f0-9]{12})\.(?:webp|jpg|gif)$/)?.[1];
    if (!bytes.byteLength || (hash && !digest(Buffer.from(bytes)).startsWith(hash))) return null;
  }
  return urls;
}

function failureOf(run) {
  if (!run) return null;
  const failed = run.jobs?.find(job => ['failure', 'timed_out', 'startup_failure'].includes(job.conclusion));
  if (failed) return { job: failed.name, step: failed.failedStep ?? failed.conclusion };
  // The run that carries the commit: cancelled here means no newer run took it over.
  if (['failure', 'timed_out', 'startup_failure', 'cancelled'].includes(run.conclusion)) return { job: 'workflow', step: run.conclusion };
  return null;
}

export function tracker(record) {
  const commit = record.commit_sha;
  const item = record.items[0];
  let run;
  let nextRead = 0;
  let checked;
  let apiError;
  let compareAfter = 0;
  return async function inspect() {
    if (Date.now() >= nextRead) {
      try {
        const progress = await readProgress(repository, commit, { known: run?.status === 'in_progress' ? run : null });
        run = progress.run;
        nextRead = Date.now() + (progress.remaining !== null && progress.remaining <= 10 ? 180_000 : 60_000);
        apiError = undefined;
      } catch (error) {
        apiError = error.kind === 'rate-limited' ? 'rate_limited' : 'github_unavailable';
        nextRead = error.reset || Date.now() + 60_000;
      }
    }
    const failed = failureOf(run);
    const details = { commit, run: run?.url, apiError };
    details.signInCheck = run?.conclusion === 'success' ? 'passed' : run?.jobs?.find(job => job.name === 'sign-in-check')?.conclusion ?? 'unknown';
    if (failed?.job === 'sign-in-check') details.signInCheck = failed;
    let state = run && deployed(run) ? 'deploy_complete' : 'waiting_for_deploy';
    try {
      const live = await readLive(site.url + page);
      if (live && sha.test(live)) {
        details.live = live;
        if (live !== checked?.sha && (live === commit || (apiError !== 'rate_limited' && Date.now() >= compareAfter))) {
          compareAfter = Date.now() + 60_000;
          checked = { sha: live, carries: await containsCommit(commit, live) };
        }
        if (checked?.sha === live && checked.carries) {
          // The publish's own commit holds exactly what it published. A later one is read back, and so are the tag
          // names an English article's page shows.
          checked.source ??= live === commit && !(item.kind === 'article' && item.after.en) ? {} : await matchSource(live, item);
          if (!checked.source && live !== commit) return { ...details, ok: false, error: 'superseded' };
          const urls = checked.source && await pagesMatch(item, checked.source);
          if (urls) return { ...details, ok: true, state: 'live', urls };
          state = 'content_unconfirmed';
        }
      }
    } catch {
      state = 'live_unconfirmed';
    }
    // Also a newer run that took over a replaced one: it is what would have deployed this commit.
    if (failed && failed.job !== 'sign-in-check' && !deployed(run)) {
      return { ...details, ok: false, error: 'deployment_failed', ...failed };
    }
    return { ...details, ok: false, pending: true, state, failed: failed ?? undefined };
  };
}
