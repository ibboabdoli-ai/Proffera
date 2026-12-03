import "server-only";

import { del, put } from "@vercel/blob";

import { getPublicDirectoryBusiness } from "@/lib/company-directory-engine";
import { discoverDirectoryLogo } from "@/lib/company-directory-logo-discovery";
import { getSql } from "@/lib/db/server";
import { detectRestaurantImageMime } from "@/lib/restaurant-image-type";

const PROVIDER = "directory_logo_discovery";
const DISCOVERY_BATCH_SIZE = 3;
const MAX_LOGO_BYTES = 512 * 1024;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type LogoCandidate = { id: string; display_name: string; source_url: string; attribution: string };

export function directoryLogoDiscoveryConfigured() {
  return Boolean(process.env.FIRECRAWL_API_KEY?.trim());
}

export async function listDirectoryLogoCandidates(after = "") {
  const sql = getSql();
  if (!sql) return [];
  const cursor = UUID.test(after) ? after : "00000000-0000-0000-0000-000000000000";
  return await sql`
    select media.id::text, profile.display_name, media.source_url, media.attribution
    from company_directory_media media
    join company_directory_profiles profile on profile.id = media.profile_id
    where media.source_type = 'external_reference' and media.media_kind = 'logo'
      and media.publication_status = 'pending' and media.license_status = 'unknown'
      and profile.country_code = 'SE' and profile.organization_kind = 'juridical_person'
      and profile.publication_status = 'published' and profile.claimed_workspace_id is null
      and profile.is_active and not profile.privacy_blocked and profile.auto_public_eligible
      and media.id > ${cursor}::uuid
    order by media.id
    limit 31
  ` as LogoCandidate[];
}

export async function findDirectoryLogoCandidates(adminId: string, restart: boolean) {
  const key = process.env.FIRECRAWL_API_KEY?.trim();
  const sql = getSql();
  if (!key || !sql) return { status: "unavailable" } as const;

  await sql`
    update company_directory_sync_runs
    set status = 'failed', completed_at = now(), error_count = 1, error_summary = 'Logo discovery expired'
    where provider = ${PROVIDER} and status = 'running' and started_at < now() - interval '10 minutes'
  `;
  const [run] = await sql`
    insert into company_directory_sync_runs (provider, status)
    values (${PROVIDER}, 'running') on conflict do nothing returning id::text
  `;
  if (!run) return { status: "busy" } as const;

  let cursor: string | null = null;
  let scanned = 0;
  let proposed = 0;
  let timeouts = 0;
  const signal = AbortSignal.timeout(33_000);

  try {
    const [previous] = await sql`
      select cursor_value from company_directory_sync_runs
      where provider = ${PROVIDER} and status in ('completed', 'failed') and nullif(cursor_value, '') is not null
      order by started_at desc, id desc limit 1
    `;
    cursor = restart ? "" : String(previous?.cursor_value ?? "");
    const after = UUID.test(cursor) ? cursor : "00000000-0000-0000-0000-000000000000";
    const companies = await sql`
      select profile.id::text, profile.public_slug, profile.organization_number, profile.legal_name,
        profile.city, profile.website_url
      from company_directory_profiles profile
      where profile.id > ${after}::uuid and profile.country_code = 'SE'
        and profile.organization_kind = 'juridical_person' and profile.organization_number ~ '^[0-9]{2}[2-9][0-9]{7}$'
        and profile.publication_status = 'published' and profile.claimed_workspace_id is null
        and profile.is_active and not profile.privacy_blocked and profile.auto_public_eligible
        and not exists (
          select 1 from company_directory_media media where media.profile_id = profile.id
            and ((media.media_kind = 'logo' and media.source_type = 'external_reference')
              or (media.publication_status = 'published' and media.is_actual_business_media))
        )
      order by profile.id
      limit ${DISCOVERY_BATCH_SIZE}
    `;

    for (const profile of companies) {
      signal.throwIfAborted();
      // Reuse the public projection's official-facts and privacy gates before sending a query.
      const visible = await getPublicDirectoryBusiness(String(profile.public_slug));
      if (visible?.id === profile.id) {
        const companyTimeout = AbortSignal.timeout(9_000);
        const candidate = await discoverDirectoryLogo({
          organizationNumber: String(profile.organization_number),
          legalName: String(profile.legal_name),
          city: String(profile.city),
          website: String(profile.website_url),
        }, key, AbortSignal.any([signal, companyTimeout])).catch((error: unknown) => {
          if (signal.aborted || (!companyTimeout.aborted && !(error instanceof DOMException && error.name === "TimeoutError"))) {
            throw error;
          }
          timeouts += 1;
          return null;
        });
        scanned += 1;

        if (candidate) {
          const [saved] = await sql`
            with active_run as materialized (
              select id from company_directory_sync_runs
              where id = ${run.id}::uuid and status = 'running'
              for update
            ), saved as (
              insert into company_directory_media (profile_id, media_kind, source_type, source_url, attribution)
              select profile.id, 'logo', 'external_reference', ${candidate.imageUrl}, ${candidate.evidenceUrl}
              from company_directory_profiles profile cross join active_run
              where profile.id = ${profile.id}::uuid and profile.publication_status = 'published'
                and profile.country_code = 'SE' and profile.organization_kind = 'juridical_person'
                and profile.organization_number = ${profile.organization_number}
                and profile.claimed_workspace_id is null and profile.is_active and not profile.privacy_blocked
                and profile.auto_public_eligible
                and not exists (
                  select 1 from company_directory_media media where media.profile_id = profile.id
                    and ((media.media_kind = 'logo' and media.source_type = 'external_reference')
                      or (media.publication_status = 'published' and media.is_actual_business_media))
                )
              returning id, profile_id
            )
            insert into admin_audit_logs (admin_user_id, action, reason, new_value)
            select ${adminId}, 'directory_logo.proposed', 'Logo found on company website with matching organization number',
              jsonb_build_object('mediaId', id, 'profileId', profile_id, 'evidenceUrl', ${candidate.evidenceUrl}::text)
            from saved returning id
          `;
          if (saved) proposed += 1;
        }
      }
      cursor = String(profile.id);
    }

    await sql`
      update company_directory_sync_runs set status = 'completed', completed_at = now(),
        cursor_value = ${cursor}, scanned_count = ${scanned}, upserted_count = ${proposed}, error_count = ${timeouts}
      where id = ${run.id}::uuid and status = 'running'
    `;
    return { status: companies.length ? "done" : "exhausted", scanned, proposed, timeouts } as const;
  } catch {
    await sql`
      update company_directory_sync_runs set status = 'failed', completed_at = now(),
        cursor_value = ${cursor ?? ""}, scanned_count = ${scanned}, upserted_count = ${proposed},
        error_count = ${timeouts + 1}, error_summary = 'Logo discovery stopped before completing the batch'
      where id = ${run.id}::uuid and status = 'running'
    `;
    return { status: "failed", scanned, proposed, timeouts } as const;
  }
}

async function discardUnreferencedLogo(url: string) {
  // Only called after a successful SQL request proves that no row was published by this attempt.
  try { await del(url); } catch { /* An unused blob can be removed later. */ }
}

export async function reviewDirectoryLogoCandidate(adminId: string, form: FormData) {
  const id = String(form.get("candidateId") ?? "");
  const decision = form.get("decision");
  if (!UUID.test(id) || (decision !== "approve" && decision !== "reject")) return { status: "invalid" } as const;
  const sql = getSql();
  if (!sql) return { status: "unavailable" } as const;

  if (decision === "reject") {
    const [rejected] = await sql`
      with reviewed as (
        update company_directory_media set publication_status = 'rejected', license_status = 'rejected', updated_at = now()
        where id = ${id}::uuid and publication_status = 'pending' and media_kind = 'logo'
          and source_type = 'external_reference' and license_status = 'unknown'
        returning id, profile_id
      )
      insert into admin_audit_logs (admin_user_id, action, reason, new_value)
      select ${adminId}, 'directory_logo.rejected', 'Logo suggestion rejected by admin',
        jsonb_build_object('mediaId', id, 'profileId', profile_id)
      from reviewed returning id
    `;
    return { status: rejected ? "rejected" : "stale" } as const;
  }

  const rights = form.get("rights");
  const evidence = String(form.get("rightsEvidence") ?? "").trim();
  const credit = String(form.get("credit") ?? "").trim();
  const file = form.get("logo");
  if ((rights !== "owner_confirmed" && rights !== "licensed") || !evidence || evidence.length > 240
    || form.get("confirmCompanyLogo") !== "on" || credit.length > 140
    || !(file instanceof File) || !file.size || file.size > MAX_LOGO_BYTES) return { status: "invalid" } as const;
  const mime = await detectRestaurantImageMime(file);
  if (!mime) return { status: "invalid" } as const;

  const [candidate] = await sql`
    select profile.id::text as profile_id, profile.public_slug, profile.updated_at::text as profile_version,
      media.updated_at::text as media_version
    from company_directory_media media join company_directory_profiles profile on profile.id = media.profile_id
    where media.id = ${id}::uuid and media.publication_status = 'pending' and media.media_kind = 'logo'
      and media.source_type = 'external_reference' and media.license_status = 'unknown'
      and profile.country_code = 'SE' and profile.publication_status = 'published'
      and profile.organization_kind = 'juridical_person' and profile.claimed_workspace_id is null
      and profile.is_active and not profile.privacy_blocked and profile.auto_public_eligible
  `;
  if (!candidate) return { status: "stale" } as const;
  const visible = await getPublicDirectoryBusiness(String(candidate.public_slug));
  if (visible?.id !== candidate.profile_id) return { status: "stale" } as const;

  // Reviewers upload the approved bytes. The browser never loads an unreviewed external image.
  const extension = mime === "image/jpeg" ? "jpg" : mime.slice(6);
  const blob = await put(`directory/logos/${id}.${extension}`, file, {
    access: "public", addRandomSuffix: true, contentType: mime,
  });
  let published: boolean;
  try {
    const [saved] = await sql`
      with eligible_profile as materialized (
        select id from company_directory_profiles
        where id = ${candidate.profile_id}::uuid and updated_at::text = ${candidate.profile_version}
          and country_code = 'SE' and publication_status = 'published'
          and organization_kind = 'juridical_person' and claimed_workspace_id is null
          and is_active and not privacy_blocked and auto_public_eligible
        for update
      ), reviewed as (
        update company_directory_media media set
          public_url = ${blob.url}, publication_status = 'published', license_status = ${rights},
          is_actual_business_media = true, rights_confirmed_at = now(), updated_at = clock_timestamp(),
          attribution = ${credit}
        from eligible_profile profile
        where media.id = ${id}::uuid and media.profile_id = profile.id
          and media.updated_at::text = ${candidate.media_version}
          and media.publication_status = 'pending' and media.media_kind = 'logo'
          and media.source_type = 'external_reference' and media.license_status = 'unknown'
          and not exists (
            select 1 from company_directory_media existing where existing.profile_id = profile.id
              and existing.publication_status = 'published' and existing.is_actual_business_media
          )
        returning media.id, media.profile_id
      )
      insert into admin_audit_logs (admin_user_id, action, reason, new_value)
      select ${adminId}, 'directory_logo.published', ${evidence},
        jsonb_build_object('mediaId', id, 'profileId', profile_id, 'licenseStatus', ${rights}::text)
      from reviewed returning id
    `;
    published = Boolean(saved);
  } catch (error) {
    // A lost response can follow a commit. Retire this version before checking
    // whether the upload is safe to remove, so a delayed write cannot use it.
    await sql`
      update company_directory_media
      set updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
      where id = ${id}::uuid and updated_at::text = ${candidate.media_version}
        and publication_status = 'pending'
    `;
    const [current] = await sql`
      select public_url, publication_status, updated_at::text as media_version
      from company_directory_media where id = ${id}::uuid
    `;
    published = current?.public_url === blob.url && current.publication_status === "published";
    if (!published) {
      if (!current || current.publication_status !== "pending" || current.media_version !== candidate.media_version) {
        await discardUnreferencedLogo(blob.url);
      }
      throw error;
    }
  }
  if (!published) {
    await discardUnreferencedLogo(blob.url);
    return { status: "stale" } as const;
  }
  return { status: "published", profileId: String(candidate.profile_id), slug: String(candidate.public_slug) } as const;
}
