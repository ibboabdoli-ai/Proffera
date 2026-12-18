begin;

create table if not exists company_directory_geocoding_settings (
  singleton boolean primary key default true check (singleton),
  batch_size integer not null check (batch_size between 1 and 40),
  duration_seconds integer not null check (duration_seconds between 45 and 120)
);

insert into proffera_schema_migrations (
  migration_key, filename, applied_by, execution_mode, notes
) values (
  '20261202_0080', '20261202_0080_directory_geocoding_settings.sql',
  'migration-0080', 'canonical-migration', 'Automatic Directory geocoding settings and bounded run limits.'
)
on conflict (migration_key) do nothing;

commit;
