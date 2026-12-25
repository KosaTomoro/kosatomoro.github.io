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

/** What 没用的小玩意 says, beside publishing's own words (publishCopy). */
export const curiositiesCopy = {
  // Why 没用的小玩意 is read-only while List100 can be edited: the function or the database is a step behind.
  off: {
    function_update: '没用的小玩意还不能编辑：发布函数还是上一个版本，用原来的部署命令重新部署一次 console-publish 就可以了。',
    database_update: '没用的小玩意还不能编辑：Supabase 还缺一个迁移，在 SQL Editor 执行 20261225000000_console_curiosities.sql 就可以了。',
    main_invalid: '没用的小玩意还不能编辑：main 上的 src/data/videos.json 或 curiosities.json 没有通过网站的规则检查，请先在 GitHub 上修好它。',
  } as Record<string, string>,
  offTail: '下面是网站上现在的内容，只能查看；List100 照常可以编辑和发布。',
  readyNote: '改动会自动存成私人草稿，只有你能看到。新封面先放在私有的存储里，发布时和内容一起提交。',
  cover: {
    fetching: '正在从 YouTube 取标题和封面…',
    fetchingThumbnail: '正在从 YouTube 取缩略图…',
    fetched: '已填入 YouTube 上的标题和缩略图，可以再改。',
    noTitle: 'YouTube 没有给出标题（可能是私享视频），请手动填写。',
    noThumbnail: 'YouTube 没有给出缩略图，请上传一张图片做封面。',
    unreadable: '这个文件浏览器读不出来，请换成 JPEG、PNG 或 WebP。iPhone 的 HEIC 照片在 Safari 里可以直接用，Chrome 和 Firefox 读不了。',
    svg: '不接受 SVG 图片：它可以夹带脚本。',
    encoding: '正在裁剪和压缩封面…',
    tooLarge: '这张图压缩到 500 KB 以内也不行，请换一张。',
    uploading: '正在保存封面…',
    uploaded: (kb: number, type: string) => `封面已保存（${type}，${kb} KB），只有你能看到，发布时一起上线。`,
    uploadFailed: '封面没有保存成功，请重试。',
    needId: '先贴 YouTube 链接，再选封面。',
    pending: '这张封面还没有发布，只有你能看到。',
    onSite: '网站上正在用的封面。',
    missing: '还没有封面。',
  },
} as const;

/** What 关于 says, beside publishing's own words (publishCopy). */
export const aboutCopy = {
  // Why 关于 is read-only while other sections can be edited, named step by step.
  steps: {
    curiosities: '在 Supabase 的 SQL Editor 执行 20261225000000_console_curiosities.sql',
    about: '在 Supabase 的 SQL Editor 执行 20261226000000_console_about.sql',
    function: '用原来的部署命令重新部署一次发布函数 console-publish',
  } as Record<string, string>,
  off: (steps: string[]) => steps.length === 1 ? `关于还不能编辑，还差一步：${steps[0]}。`
    : `关于还不能编辑，还差${steps.length === 2 ? '两' : '三'}步：${steps.map((step, index) => `${'①②③'[index]} ${step}`).join('；')}。`,
  mainInvalid: '关于还不能编辑：main 上的 src/data/profile.json 没有通过网站的规则检查，请先在 GitHub 上修好它。',
  offTail: '下面是网站上现在的内容，只能查看；其他分区照常。',
  readyNote: '改动会自动存成私人草稿，只有你能看到。新头像先放在私有的存储里，发布时和内容一起提交。',
  stale: '网站上的内容在这份草稿开始之后改过，发布会因为冲突停下。要按网站现在的版本改，请点「放弃修改」后重新改。',
  discard: '放弃对「关于」的修改？网站上的版本不变，这份草稿会放进「最近删除」，30 天内可以恢复。',
  avatar: {
    current: '网站上正在用的头像。',
    pending: '这张头像还没有发布，只有你能看到。',
    encoding: '正在裁剪和压缩头像…',
    uploading: '正在保存头像…',
    uploaded: (kb: number, webp: boolean) => webp ? `头像已保存（JPEG 和 WebP，页面用的约 ${kb} KB）。` : `头像已保存（JPEG，约 ${kb} KB；这个浏览器不能生成 WebP，页面也用 JPEG）。`,
    failed: '头像没有保存成功，请重试。',
    tooLarge: '这张图压缩到 500 KB 以内也不行，请换一张。',
    unreadable: '这个文件浏览器读不出来，请换成 JPEG、PNG 或 WebP。iPhone 的 HEIC 照片在 Safari 里可以直接用，Chrome 和 Firefox 读不了。',
    svg: '不接受 SVG 图片：它可以夹带脚本。',
    deploying: '头像上线中',
  },
  restored: '这份草稿又被改过（可能在另一个标签页里），不能恢复这一份。',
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
  // Reasons that are no missing setup step: publishing is set up but cannot be used at the moment.
  pausedLead: '现在不能发布：',
  paused: ['github_unavailable', 'github_refused', 'main_invalid', 'session', 'unknown'] as readonly string[],
  offTail: '下面是网站上现在的内容，只能查看。',
  bypass: 'GitHub App 还不在 protect-main 的绕过名单里，提交会被 GitHub 拒绝。把它加进绕过名单（模式「始终」）以后再发布。',
  readyNote: '改动会自动存成私人草稿，只有你能看到。点右上角的「发布」，约 5 分钟后上线。',
  status: { todo: '想做', doing: '进行中', done: '已完成' } as Record<string, string>,
  marks: { draft: '草稿', changed: '有未发布的修改', offline: '已下线', going: '上线中', checking: '结果核对中' },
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
  // Why a publish or undo stopped. Only the ones that know it say nothing was committed; an outcome that is not known
  // yet is said to be unknown (outcome_unknown, function_unreachable) and checked on main.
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
    github_unavailable: '暂时连不上 GitHub，这次没有提交。可以重试。',
    github_refused: 'GitHub 拒绝了这次提交，没有提交。',
    supabase_unavailable: '暂时连不上 Supabase，发布函数停下了，这次没有提交。可以重试。',
    session_expired: '登录已经过期，请退出后重新登录。',
    not_owner: '这个账号没有发布权限。',
    not_set_up: '发布还没有设置好。',
    not_configured: '发布函数还缺 GitHub App 的设置。',
    record_failed: '已经提交到 main，发布记录还没写上。控制台会到 main 上核对，把记录补上。',
    function_unreachable: '没有收到发布函数的回答，还不知道这次有没有提交。',
    outcome_unknown: '还不知道这次有没有提交：GitHub 的回答丢了，main 暂时也读不到。',
    unanswered: 'GitHub 当时没有回答；到 main 上核对后，确认这次没有提交。',
    stopped: '发布中途停下了；到 main 上核对后，确认没有提交。',
    not_started: '发布函数没有开始这次发布，没有提交。',
    undo_conflict: '这些目标在这次发布之后又改过，撤回会覆盖后来的改动，所以没有撤回。',
    not_committed: '这次发布不能撤回。',
    already_rerun: '这次发布已经重新运行过一次了。',
    not_failed: '这次运行没有失败，不需要重新运行。',
    not_latest: 'main 上已经有更新的提交，重新运行会把网站退回旧版本。',
  } as Record<string, string>,
  failedFallback: '没有完成。',
  // The same refusals where the items are not (only) List100 goals, and what an avatar or a cover file can be refused for.
  failedOther: {
    conflict: '有内容在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。',
    invalid_content: '有内容没有通过检查，请先改好标出的那几项。',
    undo_conflict: '这些内容在这次发布之后又改过，撤回会覆盖后来的改动，所以没有撤回。',
    main_invalid: 'main 上的数据文件没有通过网站的规则检查，请先在 GitHub 上修好它。',
  } as Record<string, string>,
  failedDetail: {
    'invalid_content:avatar_missing': '头像文件没有传到私有存储里：请重新选一次头像。',
    'invalid_content:avatar_type': '头像文件没有通过检查：请重新选一次头像。',
    'invalid_content:avatar_size': '头像文件没有通过检查：请重新选一次头像。',
    'invalid_content:avatar_shape': '头像文件没有通过检查：请重新选一次头像。',
    'invalid_content:avatar_hash': '头像文件没有通过检查：请重新选一次头像。',
    'invalid_content:avatar_path': '头像文件没有通过检查：请重新选一次头像。',
    'invalid_content:avatar_set': '头像没有准备好：请重新选一次头像。',
    'undo_conflict:avatar_missing': '旧头像文件已经不在 main 上了，撤回会指向不存在的文件，所以没有撤回。',
  } as Record<string, string>,
  steps: ['提交到仓库', '检查与构建', '部署', '已上线'],
  liveNote: '访客的浏览器最多会缓存 10 分钟，「查看页面」会绕过缓存。',
  closeAnytime: '关掉这个窗口也没关系，进度记在发布记录里。',
  // While GitHub cannot be read (its hourly allowance used up, or no answer): the publish goes on, and the console looks
  // at the site itself, which says when it is live.
  unseen: {
    lede: '发布本身照常进行，不受影响。控制台在直接查看网站，网站换成这次的版本时，这里马上显示已上线。',
    undoLede: '撤回本身照常进行，不受影响。控制台在直接查看网站，网站换成撤回后的版本时，这里马上会显示。',
    limited: (time: string) => `GitHub 的匿名查询次数（每小时 60 次）用完了${time ? `，${time} 恢复` : ''}，这之前看不到检查和部署的进度。`,
    offline: '暂时连不上 GitHub，看不到检查和部署的进度。',
    http: (status: number) => `GitHub 暂时没有回应（HTTP ${status}），看不到检查和部署的进度。`,
    siteDown: '网站也暂时读不到，恢复后接着看。',
    other: (sha: string) => `网站已经换成 ${sha}，它是否包含这次的改动，要等能查询 GitHub 时再核对。`,
    low: (count: number) => `本小时还能匿名查询 GitHub ${count} 次，步骤会更新得慢一些；上线与否直接看网站。`,
    step: '看不到进度',
    watching: '直接查看网站',
  },
  buildFailed: '检查没有通过，网站还是上一版',
  superseded: (sha: string) => `随 ${sha} 一起上线`,
  // While the outcome is not known: the console reads the record and has the function look on main.
  unsure: {
    title: '结果还不确定',
    undoTitle: '撤回的结果还不确定',
    lede: '提交可能已经到了 main 上，也可能还没有。控制台正在到 main 上核对，查清之前不下结论。关掉这个窗口也没关系，重新打开控制台会接着核对。',
    step: '正在核对…',
    now: '现在核对',
  },
  // The guard held a console push back: main has other changes since the last deploy.
  guardStep: 'Check that a console push changes only console content',
  blocked: {
    title: '这次没有部署：控制台提交守卫拦下了它',
    lede: '自上次上线以来，main 上还有控制台文件以外的改动，比如一个刚合并、还没部署的 PR，或者别的应用直接推送的提交。机器人账号发起的运行不会部署它们，控制台的发布也就跟着等。确认它们可以上线后，到 GitHub 上运行一次「Check and deploy blog」（Run workflow，分支 main）：它会把 main 上的全部内容一起部署，这次的改动也在里面。不想要的改动，先用 PR 撤销（revert），合并后同样会部署。这里会接着等。',
    run: '在 GitHub 上运行',
    step: '被守卫拦下',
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
