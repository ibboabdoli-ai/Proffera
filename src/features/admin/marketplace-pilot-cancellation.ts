import type { QuoteRequestStatusSql } from "@/features/admin/quote-request-status";

const pilotScopes = ["held", "allowlist"];
const openStatuses = ["draft", "submitted", "pending_review", "approved", "matched", "answered"];

export function isOpenMarketplacePilot(scope: string, status: string) {
  return pilotScopes.includes(scope) && openStatuses.includes(status);
}

export function canCancelMarketplacePilot(scope: string, status: string) {
  return isOpenMarketplacePilot(scope, status) || (status === "cancelled" && pilotScopes.includes(scope));
}

// Separate committed statements avoid quote-row -> invitation-row inversion
// with offer insertion, which locks the invitation before the quote. Once the
// status statement commits, guest access and new offers fail closed. A failed
// revocation can be retried without reopening the request.
export async function cancelMarketplacePilotRequest(input: {
  sql: QuoteRequestStatusSql;
  requestId: string;
  adminUserId: string;
}) {
  const { sql, requestId, adminUserId } = input;
  await sql`
    with previous as (
      select id, reference_id, status
        from quote_requests
       where id = ${requestId}::uuid
         and marketplace_outreach_scope = any(${pilotScopes}::text[])
         and status = any(${openStatuses}::text[])
       for update
    ), closed as (
      update quote_requests request
         set status = 'cancelled', updated_at = now()
        from previous
       where request.id = previous.id
       returning request.id, previous.reference_id, previous.status
    )
    insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
    select ${adminUserId}, 'quote_request.status_updated', 'Marketplace pilot cancellation',
           jsonb_build_object('request_id', id, 'reference_id', reference_id, 'status', status),
           jsonb_build_object('request_id', id, 'reference_id', reference_id, 'status', 'cancelled')
      from closed
  `;

  const rows = await sql`
    with revoked as (
      update marketplace_quote_invitations invitation
         set status = 'cancelled',
             token_hash = encode(digest(invitation.id::text || ':' || gen_random_uuid()::text, 'sha256'), 'hex'),
             dispatch_token = null,
             provider_claimed_at = null,
             updated_at = now()
       where invitation.quote_request_id = ${requestId}::uuid
         and invitation.status in ('sending', 'pending', 'sent', 'viewed', 'responded', 'delivery_failed', 'delivery_uncertain')
         and exists (
           select 1 from quote_requests request
            where request.id = invitation.quote_request_id and request.status = 'cancelled'
              and request.marketplace_outreach_scope = any(${pilotScopes}::text[])
         )
       returning invitation.id
    ), audited as (
      insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
      select ${adminUserId}, 'marketplace.pilot_invitations_revoked',
             'Pilot cancellation revoked a guest invitation',
             jsonb_build_object('request_id', ${requestId}::uuid, 'invitation_id', revoked.id),
             jsonb_build_object('status', 'cancelled')
        from revoked
      returning id
    )
    select (select status from quote_requests where id = ${requestId}::uuid
              and marketplace_outreach_scope = any(${pilotScopes}::text[])) as request_status,
           count(*)::int as revoked_count
      from revoked
  `;
  if (rows[0]?.request_status !== "cancelled") throw new Error("marketplace_pilot_cancellation_not_persisted");
  return { revokedCount: Number(rows[0]?.revoked_count ?? 0) };
}
