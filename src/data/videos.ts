// 没用的小玩意 · 影像: the owner's own YouTube videos, played in place from their covers. The entries live in
// videos.json and their covers in public/images/videos/ (README: 添加视频). This module checks every entry with the
// rules in src/lib/content-schema.ts, so a mistyped one stops the build, and gives the page the ones to show.
import entries from './videos.json';
import { checkVideos, type Video } from '../lib/content-schema';

export type { Video };

/** The videos on the site: every entry not marked hidden. A hidden one keeps its YouTube ID taken. */
export const videos: Video[] = checkVideos(entries).filter((video) => !video.hidden);

export const orderedVideos = [...videos].sort((a, b) => b.date.localeCompare(a.date));

/** The duration in ISO 8601, for the datetime attribute of its <time>: 2:35 is PT2M35S. */
export const isoDuration = (duration: string) => {
  const [seconds, minutes = 0, hours = 0] = duration.split(':').reverse().map(Number);
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds}S`;
};
