# Kosa Tomoro Admin 命令行

给在这台 Mac 上代主人操作网站的 agent（Orca、Codex、Antigravity）用。命令是 `~/.local/bin/kosa-admin`，在任何目录都能运行，不需要登录 shell。它和网页控制台走同一套草稿和发布函数。第一版只能新增、修改、发布和查询；删除、撤回、下线请主人在控制台做。

## 规则

1. 文字内容只从标准输入传（用 `<<'JSON'`），不要写进命令参数。图片只写本机文件路径，写在 JSON 里。
2. 每一项先 `kosa-admin id` 取一个编号。**重试时用同一个编号和同样的内容**，这样绝不会发两次。要改内容就换新编号。
3. 只有结果里 `"ok":true,"state":"live"` 才能告诉主人“已发布”。其他情况照 `message` 如实说明，`next` 是接着查询的命令。
4. 主人只给中文时，灵感、List100 目标、视频和小知识的英文由你翻译，中英文一起发布，不用先问，发布后告诉主人你用的英文。语气照主人以往灵感的口语风格：先 `kosa-admin get idea`，再用 `kosa-admin get idea KEY` 读几条。主人的中文一个字都不改。文章要不要英文版，先问主人。
5. 别的缺失信息（例如视频时长）不要编，向主人要。
6. 结果是一行 JSON：`ok`、`state` 或 `error`、`step`（出错的步骤）、`message`（中文说明）、`next`。

发布一次大约要 5 到 8 分钟（网站要跑完检查和部署）。`publish` 默认等 90 秒后返回当前状态，之后反复运行：

```sh
kosa-admin status list100 "$ID" --wait 90
```

`status` 只查询，不会发布。

## 退出码

| 码 | 含义 | 怎么办 |
|---|---|---|
| 0 | 成功 | `state: live` 表示已上线并核对过 |
| 1 | 发布或服务失败 | 看 `error`、`step`、`reason`；是暂时故障就用同一编号重试 |
| 2 | 输入或环境不对 | 改输入，或按 `message` 处理 |
| 3 | 登录问题 | 请主人处理，不要自己删钥匙串 |
| 4 | 冲突 | 线上内容变了就重新 `get`；控制台里有草稿（`draft_conflict`）就把 `message` 转告主人，请主人处理 |
| 5 | 还没完成 | 用 `next` 查询；`busy` 则过一两分钟用同一编号重新 `publish` |

失败后如果结果里有 `"draft":"left_in_console"`，控制台里留着这次的草稿。用同一编号重试会接着用它；放弃的话请主人在控制台丢弃，否则这一项会一直报 `draft_conflict`。主人在控制台“全部发布”时，这份草稿也会一起发出去。

`draft_conflict` 会指出挡路的草稿：`detail.updated` 是它最后一次改动的时间，`detail.fields` 是和网站上不同的字段名（只有名字，不含内容；灵感没有这一项；网站上还没有的条目是 `null`）。时间能说明来历：主人说已经放弃、时间却在那之后，说明又有页面或设备存了一份。在控制台撤回一次发布后，撤回的改动会变回控制台里的草稿；主人放弃那份草稿之前，这一项在命令行会一直报 `draft_conflict`。

如果结果是 `network` 或 `keychain_*`，而 agent 运行在沙盒里（例如 Codex 默认不让联网），需要允许这条命令联网、访问钥匙串和 `~/Library/Application Support/space.kosatomoro.admin`。

## 各类内容

改已有的内容：先 `get`，把返回的 `version` 原样带上，`item` 里只写要改的字段（中英文字段要两种语言一起给）。新内容不带 `version`。

```sh
kosa-admin get list100          # 列出全部条目和编号
kosa-admin get list100 2        # 一项的内容和 version
```

### 灵感

灵感的编号就是它的 ID。控制台里没发布的灵感草稿不会被命令行改动。

```sh
ID=$(kosa-admin id | sed 's/.*"id":"\([^"]*\)".*/\1/')
kosa-admin publish idea "$ID" <<'JSON'
{"item":{"body":"今天的灵感","body_en":"Today's idea"}}
JSON
```

主人只给中文时按规则 4 翻译成 `body_en`。不带 `body_en` 也能发布，但英文页会显示中文原文（`check` 和 `publish` 的 `message` 会提示）。英文以后可以补写或修改：先 `get idea ID` 取 `version`，中文原样带上，例如 `{"version":1,"item":{"body":"原文不变","body_en":"…"}}`。已发布的灵感只能改英文。
灵感的多个译文共用同一编号。续查时直接运行返回的 `next`，或用 `kosa-admin status idea "$ID" --target "$TARGET"`，其中 `TARGET` 是本次 `check` 或 `publish` 返回的 `target`。仅按编号查询会核对当前版本。

### List100

新目标用没被占用的最小编号（1 到 100，隐藏的也算占用）。只添加主人明确说过的目标。状态改为 `done` 时自动记下今天的日期，改回其他状态时日期去掉。

```sh
kosa-admin publish list100 "$ID" <<'JSON'
{"version":"get 返回的 version","item":{"id":2,"status":"done"}}
JSON
```

新增：`{"item":{"id":22,"status":"todo","title":{"zh":"…","en":"…"}}}`。主人只给中文时，`title.en`（有说明的话连 `description.en`）按规则 4 翻译。

### 视频

向主人要链接、时长和中文标签；时长是播放器上显示的那个。中文标题和封面按控制台的做法从 YouTube 取，日期默认今天。`en.tag` 和 `en.title` 按规则 4 翻译。翻译标题前要先知道中文标题：主人没给的话，读 `https://www.youtube.com/oembed?format=json&url=https://youtu.be/XXXXXXXXXXX` 的 `title`，并原样写进 `zh.title`。

```sh
kosa-admin publish video "$ID" <<'JSON'
{"item":{"youtube":"https://youtu.be/XXXXXXXXXXX","duration":"2:35","zh":{"tag":"随拍"},"en":{"tag":"Walk","title":"An evening walk"}}}
JSON
```

要自己给封面就加 `"image":"/路径/封面.heic"`，会居中裁成 16:9。

### 小知识

`id` 取现有最大编号加一（`get fact` 可以看到，隐藏的也在内）。主人只给中文时，`en` 的 `topic`、`title`、`body` 按规则 4 翻译，段落和中文一一对应。

```sh
kosa-admin publish fact "$ID" <<'JSON'
{"item":{"id":4,"zh":{"topic":"天文","title":"标题","body":"第一段。\n\n第二段。"},"en":{"topic":"Sky","title":"Title","body":"First.\n\nSecond."}}}
JSON
```

### 文章

正文是 Markdown（不能写 HTML，标题从 `##` 开始）。图片在正文里写 `![图里是什么](upload:别名)`，在 `images` 里给别名对应的文件。英文版可省略，主人只给中文时先问要不要；写了就要和中文版的二、三级标题数量一样。中文标签需要在 `item.tags` 里给英文名和地址。分类是 `技术`、`生活`、`书评`。

```sh
kosa-admin check article "$ID" <<'JSON'
{"images":{"cat":"/路径/IMG_0001.HEIC"},"item":{"slug":"my-cat",
 "zh":{"title":"我的猫","description":"一句话简介","date":"2026-12-26","category":"生活","tags":["猫"],"body":"## 早上\n\n![窗台上的猫](upload:cat)\n"},
 "en":{"title":"My cat","description":"One line","body":"## Morning\n\n![A cat on the sill](upload:cat)\n"},
 "tags":{"猫":{"name":"Cats","slug":"cats"}}}}
JSON
```

`check` 通过后把同样的内容交给 `publish article "$ID"`。改文章时 `zh`、`en` 里只写要改的字段，`body` 不写就保留原文。

### 关于（首页个人资料）

```sh
kosa-admin get profile
kosa-admin publish profile "$ID" <<'JSON'
{"version":"get 返回的 version","item":{"motto":"新的座右铭"}}
JSON
```

换头像加 `"image":"/路径/头像.heic"`。`intro`、`experience` 等要给完整的新值。

## 主人做的事

- 安装或更新（在仓库目录里，先 `npm ci`）：`./admin install`。它把程序和命令行装到 `~/Library/Application Support/space.kosatomoro.admin`，之后删掉仓库或换分支都不影响。控制台相关代码更新后要重新安装。
- 登录：`kosa-admin login`，浏览器里用 GitHub 授权。会话存在这台 Mac 的登录钥匙串里，自动续期。`kosa-admin whoami` 核对，`kosa-admin logout` 撤销。
- 更新 `draft_conflict` 说明这一版时，钥匙串程序也变了，要依次运行：`kosa-admin logout`，仓库里 `git pull`、`npm ci`、`./admin install`，然后 `kosa-admin login`。
- 程序本身有变化时，安装会要求先 `logout`（新编译的程序读不了旧的钥匙串条目）。万一遇到 `session_other_build`：先在控制台点「退出所有设备」，再 `kosa-admin forget`，然后重新登录。
