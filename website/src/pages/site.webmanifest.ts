import type { APIRoute } from 'astro';
import { publicPath } from '../paths';

export const GET: APIRoute = () => {
  const body = {
    name: 'Motely',
    short_name: 'Motely',
    start_url: publicPath(''),
    scope: publicPath(''),
    display: 'browser',
    background_color: '#F3EDE2',
    theme_color: '#F43D3F',
    icons: [
      { src: publicPath('favicon.svg'), sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: publicPath('favicon-32.png'), sizes: '32x32', type: 'image/png' },
      { src: publicPath('apple-touch-icon.png'), sizes: '180x180', type: 'image/png' },
      { src: publicPath('icon-512.png'), sizes: '512x512', type: 'image/png' },
    ],
  };
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
  });
};
