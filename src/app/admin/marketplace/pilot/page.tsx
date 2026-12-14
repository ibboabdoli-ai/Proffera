import Link from "next/link";

import { canCancelMarketplacePilot, isOpenMarketplacePilot } from "@/features/admin/marketplace-pilot-cancellation";
import { requireSuperAdmin } from "@/lib/admin-authorization";
import { getSql } from "@/lib/db/server";

export const dynamic = "force-dynamic";

const messages: Record<string, string> = {
  paused: "Automatiska och manuella Marketplace-utskick är pausade.",
  resumed: "Marketplace-utskicken är återupptagna. Förfrågningar som skapades under pausen är fortsatt begränsade.",
  approved: "Mottagaren har lagts till. Förfrågan kan nu nå endast godkända mottagare när pausen hävs.",
  cancelled: "Marketplace är pausad. Förfrågan är avbruten och öppna inbjudningslänkar är återkallade.",
  released: "Förfrågan har återgått till vanlig matchning när pausen hävs.",
  not_cancellable: "Endast öppna pilotförfrågningar kan avbrytas. Återkallelse kan upprepas för en avbruten pilotförfrågan.",
  not_approved: "Mottagaren kunde inte godkännas. Kontrollera paus, status och företagets behörighet.",
  not_released: "Förfrågan kunde inte frigöras. Kontrollera paus och status.",
  not_found: "Förfrågan hittades inte.",
  invalid: "Kontrollera uppgifterna och bekräftelsen.",
  failed: "Åtgärden misslyckades. Ingen lyckad ändring har bekräftats.",
};

export default async function MarketplacePilotPage({
  searchParams,
}: {
  searchParams?: Promise<{ reference?: string; result?: string }>;
}) {
  await requireSuperAdmin();
  const sql = getSql();
  const params = await searchParams;
  const reference = String(params?.reference ?? "").trim().toUpperCase();
  const safeReference = /^PRO-[A-Z0-9]+-[A-Z0-9]+$/.test(reference) ? reference : "";
  const [controlRows, quoteRows, allowedRows, heldRows] = sql
    ? await Promise.all([
      sql`select paused, changed_at::text, changed_by from marketplace_outreach_control where id = true`,
      safeReference
        ? sql`select id::text, reference_id, status, marketplace_outreach_scope,
                 exists (
                   select 1 from marketplace_rematch_requests rematch
                   join quote_requests source on source.id = rematch.source_quote_request_id
                   where rematch.rematch_quote_request_id = quote_requests.id
                     and source.marketplace_outreach_scope in ('held', 'allowlist')
                 ) as restricted_rematch
                 from quote_requests where reference_id = ${safeReference} limit 1`
        : Promise.resolve([]),
      safeReference
        ? sql`select allowed.profile_id::text, allowed.email_normalized, allowed.approved_at::text
                 from marketplace_quote_recipient_allowlist allowed
                 join quote_requests request on request.id = allowed.quote_request_id
                where request.reference_id = ${safeReference}
                order by allowed.approved_at`
        : Promise.resolve([]),
      sql`select count(*)::int as count from quote_requests where marketplace_outreach_scope = 'held'
            and status in ('draft', 'submitted', 'pending_review', 'approved', 'matched', 'answered')`,
    ])
    : [[], [], [], []];
  const paused = controlRows[0]?.paused === true;
  const quote = quoteRows[0];
  const canEditRecipients = paused && quote && isOpenMarketplacePilot(
    String(quote.marketplace_outreach_scope), String(quote.status),
  );
  const message = messages[String(params?.result ?? "")];

  return (
    <main style={{ padding: 24, maxWidth: 850, margin: "0 auto" }}>
      <p><Link href="/admin/marketplace">← Marketplace</Link></p>
      <h1>Kontrollerat Marketplace-pilot</h1>
      <p>Stoppa utskick innan en verklig förfrågan skickas. Nya förfrågningar under pausen hålls kvar tills de får en godkänd mottagare eller frigörs uttryckligen.</p>
      {message ? <p role="status" style={{ fontWeight: 700 }}>{message}</p> : null}
      {!sql || !controlRows[0] ? <p>Databasen eller pilotkontrollen är inte tillgänglig.</p> : (
        <>
          <section style={{ border: "1px solid #bbb", borderRadius: 12, padding: 16, marginBottom: 20 }}>
            <h2>Global utskickskontroll</h2>
            <p>Status: <strong>{paused ? "PAUSAD" : "AKTIV"}</strong> · Öppna förfrågningar som hålls kvar: {String(heldRows[0]?.count ?? 0)}</p>
            <form method="post" action="/api/admin/marketplace/pilot-control">
              <input type="hidden" name="action" value={paused ? "resume" : "pause"} />
              <button type="submit" style={{ padding: 10 }}>{paused ? "Återuppta utskick" : "Pausa alla Marketplace-utskick"}</button>
            </form>
          </section>
          <form method="get" style={{ marginBottom: 20 }}>
            <label>Förfrågans referens <input name="reference" defaultValue={safeReference} placeholder="PRO-...-..." required /></label>{" "}
            <button type="submit">Visa</button>
          </form>
          {quote ? (
            <section style={{ border: "1px solid #bbb", borderRadius: 12, padding: 16 }}>
              <h2>{String(quote.reference_id)}</h2>
              <p>Status: {String(quote.status)} · Utskick: {String(quote.marketplace_outreach_scope)}</p>
              <h3>Godkända mottagare</h3>
              {allowedRows.length ? <ul>{allowedRows.map((row) => <li key={`${row.profile_id}:${row.email_normalized}`}>{String(row.profile_id)} · {String(row.email_normalized)}</li>)}</ul> : <p>Inga ännu.</p>}
              {canEditRecipients ? (
                <form method="post" action="/api/admin/marketplace/pilot-control" style={{ display: "grid", gap: 8, maxWidth: 550, marginBottom: 20 }}>
                  <input type="hidden" name="action" value="allow" />
                  <input type="hidden" name="reference" value={safeReference} />
                  <label>Företagsprofilens ID <input name="profileId" required style={{ width: "100%" }} /></label>
                  <label>Godkänd företagsadress <input name="recipientEmail" type="email" required style={{ width: "100%" }} /></label>
                  <label><input name="confirmOwnerApproval" type="checkbox" value="yes" required /> Jag har ett färskt ägargodkännande för just detta företag och denna adress.</label>
                  <button type="submit">Godkänn mottagare för denna förfrågan</button>
                </form>
              ) : null}
              {canEditRecipients && quote.marketplace_outreach_scope === "held" && quote.restricted_rematch !== true ? (
                <form method="post" action="/api/admin/marketplace/pilot-control" style={{ marginBottom: 20 }}>
                  <input type="hidden" name="action" value="release" />
                  <input type="hidden" name="reference" value={safeReference} />
                  <label><input name="confirmOpenMatching" type="checkbox" value="yes" required /> Släpp denna förfrågan till vanlig matchning med möjliga externa mottagare.</label>{" "}
                  <button type="submit">Frigör från paus</button>
                </form>
              ) : null}
              {canCancelMarketplacePilot(String(quote.marketplace_outreach_scope), String(quote.status)) ? (
                <form method="post" action="/api/admin/marketplace/pilot-control">
                  <input type="hidden" name="action" value="cancel" />
                  <input type="hidden" name="reference" value={safeReference} />
                  <button type="submit">{quote.status === "cancelled" ? "Försök återkalla inbjudningar igen" : "Avbryt förfrågan och återkalla inbjudningar"}</button>
                </form>
              ) : null}
            </section>
          ) : safeReference ? <p>Ingen förfrågan med den referensen.</p> : null}
        </>
      )}
    </main>
  );
}
