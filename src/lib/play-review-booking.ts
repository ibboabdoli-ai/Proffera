import "server-only";

import { neon } from "@neondatabase/serverless";

import { createCustomerCalendarToken } from "@/lib/customer-calendar";
import { resolveDatabaseUrl } from "@/lib/db/database-url";
import { canManageWorkspaceSettings, type WorkspaceAccessResult } from "@/lib/workspace-access";

const workspaceId = "8424c45c-fa2c-4a5c-920c-ed8f75b81272";
const customerId = "4b76a635-edcb-4df3-9d53-f71243906b7a";
const bookingId = "d198f569-fa03-47d9-b211-e6ab924443e2";

function isReviewManager(access: WorkspaceAccessResult) {
  return process.env.VERCEL_ENV === "production" && access.ok && access.workspaceId === workspaceId
    && canManageWorkspaceSettings(access);
}

export function canShowReviewLinkControl(access: WorkspaceAccessResult, booking: string, customer?: string) {
  return isReviewManager(access) && booking === bookingId && customer === customerId;
}

export async function issuePlayReviewBookingLink(access: WorkspaceAccessResult) {
  if (!isReviewManager(access)) return null;
  const database = resolveDatabaseUrl();
  if (!database) return null;

  const sql = neon(database);
  const rows = await sql`
    select b.id from bookings b
    join customers c on c.id = b.customer_id and c.workspace_id = b.workspace_id
    where b.workspace_id = ${workspaceId} and b.customer_id = ${customerId} and b.id = ${bookingId}
      and nullif(trim(c.email), '') is null and nullif(trim(c.phone), '') is null
      and not exists (
        select 1 from booking_soft_deletions archived
        where archived.booking_id = b.id and archived.workspace_id::text = b.workspace_id
          and archived.restored_at is null
      )
    limit 1
  `;
  if (!rows.length) return null;

  const token = createCustomerCalendarToken({ workspaceId, customerId, readOnlyBookingId: bookingId });
  return `https://www.proffera.se/mina-bokningar/${encodeURIComponent(token)}`;
}
