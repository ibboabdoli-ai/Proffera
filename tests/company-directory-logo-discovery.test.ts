import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { directoryLogoSourceHref, discoverDirectoryLogo } from "@/lib/company-directory-logo-discovery";

const company = {
  organizationNumber: "5590000001",
  legalName: "Example Elektriker AB",
  city: "Södertälje",
  website: "",
};

const site = "https://example-elektriker.se/";
const contact = `${site}kontakt`;
const logo = `${site}assets/logo.png`;
const fetchMock = vi.fn<typeof fetch>();

function envelope(data: object) {
  return Response.json({ success: true, data });
}

function homepage(markdown: string, links: string[] = []) {
  return envelope({
    metadata: { url: site, title: "Example Elektriker – Södertälje" }, markdown, links,
    branding: { images: { logo: "/assets/logo.png", favicon: "/favicon.ico" } },
  });
}

describe("Company Directory logo candidates", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("uses a first-party contact page to verify the company behind the site's declared logo", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ web: [{ url: "https://hitta.se/example" }, { url: site }] }));
    fetchMock.mockResolvedValueOnce(homepage("# Example Elektriker", ["https://other-company.se/contact", contact]));
    fetchMock.mockResolvedValueOnce(envelope({ metadata: { url: contact }, markdown: "**Organisationsnummer:** 559000-0001" }));

    await expect(discoverDirectoryLogo(company, "test-key", AbortSignal.timeout(1000))).resolves.toEqual({
      imageUrl: logo, evidenceUrl: contact,
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.firecrawl.dev/v2/search", "https://api.firecrawl.dev/v2/scrape", "https://api.firecrawl.dev/v2/scrape",
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body)).url).toBe(contact);
  });

  it.each([
    "Org.nr: 559000-0002",
    "559000-0001",
    "[Org.nr: 559000-0001](https://other-company.se/)",
    "Org.nr: 559000-000101",
  ])("rejects insufficient identity evidence: %s", async (markdown) => {
    fetchMock.mockResolvedValueOnce(homepage(markdown));

    await expect(discoverDirectoryLogo({ ...company, website: site }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
  });

  it("rejects a different final domain even when its text contains the number", async () => {
    fetchMock.mockResolvedValueOnce(envelope({
      metadata: { url: "https://other-company.se/" }, markdown: "Org.nr: 559000-0001",
      branding: { images: { logo } },
    }));
    await expect(discoverDirectoryLogo({ ...company, website: site }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
  });

  it("requires a logo and never uses a favicon as the company mark", async () => {
    fetchMock.mockResolvedValueOnce(envelope({
      metadata: { url: site, title: "Example Elektriker" }, markdown: "Org.nr: 559000-0001",
      branding: { images: { favicon: `${site}favicon.ico` } },
    }));
    await expect(discoverDirectoryLogo({ ...company, website: site }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
  });

  it("rejects shared website branding even when the business number appears on the page", async () => {
    fetchMock.mockResolvedValueOnce(envelope({
      metadata: { url: site, title: "Södertälje business listings" }, markdown: "Org.nr: 559000-0001",
      branding: { images: { logo } },
    }));
    await expect(discoverDirectoryLogo({ ...company, website: site }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
  });

  it("rejects an off-site logo even on a matching company website", async () => {
    fetchMock.mockResolvedValueOnce(envelope({
      metadata: { url: site, title: "Example Elektriker" }, markdown: "Org.nr: 559000-0001",
      branding: { images: { logo: "https://other-company.se/logo.png" } },
    }));
    await expect(discoverDirectoryLogo({ ...company, website: site }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
  });

  it("blocks personal-number-shaped identities before querying the provider", async () => {
    await expect(discoverDirectoryLogo({ ...company, organizationNumber: "8001010000" }, "test-key", AbortSignal.timeout(1000))).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["https://127.0.0.1/logo.png", "https://[::1]/logo.png", "https://example.se/logo?secret=1", "javascript:alert(1)"])(
    "omits an unsafe review link: %s", (url) => expect(directoryLogoSourceHref(url)).toBeUndefined(),
  );
});
