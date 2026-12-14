import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { sendQuoteNotice, type NoticeKind } from "@/features/email/quote-request-notice";
import { getSql } from "@/lib/db/server";

type Sql = NonNullable<ReturnType<typeof getSql>>;

export function trackingHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// Both the submission callback and the scheduler discover the same durable work.
// The migration time excludes all old quotes, including any earlier test requests.
async function enqueue(sql: Sql, reference: string) {
  await sql`
    with fresh as (
      select q.id, q.created_at
      from quote_requests q
      join proffera_schema_migrations m on m.migration_key = '20261214_0081'
      where q.created_at >= m.applied_at
        and q.reference_id ~ '^PRO-[A-Z0-9]{8,}-[A-Z0-9]{5}$'
        and q.consent_accepted is true
        and q.status in ('submitted', 'pending_review', 'approved', 'matched', 'answered')
        and (${reference} = '' or q.reference_id = ${reference})
        and not exists (
          select 1 from quote_request_notifications n where n.quote_request_id = q.id and kind = 'admin'
        )
      order by q.created_at, q.id
      limit 25
    )
    insert into quote_request_notifications (quote_request_id, kind, due_at)
    select fresh.id, job.kind, fresh.created_at + job.wait_time
    from fresh cross join (values
      ('admin', interval '0'), ('customer', interval '0'),
      ('unmatched', interval '15 minutes'), ('no_offer', interval '24 hours')
    ) as job(kind, wait_time)
    on conflict (quote_request_id, kind) do nothing
  `;
}

async function detectIssues(sql: Sql) {
  // A crashed sender may already have handed off to the provider.
  await sql`
    update quote_request_notifications set state = 'uncertain', updated_at = now(), error_code = 'interrupted'
    where state = 'sending' and updated_at < now() - interval '5 minutes'
  `;
  await sql`
    insert into quote_request_notifications (quote_request_id, kind)
    select root.quote_request_id, 'delivery_issue'
    from quote_request_notifications root
    where root.kind = 'admin' and not exists (
      select 1 from quote_request_notifications old
      where old.quote_request_id = root.quote_request_id and old.kind = 'delivery_issue'
    ) and (
      exists (
        select 1 from quote_request_notifications n
        where n.quote_request_id = root.quote_request_id and n.state in ('failed', 'uncertain')
      ) or exists (
        select 1 from marketplace_quote_invitations i
        where i.quote_request_id = root.quote_request_id and i.status in ('delivery_failed', 'delivery_uncertain')
      ) or exists (
        select 1 from marketplace_quote_customer_access a
        where a.quote_request_id = root.quote_request_id and a.status = 'delivery_failed'
      )
    )
    order by root.updated_at limit 25
    on conflict (quote_request_id, kind) do nothing
  `;
}

type Job = {
  id: string;
  kind: NoticeKind;
  attempts: number;
  reference_id: string;
  locale: string;
  service_type: string;
  city: string;
  recipient: string | null;
  eligible: boolean;
};

async function claim(sql: Sql, reference: string) {
  return await sql`
    with due as (
      select n.id
      from quote_request_notifications n
      join quote_requests q on q.id = n.quote_request_id
      where n.state = 'pending' and n.due_at <= now()
        and (${reference} = '' or q.reference_id = ${reference})
      order by n.due_at, n.id
      limit 10 for update of n skip locked
    ), claimed as (
      update quote_request_notifications n
      set state = 'sending', attempts = attempts + 1, updated_at = now()
      from due where n.id = due.id
      returning n.id, n.quote_request_id, n.kind, n.attempts
    ), operator as (
      select case when count(*) = 1 then min(u.email) end as email
      from platform_admins a join "user" u on u.id = a.user_id
      where a.is_active and a.role = 'super_admin'
    )
    select c.id, c.kind, c.attempts, q.reference_id, q.locale, q.service_type, q.city,
      case when c.kind = 'customer' then q.contact_email else operator.email end as recipient,
      (q.consent_accepted is true and
        q.status in ('submitted','pending_review','approved','matched','answered') and
        (c.kind not in ('unmatched','no_offer') or (
          q.marketplace_outreach_scope <> 'held'
          and not exists (select 1 from marketplace_quote_offers o where o.quote_request_id = q.id)
          and (c.kind <> 'unmatched' or not exists (
            select 1 from marketplace_quote_invitations i
            where i.quote_request_id = q.id and (i.sent_at is not null or i.status in
              ('sending','pending','sent','viewed','responded','delivery_uncertain'))
          ))
        ))
      ) as eligible
    from claimed c join quote_requests q on q.id = c.quote_request_id cross join operator
  ` as Job[];
}

async function dispatch(sql: Sql, job: Job) {
  const token = job.eligible && job.kind === "customer" ? randomBytes(32).toString("hex") : undefined;
  if (token) {
    const saved = await sql`
      update quote_request_notifications set tracking_hash = ${trackingHash(token)}
      where id = ${job.id}::uuid and state = 'sending' and attempts = ${job.attempts}
      returning id
    `;
    if (!saved.length) return false;
  }
  const delivery = job.eligible ? await sendQuoteNotice({
    id: job.id, kind: job.kind, reference: job.reference_id, locale: job.locale,
    city: job.city, service: job.service_type, recipient: job.recipient ?? "", token,
  }) : { state: "skipped" as const };
  const state = delivery.state === "retry" ? (job.attempts < 3 ? "pending" : "failed") : delivery.state;
  const saved = await sql`
    update quote_request_notifications
    set state = ${state}, updated_at = now(), due_at = now() + interval '15 minutes',
        error_code = ${"code" in delivery ? delivery.code : null},
        provider_message_id = ${"messageId" in delivery ? delivery.messageId : null}
    where id = ${job.id}::uuid and state = 'sending' and attempts = ${job.attempts}
    returning id
  `;
  return saved.length > 0 && (state === "accepted" || state === "skipped");
}

export async function processQuoteNotifications(reference = "", unmatched = false) {
  if (process.env.VERCEL_ENV !== "production" && process.env.VERCEL_ENV !== "preview") {
    return { ok: false, processed: 0 };
  }
  try {
    const sql = getSql({ signal: AbortSignal.timeout(20_000) });
    if (!sql) return { ok: false, processed: 0 };
    await enqueue(sql, reference);
    if (!reference) await detectIssues(sql);
    if (reference && unmatched) {
      await sql`
        update quote_request_notifications n set due_at = now()
        from quote_requests q where q.id = n.quote_request_id and q.reference_id = ${reference}
          and n.kind = 'unmatched' and n.state = 'pending' and n.attempts = 0
      `;
    }
    const jobs = await claim(sql, reference);
    const outcomes = await Promise.allSettled(jobs.map((job) => dispatch(sql, job)));
    const ok = outcomes.every(outcome => outcome.status === "fulfilled" && outcome.value);
    if (!ok) console.error("Quote notification requires review");
    return { ok, processed: jobs.length };
  } catch {
    console.error("Quote notification queue unavailable");
    return { ok: false, processed: 0 };
  }
}
