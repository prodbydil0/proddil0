import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { build } from 'vite';
import { takeSnapshot } from './snapshot';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'preview-dist');
fs.rmSync(outDir, { recursive: true, force: true });
const data = await takeSnapshot(outDir);
process.env.NODE_ENV = 'production';

/** Edits that only the preview needs. Each one fails loudly if the source changes. */
const EDITS: Record<string, [string, string]> = {
  'src/components/Catalog.tsx': ['window.location.search', '(window as any).previewSearch()'],
  'src/components/ui.tsx': ['window.location.origin + path', 'window.location.href'],
  'src/lib/player.ts': ['new URL(track.cover, window.location.origin)', 'new URL(track.cover, document.baseURI)'],
  'src/admin/Overview.tsx': ['Everything here is counted from real orders, plays and visits. Test orders are left out.', 'Sample numbers from a test run, not real sales. On your server this page counts only real orders, plays and visits.'],
  'src/admin/Design.tsx': ['src="/" title="Store preview"', 'src="./index.html#embed" title="Store preview"'],
};
await build({
  root, configFile: false, base: './', logLevel: 'warn',
  build: { outDir, emptyOutDir: false, chunkSizeWarningLimit: 900, rollupOptions: { input: path.join(root, 'preview/index.html') } },
  plugins: [
    {
      name: 'preview', enforce: 'pre',
      resolveId(id, importer) {
        if (id === 'virtual:preview-data') return '\0preview-data';
        if (/\/router$/.test(id) && importer?.includes('/src/')) return path.join(root, 'preview/router.ts');
        return null;
      },
      load: (id) => (id === '\0preview-data' ? `export default JSON.parse(${JSON.stringify(JSON.stringify(data))})` : null),
      transform(code, id) {
        const edit = EDITS[path.relative(root, id.split('?')[0])];
        if (edit) {
          if (!code.includes(edit[0])) throw new Error(`Preview edit no longer fits ${id}`);
          return code.replace(...edit);
        }
        return id.includes('/src/') && code.includes('/art/') ? code.replace(/(["'\s])\/art\//g, '$1art/') : null;
      },
    },
    react(),
    tailwindcss(),
  ],
});
const page = path.join(outDir, 'preview/index.html');
fs.writeFileSync(path.join(outDir, 'index.html'), fs.readFileSync(page, 'utf8').replaceAll('../', './'));
fs.rmSync(path.join(outDir, 'preview'), { recursive: true });
fs.rmSync(path.join(outDir, 'uploads'), { recursive: true, force: true });
// Alphabets the store does not use, and files only a server needs.
for (const file of fs.readdirSync(path.join(outDir, 'assets'))) if (/-(cyrillic|greek|vietnamese)(-ext)?-/.test(file)) fs.rmSync(path.join(outDir, 'assets', file));
for (const file of ['art/og.jpg', 'apple-touch-icon.png']) fs.rmSync(path.join(outDir, file), { force: true });
process.exit(0);
