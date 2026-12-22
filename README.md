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
- 有英文译文的文章，其中文标签要在 `src/i18n.ts` 的 `tagTranslations` 里写好英文名和英文网址片段，否则构建会报错；英文标签页的地址是 `/en/tags/<英文片段>/`。只由英文字母、数字、空格和连字符组成的标签（如 `AI`）会自动生成英文片段，不需要登记；`C++`、`Node.js` 这类生成片段时会丢字符的标签也要登记。两个标签得到同一个英文地址时，构建同样会失败。
- `updated: "2026-09-10"` 可选，用于注明实质更新日期。
- `draft: true` 不生成页面，也不会进入搜索、订阅、归档、标签或站点地图。
- `draft` 不是保密功能：提交到公开仓库的草稿仍可被看到，未公开内容请留在仓库外。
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

Pagefind 会依据页面的 `lang` 分别生成中文与英文索引，因此英文搜索只返回英文文章，中文搜索只返回中文文章。

## 插入图片

将图片放在 `public/images/posts/<slug>/`，使用站点根路径引用：

```markdown
![图片的简短说明](/images/posts/my-first-post/diagram.webp)
```

优先使用适度压缩的 WebP、PNG 或 JPEG。构建时会自动给这些图片补上宽高和懒加载，支持 PNG、JPEG、GIF、WebP、AVIF，以及写了宽高或 viewBox 的 SVG；引用的文件不存在、超过 500 KB 或格式读不出尺寸时，构建会失败。宽图、表格和代码块只在自身容器内横向滚动，不应让整页产生横向滚动。

## 维护 List100

List100 页面位于 `/list-100/` 和 `/en/list-100/`，数据集中保存在 `src/data/list100.ts`。只添加本人已经确认的目标，不使用示例目标填充空位。每项 ID 必须是 1–100 之间的唯一整数，发布后保持稳定。

```ts
{
  id: 2,
  status: 'todo', // todo | doing | done
  title: { zh: '一件想做的事', en: 'Something I want to do' },
  description: { zh: '可选说明', en: 'Optional note' },
}
```

可选字段 `completed` 必须是真实存在的 `YYYY-MM-DD` 日期。`post` 填写已发布中文文章的 slug，找不到这篇文章时构建会失败；英文页只在这篇文章的英文译文已发布时显示链接。

页面按已完成（`done`）、进行中（`doing`）、想做（`todo`）的顺序排列，同一状态内按 ID 从小到大。页面上的序号是排序后的位置，从 01 起连续编号，不等于 ID，所以修改状态时不需要改 ID，也不需要调整条目在文件中的先后。

新增、删除条目或修改状态后，需要同步更新 `tests/artifacts.test.mjs` 里 List100 测试中的条目数量和标题，否则 `npm run verify` 不会通过。

## 添加视频

「没用的小玩意」页面最上面是「影像」：自己发在 YouTube 上的视频，按日期从新到旧排列，点封面就在页面里原地播放，同一时间只播一个。数据保存在 `src/data/videos.ts`。

1. 把封面放进 `public/images/videos/`，文件名用视频 ID（例如 `4K1mHQfDgiA.webp`）。封面是 16:9 的图片，建议 1280×720，压缩成 WebP 或 JPEG，不超过 500 KB。
2. 在 `src/data/videos.ts` 里加一项：

```ts
{
  youtube: '4K1mHQfDgiA', // 视频链接里 v= 后面的 11 个字符
  date: '2026-05-27',
  duration: '2:35', // YouTube 播放器里显示的时长
  cover: '/images/videos/4K1mHQfDgiA.webp',
  zh: { tag: '旅行', title: '川西四姑娘山一日游' },
  en: { tag: 'Travel', title: 'A Day at Mount Siguniang' },
},
```

时长按播放器里显示的写（视频的实际长度向下取整），不要用 YouTube 元数据里向上取整的秒数。封面缺失、超过 500 KB，或者 ID、日期、时长写错时，构建会失败并说明原因。

页面在点击之前不会向 YouTube 或 Google 发出任何请求；点击后才加载 `youtube-nocookie.com` 的播放器。Chrome 和 Firefox 点一次就开始播放；Safari 不允许页面上的点击直接启动随后才加载的 YouTube 播放器，所以第一次点击会在原位置换上播放器，还需要再点一下播放器里的播放按钮。没有 JavaScript 时，封面只是图片，卡片里的「在 YouTube 观看」链接照常可用。本地预览时请用 `http://localhost:端口/` 打开，不要用 `http://127.0.0.1:端口/`：YouTube 会拒绝在 IP 地址的页面里播放部分视频，用 localhost 或正式域名都正常。

## 个性化配置与设计

- `src/config.ts`：姓名、首页标题里跟在姓名后面的中英文短句 `tagline`、首页座右铭 `motto`、头像、出生年月、工作经历、GitHub 链接和正式地址 `url`。
- `src/i18n.ts`：中英文界面文案（首页简介也在这里：`personalLine`、`introOne`、`introTwo`）和标签译名 `tagTranslations`。
- `src/lib/categories.ts`：唯一的分类列表（中文名、网址片段和英文名）。内容校验、分类页和英文分类名都读取这份列表。
- `src/data/curiosities.ts`：「没用的小玩意」页面的小知识，日期同样必须是真实存在的 `YYYY-MM-DD`。
- `src/data/videos.ts`：「没用的小玩意」页面的视频，封面放在 `public/images/videos/`（见「添加视频」）。
- `src/styles/global.css`：设计变量（颜色、字号、间距、圆角），以及多个页面共用的样式：页头、页脚、按钮、卡片、文章列表。
- `src/styles/liquid-glass.css`：控件层的 Liquid Glass 玻璃材质；文件开头的约定写明了玻璃怎么用、按钮分几级。
- `src/styles/home.css`、`blog.css`、`archive.css`、`list100.css`、`curiosities.css`、`tags.css`、`search.css`、`not-found.css`：各页面专属的样式，由对应的页面组件引入。
- `src/styles/article.css`：文章正文与目录样式；`src/styles/ideas.css`：灵感的两个页面。
- `public/images/avatar.jpg`：个人头像。同目录的 `avatar.avif` 和 `avatar.webp` 是首页使用的压缩版本，换头像时要一起重新生成。

首页采用两栏个人介绍，文章页在宽屏使用左侧固定目录、右侧正文，在移动端将目录折叠到正文上方。文章列表不分页，一次展示全部已发布内容。

配色取自头像插画。默认的深色模式是暖黑底配金色，浅色模式是米色纸面配砖红色，芥末黄用作高亮底色。标题使用衬线体，正文、界面、日期与计数使用无衬线体，代码使用等宽体，全部是系统字体。界面按 iOS 的两层结构组织：按钮、导航这类控件是 Liquid Glass 玻璃胶囊，列表放在比纸面稍亮的圆角卡片上，正文直接排在纸面上。代码高亮的颜色同样是 `global.css` 里的变量，会随主题一起切换。设计借鉴 Polebug 的简洁导航、留白和阅读氛围，但页面、样式和内容均独立实现。

## 启用灵感

公开时间线是 `/ideas/`（英文 `/en/ideas/`），只供阅读，页面上没有登录按钮。作者编辑页只有一个地址：`/ideas/admin/`。同一个表单里同时有中文和英文（可选）两个输入框，点一次「发布」两种语言都会保存，不需要再去英文页面写一遍。编辑页不在导航里，请自行收藏，GitHub 登录也在这一页完成。以前的英文编辑页地址 `/en/ideas/admin/` 会自动转到这里。

每条灵感以中文原文为准，可以另写英文版本。中文页面始终显示中文原文；英文页面有英文版本时显示英文，没有时显示中文原文并标注 “Chinese original”。英文版本可以和草稿一起暂存、随发布一起公开，也可以在发布后单独添加或修改；中文原文发布后不再改动。发布后访客刷新页面即可看到。

草稿可以直接删除，删除后无法恢复。已发布的灵感删除后对所有人（包括作者）隐藏，记录仍留在数据库里，并且不能再修改。

1. 创建 Supabase 项目，在 SQL Editor 按顺序执行全部迁移。之前已经执行过前几个的项目，只需按文件名顺序补上后面的：
   1. [灵感数据库](supabase/migrations/20261113000000_ideas.sql)
   2. [删除已发布的灵感](supabase/migrations/20261113000100_delete_published_ideas.sql)
   3. [英文版本](supabase/migrations/20261209000000_ideas_english.sql)
   4. [删除草稿，并禁止修改已删除的灵感](supabase/migrations/20261213000000_delete_draft_ideas.sql)

   缺少第 3 个迁移时，英文时间线只显示中文原文，作者页提示加载失败、无法编辑；缺少第 4 个迁移时，删除草稿会报错。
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

权限回归脚本 [check-ideas-permissions.sql](scripts/check-ideas-permissions.sql) 可在按顺序执行过全部迁移的独立测试库中运行，测试写入会在事务结束时回滚。以后修改数据库时，新增一个带时间戳的迁移文件，不要改动已执行过的迁移，把它加进上面的迁移列表，并记得在 SQL Editor 中执行它。

## 发布到 GitHub Pages

仓库 **Settings → Pages → Build and deployment → Source** 应选择 **GitHub Actions**。改动通过 Pull Request 合并进 `main`；合并即推送到 `main`，之后 `Check and deploy blog` 工作流会检查、构建并部署，部署后再由 `sign-in-check` 任务核对 Supabase 的登录设置；Pull Request 只检查，不发布。`main` 上已经开始的运行不会被新的推送取消，正在进行的部署不会被中途打断；排在它后面的旧运行会被更新的推送替换，最终部署的总是最新的提交。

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

- `npm run check`：Astro 与 TypeScript 检查。
- `npm run build`：生成 `dist`，给文章图片补上宽高和懒加载，生成 Pagefind 多语言索引，并删掉用不到的搜索界面文件。
- `npm test`：检查内部链接与页内锚点、`html` 的语言标注、指向页面自身的 canonical、双语路由（包括根路径直接显示英文首页）、hreflang、迁移内容、全文 RSS、站点地图、结构化数据、英文标签地址、英文 404 的处理、页面体积预算和图片宽高、List100、「没用的小玩意」的视频（封面由本站提供、从新到旧、数量一致、页面不加载任何 YouTube 内容）、搜索文件，以及灵感页面的配置与收录设置。设置了 Supabase 变量或 `IDEAS_EXPECTED=true`（部署工作流在 `main` 上会设置）时，还会确认灵感确实出现在导航里；设置了 `IDEAS_EXPECTED=true` 时，也会确认灵感页面连接的是经 https 访问的线上 Supabase，而不是本地地址。
- `npm run test:content`：在临时副本添加测试文章，运行完整的 `npm run build`，验证排序、相邻文章、全部分类、翻译回退、只有中文的标签、英文标签地址、链接与页内锚点、搜索语言隔离、原文/译文草稿与孤立译文的排除、六种格式的文章图片尺寸、阅读时间不计代码、站点地图只排除标为 `noindex` 的页面（同名的标签页照常收录），以及 List100 只链接当前语言已发布的文章；还会确认含保留字符的标签、子文件夹里的文章、不存在的日期、填了链接而不是视频 ID 的视频、指向不存在文章的 List100 条目、生成英文片段会丢字符的标签（`C++`）和两个得到同一英文地址的标签都会让构建失败，并给出说明。
- `npm run test:browser`：在临时副本中用无头 Chrome 检查浏览器脚本：从往返缓存恢复的页面跟随已保存的主题和快捷键设置、搜索失败后点「重试」焦点不丢失、复制按钮的提示与读屏播报完整显示、「没用的小玩意」的视频一行在桌面宽度下与页头、标题和小知识卡片左右对齐、视频封面点击后在原位置播放并接过焦点、播放器里的按键不会触发站点快捷键、同时只播一个（测试里播放器只加载空白页，不访问 YouTube）；再用本地模拟的 Supabase 检查灵感：时间线只凭可公开的密钥读取、时间线加载失败与重试、缺少英文字段时显示中文原文、在作者页用 GitHub 登录、已登录时旧的英文作者页地址自动转到作者页、退出、取消或失败的登录、无编辑权限的账号、作者页加载失败时不显示编辑区、暂存、切换与删除草稿、有未保存文字时退出或切换前先询问，以及从浏览器往返缓存恢复的作者页。
- `npm run check:ideas-auth`：向线上 Supabase 核对登录跳转设置；未设置 `PUBLIC_SUPABASE_URL` 时跳过。它会访问线上服务，所以不在 `verify` 中，由部署后的工作流执行。
- `npm run verify`：执行全部发布前检查（前五项）。

## 致谢

感谢 [OpenAI Codex](https://github.com/codex) 协助实现博客的页面、双语导航、全文搜索和「灵感」功能。
