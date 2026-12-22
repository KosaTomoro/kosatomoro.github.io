// 没用的小玩意 · 影像：自己拍的视频，放在 YouTube 上，点封面就在页面里播放。
//
// 添加一支视频：
// 1. 把封面放进 public/images/videos/，文件名用视频 ID，例如 4K1mHQfDgiA.webp。
//    封面是 16:9 的图片（建议 1280×720），WebP 或 JPEG，不超过 500 KB。
// 2. 在下面加一项：YouTube 视频 ID（链接里 v= 后面的 11 个字符）、发布日期、
//    YouTube 播放器里显示的时长，以及两种语言的标签和标题。
// 页面按日期从新到旧排列。

import { isCalendarDate } from '../lib/dates';

export type Video = {
  /** The 11-character YouTube ID: the part after v= in the video's link. */
  youtube: string;
  date: string;
  /** As YouTube's player shows it: m:ss, or h:mm:ss. */
  duration: string;
  /** Root-relative, under public/images/. */
  cover: string;
  zh: { tag: string; title: string };
  en: { tag: string; title: string };
};

export const videos: Video[] = [
  {
    youtube: '4K1mHQfDgiA',
    date: '2026-05-27',
    duration: '2:35',
    cover: '/images/videos/4K1mHQfDgiA.webp',
    zh: { tag: '旅行', title: '川西四姑娘山一日游' },
    en: { tag: 'Travel', title: 'A Day at Mount Siguniang' },
  },
  {
    youtube: 'kOX6pTQpDVw',
    date: '2026-02-06',
    duration: '3:16',
    cover: '/images/videos/kOX6pTQpDVw.webp',
    zh: { tag: '旅行', title: '香港vlog' },
    en: { tag: 'Travel', title: 'Hong Kong Vlog' },
  },
];

// A mistyped entry stops the build with a message, rather than embedding a player that cannot load.
// The build also fails when a cover is missing or over 500 KB (scripts/size-images.mjs).
for (const video of videos) {
  const problem = !/^[\w-]{11}$/.test(video.youtube) ? 'needs the 11-character YouTube ID from its link'
    : !isCalendarDate(video.date) ? `needs a real YYYY-MM-DD date, got "${video.date}"`
    : !/^(?:\d+:[0-5]\d|[0-5]?\d):[0-5]\d$/.test(video.duration) ? `needs its duration written m:ss, got "${video.duration}"`
    : !/^\/images\/[^?#]+\.(?:webp|jpe?g|png|avif)$/.test(video.cover) ? `needs a cover image under /images/, got "${video.cover}"`
    : videos.filter((other) => other.youtube === video.youtube).length > 1 ? 'is listed twice'
    : '';
  if (problem) throw new Error(`The video "${video.youtube}" ${problem}.`);
}

export const orderedVideos = [...videos].sort((a, b) => b.date.localeCompare(a.date));

/** The duration in ISO 8601, for the datetime attribute of its <time>: 2:35 is PT2M35S. */
export const isoDuration = (duration: string) => {
  const [seconds, minutes = 0, hours = 0] = duration.split(':').reverse().map(Number);
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds}S`;
};
