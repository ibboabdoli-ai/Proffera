"use server";

import { issuePlayReviewBookingLink, resetPlayReviewBooking } from "@/lib/play-review-booking";
import { getUserWorkspaceAccess } from "@/lib/workspace-access";

export async function generateReviewLink() {
  return issuePlayReviewBookingLink(await getUserWorkspaceAccess());
}

export async function resetReviewBooking() {
  return resetPlayReviewBooking(await getUserWorkspaceAccess());
}
