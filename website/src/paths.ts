/** Site-relative path prefixed with Astro's base (`/Motely/` on GitHub Pages). */
export function publicPath(path = ''): string {
  const base = import.meta.env.BASE_URL || '/';
  const clean = path.replace(/^\/+/, '');
  return clean ? `${base}${clean}` : base;
}

/** Absolute URL for canonical, Open Graph, sitemap-related tags, and JSON-LD. */
export function absoluteUrl(path = ''): string {
  const origin = import.meta.env.SITE || 'https://cuakerlab.github.io';
  const root = origin.endsWith('/') ? origin : `${origin}/`;
  return new URL(publicPath(path), root).href;
}
