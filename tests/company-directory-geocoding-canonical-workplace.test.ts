import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPlatformAdmin: vi.fn(),
  getSql: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/platform-admin", () => ({
  getPlatformAdmin: mocks.getPlatformAdmin,
}));
vi.mock("@/lib/db/server", () => ({
  getSql: mocks.getSql,
}));

import {
  buildDirectoryGeocodingNoMatchSource,
  geocodeDirectoryPilotFromAdmin,
  geocodeDirectoryProviderPointsFromScheduler,
  selectDirectoryGeocodingAddress,
  shouldRetryDirectoryNoMatchAfterRegisterUnitFix,
} from "@/lib/company-directory-geocoding";

const PROFILE_ID = "11111111-1111-4111-8111-111111111111";
const ORGANIZATION_NUMBER = "5563115707";
const VERIFIED_SOURCE = "lantmateriet_belagenhetsadress_v4_2";
const LEGACY_NO_MATCH = "lantmateriet_no_match_v4_2:no_reference";
const OLD_SCB_NO_MATCH = "lantmateriet_no_match_v4_2:scb_workplace:no_reference";
const REGISTER_UNIT_V1_NO_MATCH = "lantmateriet_no_match_v4_2:registerenhet_v1:scb_workplace:no_reference";
const REGISTER_UNIT_V2_NO_MATCH = "lantmateriet_no_match_v4_2:registerenhet_v2:scb_workplace:no_reference";
const CORRECTED_NO_MATCH = "lantmateriet_no_match_v4_2:registerenhet_v3:scb_workplace:no_reference";
const REGISTER_UNIT_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_REGISTER_UNIT_ID = "22222222-2222-4222-8222-222222222223";
const ADDRESS_ID = "33333333-3333-4333-8333-333333333333";

const profileAddress = {
  addressLine1: "Gamla vägen 1",
  postalCode: "111 11",
  city: "Stockholm",
  municipality: "Stockholm",
};

const singleScbWorkplace = [{
  cfarNumber: "12345678",
  municipality: "Södertälje",
  visitingAddress: {
    addressLine: "NYA VÄGEN 2",
    postalCode: "151 00",
    city: "SÖDERTÄLJE",
  },
}];

function normalizeQuery(strings: TemplateStringsArray) {
  return strings.join("?").replace(/\s+/g, " ").trim();
}

function pilotRow(source: string, latitude: number | null = null, longitude: number | null = null) {
  return {
    id: PROFILE_ID,
    organization_number: ORGANIZATION_NUMBER,
    display_name: "Canonical Geocode AB",
    address_line1: profileAddress.addressLine1,
    postal_code: profileAddress.postalCode,
    city: profileAddress.city,
    municipality: profileAddress.municipality,
    latitude,
    longitude,
    geocode_source: source,
    geocoded_at: latitude === null ? null : "2026-09-28T04:00:00.000Z",
    scb_last_synced_at: "2026-09-28T05:00:00.000Z",
    scb_last_synced_token: "2026-09-28 05:00:00+00",
    scb_workplace_changed_at: "2026-09-28T03:00:00.000Z",
    scb_workplaces: singleScbWorkplace,
    scb_conflicts: [],
  };
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function exactDirectoryAddressFeature() {
  return {
    type: "Feature",
    id: ADDRESS_ID,
    geometry: { type: "Point", coordinates: [674000, 6580000] },
    properties: {
      objektidentitet: ADDRESS_ID,
      registerenhetsreferens: [
        { objektidentitet: REGISTER_UNIT_ID },
        { objektidentitet: SECOND_REGISTER_UNIT_ID },
      ],
      adressplatsattribut: {
        postnummer: 15100,
        postort: "Södertälje",
        adressplatsbeteckning: { adressplatsnummer: "2" },
      },
      adressomrade: { faststalltNamn: "NYA VÄGEN" },
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.getPlatformAdmin.mockReset();
  mocks.getSql.mockReset();
  mocks.getPlatformAdmin.mockResolvedValue({ role: "super_admin" });
  process.env.COMPANY_DIRECTORY_GEOCODING_ENABLED = "true";
  process.env.LANTMATERIET_ADDRESS_API_USERNAME = "test-user";
  process.env.LANTMATERIET_ADDRESS_API_PASSWORD = "test-password";
  process.env.LANTMATERIET_ADDRESS_API_BASE_URL =
    "https://api.lantmateriet.se/distribution/produkter/belagenhetsadress/v4.2";
});

describe("canonical SCB workplace selection for Directory geocoding", () => {
  it("uses a complete conflict-free SCB workplace instead of a stale profile address", () => {
    const selected = selectDirectoryGeocodingAddress({
      profileAddress,
      scbWorkplaces: singleScbWorkplace,
      scbConflicts: [],
    });

    expect(selected).toEqual({
      source: "scb_workplace",
      address: {
        addressLine1: "NYA VÄGEN 2",
        postalCode: "151 00",
        city: "SÖDERTÄLJE",
        municipality: "Södertälje",
      },
    });
  });

  it("fails closed when SCB workplaces are conflicted or ambiguous", () => {
    expect(selectDirectoryGeocodingAddress({
      profileAddress,
      scbWorkplaces: singleScbWorkplace,
      scbConflicts: [{ field: "legal_name", code: "legal_name_mismatch" }],
    })).toBeNull();

    const ambiguous = [
      singleScbWorkplace[0],
      {
        cfarNumber: "87654321",
        municipality: "Uppsala",
        visitingAddress: {
          addressLine: "ANNAN VÄG 9",
          postalCode: "753 20",
          city: "UPPSALA",
        },
      },
    ];
    expect(selectDirectoryGeocodingAddress({
      profileAddress,
      scbWorkplaces: ambiguous,
      scbConflicts: [],
    })).toBeNull();
  });

  it("retries every old no-match once after the register-unit fix and terminates the corrected version", () => {
    expect(shouldRetryDirectoryNoMatchAfterRegisterUnitFix(LEGACY_NO_MATCH)).toBe(true);
    expect(shouldRetryDirectoryNoMatchAfterRegisterUnitFix(OLD_SCB_NO_MATCH)).toBe(true);
    expect(shouldRetryDirectoryNoMatchAfterRegisterUnitFix(REGISTER_UNIT_V1_NO_MATCH)).toBe(true);
    expect(shouldRetryDirectoryNoMatchAfterRegisterUnitFix(CORRECTED_NO_MATCH)).toBe(false);
    expect(buildDirectoryGeocodingNoMatchSource("no_reference", "scb_workplace"))
      .toBe(CORRECTED_NO_MATCH);
  });
});

describe("Directory geocoding pilot canonical-address behavior", () => {
  it("saves at most 20 exact addresses in one scheduled run when 21 are eligible", async () => {
    vi.stubEnv("COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED", "true");
    const candidates = Array.from({ length: 21 }, (_, i) => ({
      ...pilotRow(OLD_SCB_NO_MATCH),
      id: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
    }));
    const savedIds: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = normalizeQuery(strings);
      if (query.includes("from company_directory_geocoding_settings")) return [];
      if (query.includes("insert into company_directory_sync_runs")) return [{ id: PROFILE_ID }];
      if (query.startsWith("update company_directory_sync_runs")) return [];
      if (query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("from runnable_provider")) return candidates;
      if (query.startsWith("with transformed as")) {
        const id = String(values[2]);
        savedIds.push(id);
        return [{ profile_id: id }];
      }
      if (query.includes("with provider_state as")) {
        return [{ total: 21, geocoded: savedIds.length, remaining: 21 - savedIds.length, needs_review: 0, unavailable: 0 }];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).includes("/registerenhet/")
        ? jsonResponse({ type: "FeatureCollection", features: [exactDirectoryAddressFeature()] })
        : jsonResponse([{
          objektidentitet: REGISTER_UNIT_ID,
          adressComponents: { postnummer: 15100, postort: "Södertälje" },
        }]),
    );

    try {
      await expect(geocodeDirectoryProviderPointsFromScheduler(Date.now() + 40_000))
        .resolves.toEqual({ skipped: false, attempted: 20, geocoded: 20, noMatch: 0, errors: 0, remaining: 1, needsReview: 0 });
      expect(savedIds).toEqual(candidates.slice(0, 20).map(({ id }) => id));
      expect(fetchMock).toHaveBeenCalledTimes(40);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    { lookup: "reduces broad results before requesting address details", city: "SÖDERTÄLJE", useExact: false },
    { lookup: "tries the municipality when the postal town lookup has no references", city: "JÄRNA", useExact: true },
  ])("$lookup", async ({ city, useExact }) => {
    let storedSource = REGISTER_UNIT_V2_NO_MATCH;
    let storedLatitude: number | null = null;
    let storedLongitude: number | null = null;
    const sqlCalls: Array<{ query: string; values: unknown[] }> = [];

    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = normalizeQuery(strings);
      sqlCalls.push({ query, values });
      if (query.includes("select exists(") && query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text") && query.includes("scb.workplaces as scb_workplaces")) {
        return [{
          ...pilotRow(storedSource, storedLatitude, storedLongitude),
          scb_workplaces: [{
            ...singleScbWorkplace[0],
            visitingAddress: { ...singleScbWorkplace[0].visitingAddress, city },
          }],
        }];
      }
      if (query.startsWith("with transformed as")) {
        storedSource = VERIFIED_SOURCE;
        storedLatitude = 59.1955;
        storedLongitude = 17.6253;
        return [{ profile_id: PROFILE_ID }];
      }
      if (query.includes("profile.organization_number") && query.includes("location.latitude::float8")) {
        return [pilotRow(storedSource, storedLatitude, storedLongitude)];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);

    const address = {
      kommun: "Södertälje",
      kommundel: "Södertälje",
      adressomrade: "Nya vägen",
      adressplatsnummer: "2",
      postnummer: "15100",
      postort: city,
    };
    const exactReference = { objektidentitet: REGISTER_UNIT_ID, adress: address };
    const nearbyReferences = Array.from({ length: 6 }, (_, index) => ({
      objektidentitet: `44444444-4444-4444-8444-44444444444${index}`,
      adress: { ...address, adressplatsnummer: String(index + 3) },
    }));
    const references = useExact ? [exactReference] : [...nearbyReferences, exactReference];
    const fetchMock = vi.spyOn(globalThis, "fetch");
    if (useExact) fetchMock.mockResolvedValueOnce(jsonResponse([]));
    fetchMock
      .mockImplementationOnce(async (input) => {
        const url = new URL(String(input));
        const response = url.searchParams.get("splitAdress") === "true" ? references : references.map(
          ({ objektidentitet, adress }) => ({
            objektidentitet,
            adress: `${adress.kommun} ${adress.adressomrade} ${adress.adressplatsnummer}`,
          }),
        );
        return jsonResponse(response);
      })
      .mockResolvedValueOnce(jsonResponse({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          id: ADDRESS_ID,
          geometry: { type: "Point", coordinates: [674000, 6580000] },
          properties: {
            objektidentitet: ADDRESS_ID,
            registerenhetsreferens: { objektidentitet: REGISTER_UNIT_ID },
            adressplatsattribut: {
              postnummer: 15100,
              postort: city,
              adressplatsbeteckning: { adressplatsnummer: "2" },
            },
            adressomrade: { faststalltNamn: "NYA VÄGEN" },
          },
        }],
      }));

    const result = await geocodeDirectoryPilotFromAdmin(5);

    expect(result).toMatchObject({
      attempted: 1,
      geocoded: 1,
      noMatch: 0,
      errors: 0,
      remaining: 0,
      needsReview: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(useExact ? 3 : 2);
    const referenceUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(referenceUrl.pathname.endsWith("/uppslag/adress/v3/fritext")).toBe(true);
    expect(referenceUrl.searchParams.get("adress")).toBe(`NYA VÄGEN 2, ${city}`);
    expect(referenceUrl.searchParams.get("splitAdress")).toBe("true");
    if (useExact) {
      const exactUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(exactUrl.pathname.endsWith("/uppslag/adress/v3/autocomplete")).toBe(true);
      expect(exactUrl.searchParams.get("adress")).toBe("södertälje nya vägen 2");
      expect(exactUrl.searchParams.get("match")).toBe("equals");
      expect(exactUrl.searchParams.get("splitAdress")).toBe("true");
    }
    const detailUrl = new URL(String(fetchMock.mock.calls.at(-1)?.[0]));
    expect(detailUrl.pathname).toBe(
      `/distribution/produkter/belagenhetsadress/v4.2/registerenhet/${REGISTER_UNIT_ID}`,
    );
    const save = sqlCalls.find((call) => call.query.startsWith("with transformed as"));
    expect(save?.values).toContain(VERIFIED_SOURCE);
    expect(save?.query).toContain("current_scb.last_synced_at::text");
    expect(save?.query).toContain("company_directory_business_locations.geocoded_at < ?::timestamptz");
    expect(save?.values).toContain("2026-09-28T03:00:00.000Z");
  });

  it.each([
    { lookup: "deduplicates the same exact address across register units", ambiguous: false },
    { lookup: "rejects an ambiguous register unit even after another unit matched", ambiguous: true },
  ])("$lookup", async ({ ambiguous }) => {
    let storedSource = OLD_SCB_NO_MATCH;
    let storedLatitude: number | null = null;
    let storedLongitude: number | null = null;

    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = normalizeQuery(strings);
      if (query.includes("select exists(") && query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text") && query.includes("scb.workplaces as scb_workplaces")) {
        return [pilotRow(storedSource, storedLatitude, storedLongitude)];
      }
      if (query.startsWith("with transformed as")) {
        storedSource = VERIFIED_SOURCE;
        storedLatitude = 59.1955;
        storedLongitude = 17.6253;
        return [{ profile_id: PROFILE_ID }];
      }
      if (query.startsWith("insert into company_directory_business_locations")) return [];
      if (query.includes("profile.organization_number") && query.includes("location.latitude::float8")) {
        return [pilotRow(storedSource, storedLatitude, storedLongitude)];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);

    const sharedFeature = exactDirectoryAddressFeature();
    const distinctAddressId = "33333333-3333-4333-8333-333333333334";
    const distinctFeature = {
      ...sharedFeature,
      id: distinctAddressId,
      properties: { ...sharedFeature.properties, objektidentitet: distinctAddressId },
    };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([
        {
          objektidentitet: REGISTER_UNIT_ID,
          adressComponents: { postnummer: 15100, postort: "Södertälje" },
        },
        {
          objektidentitet: SECOND_REGISTER_UNIT_ID,
          adressComponents: { postnummer: 15100, postort: "Södertälje" },
        },
      ]))
      .mockResolvedValueOnce(jsonResponse({ type: "FeatureCollection", features: [sharedFeature] }))
      .mockResolvedValueOnce(jsonResponse({
        type: "FeatureCollection",
        features: ambiguous ? [sharedFeature, distinctFeature] : [sharedFeature],
      }));

    const result = await geocodeDirectoryPilotFromAdmin(5);

    expect(result).toMatchObject({
      attempted: 1,
      geocoded: ambiguous ? 0 : 1,
      noMatch: ambiguous ? 1 : 0,
      errors: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    { lookup: "retries a v2 lookup failure once", source: REGISTER_UNIT_V2_NO_MATCH, geocodedAt: null },
    { lookup: "retries a terminal failure after the SCB workplace record changes", source: CORRECTED_NO_MATCH,
      geocodedAt: "2026-09-28T02:00:00.000Z" },
  ])("$lookup", async ({ source, geocodedAt }) => {
    let storedSource = source;
    let storedGeocodedAt = geocodedAt;
    const failedRow = () => ({ ...pilotRow(storedSource), geocoded_at: storedGeocodedAt });
    const sqlCalls: Array<{ query: string; values: unknown[] }> = [];

    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = normalizeQuery(strings);
      sqlCalls.push({ query, values });
      if (query.includes("select exists(") && query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text") && query.includes("scb.workplaces as scb_workplaces")) {
        return [failedRow()];
      }
      if (query.startsWith("insert into company_directory_business_locations")) {
        const correctedSource = values.find((value) =>
          String(value).startsWith("lantmateriet_no_match_v4_2:registerenhet_v3:"));
        storedSource = String(correctedSource);
        storedGeocodedAt = "2026-09-28T04:00:00.000Z";
        return [];
      }
      if (query.includes("profile.organization_number") && query.includes("location.latitude::float8")) {
        return [failedRow()];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse([]));

    const first = await geocodeDirectoryPilotFromAdmin(5);
    expect(first).toMatchObject({ attempted: 1, geocoded: 0, noMatch: 1, errors: 0, remaining: 0, needsReview: 1 });
    expect(storedSource).toBe(CORRECTED_NO_MATCH);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get("adress"))
      .toBe("NYA VÄGEN 2, SÖDERTÄLJE");
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get("adress"))
      .toBe("södertälje nya vägen 2");
    expect(new URL(String(fetchMock.mock.calls[2]?.[0])).searchParams.get("adress"))
      .toBe("NYA VÄGEN 2");

    fetchMock.mockClear();
    const second = await geocodeDirectoryPilotFromAdmin(5);
    expect(second).toMatchObject({ attempted: 0, geocoded: 0, noMatch: 0, errors: 0, remaining: 0, needsReview: 1 });
    expect(fetchMock).not.toHaveBeenCalled();

    const noMatchWrite = sqlCalls.find((call) =>
      call.query.startsWith("insert into company_directory_business_locations")
      && call.values.includes(CORRECTED_NO_MATCH));
    expect(noMatchWrite).toBeDefined();
    expect(noMatchWrite?.query).toContain("current_scb.provenance #>> '{workplaceChangedAt}'");
    expect(noMatchWrite?.query).toContain("current_scb.last_synced_at::text");
    expect(noMatchWrite?.values).toContain("2026-09-28T03:00:00.000Z");
  });

  it("does not geocode an unresolved canonical workplace even when its no-match is retryable", async () => {
    const unresolvedRow = {
      ...pilotRow(OLD_SCB_NO_MATCH),
      organization_number: "5564208337",
      scb_conflicts: [{ field: "legal_name", code: "legal_name_mismatch" }],
    };
    const sqlCalls: Array<{ query: string; values: unknown[] }> = [];

    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = normalizeQuery(strings);
      sqlCalls.push({ query, values });
      if (query.includes("select exists(") && query.includes("pg_extension")) return [{ ready: true }];
      if (query.includes("profile.id::text") && query.includes("scb.workplaces as scb_workplaces")) {
        return [unresolvedRow];
      }
      if (query.includes("profile.organization_number") && query.includes("location.latitude::float8")) {
        return [unresolvedRow];
      }
      throw new Error(`Unexpected SQL: ${query}`);
    });
    mocks.getSql.mockReturnValue(sql);
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await geocodeDirectoryPilotFromAdmin(5);

    expect(result).toMatchObject({
      attempted: 0,
      geocoded: 0,
      noMatch: 0,
      errors: 0,
      remaining: 0,
      needsReview: 1,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sqlCalls.some((call) => call.query.startsWith("insert into company_directory_business_locations")))
      .toBe(false);
    expect(sqlCalls.some((call) => call.query.startsWith("with transformed as"))).toBe(false);
  });
});
