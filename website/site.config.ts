/**
 * Public address of the marketing site.
 *
 * This is the only value to edit when the host changes. `origin` and `base`
 * are derived from it (see `resolveSite`) and fed to Astro, canonical URLs,
 * Open Graph, the sitemap, and robots.txt.
 *
 * GitHub Pages, current:
 *   https://cuakerlab.github.io/Motely/
 *
 * Custom domain later — change the line below to:
 *   https://motely.me/
 * and add `website/public/CNAME` containing `motely.me`.
 * That yields base `/`. See website/README.md.
 */
export const siteUrl = 'https://cuakerlab.github.io/Motely/';

/**
 * Live demo origin. A string makes the homepage demo control a link.
 * `null` renders a placeholder instead.
 */
export const demoUrl: string | null = 'https://142-111-211-102.sslip.io';

export interface UmamiConfig {
  /** Umami tracker script URL (Umami Cloud or self-hosted). */
  scriptUrl: string;
  /** Website ID from Umami dashboard. Set to null to disable tracking. */
  websiteId: string | null;
  /** Restrict collection to production hostname (avoids localhost dev noise). */
  domains?: string;
}

/**
 * Cookie-free analytics for the marketing site only (never used inside Motely app).
 */
export const umamiAnalytics: UmamiConfig = {
  scriptUrl: 'https://cloud.umami.is/script.js',
  websiteId: 'f72b09bd-c9e6-4a47-a819-d7f9de43d2e8',
  domains: new URL(siteUrl).hostname,
};

export interface ResolvedSite {
  /** Absolute URL of the site root, always with a trailing slash. */
  siteUrl: string;
  /** Scheme + host, no path. Passed to Astro `site`. */
  origin: string;
  /** Path prefix. `/Motely` on GitHub Pages, `/` on a custom domain. Passed to Astro `base`. */
  base: string;
}

export function resolveSite(raw: string = siteUrl): ResolvedSite {
  const url = new URL(raw);
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  const base = pathname === '/' ? '/' : pathname.replace(/\/$/, '');
  return {
    siteUrl: `${url.origin}${pathname}`,
    origin: url.origin,
    base,
  };
}
