import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminForArea: vi.fn(),
  getSql: vi.fn(),
  cancelMarketplacePilotRequest: vi.fn(),
}));

vi.mock("@/lib/admin-authorization", () => ({
  getAdminForArea: mocks.getAdminForArea,
  requireSuperAdmin: vi.fn(),
}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));
vi.mock("@/features/admin/marketplace-pilot-cancellation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/features/admin/marketplace-pilot-cancellation")>(),
  cancelMarketplacePilotRequest: mocks.cancelMarketplacePilotRequest,
}));

import MarketplacePilotPage from "@/app/admin/marketplace/pilot/page";
import { POST } from "@/app/api/admin/marketplace/pilot-control/route";

function request(action: string, origin = "https://proffera.test") {
  const form = new FormData();
  form.set("action", action);
  if (action === "cancel") form.set("reference", "PRO-TEST-1234");
  return new Request("https://proffera.test/api/admin/marketplace/pilot-control", {
    method: "POST", headers: { origin }, body: form,
  });
}

describe("Marketplace pilot operator controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAdminForArea.mockResolvedValue({ role: "super_admin", userId: "owner" });
    mocks.getSql.mockReturnValue(vi.fn(async () => []));
  });

  it.each([
    { status: "cancelled", restricted: false, approve: false, release: false, retry: true },
    { status: "rejected", restricted: false, approve: false, release: false, retry: false },
    { status: "draft", restricted: true, approve: true, release: false, retry: false },
    { status: "submitted", restricted: false, approve: true, release: true, retry: false },
  ])("shows only applicable controls for a held $status request during a pause", async ({
    status, restricted, approve, release, retry,
  }) => {
    const reference = "PRO-TEST-1234";
    mocks.getSql.mockReturnValue(vi.fn()
      .mockResolvedValueOnce([{ paused: true }])
      .mockResolvedValueOnce([{
        reference_id: reference, status, marketplace_outreach_scope: "held", restricted_rematch: restricted,
      }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }]));
    const html = renderToStaticMarkup(await MarketplacePilotPage({ searchParams: Promise.resolve({ reference }) }));
    expect(html).toContain(reference);
    expect(html.includes('name="confirmOwnerApproval"')).toBe(approve);
    expect(html.includes('name="confirmOpenMatching"')).toBe(release);
    expect(html.includes("Försök återkalla inbjudningar igen")).toBe(retry);
  });

  it("rejects a non-super-admin before touching the database", async () => {
    mocks.getAdminForArea.mockResolvedValue({ role: "quote_admin", userId: "other" });
    const response = await POST(request("pause"));
    expect(response.status).toBe(403);
    expect(mocks.getSql).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin mutation before touching the database", async () => {
    const response = await POST(request("pause", "https://other.test"));
    expect(response.status).toBe(403);
    expect(mocks.getSql).not.toHaveBeenCalled();
  });

  it("pauses through the database control and redirects to operator status", async () => {
    const sql = vi.fn(async (...args: unknown[]) => { void args; return []; });
    mocks.getSql.mockReturnValue(sql);
    const response = await POST(request("pause"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("result=paused");
    expect(sql).toHaveBeenCalledTimes(1);
    expect((sql.mock.calls[0]?.[0] as readonly string[]).join(" ")).toContain("update marketplace_outreach_control");
  });

  it("pauses before trying to cancel and revoke a request", async () => {
    const quoteId = "11111111-1111-4111-8111-111111111111";
    const sql = vi.fn(async (...args: unknown[]) => {
      void args;
      if (sql.mock.calls.length === 1) return [{ id: quoteId, status: "submitted", marketplace_outreach_scope: "allowlist" }];
      return [];
    });
    mocks.getSql.mockReturnValue(sql);
    const response = await POST(request("cancel"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("result=cancelled");
    expect((sql.mock.calls[1]?.[0] as readonly string[]).join(" ")).toContain("update marketplace_outreach_control");
    expect(mocks.cancelMarketplacePilotRequest).toHaveBeenCalledWith({
      sql, adminUserId: "owner", requestId: quoteId,
    });
  });

  it("keeps restricted rematch generations out of normal release", async () => {
    const form = new FormData();
    form.set("action", "release");
    form.set("reference", "PRO-R-ABC123");
    form.set("confirmOpenMatching", "yes");
    const sql = vi.fn(async (...args: unknown[]) => {
      void args;
      if (sql.mock.calls.length === 1) return [{
        id: "11111111-1111-4111-8111-111111111111",
        status: "submitted", marketplace_outreach_scope: "held",
      }];
      return [{ released_count: 0 }];
    });
    mocks.getSql.mockReturnValue(sql);
    const response = await POST(new Request("https://proffera.test/api/admin/marketplace/pilot-control", {
      method: "POST", headers: { origin: "https://proffera.test" }, body: form,
    }));
    expect(response.headers.get("location")).toContain("result=not_released");
    const releaseQuery = (sql.mock.calls[1]?.[0] as readonly string[]).join(" ");
    expect(releaseQuery).toContain("marketplace_rematch_requests");
    expect(releaseQuery).toContain("source.marketplace_outreach_scope in ('held', 'allowlist')");
  });

  it("permits approval of a held draft rematch before worker activation", async () => {
    const form = new FormData();
    form.set("action", "allow");
    form.set("reference", "PRO-R-ABC123");
    form.set("profileId", "22222222-2222-4222-8222-222222222222");
    form.set("recipientEmail", "approved@example.se");
    form.set("confirmOwnerApproval", "yes");
    const sql = vi.fn(async (...args: unknown[]) => {
      void args;
      if (sql.mock.calls.length === 1) return [{
        id: "11111111-1111-4111-8111-111111111111",
        status: "draft", marketplace_outreach_scope: "held",
      }];
      return [{ approved_count: 1 }];
    });
    mocks.getSql.mockReturnValue(sql);
    const response = await POST(new Request("https://proffera.test/api/admin/marketplace/pilot-control", {
      method: "POST", headers: { origin: "https://proffera.test" }, body: form,
    }));
    expect(response.headers.get("location")).toContain("result=approved");
    const approvalQuery = (sql.mock.calls[1]?.[0] as readonly string[]).join(" ");
    expect(approvalQuery).toContain("status in ('draft', 'submitted'");
  });
});
