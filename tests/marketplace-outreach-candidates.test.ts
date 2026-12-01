import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getSql: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));

import { getMarketplaceOutreachCandidates } from "@/features/matching/marketplace-outreach-candidates";

const candidates = [
  { profileId: "profile-1", recipientEmail: "first@example.se" },
  { profileId: "profile-2", recipientEmail: "second@example.se" },
  { profileId: "profile-3", recipientEmail: "third@example.se" },
  { profileId: "profile-4", recipientEmail: "Approved@Example.se" },
];

describe("Marketplace outreach candidate policy", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps a lower-ranked approved recipient eligible before wave slot selection", async () => {
    mocks.getSql.mockReturnValue(vi.fn(async () => [{
      scope: "allowlist", paused: false, profile_id: "profile-4", email_normalized: "approved@example.se",
    }]));

    await expect(getMarketplaceOutreachCandidates("11111111-1111-4111-8111-111111111111", candidates))
      .resolves.toEqual([candidates[3]]);
  });

  it("returns no candidates while paused or held", async () => {
    const sql = vi.fn()
      .mockResolvedValueOnce([{ scope: "normal", paused: true, profile_id: null, email_normalized: null }])
      .mockResolvedValueOnce([{ scope: "held", paused: false, profile_id: null, email_normalized: null }]);
    mocks.getSql.mockReturnValue(sql);

    await expect(getMarketplaceOutreachCandidates("11111111-1111-4111-8111-111111111111", candidates))
      .resolves.toEqual([]);
    await expect(getMarketplaceOutreachCandidates("11111111-1111-4111-8111-111111111111", candidates))
      .resolves.toEqual([]);
  });

  it("fails closed if the policy row is absent", async () => {
    mocks.getSql.mockReturnValue(vi.fn(async () => []));
    await expect(getMarketplaceOutreachCandidates("11111111-1111-4111-8111-111111111111", candidates))
      .rejects.toThrow("marketplace_outreach_policy_missing");
  });
});
