import Link from "next/link";

import { requireSuperAdmin } from "@/lib/admin-authorization";
import { directoryLogoDiscoveryConfigured, listDirectoryLogoCandidates } from "@/lib/company-directory-logo-admin";
import { directoryLogoSourceHref } from "@/lib/company-directory-logo-discovery";

import { findDirectoryLogosAction, reviewDirectoryLogoAction } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const fieldClass = "w-full rounded-lg border border-line bg-surface px-3 py-2";
const buttonClass = "rounded-lg bg-brand px-4 py-2 text-sm font-bold text-white disabled:opacity-50";

function statusMessage(status: string | undefined, scanned: number, proposed: number, timeouts: number) {
  switch (status) {
    case "done": return `${scanned} företag sökta. ${proposed} nya förslag.${timeouts ? ` ${timeouts} sökningar överskred tidsgränsen.` : ""}`;
    case "exhausted": return "Alla företag i den här omgången är genomgångna.";
    case "busy": return "En logotypsökning pågår redan.";
    case "invalid": return "Välj en riktig bildfil på högst 512 kB och dokumentera tillståndet.";
    case "stale": return "Förslaget är inaktuellt eller har redan granskats.";
    case "published": return "Logotypen publicerades.";
    case "published_pending_refresh": return "Logotypen sparades. Den publika sidan kan behöva tid att uppdateras.";
    case "rejected": return "Förslaget avvisades.";
    case "unavailable": return "Logotypsökningens tjänst eller databas är inte tillgänglig.";
    case "failed": return `Åtgärden kunde inte slutföras. ${proposed ? `${proposed} förslag sparades före avbrottet.` : "Kontrollera statusen innan du försöker igen."}`;
    default: return "";
  }
}

export default async function DirectoryLogosPage({ searchParams }: {
  searchParams: Promise<{ status?: string; after?: string; scanned?: string; proposed?: string; timeouts?: string }>;
}) {
  await requireSuperAdmin();
  const { status, after, scanned, proposed, timeouts } = await searchParams;
  const candidates = await listDirectoryLogoCandidates(after);
  const configured = directoryLogoDiscoveryConfigured();
  const message = statusMessage(status, Number(scanned) || 0, Number(proposed) || 0, Number(timeouts) || 0);

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold text-ink">Företagslogotyper</h1>
        <p className="max-w-3xl text-body">Sök på företagens webbplatser och granska förslagen innan de visas på profilsidor och i sökresultat.</p>
      </header>

      <form action={findDirectoryLogosAction} className="flex flex-wrap items-center gap-4 rounded-panel border border-line bg-surface p-4">
        <button type="submit" disabled={!configured} className={buttonClass}>Sök för nästa 3 företag</button>
        <label className="flex items-center gap-2 text-sm text-body">
          <input type="checkbox" name="restart" disabled={!configured} /> Börja om från början
        </label>
        {!configured ? <p className="text-sm text-body">Logotypsökningen kräver att Firecrawl är konfigurerat.</p> : null}
      </form>

      {message ? <p role="status" className="rounded-lg bg-surface-subtle p-3 text-body">{message}</p> : null}

      <section className="space-y-3" aria-labelledby="logo-review">
        <h2 id="logo-review" className="text-xl font-bold text-ink">Förslag att granska</h2>
        {!candidates.length ? <p className="text-body">Inga förslag väntar på granskning.</p> : null}
        {candidates.slice(0, 30).map((candidate) => {
          const evidenceHref = directoryLogoSourceHref(candidate.attribution);
          const imageHref = directoryLogoSourceHref(candidate.source_url);
          return (
            <article key={candidate.id} className="space-y-3 rounded-panel border border-line bg-surface p-4">
              <h3 className="font-bold text-ink">{candidate.display_name}</h3>
              <div className="flex flex-wrap gap-4 text-sm text-brand">
                {evidenceHref ? <a href={evidenceHref} target="_blank" rel="noreferrer" className="underline">Webbplats med org.nr</a> : null}
                {imageHref ? <a href={imageHref} target="_blank" rel="noreferrer" className="underline">Föreslagen logotyp</a> : null}
              </div>
              <form action={reviewDirectoryLogoAction} className="space-y-3">
                <input type="hidden" name="candidateId" value={candidate.id} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-sm font-semibold text-body">Tillstånd
                    <select className={fieldClass} name="rights" required defaultValue="">
                      <option value="" disabled>Välj tillstånd</option>
                      <option value="owner_confirmed">Godkänt av företaget</option>
                      <option value="licensed">Licens för publicering</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-sm font-semibold text-body">Referens till tillstånd
                    <input className={fieldClass} name="rightsEvidence" maxLength={240} required />
                  </label>
                  <label className="space-y-1 text-sm font-semibold text-body">Godkänd logotypfil, max 512 kB
                    <input className={fieldClass} name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/avif" required />
                  </label>
                  <label className="space-y-1 text-sm font-semibold text-body">Bildkredit enligt licens, valfritt
                    <input className={fieldClass} name="credit" maxLength={140} />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-sm text-body">
                  <input type="checkbox" name="confirmCompanyLogo" required /> Jag har kontrollerat att logotypen tillhör företaget
                </label>
                <div className="flex flex-wrap gap-3">
                  <button className={buttonClass} name="decision" value="approve">Publicera godkänd logotyp</button>
                  <button className="rounded-lg border border-line px-4 py-2 text-sm font-bold text-body" name="decision" value="reject" formNoValidate>Avvisa förslaget</button>
                </div>
              </form>
            </article>
          );
        })}
        {candidates.length > 30 ? (
          <Link className="text-sm font-bold text-brand underline" href={`?after=${candidates[29].id}`}>Nästa sida</Link>
        ) : null}
      </section>
    </main>
  );
}
