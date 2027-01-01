---
name: kosatomoro-website
description: Publish to and read from the owner's website kosatomoro.space (Kosa Tomoro) with the kosa-admin command line - ideas (灵感), List100 goals, videos (视频), small facts (小知识), articles (文章) and the About page (关于). Use it whenever the owner asks to post, add, edit, translate, check or look up something on their website or blog (网站、博客), never by editing the site's repository.
---

# kosatomoro.space 网站内容（kosa-admin）

主人要在网站上发布或修改灵感、List100、视频、小知识、文章或「关于」时，用 `kosa-admin`。不要去改网站的仓库。它和网页控制台走同一套草稿和发布函数。第一版只能新增、修改、发布和查询；删除、撤回、下线请主人在控制台做。

## 主人的规则（必须遵守）

1. **主人的请求就是批准**：主人让你发布，就直接发布，不要再问一遍。只发布主人要求的内容。
2. **主人的中文一个字都不改**，照原样发布。
3. 主人只给中文的**灵感、List100 目标、视频、小知识**：英文由你翻译，中英文一起发布，不用先问；发布后告诉主人你用的英文。语气照主人以往灵感的口语风格：先运行 `kosa-admin get idea`，再用 `kosa-admin get idea KEY` 读几条。
4. **文章**要不要英文版，先问主人。
5. 别的缺失信息（例如视频时长）**不要编**，向主人要。
6. 只有结果里是 `"ok":true,"state":"live"`，才能告诉主人「已上线」「已发布」。结果还在进行（`pending`）时，继续运行结果里的 `next` 命令；其他情况把 `message` 如实转告主人。

## 命令在哪里

命令是 `kosa-admin`，在任何目录都能运行。

<!-- kosa-admin:paths -->
如果 shell 找不到 `kosa-admin`（例如没加载 nvm），用安装时记下的完整路径运行：`kosa-admin setup` 会把这台电脑上的 Node 和脚本路径写在这里。
<!-- /kosa-admin:paths -->

它要联网，也要读系统凭据库（Mac 的钥匙串、Windows 凭据管理器或 Linux 的 Secret Service）。如果你在沙盒里运行（例如 Codex 默认不联网、也不让读钥匙串），请为 `kosa-admin` 申请在沙盒外运行（提权或请主人批准这条命令），不要绕开它自己去调接口。

登录是主人在终端里做的：结果是 `login_required` 或别的登录问题（退出码 3）时，请主人运行 `kosa-admin login`（没有浏览器的电脑：`kosa-admin login --no-browser`），不要自己处理凭据库，也不要读取或打印令牌。

## 用法

1. 文字内容只从标准输入传（用 `<<'JSON'`），不要写进命令参数。图片只写本机文件路径，写在 JSON 里。
2. 每一项先 `kosa-admin id` 取一个编号。**重试时用同一个编号和同样的内容**，这样绝不会发两次。要改内容就换新编号。
3. 结果是一行 JSON：`ok`、`state` 或 `error`、`step`（出错的步骤）、`message`（中文说明）、`next`（接着查询的命令）。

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
| 3 | 登录问题 | 请主人处理，不要自己动凭据库 |
| 4 | 冲突 | 线上内容变了就重新 `get`；控制台里有草稿（`draft_conflict`）就把 `message` 转告主人，请主人处理 |
| 5 | 还没完成 | 用 `next` 查询；`busy` 则过一两分钟用同一编号重新 `publish` |

失败后如果结果里有 `"draft":"left_in_console"`，控制台里留着这次的草稿。用同一编号重试会接着用它；放弃的话请主人在控制台丢弃，否则这一项会一直报 `draft_conflict`。主人在控制台「全部发布」时，这份草稿也会一起发出去。

`draft_conflict` 会指出挡路的草稿：`detail.updated` 是它最后一次改动的时间，`detail.fields` 是和网站上不同的字段名（只有名字，不含内容；灵感没有这一项；网站上还没有的条目是 `null`）。时间能说明来历：主人说已经放弃、时间却在那之后，说明又有页面或设备存了一份。在控制台撤回一次发布后，撤回的改动会变回控制台里的草稿；主人放弃那份草稿之前，这一项在命令行会一直报 `draft_conflict`。

## 各类内容

改已有的内容：先 `get`，把返回的 `version` 原样带上，`item` 里只写要改的字段（中英文字段要两种语言一起给）。新内容不带 `version`。

```sh
kosa-admin get list100          # 列出全部条目和编号
kosa-admin get list100 2        # 一项的内容和 version
```

### 灵感

灵感的编号就是它的 ID。控制台里没发布的灵感草稿不会被命令行改动。`kosa-admin get idea` 列出最近 100 条灵感，每条自带 `preview`（规范化换行空白后的前 80 字中文摘要）和 `has_en`（布尔值，是否已有英文版本），方便直接浏览和找出待翻译条目；看全文用 `kosa-admin get idea KEY`。

```sh
ID=$(kosa-admin id | sed 's/.*"id":"\([^"]*\)".*/\1/')
kosa-admin publish idea "$ID" <<'JSON'
{"item":{"body":"今天的灵感","body_en":"Today's idea"}}
JSON
```

主人只给中文时按规则 3 翻译成 `body_en`。不带 `body_en` 也能发布，但英文页会显示中文原文（`check` 和 `publish` 的 `message` 会提示）。英文以后可以补写或修改：先 `get idea ID` 取 `version`，中文原样带上，例如 `{"version":1,"item":{"body":"原文不变","body_en":"…"}}`。已发布的灵感只能改英文。
灵感的多个译文共用同一编号。续查时直接运行返回的 `next`，或用 `kosa-admin status idea "$ID" --target "$TARGET"`，其中 `TARGET` 是本次 `check` 或 `publish` 返回的 `target`。仅按编号查询会核对当前版本。

### List100

新目标用没被占用的最小编号（1 到 100，隐藏的也算占用）。只添加主人明确说过的目标。

完成的目标不写日期，和网站上其他已完成的目标一样：状态改为 `done` 时不会记下日期，你也不要自己加。只有主人明确要求写完成日期时，才在 `item` 里给 `"completed":"YYYY-MM-DD"`。去掉已有的日期用 `"completed":null`，例如 `{"version":"get 返回的 version","item":{"id":2,"completed":null}}`；改回其他状态时日期也会去掉。

```sh
kosa-admin publish list100 "$ID" <<'JSON'
{"version":"get 返回的 version","item":{"id":2,"status":"done"}}
JSON
```

新增：`{"item":{"id":22,"status":"todo","title":{"zh":"…","en":"…"}}}`。主人只给中文时，`title.en`（有说明的话连 `description.en`）按规则 3 翻译。

### 视频

向主人要链接、时长和中文标签；时长是播放器上显示的那个。中文标题和封面按控制台的做法从 YouTube 取，日期默认今天。`en.tag` 和 `en.title` 按规则 3 翻译。翻译标题前要先知道中文标题：主人没给的话，读 `https://www.youtube.com/oembed?format=json&url=https://youtu.be/XXXXXXXXXXX` 的 `title`，并原样写进 `zh.title`。

```sh
kosa-admin publish video "$ID" <<'JSON'
{"item":{"youtube":"https://youtu.be/XXXXXXXXXXX","duration":"2:35","zh":{"tag":"随拍"},"en":{"tag":"Walk","title":"An evening walk"}}}
JSON
```

要自己给封面就加 `"image":"/路径/封面.jpg"`，会居中裁成 16:9。

### 小知识

`id` 取现有最大编号加一（`get fact` 可以看到，隐藏的也在内）。主人只给中文时，`en` 的 `topic`、`title`、`body` 按规则 3 翻译，段落和中文一一对应。

```sh
kosa-admin publish fact "$ID" <<'JSON'
{"item":{"id":4,"zh":{"topic":"天文","title":"标题","body":"第一段。\n\n第二段。"},"en":{"topic":"Sky","title":"Title","body":"First.\n\nSecond."}}}
JSON
```

### 文章

正文是 Markdown（不能写 HTML，标题从 `##` 开始）。图片在正文里写 `![图里是什么](upload:别名)`，在 `images` 里给别名对应的文件。英文版可省略；按规则 4，主人只给中文时先问要不要；写了就要和中文版的二、三级标题数量一样。中文标签需要在 `item.tags` 里给英文名和地址。分类是 `技术`、`生活`、`书评`。

```sh
kosa-admin check article "$ID" <<'JSON'
{"images":{"cat":"/路径/IMG_0001.jpg"},"item":{"slug":"my-cat",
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

换头像加 `"image":"/路径/头像.jpg"`。`intro`、`experience` 等要给完整的新值。

### 图片

支持 JPEG、PNG、WebP、AVIF、GIF 和 iPhone 的 HEIC。HEIC 在 Mac 上用系统自带的 `sips` 转换，在 Linux 上要装 `heif-convert` 和 HEVC 解码插件（Debian/Ubuntu：`libheif-examples libheif-plugin-libde265`）；Windows 上转换不了，会返回 `image_heic_unsupported`，这时请主人给 JPEG 或 PNG。

## Windows 上的写法

上面的例子是 macOS、Linux 的 shell。在 Windows PowerShell 里，把 JSON 放进单引号的 here-string 再用管道传：

```powershell
$ID = (kosa-admin id | ConvertFrom-Json).id
@'
{"item":{"body":"今天的灵感","body_en":"Today's idea"}}
'@ | kosa-admin publish idea $ID
```

PowerShell 5.1 默认用系统代码页传给外部程序，中文可能变成乱码：先运行 `$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`，或者用 PowerShell 7。
