import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';
import { resolveSite } from './site.config';

const { origin, base } = resolveSite();

export default defineConfig({
  site: origin,
  base,
  output: 'static',
  trailingSlash: 'always',
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: {
      prefixDefaultLocale: false,
    },
  },
  integrations: [
    sitemap({
      i18n: {
        defaultLocale: 'zh',
        locales: {
          zh: 'zh-CN',
          en: 'en',
        },
      },
    }),
  ],
});
