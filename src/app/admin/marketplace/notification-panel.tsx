import Link from "next/link";

import { getSql } from "@/lib/db/server";
import { confirmServiceArea } from "./coverage";

export function AreaForm({ profileId, service, withdraw = false }: {
  profileId: string; service: string; withdraw?: boolean;
}) {
  return (
    <details className="my-3 rounded-xl border border-slate-200 bg-white p-3">
      <summary className="cursor-pointer font-semibold text-[#17452f]">
        {withdraw ? "Ta bort administratörens bekräftelse" : "Bekräfta företagets serviceområde"}
      </summary>
      <form action={confirmServiceArea} className="mt-3 grid max-w-lg gap-3">
        <input type="hidden" name="profileId" value={profileId} />
        <input type="hidden" name="service" value={service} />
        <input type="hidden" name="operation" value={withdraw ? "withdraw" : "confirm"} />
        {!withdraw && <>
          <p>Radien blir offentlig och kan göra företaget aktuellt för automatiska inbjudningar.
            Använd bara den radie företaget har bekräftat för tjänsten.</p>
          <label>Radie från arbetsstället i km
            <input className="block rounded border p-2" name="radius" type="number" step="1" min="1" max="300" required />
          </label>
        </>}
        <label>Underlag och datum (inga personuppgifter)
          <input className="block w-full rounded border p-2" name="evidence" minLength={8} maxLength={200} required />
        </label>
        <label><input type="checkbox" name="verified" value="yes" required /> Jag har verifierat uppgifterna med företaget.</label>
        <button className="w-fit rounded-lg bg-[#17452f] px-4 py-2 text-white">
          {withdraw ? "Ta bort bekräftelse" : "Spara bekräftad radie"}
        </button>
      </form>
    </details>
  );
}

const labels: Record<string, string> = {
  admin: "Admin", customer: "Kund", no_offer: "Ingen offert efter 24 timmar",
  unmatched: "Ingen inbjudan", delivery_issue: "Leveransproblem",
};

async function loadPanel(superAdmin: boolean, reference: string) {
  const sql = getSql();
  if (!sql) return null;
  try {
    const alerts = await sql`
      select q.reference_id, n.kind, n.state
      from quote_request_notifications n join quote_requests q on q.id = n.quote_request_id
      where (${reference} = '' or q.reference_id = ${reference}) and (
        n.state in ('failed','uncertain') or n.state = 'pending' and n.error_code is not null
        or n.kind in ('unmatched','no_offer','delivery_issue') and n.state = 'accepted'
      )
      order by n.updated_at desc limit 25
    `;
    const areas = superAdmin ? await sql`
      select a.profile_id, a.service_slug, a.radius_km, p.display_name, s.label
      from company_directory_service_areas a
      join company_directory_profiles p on p.id = a.profile_id
      join company_directory_services s on s.slug = a.service_slug
      where a.source_type = 'admin' and a.confirmed_at is not null and a.public_visible
      order by a.updated_at desc limit 100
    ` : [];
    return { alerts, areas };
  } catch {
    return null;
  }
}

export async function NotificationPanel({ superAdmin, reference }: { superAdmin: boolean; reference: string }) {
  const panel = await loadPanel(superAdmin, reference);
  if (!panel) return <p role="alert">Utskick kunde inte läsas. Kontrollera aviseringskön.</p>;
  const { alerts, areas } = panel;
  return (
    <>
      {alerts.length > 0 && <section className="my-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
        <h2 className="font-bold">Senaste aviseringar och leveransproblem</h2>
        {alerts.map(row => <p key={row.reference_id + row.kind}>
          <Link className="underline" href={"/admin/marketplace?reference=" + encodeURIComponent(row.reference_id)}>
            {row.reference_id}
          </Link> · {labels[row.kind]} · {row.state === "accepted" ? "Avisering skickad"
            : row.state === "pending" ? "Nytt försök väntar" : row.state === "uncertain" ? "Oklar leverans" : "Kunde inte skickas"}
        </p>)}
      </section>}
      {areas.length > 0 && <details className="my-4">
        <summary className="cursor-pointer">Senast bekräftade serviceområden</summary>
        {areas.map(row => <div key={row.profile_id + row.service_slug}>
          {row.display_name} · {row.label} · {row.radius_km} km
          <AreaForm profileId={row.profile_id} service={row.service_slug} withdraw />
        </div>)}
      </details>}
    </>
  );
}
