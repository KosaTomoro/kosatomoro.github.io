// The console's interface text, in Chinese like the Ideas editor it grew from. It lives here rather than in
// src/i18n.ts so that only the console's own scripts carry it: a new export there would join the chunk the public
// Ideas timeline shares with the console and change that page's script. The Ideas editor's own strings (status
// messages the browser test reads) stay in i18n.ts, unchanged.

export const sections = ['overview', 'articles', 'ideas', 'curiosities', 'list100', 'about', 'more'] as const;
export type Section = (typeof sections)[number];
export const isSection = (value: string): value is Section => (sections as readonly string[]).includes(value);

export const sectionCopy: Record<Section, { name: string; short?: string; lede: string }> = {
  overview: { name: '概览', lede: '部署状态和线上内容一览' },
  articles: { name: '文章', lede: '网站上已上线的文章' },
  ideas: { name: '灵感', lede: '随手记下的短句，发布即可见' },
  curiosities: { name: '没用的小玩意', short: '小玩意', lede: '影像和小知识' },
  list100: { name: 'List100', lede: '一生想做的 100 件事' },
  about: { name: '关于', lede: '首页上的个人信息' },
  more: { name: '更多', lede: '其他分区和账号' },
};

export const consoleCopy = {
  title: '控制台',
  site: 'kosatomoro.space',
  nav: '控制台分区',
  gate: {
    lede: '这里是 kosatomoro.space 的内容控制台，只有作者能进入。',
    back: '返回网站',
    noScript: '控制台需要启用 JavaScript。',
    unavailable: '控制台还不能使用：这个版本的网站没有配置登录服务。',
    framed: '控制台不能在别的页面里打开。',
    openDirectly: '直接打开控制台',
  },
  readOnly: '目前只能查看。在控制台里编辑这类内容，会在后面的步骤加入。',
  newWindow: '（在新窗口打开）',
  unsaved: '未保存',
  account: {
    signedIn: '已用 GitHub 登录',
    owner: '作者',
    logoutAll: '退出所有设备',
    logoutAllHint: '让这台和其他设备上的登录全部失效。',
    confirmLogoutAll: '退出所有设备？包括这台在内，所有设备上的登录都会失效，之后需要重新用 GitHub 登录。',
    confirmLogoutAllUnsaved: '退出所有设备？灵感里还没保存的文字会被放弃，所有设备上的登录都会失效。',
    logoutAllAction: '退出所有设备',
    cancel: '取消',
    logoutAllError: '退出所有设备未完成，请重试。',
  },
  overview: {
    loading: '正在读取部署状态…',
    source: '数据来自 GitHub Actions',
    refresh: '刷新',
    refreshing: '正在读取…',
    viewSite: '查看网站',
    viewRun: '在 GitHub 上查看这次运行',
    allRuns: '全部运行记录',
    recent: '最近部署',
    recentStale: (time: string) => `最近部署（${time} 读到，可能已经过时）`,
    noRuns: '还没有部署记录。',
    content: '线上内容',
    database: '灵感数据库',
    keepAlive: '保活任务',
  },
} as const;

// Durations as the console writes them: 53秒, 1分57秒, 2小时3分.
export function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`;
  return `${Math.floor(minutes / 60)}小时${minutes % 60}分`;
}
