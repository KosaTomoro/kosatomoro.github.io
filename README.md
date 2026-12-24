# Kosa Tomoro 的个人博客

Kosa Tomoro 的中英文个人博客，记录技术实践、阅读与生活。站点使用 Astro、TypeScript、原生 CSS 和 Pagefind 构建为静态文件，通过 GitHub Actions 发布到 GitHub Pages。

- 正式地址：<https://kosatomoro.space/>
- 源码仓库：<https://github.com/KosaTomoro/kosatomoro.github.io>
- 根路径 `/` 直接显示英文首页（与 `/en/` 是同一页，规范地址仍是 `/en/`），不经过跳转页；中文首页位于 `/zh/`，其余中文页面保持无前缀路径
- 默认使用深色模式，可在顶部切换主题与语言。浏览器会保存手动选择的主题，页脚可以关掉单键快捷键
- 订阅源输出全文：中文 `/rss.xml`，英文 `/en/rss.xml`

## 本地启动

需要 Node.js 24 和 npm。已安装 nvm 时：

```sh
nvm install
nvm use
npm ci
npm run dev
```

开发服务器通常位于 `http://127.0.0.1:4321`。开发模式不会生成 Pagefind 索引；验证搜索和最终构建时使用：

```sh
npm run verify
npm run preview
```

`verify` 会依次执行 Astro 类型检查、生产构建（含文章图片尺寸和中英文搜索索引）、构建产物检查、内容集成测试和浏览器脚本测试。浏览器脚本测试需要本机的 Chrome 或 Chromium（不在默认位置时用 `CHROME_PATH` 指定）；本地找不到时会跳过，CI 中找不到则失败。

## 写一篇中文文章

```sh
npm run new -- my-first-post
```

编辑 `src/content/blog/my-first-post.md`，也可以复制 `templates/post.md`。文件名使用小写英文和短横线，它既是中英文文章的稳定 ID，也是永久链接的一部分；已发布后不要随标题一起修改。文章直接放在 `src/content/blog/` 下，放进子目录会导致构建失败。

```yaml
---
title: "一次值得记录的实践"
description: "这篇文章讲了什么，以及读者会收获什么。"
date: "2026-09-10"
category: 技术
tags: [Go, 分布式系统]
draft: false
---
```

- `date` 必须用引号包住，格式为 `YYYY-MM-DD`，而且必须是真实存在的日期（例如 `2026-02-30` 会让构建失败），按上海时区展示。
- `category` 只能是 `技术`、`生活` 或 `书评`（列表在 `src/lib/categories.ts`）。标签可以自由填写，但不能包含 `/`、`#`、`?`、`%` 或 `\`，因为每个标签都会成为一个网址路径。
- 有英文译文的文章，其中文标签要在 `src/data/tags.json` 里写好英文名和英文网址片段，否则构建会报错；英文标签页的地址是 `/en/tags/<英文片段>/`。只由英文字母、数字、空格和连字符组成的标签（如 `AI`）会自动生成英文片段，不需要登记；`C++`、`Node.js` 这类生成片段时会丢字符的标签也要登记。两个标签得到同一个英文地址时，构建同样会失败。
- `updated: "2026-09-10"` 可选，用于注明实质更新日期。
- `draft: true` 不生成页面，也不会进入搜索、订阅、归档、标签或站点地图。
- `draft` 不是保密功能：提交到公开仓库的草稿仍可被看到，未公开内容请留在仓库外。
- 长度上限按字符计算，超出时构建会失败：中文标题 60、简介 140，英文标题 120、简介 300，标签最多 8 个、每个 20 字。已发布的文章必须有正文。文件名就是永久地址：小写字母开头，只用小写字母、数字和短横线，最多 60 个字符，不能是 `category` 或 `page`。
- 只写 Markdown，不要写 HTML。Astro 会把 Markdown 里的 HTML 原样放进页面，所以构建后会检查每篇文章的正文：HTML 标签和注释、`style` 和 `on…` 属性、`<script>`、`<style>`、`<iframe>`、`javascript:` 与相对路径的链接（请用 `https:`、`http:`、`mailto:`、`/…` 或 `#…`）、不在本文图片目录里的图片、没写替代文字的图片，以及一级、五级、六级标题，都会让构建失败并逐条列出。代码块、表格（含对齐）、任务列表、脚注、二到四级标题、引用、分隔线和删除线都可以正常使用。
- Markdown 标题会生成文章目录；代码块注明语言即可获得高亮和复制按钮。

## 添加英文译文

英文译文必须与中文原文使用相同文件名：

```sh
npm run new -- my-first-post --en
```

编辑 `src/content/en/my-first-post.md`：

```yaml
---
title: "A Practice Worth Remembering"
description: "What happened, what changed, and what the reader can take away."
draft: false
---
```

英文译文会继承中文原文的日期、分类和标签。没有同名中文原文时，脚本不会创建译文；中文原文或英文译文仍为草稿时，该英文页面不会发布。文章没有译文时，语言按钮会显示为不可用，避免把读者带到错误页面。

Pagefind 会依据页面的 `lang` 分别生成中文与英文索引，因此英文搜索只返回英文文章，中文搜索只返回中文文章。索引由 `scripts/build-search.mjs` 通过 Pagefind 的 Node API 生成，只收录文章页；一篇文章都没发布时会生成空索引，而不是把全站页面都收进去。还没有任何英文译文时，Pagefind 的搜索脚本会退回中文索引，英文搜索页因此会列出中文文章；这需要改动搜索页里的脚本，留待下一步处理。

## 插入图片

将图片放在 `public/images/posts/<slug>/`，使用站点根路径引用：

```markdown
![图片的简短说明](/images/posts/my-first-post/diagram.webp)
```

图片必须放在这篇文章自己的目录里，并写上替代文字（方括号里的说明）。优先使用适度压缩的 WebP、PNG 或 JPEG。构建时会自动给这些图片补上宽高和懒加载，支持 PNG、JPEG、GIF、WebP、AVIF，以及写了宽高或 viewBox 的 SVG；引用的文件不存在、超过 500 KB 或格式读不出尺寸时，构建会失败。宽图、表格和代码块只在自身容器内横向滚动，不应让整页产生横向滚动。

## 维护 List100

List100 页面位于 `/list-100/` 和 `/en/list-100/`，数据集中保存在 `src/data/list100.json`。只添加本人已经确认的目标，不使用示例目标填充空位。每项 ID 必须是 1–100 之间的唯一整数，发布后保持稳定。

```json
{
  "id": 2,
  "status": "todo",
  "title": {
    "zh": "一件想做的事",
    "en": "Something I want to do"
  },
  "description": {
    "zh": "可选说明",
    "en": "Optional note"
  }
}
```

`status` 是 `todo`、`doing` 或 `done`。标题必须中英文都写（中文最多 50 字，英文最多 160 个字符）；说明可选，要写就两种语言都写（200 和 400）。可选字段 `completed` 必须是真实存在的 `YYYY-MM-DD` 日期。`post` 填写已发布中文文章的 slug，找不到这篇文章时构建会失败；英文页只在这篇文章的英文译文已发布时显示链接。

暂时不想显示某个目标时，给它加上 `"hidden": true`：它不会出现在任何页面、计数或格子里，但仍留在文件中，ID 也继续被占用。不要用删除来下线已经发布过的目标。

页面按已完成（`done`）、进行中（`doing`）、想做（`todo`）的顺序排列，同一状态内按 ID 从小到大。页面上的序号是排序后的位置，从 01 起连续编号，不等于 ID，所以修改状态时不需要改 ID，也不需要调整条目在文件中的先后。

测试会从数据文件读取应有的条目、顺序和数量，所以增改目标、修改状态都不需要改测试。

设置好控制台的发布功能以后（见「内容控制台」），List100 也可以直接在控制台里新增、修改、切换状态、下线和重新上线，不用再手改这个文件；手改并走 Pull Request 的方式照样可用。

## 添加视频

「没用的小玩意」页面最上面是「影像」：自己发在 YouTube 上的视频，按日期从新到旧排列，点封面就在页面里原地播放，同一时间只播一个。数据保存在 `src/data/videos.json`。

1. 把封面放进 `public/images/videos/`，文件名用视频 ID（例如 `4K1mHQfDgiA.webp`）。封面是 16:9 的图片，建议 1280×720，压缩成 WebP 或 JPEG，不超过 500 KB。
2. 在 `src/data/videos.json` 里加一项（`youtube` 是视频链接里 `v=` 后面的 11 个字符，`duration` 是 YouTube 播放器里显示的时长）：

```json
{
  "youtube": "4K1mHQfDgiA",
  "date": "2026-05-27",
  "duration": "2:35",
  "cover": "/images/videos/4K1mHQfDgiA.webp",
  "zh": {
    "tag": "旅行",
    "title": "川西四姑娘山一日游"
  },
  "en": {
    "tag": "Travel",
    "title": "A Day at Mount Siguniang"
  }
}
```

时长按播放器里显示的写（视频的实际长度向下取整），不要用 YouTube 元数据里向上取整的秒数。标签和标题必须中英文都写（标题中文最多 40 字、英文 100 个字符，标签 8 和 20）。封面缺失、超过 500 KB、不是 16:9，或者 ID、日期、时长写错、同一支视频列了两次时，构建会失败并说明原因。加上 `"hidden": true` 可以让一支视频暂时不显示，条目和封面都留着。

「小知识」保存在 `src/data/curiosities.json`：每条有不重复的 `id`、日期，以及中英文的主题、标题和正文（中文最多 8、40、400 字，英文 20、100、1000 个字符），正文里的空行会分成段落。同样可以用 `"hidden": true` 暂时不显示，`id` 继续被占用。

设置好控制台的发布功能以后（见「内容控制台」），视频和小知识也可以直接在控制台的「没用的小玩意」里新增、修改、下线和重新上线，封面在浏览器里裁好、压缩好，和内容一起提交；控制台加的封面文件名是「视频 ID-内容哈希的前 12 位」（例如 `4K1mHQfDgiA-0123456789ab.webp`），不会覆盖已有的文件。手改并走 Pull Request 的方式照样可用。

页面在点击之前不会向 YouTube 或 Google 发出任何请求；点击后才加载 `youtube-nocookie.com` 的播放器。Chrome 和 Firefox 点一次就开始播放；Safari 不允许页面上的点击直接启动随后才加载的 YouTube 播放器，所以第一次点击会在原位置换上播放器，还需要再点一下播放器里的播放按钮。没有 JavaScript 时，封面只是图片，卡片里的「在 YouTube 观看」链接照常可用。本地预览时请用 `http://localhost:端口/` 打开，不要用 `http://127.0.0.1:端口/`：YouTube 会拒绝在 IP 地址的页面里播放部分视频，用 localhost 或正式域名都正常。

## 个性化配置与设计

- `src/config.ts`：站点身份——姓名、正式地址 `url`、时区和 GitHub 链接。
- `src/data/profile.json`：首页的内容——首页标题里跟在姓名后面的中英文短句 `tagline`、站点简介 `description`（搜索结果、社交卡片和订阅源里显示）、座右铭 `motto`、个人短句 `personalLine`、欢迎语 `welcome`、一到三段简介 `intro`、头像 `avatar`、出生年月 `birth`（`YYYY-MM`）和工作经历 `experience`（每段的起止年月、公司、状态和职位，按开始时间自动从新到旧排列）。中英文都要写，长度上限见 AGENTS.md 的 Content data 一节。
- `src/data/tags.json`：英文页用到的非英文标签的英文名和网址片段。
- `src/data/list100.json`、`src/data/curiosities.json`、`src/data/videos.json`：List100、小知识和视频（见上面几节）。这些 JSON 文件都由同目录的模块按 `src/lib/content-schema.ts` 里的规则检查，写错或缺了一种语言时构建会失败，并指出是哪一条、要怎么改。文件统一按两个空格缩进、末尾换行。
- `src/i18n.ts`：中英文界面文案（按钮、标签、页面上的固定说明），不放内容。
- `src/lib/categories.ts`：唯一的分类列表（中文名、网址片段和英文名）。内容校验、分类页和英文分类名都读取这份列表。
- `src/styles/global.css`：设计变量（颜色、字号、间距、圆角），以及多个页面共用的样式：页头、页脚、按钮、卡片、文章列表。
- `src/styles/liquid-glass.css`：控件层的 Liquid Glass 玻璃材质；文件开头的约定写明了玻璃怎么用、按钮分几级。
- `src/styles/home.css`、`blog.css`、`archive.css`、`list100.css`、`curiosities.css`、`tags.css`、`search.css`、`not-found.css`：各页面专属的样式，由对应的页面组件引入。
- `src/styles/article.css`：文章正文与目录样式；`src/styles/ideas.css`：灵感时间线和控制台里的灵感编辑区；`src/styles/console.css`：内容控制台。
- `public/images/avatar.jpg`：个人头像，也是社交卡片和结构化数据里的图片。同目录的 `avatar.avif` 和 `avatar.webp` 是首页使用的压缩版本；`src/data/profile.json` 的 `avatar` 写明用哪些文件，页面只提供写了的格式，换头像时要一起更新。

首页采用两栏个人介绍，文章页在宽屏使用左侧固定目录、右侧正文，在移动端将目录折叠到正文上方。文章列表不分页，一次展示全部已发布内容。

配色取自头像插画。默认的深色模式是暖黑底配金色，浅色模式是米色纸面配砖红色，芥末黄用作高亮底色。标题使用衬线体，正文、界面、日期与计数使用无衬线体，代码使用等宽体，全部是系统字体。界面按 iOS 的两层结构组织：按钮、导航这类控件是 Liquid Glass 玻璃胶囊，列表放在比纸面稍亮的圆角卡片上，正文直接排在纸面上。代码高亮的颜色同样是 `global.css` 里的变量，会随主题一起切换。设计借鉴 Polebug 的简洁导航、留白和阅读氛围，但页面、样式和内容均独立实现。

## 启用灵感

公开时间线是 `/ideas/`（英文 `/en/ideas/`），只供阅读，页面上没有登录按钮。作者在内容控制台 `/ideas/admin/` 的「灵感」分区编辑（见下一节）。同一个表单里同时有中文和英文（可选）两个输入框，点一次「发布」两种语言都会保存，不需要再去英文页面写一遍。控制台不在导航里，请自行收藏，GitHub 登录也在这一页完成。以前的英文编辑页地址 `/en/ideas/admin/` 会自动转到这里。

每条灵感以中文原文为准，可以另写英文版本。中文页面始终显示中文原文；英文页面有英文版本时显示英文，没有时显示中文原文并标注 “Chinese original”。英文版本可以和草稿一起暂存、随发布一起公开，也可以在发布后单独添加或修改；中文原文发布后不再改动。发布后访客刷新页面即可看到。

草稿可以直接删除，删除后无法恢复。已发布的灵感删除后对所有人（包括作者）隐藏，记录仍留在数据库里，并且不能再修改。

1. 创建 Supabase 项目，在 SQL Editor 按顺序执行全部迁移。之前已经执行过前几个的项目，只需按文件名顺序补上后面的：
   1. [灵感数据库](supabase/migrations/20261113000000_ideas.sql)
   2. [删除已发布的灵感](supabase/migrations/20261113000100_delete_published_ideas.sql)
   3. [英文版本](supabase/migrations/20261209000000_ideas_english.sql)
   4. [删除草稿，并禁止修改已删除的灵感](supabase/migrations/20261213000000_delete_draft_ideas.sql)
   5. [控制台的草稿和发布记录](supabase/migrations/20261224000000_console_publishing.sql)
   6. [控制台的视频、小知识和封面](supabase/migrations/20261225000000_console_curiosities.sql)

   缺少第 3 个迁移时，英文时间线只显示中文原文，作者页提示加载失败、无法编辑；缺少第 4 个迁移时，删除草稿会报错；缺少第 5 个迁移时，灵感照常使用，控制台的 List100 只能查看，并说明发布还没有设置好；缺少第 6 个迁移时，List100 照常发布，控制台的「没用的小玩意」只能查看，并说明要执行这个迁移。
2. 按 [Supabase 的 GitHub 登录文档](https://supabase.com/docs/guides/auth/social-sign-in/auth-github) 创建 OAuth App。GitHub 的回调使用 Supabase 提供的 URL，OAuth Client Secret 保存到 Supabase 的 GitHub provider 配置中。再到 Supabase 的 Authentication → URL Configuration，把 Site URL 设为 `https://kosatomoro.space`，并在 Redirect URLs 加入 `https://kosatomoro.space/ideas/admin/`。不在列表中的地址会被悄悄换成 Site URL，表现为 GitHub 登录后回到首页、仍未登录。本地开发可单独加入实际使用的回环地址。
3. 将 `.env.example` 复制为本地 `.env`，填写项目 URL 和 `sb_publishable_…` 密钥，启动本地站点，打开作者页 `/ideas/admin/`，使用自己的 GitHub 账号登录。登录后暂时显示没有编辑权限，此时在 Supabase 的 Authentication → Users 核对自己的 GitHub 身份并复制 User UID。
4. 在 SQL Editor 执行下方语句，用复制的 User UID 替换占位值。重新打开作者页即可编辑。绑定后可关闭新用户注册。

```sql
insert into ideas_private.owner (user_id)
values ('替换为自己的 Supabase User UID');
```

5. 在 GitHub 仓库 Settings → Secrets and variables → Actions → Variables 添加 `PUBLIC_SUPABASE_URL` 和 `PUBLIC_SUPABASE_PUBLISHABLE_KEY`，再触发 **Check and deploy blog**。这两项可公开给浏览器，切勿填写 `sb_secret_…`、`service_role` 或 OAuth Client Secret。两项配置齐备时导航显示「灵感」。`main` 分支上的检查要求这两项都已设置，并且是 `src/lib/ideas-config.ts` 接受的值（`sb_publishable_…` 密钥和不带路径的项目地址）；缺少或不合格时检查失败，不会发布一个没有灵感的站点。

在作者页写一条测试灵感并暂存，用无痕窗口检查公开时间线，再发布并刷新访客页。

`npm run check:ideas-auth` 会向线上 Supabase 确认作者页在重定向允许列表中、Site URL 指向正式地址。它从环境变量或 `.env` 读取 `PUBLIC_SUPABASE_URL`，不会打印这个地址；每次部署后，工作流的 `sign-in-check` 任务也会自动执行这项检查。

Supabase 的免费项目一周没有数据库活动就会被自动暂停，暂停期间灵感时间线会显示加载失败。**Keep Supabase awake** 工作流（`.github/workflows/keep-supabase-awake.yml`）每天北京时间 10:23 读一条已发布的灵感，也可以在 Actions 页面点 Run workflow 手动运行。它不需要任何密钥，也不申请任何权限：Supabase 地址和 publishable key 从线上的 `/ideas/` 页面读取（部署时由上面的两个仓库变量写进页面），在输出任何内容之前就在日志里屏蔽，所以不会出现在公开日志中。直接把仓库变量传给步骤反而会把它们写进日志。读取失败时，这次运行会失败并写明原因，控制台概览的「灵感数据库」也会显示出来；如果项目已经暂停，到 Supabase 后台点恢复即可。Supabase 没有公布多少活动才够，所以这个任务能大大降低、但不能保证不被暂停。公开仓库连续 60 天没有任何活动时，GitHub 会停用定时任务，需要在 Actions 页面重新启用。

权限回归脚本 [check-ideas-permissions.sql](scripts/check-ideas-permissions.sql) 和 [check-console-permissions.sql](scripts/check-console-permissions.sql) 可在按顺序执行过全部迁移的独立测试库中运行，分别检查灵感和控制台的草稿、发布记录、私有的封面上传（访客、不是作者的账号、作者三种身份），测试写入会在事务结束时回滚。在本地的普通 Postgres 里运行时，要先建出 Supabase 自带的角色、`auth.uid()` 和 Storage 的两张表（`storage.buckets`、`storage.objects`）；Supabase 的 Storage 服务本身（经 HTTP 上传时按存储桶限制大小和类型）没法在本地运行，这部分由发布函数在提交前再检查一遍文件内容来兜底。以后修改数据库时，新增一个带时间戳的迁移文件，不要改动已执行过的迁移，把它加进上面的迁移列表，并记得在 SQL Editor 中执行它。

## 内容控制台

`/ideas/admin/` 是全站的内容控制台，界面是中文。地址没变，所以 Supabase 的登录跳转设置和部署后的 `sign-in-check` 都不用改。没登录、或者登录的不是作者账号时，页面只显示登录状态，不显示任何分区。

- **概览**：最近一次部署和它的状态、网站是否已经是 `main` 的最新提交、最近 5 次部署，以及线上的文章、灵感、视频、小知识、List100 和「关于」的数量。部署信息由浏览器直接向 GitHub 的公开接口读取，不带任何凭据。GitHub 对不登录的读取限制为每个 IP 每小时 60 次，所以控制台每读一次只发三四个请求，结果保存一分钟，多个标签页共用；只有打开页面、点「刷新」，或者有部署正在进行时（每分钟一次，最多几次）才会再读。连不上 GitHub 或者次数用完时，卡片会直接说明原因，以前读到的状态只作为「上次读到的（某时某分）」显示，不会当成现在的状态。内容数量按控制台页面构建时的内容统计；List100 和没用的小玩意例外：发布功能设置好、读到 `main` 上的内容以后，侧栏和概览改用 `main` 上的数量（卡片下面写明「main 上现在：……」），发布以后不会和编辑区对不上；只能查看时，又回到页面构建时的数量。灵感的数量用作者的登录身份从数据库读取，控制台一打开就读（不管停在哪个分区），在「灵感」里暂存、发布或删除之后会再读一次，侧栏和概览不会停在旧的数字上。
- **灵感**：就是原来的编辑页，功能和数据库都没有变。灵感里有没保存的文字时，切换到别的分区不会丢，侧栏和底部标签栏的「灵感」上会标出「未保存」；这时关闭或刷新页面，浏览器会先询问。
- **List100**：发布功能设置好以后（见下文），这里列出 `main` 上的全部目标（包括下线的），按页面的顺序排列，上面是 100 格的实时预览。可以新增目标（自动取 1–100 里最小的空号）、在行内一键切换状态、打开一项修改中英文目标和说明、完成日期（切到「已完成」时自动填今天）和相关文章，也可以下线和重新上线。改动自动存成私人草稿（停止输入 2 秒后，或点击后立刻），只有作者能看到；改回和网站上一样时草稿自动消失。已上线过的目标不能删除、只能下线，编号一直保留；从没发布过的草稿可以删除，删掉的草稿在「最近删除」里保留 30 天。同一份草稿在两个标签页里打开时会提示；另一个标签页或设备先保存了，这边的保存会被拒绝，并提供「载入最新」和「复制我的文字」，不会悄悄覆盖。发布功能没设置好时，这里照旧只能查看，并写明还缺哪一步；设置好了、但暂时用不了时（比如连不上 GitHub、登录过期），同样只能查看，写明「现在不能发布」和原因，侧栏和概览的数量也跟着回到页面构建时的内容。
- **没用的小玩意**：设置好以后（见下文），这里列出 `main` 上的全部视频和小知识（包括下线的），按页面的顺序排列。小知识可以新增（编号自动取已用过的最大编号加一）、修改中英文的主题、标题和正文以及日期、下线和重新上线。视频从 YouTube 链接新增：贴上链接后，自动从 YouTube 取来标题（只填进空着的中文标题，可以改）和最大的缩略图做封面；没发布过的视频可以点「重新获取标题和封面」换成 YouTube 上的标题，「用 YouTube 缩略图」只换封面、不动标题；英文标题、中英文标签和时长（按播放器里显示的写）自己填。封面也可以换成自己的图片：任何浏览器能打开的图片都行（Safari 里包括 HEIC），在框里拖动、用方向键或 +/− 缩放，裁成 16:9，浏览器压缩成 1280×720 的 WebP（Safari 不能生成 WebP，就用 JPEG），尽量小于 200 KB、一定不超过 500 KB。封面先放在 Supabase 里只有你能读的私有存储桶（列表和编辑框里照样看得到），发布时和内容放进同一个提交，上线以后从存储桶里删掉；换了封面以后，旧封面要等新草稿保存成功、而且没有别的草稿（包括最近删除的）再用到它，才从存储桶里删掉；草稿删掉超过 30 天、或者链接换成了别的视频，没有草稿再用到的封面会在下次打开控制台时删掉（只删放了一小时以上的）；这一页不会加载任何 YouTube 的脚本或播放器，只有一个「在 YouTube 上打开」的链接。已上线过的视频和小知识不能删除、只能下线，视频 ID 和编号一直保留。草稿、自动保存、两个标签页、冲突和「最近删除」都和 List100 一样。发布函数或数据库还是上一个版本时，这里只能查看，并写明要做哪一步（List100 照常可以发布）。
- **发布**：右上角的金色按钮写着等待发布的改动数量。点开是一张清单：每项改动一行，写明改了什么和检查结果（中英文都要填写、长度、日期、相关文章必须已发布），默认全部勾选，下面是将要写进 Git 的提交说明。确认后，Supabase 上的发布函数以控制台 GitHub App 的身份把勾选的改动一次提交到 `main`（List100、视频和小知识可以在同一次发布里，新封面和数据在同一个提交里），清单随后按这个提交跟踪「Check and deploy blog」：提交到仓库 → 检查与构建 → 部署 → 已上线，大约两分钟。关掉清单也没关系，按钮会变成「发布中 0:42」。检查没有通过时网站保持原样，可以查看日志、重新运行一次（只给一次机会），或者撤回这次提交：撤回会生成一个反向提交，改动回到草稿。如果同一个目标在开始编辑以后被别处（比如一个合并的 Pull Request）改过，或者内容没有通过检查，函数什么都不提交，清单直接标出是哪一项。只有确定没有提交时，控制台才会说「没有提交」：GitHub 的回答丢了、或者浏览器没收到发布函数的回答时，清单写「结果还不确定」，到 `main` 上找这次的提交（带着这次发布的编号），找到就接着跟踪上线；GitHub 没回答的提交可能过一会儿才出现，所以第一次没找到只算「还不知道」，等过两分钟 `main` 上仍然没有，才说没有提交；关掉页面、刷新、换一台设备都会接着核对，核对清楚之前，概览也不会把它当成来历不明的提交。守卫拦下这次运行时（见下文），清单写明原因，给出在 GitHub 上运行部署的链接，并接着等那次运行。
- **发布记录**：每一次发布和撤回，写明改了哪些目标、视频和小知识、对应的提交，以及结果（已上线、检查没有通过、没有提交及原因、结果还不确定、已撤回、撤回没有完成及原因）；已提交的发布可以在这里撤回。撤回把每一项改回发布前的样子，新增的那一项去掉，改动回到草稿。封面文件不会被撤回：换过封面的视频改回原来的封面路径，新增的视频从列表里去掉，它们的新封面文件都留在仓库里、不再被页面使用（文件已经在公开的提交历史里，删掉也收不回）；控制台从不修改或删除网站上已有的文件。原来的封面文件如果已经被人删掉，撤回会拒绝并说明。
- **文章、关于**：目前只能查看线上的内容，并链接到公开页面。在控制台里编辑这些内容，会在后面的步骤加入。
- **账号**：右上角是「退出登录」。侧栏底部（手机上在「更多」里）有「退出所有设备」，会让包括这台在内的所有设备上的登录失效。
- **安全**：控制台页面带内容安全策略，只运行本站自己的脚本，只向 Supabase 和 GitHub 的接口发请求（发布函数和私有存储桶也在 Supabase 的地址下，所以策略不需要为它们加任何来源），另外只有新增视频时取标题和缩略图的两个 YouTube 地址（`https://www.youtube.com/oembed` 和 `https://i.ytimg.com/vi/`），请求不带 Cookie 和来源页；图片只显示本站的和页面自己生成的 `data:` 地址；构建时会自动把页面里内联脚本和样式的哈希写进策略，别处注入的脚本一律不会执行。GitHub Pages 发不了禁止嵌入的响应头，所以控制台被别的页面用框架嵌入时，只显示一句说明和一个直接打开的链接，不会开始登录。概览还会检查 `main` 上最近 10 个提交的来历：既不是合并的 Pull Request、也不是控制台发布的提交（2026-12-23 起）会被列出来并提醒检查：只改控制台文件的，下一次部署就会上线；改了别的文件的，机器人发起的运行不会部署它，但你合并 Pull Request 或手动运行部署时，它会一起上线。这一步复用概览原有的那次读取，不多发请求。

### 设置发布功能

发布需要所有者一次性完成下面几步设置；没做完之前，控制台的 List100 和没用的小玩意只能查看，灵感和概览照常使用，也不会有任何东西看起来像已经发布。前三步在合并控制台的发布功能之前或之后做都可以，私钥要等合并后的部署成功以后再生成：没有私钥，App 什么也提交不了，这样守卫一定比 App 先上线。

**已经按下面的步骤设置好 List100 发布的**，要编辑没用的小玩意只需两步，不需要新的密钥，也不用给 App 加权限：在 SQL Editor 执行 [20261225000000_console_curiosities.sql](supabase/migrations/20261225000000_console_curiosities.sql)，再在合并后用第 4 步同样的命令重新部署一次发布函数。两步谁先谁后都可以：只做了一步时，List100 照常发布，没用的小玩意只能查看，并写明还差哪一步。

1. 在 Supabase 的 SQL Editor 按顺序执行迁移 [20261224000000_console_publishing.sql](supabase/migrations/20261224000000_console_publishing.sql) 和 [20261225000000_console_curiosities.sql](supabase/migrations/20261225000000_console_curiosities.sql)。第二个会建一个私有的存储桶 `console-uploads`，新封面在发布前放在这里，只有作者能读、能加、能删。
2. 创建一个 GitHub App，只安装到本仓库，先不生成私钥。权限：Contents 读写、Metadata 只读；可选 Actions 读写，用于在控制台里「重新运行一次」（不给的话，控制台会改为链接到 GitHub 上的运行页面）。**不要**给 Workflows、Administration 或其他权限：没有 Workflows 权限，App 就改不了 `.github/workflows/`，也就关不掉下面的守卫。
3. 在仓库 Settings → Rules → Rulesets → protect-main 的绕过名单里加入这个 App，模式选「始终」（Always），这样发布不需要每次在 GitHub 上批准。名单上的其他项不用动。
4. 合并、`main` 上的部署成功以后，部署发布函数。用 Supabase CLI 3.x（检查过的版本是 3.8.0，它用 `--remote` 指定项目，不再用 `--project-ref`），在仓库的一份副本里执行：`npx --yes supabase@3.8.0 login`，然后 `npx --yes supabase@3.8.0 functions deploy console-publish --remote=<项目 ID> --use-api --no-verify-jwt`（`--use-api` 在 Supabase 的服务器上打包，不需要 Docker；函数自己核对登录身份，开着网关的 JWT 校验，浏览器的预检请求会被拒绝），完成后 `npx --yes supabase@3.8.0 logout`。如果 npm 的默认缓存报 `EACCES`，先在同一个终端执行 `export npm_config_cache="$(mktemp -d)"`，让 npm 用一个新的空目录，不要用 sudo。
5. 然后才在 App 的设置页生成私钥，在 Supabase 的 Edge Functions → Secrets 设置 `CONSOLE_GITHUB_APP_ID`（App ID）和 `CONSOLE_GITHUB_PRIVATE_KEY`（私钥文件的完整内容），再删掉下载的私钥文件。私钥只从自己电脑上复制进 Supabase，不要放进仓库、聊天或任何文件；函数不使用 Supabase 的 secret / service_role key。

发布函数只允许写 `src/data/list100.json`、`src/data/videos.json` 和 `src/data/curiosities.json`（`supabase/functions/console-publish/config.ts` 的 `allowedPaths`），以及在 `public/images/videos/` 里新增封面（同一文件的 `covers`：文件名是「视频 ID-内容哈希的前 12 位.webp 或 .jpg」，不超过 500 KB）。它用和构建相同的规则重新检查内容：规则文件由 `npm run sync:function-rules` 复制到 `supabase/functions/_shared/`（Supabase 只打包函数目录里的文件），测试会确认副本和原文件一字不差。每个新封面都从私有存储桶里读出来，按文件内容重新检查一遍：确实是文件名所说的 WebP 或 JPEG、文件完整、不超过 500 KB、是 16:9、内容哈希和文件名一致，不相信浏览器说的类型。要让控制台多写一种文件，需要同时修改 `allowedPaths` 或 `covers`、工作流里守卫的 `allowed`、`covers`、`cover_name` 和 `cover_max`（测试会核对两边一致），并重新部署函数。

部署工作流 `build` 的第一步是控制台提交守卫。凡是机器人账号发起的运行（Pull Request 的检查除外），都必须是推送，而且自网站上次成功部署以来，`main` 上的每一个提交、以及全部改动合起来，都只改了上面清单里的文件，否则构建失败、不部署。`public/images/videos/` 里只允许新增封面：直接放在这个文件夹里的普通文件（不能是链接或可执行文件），文件名符合上面的格式，不超过 500 KB，内容确实是完整的、和扩展名一致的 WebP 或 JPEG；修改、改名、删除或替换这个文件夹里的任何文件都不通过。不管改动分成了几次推送，也不管前面的运行是失败、被取消、在排队时被替换还是重跑过，都和上次成功部署比。上次部署从 GitHub 的部署记录里读取，只认 GitHub Actions 为部署任务生成的 github-pages 记录（别的应用或令牌添加的记录不算），用这次运行自己的令牌、只读权限读取；读不到、或者找不到成功的部署，就不部署。你本人发起的运行（合并 Pull Request，或在 Actions 页面对 `main` 点 Run workflow）不经过守卫，会部署 `main` 上的全部内容。所以守卫拦下一次运行以后，网站停在上一版，之后机器人发起的运行（包括控制台的发布）也都会被拦下，直到你本人发起的一次运行把 `main` 部署上线；控制台的清单这时会写明原因，并给出运行部署的链接。

绕过名单上的其他应用也受同一道守卫约束。它们直接推送到 `main` 时，推送本身会成功，但那次运行不会部署控制台文件以外的改动，之后机器人发起的运行也会被拦下。在 GitHub 上看过那些提交、确认可以上线后，到 Actions 页面对 `main` 运行一次「Check and deploy blog」（Run workflow），网站就恢复正常部署；不想要的改动，用 Pull Request 撤销（revert），合并后同样会部署。这些应用通过 Pull Request、由你合并进来的改动不受影响。守卫依靠的是这些应用都没有 Workflows 权限：有这个权限的应用可以连守卫一起改掉。

## 发布到 GitHub Pages

仓库 **Settings → Pages → Build and deployment → Source** 应选择 **GitHub Actions**。改动通过 Pull Request 合并进 `main`（控制台的内容发布例外：它由控制台的 GitHub App 直接提交到 `main`，只能改发布函数允许的文件；绕过名单上的其他应用直接推送到 `main` 时，机器人发起的运行不会部署控制台文件以外的改动，要你本人运行一次部署，见「内容控制台」）；合并即推送到 `main`，之后 `Check and deploy blog` 工作流会检查、构建并部署，部署后再由 `sign-in-check` 任务核对 Supabase 的登录设置；Pull Request 只检查，不发布。`main` 上已经开始的运行不会被新的推送取消，正在进行的部署不会被中途打断；排在它后面的旧运行会被更新的推送替换，最终部署的总是最新的提交。

Dependabot（配置在 `.github/dependabot.yml`）每周为 npm 依赖提交更新的 Pull Request，次要版本和补丁更新合并成一个；每月为 GitHub Actions 提交一次。它不升级 TypeScript 和 `@types/node` 的主版本，`@types/node` 跟随 Node 停在 24。这些 Pull Request 同样只检查，不发布。

发布前执行：

```sh
npm run verify
git switch -c my-first-post
git status --short
git add README.md src/content/blog/my-first-post.md src/content/en/my-first-post.md
git diff --cached --check
git commit -m "Publish my first post"
git push -u origin my-first-post
```

请显式暂存本次需要的文件，不要习惯性使用 `git add .`，以免把本地草稿、截图或临时文件一起发布。依赖发生变化时记得提交 `package-lock.json`。

推送后在 GitHub 上为这个分支打开指向 `main` 的 Pull Request（推送输出里有链接），等它的检查通过，再由仓库所有者合并。`main` 受规则集 protect-main 保护：合并需要一个批准，而作者账号不能批准自己的 Pull Request；是否以管理员身份绕过这条审核规则，每次都由所有者决定。规则细节见 [AGENTS.md](AGENTS.md) 的 Publishing 一节。

合并后先确认 `main` 上这次 `Check and deploy blog` 运行成功，包括 `deploy` 和 `sign-in-check`：Pull Request 的检查通过不代表已经部署，检查失败时部署会被跳过，线上仍是旧版本，需要按日志修复。之后检查首页、一个文章深层链接、中文与英文搜索、`/rss.xml`、`/en/rss.xml` 和站点地图。

### 回滚

找到需要撤回的提交，在新分支上执行 `git revert <commit-sha>`，再按上面的方式提交 Pull Request；合并后工作流会重新构建和部署。不要使用强制推送或 `git reset --hard` 改写线上历史。

### 更换域名

1. 修改 `src/config.ts` 的 `url`。`astro.config.mjs` 的 `site` 和站点地图都从这里读取，不需要另改。
2. 用 `git grep -nE 'kosatomoro\\?\.space'`（以当前域名为例）列出其余写死域名的位置，主要在 `tests/artifacts.test.mjs`，也包括 README 和 AGENTS.md，逐一替换。仓库名 `kosatomoro.github.io` 不随域名改变，不要替换。
3. 在仓库 Settings → Pages → Custom domain 填写新域名并配置 DNS。本站通过 GitHub Actions 部署，不需要 `public/CNAME`。当前个人主页仓库部署在域名根路径，不需要 Astro `base`。
4. 启用了灵感时，在 Supabase 的 Authentication → URL Configuration 把 Site URL 改为新域名，并在 Redirect URLs 加入新域名下的 `/ideas/admin/`。漏掉这一步，GitHub 登录后会被送回 Site URL 的首页，而不是作者页。部署后的 `sign-in-check` 任务（本地可运行 `npm run check:ideas-auth`）会核对这两项设置。

## 检查命令

- `npm run check`：Astro 与 TypeScript 检查（也包括 `supabase/functions/` 里发布函数的代码）。
- `npm run build`：生成 `dist`，检查文章正文只含 Markdown 生成的内容，给文章图片补上宽高和懒加载并确认视频封面是 16:9，生成 Pagefind 多语言索引，并删掉用不到的搜索界面文件。
- `npm test`：页面应有的内容全部从数据文件和文章源文件读取（`tests/content.mjs`），所以修改内容不需要改测试。检查内部链接（包括 `srcset`）与页内锚点、`html` 的语言标注、指向页面自身的 canonical、双语路由（包括根路径直接显示英文首页）、hreflang、迁移内容、全文 RSS、站点地图、结构化数据、英文标签地址、英文 404 的处理、页面体积预算和图片宽高、List100、「没用的小玩意」的视频（封面由本站提供、从新到旧、数量一致、页面不加载任何 YouTube 内容）、搜索文件，灵感页面的配置与收录设置，以及内容控制台（唯一带内容安全策略的页面，策略只列出它自己的内联脚本和样式，保留灵感编辑区的全部钩子）；还会逐条检查 `src/lib/content-schema.ts` 里的内容规则；在 Node 里用本地模拟的 Supabase 和 GitHub 检查发布函数（只回应本站、只认作者的有效登录、发布前的说明、内容不合格或缺一种语言、写清单之外的文件、和 `main` 冲突、GitHub 不可用、重复请求只提交一次、成功、撤回、`main` 往前走了以后的撤回、只给一次的重新运行、中途停下的发布，以及 GitHub 的回答丢失时：发布和撤回各自在提交已经做出、没有做出、第一次核对之后才出现、`main` 暂时读不到这几种情况下，只在确定、而且等够时间以后才说没有提交，之后到 `main` 上核对清楚；视频和小知识的新增、修改、下线、重新上线、冲突和没有改动，同一次发布里混合 List100、视频和小知识，封面不是真的图片、JPEG 冒充 WebP、文件不完整、太大、不是 16:9、文件名和内容哈希对不上、用了别的视频的名字或放错文件夹、上传缺失、`main` 上已有的封面直接复用，撤回新增的视频和换过的封面（新文件留着）、原封面被删掉时拒绝撤回，以及旧数据库和更窄的允许清单下函数报告的版本）；把工作流里控制台守卫的脚本取出来，在临时 Git 仓库里配上模拟的 GitHub 部署记录检查它：自上次部署以来只改允许的文件时通过（一次或几次推送），其他改动不管在哪个提交、后来有没有改回去都不通过，分两次推送的改动、在排队时被替换掉的运行、你合并了还没部署的 Pull Request（部署以后放行）、构建失败后的撤回、合并后的第一次发布、重跑旧的运行、别的应用或令牌伪造的部署记录，以及部署记录读不到或没有成功的部署；视频、小知识和新封面可以通过，而修改、删除、改名、替换已有封面，先加后改，PNG、文件名不对、放在下一级文件夹、超过 500 KB、文本或 JPEG 冒充 WebP、不完整的 WebP 或 JPEG、链接、可执行文件、文件夹以外的图片和删掉数据文件都不通过，守卫的清单和发布函数的 `allowedPaths`、`covers` 一致；并确认规则文件的副本和原文件一致。设置了 Supabase 变量或 `IDEAS_EXPECTED=true`（部署工作流在 `main` 上会设置）时，还会确认灵感确实出现在导航里；设置了 `IDEAS_EXPECTED=true` 时，也会确认灵感页面连接的是经 https 访问的线上 Supabase，而不是本地地址。
- `npm run test:content`：在临时副本添加测试文章，运行完整的 `npm run build`，验证排序、相邻文章、全部分类、翻译回退、只有中文的标签、英文标签地址、链接与页内锚点、搜索语言隔离、原文/译文草稿与孤立译文的排除、六种格式的文章图片尺寸、阅读时间不计代码、站点地图只排除标为 `noindex` 的页面（同名的标签页照常收录），List100 只链接当前语言已发布的文章、各种 Markdown 写法都能通过文章检查，以及标了 `hidden` 的视频、小知识和目标不出现在任何页面、订阅源、索引或脚本里；并在这个测试站点上把 `npm test` 再跑三遍（有文章、所有译文下线、所有文章下线）。还会确认含保留字符的标签、超过 8 个标签、子文件夹里的文章、不能作为地址的文件名、正文里的 HTML 和 `javascript:` 链接、不存在的日期、填了链接而不是视频 ID 的视频、缺英文或占用了隐藏目标 ID 的 List100 条目、指向不存在文章的 List100 条目、超长的个人短句、生成英文片段会丢字符的标签（`C++`）和两个得到同一英文地址的标签都会让构建失败，并给出说明。
- `npm run test:browser`：在临时副本中（文章和视频换成测试自己的夹具）用无头 Chrome 检查浏览器脚本：从往返缓存恢复的页面跟随已保存的主题和快捷键设置、搜索失败后点「重试」焦点不丢失、复制按钮的提示与读屏播报完整显示、「没用的小玩意」的视频一行在桌面宽度下与页头、标题和小知识卡片左右对齐、视频封面点击后在原位置播放并接过焦点、播放器里的按键不会触发站点快捷键、同时只播一个（测试里播放器只加载空白页，不访问 YouTube）；再用本地模拟的 Supabase 检查灵感：时间线只凭可公开的密钥读取、时间线加载失败与重试、缺少英文字段时显示中文原文、在作者页用 GitHub 登录、已登录时旧的英文作者页地址自动转到作者页、退出、取消或失败的登录、无编辑权限的账号、作者页加载失败时不显示编辑区、暂存、切换与删除草稿、发布、补写英文和删除已发布的灵感、有未保存文字时退出或切换前先询问，以及从浏览器往返缓存恢复的作者页；最后检查内容控制台：在侧栏和手机底部标签栏之间切换分区、灵感里没保存的文字在切换分区后仍在而离开页面前会询问、用本地模拟的 GitHub 接口检查概览的四种状态（网站已是最新、最新提交没通过检查、连不上 GitHub、查询次数用完）且不会反复查询、登录前和无权限账号不读取任何数据、内容安全策略拦下注入的内联脚本和外站脚本、被别的页面嵌入时不启动，以及退出所有设备；最后检查发布：发布功能没设置好时（缺迁移、缺函数、函数缺 App 设置）List100 只能查看并说明原因、没有发布按钮，设置好以后在行内切换状态和在单项里改文字都会自动存成草稿、缺英文的目标不能发布、新目标取最小的空号、两个标签页同时打开同一项的提示和冲突、另一台设备先保存时的拒绝、勾选清单发布并跟踪到上线（只用两次匿名查询）、检查没通过时撤回和重新运行一次、和 `main` 冲突时什么都不提交、概览对来历不明的提交的提醒、回答丢失时（GitHub 的回答或浏览器收到的回答，发布和撤回，提交做出了或没有做出）刷新以后到 `main` 上核对清楚、守卫拦下的运行一直跟到你本人那次部署上线（手动运行部署，或者合并一个 Pull Request）、紧接在一次部署之后检查没通过的发布不会被说成随那次部署上线、侧栏和概览的 List100 数量跟着 `main`（读不到 `main` 时回到页面构建时的数量，并写明「现在不能发布」），以及按 Esc 关掉目标的编辑框后焦点回到这个目标上；然后检查没用的小玩意（用测试自己的视频和小知识，YouTube 的标题接口和缩略图也是本地模拟，向 YouTube 发出任何别的请求、页面上出现任何框架或 YouTube 脚本，测试都会失败）：没有发布函数、发布函数还是上一版（直接取自带来它的那个提交）、数据库还是上一版时分别写明缺哪一步，List100 照常可用；侧栏和概览的数量跟着 `main`；新增的小知识自动存成草稿、缺英文时不能发布；从 YouTube 链接新增视频，自动填好标题和封面，封面是以内容哈希命名、放进私有存储桶的 WebP；一次发布同时带上 List100 的改动、带封面的视频和小知识，跟踪到上线，上线后存储桶里的上传被删掉；用键盘裁剪自己的图片做封面并发布；撤回换封面的发布，新封面文件留在 `main` 上；下线一条小知识；GitHub 在第一次核对之后才完成的提交先显示「结果还不确定」，之后跟踪到上线；存储桶里没有草稿用到、放了一小时以上的上传会被删掉，刚上传的和草稿还在用的留着；「用 YouTube 缩略图」只换封面（已上线视频的标题和草稿里改过的标题都不变，也不向 YouTube 要标题）；换下来的旧封面要等新草稿保存成功才删，保存被拒时、或者最近删除的草稿还用着它时都留着。发布函数用的是真实的代码，GitHub 和 Supabase 都是本地模拟。
- `npm run sync:function-rules`：修改 `src/lib/content-schema.ts` 或 `src/lib/dates.ts` 之后运行，把规则复制给发布函数（`supabase/functions/_shared/`）和控制台自己的检查（`src/lib/console-rules/`）。
- `npm run check:ideas-auth`：向线上 Supabase 核对登录跳转设置；未设置 `PUBLIC_SUPABASE_URL` 时跳过。它会访问线上服务，所以不在 `verify` 中，由部署后的工作流执行。
- `npm run verify`：执行全部发布前检查（前五项）。
- `npm run compare-dist`：分别构建 `origin/main` 和当前工作区（也可以指定两个 Git 引用），逐个比较所有 HTML、XML、TXT 和 JSON 文件，并确认文字相同的页面加载的脚本和样式（包括脚本再引入的文件）也完全相同，用来证明一项改动没有改变任何页面；有差异时列出并失败。两份构建同时进行，各用一份从空开始的 Astro 缓存。它和 `test:content`、`test:browser` 的临时副本都通过 `scripts/link-node-modules.mjs` 链接本仓库已安装的依赖包，但不共用 `node_modules/.astro`：Astro 在那里缓存文章内容，共用时副本会读到别处的文章。

## 致谢

感谢 [OpenAI Codex](https://github.com/codex) 协助实现博客的页面、双语导航、全文搜索和「灵感」功能。
