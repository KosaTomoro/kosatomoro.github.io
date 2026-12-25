// The console's interface text, in Chinese like the Ideas editor it grew from. It lives here rather than in
// src/i18n.ts so that only the console's own scripts carry it: a new export there would join the chunk the public
// Ideas timeline shares with the console and change that page's script. The Ideas editor's own strings (status
// messages the browser test reads) stay in i18n.ts, unchanged.

export const sections = ['overview', 'articles', 'ideas', 'curiosities', 'list100', 'about', 'history', 'more'] as const;
export type Section = (typeof sections)[number];
export const isSection = (value: string): value is Section => (sections as readonly string[]).includes(value);

export const sectionCopy: Record<Section, { name: string; short?: string; lede: string }> = {
  overview: { name: '概览', lede: '部署状态和线上内容一览' },
  articles: { name: '文章', lede: '写文章、改文章、上线和下线' },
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
    // 20261227000000_console_articles.sql brings 20261226000000's changes too, so either migration makes the step.
    about: '在 Supabase 的 SQL Editor 执行 20261227000000_console_articles.sql（它也包括 20261226000000_console_about.sql 的内容）',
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
  // In the publish list, beside a change whose newest text is not in its draft.
  unsavedPublish: '这一项有改动还没存上（保存失败或在别处更新过），先回去处理好再发布。',
  discardFailed: '没有成功：这份草稿还在。检查网络后再试一次。',
  discardLeft: '别处（另一个标签页或设备）还存着这一项的一份草稿，现在显示的就是它。要放弃，请再点一次「放弃修改」。',
  stuck: '有一份和网站上一样的旧草稿没能自动删掉（多半是网络问题）。刷新页面会再试一次。',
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
    reauth_required: '删除文章需要最近 12 小时内登录过：请点「重新登录」，回来后再发布。没有提交。',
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
    'invalid_content:image_missing': '有文章用的图片不在它的文件夹里，也不在私有存储里：请在文章里重新插入那张图片。',
    'invalid_content:image_type': '有文章图片没有通过检查（不是完整的 WebP、JPEG 或 GIF）：请重新插入那张图片。',
    'invalid_content:image_size': '有文章图片超过了 500 KB：请换一张或重新插入。',
    'invalid_content:image_hash': '有文章图片和它的名字对不上：请重新插入那张图片。',
    'invalid_content:image_path': '有文章图片不在这篇文章自己的文件夹里：请用工具栏的「图片」重新插入。',
    'invalid_content:not_offline': '只能删除已经下线的文章：先下线并发布，再删除。',
    'invalid_content:linked_goal': '有 List100 目标链接到这篇文章：先去掉那个目标的链接（可以放进同一次发布），再下线或删除。',
    'invalid_content:linked_article': '有别的文章链接到这篇文章：先改掉那些链接，再下线或删除。',
    'invalid_content:english_removed': '英文版只能下线，不能单独删掉；要连同文章一起删除，先把文章下线。',
    'invalid_content:missing_zh': '文章要有中文版才能发布。',
    'invalid_content:tag_name': '有标签缺少英文名：英文版上线时要用，请在「设置」里填上。',
    'invalid_content:tag_name_invalid': '有标签的英文名或地址不符合规则，请在「设置」里改好。',
    'invalid_content:tag_slug': '有两个标签会用同一个英文地址，请给新标签换一个地址。',
    'invalid_content:headings': '中英文的二三级标题数量不一样，请改到一样多。',
    'undo_conflict:image_missing': '撤回后的文章要用的图片已经不在 main 上了，所以没有撤回。',
    'undo_conflict:image_kept': '这篇新文章用到了手动加进仓库的图片，撤回会删掉它、草稿也找不回来，所以没有撤回。想让文章消失，用「下线」。',
    'undo_conflict:linked_goal': '有 List100 目标链接到这篇文章，撤回会让它指向不存在的文章，所以没有撤回。',
    'undo_conflict:linked_article': '有别的文章链接到这篇文章，撤回会让那个链接失效，所以没有撤回。',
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

/** What 文章 says, beside publishing's own words (publishCopy). */
export const articleCopy = {
  steps: {
    articles: '在 Supabase 的 SQL Editor 执行 20261227000000_console_articles.sql',
    function: '用原来的部署命令重新部署一次发布函数 console-publish',
  } as Record<string, string>,
  off: (steps: string[]) => steps.length === 1 ? `文章还不能编辑，还差一步：${steps[0]}。`
    : `文章还不能编辑，还差两步：${steps.map((step, index) => `${'①②'[index]} ${step}`).join('；')}。`,
  mainInvalid: '文章还不能编辑：main 上的 src/data/tags.json 没有通过网站的规则检查，请先在 GitHub 上修好它。',
  offTail: '下面是网站上现在的文章，只能查看；其他分区照常。',
  readyNote: '改动会自动存成私人草稿，只有你能看到。新图片先放在私有的存储里，发布时和文章一起提交。',
  states: { live: '已上线', changed: '有未发布的修改', draft: '草稿', offline: '已下线', deleting: '待删除' } as Record<string, string>,
  summary: (live: number, translated: number) => `已上线 ${live} 篇 · ${translated} 篇有英文版`,
  noArticles: '还没有文章。点「写新文章」开始。',
  english: { none: '仅中文', live: '有英文版', offline: '英文版已下线', draft: '英文版待发布' } as Record<string, string>,
  sheet: { add: '写新文章', edit: '编辑文章', loading: '正在读取 main 上的这篇文章…', loadFailed: '读不到 main 上的这篇文章，稍后再试。' },
  stale: '网站上的这篇文章在这份草稿开始之后改过，发布会因为冲突停下。要按网站现在的版本改，请点「放弃修改」后重新改。',
  discard: (title: string) => `放弃对《${title}》的修改？网站上的版本不变，这份草稿会放进「最近删除」，30 天内可以恢复。`,
  discardNew: (title: string) => `删除草稿《${title}》？它从来没有发布过，会放进「最近删除」，30 天内可以恢复。`,
  remove: (title: string, images: number, english: boolean) => `删除《${title}》？会从仓库删掉它的中文${english ? '和英文' : ''}文件${images ? `，以及它的 ${images} 张图片` : ''}。删除会先放进发布清单，发布时要最近 12 小时内登录过；发布后还能在「发布记录」撤回。`,
  slug: {
    label: '地址',
    hint: (slug: string) => `网址是 /blog/${slug || '…'}/。小写字母开头，只用小写字母、数字和连字符，最多 60 个字符；发布后不能再改。`,
    locked: '这篇文章发布过，地址不能再改。',
    taken: '这个地址已经有文章或草稿在用了，换一个。',
    invalid: '地址要小写字母开头，只用小写字母、数字和连字符，最多 60 个字符，也不能是 category 或 page。',
    needed: '先填地址，草稿才能保存。',
  },
  englishToggle: {
    add: '写英文版', remove: '不写英文版', hint: '英文版可以不写；写了就要标题、简介和正文都写全才能上线。没写完的英文版可以先下线放着。',
    question: '删掉这份英文版？已经写的标题、简介和正文都会丢掉。只是暂时不想上线的话，用「英文版下线」，文字会保留。', drop: '删掉英文版', keep: '保留',
  },
  // Text typed that is not saved yet: kept while the page is open, and named where the owner can get back to it.
  unsaved: {
    mark: '有改动还没存上', untitled: '（还没有标题的新文章）', addressMissing: '还没有地址',
    noAddress: '这是上次写的新文章：它还没有可用的地址，所以还没存下来。填好地址就会自动保存。',
    again: '上次的改动还没存上，正在重新保存。',
    publish: '这篇文章有改动还没存上（保存失败或在别处更新过），先打开它处理好再发布。',
  },
  visibility: { hide: '下线', show: '重新上线', hideEnglish: '英文版下线', showEnglish: '英文版重新上线' },
  visibilityNote: { hide: '下线后地址会变成 404，文章从列表、RSS、搜索和站点地图里消失。已经订阅 RSS 的人手里还留着全文。', english: '只下线英文版：中文版照常，语言切换按钮会变成不可用。' },
  tags: { hint: '最多 8 个，用逗号、顿号或回车分隔；会根据已有标签补全。', nameHint: '英文版上线时，这些标签要有英文名和地址（写进 src/data/tags.json，所有文章共用）。', name: '英文名', slug: '地址' },
  updated: { label: '更新于', hint: '可以不填。重新发布时，发布清单里可以一键标成今天。', clear: '清空' },
  image: {
    choose: '图片',
    encoding: '正在压缩图片…',
    uploading: '正在保存图片…',
    uploaded: (kb: number, kept: boolean) => kept ? `图片已保存（GIF 原样保留，约 ${kb} KB）。请把替代文字改成图片的内容。` : `图片已保存（约 ${kb} KB）。请把替代文字改成图片的内容。`,
    failed: '图片没有保存成功，请重试。',
    tooLarge: '这张图压缩到 500 KB 以内也不行，请换一张。GIF 动图要原样保留，不能超过 500 KB。',
    unreadable: '这个文件浏览器读不出来，请换成 JPEG、PNG、WebP 或 GIF。iPhone 的 HEIC 照片在 Safari 里可以直接用，Chrome 和 Firefox 读不了。',
    svg: '不接受 SVG 图片：它可以夹带脚本。',
    needSlug: '先填地址，再插入图片：图片放在这篇文章自己的文件夹里。',
    alt: '图片的内容',
  },
  toolbar: { h2: '二级标题', h3: '三级标题', bold: '粗体', italic: '斜体', link: '链接', quote: '引用', list: '列表', task: '任务', code: '代码', image: '图片', table: '表格', rule: '分隔线' } as Record<string, string>,
  problems: {
    html: (line: number, text: string) => `第 ${line} 行：不能写 HTML 标签（${text}），请用 Markdown。`,
    comment: (line: number) => `第 ${line} 行：不能写 HTML 注释。`,
    heading: (line: number) => `第 ${line} 行：只能用二到四级标题（## 到 ####）；一级标题就是文章标题。`,
    link: (line: number, text: string) => `第 ${line} 行：链接 ${text} 不行，只能是 https:、http:、mailto:、站内地址（/…）或页内锚点（#…）。`,
    image: (line: number) => `第 ${line} 行：图片只能放在这篇文章自己的文件夹里，请用工具栏的「图片」插入。`,
    alt: (line: number) => `第 ${line} 行：图片要写替代文字：![替代文字](…)。`,
    footnote: (line: number) => `第 ${line} 行：脚注的名字只能用英文字母、数字、下划线和连字符，例如 [^1]、[^note]。`,
    code: (line: number) => `第 ${line} 行：math 代码块网站不会处理，请换一个语言名，或者不写。`,
    anchor: (line: number, text: string) => `第 ${line} 行：页内链接 ${text} 找不到对应的标题。`,
    site_link: (line: number, text: string) => `第 ${line} 行：站内链接 ${text} 指向的页面不存在，或者发布后会不存在。`,
    image_missing: (line: number, text: string) => `第 ${line} 行：图片 ${text} 不在这篇文章的文件夹里，也不在待发布的上传里。`,
  } as Record<string, (line: number, text: string) => string>,
  fields: {
    'title:missing': '要写标题。', 'title:too_long': '标题太长了。', 'description:missing': '要写简介。', 'description:too_long': '简介太长了。',
    'date:date': '日期要是真实的一天。', 'updated:date': '更新于要是真实的一天，或者不填。', 'category:category': '选一个分类。',
    'tags:too_many': '标签最多 8 个。', 'tags:tag_character': '标签不能包含 / \\ # ? %。', 'tags:tag_long': '每个标签最多 20 个字。', 'tags:tags': '标签读不出来。',
    'body:missing': '要写正文。', 'body:too_long': '正文太长了。', 'draft:draft': '上线状态读不出来。',
    'file:frontmatter': '这篇文章的开头（frontmatter）控制台读不懂，请在 GitHub 上编辑它。', 'file:no_frontmatter': '这篇文章没有 frontmatter，请在 GitHub 上编辑它。',
    'file:line_breaks': '这篇文章用了 Windows 换行，请在 GitHub 上编辑它。', 'file:duplicate': '这篇文章的开头有重复的字段，请在 GitHub 上编辑它。',
    'file:orphan': '英文版要有对应的中文版。', 'slug:slug': '地址不符合规则。',
  } as Record<string, string>,
  headings: (zh: string, en: string) => `中文有 ${zh} 个二三级标题，英文有 ${en} 个（脚注区算一个）；两种语言要一样多，语言切换后目录才对得上。`,
  tagName: (tag: string) => `标签「${tag}」要有英文名和地址（英文版上线时用）。`,
  tagNameInvalid: (tag: string) => `标签「${tag}」的英文名最多 30 个字符，地址只用小写字母、数字和单个连字符。`,
  unreadable: '这篇文章的格式控制台读不懂，只能在 GitHub 上编辑。',
  checks: {
    zh: '中文已写好', both: '中文和英文都已写好', images: '新图片随这次发布一起提交', tags: '新标签的英文名写进 tags.json',
    deleting: '删除需要最近 12 小时内登录过', rss: '已经订阅 RSS 的人手里还留着全文',
  },
  updatedBox: '标记为内容更新（显示更新于今天）',
  describe: {
    add: (title: string) => `新文章《${title}》`,
    edit: (title: string) => `修改文章《${title}》`,
    hide: (title: string) => `下线文章《${title}》`,
    show: (title: string) => `重新上线文章《${title}》`,
    delete: (title: string) => `删除文章《${title}》`,
  } as Record<string, (title: string) => string>,
  history: {
    title: (name: string) => `《${name}》的历史`,
    lede: '改过这篇文章的提交（中文和英文文件），从 GitHub 匿名读取。恢复的版本会先变成草稿，再走正常的发布。',
    loading: '正在读取历史…',
    empty: '这篇文章还没有提交记录。',
    failed: '暂时读不到 GitHub，稍后再试。',
    limited: (time: string) => `GitHub 的匿名查询次数用完了，${time} 后再试。`,
    view: '查看',
    restore: '恢复成这个版本',
    back: '返回列表',
    restored: '已经恢复成这个版本，存成了草稿；看过没问题再发布。',
    restoreQuestion: '用这个版本替换现在的草稿？现在的修改会被覆盖（网站上的版本不变）。',
    missing: '这个版本里没有这个文件。',
    console: '控制台',
  },
  preview: { title: '预览文章', note: '和网站用同一套组件与样式；代码块不显示语法颜色，最终以网站为准。', frame: '文章预览' },
} as const;

// Durations as the console writes them: 53秒, 1分57秒, 2小时3分.
export function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`;
  return `${Math.floor(minutes / 60)}小时${minutes % 60}分`;
}
