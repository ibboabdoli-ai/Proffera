begin;

create table if not exists company_directory_geocoding_settings (
  singleton boolean primary key default true check (singleton),
  batch_size integer not null check (batch_size between 1 and 40),
  duration_seconds integer not null check (duration_seconds between 45 and 120)
);

commit;
