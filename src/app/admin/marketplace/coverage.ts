"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireSuperAdmin } from "@/lib/admin-authorization";
import { normalizeCompanyDirectoryServiceAreaRadius } from "@/lib/company-directory-service-area-policy";
import { invalidatePublicDirectoryPublicProjectionByProfileId } from "@/lib/company-directory-public-cache";
import { getSql } from "@/lib/db/server";

export async function confirmServiceArea(data: FormData) {
  const admin = await requireSuperAdmin();
  const profileId = String(data.get("profileId") ?? "");
  const service = String(data.get("service") ?? "");
  const radius = normalizeCompanyDirectoryServiceAreaRadius(data.get("radius"));
  const evidence = String(data.get("evidence") ?? "").trim();
  const remove = data.get("operation") === "withdraw";
  const path = "/admin/marketplace";
  const sql = getSql();

  if (!sql || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(profileId)
    || !/^[a-z0-9-]{1,100}$/.test(service) || data.get("verified") !== "yes"
    || (!remove && (radius === null || !Number.isInteger(radius)))
    || evidence.length < 8 || evidence.length > 200) redirect(path + "?coverage=invalid");

  // Authorization, live ownership, service membership and audit are one statement.
  // Never replace a radius maintained by a website or a verified Workspace owner.
  const result = await sql`
    with allowed as materialized (
      select p.id, s.service_slug from company_directory_profiles p
      join company_directory_profile_services s on s.profile_id = p.id
      join company_directory_services service on service.slug = s.service_slug
      where p.id = ${profileId}::uuid and s.service_slug = ${service}
        and exists (select 1 from platform_admins a
          where a.user_id = ${admin.userId} and a.role = 'super_admin' and a.is_active)
        and (${remove} or (
          p.publication_status = 'published' and p.is_active and not p.privacy_blocked
          and p.organization_kind = 'juridical_person' and p.claimed_workspace_id is null
          and s.is_active and s.public_visible and service.is_active
          and not exists (select 1 from company_directory_service_areas existing
            where existing.profile_id = p.id and existing.service_slug is null
              and existing.source_type <> 'admin')
        ))
      for update of p, s
    ), saved as (
      insert into company_directory_service_areas (
        profile_id, service_slug, radius_km, source_type, public_visible, confirmed_at
      )
      select id, service_slug, ${radius}::numeric, 'admin', true, now()
      from allowed where not ${remove}
      on conflict (profile_id, service_slug) where service_slug is not null
      do update set radius_km = excluded.radius_km, public_visible = true, confirmed_at = now(), updated_at = now()
      where company_directory_service_areas.source_type = 'admin'
      returning id, profile_id, service_slug, radius_km
    ), withdrawn as (
      delete from company_directory_service_areas area using allowed
      where ${remove} and area.profile_id = allowed.id and area.service_slug = allowed.service_slug
        and area.source_type = 'admin'
      returning area.profile_id, area.service_slug, area.radius_km
    )
    insert into admin_audit_logs (admin_user_id, action, reason, previous_value, new_value)
    select ${admin.userId}, 'marketplace.confirm_service_area', ${evidence}, null, to_jsonb(saved) from saved
    union all
    select ${admin.userId}, 'marketplace.withdraw_service_area', ${evidence}, to_jsonb(withdrawn), null from withdrawn
    returning id
  `;
  if (result.length) {
    await invalidatePublicDirectoryPublicProjectionByProfileId(profileId);
  }
  revalidatePath(path);
  redirect(path + (result.length ? "?coverage=saved" : "?coverage=blocked"));
}
