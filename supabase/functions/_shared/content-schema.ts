// A copy of src/lib/content-schema.ts, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.
// The rules site content must meet. The modules in src/data apply them to the JSON files there when the site builds,
// and src/content.config.ts and src/lib/posts.ts apply the article ones, so an incomplete or mistyped entry stops the
// build with a message that says what to fix. The console will check the same rules before it saves or publishes.
// Plain TypeScript that imports only the date helper, so the build, a browser page and Node's own type stripping
// (tests/content-schema.test.mjs) can all load it.
import { isCalendarDate } from './dates.ts';

export type Bilingual<T = string> = { zh: T; en: T };
export type Video = {
  /** The 11-character YouTube ID: the part after v= in the video's link. */
  youtube: string;
  date: string;
  /** As YouTube's player shows it: m:ss, or h:mm:ss. */
  duration: string;
  /** Root-relative, under /images/. */
  cover: string;
  zh: { tag: string; title: string };
  en: { tag: string; title: string };
  /** Kept in the file but left off the site; its YouTube ID stays taken. */
  hidden?: boolean;
};
export type Curiosity = {
  id: number;
  date: string;
  zh: { topic: string; title: string; body: string };
  en: { topic: string; title: string; body: string };
  hidden?: boolean;
};
export type LifeStatus = 'todo' | 'doing' | 'done';
export type LifeItem = {
  id: number;
  status: LifeStatus;
  title: Bilingual;
  description?: Bilingual;
  completed?: string;
  /** The slug of a published Chinese article. */
  post?: string;
  hidden?: boolean;
};
export type Job = { start: string; end: string; company: string; status: string; role: string };
export type Profile = {
  /** Follows the name in the home page's title. */
  tagline: Bilingual;
  /** The site's description: search results, social cards and the feeds. */
  description: Bilingual;
  /** One line, shown on both home pages. */
  motto: string;
  personalLine: Bilingual;
  welcome: Bilingual;
  /** One to three paragraphs after the welcome line. */
  intro: Bilingual<string[]>;
  /** The JPEG is also the social card and the structured-data image; WebP and AVIF are optional page versions. */
  avatar: { jpg: string; webp?: string; avif?: string; size: number };
  /** YYYY-MM. */
  birth: string;
  /** Each job's start and end as YYYY-MM; the page lists them newest first. */
  experience: Job[];
};
export type TagName = { name: string; slug: string };

/** Characters as a reader counts them: a Chinese character, a letter or an emoji is one. */
export const charCount = (text: string) => [...text].length;

/** The longest each field may be, in characters. */
export const limits = {
  video: { title: { zh: 40, en: 100 }, tag: { zh: 8, en: 20 } },
  curiosity: { topic: { zh: 8, en: 20 }, title: { zh: 40, en: 100 }, body: { zh: 400, en: 1000 } },
  life: { title: { zh: 50, en: 160 }, description: { zh: 200, en: 400 } },
  profile: {
    tagline: { zh: 12, en: 32 }, description: { zh: 80, en: 160 }, motto: 60, personalLine: { zh: 24, en: 60 },
    welcome: { zh: 40, en: 100 }, intro: { zh: 240, en: 600 }, paragraphs: 3, jobs: 6, company: 40, jobStatus: 20, role: 60,
  },
  post: { title: { zh: 60, en: 120 }, description: { zh: 140, en: 300 }, body: { zh: 60000, en: 120000 }, tags: 8, tag: 20, slug: 60 },
  tag: { name: 30 },
} as const;

const languages = [['zh', 'Chinese'], ['en', 'English']] as const;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const show = (value: unknown) => JSON.stringify(value) ?? String(value);
/** Throws the build error, written as one sentence about the entry: `${subject} ${problem}.` */
const fail = (subject: string, problem: string): never => { throw new Error(`${subject} ${problem}.`); };

function onlyKeys(subject: string, value: Record<string, unknown>, keys: readonly string[]) {
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) fail(subject, `has a field the site does not use: "${unknown}" (expected ${keys.join(', ')})`);
}

/** A required piece of text: not blank, not padded with spaces, and within its limit. */
function text(subject: string, field: string, value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim()) return fail(subject, `needs ${field}`);
  if (value !== value.trim()) fail(subject, `has spaces around ${field}`);
  const count = charCount(value);
  if (count > max) fail(subject, `needs ${field} in ${max} characters or fewer, not ${count}`);
  return value;
}

/** Text in both languages: a Chinese and an English version of every field, each within its limit. */
function localized<const F extends string>(subject: string, entry: Record<string, unknown>, fields: Record<F, { zh: number; en: number }>) {
  const out = {} as Record<'zh' | 'en', Record<F, string>>;
  for (const [locale, language] of languages) {
    const part = entry[locale];
    if (!isObject(part)) return fail(subject, `needs its ${language} text (a "${locale}" object)`);
    onlyKeys(`${subject} (${locale})`, part, Object.keys(fields));
    const values = {} as Record<F, string>;
    const article = locale === 'en' ? 'an' : 'a';
    for (const field of Object.keys(fields) as F[]) values[field] = text(subject, `${article} ${language} ${field}`, part[field], fields[field][locale]);
    out[locale] = values;
  }
  return out;
}

function hiddenFlag(subject: string, value: unknown) {
  if (value !== undefined && typeof value !== 'boolean') fail(subject, `needs "hidden" to be true or false, not ${show(value)}`);
  return value === true;
}

function list(file: string, value: unknown) {
  if (!Array.isArray(value)) return fail(file, 'must be a list (a JSON array)');
  return value as unknown[];
}

const youtubeId = /^[\w-]{11}$/;
const duration = /^(?:\d+:[0-5]\d|[0-5]?\d):[0-5]\d$/;
const imagePath = (extensions: string) => new RegExp(`^/images/[^?#\\s]+\\.(?:${extensions})$`);
const coverPath = imagePath('webp|jpe?g|png|avif');
const postSlug = /^[a-z][a-z0-9-]*$/;

/** A file name that can be an article's permanent address. */
export const isPostSlug = (slug: string) => postSlug.test(slug) && slug.length <= limits.post.slug && !['category', 'page'].includes(slug);

/** src/data/videos.json: every entry, hidden ones included, in file order. */
export function checkVideos(value: unknown): Video[] {
  const videos = list('src/data/videos.json', value).map((entry): Video => {
    if (!isObject(entry)) return fail('src/data/videos.json', `has an entry that is not an object: ${show(entry)}`);
    const subject = `The video "${typeof entry.youtube === 'string' ? entry.youtube : show(entry.youtube)}"`;
    // The first four checks and their wording come from the original src/data/videos.ts; tests match them.
    if (typeof entry.youtube !== 'string' || !youtubeId.test(entry.youtube)) fail(subject, 'needs the 11-character YouTube ID from its link');
    if (typeof entry.date !== 'string' || !isCalendarDate(entry.date)) fail(subject, `needs a real YYYY-MM-DD date, got "${String(entry.date)}"`);
    if (typeof entry.duration !== 'string' || !duration.test(entry.duration)) fail(subject, `needs its duration written m:ss, got "${String(entry.duration)}"`);
    if (typeof entry.cover !== 'string' || !coverPath.test(entry.cover)) fail(subject, `needs a cover image under /images/, got "${String(entry.cover)}"`);
    onlyKeys(subject, entry, ['youtube', 'date', 'duration', 'cover', 'zh', 'en', 'hidden']);
    const words = localized(subject, entry, limits.video);
    return {
      youtube: entry.youtube as string, date: entry.date as string, duration: entry.duration as string, cover: entry.cover as string,
      zh: words.zh, en: words.en, ...(hiddenFlag(subject, entry.hidden) ? { hidden: true } : {}),
    };
  });
  const twice = videos.find((video, index) => videos.findIndex((other) => other.youtube === video.youtube) !== index);
  if (twice) fail(`The video "${twice.youtube}"`, 'is listed twice');
  return videos;
}

/** src/data/curiosities.json: every entry, hidden ones included. */
export function checkCuriosities(value: unknown): Curiosity[] {
  const entries = list('src/data/curiosities.json', value).map((entry): Curiosity => {
    if (!isObject(entry)) return fail('src/data/curiosities.json', `has an entry that is not an object: ${show(entry)}`);
    const id = entry.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return fail('src/data/curiosities.json', `needs a positive whole-number id for every entry, got ${show(id)}`);
    const subject = `Curiosity ${id}`;
    if (typeof entry.date !== 'string' || !isCalendarDate(entry.date)) fail(subject, `needs a real YYYY-MM-DD date, got "${String(entry.date)}"`);
    onlyKeys(subject, entry, ['id', 'date', 'zh', 'en', 'hidden']);
    const words = localized(subject, entry, limits.curiosity);
    return { id, date: entry.date as string, zh: words.zh, en: words.en, ...(hiddenFlag(subject, entry.hidden) ? { hidden: true } : {}) };
  });
  const twice = entries.find((entry, index) => entries.findIndex((other) => other.id === entry.id) !== index);
  if (twice) fail(`Curiosity ${twice.id}`, 'is listed twice; give the new entry an id no other entry uses, hidden ones included');
  return entries;
}

const statuses: readonly LifeStatus[] = ['todo', 'doing', 'done'];

/** src/data/list100.json: every entry, hidden ones included. */
export function checkLifeList(value: unknown): LifeItem[] {
  const entries = list('src/data/list100.json', value);
  // The wording of the ID and completion errors comes from the original src/data/list100.ts.
  const ids = entries.map((entry) => (isObject(entry) ? entry.id : undefined));
  if (entries.length > 100 || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 100)) {
    throw new Error('List100 IDs must be unique integers from 1 to 100.');
  }
  return entries.map((entry): LifeItem => {
    const item = entry as Record<string, unknown>;
    const id = item.id as number;
    const subject = `List100 #${id}`;
    onlyKeys(subject, item, ['id', 'status', 'title', 'description', 'completed', 'post', 'hidden']);
    if (!statuses.includes(item.status as LifeStatus)) fail(subject, `needs the status todo, doing or done, not ${show(item.status)}`);
    const pair = (field: 'title' | 'description') => {
      const value = item[field];
      if (!isObject(value)) return fail(subject, `needs its ${field} in Chinese and English ({ "zh": …, "en": … })`);
      onlyKeys(`${subject} ${field}`, value, ['zh', 'en']);
      return { zh: text(subject, `a Chinese ${field}`, value.zh, limits.life[field].zh), en: text(subject, `an English ${field}`, value.en, limits.life[field].en) };
    };
    const completed = item.completed;
    if (completed !== undefined && (typeof completed !== 'string' || !isCalendarDate(completed))) {
      throw new Error(`List100 #${id} needs a real YYYY-MM-DD completed date, got "${String(completed)}".`);
    }
    if (item.post !== undefined && (typeof item.post !== 'string' || !isPostSlug(item.post))) fail(subject, `needs "post" to be an article's slug, not ${show(item.post)}`);
    return {
      id, status: item.status as LifeStatus, title: pair('title'),
      ...(item.description !== undefined ? { description: pair('description') } : {}),
      ...(completed !== undefined ? { completed: completed as string } : {}),
      ...(item.post !== undefined ? { post: item.post as string } : {}),
      ...(hiddenFlag(subject, item.hidden) ? { hidden: true } : {}),
    };
  });
}

/** A month written YYYY-MM. */
export const isCalendarMonth = (value: string) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
/** How the home page writes a month: 2025-06 is 2025.6. */
export const monthLabel = (month: string) => `${month.slice(0, 4)}.${Number(month.slice(5, 7))}`;

/** src/data/profile.json: the home page's text, avatar, birth month and work history. */
export function checkProfile(value: unknown): Profile {
  const subject = 'The profile (src/data/profile.json)';
  if (!isObject(value)) return fail(subject, 'must be a JSON object');
  onlyKeys(subject, value, ['tagline', 'description', 'motto', 'personalLine', 'welcome', 'intro', 'avatar', 'birth', 'experience']);
  const pair = (field: 'tagline' | 'description' | 'personalLine' | 'welcome') => {
    const part = value[field];
    if (!isObject(part)) return fail(subject, `needs ${field} in Chinese and English ({ "zh": …, "en": … })`);
    onlyKeys(`${subject} ${field}`, part, ['zh', 'en']);
    return { zh: text(subject, `a Chinese ${field}`, part.zh, limits.profile[field].zh), en: text(subject, `an English ${field}`, part.en, limits.profile[field].en) };
  };
  const intro = value.intro;
  if (!isObject(intro)) return fail(subject, 'needs intro paragraphs in Chinese and English ({ "zh": […], "en": […] })');
  onlyKeys(`${subject} intro`, intro, ['zh', 'en']);
  const paragraphs = {} as Bilingual<string[]>;
  for (const [locale, language] of languages) {
    const items = intro[locale];
    if (!Array.isArray(items) || items.length < 1 || items.length > limits.profile.paragraphs) {
      fail(subject, `needs one to ${limits.profile.paragraphs} ${language} intro paragraphs`);
    }
    paragraphs[locale] = (items as unknown[]).map((paragraph, index) => text(subject, `${language} intro paragraph ${index + 1}`, paragraph, limits.profile.intro[locale]));
  }
  const avatar = value.avatar;
  if (!isObject(avatar)) return fail(subject, 'needs an avatar ({ "jpg": …, "size": … })');
  onlyKeys(`${subject} avatar`, avatar, ['jpg', 'webp', 'avif', 'size']);
  const path = (field: 'jpg' | 'webp' | 'avif', pattern: RegExp, required: boolean) => {
    const file = avatar[field];
    if (file === undefined && !required) return undefined;
    if (typeof file !== 'string' || !pattern.test(file)) return fail(subject, `needs avatar.${field} to be an image under /images/ ending in .${field === 'jpg' ? 'jpg' : field}, not ${show(file)}`);
    return file;
  };
  const jpg = path('jpg', imagePath('jpe?g'), true) as string;
  const webp = path('webp', imagePath('webp'), false);
  const avif = path('avif', imagePath('avif'), false);
  const size = avatar.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 4096) fail(subject, `needs avatar.size, the picture's width and height in pixels, not ${show(size)}`);
  const birth = value.birth;
  if (typeof birth !== 'string' || !isCalendarMonth(birth)) fail(subject, `needs the birth month written YYYY-MM, not ${show(birth)}`);
  const jobs = value.experience;
  if (!Array.isArray(jobs) || jobs.length > limits.profile.jobs) return fail(subject, `needs a list of at most ${limits.profile.jobs} jobs under "experience"`);
  const experience = (jobs as unknown[]).map((job, index): Job => {
    const where = `${subject} job ${index + 1}`;
    if (!isObject(job)) return fail(where, 'must be an object');
    onlyKeys(where, job, ['start', 'end', 'company', 'status', 'role']);
    for (const field of ['start', 'end'] as const) {
      if (typeof job[field] !== 'string' || !isCalendarMonth(job[field] as string)) fail(where, `needs its ${field} month written YYYY-MM, not ${show(job[field])}`);
    }
    if ((job.end as string) < (job.start as string)) fail(where, 'ends before it starts');
    return {
      start: job.start as string, end: job.end as string,
      company: text(where, 'a company', job.company, limits.profile.company),
      status: text(where, 'a status (Full-time, Intern…)', job.status, limits.profile.jobStatus),
      role: text(where, 'a role', job.role, limits.profile.role),
    };
  });
  return {
    tagline: pair('tagline'), description: pair('description'),
    motto: text(subject, 'a motto', value.motto, limits.profile.motto),
    personalLine: pair('personalLine'), welcome: pair('welcome'), intro: paragraphs,
    avatar: { jpg, ...(webp ? { webp } : {}), ...(avif ? { avif } : {}), size: size as number },
    birth: birth as string, experience,
  };
}

/** One entry of src/data/tags.json: the English name and URL slug of a tag that is not plain English already. */
export function checkTagName(tag: string, value: unknown): TagName {
  const subject = `The tag "${tag}" in src/data/tags.json`;
  if (!isObject(value)) return fail(subject, 'needs { "name": …, "slug": … }');
  onlyKeys(subject, value, ['name', 'slug']);
  const name = text(subject, 'an English name', value.name, limits.tag.name);
  if (typeof value.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug)) {
    fail(subject, `needs a URL slug of lower-case letters, digits and single hyphens, not ${show(value.slug)}`);
  }
  return { name, slug: value.slug as string };
}
