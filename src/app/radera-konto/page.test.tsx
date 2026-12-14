import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AccountDeletionDisclosure } from "@/components/auth/account-deletion";
import Page from "./page";

describe("account deletion request", () => {
  it.each([
    ["sv", "Radera mitt Proffera-konto", "bokföring"],
    ["en", "Delete my Proffera account", "accounting"],
  ] as const)("shows actionable %s instructions both publicly and inline", async (locale, subject, retention) => {
    const publicPage = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ lang: locale }) }));
    const embedded = renderToStaticMarkup(<AccountDeletionDisclosure locale={locale} />);
    for (const html of [publicPage, embedded]) {
      expect(html).toContain(subject);
      expect(html).toContain(">leads@proffera.se</span>");
      expect(html).toContain(retention);
    }
    expect(publicPage).toContain(`lang="${locale}"`);
    expect(publicPage).toContain("mailto:leads@proffera.se");
    expect(embedded).not.toContain("mailto:");
    expect(embedded).toContain("<summary");
  });
});
