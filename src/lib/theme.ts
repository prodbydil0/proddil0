import type { PublicSiteConfig } from '../types';

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black or off-white, whichever is easier to read on the given colour. */
export function readableOn(hex: string): string {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return '#04100B';
  const l = luminance(hex);
  return (l + 0.05) / 0.052 >= 0.94 / (l + 0.05) ? '#04100B' : '#F3F7F4';
}

interface FontSet {
  display: string;
  body: string;
  vars: Record<string, string>;
  load?: () => Promise<unknown>;
}

const plain = { '--display-case': 'none', '--display-style': 'normal', '--display-tracking': '-0.02em', '--display-leading': '1.08' };

/** The default pair ships with the page. The others are fetched only when the owner picked them. */
const FONTS: Record<string, FontSet> = {
  editorial: {
    display: "'Syne', 'Syne Fallback', sans-serif",
    body: "'Plus Jakarta Sans Variable', system-ui, sans-serif",
    vars: { ...plain, '--display-style': 'italic', '--display-weight': '800', '--display-scale': '1' },
  },
  industrial: {
    display: "'Anton', Impact, sans-serif",
    body: "'Inter Variable', system-ui, sans-serif",
    vars: { ...plain, '--display-case': 'uppercase', '--display-weight': '400', '--display-tracking': '-0.005em', '--display-scale': '1.5' },
    load: () => Promise.all([import('@fontsource/anton/400.css'), import('@fontsource-variable/inter/wght.css')]),
  },
  luxury_serif: {
    display: "'Cormorant Garamond', Georgia, serif",
    body: "'DM Sans Variable', system-ui, sans-serif",
    vars: { ...plain, '--display-weight': '700', '--display-scale': '1.3' },
    load: () => Promise.all([import('@fontsource/cormorant-garamond/700.css'), import('@fontsource-variable/dm-sans/index.css')]),
  },
  modern_grotesque: {
    display: "'Outfit Variable', sans-serif",
    body: "'Manrope Variable', system-ui, sans-serif",
    vars: { ...plain, '--display-style': 'italic', '--display-weight': '700', '--display-scale': '1.2' },
    load: () => Promise.all([import('@fontsource-variable/outfit/index.css'), import('@fontsource-variable/manrope/index.css')]),
  },
};

const RADIUS: Record<string, [string, string]> = { sharp: ['2px', '2px'], soft: ['16px', '10px'], rounded: ['24px', '999px'] };

export function applyTheme(site: Partial<PublicSiteConfig>): void {
  const root = document.documentElement;
  const set = (name: string, value?: string) => value && root.style.setProperty(name, value);
  set('--bg', site.bg_color);
  root.style.background = site.bg_color || '';
  // Checkboxes, scrollbars and date pickers follow the background.
  if (site.bg_color) root.style.colorScheme = readableOn(site.bg_color) === '#04100B' ? 'light' : 'dark';
  set('--surface', site.surface_color);
  set('--surface-alt', site.surface_alt_color);
  set('--border', site.border_color);
  set('--text', site.text_color);
  set('--muted', site.muted_text_color);
  set('--accent', site.accent_color);
  set('--accent-2', site.secondary_accent_color);
  set('--on-accent', readableOn(site.accent_color || '#10B981'));
  set('--on-accent-2', readableOn(site.secondary_accent_color || '#F472B6'));

  const [card, btn] = RADIUS[site.border_radius_style || 'soft'] || RADIUS.soft;
  set('--radius', card);
  set('--radius-card', card);
  set('--radius-btn', btn);

  const fonts = FONTS[site.font_style || 'editorial'] || FONTS.editorial;
  void fonts.load?.();
  set('--font-display', fonts.display);
  set('--font-body', fonts.body);
  for (const [k, v] of Object.entries(fonts.vars)) set(k, v);

  root.dataset.motion = site.motion_style === 'minimal' ? 'minimal' : 'full';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', site.bg_color || '#040D09');
}

export const prefersReducedMotion = () =>
  document.documentElement.dataset.motion === 'minimal' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
