// 关于 in the console: what the profile (src/data/profile.json) must meet before it is published, said in Chinese field
// by field, the form it is saved in, and how a change to it is described. The rules are the site's own
// (src/lib/content-schema.ts, with checkProfile itself as the last word), and the avatar rule is the publish function's
// (content.ts's avatarChange). The rules come from the copy in console-rules/, for the reason console-goals.ts gives.
import { charCount, checkProfile, isCalendarMonth, limits } from './console-rules/content-schema.ts';
import { sameGoal, type Profile } from './console-publish';
import type { Problem } from './console-curiosity-items';

export type Job = Profile['experience'][number];
export type Language = 'zh' | 'en';
export const languages: readonly Language[] = ['zh', 'en'];
export const jobFields = ['start', 'end', 'company', 'status', 'role'] as const;

/** Where the site serves avatar files, and the names the console gives them. */
const avatarPrefix = '/images/';
export const avatarFile = (path: string | undefined) => (path?.startsWith(avatarPrefix) ? path.slice(avatarPrefix.length) : '');
export const avatarPath = (name: string) => `${avatarPrefix}${name}`;
const consoleAvatar = (path: string, type: 'jpg' | 'webp') => new RegExp(`^avatar-[0-9a-f]{12}\\.${type}$`).test(avatarFile(path));

/** A piece of text that is missing or too long, or nothing. */
export function textProblem(value: string, max: number, name: string, unit: '字' | '个字符'): string {
  const count = charCount(value.trim());
  if (!count) return `请填写${name}。`;
  return count > max ? `${name}最多 ${max} ${unit}，现在 ${count} ${unit}。` : '';
}

/** What is wrong with one job, field by field. */
export function checkJob(job: Job): Problem[] {
  const problems: Problem[] = [];
  const say = (field: string, message: string) => { if (message) problems.push({ field, message }); };
  for (const [field, name] of [['start', '开始'], ['end', '结束']] as const) {
    if (!isCalendarMonth(job[field])) say(field, `请按 YYYY-MM 填${name}年月，比如 2025-06。`);
  }
  if (isCalendarMonth(job.start) && isCalendarMonth(job.end) && job.end < job.start) say('end', '结束年月不能早于开始年月。');
  say('company', textProblem(job.company, limits.profile.company, '公司', '个字符'));
  say('status', textProblem(job.status, limits.profile.jobStatus, '状态', '个字符'));
  say('role', textProblem(job.role, limits.profile.role, '职位', '个字符'));
  return problems;
}

/** The text fields that come in both languages, with their names; the intro and the rest are checked on their own. */
export const pairs = [
  { field: 'tagline', name: '首页标题短句' },
  { field: 'description', name: '站点简介' },
  { field: 'personalLine', name: '个人短句' },
  { field: 'welcome', name: '欢迎语' },
] as const;
const languageName = { zh: '中文', en: '英文' } as const;
const unit = { zh: '字', en: '个字符' } as const;

/**
 * What would stop this profile from being published, field by field. `main` is the profile on the site: an avatar that
 * differs from it must be a new one the console made, a whole set of its own. One the draft never changed (the same as
 * in `base`, the profile its editing began from) is not asked about: main has moved on, and the publish says so.
 */
export function checkProfileFields(profile: Profile, main: Profile, base: Profile = main): Problem[] {
  const problems: Problem[] = [];
  const say = (field: string, message: string) => { if (message) problems.push({ field, message }); };
  for (const { field, name } of pairs) {
    for (const language of languages) say(`${field}.${language}`, textProblem(profile[field][language], limits.profile[field][language], `${languageName[language]}${name}`, unit[language]));
  }
  say('motto', textProblem(profile.motto, limits.profile.motto, '座右铭', '个字符'));
  for (const language of languages) {
    const paragraphs = profile.intro[language];
    if (!paragraphs.length || paragraphs.length > limits.profile.paragraphs) say(`intro.${language}`, `${languageName[language]}简介要有 1 到 ${limits.profile.paragraphs} 段。`);
    paragraphs.forEach((paragraph, index) => say(`intro.${language}.${index}`,
      textProblem(paragraph, limits.profile.intro[language], `${languageName[language]}简介第 ${index + 1} 段`, unit[language])));
  }
  if (!isCalendarMonth(profile.birth)) say('birth', '请按 YYYY-MM 填出生年月，比如 2002-12。');
  if (profile.experience.length > limits.profile.jobs) say('experience', `工作经历最多 ${limits.profile.jobs} 段。`);
  profile.experience.forEach((job, index) => {
    for (const problem of checkJob(job)) say(`experience.${index}.${problem.field}`, `第 ${index + 1} 段工作经历：${problem.message}`);
  });
  if (!sameGoal(profile.avatar, main.avatar) && !sameGoal(profile.avatar, base.avatar)) {
    const { jpg, webp, avif, size } = profile.avatar;
    if (jpg === main.avatar.jpg || (webp !== undefined && webp === main.avatar.webp) || avif !== undefined || size !== 400
      || !consoleAvatar(jpg, 'jpg') || (webp !== undefined && !consoleAvatar(webp, 'webp'))) {
      say('avatar', '头像没有准备好，请重新选一张。');
    }
  }
  if (!problems.length) {
    try {
      checkProfile(profile);
    } catch {
      say('list', '没有通过网站的规则检查。');
    }
  }
  return problems;
}

/** The jobs newest first by start, as the page lists them; an empty start goes last. */
export const sortJobs = <T extends { start: string }>(jobs: readonly T[]) => [...jobs].sort((a, b) => b.start.localeCompare(a.start));

// A paragraph is one paragraph: a line break typed or pasted into it joins the lines, with no space between Chinese ones.
const oneLine = (text: string) => text.replace(/([　-鿿＀-￯])[ \t]*[\r\n]+\s*(?=[　-鿿＀-￯])/g, '$1').replace(/\s*[\r\n]+\s*/g, ' ').trim();

/**
 * A profile written as the site writes it: trimmed text, the fields in the site's order, and the jobs newest first once
 * any job changed (a list the owner did not touch stays in the order main has it).
 */
export function tidyProfile(profile: Profile, main: Profile | null): Profile {
  const side = (value: { zh?: string; en?: string } | undefined) => ({ zh: oneLine(value?.zh ?? ''), en: oneLine(value?.en ?? '') });
  const paragraphs = (value: string[] | undefined) => (value ?? []).map(oneLine);
  const jobs = (profile.experience ?? []).map((job) => ({
    start: (job.start ?? '').trim(), end: (job.end ?? '').trim(), company: oneLine(job.company ?? ''), status: oneLine(job.status ?? ''), role: oneLine(job.role ?? ''),
  }));
  const sorted = sortJobs(jobs);
  const experience = main && sameGoal(sortJobs(main.experience), sorted) ? main.experience.map((job) => ({ ...job })) : sorted;
  const { jpg, webp, avif, size } = profile.avatar;
  return {
    tagline: side(profile.tagline), description: side(profile.description), motto: oneLine(profile.motto ?? ''),
    personalLine: side(profile.personalLine), welcome: side(profile.welcome),
    intro: { zh: paragraphs(profile.intro?.zh), en: paragraphs(profile.intro?.en) },
    avatar: { jpg, ...(webp ? { webp } : {}), ...(avif ? { avif } : {}), size },
    birth: (profile.birth ?? '').trim(), experience,
  };
}

/** One line for the checklist and the history: "修改关于（头像、欢迎语）". */
export function describeProfile(before: Profile | null, after: Profile) {
  if (!before) return '修改关于';
  const parts = ([
    ['头像', before.avatar, after.avatar], ['首页标题短句', before.tagline, after.tagline], ['站点简介', before.description, after.description],
    ['座右铭', before.motto, after.motto], ['个人短句', before.personalLine, after.personalLine], ['欢迎语', before.welcome, after.welcome],
    ['简介段落', before.intro, after.intro], ['出生年月', before.birth, after.birth], ['工作经历', sortJobs(before.experience), sortJobs(after.experience)],
  ] as const).filter(([, a, b]) => !sameGoal(a, b)).map(([name]) => name);
  return `修改关于（${parts.join('、') || '内容'}）`;
}

/** The profile's text, for copying out when a conflict stops a save. */
export const profileText = (profile: Profile) => [
  ...pairs.flatMap(({ field, name }) => [`${name}（中文）：${profile[field].zh}`, `${name}（英文）：${profile[field].en}`]),
  `座右铭：${profile.motto}`,
  ...languages.flatMap((language) => profile.intro[language].map((paragraph, index) => `简介第 ${index + 1} 段（${languageName[language]}）：${paragraph}`)),
  `出生年月：${profile.birth}`,
  ...profile.experience.map((job, index) => `工作经历 ${index + 1}：${job.start} — ${job.end} ${job.company}（${job.status}）${job.role}`),
].join('\n');

/** The commit message's line for the change (supabase/functions/console-publish/content.ts writes the same). */
export const profileLine = '- Profile: edit';
