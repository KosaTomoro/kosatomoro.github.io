// Where this device's session is kept: the system credential store, and nothing else unless the owner says so.
//   macOS    the default keychain (the login keychain unless the user chose another), through Apple's own
//            /usr/bin/security, so a new Node never needs a new approval
//   Windows  Credential Manager, through @napi-rs/keyring's prebuilt binary
//   Linux    the Secret Service (GNOME Keyring, KWallet, KeePassXC), the same way, never the kernel keyring
// A machine without one is refused at sign-in. Only `kosa-admin login --store file`, given by the owner on a machine
// whose system store cannot be used, keeps the session in a file only their account can read, and every later answer
// from `whoami` says so. The stores deal in the session's JSON text; no store ever prints or returns it elsewhere.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { account, service } from './paths.mjs';
import { Failure } from './result.mjs';

export const storeNames = { darwin: 'macos-keychain', win32: 'windows-credential-manager', linux: 'secret-service' };

function unreadable() {
  return new Failure('session_unreadable');
}

const pack = text => deflateRawSync(Buffer.from(text, 'utf8'));
function unpack(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(inflateRawSync(bytes));
  } catch {
    throw unreadable();
  }
}

/** Runs /usr/bin/security. Its output never leaves this module: stderr can repeat a command line. */
export function runSecurity(args, { input, timeout = 90_000, env = process.env } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn('/usr/bin/security', args, { env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch {
      resolve({ status: null, stdout: '', stderr: '', missing: true });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    // A locked keychain waits for the owner to unlock it in a dialog: a little patience, then an answer.
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', () => {
      clearTimeout(timer);
      resolve({ status: null, stdout: '', stderr: '', missing: true });
    });
    child.once('close', status => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

// `security -i` reads commands of up to about 8 KB a line and runs whatever follows as further commands, so a line
// is kept far below that: a session is about 2 KB, deflated and in base64 well under one.
const longestLine = 6000;

export function macKeychain({ home = homedir(), run: runner = runSecurity } = {}) {
  // `security` answers for the home folder it runs under, whose preferences name the default keychain: always this one's.
  const run = (args, options = {}) => runner(args, { ...options, env: { ...process.env, HOME: home } });
  let keychain;
  // The user's default keychain, which is the login keychain unless they chose another, as `security` reports it for
  // this home folder; the login keychain's own file if it reports none.
  const usable = async () => {
    if (keychain) return;
    const reported = await run(['default-keychain']);
    const listed = reported.status === 0 ? reported.stdout.trim().replace(/^"(.*)"$/, '$1') : '';
    const login = join(home, 'Library', 'Keychains', 'login.keychain-db');
    const path = listed || login;
    // Named in every command, so the search list is never consulted and nothing else is read or written. A name that
    // would need escaping on the command line below is refused rather than escaped.
    if (/["\\\r\n]/.test(path) || !existsSync(path)) throw new Failure('keychain_unavailable');
    keychain = path;
  };
  const failure = result => {
    if (result.missing) return new Failure('keychain_unavailable');
    if (result.timedOut || /User interaction is not allowed|could not be unlocked|passphrase you entered/i.test(result.stderr)) {
      return new Failure('keychain_locked');
    }
    return new Failure('keychain_denied', 'status_' + result.status);
  };
  async function read() {
    await usable();
    const result = await run(['find-generic-password', '-a', account, '-s', service, '-w', keychain]);
    if (result.status === 44) return null;
    if (result.status !== 0) throw failure(result);
    const text = result.stdout.replace(/\r?\n$/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw unreadable();
    return unpack(Buffer.from(text, 'base64'));
  }
  return {
    name: storeNames.darwin,
    read,
    async probe() {
      await usable();
    },
    async write(text) {
      await usable();
      const encoded = pack(text).toString('base64');
      // The secret goes in on standard input, never as an argument other processes could list.
      const line = 'add-generic-password -U -a ' + account + ' -s ' + service + ' -l "Kosa Tomoro admin" -j "kosa-admin sign-in for kosatomoro.space" -w '
        + encoded + ' "' + keychain + '"\n';
      if (Buffer.byteLength(line) > longestLine) throw new Failure('keychain_denied', 'too_long');
      const result = await run(['-i'], { input: line });
      if (result.status !== 0) throw failure(result);
      // `security -i` can answer 0 for a line it did not take as meant: only what reads back counts.
      if (await read() !== text) throw new Failure('keychain_denied', 'unverified');
    },
    async remove() {
      await usable();
      const result = await run(['delete-generic-password', '-a', account, '-s', service, keychain]);
      if (result.status !== 0 && result.status !== 44) throw failure(result);
    },
  };
}

function keyringFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'NoStorageAccess' || code === 'Cancelled') return new Failure('keychain_locked');
  if (['PlatformFailure', 'NoDefaultStore', 'NotSupportedByStore'].includes(code)) return new Failure('keychain_unavailable');
  if (code === 'BadEncoding' || code === 'BadDataFormat') return unreadable();
  return new Failure('keychain_denied', /^[A-Za-z]{1,40}$/.test(code) ? code : undefined);
}

/** Windows Credential Manager or the Secret Service. Credential Manager holds at most 2,560 bytes, hence the deflate. */
export function keyringStore({ platform = process.platform, load = () => import('@napi-rs/keyring'), timeout = 60_000 } = {}) {
  let entry;
  async function open() {
    if (entry) return entry;
    let module;
    try {
      module = await load();
    } catch {
      throw new Failure('keychain_unavailable', 'module');
    }
    try {
      // Pinned to the Secret Service: the library would otherwise fall back, silently, to the kernel keyring,
      // which forgets everything at the next restart.
      entry = new module.AsyncEntry(service, account, platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined);
    } catch (error) {
      throw keyringFailure(error);
    }
    return entry;
  }
  // A keyring waiting to be unlocked, with nobody there to unlock it, would wait for ever, and the library's signal
  // cancels only a call that has not started yet. So a call still unanswered after `timeout` is given up here,
  // whatever it is doing; the command ends once it has written its answer (cli.mjs), so nothing is left waiting.
  const attempt = async action => {
    const store = await open();
    const stop = new AbortController();
    let timer;
    const expired = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        stop.abort();
        reject(new Failure('keychain_locked', 'timeout'));
      }, timeout);
    });
    try {
      return await Promise.race([action(store, stop.signal), expired]);
    } catch (error) {
      throw error instanceof Failure ? error : keyringFailure(error);
    } finally {
      clearTimeout(timer);
    }
  };
  async function read() {
    const secret = await attempt((store, signal) => store.getSecret(signal));
    return secret === null || secret === undefined ? null : unpack(Buffer.from(secret));
  }
  return {
    name: storeNames[platform] ?? storeNames.linux,
    read,
    async probe() {
      await attempt((store, signal) => store.getSecret(signal));
    },
    async write(text) {
      const bytes = pack(text);
      if (bytes.length > 2560) throw new Failure('keychain_denied', 'too_long');
      await attempt((store, signal) => store.setSecret(bytes, signal));
      if (await read() !== text) throw new Failure('keychain_denied', 'unverified');
    },
    async remove() {
      await attempt((store, signal) => store.deleteCredential(signal));
    },
  };
}

/**
 * The owner's explicit choice on a machine without a usable credential store: a file in this device's state folder,
 * readable by their account only. Refused on Unix when the folder or file can be read by anyone else.
 */
export function fileStore(directory) {
  const path = join(directory, 'session.json');
  const checked = () => {
    if (process.platform === 'win32') return;
    for (const target of [directory, path]) {
      const info = statSync(target, { throwIfNoEntry: false });
      if (info && ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid()))) {
        throw new Failure('file_store_insecure');
      }
    }
  };
  return {
    name: 'file',
    path,
    async read() {
      checked();
      if (!existsSync(path)) return null;
      try {
        return readFileSync(path, 'utf8');
      } catch {
        throw unreadable();
      }
    },
    async probe() {},
    async write(text) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      checked();
      const next = path + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(next, text, { mode: 0o600, flag: 'wx' });
        renameSync(next, path);
      } catch {
        rmSync(next, { force: true });
        throw new Failure('file_store_failed');
      }
    },
    async remove() {
      rmSync(path, { force: true });
    },
  };
}

// The owner's choice of the file is remembered next to it, for as long as that session lasts, and nowhere else.
const choicePath = directory => join(directory, 'store.json');

export function chosenStore(directory) {
  try {
    return JSON.parse(readFileSync(choicePath(directory), 'utf8')).store === 'file' ? 'file' : 'system';
  } catch {
    return 'system';
  }
}

export function rememberChoice(directory, choice) {
  if (choice === 'file') {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(choicePath(directory), JSON.stringify({ store: 'file' }) + '\n', { mode: 0o600 });
  } else {
    rmSync(choicePath(directory), { force: true });
  }
}

export function systemStore({ platform = process.platform, home = homedir(), run, load, timeout } = {}) {
  return platform === 'darwin' ? macKeychain({ home, run }) : keyringStore({ platform, load, timeout });
}
