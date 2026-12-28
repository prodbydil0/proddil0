import express from 'express';
import path from 'path';
import sharp from 'sharp';
import { getDb } from './db';
import { findPublicBeat, findSoldBeat, listPublicBeats } from './beats';
import { resolveConfinedPath, PUBLIC_UPLOADS_DIR } from './storage';

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function getBaseUrl(req: express.Request): string {
  const configured = process.env.APP_URL?.trim().replace(/\/$/, '');
  if (configured && !/^https?:\/\/localhost(:|$)/.test(configured)) return configured;
  return `${req.protocol}://${req.get('host')}`;
}

function setting(key: string, fallback: string): string {
  const row = getDb().prepare(`SELECT value_json FROM site_settings WHERE key = ?`).get(key) as { value_json: string } | undefined;
  try {
    const value = row ? String(JSON.parse(row.value_json)) : '';
    return value || fallback;
  } catch {
    return fallback;
  }
}

const DEFAULT_HERO = '/photos/console-1200.webp';

interface PageMeta {
  status: number;
  title: string;
  description: string;
  canonical: string | null;
  image: string;
  type: string;
  noindex: boolean;
  /** The admin does not use the public store data. */
  isApp?: boolean;
  /** The largest picture on the page and its sizes. Same sizes as in the component, or it would load twice. */
  picture?: [url: string, sizes: string];
  jsonLd: unknown[];
}

function cheapestLicense(): { low: number; high: number } {
  const row = getDb().prepare(`SELECT MIN(price_usd) AS low, MAX(price_usd) AS high FROM licenses`).get() as { low: number; high: number };
  return row;
}

export function resolvePageMeta(pathname: string, base: string): PageMeta {
  const brand = setting('brand_name', 'prod.dil0');
  const description = setting(
    'hero_subheadline',
    'Original trap, rage and experimental instrumentals by prod.dil0, with clear license terms and instant files after payment.',
  ).slice(0, 300);
  const page = (over: Partial<PageMeta>): PageMeta => ({
    status: 200,
    title: `${brand} | Beats, licensing and mixing`,
    description,
    canonical: `${base}${pathname}`,
    image: `${base}/photos/og.jpg`,
    type: 'website',
    noindex: false,
    jsonLd: [],
    ...over,
  });
  const clean = pathname.replace(/\/+$/, '') || '/';
  const socials = ['instagram_url', 'youtube_url', 'beatstars_url', 'spotify_url', 'soundcloud_url'].map((k) => setting(k, '')).filter(Boolean);
  const prices = cheapestLicense();

  if (clean === '/') {
    return page({
      picture: [setting('hero_image_url', DEFAULT_HERO), '(min-aspect-ratio: 16/9) 100vw, 178vh'], // Hero.tsx
      canonical: `${base}/`,
      jsonLd: [
        { '@context': 'https://schema.org', '@type': 'WebSite', name: brand, url: `${base}/` },
        { '@context': 'https://schema.org', '@type': 'MusicGroup', name: brand, url: `${base}/`, ...(socials.length ? { sameAs: socials } : {}) },
      ],
    });
  }
  if (clean === '/licenses' || clean === '/licensing') {
    return page({
      title: `Beat licenses compared | ${brand}`,
      canonical: `${base}/licenses`,
      description: `What a Basic Lease ($${prices.low.toFixed(2)}) and an Exclusive Lease ($${prices.high.toFixed(2)}) include: files, streams, sales, videos, credit and publishing.`,
    });
  }
  if (clean === '/services') {
    return page({
      title: `Mixing, mastering and custom beats | ${brand}`,
      description: `Send a brief to ${brand} for vocal mixing and mastering or a custom instrumental, then track the work on your order page.`,
    });
  }
  const beatMatch = clean.match(/^\/beat\/([^/]+)$/);
  if (beatMatch) {
    const slug = decodeURIComponent(beatMatch[1]);
    const beat = findPublicBeat(slug);
    if (beat) {
      const url = `${base}/beat/${beat.slug}`;
      const image = `${base}/og/${beat.slug}.jpg`;
      const text = `${beat.genre} instrumental, ${beat.bpm} BPM in ${beat.musical_key}. ${beat.description}`.trim().slice(0, 300);
      return page({
        title: `${beat.title}, ${beat.genre} beat, ${beat.bpm} BPM, ${beat.musical_key} | ${brand}`,
        description: text,
        canonical: url,
        image,
        picture: [beat.cover_url, '(min-width:1024px) 42vw, 94vw'], // BeatPage.tsx
        type: 'music.song',
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'MusicRecording',
            name: beat.title,
            url,
            image,
            genre: beat.genre,
            duration: `PT${Math.floor(beat.duration_sec / 60)}M${beat.duration_sec % 60}S`,
            byArtist: { '@type': 'MusicGroup', name: brand },
          },
          ...(beat.purchasable
            ? [
                {
                  '@context': 'https://schema.org',
                  '@type': 'Product',
                  name: `${beat.title} beat license`,
                  description: text,
                  image,
                  brand: { '@type': 'Brand', name: brand },
                  offers: {
                    '@type': 'AggregateOffer',
                    priceCurrency: 'USD',
                    lowPrice: prices.low.toFixed(2),
                    highPrice: prices.high.toFixed(2),
                    offerCount: 2,
                    availability: 'https://schema.org/InStock',
                    url,
                  },
                },
              ]
            : []),
        ],
      });
    }
    const sold = findSoldBeat(slug);
    return page(
      sold
        ? { status: 410, title: `${sold.title} is sold | ${brand}`, description: 'This beat was sold exclusively.', noindex: true, canonical: null }
        : { status: 404, title: `Beat not found | ${brand}`, noindex: true, canonical: null },
    );
  }
  if (/^\/(orders(\/[^/]+)?|favorites|cart|studio-admin|admin|vault\/[^/]+)$/.test(clean)) {
    const isVault = clean.startsWith('/vault/');
    const names: Record<string, string> = { orders: 'Your order', favorites: 'Favorites', cart: 'Cart', 'studio-admin': 'Studio', admin: 'Studio', vault: 'Private listening' };
    return page({ title: `${names[clean.split('/')[1]]} | ${brand}`, description: isVault ? 'Private link.' : description, noindex: true, canonical: null, isApp: /^\/(studio-)?admin$/.test(clean) });
  }
  return page({ status: 404, title: `Page not found | ${brand}`, noindex: true, canonical: null });
}

function picturePreload([url, sizes]: [string, string]): string {
  const src = escapeAttr(url);
  const small = src.replace('-1200.webp', '-600.webp');
  const set = url.endsWith('-1200.webp') ? ` imagesrcset="${small} 600w, ${src} 1200w" imagesizes="${sizes}"` : '';
  return `<link rel="preload" as="image" href="${url.endsWith('-1200.webp') ? small : src}"${set} fetchpriority="high" />`;
}

export function renderHtml(template: string, meta: PageMeta, nonce = ''): string {
  const tags = [
    `<title>${escapeAttr(meta.title)}</title>`,
    `<meta name="description" content="${escapeAttr(meta.description)}" />`,
    meta.noindex ? `<meta name="robots" content="noindex, nofollow" />` : '',
    meta.canonical ? `<link rel="canonical" href="${escapeAttr(meta.canonical)}" />` : '',
    `<meta property="og:site_name" content="${escapeAttr(setting('brand_name', 'prod.dil0'))}" />`,
    `<meta property="og:type" content="${meta.type}" />`,
    `<meta property="og:title" content="${escapeAttr(meta.title)}" />`,
    `<meta property="og:description" content="${escapeAttr(meta.description)}" />`,
    `<meta property="og:image" content="${escapeAttr(meta.image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    meta.canonical ? `<meta property="og:url" content="${escapeAttr(meta.canonical)}" />` : '',
    nonce ? `<meta name="csp-nonce" content="${nonce}" />` : '',
    `<meta name="twitter:card" content="summary_large_image" />`,
    // The page needs both answers before it can draw, so they start loading together with the scripts.
    ...(meta.isApp ? [] : ['/api/config', '/api/beats'].map((url) => `<link rel="preload" href="${url}" as="fetch" crossorigin="anonymous" />`)),
    meta.picture ? picturePreload(meta.picture) : '',
    ...meta.jsonLd.map((d) => `<script type="application/ld+json">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>`),
  ].filter(Boolean);
  // Paint the saved background immediately so a customised theme does not flash the default one.
  const bg = setting('bg_color', '#040D09');
  const themed = /^#[0-9a-f]{3,8}$/i.test(bg) ? template.replace('<html lang="en"', `<html lang="en" style="background:${bg}"`) : template;
  return themed.replace(/<!--meta-start-->[\s\S]*<!--meta-end-->/, () => tags.join('\n    '));
}

export function seoRoutes(): express.Router {
  const router = express.Router();

  // The admin is not listed here, because this file is public. Its page carries noindex instead.
  router.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
      ['User-agent: *', 'Disallow: /orders', 'Disallow: /cart', 'Disallow: /favorites', 'Disallow: /api/', '', `Sitemap: ${getBaseUrl(req)}/sitemap.xml`, ''].join('\n'),
    );
  });

  router.get('/sitemap.xml', (req, res) => {
    const base = getBaseUrl(req);
    const entries = [
      { loc: `${base}/` },
      { loc: `${base}/licenses` },
      { loc: `${base}/services` },
      ...listPublicBeats().map((b) => ({ loc: `${base}/beat/${b.slug}`, lastmod: b.released_at.slice(0, 10) })),
    ];
    res
      .type('application/xml')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries
          .map((e) => `  <url><loc>${escapeAttr(e.loc)}</loc>${'lastmod' in e ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`)
          .join('\n')}\n</urlset>\n`,
      );
  });

  // Several social networks do not accept WebP previews, so covers are converted on request.
  router.get('/og/:slug.jpg', async (req, res) => {
    const beat = findPublicBeat(req.params.slug);
    if (!beat) {
      res.status(404).end();
      return;
    }
    try {
      const url = beat.cover_url;
      const file = url.startsWith('/uploads/')
        ? resolveConfinedPath(PUBLIC_UPLOADS_DIR, url.slice(9))
        : url.startsWith('/src/assets/')
          ? resolveConfinedPath(path.resolve('src/assets'), url.slice(12))
          : resolveConfinedPath(path.resolve('public'), url.replace(/^\//, ''));
      const image = await sharp(file).resize(1200, 630, { fit: 'cover' }).jpeg({ quality: 82 }).toBuffer();
      res.type('image/jpeg').setHeader('Cache-Control', 'public, max-age=86400');
      res.send(image);
    } catch {
      res.redirect(302, '/photos/og.jpg');
    }
  });

  // Links shared from version 2 keep working and consolidate on the new address.
  router.get('/', (req, res, next) => {
    const slug = typeof req.query.track === 'string' ? req.query.track : '';
    if (!slug || !/^[a-z0-9-]+$/i.test(slug)) return next();
    res.redirect(301, `/beat/${slug.toLowerCase()}`);
  });

  return router;
}
