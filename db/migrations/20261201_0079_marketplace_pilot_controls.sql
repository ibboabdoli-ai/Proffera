-- Operator controls for a contained, reversible Marketplace pilot.
-- Apply before deploying the matching application code. Production migration
-- and the real pilot require separate owner authorization.
-- Rollback: first restore the prior application and stop all outreach. Preserve
-- the allowlist and audit data for review; do not drop the control/hold columns
-- while any quote remains held or allowlisted. After that review, restoring the
-- prior 0051 outreach function and trigger and removing these new triggers is
-- a separate controlled migration, never an automatic down step.
begin;

create table marketplace_outreach_control (
  id boolean primary key default true check (id),
  paused boolean not null default false,
  changed_at timestamptz not null default now(),
  changed_by text not null default 'migration'
);
insert into marketplace_outreach_control (id) values (true);

alter table quote_requests
  add column marketplace_outreach_scope text not null default 'normal'
  check (marketplace_outreach_scope in ('normal', 'held', 'allowlist'));

create table marketplace_quote_recipient_allowlist (
  quote_request_id uuid not null references quote_requests(id) on delete cascade,
  profile_id uuid not null references company_directory_profiles(id) on delete cascade,
  email_normalized text not null,
  approved_by_admin_user_id text not null,
  approved_at timestamptz not null default now(),
  primary key (quote_request_id, profile_id, email_normalized),
  check (email_normalized = lower(btrim(email_normalized)) and char_length(email_normalized) between 5 and 320)
);

create or replace function hold_marketplace_quote_during_pause()
returns trigger language plpgsql as $$
declare is_paused boolean;
begin
  -- The row lock serializes Submit with pause/resume. A quote inserted while
  -- paused remains held even after the global pause is lifted.
  select paused into is_paused from marketplace_outreach_control where id for share;
  if is_paused is null then
    raise exception using errcode = '23514', message = 'marketplace_control_missing';
  end if;
  if is_paused then new.marketplace_outreach_scope := 'held'; end if;
  return new;
end;
$$;

create trigger marketplace_quote_insert_hold_trigger
before insert on quote_requests for each row
execute function hold_marketplace_quote_during_pause();

-- Keep the existing profile/email advisory-lock and quote-row order. Replacing
-- this canonical guard covers event worker, recurring worker, manual waves,
-- direct invites and later retries at the final database dispatch boundary.
create or replace function enforce_marketplace_quote_invitation_outreach()
returns trigger language plpgsql as $$
declare
  normalized_email text;
  request_status text;
  request_consent boolean;
  request_scope text;
  outreach_paused boolean;
  profile_publication_status text;
  profile_is_active boolean;
  profile_privacy_blocked boolean;
  profile_organization_kind text;
  profile_claimed_workspace_id uuid;
begin
  if new.status not in ('sending', 'pending') then return new; end if;
  if new.dispatch_token is null then
    raise exception using errcode = '23514', message = 'marketplace_dispatch_token_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('marketplace_profile:' || new.profile_id::text, 0));
  normalized_email := lower(btrim(new.recipient_email));
  perform pg_advisory_xact_lock(hashtextextended(normalized_email, 0));

  select request.status, request.consent_accepted, request.marketplace_outreach_scope,
         profile.publication_status, profile.is_active, profile.privacy_blocked,
         profile.organization_kind, profile.claimed_workspace_id
    into request_status, request_consent, request_scope,
         profile_publication_status, profile_is_active, profile_privacy_blocked,
         profile_organization_kind, profile_claimed_workspace_id
    from quote_requests request
    join company_directory_profiles profile on profile.id = new.profile_id
   where request.id = new.quote_request_id
   for update of request, profile;

  if request_status is null
     or request_status not in ('submitted', 'pending_review', 'approved', 'matched', 'answered') then
    raise exception using errcode = '23514', message = 'marketplace_quote_closed';
  end if;
  if request_consent is not true then
    raise exception using errcode = '23514', message = 'marketplace_consent_required';
  end if;

  select paused into outreach_paused from marketplace_outreach_control where id for share;
  if outreach_paused is distinct from false then
    raise exception using errcode = '23514', message = 'marketplace_outreach_paused';
  end if;
  if request_scope = 'held' then
    raise exception using errcode = '23514', message = 'marketplace_quote_held';
  end if;
  if request_scope = 'allowlist' and not exists (
    select 1 from marketplace_quote_recipient_allowlist allowed
     where allowed.quote_request_id = new.quote_request_id
       and allowed.profile_id = new.profile_id
       and allowed.email_normalized = normalized_email
  ) then
    raise exception using errcode = '23514', message = 'marketplace_recipient_not_allowlisted';
  end if;

  if profile_publication_status is null
     or profile_publication_status <> 'published'
     or profile_is_active is not true
     or profile_privacy_blocked is true
     or profile_organization_kind <> 'juridical_person'
     or profile_claimed_workspace_id is not null then
    raise exception using errcode = '23514', message = 'marketplace_profile_ineligible';
  end if;
  if exists (
    select 1 from marketplace_outreach_suppressions suppression
     where suppression.email_normalized = normalized_email
  ) then
    raise exception using errcode = '23514', message = 'marketplace_recipient_suppressed';
  end if;
  if tg_op = 'UPDATE' and old.status = 'sending' and new.status = 'pending'
     and new.provider_claimed_at is null then
    new.provider_claimed_at := now();
  end if;
  return new;
end;
$$;

drop trigger marketplace_quote_invitation_outreach_guard_trigger on marketplace_quote_invitations;
create trigger marketplace_quote_invitation_outreach_guard_trigger
before insert or update of recipient_email, profile_id, status, quote_request_id
on marketplace_quote_invitations for each row
execute function enforce_marketplace_quote_invitation_outreach();

create or replace function cancel_marketplace_invitations_for_closed_quote()
returns trigger language plpgsql as $$
begin
  if old.status = 'cancelled' and new.status <> 'cancelled'
     and old.marketplace_outreach_scope in ('held', 'allowlist') then
    raise exception using errcode = '23514', message = 'marketplace_pilot_cancel_terminal';
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    update marketplace_quote_invitations invitation
       set status = 'cancelled',
           token_hash = encode(digest(invitation.id::text || ':' || gen_random_uuid()::text, 'sha256'), 'hex'),
           dispatch_token = null, provider_claimed_at = null, updated_at = now()
     where invitation.quote_request_id = new.id
       and invitation.status in ('sending', 'pending', 'sent', 'viewed', 'delivery_failed', 'delivery_uncertain');
  end if;
  return new;
end;
$$;

create trigger marketplace_quote_cancel_invitations_trigger
after update of status on quote_requests for each row
execute function cancel_marketplace_invitations_for_closed_quote();

insert into proffera_schema_migrations
  (migration_key, filename, checksum, git_sha, applied_by, execution_mode, notes)
values
  ('20261201_0079', '20261201_0079_marketplace_pilot_controls.sql',
   null, null, 'migration-0079', 'canonical-migration',
   'Marketplace pilot outreach pause, per-request recipient allowlist and invitation revocation on cancellation')
on conflict (migration_key) do nothing;

commit;
