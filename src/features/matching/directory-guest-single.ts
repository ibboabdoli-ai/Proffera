import "server-only";

import {
  directoryGuestMatchRadius,
  rankDirectoryGuestCandidates,
  type DirectoryGuestLeadMatch,
  type DirectoryGuestOffer,
} from "./directory-guest";
import { classifyDirectoryMarketplaceReadiness } from "@/lib/company-directory-marketplace-readiness";
import {
  DIRECTORY_PILOT_LOCATIONS,
  DIRECTORY_PILOT_MUNICIPALITY_TOKENS,
} from "@/lib/company-directory-policy";
import { getSql } from "@/lib/db/server";
import { serviceCategoryForQuoteCategory } from "@/lib/service-catalog";

type GuestLead = DirectoryGuestLeadMatch["lead"];
type CandidateRows = Parameters<typeof rankDirectoryGuestCandidates>[1];

const PILOT_LOCATION_CSV = DIRECTORY_PILOT_LOCATIONS.join(",");
const PILOT_MUNICIPALITY_CSV = DIRECTORY_PILOT_MUNICIPALITY_TOKENS.join(",");

function text(value: unknown) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function finiteCoordinate(value: unknown, minimum: number, maximum: number) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

function finiteRadius(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 300 ? parsed : null;
}

function leadCoordinates(lead: Pick<GuestLead, "customer_latitude" | "customer_longitude">) {
  const latitude = finiteCoordinate(lead.customer_latitude, -90, 90);
  const longitude = finiteCoordinate(lead.customer_longitude, -180, 180);
  if (latitude === null || longitude === null) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { latitude, longitude };
}

function normalizeLead(row: Record<string, unknown>): GuestLead {
  return {
    id: text(row.id),
    reference_id: text(row.reference_id),
    category: text(row.category),
    service_type: text(row.service_type),
    city: text(row.city),
    postal_code: text(row.postal_code),
    description: text(row.description),
    status: text(row.status),
    customer_latitude: finiteCoordinate(row.customer_latitude, -90, 90),
    customer_longitude: finiteCoordinate(row.customer_longitude, -180, 180),
    created_at: text(row.created_at),
  };
}

function normalizeOffer(row: Record<string, unknown>): DirectoryGuestOffer {
  return {
    offerId: text(row.offer_id),
    companyName: text(row.display_name),
    profileSlug: text(row.public_slug),
    status: text(row.status),
    priceKind: text(row.price_kind),
    currency: text(row.currency) || "SEK",
    amountMinor: Number(row.amount_minor ?? 0),
    availableDate: text(row.available_date),
    companyNote: text(row.company_note),
    submittedAt: text(row.submitted_at),
  };
}

export async function getDirectoryGuestLeadMatch(quoteRequestId: string) {
  const sql = getSql();
  if (!sql) {
    return {
      ok: false as const,
      message: "Databasen är inte konfigurerad.",
      match: null as DirectoryGuestLeadMatch | null,
    };
  }

  try {
    const leadRows = await sql`
      select
        request.id::text,
        request.reference_id,
        request.category,
        request.service_type,
        request.city,
        request.postal_code,
        request.description,
        request.status,
        case
          when nullif(to_jsonb(request)->>'customer_verified_latitude', '') is not null
            and nullif(to_jsonb(request)->>'customer_verified_longitude', '') is not null
          then nullif(to_jsonb(request)->>'customer_verified_latitude', '')::float8
          else request.customer_latitude::float8
        end as customer_latitude,
        case
          when nullif(to_jsonb(request)->>'customer_verified_latitude', '') is not null
            and nullif(to_jsonb(request)->>'customer_verified_longitude', '') is not null
          then nullif(to_jsonb(request)->>'customer_verified_longitude', '')::float8
          else request.customer_longitude::float8
        end as customer_longitude,
        request.created_at::text
      from quote_requests request
      where request.id = ${quoteRequestId}::uuid
        and request.status in ('submitted', 'pending_review', 'approved', 'matched', 'answered')
      limit 1
    `;

    const leadRow = (leadRows as Record<string, unknown>[])[0];
    if (!leadRow) return { ok: true as const, match: null as DirectoryGuestLeadMatch | null };
    const lead = normalizeLead(leadRow);

    const offerRows = await sql`
      select
        offer.id::text as offer_id,
        offer.status,
        offer.price_kind,
        offer.currency,
        offer.amount_minor,
        offer.available_date::text,
        offer.company_note,
        offer.submitted_at::text,
        profile.display_name,
        profile.public_slug
      from marketplace_quote_offers offer
      join marketplace_quote_invitations invitation on invitation.id = offer.invitation_id
      join company_directory_profiles profile on profile.id = offer.profile_id
      where offer.quote_request_id = ${quoteRequestId}::uuid
      order by offer.submitted_at desc, offer.id desc
    `;
    const offers = (offerRows as Record<string, unknown>[]).map(normalizeOffer);

    const requiredCategory = serviceCategoryForQuoteCategory(lead.category);
    if (!requiredCategory) {
      return { ok: true as const, match: { lead, candidates: [], offers, radiusKm: null } };
    }

    const origin = leadCoordinates(lead);
    const originLatitude = origin?.latitude ?? null;
    const originLongitude = origin?.longitude ?? null;
    const locality = text(lead.city).toLocaleLowerCase("sv-SE");
    if (!origin && !locality) {
      return { ok: true as const, match: { lead, candidates: [], offers, radiusKm: null } };
    }

    const candidateRows = await sql`
      with candidate_pool as (
        select
          profile.id::text as profile_id,
          profile.public_slug,
          profile.display_name,
          scb.workplaces->0->'visitingAddress'->>'city' as city,
          scb.workplaces->0->>'municipality' as municipality,
          profile.category_slug,
          profile.quality_score,
          profile.publication_status,
          profile.is_active,
          profile.privacy_blocked,
          profile.organization_kind,
          profile.claimed_workspace_id::text as claimed_workspace_id,
          facts.advertising_blocked,
          relation.service_slug,
          service.label as service_name,
          category.label as service_category,
          case
            when location.geocoded_at is not null
              and location.geocoded_at >= coalesce(
                nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
                scb.last_synced_at
              )
            then location.latitude::float8
            else null
          end as latitude,
          case
            when location.geocoded_at is not null
              and location.geocoded_at >= coalesce(
                nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
                scb.last_synced_at
              )
            then location.longitude::float8
            else null
          end as longitude,
          location.geocode_source,
          location.geocode_precision,
          location.geocode_confidence,
          case
            when location.geocoded_at is not null
              and location.geocoded_at >= coalesce(
                nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
                scb.last_synced_at
              )
            then location.geocoded_at::text
            else null
          end as geocoded_at,
          location.is_public as location_is_public,
          service_area.radius_km::float8 as service_area_radius_km,
          scb.email as recipient_email,
          scb.phone as scb_phone,
          scb.workplaces as scb_workplaces,
          scb.conflicts as scb_conflicts,
          (
            facts.source_payload_hash <> ''
            and facts.last_synced_at >= profile.last_synced_at
            and facts.deregistration_date is null
            and facts.advertising_blocked is false
            and case
              when jsonb_typeof(facts.ongoing_procedures) = 'array'
                then jsonb_array_length(facts.ongoing_procedures) = 0
              else false
            end
            and scb.source_payload_hash <> ''
            and scb.last_synced_at >= now() - interval '7 days'
            and scb.last_synced_at >= profile.last_synced_at
            and scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
            and scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = facts.last_synced_at::text
            and jsonb_typeof(scb.conflicts) = 'array'
            and jsonb_array_length(scb.conflicts) = 0
            and jsonb_typeof(scb.workplaces) = 'array'
            and jsonb_array_length(scb.workplaces) = 1
            and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
            and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
            and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
            and nullif(btrim(scb.workplaces->0->>'municipality'), '') is not null
            and (
              translate(lower(btrim(scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
              or translate(lower(btrim(scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
            )
          ) as has_current_authority
        from company_directory_profiles profile
        join company_directory_profile_services relation
          on relation.profile_id = profile.id
         and relation.is_active = true
         and relation.public_visible = true
        join company_directory_services service
          on service.slug = relation.service_slug
         and service.is_active = true
        join company_directory_service_categories category
          on category.slug = service.category_slug
         and category.is_active = true
        join company_directory_business_locations location
          on location.profile_id = profile.id
         and location.latitude is not null
         and location.longitude is not null
        join company_directory_official_facts facts
          on facts.profile_id = profile.id
        join company_directory_scb_enrichment scb
          on scb.profile_id = profile.id
         and coalesce(scb.email, '') <> ''
        left join lateral (
          select area.radius_km
          from company_directory_service_areas area
          where area.profile_id = profile.id
            and area.public_visible = true
            and area.confirmed_at is not null
            and area.radius_km between 1 and 300
            and (area.service_slug = relation.service_slug or area.service_slug is null)
          order by case when area.service_slug = relation.service_slug then 0 else 1 end
          limit 1
        ) service_area on true
        where profile.publication_status = 'published'
          and profile.category_slug = ${requiredCategory}
          and profile.claimed_workspace_id is null
          and profile.organization_kind = 'juridical_person'
          and profile.is_active = true
          and profile.privacy_blocked = false
          and (
            (
              ${originLatitude}::float8 is not null
              and ${originLongitude}::float8 is not null
              and location.geocoded_at is not null
              and location.geocoded_at >= coalesce(
                nullif(scb.provenance #>> '{workplaceChangedAt}', '')::timestamptz,
                scb.last_synced_at
              )
              and 6371 * 2 * asin(
                sqrt(
                  least(
                    1,
                    power(sin(radians(location.latitude - ${originLatitude}::float8) / 2), 2)
                    + cos(radians(${originLatitude}::float8))
                    * cos(radians(location.latitude))
                    * power(sin(radians(location.longitude - ${originLongitude}::float8) / 2), 2)
                  )
                )
              ) <= 300
            )
            or (
              ${originLatitude}::float8 is null
              and (
                translate(lower(btrim(scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = ${locality}
                or translate(lower(btrim(scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = ${locality}
              )
            )
          )
      )
      select *
      from candidate_pool
      where has_current_authority = true
      order by (service_area_radius_km is not null) desc, quality_score desc, display_name asc, service_slug asc
      limit 500
    `;

    const candidatesInput = (candidateRows as Record<string, unknown>[]).flatMap((row) => {
      if (row.has_current_authority !== true) return [];
      const readiness = classifyDirectoryMarketplaceReadiness({
        publicationStatus: row.publication_status,
        isActive: row.is_active,
        privacyBlocked: row.privacy_blocked,
        organizationKind: row.organization_kind,
        claimedWorkspaceId: row.claimed_workspace_id,
        hasPublicService: true,
        advertisingBlocked: row.advertising_blocked,
        latitude: row.latitude,
        longitude: row.longitude,
        geocodeSource: row.geocode_source,
        geocodePrecision: row.geocode_precision,
        geocodeConfidence: row.geocode_confidence,
        geocodedAt: row.geocoded_at,
        locationIsPublic: row.location_is_public,
        scbWorkplaces: row.scb_workplaces,
        scbEmail: row.recipient_email,
        scbPhone: row.scb_phone,
        scbConflicts: row.scb_conflicts,
      });
      if (!readiness.autoOutreachReady) return [];
      return [{
        profileId: text(row.profile_id),
        slug: text(row.public_slug),
        companyName: text(row.display_name),
        city: text(row.city),
        municipality: text(row.municipality),
        categorySlug: text(row.category_slug),
        serviceSlug: text(row.service_slug),
        serviceName: text(row.service_name),
        serviceCategory: text(row.service_category),
        qualityScore: Number(row.quality_score ?? 0),
        latitude: finiteCoordinate(row.latitude, -90, 90),
        longitude: finiteCoordinate(row.longitude, -180, 180),
        providerPointVerified: readiness.hasVerifiedCoordinates,
        serviceAreaRadiusKm: finiteRadius(row.service_area_radius_km),
        recipientEmail: readiness.businessEmail,
        scbConflicts: row.scb_conflicts as CandidateRows[number]["scbConflicts"],
      }];
    }) satisfies CandidateRows;

    const candidates = rankDirectoryGuestCandidates(lead, candidatesInput)
      .filter((candidate) => Boolean(candidate.recipientEmail)
        && candidate.contactBasis === "official_business_register");
    return {
      ok: true as const,
      match: {
        lead,
        candidates,
        offers,
        radiusKm: directoryGuestMatchRadius(candidates),
      },
    };
  } catch (error) {
    console.error("Failed to load Marketplace match for quote request", { quoteRequestId, error });
    return {
      ok: false as const,
      message: "Kunde inte läsa gästmatchningen.",
      match: null as DirectoryGuestLeadMatch | null,
    };
  }
}
