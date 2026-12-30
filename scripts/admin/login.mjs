// How the owner's browser hands the one-use sign-in code back. Supabase sends the browser to the loopback address on
// its allow list (session.mjs `callback`), where this process listens. Without a browser on this machine the owner
// opens the printed link on any other device; that browser then shows an address it cannot open, which the owner
// pastes here (or an SSH tunnel for port 53682 brings it here by itself). The code is useless without the verifier,
// which never leaves this process. Guidance goes to stderr; stdout keeps its one JSON line.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { callback, codePattern } from './session.mjs';
import { Failure } from './result.mjs';

/** The program that opens an address in the default browser, without a shell. */
export function opener(url, { platform = process.platform, env = process.env } = {}) {
  if (env.BROWSER) return [env.BROWSER, [url]];
  if (platform === 'darwin') return ['/usr/bin/open', [url]];
  if (platform === 'win32') return [join(env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]];
  return ['xdg-open', [url]];
}

export function openBrowser(url) {
  const [command, args] = opener(url);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: 'ignore', detached: process.platform !== 'win32' });
    } catch {
      reject(new Failure('browser_unavailable'));
      return;
    }
    child.once('error', () => reject(new Failure('browser_unavailable')));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** The code in what the owner pasted: the whole address the browser was sent to, or just the code. */
export function pastedCode(text) {
  const value = text.trim();
  if (codePattern.test(value)) return { code: value };
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== callback.origin || url.pathname !== callback.pathname) return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (url.searchParams.has('error') || fragment.has('error')) return { cancelled: true };
  const codes = url.searchParams.getAll('code');
  return codes.length === 1 && codePattern.test(codes[0]) ? { code: codes[0] } : null;
}

async function listen() {
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 });
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(callback.port), callback.hostname, resolve);
  });
  return server;
}

const text = {
  browser: url => '正在打开浏览器，用 GitHub 登录 kosatomoro.space 的控制台。\n如果浏览器没有打开，在这台电脑的浏览器里打开下面的链接：\n\n' + url + '\n\n',
  remote: (url, listening) => '在任何一台设备的浏览器里打开下面的链接，用 GitHub 登录 kosatomoro.space 的控制台：\n\n' + url + '\n\n'
    + '登录后，浏览器会转到一个以 http://127.0.0.1:53682/callback?code= 开头、在别的设备上打不开的地址。'
    + '把地址栏里的完整地址复制下来，粘贴到这里，按回车。\n'
    + (listening ? '（如果用 ssh -L 53682:127.0.0.1:53682 把这个端口转发到了有浏览器的电脑，登录完成后这里会自动继续，不用粘贴。）\n' : '')
    + '地址：',
  again: '这不是登录后的地址，请复制浏览器地址栏里以 http://127.0.0.1:53682/callback 开头的完整地址，再粘贴一次：',
  done: '\n',
};

/**
 * Shows the sign-in address and resolves with the code. `browser`: open this machine's browser and wait for it to come
 * back; otherwise print the link for another device and also accept the pasted address on `input`.
 */
export async function obtainCode(url, { browser = true, input = process.stdin, output = process.stderr, open = openBrowser, timeout } = {}) {
  let server = null;
  try {
    server = await listen();
  } catch {
    // Somebody else has the port: the browser could not come back here. Pasting still works.
    if (browser) throw new Failure('callback_unavailable');
  }
  let lines = null;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Failure('login_timeout')), timeout ?? (browser ? 300_000 : 600_000));
      server?.on('request', (request, response) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Content-Security-Policy', "default-src 'none'");
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        if (request.method !== 'GET' || request.headers.host !== callback.host || !request.url.startsWith(callback.pathname + '?')) {
          response.writeHead(404).end();
          return;
        }
        const query = new URLSearchParams(request.url.slice(request.url.indexOf('?') + 1));
        const codes = query.getAll('code');
        const valid = codes.length === 1 && codePattern.test(codes[0]) && !query.has('error');
        if (!valid && !query.has('error')) {
          response.writeHead(400).end();
          return;
        }
        response.end('请回到终端查看登录结果，可以关闭此页。');
        if (valid) resolve(codes[0]);
        else reject(new Failure('login_cancelled'));
      });
      if (browser) {
        output.write(text.browser(url));
        open(url).catch(() => {
          // The address is on the screen; the owner can open it by hand.
        });
        return;
      }
      output.write(text.remote(url, !!server));
      lines = createInterface({ input, terminal: false });
      lines.on('line', line => {
        if (!line.trim()) return;
        const pasted = pastedCode(line);
        if (pasted?.code) resolve(pasted.code);
        else if (pasted?.cancelled) reject(new Failure('login_cancelled'));
        else output.write(text.again);
      });
      // Nothing more will be pasted: only the tunnelled callback can still finish.
      lines.on('close', () => {
        if (!server) reject(new Failure('login_cancelled'));
      });
    });
  } finally {
    clearTimeout(timer);
    output.write(text.done);
    lines?.close();
    if (!browser && input === process.stdin) input.pause?.();
    if (server) {
      server.close();
      server.closeAllConnections();
    }
  }
}
