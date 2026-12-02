"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { requireSuperAdmin } from "@/lib/admin-authorization";
import {
  DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH,
  geocodeDirectoryProviderPointsFromAdmin,
} from "@/lib/company-directory-geocoding";
import { parseDirectoryGeocodingSettings } from "@/lib/company-directory-geocoding-settings";
import { getSql } from "@/lib/db/server";
import {
  ADMIN_DIRECTORY_NEARBY_COOKIE,
  buildAdminNearbySearchDestination,
  parseAdminNearbyCoordinates,
} from "./search-behavior";

const ADMIN_DIRECTORY_NEARBY_COOKIE_PATH = "/admin/foretag/directory/search-preview";

/** Returns the exact cookie attributes used for both storing and expiring an admin Nearby position. */
function adminNearbyCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge,
    path: ADMIN_DIRECTORY_NEARBY_COOKIE_PATH,
  };
}

/** Runs one explicit, bounded provider-point geocoding batch. No scheduler invokes this action. */
export async function geocodeDirectoryProviderPointsAction() {
  let destination = "/admin/foretag/directory/search-preview?geocode=failed";

  try {
    const result = await geocodeDirectoryProviderPointsFromAdmin(
      DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH,
    );
    revalidatePath("/admin/foretag/directory/search-preview");
    const params = new URLSearchParams({
      geocode: "done",
      attempted: String(result.attempted),
      geocoded: String(result.geocoded),
      noMatch: String(result.noMatch),
      errors: String(result.errors),
      remaining: String(result.remaining),
      needsReview: String(result.needsReview),
    });
    destination = `/admin/foretag/directory/search-preview?${params.toString()}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Geocoding failed";
    const code = message.includes("not configured")
      ? "not_configured"
      : message.includes("PostGIS")
        ? "postgis_missing"
        : "failed";
    destination = `/admin/foretag/directory/search-preview?geocode=${code}`;
  }

  redirect(destination);
}

export async function saveAutomaticDirectoryGeocodingSettingsAction(formData: FormData) {
  const admin = await requireSuperAdmin();
  const settings = parseDirectoryGeocodingSettings(formData.get("batchSize"), formData.get("durationSeconds"));
  const settingsDestination = (status: string) =>
    `${ADMIN_DIRECTORY_NEARBY_COOKIE_PATH}?geocodingSettings=${status}#automatic-geocoding`;
  if (!settings) redirect(settingsDestination("invalid"));

  const sql = getSql();
  if (!sql) redirect(settingsDestination("failed"));

  try {
    await sql`
      with saved as (
        insert into company_directory_geocoding_settings (singleton, batch_size, duration_seconds)
        values (true, ${settings.batchSize}, ${settings.durationSeconds})
        on conflict (singleton) do update set
          batch_size = excluded.batch_size, duration_seconds = excluded.duration_seconds
        where (company_directory_geocoding_settings.batch_size, company_directory_geocoding_settings.duration_seconds)
          is distinct from (excluded.batch_size, excluded.duration_seconds)
        returning batch_size, duration_seconds
      )
      insert into admin_audit_logs (admin_user_id, action, reason, new_value)
      select ${admin.userId}, 'directory_geocoding.settings_updated', 'Updated automatic directory geocoding limits',
        jsonb_build_object('batchSize', batch_size, 'durationSeconds', duration_seconds)
      from saved
    `;
  } catch {
    redirect(settingsDestination("failed"));
  }

  redirect(settingsDestination("saved"));
}

/** Stores a validated Nearby position briefly and redirects without exposing coordinates in the URL. */
export async function searchDirectoryNearbyAction(formData: FormData) {
  await requireSuperAdmin();

  const coordinates = parseAdminNearbyCoordinates(String(formData.get("nearbyCoordinates") ?? ""));
  const destination = buildAdminNearbySearchDestination({
    service: String(formData.get("service") ?? ""),
    radius: String(formData.get("radius") ?? "25"),
  });
  const cookieStore = await cookies();

  if (!coordinates) {
    cookieStore.set(
      ADMIN_DIRECTORY_NEARBY_COOKIE,
      "",
      adminNearbyCookieOptions(0),
    );
    redirect(destination);
  }

  cookieStore.set(
    ADMIN_DIRECTORY_NEARBY_COOKIE,
    `${coordinates.latitude},${coordinates.longitude}`,
    adminNearbyCookieOptions(300),
  );

  redirect(destination);
}
