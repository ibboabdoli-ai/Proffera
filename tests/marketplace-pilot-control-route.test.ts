import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminForArea: vi.fn(),
  getSql: vi.fn(),
  persistQuoteRequestStatusChange: vi.fn(),
}));

vi.mock("@/lib/admin-authorization", () => ({ getAdminForArea: mocks.getAdminForArea }));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));
vi.mock("@/features/admin/quote-request-status", () => ({
  persistQuoteRequestStatusChange: mocks.persistQuoteRequestStatusChange,
}));

import { POST } from "@/app/api/admin/marketplace/pilot-control/route";

function request(action: string, origin = "https://proffera.test") {
  const form = new FormData();
  form.set("action", action);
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
});
