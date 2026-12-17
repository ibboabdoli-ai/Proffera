import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DirectoryServiceLocationPage, { generateMetadata } from "@/app/hitta/[service]/[location]/page";
import type { PublishedDirectorySearchResponse } from "@/lib/company-directory-public-search";

const mocks = vi.hoisted(() => ({
  getLanding: vi.fn(),
  search: vi.fn(),
}));

vi.mock("@/lib/company-directory-landing-seo", () => ({ getDirectorySeoLanding: mocks.getLanding }));
vi.mock("@/lib/company-directory-public-search", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/company-directory-public-search")>(),
  searchPublishedCompanyDirectory: mocks.search,
}));

const landingPath = "/hitta/lokalvard/sodertalje";
const params = Promise.resolve({ service: "lokalvard", location: "sodertalje" });

function searchResult(page: number): PublishedDirectorySearchResponse {
  return {
    serviceQuery: "lokalvard",
    locationQuery: "Södertälje",
    serviceResolved: true,
    nearbyRequested: false,
    nearbyEnabled: false,
    radiusKm: 10,
    totalCount: 31,
    page,
    pageSize: 30,
    totalPages: 2,
    results: [{
      id: `company-${page}`,
      slug: `company-${page}`,
      companyName: `Sample Company ${page}`,
      categorySlug: "stadning",
      matchedServiceSlug: "lokalvard",
      matchedServiceLabel: "Städning / Lokalvård",
      activityDescription: "",
      addressLine1: "",
      postalCode: "151 00",
      city: "Södertälje",
      municipality: "Södertälje",
      qualityScore: 90,
      distanceKm: null,
      serviceAreaRadiusKm: null,
      servesNearbyLocation: false,
      claimedWorkspaceSlug: null,
      claimedServiceId: null,
      claimedServiceSlug: null,
      claimedBookingSlug: null,
      conversionMode: null,
      bookingAvailable: false,
    }],
  };
}

describe("public directory landing navigation", () => {
  beforeEach(() => {
    mocks.getLanding.mockReset().mockResolvedValue({
      serviceSlug: "lokalvard",
      serviceLabel: "Städning / Lokalvård",
      location: "Södertälje",
      locationSlug: "sodertalje",
      businessCount: 31,
    });
    mocks.search.mockReset().mockImplementation(({ page }) => Promise.resolve(searchResult(Number(page ?? 1))));
  });

  it("targets Södertälje cleaning intent without advertising jobs or changing the canonical", async () => {
    const metadata = await generateMetadata({ params });
    const html = renderToStaticMarkup(await DirectoryServiceLocationPage({ params }));

    expect(metadata.title).toBe("Hitta en städfirma i Södertälje");
    expect(metadata.description).toMatch(/Jämför städföretag i Södertälje/);
    expect(metadata.alternates).toEqual({ canonical: landingPath });
    expect(metadata.robots).toEqual({ index: true, follow: true });
    expect(html).toContain("Hitta en städfirma i Södertälje");
    expect(html).toContain("Visa städföretag");
    expect(html).toContain("Proffera listar företagsprofiler och utför inte städningen.");
    expect(html).toContain("En företagsadress visar inte var företaget tar uppdrag.");
  });

  it("does not apply the copy elsewhere or change missing-inventory indexability", async () => {
    const stockholm = { params: Promise.resolve({ service: "lokalvard", location: "stockholm" }) };
    mocks.getLanding.mockResolvedValueOnce({ serviceSlug: "lokalvard", serviceLabel: "Städning / Lokalvård", location: "Stockholm", locationSlug: "stockholm", businessCount: 3 });
    expect((await generateMetadata(stockholm)).title).toBe("Städning / Lokalvård i Stockholm");

    mocks.getLanding.mockResolvedValueOnce(null);
    expect(await generateMetadata(stockholm)).toEqual({ robots: { index: false, follow: true } });
  });

  it("takes users to the local results and keeps the next page on the landing", async () => {
    const html = renderToStaticMarkup(await DirectoryServiceLocationPage({ params }));

    expect(html).toContain('href="#foretag"');
    expect(html).toContain('id="foretag"');
    expect(html).toContain(`href="${landingPath}?page=2"`);
    expect(html).toContain('href="/fa-offert"');
    expect(html).not.toContain('/foretag/listad?service=');
  });

  it("loads the requested page with the same service, city and selected sort", async () => {
    const html = renderToStaticMarkup(await DirectoryServiceLocationPage({
      params,
      searchParams: Promise.resolve({ page: "2", sort: "name" }),
    }));

    expect(mocks.search).toHaveBeenCalledWith({
      service: "lokalvard", location: "Södertälje", limit: 30, page: "2", sort: "name",
    });
    expect(html).toContain("Sample Company 2");
    expect(html).toContain(`href="${landingPath}?sort=name"`);
    expect(html).toContain(`href="${landingPath}"`);
  });
});
