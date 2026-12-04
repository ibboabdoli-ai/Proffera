import "server-only";

import { createCustomerCalendarToken } from "@/lib/customer-calendar";
import { changeReviewBooking, getReviewBookingState } from "@/lib/play-review-booking-state";
import { reviewFixture } from "@/lib/play-review-fixture";
import { canManageWorkspaceSettings, type WorkspaceAccessResult } from "@/lib/workspace-access";

const { workspaceId, customerId, bookingId } = reviewFixture;

function isReviewManager(access: WorkspaceAccessResult) {
  return process.env.VERCEL_ENV === "production" && access.ok && access.workspaceId === workspaceId
    && canManageWorkspaceSettings(access);
}

export function canShowReviewLinkControl(access: WorkspaceAccessResult, booking: string, customer?: string) {
  return isReviewManager(access) && booking === bookingId && customer === customerId;
}

export async function issuePlayReviewBookingLink(access: WorkspaceAccessResult) {
  if (!isReviewManager(access) || !(await getReviewBookingState())) return null;
  const token = createCustomerCalendarToken({ workspaceId, customerId, reviewBookingId: bookingId });
  return `https://www.proffera.se/mina-bokningar/${encodeURIComponent(token)}`;
}

export async function resetPlayReviewBooking(access: WorkspaceAccessResult) {
  return isReviewManager(access) && changeReviewBooking({ kind: "reset" });
}
