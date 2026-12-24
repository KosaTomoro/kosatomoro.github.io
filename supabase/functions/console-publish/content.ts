// Applies the owner's drafts to the data files on main, and takes a publish back, one item at a time: List100 goals
// (src/data/list100.json), videos (videos.json), small facts (curiosities.json) and the home page's profile
// (profile.json, one item, the whole file), in any mix. A draft carries the item as it was on main when the editing
// began (its base), so an item changed elsewhere since is a conflict, while changes to other items or other files are
// not. Each file is checked with the site's own rules (_shared/content-schema.ts, a copy of src/lib/content-schema.ts)
// and written the way the site writes its data files: JSON.stringify(value, null, 2) and a final newline, the items the
// publish did not touch left as they were.
import { checkCuriosities, checkLifeList, checkProfile, checkVideos, type Curiosity, type LifeItem, type Profile, type Video } from '../_shared/content-schema.ts';
import { avatars, kindPaths, type DataKind, type Kind } from './config.ts';

export type Item = LifeItem | Video | Curiosity | Profile;
/** An item of a list file: a goal, a video or a fact. */
type ListItem = LifeItem | Video | Curiosity;
export type Draft = { id: string; kind: string; item_key: string; data: unknown; base: unknown; revision: number };
export type ChangeKind = 'add' | 'edit' | 'status' | 'hide' | 'show' | 'delete';
/** A change to one item; an article's (articles.ts) has the article's files, and no after when it is deleted. */
export type Change = { kind: Kind; key: string; change: ChangeKind; before: Item | null; after: Item };
export type Refusal = {
  ok: false;
  error: 'conflict' | 'invalid_content' | 'main_invalid' | 'undo_conflict';
  /** List100 goals by their ID, as the Phase 2 console reads them; other items as kind:key (video:<ID>, fact:<id>). */
  keys: string[];
  detail?: string;
};

/** The kinds kept in data files, in the order a commit lists them; articles come after them. */
export const kinds = Object.keys(kindPaths) as DataKind[];
/** The kinds whose file is a list of items; the profile's file is the one item it holds. */
type ListKind = Exclude<DataKind, 'profile'>;
/** How an answer names an item: a List100 goal by its ID alone, anything else as kind:key. */
export const qualify = (kind: string, key: string) => (kind === 'list100' ? key : `${kind}:${key}`);

/** The same value whatever the order of its keys, for comparing items. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function plainChange(before: ListItem | null, after: ListItem): ChangeKind {
  if (!before) return 'add';
  if (!before.hidden && after.hidden) return 'hide';
  if (before.hidden && !after.hidden) return 'show';
  return 'edit';
}

type Spec = {
  check: (value: unknown) => ListItem[];
  key: (item: ListItem) => string;
  /** A new item goes into the file before the first entry it sorts ahead of: the file's own order. */
  ahead: (item: ListItem, entry: Record<string, unknown>) => boolean;
  classify: (before: ListItem | null, after: ListItem) => ChangeKind;
  /** How the commit message names it. */
  label: (key: string) => string;
  /** The order changes are listed in. */
  order: (a: string, b: string) => number;
};
const byNumber = (a: string, b: string) => Number(a) - Number(b);
const specs: Record<ListKind, Spec> = {
  list100: {
    check: checkLifeList,
    key: (item) => String((item as LifeItem).id),
    ahead: (item, entry) => typeof entry.id === 'number' && entry.id > (item as LifeItem).id,
    classify: (before, after) => {
      const kind = plainChange(before, after);
      if (kind !== 'edit') return kind;
      const rest = (goal: ListItem) => stable({ ...goal, status: undefined, completed: undefined });
      return rest(before!) === rest(after) ? 'status' : 'edit';
    },
    label: (key) => `List100 #${key}`,
    order: byNumber,
  },
  // Newest first, as the page lists them.
  video: {
    check: checkVideos,
    key: (item) => (item as Video).youtube,
    ahead: (item, entry) => typeof entry.date === 'string' && entry.date < (item as Video).date,
    classify: plainChange,
    label: (key) => `Video ${key}`,
    order: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  },
  // Highest id first, as the file keeps them.
  fact: {
    check: checkCuriosities,
    key: (item) => String((item as Curiosity).id),
    ahead: (item, entry) => typeof entry.id === 'number' && entry.id < (item as Curiosity).id,
    classify: plainChange,
    label: (key) => `Fact #${key}`,
    order: byNumber,
  },
};

/** One item checked on its own, in the form the site writes it, or null when the rules refuse it. */
function checked(kind: ListKind, value: unknown): ListItem | null {
  try {
    return specs[kind].check([value])[0] ?? null;
  } catch {
    return null;
  }
}
/** The profile checked, in the form the site writes it, or null when the rules refuse it. */
function checkedProfile(value: unknown): Profile | null {
  try {
    return checkProfile(value);
  } catch {
    return null;
  }
}

/** The profile file on main as the rules read it, or null when it is missing or refused. */
function parseProfile(text: string | null | undefined): Profile | null {
  if (text === null || text === undefined) return null;
  try {
    return checkProfile(JSON.parse(text));
  } catch {
    return null;
  }
}

type Parsed = { raw: Record<string, unknown>[]; items: ListItem[] };
function parse(kind: ListKind, text: string | null | undefined): Parsed | null {
  if (text === null || text === undefined) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    const items = specs[kind].check(raw);
    return { raw: raw as Record<string, unknown>[], items };
  } catch {
    return null;
  }
}

const serialize = (raw: unknown) => `${JSON.stringify(raw, null, 2)}\n`;

/** Puts an item into its file: in place when it is there, else where the file's order puts it, without moving others. */
function place(kind: ListKind, raw: Record<string, unknown>[], item: ListItem) {
  const spec = specs[kind];
  const at = raw.findIndex((entry) => spec.key(entry as ListItem) === spec.key(item));
  if (at >= 0) {
    raw[at] = item;
    return;
  }
  const next = raw.findIndex((entry) => spec.ahead(item, entry));
  if (next < 0) raw.push(item);
  else raw.splice(next, 0, item);
}

const sortChanges = (changes: Change[]) =>
  changes.sort((a, b) => kinds.indexOf(a.kind as DataKind) - kinds.indexOf(b.kind as DataKind) || (a.kind === 'profile' || b.kind === 'profile' ? 0 : specs[a.kind as ListKind].order(a.key, b.key)));

export type Applied = {
  ok: true;
  /** Every data file the publish changes, with its new text. */
  files: { path: string; text: string }[];
  changes: Change[];
  unchanged: Draft[];
  /** Articles that List100 goals newly link to, which must be published on main. */
  posts: { key: string; slug: string }[];
};

/**
 * The files on main with the drafts applied. A draft whose item on main is already what it says publishes nothing; an
 * item changed on main since its draft's base is a conflict; a draft the rules refuse is invalid content. Any of
 * these in one kind stops the whole publish, so a publish lands entirely or not at all.
 */
export function applyDrafts(mainFiles: Record<string, string | null>, drafts: Draft[]): Applied | Refusal {
  const files: { path: string; text: string }[] = [];
  const changes: Change[] = [];
  const unchanged: Draft[] = [];
  const invalid: string[] = [];
  const conflicts: string[] = [];
  let detail: string | undefined;
  for (const kind of kinds) {
    const mine = drafts.filter((draft) => draft.kind === kind);
    if (!mine.length) continue;
    if (kind === 'profile') {
      // The profile is the whole file: one item, always there (a commit only ever changes it), keyed "profile".
      const main = parseProfile(mainFiles[kindPaths.profile]);
      if (!main) return { ok: false, error: 'main_invalid', keys: [] };
      let found: Change | null = null;
      for (const draft of mine) {
        const item = checkedProfile(draft.data);
        const name = qualify(kind, draft.item_key);
        if (!item) invalid.push(name);
        else if (draft.item_key !== 'profile') {
          invalid.push(name);
          detail ??= 'key_mismatch';
        } else if (stable(main) === stable(item)) unchanged.push(draft);
        else if (stable(main) !== stable(draft.base ?? null)) conflicts.push(name);
        else found = { kind, key: 'profile', change: 'edit', before: main, after: item };
      }
      if (found) {
        files.push({ path: kindPaths.profile, text: serialize(found.after) });
        changes.push(found);
      }
      continue;
    }
    const main = parse(kind, mainFiles[kindPaths[kind]]);
    if (!main) return { ok: false, error: 'main_invalid', keys: [] };
    const spec = specs[kind];
    const raw = [...main.raw];
    const found: Change[] = [];
    for (const draft of mine) {
      const item = checked(kind, draft.data);
      const name = qualify(kind, draft.item_key);
      if (!item) {
        invalid.push(name);
        continue;
      }
      if (spec.key(item) !== draft.item_key) {
        invalid.push(name);
        detail ??= 'key_mismatch';
        continue;
      }
      const current = main.items.find((entry) => spec.key(entry) === draft.item_key) ?? null;
      if (current && stable(current) === stable(item)) {
        unchanged.push(draft);
        continue;
      }
      if (stable(current) !== stable(draft.base ?? null)) {
        conflicts.push(name);
        continue;
      }
      found.push({ kind, key: draft.item_key, change: spec.classify(current, item), before: current, after: item });
    }
    if (!found.length) continue;
    for (const change of found) place(kind, raw, change.after as ListItem);
    try {
      spec.check(raw);
    } catch {
      // The file as a whole breaks a rule no single item does: List100's hundred goals, mostly. The items it adds
      // are named, or every item when it adds none.
      const added = found.filter((change) => !change.before);
      invalid.push(...(added.length ? added : found).map((change) => qualify(kind, change.key)));
      if (kind === 'list100' && added.length) detail ??= 'list_full';
      continue;
    }
    files.push({ path: kindPaths[kind], text: serialize(raw) });
    changes.push(...found);
  }
  if (conflicts.length) return { ok: false, error: 'conflict', keys: conflicts };
  if (invalid.length) return { ok: false, error: 'invalid_content', keys: invalid, ...(detail ? { detail } : {}) };
  sortChanges(changes);
  const posts = changes
    .filter((change) => change.kind === 'list100')
    .map((change) => ({ change, after: change.after as LifeItem, before: change.before as LifeItem | null }))
    .filter(({ after, before }) => after.post && after.post !== before?.post)
    .map(({ change, after }) => ({ key: change.key, slug: after.post as string }));
  return { ok: true, files, changes, unchanged, posts };
}

/** The List100 file on main with List100 drafts applied: what the Phase 2 function did, kept for its tests. */
export function applyList100(mainText: string | null, drafts: Draft[]) {
  const applied = applyDrafts({ [kindPaths.list100]: mainText }, drafts.map((draft) => ({ ...draft, kind: 'list100' })));
  if (!applied.ok) return applied;
  return { ok: true as const, text: applied.files[0]?.text ?? mainText ?? '', changes: applied.changes, unchanged: applied.unchanged, posts: applied.posts };
}

export type Undone = { ok: true; files: { path: string; text: string }[]; posts: { key: string; slug: string }[] };

/**
 * The files on main with a publish taken back: every item it changed must still be what it published, and gets back
 * what it was before (an item it added leaves its file). Covers are files of their own and are not touched: one the
 * publish added stays in the repository, no longer used, and the one before is still there to be used again.
 */
export function undoChanges(mainFiles: Record<string, string | null>, changes: Change[]): Undone | Refusal {
  const files: { path: string; text: string }[] = [];
  const moved: string[] = [];
  const parsed = new Map<ListKind, Parsed>();
  let profile: Profile | null = null;
  for (const kind of kinds) {
    const mine = changes.filter((change) => change.kind === kind);
    if (!mine.length) continue;
    if (kind === 'profile') {
      const main = parseProfile(mainFiles[kindPaths.profile]);
      if (!main) return { ok: false, error: 'main_invalid', keys: [] };
      if (mine.some((change) => stable(main) !== stable(change.after))) moved.push(qualify(kind, 'profile'));
      // What the profile was before; the record comes back from Postgres, whose jsonb keeps keys in its own order.
      const before = mine[0].before ? checkedProfile(mine[0].before) : null;
      if (!before) return { ok: false, error: 'main_invalid', keys: [] };
      profile = before;
      continue;
    }
    const main = parse(kind, mainFiles[kindPaths[kind]]);
    if (!main) return { ok: false, error: 'main_invalid', keys: [] };
    parsed.set(kind, main);
    const spec = specs[kind];
    moved.push(...mine
      .filter((change) => stable(main.items.find((item) => spec.key(item) === change.key) ?? null) !== stable(change.after))
      .map((change) => qualify(kind, change.key)));
  }
  if (moved.length) return { ok: false, error: 'undo_conflict', keys: moved };
  for (const [kind, main] of parsed) {
    const spec = specs[kind];
    const raw = [...main.raw];
    for (const change of changes.filter((item) => item.kind === kind)) {
      // The record comes back from Postgres, whose jsonb keeps keys in its own order: the rules give the item back in
      // the order the site writes.
      const before = change.before ? checked(kind, change.before) : null;
      if (change.before && !before) return { ok: false, error: 'main_invalid', keys: [] };
      if (before) place(kind, raw, before);
      else raw.splice(raw.findIndex((entry) => spec.key(entry as ListItem) === change.key), 1);
    }
    try {
      spec.check(raw);
    } catch {
      return { ok: false, error: 'main_invalid', keys: [] };
    }
    files.push({ path: kindPaths[kind], text: serialize(raw) });
  }
  if (profile) files.push({ path: kindPaths.profile, text: serialize(profile) });
  const posts = changes
    .filter((change) => change.kind === 'list100')
    .map((change) => ({ change, before: change.before as LifeItem | null, after: change.after as LifeItem }))
    .filter(({ before, after }) => before?.post && before.post !== after.post)
    .map(({ change, before }) => ({ key: change.key, slug: before?.post as string }));
  return { ok: true, files, posts };
}

/** The List100 file on main with a publish taken back: what the Phase 2 function did, kept for its tests. */
export function undoList100(mainText: string | null, changes: Change[]) {
  const undone = undoChanges({ [kindPaths.list100]: mainText }, changes);
  if (!undone.ok) return undone;
  return { ok: true as const, text: undone.files[0]?.text ?? mainText ?? '', posts: undone.posts };
}

const changeWords: Record<ChangeKind, (change: Change) => string> = {
  add: () => 'add',
  edit: () => 'edit',
  status: (change) => `status ${(change.before as LifeItem | null)?.status} → ${(change.after as LifeItem).status}`,
  hide: () => 'take offline',
  show: () => 'put back online',
  delete: () => 'delete',
};
const label = (change: Change) => (change.kind === 'profile' ? 'Profile' : change.kind === 'article' ? `Article ${change.key}` : specs[change.kind as ListKind].label(change.key));

/**
 * The commit message: what changed, item by item, without any of the items' text, and a trailer that ties the commit
 * to its publish record. Covers it adds are listed by the commit itself, as files.
 */
export function commitMessage(kind: 'publish' | 'undo', id: string, changes: Change[]) {
  const count = `${changes.length} change${changes.length === 1 ? '' : 's'}`;
  const lines = changes.map((change) => `- ${label(change)}: ${changeWords[change.change](change)}`);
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

/** Every video's cover path, as the file on main names it. */
export function coverPaths(text: string | null | undefined) {
  const videos = parse('video', text);
  return videos ? videos.items.map((video) => (video as Video).cover) : [];
}

/** An avatar file the console names: /images/avatar-<12 hex digits>.<type>, given as its file name; '' for anything else. */
export function avatarName(path: string | undefined, type: 'jpg' | 'webp') {
  const prefix = `/${avatars.folder.replace(/^public\//, '')}/`;
  const name = path?.startsWith(prefix) ? path.slice(prefix.length) : '';
  return avatars.name.test(name) && name.endsWith(`.${type}`) ? name : '';
}

/**
 * What a profile change does to the avatar: nothing (the same avatar), or a new set, whose files are listed by name. A
 * new avatar is always a whole set made at once: a new JPEG (the social card), a new WebP for the page or none (Safari
 * makes only the JPEG), no AVIF (a browser cannot make one, so the old one goes), and the rule's size. Anything else
 * would show one picture on the page and another on the social card: avatar_set. A file named any other way than the
 * console names avatars: avatar_path.
 */
export function avatarChange(before: Profile['avatar'], after: Profile['avatar']): { files: string[] } | { problem: 'avatar_set' | 'avatar_path' } {
  if (stable(before) === stable(after)) return { files: [] };
  if (after.jpg === before.jpg || after.avif !== undefined || after.size !== avatars.side || (after.webp !== undefined && after.webp === before.webp)) {
    return { problem: 'avatar_set' };
  }
  const jpg = avatarName(after.jpg, 'jpg');
  const webp = after.webp === undefined ? null : avatarName(after.webp, 'webp');
  if (!jpg || webp === '') return { problem: 'avatar_path' };
  return { files: webp ? [jpg, webp] : [jpg] };
}

/** The files an avatar uses, by name in its folder: the JPEG, and the WebP and AVIF when it has them. */
export function avatarFiles(avatar: Profile['avatar']) {
  const prefix = `/${avatars.folder.replace(/^public\//, '')}/`;
  return [avatar.jpg, avatar.webp, avatar.avif].filter((path): path is string => !!path).map((path) => (path.startsWith(prefix) ? path.slice(prefix.length) : path));
}
