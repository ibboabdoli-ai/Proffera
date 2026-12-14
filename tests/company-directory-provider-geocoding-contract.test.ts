import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPlatformAdmin: vi.fn(),
  getSql: vi.fn(),
  requireSuperAdmin: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/platform-admin", () => ({
  getPlatformAdmin: mocks.getPlatformAdmin,
}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));
vi.mock("@/lib/admin-authorization", () => ({
  requireSuperAdmin: mocks.requireSuperAdmin,
}));

import {
  DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH,
  geocodeDirectoryProviderPointsFromAdmin,
  geocodeDirectoryProviderPointsFromScheduler,
  getDirectoryGeocodingStatus,
} from "@/lib/company-directory-geocoding";
import { getDirectoryGeocodingSettings } from "@/lib/company-directory-geocoding-settings";

const correctedNoMatch = "lantmateriet_no_match_v4_2:registerenhet_v3:scb_workplace:no_reference";
const transientError = "lantmateriet_transient_error_v4_2";
const workplace = [{
  municipality: "Södertälje",
  visitingAddress: {
    addressLine: "Nya vägen 2",
    postalCode: "151 00",
    city: "Södertälje",
  },
}];

function queryText(strings: TemplateStringsArray) {
  return strings.join("?").replace(/\s+/g, " ").trim();
}

function statusRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_number: "5560000000",
    display_name: "Verifierad Leverantör AB",
    address_line1: "Registrerad väg 1",
    postal_code: "111 11",
    city: "Stockholm",
    municipality: "Stockholm",
    latitude: null,
    longitude: null,
    geocode_source: null,
    geocoded_at: "2026-09-28T04:00:00.000Z",
    scb_last_synced_at: "2026-09-28T05:00:00.000Z",
    scb_last_synced_token: "2026-09-28 05:00:00+00",
    scb_workplace_changed_at: "2026-09-28T03:00:00.000Z",
    scb_workplaces: workplace,
    scb_conflicts: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.getPlatformAdmin.mockReset();
  mocks.getSql.mockReset();
  mocks.requireSuperAdmin.mockReset();
  mocks.getPlatformAdmin.mockResolvedValue({ role: "super_admin" });
  mocks.requireSuperAdmin.mockResolvedValue({ role: "super_admin" });
  process.env.COMPANY_DIRECTORY_GEOCODING_ENABLED = "true";
  process.env.LANTMATERIET_ADDRESS_API_USERNAME = "test-user";
  process.env.LANTMATERIET_ADDRESS_API_PASSWORD = "test-password";
  process.env.LANTMATERIET_ADDRESS_API_BASE_URL =
    "https://api.lantmateriet.se/distribution/produkter/belagenhetsadress/v4.2";
});

describe("bounded provider-point geocoding", () => {
  it("skips the scheduled batch before database access when disabled or out of time", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "false");
    try {
      await expect(geocodeDirectoryProviderPointsFromScheduler(Date.now() + 40_000))
        .resolves.toEqual({ skipped: true, reason: "disabled" });
      vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
      await expect(geocodeDirectoryProviderPointsFromScheduler(Date.now() + 1_000))
        .resolves.toEqual({ skipped: true, reason: "insufficient_time" });
      expect(mocks.getSql).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses the existing run lock and records the capped scheduler batch without an admin session", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
    const sql = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ batch_size: 30, duration_seconds: 90 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "11111111-1111-4111-8111-111111111111" }])
      .mockResolvedValueOnce([{ ready: true }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 1, geocoded: 0, remaining: 1, needs_review: 0, unavailable: 0 }])
      .mockResolvedValueOnce([]);
    mocks.getSql.mockReturnValue(sql);
    try {
      await expect(geocodeDirectoryProviderPointsFromScheduler(Date.now() + 40_000))
        .resolves.toEqual({ skipped: true, reason: "already_running" });
      expect(sql).toHaveBeenCalledTimes(3);
      await expect(geocodeDirectoryProviderPointsFromScheduler(Date.now() + 40_000))
        .resolves.toEqual({ skipped: false, attempted: 0, geocoded: 0, noMatch: 0, errors: 0, remaining: 1, needsReview: 0 });
      expect(queryText(sql.mock.calls[5][0])).toContain("on conflict do nothing");
      expect(queryText(sql.mock.calls[7][0])).toContain("location_updated_at < now() - interval '1 day'");
      expect(sql.mock.calls[7].at(-1)).toBe(30);
      expect(sql.mock.calls[9][1]).toBe("completed");
      expect(mocks.getPlatformAdmin).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the existing schedule defaults if the settings table has yet to be migrated", async () => {
    mocks.getSql.mockReturnValue(vi.fn().mockRejectedValue({ code: "42P01" }));

    await expect(getDirectoryGeocodingSettings())
      .resolves.toEqual({ batchSize: 20, durationSeconds: 60, available: false });
  });

  it("uses the saved duration from the start of Directory sync before claiming a run", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
    const now = Date.now();
    const sql = vi.fn().mockResolvedValue([{ batch_size: 30, duration_seconds: 45 }]);
    mocks.getSql.mockReturnValue(sql);

    try {
      await expect(geocodeDirectoryProviderPointsFromScheduler(now + 100_000, now - 30_000))
        .resolves.toEqual({ skipped: true, reason: "insufficient_time" });
      expect(sql).toHaveBeenCalledTimes(1);
      expect(queryText(sql.mock.calls[0][0])).toContain("from company_directory_geocoding_settings");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("marks a scheduled address that exhausts the processing budget before closing the run", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
    const startedAt = Date.now();
    const deadlineAt = startedAt + 20_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = queryText(strings);
      if (query.includes("insert into company_directory_sync_runs")) {
        return [{ id: "11111111-1111-4111-8111-111111111112" }];
      }
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("from runnable_provider")) return [statusRow(), statusRow()];
      if (query.includes("with provider_state as")) {
        return [{ total: 2, geocoded: 0, remaining: 2, needs_review: 0, unavailable: 0 }];
      }
      if (query.includes("insert into company_directory_business_locations")) {
        expect(values).toContain(transientError);
      }
      return [];
    });
    mocks.getSql.mockReturnValue(sql);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      clock.mockReturnValue(startedAt + 7_000);
      throw new DOMException("Address lookup timed out", "TimeoutError");
    });

    try {
      await expect(geocodeDirectoryProviderPointsFromScheduler(deadlineAt))
        .resolves.toMatchObject({ skipped: false, attempted: 1, geocoded: 0, noMatch: 0, errors: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const updates = sql.mock.calls.filter(([query]) => queryText(query).includes("set status = ?, completed_at"));
      expect(updates).toHaveLength(1);
      expect(updates[0][1]).toBe("failed");
      const writes = sql.mock.calls.filter(([query]) => queryText(query).includes("insert into company_directory_business_locations"));
      expect(writes).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      clock.mockRestore();
    }
  });

  it("rechecks at most two old no-reference results and never accepts ambiguous matches on age", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
    const prefix = "lantmateriet_no_match_v4_2:registerenhet_v3:scb_workplace:";
    const rows = ["ambiguous_exact_match", "no_reference", "no_reference", "no_reference", "no_reference"]
      .map((reason, index) => statusRow({
        id: "11111111-1111-4111-8111-11111111111" + index,
        periodic_retry: index !== 1, geocode_source: prefix + reason,
      }));
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = queryText(strings);
      if (query.includes("insert into company_directory_business_locations")) {
        expect(values).not.toContain(rows[0].id);
      }
      if (query.includes("insert into company_directory_sync_runs")) return [{ id: rows[0].id }];
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("from runnable_provider")) {
        expect(query).toContain("location.geocoded_at < now() - interval '14 days'");
        expect(query).toContain("scb.last_synced_at >= now() - interval '7 days'");
        expect(query).toContain("order by periodic_retry asc");
        return rows;
      }
      return [];
    });
    mocks.getSql.mockReturnValue(sql);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    try {
      expect(await geocodeDirectoryProviderPointsFromScheduler(Date.now() + 55_000))
        .toMatchObject({ attempted: 2, geocoded: 0, noMatch: 2, errors: 0 });
      const writes = sql.mock.calls.filter(([query]) => queryText(query).includes("insert into company_directory_business_locations"));
      expect(writes.map((args) => args[1])).toEqual([rows[2].id, rows[3].id]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports provider-wide status through a database aggregate while preserving queue semantics", async () => {
    const queries: string[] = [];
    const malformedWorkplace = [{
      municipality: "Södertälje",
      visitingAddress: {
        addressLine: { toString: null },
        postalCode: "151 00",
        city: "Södertälje",
      },
    }];
    const rows = [
      statusRow({ latitude: 59.1955, longitude: 17.6253 }),
      statusRow({ organization_number: "5560000001" }),
      statusRow({ organization_number: "5560000002", geocode_source: correctedNoMatch }),
      statusRow({ organization_number: "5560000003", scb_workplaces: [] }),
      statusRow({ organization_number: "5560000004", scb_workplaces: malformedWorkplace }),
    ];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = queryText(strings);
      queries.push(query);
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("with provider_state as")) return rows;
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);

    const status = await getDirectoryGeocodingStatus();

    expect(status).toMatchObject({
      providerTotal: 5,
      geocoded: 1,
      remaining: 1,
      needsReview: 1,
      unavailable: 2,
    });
    const statusQuery = queries.find((query) => query.includes("with provider_state as")) ?? "";
    expect(statusQuery).toContain("count(*) filter");
    expect(statusQuery).toContain("has_current_coordinates");
    expect(statusQuery).toContain("workplaceChangedAt");
    expect(statusQuery).toContain("profile.publication_status = 'published'");
    expect(statusQuery).toContain("profile.organization_kind = 'juridical_person'");
    expect(statusQuery).toContain("relation.is_active = true");
    expect(statusQuery).toContain("relation.public_visible = true");
    expect(statusQuery).toContain("jsonb_typeof(scb.workplaces)");
    expect(statusQuery).toContain("jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'addressLine')");
    expect(statusQuery).not.toContain("profile.organization_number in");
  });

  it("treats coordinates older than the SCB workplace snapshot as pending geocoding", async () => {
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = queryText(strings);
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("with provider_state as")) {
        return [statusRow({
          latitude: 59.1955,
          longitude: 17.6253,
          geocoded_at: "2026-09-28T02:00:00.000Z",
          scb_last_synced_at: "2026-09-28T05:00:00.000Z",
          scb_workplace_changed_at: "2026-09-28T03:00:00.000Z",
        })];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);

    const status = await getDirectoryGeocodingStatus();

    expect(status).toMatchObject({
      providerTotal: 1,
      geocoded: 0,
      remaining: 1,
    });
  });

  it("keeps the write path super-admin-only, DB-bounded, provider-wide, and hard-capped at 100", async () => {
    const calls: Array<{ query: string; values: unknown[] }> = [];
    const candidates = [
      statusRow({ id: "11111111-1111-4111-8111-111111111101", organization_number: "5560000101" }),
      statusRow({ id: "11111111-1111-4111-8111-111111111102", organization_number: "5560000102" }),
      statusRow({ id: "11111111-1111-4111-8111-111111111103", organization_number: "5560000103" }),
      statusRow({ id: "11111111-1111-4111-8111-111111111104", organization_number: "5560000104" }),
      statusRow({ id: "11111111-1111-4111-8111-111111111105", organization_number: "5560000105" }),
    ];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = queryText(strings);
      calls.push({ query, values });
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text")) return candidates;
      if (query.startsWith("insert into company_directory_business_locations")) return [];
      if (query.includes("with provider_state as")) {
        return [{ total: 5, geocoded: 0, remaining: 5, needs_review: 0, unavailable: 0 }];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("temporary upstream failure"));

    const result = await geocodeDirectoryProviderPointsFromAdmin(101);

    expect(DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH).toBe(100);
    expect(mocks.getPlatformAdmin).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      attempted: 5,
      geocoded: 0,
      noMatch: 0,
      errors: 5,
      remaining: 5,
      needsReview: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const target = calls.find((call) => call.query.includes("profile.id::text"));
    expect(target?.query).toContain("profile.publication_status = 'published'");
    expect(target?.query).toContain("profile.is_active = true");
    expect(target?.query).toContain("profile.privacy_blocked = false");
    expect(target?.query).toContain("profile.organization_kind = 'juridical_person'");
    expect(target?.query).toContain("relation.is_active = true");
    expect(target?.query).toContain("relation.public_visible = true");
    expect(target?.query).toContain("workplaceChangedAt");
    expect(target?.query).toContain("scb.last_synced_at::text as scb_last_synced_token");
    expect(target?.query).toContain("scb_workplace_changed_at");
    expect(target?.query).toContain("jsonb_typeof(scb.workplaces)");
    expect(target?.query).toContain("jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'addressLine')");
    expect(target?.query).toContain("limit ?");
    expect(target?.values).toContain(DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH);
    expect(target?.query).not.toContain("profile.organization_number in");
  });

  it("marks transient upstream failures so fresh providers can rotate ahead on the next manual run", async () => {
    const calls: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = queryText(strings);
      calls.push({ query, values });
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text")) return [statusRow()];
      if (query.startsWith("insert into company_directory_business_locations")) return [];
      if (query.includes("with provider_state as")) {
        return [{ total: 1, geocoded: 0, remaining: 1, needs_review: 0, unavailable: 0 }];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("temporary upstream failure"));

    const result = await geocodeDirectoryProviderPointsFromAdmin(99);

    expect(result).toMatchObject({ attempted: 1, geocoded: 0, noMatch: 0, errors: 1, remaining: 1 });
    const target = calls.find((call) => call.query.includes("profile.id::text"));
    expect(target?.query).toContain("location.updated_at");
    expect(target?.values).toContain(transientError);
    const transientWrite = calls.find((call) =>
      call.query.startsWith("insert into company_directory_business_locations")
      && call.values.includes(transientError));
    expect(transientWrite).toBeDefined();
  });

  it("authorizes the review page before DB access and exposes current terminal plus non-runnable legacy no-match states", async () => {
    const { default: DirectoryGeocodingReviewPage } = await import(
      "@/app/admin/foretag/directory/search-preview/review/page"
    );

    mocks.requireSuperAdmin.mockRejectedValueOnce(new Error("forbidden"));
    mocks.getSql.mockReturnValue(vi.fn());
    await expect(DirectoryGeocodingReviewPage()).rejects.toThrow("forbidden");
    expect(mocks.getSql).not.toHaveBeenCalled();

    mocks.requireSuperAdmin.mockReset();
    mocks.requireSuperAdmin.mockResolvedValue({ role: "super_admin" });
    mocks.getSql.mockReset();
    const queries: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push({ query: queryText(strings), values });
      return [];
    });
    mocks.getSql.mockReturnValue(sql);

    await DirectoryGeocodingReviewPage();

    expect(mocks.requireSuperAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.getSql).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(1);
    const { query: reviewQuery, values } = queries[0];
    expect(reviewQuery).toContain("with review_state as");
    expect(reviewQuery).toContain("profile.publication_status = 'published'");
    expect(reviewQuery).toContain("profile.is_active = true");
    expect(reviewQuery).toContain("profile.privacy_blocked = false");
    expect(reviewQuery).toContain("profile.organization_kind = 'juridical_person'");
    expect(reviewQuery).toContain("relation.is_active = true");
    expect(reviewQuery).toContain("relation.public_visible = true");
    expect(reviewQuery).toContain("location.latitude is null or location.longitude is null");
    expect(reviewQuery).toContain("left join company_directory_scb_enrichment scb");
    expect(reviewQuery).toContain("jsonb_typeof(scb.workplaces)");
    expect(reviewQuery).toContain("geocode_source = 'lantmateriet_no_match_v4_2'");
    expect(reviewQuery).toContain("geocode_source like 'lantmateriet_no_match_v4_2:%'");
    expect(reviewQuery).toContain("geocode_source not like all(?::text[])");
    expect(reviewQuery).toContain("geocode_source = any(?::text[])");
    expect(reviewQuery).toContain("geocoded_at < nullif(scb_workplace_changed_at, '')::timestamptz");
    expect(values[0]).toEqual([
      "lantmateriet_no_match_v4_2:registerenhet_v2:scb_workplace:%",
      "lantmateriet_no_match_v4_2:registerenhet_v3:scb_workplace:%",
    ]);
    expect(values[1]).toEqual([
      "lantmateriet_no_match_v4_2:registerenhet_v2:scb_workplace:no_reference",
      "lantmateriet_no_match_v4_2:registerenhet_v2:scb_workplace:too_many_candidates",
    ]);
    expect(reviewQuery).toContain("having count(distinct address_key) > 1");
    expect(reviewQuery).toContain("as missing_contact");
    expect(reviewQuery).toContain("as check_municipality");
    expect(reviewQuery).toContain("as stale_point");
    expect(reviewQuery).not.toContain("profile.organization_number in");
  });
});
