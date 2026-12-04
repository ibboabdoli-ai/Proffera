import { beforeEach, describe, expect, it, vi } from "vitest";

import { reviewFixture } from "@/lib/play-review-fixture";
import { POST as onboard } from "@/app/api/stripe/connect/onboard/route";
import { POST as checkout } from "@/app/api/stripe/checkout/route";
import { POST as upgrade } from "@/app/api/stripe/upgrade/route";
import { POST as portal } from "@/app/api/stripe/portal/route";
import { POST as createLink } from "@/app/api/dashboard/service-job-payments/route";
import { POST as pay } from "@/app/api/public/payments/checkout/route";
import { POST as upload } from "@/app/api/dashboard/gallery/upload/route";
import { GET as media } from "@/app/api/gallery/media/[id]/route";
import { updateGalleryItem } from "@/lib/website-gallery-db";
import { resolvePublicCustomDomain } from "@/lib/public-site-domain-routing";
import { ensureWorkspaceStripeConnectAccount, syncWorkspaceStripeConnectAccount } from "@/lib/workspace-payments-db";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), sql: vi.fn(), stripe: vi.fn(), put: vi.fn(), feature: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ put: mocks.put }));
vi.mock("@/lib/db/server", () => ({ getSql: () => mocks.sql }));
vi.mock("@/lib/workspace-access", () => ({
  getUserWorkspaceAccess: mocks.access,
  canManageWorkspaceSettings: () => true,
  canManageWorkspaceMembers: () => true,
}));
vi.mock("@/lib/workspace-entitlements", () => ({ hasWorkspaceFeature: mocks.feature }));
vi.mock("@/lib/workspace-feature-entitlement-db", () => ({ hasWorkspaceFeatureAccessForWorkspace: mocks.feature }));
vi.mock("@/lib/stripe", () => ({ getStripeClient: mocks.stripe }));
vi.mock("@/lib/workspace-billing", () => ({ syncWorkspaceSubscription: vi.fn() }));

const jobId = "57575757-0000-4000-8000-000000000001";
const otherWorkspace = "71717171-0000-4000-8000-000000000001";
const site = "https://example.test";
const post = (body?: BodyInit) => new Request(site, { method: "POST", body });

describe("external effects in the dedicated test workspace", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ ok: true, workspaceId: reviewFixture.workspaceId });
    mocks.feature.mockResolvedValue(true);
    mocks.sql.mockResolvedValue([]);
  });

  it("keeps live onboarding, digital billing and job payment link creation outside the fixture", async () => {
    const connect = await onboard(post());
    expect(connect.headers.get("location")).toContain("connect=preview");
    for (const route of [checkout, upgrade, portal]) {
      expect((await route(post(JSON.stringify({ planKey: "starter", workspaceId: otherWorkspace })))).status).toBe(403);
    }
    expect((await createLink(post(JSON.stringify({ jobId, workspaceId: otherWorkspace })))).status).toBe(403);
    await expect(ensureWorkspaceStripeConnectAccount(reviewFixture.workspaceId)).rejects.toThrow("test_workspace");
    await expect(syncWorkspaceStripeConnectAccount(reviewFixture.workspaceId)).resolves.toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.stripe).not.toHaveBeenCalled();
  });

  it("rejects checkout for a token belonging to the fixture even when an account was previously connected", async () => {
    mocks.sql.mockResolvedValueOnce([{ workspace_id: reviewFixture.workspaceId, status: "pending", charges_enabled: true, payouts_enabled: true }]);
    expect((await pay(post(new URLSearchParams({ token: "synthetic-token" })))).status).toBe(400);
    expect(mocks.stripe).not.toHaveBeenCalled();
  });

  it("lets a different tenant use the ordinary Stripe path even when the request claims the fixture ID", async () => {
    mocks.access.mockResolvedValueOnce({ ok: true, workspaceId: otherWorkspace });
    mocks.stripe.mockReturnValue(null);
    const result = await onboard(post(new URLSearchParams({ workspaceId: reviewFixture.workspaceId })));
    expect(result.headers.get("location")).toContain("connect=unconfigured");
    expect(mocks.stripe).toHaveBeenCalledOnce();
  });

  it("rejects uploads before reading the file, prevents publication, and never migrates fixture media to public Blob", async () => {
    const request = post();
    const parse = vi.spyOn(request, "formData");
    expect((await upload(request)).status).toBe(403);
    expect(parse).not.toHaveBeenCalled();
    await expect(updateGalleryItem(jobId, "publish")).resolves.toBe(false);
    expect(mocks.sql).not.toHaveBeenCalled();
    mocks.sql.mockResolvedValueOnce([{ workspace_id: reviewFixture.workspaceId, status: "published", storage_key: "database:old" }]);
    expect((await media(new Request(site), { params: Promise.resolve({ id: jobId }) })).status).toBe(404);
    expect(mocks.sql).toHaveBeenCalledTimes(1);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("never routes or marks a domain connected when its stored owner is the fixture", async () => {
    mocks.sql.mockResolvedValueOnce([{ workspace_id: reviewFixture.workspaceId, workspace_slug: "review", public_booking_slug: "review", custom_domain_status: "disconnected" }]);
    await expect(resolvePublicCustomDomain("booking.example.test")).resolves.toBeNull();
    expect(mocks.sql).toHaveBeenCalledTimes(1);
    expect(mocks.feature).not.toHaveBeenCalled();
  });
});
