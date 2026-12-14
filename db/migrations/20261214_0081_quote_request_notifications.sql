-- Additive delivery ledger. Deploy before enabling the new application.
-- Roll back by restoring the prior app. Preserve the ledger to prevent replays.
begin;

create table if not exists quote_request_notifications (
  id uuid primary key default gen_random_uuid(),
  quote_request_id uuid not null references quote_requests(id) on delete cascade,
  kind text not null check (kind in ('admin', 'customer', 'unmatched', 'no_offer', 'delivery_issue')),
  state text not null default 'pending'
    check (state in ('pending', 'sending', 'accepted', 'failed', 'uncertain', 'skipped')),
  attempts smallint not null default 0 check (attempts between 0 and 3),
  due_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  tracking_hash text,
  provider_message_id text,
  error_code text,
  unique (quote_request_id, kind),
  check (tracking_hash is null or (kind = 'customer' and tracking_hash ~ '^[0-9a-f]{64}$'))
);

create index if not exists quote_request_notifications_due_idx
  on quote_request_notifications (due_at, id) where state = 'pending';
create unique index if not exists quote_request_notifications_tracking_idx
  on quote_request_notifications (tracking_hash) where tracking_hash is not null;
create index if not exists quote_request_notifications_sending_idx
  on quote_request_notifications (updated_at) where state = 'sending';

insert into proffera_schema_migrations (
  migration_key, filename, applied_by, execution_mode, notes
) values (
  '20261214_0081', '20261214_0081_quote_request_notifications.sql',
  'migration-0081', 'canonical-migration', 'Quote receipts and operator alerts. No historical mail.'
)
on conflict (migration_key) do nothing;

commit;
