// The console's interface text, in Chinese like the Ideas editor it grew from. It lives here rather than in
// src/i18n.ts so that only the console's own scripts carry it: a new export there would join the chunk the public
// Ideas timeline shares with the console and change that page's script. The Ideas editor's own strings (status
// messages the browser test reads) stay in i18n.ts, unchanged.

export const sections = ['overview', 'articles', 'ideas', 'curiosities', 'list100', 'about', 'history', 'more'] as const;
export type Section = (typeof sections)[number];
export const isSection = (value: string): value is Section => (sections as readonly string[]).includes(value);

export const sectionCopy: Record<Section, { name: string; short?: string; lede: string }> = {
  overview: { name: '概览', lede: '部署状态和线上内容一览' },
  articles: { name: '文章', lede: '网站上已上线的文章' },
  ideas: { name: '灵感', lede: '随手记下的短句，发布即可见' },
  curiosities: { name: '没用的小玩意', short: '小玩意', lede: '影像和小知识' },
  list100: { name: 'List100', lede: '一生想做的 100 件事' },
  about: { name: '关于', lede: '首页上的个人信息' },
  history: { name: '发布记录', lede: '从控制台发布和撤回的每一次改动' },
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

/** What publishing says, in List100, the publish sheet and 发布记录. */
export const publishCopy = {
  button: '发布',
  buttonBusy: '发布中',
  buttonLabel: (count: number) => `发布 · ${count}`,
  checking: '正在检查发布设置…',
  // Why publishing cannot be used yet: List100 shows the site's content read-only meanwhile.
  off: {
    migration: 'Supabase 里还没有控制台的数据表：迁移 20261224000000_console_publishing.sql 还没有执行。',
    function: '连不上发布函数 console-publish：它可能还没有部署，或者暂时不可用。',
    not_configured: '发布函数还缺 GitHub App 的设置（CONSOLE_GITHUB_APP_ID 和 CONSOLE_GITHUB_PRIVATE_KEY）。',
    key_invalid: '发布函数读不出 GitHub App 的私钥，请重新设置 CONSOLE_GITHUB_PRIVATE_KEY。',
    app_refused: 'GitHub 不认这个 App ID 和私钥，请核对 CONSOLE_GITHUB_APP_ID。',
    not_installed: 'GitHub App 还没有安装到这个仓库。',
    not_permitted: 'GitHub App 缺少需要的权限（Contents 读写）。',
    github_unavailable: '暂时连不上 GitHub，稍后再打开这一页。',
    github_refused: 'GitHub 拒绝了发布函数的请求。',
    main_invalid: 'main 上的 src/data/list100.json 没有通过网站的规则检查，请先在 GitHub 上修好它。',
    session: '登录已经过期，请退出后重新登录。',
    unknown: '发布设置暂时读不出来，稍后再打开这一页。',
  } as Record<string, string>,
  offLead: '发布还没有设置好：',
  offTail: '下面是网站上现在的内容，只能查看。',
  bypass: 'GitHub App 还不在 protect-main 的绕过名单里，提交会被 GitHub 拒绝。把它加进绕过名单（模式「始终」）以后再发布。',
  readyNote: '改动会自动存成私人草稿，只有你能看到。点右上角的「发布」，约 2 分钟后上线。',
  status: { todo: '想做', doing: '进行中', done: '已完成' } as Record<string, string>,
  marks: { draft: '草稿', changed: '有未发布的修改', offline: '已下线', going: '上线中' },
  saved: (time: string) => `已自动保存 ${time}`,
  saving: '正在保存…',
  editing: '正在编辑…',
  same: '和网站上一致，没有改动',
  saveFailed: '保存没有完成，会自动再试。',
  conflict: '这份草稿在别处更新过（另一个标签页或设备）。',
  otherTab: '这一项也在另一个标签页里打开着，两边都改会互相冲突。',
  reloaded: '已载入另一个标签页保存的版本。',
  loadLatest: '载入最新',
  copyMine: '复制我的文字',
  copied: '已复制到剪贴板',
  // Function-stage failures: nothing was committed, the drafts are still there.
  failed: {
    conflict: '有目标在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。',
    invalid_content: '有目标没有通过检查，请先改好标出的那几项。',
    drafts_changed: '清单打开以后，草稿又被改过（可能在另一个标签页里）。请重新核对。',
    no_changes: '这些改动已经在 main 上了，没有需要发布的内容。',
    path_not_allowed: '发布函数不允许写这个文件。',
    main_invalid: 'main 上的 src/data/list100.json 没有通过检查，请先在 GitHub 上修好它。',
    main_busy: 'main 这会儿一直在变，没能提交。稍后再试。',
    busy: '另一次发布或撤回还没结束，请等它完成。',
    in_progress: '这次发布已经在进行中。',
    rule_refused: 'GitHub 按 protect-main 规则拒绝了提交：请把控制台的 GitHub App 加进绕过名单。',
    not_permitted: 'GitHub App 没有需要的权限。',
    github_unavailable: '暂时连不上 GitHub，什么都没有提交。可以重试。',
    github_refused: 'GitHub 拒绝了这次提交，什么都没有提交。',
    supabase_unavailable: '暂时连不上 Supabase，什么都没有提交。可以重试。',
    session_expired: '登录已经过期，请退出后重新登录。',
    not_owner: '这个账号没有发布权限。',
    not_set_up: '发布还没有设置好。',
    not_configured: '发布函数还缺 GitHub App 的设置。',
    record_failed: '已经提交到 main，但发布记录没有写上。稍后重新打开控制台，记录会自动补上。',
    function_unreachable: '连不上发布函数，什么都没有提交。可以重试。',
    undo_conflict: '这些目标在这次发布之后又改过，撤回会覆盖后来的改动，所以没有撤回。',
    not_committed: '这次发布不能撤回。',
    already_rerun: '这次发布已经重新运行过一次了。',
    not_failed: '这次运行没有失败，不需要重新运行。',
    not_latest: 'main 上已经有更新的提交，重新运行会把网站退回旧版本。',
  } as Record<string, string>,
  failedFallback: '没有完成，什么都没有提交。',
  steps: ['提交到仓库', '检查与构建', '部署', '已上线'],
  liveNote: '访客的浏览器最多会缓存 10 分钟，「查看页面」会绕过缓存。',
  closeAnytime: '关掉这个窗口也没关系，进度记在发布记录里。',
  buildFailed: '检查没有通过，网站还是上一版',
  superseded: (sha: string) => `随 ${sha} 一起上线`,
} as const;

// Durations as the console writes them: 53秒, 1分57秒, 2小时3分.
export function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`;
  return `${Math.floor(minutes / 60)}小时${minutes % 60}分`;
}
