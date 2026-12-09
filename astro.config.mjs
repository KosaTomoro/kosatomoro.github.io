import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://kosatomoro.github.io',
  output: 'static',
  trailingSlash: 'always',
  // The site opens in English. /zh/ is the Chinese home, while every other Chinese
  // page keeps its unprefixed URL, so the sitemap cannot use one i18n prefix.
  redirects: { '/': '/en/' },
  integrations: [sitemap({
    filter: (page) => page !== 'https://kosatomoro.github.io/' && !/\/(404|not-found|search|ideas\/admin)\/?$/.test(page),
  })],
  markdown: {
    // Syntax colours come from the --astro-code-* tokens in src/styles/global.css,
    // so code blocks follow the light and dark themes like everything else.
    shikiConfig: { theme: 'css-variables', wrap: false },
  },
});
