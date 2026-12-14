import type { MetadataRoute } from "next";
import { headers } from "next/headers";

import { getPublicBusinessHub } from "@/lib/public-business-hub";
import { isIndexablePublicBusinessWorkspace } from "@/lib/public-business-seo";
import { marketingIndustrySlugs } from "@/lib/marketing-industry-pages";
import { marketingServiceSlugs } from "@/lib/marketing-service-pages";
import { primeViewIndexableAreaPages } from "@/lib/primeview-area-pages";
import { getMariaPublicSeoPolicy } from "@/lib/maria-public-seo-policy";
import { primeViewSite } from "@/lib/primeview-seo";
import { primeViewServicePages } from "@/lib/primeview-seo-pages";
import { getCachedPublicBusinessSitemapEntries } from "@/lib/public-read-cache";
import { localizedPublicRoutes } from "@/lib/public-locale";
import { resolvePublicCustomDomain } from "@/lib/public-site-domain-routing";
import { hostnameFromHostHeader, isMariaHost, isPlatformHost, isPrimeViewHost } from "@/lib/public-site-domains";
import { siteConfig } from "@/lib/site";

const swedishOnlyRoutes = [
  ...marketingServiceSlugs.map((slug) => `/tjanster/${slug}`),
  ...marketingIndustrySlugs.map((slug) => `/branscher/${slug}`),
];
const nonIndexableLocalizedRoutes = new Set([
  "/foretag/listad",
  "/anslut-foretag/registrera",
  "/anslut-foretag/tack",
]);
const indexableLocalizedPublicRoutes = localizedPublicRoutes.filter(
  (route) => !nonIndexableLocalizedRoutes.has(route.sv),
);
const primeViewRoutes = [
  "/",
  "/services",
  "/areas",
  "/gallery",
  "/privacy",
  ...primeViewServicePages.map(({ slug }) => `/services/${slug}`),
  ...primeViewIndexableAreaPages.map(({ slug }) => `/areas/${slug}`),
] as const;

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("host");

  // The public bridal portfolio has a one-page sitemap even with bookings off.
  if (isMariaHost(host)) return getMariaPublicSeoPolicy().sitemap;

  if (isPrimeViewHost(host)) {
    return primeViewRoutes.map((path) => ({
      url: new URL(path, primeViewSite.origin).toString(),
    }));
  }

  if (!isPlatformHost(host)) {
    const target = await resolvePublicCustomDomain(host);
    if (!target || target.publicHomeMode !== "website") return [];

    const hub = await getPublicBusinessHub(target.workspaceSlug);
    if (!hub || !isIndexablePublicBusinessWorkspace(hub.workspace)) return [];

    const hostname = hostnameFromHostHeader(host);
    const origin = `https://${hostname}`;
    return [
      { url: `${origin}/`, changeFrequency: "weekly" as const, priority: 1 },
      ...hub.services.map((service) => ({
        url: `${origin}/tjanster/${encodeURIComponent(service.publicSlug)}`,
        changeFrequency: "monthly" as const,
        priority: 0.9,
      })),
    ];
  }

  // Keep the Directory pilot static so sitemap requests do not query the
  // Directory database for profiles or eligible landings.
  const isCanonicalHost = hostnameFromHostHeader(host) === new URL(siteConfig.url).hostname;
  const publicBusinessEntries = await getCachedPublicBusinessSitemapEntries();
  const seenBusinesses = new Set<string>();
  const publicBusinessRoutes: MetadataRoute.Sitemap = [];

  for (const entry of publicBusinessEntries) {
    if (!seenBusinesses.has(entry.workspaceSlug)) {
      seenBusinesses.add(entry.workspaceSlug);
      publicBusinessRoutes.push({
        url: `${siteConfig.url}/foretag/${encodeURIComponent(entry.workspaceSlug)}`,
        changeFrequency: "weekly",
        priority: 0.75,
      });
    }
    if (entry.serviceSlug) {
      publicBusinessRoutes.push({
        url: `${siteConfig.url}/foretag/${encodeURIComponent(entry.workspaceSlug)}/tjanster/${encodeURIComponent(entry.serviceSlug)}`,
        changeFrequency: "monthly",
        priority: 0.7,
      });
    }
  }

  return [
    ...indexableLocalizedPublicRoutes.flatMap((route) => {
      const languages = { "sv-SE": `${siteConfig.url}${route.sv}`, en: `${siteConfig.url}${route.en}` };
      return [
        { url: languages["sv-SE"], changeFrequency: route.sv === "/" ? "weekly" as const : "monthly" as const, priority: route.sv === "/" ? 1 : 0.8, alternates: { languages } },
        { url: languages.en, changeFrequency: route.en === "/en" ? "weekly" as const : "monthly" as const, priority: route.en === "/en" ? 1 : 0.8, alternates: { languages } },
      ];
    }),
    ...swedishOnlyRoutes.map((route) => ({ url: `${siteConfig.url}${route}`, changeFrequency: "monthly" as const, priority: 0.8 })),
    ...(isCanonicalHost ? [{ url: `${siteConfig.url}${siteConfig.directorySeoPilotPath}` }] : []),
    ...publicBusinessRoutes,
  ];
}
