# kosa-admin

Kosa Tomoro 的网站 [kosatomoro.space](https://kosatomoro.space/) 的命令行。装好、登录以后，电脑上的 agent（Codex、Claude Code、Antigravity、Orca）就能代主人新增、修改、发布和查询灵感、List100、视频、小知识、文章和「关于」，走的是和网页控制台（`/ideas/admin/`）同一套草稿和发布函数。它不能删除、撤回或下线，这些请在控制台做。

macOS、Windows 和 Linux 都能用，需要 Node.js 22.12 或更新的版本（22、24、26 都可以，推荐 24）。不需要仓库、Xcode 或任何编译。

给 agent 的用法和规则在技能 [`SKILL.md`](SKILL.md) 里，安装时会放到各个 agent 读取技能的地方。

## 在一台新电脑上安装

先装 Node.js（[nodejs.org](https://nodejs.org/) 的 LTS 版，或用 nvm），然后在终端里运行：

```sh
npm install -g https://github.com/KosaTomoro/kosatomoro.github.io/releases/latest/download/kosa-admin.tgz
kosa-admin setup
```

Windows 的 PowerShell 里也是这两行。

`kosa-admin setup` 做两件事：

1. 把技能 `kosatomoro-website` 写到 agent 读取技能的文件夹里：`~/.agents/skills/`（Codex 和 Antigravity 都读这里），装了 Claude Code 的话还有 `~/.claude/skills/`（设了 `CLAUDE_CONFIG_DIR` 就放在那下面）。只写它自己的文件夹，同名但不是它装的文件夹不碰。
2. 在终端里直接登录：浏览器会打开 GitHub 授权页，授权后回到终端就好了。

没有浏览器的电脑（例如远程登录的 Linux）：

```sh
kosa-admin setup --no-browser
```

它会打印一个链接。在手机或别的电脑的浏览器里打开、用 GitHub 授权；之后浏览器会跳到一个以 `http://127.0.0.1:53682/callback?code=` 开头、打不开的地址，把这个完整地址复制下来，粘贴回终端，按回车。用 `ssh -L 53682:127.0.0.1:53682` 连过去的话，在本机浏览器里授权后会自动完成，不用粘贴。

装好以后，在 Codex 里直接说要做什么就行，例如「帮我在网站上发一条灵感：……」；也可以用 `$kosatomoro-website` 明确指定这个技能。已经开着的 Codex 或 Claude Code 新开一个会话才能看到新技能。

## 登录、退出和每台电脑自己的会话

每台电脑各自登录一次，各有各的会话：在一台电脑上 `kosa-admin logout`，只撤销这一台，别的电脑照常能用。控制台的「退出所有设备」会让所有电脑（包括网页）都失效。

```sh
kosa-admin login              # 用 GitHub 登录这台电脑（没有浏览器：--no-browser）
kosa-admin whoami             # 核对是网站主人，并说出会话存在哪里
kosa-admin logout             # 撤销这台电脑的会话
```

会话只存在系统自带的凭据库里，从不打印，也不交给 agent：

| 系统 | 存在哪里 | 怎么查看或删除 |
|---|---|---|
| macOS | 默认钥匙串（通常就是登录钥匙串），项目「Kosa Tomoro admin」（服务 `space.kosatomoro.kosa-admin`） | 钥匙串访问 |
| Windows | 凭据管理器 → Windows 凭据，`owner-session.space.kosatomoro.kosa-admin` | 控制面板的凭据管理器 |
| Linux | Secret Service（GNOME 钥匙串、KWallet、KeePassXC），属性 `service=space.kosatomoro.kosa-admin` | Seahorse（「密码和密钥」）等 |

凭据库保护的是磁盘、备份和别的账号：同一个系统账号下运行的程序，凭据库一般都允许读取（`gh` 等命令行也是这样）。所以只在自己的电脑上登录，用完的电脑记得 `kosa-admin logout`。

没有凭据库的电脑（多半是没有图形界面的 Linux）不会悄悄改存到别处，而是在登录时停下、说明原因。主人可以自己决定用 `kosa-admin login --store file`：会话存进 `~/.local/state/kosa-admin/session.json`（Windows 是 `%LOCALAPPDATA%\kosa-admin\session.json`），只有本账号能读（macOS 和 Linux 上文件夹 700、文件 600，权限被放宽时命令会拒绝使用它；Windows 上靠用户文件夹本身的权限）。代价是它和凭据库不同，备份和磁盘镜像里也会有这个文件。这个选项只在系统凭据库确实用不了时才接受，`whoami` 和每次登录的结果都会写明「存在文件里」。

## 更新

```sh
kosa-admin update             # 装上最新版本，并更新技能
kosa-admin update --check     # 只看有没有新版本
```

`update` 用运行它的那个 Node 的 npm，装到原来的位置。也可以手动装某个版本：`npm install -g https://github.com/KosaTomoro/kosatomoro.github.io/releases/download/kosa-admin-v1.0.0/kosa-admin-1.0.0.tgz`，再运行一次 `kosa-admin setup`。

## 卸载

```sh
kosa-admin logout
kosa-admin setup --remove     # 删掉它装的技能文件夹
npm uninstall -g kosa-admin
```

## 图片

支持 JPEG、PNG、WebP、AVIF、GIF 和 iPhone 的 HEIC。HEIC 要先转换：macOS 用系统自带的 `sips`；Linux 要装 `heif-convert` 和 HEVC 解码插件（Debian/Ubuntu：`sudo apt install libheif-examples libheif-plugin-libde265`；Fedora：`sudo dnf install libheif-tools`）；Windows 没有可用的工具，会返回 `image_heic_unsupported`，请提供 JPEG、PNG 或 WebP（在 iPhone 上导出为 JPEG，或把「设置 → 相机 → 格式」改成「兼容性最佳」）。

## 常见问题

- **Node 版本太旧**：命令会返回 `node_unsupported`，写明需要的版本。用 nvm 的话：`nvm install 24 && nvm alias default 24`，然后在新版本下重新 `npm install -g …`（nvm 的每个 Node 版本各有一套全局命令）。
- **npm 报 `EACCES`（缓存目录里有别的用户的文件）**：不要用 `sudo`，也不要改 `~/.npm` 的所有者。让 npm 这一次用一个新的空缓存目录：
  - macOS / Linux：`npm_config_cache="$(mktemp -d)" npm install -g <链接>`（`kosa-admin update` 同样：`npm_config_cache="$(mktemp -d)" kosa-admin update`）
  - Windows PowerShell：`$env:npm_config_cache = Join-Path $env:TEMP ("npm-" + [guid]::NewGuid())`，然后在同一个窗口里运行安装命令。
- **全局安装要管理员权限**（Linux 用系统自带的 Node 时常见）：不要用 `sudo npm install -g`，换成 nvm 装的 Node，或者 `npm config set prefix ~/.local` 后把 `~/.local/bin` 加进 PATH。
- **找不到 `kosa-admin` 命令**：npm 的全局命令目录不在 PATH 里（`npm prefix -g` 能看到它在哪）。技能里写着这台电脑上的完整路径，agent 会用它；换了 Node 版本后运行一次 `kosa-admin setup` 更新路径。
- **Codex 里返回 `network` 或 `keychain_unavailable`**：Codex 默认在沙盒里运行命令，不能联网，也读不了钥匙串。在 Codex 请求批准时允许 `kosa-admin` 在沙盒外运行（可以选「这次会话都允许」）。
- **端口 53682 被占用**（`callback_unavailable`）：关掉占用它的程序，或者用 `--no-browser` 粘贴地址。
- **钥匙串锁着**（`keychain_locked`）：解锁钥匙串（Linux：解锁密钥环）后再试。没有人能解锁密钥环的 Linux（没有图形界面）会等一分钟后返回这个结果。
- **要走代理**：设 `HTTPS_PROXY`（Node 24 及以后会用它）；只在系统设置里设的代理不会被用到。
- **PowerShell 里中文变成问号**：PowerShell 5.1 默认用系统代码页传给外部程序。先运行 `$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`，或者用 PowerShell 7。
- **`session_unreadable`**：这台电脑存的会话读不出来了。运行 `kosa-admin forget` 删掉它，再重新登录；需要时在控制台点「退出所有设备」。

## 从旧版换过来（之前用 `./admin install` 装在 Mac 上的）

旧版的命令是 `~/.local/bin/kosa-admin`，程序和文件在 `~/Library/Application Support/space.kosatomoro.admin`，会话在登录钥匙串的另一项里（`space.kosatomoro.admin` / `console-owner-v1`），只有旧版自己的程序能读写。新版用新的一项，两边互不影响，所以可以先装新版、确认能用，再退掉旧版：

1. 用平时那个 Node 安装新版：`npm install -g https://github.com/KosaTomoro/kosatomoro.github.io/releases/latest/download/kosa-admin.tgz`。这时 shell 可能还先找到旧版，下面几步都用完整路径 `"$(npm prefix -g)/bin/kosa-admin"`。
2. `"$(npm prefix -g)/bin/kosa-admin" setup`：写好技能，用新版登录（新的会话，旧版的会话不受影响）。它会提醒旧版还在。
3. 核对：`"$(npm prefix -g)/bin/kosa-admin" whoami`、`"$(npm prefix -g)/bin/kosa-admin" get list100`。
4. 把给 agent 手写的旧说明删掉（例如全局 `CLAUDE.md` 里讲 `~/.local/bin/kosa-admin` 的那一段）：技能已经带着同样的规则。
5. 退掉旧版：`~/.local/bin/kosa-admin logout`（撤销旧会话，并删除钥匙串里旧的那一项，只有旧程序删得掉）。
6. 删除旧版：`rm ~/.local/bin/kosa-admin`，`rm -rf ~/Library/Application\ Support/space.kosatomoro.admin`。之后 `kosa-admin` 就是新版了。

第 5 步之前随时可以退回：继续用 `~/.local/bin/kosa-admin`，新版用 `kosa-admin setup --remove`、`kosa-admin logout`、`npm uninstall -g kosa-admin` 撤掉。

## 发布新版本（维护者）

改了 `scripts/admin/` 或它导入的规则（`src/lib/`、发布函数的 `articles.ts`、`content.ts`、`images.ts`、`config.ts`）以后：在 Pull Request 里把 `scripts/admin/version.mjs` 的版本号加一，合并后打标签 `kosa-admin-v<版本号>` 并推送，工作流「Release kosa-admin」会在 macOS、Linux 和 Windows 上把打包好的文件装一遍、跑一遍，再建 GitHub Release，附上 `kosa-admin-<版本号>.tgz` 和 `kosa-admin.tgz`。本地打包：`node scripts/admin/pack.mjs`（写到 `dist-admin/`）。
