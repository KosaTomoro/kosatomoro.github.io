// What the console fills in for a video from its link (src/lib/console-covers.ts):
// the Chinese title from YouTube's oEmbed answer and the cover from the largest
// thumbnail. Both are plain public reads, made only for a video that lacks them.
import { youtubeId } from '../../src/lib/console-covers.ts';
import { Failure } from './result.mjs';

export { youtubeId };

async function read(url) {
  try {
    return await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Failure('youtube_unreachable');
  }
}

export async function youtubeTitle(id) {
  const page = encodeURIComponent('https://www.youtube.com/watch?v=' + id);
  const response = await read('https://www.youtube.com/oembed?url=' + page + '&format=json');
  // Private, removed or not embeddable: YouTube does not say.
  if (!response.ok) return null;
  const value = await response.json().catch(() => null);
  return typeof value?.title === 'string' && value.title.trim() ? value.title.trim() : null;
}

export async function youtubeThumbnail(id) {
  for (const name of ['maxresdefault', 'sddefault', 'hqdefault']) {
    const response = await read('https://i.ytimg.com/vi/' + id + '/' + name + '.jpg');
    if (response.ok) return Buffer.from(await response.arrayBuffer());
  }
  throw new Failure('youtube_no_thumbnail');
}
