import "server-only";

import {
  resolveCompanyDirectoryCanonicalWorkplaceAddress,
  type DirectoryPublicAddress,
} from "@/lib/company-directory-scb-address";
import {
  AUTOMATIC_DIRECTORY_GEOCODING_PROVIDER,
  DIRECTORY_SYNC_DEADLINE_BUFFER_MS,
  getDirectoryGeocodingSettings,
} from "@/lib/company-directory-geocoding-settings";
import { getPlatformAdmin } from "@/lib/platform-admin";
import { getSql } from "@/lib/db/server";

const DEFAULT_LANTMATERIET_DETAIL_BASE_URL =
  "https://api.lantmateriet.se/distribution/produkter/belagenhetsadress/v4.2";
const DEFAULT_LANTMATERIET_LOOKUP_BASE_URL =
  "https://api.lantmateriet.se/distribution/produkter/uppslag/adress/v3";
const GEOCODE_SOURCE = "lantmateriet_belagenhetsadress_v4_2";
const NO_MATCH_SOURCE = "lantmateriet_no_match_v4_2";
const TRANSIENT_ERROR_SOURCE = "lantmateriet_transient_error_v4_2";
const SCB_WORKPLACE_NO_MATCH_SOURCE_PREFIX = `${NO_MATCH_SOURCE}:scb_workplace:`;
const REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX = `${NO_MATCH_SOURCE}:registerenhet_v2:scb_workplace:`;
const REGISTER_UNIT_NO_MATCH_SOURCE_PREFIX = `${NO_MATCH_SOURCE}:registerenhet_v3:scb_workplace:`;
export const DIRECTORY_GEOCODING_TERMINAL_FAILURE_PATTERNS = [
  `${REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX}%`,
  `${REGISTER_UNIT_NO_MATCH_SOURCE_PREFIX}%`,
];
export const DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES = [
  `${REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX}no_reference`,
  `${REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX}too_many_candidates`,
];
// These results can change when the address register is corrected. Ambiguous
// matches require review or a changed workplace and are never retried on age.
const PERIODIC_RETRY_SOURCES = [REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX, REGISTER_UNIT_NO_MATCH_SOURCE_PREFIX]
  .flatMap((prefix) => [
    "no_reference", "missing_point", "postal_mismatch", "street_mismatch",
    "reference_postal_mismatch", "no_exact_detail_match",
  ].map((reason) => prefix + reason));
const MAX_PERIODIC_RETRIES_PER_RUN = 2;
const MAX_DETAIL_FALLBACK_CANDIDATES = 5;
const GEOCODING_ACTION_BUDGET_MS = 240_000;
const GEOCODING_FINAL_COUNTS_RESERVE_MS = 10_000;
const UPSTREAM_REQUEST_TIMEOUT_MS = 12_000;
const FETCH_DEADLINE_GUARD_MS = 1_000;
const SCHEDULED_GEOCODING_MIN_BUDGET_MS = 20_000;
const SCHEDULED_GEOCODING_HISTORY_RESERVE_MS = 3_000;
const SCHEDULED_GEOCODING_FINAL_COUNTS_RESERVE_MS = 5_000;
export const DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH = 100;

export const DIRECTORY_GEOCODING_PILOT_ORGS = [
  "5563115707",
  "5563276806",
  "5562659226",
  "5565851911",
  "5565228128",
  "5565120846",
  "5565046066",
  "5560622028",
  "5563890887",
  "5564255841",
  "5564414786",
  "5565420451",
  "5565634721",
  "5565521902",
  "5564090230",
  "5563857449",
  "5564362696",
  "5563852622",
  "5565298444",
  "5564212503",
  "5565306239",
  "5562977271",
  "5562149939",
  "5562039429",
  "5563388478",
  "5564208337",
] as const;

export const DIRECTORY_GEOCODING_DIAGNOSTIC_RETRY_ORGS = [
  "5564208337", // Flottbrovägen 4
  "5563276806", // Segelbåtsvägen 7
  "5565120846", // Narvavägen 23A
] as const;

export type DirectoryGeocodingNoMatchReason =
  | "invalid_address"
  | "unexpected_reference_response"
  | "no_reference"
  | "invalid_reference"
  | "reference_postal_mismatch"
  | "too_many_candidates"
  | "unexpected_detail_response"
  | "postal_mismatch"
  | "street_mismatch"
  | "missing_point"
  | "ambiguous_exact_match"
  | "no_exact_detail_match";

type AddressComponents = {
  postnummer?: number | string | null;
  postort?: string | null;
};

type ReferenceAddressComponents = AddressComponents & {
  kommun?: string | null;
  kommundel?: string | null;
  adressomrade?: string | null;
  gardsadressomrade?: string | null;
  adressplatsnummer?: number | string | null;
  bokstavstillagg?: string | null;
  lagestillagg?: string | null;
  lagestillaggsnummer?: number | string | null;
  avvikandeAdressplatsbeteckning?: string | null;
};

type AddressPlaceDesignation = {
  adressplatsnummer?: number | string | null;
  bokstavstillagg?: string | null;
  lagestillagg?: string | null;
  lagestillaggsnummer?: number | string | null;
  avvikandeAdressplatsbeteckning?: string | null;
};

type RegisterUnitReference = {
  objektidentitet?: string | null;
};

type AddressDetailProperties = {
  objektidentitet?: string | null;
  registerenhetsreferens?: RegisterUnitReference | RegisterUnitReference[] | null;
  adressplatsattribut?: AddressComponents & {
    adressplatsbeteckning?: AddressPlaceDesignation;
  };
  adressomrade?: {
    faststalltNamn?: string | null;
  };
  gardsadressomrade?: {
    faststalltNamn?: string | null;
  } | null;
};

export type LantmaterietAddressReference = {
  objektidentitet?: string;
  adress?: string | (ReferenceAddressComponents & Record<string, unknown>);
  adressComponents?: ReferenceAddressComponents;
};

type DirectoryGeocodingAddressSource = "profile" | "scb_workplace";

type DirectoryGeocodingAddressSelection = {
  address: DirectoryPublicAddress;
  source: DirectoryGeocodingAddressSource;
};

type PilotProfile = {
  id: string;
  organizationNumber: string;
  companyName: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  municipality: string;
  addressSource: DirectoryGeocodingAddressSource;
};

type SwerefPoint = {
  easting: number;
  northing: number;
};

type AddressDetailDiagnostic =
  | { point: SwerefPoint; reason: null }
  | { point: null; reason: DirectoryGeocodingNoMatchReason };

type RegisterUnitAddressDiagnostic =
  | { point: SwerefPoint; addressId: string; reason: null }
  | { point: null; addressId: null; reason: DirectoryGeocodingNoMatchReason };

type OfficialAddressResolution =
  | { status: "matched"; easting: number; northing: number; objectId: string }
  | { status: "no_match"; reason: DirectoryGeocodingNoMatchReason };

export type DirectoryGeocodingBatchResult = {
  attempted: number;
  geocoded: number;
  noMatch: number;
  errors: number;
  remaining: number;
  needsReview: number;
};

export type DirectoryGeocodingStatus = {
  enabled: boolean;
  configured: boolean;
  postgisReady: boolean;
  providerTotal: number;
  /** Compatibility alias for the previous Admin UI contract. */
  pilotTotal: number;
  geocoded: number;
  remaining: number;
  needsReview: number;
  unavailable: number;
};

class GeocodingDeadlineExceeded extends Error {
  constructor() {
    super("Company Directory geocoding action deadline reached");
    this.name = "GeocodingDeadlineExceeded";
  }
}

function normalizeText(value: unknown) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("sv-SE")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePostcode(value: unknown) {
  return String(value ?? "").replace(/\D/g, "");
}

function normalizeStreetAddress(value: unknown) {
  return normalizeText(cleanDirectoryStreetAddress(value))
    .replace(/(\d)\s+([a-z])\b/g, "$1$2");
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hasScbConflicts(value: unknown) {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== "string") return true;
  if (!value.trim()) return false;
  try {
    const parsed = JSON.parse(value) as unknown;
    return !Array.isArray(parsed) || parsed.length > 0;
  } catch {
    return true;
  }
}

function sameDirectoryGeocodingLookupAddress(
  left: DirectoryPublicAddress,
  right: DirectoryPublicAddress,
) {
  return normalizeStreetAddress(left.addressLine1) === normalizeStreetAddress(right.addressLine1)
    && normalizePostcode(left.postalCode) === normalizePostcode(right.postalCode)
    && normalizeText(left.city) === normalizeText(right.city);
}

export function selectDirectoryGeocodingAddress(input: {
  profileAddress: DirectoryPublicAddress;
  scbWorkplaces: unknown;
  scbConflicts: unknown;
}): DirectoryGeocodingAddressSelection | null {
  if (hasScbConflicts(input.scbConflicts)) return null;
  const resolution = resolveCompanyDirectoryCanonicalWorkplaceAddress(
    input.profileAddress,
    parseJsonArray(input.scbWorkplaces),
  );
  if (resolution.status !== "resolved") return null;
  return {
    address: resolution.address,
    source: "scb_workplace",
  };
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(String(value ?? ""));
}

export function isDirectoryAddressReference(value: unknown): value is LantmaterietAddressReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return isUuid((value as LantmaterietAddressReference).objektidentitet);
}

function assertBeforeDeadline(deadline: number, reserveMs = 0) {
  if (Date.now() + reserveMs >= deadline) throw new GeocodingDeadlineExceeded();
}

function requestTimeout(deadline: number) {
  const timeoutMs = Math.min(
    UPSTREAM_REQUEST_TIMEOUT_MS,
    deadline - Date.now() - FETCH_DEADLINE_GUARD_MS,
  );
  if (timeoutMs < 1_000) throw new GeocodingDeadlineExceeded();
  return {
    timeoutMs,
    deadlineBound: timeoutMs < UPSTREAM_REQUEST_TIMEOUT_MS,
  };
}

function isAbortLikeFetchError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const name = String((error as { name?: unknown }).name ?? "");
  return name === "TimeoutError" || name === "AbortError";
}

export function mapDirectoryGeocodingFetchError(error: unknown, deadlineBound: boolean) {
  if (deadlineBound && isAbortLikeFetchError(error)) return new GeocodingDeadlineExceeded();
  return error;
}

export function classifyDirectoryGeocodingBatchError(error: unknown) {
  return error instanceof GeocodingDeadlineExceeded ? "deadline" as const : "error" as const;
}

export function buildDirectoryGeocodingNoMatchSource(
  reason: DirectoryGeocodingNoMatchReason,
  addressSource: DirectoryGeocodingAddressSource = "profile",
) {
  return addressSource === "scb_workplace"
    ? `${REGISTER_UNIT_NO_MATCH_SOURCE_PREFIX}${reason}`
    : `${NO_MATCH_SOURCE}:${reason}`;
}

export function isDirectoryGeocodingNoMatchSource(value: unknown) {
  const source = String(value ?? "");
  return source === NO_MATCH_SOURCE || source.startsWith(`${NO_MATCH_SOURCE}:`);
}

export function shouldRetryLegacyDirectoryNoMatch(organizationNumber: unknown, source: unknown) {
  return String(source ?? "") === NO_MATCH_SOURCE
    && (DIRECTORY_GEOCODING_DIAGNOSTIC_RETRY_ORGS as readonly string[])
      .includes(String(organizationNumber ?? ""));
}

export function shouldRetryDirectoryNoMatchAfterRegisterUnitFix(source: unknown) {
  const normalizedSource = String(source ?? "");
  if (!isDirectoryGeocodingNoMatchSource(normalizedSource)) return false;
  if (normalizedSource.startsWith(REGISTER_UNIT_V2_NO_MATCH_SOURCE_PREFIX)) {
    return DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES.includes(normalizedSource);
  }
  return !normalizedSource.startsWith(REGISTER_UNIT_NO_MATCH_SOURCE_PREFIX);
}

export function shouldRetryDirectoryNoMatchWithCanonicalAddress(input: {
  geocodeSource: unknown;
  profileAddress: DirectoryPublicAddress;
  selectedAddress: DirectoryGeocodingAddressSelection;
}) {
  const source = String(input.geocodeSource ?? "");
  if (!isDirectoryGeocodingNoMatchSource(source)) return false;
  if (source.startsWith(SCB_WORKPLACE_NO_MATCH_SOURCE_PREFIX)) return false;
  if (!shouldRetryDirectoryNoMatchAfterRegisterUnitFix(source)) return false;
  if (input.selectedAddress.source !== "scb_workplace") return false;
  return !sameDirectoryGeocodingLookupAddress(
    input.profileAddress,
    input.selectedAddress.address,
  );
}

export function cleanDirectoryStreetAddress(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ")
    .replace(/(?:\s*,\s*|\s+)(?:lgh\.?|läg(?:enhet)?\.?)(?:\s*nr\.?)?\s*\d{4}$/i, "")
    .replace(/\s*,\s*\d{4}$/, "")
    .replace(/(?:\s*,\s*|\s+)(?:bv|nb|\d+\s*tr)$/i, "")
    .trim();
}

export function buildDirectoryAddressSearchText(streetAddress: unknown, city: unknown) {
  return [cleanDirectoryStreetAddress(streetAddress), String(city ?? "").trim()]
    .filter(Boolean)
    .join(", ");
}

function referenceAddressComponents(reference: LantmaterietAddressReference) {
  if (reference.adress && typeof reference.adress === "object" && !Array.isArray(reference.adress)) {
    return reference.adress as ReferenceAddressComponents;
  }
  if (reference.adressComponents) return reference.adressComponents;
  return undefined;
}

function referenceStreetAddresses(reference: LantmaterietAddressReference) {
  const components = referenceAddressComponents(reference);
  if (!components) return [];

  const alternate = String(components.avvikandeAdressplatsbeteckning ?? "").trim();
  const number = String(components.adressplatsnummer ?? "").trim();
  const letter = String(components.bokstavstillagg ?? "").trim();
  const location = String(components.lagestillagg ?? "").trim();
  const locationNumber = String(components.lagestillaggsnummer ?? "").trim();
  const place = alternate || (number
    ? `${number}${letter}${location ? ` ${location}${locationNumber}` : ""}`
    : "");
  if (!place) return [];

  const area = String(components.adressomrade ?? "").trim();
  const farmArea = String(components.gardsadressomrade ?? "").trim();
  const areaNames = [
    area,
    farmArea,
    area && farmArea ? `${area} ${farmArea}` : "",
  ].filter(Boolean);

  return [...new Set(areaNames.map((areaName) => `${areaName} ${place}`.trim()))];
}

function dedupeRegisterUnitReferences(references: LantmaterietAddressReference[]) {
  const seen = new Set<string>();
  return references.filter((reference) => {
    const id = String(reference.objektidentitet ?? "").toLowerCase();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function selectUniqueDirectoryAddressReference(
  references: LantmaterietAddressReference[],
  postalCode: unknown,
  city: unknown,
) {
  const expectedPostcode = normalizePostcode(postalCode);
  const expectedCity = normalizeText(city);
  const matches = references.filter((reference) => {
    if (!isDirectoryAddressReference(reference)) return false;
    const components = referenceAddressComponents(reference);
    if (!components) return false;
    return normalizePostcode(components.postnummer) === expectedPostcode
      && normalizeText(components.postort) === expectedCity;
  });
  return matches.length === 1 ? matches[0] : null;
}

export function selectDirectoryAddressReferenceCandidates(
  references: LantmaterietAddressReference[],
  postalCode: unknown,
  city: unknown,
  streetAddress?: unknown,
) {
  const expectedPostcode = normalizePostcode(postalCode);
  const expectedCity = normalizeText(city);
  if (!expectedPostcode || !expectedCity) return [];

  const compatible = references.filter((reference) => {
    if (!isDirectoryAddressReference(reference)) return false;
    const components = referenceAddressComponents(reference);
    const referencePostcode = normalizePostcode(components?.postnummer);
    const referenceCity = normalizeText(components?.postort);
    const postcodeCompatible = !referencePostcode || referencePostcode === expectedPostcode;
    const cityCompatible = !referenceCity || referenceCity === expectedCity;
    return postcodeCompatible && cityCompatible;
  });

  const expectedStreet = normalizeStreetAddress(streetAddress);
  if (!expectedStreet) return dedupeRegisterUnitReferences(compatible);

  const exactOrUnspecified = compatible.filter((reference) => {
    const streets = referenceStreetAddresses(reference).map(normalizeStreetAddress);
    return streets.length === 0 || streets.includes(expectedStreet);
  });
  return dedupeRegisterUnitReferences(exactOrUnspecified.length > 0 ? exactOrUnspecified : compatible);
}

export function parseSwerefPointGeometry(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length !== 1) return null;
  const feature = features[0];
  if (!feature || typeof feature !== "object") return null;
  const geometry = (feature as { geometry?: unknown }).geometry;
  if (!geometry || typeof geometry !== "object") return null;
  const typed = geometry as { type?: unknown; coordinates?: unknown };
  if (typed.type !== "Point" || !Array.isArray(typed.coordinates) || typed.coordinates.length < 2) return null;
  const easting = Number(typed.coordinates[0]);
  const northing = Number(typed.coordinates[1]);
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) return null;
  return { easting, northing };
}

function detailStreetAddresses(properties: AddressDetailProperties) {
  const designation = properties.adressplatsattribut?.adressplatsbeteckning;
  if (!designation) return [];

  const alternate = String(designation.avvikandeAdressplatsbeteckning ?? "").trim();
  const number = String(designation.adressplatsnummer ?? "").trim();
  const letter = String(designation.bokstavstillagg ?? "").trim();
  const location = String(designation.lagestillagg ?? "").trim();
  const locationNumber = String(designation.lagestillaggsnummer ?? "").trim();
  const place = alternate || (number
    ? `${number}${letter}${location ? ` ${location}${locationNumber}` : ""}`
    : "");
  if (!place) return [];

  const area = String(properties.adressomrade?.faststalltNamn ?? "").trim();
  const farmArea = String(properties.gardsadressomrade?.faststalltNamn ?? "").trim();
  const areaNames = [
    area,
    farmArea,
    area && farmArea ? `${area} ${farmArea}` : "",
  ].filter(Boolean);

  return [...new Set(areaNames.map((areaName) => `${areaName} ${place}`.trim()))];
}

export function diagnoseExactSwerefAddressDetail(
  payload: unknown,
  postalCode: unknown,
  city: unknown,
  streetAddress: unknown,
): AddressDetailDiagnostic {
  if (!payload || typeof payload !== "object") {
    return { point: null, reason: "unexpected_detail_response" };
  }
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length !== 1) {
    return { point: null, reason: "unexpected_detail_response" };
  }
  const feature = features[0];
  if (!feature || typeof feature !== "object") {
    return { point: null, reason: "unexpected_detail_response" };
  }
  const properties = (feature as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object") {
    return { point: null, reason: "unexpected_detail_response" };
  }
  const typedProperties = properties as AddressDetailProperties;
  const addressAttributes = typedProperties.adressplatsattribut;
  if (
    !addressAttributes
    || typeof addressAttributes !== "object"
    || Array.isArray(addressAttributes)
  ) {
    return { point: null, reason: "unexpected_detail_response" };
  }
  if (
    normalizePostcode(addressAttributes.postnummer) !== normalizePostcode(postalCode)
    || normalizeText(addressAttributes.postort) !== normalizeText(city)
  ) {
    return { point: null, reason: "postal_mismatch" };
  }

  const expectedStreet = normalizeStreetAddress(streetAddress);
  if (!expectedStreet) return { point: null, reason: "invalid_address" };
  const officialStreets = detailStreetAddresses(typedProperties).map(normalizeStreetAddress);
  if (!officialStreets.includes(expectedStreet)) {
    return { point: null, reason: "street_mismatch" };
  }

  const point = parseSwerefPointGeometry(payload);
  if (!point) return { point: null, reason: "missing_point" };
  return { point, reason: null };
}

function exactAddressFeatureId(feature: Record<string, unknown>, properties: AddressDetailProperties) {
  const featureId = feature.id;
  const propertyId = properties.objektidentitet;
  if (featureId !== undefined && featureId !== null && !isUuid(featureId)) return null;
  if (propertyId !== undefined && propertyId !== null && !isUuid(propertyId)) return null;
  const normalizedFeatureId = isUuid(featureId) ? String(featureId) : "";
  const normalizedPropertyId = isUuid(propertyId) ? String(propertyId) : "";
  if (
    normalizedFeatureId
    && normalizedPropertyId
    && normalizedFeatureId.toLowerCase() !== normalizedPropertyId.toLowerCase()
  ) return null;
  return normalizedFeatureId || normalizedPropertyId || null;
}

function registerUnitReferences(properties: AddressDetailProperties) {
  const raw = properties.registerenhetsreferens;
  if (raw === null || raw === undefined) return null;
  return Array.isArray(raw) ? raw : [raw];
}

function registerUnitReferenceMatches(properties: AddressDetailProperties, registerUnitId: string) {
  const references = registerUnitReferences(properties);
  if (references === null) return true;
  if (references.length === 0) return false;
  if (references.some((reference) => !isUuid(reference?.objektidentitet))) return false;
  return references.some((reference) =>
    String(reference.objektidentitet).toLowerCase() === registerUnitId.toLowerCase());
}

export function diagnoseExactSwerefAddressFromRegisterUnit(
  payload: unknown,
  registerUnitId: unknown,
  postalCode: unknown,
  city: unknown,
  streetAddress: unknown,
): RegisterUnitAddressDiagnostic {
  if (!isUuid(registerUnitId)) {
    return { point: null, addressId: null, reason: "invalid_reference" };
  }
  if (!payload || typeof payload !== "object") {
    return { point: null, addressId: null, reason: "unexpected_detail_response" };
  }
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length === 0) {
    return { point: null, addressId: null, reason: "unexpected_detail_response" };
  }

  const matches: Array<{ point: SwerefPoint; addressId: string }> = [];
  const reasons = new Set<DirectoryGeocodingNoMatchReason>();
  for (const feature of features) {
    if (!feature || typeof feature !== "object" || Array.isArray(feature)) {
      reasons.add("unexpected_detail_response");
      continue;
    }
    const exact = diagnoseExactSwerefAddressDetail(
      { type: "FeatureCollection", features: [feature] },
      postalCode,
      city,
      streetAddress,
    );
    if (!exact.point) {
      reasons.add(exact.reason);
      continue;
    }
    const properties = (feature as { properties?: unknown }).properties;
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
      reasons.add("unexpected_detail_response");
      continue;
    }
    const typedProperties = properties as AddressDetailProperties;
    const addressId = exactAddressFeatureId(feature as Record<string, unknown>, typedProperties);
    if (!addressId || !registerUnitReferenceMatches(typedProperties, String(registerUnitId))) {
      reasons.add("invalid_reference");
      continue;
    }
    matches.push({ point: exact.point, addressId });
  }

  if (matches.length > 1) {
    return { point: null, addressId: null, reason: "ambiguous_exact_match" };
  }
  if (matches.length === 1) {
    return { ...matches[0], reason: null };
  }
  if (reasons.size === 1) {
    return { point: null, addressId: null, reason: [...reasons][0] };
  }
  return { point: null, addressId: null, reason: "no_exact_detail_match" };
}

export function parseExactSwerefAddressDetail(
  payload: unknown,
  postalCode: unknown,
  city: unknown,
  streetAddress: unknown,
) {
  return diagnoseExactSwerefAddressDetail(payload, postalCode, city, streetAddress).point;
}

function geocodingEnabled() {
  return process.env.COMPANY_DIRECTORY_GEOCODING_ENABLED?.trim().toLowerCase() === "true";
}

function normalizeApprovedBaseUrl(input: {
  rawUrl: string;
  fallbackUrl: string;
  expectedPath: string;
}) {
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(input.rawUrl);
  } catch {
    parsedUrl = null;
  }

  const allowedProtocol = parsedUrl?.protocol === "https:";
  const allowedHost = parsedUrl?.hostname === "api.lantmateriet.se"
    || parsedUrl?.hostname === "api-ver.lantmateriet.se";
  const allowedPath = parsedUrl?.pathname === input.expectedPath
    || parsedUrl?.pathname === `${input.expectedPath}/`;
  const accepted = Boolean(parsedUrl) && allowedProtocol && allowedHost && allowedPath;
  const normalizedUrl = parsedUrl
    ? `${parsedUrl.origin}${parsedUrl.pathname}`.replace(/\/$/, "")
    : input.fallbackUrl;

  return {
    accepted,
    baseUrl: accepted ? normalizedUrl : input.fallbackUrl,
  };
}

function lookupBaseForDetailEnvironment(detailBaseUrl: string) {
  const detailUrl = new URL(detailBaseUrl);
  return `${detailUrl.origin}/distribution/produkter/uppslag/adress/v3`;
}

function sameApiEnvironment(leftBaseUrl: string, rightBaseUrl: string) {
  return new URL(leftBaseUrl).hostname === new URL(rightBaseUrl).hostname;
}

export function resolveDirectoryGeocodingApiBases(input: {
  detailBaseUrl?: string;
  lookupBaseUrl?: string;
}) {
  const rawDetailBase = input.detailBaseUrl?.trim() || DEFAULT_LANTMATERIET_DETAIL_BASE_URL;
  const detail = normalizeApprovedBaseUrl({
    rawUrl: rawDetailBase,
    fallbackUrl: DEFAULT_LANTMATERIET_DETAIL_BASE_URL,
    expectedPath: "/distribution/produkter/belagenhetsadress/v4.2",
  });
  const derivedLookupBase = lookupBaseForDetailEnvironment(detail.baseUrl);
  const rawLookupBase = input.lookupBaseUrl?.trim() || derivedLookupBase;
  const lookup = normalizeApprovedBaseUrl({
    rawUrl: rawLookupBase,
    fallbackUrl: detail.accepted ? derivedLookupBase : DEFAULT_LANTMATERIET_LOOKUP_BASE_URL,
    expectedPath: "/distribution/produkter/uppslag/adress/v3",
  });
  const accepted = detail.accepted
    && lookup.accepted
    && sameApiEnvironment(detail.baseUrl, lookup.baseUrl);

  return {
    accepted,
    lookupBaseUrl: lookup.baseUrl,
    detailBaseUrl: detail.baseUrl,
  };
}

function getGeocodingConfig() {
  const enabled = geocodingEnabled();
  const username = process.env.LANTMATERIET_ADDRESS_API_USERNAME?.trim() ?? "";
  const password = process.env.LANTMATERIET_ADDRESS_API_PASSWORD?.trim() ?? "";
  const apiBases = resolveDirectoryGeocodingApiBases({
    detailBaseUrl: process.env.LANTMATERIET_ADDRESS_API_BASE_URL,
    lookupBaseUrl: process.env.LANTMATERIET_ADDRESS_LOOKUP_API_BASE_URL,
  });

  return {
    enabled,
    username,
    password,
    lookupBaseUrl: apiBases.lookupBaseUrl,
    detailBaseUrl: apiBases.detailBaseUrl,
    configured: enabled
      && Boolean(username)
      && Boolean(password)
      && apiBases.accepted,
  };
}

async function requireSuperAdmin() {
  const admin = await getPlatformAdmin();
  if (!admin || admin.role !== "super_admin") throw new Error("Super admin access required");
}

function authorizationHeader(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

async function fetchJson(url: URL, username: string, password: string, deadline: number) {
  assertBeforeDeadline(deadline);
  const { timeoutMs, deadlineBound } = requestTimeout(deadline);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        Authorization: authorizationHeader(username, password),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Lantmäteriet request failed (${response.status})`);
    return await response.json() as unknown;
  } catch (error) {
    throw mapDirectoryGeocodingFetchError(error, deadlineBound);
  }
}

async function fetchAddressReferences(
  streetAddress: string,
  city: string,
  municipality: string,
  config: ReturnType<typeof getGeocodingConfig>,
  deadline: number,
) {
  function search(operation: "fritext" | "autocomplete", address: string) {
    const url = new URL(`${config.lookupBaseUrl}/${operation}`);
    url.searchParams.set("adress", address);
    url.searchParams.set("splitAdress", "true");
    if (operation === "autocomplete") url.searchParams.set("match", "equals");
    return fetchJson(url, config.username, config.password, deadline);
  }

  const primaryText = buildDirectoryAddressSearchText(streetAddress, city);
  const primary = await search("fritext", primaryText);
  if (!Array.isArray(primary) || primary.length > 0) return primary;

  // Autocomplete expects a municipality name first. Some legacy SCB rows contain only a code.
  const municipalityName = municipality.normalize("NFC").trim().replace(/\s+/g, " ");
  if (municipalityName && !/^\d+$/.test(municipalityName)) {
    const street = streetAddress.replace(/(\d)\s+([a-z])$/i, "$1$2");
    const exactText = `${municipalityName} ${street}`.normalize("NFC").toLocaleLowerCase("sv-SE");
    const exact = await search("autocomplete", exactText);
    if (!Array.isArray(exact) || exact.length > 0) return exact;
  }

  return primaryText === streetAddress ? primary : search("fritext", streetAddress);
}

async function resolveOfficialAddress(
  profile: PilotProfile,
  config: ReturnType<typeof getGeocodingConfig>,
  deadline: number,
): Promise<OfficialAddressResolution> {
  assertBeforeDeadline(deadline);
  const streetAddress = cleanDirectoryStreetAddress(profile.addressLine1);
  if (!streetAddress || streetAddress.toLocaleLowerCase("sv-SE").startsWith("box ")) {
    return { status: "no_match", reason: "invalid_address" };
  }

  const referencePayload = await fetchAddressReferences(
    streetAddress, profile.city, profile.municipality, config, deadline,
  );
  if (!Array.isArray(referencePayload)) {
    return { status: "no_match", reason: "unexpected_reference_response" };
  }
  if (referencePayload.length === 0) {
    return { status: "no_match", reason: "no_reference" };
  }

  const references = referencePayload.filter(isDirectoryAddressReference);
  if (references.length === 0) {
    return { status: "no_match", reason: "invalid_reference" };
  }

  const candidates = selectDirectoryAddressReferenceCandidates(
    references,
    profile.postalCode,
    profile.city,
    streetAddress,
  );
  if (candidates.length === 0) {
    return { status: "no_match", reason: "reference_postal_mismatch" };
  }
  if (candidates.length > MAX_DETAIL_FALLBACK_CANDIDATES) {
    return { status: "no_match", reason: "too_many_candidates" };
  }

  let resolved: { easting: number; northing: number; objectId: string } | null = null;
  const detailReasons = new Set<DirectoryGeocodingNoMatchReason>();

  for (const candidate of candidates) {
    assertBeforeDeadline(deadline);
    const registerUnitId = String(candidate.objektidentitet ?? "");
    if (!isUuid(registerUnitId)) continue;
    const detailUrl = new URL(
      `${config.detailBaseUrl}/registerenhet/${encodeURIComponent(registerUnitId)}`,
    );
    detailUrl.searchParams.set("includeData", "basinformation");
    detailUrl.searchParams.set("srid", "3006");
    const detailPayload = await fetchJson(detailUrl, config.username, config.password, deadline);
    const detail = diagnoseExactSwerefAddressFromRegisterUnit(
      detailPayload,
      registerUnitId,
      profile.postalCode,
      profile.city,
      streetAddress,
    );
    if (!detail.point) {
      if (detail.reason === "ambiguous_exact_match") {
        return { status: "no_match", reason: detail.reason };
      }
      detailReasons.add(detail.reason);
      continue;
    }
    if (resolved) {
      const sameAddress = resolved.objectId.toLowerCase() === detail.addressId.toLowerCase()
        && resolved.easting === detail.point.easting
        && resolved.northing === detail.point.northing;
      if (sameAddress) continue;
      return { status: "no_match", reason: "ambiguous_exact_match" };
    }
    resolved = { ...detail.point, objectId: detail.addressId };
  }

  if (resolved) return { status: "matched", ...resolved };
  if (detailReasons.size === 1) {
    return { status: "no_match", reason: [...detailReasons][0] };
  }
  return { status: "no_match", reason: "no_exact_detail_match" };
}

function getGeocodingSql(deadline?: number) {
  if (deadline === undefined) return getSql();
  assertBeforeDeadline(deadline);
  return getSql({ signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
}

async function postgisReady(deadline?: number) {
  const sql = getGeocodingSql(deadline);
  if (!sql) return false;
  const rows = await sql`
    select exists(
      select 1 from pg_extension where extname = 'postgis'
    ) as ready
  `;
  return Boolean(rows[0]?.ready);
}

function profileAddressFromRow(row: Record<string, unknown>): DirectoryPublicAddress {
  return {
    addressLine1: String(row.address_line1 ?? "").trim(),
    postalCode: String(row.postal_code ?? "").trim(),
    city: String(row.city ?? "").trim(),
    municipality: String(row.municipality ?? "").trim(),
  };
}

function selectedAddressFromRow(row: Record<string, unknown>) {
  try {
    return selectDirectoryGeocodingAddress({
      profileAddress: profileAddressFromRow(row),
      scbWorkplaces: row.scb_workplaces,
      scbConflicts: row.scb_conflicts,
    });
  } catch {
    return null;
  }
}

function hasCurrentGeocodedPoint(row: Record<string, unknown>) {
  if (typeof row.has_current_coordinates === "boolean") {
    return row.has_current_coordinates;
  }

  const latitude = row.latitude;
  const longitude = row.longitude;
  const hasCoordinates = latitude !== null
    && latitude !== undefined
    && longitude !== null
    && longitude !== undefined;
  if (!hasCoordinates) return false;

  const geocodedAt = Date.parse(String(row.geocoded_at ?? ""));
  const workplaceChangedAt = Date.parse(String(
    row.scb_workplace_changed_at ?? row.scb_last_synced_at ?? "",
  ));
  // Preserve injected legacy-row semantics; Production computes this freshness in SQL.
  if (!Number.isFinite(geocodedAt) || !Number.isFinite(workplaceChangedAt)) return true;
  return geocodedAt >= workplaceChangedAt;
}

function rowNeedsGeocodingAttempt(row: Record<string, unknown>) {
  if (hasCurrentGeocodedPoint(row)) return false;
  const selectedAddress = selectedAddressFromRow(row);
  if (!selectedAddress) return false;
  const source = String(row.geocode_source ?? "");
  if (!isDirectoryGeocodingNoMatchSource(source)) return true;
  return shouldRetryDirectoryNoMatchAfterRegisterUnitFix(source)
    || Date.parse(String(row.scb_workplace_changed_at ?? ""))
      > Date.parse(String(row.geocoded_at ?? ""));
}

/** Preserves legacy injected-row semantics while Production uses one aggregate result row. */
function providerCountsFromRows(rows: Record<string, unknown>[]) {
  let geocoded = 0;
  let remaining = 0;
  let needsReview = 0;
  let unavailable = 0;
  for (const row of rows) {
    if (hasCurrentGeocodedPoint(row)) {
      geocoded += 1;
      continue;
    }
    if (rowNeedsGeocodingAttempt(row)) {
      remaining += 1;
      continue;
    }
    if (isDirectoryGeocodingNoMatchSource(row.geocode_source)) {
      needsReview += 1;
      continue;
    }
    unavailable += 1;
  }
  return { total: rows.length, geocoded, remaining, needsReview, unavailable };
}

/** Returns scalar provider geocoding status without materializing provider/SCB payloads in Node. */
async function providerCounts(deadline?: number) {
  const sql = getGeocodingSql(deadline);
  if (!sql) {
    return { total: 0, geocoded: 0, remaining: 0, needsReview: 0, unavailable: 0 };
  }
  const anyNoMatchPattern = `${NO_MATCH_SOURCE}:%`;
  const rows = await sql`
    with provider_state as (
      select
        profile.organization_number,
        location.latitude::float8 as latitude,
        location.longitude::float8 as longitude,
        location.geocode_source,
        location.geocoded_at,
        scb.last_synced_at as scb_last_synced_at,
        scb.provenance #>> '{workplaceChangedAt}' as scb_workplace_changed_at,
        (
          location.latitude is not null
          and location.longitude is not null
          and location.geocoded_at is not null
          and location.geocoded_at >= coalesce(
            nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
            scb.last_synced_at
          )
        ) as has_current_coordinates,
        scb.workplaces as scb_workplaces,
        scb.conflicts as scb_conflicts,
        case
          when jsonb_typeof(scb.workplaces) is distinct from 'array' then false
          when jsonb_array_length(scb.workplaces) <> 1 then false
          when jsonb_typeof(scb.workplaces -> 0) is distinct from 'object' then false
          when jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress') is distinct from 'object' then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'addressLine'), '') not in ('string') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'postalCode'), '') not in ('string', 'number') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'city'), '') not in ('string') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'municipality'), '') not in ('string', 'number') then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'addressLine'), '') is null then false
          when btrim(scb.workplaces #>> '{0,visitingAddress,postalCode}') !~ '^[1-9][0-9]{2}[[:space:]]?[0-9]{2}$' then false
          when btrim(scb.workplaces #>> '{0,visitingAddress,addressLine}') ~* '^(box|postbox|p[.]?[[:space:]]*o[.]?[[:space:]]*box)([[:space:]]|[0-9]|$)' then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'postalCode'), '') is null then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'city'), '') is null then false
          when nullif(btrim(scb.workplaces -> 0 ->> 'municipality'), '') is null then false
          when scb.conflicts is null then false
          when jsonb_typeof(scb.conflicts) is distinct from 'array' then false
          else jsonb_array_length(scb.conflicts) = 0
        end as has_safe_workplace
      from company_directory_profiles profile
      left join company_directory_business_locations location on location.profile_id = profile.id
      left join company_directory_scb_enrichment scb on scb.profile_id = profile.id
      where profile.publication_status = 'published'
        and profile.is_active = true
        and profile.privacy_blocked = false
        and profile.organization_kind = 'juridical_person'
        and exists (
          select 1
          from company_directory_profile_services relation
          where relation.profile_id = profile.id
            and relation.is_active = true
            and relation.public_visible = true
        )
    ), categorized_provider as (
      select *, (
        has_safe_workplace and (
          coalesce(geocode_source, '') not like all(${DIRECTORY_GEOCODING_TERMINAL_FAILURE_PATTERNS}::text[])
          or geocode_source = any(${DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES}::text[])
          or coalesce(geocoded_at < nullif(scb_workplace_changed_at, '')::timestamptz, false)
        )
      ) as can_attempt
      from provider_state
    )
    select
      count(*)::int as total,
      count(*) filter (
        where has_current_coordinates
      )::int as geocoded,
      count(*) filter (
        where not has_current_coordinates
          and can_attempt
      )::int as remaining,
      count(*) filter (
        where not has_current_coordinates
          and not can_attempt
          and (
            coalesce(geocode_source, '') = ${NO_MATCH_SOURCE}
            or coalesce(geocode_source, '') like ${anyNoMatchPattern}
          )
      )::int as needs_review,
      count(*) filter (
        where not has_current_coordinates
          and not can_attempt
          and not (
            coalesce(geocode_source, '') = ${NO_MATCH_SOURCE}
            or coalesce(geocode_source, '') like ${anyNoMatchPattern}
          )
      )::int as unavailable
    from categorized_provider
  `;

  const aggregate = rows[0] as Record<string, unknown> | undefined;
  if (
    aggregate
    && aggregate.total !== undefined
    && aggregate.geocoded !== undefined
    && aggregate.remaining !== undefined
    && aggregate.needs_review !== undefined
    && aggregate.unavailable !== undefined
  ) {
    return {
      total: Number(aggregate.total) || 0,
      geocoded: Number(aggregate.geocoded) || 0,
      remaining: Number(aggregate.remaining) || 0,
      needsReview: Number(aggregate.needs_review) || 0,
      unavailable: Number(aggregate.unavailable) || 0,
    };
  }

  // Compatibility for existing injected SQL test doubles; real DB execution returns the aggregate row above.
  return providerCountsFromRows(rows as Record<string, unknown>[]);
}

export async function getDirectoryGeocodingStatus(): Promise<DirectoryGeocodingStatus> {
  const config = getGeocodingConfig();
  const [postgis, counts] = await Promise.all([postgisReady(), providerCounts()]);
  return {
    enabled: config.enabled,
    configured: config.configured,
    postgisReady: postgis,
    providerTotal: counts.total,
    pilotTotal: counts.total,
    geocoded: counts.geocoded,
    remaining: counts.remaining,
    needsReview: counts.needsReview,
    unavailable: counts.unavailable,
  };
}

async function markNoMatch(
  profileId: string,
  reason: DirectoryGeocodingNoMatchReason,
  addressSource: DirectoryGeocodingAddressSource,
  workplaceBoundaryToken: string,
  deadline?: number,
) {
  const sql = getGeocodingSql(deadline);
  if (!sql) return;
  const source = buildDirectoryGeocodingNoMatchSource(reason, addressSource);
  await sql`
    insert into company_directory_business_locations (
      profile_id, geocode_source, geocode_precision, geocode_confidence,
      is_public, geocoded_at, updated_at
    )
    select
      ${profileId}::uuid, ${source}, 'unknown', 0, false, now(), now()
    where exists (
      select 1
      from company_directory_scb_enrichment current_scb
      where current_scb.profile_id = ${profileId}::uuid
        and coalesce(
          nullif(current_scb.provenance #>> '{workplaceChangedAt}', ''),
          current_scb.last_synced_at::text
        ) = ${workplaceBoundaryToken}
    )
    on conflict (profile_id) do update set
      latitude = null,
      longitude = null,
      geocode_source = excluded.geocode_source,
      geocode_precision = excluded.geocode_precision,
      geocode_confidence = excluded.geocode_confidence,
      is_public = false,
      geocoded_at = excluded.geocoded_at,
      updated_at = now()
    where company_directory_business_locations.latitude is null
       or company_directory_business_locations.longitude is null
       or company_directory_business_locations.geocoded_at is null
       or company_directory_business_locations.geocoded_at < ${workplaceBoundaryToken}::timestamptz
  `;
}

/** Marks a failed upstream attempt so later fresh providers rotate ahead without overwriting coordinates. */
async function markTransientError(
  profileId: string,
  workplaceBoundaryToken: string,
  deadline?: number,
) {
  const sql = getGeocodingSql(deadline);
  if (!sql) return;
  await sql`
    insert into company_directory_business_locations (
      profile_id, geocode_source, geocode_precision, geocode_confidence,
      is_public, updated_at
    )
    select
      ${profileId}::uuid, ${TRANSIENT_ERROR_SOURCE}, 'unknown', 0, false, now()
    where exists (
      select 1
      from company_directory_scb_enrichment current_scb
      where current_scb.profile_id = ${profileId}::uuid
        and coalesce(
          nullif(current_scb.provenance #>> '{workplaceChangedAt}', ''),
          current_scb.last_synced_at::text
        ) = ${workplaceBoundaryToken}
    )
    on conflict (profile_id) do update set
      geocode_source = excluded.geocode_source,
      geocode_precision = excluded.geocode_precision,
      geocode_confidence = excluded.geocode_confidence,
      is_public = false,
      updated_at = now()
    where company_directory_business_locations.latitude is null
       or company_directory_business_locations.longitude is null
       or company_directory_business_locations.geocoded_at is null
       or company_directory_business_locations.geocoded_at < ${workplaceBoundaryToken}::timestamptz
  `;
}

export async function geocodeDirectoryProviderPointsFromAdmin(
  limit = DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH,
): Promise<DirectoryGeocodingBatchResult> {
  const actionDeadline = Date.now() + GEOCODING_ACTION_BUDGET_MS;
  await requireSuperAdmin();
  return geocodeDirectoryProviderPoints(limit, actionDeadline, false);
}

/** The authenticated Directory sync route calls this after its existing work has finished. */
export async function geocodeDirectoryProviderPointsFromScheduler(
  latestDeadlineAt: number,
  syncStartedAt = Date.now(),
) {
  if (process.env.COMPANY_DIRECTORY_AUTOMATIC_GEOCODING_ENABLED !== "true") {
    return { skipped: true, reason: "disabled" } as const;
  }
  if (!getGeocodingConfig().configured) return { skipped: true, reason: "not_configured" } as const;
  if (latestDeadlineAt - Date.now() < SCHEDULED_GEOCODING_MIN_BUDGET_MS) {
    return { skipped: true, reason: "insufficient_time" } as const;
  }
  const settings = await getDirectoryGeocodingSettings();
  const deadlineAt = Math.min(
    latestDeadlineAt,
    syncStartedAt + settings.durationSeconds * 1_000 - DIRECTORY_SYNC_DEADLINE_BUFFER_MS,
  );
  if (deadlineAt - Date.now() < SCHEDULED_GEOCODING_MIN_BUDGET_MS) {
    return { skipped: true, reason: "insufficient_time" } as const;
  }
  const sql = getGeocodingSql(deadlineAt);
  if (!sql) throw new Error("Database is not configured");

  // The existing partial unique index permits only one running batch per provider.
  await sql`
    update company_directory_sync_runs
    set status = 'failed', completed_at = now(), error_count = 1,
        error_summary = 'Scheduled geocoding run expired'
    where provider = ${AUTOMATIC_DIRECTORY_GEOCODING_PROVIDER}
      and status = 'running' and started_at < now() - interval '10 minutes'
  `;
  const [run] = await sql`
    insert into company_directory_sync_runs (provider, status)
    values (${AUTOMATIC_DIRECTORY_GEOCODING_PROVIDER}, 'running')
    on conflict do nothing
    returning id::text
  `;
  if (!run) return { skipped: true, reason: "already_running" } as const;

  let result: DirectoryGeocodingBatchResult;
  try {
    result = await geocodeDirectoryProviderPoints(
      settings.batchSize,
      deadlineAt - SCHEDULED_GEOCODING_HISTORY_RESERVE_MS,
      true,
    );
  } catch (error) {
    await sql`
      update company_directory_sync_runs
      set status = 'failed', completed_at = now(), error_count = 1,
          error_summary = 'Scheduled geocoding failed'
      where id = ${run.id}::uuid and status = 'running'
    `;
    throw error;
  }
  await sql`
    update company_directory_sync_runs
    set status = ${result.errors > 0 ? "failed" : "completed"}, completed_at = now(), scanned_count = ${result.attempted},
        upserted_count = ${result.geocoded}, blocked_count = ${result.noMatch},
        error_count = ${result.errors}
    where id = ${run.id}::uuid and status = 'running'
  `;
  return { skipped: false, ...result } as const;
}

async function geocodeDirectoryProviderPoints(
  limit: number,
  actionDeadline: number,
  scheduled: boolean,
): Promise<DirectoryGeocodingBatchResult> {
  const processingDeadline = actionDeadline - GEOCODING_FINAL_COUNTS_RESERVE_MS;
  const sql = getGeocodingSql(processingDeadline);
  if (!sql) throw new Error("Database is not configured");
  const config = getGeocodingConfig();
  if (!config.configured) throw new Error("Lantmäteriet geocoding is not configured");
  assertBeforeDeadline(actionDeadline);
  if (!(await postgisReady(processingDeadline))) throw new Error("PostGIS is not installed");

  assertBeforeDeadline(processingDeadline);
  const boundedLimit = Math.max(
    1,
    Math.min(DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH, Math.floor(Number(limit) || DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH)),
  );
  const rows = await sql`
    with runnable_provider as (
      select
        profile.id::text,
        profile.organization_number,
        profile.display_name,
        profile.category_slug,
        profile.address_line1,
        profile.postal_code,
        profile.city,
        profile.municipality,
        location.latitude::float8 as latitude,
        location.longitude::float8 as longitude,
        location.geocode_source,
        location.geocoded_at,
        location.updated_at as location_updated_at,
        coalesce((
          ${scheduled}::boolean
          and (location.latitude is null or location.longitude is null)
          and location.geocode_source = any(${PERIODIC_RETRY_SOURCES}::text[])
          and location.geocoded_at < now() - interval '14 days'
          and scb.source_payload_hash <> ''
          and scb.conflicts = '[]'::jsonb
          and scb.last_synced_at >= now() - interval '7 days'
          and scb.last_synced_at > location.geocoded_at
          and scb.organization_number = regexp_replace(profile.organization_number, '[^0-9]', '', 'g')
          and scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
          and nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz <= location.geocoded_at
        ), false) as periodic_retry,

        scb.last_synced_at as scb_last_synced_at,
        scb.last_synced_at::text as scb_last_synced_token,
        scb.provenance #>> '{workplaceChangedAt}' as scb_workplace_changed_at,
        (
          location.latitude is not null
          and location.longitude is not null
          and location.geocoded_at is not null
          and location.geocoded_at >= coalesce(
            nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
            scb.last_synced_at
          )
        ) as has_current_coordinates,
        scb.workplaces as scb_workplaces,
        scb.conflicts as scb_conflicts,
        case
          when jsonb_typeof(scb.workplaces) is distinct from 'array' then false
          when jsonb_array_length(scb.workplaces) <> 1 then false
          when jsonb_typeof(scb.workplaces -> 0) is distinct from 'object' then false
          when jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress') is distinct from 'object' then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'addressLine'), '') not in ('string') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'postalCode'), '') not in ('string', 'number') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'visitingAddress' -> 'city'), '') not in ('string') then false
          when coalesce(jsonb_typeof(scb.workplaces -> 0 -> 'municipality'), '') not in ('string', 'number') then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'addressLine'), '') is null then false
          when btrim(scb.workplaces #>> '{0,visitingAddress,postalCode}') !~ '^[1-9][0-9]{2}[[:space:]]?[0-9]{2}$' then false
          when btrim(scb.workplaces #>> '{0,visitingAddress,addressLine}') ~* '^(box|postbox|p[.]?[[:space:]]*o[.]?[[:space:]]*box)([[:space:]]|[0-9]|$)' then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'postalCode'), '') is null then false
          when nullif(btrim(scb.workplaces -> 0 -> 'visitingAddress' ->> 'city'), '') is null then false
          when nullif(btrim(scb.workplaces -> 0 ->> 'municipality'), '') is null then false
          when scb.conflicts is null then false
          when jsonb_typeof(scb.conflicts) is distinct from 'array' then false
          else jsonb_array_length(scb.conflicts) = 0
        end as has_safe_workplace
      from company_directory_profiles profile
      left join company_directory_business_locations location on location.profile_id = profile.id
      left join company_directory_scb_enrichment scb on scb.profile_id = profile.id
      where profile.publication_status = 'published'
        and profile.is_active = true
        and profile.privacy_blocked = false
        and profile.organization_kind = 'juridical_person'
        and exists (
          select 1
          from company_directory_profile_services relation
          where relation.profile_id = profile.id
            and relation.is_active = true
            and relation.public_visible = true
        )
        and (
          location.latitude is null
          or location.longitude is null
          or location.geocoded_at is null
          or location.geocoded_at < coalesce(
            nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
            scb.last_synced_at
          )
        )
    )
    select
      id,
      organization_number,
      display_name,
      category_slug,
      address_line1,
      postal_code,
      city,
      municipality,
      latitude,
      longitude,
      geocode_source,
      geocoded_at,
      location_updated_at,
      periodic_retry,
      scb_last_synced_at,
      scb_last_synced_token,
      scb_workplace_changed_at,
      has_current_coordinates,
      scb_workplaces,
      scb_conflicts
    from runnable_provider
    where has_safe_workplace = true
      and scb_last_synced_at is not null
      and not has_current_coordinates
      and (
        periodic_retry
        or coalesce(geocode_source, '') not like all(${DIRECTORY_GEOCODING_TERMINAL_FAILURE_PATTERNS}::text[])
        or geocode_source = any(${DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES}::text[])
        or coalesce(geocoded_at < nullif(scb_workplace_changed_at, '')::timestamptz, false)
      )
      and (
        not ${scheduled}::boolean
        or geocode_source is distinct from ${TRANSIENT_ERROR_SOURCE}
        or location_updated_at < now() - interval '1 day'
      )
    order by
      periodic_retry asc,
      case when periodic_retry then geocoded_at end asc,
      case when geocode_source = ${TRANSIENT_ERROR_SOURCE} then 1 else 0 end,
      case when geocode_source = ${TRANSIENT_ERROR_SOURCE} then location_updated_at end asc nulls first,
      category_slug,
      display_name,
      id
    limit ${boundedLimit}
  `;

  // Keep the in-process predicate as defense-in-depth for injected test doubles and future query drift.
  let periodicRetries = 0;
  const candidates = (rows as Record<string, unknown>[])
    .filter((row) => {
      if (rowNeedsGeocodingAttempt(row)) return true;
      if (!scheduled || row.periodic_retry !== true || periodicRetries >= MAX_PERIODIC_RETRIES_PER_RUN
        || !PERIODIC_RETRY_SOURCES.includes(String(row.geocode_source))
        || hasCurrentGeocodedPoint(row) || !selectedAddressFromRow(row)) return false;
      periodicRetries += 1;
      return true;
    })
    .slice(0, boundedLimit);

  let attempted = 0;
  let geocoded = 0;
  let noMatch = 0;
  let errors = 0;

  for (const row of candidates) {
    if (Date.now() >= processingDeadline) break;
    const selectedAddress = selectedAddressFromRow(row);
    const scbLastSyncedToken = String(row.scb_last_synced_token ?? "").trim();
    const scbWorkplaceChangedToken = String(row.scb_workplace_changed_at ?? "").trim();
    const scbWorkplaceBoundaryToken = scbWorkplaceChangedToken || scbLastSyncedToken;
    if (!selectedAddress || !scbWorkplaceBoundaryToken) continue;
    attempted += 1;
    const profile: PilotProfile = {
      id: String(row.id),
      organizationNumber: String(row.organization_number),
      companyName: String(row.display_name),
      addressLine1: selectedAddress.address.addressLine1,
      postalCode: selectedAddress.address.postalCode,
      city: selectedAddress.address.city,
      municipality: selectedAddress.address.municipality,
      addressSource: selectedAddress.source,
    };
    try {
      const resolution = await resolveOfficialAddress(profile, config, processingDeadline);
      assertBeforeDeadline(processingDeadline);
      if (resolution.status === "no_match") {
        await markNoMatch(
          profile.id,
          resolution.reason,
          profile.addressSource,
          scbWorkplaceBoundaryToken,
          processingDeadline,
        );
        noMatch += 1;
        continue;
      }
      assertBeforeDeadline(processingDeadline);
      const saved = await sql`
        with transformed as (
          select ST_Transform(
            ST_SetSRID(ST_MakePoint(${resolution.easting}, ${resolution.northing}), 3006),
            4326
          ) as point
        )
        insert into company_directory_business_locations (
          profile_id, latitude, longitude, geocode_source, geocode_precision,
          geocode_confidence, is_public, geocoded_at, updated_at
        )
        select
          ${profile.id}::uuid,
          ST_Y(point),
          ST_X(point),
          ${GEOCODE_SOURCE},
          'address',
          100,
          true,
          now(),
          now()
        from transformed
        where exists (
          select 1
          from company_directory_scb_enrichment current_scb
          join company_directory_profiles current_profile on current_profile.id = current_scb.profile_id
          where current_scb.profile_id = ${profile.id}::uuid
            and current_profile.publication_status = 'published'
            and current_scb.conflicts = '[]'::jsonb
            and current_scb.organization_number = regexp_replace(current_profile.organization_number, '[^0-9]', '', 'g')
            and current_profile.is_active = true
            and current_profile.privacy_blocked = false
            and current_profile.organization_kind = 'juridical_person'
            and exists (
              select 1 from company_directory_profile_services current_service
              where current_service.profile_id = current_profile.id
                and current_service.is_active = true
                and current_service.public_visible = true
            )
            and coalesce(
              nullif(current_scb.provenance #>> '{workplaceChangedAt}', ''),
              current_scb.last_synced_at::text
            ) = ${scbWorkplaceBoundaryToken}
        )
        on conflict (profile_id) do update set
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          geocode_source = excluded.geocode_source,
          geocode_precision = excluded.geocode_precision,
          geocode_confidence = excluded.geocode_confidence,
          is_public = excluded.is_public,
          geocoded_at = excluded.geocoded_at,
          updated_at = now()
        where company_directory_business_locations.latitude is null
           or company_directory_business_locations.longitude is null
           or company_directory_business_locations.geocoded_at is null
           or company_directory_business_locations.geocoded_at < ${scbWorkplaceBoundaryToken}::timestamptz
        returning profile_id
      `;
      if (saved[0]) geocoded += 1;
    } catch (error) {
      const deadlineExceeded = classifyDirectoryGeocodingBatchError(error) === "deadline"
        || Date.now() >= processingDeadline;
      if (deadlineExceeded && !scheduled) break;
      errors += 1;
      try {
        // A slow address should cool down before the next scheduled batch selects candidates.
        const markerDeadline = deadlineExceeded
          ? actionDeadline - SCHEDULED_GEOCODING_FINAL_COUNTS_RESERVE_MS
          : processingDeadline;
        await markTransientError(profile.id, scbWorkplaceBoundaryToken, markerDeadline);
      } catch (markerError) {
        if (deadlineExceeded) throw markerError;
        if (classifyDirectoryGeocodingBatchError(markerError) === "deadline") break;
      }
      if (deadlineExceeded) break;
    }
  }

  const counts = await providerCounts(actionDeadline);
  return {
    attempted,
    geocoded,
    noMatch,
    errors,
    remaining: counts.remaining,
    needsReview: counts.needsReview,
  };
}

/** Legacy alias retained for existing diagnostics/tests while GEO PR2 moves the Admin UI to provider-wide geocoding. */
export async function geocodeDirectoryPilotFromAdmin(limit = DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH) {
  return geocodeDirectoryProviderPointsFromAdmin(limit);
}
