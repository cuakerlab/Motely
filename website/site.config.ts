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
 * Live demo origin.
 * TODO: set this to the real demo URL when one exists, for example
 * 'https://demo.motely.me'. `null` renders a placeholder instead of a link.
 */
export const demoUrl: string | null = null;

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
