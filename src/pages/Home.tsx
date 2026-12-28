import { ArrowRight, ArrowUpRight, Check, FileCheck2, Music4, SlidersVertical } from 'lucide-react';
import { useStore } from '../lib/store';
import { coverSources, money } from '../lib/format';
import { Hero } from '../components/Hero';
import { Catalog } from '../components/Catalog';
import { A } from '../components/ui';

export function Photo({ name, alt, sizes, className = '' }: { name: string; alt: string; sizes: string; className?: string }) {
  return <img {...coverSources(`/photos/${name}-1200.webp`)} sizes={sizes} alt={alt} loading="lazy" decoding="async" draggable={false} className={`w-full h-full object-cover ${className}`} />;
}

/** The two licenses in short. Everything on the cards comes from the license settings. */
function LicenseCards() {
  const { licenses, site } = useStore();
  return (
    <div className="mt-9 grid gap-5 lg:gap-6 md:grid-cols-2">
      {licenses.map((l) => {
        const rose = l.slug === 'exclusive_lease';
        return (
          <article key={l.slug} className={`reveal card bg-bg! p-6 sm:p-8 flex flex-col transition-colors duration-300 ${rose ? 'border-accent-2/45! hover:border-accent-2!' : 'hover:border-accent!'}`}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="title text-[1.375rem]">{l.name}</h3>
                <p className={`mt-1 text-sm font-medium ${rose ? 'text-accent-2' : 'text-accent'}`}>{rose ? site.exclusive_badge_text : site.basic_badge_text}</p>
              </div>
              <p className={`num text-[1.75rem] leading-none ${rose ? 'text-accent-2' : 'text-accent'}`}>{money(l.price_usd)}</p>
            </div>
            <ul className="mt-6 pt-6 border-t border-line grid gap-2.5">
              {l.included_files.map((f) => <li key={f} className="flex gap-3"><Check size={18} strokeWidth={2.25} className={`flex-none mt-[3px] ${rose ? 'text-accent-2' : 'text-accent'}`} />{f}</li>)}
            </ul>
            <ul className="mt-6 pt-5 border-t border-line grid gap-1.5 text-[0.9375rem] text-muted">
              {[l.terms.audio_streams_limit, l.terms.distributed_copies_limit, l.terms.producer_credit].filter(Boolean).map((t) => <li key={t}>{t}</li>)}
            </ul>
          </article>
        );
      })}
    </div>
  );
}

export function Home() {
  const { site, services, licenses } = useStore();
  const service = (slug: string) => services.find((s) => s.slug === slug);
  const from = Math.min(...licenses.map((l) => l.price_usd));
  const custom = service('custom_beat');
  const mix = service('mix_master');
  const work = [
    custom && { title: 'Custom beats', text: custom.description, price: custom.price_usd, prefix: '', href: '/services#custom_beat', photo: 'drums', alt: 'Drum machine, tube preamp and headphones on a wooden desk', Icon: Music4, cta: site.services_cta_label },
    mix && { title: 'Mixing and mastering', text: mix.description, price: mix.price_usd, prefix: '', href: '/services#mix_master', photo: 'tape', alt: 'Reel-to-reel tape machine next to a rack with patch cables', Icon: SlidersVertical, cta: site.services_cta_label },
    licenses.length > 0 && { title: 'Instant licensing', text: 'Pick a beat, choose your terms and pay with PayPal. Your files and a PDF agreement in your name open on your order page once the payment is confirmed.', price: from, prefix: 'from ', href: '/licenses', photo: 'rain', alt: 'City lights at night through a rainy window', Icon: FileCheck2, cta: 'Read the terms' },
  ].filter((x) => x !== false && x !== undefined);
  return (
    <>
      <Hero />
      {site.show_catalog_section !== 'false' && <Catalog />}
      {site.show_licenses_section !== 'false' && (
        <section id="licensing" aria-labelledby="licenses-title" className="bg-surface border-y border-line scroll-mt-[calc(var(--header)-1rem)]">
          <div className="wrap py-[var(--section)]">
            <div className="reveal flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
              <h2 id="licenses-title" className="display text-[length:var(--step-1)] max-w-[20ch]">{site.licenses_headline}</h2>
              <A href="/licenses" className="btn btn-quiet">Compare every term <ArrowUpRight size={17} /></A>
            </div>
            <LicenseCards />
          </div>
        </section>
      )}
      {site.show_services_section !== 'false' && work.length > 0 && (
        <section id="services" aria-labelledby="services-title" className="wrap py-[var(--section)] scroll-mt-[calc(var(--header)-1rem)]">
          <div className="reveal flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
            <h2 id="services-title" className="display text-[length:var(--step-1)]">{site.services_headline}</h2>
            <A href="/services" className="btn btn-quiet">{site.services_link_label || 'All service details'} <ArrowUpRight size={17} /></A>
          </div>
          <ul className="mt-9 grid gap-5 lg:gap-6 md:grid-cols-3">
            {work.map(({ title, text, price, prefix, href, photo, alt, Icon, cta }) => (
              <li key={title} className="reveal">
                <A href={href} className="group card h-full flex flex-col overflow-hidden transition-colors duration-300 hover:border-accent/60">
                  <span className="relative block">
                    <span className="zoom relative block aspect-[16/10]">
                      <Photo name={photo} alt={alt} sizes="(min-width:1400px) 430px, (min-width:768px) 32vw, 94vw" />
                      <span className="absolute inset-0 bg-gradient-to-t from-surface via-surface/10 to-transparent" />
                    </span>
                    <span className="absolute left-6 -bottom-6 grid place-items-center w-13 h-13 rounded-[12px] border border-line bg-bg text-accent transition-all duration-300 group-hover:bg-accent group-hover:text-on-accent group-hover:border-accent"><Icon size={22} strokeWidth={1.75} /></span>
                  </span>
                  <span className="flex flex-1 flex-col px-6 pt-11 pb-6">
                    <h3 className="display text-[1.25rem]">{title}</h3>
                    <span className="mt-2.5 text-[0.9375rem] text-muted text-pretty">{text}</span>
                    <span className="mt-auto pt-6 flex items-center justify-between gap-4">
                      <span className="text-sm text-muted">{prefix}<span className="num text-lg text-ink">{money(price)}</span></span>
                      <span className="inline-flex items-center gap-2 text-[0.9375rem] font-semibold text-accent">{cta}<ArrowRight size={17} className="transition-transform duration-300 group-hover:translate-x-1" /></span>
                    </span>
                  </span>
                </A>
              </li>
            ))}
          </ul>
        </section>
      )}
      {site.show_about_section !== 'false' && site.about_text && (
        <section aria-labelledby="about-title" className="wrap pb-[var(--section)]">
          <div className="card overflow-hidden grid lg:grid-cols-[1.15fr_1fr]">
            <div className="overflow-hidden aspect-[4/3] lg:aspect-auto lg:min-h-[460px] relative">
              <div className="slow-photo absolute inset-0"><Photo name="desk" alt="Producer with headphones working on a beat at a desk with a microphone, plants and records" sizes="(min-width:1024px) 55vw, 94vw" /></div>
            </div>
            <div className="p-7 sm:p-10 lg:p-14 self-center">
              <h2 id="about-title" className="display text-[length:var(--step-1)] max-w-[14ch]">{site.about_headline}</h2>
              <p className="mt-6 text-lg leading-relaxed text-ink/85 text-pretty max-w-[46ch]">{site.about_text}</p>
              <a href={`mailto:${site.support_email}`} className="btn btn-line mt-8">Write to {site.brand_name}</a>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
