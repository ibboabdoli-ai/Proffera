import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { isAndroidEmbeddedRequest } from "@/lib/android-embedded-subscriptions";
import { getPublicNavigation } from "@/lib/public-locale";
import { proxy } from "@/proxy";
import { POST as checkout } from "@/app/api/stripe/checkout/route";
import { POST as upgrade } from "@/app/api/stripe/upgrade/route";
import { POST as portal } from "@/app/api/stripe/portal/route";
import { POST as confirmPrice } from "@/app/api/stripe/starter-full-price/route";
import { POST as servicePayment } from "@/app/api/public/payments/checkout/route";

const mocks = vi.hoisted(() => ({
  access: vi.fn(async () => ({ ok: false })),
  sql: vi.fn(),
  stripe: vi.fn(),
  confirm: vi.fn(),
  payment: vi.fn(),
  bind: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/workspace-access", () => ({ getUserWorkspaceAccess: mocks.access, canManageWorkspaceMembers: () => false }));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.sql }));
vi.mock("@/lib/stripe", () => ({ getStripeClient: mocks.stripe }));
vi.mock("@/lib/maria-starter-full-price", () => ({ acceptMariaStarterFullPrice: mocks.confirm }));
vi.mock("@/lib/workspace-service-job-payments", () => ({
  getPublicServiceJobPayment: mocks.payment, bindServiceJobCheckoutSession: mocks.bind,
}));

// WebSettings.getDefaultUserAgent on the emulator running se.proffera.app 1.0.1 (3).
const webView = "Mozilla/5.0 (Linux; Android 15; sdk_gphone64_x86_64 Build/AE3A.240806.043; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.219 Mobile Safari/537.36";
const chrome = "Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const origin = "https://www.proffera.se";

describe("Android embedded digital subscription boundary", () => {
  it("recognises the shipped WebView without depending on an optional package header", () => {
    expect(isAndroidEmbeddedRequest(new Headers({ "user-agent": webView }))).toBe(true);
    expect(isAndroidEmbeddedRequest(new Headers({ "x-requested-with": "se.proffera.app" }))).toBe(true);
    for (const agent of [chrome, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", ""]) {
      expect(isAndroidEmbeddedRequest(new Headers({ "user-agent": agent, "x-requested-with": "XMLHttpRequest" }))).toBe(false);
    }
  });

  it.each([
    ["checkout", checkout], ["upgrade", upgrade], ["portal", portal], ["starter-full-price", confirmPrice],
  ] as const)("blocks %s before reading the session, database or payment provider", async (path, handler) => {
    vi.clearAllMocks();
    for (const body of [JSON.stringify({ planKey: "starter" }), new URLSearchParams({ planKey: "starter" })]) {
      const result = await handler(new Request(origin + "/api/stripe/" + path, {
        method: "POST", headers: { origin, "user-agent": webView }, body,
      }));
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({ code: "consumption_only" });
      expect(result.headers.get("cache-control")).toContain("no-store");
    }
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.stripe).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();

    const normal = await handler(new Request(origin + "/api/stripe/" + path, {
      method: "POST", headers: { origin, "user-agent": chrome, "content-type": "application/json" },
      body: JSON.stringify({ planKey: "starter" }),
    }));
    expect(normal.status).toBe(403);
    expect((await normal.json()).code).toBeUndefined();
    expect(mocks.access).toHaveBeenCalledOnce();
  });

  it("keeps a physical service payment on the tenant's existing checkout path", async () => {
    const create = vi.fn(async () => ({ id: "fake-session", url: "https://example.test/physical" }));
    mocks.payment.mockResolvedValue({ id: "fake", currency: "sek", amountMinor: 50000, title: "Cleaning", status: "pending", accountReady: true, stripeAccountId: "fake-merchant" });
    mocks.stripe.mockReturnValue({ checkout: { sessions: { create } } });
    const result = await servicePayment(new Request(origin + "/api/public/payments/checkout", {
      method: "POST", headers: { "user-agent": webView }, body: new URLSearchParams({ token: "local-fixture" }),
    }));
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe("https://example.test/physical");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ mode: "payment", payment_intent_data: expect.objectContaining({ transfer_data: { destination: "fake-merchant" } }) }), expect.anything());
    expect(mocks.bind).toHaveBeenCalledWith("fake", "fake-session");
  });

  it.each(["/priser", "/en/pricing", "/demo", "/en/demo"])("handles direct and prefetched visits to %s per request", async (path) => {
    const embedded = await proxy(new NextRequest(origin + path, { headers: { "user-agent": webView, rsc: "1" } }));
    const destination = new URL(embedded.headers.get("location")!);
    expect(destination.pathname).toBe("/logga-in");
    expect(destination.searchParams.get("lang")).toBe(path.startsWith("/en/") ? "en" : null);
    expect(embedded.headers.get("cache-control")).toContain("no-store");
    expect(embedded.headers.get("vary")).toContain("User-Agent");
    const standalone = await proxy(new NextRequest(origin + path, { headers: { "user-agent": chrome } }));
    expect(standalone.headers.has("location")).toBe(false);
  });

  it.each(["/skapa-konto", "/en/create-account", "/foretag/listad", "/tjanster", "/logga-in"])("keeps %s accessible", async (path) => {
    const response = await proxy(new NextRequest(origin + path, { headers: { "user-agent": webView } }));
    expect(response.headers.has("location")).toBe(false);
  });

  it.each(["sv", "en"] as const)("keeps informational navigation without sales links (%s)", (locale) => {
    const normal = getPublicNavigation(locale).map((item) => item.href);
    const embedded = getPublicNavigation(locale, true).map((item) => item.href);
    expect(normal.length - embedded.length).toBe(2);
    expect(embedded).toContain(locale === "sv" ? "/tjanster" : "/en/services");
    expect(embedded).not.toContain(locale === "sv" ? "/priser" : "/en/pricing");
  });
});
