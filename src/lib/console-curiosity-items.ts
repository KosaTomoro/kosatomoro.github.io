// 没用的小玩意 in the console: main's videos and facts (read by the publish function) with the owner's drafts laid over
// them, in the page's order, and the checks an item must pass before it is published. The checks are the site's own
// rules (src/lib/content-schema.ts), said in Chinese field by field, with checkVideos and checkCuriosities themselves
// as the last word. They come from the copy in console-rules/, for the reason console-goals.ts gives.
import { charCount, checkCuriosities, checkVideos, limits } from './console-rules/content-schema.ts';
import { isCalendarDate } from './console-rules/dates.ts';
import { sameGoal, type ChangeKind, type Curiosity, type Draft, type Video } from './console-publish';

export type Problem = { field: string; message: string };
export type Item<T> = {
  key: string;
  /** The item on main, null for one never published. */
  main: T | null;
  draft: Draft<T> | null;
  /** What the item will be once published: the draft, or main. */
  value: T;
  /** The draft differs from main. */
  pending: boolean;
  change: ChangeKind | null;
  problems: Problem[];
};
/** What a check needs to know beyond the item: the other items' keys, and the cover files on main. */
export type Context = { taken: ReadonlySet<string>; covers: ReadonlySet<string> };

const duration = /^(?:\d+:[0-5]\d|[0-5]?\d):[0-5]\d$/;
export const coverFolder = '/images/videos/';
const consoleCover = /^[A-Za-z0-9_-]{11}-[0-9a-f]{12}\.(?:webp|jpg)$/;
export const coverFile = (path: string) => (path.startsWith(coverFolder) ? path.slice(coverFolder.length) : '');

function text(problems: Problem[], field: string, value: string | undefined, max: number, name: string, unit: string) {
  const count = charCount(value ?? '');
  if (!count) problems.push({ field, message: `请填写${name}。` });
  else if (count > max) problems.push({ field, message: `${name}最多 ${max} ${unit}，现在 ${count} ${unit}。` });
}
const pair = (value: { zh?: string; en?: string } | undefined) => ({ zh: value?.zh?.trim() ?? '', en: value?.en?.trim() ?? '' });

/** A video written as the site writes it: trimmed text, and no empty optional field. */
export function tidyVideo(video: Video): Video {
  return {
    youtube: video.youtube, date: video.date, duration: video.duration.trim(), cover: video.cover,
    zh: { tag: video.zh?.tag?.trim() ?? '', title: video.zh?.title?.trim() ?? '' },
    en: { tag: video.en?.tag?.trim() ?? '', title: video.en?.title?.trim() ?? '' },
    ...(video.hidden ? { hidden: true } : {}),
  };
}

/** A fact written as the site writes it. Its bodies keep their blank lines, which start paragraphs. */
export function tidyFact(fact: Curiosity): Curiosity {
  const side = (part: Curiosity['zh'] | undefined) => ({
    topic: part?.topic?.trim() ?? '', title: part?.title?.trim() ?? '',
    body: (part?.body ?? '').replace(/\r\n/g, '\n').trim(),
  });
  return { id: fact.id, date: fact.date, zh: side(fact.zh), en: side(fact.en), ...(fact.hidden ? { hidden: true } : {}) };
}

/** What would stop this video from being published, field by field. */
export function checkVideo(video: Video, main: Video | null, context: Context): Problem[] {
  const problems: Problem[] = [];
  if (!/^[\w-]{11}$/.test(video.youtube ?? '')) problems.push({ field: 'youtube', message: '请贴这支视频的 YouTube 链接。' });
  else if (!main && context.taken.has(video.youtube)) problems.push({ field: 'youtube', message: '这支视频已经在列表里了。' });
  text(problems, 'title.zh', video.zh?.title, limits.video.title.zh, '中文标题', '字');
  text(problems, 'title.en', video.en?.title, limits.video.title.en, '英文标题', '个字符');
  text(problems, 'tag.zh', video.zh?.tag, limits.video.tag.zh, '中文标签', '字');
  text(problems, 'tag.en', video.en?.tag, limits.video.tag.en, '英文标签', '个字符');
  if (!isCalendarDate(video.date ?? '')) problems.push({ field: 'date', message: '日期要是真实的日期。' });
  if (!duration.test(video.duration ?? '')) problems.push({ field: 'duration', message: '时长按播放器显示的写，比如 2:35 或 1:02:03。' });
  const file = coverFile(video.cover ?? '');
  if (!file) problems.push({ field: 'cover', message: '请选一张封面。' });
  else if (!context.covers.has(file) && video.cover !== main?.cover && (!consoleCover.test(file) || !file.startsWith(`${video.youtube}-`))) {
    problems.push({ field: 'cover', message: '这张封面是给另一支视频做的，请重新选一张。' });
  }
  if (!problems.length) {
    try {
      checkVideos([video]);
    } catch {
      problems.push({ field: 'list', message: '没有通过网站的规则检查。' });
    }
  }
  return problems;
}

/** What would stop this fact from being published, field by field. */
export function checkFact(fact: Curiosity): Problem[] {
  const problems: Problem[] = [];
  text(problems, 'topic.zh', fact.zh?.topic, limits.curiosity.topic.zh, '中文主题', '字');
  text(problems, 'topic.en', fact.en?.topic, limits.curiosity.topic.en, '英文主题', '个字符');
  text(problems, 'title.zh', fact.zh?.title, limits.curiosity.title.zh, '中文标题', '字');
  text(problems, 'title.en', fact.en?.title, limits.curiosity.title.en, '英文标题', '个字符');
  text(problems, 'body.zh', fact.zh?.body, limits.curiosity.body.zh, '中文正文', '字');
  text(problems, 'body.en', fact.en?.body, limits.curiosity.body.en, '英文正文', '个字符');
  if (!isCalendarDate(fact.date ?? '')) problems.push({ field: 'date', message: '日期要是真实的日期。' });
  if (!problems.length) {
    try {
      checkCuriosities([fact]);
    } catch {
      problems.push({ field: 'list', message: '没有通过网站的规则检查。' });
    }
  }
  return problems;
}

export function classify<T extends { hidden?: boolean }>(before: T | null, after: T): ChangeKind {
  if (!before) return 'add';
  if (!before.hidden && after.hidden) return 'hide';
  if (before.hidden && !after.hidden) return 'show';
  return 'edit';
}

function videoFields(before: Video, after: Video) {
  const fields: string[] = [];
  if (before.zh.title !== after.zh.title) fields.push('中文标题');
  if (before.en.title !== after.en.title) fields.push('英文标题');
  if (before.zh.tag !== after.zh.tag || before.en.tag !== after.en.tag) fields.push('标签');
  if (before.date !== after.date) fields.push('日期');
  if (before.duration !== after.duration) fields.push('时长');
  if (before.cover !== after.cover) fields.push('封面');
  return fields;
}

function factFields(before: Curiosity, after: Curiosity) {
  const fields: string[] = [];
  if (!sameGoal(pair({ zh: before.zh.topic, en: before.en.topic }), pair({ zh: after.zh.topic, en: after.en.topic }))) fields.push('主题');
  if (before.zh.title !== after.zh.title || before.en.title !== after.en.title) fields.push('标题');
  if (before.zh.body !== after.zh.body || before.en.body !== after.en.body) fields.push('正文');
  if (before.date !== after.date) fields.push('日期');
  return fields;
}

/** One line for the checklist and the history: "新视频《……》", "修改小知识 #3 ……（正文）". */
export function describeVideo(change: ChangeKind, before: Video | null, after: Video) {
  const name = `视频《${after.zh?.title || before?.zh?.title || after.youtube}》`;
  switch (change) {
    case 'add': return `新${name}`;
    case 'hide': return `下线${name}`;
    case 'show': return `重新上线${name}`;
    default: return `修改${name}（${(before ? videoFields(before, after) : []).join('、') || '内容'}）`;
  }
}
export function describeFact(change: ChangeKind, before: Curiosity | null, after: Curiosity) {
  const name = `小知识 #${after.id} ${after.zh?.title || before?.zh?.title || '（还没有标题）'}`;
  switch (change) {
    case 'add': return `新${name}`;
    case 'hide': return `下线${name}`;
    case 'show': return `重新上线${name}`;
    default: return `修改${name}（${(before ? factFields(before, after) : []).join('、') || '内容'}）`;
  }
}

/** Every item on main and every draft of one kind, keyed. */
export function itemsOf<T>(main: T[], drafts: Draft<T>[], keyOf: (item: T) => string, check: (item: T, main: T | null) => Problem[]): Item<T>[] {
  const keys = new Set([...main.map(keyOf), ...drafts.map((draft) => draft.item_key)]);
  return [...keys].map((key) => {
    const onMain = main.find((item) => keyOf(item) === key) ?? null;
    const draft = drafts.find((item) => item.item_key === key) ?? null;
    const value = draft ? draft.data : onMain!;
    const pending = !!draft && !sameGoal(draft.data, onMain);
    return { key, main: onMain, draft, value, pending, change: pending ? classify(onMain as { hidden?: boolean } | null, draft!.data as { hidden?: boolean }) : null, problems: pending ? check(draft!.data, onMain) : [] };
  });
}

/** The page's order for videos: newest first; hidden ones after, as they are not on the page. */
export const videoOrder = (a: Item<Video>, b: Item<Video>) =>
  Number(!!a.value.hidden) - Number(!!b.value.hidden) || (b.value.date ?? '').localeCompare(a.value.date ?? '') || a.key.localeCompare(b.key);
/** The page's order for facts: newest first, the higher id first on the same day; hidden ones after. */
export const factOrder = (a: Item<Curiosity>, b: Item<Curiosity>) =>
  Number(!!a.value.hidden) - Number(!!b.value.hidden) || (b.value.date ?? '').localeCompare(a.value.date ?? '') || b.value.id - a.value.id;

/** A new fact's id: the highest any fact holds, published, hidden or drafted, plus one; it never changes after. */
export const nextFactId = (items: Item<Curiosity>[]) => Math.max(0, ...items.map((item) => Number(item.key))) + 1;

/** The commit message's line for a change (supabase/functions/console-publish/content.ts writes the same). */
export function commitLine(kind: 'video' | 'fact', key: string, change: ChangeKind) {
  const word = { add: 'add', edit: 'edit', status: 'edit', hide: 'take offline', show: 'put back online', delete: 'delete' }[change];
  return `- ${kind === 'video' ? `Video ${key}` : `Fact #${key}`}: ${word}`;
}
