import type { AuthLocale } from "@/lib/auth-locale";

const email = "leads@proffera.se";
const copy = {
  sv: {
    title: "Begär radering av ditt Proffera-konto",
    email: "Mejla oss från adressen som hör till ditt konto.",
    subject: "Radera mitt Proffera-konto",
    request: "Ange ämnet ”Radera mitt Proffera-konto” och be oss radera ditt konto och tillhörande personuppgifter. Om du tillhör ett företag, ange företagets namn så att vi hittar rätt konto.",
    review: "Vi kan behöva bekräfta din identitet innan vi hanterar begäran.",
    retention: "Begäran gäller ditt inloggningskonto och de personuppgifter som är kopplade till det. Uppgifter som behövs för exempelvis bokföring, avtal eller säkerhet kan sparas så länge det ändamålet kräver.",
  },
  en: {
    title: "Request deletion of your Proffera account",
    email: "Email us from the address associated with your account.",
    subject: "Delete my Proffera account",
    request: "Use the subject “Delete my Proffera account” and ask us to delete your account and its associated personal data. If you belong to a company, include the company name so we can identify the account.",
    review: "We may need to confirm your identity before we process your request.",
    retention: "Your request covers your sign-in account and its associated personal data. We may keep information needed for accounting, contracts or security for as long as that purpose requires.",
  },
};

export function AccountDeletionInstructions({ locale, mailLink = false }: { locale: AuthLocale; mailLink?: boolean }) {
  const text = copy[locale];
  return (
    <div className="space-y-3 text-base leading-7 text-ink">
      <p>{text.email} <span className="select-all font-semibold">{email}</span></p>
      {mailLink && <a className="inline-block font-semibold underline" href={`mailto:${email}?subject=${encodeURIComponent(text.subject)}`}>{locale === "en" ? "Open email app" : "Öppna e-postappen"}</a>}
      <p>{text.request}</p>
      <p>{text.review}</p>
      <p>{text.retention}</p>
    </div>
  );
}

export function AccountDeletionDisclosure({ locale }: { locale: AuthLocale }) {
  return (
    <details className="mt-4 rounded-control border border-line bg-surface px-4 py-3">
      <summary className="cursor-pointer font-semibold text-ink">{copy[locale].title}</summary>
      <div className="mt-3"><AccountDeletionInstructions locale={locale} /></div>
    </details>
  );
}
