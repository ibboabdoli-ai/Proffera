import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

const mocks = vi.hoisted(() => ({ sql: vi.fn(), access: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: () => mocks.sql }));
vi.mock("@/lib/db/database-url", () => ({ resolveDatabaseUrl: () => "mock-database" }));
vi.mock("@/lib/auth-secret", () => ({ resolveCustomerPortalSecret: () => "unit-test-only" }));
vi.mock("@/lib/workspace-access", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/workspace-access")>(),
  getUserWorkspaceAccess: mocks.access,
}));

import { generateReviewLink } from "@/app/dashboard/bokningar/[id]/review-link-action";
import { cancelCustomerCalendarBooking, createCustomerCalendarToken, getCustomerCalendar, getCustomerCalendarBooking, verifyCustomerCalendarToken } from "./customer-calendar";
import { getRescheduleBooking, rescheduleCustomerBooking } from "./customer-booking-reschedule";
import { getAvailableRescheduleSlots } from "./customer-reschedule-slots";
import { canShowReviewLinkControl } from "./play-review-booking";
import type { WorkspaceAccessResult } from "./workspace-access";

const workspaceId = "8424c45c-fa2c-4a5c-920c-ed8f75b81272";
const customerId = "4b76a635-edcb-4df3-9d53-f71243906b7a";
const bookingId = "d198f569-fa03-47d9-b211-e6ab924443e2";
const manager = { ok: true, role: "owner", userId: "test-owner", workspaceId, workspaceName: "Test", workspaceSlug: "test", workspaceStatus: "active" } as const;

describe("synthetic booking access", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.sql.mockReset();
    mocks.access.mockReset().mockResolvedValue(manager);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each<WorkspaceAccessResult>([
    { ok: false, reason: "no_session" }, { ...manager, role: "staff" },
    { ...manager, role: "viewer" }, { ...manager, workspaceId: "another-workspace" },
  ])("rejects unauthorized sessions before reading the booking", async access => {
    mocks.access.mockResolvedValue(access);
    expect(await generateReviewLink()).toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it("only offers the control for the fixed booking on the production manager dashboard", async () => {
    expect(canShowReviewLinkControl(manager, bookingId, customerId)).toBe(true);
    expect(canShowReviewLinkControl(manager, "other", customerId)).toBe(false);
    expect(canShowReviewLinkControl(manager, bookingId, "other")).toBe(false);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(canShowReviewLinkControl(manager, bookingId, customerId)).toBe(false);
    expect(await generateReviewLink()).toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it("requires the live fixture relationship without contact details or an active archive", async () => {
    mocks.sql.mockResolvedValue([]);
    expect(await generateReviewLink()).toBeNull();
    const [query, ...values] = mocks.sql.mock.calls[0];
    expect(query.join("?")).toMatch(/join customers c on c.id = b.customer_id and c.workspace_id = b.workspace_id/);
    expect(query.join("?")).toContain("nullif(trim(c.email), '') is null and nullif(trim(c.phone), '') is null");
    expect(query.join("?")).toContain("archived.restored_at is null");
    expect(values).toEqual([workspaceId, customerId, bookingId]);
  });

  it("issues a time-limited, view-only link and denies mutation before any database call", async () => {
    mocks.sql.mockResolvedValue([{ id: bookingId }]);
    const link = await generateReviewLink();
    expect(link).toMatch(/^https:\/\/www\.proffera\.se\/mina-bokningar\/[\w-]+\.[\w-]{43}$/);
    const token = new URL(link!).pathname.split("/").pop()!;
    const [encoded, signature] = token.split(".");
    const legacySignature = createHmac("sha256", "unit-test-only").update(encoded).digest("base64url");
    expect(signature).not.toBe(legacySignature);
    expect(verifyCustomerCalendarToken(`${encoded}.${legacySignature}`, "view")).toBeNull();
    const payload = verifyCustomerCalendarToken(token, "view");
    expect(payload).toMatchObject({ workspaceId, customerId, readOnlyBookingId: bookingId });
    expect(payload!.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 86400);
    expect(verifyCustomerCalendarToken(token)).toBeNull();
    expect(verifyCustomerCalendarToken(token + "x", "view")).toBeNull();
    mocks.sql.mockClear();
    expect(await getRescheduleBooking(token, bookingId)).toBeNull();
    expect(await getAvailableRescheduleSlots(token, bookingId, "2027-01-02")).toEqual([]);
    expect((await rescheduleCustomerBooking(token, bookingId, "2027-01-02T10:00", "sv")).ok).toBe(false);
    expect((await cancelCustomerCalendarBooking(token, bookingId, "sv")).ok).toBe(false);
    expect(await getCustomerCalendarBooking(token, "another-booking")).toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
    mocks.sql.mockResolvedValueOnce([{ id: customerId, name: "Test" }]).mockResolvedValue([]);
    const calendar = await getCustomerCalendar(token);
    expect(calendar?.policy).toMatchObject({ customerCancelEnabled: false, customerRescheduleEnabled: false });
    const [query, ...values] = mocks.sql.mock.calls.at(-1)!;
    expect(query.join("?")).toContain("id = ?::uuid");
    expect(values).toEqual([customerId, workspaceId, bookingId, bookingId]);
  });

  it("preserves existing customer self-service tokens", () => {
    const legacyPayload = Buffer.from(JSON.stringify({ workspaceId, customerId, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    const legacySignature = createHmac("sha256", "unit-test-only").update(legacyPayload).digest("base64url");
    expect(verifyCustomerCalendarToken(`${legacyPayload}.${legacySignature}`)).toMatchObject({ workspaceId, customerId });
    const token = createCustomerCalendarToken({ workspaceId, customerId });
    expect(verifyCustomerCalendarToken(token)).toMatchObject({ workspaceId, customerId });
    expect(verifyCustomerCalendarToken(token)).not.toHaveProperty("readOnlyBookingId");
  });
});
