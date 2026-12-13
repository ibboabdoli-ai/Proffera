import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  FileText,
  Globe2,
  Languages,
  LockKeyhole,
  Mail,
  MapPin,
  Phone,
  Search,
  ShieldCheck,
  Star,
} from "lucide-react";
import { notFound, redirect } from "next/navigation";

import {
  directoryCategoryLabels,
  directoryPaths,
  directoryServiceLabel,
} from "@/components/company-directory/public-directory-copy";
import { directoryProfileCopy } from "@/components/company-directory/public-directory-profile-copy";
import { quoteRequestHref } from "@/features/quote-request/directory-prefill";
import { getPublicBusinessProfileViewForRequest } from "@/lib/business-profile-public";
import { getClaimedDirectoryWorkspaceSlug } from "@/lib/company-directory-routing";
import type { PublicLocale } from "@/lib/public-locale";
import { siteConfig } from "@/lib/site";
import { serviceCategoryPhoto } from "@/lib/service-category-photo";

import styles from "./public-directory-profile.module.css";

function absoluteUrl(value: string) {
  return new URL(value, siteConfig.url).toString();
}

function websiteHref(value: string) {
  const normalized = value.trim();
  if (!normalized) return "";
  try {
    const parsed = new URL(/^https?:\/\//i.test(normalized) ? normalized : `https://${normalized}`);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

export async function PublicDirectoryProfile({ slug, locale }: { slug: string; locale: PublicLocale }) {
  const view = await getPublicBusinessProfileViewForRequest(slug);
  if (!view) {
    const workspaceSlug = await getClaimedDirectoryWorkspaceSlug(slug);
    if (workspaceSlug) redirect(locale === "en" ? `/foretag/${encodeURIComponent(workspaceSlug)}?lang=en` : `/foretag/${encodeURIComponent(workspaceSlug)}`);
    notFound();
  }

  const { business, extras, profile } = view;
  if (profile.identity.ownershipState === "claimed" && profile.capabilities.richWebsite && profile.identity.workspaceSlug) {
    const workspaceSlug = profile.identity.workspaceSlug;
    redirect(locale === "en" ? `/foretag/${encodeURIComponent(workspaceSlug)}?lang=en` : `/foretag/${encodeURIComponent(workspaceSlug)}`);
  }

  const t = directoryProfileCopy[locale];
  const category = directoryCategoryLabels[locale][business.categorySlug] ?? business.primarySniLabel ?? t.fallbackCategory;
  const location = [business.postalCode, business.city].filter(Boolean).join(" ");
  const otherLocale: PublicLocale = locale === "sv" ? "en" : "sv";
  const profileBase = directoryPaths[locale].search;
  const alternateBase = directoryPaths[otherLocale].search;
  const lastChecked = business.lastCheckedAt
    ? new Intl.DateTimeFormat(locale === "en" ? "en-SE" : "sv-SE", { dateStyle: "medium", timeZone: "Europe/Stockholm" }).format(new Date(business.lastCheckedAt))
    : t.synced;
  // The public view projects the resolved media, including linked owner uploads.
  const media = business.media?.isActualBusinessMedia && business.media.url ? business.media : null;
  const logo = media && (media.kind === "logo" || profile.presentation.media?.role === "logo") ? media : null;
  const photo = logo ? null : media;
  const illustrativePhoto = !photo ? serviceCategoryPhoto(business.categorySlug, extras.services[0]?.slug) : null;
  const profilePath = `${profileBase}/${encodeURIComponent(business.slug)}`;
  const canonical = `${siteConfig.url}${profilePath}`;
  const description = business.activityDescription || `${business.companyName}${business.city ? ` i ${business.city}` : ""} – ${category}.`;
  const reputation = extras.reputation;
  const hasReputation = Boolean(reputation && (reputation.verifiedReviews > 0 || reputation.completedJobs > 0));
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: business.companyName,
    url: canonical,
    description,
    category,
    ...(business.city || business.addressLine1 || business.postalCode ? {
      address: {
        "@type": "PostalAddress",
        ...(business.addressLine1 ? { streetAddress: business.addressLine1 } : {}),
        ...(business.postalCode ? { postalCode: business.postalCode } : {}),
        ...(business.city ? { addressLocality: business.city } : {}),
        addressCountry: "SE",
      },
    } : {}),
    ...(reputation && reputation.verifiedReviews > 0 && reputation.rating > 0 ? {
      aggregateRating: {
        "@type": "AggregateRating",
        ratingValue: reputation.rating,
        reviewCount: reputation.verifiedReviews,
        bestRating: 5,
        worstRating: 1,
      },
    } : {}),
    ...(photo ? { image: absoluteUrl(photo.url) } : {}),
    ...(logo ? { logo: absoluteUrl(logo.url) } : {}),
  };

  const primaryServiceSlug = extras.services[0]?.slug;
  const similarParams = new URLSearchParams();
  const similarService = primaryServiceSlug || business.categorySlug;
  if (similarService) similarParams.set("service", similarService);
  if (business.city) similarParams.set("location", business.city);
  const similarQuery = similarParams.toString();
  const similarHref = `${profileBase}${similarQuery ? `?${similarQuery}` : ""}`;
  const quoteHref = quoteRequestHref(locale, {
    categorySlug: business.categorySlug,
    serviceSlug: primaryServiceSlug,
  });
  const radiusFormatter = new Intl.NumberFormat(locale === "en" ? "en-SE" : "sv-SE", { maximumFractionDigits: 1 });
  const ratingFormatter = new Intl.NumberFormat(locale === "en" ? "en-SE" : "sv-SE", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const directAddress = business.contact.addressLine1
    ? [business.contact.addressLine1, business.postalCode, business.city].filter(Boolean).join(", ")
    : "";
  const directWebsiteHref = websiteHref(business.contact.website);
  const hasLockedContact = !business.contact.entitled && Object.values(business.contact.available).some(Boolean);
  const contactRows = [
    {
      key: "phone",
      label: t.phone,
      value: business.contact.phone,
      available: business.contact.available.phone,
      icon: Phone,
      href: business.contact.phone ? `tel:${business.contact.phone.replace(/[^+\d]/g, "")}` : "",
      external: false,
    },
    {
      key: "email",
      label: t.email,
      value: business.contact.email,
      available: business.contact.available.email,
      icon: Mail,
      href: business.contact.email ? `mailto:${business.contact.email}` : "",
      external: false,
    },
    {
      key: "website",
      label: t.website,
      value: business.contact.website,
      available: business.contact.available.website,
      icon: Globe2,
      href: directWebsiteHref,
      external: true,
    },
    {
      key: "address",
      label: t.address,
      value: directAddress,
      available: business.contact.available.addressLine1,
      icon: MapPin,
      href: "",
      external: false,
    },
  ];

  return (
    <main lang={locale} className={`${styles.page} bg-canvas border-line px-4 py-6 text-ink sm:px-6 sm:py-10`}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
      />
      <div className={styles.shell}>
        <header className={`${styles.utilityHeader} bg-surface border-line`}>
          <Link href={directoryPaths[locale].home} className={styles.brandLink}>Proffera</Link>
          <a href={`${alternateBase}/${encodeURIComponent(business.slug)}`} className={`${styles.languageLink} rounded-control border-line bg-surface`}>
            <Languages className="h-4 w-4" /> {t.language}
          </a>
        </header>

        <Link href={profileBase} className={styles.backLink}>← {locale === "en" ? "Back to companies" : "Tillbaka till företag"}</Link>

        <article className={`${styles.profileCard} rounded-panel border-line bg-surface shadow-card`}>
          {photo ? (
            <div className={styles.heroMedia}>
              <Image src={photo.url} alt={business.companyName} fill unoptimized sizes="(max-width: 1024px) 100vw, 960px" className="object-cover" />
              <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/25 to-transparent" aria-hidden="true" />
            </div>
          ) : illustrativePhoto ? (
            <div className={styles.heroMedia}>
              <Image src={illustrativePhoto} alt="" fill sizes="(max-width: 1024px) 100vw, 960px" className="object-cover" />
              <span className={styles.photoDisclosure}>{locale === "en" ? "Illustrative photo · not this business" : "Exempelbild · inte detta företag"}</span>
            </div>
          ) : (
            <div className={`${styles.noMediaBar} bg-brand`} aria-hidden="true" />
          )}

          <div className={styles.profileBody}>
            <div className={`${styles.identityRow} border-line`}>
              <div className={styles.identityMain}>
                {logo ? (
                  <figure className="mb-3">
                    <Image src={logo.url} alt={`${business.companyName} ${locale === "en" ? "logo" : "logotyp"}`} width={72} height={72} unoptimized className="size-[72px] rounded-xl border border-line bg-white p-2 object-contain" />
                    {logo.attribution ? <figcaption className="mt-1 text-xs text-body">{logo.attribution}</figcaption> : null}
                  </figure>
                ) : null}
                <div className={styles.badgeRow}>
                  <span className={`${styles.categoryBadge} bg-brand-soft text-brand`}>{category}</span>
                  <span className={`${styles.officialBadge} border-line bg-surface-subtle text-body`}><ShieldCheck aria-hidden="true" /> {t.official}</span>
                </div>
                <h1 className={`${styles.profileTitle} text-ink`}>{business.companyName}</h1>
                {location ? <p className={`${styles.location} text-body`}><MapPin aria-hidden="true" /> {location}</p> : null}
              </div>
              {locale === "sv" && profile.identity.ownershipState !== "claimed" ? (
                <Link href={`/foretag/claim/${encodeURIComponent(business.slug)}`} className={`${styles.claimLink} rounded-control bg-brand text-white`}>
                  {t.claim}<ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              ) : null}
            </div>

            <div className={`${styles.factGrid} border-line`}>
              <section className={styles.fact}>
                <Building2 aria-hidden="true" />
                <p className={styles.factLabel}>{t.industry}</p>
                <p className={styles.factValue}>{business.primarySniLabel || category}</p>
              </section>
              <section className={styles.fact}>
                <BadgeCheck aria-hidden="true" />
                <p className={styles.factLabel}>{t.status}</p>
                <p className={styles.factValue}>{business.organizationStatus || t.active}</p>
              </section>
              <section className={styles.fact}>
                <ShieldCheck aria-hidden="true" />
                <p className={styles.factLabel}>{t.quality}</p>
                <p className={styles.factValue}>{t.checked}</p>
              </section>
            </div>

            {hasReputation && reputation ? (
              <section className={`${styles.reputation} rounded-panel bg-brand-soft`}>
                <div className={styles.reputationHeader}>
                  <Star aria-hidden="true" />
                  <h2 className="text-lg font-black">{locale === "en" ? "Verified Proffera reputation" : "Verifierat rykte på Proffera"}</h2>
                </div>
                <p>
                  {locale === "en"
                    ? "Based only on approved verified reviews and completed work handled through Proffera."
                    : "Bygger endast på godkända verifierade omdömen och slutförda jobb som hanterats via Proffera."}
                </p>
                <dl className={styles.reputationGrid}>
                  <div className={styles.reputationStat}>
                    <dt className="text-xs font-black uppercase tracking-wide text-muted">{locale === "en" ? "Rating" : "Betyg"}</dt>
                    <dd className="mt-1 text-2xl font-black text-brand-deep">{reputation.verifiedReviews > 0 && reputation.rating > 0 ? `${ratingFormatter.format(reputation.rating)} / 5` : "—"}</dd>
                  </div>
                  <div className="rounded-card border border-brand/10 bg-white p-4">
                    <dt className="text-xs font-black uppercase tracking-wide text-muted">{locale === "en" ? "Verified reviews" : "Verifierade omdömen"}</dt>
                    <dd className="mt-1 text-2xl font-black text-brand-deep">{reputation.verifiedReviews}</dd>
                  </div>
                  <div className="rounded-card border border-brand/10 bg-white p-4">
                    <dt className="text-xs font-black uppercase tracking-wide text-muted">{locale === "en" ? "Completed jobs" : "Slutförda jobb"}</dt>
                    <dd className="mt-1 text-2xl font-black text-brand-deep">{reputation.completedJobs}</dd>
                  </div>
                </dl>
              </section>
            ) : null}

            {business.activityDescription ? (
              <section className={styles.section}>
                <p className={styles.sectionEyebrow}>{t.about}</p>
                <p lang="sv" className={styles.aboutText}>{business.activityDescription}</p>
              </section>
            ) : null}

            <section className={`${styles.section} border-line`}>
              <h2 className={styles.sectionTitle}>{t.contactTitle}</h2>
              {hasLockedContact ? <p className={styles.contactLead}>{t.contactLockedLead}</p> : null}
              <div className={styles.contactGrid}>
                {contactRows.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.key} className={`${styles.contactCard} rounded-card border-line bg-surface-subtle`}>
                      <div className={styles.contactLabel}><Icon aria-hidden="true" /> {item.label}</div>
                      <div className={styles.contactValue}>
                        {item.value ? (
                          item.href ? (
                            <a
                              href={item.href}
                              className="break-all text-brand underline-offset-4 hover:underline"
                              {...(item.external ? { target: "_blank", rel: "noreferrer" } : {})}
                            >
                              {item.value}
                            </a>
                          ) : item.value
                        ) : item.available ? (
                          <span className="inline-flex items-center gap-1.5 text-muted"><LockKeyhole className="h-4 w-4" /> {t.contactLocked}</span>
                        ) : (
                          <span className="text-muted">{t.contactUnavailable}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {extras.services.length ? (
              <section className={`${styles.section} border-line`}>
                <h2 className={styles.sectionTitle}>{t.services}</h2>
                <div className={styles.serviceTags}>
                  {extras.services.map((service) => (
                    <div key={service.slug} className={`${styles.serviceTag} rounded-control border-line bg-surface-subtle`}>
                      <strong>{directoryServiceLabel(service.slug, service.label, locale)}</strong>
                      <small>
                        {service.sourceType === "sni" ? t.serviceSni : service.confirmed ? t.serviceConfirmed : t.servicePublic}
                      </small>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {extras.serviceAreas.length ? (
              <section className="mt-10 border-t border-line pt-8">
                <h2 className={styles.sectionTitle}>{t.serviceAreas}</h2>
                <div className={styles.serviceAreaGrid}>
                  {extras.serviceAreas.map((area, index) => {
                    const areaLabel = area.serviceSlug
                      ? directoryServiceLabel(area.serviceSlug, area.serviceLabel, locale)
                      : t.generalArea;
                    return (
                      <div key={`${area.serviceSlug || "general"}-${area.radiusKm}-${index}`} className={`${styles.serviceAreaCard} rounded-card border-line bg-surface-subtle`}>
                        <strong>{areaLabel}</strong>
                        <span>{radiusFormatter.format(area.radiusKm)} km {t.radius}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <div className={styles.ctaGrid}>
              <section className={`${styles.quoteCard} rounded-panel bg-brand-soft`}>
                <FileText aria-hidden="true" />
                <h2>{t.quoteTitle}</h2>
                <p>{t.quoteLead}</p>
                <p>{t.quoteDisclosure}</p>
                <Link href={quoteHref} className={`${styles.primaryCta} rounded-control bg-brand text-white`}>
                  {t.quoteCta}<ArrowRight className="h-4 w-4" />
                </Link>
              </section>

              <section className={`${styles.similarCard} rounded-panel bg-brand-deep text-white`}>
                <Search aria-hidden="true" />
                <h2>{t.similarTitle}</h2>
                <p>{t.similarLead}</p>
                <Link href={similarHref} className={`${styles.inverseCta} rounded-control bg-white px-4 text-sm font-black text-brand-deep`}>
                  {t.similarCta}<ArrowRight className="h-4 w-4" />
                </Link>
              </section>
            </div>

            <section className="mt-10 border-t border-line pt-8">
              <h2 className={styles.sectionTitle}>{t.details}</h2>
              <dl className={styles.detailList}>
                {business.organizationNumber ? <div className="border-b border-line pb-4"><dt className="text-muted">{t.organizationNumber}</dt><dd className="mt-1 font-bold text-ink">{business.organizationNumber}</dd></div> : null}
                {business.legalForm ? <div className="border-b border-line pb-4"><dt className="text-muted">{t.legalForm}</dt><dd className="mt-1 font-bold text-ink">{business.legalForm}</dd></div> : null}
                {business.primarySniCode ? <div className="border-b border-line pb-4"><dt className="text-muted">{t.sniCode}</dt><dd className="mt-1 font-bold text-ink">{business.primarySniCode}{business.primarySniLabel ? ` – ${business.primarySniLabel}` : ""}</dd></div> : null}
                {business.city ? <div className="border-b border-line pb-4"><dt className="text-muted">{t.city}</dt><dd className="mt-1 font-bold text-ink">{business.city}</dd></div> : null}
                {business.municipality ? <div className="border-b border-line pb-4"><dt className="text-muted">{t.municipality}</dt><dd className="mt-1 font-bold text-ink">{business.municipality}</dd></div> : null}
              </dl>
            </section>

            <aside className="mt-8 rounded-card border border-line bg-surface-subtle p-5 text-sm leading-6 text-body">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
                <div>
                  <p className="font-black text-brand">{t.sourceTitle}</p>
                  <p className="mt-1">{t.sourceLead} {t.lastChecked}: {lastChecked}.</p>
                  <p className="mt-2">{profile.identity.ownershipState === "claimed" ? t.sourceOwnerClaimed : t.sourceOwner}</p>
                  {!media ? <p className="mt-2">{illustrativePhoto ? t.noImage : t.noMedia}</p> : null}
                </div>
              </div>
            </aside>
          </div>
        </article>
      </div>
    </main>
  );
}
