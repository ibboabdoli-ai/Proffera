import "server-only";

import { resolveBrevoApiKey, resolveEmailRecipient } from "@/lib/email-runtime-config";
import { resolveMarketplacePublicBaseUrl } from "@/lib/marketplace-public-base-url";

export type NoticeKind = "admin" | "customer" | "unmatched" | "no_offer" | "delivery_issue";

export type Notice = {
  id: string;
  kind: NoticeKind;
  reference: string;
  locale: string;
  service: string;
  city: string;
  recipient: string;
  token?: string;
};

const titles = {
  admin: "Ny offertförfrågan",
  unmatched: "Ingen företagsinbjudan har skickats",
  no_offer: "Ingen offert efter 24 timmar",
  delivery_issue: "Kontrollera ett misslyckat eller osäkert utskick",
};

function plain(text: string) {
  return text.replace(/[\r\n\t]+/g, " ").trim().slice(0, 100);
}

export function buildQuoteNotice(input: Notice) {
  const base = resolveMarketplacePublicBaseUrl();
  const reference = plain(input.reference);
  if (input.kind === "customer") {
    const english = input.locale === "en";
    const title = english ? "We received your request" : "Vi har tagit emot din förfrågan";
    const status = base + "/offertstatus#" + input.token;
    return {
      subject: title + " · " + reference,
      textContent: [
        title + ".",
        (english ? "Reference: " : "Referensnummer: ") + reference,
        english
          ? "We will check for suitable companies. An offer is not guaranteed."
          : "Vi söker efter lämpliga företag. Vi kan inte garantera att du får en offert.",
        english
          ? "Track your request using this private link. It is valid for 30 days."
          : "Följ din förfrågan via den här privata länken. Den gäller i 30 dagar.",
        status, "Proffera",
      ].join("\n\n"),
    };
  }
  return {
    subject: titles[input.kind] + " · " + reference,
    textContent: [
      titles[input.kind], reference, plain(input.service) + " · " + plain(input.city),
      input.kind === "unmatched" ? "Kontrollera tjänst, godkänd kontakt och bekräftat serviceområde." : "",
      base + "/admin/marketplace?reference=" + encodeURIComponent(reference) + "#" + encodeURIComponent(reference),
    ].filter(Boolean).join("\n\n"),
  };
}

export type Delivery =
  | { state: "accepted"; messageId: string }
  | { state: "failed" | "retry" | "uncertain"; code: string };

export async function sendQuoteNotice(input: Notice): Promise<Delivery> {
  const key = resolveBrevoApiKey();
  const from = process.env.LEAD_FROM_EMAIL?.trim();
  const sender = from?.match(/<([^>]+)>/)?.[1]?.trim() || from;
  const to = resolveEmailRecipient({ email: input.recipient.trim() });
  if (!key || !sender || !to || !input.recipient.trim()) return { state: "retry", code: "configuration" };
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to.email)) {
    return { state: "failed", code: "invalid_recipient" };
  }
  if (input.kind === "customer" && !input.token) return { state: "failed", code: "tracking" };
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": key, "Content-Type": "application/json", Accept: "application/json" },
      signal: AbortSignal.timeout(6_000),
      redirect: "error",
      body: JSON.stringify({
        sender: { email: sender, name: "Proffera" },
        to: [to],
        ...buildQuoteNotice(input),
        headers: { idempotencyKey: input.id },
      }),
    });
    if (response.status === 429) return { state: "retry", code: "rate_limit" };
    if (!response.ok) {
      return {
        state: response.status >= 500 || response.status === 408 ? "uncertain" : "failed",
        code: "http_" + response.status,
      };
    }
    const result = await response.json() as { messageId?: unknown };
    if (typeof result.messageId !== "string" || !result.messageId) {
      return { state: "uncertain", code: "missing_receipt" };
    }
    return { state: "accepted", messageId: result.messageId };
  } catch {
    // Brevo may have accepted the message before the connection broke.
    return { state: "uncertain", code: "no_response" };
  }
}
