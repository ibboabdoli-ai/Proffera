import { NextResponse } from "next/server";

import { canCancelMarketplacePilot, cancelMarketplacePilotRequest } from "@/features/admin/marketplace-pilot-cancellation";
import { getAdminForArea } from "@/lib/admin-authorization";
import { getSql } from "@/lib/db/server";

const referencePattern = /^PRO-[A-Z0-9]+-[A-Z0-9]+$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") === "same-origin";
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function redirectToPilot(request: Request, code: string, reference = "") {
  const url = new URL("/admin/marketplace/pilot", request.url);
  url.searchParams.set("result", code);
  if (reference) url.searchParams.set("reference", reference);
  return NextResponse.redirect(url, 303);
}

export async function POST(request: Request) {
  const admin = await getAdminForArea("quote_admin");
  if (!admin || admin.role !== "super_admin") {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }
  if (!sameOrigin(request)) {
    return NextResponse.json({ ok: false, error: "Invalid origin" }, { status: 403 });
  }
  const sql = getSql();
  if (!sql) return NextResponse.json({ ok: false, error: "Database unavailable" }, { status: 503 });
  const form = await request.formData();
  const action = String(form.get("action") ?? "");
  const reference = String(form.get("reference") ?? "").trim().toUpperCase();

  try {
    if (action === "pause" || action === "resume") {
      const paused = action === "pause";
      await sql`
        with changed as (
          update marketplace_outreach_control
             set paused = ${paused}, changed_at = now(), changed_by = ${admin.userId}
           where id = true and paused <> ${paused}
           returning paused
        )
        insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
        select ${admin.userId}, 'marketplace.pilot_pause_changed',
               'Marketplace pilot operator control',
               jsonb_build_object('paused', not paused),
               jsonb_build_object('paused', paused)
          from changed
      `;
      return redirectToPilot(request, paused ? "paused" : "resumed");
    }

    if (!referencePattern.test(reference)) return redirectToPilot(request, "invalid");
    const quotes = await sql`
      select id::text, status, marketplace_outreach_scope
        from quote_requests where reference_id = ${reference} limit 1
    `;
    const quote = quotes[0];
    if (!quote || !uuidPattern.test(String(quote.id))) return redirectToPilot(request, "not_found", reference);

    if (action === "cancel") {
      if (!canCancelMarketplacePilot(String(quote.marketplace_outreach_scope), String(quote.status))) {
        return redirectToPilot(request, "not_cancellable", reference);
      }
      // Stop new dispatch claims first. If cancellation then fails, the global
      // stop remains active and the operator can retry without new outreach.
      await sql`
        with changed as (
          update marketplace_outreach_control
             set paused = true, changed_at = now(), changed_by = ${admin.userId}
           where id = true and paused = false
           returning paused
        )
        insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
        select ${admin.userId}, 'marketplace.pilot_pause_changed',
               'Marketplace pilot cancellation stop',
               jsonb_build_object('paused', false), jsonb_build_object('paused', true)
          from changed
      `;
      await cancelMarketplacePilotRequest({ sql, adminUserId: admin.userId, requestId: String(quote.id) });
      return redirectToPilot(request, "cancelled", reference);
    }

    if (action === "allow") {
      const profileId = String(form.get("profileId") ?? "").trim().toLowerCase();
      const email = String(form.get("recipientEmail") ?? "").trim().toLowerCase();
      const approved = String(form.get("confirmOwnerApproval") ?? "") === "yes";
      if (!uuidPattern.test(profileId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !approved) {
        return redirectToPilot(request, "invalid", reference);
      }
      const rows = await sql`
        with request_row as (
          select id, marketplace_outreach_scope
            from quote_requests
           where id = ${String(quote.id)}::uuid
             and status in ('draft', 'submitted', 'pending_review', 'approved', 'matched', 'answered')
             and marketplace_outreach_scope in ('held', 'allowlist')
           for update
        ), approved as (
          insert into marketplace_quote_recipient_allowlist
            (quote_request_id, profile_id, email_normalized, approved_by_admin_user_id)
          select request_row.id, profile.id, ${email}, ${admin.userId}
            from request_row
            join company_directory_profiles profile on profile.id = ${profileId}::uuid
           where (select paused from marketplace_outreach_control where id = true) = true
             and profile.publication_status = 'published'
             and profile.is_active = true
             and profile.privacy_blocked = false
             and profile.organization_kind = 'juridical_person'
             and profile.claimed_workspace_id is null
          on conflict do nothing
          returning quote_request_id, profile_id, email_normalized
        ), activated as (
          update quote_requests request
             set marketplace_outreach_scope = 'allowlist', updated_at = now()
            from approved
           where request.id = approved.quote_request_id
           returning request.id
        ), audited as (
          insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
          select ${admin.userId}, 'marketplace.pilot_recipient_approved',
                 'Owner-approved pilot recipient',
                 jsonb_build_object('reference_id', ${reference}::text),
                 jsonb_build_object('reference_id', ${reference}::text, 'profile_id', approved.profile_id,
                                    'email', approved.email_normalized)
            from approved
          returning id
        )
        select count(*)::int as approved_count from approved
      `;
      return redirectToPilot(request, Number(rows[0]?.approved_count) === 1 ? "approved" : "not_approved", reference);
    }

    if (action === "release" && String(form.get("confirmOpenMatching") ?? "") === "yes") {
      const rows = await sql`
        with released as (
          update quote_requests
             set marketplace_outreach_scope = 'normal', updated_at = now()
           where id = ${String(quote.id)}::uuid
             and marketplace_outreach_scope = 'held'
             and status in ('draft', 'submitted', 'pending_review', 'approved', 'matched', 'answered')
             and (select paused from marketplace_outreach_control where id = true) = true
             and not exists (
               select 1 from marketplace_rematch_requests rematch
               join quote_requests source on source.id = rematch.source_quote_request_id
               where rematch.rematch_quote_request_id = quote_requests.id
                 and source.marketplace_outreach_scope in ('held', 'allowlist')
             )
           returning id
        ), audited as (
          insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
          select ${admin.userId}, 'marketplace.pilot_hold_released',
                 'Explicit normal matching release after pilot pause',
                 jsonb_build_object('reference_id', ${reference}::text, 'scope', 'held'),
                 jsonb_build_object('reference_id', ${reference}::text, 'scope', 'normal')
            from released
          returning id
        )
        select count(*)::int as released_count from released
      `;
      return redirectToPilot(request, Number(rows[0]?.released_count) === 1 ? "released" : "not_released", reference);
    }
    return redirectToPilot(request, "invalid", reference);
  } catch (error) {
    console.error("Marketplace pilot control failed", { action, reference, error });
    return redirectToPilot(request, "failed", reference);
  }
}
