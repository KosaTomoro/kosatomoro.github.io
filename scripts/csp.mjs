// Completes a page's Content-Security-Policy with the hashes of its inline scripts and styles.
//
// A page with a policy (only the owner's console, src/components/ConsolePage.astro) writes it without them, because
// what ends up inline is only known once the page is built: Base.astro's theme check and view-transition rule, and
// whatever small scripts or stylesheets Astro decides to inline. astro.config.mjs runs completePolicy on every built
// page once the build is done. A browser then runs an inline script or style only when its hash is listed, so code
// injected into the page, inline or from another site, is refused.
import { createHash } from 'node:crypto';

const policyMeta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"\s*\/?>/;
const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
// The attribute arrives HTML-escaped; a policy itself only ever contains these.
const decode = (text) => text.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&');

/** The hashes of a page's inline scripts (data blocks such as JSON-LD are not run, so they need none) and styles. */
export function inlineHashes(html) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attributes, body]) => body && !/\ssrc=/.test(attributes) && !/\stype="application\/(?:ld\+)?json"/.test(attributes))
    .map(([, , body]) => hash(body));
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(([, body]) => hash(body));
  return { scripts: [...new Set(scripts)], styles: [...new Set(styles)] };
}

/** The page with its policy completed, or the page unchanged when it has none. */
export function completePolicy(html) {
  const meta = html.match(policyMeta);
  if (!meta) return html;
  const { scripts, styles } = inlineHashes(html);
  const directives = decode(meta[1]).split(';').map((directive) => directive.trim()).filter(Boolean);
  const extend = (name, hashes) => {
    const index = directives.findIndex((directive) => directive.split(/\s+/)[0] === name);
    if (index === -1) throw new Error(`The page's Content-Security-Policy has no ${name} directive to list its inline hashes in.`);
    if (/'sha256-/.test(directives[index])) throw new Error(`The page's ${name} already lists hashes; the build adds them.`);
    if (hashes.length) directives[index] += ` ${hashes.join(' ')}`;
  };
  extend('script-src', scripts);
  extend('style-src', styles);
  return html.replace(meta[0], () => `<meta http-equiv="Content-Security-Policy" content="${directives.join('; ')}">`);
}
