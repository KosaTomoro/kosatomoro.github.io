# Kosa Tomoro 的个人博客

Kosa Tomoro 的中英文个人博客，记录技术实践、阅读与生活。站点使用 Astro、TypeScript、原生 CSS 和 Pagefind 构建为静态文件，通过 GitHub Actions 发布到 GitHub Pages。

- 正式地址：<https://kosatomoro.space/>
- 源码仓库：<https://github.com/KosaTomoro/kosatomoro.github.io>
- 根路径 `/` 直接显示英文首页（与 `/en/` 是同一页，规范地址仍是 `/en/`），不经过跳转页；中文首页位于 `/zh/`，其余中文页面保持无前缀路径
- 默认使用浅色模式，可在顶部切换主题与语言；页脚可以关掉单键快捷键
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

`verify` 会依次执行 Astro 类型检查、生产构建、中英文搜索索引生成、构建产物检查和内容集成测试。

## 写一篇中文文章

```sh
npm run new -- my-first-post
```

编辑 `src/content/blog/my-first-post.md`，也可以复制 `templates/post.md`。文件名使用小写英文和短横线，它既是中英文文章的稳定 ID，也是永久链接的一部分；已发布后不要随标题一起修改。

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

- `date` 必须用引号包住，格式为 `YYYY-MM-DD`，按上海时区展示。
- `category` 只能是 `技术`、`生活` 或 `书评`（列表在 `src/lib/categories.ts`）。标签可以自由填写，但不能包含 `/ \ # ? %`。
- 有英文译文的文章，其中文标签要在 `src/i18n.ts` 的 `tagTranslations` 里写好英文名和英文网址片段，否则构建会报错；英文标签页的地址是 `/en/tags/<英文片段>/`。用拉丁字母写的标签（如 `AI`）不需要登记。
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

可选字段 `completed` 使用 `YYYY-MM-DD`，`post` 可填写关联文章的 slug。

页面按已完成（`done`）、进行中（`doing`）、想做（`todo`）的顺序排列，同一状态内按 ID 从小到大。页面上的序号是排序后的位置，从 01 起连续编号，不等于 ID，所以修改状态时不需要改 ID，也不需要调整条目在文件中的先后。

新增、删除条目或修改状态后，需要同步更新 `tests/artifacts.test.mjs` 里 List100 测试中的条目数量和标题，否则 `npm run verify` 不会通过。

## 个性化配置与设计

- `src/config.ts`：姓名、简介、头像、出生年月、工作经历和 GitHub 链接。
- `src/i18n.ts`：中英文界面文案和标签译名；分类列表在 `src/lib/categories.ts`。
- `src/styles/global.css`：站点主题、布局和响应式样式。
- `src/styles/article.css`：文章正文与目录样式。
- `public/images/avatar.jpg`：个人头像。同目录的 `avatar.avif` 和 `avatar.webp` 是首页使用的压缩版本，换头像时要一起重新生成。

首页采用两栏个人介绍，文章页在宽屏使用左侧固定目录、右侧正文，在移动端将目录折叠到正文上方。文章列表不分页，一次展示全部已发布内容。

配色取自头像插画：夜间模式是暖黑底配金色，浅色模式是米色纸面配砖红色，芥末黄用作高亮底色。标题使用衬线体，正文与界面使用无衬线体，日期、计数与代码使用等宽体，全部是系统字体。代码高亮的颜色同样是 `global.css` 里的变量，会随主题一起切换。设计借鉴 Polebug 的简洁导航、留白和阅读氛围，但页面、样式和内容均独立实现。

## 启用灵感

公开时间线是 `/ideas/`（英文 `/en/ideas/`），只供阅读，页面上没有登录按钮。作者编辑页是 `/ideas/admin/`（英文 `/en/ideas/admin/`），不在导航里，请自行收藏，GitHub 登录也在这一页完成。

每条灵感以中文原文为准，可以另写英文版本。中文页面始终显示中文原文；英文页面有英文版本时显示英文，没有时显示中文原文并标注 “Chinese original”。英文版本可以和草稿一起暂存、随发布一起公开，也可以在发布后单独添加或修改；中文原文发布后不再改动。发布后访客刷新页面即可看到。

草稿可以直接删除，删除后无法恢复。已发布的灵感删除后对所有人（包括作者）隐藏，记录仍留在数据库里，并且不能再修改。

1. 创建 Supabase 项目，在 SQL Editor 按顺序执行全部迁移。之前已经执行过前几个的项目，只需补上后面的：
   1. [灵感数据库](supabase/migrations/20261113000000_ideas.sql)
   2. [删除已发布的灵感](supabase/migrations/20261113000100_delete_published_ideas.sql)
   3. [英文版本](supabase/migrations/20261209000000_ideas_english.sql)
   4. [删除草稿，并禁止修改已删除的灵感](supabase/migrations/20261213000000_delete_draft_ideas.sql)
2. 按 [Supabase 的 GitHub 登录文档](https://supabase.com/docs/guides/auth/social-sign-in/auth-github) 创建 OAuth App。GitHub 的回调使用 Supabase 提供的 URL，OAuth Client Secret 保存到 Supabase 的 GitHub provider 配置中。Supabase 的重定向允许列表加入 `https://kosatomoro.space/ideas/admin/` 和 `https://kosatomoro.space/en/ideas/admin/`。本地开发可单独加入实际使用的回环地址。
3. 将 `.env.example` 复制为本地 `.env`，填写项目 URL 和 `sb_publishable_…` 密钥，启动本地站点，打开作者页 `/ideas/admin/`，使用自己的 GitHub 账号登录。登录后暂时显示没有编辑权限，此时在 Supabase 的 Authentication → Users 核对自己的 GitHub 身份并复制 User UID。
4. 在 SQL Editor 执行下方语句，用复制的 User UID 替换占位值。重新打开作者页即可编辑。绑定后可关闭新用户注册。

```sql
insert into ideas_private.owner (user_id)
values ('替换为自己的 Supabase User UID');
```

5. 在 GitHub 仓库 Settings → Secrets and variables → Actions → Variables 添加 `PUBLIC_SUPABASE_URL` 和 `PUBLIC_SUPABASE_PUBLISHABLE_KEY`，再触发 **Check and deploy blog**。这两项可公开给浏览器，切勿填写 `sb_secret_…`、`service_role` 或 OAuth Client Secret。两项配置齐备时导航显示「灵感」。

在作者页写一条测试灵感并暂存，用无痕窗口检查公开时间线，再发布并刷新访客页。权限回归脚本 [check-ideas-permissions.sql](scripts/check-ideas-permissions.sql) 可在执行过全部迁移的独立测试库中运行，测试写入会在事务结束时回滚。

## 发布到 GitHub Pages

仓库 **Settings → Pages → Build and deployment → Source** 应选择 **GitHub Actions**。推送到 `main` 后，`Check and deploy blog` 工作流会检查、构建并部署；Pull Request 只检查，不发布。

发布前执行：

```sh
npm run verify
git status --short
git add README.md src/content/blog/my-first-post.md src/content/en/my-first-post.md
git diff --cached --check
git commit -m "Publish my first post"
git push origin main
```

请显式暂存本次需要的文件，不要习惯性使用 `git add .`，以免把本地草稿、截图或临时文件一起发布。依赖发生变化时记得提交 `package-lock.json`。

部署完成后检查首页、一个文章深层链接、中文与英文搜索、`/rss.xml`、`/en/rss.xml` 和站点地图。

### 回滚

找到需要撤回的提交，执行 `git revert <commit-sha>` 并推送 `main`；工作流会重新构建和部署。不要使用强制推送或 `git reset --hard` 改写线上历史。

### 更换域名

修改 `src/config.ts` 的 `url` 与 `astro.config.mjs` 的 `site`，添加 `public/CNAME`，再配置 GitHub Pages 和 DNS。当前个人主页仓库部署在域名根路径，不需要 Astro `base`。

## 检查命令

- `npm run check`：Astro 与 TypeScript 检查。
- `npm run build`：生成 `dist`，给文章图片补上宽高和懒加载，生成 Pagefind 多语言索引，并删掉用不到的搜索界面文件。
- `npm test`：检查内部链接、双语路由、hreflang、迁移内容、RSS、站点地图、结构化数据、List100、搜索文件和页面体积预算。
- `npm run test:content`：在临时副本验证排序、相邻文章、翻译回退、搜索语言隔离，以及原文/译文草稿与孤立译文的排除。
- `npm run verify`：执行全部发布前检查。

## 致谢

感谢 [OpenAI Codex](https://github.com/codex) 协助实现博客的页面、双语导航、全文搜索和「灵感」功能。
