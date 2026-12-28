import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { build } from 'vite';
import { takeSnapshot } from './snapshot';

const root = path.resolve(import.meta.dirname, '..');
const target = path.join(root, 'preview-dist');
const media = path.join(target, 'media');
fs.rmSync(target, { recursive: true, force: true });
const data = await takeSnapshot(media);
process.env.NODE_ENV = 'production';

/** Edits that only the preview needs. Each one fails loudly if the source changes. */
const EDITS: Record<string, [string, string]> = {
  'src/components/Catalog.tsx': ['window.location.search', '(window as any).previewSearch()'],
  'src/components/TrackDrawer.tsx': ['window.location.search', '(window as any).previewSearch()'],
  'src/components/ui.tsx': ['window.location.origin + path', 'window.location.href'],
  'src/lib/player.ts': ['new URL(track.cover, window.location.origin)', 'new URL(track.cover, document.baseURI)'],
  'src/admin/Overview.tsx': ['Everything here is counted from real orders, plays and visits. Test orders are left out.', 'Sample numbers from a test run, not real sales. On your server this page counts only real orders, plays and visits.'],
  'src/admin/Visitors.tsx': ['Who is in your store right now, and where they listen from.', 'Sample visits from a test run. On your server this shows who is really in your store, and where they listen from.'],
  'src/admin/LaunchCheck.tsx': ['What is set up and what is left before you open the store.', 'How a brand new store starts, before you add your keys and beats.'],
  'src/admin/Design.tsx': ['src="/" title="Store preview"', 'src="./index.html#embed" title="Store preview"'],
};
const VARIANTS = {
  store: {
    title: 'prod.dil0 store',
    about: 'The prod.dil0 beat store as visitors see it: dark green studio look, playable demo beats with waveforms, cart, promo code, licenses, services and a sample order. Nothing can be bought here.',
    bar: 'Store preview with demo beats. Nothing can be bought here.',
    links: [['/', 'Store'], ['/orders/sample?token=sample', 'After payment'], ['/vault/sample', 'Private vault']],
  },
  studio: {
    title: 'prod.dil0 studio admin',
    about: 'The private studio admin of prod.dil0 with sample data: overview, launch check, beats, orders, promo codes, design editor, and the live visitor globe. Nothing is saved here.',
    bar: 'Studio admin preview. Sample orders and visitors, and nothing is saved.',
    links: [['/studio-admin?tab=overview', 'Studio'], ['/studio-admin?tab=visitors', 'Visitors'], ['/', 'Store']],
  },
};

for (const [name, look] of Object.entries(VARIANTS)) {
  const studio = name === 'studio';
  const outDir = path.join(target, name);
  // The store preview is for customers, so it holds neither the admin code nor its sample orders.
  const saved = studio ? data : { ...data, admin: {} };
  await build({
    root, configFile: false, base: './', logLevel: 'warn', define: { __STUDIO__: String(studio) },
    build: { outDir, emptyOutDir: true, chunkSizeWarningLimit: 900, rollupOptions: { input: path.join(root, 'preview/index.html') } },
    plugins: [
      {
        name: 'preview', enforce: 'pre',
        resolveId(id, importer) {
          if (id === 'virtual:preview-data') return '\0preview-data';
          if (!studio && /\/admin\/AdminApp$/.test(id)) return '\0no-admin';
          if (/\/router$/.test(id) && importer?.includes('/src/')) return path.join(root, 'preview/router.ts');
          return null;
        },
        load: (id) => (id === '\0preview-data' ? `export default JSON.parse(${JSON.stringify(JSON.stringify(saved))})` : id === '\0no-admin' ? 'export default () => null' : null),
        transform(code, id) {
          const edit = EDITS[path.relative(root, id.split('?')[0])];
          if (edit) {
            if (!code.includes(edit[0])) throw new Error(`Preview edit no longer fits ${id}`);
            code = code.replaceAll(...edit);
          }
          return id.includes('/src/') ? code.replace(/(["'`\s])\/photos\//g, '$1photos/') : null;
        },
        transformIndexHtml: (html) => html.replaceAll('%TITLE%', look.title).replace('%ABOUT%', look.about).replace('%BAR%', look.bar).replace('%LINKS%', look.links.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')),
      },
      react(),
      tailwindcss(),
    ],
  });
  const page = path.join(outDir, 'preview/index.html');
  fs.writeFileSync(path.join(outDir, 'index.html'), fs.readFileSync(page, 'utf8').replaceAll('../', './'));
  fs.rmSync(path.join(outDir, 'preview'), { recursive: true });
  fs.cpSync(media, outDir, { recursive: true });
  // Alphabets the store does not use, and files only a server needs.
  for (const file of fs.readdirSync(path.join(outDir, 'assets'))) if (/-(cyrillic|greek|vietnamese)(-ext)?-/.test(file)) fs.rmSync(path.join(outDir, 'assets', file));
  for (const file of ['photos/og.jpg', 'apple-touch-icon.png', 'uploads']) fs.rmSync(path.join(outDir, file), { recursive: true, force: true });
}
fs.rmSync(media, { recursive: true });
process.exit(0);
