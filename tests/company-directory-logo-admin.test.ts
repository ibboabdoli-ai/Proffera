import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sql: vi.fn(),
  getPublicDirectoryBusiness: vi.fn(),
  discoverDirectoryLogo: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@/lib/db/server", () => ({ getSql: () => mocks.sql }));
vi.mock("@/lib/company-directory-engine", () => ({ getPublicDirectoryBusiness: mocks.getPublicDirectoryBusiness }));
vi.mock("@/lib/company-directory-logo-discovery", () => ({ discoverDirectoryLogo: mocks.discoverDirectoryLogo }));
vi.mock("@vercel/blob", () => ({ put: mocks.put, del: mocks.del }));

import { findDirectoryLogoCandidates, reviewDirectoryLogoCandidate } from "@/lib/company-directory-logo-admin";

const profileId = "e6782cf6-3456-4567-89ab-cdef12345678";
const candidateId = "e6782cf6-3456-4567-89ab-cdef12345679";
const profile = {
  id: profileId, public_slug: "example-ab", organization_number: "5590000001",
  legal_name: "Example AB", city: "Södertälje", website_url: "",
};
const candidate = {
  profile_id: profileId, public_slug: profile.public_slug, profile_version: "current", media_version: "pending-1",
};
const blobUrl = "https://example.public.blob.vercel-storage.com/directory/logo.png";

function reviewForm() {
  const form = new FormData();
  form.set("candidateId", candidateId);
  form.set("decision", "approve");
  form.set("rights", "owner_confirmed");
  form.set("rightsEvidence", "Owner approval, reference 123");
  form.set("confirmCompanyLogo", "on");
  form.set("logo", new File([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)], "logo.png"));
  return form;
}

describe("Company Directory logo review", () => {
  beforeEach(() => { vi.resetAllMocks(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("creates a private suggestion and records evidence without writing a public URL", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: candidateId }])
      .mockResolvedValueOnce([]).mockResolvedValueOnce([profile]).mockResolvedValueOnce([{ id: "audit" }])
      .mockResolvedValueOnce([]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue({ id: profileId });
    mocks.discoverDirectoryLogo.mockResolvedValue({
      evidenceUrl: "https://example.se/kontakt", imageUrl: "https://example.se/logo.png",
    });

    await expect(findDirectoryLogoCandidates("admin-id", false)).resolves.toEqual({
      status: "done", scanned: 1, proposed: 1, timeouts: 0,
    });
    const [query, ...values] = mocks.sql.mock.calls[4];
    expect(query.join("?")).toContain("insert into company_directory_media (profile_id, media_kind, source_type, source_url, attribution)");
    expect(query.join("?")).not.toContain("public_url");
    expect(values).toContain("https://example.se/kontakt");
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("requires documented rights before opening storage or uploading media", async () => {
    const form = reviewForm();
    form.delete("rightsEvidence");
    await expect(reviewDirectoryLogoCandidate("admin-id", form)).resolves.toEqual({ status: "invalid" });
    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("publishes approved bytes and records the rights and admin in the same SQL statement", async () => {
    mocks.sql.mockResolvedValueOnce([candidate]).mockResolvedValueOnce([{ id: "audit" }]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue({ id: profileId });
    mocks.put.mockResolvedValue({ url: blobUrl });

    await expect(reviewDirectoryLogoCandidate("admin-id", reviewForm())).resolves.toEqual({
      status: "published", profileId, slug: profile.public_slug,
    });
    expect(mocks.put).toHaveBeenCalledExactlyOnceWith(`directory/logos/${candidateId}.png`, expect.any(File), {
      access: "public", addRandomSuffix: true, contentType: "image/png",
    });
    const [query, ...values] = mocks.sql.mock.calls[1];
    expect(query.join("?")).toContain("media.publication_status = 'pending'");
    expect(query.join("?")).toContain("with eligible_profile as materialized");
    expect(query.join("?")).toContain("for update");
    expect(query.join("?")).toContain("media.updated_at::text = ?");
    expect(query.join("?")).toContain("insert into admin_audit_logs");
    expect(values).toEqual(expect.arrayContaining([blobUrl, "admin-id", "owner_confirmed", "Owner approval, reference 123"]));
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("rejects a stale public profile before uploading a blob", async () => {
    mocks.sql.mockResolvedValueOnce([candidate]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue(null);
    await expect(reviewDirectoryLogoCandidate("admin-id", reviewForm())).resolves.toEqual({ status: "stale" });
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("keeps the approved blob when the database committed before the response was lost", async () => {
    mocks.sql.mockResolvedValueOnce([candidate]).mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce([]).mockResolvedValueOnce([{ public_url: blobUrl, publication_status: "published", media_version: "next" }]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue({ id: profileId });
    mocks.put.mockResolvedValue({ url: blobUrl });

    await expect(reviewDirectoryLogoCandidate("admin-id", reviewForm())).resolves.toMatchObject({ status: "published" });
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("retires the pending version before removing a blob from an uncommitted attempt", async () => {
    mocks.sql.mockResolvedValueOnce([candidate]).mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce([]).mockResolvedValueOnce([{ public_url: "", publication_status: "pending", media_version: "pending-2" }]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue({ id: profileId });
    mocks.put.mockResolvedValue({ url: blobUrl });

    await expect(reviewDirectoryLogoCandidate("admin-id", reviewForm())).rejects.toThrow("response lost");
    expect(mocks.sql.mock.calls[2][0].join("?")).toContain("set updated_at = greatest(clock_timestamp()");
    expect(mocks.del).toHaveBeenCalledExactlyOnceWith(blobUrl);
  });

  it("requires the reviewer to confirm that the file belongs to this company", async () => {
    const form = reviewForm();
    form.delete("confirmCompanyLogo");
    await expect(reviewDirectoryLogoCandidate("admin-id", form)).resolves.toEqual({ status: "invalid" });
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("reclaims the losing upload after another review wins the database update", async () => {
    mocks.sql.mockResolvedValueOnce([candidate]).mockResolvedValueOnce([]);
    mocks.getPublicDirectoryBusiness.mockResolvedValue({ id: profileId });
    mocks.put.mockResolvedValue({ url: blobUrl });

    await expect(reviewDirectoryLogoCandidate("admin-id", reviewForm())).resolves.toEqual({ status: "stale" });
    expect(mocks.del).toHaveBeenCalledExactlyOnceWith(blobUrl);
  });
});
