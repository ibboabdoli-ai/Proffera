import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sql: vi.fn(), admin: vi.fn(), invalidate: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/server", () => ({ getSql: () => mocks.sql }));
vi.mock("@/lib/admin-authorization", () => ({ requireSuperAdmin: mocks.admin }));
vi.mock("@/lib/company-directory-public-cache", () => ({
  invalidatePublicDirectoryPublicProjectionByProfileId: mocks.invalidate,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

import { POST } from "@/app/api/quote-status/route";
import { confirmServiceArea } from "@/app/admin/marketplace/coverage";
import { sendQuoteNotice } from "@/features/email/quote-request-notice";
import { processQuoteNotifications, trackingHash } from "@/lib/quote-request-notifications";

const reference = "PRO-TEST2026-QA001";
const notice = {
  id: "11111111-1111-4111-8111-111111111111", kind: "admin" as const,
  reference, locale: "sv", service: "VVS", city: "Lund", recipient: "admin@example.test",
};
const mail = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mail);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("BREVO_API_KEY", "mock");
  vi.stubEnv("LEAD_FROM_EMAIL", "Proffera <sender@example.test>");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  mail.mockImplementation(async () => Response.json({ messageId: "receipt-1" }, { status: 201 }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("transactional quote notices", () => {
  it("includes the service, locality and protected admin link in one recipient's message", async () => {
    expect(await sendQuoteNotice(notice)).toEqual({ state: "accepted", messageId: "receipt-1" });
    const body = JSON.parse(mail.mock.calls[0][1].body);
    expect(body.to).toEqual([{ email: notice.recipient }]);
    expect(body.headers.idempotencyKey).toBe(notice.id);
    expect(body.textContent).toContain("VVS · Lund");
    expect(body.textContent).toContain("https://example.test/admin/marketplace?reference=" + reference);
    expect(body.textContent).not.toContain("/offertstatus");
  });

  it("does not deliver to real recipients or reuse the shared key in preview", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("PROFFERA_PREVIEW_EMAIL_RECIPIENT", "sink@example.test");
    vi.stubEnv("PROFFERA_PREVIEW_BREVO_API_KEY", "mock");
    expect((await sendQuoteNotice(notice)).state).toBe("retry");
    expect(mail).not.toHaveBeenCalled();
    vi.stubEnv("PROFFERA_PREVIEW_BREVO_API_KEY", "separate");
    await sendQuoteNotice(notice);
    const options = mail.mock.calls[0][1];
    expect(options.headers["api-key"]).toBe("separate");
    expect(JSON.parse(options.body).to[0].email).toBe("sink@example.test");
    expect(options.body).not.toContain(notice.recipient);
  });

  it.each([[400, "failed"], [429, "retry"], [500, "uncertain"], [408, "uncertain"]])(
    "classifies HTTP %s as %s", async (status, state) => {
      mail.mockResolvedValue(new Response("", { status: Number(status) }));
      expect((await sendQuoteNotice(notice)).state).toBe(state);
    },
  );

  it("treats a lost response and a missing provider receipt as uncertain", async () => {
    mail.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(Response.json({}));
    expect((await sendQuoteNotice(notice)).state).toBe("uncertain");
    expect((await sendQuoteNotice(notice)).state).toBe("uncertain");
  });

  it("saves only a hash for a customer and keeps the private key in a fragment", async () => {
    mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      ...notice, kind: "customer", eligible: true, attempts: 1, reference_id: reference,
      service_type: notice.service, locale: "en", recipient: "buyer@example.test",
    }]).mockResolvedValue([{ id: notice.id }]);
    expect(await processQuoteNotifications(reference)).toEqual({ ok: true, processed: 1 });
    const body = JSON.parse(mail.mock.calls[0][1].body);
    const token = body.textContent.match(/\/offertstatus#([a-f0-9]{64})/)[1];
    expect(body.subject).toContain("We received your request");
    expect(body.textContent).not.toMatch(/VVS|Lund|admin/);
    expect(mocks.sql.mock.calls[2][1]).toBe(trackingHash(token));
    expect(JSON.stringify(mocks.sql.mock.calls)).not.toContain(token);
    expect(mocks.sql.mock.calls[3][1]).toBe("accepted");
  });

  it("skips a no-longer eligible warning and never claims jobs in local development", async () => {
    vi.stubEnv("VERCEL_ENV", "development");
    await processQuoteNotifications();
    expect(mocks.sql).not.toHaveBeenCalled();
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      id: notice.id, kind: "no_offer", attempts: 1, eligible: false,
    }]).mockResolvedValue([{ id: notice.id }]);
    await processQuoteNotifications(reference);
    expect(mocks.sql.mock.calls[2][1]).toBe("skipped");
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("private quote status", () => {
  function request(token: string) {
    return new Request("https://example.test/api/quote-status", {
      method: "POST", headers: { authorization: "Bearer " + token },
    });
  }
  it("rejects a public reference or an absent, expired or unknown key", async () => {
    expect((await POST(request(reference))).status).toBe(404);
    expect(mocks.sql).not.toHaveBeenCalled();
    mocks.sql.mockResolvedValue([]);
    expect((await POST(request("a".repeat(64)))).status).toBe(404);
    expect(mocks.sql.mock.calls[0][1]).toBe(trackingHash("a".repeat(64)));
  });

  it.each([
    ["submitted", false, false, "received"], ["matched", false, true, "invited"],
    ["answered", true, true, "answered"], ["cancelled", true, true, "cancelled"],
  ])("returns minimal no-store status for %s", async (status, has_offer, invited, expected) => {
    mocks.sql.mockResolvedValue([{ status, has_offer, invited, reference_id: reference, locale: "sv",
      contact_email: "buyer@example.test" }]);
    const response = await POST(request("b".repeat(64)));
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ reference, locale: "sv", status: expected });
  });
});

describe("operator confirmation", () => {
  function input() {
    const data = new FormData();
    for (const [key, value] of Object.entries({
      profileId: notice.id, service: "vvs", radius: "25", evidence: "Company confirmed on 2026-12-14",
      verified: "yes", operation: "confirm",
    })) data.set(key, value);
    return data;
  }

  it.each(["confirm", "withdraw"])("invalidates the public profile after %s", async (operation) => {
    mocks.admin.mockResolvedValue({ userId: "operator" });
    mocks.sql.mockResolvedValueOnce([{ id: "audit" }]).mockResolvedValueOnce([]);
    const data = input();
    data.set("operation", operation);
    await expect(confirmServiceArea(data)).rejects.toThrow("coverage=saved");
    expect(mocks.invalidate).toHaveBeenCalledWith(notice.id);
    await expect(confirmServiceArea(data)).rejects.toThrow("coverage=blocked");
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
  });

  it("requires a super admin before processing the form", async () => {
    mocks.admin.mockRejectedValue(new Error("denied"));
    await expect(confirmServiceArea(input())).rejects.toThrow("denied");
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it.each([["verified", ""], ["evidence", ""], ["radius", "0"], ["radius", "301"], ["radius", "2.5"]])(
    "rejects invalid %s before touching coverage", async (key, value) => {
      mocks.admin.mockResolvedValue({ userId: "operator" });
      const data = input();
      data.set(key, value);
      await expect(confirmServiceArea(data)).rejects.toThrow("coverage=invalid");
      expect(mocks.sql).not.toHaveBeenCalled();
    },
  );
});
