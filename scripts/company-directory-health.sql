-- Aggregate diagnostics only. A company can appear in both the registry and the queue.
with profile_health as (
  select
    count(*) as profiles,
    count(*) filter (where p.publication_status = 'ready') as ready,
    count(*) filter (where p.publication_status = 'review') as review,
    count(*) filter (where p.publication_status = 'published') as published,
    count(*) filter (where p.publication_status = 'ready' and s.profile_id is null) as ready_without_scb,
    count(*) filter (where p.publication_status = 'review' and s.profile_id is null) as review_without_scb,
    count(*) filter (where p.publication_status = 'review'
      and s.last_synced_at < now() - interval '7 days') as review_expired_scb,
    count(*) filter (where p.publication_status = 'published'
      and (s.profile_id is null or s.last_synced_at < now() - interval '7 days')) as published_expired_scb,
    count(*) filter (where p.publication_status = 'published'
      and (f.advertising_blocked is not false or f.deregistration_date is not null
        or f.ongoing_procedures is distinct from '[]'::jsonb
        or s.conflicts is distinct from '[]'::jsonb
        or s.organization_number is distinct from regexp_replace(p.organization_number, '[^0-9]', '', 'g')
      )) as published_registry_warnings,
    count(*) filter (where p.publication_status = 'published'
      and nullif(btrim(s.phone), '') is null and nullif(btrim(s.email), '') is null) as missing_scb_contact,
    count(*) filter (where p.publication_status = 'published'
      and (l.is_public is not true or l.latitude is null or l.longitude is null
        or l.geocoded_at is null or s.last_synced_at is null
        or l.geocoded_at < coalesce(nullif(s.provenance #>> '{workplaceChangedAt}', '')::timestamptz, s.last_synced_at)
      )) as missing_current_point
  from company_directory_profiles p
  left join company_directory_official_facts f on f.profile_id = p.id
  left join company_directory_scb_enrichment s on s.profile_id = p.id
  left join company_directory_business_locations l on l.profile_id = p.id
), queue_health as (
  select
    count(*) filter (where state = 'pending_verify') as waiting,
    count(*) filter (where state = 'pending_verify' and next_attempt_at <= now()) as due,
    count(*) filter (where state = 'processing') as processing,
    count(*) filter (where state = 'processing' and locked_at < now() - interval '15 minutes') as expired_leases,
    count(*) filter (where state = 'failed') as failed,
    count(*) filter (where state = 'failed'
      and position('ORGANISATION_FINNS_EJ' in upper(last_error)) > 0) as failed_with_not_found_code
  from company_directory_discovery_queue
), run_health as (
  select count(*) as runs_last_day,
    count(*) filter (where error_count > 0) as runs_with_errors,
    count(*) filter (where error_count > 0 and status = 'completed') as errors_recorded_as_complete
  from company_directory_sync_runs
  where provider = 'automatic_queue' and started_at >= now() - interval '1 day'
)
select now() as observed_at, profile_health.*, queue_health.*, run_health.*,
  (select max(completed_at) from company_directory_source_snapshots
    where provider = 'scb_hvd_bulk' and status = 'completed' and accepted_count > 0) as latest_completed_bulk
from profile_health cross join queue_health cross join run_health;
