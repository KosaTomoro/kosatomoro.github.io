// The content rules in src/lib/content-schema.ts, checked one by one. Node loads the TypeScript module directly, so
// these run in milliseconds; scripts/test-content.mjs checks that a real build stops on them too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { charCount, checkCuriosities, checkLifeList, checkProfile, checkTagName, checkVideos, isPostSlug, monthLabel } from '../src/lib/content-schema.ts';

const data = (name) => JSON.parse(readFileSync(new URL(`../src/data/${name}.json`, import.meta.url), 'utf8'));
// A valid entry of each kind, changed by `edit` before the check runs.
const video = (edit = (entry) => entry) => [edit({ youtube: 'abcdefghijk', date: '2026-05-27', duration: '2:35', cover: '/images/videos/abcdefghijk.webp', zh: { tag: '旅行', title: '标题' }, en: { tag: 'Travel', title: 'Title' } })];
const fact = (edit = (entry) => entry) => [edit({ id: 1, date: '2026-12-09', zh: { topic: '海洋', title: '标题', body: '正文' }, en: { topic: 'Ocean', title: 'Title', body: 'Text.' } })];
const goal = (edit = (entry) => entry) => [edit({ id: 1, status: 'todo', title: { zh: '目标', en: 'A goal' } })];
// A stand-in profile, not the site's own: the owner edits that one from the console, and these cases must not depend on
// how many jobs it lists or when they started. src/data's own is checked whole, below.
const profile = (edit = (value) => value) => edit({
  tagline: { zh: '标题', en: 'Title' }, description: { zh: '简介', en: 'A description' }, motto: 'A motto.',
  personalLine: { zh: '短句', en: 'A line' }, welcome: { zh: '欢迎', en: 'Welcome' }, intro: { zh: ['一段'], en: ['A paragraph'] },
  avatar: { jpg: '/images/avatar.jpg', webp: '/images/avatar.webp', avif: '/images/avatar.avif', size: 400 },
  birth: '2001-02', experience: [{ start: '2025-06', end: '2026-12', company: 'Company', status: 'Full-time', role: 'Role' }],
});
const refuses = (run, message) => assert.throws(run, (error) => message.test(error.message), `expected ${message}`);

test('the content in src/data meets every rule', () => {
  assert.equal(checkVideos(data('videos')).length, data('videos').length);
  assert.equal(checkCuriosities(data('curiosities')).length, data('curiosities').length);
  assert.equal(checkLifeList(data('list100')).length, data('list100').length);
  checkProfile(data('profile'));
  for (const [tag, value] of Object.entries(data('tags'))) checkTagName(tag, value);
});

test('lengths count characters as a reader does', () => {
  assert.equal(charCount('章鱼'), 2);
  assert.equal(charCount('🎉 ok'), 4);
  assert.equal(monthLabel('2025-06'), '2025.6');
  assert.equal(monthLabel('2002-12'), '2002.12');
});

test('a video needs both languages, a real ID, date, duration and cover, within the limits', () => {
  assert.deepEqual(checkVideos(video())[0].en, { tag: 'Travel', title: 'Title' });
  refuses(() => checkVideos(video((v) => ({ ...v, youtube: 'https://youtu.be/abcdefghijk' }))), /needs the 11-character YouTube ID from its link/);
  refuses(() => checkVideos(video((v) => ({ ...v, date: '2026-02-30' }))), /needs a real YYYY-MM-DD date, got "2026-02-30"/);
  refuses(() => checkVideos(video((v) => ({ ...v, duration: '155' }))), /needs its duration written m:ss/);
  refuses(() => checkVideos(video((v) => ({ ...v, cover: 'https://i.ytimg.com/vi/x/maxresdefault.jpg' }))), /needs a cover image under \/images\//);
  refuses(() => checkVideos(video((v) => ({ ...v, en: { tag: 'Travel' } }))), /needs an English title/);
  refuses(() => checkVideos(video((v) => ({ ...v, en: undefined }))), /needs its English text/);
  refuses(() => checkVideos(video((v) => ({ ...v, zh: { tag: '旅行', title: '  ' } }))), /needs a Chinese title/);
  refuses(() => checkVideos(video((v) => ({ ...v, zh: { tag: '旅行', title: '长'.repeat(41) } }))), /Chinese title in 40 characters or fewer, not 41/);
  refuses(() => checkVideos(video((v) => ({ ...v, en: { tag: 'T'.repeat(21), title: 'Title' } }))), /English tag in 20 characters or fewer/);
  refuses(() => checkVideos(video((v) => ({ ...v, en: { tag: 'Travel ', title: 'Title' } }))), /has spaces around an English tag/);
  refuses(() => checkVideos(video((v) => ({ ...v, hiden: true }))), /a field the site does not use: "hiden"/);
  refuses(() => checkVideos(video((v) => ({ ...v, hidden: 'yes' }))), /"hidden" to be true or false/);
  // A hidden video keeps its YouTube ID: listing the same video again is refused.
  const [first] = video();
  refuses(() => checkVideos([{ ...first, hidden: true }, first]), /is listed twice/);
  assert.equal(checkVideos([{ ...first, hidden: true }])[0].hidden, true);
});

test('a fact needs both languages and a unique id, within the limits', () => {
  refuses(() => checkCuriosities(fact((f) => ({ ...f, en: { ...f.en, body: '' } }))), /Curiosity 1 needs an English body/);
  refuses(() => checkCuriosities(fact((f) => ({ ...f, zh: { ...f.zh, topic: '一二三四五六七八九' } }))), /Chinese topic in 8 characters or fewer, not 9/);
  refuses(() => checkCuriosities(fact((f) => ({ ...f, en: { ...f.en, body: 'x'.repeat(1001) } }))), /English body in 1000 characters or fewer/);
  refuses(() => checkCuriosities(fact((f) => ({ ...f, date: '2026-13-01' }))), /Curiosity 1 needs a real YYYY-MM-DD date, got "2026-13-01"/);
  refuses(() => checkCuriosities(fact((f) => ({ ...f, id: 0 }))), /positive whole-number id/);
  const [first] = fact();
  refuses(() => checkCuriosities([{ ...first, hidden: true }, { ...first, date: '2026-12-10' }]), /Curiosity 1 is listed twice/);
});

test('a List100 goal needs both languages, a free ID from 1 to 100 and a valid status', () => {
  assert.equal(checkLifeList(goal())[0].title.en, 'A goal');
  refuses(() => checkLifeList(goal((g) => ({ ...g, title: { zh: '目标' } }))), /List100 #1 needs an English title/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, title: { zh: '长'.repeat(51), en: 'A goal' } }))), /Chinese title in 50 characters or fewer, not 51/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, description: { zh: '说明' } }))), /List100 #1 needs an English description/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, status: 'finished' }))), /status todo, doing or done/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, completed: '2026-02-30' }))), /List100 #1 needs a real YYYY-MM-DD completed date, got "2026-02-30"/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, post: 'Not A Slug' }))), /"post" to be an article's slug/);
  refuses(() => checkLifeList(goal((g) => ({ ...g, id: 101 }))), /List100 IDs must be unique integers from 1 to 100/);
  const [first] = goal();
  // A hidden goal keeps its ID, and still counts towards the hundred.
  refuses(() => checkLifeList([{ ...first, hidden: true }, { ...first, title: { zh: '新目标', en: 'A new goal' } }]), /List100 IDs must be unique/);
  refuses(() => checkLifeList(Array.from({ length: 101 }, (_, index) => ({ ...first, id: index + 1 }))), /List100 IDs must be unique integers from 1 to 100/);
  assert.equal(checkLifeList([{ ...first, hidden: true }])[0].hidden, true);
});

test('the profile needs its text in both languages, an avatar, a birth month and a valid work history', () => {
  refuses(() => checkProfile(profile((p) => ({ ...p, welcome: { zh: '你好' } }))), /needs an English welcome/);
  refuses(() => checkProfile(profile((p) => ({ ...p, personalLine: { ...p.personalLine, zh: '长'.repeat(25) } }))), /Chinese personalLine in 24 characters or fewer, not 25/);
  refuses(() => checkProfile(profile((p) => ({ ...p, intro: { ...p.intro, en: [] } }))), /one to 3 English intro paragraphs/);
  refuses(() => checkProfile(profile((p) => ({ ...p, intro: { ...p.intro, zh: ['一', '二', '三', '四'] } }))), /one to 3 Chinese intro paragraphs/);
  refuses(() => checkProfile(profile((p) => ({ ...p, avatar: { ...p.avatar, jpg: '/images/avatar.webp' } }))), /avatar\.jpg to be an image under \/images\/ ending in \.jpg/);
  refuses(() => checkProfile(profile((p) => ({ ...p, avatar: { ...p.avatar, size: 0 } }))), /needs avatar\.size/);
  refuses(() => checkProfile(profile((p) => ({ ...p, birth: '2002.12' }))), /birth month written YYYY-MM/);
  refuses(() => checkProfile(profile((p) => ({ ...p, experience: [{ ...p.experience[0], end: '2020-01' }] }))), /job 1 ends before it starts/);
  refuses(() => checkProfile(profile((p) => ({ ...p, experience: Array(7).fill(p.experience[0]) }))), /at most 6 jobs/);
  refuses(() => checkProfile(profile((p) => ({ ...p, experience: [{ ...p.experience[0], role: 'r'.repeat(61) }] }))), /role in 60 characters or fewer/);
  refuses(() => checkProfile(profile((p) => ({ ...p, name: 'Someone' }))), /a field the site does not use: "name"/);
  // Optional avatar formats may go; the JPEG stays, as the social card and the structured-data image.
  assert.deepEqual(Object.keys(checkProfile(profile((p) => ({ ...p, avatar: { jpg: p.avatar.jpg, size: 400 } }))).avatar), ['jpg', 'size']);
});

test('a tag translation needs an English name and a clean slug', () => {
  assert.deepEqual(checkTagName('职业思考', { name: 'Career', slug: 'career' }), { name: 'Career', slug: 'career' });
  refuses(() => checkTagName('职业思考', { name: 'Career', slug: 'Career Path' }), /URL slug of lower-case letters/);
  refuses(() => checkTagName('职业思考', { slug: 'career' }), /needs an English name/);
});

test('an article file name must work as its permanent address', () => {
  for (const slug of ['what-i-learned-under-pressure', 'a', 'post-2']) assert.ok(isPostSlug(slug), slug);
  for (const slug of ['Post', 'my_post', '2nd-post', '-post', 'post/deep', 'category', 'page', `a${'b'.repeat(60)}`]) assert.ok(!isPostSlug(slug), slug);
});
