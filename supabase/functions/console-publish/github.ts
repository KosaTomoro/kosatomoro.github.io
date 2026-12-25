// The GitHub side of the publish function. It signs in as the console's GitHub App with a JWT signed by the App's
// private key, asks for a token limited to this repository and to the permissions the action needs (an hour at most),
// reads main and commits to it with GraphQL's createCommitOnBranch, which GitHub signs and attributes to the App, and
// asks for a failed run's jobs to be run again. A failure is a short code, never GitHub's own text. 'unavailable' means
// GitHub gave no answer it could be held to (no connection, a server error, a rate limit): after a commit request, the
// commit may have been made all the same, so the caller looks for it on main. Every other code is GitHub refusing.
export type GitHubCode =
  | 'unavailable' | 'key_invalid' | 'app_refused' | 'not_installed' | 'not_permitted' | 'rule_refused' | 'moved' | 'refused';

/** For the function's log: the step that failed and GitHub's error type (or HTTP status), never its text. */
export type GitHubStep = { step: string; type?: string };

export class GitHubError extends Error {
  code: GitHubCode;
  at?: GitHubStep;
  constructor(code: GitHubCode, at?: GitHubStep) {
    super(code);
    this.code = code;
    this.at = at;
  }
}

export type GitHubConfig = {
  api: string;
  fetch: typeof fetch;
  /** The App's ID or client ID, either of which GitHub accepts as the JWT's issuer. */
  appId: string;
  privateKey: string;
  repository: string;
  branch: string;
  now: () => number;
};
export type Permissions = Partial<Record<'contents' | 'actions', 'read' | 'write'>>;
export type MainState = {
  head: string; files: Record<string, string | null>; messages: { oid: string; message: string }[];
  /** The files in the first folder asked for, by name (with their size), when one was. */
  folder: Map<string, number> | null;
  /** The files in each folder asked for, by name (with their size): empty for a folder main does not have. */
  folders: Record<string, Map<string, number>>;
};
/** A file for a commit: text, or bytes given as base64. */
export type CommitFile = { path: string; text: string } | { path: string; base64: string };
/** A file in a folder, as git has it: its name, the id of its contents and its size. */
export type TreeFile = { name: string; oid: string; size: number };
export type Bypass = 'always' | 'pull_requests_only' | 'never' | 'unknown';
export type RunState = { headSha: string; status: string; conclusion: string | null };

const encoder = new TextEncoder();

export function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Text as the base64 GitHub's file additions take. */
export const base64Text = (text: string) => toBase64(encoder.encode(text));

function derLength(length: number) {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value % 256);
  return [0x80 | bytes.length, ...bytes];
}

/**
 * The private key as PKCS#8, which Web Crypto imports. GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY"), which is
 * wrapped here; a key pasted into a one-line field, its line breaks lost or written as \n, still reads.
 */
export function pkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const text = pem.replace(/\\n/g, '\n');
  const match = text.match(/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]*?)-----END (RSA )?PRIVATE KEY-----/);
  if (!match || (match[1] ?? '') !== (match[3] ?? '')) throw new GitHubError('key_invalid');
  let der: Uint8Array<ArrayBuffer>;
  try {
    der = Uint8Array.from(atob(match[2].replace(/\s+/g, '')), (char) => char.charCodeAt(0));
  } catch {
    throw new GitHubError('key_invalid');
  }
  if (!match[1]) return der;
  // PrivateKeyInfo: version 0, the rsaEncryption algorithm, then the PKCS#1 key as an octet string.
  const algorithm = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octets = [0x04, ...derLength(der.length)];
  const length = algorithm.length + octets.length + der.length;
  const head = [0x30, ...derLength(length)];
  const out = new Uint8Array(head.length + length);
  out.set(head, 0);
  out.set(algorithm, head.length);
  out.set(octets, head.length + algorithm.length);
  out.set(der, head.length + algorithm.length + octets.length);
  return out;
}

export function createGitHub(config: GitHubConfig) {
  const [owner, name] = config.repository.split('/');
  let signingKey: Promise<CryptoKey> | undefined;
  let installation: number | undefined;
  const tokens = new Map<string, { token: string; expires: number }>();

  async function appJwt() {
    signingKey ??= crypto.subtle.importKey('pkcs8', pkcs8(config.privateKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
      .catch(() => { signingKey = undefined; throw new GitHubError('key_invalid'); });
    const key = await signingKey;
    const now = Math.floor(config.now() / 1000);
    const issuer = /^\d+$/.test(config.appId) ? Number(config.appId) : config.appId;
    const part = (value: unknown) => toBase64Url(encoder.encode(JSON.stringify(value)));
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 9 * 60, iss: issuer })}`;
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned)));
    return `${unsigned}.${toBase64Url(signature)}`;
  }

  async function call(method: string, path: string, token: string, body?: unknown) {
    let response: Response;
    try {
      response = await config.fetch(`${config.api}${path}`, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'console-publish',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new GitHubError('unavailable');
    }
    if (response.status >= 500 || response.status === 429
      || (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
      throw new GitHubError('unavailable');
    }
    return response;
  }

  async function json<T>(response: Response): Promise<T> {
    try {
      return await response.json() as T;
    } catch {
      throw new GitHubError('unavailable');
    }
  }

  /** A token for this repository only, with only these permissions; reused until five minutes before it expires. */
  async function token(permissions: Permissions) {
    const key = JSON.stringify(permissions);
    const cached = tokens.get(key);
    if (cached && cached.expires - config.now() > 5 * 60_000) return cached.token;
    const jwt = await appJwt();
    if (installation === undefined) {
      const found = await call('GET', `/repos/${config.repository}/installation`, jwt);
      if (found.status === 401) throw new GitHubError('app_refused');
      if (found.status === 404) throw new GitHubError('not_installed');
      if (!found.ok) throw new GitHubError('refused');
      installation = (await json<{ id: number }>(found)).id;
    }
    const issued = await call('POST', `/app/installations/${installation}/access_tokens`, jwt, { repositories: [name], permissions });
    if (issued.status === 401) throw new GitHubError('app_refused');
    if (issued.status === 404) {
      installation = undefined;
      throw new GitHubError('not_installed');
    }
    // 422: the App was not granted a permission asked for (Actions, for a rerun).
    if (issued.status === 422 || issued.status === 403) throw new GitHubError('not_permitted');
    if (!issued.ok) throw new GitHubError('refused');
    const { token: value, expires_at: expires } = await json<{ token: string; expires_at: string }>(issued);
    tokens.set(key, { token: value, expires: Date.parse(expires) || config.now() + 50 * 60_000 });
    return value;
  }

  type GraphQLError = { type?: string; message?: string; path?: (string | number)[] };
  /**
   * The query's data. Any error stops it, but one: a field named in `mayBeMissing` (its path, dotted) that GitHub
   * reports as NOT_FOUND. GitHub answers a path a commit does not have that way, with null in the data.
   */
  async function graphql<T>(accessToken: string, query: string, variables: Record<string, unknown>, mayBeMissing: readonly string[] = []): Promise<T> {
    const step = query.match(/(?:query|mutation) (\w+)/)?.[1] ?? 'GraphQL';
    const failed = (code: GitHubCode, type?: string) => new GitHubError(code, { step, type });
    let response: Response;
    let answer: { data?: T; errors?: GraphQLError[] };
    try {
      response = await call('POST', '/graphql', accessToken, { query, variables });
      if (response.status === 401) throw new GitHubError('app_refused');
      if (response.status === 403) throw new GitHubError('not_permitted');
      if (!response.ok) throw new GitHubError('refused');
      answer = await json(response);
    } catch (error) {
      throw error instanceof GitHubError ? failed(error.code) : error;
    }
    const { data } = answer;
    const errors = (answer.errors ?? []).filter((error) => !(error.type === 'NOT_FOUND' && mayBeMissing.includes(error.path?.join('.') ?? '')));
    if (errors.length) {
      const text = errors.map((error) => `${error.type ?? ''} ${error.message ?? ''}`).join('\n');
      const type = /^[A-Z_]{1,40}$/.test(errors[0].type ?? '') ? errors[0].type : 'untyped';
      if (/expected branch to point to|STALE_DATA/i.test(text)) throw failed('moved', type);
      if (/rule violation|repository rule|protected branch|pull request|GH013/i.test(text)) throw failed('rule_refused', type);
      if (/FORBIDDEN|not accessible by integration|permission/i.test(text)) throw failed('not_permitted', type);
      throw failed('refused', type);
    }
    if (!data) throw failed('refused', 'no_data');
    return data;
  }

  /**
   * main's head, these files as they are there (null when missing), its latest commit messages, and the files in each
   * folder asked for, by name.
   */
  async function readMain(accessToken: string, paths: string[], folders: string | readonly string[] = []): Promise<MainState> {
    const listed = typeof folders === 'string' ? [folders] : [...folders];
    const fields = paths.map((_, index) => `f${index}: file(path: $f${index}) { object { ... on Blob { text isTruncated } } }`).join('\n');
    const listings = listed.map((_, index) => `d${index}: file(path: $d${index}) { object { ... on Tree { entries { name type object { ... on Blob { byteSize } } } } } }`).join('\n');
    const query = `query ConsoleRead($owner: String!, $name: String!, $ref: String!${paths.map((_, index) => `, $f${index}: String!`).join('')}${listed.map((_, index) => `, $d${index}: String!`).join('')}) {
      repository(owner: $owner, name: $name) {
        ref(qualifiedName: $ref) {
          target {
            ... on Commit {
              oid
              history(first: 30) { nodes { oid message } }
              ${fields}
              ${listings}
            }
          }
        }
      }
    }`;
    type File = { object: { text: string | null; isTruncated: boolean } | null } | null;
    type Folder = { object: { entries?: { name: string; type: string; object: { byteSize?: number } | null }[] } | null } | null;
    type Data = { repository: { ref: { target: Record<string, unknown> & { oid: string; history: { nodes: { oid: string; message: string }[] } } } | null } | null };
    const data = await graphql<Data>(accessToken, query, {
      owner, name, ref: `refs/heads/${config.branch}`, ...Object.fromEntries(paths.map((path, index) => [`f${index}`, path])),
      ...Object.fromEntries(listed.map((folder, index) => [`d${index}`, folder])),
    }, [...paths.map((_, index) => `repository.ref.target.f${index}`), ...listed.map((_, index) => `repository.ref.target.d${index}`)]);
    const target = data.repository?.ref?.target;
    if (!target?.oid) throw new GitHubError('refused', { step: 'ConsoleRead', type: 'no_branch' });
    const files: Record<string, string | null> = {};
    paths.forEach((path, index) => {
      const file = target[`f${index}`] as File;
      files[path] = file?.object && !file.object.isTruncated ? file.object.text : null;
    });
    const entries: Record<string, Map<string, number>> = {};
    listed.forEach((folder, index) => {
      const found = new Map<string, number>();
      for (const entry of (target[`d${index}`] as Folder)?.object?.entries ?? []) {
        if (entry.type === 'blob') found.set(entry.name, entry.object?.byteSize ?? 0);
      }
      entries[folder] = found;
    });
    return { head: target.oid, files, messages: target.history?.nodes ?? [], folder: listed.length ? entries[listed[0]] : null, folders: entries };
  }

  /** Files as they are in a given commit (null when missing). */
  async function readFiles(accessToken: string, commit: string, paths: string[]): Promise<Record<string, string | null>> {
    if (!paths.length) return {};
    const fields = paths.map((_, index) => `f${index}: object(expression: $f${index}) { ... on Blob { text isTruncated } }`).join('\n');
    const query = `query ConsoleFiles($owner: String!, $name: String!${paths.map((_, index) => `, $f${index}: String!`).join('')}) {
      repository(owner: $owner, name: $name) { ${fields} }
    }`;
    type Data = { repository: Record<string, { text: string | null; isTruncated: boolean } | null> | null };
    const data = await graphql<Data>(accessToken, query, {
      owner, name, ...Object.fromEntries(paths.map((path, index) => [`f${index}`, `${commit}:${path}`])),
    });
    return Object.fromEntries(paths.map((path, index) => {
      const blob = data.repository?.[`f${index}`];
      return [path, blob && !blob.isTruncated ? blob.text : null];
    }));
  }

  /**
   * One commit on main, only if main is still at expectedHead; its new oid. It adds or changes files, and removes the
   * ones in `deletions` (an article and its image folder, as a whole).
   */
  async function commit(accessToken: string, change: { expectedHead: string; headline: string; body: string; files: CommitFile[]; deletions?: string[] }) {
    const query = `mutation ConsoleCommit($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { oid } }
    }`;
    type Data = { createCommitOnBranch: { commit: { oid: string } | null } | null };
    const data = await graphql<Data>(accessToken, query, {
      input: {
        branch: { repositoryNameWithOwner: config.repository, branchName: config.branch },
        message: { headline: change.headline, body: change.body },
        expectedHeadOid: change.expectedHead,
        fileChanges: {
          additions: change.files.map((file) => ({ path: file.path, contents: 'text' in file ? base64Text(file.text) : file.base64 })),
          ...(change.deletions?.length ? { deletions: change.deletions.map((path) => ({ path })) } : {}),
        },
      },
    });
    const oid = data.createCommitOnBranch?.commit?.oid;
    // An answer without the commit's oid says nothing about whether it was made.
    if (!oid || !/^[0-9a-f]{40}$/.test(oid)) throw new GitHubError('unavailable');
    return oid;
  }

  /** The files directly in each folder at a commit (empty for a folder it does not have), with their ids and sizes. */
  async function folders(accessToken: string, commitOid: string, paths: string[]): Promise<Record<string, TreeFile[]>> {
    if (!paths.length) return {};
    const fields = paths.map((_, index) => `d${index}: object(expression: $d${index}) { ... on Tree { entries { name type oid object { ... on Blob { byteSize } } } } }`).join('\n');
    const query = `query ConsoleFolders($owner: String!, $name: String!${paths.map((_, index) => `, $d${index}: String!`).join('')}) {
      repository(owner: $owner, name: $name) { ${fields} }
    }`;
    type Data = { repository: Record<string, { entries?: { name: string; type: string; oid: string; object: { byteSize?: number } | null }[] } | null> | null };
    const data = await graphql<Data>(accessToken, query, {
      owner, name, ...Object.fromEntries(paths.map((path, index) => [`d${index}`, `${commitOid}:${path}`])),
    });
    if (!data.repository) throw new GitHubError('refused');
    return Object.fromEntries(paths.map((path, index) => [path, (data.repository![`d${index}`]?.entries ?? [])
      .filter((entry) => entry.type === 'blob').map((entry) => ({ name: entry.name, oid: entry.oid, size: entry.object?.byteSize ?? 0 }))]));
  }

  /** The files one level below each folder directly in `path` at a commit, by folder name (article images by article). */
  async function subfolders(accessToken: string, commitOid: string, path: string): Promise<Record<string, string[]>> {
    const query = `query ConsoleSubfolders($owner: String!, $name: String!, $path: String!) {
      repository(owner: $owner, name: $name) { object(expression: $path) { ... on Tree { entries { name type object { ... on Tree { entries { name type } } } } } } }
    }`;
    type Data = { repository: { object: { entries?: { name: string; type: string; object: { entries?: { name: string; type: string }[] } | null }[] } | null } | null };
    const data = await graphql<Data>(accessToken, query, { owner, name, path: `${commitOid}:${path}` });
    if (!data.repository) throw new GitHubError('refused');
    return Object.fromEntries((data.repository.object?.entries ?? []).filter((entry) => entry.type === 'tree')
      .map((entry) => [entry.name, (entry.object?.entries ?? []).filter((file) => file.type === 'blob').map((file) => file.name).sort()]));
  }

  /** A file's bytes by the id of its contents, whatever its size (the REST blobs API answers base64). */
  async function blob(accessToken: string, oid: string): Promise<Uint8Array> {
    const response = await call('GET', `/repos/${config.repository}/git/blobs/${oid}`, accessToken);
    const at = { step: 'Blob', type: `HTTP_${response.status}` };
    if (response.status === 403) throw new GitHubError('not_permitted', at);
    if (!response.ok) throw new GitHubError('refused', at);
    const value = await json<{ content?: string; encoding?: string }>(response);
    if (value.encoding !== 'base64' || typeof value.content !== 'string') throw new GitHubError('refused');
    try {
      return Uint8Array.from(atob(value.content.replace(/\s+/g, '')), (char) => char.charCodeAt(0));
    } catch {
      throw new GitHubError('unavailable');
    }
  }

  /**
   * Text files by the ids of their contents, a few dozen at a time; one GraphQL would cut short is read whole from the
   * REST blobs API. Ids are content, so what was read once is kept for the life of the function.
   */
  async function texts(accessToken: string, oids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const wanted = [...new Set(oids)].filter((oid) => {
      const cached = textCache.get(oid);
      if (cached !== undefined) out.set(oid, cached);
      return cached === undefined;
    });
    for (let start = 0; start < wanted.length; start += 40) {
      const batch = wanted.slice(start, start + 40);
      const fields = batch.map((oid, index) => `b${index}: object(oid: "${oid}") { ... on Blob { text isTruncated isBinary } }`).join('\n');
      if (batch.some((oid) => !/^[0-9a-f]{40}$/.test(oid))) throw new GitHubError('refused');
      type Data = { repository: Record<string, { text: string | null; isTruncated: boolean; isBinary: boolean | null } | null> | null };
      const data = await graphql<Data>(accessToken, `query ConsoleTexts($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`, { owner, name });
      for (const [index, oid] of batch.entries()) {
        const blobData = data.repository?.[`b${index}`];
        let text = blobData && !blobData.isTruncated && typeof blobData.text === 'string' ? blobData.text : null;
        if (text === null && blobData && !blobData.isBinary) text = new TextDecoder().decode(await blob(accessToken, oid));
        if (text === null) continue;
        if (textCache.size > 2000) textCache.clear();
        textCache.set(oid, text);
        out.set(oid, text);
      }
    }
    return out;
  }
  const textCache = new Map<string, string>();

  /** main's commits, newest first, a hundred at a time from the given cursor; next is null after the last page. */
  async function history(accessToken: string, after: string | null) {
    const query = `query ConsoleHistory($owner: String!, $name: String!, $ref: String!, $after: String) {
      repository(owner: $owner, name: $name) {
        ref(qualifiedName: $ref) {
          target { ... on Commit { history(first: 100, after: $after) { nodes { oid message } pageInfo { hasNextPage endCursor } } } }
        }
      }
    }`;
    type Data = { repository: { ref: { target: { history?: { nodes: { oid: string; message: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } } | null } | null };
    const data = await graphql<Data>(accessToken, query, { owner, name, ref: `refs/heads/${config.branch}`, after });
    const page = data.repository?.ref?.target.history;
    if (!page) throw new GitHubError('refused');
    return { nodes: page.nodes, next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null };
  }

  /**
   * Whether the App may commit to main past its rulesets: for every ruleset on main that asks for a pull request,
   * what GitHub reports for the caller (current_user_can_bypass). Unknown when GitHub does not say.
   */
  async function bypass(accessToken: string): Promise<Bypass> {
    try {
      const rules = await call('GET', `/repos/${config.repository}/rules/branches/${config.branch}?per_page=100`, accessToken);
      if (!rules.ok) return 'unknown';
      const list = await json<{ type: string; ruleset_id?: number }[]>(rules);
      const ids = [...new Set(list.filter((rule) => rule.type === 'pull_request' || rule.type === 'update').map((rule) => rule.ruleset_id))];
      if (!ids.length) return 'always';
      const answers = await Promise.all(ids.map(async (id) => {
        if (typeof id !== 'number') return 'unknown';
        const ruleset = await call('GET', `/repos/${config.repository}/rulesets/${id}`, accessToken);
        if (!ruleset.ok) return 'unknown';
        const value = (await json<{ current_user_can_bypass?: string }>(ruleset)).current_user_can_bypass;
        return value === 'always' || value === 'pull_requests_only' || value === 'never' ? value : 'unknown';
      }));
      const order: Bypass[] = ['never', 'pull_requests_only', 'unknown', 'always'];
      return answers.reduce<Bypass>((worst, answer) => (order.indexOf(answer) < order.indexOf(worst) ? answer : worst), 'always');
    } catch {
      return 'unknown';
    }
  }

  async function run(accessToken: string, id: number): Promise<RunState> {
    const response = await call('GET', `/repos/${config.repository}/actions/runs/${id}`, accessToken);
    if (response.status === 403) throw new GitHubError('not_permitted');
    if (response.status === 404) throw new GitHubError('refused');
    if (!response.ok) throw new GitHubError('refused');
    const value = await json<{ head_sha: string; status: string; conclusion: string | null }>(response);
    return { headSha: value.head_sha, status: value.status, conclusion: value.conclusion };
  }

  async function rerunFailedJobs(accessToken: string, id: number) {
    const response = await call('POST', `/repos/${config.repository}/actions/runs/${id}/rerun-failed-jobs`, accessToken);
    if (response.status === 403) throw new GitHubError('not_permitted');
    if (!response.ok) throw new GitHubError('refused');
  }

  return { token, readMain, readFiles, commit, folders, subfolders, blob, texts, history, bypass, run, rerunFailedJobs };
}
export type GitHub = ReturnType<typeof createGitHub>;
