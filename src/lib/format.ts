export const money = (usd: number) => `$${usd.toFixed(2)}`;

export function clock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

export const fileSize = (bytes: number) => (bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Images made by the store come in two sizes: name-1200.webp and name-600.webp. */
export function coverSources(url: string): { src: string; srcSet?: string } {
  return url.endsWith('-1200.webp') ? { src: url.replace('-1200.webp', '-600.webp'), srcSet: `${url.replace('-1200.webp', '-600.webp')} 600w, ${url} 1200w` } : { src: url };
}
