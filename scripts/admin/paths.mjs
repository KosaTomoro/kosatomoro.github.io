// Where this device keeps its own state: the session lock and, only when the owner chose it at sign-in on a machine
// without a credential store, the session file. The session itself lives in the system credential store (store.mjs).
// Everything follows the home folder Node reports (HOME, or USERPROFILE on Windows), so a test can move all of it.
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** The name the session goes by in the credential store. Distinct from the Mac-only program's item (console-owner-v1). */
export const service = 'space.kosatomoro.kosa-admin';
export const account = 'owner-session';
export const skillName = 'kosatomoro-website';

const absolute = value => typeof value === 'string' && value !== '' && isAbsolute(value) ? value : null;

export function stateDirectory({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'kosa-admin');
  if (platform === 'win32') return join(absolute(env.LOCALAPPDATA) ?? join(home, 'AppData', 'Local'), 'kosa-admin');
  return join(absolute(env.XDG_STATE_HOME) ?? join(home, '.local', 'state'), 'kosa-admin');
}
