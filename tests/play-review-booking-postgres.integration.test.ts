import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { applyCanonicalProfferaMigrations } from "./helpers/postgres-canonical-schema";

const bridge = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: () => ({ query: bridge.query }) }));
vi.mock("@/lib/db/database-url", () => ({ resolveDatabaseUrl: () => "isolated-review-database" }));
vi.mock("@/lib/auth-secret", () => ({ resolveCustomerPortalSecret: () => "integration-test-only" }));
vi.mock("@/features/email/booking-change-email", () => ({
  sendBookingChangeEmails: () => { throw new Error("Unexpected notification"); },
}));

import { createCustomerCalendarToken, cancelCustomerCalendarBooking, getCustomerCalendar } from "@/lib/customer-calendar";
import { getRescheduleBooking, rescheduleCustomerBooking } from "@/lib/customer-booking-reschedule";
import { getAvailableRescheduleSlots, getUpcomingRescheduleDays } from "@/lib/customer-reschedule-slots";
import { resetPlayReviewBooking } from "@/lib/play-review-booking";
import { reviewFixture } from "@/lib/play-review-fixture";

const run = process.env.GITHUB_ACTIONS === "true" || process.env.PROFFERA_POSTGRES_INTEGRATION === "1";
const { bookingId, customerId, workspaceId } = reviewFixture;
const manager = { ok: true, role: "owner", userId: "test-owner", workspaceId, workspaceName: "Test", workspaceSlug: "test", workspaceStatus: "active" } as const;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

describe.skipIf(!run)("isolated PostgreSQL review booking lifecycle", () => {
  const container = `proffera-review-${randomUUID()}`;
  const decoy = randomUUID();
  let pool: Pool;
  let token: string;

  beforeAll(async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    docker("run", "--rm", "-d", "--name", container, "-e", "POSTGRES_PASSWORD=test", "-p", "127.0.0.1::5432", "postgis/postgis:16-3.5-alpine");
    const port = docker("port", container, "5432/tcp").match(/:(\d+)/)?.[1];
    if (!port) throw new Error("Missing isolated PostgreSQL port");
    const connectionString = `postgres://postgres:test@127.0.0.1:${port}/postgres`;
    pool = new Pool({ connectionString });
    for (let attempt = 0; ; attempt++) {
      try { await pool.query("select 1"); break; } catch (error) {
        if (attempt === 79) throw error;
        await delay(500);
      }
    }
    const schema = new Client({ connectionString });
    await schema.connect();
    try { await applyCanonicalProfferaMigrations(schema); } finally { await schema.end(); }
    bridge.query.mockImplementation(async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows);
    await pool.query("insert into workspaces(id, slug, name, status) values ($1,'review-test','Review test','active')", [workspaceId]);
    await pool.query("insert into customers(id,workspace_id,name) values ($1,$2,'Synthetic')", [customerId, workspaceId]);
    await pool.query(`
      insert into bookings(id,customer_id,workspace_id,title,status,source,starts_at,ends_at)
      select row.id, $3::uuid, $4, 'Test', 'requested', 'dashboard_manual',
             ((now() at time zone 'Europe/Stockholm')::date + row.days + time '11:00') at time zone 'Europe/Stockholm',
             ((now() at time zone 'Europe/Stockholm')::date + row.days + time '12:00') at time zone 'Europe/Stockholm'
      from (values ($1::uuid, 20), ($2::uuid, 2)) as row(id, days)
    `, [bookingId, decoy, customerId, workspaceId]);
    token = createCustomerCalendarToken({ workspaceId, customerId, reviewBookingId: bookingId });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    try { docker("rm", "-f", container); } finally { vi.unstubAllEnvs(); }
  });

  it("moves only the fixture, serializes retries, cancels and restores it without delivery or job events", async () => {
    const decoyBefore = (await pool.query("select * from bookings where id=$1", [decoy])).rows[0];
    const calendar = await getCustomerCalendar(token);
    expect(calendar?.upcoming.map(booking => booking.id)).toEqual([bookingId]);
    const revision = calendar!.upcoming[0].revision!;
    const days = getUpcomingRescheduleDays("Europe/Stockholm");
    const [slot] = await getAvailableRescheduleSlots(token, bookingId, days[1].date);
    expect(slot).toBeDefined();
    const blockedLocal = (await pool.query("select to_char(starts_at at time zone 'Europe/Stockholm','YYYY-MM-DD\"T\"HH24:MI') as t from bookings where id=$1", [decoy])).rows[0].t as string;
    expect(await getAvailableRescheduleSlots(token, bookingId, blockedLocal.slice(0, 10))).toEqual([]);
    expect((await rescheduleCustomerBooking(token, bookingId, blockedLocal, "sv", revision)).ok).toBe(false);
    const moves = await Promise.all([0, 1].map(() => rescheduleCustomerBooking(token, bookingId, slot.startsAtLocal, "sv", revision)));
    expect(moves.filter(move => move.ok)).toHaveLength(1);
    const moved = await getRescheduleBooking(token, bookingId);
    expect(Date.parse(moved!.endsAt) - Date.parse(moved!.startsAt)).toBe(3_600_000);
    expect((await cancelCustomerCalendarBooking(token, bookingId, "sv", revision)).ok).toBe(false);
    expect((await cancelCustomerCalendarBooking(token, bookingId, "sv", moved!.revision)).ok).toBe(true);
    expect((await getCustomerCalendar(token))?.history.map(booking => booking.status)).toEqual(["cancelled"]);
    expect(await resetPlayReviewBooking(manager)).toBe(true);
    expect(await resetPlayReviewBooking(manager)).toBe(false);
    expect((await getCustomerCalendar(token))?.upcoming[0].status).toBe("requested");
    expect((await pool.query("select * from bookings where id=$1", [decoy])).rows[0]).toEqual(decoyBefore);
    expect((await pool.query("select count(*)::int as n from bookings where workspace_id = $1", [workspaceId])).rows[0].n).toBe(2);
    for (const table of ["customer_events", "workspace_service_jobs", "booking_reminder_deliveries"]) {
      expect((await pool.query(`select count(*)::int as n from ${table} where workspace_id::text = $1`, [workspaceId])).rows[0].n).toBe(0);
    }
    const current = (await getCustomerCalendar(token))!.upcoming[0];
    await pool.query("update customers set email='synthetic@example.invalid' where id=$1", [customerId]);
    expect(await getCustomerCalendar(token)).toBeNull();
    expect((await cancelCustomerCalendarBooking(token, bookingId, "sv", current.revision)).ok).toBe(false);
  });
});
