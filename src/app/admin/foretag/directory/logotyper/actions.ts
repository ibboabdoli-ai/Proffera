"use server";

import { redirect } from "next/navigation";

import { requireSuperAdmin } from "@/lib/admin-authorization";
import { findDirectoryLogoCandidates, reviewDirectoryLogoCandidate } from "@/lib/company-directory-logo-admin";
import { invalidatePublicDirectoryPublicProjection } from "@/lib/company-directory-public-cache";

const PAGE = "/admin/foretag/directory/logotyper";

export async function findDirectoryLogosAction(form: FormData) {
  const admin = await requireSuperAdmin();
  const params = new URLSearchParams({ status: "failed" });
  try {
    const result = await findDirectoryLogoCandidates(admin.userId, form.get("restart") === "on");
    params.set("status", result.status);
    if ("scanned" in result) {
      params.set("scanned", String(result.scanned));
      params.set("proposed", String(result.proposed));
      params.set("timeouts", String(result.timeouts));
    }
  } catch {
    // Provider or storage errors are reported without logging URLs, payloads or credentials.
  }
  redirect(`${PAGE}?${params}`);
}

export async function reviewDirectoryLogoAction(form: FormData) {
  const admin = await requireSuperAdmin();
  let status: string;
  try {
    const result = await reviewDirectoryLogoCandidate(admin.userId, form);
    status = result.status;
    if (result.status === "published") {
      try { invalidatePublicDirectoryPublicProjection(result); } catch { status = "published_pending_refresh"; }
    }
  } catch {
    status = "failed";
  }
  redirect(`${PAGE}?status=${status}`);
}
