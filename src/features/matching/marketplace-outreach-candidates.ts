import "server-only";

import type { DirectoryGuestCandidate } from "@/features/matching/directory-guest";
import { getSql } from "@/lib/db/server";

// The database trigger remains the final dispatch boundary. This read only
// prevents an approved lower-ranked candidate from being displaced by an
// unapproved candidate when the wave planner fills its limited slots.
export async function getMarketplaceOutreachCandidates<T extends Pick<DirectoryGuestCandidate, "profileId" | "recipientEmail">>(
  quoteRequestId: string,
  candidates: T[],
): Promise<T[]> {
  const sql = getSql();
  if (!sql) throw new Error("marketplace_outreach_policy_database_unavailable");
  const rows = await sql`
    select request.marketplace_outreach_scope as scope,
           control.paused,
           allowed.profile_id::text as profile_id,
           allowed.email_normalized
      from quote_requests request
      cross join marketplace_outreach_control control
      left join marketplace_quote_recipient_allowlist allowed
        on allowed.quote_request_id = request.id
     where request.id = ${quoteRequestId}::uuid and control.id = true
  `;
  if (!rows.length) throw new Error("marketplace_outreach_policy_missing");
  if (rows[0]?.paused !== false || rows[0]?.scope === "held") return [];
  if (rows[0]?.scope === "normal") return candidates;
  if (rows[0]?.scope !== "allowlist") throw new Error("marketplace_outreach_scope_invalid");

  const allowed = new Set(rows.map((row) =>
    `${String(row.profile_id ?? "").toLowerCase()}:${String(row.email_normalized ?? "").toLowerCase()}`,
  ));
  return candidates.filter((candidate) => allowed.has(
    `${candidate.profileId.toLowerCase()}:${candidate.recipientEmail.trim().toLowerCase()}`,
  ));
}
