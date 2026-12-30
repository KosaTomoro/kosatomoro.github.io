// Read by kosa-admin.mjs before anything else is loaded, so it is written for any Node that can load a module:
// no newer syntax, no imports. The command line runs on Node 22.12 or later (22, 24 and 26 are the supported lines
// when this was written); an older Node gets a clear answer instead of a syntax or missing-API error.
export var minimum = [22, 12, 0];

export function supported(version) {
  var parts = String(version).replace(/^v/, '').split('.');
  for (var i = 0; i < 3; i++) {
    var have = Number(parts[i]) || 0;
    if (have !== minimum[i]) return have > minimum[i];
  }
  return true;
}

export function refusal(version) {
  return {
    ok: false,
    error: 'node_unsupported',
    node: String(version),
    message: 'kosa-admin 需要 Node.js ' + minimum.join('.') + ' 或更新的版本（22、24 或 26 都可以，推荐 24），这台电脑现在用的是 ' +
      String(version) + '。请先安装新版 Node.js（https://nodejs.org/ 的 LTS 版；用 nvm 的话运行 nvm install 24 && nvm alias default 24），' +
      '再用新版的 npm 重新安装 kosa-admin。',
  };
}
