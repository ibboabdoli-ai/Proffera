import Link from "next/link";

import { requireSuperAdmin } from "@/lib/admin-authorization";
import {
  DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES,
  DIRECTORY_GEOCODING_TERMINAL_FAILURE_PATTERNS,
} from "@/lib/company-directory-geocoding";
import { DIRECTORY_PILOT_LOCATIONS, DIRECTORY_PILOT_MUNICIPALITY_TOKENS } from "@/lib/company-directory-policy";
import { getSql } from "@/lib/db/server";

export const dynamic = "force-dynamic";

type ReviewRow = {
  display_name: string | null;
  organization_number: string;
  geocode_source: string | null;
  no_match: boolean;
  shared_point: boolean;
  missing_contact: boolean;
  check_municipality: boolean;
  outdated_workplace: boolean;
  invalid_address: boolean;
  stale_point: boolean;
};

function reviewReasons(row: ReviewRow) {
  return [
    row.no_match && "Ingen säker kartträff",
    row.shared_point && "Olika adresser på samma kartpunkt",
    row.check_municipality && "Kontrollera postort och kommun",
    row.invalid_address && "Ofullständig eller motstridig besöksadress",
    row.outdated_workplace && "SCB-uppgifter saknas eller har gått ut",
    row.stale_point && "Kartpunkten är äldre än adressen",
    row.missing_contact && "Telefon och e-post saknas hos SCB",
  ].filter((reason): reason is string => Boolean(reason));
}

/** Review evidence without exposing raw contact values or changing publication status. */
export default async function DirectoryGeocodingReviewPage() {
  await requireSuperAdmin();
  const sql = getSql();

  const rows = sql
    ? await sql`
        with review_state as (
          select
            profile.id,
            profile.display_name,
            profile.organization_number,
            location.geocode_source,
            location.geocoded_at,
            location.latitude, location.longitude, location.is_public,
            (location.latitude is null or location.longitude is null) as missing_point,
            scb.last_synced_at as scb_last_synced_at,
            nullif(btrim(scb.phone), '') is null and nullif(btrim(scb.email), '') is null as missing_contact,
            lower(btrim(scb.workplaces #>> '{0,visitingAddress,city}')) as city,
            lower(btrim(scb.workplaces #>> '{0,municipality}')) as municipality,
            regexp_replace(lower(scb.workplaces #>> '{0,visitingAddress,addressLine}'), '[^[:alnum:]]', '', 'g')
              || '|' || regexp_replace(scb.workplaces #>> '{0,visitingAddress,postalCode}', '[^0-9]', '', 'g')
              as address_key,
            scb.provenance #>> '{workplaceChangedAt}' as scb_workplace_changed_at,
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
          left join company_directory_business_locations location
            on location.profile_id = profile.id
          left join company_directory_scb_enrichment scb
            on scb.profile_id = profile.id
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
        ), shared_points as (
          select latitude, longitude
          from review_state
          where is_public and not missing_point and has_safe_workplace
          group by latitude, longitude
          having count(distinct address_key) > 1
        ), flags as (
          select r.display_name, r.organization_number, r.id, r.geocode_source, r.missing_contact,
            r.missing_point and (
              geocode_source = 'lantmateriet_no_match_v4_2'
              or geocode_source like 'lantmateriet_no_match_v4_2:%'
            ) and not (
              has_safe_workplace and (
                geocode_source not like all(${DIRECTORY_GEOCODING_TERMINAL_FAILURE_PATTERNS}::text[])
                or geocode_source = any(${DIRECTORY_GEOCODING_RETRYABLE_V2_FAILURES}::text[])
                or coalesce(geocoded_at < nullif(scb_workplace_changed_at, '')::timestamptz, false)
              )
            ) as no_match,
            r.is_public and shared.latitude is not null as shared_point,
            city = any(${[...DIRECTORY_PILOT_LOCATIONS]}::text[])
              and municipality <> all(${[...DIRECTORY_PILOT_MUNICIPALITY_TOKENS]}::text[]) as check_municipality,
            not has_safe_workplace as invalid_address,
            scb_last_synced_at is null or scb_last_synced_at < now() - interval '7 days' as outdated_workplace,
            r.is_public and (geocoded_at is null or geocoded_at < coalesce(
              nullif(scb_workplace_changed_at, '')::timestamptz, scb_last_synced_at
            )) as stale_point
          from review_state r
          left join shared_points shared using (latitude, longitude)
        )
        select * from flags
        where no_match or shared_point or missing_contact or check_municipality
          or invalid_address or outdated_workplace or stale_point
        order by display_name, id
      `
    : [];

  const reviewRows = rows as ReviewRow[];

  return (
    <main className="min-h-screen bg-[#f7f7f4] px-4 py-10 sm:px-6 lg:px-8">
      <section className="mx-auto max-w-4xl">
        <div className="rounded-[1.75rem] bg-[#102a1c] p-7 text-white shadow-xl shadow-[#17452f]/10 sm:p-9">
          <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[#a9dbb9]">
            Företagsdirectory · Diagnostik
          </p>
          <h1 className="mt-2 text-3xl font-black sm:text-4xl">Granska adresser och kontaktuppgifter</h1>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-white/75">
            Kontrollera uppgifterna mot den officiella källan. Flera företag kan dela entré och en postort kan ligga i flera kommuner. Listan ändrar inga uppgifter.
          </p>
          <Link
            href="/admin/foretag/directory/search-preview"
            className="mt-5 inline-block text-sm font-bold text-[#d6eadd] underline underline-offset-4"
          >
            Tillbaka till Plats & sökning
          </Link>
        </div>

        <div className="mt-7 overflow-hidden rounded-2xl bg-white ring-1 ring-black/5">
          <div className="border-b border-black/5 px-5 py-4 sm:px-6">
            <p className="text-sm font-black text-[#17201a]">
              {reviewRows.length} resultat som behöver granskas
            </p>
          </div>

          {reviewRows.length === 0 ? (
            <p className="px-5 py-6 text-sm text-[#657068] sm:px-6">
              Inga avvikelser hittades.
            </p>
          ) : (
            <div className="divide-y divide-black/5">
              {reviewRows.map((row) => (
                <article key={row.organization_number} className="px-5 py-5 sm:px-6">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h2 className="text-base font-black text-[#17201a]">
                        {row.display_name || row.organization_number}
                      </h2>
                      <p className="mt-1 text-sm text-[#657068]">Org.nr {row.organization_number}</p>
                    </div>
                    <div className="flex flex-wrap gap-2 sm:max-w-[60%] sm:justify-end">
                      {reviewReasons(row).map((reason) => (
                        <span key={reason} className="rounded-full bg-[#fff4d9] px-3 py-1 text-xs font-black text-[#76580d]">
                          {reason}
                        </span>
                      ))}
                    </div>
                  </div>
                  {row.geocode_source && <details className="mt-4 rounded-xl bg-[#fafaf8] px-4 py-3">
                    <summary className="cursor-pointer text-xs font-black uppercase tracking-[0.12em] text-[#607066]">
                      Teknisk källa
                    </summary>
                    <code className="mt-2 block break-all text-xs text-[#465149]">
                      {row.geocode_source}
                    </code>
                  </details>}
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
