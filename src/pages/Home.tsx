import { useStore } from '../lib/store';
import { money } from '../lib/format';
import { Hero } from '../components/Hero';
import { Catalog } from '../components/Catalog';
import { LicenseComparison } from '../components/Licenses';
import { A } from '../components/ui';

export function Home() {
  const { site, services } = useStore();
  return (
    <>
      <Hero />
      {site.show_catalog_section !== 'false' && <Catalog />}
      {site.show_licenses_section !== 'false' && (
        <section aria-labelledby="licenses-title" className="bg-ink text-bg [--accent:var(--bg)]">
          <div className="wrap py-[calc(var(--section)*.7)]">
            <h2 id="licenses-title" className="display text-[length:var(--step-1)] max-w-[16ch]">{site.licenses_headline}</h2>
            <div className="mt-12 lg:mt-16"><LicenseComparison /></div>
            <A href="/licenses" className="btn mt-10 bg-bg text-ink hover:opacity-85">Read every term</A>
          </div>
        </section>
      )}
      {site.show_services_section !== 'false' && services.length > 0 && (
        <section aria-labelledby="services-title" className="wrap py-[var(--section)]">
          <h2 id="services-title" className="display text-[length:var(--step-1)]">{site.services_headline}</h2>
          <ul className="mt-10 lg:mt-14 border-t border-line">
            {services.map((s) => (
              <li key={s.slug} className="border-b border-line py-8 lg:py-10 grid gap-x-10 gap-y-4 lg:grid-cols-[1.1fr_1fr_17rem] lg:items-center">
                <h3 className="display text-[length:var(--step-2)]">{s.name}</h3>
                <p className="prose-measure text-muted">{s.description}</p>
                <div className="flex items-center justify-between gap-6">
                  <span className="num text-xl font-semibold">{money(s.price_usd)}</span>
                  <A href={`/services#${s.slug}`} className="btn btn-line">{site.services_cta_label}</A>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {site.show_about_section !== 'false' && site.about_text && (
        <section aria-labelledby="about-title" className="wrap pb-[var(--section)] grid gap-6 lg:grid-cols-[1.1fr_1fr] lg:gap-10 items-start">
          <h2 id="about-title" className="display text-[length:var(--step-1)] max-w-[12ch]">{site.about_headline}</h2>
          <div className="lg:pt-3">
            <p className="text-xl lg:text-2xl leading-normal text-pretty max-w-[44ch]">{site.about_text}</p>
            <a href={`mailto:${site.support_email}`} className="btn btn-line mt-8">Write to {site.brand_name}</a>
          </div>
        </section>
      )}
    </>
  );
}
