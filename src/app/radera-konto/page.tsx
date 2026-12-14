import Link from "next/link";

import { AccountDeletionInstructions } from "@/components/auth/account-deletion";
import { resolveAuthLocale, type AuthSearchParams } from "@/lib/auth-locale";

type Props = { searchParams: Promise<AuthSearchParams> };

export async function generateMetadata({ searchParams }: Props) {
  const locale = resolveAuthLocale(await searchParams);
  return { title: locale === "en" ? "Delete your account | Proffera" : "Radera ditt konto | Proffera" };
}

export default async function AccountDeletionPage({ searchParams }: Props) {
  const locale = resolveAuthLocale(await searchParams);
  const english = locale === "en";
  return (
    <article lang={locale} className="mx-auto max-w-2xl space-y-6 px-5 py-12">
      <Link href={english ? "/radera-konto" : "/radera-konto?lang=en"} hrefLang={english ? "sv" : "en"} className="font-semibold underline">{english ? "Svenska" : "English"}</Link>
      <h1 className="text-3xl font-bold text-ink">{english ? "Delete your Proffera account and data" : "Radera ditt Proffera-konto och dina uppgifter"}</h1>
      <AccountDeletionInstructions locale={locale} mailLink />
      <Link href={english ? "/en/privacy" : "/integritetspolicy"} className="inline-block font-semibold underline">{english ? "Privacy policy" : "Integritetspolicy"}</Link>
    </article>
  );
}
