import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { site } from '../../src/config.ts';
import { Failure } from './result.mjs';

/** The one place the signed program and its lock live, whichever checkout or folder the command runs from. */
export const installDirectory = (home = homedir()) => join(home, 'Library/Application Support/space.kosatomoro.admin');
export const installedBinary = (home = homedir()) => join(installDirectory(home), 'bin/kosa-admin');
export const swiftSources = ['Vault.swift', 'Session.swift', 'Console.swift'];
export const targetSource = () => 'let siteOrigin = "' + site.url + '"\nlet callback = "' + callback.href + '"\n';
export const callback = new URL('http://127.0.0.1:53682/callback');

// Only install (and the tests) build. An unattended invocation never recompiles
// or changes the identity that macOS trusts for the keychain item.
export function build(directory, fixtureSource) {
  if (process.platform !== 'darwin') throw new Failure('mac_required');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(directory, 'compile-'));
  const binary = join(work, 'kosa-admin');
  const target = join(work, 'Target.swift');
  try {
    writeFileSync(target, targetSource());
    const sources = swiftSources.map(name => join(import.meta.dirname, name));
    const fixture = fixtureSource ? ['-D', 'ADMIN_FIXTURE', fixtureSource] : [];
    const options = { stdio: ['ignore', 'ignore', 'inherit'] };
    execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-Xlinker', '-no_adhoc_codesign',
      ...sources, ...fixture, target, '-o', binary], options);
    execFileSync('/usr/bin/codesign', ['-s', '-', '--options', 'runtime', '-i', 'space.kosatomoro.admin', binary], options);
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', binary], options);
    chmodSync(binary, 0o700);
    renameSync(binary, join(directory, 'kosa-admin'));
  } catch {
    throw new Failure('build_failed');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { state: 'built' };
}

async function bindCallback() {
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 });
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(new Failure('callback_unavailable')));
    server.listen(Number(callback.port), callback.hostname, resolve);
  });
  return server;
}

// Never pass a project, session, verifier, code or document as an argument.
// Only the login child gets a second line, after binding the exact redirect.
export async function invoke(request, binary = installedBinary(), env = {}) {
  if (!existsSync(binary)) throw new Failure('install_required');
  const login = request.op === 'login';
  const server = login ? await bindCallback() : null;
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'], env });
  let timeout;
  try {
    const answer = new Promise((resolve, reject) => {
      const chunks = [];
      child.stdout.on('data', chunk => chunks.push(chunk));
      child.once('error', () => reject(new Failure('install_required')));
      child.once('close', code => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (result.error) reject(Object.assign(new Failure(result.error, result.detail), { stage: result.stage }));
          else if (code !== 0 || !Object.hasOwn(result, 'value')) reject(new Failure('broker_error'));
          else resolve(result.value);
        } catch {
          reject(new Failure('broker_error'));
        }
      });
      timeout = setTimeout(() => {
        child.kill();
        reject(new Failure(login ? 'login_timeout' : 'network'));
      }, login ? 300_000 : 330_000);
    });
    child.stdin.on('error', () => {}); // Child exited before reading; close carries the result.
    child.stdin.write(JSON.stringify(request) + '\n');
    if (server) {
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'");
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        if (req.method !== 'GET' || req.headers.host !== callback.host || !req.url.startsWith('/callback?')) {
          res.writeHead(404).end();
          return;
        }
        const query = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
        const codes = query.getAll('code');
        const valid = codes.length === 1 && /^[A-Za-z0-9_-]{16,256}$/.test(codes[0]);
        if (child.stdin.writableEnded || (!valid && !query.has('error'))) {
          res.writeHead(400).end();
          return;
        }
        child.stdin.end(valid && !query.has('error') ? codes[0] + '\n' : '\n');
        res.end('请回到终端查看登录结果，可以关闭此页。');
        server.close();
      });
    } else child.stdin.end();
    return await answer;
  } finally {
    clearTimeout(timeout);
    server?.close();
    server?.closeAllConnections();
  }
}
