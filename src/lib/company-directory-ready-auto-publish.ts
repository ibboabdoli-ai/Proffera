import "server-only";

import { assessCompanyDirectoryCategoryConfidence } from "@/lib/company-directory-category-confidence";
import { autoPublishCompanyDirectoryProfileIfSafe } from "@/lib/company-directory-publication";
import {
  DIRECTORY_PILOT_LOCATIONS,
  DIRECTORY_PILOT_MUNICIPALITY_TOKENS,
} from "@/lib/company-directory-policy";
import { getSql } from "@/lib/db/server";

const DEFAULT_READY_AUTO_PUBLISH_BATCH_SIZE = 10;
const MAX_READY_AUTO_PUBLISH_BATCH_SIZE = 20;
const READY_AUTO_PUBLISH_SCAN_SIZE = 25;
const READY_AUTO_PUBLISH_ROTATION_MS = 15 * 60 * 1000;
const PILOT_LOCATION_CSV = DIRECTORY_PILOT_LOCATIONS.join(",");
const PILOT_MUNICIPALITY_CSV = DIRECTORY_PILOT_MUNICIPALITY_TOKENS.join(",");

function text(value: unknown) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function boundedInteger(value: unknown, fallback: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

function number(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function syncPublishedQueueState(profileId: string) {
  const sql = getSql();
  if (!sql) return false;

  const rows = await sql`
    update company_directory_discovery_queue queue
    set state = 'published',
        verified_at = now(),
        locked_at = null,
        lock_token = null,
        last_error = '',
        next_attempt_at = now()
    where queue.profile_id = ${profileId}::uuid
      and queue.state = 'ready'
      and exists (
        select 1
        from company_directory_profiles profile
        where profile.id = ${profileId}::uuid
          and profile.publication_status = 'published'
      )
    returning queue.id::text
  `;

  return Boolean(rows[0]);
}

export async function autoPublishReadyHighConfidenceCompanyDirectoryBatch(limit?: number) {
  if (process.env.COMPANY_DIRECTORY_AUTO_PUBLISH?.trim().toLowerCase() !== "true") {
    return {
      skipped: true,
      safetyEligible: 0,
      scanned: 0,
      highConfidence: 0,
      selected: 0,
      published: 0,
      queueSynced: 0,
      deferred: 0,
      errors: 0,
      errorSummary: "",
    };
  }

  const sql = getSql();
  if (!sql) throw new Error("Database is not configured");

  const safeLimit = boundedInteger(
    limit,
    DEFAULT_READY_AUTO_PUBLISH_BATCH_SIZE,
    MAX_READY_AUTO_PUBLISH_BATCH_SIZE,
  );

  const countRows = await sql`
    select count(*)::int as count
    from company_directory_profiles profile
    join company_directory_official_facts facts on facts.profile_id = profile.id
    join company_directory_scb_enrichment scb on scb.profile_id = profile.id
    where profile.publication_status = 'ready'
      and profile.country_code = 'SE'
      and profile.organization_kind = 'juridical_person'
      and scb.organization_number = regexp_replace(profile.organization_number, '[^0-9]', '', 'g')
      and profile.is_active = true
      and profile.privacy_blocked = false
      and profile.auto_public_eligible = true
      and profile.claimed_workspace_id is null
      and facts.last_synced_at >= profile.last_synced_at
      and facts.source_payload_hash <> ''
      and facts.deregistration_date is null
      and facts.advertising_blocked is false
      and (
        case
          when jsonb_typeof(facts.ongoing_procedures) = 'array'
            then jsonb_array_length(facts.ongoing_procedures)
          else 1
        end
      ) = 0
      and scb.source_payload_hash <> ''
      and scb.last_synced_at >= now() - interval '7 days'
      and scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
      and scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = facts.last_synced_at::text
      and jsonb_typeof(scb.conflicts) = 'array'
      and jsonb_array_length(scb.conflicts) = 0
      and jsonb_typeof(scb.workplaces) = 'array'
      and jsonb_array_length(scb.workplaces) = 1
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
      and btrim(scb.workplaces #>> '{0,visitingAddress,postalCode}') ~ '^[1-9][0-9]{2}[[:space:]]?[0-9]{2}$'
      and btrim(scb.workplaces #>> '{0,visitingAddress,addressLine}') !~* '^(box|postbox|p[.]?[[:space:]]*o[.]?[[:space:]]*box)([[:space:]]|[0-9]|$)'
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
      and nullif(btrim(scb.workplaces->0->>'municipality'), '') is not null
      and (
        translate(lower(btrim(scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
        or translate(lower(btrim(scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
      )
      and not exists (
        select 1
        from company_directory_discovery_queue queue
        where queue.state = 'failed'
          and (
            queue.profile_id = profile.id
            or (
              queue.country_code = profile.country_code
              and queue.organization_number = regexp_replace(profile.organization_number, '\\D', '', 'g')
            )
          )
      )
  `;
  const safetyEligible = Math.max(0, number(countRows[0]?.count));
  if (!safetyEligible) {
    return {
      skipped: false,
      safetyEligible: 0,
      scanned: 0,
      highConfidence: 0,
      selected: 0,
      published: 0,
      queueSynced: 0,
      deferred: 0,
      errors: 0,
      errorSummary: "",
    };
  }

  // Confidence uses richer Official Facts JSON. Scan one rotating bounded window per
  // scheduled run instead of transferring the entire Ready backlog every 15 minutes.
  const scanPages = Math.max(1, Math.ceil(safetyEligible / READY_AUTO_PUBLISH_SCAN_SIZE));
  const rotation = Math.floor(Date.now() / READY_AUTO_PUBLISH_ROTATION_MS);
  const scanOffset = (rotation % scanPages) * READY_AUTO_PUBLISH_SCAN_SIZE;

  const rows = await sql`
    select
      profile.id::text,
      profile.category_slug,
      profile.primary_sni_code,
      profile.legal_name,
      profile.display_name,
      profile.activity_description,
      facts.registered_names,
      facts.sni_codes
    from company_directory_profiles profile
    join company_directory_official_facts facts on facts.profile_id = profile.id
    join company_directory_scb_enrichment scb on scb.profile_id = profile.id
    where profile.publication_status = 'ready'
      and profile.country_code = 'SE'
      and profile.organization_kind = 'juridical_person'
      and scb.organization_number = regexp_replace(profile.organization_number, '[^0-9]', '', 'g')
      and profile.is_active = true
      and profile.privacy_blocked = false
      and profile.auto_public_eligible = true
      and profile.claimed_workspace_id is null
      and facts.last_synced_at >= profile.last_synced_at
      and facts.source_payload_hash <> ''
      and facts.deregistration_date is null
      and facts.advertising_blocked is false
      and (
        case
          when jsonb_typeof(facts.ongoing_procedures) = 'array'
            then jsonb_array_length(facts.ongoing_procedures)
          else 1
        end
      ) = 0
      and scb.source_payload_hash <> ''
      and scb.last_synced_at >= now() - interval '7 days'
      and scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
      and scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = facts.last_synced_at::text
      and jsonb_typeof(scb.conflicts) = 'array'
      and jsonb_array_length(scb.conflicts) = 0
      and jsonb_typeof(scb.workplaces) = 'array'
      and jsonb_array_length(scb.workplaces) = 1
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
      and btrim(scb.workplaces #>> '{0,visitingAddress,postalCode}') ~ '^[1-9][0-9]{2}[[:space:]]?[0-9]{2}$'
      and btrim(scb.workplaces #>> '{0,visitingAddress,addressLine}') !~* '^(box|postbox|p[.]?[[:space:]]*o[.]?[[:space:]]*box)([[:space:]]|[0-9]|$)'
      and nullif(btrim(scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
      and nullif(btrim(scb.workplaces->0->>'municipality'), '') is not null
      and (
        translate(lower(btrim(scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
        or translate(lower(btrim(scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
      )
      and not exists (
        select 1
        from company_directory_discovery_queue queue
        where queue.state = 'failed'
          and (
            queue.profile_id = profile.id
            or (
              queue.country_code = profile.country_code
              and queue.organization_number = regexp_replace(profile.organization_number, '\\D', '', 'g')
            )
          )
      )
    order by profile.organization_number asc
    offset ${scanOffset}
    limit ${READY_AUTO_PUBLISH_SCAN_SIZE}
  `;

  const highConfidence = rows.filter((row) => {
    const confidence = assessCompanyDirectoryCategoryConfidence({
      categorySlug: text(row.category_slug),
      primarySniCode: text(row.primary_sni_code),
      legalName: text(row.legal_name),
      displayName: text(row.display_name),
      activityDescription: text(row.activity_description),
      registeredNames: row.registered_names,
      sniCodes: row.sni_codes,
    });

    return confidence.officialFactsReady && confidence.score >= 95;
  });
  const selected = highConfidence.slice(0, safeLimit);

  let published = 0;
  let queueSynced = 0;
  let deferred = 0;
  let errors = 0;
  const errorMessages: string[] = [];

  for (const row of selected) {
    const profileId = text(row.id);
    if (!profileId) {
      errors += 1;
      if (errorMessages.length < 5) errorMessages.push("Ready profile is missing an id");
      continue;
    }

    try {
      const publication = await autoPublishCompanyDirectoryProfileIfSafe(profileId);
      if (!publication) {
        deferred += 1;
        continue;
      }

      if (publication.ok) {
        published += 1;
        if (await syncPublishedQueueState(profileId)) queueSynced += 1;
        continue;
      }

      if (
        publication.code === "not_ready"
        || publication.code === "unsafe"
        || publication.code === "low_confidence"
        || publication.code === "not_found"
      ) {
        deferred += 1;
        continue;
      }

      errors += 1;
      if (errorMessages.length < 5) {
        errorMessages.push(`${profileId}: automatic publication failed (${publication.code})`);
      }
    } catch (error) {
      errors += 1;
      if (errorMessages.length < 5) {
        errorMessages.push(
          `${profileId}: ${error instanceof Error ? error.message : "Unknown automatic publication error"}`,
        );
      }
    }
  }

  return {
    skipped: false,
    safetyEligible,
    scanned: rows.length,
    highConfidence: highConfidence.length,
    selected: selected.length,
    published,
    queueSynced,
    deferred,
    errors,
    errorSummary: errorMessages.join(" | "),
  };
}
