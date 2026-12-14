import "server-only";

export const reviewFixture = {
  workspaceId: "8424c45c-fa2c-4a5c-920c-ed8f75b81272",
  customerId: "4b76a635-edcb-4df3-9d53-f71243906b7a",
  bookingId: "d198f569-fa03-47d9-b211-e6ab924443e2",
} as const;

export function isPlayReviewWorkspace(workspaceId: string) {
  return workspaceId === reviewFixture.workspaceId;
}
