import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { readStoredSalonBookings } from "@/components/salon/booking-widget";
import { SalonContactLinks, SalonDashboardDemo, safeEmailHref, safePhoneHref } from "@/components/salon/salon-dashboard-demo";

function renderStoredContactLinks(phone: unknown, email: unknown) {
  vi.stubGlobal("window", {
    localStorage: { getItem: () => JSON.stringify([{ customerPhone: phone, customerEmail: email }]) },
  });
  try {
    const [storedBooking] = readStoredSalonBookings();
    return renderToStaticMarkup(createElement(SalonContactLinks, {
      phone: storedBooking.customerPhone,
      email: storedBooking.customerEmail,
    }));
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("salon demo customer contact links", () => {
  it("accepts dialable Swedish phone numbers and ordinary email addresses", () => {
    expect(safePhoneHref("+46 70-123 45 67")).toBe("tel:+46701234567");
    expect(safeEmailHref("test@example.se")).toBe("mailto:test@example.se");
    const html = renderStoredContactLinks("+46 70-123 45 67", "test@example.se");
    expect(html).toContain('href="tel:+46701234567"');
    expect(html).toContain('href="mailto:test@example.se"');
  });

  it("never renders action links from malformed or untrusted contact values", () => {
    expect(safePhoneHref("javascript:alert(1)")).toBeUndefined();
    expect(safePhoneHref("Demo telefon")).toBeUndefined();
    expect(safeEmailHref("a@example.se?bcc=other@example.se")).toBeUndefined();
    expect(safeEmailHref("a\n@b.se")).toBeUndefined();
    expect(safeEmailHref("Demo e-post")).toBeUndefined();
    const html = renderStoredContactLinks("javascript:alert(1)", "a@example.se?bcc=other@example.se");
    expect(html).not.toMatch(/<a\b[^>]*>\s*Ring kund\s*<\/a>/i);
    expect(html).not.toMatch(/<a\b[^>]*>\s*Mejla\s*<\/a>/i);
  });

  it("rejects missing or malformed contact fields from unvalidated localStorage", () => {
    for (const value of [undefined, null, 42, {}, ["+46701234567"]]) {
      expect(safePhoneHref(value)).toBeUndefined();
      expect(safeEmailHref(value)).toBeUndefined();
    }
  });

  it("percent-encodes unsafe percent escapes in legitimate email local parts", () => {
    expect(safeEmailHref("a%0Ab@example.se")).toBe("mailto:a%250Ab@example.se");
  });

  it("does not render contact action links for placeholder demo bookings", () => {
    const html = renderToStaticMarkup(createElement(SalonDashboardDemo));
    expect(html).not.toMatch(/<a\b[^>]*>\s*Ring kund\s*<\/a>/i);
    expect(html).not.toMatch(/<a\b[^>]*>\s*Mejla\s*<\/a>/i);
  });
});
