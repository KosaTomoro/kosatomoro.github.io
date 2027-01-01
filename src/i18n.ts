import { categories } from './lib/categories';
import { checkTagName } from './lib/content-schema';
import tagNames from './data/tags.json';

export type Locale = 'zh' | 'en';
export const htmlLanguage = (locale: Locale) => locale === 'zh' ? 'zh-CN' : 'en';
export const otherLocaleOf = (locale: Locale): Locale => locale === 'zh' ? 'en' : 'zh';
// The root serves the English home, so it counts as English like everything under /en.
export const getLocale = (path: string): Locale => path === '/' || path === '/en' || path.startsWith('/en/') ? 'en' : 'zh';
export const withoutLocale = (path: string) => path.replace(/^\/(en|zh)(?=\/|$)/, '') || '/';
// English is the default landing page and its links point at /en; the Chinese home moved to /zh
// while its other pages keep their unprefixed URLs.
export const localPath = (path: string, locale: Locale = 'zh') => locale === 'en' ? `/en${path}` : path === '/' ? '/zh/' : path;
export const otherPath = (path: string) => localPath(withoutLocale(path), otherLocaleOf(getLocale(path)));
export const readingTime = (minutes: number, locale: Locale, short = false) => locale === 'zh' ? `${short ? '' : '约 '}${minutes} 分钟` : `${minutes} min${short ? '' : ' read'}`;
export const articleCount = (count: number, locale: Locale) => locale === 'zh' ? `${count} 篇文章` : `${count} ${count === 1 ? 'post' : 'posts'}`;
export const videoCount = (count: number, locale: Locale) => locale === 'zh' ? `${count} 支视频` : `${count} ${count === 1 ? 'video' : 'videos'}`;
export const curiosityCount = (count: number, locale: Locale) => locale === 'zh' ? `${count} 条收藏` : `${count} ${count === 1 ? 'entry' : 'entries'}`;
export const categoryName = (category: string, locale: Locale) => locale === 'zh' ? category : categories.find(({ name }) => name === category)?.en ?? category;
// Every tag that a translated post uses needs an English name and an English URL slug. A tag written in
// Latin letters (AI, CSS) is its own English name, with a lower-case slug. Any other tag takes both from
// src/data/tags.json, and one missing there stops the build instead of showing Chinese on English pages.
// An entry is checked when a page uses it, so the Ideas scripts that import this module carry none of this.
const tagTranslations: Record<string, unknown> = tagNames;
function englishTag(tag: string) {
  if (Object.hasOwn(tagTranslations, tag)) return checkTagName(tag, tagTranslations[tag]);
  const slug = tag.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  // Only letters, digits and spaces may be derived automatically: 'C++' or 'Node.js' would lose characters
  // and could share an address with another tag, so they need an explicit entry too.
  if (/\p{Script=Han}/u.test(tag) || !/^[a-z0-9-]+$/.test(slug) || slug !== tag.trim().toLowerCase().replace(/\s+/g, '-')) {
    throw new Error(`The tag "${tag}" needs an English name and URL slug. Add it to src/data/tags.json.`);
  }
  return { name: tag, slug };
}
export const tagName = (tag: string, locale: Locale) => locale === 'zh' ? tag : englishTag(tag).name;
/** The tag's segment in a URL: Chinese pages keep the tag itself, English pages use the English slug. */
export const tagSlug = (tag: string, locale: Locale) => locale === 'zh' ? tag : englishTag(tag).slug;

const zh = {
  about: '关于', blog: '文章', archive: '归档', tags: '标签', search: '搜索',
  curiosities: '没用的小玩意', curiositiesEyebrow: '无用之用', curiositiesIntro: '一些没什么用、但知道了会开心一下的小知识。想到了，就收在这里。',
  curiositiesEmpty: '还没有收藏。第一条小知识，正在路上。',
  videos: '影像', facts: '小知识', videoDuration: '时长',
  playVideo: '播放视频：{title}', videoPlayer: 'YouTube 视频：{title}', watchOnYouTube: '在 YouTube 观看',
  nav: '主导航', skip: '跳到正文', newWindow: '（新窗口）',
  switchLight: '切换到浅色主题', switchDark: '切换到深色主题',
  noTranslation: '这篇内容暂时没有英文版本', footer: '保持好奇，持续记录。', shortcuts: '键盘快捷键',
  aboutEyebrow: '关于我', recent: '最近文章',
  profile: '个人资料', avatar: 'Kosa Tomoro 的头像',
  born: '出生于', experience: '工作经历',
  all: '全部', categories: '文章分类', emptyTitle: '这里的故事，还在路上。',
  emptyIntro: '有了新的发现，就写在这里。', otherWriting: '先读读其他文章',
  byYear: '按年份浏览', browseTags: '浏览标签', fullSearch: '全文搜索',
  viewSummaries: '查看文章与摘要', noPosts: '还没有发布的文章。',
  tagsEyebrow: '沿着兴趣，读下去', tagsIntro: '用一个关键词，找到相关的文字。',
  noTags: '文章发布后，标签会出现在这里。', allTags: '所有标签', topic: '主题',
  allPosts: '所有文章', updated: '更新于', contents: '本文目录', articleNav: '文章目录',
  articleAuthor: '作者', articleCategory: '分类', articlePublished: '发布于', articleReadingTime: '阅读时间', articleProgress: '阅读进度',
  returnBlog: '返回文章列表',
  copyLink: '复制链接', linkCopied: '链接已复制',
  copy: '复制', copyLabel: '复制此代码块', codeScroll: '代码，可横向滚动',
  copied: '已复制 ✓', copiedStatus: '代码已复制到剪贴板',
  manualCopy: '请按 Ctrl / ⌘ + C', manualCopyStatus: '已选中代码，请使用系统复制快捷键',
  searchEyebrow: '寻找一个想法', searchIntro: '搜索文章和小知识的标题与正文。',
  postResult: '文章', factResult: '小知识', commands: '命令面板', commandPrompt: '搜索文章、小知识或命令', closeCommands: '关闭命令面板',
  commandHelp: '↑ ↓ 选择　↵ 执行', commandLanguage: '切换到英文', commandFailure: '搜索加载失败，按回车重试',
  searchLabel: '搜索文章和小知识', searchPlaceholder: '例如：AI、阅读、压力…',
  searchStart: '从一个关键词开始。', searching: '正在寻找相关文字…',
  searchFailure: '搜索暂时无法加载，请稍后重试，也可以先浏览归档。',
  searchDev: '本地开发模式未生成索引，请使用生产预览验证搜索。',
  retry: '重试', readPost: '阅读文章',
  noScript: '全文搜索需要 JavaScript。你也可以通过归档或标签查找文章。',
  listIntro: '想做的事，慢慢去做。',
  listIntroTwo: '不急着填满 100 个，也不急着给人生交卷。',
  todo: '想做', doing: '进行中', done: '已完成',
  future: '其余留给未来', possibilities: '100 个可能',
  listArticle: '相关记录', notFound: '页面未找到', detour: '一条小小的岔路',
  lost: '这页文字，好像走丢了。', lostIntro: '链接可能已经改变，或这段故事还没有写下。',
  home: '回到首页', viewBlog: '浏览文章',
  blogIntro: '所有文章，按发布时间排列。', archiveIntro: '按年份浏览全部文章。',
  searchNone: '没有找到与「{query}」相关的结果，试试其他关键词。', searchOne: '找到 1 条结果', searchMany: '找到 {count} 条结果', searchCapped: '找到 {count} 条结果，显示前 30 条',
};
const en: Record<keyof typeof zh, string> = {
  about: 'About', blog: 'Blog', archive: 'Archive', tags: 'Tags', search: 'Search',
  curiosities: 'Curiosities', curiositiesEyebrow: 'A cabinet of curiosities', curiositiesIntro: 'Small facts with no practical use, kept because they are a little bit delightful.',
  curiositiesEmpty: 'Nothing collected yet. The first small fact is on its way.',
  videos: 'Videos', facts: 'Small facts', videoDuration: 'Duration',
  playVideo: 'Play video: {title}', videoPlayer: 'YouTube video: {title}', watchOnYouTube: 'Watch on YouTube',
  nav: 'Main navigation', skip: 'Skip to content', newWindow: ' (opens in a new tab)',
  switchLight: 'Switch to light theme', switchDark: 'Switch to dark theme',
  noTranslation: 'This post is not available in English yet', footer: 'Stay curious. Keep writing.', shortcuts: 'Keyboard shortcuts',
  aboutEyebrow: 'A little about me', recent: 'Recent writing',
  profile: 'Profile', avatar: 'Kosa Tomoro’s avatar',
  born: 'Born', experience: 'Work experience',
  all: 'All', categories: 'Post categories', emptyTitle: 'Nothing here yet.',
  emptyIntro: 'New posts will appear here.', otherWriting: 'Read other posts',
  byYear: 'Browse by year', browseTags: 'Browse tags', fullSearch: 'Search the blog',
  viewSummaries: 'See posts with summaries', noPosts: 'No posts have been published yet.',
  tagsEyebrow: 'Follow your curiosity', tagsIntro: 'Follow a topic to find related writing.',
  noTags: 'Tags will appear when posts are published.', allTags: 'All tags', topic: 'Topic',
  allPosts: 'All posts', updated: 'Updated', contents: 'On this page', articleNav: 'Table of contents',
  articleAuthor: 'Author', articleCategory: 'Category', articlePublished: 'Published', articleReadingTime: 'Reading time', articleProgress: 'Reading progress',
  returnBlog: 'Back to all posts',
  copyLink: 'Copy link', linkCopied: 'Link copied',
  copy: 'Copy', copyLabel: 'Copy this code block', codeScroll: 'Code block, scrolls horizontally',
  copied: 'Copied ✓', copiedStatus: 'Code copied to the clipboard',
  manualCopy: 'Press Ctrl / ⌘ + C', manualCopyStatus: 'Code selected. Use your system copy shortcut.',
  searchEyebrow: 'Find a thought', searchIntro: 'Search titles and full text across posts and facts.',
  postResult: 'Post', factResult: 'Fact', commands: 'Command palette', commandPrompt: 'Search posts, facts or commands', closeCommands: 'Close command palette',
  commandHelp: '↑ ↓ Select　↵ Run', commandLanguage: 'Switch to Chinese', commandFailure: 'Search failed. Press Enter to retry.',
  searchLabel: 'Search posts and facts', searchPlaceholder: 'Try AI, reading, or pressure…',
  searchStart: 'Start with a keyword.', searching: 'Looking for related writing…',
  searchFailure: 'Search could not load. Please try again, or browse the archive.',
  searchDev: 'The search index is not available in development mode. Use the production preview.',
  retry: 'Try again', readPost: 'Read post',
  noScript: 'Full-text search requires JavaScript. You can also browse the archive or tags.',
  listIntro: 'Things I would like to do, one at a time.',
  listIntroTwo: 'No rush to fill a hundred lines. No deadline for a life.',
  todo: 'To do', doing: 'In progress', done: 'Done',
  future: 'Room for what comes next', possibilities: '100 possibilities',
  listArticle: 'Related writing', notFound: 'Page not found', detour: 'A small detour',
  lost: 'This page seems to have wandered off.', lostIntro: 'The link may have changed, or this story has not been written yet.',
  home: 'Back to the home page', viewBlog: 'Browse posts',
  blogIntro: 'Every post, newest first.', archiveIntro: 'Every post, by year.',
  searchNone: 'No results found for “{query}”. Try another keyword.', searchOne: 'Found 1 result.', searchMany: 'Found {count} results.', searchCapped: 'Found {count} results (showing the first 30).',
};
export const copy = (locale: Locale) => locale === 'zh' ? zh : en;

const ideasZh = {
  title: '灵感',
  description: '随手记下的短句，按发布时间排列。',
  editor: '灵感编辑',
  write: '写一条灵感',
  placeholder: '写下刚刚想到的一句话…',
  save: '暂存',
  publish: '发布',
  newIdea: '新建一条',
  drafts: '私人草稿',
  private: '仅自己可见',
  published: '最近发布',
  delete: '删除',
  confirmDelete: '删除这条灵感？它会从公开时间线移除。',
  confirmDeleteAction: '确认删除',
  cancelDelete: '取消',
  deleted: '已删除，公开时间线已更新。',
  deleteError: '删除未确认，请重试。',
  public: '所有人可见',
  emptyDrafts: '还没有暂存的灵感。',
  empty: '还没有公开的灵感。',
  more: '更早的灵感',
  timeline: '查看公开时间线',
  edit: '继续编辑',
  editing: '正在编辑私人草稿。',
  saved: '已暂存，仅自己可见。',
  sent: '已发布，所有人可见。',
  loading: '正在加载…',
  unavailable: '灵感功能尚未启用。',
  loadError: '暂时无法加载，请稍后重试。',
  writeError: '操作未确认，请保留文字并重试。',
  conflict: '这条草稿已被更新或发布。请复制当前文字，刷新后再继续。',
  login: '使用 GitHub 登录',
  loginPrompt: '请用作者账号登录。',
  loginError: '登录暂时未完成，请重试。',
  forbidden: '这个账号没有编辑权限。',
  signOut: '退出登录',
  logoutError: '退出登录未完成，请重试。',
  retry: '重试',
  noScript: '查看和编辑灵感需要启用 JavaScript。',
  chinese: '中文',
  english: 'English',
  optional: '可选',
  placeholderEn: '写下这条灵感的英文版本…',
  original: '中文原文',
  translationHint: '已发布的中文正文保持不变；保存后，英文版本会立即出现在英文页面。',
  addEnglish: '添加英文',
  editEnglish: '编辑英文',
  saveEnglish: '保存英文',
  translationSaved: '英文版本已保存。',
  noEnglish: '还没有英文版本',
  current: '正在编辑',
  confirmDeleteDraft: '删除这条草稿？删除后无法恢复。',
  draftDeleted: '草稿已删除。',
  publishedElsewhere: '这条草稿已在别处发布，刷新后可在「最近发布」里看到。',
  confirmDiscard: '当前文字还没有保存，要放弃吗？',
  discard: '放弃',
  keepText: '保留文字',
};
const ideasEn: Record<keyof typeof ideasZh, string> = {
  title: 'Ideas',
  description: 'Short thoughts, in order of publication.',
  editor: 'Idea editor',
  write: 'Write an idea',
  placeholder: 'Write down a thought…',
  save: 'Save draft',
  publish: 'Publish',
  newIdea: 'New idea',
  drafts: 'Private drafts',
  private: 'Only you can see these',
  published: 'Recently published',
  delete: 'Delete',
  confirmDelete: 'Delete this idea? It will be removed from the public timeline.',
  confirmDeleteAction: 'Confirm deletion',
  cancelDelete: 'Cancel',
  deleted: 'Deleted from the public timeline.',
  deleteError: 'Deletion could not be confirmed. Please try again.',
  public: 'Visible to everyone',
  emptyDrafts: 'No drafts yet.',
  empty: 'No ideas have been published yet.',
  more: 'Older ideas',
  timeline: 'View the public timeline',
  edit: 'Continue editing',
  editing: 'Editing a private draft.',
  saved: 'Draft saved. Only you can see it.',
  sent: 'Published. Everyone can see it.',
  loading: 'Loading…',
  unavailable: 'Ideas are not available yet.',
  loadError: 'Could not load ideas. Please try again.',
  writeError: 'The change could not be confirmed. Keep your text and try again.',
  conflict: 'This draft changed or was published. Copy your text and refresh to continue.',
  login: 'Sign in with GitHub',
  loginPrompt: 'Sign in with the author account.',
  loginError: 'Sign-in did not finish. Please try again.',
  forbidden: 'This account does not have editing access.',
  signOut: 'Sign out',
  logoutError: 'Could not sign out. Please try again.',
  retry: 'Try again',
  noScript: 'Enable JavaScript to view and edit ideas.',
  chinese: 'Chinese',
  english: 'English',
  optional: 'optional',
  placeholderEn: 'Write the English version of this idea…',
  original: 'Chinese original',
  translationHint: 'The published Chinese text stays as it is. The English version appears on the English page as soon as you save.',
  addEnglish: 'Add English',
  editEnglish: 'Edit English',
  saveEnglish: 'Save English',
  translationSaved: 'English version saved.',
  noEnglish: 'No English version yet',
  current: 'Editing',
  confirmDeleteDraft: 'Delete this draft? It cannot be recovered.',
  draftDeleted: 'Draft deleted.',
  publishedElsewhere: 'This draft was published elsewhere. Refresh to see it under Recently published.',
  confirmDiscard: 'Your text has not been saved. Discard it?',
  discard: 'Discard',
  keepText: 'Keep my text',
};
export const ideasCopy = (locale: Locale) => locale === 'zh' ? ideasZh : ideasEn;
