# Motely website

Static marketing site for [Motely](https://github.com/cuakerlab/Motely). Simplified Chinese is the default; English is at `en/`. There is no server.

The site is built with [Astro](https://astro.build) and published to **GitHub Pages**.

## Local development

```bash
cd website
npm install
npm run dev
```

Dev server: http://127.0.0.1:4321/Motely/

```bash
npm run build    # writes website/dist
npm run preview  # serves the production build
```

Node.js 20 or newer.

## One address controls the host

`siteUrl` in [`site.config.ts`](site.config.ts) is the only site-address setting. Astro’s `site` (origin) and `base` (path prefix) are derived from it, and so are canonical links, Open Graph URLs, the sitemap, `robots.txt`, and the web manifest.

It is currently:

```ts
export const siteUrl = 'https://cuakerlab.github.io/Motely/';
```

That produces base `/Motely/`, which is what a project site on GitHub Pages requires. Asset paths, in-site links, and absolute URLs all follow it.

### Switch to https://motely.me later

1. Change that one line to `https://motely.me/`. Base becomes `/`.
2. Add `website/public/CNAME` containing exactly:

   ```text
   motely.me
   ```

   The file is copied into the Pages artifact. Do not add it before DNS points at GitHub Pages.
3. In the repository, open **Settings → Pages → Custom domain**, enter `motely.me`, and wait for the DNS check. Leave the source as **GitHub Actions**.

No other URLs in the templates need editing. Rebuild and push.

The demo button is separate. `demoUrl` in the same file is `null` until a demo host exists, and the site shows a **TODO** placeholder instead of a link. Set it to a full `https://…` URL when the demo is real.

## GitHub Pages

The workflow [`.github/workflows/website.yml`](../.github/workflows/website.yml) builds `website/` and deploys `website/dist` with `actions/upload-pages-artifact` and `actions/deploy-pages`.

It runs on:

- a push to `main` that changes `website/**` or the workflow file
- **Run workflow** (`workflow_dispatch`)

Before the first deploy succeeds, a repository admin must set:

**Settings → Pages → Build and deployment → Source: GitHub Actions**

Until that is selected, the deploy job cannot publish. The workflow does not use a `gh-pages` branch.

The published URL is https://cuakerlab.github.io/Motely/ (Chinese) and https://cuakerlab.github.io/Motely/en/ (English).

## Other hosts

`website/dist` is a folder of static files. After `npm run build`:

- **Nginx:** point the server root at `dist`. If you are still on the GitHub Pages base, the site must be served under `/Motely/`. After switching `siteUrl` to `https://motely.me/`, serve `dist` at `/`.
- **Cloudflare Pages:** set the project root to `website`, build command `npm run build`, output directory `dist`. Use the same `siteUrl` as the hostname you attach. `public/_headers` adds a few security headers; Cloudflare Pages reads that file, GitHub Pages ignores it.

## Screenshots

`public/screenshots/` are captures of this repo’s web client (`web/`), with sample notes, not a drawing of the UI. Regenerate them with Chrome installed:

```bash
cd /tmp && npm install puppeteer-core
node website/scripts/capture-product-ui.mjs
```

The script starts a tiny sample API on port 8080 and the Vite dev server, then writes WebP files. It is not part of `npm run build`.

## Diagrams & layout components

- `src/components/FeatureDiagram.astro`: theme-aware, bilingual inline SVG illustrations for the 8 core product features (`markdown`, `search`, `vault`, `drop`, `share`, `sync`, `family`, `backup`).
- `src/components/DeployFlowDiagram.astro`: 5-step deployment flow and network trust-zone topology diagram (`frps` stateless VPS + home LAN `Motely`).

## Analytics (Umami)

The marketing site supports cookie-free [Umami](https://umami.is/) analytics configured in `site.config.ts` (`umamiAnalytics`):

- **Umami Cloud**: create a website in `cloud.umami.is` and set `websiteId` (keep `scriptUrl: 'https://cloud.umami.is/script.js'`).
- **Self-hosted Umami**: set both `scriptUrl` (e.g. `https://stats.example.com/script.js`) and `websiteId`.

Tracking is disabled when `websiteId` is `null` and is strictly limited to this marketing site (never included in the Motely server or clients).

## Before calling the site finished

- Set `demoUrl` when a demo host exists.
- Swap in screenshots from a real vault if these sample notes should not ship.
- The product UI still says 「私笺」 in places, and older docs say 「微记」. This site uses **Motely** only.

Logo: Concept C, the cipher card (`design/logos/motely-c-cipher-icon.svg`). It is already the mark in `web/src/components/BrandLogo.tsx`, the vermilion field stays readable on cream and ink, and the folded note plus keyhole is the product (a note and a vault).
