import { site } from '../../src/config.ts';

export class Failure extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export function requireInput(condition, code = 'invalid_input', detail) {
  if (!condition) throw new Failure(code, detail);
}

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function only(value, fields) {
  requireInput(object(value) && Object.keys(value).every(key => fields.includes(key)), 'invalid_fields');
}

/** After these, a request that changes something may or may not have taken effect: read it back, do not assume. */
export const lost = new Set(['network', 'service_unavailable', 'rate_limited', 'outcome_unknown',
  'record_failed', 'in_progress', 'bad_response', 'broker_error']);
/** Exit 5: not finished. Nothing is known to have failed for good; the same id can be checked or sent again. */
export const uncertain = new Set([...lost, 'busy', 'main_busy', 'session_busy']);

const signIn = /^(login_|not_owner|session_expired|session_other_build|keychain_|already_signed_in|revocation_|callback_|browser_|project_|logout_first|use_logout|reauth_)/;

export function exitCode(result) {
  if (result.ok) return 0;
  if (signIn.test(result.error)) return 3;
  if (result.pending || uncertain.has(result.error)) return 5;
  if (/conflict|drafts_changed|already_exists|no_changes|not_found|version_required|superseded/.test(result.error)) return 4;
  if (/^(invalid_|usage|unsupported|build_|mac_required|node_|install_|run_from_|command_exists|dependencies_|image_|missing_|article_|youtube_|unexpected_)/.test(result.error)) return 2;
  return 1;
}

// What the agent tells the owner, in Chinese. Codes and paths stay as they are.
const errors = {
  usage: '命令格式不对，运行 kosa-admin help 查看用法。',
  invalid_stdin: '内容要从标准输入传入 JSON。', invalid_json: '标准输入不是合法的 UTF-8 JSON。', invalid_size: '输入超过 2 MB。',
  invalid_input: '输入格式不对。', invalid_fields: '输入里有不认识的字段。', invalid_item: '条目格式不对（不能带 hidden）。',
  invalid_id: '编号必须是小写 UUID。', invalid_slug: '文章地址只能用小写字母、数字和连字符，字母开头。',
  invalid_item_id: '条目编号不对。', invalid_youtube: 'YouTube 链接或 ID 认不出来。', invalid_idea: '灵感正文为空或超过 500 字。',
  invalid_content: '内容不符合网站规则，detail 是出问题的字段：检查长度、日期和中英文是否都有。',
  invalid_article: '文章没通过检查，detail 列出语言、字段和行号。', invalid_image: '图片不符合要求。',
  invalid_images: 'images 要写成 {别名: 图片路径}。', invalid_image_alias: '图片别名只能用字母、数字、下划线和连字符。',
  invalid_image_path: '封面和头像路径不能手填，用 image 给图片文件。', invalid_post_link: 'List100 关联的文章没有发布。',
  article_zh_required: '新文章必须有中文版。', article_body: '文章正文为空。', article_fields: '文章字段类型不对。',
  article_tags: '标签要写成字符串数组；tags 里的英文名只能给本文用到的标签。', article_tag_conflict: '标签英文名和已有的冲突。',
  article_offline: '这篇文章已下线，第一版只能在控制台处理。', article_unavailable: '这篇文章当前不能用命令行编辑，请在控制台处理。',
  image_unused: 'images 里有正文没引用的图片，在正文里写 ](upload:别名)。', image_size: '图片文件超过 40 MB。',
  image_type: '图片格式不支持（支持 JPEG、PNG、WebP、AVIF、HEIC、GIF）。', image_unreadable: '图片读不出来，可能损坏或路径不对。',
  missing_image: '缺少图片文件。', missing_duration: '缺少视频时长，请向主人要播放器上显示的时长，例如 2:35。',
  youtube_no_title: 'YouTube 没有给出标题（可能是私享或已删除），请确认链接，或向主人要中文标题。',
  youtube_title_long: 'YouTube 标题超过 40 字，请向主人要一个短的中文标题。',
  youtube_no_thumbnail: '拿不到 YouTube 缩略图，请确认链接，或用 image 给一张封面图。',
  youtube_unreachable: '连不上 YouTube，稍后重试，或用 image 给封面并自己填中文标题。',
  version_required: '这一项已经存在，编辑要带 get 返回的 version。', base_conflict: '线上内容已经变了，重新 get 再改。',
  request_conflict: '这个编号已经用于另一份内容。改内容请换一个新编号；如果控制台里还留着旧草稿，要先请主人丢弃。',
  draft_conflict: '控制台里已经有这一项的草稿，命令行不会覆盖或代发。请主人在控制台发布或放弃那份草稿后再试。',
  published_original_locked: '已发布灵感的中文原文不能改，只能改英文。', no_changes: '内容和线上一样，没有需要发布的改动。',
  not_found: '找不到这一项。', item_offline: '这一项已下线，第一版只能在控制台处理。', idea_conflict: '线上的灵感内容和这次要发布的不一致。',
  install_required: '这台 Mac 还没有安装，请主人在仓库里运行 ./admin install。', run_from_checkout: '请在仓库目录里运行 ./admin install。',
  command_exists: '~/.local/bin/kosa-admin 已经是别的东西，安装停止，什么都没改。', dependencies_missing: '先在仓库里运行 npm ci。',
  build_failed: '编译本机程序失败，需要 Xcode 命令行工具。', mac_required: '只能在 macOS 上运行。',
  logout_first: '程序有更新，但现在还登录着，换掉它会让这次登录失效。先运行 kosa-admin logout，再运行 ./admin install，然后重新登录。什么都没改。',
  login_required: '需要在 Mac 上重新登录：kosa-admin login。', already_signed_in: '已经登录了。', not_owner: '这个 GitHub 账号不是网站主人。',
  login_denied: '登录没有通过。', login_cancelled: '登录被取消。',
  login_timeout: '5 分钟内没有等到浏览器回来。请确认 Supabase 的回调白名单里有 http://127.0.0.1:53682/callback。',
  session_expired: '登录已过期，需要重新登录。',
  session_other_build: '钥匙串里是旧版本程序留下的登录，新程序读不了也撤销不了，它在服务器上仍然有效。请先在控制台点「退出所有设备」让它失效，再运行 kosa-admin forget，然后重新登录。',
  keychain_locked: 'Mac 的登录钥匙串锁着，解锁后再试。', keychain_denied: '钥匙串拒绝访问。', keychain_unavailable: '打不开钥匙串。',
  project_key_rejected: '网站的 Supabase 公钥换过了，这次登录不能用了。运行 kosa-admin logout，然后重新登录。',
  revocation_pending: '退出没有完成：服务器上的登录还有效。联网后再运行一次 kosa-admin logout。',
  revocation_unconfirmed: '本机登录已删除，但没法确认服务器上也失效了。需要时在控制台点「退出所有设备」。',
  use_logout: '这个登录还能正常使用，请用 kosa-admin logout。', callback_unavailable: '本机端口 53682 被占用，登录无法进行。',
  browser_unavailable: '打不开浏览器。', session_busy: '另一个操作正占着登录状态（例如正在登录），这一步没有发出，稍后用同一编号重试。',
  busy: '另一个发布正在进行，这一项没有提交。过一两分钟用同一编号、同样内容再发布一次。',
  main_busy: 'GitHub 主分支正在变化，这一项没有提交，用同一编号再发布一次。',
  in_progress: '这一项正在发布中。', network: '网络不通或超时。', service_unavailable: 'Supabase 暂时不可用。',
  supabase_unavailable: '发布服务连不上数据库，这一项没有提交，稍后用同一编号重试。',
  github_unavailable: 'GitHub 暂时不可用，这一项没有提交，稍后用同一编号重试。', github_refused: 'GitHub 拒绝了请求，这一项没有提交。',
  rule_refused: 'GitHub 分支规则拒绝了提交。', rate_limited: '请求太频繁，过一会儿再试。', bad_response: '服务器返回的内容看不懂。',
  broker_error: '本机程序出错。', unexpected_failure: '命令行内部出错。', request_refused: '服务器拒绝了请求。',
  not_configured: '发布功能没有配置好。', not_set_up: '数据库还缺少控制台的迁移。', not_installed: 'GitHub App 没有安装。',
  app_refused: 'GitHub App 的凭据不对。', key_invalid: 'GitHub App 的私钥不对。', not_permitted: 'GitHub App 缺少权限。',
  publishing_unavailable: '现在不能发布。', unsupported_version: '线上的函数或数据库版本还不支持这种内容。',
  main_invalid: '线上的数据文件不符合规则，需要先修。', outcome_unknown: '不知道有没有提交成功。',
  record_failed: '已经提交，但记录没写上。', drafts_changed: '草稿在别处被改过。', conflict: '线上这一项在编辑之后改过了。',
  linked_goal: '有 List100 条目链接着这个页面。', linked_article: '有别的文章链接着这个页面。',
  upload_failed: '图片上传失败。', image_conflict: '同名图片已存在但内容不同。', path_not_allowed: '不允许写这个文件。',
  publish_failed: '发布失败，没有提交到网站。reason 是原因。', publish_inactive: '这次发布已被撤销或正在撤销。',
  deployment_failed: '已经提交，但网站部署失败，网站还是旧内容。job 和 step 是失败的步骤。',
  superseded: '这次提交之后内容又被改过，线上不是这次的版本。',
};
const states = {
  valid: '检查通过，还没有发布。', already_published: '这条已经发布过，内容一致。',
  draft_saved: '目前只查到草稿。可用同一编号、同样内容再运行 publish。',
  publishing: '正在提交，还没上线。', unknown: '提交结果还不确定。', outcome_unknown: '提交结果还不确定。',
  unconfirmed: '请求可能已经发出，但现在核对不了结果。不要说已发布，也不要说失败。',
  read_unconfirmed: '暂时读不到发布状态。', idea_unconfirmed: '还没在公开页面读到这条灵感。',
  waiting_for_deploy: '已提交，等待网站部署（通常 5 到 8 分钟）。', deploy_complete: '部署完成，页面缓存还没更新。',
  live_unconfirmed: '暂时读不到线上网站，还不能确认。', content_unconfirmed: '网站已部署，但页面上还没核对到这次内容。',
  live: '已上线，并在页面上核对过内容。',
};
const done = {
  login: '登录成功。', logout: '已退出，服务器上的登录已失效。', whoami: '已登录，是网站主人。',
  forgotten: '已删除本机读不了的旧登录。它在服务器上可能仍有效：请在控制台点「退出所有设备」。',
  nothing_to_forget: '本机没有读不了的旧登录。',
};

// Which console draft is in the way: when it was last changed, and the names of the fields it changes.
function inTheWay({ updated, fields }) {
  const at = Date.parse(updated);
  const when = Number.isNaN(at) ? '' : `最后改于北京时间 ${new Intl.DateTimeFormat('sv-SE', { timeZone: site.timezone, dateStyle: 'short', timeStyle: 'medium' }).format(at)}`;
  let what = '';
  if (fields === null) what = '网站上还没有这一项';
  else if (fields && fields.length) what = `和网站上不同的字段：${fields.join('、')}`;
  else if (fields) what = '内容和网站上一样，在控制台打开这一页会自动清掉';
  const about = [when, what].filter(Boolean).join('，');
  return `控制台里已经有这一项的草稿${about ? `（${about}）` : ''}，命令行不会覆盖或代发。请主人在控制台发布或放弃那份草稿后再试。`;
}

/** Adds what to tell the owner and, for anything unfinished, the command that checks on it. */
export function describe(result) {
  const { command, note, ...rest } = result;
  const text = [];
  if (rest.ok) text.push(done[rest.state] && command === 'forget' ? done[rest.state] : done[command] ?? states[rest.state]);
  else {
    if (rest.pending) text.push(states[rest.state]);
    if (rest.error === 'draft_conflict' && typeof rest.detail === 'object') text.push(inTheWay(rest.detail));
    else if (rest.error) text.push(errors[rest.error] ?? `出错：${rest.error}。`);
    if (rest.draft === 'left_in_console') text.push('控制台里留下了这次的草稿。');
  }
  // Something to know about content that is otherwise fine; an error has its own message.
  if (!rest.error) text.push(note);
  const message = text.filter(Boolean).join('');
  const target = rest.kind === 'idea' && rest.target ? ` --target ${rest.target}` : '';
  const next = rest.pending && rest.kind && rest.state !== 'draft_saved' ? `kosa-admin status ${rest.kind} ${rest.id}${target} --wait 90` : undefined;
  return { ...rest, ...(message ? { message } : {}), ...(next ? { next } : {}) };
}
