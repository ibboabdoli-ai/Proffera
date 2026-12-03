import "server-only";

import { isIP } from "node:net";

import { isBolagsverketJuridicalOrganizationNumber } from "@/lib/bolagsverket-api-policy";

const FIRECRAWL_API = "https://api.firecrawl.dev/v2";
const MAX_SITES = 2;
const DIRECTORY_DOMAINS = [
  "allabolag.se", "bokadirekt.se", "bolagsfakta.se", "brabyggfirmor.se", "facebook.com",
  "hitta.se", "instagram.com", "kundernas.se", "linkedin.com", "merinfo.se", "proffera.se",
  "prospektly.se", "ratsit.se", "reco.se", "starkabolag.se", "syna.se", "yayo.se",
];

type SearchResponse = { data?: { web?: { url?: unknown }[] } };
type ScrapeResponse = {
  data?: {
    markdown?: unknown;
    links?: unknown;
    branding?: { images?: { logo?: unknown }; logo?: unknown };
    metadata?: { sourceURL?: unknown; url?: unknown; statusCode?: number; title?: unknown };
  };
};

export type DirectoryLogoCompany = {
  organizationNumber: string;
  legalName: string;
  city: string;
  website: string;
};

function safeHttpsUrl(value: unknown, base?: URL) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  try {
    const url = new URL(value, base);
    const host = url.hostname.replace(/\.$/, "");
    if (
      url.protocol !== "https:" || url.username || url.password || url.port || url.search
      || !host.includes(".") || isIP(host) || /\.(?:localhost|local|internal|test|invalid|example)$/.test(host)
    ) return null;
    url.hash = "";
    return url.href.length <= 2000 ? url : null;
  } catch {
    return null;
  }
}

export function directoryLogoSourceHref(value: unknown) {
  return safeHttpsUrl(value)?.href;
}

function siteHost(url: URL) {
  return url.hostname.replace(/\.$/, "").replace(/^www\./, "");
}

function companySite(value: unknown) {
  const url = safeHttpsUrl(value);
  if (!url || DIRECTORY_DOMAINS.some((domain) => siteHost(url) === domain || siteHost(url).endsWith(`.${domain}`))) {
    return null;
  }
  return url;
}

function brandText(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function companyBrandMatches(name: string, data: ScrapeResponse["data"]) {
  const companyBrand = brandText(name).replace(/\s+(?:ab|aktiebolag|hb|kb)$/, "");
  if (companyBrand.length < 3) return false;
  const title = typeof data?.metadata?.title === "string" ? data.metadata.title : "";
  const heading = typeof data?.markdown === "string" ? data.markdown.match(/^#\s+([^\n]+)/m)?.[1] ?? "" : "";
  return [title, heading].some((text) => (" " + brandText(text) + " ").includes(" " + companyBrand + " "));
}

function showsOrganizationNumber(markdown: unknown, number: string) {
  if (typeof markdown !== "string") return false;
  // Links, images and their alt text do not identify the operator of a website.
  const text = markdown.replace(/!?\[[^\]]*\]\([^\n]*?\)/g, " ").replace(/[*_`]/g, "");
  const printedNumber = `${number.slice(0, 6)}[-– \\u00a0]?${number.slice(6)}`;
  return new RegExp(`(?:org(?:anisations)?\\.?\\s*(?:nr\\.?|nummer)|company registration(?: number)?)\\s*[:.]?\\s*${printedNumber}(?![0-9])|vat(?: number)?\\s*[:.]?\\s*SE${printedNumber}01(?![0-9])`, "iu").test(text);
}

async function requestFirecrawl<T>(endpoint: "search" | "scrape", body: object, key: string, signal: AbortSignal) {
  const response = await fetch(`${FIRECRAWL_API}/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(7_000)]),
    cache: "no-store",
    redirect: "error",
  });
  if (endpoint === "scrape" && [404, 408, 422].includes(response.status)) return null;
  if (!response.ok) throw new Error("Logo discovery provider request failed");
  const result = await response.json() as { success?: boolean } & T;
  if (result?.success !== true) throw new Error("Logo discovery provider returned no result");
  return result;
}

async function scrapeCompanyPage(url: URL, formats: string[], key: string, signal: AbortSignal) {
  const result = await requestFirecrawl<ScrapeResponse>("scrape", {
    url: url.href,
    formats,
    onlyMainContent: false,
    timeout: 6_000,
  }, key, signal);
  const data = result?.data;
  const finalUrl = companySite(data?.metadata?.url ?? data?.metadata?.sourceURL);
  if (!finalUrl || siteHost(url) !== siteHost(finalUrl) || (data?.metadata?.statusCode ?? 200) >= 400) return null;
  return { data, url: finalUrl };
}

export async function discoverDirectoryLogo(company: DirectoryLogoCompany, key: string, signal: AbortSignal) {
  const organizationNumber = company.organizationNumber;
  if (!/^[0-9]{10}$/.test(organizationNumber) || !isBolagsverketJuridicalOrganizationNumber(organizationNumber)) return null;

  const name = company.legalName.replace(/[^\p{L}\p{N} &.'-]/gu, " ").trim().slice(0, 120);
  if (!name) return null;
  const city = company.city.replace(/[^\p{L}\p{N} -]/gu, " ").trim().slice(0, 60);
  const knownSite = companySite(company.website);
  let sites: URL[];
  if (knownSite) {
    sites = [knownSite];
  } else {
    const response = await requestFirecrawl<SearchResponse>("search", {
      query: `"${name}" ${city} webbplats`,
      country: "SE",
      limit: 6,
      excludeDomains: DIRECTORY_DOMAINS,
      sources: [{ type: "web" }],
      timeout: 6_000,
    }, key, signal);
    const domains = new Map<string, URL>();
    for (const result of response?.data?.web ?? []) {
      const url = companySite(result.url);
      if (url && !domains.has(siteHost(url))) domains.set(siteHost(url), url);
    }
    sites = [...domains.values()].slice(0, MAX_SITES);
  }

  for (const site of sites) {
    const page = await scrapeCompanyPage(new URL(site.origin), ["branding", "markdown", "links"], key, signal);
    if (!page || !companyBrandMatches(name, page.data)) continue;
    const image = safeHttpsUrl(page.data?.branding?.images?.logo ?? page.data?.branding?.logo, page.url);
    if (!image || siteHost(image) !== siteHost(page.url)) continue;
    if (showsOrganizationNumber(page.data?.markdown, organizationNumber)) {
      return { imageUrl: image.href, evidenceUrl: page.url.href };
    }

    const links: unknown[] = Array.isArray(page.data?.links) ? page.data.links : [];
    const contact = links.map((link) => safeHttpsUrl(link, page.url)).find((link) =>
      link && siteHost(link) === siteHost(page.url) && /\/(kontakt|contact|om-oss|about)(?:\/|$)/i.test(link.pathname),
    );
    if (!contact) continue;
    const evidence = await scrapeCompanyPage(contact, ["markdown"], key, signal);
    if (evidence && showsOrganizationNumber(evidence.data?.markdown, organizationNumber)) {
      return { imageUrl: image.href, evidenceUrl: evidence.url.href };
    }
  }
  return null;
}
