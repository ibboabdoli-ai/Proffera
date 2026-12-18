import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { PublicDirectoryResults } from "@/components/company-directory/public-directory-results";
import { getDirectorySeoLanding, type DirectorySeoLanding } from "@/lib/company-directory-landing-seo";
import { normalizeDirectorySearchSort, searchPublishedCompanyDirectory } from "@/lib/company-directory-public-search";

export const dynamic = "force-dynamic";

const getCachedDirectorySeoLanding = cache(getDirectorySeoLanding);

type Props = {
  params: Promise<{ service: string; location: string }>;
  searchParams?: Promise<{ page?: string | string[]; sort?: string | string[] }>;
};

function firstParam(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

function landingHref(serviceSlug: string, locationSlug: string) {
  return `/hitta/${encodeURIComponent(serviceSlug)}/${encodeURIComponent(locationSlug)}`;
}

function localCleaningPilotCopy(landing: DirectorySeoLanding) {
  if (landing.serviceSlug !== "lokalvard" || landing.locationSlug !== "sodertalje") return null;
  return {
    title: "Hitta en städfirma i Södertälje",
    description: "Jämför städföretag i Södertälje och se deras företagsprofiler. Kontrollera tjänster, pris och om företaget tar uppdrag på din adress.",
    details: "Proffera listar företagsprofiler och utför inte städningen. En företagsadress visar inte var företaget tar uppdrag. Kolla med företaget vad som ingår, vad det kostar och om det har tid.",
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { service, location } = await params;
  const landing = await getCachedDirectorySeoLanding(service, location);
  if (!landing) return { robots: { index: false, follow: true } };

  const copy = localCleaningPilotCopy(landing);
  const title = copy?.title ?? `${landing.serviceLabel} i ${landing.location}`;
  const description = copy?.description ?? `Hitta publicerade företag för ${landing.serviceLabel.toLocaleLowerCase("sv-SE")} i ${landing.location}. Jämför företag och gå vidare till bokning, offert eller företagsprofil där det är tillgängligt.`;
  const canonical = landingHref(landing.serviceSlug, landing.locationSlug);

  return {
    title,
    description,
    alternates: { canonical },
    robots: { index: true, follow: true },
    openGraph: { title: `${title} | Proffera`, description, type: "website", url: canonical },
  };
}

export default async function DirectoryServiceLocationPage({ params, searchParams }: Props) {
  const [{ service, location }, query] = await Promise.all([params, searchParams]);
  const landing = await getCachedDirectorySeoLanding(service, location);
  if (!landing) notFound();

  const sort = normalizeDirectorySearchSort(firstParam(query?.sort), false);
  const search = await searchPublishedCompanyDirectory({
    service: landing.serviceSlug,
    location: landing.location,
    limit: 30,
    page: firstParam(query?.page),
    sort,
  });
  if (search.results.length === 0) notFound();

  const href = landingHref(landing.serviceSlug, landing.locationSlug);
  const copy = localCleaningPilotCopy(landing);
  const paginationBaseHref = sort === "name" ? `${href}?sort=name` : href;

  return (
    <main className="min-h-screen bg-canvas text-ink" lang="sv">
      <section className="border-b border-line bg-surface-subtle">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
          <p className="text-xs font-black uppercase tracking-[0.14em] text-brand">Hitta företag</p>
          <h1 className="mt-2 text-3xl font-black tracking-[-0.035em] sm:text-4xl">{copy?.title ?? `${landing.serviceLabel} i ${landing.location}`}</h1>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-muted sm:text-base">
            {copy?.description ?? `Hitta publicerade företag för ${landing.serviceLabel.toLocaleLowerCase("sv-SE")} i ${landing.location}. Endast publicerade företagsprofiler visas.`}
          </p>
          <a href="#foretag" className="mt-5 inline-flex min-h-10 items-center rounded-control border border-brand/25 bg-surface px-4 text-sm font-black text-brand transition hover:bg-brand-soft">
            {copy ? "Visa städföretag" : "Visa företag"}
          </a>
        </div>
      </section>
      <div id="foretag" className="mx-auto max-w-7xl scroll-mt-24 px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        <PublicDirectoryResults locale="sv" search={search} sort={sort} paginationBaseHref={paginationBaseHref} />
        {copy ? (
          <section aria-labelledby="jamfor-stadforetag" className="mt-8 max-w-3xl">
            <h2 id="jamfor-stadforetag" className="text-xl font-black text-ink">Innan du väljer städföretag</h2>
            <p className="mt-2 text-sm leading-6 text-muted sm:text-base">{copy.details}</p>
          </section>
        ) : null}
      </div>
    </main>
  );
}
