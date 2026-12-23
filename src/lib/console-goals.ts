// List100 in the console: main's goals (read by the publish function) with the owner's drafts laid over them, in the
// page's order, and the checks a goal must pass before it is published. The checks are the site's own rules
// (src/lib/content-schema.ts), said in Chinese field by field, with checkLifeList itself as the last word. They come from
// the copy in console-rules/: the originals sit in the chunk the console shares with the public Ideas timeline, which
// must not change (scripts/sync-function-rules.mjs).
import { charCount, checkLifeList, isPostSlug, limits, type LifeStatus } from './console-rules/content-schema.ts';
import { isCalendarDate } from './console-rules/dates.ts';
import { publishCopy as p } from './console-copy';
import { sameGoal, type Draft, type Goal } from './console-publish';

export type Field = 'title.zh' | 'title.en' | 'description.zh' | 'description.en' | 'completed' | 'post' | 'status' | 'list';
export type Problem = { field: Field; message: string };
export type ChangeKind = 'add' | 'edit' | 'status' | 'hide' | 'show';
export type Item = {
  key: string;
  id: number;
  /** The goal on main, null for one never published. */
  main: Goal | null;
  draft: Draft | null;
  /** What the goal will be once published: the draft, or main. */
  goal: Goal;
  /** The draft differs from main. */
  pending: boolean;
  change: ChangeKind | null;
  problems: Problem[];
};
export type Post = { slug: string; title: string; translated: boolean };

const statusRank: Record<LifeStatus, number> = { done: 0, doing: 1, todo: 2 };
export const statuses: LifeStatus[] = ['todo', 'doing', 'done'];

/** A goal written as the site writes it: trimmed text, and no empty optional fields. */
export function tidy(goal: Goal): Goal {
  const title = { zh: goal.title?.zh?.trim() ?? '', en: goal.title?.en?.trim() ?? '' };
  const description = { zh: goal.description?.zh?.trim() ?? '', en: goal.description?.en?.trim() ?? '' };
  return {
    id: goal.id, status: goal.status, title,
    ...(description.zh || description.en ? { description } : {}),
    ...(goal.completed ? { completed: goal.completed } : {}),
    ...(goal.post ? { post: goal.post } : {}),
    ...(goal.hidden ? { hidden: true } : {}),
  };
}

/** What would stop this goal from being published, field by field. */
export function check(goal: Goal, posts: ReadonlySet<string>): Problem[] {
  const problems: Problem[] = [];
  const text = (field: Field, value: string | undefined, max: number, name: string, unit: string, required: boolean) => {
    const count = charCount(value ?? '');
    if (!count && required) problems.push({ field, message: `请填写${name}。` });
    else if (count > max) problems.push({ field, message: `${name}最多 ${max} ${unit}，现在 ${count} ${unit}。` });
  };
  text('title.zh', goal.title?.zh, limits.life.title.zh, '中文目标', '字', true);
  text('title.en', goal.title?.en, limits.life.title.en, '英文目标', '个字符', true);
  const zh = goal.description?.zh ?? '';
  const en = goal.description?.en ?? '';
  if (!zh !== !en) problems.push({ field: zh ? 'description.en' : 'description.zh', message: '说明要么中英文都写，要么都不写。' });
  text('description.zh', zh, limits.life.description.zh, '中文说明', '字', false);
  text('description.en', en, limits.life.description.en, '英文说明', '个字符', false);
  if (!statuses.includes(goal.status)) problems.push({ field: 'status', message: '请选择状态。' });
  if (goal.completed && !isCalendarDate(goal.completed)) problems.push({ field: 'completed', message: '完成日期要是真实的日期。' });
  if (goal.post && (!isPostSlug(goal.post) || !posts.has(goal.post))) problems.push({ field: 'post', message: '相关文章只能选已发布的中文文章。' });
  if (!problems.length) {
    try {
      checkLifeList([goal]);
    } catch {
      problems.push({ field: 'list', message: '没有通过网站的规则检查。' });
    }
  }
  return problems;
}

export function classify(before: Goal | null, after: Goal): ChangeKind {
  if (!before) return 'add';
  if (!before.hidden && after.hidden) return 'hide';
  if (before.hidden && !after.hidden) return 'show';
  const rest = (goal: Goal) => ({ ...goal, status: undefined, completed: undefined });
  return sameGoal(rest(before), rest(after)) ? 'status' : 'edit';
}

/** The fields a change touches, as the checklist names them. */
export function changedFields(before: Goal, after: Goal) {
  const fields: string[] = [];
  if (before.title.zh !== after.title.zh) fields.push('中文目标');
  if (before.title.en !== after.title.en) fields.push('英文目标');
  if (!sameGoal(before.description ?? null, after.description ?? null)) fields.push('说明');
  if (before.status !== after.status) fields.push('状态');
  if ((before.completed ?? '') !== (after.completed ?? '')) fields.push('完成日期');
  if ((before.post ?? '') !== (after.post ?? '')) fields.push('相关文章');
  return fields;
}

/** One line for the checklist and the history: "List100 #2 发布一款自己的 App：想做 → 进行中". */
export function describe(change: ChangeKind, before: Goal | null, after: Goal) {
  const name = `List100 #${after.id} ${after.title.zh || before?.title.zh || '（还没有标题）'}`;
  switch (change) {
    case 'add': return `新目标 ${name}`;
    case 'hide': return `下线 ${name}`;
    case 'show': return `重新上线 ${name}`;
    case 'status': return `${name}：${p.status[before!.status]} → ${p.status[after.status]}`;
    default: return `修改 ${name}（${changedFields(before!, after).join('、')}）`;
  }
}

/** Every goal on main and every draft, keyed by ID. */
export function items(goals: Goal[], drafts: Draft[], posts: ReadonlySet<string>): Item[] {
  const keys = new Set([...goals.map((goal) => String(goal.id)), ...drafts.map((draft) => draft.item_key)]);
  return [...keys].map((key) => {
    const main = goals.find((goal) => String(goal.id) === key) ?? null;
    const draft = drafts.find((item) => item.item_key === key) ?? null;
    const goal = draft ? draft.data : main!;
    const pending = !!draft && !sameGoal(draft.data, main);
    return {
      key, id: Number(key), main, draft, goal, pending,
      change: pending ? classify(main, draft!.data) : null,
      problems: pending ? check(draft!.data, posts) : [],
    };
  }).sort((a, b) => a.id - b.id);
}

/** The page's order once published: done, under way, to do, each by ID; hidden goals are not on the page. */
export function ordered(list: Item[]) {
  return list.filter((item) => !item.goal.hidden)
    .sort((a, b) => statusRank[a.goal.status] - statusRank[b.goal.status] || a.id - b.id);
}

/** The smallest ID no goal holds, published, hidden or drafted, or null when all 100 are taken. */
export function freeId(list: Item[]) {
  for (let id = 1; id <= 100; id += 1) if (!list.some((item) => item.id === id)) return id;
  return null;
}

/** Today in the site's time zone, as YYYY-MM-DD. */
export function today(timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
