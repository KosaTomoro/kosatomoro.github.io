import rss from '@astrojs/rss';
import { site } from '../config';
import { profile } from '../data/profile';
import { contentEntry, getPosts, postUrl, rssDate } from './posts';
import { copy, htmlLanguage, localPath, tagName, type Locale } from '../i18n';

// Root-relative links and images only work on the site itself, and an in-page link (#footnote) only within
// the post; feed readers need full addresses for both.
const absolute = (html: string, page: string) => html
  .replace(/(\s(?:href|src))=(["'])\/(?!\/)/g, `$1=$2${site.url}/`)
  .replace(/(\shref)=(["'])#/g, `$1=$2${page}#`);

export async function makeFeed(locale: Locale) {
  const posts = await getPosts(locale);
  const t = copy(locale);
  const self = new URL(localPath('/rss.xml', locale), site.url).href;
  const feed = await rss({
    // Each feed points readers at its own home; the site root opens in English.
    title: `${site.name} · ${t.blog}`, description: profile.description[locale], site: new URL(localPath('/', locale), site.url).href,
    xmlns: { atom: 'http://www.w3.org/2005/Atom' },
    items: posts.map((post) => {
      const html = contentEntry(post).rendered?.html;
      return {
        title: post.data.title, description: post.data.description,
        pubDate: rssDate(post.data.date), link: postUrl(post),
        categories: post.data.tags.map((tag) => tagName(tag, locale)),
        // The feed carries the whole post, so subscribers can read it where they are.
        content: html ? absolute(html, new URL(postUrl(post), site.url).href) : undefined,
      };
    }),
    customData: `<language>${htmlLanguage(locale)}</language><atom:link href="${self}" rel="self" type="application/rss+xml"/>`,
    // A browser shows the feed as a subscription page (public/rss.xsl). Feed readers ignore the instruction.
    stylesheet: '/rss.xsl',
  });
  // Chrome removed XSLT in 2026 and answers a feed that only names an XSLT stylesheet with an error page, so the feed names
  // a CSS one as well: a browser with XSLT uses the first, one without it the second.
  const xml = (await feed.text()).replace(/(<\?xml-stylesheet href="\/rss\.xsl"[^>]*\?>)/, `$1<?xml-stylesheet href="${localPath('/rss.css', locale)}" type="text/css"?>`);
  return new Response(xml, { headers: feed.headers });
}
