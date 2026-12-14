import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { isCheckoutPlanKey } from "@/lib/billing-plans";
import { DashboardPageHeader } from "@/components/dashboard/dashboard-page-ui";
import { getDashboardWorkspaceServices } from "@/lib/workspace-services-db";
import { bookingWeekdays, getDashboardWorkspaceBookingHours } from "@/lib/workspace-booking-hours-db";
import { getDashboardWorkspaceSettings } from "@/lib/workspace-settings-db";
import { getModuleAccessLabel } from "@/lib/proffera-modules";
import { getDashboardModuleAccess } from "@/lib/workspace-module-access";
import { getWorkspaceMembers } from "@/lib/workspace-members-db";
import { getPendingWorkspaceMemberInvitations } from "@/features/company/workspace-member-invitation";
import { canManageWorkspaceMembers, canManageWorkspaceSettings, getUserWorkspaceAccess } from "@/lib/workspace-access";
import { getWorkspaceBillingSummary } from "@/lib/workspace-billing";
import { getStripeCheckoutPlanOptions, isStripeAdaptivePricingEnabled, isStripeCheckoutConfigured, isStripeTestMode } from "@/lib/stripe";
import { getWorkspaceMarketLabel } from "@/lib/workspace-market";
import { isMariaGenericBookingHoursReadOnly } from "@/lib/maria-manager-ui-policy";

import { updateWorkspaceSettingsAction } from "./actions";
import { updateWorkspaceBookingHoursAction } from "./booking-hours-actions";
import { ServicesReadOnly } from "./services-read-only";
import { AccountSecurityCard } from "./account-security-card";
import { AccountDeletionDisclosure } from "@/components/auth/account-deletion";
import { WorkspaceMembersCard } from "./workspace-members-card";
import { WorkspaceBillingCard } from "./workspace-billing-card";
import { isPlayReviewWorkspace } from "@/lib/play-review-fixture";
import { isAndroidEmbeddedApp } from "@/lib/android-embedded-request";
import { BookingLinkCard } from "./booking-link-card";
import { WorkspaceMarketFields } from "./workspace-market-fields";

export const dynamic = "force-dynamic";

const errorMessages: Record<string, string> = {
  access: "Åtkomstkoden saknas eller är fel. Inga inställningar sparades.",
  company: "Företagsnamn är obligatoriskt och får vara max 160 tecken.",
  city: "Primär ort är obligatorisk och får vara max 120 tecken.",
  response: "Svarstid mål är obligatoriskt och får vara max 120 tecken.",
  cta: "Standard CTA är obligatorisk och får vara max 80 tecken.",
  email: "Kontakt e-post behöver vara tom eller en giltig e-postadress på max 180 tecken.",
  phone: "Kontakt telefon får vara max 80 tecken.",
  slug: "Bokningslänken får bara innehålla små bokstäver, siffror och bindestreck.",
  market: "Välj en godkänd marknad, tidszon och valuta.",
  vat: "VAT-numret får bara innehålla bokstäver, siffror och bindestreck och vara högst 32 tecken.",
  save: "Företagsprofilen kunde inte sparas. Kontrollera inställningarna och försök igen.",
};

const serviceErrorMessages: Record<string, string> = {
  access: "Åtkomstkoden saknas eller är fel. Tjänsten sparades inte.",
  id: "Tjänsten kunde inte hittas.",
  name: "Namn är obligatoriskt och får vara max 140 tecken.",
  description: "Beskrivning får vara max 500 tecken.",
  category: "Kategori får vara max 120 tecken.",
  price: "Prisvisning får vara max 120 tecken.",
  base_price: "Baspris behöver vara ett heltal från 0 och uppåt.",
  duration: "Längd behöver vara 1-1440 minuter.",
  area: "Område får vara max 240 tecken.",
  sort: "Sortering behöver vara ett heltal mellan 0 och 9999.",
  save: "Tjänsten kunde inte sparas. Kontrollera uppgifterna och försök igen.",
};

const bookingHoursErrorMessages: Record<string, string> = {
  access: "Åtkomstkoden saknas eller är fel. Bokningstiderna sparades inte.",
  hours: "Kontrollera tiderna. Öppning behöver vara före stängning.",
  save: "Bokningstiderna kunde inte sparas. Försök igen.",
};

const memberErrorMessages: Record<string, string> = {
  access: "Endast arbetsytans Owner kan ändra medlemmar.", invalid: "Kontrollera e-post, roll och vald medlem.",
  not_found: "Ingen befintlig Proffera-användare hittades med den e-postadressen.", exists: "Användaren är redan medlem i arbetsytan.",
  protected: "Owner-medlemskapet är skyddat.", expired: "Inbjudan har gått ut eller är inte längre aktiv.",
  email_configuration: "Inbjudan sparades, men Brevo är inte konfigurerat. Kontrollera BREVO_API_KEY och LEAD_FROM_EMAIL i Vercel.",
  email_provider: "Inbjudan sparades, men Brevo avvisade e-postmeddelandet. Kontrollera avsändaren och Brevo-loggen och försök igen.",
  email_network: "Inbjudan sparades, men Proffera kunde inte kontakta Brevo. Försök skicka igen om en stund.",
  database: "Medlemsändringen kunde inte sparas. Försök igen.",
};

const inputClass =
  "rounded-xl border border-[#dce4ee] bg-white px-4 py-3 text-sm font-normal text-[#11213b] outline-none transition focus:border-[#1469d8] focus:ring-2 focus:ring-[#1469d8]/15";

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

type SettingsPageProps = {
  searchParams?: Promise<{
    error?: string | string[];
    updated?: string | string[];
    service_error?: string | string[];
    service_updated?: string | string[];
    hours_error?: string | string[];
    hours_updated?: string | string[];
    member_error?: string | string[];
    member_updated?: string | string[];
    billing?: string | string[];
    plan?: string | string[];
    lang?: string | string[];
  }>;
};

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const access = await getUserWorkspaceAccess();

  if (!access.ok || !canManageWorkspaceSettings(access)) {
    redirect("/dashboard");
  }

  const params = searchParams ? await searchParams : undefined;
  const errorValue = firstParam(params?.error);
  const updatedValue = firstParam(params?.updated);
  const serviceErrorValue = firstParam(params?.service_error);
  const serviceUpdatedValue = firstParam(params?.service_updated);
  const hoursErrorValue = firstParam(params?.hours_error);
  const hoursUpdatedValue = firstParam(params?.hours_updated);
  const memberErrorValue = firstParam(params?.member_error);
  const memberUpdatedValue = firstParam(params?.member_updated);
  const billingValue = firstParam(params?.billing);
  const preferredPlanValue = firstParam(params?.plan);
  const isEnglish = firstParam(params?.lang) === "en";
  const preferredPlanKey = isCheckoutPlanKey(preferredPlanValue) ? preferredPlanValue : null;
  const errorMessage = errorValue ? errorMessages[errorValue] : undefined;
  const serviceErrorMessage = serviceErrorValue ? serviceErrorMessages[serviceErrorValue] : undefined;
  const bookingHoursErrorMessage = hoursErrorValue ? bookingHoursErrorMessages[hoursErrorValue] : undefined;
  const memberErrorMessage = memberErrorValue ? memberErrorMessages[memberErrorValue] : undefined;
  const wasUpdated = updatedValue === "1";
  const wasServiceUpdated = serviceUpdatedValue === "1";
  const wereBookingHoursUpdated = hoursUpdatedValue === "1";
  const [workspaceSettings, workspaceServices, bookingHours, moduleAccess, workspaceMembers, pendingInvitations, billing] = await Promise.all([
    getDashboardWorkspaceSettings(),
    getDashboardWorkspaceServices(),
    getDashboardWorkspaceBookingHours(),
    getDashboardModuleAccess(),
    getWorkspaceMembers(),
    getPendingWorkspaceMemberInvitations(),
    getWorkspaceBillingSummary(access.workspaceId),
  ]);
  const hasServices = workspaceServices.length > 0;
  const activeServices = workspaceServices.filter((service) => service.isActive).length;
  const billingIsActive = billing.status === "active" || billing.status === "trialing";
  const consumptionOnly = await isAndroidEmbeddedApp();
  const bookingIsActive = moduleAccess.some((module) => module.id === "online_booking" && module.isEnabled);
  const mariaGenericHoursReadOnly = isMariaGenericBookingHoursReadOnly(access.workspaceSlug, process.env.VERCEL_ENV);
  const bookingUrl = workspaceSettings.publicBookingSlug && billingIsActive && bookingIsActive
    ? `https://www.proffera.se/boka/${workspaceSettings.publicBookingSlug}`
    : null;

  const settings = isEnglish
    ? [
        { label: "Company profile", value: "Name, contact details, city and default CTA", status: "Active" },
        {
          label: "Service catalog",
          value: hasServices ? `${activeServices} active of ${workspaceServices.length} services` : "Add services, prices and service areas",
          status: hasServices ? "Active" : "Ready to configure",
        },
        { label: "Notifications", value: "Email, internal notifications and reminders", status: "Coming soon" },
        { label: "AI responses", value: "Tone, follow-up questions, reply templates and company knowledge", status: "Coming soon" },
      ] as const
    : [
        { label: "Företagsprofil", value: "Namn, kontaktuppgifter, ort och standard CTA", status: "Aktiv" },
        {
          label: "Tjänstekatalog",
          value: hasServices ? `${activeServices} aktiva av ${workspaceServices.length} tjänster` : "Lägg in tjänster, priser och serviceområden",
          status: hasServices ? "Aktiv" : "Redo att fyllas i",
        },
        { label: "Notiser", value: "E-post, interna aviseringar och påminnelser", status: "Kommande" },
        { label: "AI-svar", value: "Ton, följdfrågor, svarsmallar och företagskunskap", status: "Kommande" },
      ] as const;

  const missingProfileValue = isEnglish ? "Not specified" : "Ej angivet";
  const profileSummary = [
    { label: isEnglish ? "Company" : "Företag", value: workspaceSettings.companyName || missingProfileValue },
    { label: isEnglish ? "Primary city" : "Primär ort", value: workspaceSettings.primaryCity || missingProfileValue },
    { label: isEnglish ? "Response time" : "Svarstid", value: workspaceSettings.responseTimeGoal || missingProfileValue },
    { label: "Standard CTA", value: workspaceSettings.defaultCta || missingProfileValue },
    { label: isEnglish ? "Market" : "Marknad", value: `${getWorkspaceMarketLabel(workspaceSettings.billingCountryCode, isEnglish ? "en" : "sv")} · ${workspaceSettings.timeZone} · ${workspaceSettings.billingCurrency}` },
  ] as const;

  return (
    <div className="grid gap-6">
      <DashboardPageHeader
        eyebrow="Inställningar"
        title="Styr företagsprofil och tjänsteutbud"
        description={`Samla uppgifter som påverkar kundflöden, CTA-knappar, tjänster och kommande AI-svar. Aktiv profil: ${workspaceSettings.companyName || "Ej angivet"}${workspaceSettings.primaryCity ? `, ${workspaceSettings.primaryCity}` : ""}.`}
        icon={SlidersHorizontal}
      />

      <AccountSecurityCard />
      <AccountDeletionDisclosure locale={isEnglish ? "en" : "sv"} />

      <WorkspaceMembersCard members={workspaceMembers} invitations={pendingInvitations} canManage={canManageWorkspaceMembers(access)} />

      {!consumptionOnly && billingValue === "success" && !billingIsActive ? <section className="rounded-2xl bg-[#eef8f0] p-5 text-sm font-semibold text-[#087754] ring-1 ring-[#c9e6d0]" role="status">Betalningen är genomförd. Planen aktiveras så snart Stripe har bekräftat abonnemanget.</section> : null}
      {!consumptionOnly && billingValue === "cancelled" && !billingIsActive ? <section className="rounded-2xl bg-[#f8fafc] p-5 text-sm font-semibold text-[#617085] ring-1 ring-[#dce4ee]" role="status">Betalningen avbröts. Inga ändringar gjordes i arbetsytan.</section> : null}

      {consumptionOnly ? <section id="billing" className="rounded-card border border-line bg-surface p-5">
        <h3 className="text-base font-bold">{isEnglish ? "Workspace access" : "Åtkomst till arbetsytan"}</h3>
        {billing.planKey && <p className="mt-2 text-sm text-ink-muted">{isEnglish ? "Current plan" : "Nuvarande plan"}: {billing.planKey}</p>}
        {billing.cancelAtPeriodEnd && billing.currentPeriodEnd && <p className="mt-2 text-sm text-ink-muted">{isEnglish ? "Subscription ends" : "Abonnemanget avslutas"}: {new Intl.DateTimeFormat(isEnglish ? "en-GB" : "sv-SE", { dateStyle: "long", timeZone: workspaceSettings.timeZone }).format(new Date(billing.currentPeriodEnd))}</p>}
        <a href={isEnglish ? "/dashboard/installningar/funktioner?lang=en" : "/dashboard/installningar/funktioner"} className="mt-2 inline-flex text-sm font-bold text-brand-deep underline">{isEnglish ? "View available features" : "Visa tillgängliga funktioner"}</a>
      </section> : <WorkspaceBillingCard
        billingDisabled={isPlayReviewWorkspace(access.workspaceId)}
        billing={billing}
        canManage={canManageWorkspaceMembers(access)}
        checkoutConfigured={isStripeCheckoutConfigured()}
        testMode={isStripeTestMode()}
        checkoutPlans={getStripeCheckoutPlanOptions(workspaceSettings.billingCurrency, isEnglish ? "en" : "sv")}
        preferredPlanKey={preferredPlanKey}
        billingCurrency={workspaceSettings.billingCurrency}
        timeZone={workspaceSettings.timeZone}
        locale={isEnglish ? "en" : "sv"}
        adaptivePricingEnabled={isStripeAdaptivePricingEnabled()}
      />}

      {canManageWorkspaceSettings(access) ? (
        <section className="rounded-card border border-line bg-surface p-5">
          <h3 className="text-base font-bold">{isEnglish ? "SMS usage" : "SMS-förbrukning"}</h3>
          <p className="mt-1 text-sm text-ink-muted">{isEnglish
            ? "View your monthly SMS allowance and remaining units."
            : "Se månadens SMS-kvot och antal enheter kvar."}</p>
          <Link href={isEnglish ? "/dashboard/installningar/sms?lang=en" : "/dashboard/installningar/sms"}
            className="mt-3 inline-flex rounded-control border border-line px-4 py-2 text-sm font-bold text-brand-deep">
            {isEnglish ? "View SMS allowance" : "Visa SMS-kvot"}
          </Link>
        </section>
      ) : null}

      {memberUpdatedValue ? <section className="rounded-2xl bg-[#eef8f0] p-5 text-sm font-semibold text-[#087754] ring-1 ring-[#c9e6d0]" role="status">Teamets åtkomst uppdaterades.</section> : null}
      {memberErrorMessage ? <section className="rounded-2xl bg-[#fff5f2] p-5 text-sm font-semibold text-[#8f2f1b] ring-1 ring-[#f4c7ba]" role="alert">{memberErrorMessage}</section> : null}

      {wasUpdated ? (
        <section className="rounded-2xl bg-[#eef8f0] p-5 text-sm font-semibold text-[#087754] ring-1 ring-[#c9e6d0]">
          Företagsprofilen sparades.
        </section>
      ) : null}

      {wasServiceUpdated ? (
        <section className="rounded-2xl bg-[#eef8f0] p-5 text-sm font-semibold text-[#087754] ring-1 ring-[#c9e6d0]">
          Tjänsten sparades.
        </section>
      ) : null}

      {wereBookingHoursUpdated ? (
        <section className="rounded-2xl bg-[#eef8f0] p-5 text-sm font-semibold text-[#087754] ring-1 ring-[#c9e6d0]">
          Bokningstiderna sparades och används nu på din bokningssida.
        </section>
      ) : null}

      {errorMessage ? (
        <section className="rounded-2xl bg-[#fff5f2] p-5 text-sm font-semibold text-[#8f2f1b] ring-1 ring-[#f4c7ba]">
          {errorMessage}
        </section>
      ) : null}

      {serviceErrorMessage ? (
        <section className="rounded-2xl bg-[#fff5f2] p-5 text-sm font-semibold text-[#8f2f1b] ring-1 ring-[#f4c7ba]">
          {serviceErrorMessage}
        </section>
      ) : null}

      {bookingHoursErrorMessage ? (
        <section className="rounded-2xl bg-[#fff5f2] p-5 text-sm font-semibold text-[#8f2f1b] ring-1 ring-[#f4c7ba]">
          {bookingHoursErrorMessage}
        </section>
      ) : null}

      <section className="grid gap-6 lg:grid-cols-[1fr_420px]">
        <div className="grid gap-6">
          <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
            <div className="border-b border-line px-5 py-4">
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-brand">{isEnglish ? "Workspace" : "Arbetsyta"}</p>
              <h3 className="mt-1 text-lg font-bold text-ink">{isEnglish ? "Configuration status" : "Status för konfiguration"}</h3>
            </div>
            <div className="divide-y divide-line">
              {settings.map((setting) => (
                <article key={setting.label} className="flex items-start justify-between gap-5 px-5 py-4">
                  <div>
                    <p className="text-sm font-bold text-ink">{setting.label}</p>
                    <p className="mt-1 text-sm leading-6 text-ink-muted">{setting.value}</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">{setting.status}</span>
                </article>
              ))}
            </div>
          </section>

          <article className="rounded-[24px] border border-[#dce4ee] bg-white p-6 shadow-[0_1px_2px_rgba(20,43,32,0.03),0_14px_36px_rgba(20,43,32,0.045)]">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-xl font-bold text-[#11213b]">Proffera-moduler</h3>
                <p className="mt-2 text-sm leading-6 text-[#617085]">
                  Här ser du vilka moduler som är aktiva för din arbetsyta.{!consumptionOnly && " Betalning och ändring av plan hanteras av Proffera."}
                </p>
              </div>
              <span className="w-fit rounded-full bg-[#f6f9fd] px-3 py-1 text-xs font-semibold text-[#617085]">Read-only</span>
            </div>
            <div className="mt-5 divide-y divide-line border-y border-line">
              {moduleAccess.map((module) => (
                <div key={module.id} className="flex items-start justify-between gap-5 py-4">
                  <div>
                    <p className="text-sm font-bold text-ink">{module.name}</p>
                    <p className="mt-1 text-sm leading-6 text-ink-muted">{module.description}</p>
                    {module.isLocked ? <p className="mt-1 text-xs font-semibold text-ink-muted">Inte aktiverad för den här arbetsytan.</p> : null}
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${module.accessState === "active" ? "bg-[#eaf8f2] text-[#087754]" : module.accessState === "locked" ? "bg-surface-subtle text-ink-muted" : "bg-[#fff7df] text-[#805d14]"}`}>
                    {getModuleAccessLabel(module.accessState)}
                  </span>
                </div>
              ))}
            </div>
          </article>

          <article className="rounded-[24px] border border-[#dce4ee] bg-white p-6 shadow-[0_1px_2px_rgba(20,43,32,0.03),0_14px_36px_rgba(20,43,32,0.045)]">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-xl font-bold text-[#11213b]">Profil som används i kundflöden</h3>
                <p className="mt-2 text-sm leading-6 text-[#617085]">
                  Dessa värden visas i kontaktflöden, påverkar CTA-copy och är grunden för kommande AI-kunddialoger.
                </p>
              </div>
              <span className="w-fit rounded-full bg-[#eef5ff] px-3 py-1 text-xs font-semibold text-[#1469d8]">Kundnära data</span>
            </div>
            <dl className="mt-5 divide-y divide-line border-y border-line">
              {profileSummary.map((item) => (
                <div key={item.label} className="grid gap-1 py-3 sm:grid-cols-[150px_minmax(0,1fr)] sm:items-center">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{item.label}</dt>
                  <dd className="text-sm font-bold text-ink">{item.value}</dd>
                </div>
              ))}
            </dl>
          </article>
        </div>

        <aside className="rounded-[24px] border border-[#dce4ee] bg-white p-6 shadow-[0_1px_2px_rgba(20,43,32,0.03),0_14px_36px_rgba(20,43,32,0.045)]">
          <h3 className="text-xl font-bold text-[#11213b]">Redigera företagsprofil</h3>
          <p className="mt-2 text-sm leading-6 text-[#617085]">
            Uppdatera de uppgifter som kunder och interna flöden ska se först.
          </p>

          <form action={updateWorkspaceSettingsAction} className="mt-5 space-y-4">
            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Företagsnamn
              <input name="company_name" type="text" required maxLength={160} className={inputClass} defaultValue={workspaceSettings.companyName} />
            </label>

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Primär ort
              <input name="primary_city" type="text" required maxLength={120} className={inputClass} defaultValue={workspaceSettings.primaryCity} />
            </label>

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Svarstid mål
              <input name="response_time_goal" type="text" required maxLength={120} className={inputClass} defaultValue={workspaceSettings.responseTimeGoal} />
            </label>

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Standard CTA
              <input name="default_cta" type="text" required maxLength={80} className={inputClass} defaultValue={workspaceSettings.defaultCta} />
            </label>

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Kontakt e-post
              <input name="contact_email" type="email" maxLength={180} className={inputClass} defaultValue={workspaceSettings.contactEmail} placeholder="Ej angivet" />
            </label>

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Kontakt telefon
              <input name="contact_phone" type="tel" maxLength={80} className={inputClass} defaultValue={workspaceSettings.contactPhone} placeholder="Ej angivet" />
            </label>

            <WorkspaceMarketFields
              countryCode={workspaceSettings.billingCountryCode}
              timeZone={workspaceSettings.timeZone}
              vatNumber={workspaceSettings.vatNumber}
              locale={isEnglish ? "en" : "sv"}
            />

            <label className="grid gap-2 text-sm font-semibold text-[#40536c]">
              Länk för onlinebokning
              <input name="public_booking_slug" type="text" maxLength={60} pattern="[a-z0-9-]+" className={inputClass} placeholder="Ex. iboren" />
              <span className="text-xs font-normal text-[#617085]">Din länk blir proffera.se/boka/ditt-namn</span>
            </label>

            <div className="rounded-xl border border-[#dce4ee] bg-[#f8fafc] p-4 text-sm leading-6 text-[#617085]">
              <strong className="text-[#11213b]">Säker ändring:</strong> Endast företagsprofilen uppdateras. Kunddata, leads och bokningar påverkas inte.
            </div>

            <button
              type="submit"
              className="inline-flex w-full items-center justify-center rounded-xl bg-[#0a2e63] px-6 py-3 text-sm font-semibold !text-white transition hover:bg-[#082654] hover:!text-white focus:outline-none focus:ring-2 focus:ring-[#1469d8] focus:ring-offset-2"
            >
              Spara ändringar
            </button>
          </form>
        </aside>
      </section>

      <section className="rounded-[24px] border border-[#dce4ee] bg-white p-6 shadow-[0_1px_2px_rgba(20,43,32,0.03),0_14px_36px_rgba(20,43,32,0.045)]">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-xl font-bold text-[#11213b]">Bokningstider</h3>
            <p className="mt-2 text-sm leading-6 text-[#617085]">
              {mariaGenericHoursReadOnly
                ? "Marias tider visas här för kontroll. Använd hennes särskilda panel i Preview för att ändra arbetstider; publicering är ännu inte aktiverad."
                : <>Kunder kan bara skicka bokningsförfrågningar inom dessa tider. {bookingHours.isConfigured ? "Tiderna är publicerade." : "Spara tiderna för att publicera bokning."}</>}
            </p>
          </div>
          <span className="w-fit rounded-full bg-[#eef5ff] px-3 py-1 text-xs font-semibold text-[#1469d8]">
            {mariaGenericHoursReadOnly ? "Visa endast" : bookingHours.isConfigured ? "Publicerad" : "Ej publicerad"}
          </span>
        </div>

        {mariaGenericHoursReadOnly ? (
          <div className="mt-5 space-y-4">
            <p className="rounded-xl border border-[#dce4ee] bg-[#f8fafc] p-4 text-sm text-[#40536c]">
              {process.env.VERCEL_ENV === "preview"
                ? "Marias arbetstider ändras i Maria-panelen. Den här vyn är skrivskyddad."
                : "Marias bokningstider är skrivskyddade tills separat publicering har godkänts."}
            </p>
            <div className="grid gap-2">
              {bookingWeekdays.map((day) => {
                const hour = bookingHours.hours.find((item) => item.weekday === day.value)!;
                return <div key={day.value} className="flex items-center justify-between rounded-xl border border-[#dce4ee] p-3 text-sm">
                  <span className="font-semibold text-[#11213b]">{day.label}</span>
                  <span className="text-[#40536c]">{hour.isClosed ? "Stängt" : `${hour.opensAt}–${hour.closesAt}`}</span>
                </div>;
              })}
            </div>
            {process.env.VERCEL_ENV === "preview" ? (
              <Link href="/dashboard/maria#tider" className="inline-flex min-h-11 items-center rounded-xl bg-[#0a2e63] px-5 py-3 text-sm font-semibold !text-white">
                Ändra arbetstider i Maria-panelen
              </Link>
            ) : null}
          </div>
        ) : (
        <form action={updateWorkspaceBookingHoursAction} className="mt-5 grid gap-3">
          <div className="grid gap-3">
            {bookingWeekdays.map((day) => {
              const hour = bookingHours.hours.find((item) => item.weekday === day.value)!;
              return (
                <fieldset key={day.value} className="grid gap-3 rounded-xl border border-[#dce4ee] bg-[#f8fafc] p-4 sm:grid-cols-[minmax(110px,1fr)_150px_150px_auto] sm:items-end">
                  <legend className="sr-only">{day.label}</legend>
                  <p className="text-sm font-bold text-[#11213b]">{day.label}</p>
                  <label className="grid gap-1 text-xs font-semibold text-[#617085]">Öppnar<input name={`opens_at_${day.value}`} type="time" defaultValue={hour.opensAt} className={inputClass} /></label>
                  <label className="grid gap-1 text-xs font-semibold text-[#617085]">Stänger<input name={`closes_at_${day.value}`} type="time" defaultValue={hour.closesAt} className={inputClass} /></label>
                  <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-[#40536c]"><input name={`closed_${day.value}`} type="checkbox" defaultChecked={hour.isClosed} className="h-4 w-4 accent-[#1469d8]" />Stängt</label>
                </fieldset>
              );
            })}
          </div>
          <div className="rounded-xl border border-[#dce4ee] bg-[#f8fafc] p-4 text-sm leading-6 text-[#617085]">
            <strong className="text-[#11213b]">Säker ändring:</strong> Endast öppettiderna för onlinebokning uppdateras. Befintliga kunder och bokningar ändras inte.
          </div>
          <button type="submit" className="inline-flex w-full items-center justify-center rounded-xl bg-[#0a2e63] px-6 py-3 text-sm font-semibold !text-white transition hover:bg-[#082654] hover:!text-white focus:outline-none focus:ring-2 focus:ring-[#1469d8] focus:ring-offset-2">Spara bokningstider</button>
        </form>
        )}
      </section>

      {bookingUrl ? <BookingLinkCard url={bookingUrl} /> : null}

      <ServicesReadOnly services={workspaceServices} />
    </div>
  );
}
