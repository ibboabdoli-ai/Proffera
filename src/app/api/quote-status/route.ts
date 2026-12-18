import { NextResponse } from "next/server";

import { getSql } from "@/lib/db/server";
import { trackingHash } from "@/lib/quote-request-notifications";

function reply(body: Record<string, unknown>, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  if (!token) return reply({}, 404);
  try {
    const sql = getSql({ signal: AbortSignal.timeout(5_000) });
    if (!sql) return reply({}, 503);
    const rows = await sql`
      select q.reference_id, q.status, q.locale,
        exists (select 1 from marketplace_quote_offers o where o.quote_request_id = q.id
          and o.status in ('submitted','selected')) as has_offer,
        exists (select 1 from marketplace_quote_invitations i where i.quote_request_id = q.id
          and i.sent_at is not null) as invited
      from quote_request_notifications n join quote_requests q on q.id = n.quote_request_id
      where n.kind = 'customer' and n.tracking_hash = ${trackingHash(token)}
        and n.state in ('accepted','sending','uncertain')
        and n.updated_at > now() - interval '30 days'
      limit 1
    `;
    const row = rows[0];
    if (!row) return reply({}, 404);
    const status = ["booked", "completed", "cancelled", "rejected"].includes(row.status)
      ? row.status : row.has_offer ? "answered" : row.invited ? "invited" : "received";
    return reply({ reference: row.reference_id, locale: row.locale, status }, 200);
  } catch {
    return reply({}, 503);
  }
}
