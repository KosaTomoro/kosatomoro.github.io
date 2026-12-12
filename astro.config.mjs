import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://kosatomoro.space',
  output: 'static',
  trailingSlash: 'always',
  // The site opens in English: src/pages/index.astro renders the English home at the root, and
  // /en/ stays its canonical address, so the root is left out of the sitemap. Do not turn the root
  // into a redirect: on GitHub Pages that is a blank meta-refresh page shown before the home.
  // /zh/ is the Chinese home, while every other Chinese page keeps its unprefixed URL, so the
  // sitemap cannot use one i18n prefix.
  integrations: [sitemap({
    filter: (page) => page !== 'https://kosatomoro.space/' && !/\/(404|not-found|search|ideas\/admin)\/?$/.test(page),
  })],
  markdown: {
    // Syntax colours come from the --astro-code-* tokens in src/styles/global.css,
    // so code blocks follow the light and dark themes like everything else.
    shikiConfig: { theme: 'css-variables', wrap: false },
  },
});
