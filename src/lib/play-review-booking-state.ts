import "server-only";

import { neon } from "@neondatabase/serverless";
import { resolveDatabaseUrl } from "@/lib/db/database-url";
import { reviewFixture } from "@/lib/play-review-fixture";
import { postgresTimestampIso } from "@/lib/postgres-timestamp";

const { workspaceId, customerId, bookingId } = reviewFixture;
const fixtureIds = [workspaceId, customerId, bookingId];

// All database entry points use the same fixed relationship. No caller supplies IDs.
const fixtureSelect = `
  select b.id, b.title, b.city, b.service, b.status, b.starts_at, b.ends_at,
         b.updated_at::text as revision, c.name as customer_name
  from bookings b join customers c on c.id = b.customer_id and c.workspace_id = b.workspace_id
  where b.workspace_id = $1 and b.customer_id = $2::uuid and b.id = $3::uuid
    and b.source = 'dashboard_manual' and b.staff_id is null and b.service_id is null
    and b.status in ('requested','cancelled') and b.ends_at > b.starts_at
    and nullif(trim(c.email), '') is null and nullif(trim(c.phone), '') is null
    and not exists (select 1 from booking_soft_deletions archived where archived.booking_id = b.id
                    and archived.workspace_id::text = b.workspace_id and archived.restored_at is null)
    and not exists (select 1 from workspace_service_jobs job where job.booking_id = b.id)
`;

// The manual test booking has no published service. Offer its existing local time
// on the next six dates shown by the normal customer rescheduling screen.
const availableSlots = `
  select proposed.starts_at, to_char(proposed.starts_at at time zone 'Europe/Stockholm',
                                    'YYYY-MM-DD"T"HH24:MI') as local_time
  from fixture f cross join generate_series(1, 6) as days(offset_days)
  cross join lateral (select (
    (now() at time zone 'Europe/Stockholm')::date + days.offset_days
      + (f.starts_at at time zone 'Europe/Stockholm')::time
  ) at time zone 'Europe/Stockholm' as starts_at) proposed
  where proposed.starts_at <> f.starts_at
    and not exists (select 1 from bookings other where other.workspace_id = $1 and other.id <> f.id
                    and other.status not in ('cancelled','no_show')
                    and other.starts_at < proposed.starts_at + (f.ends_at - f.starts_at)
                    and other.ends_at > proposed.starts_at)
    and not exists (select 1 from public_booking_verifications hold where hold.workspace_id::text = $1
                    and hold.consumed_at is null and hold.expires_at > now()
                    and hold.starts_at < proposed.starts_at + (f.ends_at - f.starts_at)
                    and hold.ends_at > proposed.starts_at)
`;

function fixtureDatabase() {
  const database = process.env.VERCEL_ENV === "production" && resolveDatabaseUrl();
  return database ? neon(database) : null;
}

export async function getReviewBookingState() {
  const db = fixtureDatabase();
  if (!db) return null;
  const [row] = await db.query(fixtureSelect, fixtureIds);
  if (!row) return null;
  return {
    id: bookingId, title: String(row.title), service: String(row.service ?? ""), city: String(row.city ?? ""),
    status: String(row.status), startsAt: postgresTimestampIso(row.starts_at), endsAt: postgresTimestampIso(row.ends_at),
    revision: String(row.revision), customerName: String(row.customer_name),
  };
}

export async function getReviewBookingSlots(date: string) {
  const db = fixtureDatabase();
  if (!db) return [];
  const rows = await db.query(`
    with fixture as (${fixtureSelect} and b.status = 'requested' and b.starts_at > now()),
         slots as (${availableSlots})
    select local_time from slots where left(local_time, 10) = $4 order by starts_at
  `, [...fixtureIds, date]);
  return rows.map(row => ({ startsAtLocal: String(row.local_time), label: String(row.local_time).slice(11) }));
}

type ReviewChange = { kind: "cancel"; revision: string }
  | { kind: "move"; revision: string; localTime: string } | { kind: "reset" };

export async function changeReviewBooking(change: ReviewChange) {
  const db = fixtureDatabase();
  if (!db) return false;
  try {
    const rows = await db.query(`
      with fixture as materialized (${fixtureSelect} for update of b, c),
           slots as (${availableSlots}),
           choice as (
             select starts_at from slots where $4 = 'reset' or local_time = $5 order by starts_at limit 1
           )
      update bookings b set
        starts_at = coalesce(choice.starts_at, f.starts_at),
        ends_at = coalesce(choice.starts_at + (f.ends_at - f.starts_at), f.ends_at),
        status = case when $4 = 'cancel' then 'cancelled' else 'requested' end,
        updated_at = clock_timestamp()
      from fixture f left join choice on $4 <> 'cancel'
      where b.id = f.id and b.workspace_id = $1 and b.customer_id = $2::uuid
        and b.updated_at::text = f.revision
        and ($4 = 'cancel' or choice.starts_at is not null)
        and (($4 = 'reset' and (f.status = 'cancelled' or f.starts_at <= now()))
          or ($4 in ('move','cancel') and f.status = 'requested' and f.starts_at > now() and f.revision = $6))
      returning b.id
    `, [...fixtureIds, change.kind, change.kind === "move" ? change.localTime : null,
      change.kind === "reset" ? null : change.revision]);
    return rows.length === 1;
  } catch (error) {
    // The database exclusion constraint also covers a concurrent conflicting booking.
    if (error && typeof error === "object" && "code" in error && error.code === "23P01") return false;
    throw error;
  }
}
