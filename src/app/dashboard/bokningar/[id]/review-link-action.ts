"use server";

import { issuePlayReviewBookingLink } from "@/lib/play-review-booking";
import { getUserWorkspaceAccess } from "@/lib/workspace-access";

export async function generateReviewLink() {
  return issuePlayReviewBookingLink(await getUserWorkspaceAccess());
}
