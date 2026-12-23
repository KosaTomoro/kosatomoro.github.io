// Applies the owner's List100 drafts to the file on main, and takes a publish back, one goal at a time: a draft
// carries the goal as it was on main when the editing began (its base), so a goal changed elsewhere since is a
// conflict, while changes to other goals or other files are not. The result is checked with the site's own rules
// (_shared/content-schema.ts, a copy of src/lib/content-schema.ts) and written the way the site writes its data
// files: JSON.stringify(value, null, 2) and a final newline, the goals the publish did not touch left as they were.
import { checkLifeList, type LifeItem } from '../_shared/content-schema.ts';

export type Draft = { id: string; kind: string; item_key: string; data: unknown; base: unknown; revision: number };
export type Change = {
  kind: 'list100';
  key: string;
  change: 'add' | 'edit' | 'status' | 'hide' | 'show';
  before: LifeItem | null;
  after: LifeItem;
};
export type Refusal = {
  ok: false;
  error: 'conflict' | 'invalid_content' | 'main_invalid' | 'undo_conflict';
  keys: string[];
  detail?: 'list_full' | 'key_mismatch';
};

/** The same value whatever the order of its keys, for comparing goals. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** One goal checked on its own, in the form the site writes it, or null when the rules refuse it. */
function checkedGoal(value: unknown): LifeItem | null {
  try {
    return checkLifeList([value])[0] ?? null;
  } catch {
    return null;
  }
}

type Parsed = { raw: Record<string, unknown>[]; goals: LifeItem[] };
function parseList(text: string | null): Parsed | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    const goals = checkLifeList(raw);
    return { raw: raw as Record<string, unknown>[], goals };
  } catch {
    return null;
  }
}

function classify(before: LifeItem | null, after: LifeItem): Change['change'] {
  if (!before) return 'add';
  if (!before.hidden && after.hidden) return 'hide';
  if (before.hidden && !after.hidden) return 'show';
  const rest = (goal: LifeItem) => stable({ ...goal, status: undefined, completed: undefined });
  return rest(before) === rest(after) ? 'status' : 'edit';
}

function serialize(raw: unknown[]) {
  return `${JSON.stringify(raw, null, 2)}\n`;
}

/** Puts a goal into the file in ID order, without moving the others. */
function place(raw: Record<string, unknown>[], goal: LifeItem) {
  const at = raw.findIndex((entry) => entry.id === goal.id);
  if (at >= 0) {
    raw[at] = goal;
    return;
  }
  const after = raw.findIndex((entry) => typeof entry.id === 'number' && entry.id > goal.id);
  if (after < 0) raw.push(goal);
  else raw.splice(after, 0, goal);
}

export type Applied = { ok: true; text: string; changes: Change[]; unchanged: Draft[]; posts: { key: string; slug: string }[] };

/**
 * The file on main with the drafts applied. A draft whose goal on main is already what it says publishes nothing; a
 * goal changed on main since its draft's base is a conflict; a draft the rules refuse is invalid content.
 */
export function applyList100(mainText: string | null, drafts: Draft[]): Applied | Refusal {
  const main = parseList(mainText);
  if (!main) return { ok: false, error: 'main_invalid', keys: [] };
  const raw = [...main.raw];
  const changes: Change[] = [];
  const unchanged: Draft[] = [];
  const invalid: string[] = [];
  const conflicts: string[] = [];
  let mismatch = false;
  for (const draft of drafts) {
    const goal = checkedGoal(draft.data);
    if (!goal) {
      invalid.push(draft.item_key);
      continue;
    }
    if (String(goal.id) !== draft.item_key) {
      invalid.push(draft.item_key);
      mismatch = true;
      continue;
    }
    const current = main.goals.find((item) => item.id === goal.id) ?? null;
    if (current && stable(current) === stable(goal)) {
      unchanged.push(draft);
      continue;
    }
    if (stable(current) !== stable(draft.base ?? null)) {
      conflicts.push(draft.item_key);
      continue;
    }
    changes.push({ kind: 'list100', key: draft.item_key, change: classify(current, goal), before: current, after: goal });
  }
  changes.sort((a, b) => Number(a.key) - Number(b.key));
  if (conflicts.length) return { ok: false, error: 'conflict', keys: conflicts };
  if (invalid.length) return { ok: false, error: 'invalid_content', keys: invalid, ...(mismatch ? { detail: 'key_mismatch' as const } : {}) };
  for (const change of changes) place(raw, change.after);
  try {
    checkLifeList(raw);
  } catch {
    return { ok: false, error: 'invalid_content', keys: changes.filter((change) => !change.before).map((change) => change.key), detail: 'list_full' };
  }
  const posts = changes
    .filter((change) => change.after.post && change.after.post !== change.before?.post)
    .map((change) => ({ key: change.key, slug: change.after.post as string }));
  return { ok: true, text: serialize(raw), changes, unchanged, posts };
}

export type Undone = { ok: true; text: string; posts: { key: string; slug: string }[] };

/**
 * The file on main with a publish taken back: every goal it changed must still be what it published, and gets back
 * what it was before (a goal it added leaves the file).
 */
export function undoList100(mainText: string | null, changes: Change[]): Undone | Refusal {
  const main = parseList(mainText);
  if (!main) return { ok: false, error: 'main_invalid', keys: [] };
  const raw = [...main.raw];
  const moved = changes.filter((change) => stable(main.goals.find((goal) => String(goal.id) === change.key) ?? null) !== stable(change.after));
  if (moved.length) return { ok: false, error: 'undo_conflict', keys: moved.map((change) => change.key) };
  for (const change of changes) {
    // The record comes back from Postgres, whose jsonb keeps keys in its own order: the rules give the goal back in
    // the order the site writes.
    const before = change.before ? checkedGoal(change.before) : null;
    if (change.before && !before) return { ok: false, error: 'main_invalid', keys: [] };
    if (before) place(raw, before);
    else raw.splice(raw.findIndex((entry) => String(entry.id) === change.key), 1);
  }
  try {
    checkLifeList(raw);
  } catch {
    return { ok: false, error: 'main_invalid', keys: [] };
  }
  const posts = changes
    .filter((change) => change.before?.post && change.before.post !== change.after.post)
    .map((change) => ({ key: change.key, slug: change.before?.post as string }));
  return { ok: true, text: serialize(raw), posts };
}

const changeWords: Record<Change['change'], (change: Change) => string> = {
  add: () => 'add',
  edit: () => 'edit',
  status: (change) => `status ${change.before?.status} → ${change.after.status}`,
  hide: () => 'take offline',
  show: () => 'put back online',
};

/**
 * The commit message: what changed, goal by goal, without any of the goals' text, and a trailer that ties the commit
 * to its publish record.
 */
export function commitMessage(kind: 'publish' | 'undo', id: string, changes: Change[]) {
  const count = `${changes.length} change${changes.length === 1 ? '' : 's'}`;
  const lines = changes.map((change) => `- List100 #${change.key}: ${changeWords[change.change](change)}`);
  return kind === 'publish'
    ? { headline: `Publish from console: ${count}`, body: `${lines.join('\n')}\n\nConsole-Publish: ${id}` }
    : { headline: `Undo console publish: ${count}`, body: `${lines.join('\n')}\n\nConsole-Undo: ${id}` };
}

/** Whether a commit message carries the trailer of this publish or undo. */
export const hasTrailer = (message: string, kind: 'publish' | 'undo', id: string) =>
  message.split('\n').some((line) => line.trim() === `${kind === 'publish' ? 'Console-Publish' : 'Console-Undo'}: ${id}`);

/** Whether an article file on main is published: front matter with draft: false. */
export function isPublishedArticle(text: string | null) {
  if (!text) return false;
  const match = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  return !!match && /^draft:\s*false\s*$/m.test(match[1]);
}
