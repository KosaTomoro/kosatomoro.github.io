// @ts-check
// One native module for both entry points. Pagefind itself is generated after Astro builds.
/** @typedef {{ url: string, meta: { title?: string, kind?: string }, excerpt: string }} Match */
/** @typedef {{ init(): Promise<void>, destroy(): Promise<void>, preload(term: string): Promise<void>, search(term: string): Promise<{ results: { data(): Promise<Match> }[] }> }} Pagefind */

/** @type {Promise<Pagefind> | undefined} */
let loading;
let retries = 0;

async function initialize() {
  // A browser remembers failed module imports by URL. Retry with a fresh module and worker.
  const url = '/pagefind/pagefind.js' + (retries ? '?retry=' + retries : '');
  /** @type {Pagefind} */
  const pagefind = await import(url);
  try {
    await pagefind.init();
    // init starts the worker. An empty preload waits for metadata and WASM without fetching results.
    await pagefind.preload('');
    return pagefind;
  } catch (error) {
    await pagefind.destroy();
    throw error;
  }
}

function loadSearch() {
  return loading ??= initialize().catch(error => {
    loading = undefined;
    retries++;
    throw error;
  });
}

// Pagefind falls back to the largest index when this language has no searchable content.
const empty = document.querySelector('#commands[data-empty]');
export function warmSearch() {
  if (!empty) void loadSearch().catch(() => {});
}

/** @param {string} query @param {number} limit */
export async function findMatches(query, limit) {
  if (empty) return { count: 0, matches: [] };
  const engine = await loadSearch();
  const { results } = await engine.search(query);
  const matches = await Promise.all(results.slice(0, limit).map(result => result.data()));
  return { count: results.length, matches };
}
