// One process at a time reads, rotates or saves the session, so two never refresh the same token at once (the server
// would take the second for a stolen token). A lock file created exclusively, holding its owner's process id: a lock
// whose process has gone, or that is far older than any holder needs, is taken away. Publishing runs outside it.
import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Failure } from './result.mjs';

const content = path => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, under another user.
    return error.code === 'EPERM';
  }
}

/** The text of a lock nobody holds any more (its process has gone, or it is older than any holder could be), else null. */
function stale(path, maxAge) {
  const text = content(path);
  if (text === null) return null;
  const owner = parse(text);
  if (!owner) {
    // Written between its creation and its content, or damaged: only an old one is taken away.
    try {
      return Date.now() - statSync(path).mtimeMs > 10_000 ? text : null;
    } catch {
      return null;
    }
  }
  return !Number.isSafeInteger(owner.pid) || !alive(owner.pid) || !(Date.now() - owner.at < maxAge) ? text : null;
}

/** Moves a stale lock aside, and puts it back if it turns out to be one somebody took meanwhile. */
function takeAway(path, judged) {
  const aside = path + '.' + randomUUID() + '.stale';
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  if (content(aside) !== judged) {
    try {
      linkSync(aside, path);
    } catch {
      // Somebody else holds it now as well; nothing better can be done.
    }
  }
  try {
    unlinkSync(aside);
  } catch {
    // Already gone.
  }
}

export async function locked(directory, operation, { wait = 45_000, maxAge = 600_000 } = {}) {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch {
    throw new Failure('lock_unavailable');
  }
  const path = join(directory, 'session.lock');
  const token = randomUUID();
  const until = performance.now() + wait;
  for (;;) {
    let fd;
    try {
      fd = openSync(path, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw new Failure('lock_unavailable');
      const judged = stale(path, maxAge);
      if (judged !== null) {
        takeAway(path, judged);
        continue;
      }
      if (performance.now() >= until) throw new Failure('session_busy');
      await pause(100);
      continue;
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }));
    } finally {
      closeSync(fd);
    }
    break;
  }
  try {
    return await operation();
  } finally {
    // Only our own: a lock taken away from us as stale now belongs to somebody else.
    if (parse(content(path))?.token === token) {
      try {
        unlinkSync(path);
      } catch {
        // Already gone.
      }
    }
  }
}
