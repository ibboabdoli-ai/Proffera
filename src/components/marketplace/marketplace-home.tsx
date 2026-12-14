import Link from "next/link";
import { DM_Serif_Display } from "next/font/google";
import { ArrowRight, ArrowUpRight, CheckCircle2, Search, ShieldCheck, Smartphone, Store } from "lucide-react";

import { serviceCategoryPhoto } from "@/lib/service-category-photo";

import {
  directoryPaths,
} from "@/components/company-directory/public-directory-copy";
import { PublicDirectorySearchForm } from "@/components/company-directory/public-directory-search-form";
import { isAndroidEmbeddedApp } from "@/lib/android-embedded-request";
import type { PublicLocale } from "@/lib/public-locale";

import styles from "./marketplace-home.module.css";

const display = DM_Serif_Display({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-marketplace-display",
});

type ServiceShortcut = {
  shortLabel?: string;
  label: string;
  query: string | null;
};

type MarketplaceHomeCopy = {
  headline: [string, string, string];
  trust: string;
  stepsSummary: string;
  lead: string;
  androidInstall: string;
  categoriesTitle: string;
  categories: ServiceShortcut[];
  allServices: string;
  companiesTitle: string;
  companiesLead: string;
  allCompanies: string;
  howTitle: string;
  howLead: string;
  steps: Array<{ title: string; text: string }>;
  businessEyebrow: string;
  businessTitle: string;
  businessLead: string;
  businessCta: string;
  loginCta: string;
  sourcesEyebrow: string;
  sourcesLead: string;
  sourceOwner: string;
  sourceReviews: string;
};

const copy: Record<PublicLocale, MarketplaceHomeCopy> = {
  sv: {
    headline: ["Vad behöver", "du hjälp", "med?"],
    trust: "Verifierade företagsuppgifter",
    stepsSummary: "Boka tid · Begär offert · Se omdömen",
    lead: "Hitta företag, boka tid eller få offerter – gratis.",
    androidInstall: "Hämta Android-appen på Google Play",
    categoriesTitle: "Populära tjänster",
    categories: [
      { label: "Elektriker", query: "elinstallation" },
      { label: "VVS & rörmokare", shortLabel: "VVS", query: "vvs" },
      { label: "Städning", query: "lokalvard" },
      { label: "Flytt & transport", shortLabel: "Flytt", query: "flytthjalp" },
      { label: "Målare", query: "malning" },
      { label: "Snickare", query: "snickeri" },
      { label: "Trädgård", query: "tradgardshjalp" },
      { label: "Bygg & renovering", query: null },
      { label: "Kyla & värmepumpar", query: "varmepump" },
      { label: "Fler tjänster", query: null },
    ],
    allServices: "Visa alla",
    companiesTitle: "Företag nära dig",
    companiesLead: "Upptäck publicerade företag med verifierade grunduppgifter och riktig profilmedia när den finns.",
    allCompanies: "Se alla företag",
    howTitle: "Så fungerar Proffera",
    howLead: "Tre enkla steg från sökning till rätt företag.",
    steps: [
      { title: "Sök", text: "Skriv vad du behöver hjälp med och var jobbet ska utföras." },
      { title: "Jämför", text: "Se relevanta företag, tjänster och omdömen." },
      { title: "Välj", text: "Boka tid, begär offert eller öppna företagets profil." },
    ],
    businessEyebrow: "För företag",
    businessTitle: "Vill du få fler kunder via Proffera?",
    businessLead: "Hantera bokningar, offerter, kunder och jobb från samma arbetsyta.",
    businessCta: "För företag",
    loginCta: "Logga in",
    sourcesEyebrow: "Transparens först",
    sourcesLead: "Företagsinformation från tydligt identifierade källor.",
    sourceOwner: "Företagets uppgifter",
    sourceReviews: "Proffera-omdömen",
  },
  en: {
    headline: ["What do you", "need help", "with?"],
    trust: "Verified company details",
    stepsSummary: "Book an appointment · Request a quote · Read reviews",
    lead: "Find businesses, book an appointment or request quotes – free.",
    androidInstall: "Get the Android app on Google Play",
    categoriesTitle: "Popular services",
    categories: [
      { label: "Electrician", query: "elinstallation" },
      { label: "Plumber", query: "vvs" },
      { label: "Cleaning", query: "lokalvard" },
      { label: "Moving & transport", shortLabel: "Moving", query: "flytthjalp" },
      { label: "Painter", query: "malning" },
      { label: "Carpenter", query: "snickeri" },
      { label: "Gardening", query: "tradgardshjalp" },
      { label: "Building & renovation", query: null },
      { label: "Cooling & heat pumps", query: "varmepump" },
      { label: "More services", query: null },
    ],
    allServices: "View all",
    companiesTitle: "Businesses near you",
    companiesLead: "Discover published businesses with verified core details and real profile media where available.",
    allCompanies: "View all businesses",
    howTitle: "How Proffera works",
    howLead: "Three simple steps from search to the right business.",
    steps: [
      { title: "Search", text: "Enter what you need help with and where the work should be done." },
      { title: "Compare", text: "See relevant businesses, services and reviews." },
      { title: "Choose", text: "Book an appointment, request a quote or open the business profile." },
    ],
    businessEyebrow: "For businesses",
    businessTitle: "Want to win more customers through Proffera?",
    businessLead: "Manage bookings, quotes, customers and jobs from the same workspace.",
    businessCta: "For businesses",
    loginCta: "Log in",
    sourcesEyebrow: "Transparency first",
    sourcesLead: "Business information from clearly identified sources.",
    sourceOwner: "Business-provided details",
    sourceReviews: "Proffera reviews",
  },
};

const stepIcons = [Search, Store, CheckCircle2] as const;

export async function MarketplaceHome({ locale }: { locale: PublicLocale }) {
  const t = copy[locale];
  const insideAndroidApp = await isAndroidEmbeddedApp();
  const paths = directoryPaths[locale];
  const businessHref = locale === "en" ? "/en/for-business" : "/for-foretag";
  const loginHref = locale === "en" ? "/logga-in?lang=en" : "/logga-in?lang=sv";

  const serviceSuggestions = t.categories
    .filter((category) => category.query)
    .map((category) => category.label);


  return (
    <div className={`${styles.page} ${display.variable}`}>
      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <h1 className={styles.heroTitle}>
            {t.headline[0]}<br />{t.headline[1]} <em>{t.headline[2]}</em>
          </h1>
          <p className={styles.heroLead}>{t.lead}</p>
        </div>
        <div className={styles.marketplaceSearch}>
          <PublicDirectorySearchForm
            locale={locale}
            service=""
            serviceSuggestions={serviceSuggestions}
            tone="light"
            layout="home"
          />
        </div>
      </section>
      <p className={styles.trustRow}><ShieldCheck aria-hidden="true" />{t.trust}</p>

      <section id="populara-tjanster" className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2>{t.categoriesTitle}</h2>
          <Link href={paths.search} className={styles.textLink}>
            {t.allServices}<ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
        <div className={styles.serviceRail}>
          {t.categories.slice(0, 6).map((category) => {
            const photo = serviceCategoryPhoto(null, category.query);
            return (
              <Link
                key={category.label}
                href={`${paths.search}?service=${category.query}`}
                className={styles.serviceShortcut}
              >
                {photo ? (
                  // These small, local WebP assets are already sized for the tiles.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photo} alt="" decoding="async" />
                ) : null}
                <span>{category.shortLabel ?? category.label}</span>
              </Link>
            );
          })}
        </div>
        <div className={styles.otherServices}>
          {t.categories.slice(6).map(({ label, query }) => (
            <Link key={label} href={query ? `${paths.search}?service=${query}` : paths.search}>
              {label}
            </Link>
          ))}
        </div>
      </section>

      <section className={styles.companySection}>
        <div className={styles.sectionHeader}>
          <div>
            <h2>{t.companiesTitle}</h2>
            <p>{t.companiesLead}</p>
          </div>
          <Link href={paths.search} className={styles.textLink}>
            {t.allCompanies}<ArrowRight aria-hidden="true" />
          </Link>
        </div>

        <div className={styles.emptyState}>
          <p>{locale === "en"
            ? "Choose a service and enter an address or use your location to discover nearby verified businesses."
            : "Välj en tjänst och ange en adress eller använd din position för att hitta verifierade företag i närheten."}</p>
          <Link href={paths.search}>{t.allCompanies}<ArrowRight aria-hidden="true" /></Link>
        </div>
        {!insideAndroidApp && (
          <a
            className={`${styles.textLink} ${styles.installLink}`}
            href={`https://play.google.com/store/apps/details?id=se.proffera.app&hl=${locale}&gl=SE`}
          >
            <Smartphone aria-hidden="true" />{t.androidInstall}
          </a>
        )}
      </section>

      <section id="sa-fungerar" className={styles.howSection}>
        <div className={styles.howGrid}>
          <div>
            <h2>{t.howTitle}</h2>
            <p>{t.howLead}</p>
            <p>{t.stepsSummary}</p>
          </div>
          <div className={styles.steps}>
            {t.steps.map((step, index) => {
              const Icon = stepIcons[index];
              return (
                <article key={step.title} className={styles.step}>
                  <div className={styles.stepTop}>
                    <span>0{index + 1}</span>
                    <Icon aria-hidden="true" />
                  </div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className={styles.businessSection}>
        <div className={styles.businessCard}>
          <div className={styles.businessCopy}>
            <p className={styles.eyebrow}>{t.businessEyebrow}</p>
            <h2>{t.businessTitle}</h2>
            <p>{t.businessLead}</p>
            <div className={styles.businessActions}>
              <Link href={businessHref} className={styles.businessPrimary}>
                {t.businessCta}<ArrowRight aria-hidden="true" />
              </Link>
              <Link href={loginHref} className={styles.businessSecondary}>{t.loginCta}</Link>
            </div>
          </div>
          <div className={styles.businessVisual} aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/marketplace/hero-electrician.jpg" loading="lazy"
              alt=""
            />
          </div>
        </div>
      </section>

      <section className={styles.sourcesSection}>
        <div className={styles.sourcesGrid}>
          <div>
            <p className={styles.eyebrow}>{t.sourcesEyebrow}</p>
            <p className={styles.sourcesLead}>{t.sourcesLead}</p>
          </div>
          {["Bolagsverket", "SCB", t.sourceOwner, t.sourceReviews].map((source) => (
            <span key={source} className={styles.sourceItem}>
              <CheckCircle2 aria-hidden="true" />
              {source}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
