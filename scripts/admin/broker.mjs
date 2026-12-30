// The one door to the owner's session. `invoke` takes a request in the closed protocol commands.mjs speaks (an `op` and
// its fields), signs in, refreshes or signs out under the session lock, and runs console operations outside it, as the
// Mac-only program did over a pipe. Requests and answers still pass through JSON, so what reaches the backend is what
// a separate program would have read. A failure carries `stage`: 'session' while nothing has been sent, 'request' after.
import { homedir } from 'node:os';
import { locked } from './lock.mjs';
import { obtainCode } from './login.mjs';
import { Operations } from './operations.mjs';
import { stateDirectory } from './paths.mjs';
import { Failure } from './result.mjs';
import { parseSession, Project } from './session.mjs';
import { chosenStore, fileStore, rememberChoice, systemStore } from './store.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const roundTrip = value => value === undefined ? null : JSON.parse(JSON.stringify(value));
// Answers come back with their keys in order, as the Mac program wrote them (JSONSerialization's sortedKeys), so
// whatever lists fields from them lists them the same way.
const sorted = value => Array.isArray(value) ? value.map(sorted)
  : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const answer = value => sorted(roundTrip(value));

/**
 * What a device uses: its state folder, its session store and how sign-in shows its address. Tests give their own;
 * nothing here reads an address, a store or a program to run from the environment.
 */
export function device({ home = homedir(), env = process.env, platform = process.platform, directory, store, system, obtain } = {}) {
  const folder = directory ?? stateDirectory({ env, platform, home });
  const systemFor = () => system ?? systemStore({ platform, home });
  return {
    directory: folder,
    // The store this device's session is in: the system's, unless the owner chose the file at sign-in.
    current: () => store ?? (chosenStore(folder) === 'file' ? fileStore(folder) : systemFor()),
    system: systemFor,
    file: () => fileStore(folder),
    obtain: obtain ?? obtainCode,
    locked: operation => locked(folder, operation),
  };
}

async function readStored(store) {
  const text = await store.read();
  return text === null ? null : parseSession(text);
}

async function login(input, place) {
  const wantsFile = input.store === 'file';
  if (input.store !== undefined && input.store !== 'file' && input.store !== 'system') throw new Failure('invalid_request');
  const signedIn = async () => {
    try {
      return await readStored(place.current()) !== null;
    } catch (error) {
      // A system store this machine does not have holds nothing; the owner is choosing the file instead.
      if (wantsFile && error.code === 'keychain_unavailable' && chosenStore(place.directory) === 'system') return false;
      throw error;
    }
  };
  await place.locked(async () => {
    if (await signedIn()) throw new Failure('already_signed_in');
  });
  let target = place.system();
  if (wantsFile) {
    // The file is for a machine whose system store cannot be used, and only when the owner asks for it.
    let usable = true;
    try {
      await target.probe();
    } catch {
      // Missing, locked with nobody to unlock it, or refusing: the owner has said to use the file instead.
      usable = false;
    }
    if (usable) throw new Failure('file_store_refused');
    target = place.file();
  } else {
    await target.probe();
  }
  const project = await Project.discover();
  const fresh = await project.authorize(url => place.obtain(url, { browser: input.browser !== false }));
  try {
    await project.verify(fresh);
    await place.locked(async () => {
      if (await signedIn()) throw new Failure('already_signed_in');
      if (wantsFile) rememberChoice(place.directory, 'file');
      try {
        await target.write(JSON.stringify(fresh));
      } catch (error) {
        if (wantsFile) rememberChoice(place.directory, 'system');
        throw error;
      }
      if (!wantsFile) rememberChoice(place.directory, 'system');
    });
  } catch (error) {
    await project.revoke(fresh).catch(() => {});
    throw error;
  }
  return { state: 'signed_in', store: target.name };
}

/** Removes a stored session this device cannot read. One it can read is signed out instead, so the server forgets it too. */
async function forget(place) {
  return place.locked(async () => {
    const store = place.current();
    try {
      if (await readStored(store) === null) return { state: 'nothing_to_forget' };
    } catch (error) {
      if (error.code !== 'session_unreadable') throw error;
      await store.remove();
      rememberChoice(place.directory, 'system');
      return { state: 'forgotten' };
    }
    throw new Failure('use_logout');
  });
}

async function removeSession(place, store) {
  await store.remove();
  rememberChoice(place.directory, 'system');
}

/** The session, refreshed when it is about to expire, for a console operation, or the end of it for a sign-out. */
async function authenticated(input, place) {
  return place.locked(async () => {
    const store = place.current();
    const logout = input.op === 'logout';
    let session = await readStored(store);
    if (!session) {
      if (logout) return { done: { state: 'signed_out' } };
      throw new Failure('login_required');
    }
    const project = new Project(session.origin, session.key);
    if (session.logoutPending === true && !logout) throw new Failure('revocation_pending');
    if (logout && session.logoutPending !== true) {
      // Even if the network drops now, no later call may use this session for anything but finishing the sign-out.
      session = { ...session, logoutPending: true };
      await store.write(JSON.stringify(session));
    }
    try {
      if (session.expires <= Date.now() / 1000 + 180) {
        session = { ...await project.exchange('refresh_token', { refresh_token: session.refresh }), logoutPending: logout };
        await store.write(JSON.stringify(session));
      }
      if (logout) {
        await project.revoke(session);
        await removeSession(place, store);
        return { done: { state: 'signed_out' } };
      }
      await project.verify(session);
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.code === 'login_required') {
        await removeSession(place, store);
        if (logout) throw new Failure('revocation_unconfirmed', 'local_session_removed');
        throw error;
      }
      if (error.code === 'project_key_rejected' && logout) {
        // The pinned key no longer works, so this session can never be used or revoked from here.
        await removeSession(place, store);
        throw new Failure('revocation_unconfirmed', 'local_session_removed');
      }
      if (logout && !error.code.startsWith('keychain_')) throw new Failure('revocation_pending', error.code);
      throw error;
    }
    return { project, token: session.access, store: store.name };
  });
}

export async function invoke(raw, options = {}) {
  const place = options.device ?? device(options);
  // A failure at the session stage means the request itself was never sent.
  let stage = 'session';
  try {
    const request = roundTrip(raw);
    if (!isObject(request) || typeof request.op !== 'string') throw new Failure('invalid_request');
    if (request.op === 'login') return answer(await login(request, place));
    if (request.op === 'forget') return answer(await forget(place));
    const outcome = await authenticated(request, place);
    if (outcome.done) return answer(outcome.done);
    if (request.op === 'whoami') return { state: 'owner', store: outcome.store };
    stage = 'request';
    return answer(await new Operations(outcome.project, outcome.token).run(request));
  } catch (error) {
    const failure = error instanceof Failure ? error : new Failure('broker_error');
    const detail = typeof failure.detail === 'string' ? failure.detail : undefined;
    throw Object.assign(new Failure(failure.code, detail), { stage });
  }
}
