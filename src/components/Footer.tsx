import { useStore } from '../lib/store';
import { getSafeSocialHref } from '../lib/social';
import { A, Mark } from './ui';

export function Footer() {
  const { site } = useStore();
  const socials = [
    ['Instagram', site.instagram_url],
    ['YouTube', site.youtube_url],
    ['Telegram', site.telegram_url],
    ['BeatStars', site.beatstars_url],
    ['Spotify', site.spotify_url],
    ['SoundCloud', site.soundcloud_url],
    ['Discord', site.discord_url],
  ]
    .map(([label, url]) => ({ label: label as string, href: getSafeSocialHref(url) }))
    .filter((s) => s.href);
  return (
    <footer className="no-print border-t border-line">
      <div className="wrap py-12 lg:py-16 grid gap-10 md:grid-cols-[1fr_auto_auto] md:gap-20">
        <div>
          <Mark size={56} />
          <div className="mt-6">
            <a href={`mailto:${site.support_email}`} className="link text-lg break-all">{site.support_email}</a>
          </div>
        </div>
        <nav aria-label="Footer" className="flex flex-col text-[0.9375rem]">
          <A href="/licenses" className="py-1.5 text-muted hover:text-ink">{site.nav_licenses_label}</A>
          <A href="/services" className="py-1.5 text-muted hover:text-ink">{site.footer_services_label || site.nav_services_label}</A>
          <A href="/orders" className="py-1.5 text-muted hover:text-ink">{site.footer_orders_label || site.nav_orders_label}</A>
        </nav>
        {socials.length > 0 && (
          <nav aria-label="Social media" className="flex flex-col text-[0.9375rem]">
            {socials.map((s) => (
              <a key={s.label} href={s.href} target="_blank" rel="noopener noreferrer" className="py-1.5 text-muted hover:text-ink">{s.label}</a>
            ))}
          </nav>
        )}
      </div>
      {site.footer_copyright_text && <p className="wrap pb-8 text-sm text-muted">{site.footer_copyright_text}</p>}
    </footer>
  );
}
