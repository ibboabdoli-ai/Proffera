import { ArrowRight, CheckCircle2 } from "lucide-react";
import Link from "next/link";

import { ButtonLink } from "@/components/ui/button-link";
import { isAndroidEmbeddedApp } from "@/lib/android-embedded-request";
import { marketingIndustryPages, type MarketingIndustrySlug } from "@/lib/marketing-industry-pages";

export async function MarketingIndustryDetail({ slug }: { slug: MarketingIndustrySlug }) {
  const consumptionOnly = await isAndroidEmbeddedApp();
  const page = marketingIndustryPages[slug];
  const related = Object.values(marketingIndustryPages).filter((item) => item.slug !== slug);

  return (
    <div className="overflow-hidden bg-canvas">
      <section className="border-b border-line bg-surface">
        <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8 lg:py-20">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink-muted">
            <Link href="/branscher" className="transition hover:text-brand">Branscher</Link>
            <span aria-hidden="true">/</span>
            <span className="text-brand">{page.navLabel}</span>
          </div>
          <p className="mt-8 text-sm font-black uppercase tracking-[0.16em] text-brand">{page.eyebrow}</p>
          <h1 className="mt-4 max-w-4xl text-4xl font-black leading-[1.05] tracking-[-0.04em] text-ink sm:text-5xl lg:text-6xl">{page.heading}</h1>
          <p className="mt-6 max-w-3xl text-lg leading-8 text-ink-muted">{page.intro}</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <ButtonLink href="/skapa-konto">Starta gratis i 14 dagar</ButtonLink>
            {!consumptionOnly && <ButtonLink href="/priser" variant="secondary">Se priser</ButtonLink>}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <div className="grid gap-8 lg:grid-cols-[0.75fr_1.25fr] lg:items-start">
          <div>
            <p className="text-sm font-black uppercase tracking-[0.14em] text-brand">Passar när</p>
            <h2 className="mt-3 text-3xl font-black tracking-[-0.03em] text-ink">{page.fitTitle}</h2>
          </div>
          <div className="grid gap-3">
            {page.fitPoints.map((point) => (
              <div key={point} className="flex gap-3 rounded-card border border-line bg-surface p-5 shadow-card">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
                <p className="text-sm leading-7 text-ink-muted">{point}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-y border-line bg-surface py-16 lg:py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <h2 className="max-w-3xl text-3xl font-black tracking-[-0.03em] text-ink">{page.flowTitle}</h2>
          <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {page.flow.map((step) => (
              <article key={step.title} className="rounded-card border border-line bg-surface-subtle p-5">
                <h3 className="font-black text-brand">{step.title}</h3>
                <p className="mt-3 text-sm leading-6 text-ink-muted">{step.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <h2 className="text-3xl font-black tracking-[-0.03em] text-ink">{page.featuresTitle}</h2>
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          {page.features.map((feature) => (
            <article key={feature.title} className="rounded-card border border-line bg-surface p-6 shadow-card">
              <h3 className="text-lg font-black text-ink">{feature.title}</h3>
              <p className="mt-2 text-sm leading-7 text-ink-muted">{feature.text}</p>
            </article>
          ))}
        </div>

        <div className="mt-12 rounded-panel bg-brand-deep p-7 text-white sm:p-9">
          <p className="text-sm font-black uppercase tracking-[0.14em] text-white/60">Relevanta funktioner</p>
          <div className="mt-5 flex flex-wrap gap-3">
            {page.serviceLinks.map((item) => (
              <Link key={item.href} href={item.href} className="group inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-white/[0.12]">
                {item.label}
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="border-y border-line bg-surface py-16">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 sm:px-6 lg:grid-cols-[0.65fr_1.35fr] lg:px-8">
          <h2 className="text-3xl font-black tracking-tight text-ink">Vanliga frågor</h2>
          <div className="grid gap-3">
            {page.faq.map((item) => (
              <article key={item.question} className="rounded-card border border-line bg-surface-subtle p-5">
                <h3 className="font-black text-ink">{item.question}</h3>
                <p className="mt-2 text-sm leading-7 text-ink-muted">{item.answer}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <h2 className="text-2xl font-black tracking-tight text-ink">Proffera för fler tjänsteföretag</h2>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {related.map((item) => (
            <Link key={item.slug} href={`/branscher/${item.slug}`} className="group flex items-center justify-between rounded-card border border-line bg-surface px-5 py-4 font-bold text-ink transition hover:border-line-strong hover:text-brand">
              {item.navLabel}
              <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
            </Link>
          ))}
        </div>
        <div className="mt-12 flex flex-col items-start justify-between gap-6 rounded-panel border border-line bg-brand-tint p-7 sm:flex-row sm:items-center sm:p-9">
          <div>
            <h2 className="text-2xl font-black text-ink">Testa kundflödet med din egen verksamhet</h2>
            <p className="mt-2 text-sm leading-7 text-ink-muted">Starter och Professional kan provas gratis i 14 dagar utan betalning vid start.</p>
          </div>
          <ButtonLink href="/skapa-konto" className="shrink-0">Starta gratis</ButtonLink>
        </div>
      </section>
    </div>
  );
}
